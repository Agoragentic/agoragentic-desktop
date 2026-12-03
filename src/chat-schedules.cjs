"use strict";
// Schedules from chat, after n8n's Nod. Say "check my inbox every weekday at 8" and the reply offers to schedule it,
// with Run now and a projected monthly cost. After a one-off check ("any new emails?"), the reply offers to repeat it.
// Ideas come from requests you've made on several different days. A scheduled run sends its prompt into the same chat,
// marked as scheduled: it is not counted as your fresh words, so a tool that asks first still asks you.
const { randomUUID } = require("node:crypto");

const MAX = 40, HISTORY = 10, CATCH_UP_MS = 6 * 3600000;
const MIN_INTERVAL_MINUTES = 15, MAX_INTERVAL_MINUTES = 24 * 60;
const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const clean = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);

// "every weekday at 8", "daily at 7:30am", "every monday and thursday at 9 pm", "each morning at 6", "every day", or "every 30 minutes".
function parseSchedule(text) {
  const t = String(text || "");
  // Questions about schedules ("what is a daily standup?", "how often should I …") aren't requests to schedule.
  if (/^\s*(?:what|why|how|who|when|where|which|is|are|does|do|did|should)\b/i.test(t)) return null;
  const intervalMatch = /\b(?:every|each)\s+(\d+)?\s*(minutes?|mins?|hours?|hrs?)\b/i.exec(t);
  const hourlyMatch = /\b(?:hourly)\b/i.exec(t);
  const interval = intervalMatch || (hourlyMatch ? Object.assign(["hourly", "1", "hour"], { index: hourlyMatch.index }) : null);
  if (interval) {
    const amount = Number(interval[1] || 1), unit = interval[2].toLowerCase();
    const intervalMinutes = amount * (/^hour/.test(unit) || /^hr/.test(unit) ? 60 : 1);
    if (!Number.isInteger(amount) || amount < 1 || intervalMinutes < MIN_INTERVAL_MINUTES || intervalMinutes > MAX_INTERVAL_MINUTES)
      return null;
    const prompt = clean((t.slice(0, interval.index) + " " + t.slice(interval.index + interval[0].length)).replace(/\s+([,.?!])/g, "$1").replace(/^[,.\s-]+|[,\s.-]+$/g, ""), 600);
    return { kind: "interval", intervalMinutes, prompt };
  }
  const re = /\b(?:every|each)\s+(weekday|weekdays|work ?day|day|morning|evening|night|week|(?:(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)s?(?:\s*(?:,|and|&)\s*)?)+)\b(?:\s+(?:at|@)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?)?|\b(daily|weekdays|nightly)\s+(?:at|@)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i;
  const m = re.exec(t);
  if (!m) return null;
  const word = (m[1] || m[5] || "").toLowerCase();
  let hour = m[2] ?? m[6], minute = m[3] ?? m[7], ampm = (m[4] || m[8] || "").toLowerCase().replace(/\./g, "");
  let kind = "daily", weekdays = [];
  if (/^(weekday|weekdays|work ?day)$/.test(word)) { kind = "weekdays"; weekdays = [1, 2, 3, 4, 5]; }
  else if (word === "week") { kind = "weekly"; weekdays = [1]; }
  else if (DAYS.some((d) => word.includes(d))) { kind = "weekly"; weekdays = DAYS.map((d, i) => (word.includes(d) ? i : -1)).filter((i) => i >= 0); }
  let h = hour != null ? Number(hour) : word === "morning" ? 8 : word === "evening" ? 18 : word === "night" || word === "nightly" ? 21 : 8;
  const min = minute != null ? Number(minute) : 0;
  if (ampm === "pm" && h < 12) h += 12;
  if (ampm === "am" && h === 12) h = 0;
  if (!(h >= 0 && h <= 23 && min >= 0 && min <= 59)) return null;
  const prompt = clean((t.slice(0, m.index) + " " + t.slice(m.index + m[0].length)).replace(/\s+([,.?!])/g, "$1").replace(/^[,.\s-]+|[,.\s-]+$/g, ""), 600);
  return { kind, hour: h, minute: min, weekdays, prompt };
}

function describe(s) {
  if (s.kind === "interval") {
    const n = Number(s.intervalMinutes);
    return n % 60 === 0 ? "every " + (n / 60) + " hour" + (n === 60 ? "" : "s") : "every " + n + " minutes";
  }
  const time = new Date(2000, 0, 1, s.hour, s.minute).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  if (s.kind === "weekdays") return "every weekday at " + time;
  if (s.kind === "weekly") return "every " + s.weekdays.map((d) => DAYS[d][0].toUpperCase() + DAYS[d].slice(1)).join(" and ") + " at " + time;
  return "every day at " + time;
}
function runsPerMonth(s) {
  if (s.kind === "interval") return Math.round((30 * 24 * 60) / s.intervalMinutes);
  return s.kind === "weekdays" ? 22 : s.kind === "weekly" ? Math.round(s.weekdays.length * 4.35) : 30;
}
function nextRun(s, from) {
  if (s.kind === "interval") return from + s.intervalMinutes * 60000;
  const d = new Date(from);
  d.setSeconds(0, 0); d.setHours(s.hour, s.minute);
  for (let i = 0; i < 9; i++) {
    const ok = s.kind === "daily" || s.weekdays.includes(d.getDay());
    if (ok && d.getTime() > from) return d.getTime();
    d.setDate(d.getDate() + 1); d.setHours(s.hour, s.minute, 0, 0);
  }
  return null;
}

// One-off checks worth offering to repeat.
const CHECK = /^(?:can you |please |could you )?(?:check|look at|summari[sz]e|review|scan|any(?:thing)? new|what'?s new|what'?s on|catch me up|brief me)\b[\s\S]{0,140}\b(?:inbox|e-?mails?|mail|calendar|schedule|news|github|pull requests?|prs|issues|notion|slack|messages|tasks|weather|prices?|status)\b/i;

function createChatSchedules({ getState, updateState, send, estimateCost = () => 0, now = () => Date.now() }) {
  const read = () => getState().chatSchedules || [];
  const iso = (t = now()) => new Date(t).toISOString();
  let running = false;
  const runningJobs = new Set();

  // A process can stop between persisting "running" and the send result. Keep
  // the next slot intact and expose that the previous attempt was interrupted.
  if (read().some((s) => s.lastRun?.result === "running")) updateState((st) => {
    for (const s of st.chatSchedules || []) if (s.lastRun?.result === "running") {
      s.lastRun = { ...s.lastRun, result: "interrupted", error: "Desktop stopped before the scheduled response was observed." };
      s.history = [s.lastRun, ...(s.history || [])].slice(0, HISTORY);
    }
  });

  const unsupportedRecurrence = (text) => {
    const t = String(text || "");
    return /\b24\s*\/\s*7\b/i.test(t) ||
      (/\b(?:every|each|daily|weekdays?|nightly|hourly)\b/i.test(t) && !parseSchedule(t));
  };

  function offerFor(text) {
    const parsed = parseSchedule(text);
    if (parsed && parsed.prompt.length >= 4) return { ...parsed, label: describe(parsed), explicit: true, perMonth: runsPerMonth(parsed) };
    if (unsupportedRecurrence(text)) return null;
    if (CHECK.test(String(text || "").trim())) { const s = { kind: "weekdays", hour: 8, minute: 0, weekdays: [1, 2, 3, 4, 5], prompt: clean(text, 600) }; return { ...s, label: describe(s), explicit: false, perMonth: runsPerMonth(s) }; }
    return null;
  }
  function projected(s, conversationId) {
    const per = estimateCost(conversationId);
    return { runsPerMonth: runsPerMonth(s), perRun: per, perMonth: Math.round(per * runsPerMonth(s) * 100) / 100 };
  }

  function create({ conversationId, prompt, kind, hour, minute = 0, weekdays = [], intervalMinutes }) {
    prompt = clean(prompt, 600);
    if (prompt.length < 4) throw Error("Say what to do on the schedule.");
    if (!["daily", "weekdays", "weekly", "interval"].includes(kind)) throw Error("Choose daily, weekdays, weekly or interval.");
    hour = Number(hour); minute = Number(minute);
    if (kind === "interval") {
      intervalMinutes = Number(intervalMinutes);
      if (!(Number.isInteger(intervalMinutes) && intervalMinutes >= MIN_INTERVAL_MINUTES && intervalMinutes <= MAX_INTERVAL_MINUTES)) throw Error("Choose an interval from 15 minutes to 24 hours.");
      if (!(getState().conversations || []).some((c) => c.id === conversationId)) throw Error("That chat is gone.");
      const s = { id: randomUUID(), conversationId, prompt, kind, intervalMinutes, enabled: true, created: iso(), history: [] };
      s.next = nextRun(s, now());
      updateState((st) => { st.chatSchedules ??= []; if (st.chatSchedules.length >= MAX) throw Error("Remove a schedule before adding another (limit " + MAX + ")."); st.chatSchedules.unshift(s); });
      return view(s);
    }
    if (!(Number.isInteger(hour) && hour >= 0 && hour <= 23 && Number.isInteger(minute) && minute >= 0 && minute <= 59)) throw Error("Choose a time.");
    weekdays = kind === "weekdays" ? [1, 2, 3, 4, 5] : kind === "weekly" ? [...new Set((weekdays || []).map(Number).filter((d) => d >= 0 && d <= 6))].sort() : [];
    if (kind === "weekly" && !weekdays.length) throw Error("Choose at least one day.");
    if (!(getState().conversations || []).some((c) => c.id === conversationId)) throw Error("That chat is gone.");
    const s = { id: randomUUID(), conversationId, prompt, kind, hour, minute, weekdays, enabled: true, created: iso(), history: [] };
    s.next = nextRun(s, now());
    updateState((st) => { st.chatSchedules ??= []; if (st.chatSchedules.length >= MAX) throw Error("Remove a schedule before adding another (limit " + MAX + ")."); st.chatSchedules.unshift(s); });
    return view(s);
  }
  function view(s) { return { ...s, label: describe(s), cost: projected(s, s.conversationId), nextAt: s.next ? iso(s.next) : null }; }

  // The chat adapter may return either a direct status or the persisted
  // assistant message. Keep tool-level uncertainty visible without treating
  // an approval wait as a failure or silently retrying an effect.
  function responseOutcome(response) {
    const direct = response && typeof response === "object" ? (response.status || response.result) : null;
    const message = response?.messages?.at?.(-1) || response?.message || response?.assistant;
    const receipts = response?.toolReceipts || message?.toolReceipts || response?.receipt?.toolReceipts || [];
    if (Array.isArray(receipts) && receipts.length) {
      const states = receipts.map((row) => String(row?.status || row?.state || "").toLowerCase());
      if (states.some((state) => ["unknown", "unconfirmed", "requested"].includes(state))) return "unconfirmed";
      if (states.some((state) => ["awaiting-approval", "approval_required", "pending_approval", "waiting for approval"].includes(state))) return "waiting-approval";
      if (states.some((state) => ["failed", "error", "rejected"].includes(state))) return "failed";
      return "responded";
    }
    return ["verified", "responded", "unverified", "failed", "unconfirmed", "waiting-approval"].includes(direct) ? direct : "responded";
  }

  async function runOne(id, { manual = false } = {}) {
    const s = read().find((x) => x.id === id);
    if (!s) throw Error("That schedule is gone.");
    if (runningJobs.has(id)) return { result: "busy", error: "A run is already in progress." };
    runningJobs.add(id);
    const resuming = s.lastRun?.result === "waiting-memory" && s.lastRun?.resourceWait?.phase === "before-inference";
    const started = resuming ? s.lastRun.at : iso();
    const runId = resuming && s.lastRun.runId ? s.lastRun.runId : randomUUID();
    let result = "responded", error = null;
    try {
    updateState((st) => { const x = (st.chatSchedules || []).find((y) => y.id === id); if (x) x.lastRun = { at: started, result: "running", manual, runId }; });
    try {
      const response = await send(s.conversationId, s.prompt, s.id, { runId });
      result = responseOutcome(response);
    }
    catch (e) {
      if (e?.code === "DESKTOP_RESOURCE_RESTART" && read().find(x => x.id === id)?.lastRun?.result === "waiting-memory")
        return { result: "waiting-memory", runId };
      result = "failed"; error = clean(e?.message || e, 240);
      updateState((st) => { const c = (st.conversations || []).find((x) => x.id === s.conversationId); if (c) c.lastFailure = { at: started, reason: error }; });
    }
      updateState((st) => {
        const x = (st.chatSchedules || []).find((y) => y.id === id); if (!x) return;
        x.lastRun = { at: started, result, ...(error ? { error } : {}), manual, runId };
        x.history = [x.lastRun, ...(x.history || [])].slice(0, HISTORY);
        if (["unconfirmed", "waiting-approval"].includes(result)) {
          x.enabled = false;
          x.pauseReason = result === "waiting-approval"
            ? "Paused: an action is waiting for your approval. Resume explicitly after reviewing it."
            : "Paused: a tool outcome is unconfirmed. Verify the affected source before resuming.";
        } else if (!manual) x.next = nextRun(x, now());
      });
    } finally { runningJobs.delete(id); }
    return { result, error };
  }
  // Every minute: run what's due. A run missed while the app was closed runs once if it's under six hours late.
  async function tick() {
    if (running) return [];
    running = true;
    const done = [];
    try {
      for (const s of read()) {
        const waiting = s.lastRun?.result === "waiting-memory" && s.lastRun?.resourceWait?.phase === "before-inference";
        if (!s.enabled || (!waiting && (!s.next || s.next > now()))) continue;
        if (!waiting && now() - s.next > CATCH_UP_MS) { updateState((st) => { const x = st.chatSchedules.find((y) => y.id === s.id); if (x) { x.next = nextRun(x, now()); x.lastRun = { at: iso(), result: "skipped", error: "Desktop was closed at the scheduled time." }; x.history = [x.lastRun, ...(x.history || [])].slice(0, HISTORY); } }); continue; }
        done.push({ id: s.id, conversationId: s.conversationId, ...(await runOne(s.id)) });
      }
    } finally { running = false; }
    return done;
  }

  // Requests you made on two or more different days that aren't scheduled yet.
  function ideas() {
    const groups = new Map();
    const key = (t) => t.toLowerCase().replace(/[^\p{L}\s]/gu, " ").split(/\s+/).filter(Boolean).slice(0, 5).join(" ");
    for (const c of getState().conversations || []) for (const m of c.messages || []) {
      if (m.role !== "user" || m.kind || m.source || typeof m.content !== "string" || !m.created) continue;
      if (!CHECK.test(m.content.trim())) continue;
      const k = key(m.content); if (k.split(" ").length < 2) continue;
      const g = groups.get(k) || { prompt: clean(m.content, 300), conversationId: c.id, days: new Set() };
      g.days.add(m.created.slice(0, 10)); groups.set(k, g);
    }
    const scheduled = new Set(read().map((s) => key(s.prompt)));
    return [...groups.entries()].filter(([k, g]) => g.days.size >= 2 && !scheduled.has(k)).map(([, g]) => ({ prompt: g.prompt, conversationId: g.conversationId, days: g.days.size, suggestion: "every weekday at 8:00 AM" })).slice(0, 6);
  }

  async function rpc(action, p = {}) {
    if (action === "list") return { schedules: read().map(view), ideas: ideas() };
    if (action === "offer") { const o = offerFor(p.text); return o ? { ...o, cost: projected(o, p.conversationId) } : null; }
    if (action === "create") return create({ conversationId: String(p.conversationId || ""), prompt: p.prompt, kind: p.kind, hour: p.hour, minute: p.minute, weekdays: p.weekdays, intervalMinutes: p.intervalMinutes });
    if (action === "runNow") return runOne(String(p.id || ""), { manual: true });
    if (action === "setEnabled") { updateState((st) => { const x = (st.chatSchedules || []).find((y) => y.id === p.id); if (!x) throw Error("That schedule is gone."); x.enabled = p.enabled !== false; if (x.enabled) { x.next = nextRun(x, now()); delete x.pauseReason; } }); return rpc("list"); }
    if (action === "remove") { updateState((st) => { st.chatSchedules = (st.chatSchedules || []).filter((x) => x.id !== p.id); }); return rpc("list"); }
    throw Error("Unknown schedule action.");
  }
  return { rpc, tick, offerFor, ideas, responseOutcome };
}

module.exports = { createChatSchedules, parseSchedule, nextRun, describe };
