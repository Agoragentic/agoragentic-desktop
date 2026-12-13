// Read current task state directly, without asking a busy model to describe itself.
const statusQuestion = /^(?:what(?:'s|’s| is) (?:running|working|in progress)|what are you (?:doing|working on)|are you (?:working|doing anything)|(?:show |check )?(?:task|work) status)(?: (?:right )?now)?[?.!]*$/i;
const when = stamp => stamp && Number.isFinite(+new Date(stamp)) ? new Date(stamp).toLocaleString([], {month:"short", day:"numeric", hour:"numeric", minute:"2-digit"}) : "none";
const node = (tag, cls, label) => {
  const n = document.createElement(tag);
  n.className = cls;
  if (label) n.textContent = label;
  return n;
};
const scanStatus = (s, worker) => s.endReason === "time-limit" ? "Expired" : s.endReason ? "Ended after change" : !s.enabled ? "Paused" : worker !== "running" ? "Worker " + (worker || "unknown") :
  s.active ? "Checking" : s.last ? s.last.replace(/-/g," ") : "Awaiting first check";

export function mountChatWork({id,agentId,showRunDetails, pending, api, compose, box, showDialog, notify, openWork}) {
  const bar = node("div","chat-work-strip");
  bar.hidden = true;
  compose.prepend(bar);
  const read = () => api.chat("work",{id});
  let data, panel, browser;
  function browserChanged(state) {
    if(!agentId)return;
    browser=state?.agents?.find(a=>a.agentId===agentId && a.open);
    if(data && bar.isConnected)paint(data);
  }
  if(agentId && api.agentBrowser) void api.agentBrowser("status").then(browserChanged).catch(()=>{});
  const action = (label, run) => {
    const b = node("button","btn ghost small",label);
    b.type = "button";
    b.onclick = async () => {
      b.disabled = true;
      try { await run(); }
      catch (e) { notify(e.message); }
      finally { b.disabled = false; }
    };
    return b;
  };
  function paint(view) {
    data = view;
    const queue = view.queued.filter(x=>x.state!=="running");
    const needs = queue.filter(x=>x.state!=="queued").length;
    const parts = [view.running && (view.running.stopping ? "Stopping" : "Working"), queue.length>needs && (queue.length-needs)+" queued",
      browser && (browser.control==="user"?"You control browser":"Browser open"), needs && needs+" to review", view.scans.length && (view.scans.length === 1 ?
        "Scan · "+scanStatus(view.scans[0],view.worker) : view.scans.length+" watches"),
      view.drafts?.length && (view.drafts.length===1?"1 draft":view.drafts.length+" drafts"),
      view.activity.length && view.activity[0].status].filter(Boolean);
    bar.hidden = !parts.length;
    const summary = action(parts.join("  ·  ") || "Check activity",open);
    summary.title = "See this conversation’s tasks and latest evidence";
    bar.replaceChildren(summary);
    if (panel?.isConnected && !panel.querySelector("textarea")) renderPanel();
  }
  async function refresh() {
    const view = await read();
    if (bar.isConnected || panel?.isConnected) paint(view);
    return view;
  }
  function renderPanel() {
    const content = node("div","chat-work-list");
    const card = (label,title,body) => {
      const row = node("section","chat-work-card");
      row.append(node("span","chat-work-kicker",label),node("strong","",title),node("p","muted",body));
      const tools=node("div","chat-work-actions");
      row.append(tools);
      content.append(row);
      return tools;
    };
    if (data.running) {
      const r = data.running;
      card(r.stopping?"Stopping":"Working", r.title || "Chat reply", "Started "+when(r.started)+" · Reply in this chat.").append(
        action("Stop this reply",async()=>{
          const result=await api.chat("cancel",{id,taskId:r.id});
          if(!result.cancelled)notify("This reply is no longer running.");
          await refresh();
        }));
    }
    if(browser) {
      let site="No page loaded";
      try { site=new URL(browser.url).hostname || site; } catch {}
      const mine=browser.control==="user";
      const controls=card(mine?"You control the browser":"Agent browser",site,
        "Only this agent’s window. Returning control lets the agent read the current page on its next step.");
      const change=async op=>browserChanged(await api.agentBrowser(op,{agentId,windowId:browser.windowId,controlEpoch:browser.controlEpoch}));
      controls.append(action("Watch",()=>change("show")),action(mine?"Return control":"Take over",()=>change(mine?"returnControl":"takeover")));
    }
    for (const row of data.queued.filter(x=>x.state!=="running")) {
      const uncertain = row.state === "uncertain";
      const tools = card(({queued:"Next in this chat",review:"Review before sending",uncertain:"Outcome uncertain"})[row.state],
        row.text, uncertain ? "This request started before interruption. Check the result before sending anything again." :
        row.state==="review" ? "Saved locally. Review any previous action before continuing." : "Runs after the current reply. Revision "+row.revision+".");
      const change = async (op, fields={}) => paint(await api.chat(op,{id,taskId:row.id,revision:row.revision,...fields}));
      if (!uncertain && row.state==="queued") tools.append(action("Edit",async()=>{
        const held=await api.chat("beginQueuedEdit",{id,taskId:row.id,revision:row.revision});
        const current=held.queued.find(item=>item.id===row.id);
        if(!current)return refresh();
        data=held;
        row.revision=current.revision;
        const field=node("textarea","");field.value=row.text;field.maxLength=6000;field.rows=3;
        field.setAttribute("aria-label","Edit follow-up");
        tools.replaceChildren(field,action("Save edit",async()=>{
          await change("editQueued",{text:field.value});renderPanel();
        }),action("Cancel edit",async()=>{await change("editQueued",{text:row.text});renderPanel();}));
        field.title="If the current reply finishes while editing, the follow-up waits for review.";
        field.focus();
      }));
      if (row.state==="review") tools.append(action("Move to composer",async()=>{
        if (!box.isConnected) throw Error("This chat changed. Reopen Work in this chat to move the follow-up.");
        if (box.value.trim()) throw Error("Finish your current draft first.");
        await change("discardQueued");
        box.value=row.text; box.dispatchEvent(new Event("input",{bubbles:true}));panel.close();box.focus();
      }));
      tools.append(action(uncertain?"Dismiss notice":"Remove",()=>change("discardQueued")));
    }
    for (const draft of data.drafts || []) {
      const label = ({draft:"Saved locally", preview:"Review preview", sending:"Sending",
        unconfirmed:"Delivery unconfirmed", unknown:"Check delivery"})[draft.state] || "Review draft";
      const tools = card(label,"Follow-up · Revision "+draft.revision,
        "Review the original draft and its receipt in this chat.");
      tools.append(action("Go to draft",()=>{
        const article = [...document.querySelectorAll("[data-follow-up-id]")].find(el=>el.dataset.followUpId===draft.id);
        if (!article) throw Error("Load earlier messages in this chat to see the draft.");
        panel.close();
        article.tabIndex=-1;
        article.focus({preventScroll:true});
        article.scrollIntoView({block:"center"});
      }));
    }
    for (const s of data.scans) {
      const tools=card("Source watch · "+scanStatus(s,data.worker),s.title,
        [s.last ? s.checked+" of "+s.total+" checked on last run" : "No completed scan", "Last success "+when(s.lastSuccess),
          s.endReason ? "Ended" : s.enabled ? "Next "+when(s.next) : "Paused","Every "+s.interval+" min","This chat",
          !s.endReason && s.endAfterChange && "Ends after a verified change", s.expiresAt && "Limit "+when(s.expiresAt)].filter(Boolean).join(" · "));
      const controls=async(op,params)=>{
        await api.scans(op,{id:s.id,...params});
        await refresh();
      };
      if (s.active) tools.append(action("Stop this run",()=>controls("stopRun",{runId:s.active})));
      if(!s.endReason) tools.append(action(s.enabled?"Pause schedule":"Resume schedule",()=>controls("setEnabled",{enabled:!s.enabled})));
      tools.append(action("History and sources",()=>{panel.close();return showRunDetails(api,"Source scan",s.id);}));
    }
    for (const job of data.activity) {
      const tools=card(job.kind+" · "+job.status,job.title,
        [job.owner,job.model,job.lastActivity && job.lastActivity.label+" "+when(job.lastActivity.at),job.nextCheckAt&&"Next "+when(job.nextCheckAt)].filter(Boolean).join(" · "));
      if (job.kind==="Chat schedule") tools.append(action("Schedule details",()=>{panel.close();return showRunDetails(api,job.kind,job.id.slice(job.kind.length+1));}));
    }
    if (!content.childElementCount) content.append(node("p","muted","No active tasks or saved checks in this conversation."));
    if (data.scans.length) content.append(node("p","muted","Local checks run while Desktop is open and the computer is awake. A heartbeat only confirms the worker is available."));
    const buttons=node("div","chat-work-actions");
    buttons.append(action("Refresh",refresh),action("All work",()=>{panel.close();openWork();}),action("Done",()=>panel.close()));
    content.append(buttons);
    panel.querySelector(".chat-work-list")?.remove();
    panel.append(content);
  }
  async function open() {
    await refresh();
    if (!bar.isConnected || panel?.isConnected) return;
    panel = showDialog("Work in this chat");
    panel.addEventListener("close",()=>{if(bar.isConnected)void refresh().catch(()=>{});},{once:true});
    renderPanel();
  }
  if (id) void refresh().catch(()=>{});
  return {
    refresh,browserChanged,
    async submit(text) {
      if (!id) return false;
      if (statusQuestion.test(text)) {
        await open();
        return true;
      }
      if (!pending) return false;
      if (!data) await refresh();
      const view = await api.chat("queue",{id,text,requestId:crypto.randomUUID(),parentId:data?.running?.id});
      paint(view);
      if (view.queued.some(r=>r.state==="review")) notify("Follow-up saved. Review it in Work in this chat.");
      return true;
    },
  };
}
