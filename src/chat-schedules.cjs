"use strict";
// Schedules from chat, after n8n's Nod. Say "check my inbox every weekday at 8" and the reply offers to schedule it,
// with Run now and a projected monthly cost. After a one-off check ("any new emails?"), the reply offers to repeat it.
// Ideas come from requests you've made on several different days. A scheduled run sends its prompt into the same chat,
// marked as scheduled: it is not counted as your fresh words, so a tool that asks first still asks you.
const { randomUUID } = require("node:crypto");

const MAX = 40, HISTORY = 10, CATCH_UP_MS = 6 * 3600000;
const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const clean = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);

// "every weekday at 8", "daily at 7:30am", "every monday and thursday at 9 pm", "each morning at 6", "every day".
function parseSchedule(text) {
  const t = String(text || "");
  // Questions about schedules ("what is a daily standup?", "how often should I …") aren't requests to schedule.
  if (/^\s*(?:what|why|how|who|when|where|which|is|are|does|do|did|should)\b/i.test(t)) return null;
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
  const time = new Date(2000, 0, 1, s.hour, s.minute).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  if (s.kind === "weekdays") return "every weekday at " + time;
  if (s.kind === "weekly") return "every " + s.weekdays.map((d) => DAYS[d][0].toUpperCase() + DAYS[d].slice(1)).join(" and ") + " at " + time;
  return "every day at " + time;
}
function runsPerMonth(s) { return s.kind === "weekdays" ? 22 : s.kind === "weekly" ? Math.round(s.weekdays.length * 4.35) : 30; }
function nextRun(s, from) {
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

  function offerFor(text) {
    const parsed = parseSchedule(text);
    if (parsed && parsed.prompt.length >= 4) return { ...parsed, label: describe(parsed), explicit: true, perMonth: runsPerMonth(parsed) };
    if (CHECK.test(String(text || "").trim())) { const s = { kind: "weekdays", hour: 8, minute: 0, weekdays: [1, 2, 3, 4, 5], prompt: clean(text, 600) }; return { ...s, label: describe(s), explicit: false, perMonth: runsPerMonth(s) }; }
    return null;
  }
  function projected(s, conversationId) {
    const per = estimateCost(conversationId);
    return { runsPerMonth: runsPerMonth(s), perRun: per, perMonth: Math.round(per * runsPerMonth(s) * 100) / 100 };
  }

  function create({ conversationId, prompt, kind, hour, minute = 0, weekdays = [] }) {
    prompt = clean(prompt, 600);
    if (prompt.length < 4) throw Error("Say what to do on the schedule.");
    if (!["daily", "weekdays", "weekly"].includes(kind)) throw Error("Choose daily, weekdays or weekly.");
    hour = Number(hour); minute = Number(minute);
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

  async function runOne(id, { manual = false } = {}) {
    const s = read().find((x) => x.id === id);
    if (!s) throw Error("That schedule is gone.");
    const started = iso();
    let result = "ran", error = null;
    try { await send(s.conversationId, s.prompt, s.id); }
    catch (e) {
      result = "failed"; error = clean(e.message, 240);
      updateState((st) => { const c = (st.conversations || []).find((x) => x.id === s.conversationId); if (c) c.lastFailure = { at: started, reason: error }; });
    }
    updateState((st) => {
      const x = (st.chatSchedules || []).find((y) => y.id === id); if (!x) return;
      x.lastRun = { at: started, result, ...(error ? { error } : {}), manual };
      x.history = [x.lastRun, ...(x.history || [])].slice(0, HISTORY);
      if (!manual) x.next = nextRun(x, now());
    });
    return { result, error };
  }
  // Every minute: run what's due. A run missed while the app was closed runs once if it's under six hours late.
  async function tick() {
    if (running) return [];
    running = true;
    const done = [];
    try {
      for (const s of read()) {
        if (!s.enabled || !s.next || s.next > now()) continue;
        if (now() - s.next > CATCH_UP_MS) { updateState((st) => { const x = st.chatSchedules.find((y) => y.id === s.id); if (x) { x.next = nextRun(x, now()); x.lastRun = { at: iso(), result: "skipped", error: "Desktop was closed at the scheduled time." }; x.history = [x.lastRun, ...(x.history || [])].slice(0, HISTORY); } }); continue; }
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
    if (action === "create") return create({ conversationId: String(p.conversationId || ""), prompt: p.prompt, kind: p.kind, hour: p.hour, minute: p.minute, weekdays: p.weekdays });
    if (action === "runNow") return runOne(String(p.id || ""), { manual: true });
    if (action === "setEnabled") { updateState((st) => { const x = (st.chatSchedules || []).find((y) => y.id === p.id); if (!x) throw Error("That schedule is gone."); x.enabled = p.enabled !== false; if (x.enabled) x.next = nextRun(x, now()); }); return rpc("list"); }
    if (action === "remove") { updateState((st) => { st.chatSchedules = (st.chatSchedules || []).filter((x) => x.id !== p.id); }); return rpc("list"); }
    throw Error("Unknown schedule action.");
  }
  return { rpc, tick, offerFor, ideas };
}

module.exports = { createChatSchedules, parseSchedule, nextRun, describe };
