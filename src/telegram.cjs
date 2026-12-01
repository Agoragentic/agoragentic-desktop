"use strict";
// Chat with Prime from Telegram, after n8n's Nod. You create a bot with @BotFather and paste its token (stored
// encrypted). Desktop polls Telegram for messages (outbound HTTPS only; nothing listens on this PC). Only the Telegram
// chat you pair, by sending the bot a one-time code shown in Settings, can talk to it; anyone else gets no answer.
// Messages go to Prime's conversation and Prime's reply goes back. Approval cards still wait for you in Desktop.
const { randomInt } = require("node:crypto");

const API = "https://api.telegram.org";
const clean = (v, n) => String(v ?? "").replace(/\r\n/g, "\n").trim().slice(0, n);

function createTelegram({ getState, updateState, encrypt, decrypt, send, fetchImpl = fetch, now = () => Date.now() }) {
  const read = () => getState().telegram || {};
  const write = (fn) => updateState((s) => fn((s.telegram ??= {})));
  let token = null, polling = false, stopped = false, timer = null, offset = 0, lastError = null, pairing = null;

  async function call(method, body, signal) {
    if (!token) throw Error("Add your bot token first.");
    const r = await fetchImpl(API + "/bot" + token + "/" + method, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}), signal, redirect: "error" });
    const j = await r.json().catch(() => ({}));
    if (!j.ok) throw Error("Telegram: " + String(j.description || "HTTP " + r.status).replaceAll(token, "[token]"));
    return j.result;
  }
  async function loadToken() { const t = read(); token = t.token ? await decrypt(t.token) : null; return token; }

  async function handle(update) {
    const m = update.message;
    if (!m?.chat || typeof m.text !== "string") return;
    const chatId = m.chat.id, text = clean(m.text, 4000);
    const paired = read().chatId;
    if (!paired) {
      const code = /^\/start\s+(\d{6})$/.exec(text)?.[1];
      if (pairing && code === pairing.code && now() < pairing.expires && m.chat.type === "private") {
        write((t) => { t.chatId = chatId; t.who = clean(m.from?.username || m.from?.first_name || "you", 60); t.pairedAt = new Date(now()).toISOString(); });
        pairing = null;
        await call("sendMessage", { chat_id: chatId, text: "Paired with Agoragentic Desktop. Message me here and Prime answers. Anything that needs approval waits for you in Desktop." });
      }
      return; // unpaired chats get no answer
    }
    if (chatId !== paired) return;
    if (/^\/start\b/.test(text)) return;
    await call("sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => {});
    let reply;
    try { reply = await send(text); } catch (e) { reply = "That didn't go through: " + e.message; }
    for (let i = 0; i < Math.min(String(reply || "").length, 12000); i += 4000) await call("sendMessage", { chat_id: chatId, text: String(reply).slice(i, i + 4000) });
  }

  async function poll() {
    if (polling || stopped || !token || !read().enabled) return;
    polling = true;
    try {
      const updates = await call("getUpdates", { offset, timeout: 25, allowed_updates: ["message"] }, AbortSignal.timeout(35000));
      for (const u of updates) { offset = Math.max(offset, u.update_id + 1); await handle(u).catch((e) => { lastError = e.message; }); }
      lastError = null;
    } catch (e) { lastError = e.message; await new Promise((r) => setTimeout(r, 5000)); }
    finally { polling = false; if (!stopped && read().enabled) timer = setTimeout(() => void poll(), 300); }
  }

  async function start() { stopped = false; if (await loadToken()) void poll(); }
  function stop() { stopped = true; clearTimeout(timer); }

  async function rpc(action, p = {}) {
    const t = read();
    if (action === "status") return { hasToken: !!t.token, enabled: !!t.enabled, bot: t.bot || null, paired: !!t.chatId, who: t.who || null, pairedAt: t.pairedAt || null, pairing: pairing && now() < pairing.expires ? { code: pairing.code, bot: t.bot } : null, error: lastError };
    if (action === "setToken") {
      const value = String(p.token || "").trim();
      if (!/^\d{5,15}:[A-Za-z0-9_-]{30,60}$/.test(value)) throw Error("That doesn't look like a bot token from @BotFather (numbers, a colon, then letters).");
      token = value;
      const me = await call("getMe");
      const enc = await encrypt(value);
      write((x) => { x.token = enc; x.bot = me.username; x.enabled = true; delete x.chatId; delete x.who; });
      offset = 0; void start();
      return rpc("pair");
    }
    if (action === "pair") {
      if (!t.token) throw Error("Add your bot token first.");
      pairing = { code: String(randomInt(100000, 1000000)), expires: now() + 10 * 60000 };
      write((x) => { delete x.chatId; delete x.who; });
      return rpc("status");
    }
    if (action === "setEnabled") { write((x) => { x.enabled = p.enabled !== false; }); if (p.enabled !== false) void start(); else stop(); return rpc("status"); }
    if (action === "remove") { stop(); token = null; pairing = null; updateState((s) => { delete s.telegram; }); return rpc("status"); }
    throw Error("Unknown Telegram action.");
  }
  return { rpc, start, stop, handle, _setToken: (t) => { token = t; } };
}

module.exports = { createTelegram };
