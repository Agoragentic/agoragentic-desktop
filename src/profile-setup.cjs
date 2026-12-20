"use strict";
// Getting to know you, as Linger's AnotherMe does: Prime opens its chat with two setup cards. The apps card asks
// for one account where you talk about work (Gmail, Outlook, Google Calendar; GitHub and Notion as more options),
// then the sources card asks for a website, portfolio links, a résumé or work samples. When both are answered and
// you shared something, Prime turns on automatic profile learning and builds your profile and wiki from it; from
// then on they refresh when an account syncs, after each meeting, and every night. Sharing nothing ends setup.
const { randomUUID } = require("node:crypto");

const APPS_PROMPT = "Before I help with replies and follow-ups, I'd like to get to know you. The quickest way is to let me see where you talk about work — one account is enough.";
const PILOT_APPS_PROMPT = "Connect a supported work account to help me learn your preferences, or share links and files in the next step. Google Workspace is available for read-only viewing during the pilot.";
const SOURCES_PROMPT = "Do you have a personal website or portfolio? Paste a link, or upload your resume and work samples.";
const APPS = ["gmail", "outlook", "googlecalendar"], MORE_APPS = ["github", "notion"];
const MAX_LINKS = 5, MAX_FILES = 5;

// Only connections represented by this card count toward completing its step.
// A legacy managed Google link does not establish a grant for the native viewer.
function profileSetupConnectedApps(managed = {}, direct = {}) {
  const learnable = new Set(["outlook", "github", "notion"]);
  const rows = new Map((managed.providers || [])
    .filter(app => app.connected && learnable.has(app.id))
    .map(app => [app.id, { id: app.id, label: app.label, canLearn: app.canRead !== false }]));
  const connected = account => account?.connected || account?.status === "connected";
  if (connected(direct.google)) {
    for (const [id, label] of [["gmail", "Gmail"], ["googlecalendar", "Google Calendar"]])
      if (Array.isArray(direct.google.googleServices) && direct.google.googleServices.includes(id))
        rows.set(id, { id, label, canLearn: false });
  }
  if (connected(direct.github) && !rows.has("github"))
    rows.set("github", { id: "github", label: "GitHub", canLearn: false });
  return [...rows.values()];
}

function validLink(link) {
  if (typeof link !== "string" || !link || link.length > 2048 || /\s/.test(link)) return false;
  try { const u = new URL(link); return (u.protocol === "http:" || u.protocol === "https:") && !!u.host; } catch { return false; }
}

function createProfileSetup({ getState, updateState, openPrime, connectedApps = async () => [], readApp = async () => null, fetchPage, userProfile, googleWorkspacePilot = false, notify = () => {}, now = () => Date.now() }) {
  const read = () => getState().profileSetup || null;
  const stamp = () => new Date(now()).toISOString();
  const viewerOnlyApps = googleWorkspacePilot ? ["gmail", "googlecalendar"] : [];
  const appsPrompt = googleWorkspacePilot ? PILOT_APPS_PROMPT : APPS_PROMPT;
  const connectedAccounts = async () => (await connectedApps().catch(() => [])).map(app =>
    viewerOnlyApps.includes(app.id) ? { ...app, canLearn: false } : app);
  async function post(fields) {
    const prime = await openPrime();
    const id = randomUUID();
    updateState((s) => {
      const c = s.conversations.find((x) => x.id === prime.conversationId);
      if (!c) return;
      c.messages.push({ id, role: "assistant", created: stamp(), agentId: prime.id, agentName: prime.name, ...fields });
      c.updated = stamp();
    });
    notify(prime.conversationId);
    return { id, conversationId: prime.conversationId };
  }
  function answerCard(messageId, result) {
    updateState((s) => {
      const c = s.conversations.find((x) => x.id === s.profileSetup?.conversationId);
      const m = c?.messages.find((x) => x.id === messageId);
      if (m) m.setupResult = result;
    });
  }

  // Post the apps card once, after model setup. People who already learned a profile are not asked again.
  async function ensure() {
    const s = getState();
    if (!s.setupComplete || read()) return false;
    if (s.userProfile?.consent && (s.userProfile.facts?.length || s.userProfile.background)) {
      updateState((x) => { x.profileSetup = { stage: "done", skipped: "already-learned", at: stamp() }; });
      return false;
    }
    updateState((x) => { x.profileSetup = { stage: "posting", at: stamp() }; });
    try {
      const card = await post({ kind: "profile-setup", setup: "apps", content: appsPrompt, apps: APPS, moreApps: MORE_APPS });
      updateState((x) => { x.profileSetup = { stage: "apps", conversationId: card.conversationId, appsMessageId: card.id, links: [], files: [], at: stamp() }; });
      return true;
    } catch (e) { updateState((x) => { delete x.profileSetup; }); throw e; }
  }

  async function status() {
    const v = read();
    const connected = await connectedAccounts();
    return { ...(v || { stage: "none" }), connected, apps: APPS, moreApps: MORE_APPS, viewerOnlyApps: [...viewerOnlyApps], maxLinks: MAX_LINKS, maxFiles: MAX_FILES };
  }

  async function answerApps(decision) {
    const v = read();
    if (v?.stage !== "apps") throw Error("This setup step is already answered.");
    if (!["done", "skipped"].includes(decision)) throw Error("Unknown answer.");
    const connected = await connectedAccounts();
    const result = decision === "skipped" ? "Skip for now" : connected.length ? "Connected" : "Skip for now";
    answerCard(v.appsMessageId, result);
    updateState((s) => { s.profileSetup.stage = "sources"; s.profileSetup.appsResult = result; });
    await post({ content: result === "Connected" ? "Got it." : "No problem." });
    const card = await post({ kind: "profile-setup", setup: "sources", content: SOURCES_PROMPT });
    updateState((s) => { s.profileSetup.sourcesMessageId = card.id; });
    return status();
  }

  async function addLink(url) {
    const v = read();
    if (v?.stage !== "sources") throw Error("Add links in the setup card.");
    if (!validLink(url)) throw Error("Paste a full web address, starting with https://.");
    if ((v.links || []).length >= MAX_LINKS) throw Error("You can add up to five links.");
    if ((v.links || []).some((l) => l.url === url)) throw Error("That link is already added.");
    const page = await fetchPage(url);
    const added = await userProfile("addSource", { kind: "link", learn: false, title: (page.title || url).slice(0, 120), text: "Web page " + page.url + "\n\n" + page.text });
    updateState((s) => { s.profileSetup.links = [...(s.profileSetup.links || []), { url, title: page.title || url, ref: added.ref || null }]; });
    return status();
  }
  function addedFile(result) {
    const v = read();
    if (v?.stage !== "sources" || !result?.ref) return status();
    if ((v.files || []).length >= MAX_FILES) throw Error("You can add up to five files.");
    updateState((s) => { s.profileSetup.files = [...(s.profileSetup.files || []), { ref: result.ref, title: result.title }]; });
    return status();
  }

  async function answerSources(decision) {
    const v = read();
    if (v?.stage !== "sources") throw Error("This setup step is already answered.");
    if (!["done", "skipped"].includes(decision)) throw Error("Unknown answer.");
    const shared = (v.links || []).length + (v.files || []).length;
    const result = decision === "skipped" && !shared ? "Skip" : "That's all";
    answerCard(v.sourcesMessageId, result);
    const connected = (await connectedAccounts()).filter(app => app.canLearn !== false);
    updateState((s) => { s.profileSetup.stage = "done"; s.profileSetup.sourcesResult = result; s.profileSetup.finishedAt = stamp(); });
    if (!connected.length && !shared) {
      await post({ content: "No problem. I'll get to know you as we talk, and you can connect apps anytime in Connections." });
      return status();
    }
    await post({ content: "I'm starting your profile from " + describe(connected, v) + ". It takes a while, so talk with me about anything meanwhile. I'll keep it up to date as your accounts sync, after meetings, and every night." });
    void build(connected);
    return status();
  }
  function describe(connected, v) {
    const parts = [];
    if (connected.length) parts.push(connected.map((c) => c.label).join(", "));
    if ((v.links || []).length) parts.push((v.links.length === 1 ? "your link" : v.links.length + " links"));
    if ((v.files || []).length) parts.push((v.files.length === 1 ? "your file" : v.files.length + " files"));
    return parts.join(" and ").replace(/ and (?=[^,]*,)/, ", ");
  }
  // Read each connected app once, turn on automatic learning and build the profile.
  async function build(connected) {
    updateState((s) => { s.profileSetup.building = true; });
    let message;
    try {
      for (const c of connected) { try { await readApp(c.id); } catch { /* an app that can't be read is skipped */ } }
      const cur = await userProfile("snapshot");
      const on = await userProfile("configure", { expectedRevision: cur.revision, consent: true, auto: true });
      const done = await userProfile("refresh", { expectedRevision: on.revision, force: true });
      const pages = (done.entities || []).length, facts = (done.facts || []).length;
      message = { kind: "profile-ready", content: "Your profile is ready: " + (done.background ? "a background, " : "") + facts + " fact" + (facts === 1 ? "" : "s") + ((done.timeline || []).length ? ", a career timeline" : "") + " and " + pages + " wiki page" + (pages === 1 ? "" : "s") + ". Everything cites where it came from. Open Your profile to edit or forget anything." };
    } catch (e) {
      const weak = /readable|facts list/i.test(e.message);
      message = { kind: "profile-ready", failed: true, content: "I couldn't build your profile yet: " + (weak ? "the local model couldn't write it. A larger model (Settings → Models) does much better." : e.message) + " I'll try again when your sources change, or you can refresh it in Your profile." };
    } finally { updateState((s) => { if (s.profileSetup) s.profileSetup.building = false; }); }
    await post(message);
  }

  async function rpc(action, p = {}) {
    if (action === "status") return status();
    if (action === "apps") return answerApps(p.decision);
    if (action === "addLink") return addLink(String(p.url || "").trim());
    if (action === "sources") return answerSources(p.decision);
    throw Error("Unknown setup action.");
  }
  return { rpc, ensure, addedFile, status, APPS_PROMPT, SOURCES_PROMPT };
}

module.exports = { createProfileSetup, profileSetupConnectedApps, APPS_PROMPT, SOURCES_PROMPT, validLink };
