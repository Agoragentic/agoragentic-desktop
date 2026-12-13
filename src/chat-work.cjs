"use strict";
// Local, serial follow-ups. A slot belongs to one running chat turn. Only this
// process can drain its own queue. Reloaded or uncertain work needs a new click.
const { randomUUID, createHash } = require("node:crypto");

function conversation(state, id) {
  const c = state.conversations.find(x => x.id === id);
  if (!c || c.restoredFrom) throw Error("Open a writable conversation.");
  return c;
}
function instruction(text) {
  if (typeof text !== "string" || !text.trim() || text.trim().length > 6000)
    throw Error("Enter a follow-up of 1 to 6,000 characters.");
  if (/^\/|(?:^|\s)@[\w-]/u.test(text.trim())) throw Error("Send commands and mentions separately when this turn finishes.");
  return text.trim();
}
function binding(state, c) {
  const agent = state.personalAgents?.agents?.find(a => a.id === c.agentId);
  const room = state.roomLibrary?.rooms?.find(r => r.id === c.roomId);
  const members = state.personalAgents?.agents?.filter(a => room?.memberAgentIds?.includes(a.id))
    .map(a => [a.id, a.model, a.tools, a.connectors]);
  const data = [state.settings, state.workRouting, state.workModels, state.desktopInference?.provider, state.desktopInference?.endpoint, state.desktopInference?.model,
    state.desktopInference?.credentialRevision,
    c.agentId, c.roomId, c.githubRepo?.id, c.githubRepo?.selectionId, c.workSources?.selectionId, c.workSources?.revision, agent?.model, agent?.tools, agent?.connectors, room?.memberAgentIds, members];
  return createHash("sha256").update(JSON.stringify(data)).digest("hex");
}
function reviewNeeded(state, c) {
  const unresolved = ["waiting","running","unknown","unconfirmed","requested","pending","pending_approval","awaiting-approval","approval_required","awaiting-external-approval"];
  const answer = c.messages.at(-1);
  // Room members reply in one batch. The last member's success cannot clear
  // an earlier member's failed call or an approval in the same turn.
  const roomReply = c.roomId && answer?.kind === "room-agent-reply";
  if (roomReply) {
    const user = c.messages.findLastIndex(m => m.role === "user");
    if (user < 0 || c.messages.slice(user + 1).some(m =>
      m.role !== "assistant" || m.kind !== "room-agent-reply" || m.scheduleOffer ||
      (m.toolReceipts || []).some(r => (r.status || r.state) !== "completed"))) return true;
  }
  return (state.mcpConnectors?.pending || []).some(p => p.conversationId === c.id && unresolved.includes(p.status)) ||
    (c.actionReceipts || []).some(r => ["unknown","sending","unconfirmed"].includes(r.status)) ||
    c.messages.some(m=>m.privateWork && m.followUpDraft && m.actionPreview) ||
    (answer?.toolReceipts || []).some(r => [...unresolved,"failed","error","rejected"].includes(r.status || r.state)) ||
    (!!answer?.kind && !roomReply) || answer?.role !== "assistant" || !!answer?.scheduleOffer;
}
function createChatWork({readState, updateState, send, notify = () => {}, overview, now = () => new Date().toISOString()}) {
  const live = new Map();
  const signal = id => { try { notify(id); } catch { /* renderer may be closed */ } };
  function snapshot(id) {
    const owner = live.get(id);
    const result = readState(state => {
      const c = conversation(state,id);
      const running = owner?.current;
      const receipts = new Map((c.actionReceipts || []).map(r=>[r.draftId,r.status]));
      // Keep private bodies, approval IDs and provider targets in the original card.
      const drafts = c.messages.filter(m=>m.privateWork && m.followUpDraft && m.draftId &&
          receipts.get(m.draftId)!=="confirmed").map(m=>({
        id:m.draftId, revision:m.draftRevision,
        state:receipts.get(m.draftId) || (m.actionPreview ? "preview" : "draft"),
      }));
      return {
        drafts,
        running: running ? { id:running.id, title:running.title, started: running.started, stopping:owner.stopped } : null,
        queued: (c.followUps || []).map(row => ({
          id:row.id, revision:row.revision, text:row.text, created:row.created,
          state:row.state === "running" ? (running?.id === row.id ? "running":"uncertain")
            : owner && !owner.stopped && row.batch === owner.id && !row.editing ? "queued" : "review",
        })),
        scans: (state.agentScans || []).filter(s => s.conversationId === id).map(s => ({
          id:s.id, enabled:s.enabled, endReason:s.endReason, expiresAt:s.expiresAt, endAfterChange:s.endAfterChange, title:s.prompt, interval:s.intervalMinutes, lastSuccess:s.lastSuccessAt,
          checked:s.lastRun?.sources?.filter(r=>r.status==="checked").length ?? 0, total:s.sources?.length || 0,
          last:s.lastRun?.status, next:s.enabled && !s.activeRun && (!s.expiresAt || s.next<Date.parse(s.expiresAt)) ? s.next : null, active:s.activeRun?.runId,
        })),
      };
    });
    const work = overview?.(id);
    result.activity = (work?.groups || []).flatMap(g => g.rows.filter(r => r.conversationId === id && r.kind !== "Source scan"));
    result.worker = work?.scanWorker?.status;
    return result;
  }
  function mutate(action, input) {
    const { id, taskId, revision } = input;
    return updateState(state => {
      const c = conversation(state,id);
      const items = c.followUps ??= [];
      const owner = live.get(id);
      if (action === "queue") {
        if (typeof input.requestId !== "string" || !/^[\da-f-]{36}$/i.test(input.requestId)) throw Error("Missing follow-up ID.");
        const old = items.find(r => r.id === input.requestId);
        if (old) return old.id;
        if (items.length >= 8) throw Error("Review the eight saved follow-ups before adding another.");
        const same = owner && input.parentId === owner.current.id && !owner.stopped;
        const row = { id:input.requestId, text:instruction(input.text), revision:1, created:now(), state:"waiting",
          batch:same ? owner.id : null, binding:binding(state,c) };
        items.push(row);
        return row.id;
      }
      const index = items.findIndex(r => r.id === taskId);
      const row = items[index];
      if (!row || revision !== row.revision) throw Error("This follow-up changed. Reopen the task before editing.");
      if (row.state === "running" && (owner?.current.id === row.id || action !== "discardQueued"))
        throw Error("This request already started. Check its outcome before trying again.");
      if (action === "discardQueued") { items.splice(index,1); return; }
      if (action === "beginQueuedEdit") {
        row.editing=true;
        row.revision++;
        return;
      }
      if (action === "editQueued") {
        delete row.editing;
        row.text = instruction(input.text);
        row.revision++;
        // Editing text does not consent to a new model or different agent.
        return;
      }
      throw Error("Unknown follow-up action.");
    });
  }
  function claim(id, owner) {
    return updateState(state => {
      const c = conversation(state,id);
      const row = c.followUps?.find(x => x.batch === owner.id && x.state === "waiting");
      if (!row || row.editing || owner.stopped || row.binding !== binding(state,c) || reviewNeeded(state,c)) return null;
      row.state = "running";
      row.revision++;
      row.started = now();
      return {id:row.id, text:row.text, started:row.started};
    });
  }
  async function drain(id, owner) {
    try {
      while (!owner.stopped) {
        const row = claim(id, owner);
        if (!row) break;
        owner.current = { id:row.id, title:row.text.slice(0,120), started:row.started };
        signal(id);
        await send("send",{ id, text:row.text });
        // A stop racing a resolved request or missing durable answer is
        // ambiguous. Keep the notice and never dispatch it automatically.
        if (owner.stopped) break;
        updateState(state => {
          const c = conversation(state,id);
          const messages=c.messages;
          if (!messages.some((m,i)=>m.role==="user" && m.content===row.text &&
               m.created>=row.started && messages[i+1]?.role==="assistant")) {
            owner.stopped=true;
            return;
          }
          c.followUps = c.followUps.filter(x => x.id !== row.id);
        });
      }
    } finally {
      live.delete(id);
      signal(id);
    }
  }
  async function rpc(action, input = {}) {
    const id = input.id;
    if (action === "work") return snapshot(id);
    if (action === "get") {
      const chat = await send(action,input);
      const task = live.get(id)?.current;
      const view = task ? {...chat, activeTask:{...task}} : chat;
      if (chat?.messages?.length || !chat || chat.restoredFrom) return view;
      const starters = readState(state => {
        const records = state.connections?.records || [];
        const providers = new Set(records.map(r => r.provenance?.provider));
        return { sources:records.length>0 || !!state.notes?.length,
          calendar:providers.has("googlecalendar") || providers.has("outlook"),
          mail:providers.has("gmail") || providers.has("outlook"),
          savedSkill:!!chat.roomId && (state.roomSkills || []).some(s=>s.conversationId===id) };
      });
      return {...view, starters};
    }
    if (["queue","beginQueuedEdit","editQueued","discardQueued"].includes(action)) {
      mutate(action,input);
      return snapshot(id);
    }
    if (action === "cancel") {
      const owner = live.get(id);
      if (input.taskId && input.taskId !== owner?.current.id) return { cancelled:false };
      if (owner) owner.stopped = true;
      return send(action,input);
    }
    if (action !== "send" || !id) return send(action,input);
    if (live.has(id)) throw Error("A reply is in progress. Queue a follow-up instead.");
    const task = randomUUID();
    const owner = { id:task, current:{ id:task, title:String(input.text || "Review files").slice(0,120), started:now() } };
    live.set(id,owner);
    try {
      const result = await send(action,input);
      const waiting = readState(state => state.conversations.find(c => c.id===id)?.followUps?.some(r => r.batch===task));
      if (waiting && !owner.stopped) {
        // A failed claim remains review-only. Never retry an interrupted send.
        void drain(id,owner).catch(()=>{});
      } else { live.delete(id); if (waiting) signal(id); }
      return result;
    } catch (e) {
      live.delete(id);
      signal(id);
      throw e;
    }
  }
  return rpc;
}
module.exports = { createChatWork };
