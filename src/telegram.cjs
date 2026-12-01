"use strict";
// Chat with Prime from Telegram, after n8n's Nod. You create a bot with @BotFather and paste its token (stored
// encrypted). Desktop polls Telegram for messages (outbound HTTPS only; nothing listens on this PC). Only the Telegram
// chat you pair, by sending the bot a one-time code shown in Settings, can talk to it; anyone else gets no answer.
// Messages go to Prime's conversation and Prime's reply goes back. Approval cards still wait for you in Desktop.
const { randomInt, randomUUID } = require("node:crypto");

const API = "https://api.telegram.org";
const clean = (v, n) =>
  String(v ?? "")
    .replace(/\r\n/g, "\n")
    .trim()
    .slice(0, n);

const APPROVAL_EXPIRY_MS = 24 * 3600000;
const REMOTE_BLOCKED =
  /(?:wallet|sign(?:ing|ature)?|payment|pay|purchase|secret|credential|password|token|vault|private.?key|one.?time|otp|code)/i;
const MAX_APPROVALS = 8;
const MAX_APPROVAL_MESSAGE = 3500;
const LABEL = /^[^\r\n]{1,240}$/;
// Remote approval is deliberately limited to the host-bound browser click
// shape. Connector IDs are generated per installation, and connector payloads
// can contain arbitrary remote-side content, so those approvals remain in
// Desktop. Browser forms also stay in Desktop: Telegram must never receive or
// approve copied form values.
function safeApprovalValue(value) {
  return typeof value === "string" && value.length <= 240 && LABEL.test(value) ? value : null;
}
function approvalView(p) {
  if (
    !p ||
    p.serverId === "builtin:market" ||
    p.serverId === "builtin:x402" ||
    REMOTE_BLOCKED.test(`${p.serverId} ${p.serverName} ${p.tool}`)
  )
    return null;
  if (p.serverId !== "builtin:browser" || p.tool !== "click" || !p.args || typeof p.args !== "object" || Array.isArray(p.args)) return null;
  if (typeof p.agentId !== "string" || !p.agentId || p.args.agentId !== p.agentId) return null;
  const keys = Object.keys(p.args);
  if (keys.length !== 3 || keys.some((key) => !["page", "button", "agentId"].includes(key))) return null;
  let safePage;
  try {
    const u = new URL(String(p.args.page || ""));
    if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.search || u.hash || !u.hostname) return null;
    safePage = u.origin + u.pathname;
  } catch {
    return null;
  }
  const button = safeApprovalValue(p.args.button);
  if (button === null) return null;
  return {
    id: p.id,
    server: clean(p.serverName || p.serverId, 80),
    tool: clean(p.tool, 80),
    args: { page: safePage, button },
    page: safePage,
    agent: clean(p.agentName || "Prime", 60),
    created: p.created,
  };
}

function createTelegram({
  getState,
  updateState,
  encrypt,
  decrypt,
  send,
  fetchImpl = fetch,
  now = () => Date.now(),
  approvalReview = null,
  approvalConversationId = async () => null,
}) {
  const read = () => getState().telegram || {};
  const write = (fn) => updateState((s) => fn((s.telegram ??= {})));
  let token = null,
    polling = false,
    stopped = false,
    timer = null,
    offset = 0,
    lastError = null,
    pairing = null;

  async function call(method, body, signal) {
    if (!token) throw Error("Add your bot token first.");
    const r = await fetchImpl(API + "/bot" + token + "/" + method, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body || {}),
      signal,
      redirect: "error",
    });
    const j = await r.json().catch(() => ({}));
    if (!j.ok)
      throw Error(
        "Telegram: " +
          String(j.description || "HTTP " + r.status).replaceAll(
            token,
            "[token]",
          ),
      );
    return j.result;
  }
  async function loadToken() {
    const t = read();
    token = t.token ? await decrypt(t.token) : null;
    return token;
  }

  async function handle(update) {
    const m = update.message;
    if (!m?.chat || typeof m.text !== "string") return;
    const chatId = m.chat.id,
      text = clean(m.text, 4000);
    const paired = read().chatId;
    if (!paired) {
      const code = /^\/start\s+(\d{6})$/.exec(text)?.[1];
      if (
        pairing &&
        code === pairing.code &&
        now() < pairing.expires &&
        m.chat.type === "private"
      ) {
        write((t) => {
          t.chatId = chatId;
          t.chatType = "private";
          t.who = clean(m.from?.username || m.from?.first_name || "you", 60);
          t.pairedAt = new Date(now()).toISOString();
          t.pairingId ||= randomUUID();
          t.approvalReviewEnabled = false;
        });
        pairing = null;
        await call("sendMessage", {
          chat_id: chatId,
          text: "Paired with Agoragentic Desktop. Message me here and Prime answers. Anything that needs approval waits for you in Desktop.",
        });
      }
      return; // unpaired chats get no answer
    }
    if (chatId !== paired || m.chat.type !== "private") return;
    if (/^\/start\b/.test(text)) return;
    const approvalCommand =
      /^\/(approvals?|approve|deny)(?:\s+([A-Za-z0-9-]{8,80}))?$/i.exec(text);
    if (approvalCommand) {
      await handleApprovalCommand(
        chatId,
        approvalCommand[1].toLowerCase(),
        approvalCommand[2],
      );
      return;
    }
    await call("sendChatAction", { chat_id: chatId, action: "typing" }).catch(
      () => {},
    );
    let reply;
    try {
      reply = await send(text);
    } catch (e) {
      reply = "That didn't go through: " + e.message;
    }
    for (let i = 0; i < Math.min(String(reply || "").length, 12000); i += 4000)
      await call("sendMessage", {
        chat_id: chatId,
        text: String(reply).slice(i, i + 4000),
      });
  }

  async function reviewable() {
    const t = read();
    if (!t.approvalReviewEnabled || !approvalReview?.snapshot) return [];
    const conversationId = await approvalConversationId();
    if (!conversationId) return [];
    const pairedAt = Date.parse(t.pairedAt || "") || now();
    const snap = await approvalReview.snapshot({ conversationId });
    return (snap?.pending || [])
      .filter(
        (p) =>
          p.conversationId === conversationId &&
          Date.parse(p.created || "") >= pairedAt &&
          now() - Date.parse(p.created || "") < APPROVAL_EXPIRY_MS,
      )
      .map(approvalView)
      .filter(Boolean);
  }
  async function handleApprovalCommand(chatId, command, id) {
    if (
      !read().approvalReviewEnabled ||
      !approvalReview?.snapshot ||
      !approvalReview?.decide
    ) {
      await call("sendMessage", {
        chat_id: chatId,
        text: "Remote approval review is off. Turn it on in Desktop Settings → Telegram.",
      });
      return;
    }
    const items = (await reviewable()).slice(0, MAX_APPROVALS);
    if (command === "approval" || command === "approvals") {
      if (!items.length) {
        await call("sendMessage", {
          chat_id: chatId,
          text: "No supported approvals are waiting for this paired chat.",
        });
        return;
      }
      const lines = items.map(
        (p) =>
          `${p.id}\n${p.agent} asks to run ${p.server} · ${p.tool}${p.page ? ` on ${p.page}` : ""}\n${JSON.stringify(p.args)}`,
      );
      await call("sendMessage", {
        chat_id: chatId,
        text: ("Waiting approvals:\n\n" + lines.join("\n\n")).slice(0, MAX_APPROVAL_MESSAGE),
      });
      return;
    }
    if (!id) {
      await call("sendMessage", {
        chat_id: chatId,
        text: `Use /${command} <full approval id>.`,
      });
      return;
    }
    const selected = items.find((p) => p.id === id);
    if (!selected) {
      await call("sendMessage", {
        chat_id: chatId,
        text: "That approval is stale, unsupported, from another chat, or already handled. Nothing ran.",
      });
      return;
    }
    const result = await approvalReview.decide(id, command === "approve");
    await call("sendMessage", {
      chat_id: chatId,
      text:
        command === "approve"
          ? `Approved once: ${selected.server} · ${selected.tool}. Result: ${result?.status || "recorded"}. Check the Desktop receipt for output.`
          : `Denied: ${selected.server} · ${selected.tool}.`,
    });
  }

  async function poll() {
    if (polling || stopped || !token || !read().enabled) return;
    polling = true;
    try {
      const updates = await call(
        "getUpdates",
        { offset, timeout: 25, allowed_updates: ["message"] },
        AbortSignal.timeout(35000),
      );
      for (const u of updates) {
        offset = Math.max(offset, u.update_id + 1);
        await handle(u).catch((e) => {
          lastError = e.message;
        });
      }
      lastError = null;
    } catch (e) {
      lastError = e.message;
      await new Promise((r) => setTimeout(r, 5000));
    } finally {
      polling = false;
      if (!stopped && read().enabled)
        timer = setTimeout(() => void poll(), 300);
    }
  }

  async function start() {
    stopped = false;
    if (await loadToken()) void poll();
  }
  function stop() {
    stopped = true;
    clearTimeout(timer);
  }

  async function rpc(action, p = {}) {
    const t = read();
    if (action === "status")
      return {
        hasToken: !!t.token,
        enabled: !!t.enabled,
        bot: t.bot || null,
        paired: !!t.chatId && t.chatType === "private",
        approvalReview: !!t.approvalReviewEnabled,
        who: t.who || null,
        pairedAt: t.pairedAt || null,
        pairing:
          pairing && now() < pairing.expires
            ? { code: pairing.code, bot: t.bot }
            : null,
        error: lastError,
      };
    if (action === "setToken") {
      const value = String(p.token || "").trim();
      if (!/^\d{5,15}:[A-Za-z0-9_-]{30,60}$/.test(value))
        throw Error(
          "That doesn't look like a bot token from @BotFather (numbers, a colon, then letters).",
        );
      token = value;
      const me = await call("getMe");
      const enc = await encrypt(value);
      write((x) => {
        x.token = enc;
        x.bot = me.username;
        x.enabled = true;
        x.approvalReviewEnabled = false;
        delete x.chatId;
        delete x.who;
        delete x.pairedAt;
        delete x.pairingId;
      });
      offset = 0;
      void start();
      return rpc("pair");
    }
    if (action === "pair") {
      if (!t.token) throw Error("Add your bot token first.");
      pairing = {
        code: String(randomInt(100000, 1000000)),
        expires: now() + 10 * 60000,
      };
      write((x) => {
        delete x.chatId;
        delete x.chatType;
        delete x.who;
        delete x.pairedAt;
        x.pairingId = randomUUID();
        x.approvalReviewEnabled = false;
      });
      return rpc("status");
    }
    if (action === "setEnabled") {
      write((x) => {
        x.enabled = p.enabled !== false;
      });
      if (p.enabled !== false) void start();
      else stop();
      return rpc("status");
    }
    if (action === "setApprovalReview") {
      write((x) => {
        x.approvalReviewEnabled = x.chatId ? p.enabled === true : false;
      });
      return rpc("status");
    }
    if (action === "remove") {
      stop();
      token = null;
      pairing = null;
      updateState((s) => {
        delete s.telegram;
      });
      return rpc("status");
    }
    throw Error("Unknown Telegram action.");
  }
  return {
    rpc,
    start,
    stop,
    handle,
    _setToken: (t) => {
      token = t;
    },
  };
}

module.exports = { createTelegram };
