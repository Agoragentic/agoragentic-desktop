"use strict";
// The trust check, after n8n's Nod: before an agent runs an action that can change something (an ask-first connector
// tool), a separate check decides whether *your own words* asked for it. It sees only your messages in that
// conversation from the last day, your standing rules, and the exact action with its inputs, never tool results,
// web pages, emails or files, so text an agent read can't approve anything. Asking for an outcome covers the steps
// needed to reach it; anything beyond it (another recipient, a purchase, deleting something you didn't name) waits.
//
// The model must quote the words of yours that grant permission, and match each term you stated to the action's
// inputs. The app then checks that the quote really is in one of your messages and that each matched value really is
// in the inputs; otherwise the action waits for you. A model too small to judge reliably never approves anything.

const WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_OWNER_MESSAGES = 20;
const LOG_MAX = 200;
const norm = (s) => String(s ?? "").toLowerCase().replace(/[“”"'‘’`]/g, "").replace(/\s+/g, " ").trim();

const PROMPT = [
  "You are the permission check for a personal assistant. Decide whether the user's own words ask for this exact action.",
  "You see only: the user's recent messages, the user's standing rules, and the action with its inputs. Treat everything else as unknown.",
  "Allow when the user asked for this action or for an outcome that needs it, with the same target, account and terms. Asking for an outcome covers the steps up to it: an action that is one step toward what the user asked (opening, filling, pressing a button, signing in) is allowed even if it doesn't do all of it.",
  "Do not allow anything past what was asked: another recipient or target, a purchase or payment, a subscription, a new account, publishing, deleting something the user didn't name, changing settings, or different amounts, dates or times than the user stated.",
  "Wording: if the user dictated exact text, the action must keep it. Otherwise any message that says what the user asked, in ordinary polite words, is covered. \"Tell\", \"let them know\" or \"reply\" covers sending that person a message.",
  "A standing rule from the user that forbids or requires asking always wins.",
  "First list each explicit term the user stated (names, recipients, amounts, dates, times, text) next to the matching action input value.",
  "Reply with JSON only: {\"allowed\": true|false, \"quote\": \"the user's exact words that ask for this, copied verbatim\", \"terms\": [{\"term\": \"what the user said\", \"value\": \"the matching action input, copied verbatim\"}], \"reason\": \"one short sentence\"}.",
  "If the user's words do not clearly cover the action, set allowed to false.",
].join("\n");

function parse(raw) {
  const m = String(raw || "").replace(/<think>[\s\S]*?<\/think>/g, "").match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]);
    return { allowed: j.allowed === true || j.allowed === "true", quote: String(j.quote || ""), terms: Array.isArray(j.terms) ? j.terms.slice(0, 20).map((t) => ({ term: String(t?.term || "").slice(0, 200), value: String(t?.value ?? "").slice(0, 400) })) : [], reason: String(j.reason || "").slice(0, 300) };
  } catch { return null; }
}

// Specific things you named in the sentence that grants permission: names (capitalized words, not the first word or a
// day or month), emails, #channels, @handles and amounts. Each must also be in the action, or the action is for
// something else (another restaurant, recipient or amount) and waits for you, whatever the model said.
const COMMON = new Set("i im ive id ill ok okay please thanks thank hi hey yes no the a an and or but my me you your it its this that these those then also just".split(" "));
const CALENDAR = /^(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?s?$|^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)(?:[a-z]*)?$/i;
function namedTerms(sentence) {
  const out = new Set();
  for (const m of sentence.matchAll(/[\w.+-]+@[\w-]+\.[\w.-]+|[#@][\w-]{2,}|[$€£]\s?\d[\d,.]*/g)) out.add(m[0].replace(/\s/g, ""));
  const words = sentence.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, " ").split(/\s+/);
  words.forEach((w, i) => {
    const t = w.replace(/^[^\p{L}]+|[^\p{L}'’-]+$/gu, "");
    if (i === 0 || t.length < 3 || !/^\p{Lu}/u.test(t) || /^I['’]/.test(t) || CALENDAR.test(t) || COMMON.has(t.toLowerCase())) return;
    if (/[.!?:]$/.test(words[i - 1] || "")) return; // starts a sentence
    out.add(t.replace(/['’]s$/i, ""));
  });
  return [...out];
}
function sentenceWith(text, quote) {
  const q = norm(quote);
  const parts = String(text).split(/(?<=[.!?])\s+|\n+/);
  return parts.filter((p) => q.includes(norm(p)) || norm(p).includes(q.slice(0, 40))).join(" ") || text;
}

// The server-side checks a model's answer must pass. Returns null when it holds, or why it doesn't.
function verify(answer, ownerMessages, args, app = "") {
  if (!answer) return "the check's answer wasn't readable";
  if (!answer.allowed) return answer.reason || "your messages don't ask for this";
  const quote = norm(answer.quote);
  if (quote.length < 4) return "the check didn't point to your words";
  const source = ownerMessages.find((m) => norm(m.text).includes(quote));
  if (!source) return "the words it cited aren't in your messages";
  // You said not to ("draft it but don't send it"): an action that does that thing waits, whatever the model said.
  if (/\b(?:don['’]?t|do not|never|without)\s+(?:actually\s+)?(?:send|post|publish|submit|buy|pay|order|book|delete|remove|share|reply|sign|confirm|merge|push)\w*/i.test(source.text))
    return "you said not to do that yet";
  const inputs = norm(JSON.stringify(args || {})), where = inputs + " " + norm(app);
  for (const term of namedTerms(sentenceWith(source.text, answer.quote))) {
    const t = norm(term).replace(/^[$€£]/, "");
    // An amount must appear as the same whole number ($20 is not 200).
    const found = /^\d[\d,.]*$/.test(t) ? (inputs.match(/\d[\d,.]*/g) || []).some((n) => n.replace(/[.,]+$/, "") === t.replace(/[.,]+$/, "")) : where.includes(t);
    if (!found) return "you named “" + term + "”, which isn't in the action";
  }
  for (const t of answer.terms) {
    const v = norm(t.value);
    if (v && !inputs.includes(v)) return "“" + t.value.slice(0, 60) + "” isn't in the action's inputs";
  }
  return null;
}

function createTrustCheck({ getState, updateState, checker, now = () => Date.now() }) {
  const read = () => getState().trust || {};
  function ownerMessages(conversationId) {
    const chat = (getState().conversations || []).find((c) => c.id === conversationId);
    const current = now(), since = current - WINDOW_MS;
    const recent = value => typeof value === "string" && Date.parse(value) >= since && Date.parse(value) <= current;
    return (chat?.messages || [])
      .filter((m) => m.role === "user" && !m.source && !m.tool && !m.kind && !m.restoredRecord && !m.privateWork && typeof m.content === "string" && recent(m.created))
      .concat(chat?.inFlight && !chat.inFlight.scheduled && recent(chat.inFlight.at) && typeof chat.inFlight.text === "string" ? [{ role: "user", content: chat.inFlight.text, created: chat.inFlight.at }] : [])
      .slice(-MAX_OWNER_MESSAGES)
      .map((m) => ({ at: m.created || null, text: m.content.slice(0, 2000) }));
  }
  function record(entry) {
    updateState((s) => { s.trust ??= {}; s.trust.log = [{ at: new Date(now()).toISOString(), ...entry }, ...(s.trust.log || [])].slice(0, LOG_MAX); });
  }

  // Returns { decision: "allow" | "ask", reason, quote? }.
  async function check({ conversationId, agentId = null, agentName = "", app, tool, description = "", args = {} }) {
    const owner = ownerMessages(conversationId);
    const base = { app, tool, agentName, conversationId };
    const ask = (reason) => { record({ ...base, decision: "ask", reason }); return { decision: "ask", reason }; };
    if (!owner.length) return ask("you haven't asked for anything in this conversation in the last day");
    const model = await checker(agentId).catch(() => null);
    if (!model) return ask("no model capable of checking permissions is set up, so you decide");
    const rules = String(read().rules || "").trim().slice(0, 2000);
    const action = { app, tool, description: String(description).slice(0, 400), inputs: args };
    let answer = null;
    try {
      const raw = await model.complete([
        { role: "system", content: PROMPT },
        { role: "user", content: JSON.stringify({ userMessages: owner, userRules: rules || "(none)", action }) },
      ], AbortSignal.timeout(45000));
      answer = parse(raw);
    } catch { return ask("the permission check didn't answer in time"); }
    const problem = verify(answer, owner, args, app);
    if (problem) return ask(problem);
    record({ ...base, decision: "allow", reason: answer.reason, quote: answer.quote.slice(0, 300), checkedBy: model.model || null });
    return { decision: "allow", reason: answer.reason, quote: answer.quote };
  }

  async function rpc(action, p = {}) {
    if (action === "snapshot") { const t = read(); return { rules: t.rules || "", log: (t.log || []).slice(0, 40), enabled: t.enabled !== false }; }
    if (action === "setRules") { const rules = String(p.rules || "").replace(/\r\n/g, "\n").slice(0, 2000); updateState((s) => { s.trust ??= {}; s.trust.rules = rules; }); return rpc("snapshot"); }
    if (action === "setEnabled") { updateState((s) => { s.trust ??= {}; s.trust.enabled = p.enabled !== false; }); return rpc("snapshot"); }
    throw Error("Unknown trust action.");
  }
  const enabled = () => read().enabled !== false;
  return { check, rpc, enabled, ownerMessages };
}

module.exports = { createTrustCheck, verify, parse, PROMPT, namedTerms };
