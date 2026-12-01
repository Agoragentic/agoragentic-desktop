"use strict";
// Event-triggered routines, in the spirit of Grok Bot's event triggers. A trigger runs a saved room skill when:
//   email          – a new Gmail or Outlook message's sender or subject contains the trigger's words
//   goal-finished  – a room goal finishes in a chosen room (chains skills; a skill never triggers itself)
//   app            – something new in GitHub (notifications), Linear (updated issues) or Slack (mentions and DMs),
//                    optionally only when it contains the trigger's words
//   webhook        – something on this PC POSTs to http://127.0.0.1:<port>/hooks/<secret token>
// Each trigger fires at most once a minute and 20 times an hour, and never while its skill is already running.
const crypto = require("node:crypto");
const http = require("node:http");
const { candidates } = require("./proactive.cjs");

const KINDS = { email: "When an email mentions…", "goal-finished": "When a room goal finishes", app: "When something happens in GitHub, Linear or Slack", webhook: "Webhook" };
const APPS = { github: "GitHub", linear: "Linear", slack: "Slack" };
const MIN_GAP_MS = 60e3, MAX_PER_HOUR = 20, MAX_TRIGGERS = 60, MAX_SEEN = 800, MAX_BODY = 64 * 1024;
const clean = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);

function createEventTriggers({ getState, updateState, runSkill, skillState, readMail, readApp = async () => ({ events: [] }), now = Date.now, host = "127.0.0.1" }) {
  const read = () => getState().eventTriggers || { triggers: [], seen: [] };
  const write = (fn) => updateState((s) => fn((s.eventTriggers ??= { triggers: [], seen: [] }), s));
  let server = null, port = null;

  const publicTrigger = (t) => ({ ...t, token: undefined, url: t.kind === "webhook" && port ? `http://${host}:${port}/hooks/${t.token}` : null });
  function list(conversationId) {
    return (read().triggers || []).filter((t) => !conversationId || t.conversationId === conversationId).map(publicTrigger);
  }

  function add(input) {
    const kind = String(input.kind || "");
    if (!KINDS[kind]) throw Error("Choose email, goal finished, app event or webhook.");
    if (kind === "app" && !APPS[input.app]) throw Error("Choose GitHub, Linear or Slack.");
    const skill = skillState(String(input.skillId || ""));
    if (!skill || (input.conversationId && skill.conversationId !== input.conversationId)) throw Error("Choose a saved skill from this room.");
    const match = clean(input.match, 120);
    if (kind === "email" && match.length < 2) throw Error("Enter words the email's sender or subject should contain.");
    const t = { id: crypto.randomUUID(), kind, skillId: skill.id, skillName: skill.name, conversationId: skill.conversationId, roomId: input.roomId ? clean(input.roomId, 120) : skill.roomId || null,
      match, app: kind === "app" ? input.app : null, token: kind === "webhook" ? crypto.randomBytes(24).toString("base64url") : null, enabled: true, created: new Date(now()).toISOString(), fires: [], lastResult: null };
    write((e) => {
      if ((e.triggers || []).length >= MAX_TRIGGERS) throw Error("Remove a trigger before adding another.");
      e.triggers = [...(e.triggers || []), t];
    });
    return publicTrigger(t);
  }
  function remove(id) {
    write((e) => { e.triggers = (e.triggers || []).filter((t) => t.id !== id); });
    return true;
  }

  // Runs the trigger's skill unless limits or a pending run say otherwise. Returns a short result.
  async function fire(triggerId, note) {
    const t = (read().triggers || []).find((x) => x.id === triggerId);
    if (!t || !t.enabled) return "missing";
    const at = now();
    const recent = (t.fires || []).filter((f) => at - f < 3600e3);
    let result;
    const skill = skillState(t.skillId);
    if (!skill) result = "skill removed";
    else if (!skill.enabled) result = "skill paused";
    else if (recent.length && at - recent[recent.length - 1] < MIN_GAP_MS) result = "skipped: fired less than a minute ago";
    else if (recent.length >= MAX_PER_HOUR) result = "skipped: hourly limit reached";
    else if (skill.pending) result = "skipped: already running";
    else {
      try { await runSkill(skill, clean(note, 200)); result = "started"; }
      catch (e) { result = "failed: " + clean(e.message, 160); }
    }
    write((e) => {
      const live = (e.triggers || []).find((x) => x.id === triggerId);
      if (!live) return;
      if (result === "started") live.fires = [...(live.fires || []).filter((f) => at - f < 3600e3), at];
      live.lastResult = { at: new Date(at).toISOString(), result, note: clean(note, 200) };
    });
    return result;
  }

  // Checks state-based events (room goals finishing). Cheap; call often.
  async function checkGoals() {
    const triggers = (read().triggers || []).filter((t) => t.enabled && t.kind === "goal-finished");
    if (!triggers.length) return [];
    const st = getState();
    const seen = new Set(read().seen || []);
    const fresh = [];
    for (const g of st.roomGoals || []) {
      if (g.status !== "completed") continue;
      const key = "goal:" + g.id;
      if (seen.has(key)) continue;
      fresh.push(g);
    }
    if (!fresh.length) return [];
    write((e) => { e.seen = [...fresh.map((g) => "goal:" + g.id), ...(e.seen || [])].slice(0, MAX_SEEN); });
    const results = [];
    for (const g of fresh)
      for (const t of triggers) {
        if (t.roomId && g.roomId !== t.roomId) continue;
        if (Date.parse(g.completedAt || g.updatedAt || 0) < Date.parse(t.created)) continue;
        if (g.skillId === t.skillId) continue; // a skill's own run never triggers it again
        results.push(await fire(t.id, "Room goal finished: " + clean(g.objective, 120)));
      }
    return results;
  }

  async function checkMail() {
    const triggers = (read().triggers || []).filter((t) => t.enabled && t.kind === "email");
    if (!triggers.length) return [];
    const items = candidates(await readMail());
    const seen = new Set(read().seen || []);
    const fresh = items.filter((i) => !seen.has("mail:" + i.id));
    write((e) => { e.seen = [...fresh.map((i) => "mail:" + i.id), ...(e.seen || [])].slice(0, MAX_SEEN); });
    const results = [];
    for (const item of fresh)
      for (const t of triggers)
        if (item.text.toLowerCase().includes(t.match.toLowerCase()))
          results.push(await fire(t.id, item.source + ": " + (item.text.split(" · ").find((x) => x.startsWith("Subject:"))?.slice(9) || "new message")));
    return results;
  }

  // Polls each connected app that has a trigger. New events fire matching triggers once.
  async function checkApps() {
    const triggers = (read().triggers || []).filter((t) => t.enabled && t.kind === "app" && APPS[t.app]);
    const results = [];
    for (const app of [...new Set(triggers.map((t) => t.app))]) {
      let events;
      try { events = (await readApp(app))?.events || []; } catch { continue; }
      const seen = new Set(read().seen || []);
      const fresh = events.filter((e) => e.id && !seen.has("app:" + e.id));
      if (!fresh.length) continue;
      write((e) => { e.seen = [...fresh.map((x) => "app:" + x.id), ...(e.seen || [])].slice(0, MAX_SEEN); });
      for (const ev of fresh)
        for (const t of triggers) {
          if (t.app !== app) continue;
          if (ev.at && Date.parse(ev.at) < Date.parse(t.created)) continue;
          if (t.match && !(ev.title + " " + ev.detail).toLowerCase().includes(t.match.toLowerCase())) continue;
          results.push(await fire(t.id, APPS[app] + ": " + clean(ev.title, 160)));
        }
    }
    return results;
  }

  function startServer(preferredPort = read().port || 0) {
    if (server) return Promise.resolve(port);
    server = http.createServer((req, res) => {
      const reply = (code, body) => { res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(body)); };
      // Browsers send Origin; webhooks from scripts and tools do not. This blocks web pages from calling it.
      if (req.headers.origin) return reply(403, { error: "Browser requests are not accepted." });
      const m = /^\/hooks\/([A-Za-z0-9_-]{20,64})$/.exec(req.url || "");
      if (req.method !== "POST" || !m) return reply(404, { error: "Not found." });
      const t = (read().triggers || []).find((x) => x.kind === "webhook" && x.token && crypto.timingSafeEqual(Buffer.from(x.token.padEnd(64)), Buffer.from(m[1].padEnd(64))));
      if (!t) return reply(404, { error: "Not found." });
      let size = 0; const chunks = [];
      req.on("data", (c) => { size += c.length; if (size > MAX_BODY) { req.destroy(); } else chunks.push(c); });
      req.on("end", async () => {
        let note = "Webhook";
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
          note = "Webhook: " + clean(body.event || body.title || body.text || body.action || "received", 160);
        } catch { note = "Webhook: " + clean(Buffer.concat(chunks).toString("utf8"), 160) || "Webhook"; }
        const result = await fire(t.id, note);
        reply(result === "started" ? 202 : 200, { result });
      });
    });
    return new Promise((resolve) => {
      const listen = (p) => {
        server.once("error", () => (p ? listen(0) : resolve(null)));
        server.listen(p, host, () => {
          port = server.address().port;
          if (port !== read().port) write((e) => { e.port = port; });
          resolve(port);
        });
      };
      listen(preferredPort);
    });
  }
  function close() { server?.close(); server = null; }

  async function rpc(action, input = {}) {
    if (action === "list") return { kinds: KINDS, apps: APPS, triggers: list(input.conversationId), listening: !!port };
    if (action === "add") return add(input);
    if (action === "remove") return remove(String(input.id || ""));
    if (action === "test") return { result: await fire(String(input.id || ""), "Test from Agoragentic Desktop") };
    throw Error("Unknown trigger action.");
  }
  return { rpc, fire, checkGoals, checkMail, checkApps, startServer, close, port: () => port };
}

module.exports = { createEventTriggers, KINDS };
