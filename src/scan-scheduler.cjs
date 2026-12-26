"use strict";
// Host-owned, read-only scans. A model's prose is never evidence of a running job.
const { randomUUID, createHash } = require("node:crypto");
const net = require("node:net");
const { privateAddress } = require("./web-search.cjs");
const MIN_INTERVAL = 15, MAX_INTERVAL = 1440, MAX_SOURCES = 8, MAX_SCANS = 40;
const clean = (v, n = 600) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const digest = (v) => createHash("sha256").update(v).digest("hex");
const LIFETIME_NOTE = "Checks run while Desktop is running and this computer is awake. They read the sources you choose; they do not scan the entire internet.";

function publicUrl(value) {
  let u;
  try { u = new URL(String(value || "")); } catch { throw Error("Enter a full public https:// source URL."); }
  const h = u.hostname.replace(/^\[|\]$/g, "");
  if (u.protocol !== "https:" || u.username || u.password || u.href.length > 2048 ||
      h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || !h.includes(".") ||
      (net.isIP(h) && privateAddress(h))) throw Error("Use a public web URL without credentials or a local address.");
  u.hash = "";
  return u.href;
}
function normalizeSources(sources) {
  if (!Array.isArray(sources) || !sources.length || sources.length > MAX_SOURCES) throw Error("Choose between 1 and 8 sources or search queries first.");
  const list = sources.map((s) => {
    if (s?.kind === "url") return { kind: "url", url: publicUrl(s.url) };
    if (s?.kind === "search") {
      const query = clean(s.query, 400);
      if (query.length < 3) throw Error("Describe what to search for in at least 3 characters.");
      return { kind: "search", query };
    }
    throw Error("Choose a web page or a search query. Other connectors are not scanned by this schedule.");
  });
  return [...new Map(list.map((s) => [JSON.stringify(s), s])).values()];
}
function interval(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < MIN_INTERVAL || n > MAX_INTERVAL) throw Error("Choose a scan interval from 15 to 1440 minutes.");
  return n;
}
function expiry(value, current = Date.now()) {
  if (value == null || value === "") return null;
  const t = typeof value === "number" ? value : Date.parse(String(value));
  if (!Number.isFinite(t) || t <= current) throw Error("Choose a future watch end time.");
  if (t > current + 365 * 24 * 60 * 60000) throw Error("A watch can run for at most one year.");
  return new Date(t).toISOString();
}
function scanIntent(text) {
  const t = clean(text, 3000);
  if (/^(?:what|why|how|who|when|where|which|is|are|does|do|did|should)\b/i.test(t)) return false;
  return /^(?:(?:can|could|would) you |please |i (?:want|need) (?:you )?to )?(?:monitor|keep (?:checking|watching)|watch (?:this|the|for|https?:)|scan\b[\s\S]*\b(?:every|hourly|daily|24\s*\/\s*7))\b/i.test(t) ||
    /\b(?:check|monitor|watch|scan)\b[\s\S]*\b(?:news|websites?|web pages?|prices?|https?:\/\/)[\s\S]*\b(?:every|hourly|daily|24\s*\/\s*7)\b/i.test(t);
}

function createScanScheduler({ getState, readState, updateState, search, open, canRead = () => true, notify = () => {}, now = () => Date.now() }) {
  const iso = (t = now()) => new Date(t).toISOString();
  const startedAt = iso();
  const active = new Map();
  let lastTickAt = null, closed = false, ticking = false;
  const select = typeof readState === "function" ? readState : (selector) => selector(getState());
  const read = () => select((state) => state.agentScans || []);
  const conversation = (id) => select((state) => state.conversations?.find((c) => c.id === id));
  const find = (id) => read().find((s) => s.id === id);
  const patch = (id, fn) => updateState((st) => { const s = st.agentScans?.find((x) => x.id === id); if (s) return fn(s, st); });
  const sourceKey = (s) => JSON.stringify(s);

  function append(st, id, content, fields = {}) {
    const c = st.conversations?.find((x) => x.id === id);
    if (!c) return;
    c.updated = iso();
    const agent = c.agentId && st.personalAgents?.agents?.find((a) => a.id === c.agentId);
    c.messages.push({ role: "assistant", created: iso(), content, ...(agent ? { agentId: agent.id, agentName: agent.name } : {}), ...fields });
    // Same retention bound as personal-agent check-ins.
    if (c.messages.length > 200) c.messages = c.messages.slice(-200);
  }
  function publishReceipt(st, id, receipt, content, kind) {
    const c = st.conversations?.find((x) => x.id === id);
    const message = c?.messages.find((m) => m.scanReceipt?.runId === receipt.runId);
    if (message) Object.assign(message, { kind, content, scanReceipt: structuredClone(receipt) });
    else append(st, id, content, { kind, scanReceipt: structuredClone(receipt) });
    if (c) c.updated = iso();
  }
  function heartbeat(s) {
    const stale = !lastTickAt || now() - Date.parse(lastTickAt) > 90000;
    return { status: closed ? "stopped" : stale ? "stale" : active.has(s.id) ? "checking" : !s.enabled ? "paused" : s.lastRun && ["failed", "partial", "interrupted"].includes(s.lastRun.status) ? "needs-attention" : "waiting",
      lastTickAt, activeRunId: active.get(s.id)?.runId || null };
  }
  function view(s) {
    // Fingerprints and raw state are local implementation details, not renderer inputs.
    const { baseline, activeRun, history: storedHistory, ...rest } = s;
    const history = (storedHistory || []).slice(0, 10);
    const last = s.lastRun || history[0] || null;
    const coverage = last?.coverage || (last ? { checked: (last.sources || []).filter((x) => x.status === "checked").length, total: (last.sources || []).length, failed: (last.sources || []).filter((x) => x.status === "failed").length } : null);
    return { ...structuredClone(rest), endAfterChange: s.endAfterChange === true, expiresAt: s.expiresAt || null, endReason: s.endReason || null,
      ended: Boolean(s.endReason || last?.status === "expired"), revision: Number.isInteger(s.revision) ? s.revision : 1, history, coverage,
      nextAt: s.enabled && s.next && (!s.expiresAt || s.next<Date.parse(s.expiresAt)) ? iso(s.next) : null, heartbeat: heartbeat(s), destination: { kind: "chat", conversationId: s.conversationId }, model: last?.model || null };
  }
  function snapshot() {
    const scans = read().map(view);
    const agents = select((state) => state.personalAgents?.agents || []);
    const heartbeats = agents.map((a) => {
      const owned = scans.filter((s) => s.agentId === a.id);
      const enabled = owned.filter((s) => s.enabled);
      const lastSuccessAt = owned.map((s) => s.lastSuccessAt).filter(Boolean).sort().at(-1) || null;
      const status = closed ? "stopped" : !lastTickAt || now() - Date.parse(lastTickAt) > 90000 ? "stale" : owned.some((s) => s.heartbeat.status === "checking") ? "checking" : owned.some((s) => s.heartbeat.status === "needs-attention") ? "needs-attention" : enabled.length ? "waiting" : "idle";
      return { agentId: a.id, name: a.name, conversationId: a.conversationId, status, lastTickAt, lastSuccessAt,
        nextAt: enabled.map((s) => s.nextAt).filter(Boolean).sort()[0] || null, scanCount: owned.length };
    });
    return { scans, heartbeats, runtime: { startedAt, lastTickAt, status: closed ? "stopped" : !lastTickAt || now() - Date.parse(lastTickAt) > 90000 ? "stale" : "running" }, note: LIFETIME_NOTE };
  }
  // A prior process cannot leave a job falsely labelled as running.
  for (const s of read().filter((x) => x.activeRun)) {
    patch(s.id, (x, st) => {
      const receipt = { scanId: x.id, runId: x.activeRun.runId, requestId: x.activeRun.requestId || randomUUID(), status: "interrupted", startedAt: x.activeRun.startedAt,
        completedAt: iso(), sources: [], changes: [], coverage:{checked:0,total:x.sources?.length||0,failed:0}, error: "Desktop stopped before this scan finished. No completed check is claimed.", nextAt: x.enabled ? iso(now() + x.intervalMinutes * 60000) : null };
      x.lastRun = receipt; x.history = [receipt, ...(x.history || [])].slice(0, 10); x.activeRun = null;
      x.next = now() + x.intervalMinutes * 60000;
      publishReceipt(st, x.conversationId, receipt, receipt.error, "scan-result");
    });
  }

  function create(p) {
    if (closed) throw Error("The scan scheduler is stopped.");
    const c = conversation(p.conversationId);
    if (!c || c.roomId || c.agentInbox) throw Error("Choose a personal-agent chat for the scan.");
    if (p.draftId) {
      const old = read().find((s) => s.draftId === p.draftId && s.conversationId === c.id);
      if (old) return view(old);
      if (!c.messages.some((m) => m.kind === "scan-offer" && m.scanOffer?.draftId === p.draftId)) throw Error("That scan proposal is no longer in this chat.");
    }
    const prompt = clean(p.prompt);
    if (prompt.length < 4) throw Error("Describe what to monitor.");
    const sources = normalizeSources(p.sources), intervalMinutes = interval(p.intervalMinutes);
    for (const source of sources) if (!canRead(c.id, source.kind === "url" ? "web.open" : "web.search")) throw Error("Enable this agent's required web tools before scheduling a scan.");
    const expiresAt = expiry(p.expiresAt, now());
    const scan = { id: randomUUID(), conversationId: c.id, agentId: c.agentId || null, prompt, sources, intervalMinutes,
      enabled: true, endAfterChange: p.endAfterChange === true, expiresAt, revision: 1, createdAt: iso(), next: now() + intervalMinutes * 60000, history: [], baseline: {}, ...(p.draftId ? { draftId: p.draftId } : {}) };
    updateState((st) => {
      st.agentScans ??= [];
      if (st.agentScans.length >= MAX_SCANS) throw Error("Remove a scan before adding another (limit 40).");
      st.agentScans.unshift(scan);
      const chat = st.conversations.find((x) => x.id === c.id);
      const offer = p.draftId ? chat.messages.find((m) => m.scanOffer?.draftId === p.draftId) : null;
      if (offer) offer.scanOffer.scanId = scan.id;
      append(st, c.id, `Scan saved: ${prompt}. Every ${intervalMinutes} minutes across ${sources.length} selected source(s). The first check has not finished yet. ${LIFETIME_NOTE}`, { kind: "scan-saved", scanId: scan.id });
    });
    notify({ conversationId: c.id });
    return view(scan);
  }

  async function run(id, { manual = false, requestId = null, expectedRevision = null } = {}) {
    const s = find(id);
    if (closed || !s) throw Error("That scan is unavailable.");
    if (s.endReason || s.lastRun?.status === "expired") return {...structuredClone(s.lastRun || view(s)),replayed:true};
    const revision = Number.isInteger(s.revision) ? s.revision : 1;
    if (s.expiresAt && Date.parse(s.expiresAt) <= now()) {
      if(active.has(id))return {...s.activeRun,status:"checking",replayed:true};
      return expire(id);
    }
    if (manual && requestId) {
      if (s.activeRun?.requestId===requestId) return {...s.activeRun,status:"checking",replayed:true};
      const previous = [s.lastRun, ...(s.history || [])].find((run) => run?.requestId === requestId);
      if (previous) return { ...structuredClone(previous), replayed: true };
    }
    if (manual && expectedRevision != null && Number(expectedRevision) !== revision) throw Error("This scan changed. Refresh it before running again.");
    if (!s.enabled) throw Error("Resume the scan before running it.");
    if (active.has(id)) throw Error("This scan is already checking its sources.");
    if (active.size >= 2) throw Error("Two scans are already running. Try again when one finishes.");
    if (!conversation(s.conversationId)) throw Error("That scan's chat was removed.");
    const runId = randomUUID(), began = iso();
    const token = { controller: new AbortController(), runId, requestId: requestId || randomUUID(), revision, cancelled: false, stopRequested: false, removed: false, conversationId: s.conversationId };
    active.set(id, token);
    const receipt = { scanId: id, runId, requestId: token.requestId, revision, status: "checking", startedAt: began, completedAt: null, sources: [], changes: [], manual, destination: { kind: "chat", conversationId: s.conversationId }, model: null };
    if (!manual && s.next && now()-s.next >= s.intervalMinutes*60000)
      receipt.delayNote="Missed checks were combined into one run when the worker became available.";
    token.receipt = receipt;
    const baseline = structuredClone(s.baseline || {});
    const isCancelled = () => closed || token.cancelled || !find(id)?.enabled || (find(id)?.expiresAt && Date.parse(find(id).expiresAt) <= now());
    try {
      patch(id, (x, st) => { x.activeRun = { runId, requestId: token.requestId, startedAt: began }; publishReceipt(st, s.conversationId, receipt, "Checking selected sources…", "scan-progress"); });
      notify({ conversationId: s.conversationId });
      for (const source of s.sources) {
        if (isCancelled()) break;
        const row = { ...source, status: "checking", results: [] };
        receipt.sources.push(row);
        patch(id, (_x, st) => publishReceipt(st, s.conversationId, receipt, "Reading " + (source.url || "search results for “" + source.query + "”") + "…", "scan-progress"));
        notify({ conversationId: s.conversationId });
        try {
          // Recheck permissions at each operation, including after an agent is edited.
          const tool = source.kind === "url" ? "web.open" : "web.search";
          if (!canRead(s.conversationId, tool)) throw Error("This agent's web tool permission was removed.");
          const value = source.kind === "url" ? await open({ url: source.url, signal: token.controller.signal }) : await search({ query: source.query, limit: 8, recency: "day" });
          if (isCancelled()) break;
          let items;
          if (source.kind === "url") {
            if (!String(value?.text || "").trim()) throw Error("The source returned no readable text.");
            items = [{ title: clean(value.title, 300) || source.url, url: publicUrl(value.url || source.url), snippet: clean(value.text, 500), fingerprint: digest(clean(value.text, 20000)) }];
          } else {
            if (!Array.isArray(value?.results)) throw Error("The search provider returned an invalid result.");
            items = value.results.slice(0, 8).flatMap((r) => {
              try { return [{ title: clean(r.title, 300), url: publicUrl(r.url), snippet: clean(r.snippet, 500), fingerprint: digest(clean(r.title, 300) + "\n" + clean(r.snippet, 500)) }]; } catch { return []; }
            });
          }
          const key = sourceKey(source), previous = baseline[key];
          for (const item of items) if (previous && previous[item.url] !== item.fingerprint) receipt.changes.push({ title: item.title, url: item.url, kind: previous[item.url] ? "updated" : "new" });
          baseline[key] = Object.fromEntries(items.map((item) => [item.url, item.fingerprint]));
          row.status = "checked"; row.baseline = !previous; row.backend = clean(value.backend, 80);
          row.results = items.map(({ fingerprint, ...item }) => item);
        } catch {
          if (isCancelled()) break;
          // Provider errors may contain query strings or credentials. Keep the public receipt bounded.
          row.error = "Could not check this source. Check the agent's web permissions, network and Web search connection, then retry.";
          row.status = "failed";
        }
        patch(id, (_x, st) => publishReceipt(st, s.conversationId, receipt, "Checked " + receipt.sources.filter((r) => r.status === "checked").length + " of " + s.sources.length + " selected sources…", "scan-progress"));
        notify({ conversationId: s.conversationId });
      }
      const passed = receipt.sources.filter((r) => r.status === "checked").length;
      const expiredDuringRun = Boolean(find(id)?.expiresAt && Date.parse(find(id).expiresAt) <= now());
      receipt.status = expiredDuringRun ? "expired" : isCancelled() ? "cancelled" : !passed ? "failed" : passed < s.sources.length ? "partial" : receipt.sources.every((r) => r.baseline) ? "baseline" : receipt.changes.length ? "changed" : "unchanged";
      if (receipt.status === "expired") { receipt.error = "Watch reached its configured time limit before this check completed. No completed check is claimed."; for (const row of receipt.sources) if (row.status === "checking") row.status = "expired"; }
      if (receipt.status === "cancelled") { receipt.stopRequested = token.stopRequested === true; for (const row of receipt.sources) if (row.status === "checking") row.status = "cancelled"; }
      receipt.changes = receipt.changes.slice(0, 64);
      receipt.completedAt = iso();
      if (token.removed) return receipt;
      patch(id, (x, st) => {
        x.activeRun = null;
        const expired = x.expiresAt && Date.parse(x.expiresAt) <= now();
        const endedForChange = x.endAfterChange && receipt.status === "changed";
        if (expired || endedForChange || receipt.status === "expired") { x.enabled = false; x.next = null; x.endReason = expired || receipt.status === "expired" ? "time-limit" : "first-verified-change"; }
        else if (!(manual && token.stopRequested && x.next>now())) x.next = now() + x.intervalMinutes * 60000;
        receipt.endReason = x.endReason || null;
        receipt.nextAt = x.enabled && (!x.expiresAt || x.next<Date.parse(x.expiresAt)) ? iso(x.next) : null;
        receipt.coverage = { checked: passed, total: s.sources.length, failed: receipt.sources.filter((r) => r.status === "failed").length };
        // A partial check must not consume the first change before a complete comparison.
        if (["baseline","changed","unchanged"].includes(receipt.status)) x.baseline = baseline;
        if (["baseline", "changed", "unchanged"].includes(receipt.status)) x.lastSuccessAt = receipt.completedAt;
        x.lastRun = receipt; x.history = [receipt, ...(x.history || [])].slice(0, 10); x.revision = (Number.isInteger(x.revision) ? x.revision : 1) + 1;
        const summary = { baseline: "First scan completed. A baseline is saved for future comparisons.", changed: `${receipt.changes.length} new or changed result(s) found.`, unchanged: "Scan completed. No changes found in the selected results.", partial: "Scan incomplete: some sources could not be checked.", failed: "Scan failed: no source was successfully checked.", cancelled: "Scan stopped. No completed check is claimed.", expired: "Scan reached its time limit. No completed check is claimed." }[receipt.status];
        publishReceipt(st, s.conversationId, receipt, `${summary} Checked ${passed} of ${s.sources.length} selected source(s).`, "scan-result");
      });
      notify({ conversationId: s.conversationId, title: ["changed", "partial", "failed"].includes(receipt.status) ? "Scheduled scan: " + receipt.status : undefined,
        body: receipt.status === "changed" ? `${receipt.changes.length} new or changed results in ${s.prompt}` : "Open the chat for sources and the scan receipt." });
      return receipt;
    } finally { active.delete(id); }
  }
  function expire(id) {
    const s = find(id);
    if (!s || s.endReason === "time-limit" || s.lastRun?.status === "expired") return s ? structuredClone(s.lastRun || view(s)) : null;
    const receipt = { scanId: s.id, runId: randomUUID(), requestId: randomUUID(), status: "expired", startedAt: null, completedAt: iso(), sources: [], changes: [], coverage: { checked: 0, total: s.sources?.length || 0, failed: 0 }, error: "Watch ended at its configured time limit. No check was run.", endReason: "time-limit", nextAt: null, destination: { kind: "chat", conversationId: s.conversationId } };
    patch(id, (x, st) => { x.enabled = false; x.next = null; x.endReason = "time-limit"; x.activeRun = null; x.lastRun = receipt; x.history = [receipt, ...(x.history || [])].slice(0, 10); x.revision = (Number.isInteger(x.revision) ? x.revision : 1) + 1; publishReceipt(st, x.conversationId, receipt, receipt.error, "scan-result"); });
    notify({ conversationId: s.conversationId });
    return structuredClone(receipt);
  }
  async function tick() {
    if (closed) return [];
    // Pulse before the overlap guard: liveness does not imply successful web work.
    lastTickAt = iso();
    if (ticking) return [];
    ticking = true;
    const done = [];
    try {
      // Coalesce missed intervals into one read, never replay a burst after sleep.
      for (const s of read()) {
        if (s.enabled && s.expiresAt && Date.parse(s.expiresAt) <= now() && !active.has(s.id)) { expire(s.id); continue; }
        if (!(s.enabled && s.next <= now() && !active.has(s.id) && active.size < 2)) continue;
        if (!conversation(s.conversationId)) { patch(s.id, (x) => { x.enabled = false; }); continue; }
        done.push(await run(s.id).catch(() => ({ scanId: s.id, status: "failed" })));
      }
    } finally { ticking = false; }
    return done;
  }

  function handleMessage(id, text) {
    const c = conversation(id), t = clean(text, 3000);
    if (!c) return null;
    const status = /^(?:are you (?:doing anything|monitoring|working|checking)|what are you (?:doing|monitoring|checking)|(?:show|check) (?:my |your )?(?:scan|heartbeat|monitoring) status|when (?:is|was) (?:the )?next (?:scan|check))/i.test(t);
    const stop = /^(?:stop|pause) (?:the |my |all )?(?:scans?|monitoring|watching)\b/i.test(t);
    if (status || stop) {
      const owned = read().filter((s) => s.conversationId === id);
      if (stop) for (const s of owned) { cancel(active.get(s.id)); patch(s.id, (x) => { x.enabled = false; }); }
      const message = stop ? `Paused ${owned.length} scan(s).` : !owned.length ? "There is no saved scan in this chat. I am not monitoring sources in the background. Tell me what to monitor, then choose sources and confirm a schedule." : owned.map((s) => {
        const v = view(s);
        return `${s.prompt}: ${v.heartbeat.status}. Last completed check: ${s.lastSuccessAt || "none"}. Latest attempt: ${s.lastRun?.status || "not run"}. Next: ${v.nextAt || "paused"}. Sources: ${s.sources.map((r) => r.url || r.query).join("; ")}.`;
      }).join("\n\n");
      updateState((st) => { st.conversations.find((x) => x.id === id).messages.push({ role: "user", content: t, created: iso() }); append(st, id, "Scheduled scans: " + message + "\n\n" + LIFETIME_NOTE, { kind: "scan-status" }); });
      return conversation(id);
    }
    if (!scanIntent(t)) return null;
    const m = /\bevery\s+(?:(\d+)\s+)?(minutes?|hours?)\b|\bhourly\b/i.exec(t);
    const candidate = m ? Number(m[1] || 1) * (/minute/i.test(m[2] || "") ? 1 : 60) : 60;
    const urls = [...t.matchAll(/https?:\/\/[^\s<>]+/gi)].slice(0, MAX_SOURCES).flatMap((m) => { try { return [{ kind: "url", url: publicUrl(m[0].replace(/[.,;!?]+$/, "")) }]; } catch { return []; } });
    const scanOffer = { draftId: randomUUID(), prompt: clean(t), intervalMinutes: candidate >= MIN_INTERVAL && candidate <= MAX_INTERVAL ? candidate : 60, sources: urls };
    updateState((st) => {
      const chat = st.conversations.find((x) => x.id === id);
      if (!chat.messages.length) chat.title = clean(t, 62);
      chat.messages.push({ role: "user", content: t, created: iso() });
      append(st, id, "What sources should I check, and how often? Add public web addresses or specific search queries below, then confirm Save & start. Nothing is running yet. The suggested interval is editable (15 minutes to 24 hours). " + LIFETIME_NOTE, { kind: "scan-offer", scanOffer });
    });
    return conversation(id);
  }
  async function rpc(action, p = {}) {
    if (action === "list") return snapshot();
    if (action === "create") return create(p);
    if (action === "runNow") return run(String(p.id || ""), { manual: true, requestId: p.requestId ? clean(p.requestId, 120) : null, expectedRevision: p.expectedRevision });
    if (action === "setLimits") {
      const id = String(p.id || ""), s = find(id); if (!s) throw Error("That scan was removed.");
      if (s.endReason || s.lastRun?.status === "expired" || (s.expiresAt && Date.parse(s.expiresAt)<=now())) throw Error("This watch ended. Create a new watch to start again.");
      if (active.has(id)) throw Error("Wait for this check to finish before changing its limits.");
      if (p.expectedRevision != null && Number(p.expectedRevision) !== (Number.isInteger(s.revision) ? s.revision : 1)) throw Error("This watch changed. Refresh it before saving limits.");
      const expiresAt = expiry(p.expiresAt, now());
      patch(id, (x) => { x.endAfterChange = p.endAfterChange === true; x.expiresAt = expiresAt; x.revision = (Number.isInteger(x.revision) ? x.revision : 1) + 1; });
      return view(find(id));
    }
    if (action === "stopRun") {
      const token = active.get(String(p.id || ""));
      if (token && (!p.runId || p.runId === token.runId)) { token.stopRequested = true; cancel(token); }
      return snapshot();
    }
    if (action === "setEnabled") {
      if (!find(p.id)) throw Error("That scan was removed.");
      if (p.enabled === true && (find(p.id)?.endReason || find(p.id)?.lastRun?.status === "expired" || Date.parse(find(p.id)?.expiresAt)<=now())) throw Error("This watch ended. Create a new watch to start again.");
      cancel(active.get(p.id));
      patch(p.id, (x) => { x.enabled = p.enabled === true; x.revision = (Number.isInteger(x.revision) ? x.revision : 1) + 1; if (x.enabled) x.next = now() + x.intervalMinutes * 60000; });
      return snapshot();
    }
    if (action === "remove") {
      const token = active.get(p.id);
      if (token) {
        cancel(token);
        token.removed = true;
        const receipt = token.receipt;
        receipt.status = "cancelled";
        receipt.completedAt = iso();
        receipt.nextAt = null;
        for (const row of receipt.sources) if (row.status === "checking") row.status = "cancelled";
        updateState((st) => publishReceipt(st, token.conversationId, receipt, "Scan removed while checking. No completed check is claimed.", "scan-result"));
      }
      updateState((st) => { st.agentScans = (st.agentScans || []).filter((s) => s.id !== p.id); });
      return snapshot();
    }
    throw Error("Unknown scan scheduler action.");
  }
  function cancel(token) { if (token) { token.cancelled = true; token.controller.abort(); } }
  return { rpc, tick, handleMessage, snapshot, runtime:()=>({lastTickAt,status:closed?"stopped":!lastTickAt||now()-Date.parse(lastTickAt)>90000?"stale":"running"}), close: () => { closed = true; for (const token of active.values()) cancel(token); } };
}
module.exports = { createScanScheduler, scanIntent, normalizeSources, MIN_INTERVAL, MAX_INTERVAL };
