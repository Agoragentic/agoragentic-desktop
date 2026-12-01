// Settings that match Linger's: a profile card (display name, photo, cover), Add to your profile (files, or a summary
// another AI wrote), every provider API key in one list, and Computers.
import { gpuOf, systemName } from "./os.js";
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};
const button = (text, run, cls = "btn") => {
  const b = el("button", cls, text);
  b.type = "button";
  b.onclick = run;
  return b;
};
// Linger's prompt for another AI, word for word.
export const EXTERNAL_AI_PROMPT = "Based on our previous conversations and what you know about me, write a concise personal profile and list the key memories that would help another AI understand me. Include my current roles, projects, goals, working style, preferences, tools, and important constraints. Clearly separate facts I explicitly shared from your inferences, flag anything uncertain or possibly outdated, and exclude secrets or other people's sensitive information.";

export async function mountProfileCard(section, app) {
  const card = el("div", "settings-card profile-hero-card");
  const heading = section.querySelector("h2");
  if (heading) heading.after(card); else section.prepend(card);
  const urls = [];
  async function render() {
    urls.splice(0).forEach((u) => URL.revokeObjectURL(u));
    const p = await app.accountProfile("get");
    card.replaceChildren();
    const cover = el("div", "profile-hero-cover");
    if (p.cover) { const u = URL.createObjectURL(new Blob([p.cover], { type: p.coverType })); urls.push(u); const img = el("img"); img.alt = ""; img.src = u; cover.append(img); }
    const photo = el("div", "profile-hero-photo");
    if (p.photo) { const u = URL.createObjectURL(new Blob([p.photo], { type: p.photoType })); urls.push(u); const img = el("img"); img.alt = "Your profile photo"; img.src = u; photo.append(img); }
    else photo.textContent = (p.displayName || "You").split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
    const name = Object.assign(el("input", "profile-hero-name"), { value: p.displayName, placeholder: "Your name", maxLength: 60 });
    name.setAttribute("aria-label", "Display name");
    name.onchange = () => app.accountProfile("setName", { name: name.value }).then(() => app.notify?.("Name saved."));
    const pickers = el("div", "agent-card-actions");
    pickers.append(button(p.photo ? "Change photo" : "Upload profile photo", async () => { try { if (await app.accountProfile("pickImage", { kind: "photo" })) await render(); } catch (e) { app.notify?.(e.message); } }),
      button(p.cover ? "Change cover" : "Add cover", async () => { try { if (await app.accountProfile("pickImage", { kind: "cover" })) await render(); } catch (e) { app.notify?.(e.message); } }));
    if (p.photo) pickers.append(button("Remove photo", async () => { await app.accountProfile("removeImage", { kind: "photo" }); await render(); }, "btn ghost"));
    if (p.cover) pickers.append(button("Remove cover", async () => { await app.accountProfile("removeImage", { kind: "cover" }); await render(); }, "btn ghost"));
    const body = el("div", "profile-hero-body");
    body.append(photo, name);
    card.append(cover, body, pickers, el("p", "muted", "Shown on this computer only. JPG, PNG or WebP, up to 5 MB."));
  }
  await render();
}

export async function mountAddToProfile(section, app) {
  const card = el("div", "settings-card");
  section.append(card);
  const status = el("p", "status"); status.setAttribute("role", "status");
  const done = (out) => {
    if (!out) return;
    status.textContent = out.needsConsent ? "Added. Turn on profile learning in Your profile → Learning to use it." : "Added and learned. See Your profile.";
  };
  card.append(el("h3", "", "Add to your profile"), el("p", "muted", "Give your agents more context about you. Everything stays on this computer and can be edited or forgotten in Your profile."));
  const rows = el("div", "profile-add-rows");
  const accounts = el("div", "profile-add-row");
  accounts.append(el("strong", "", "Accounts"), el("span", "muted", "Only what you choose is used."), button("Choose", () => app.openProfile()));
  const files = el("div", "profile-add-row");
  files.append(el("strong", "", "Files"), el("span", "muted", "A CV, bio or notes: PDF, Word or text."), button("Add a file", async () => { status.textContent = "Reading…"; try { done(await app.userProfile("addFile")); } catch (e) { status.textContent = e.message; } }));
  const ai = el("div", "profile-add-row");
  ai.append(el("strong", "", "Another AI"), el("span", "muted", "Ask ChatGPT, Claude or another AI to describe you, then paste what it writes."), button("Copy prompt", async (e) => { try { await navigator.clipboard.writeText(EXTERNAL_AI_PROMPT); e.target.textContent = "Prompt copied"; } catch { app.notify?.("Copy is unavailable."); } }));
  const paste = Object.assign(el("textarea"), { rows: 4, placeholder: "Paste the summary from ChatGPT, Claude, or another AI", maxLength: 20000 });
  paste.setAttribute("aria-label", "AI summary");
  const add = button("Add", async () => {
    if (!paste.value.trim()) { status.textContent = "Paste an AI summary first."; return; }
    status.textContent = "Learning…"; add.disabled = true;
    try { done(await app.userProfile("addSource", { kind: "ai", text: paste.value })); paste.value = ""; } catch (e) { status.textContent = e.message; }
    add.disabled = false;
  }, "btn primary");
  rows.append(accounts, files, ai, paste, add);
  card.append(rows, status);
}

// Every provider key in one list, as Linger's Security page does.
export async function mountApiKeys(section, app) {
  const card = el("div", "settings-card");
  section.append(card);
  async function render() {
    const [web, voice, meet, managed] = await Promise.all([
      app.webSearch?.("snapshot").catch(() => null), app.voiceLive?.("status").catch(() => null), app.meetings?.("status").catch(() => null), app.managed?.("snapshot").catch(() => null)]);
    const rows = [];
    if (managed) rows.push({ name: "Composio", use: "Connected apps sign-in", has: !!managed.configured, save: (k) => app.managed("configure", { apiKey: k }), link: () => app.managed("openProjectSettings") });
    if (voice) rows.push({ name: "xAI", use: "Live voice", has: voice.hasKey, save: (k) => app.voiceLive("setKey", { key: k }), remove: () => app.voiceLive("removeKey"), link: () => app.voiceLive("openKeyPage") });
    if (meet) rows.push({ name: "Soniox", use: "Meeting transcripts", has: meet.hasKey, save: (k) => app.meetings("setKey", { key: k }), remove: () => app.meetings("removeKey"), link: () => app.voiceLive("openKeyPage", { provider: "soniox" }) });
    for (const b of web?.backends || []) if (!b.keyless) rows.push({ name: b.name, use: "Web search", has: b.hasKey, save: (k) => app.webSearch("setKey", { backend: b.id, key: k }), remove: () => app.webSearch("removeKey", { backend: b.id }), link: () => app.webSearch("openKeyPage", { backend: b.id }) });
    card.replaceChildren(el("p", "muted", "Keys are encrypted with Windows and never shown again. Model provider keys are under Models; the Marketplace key is under Account."));
    const list = el("ul", "api-key-list");
    for (const r of rows) {
      const li = el("li", "api-key-row");
      const label = el("div"); label.append(el("strong", "", r.name), el("span", "muted", r.use));
      const state = el("span", "mcp-state " + (r.has ? "is-ok" : "is-off"), r.has ? "Key saved" : "No key");
      const actions = el("div", "agent-card-actions");
      const edit = button(r.has ? "Replace" : "Add key", () => {
        const input = Object.assign(el("input"), { type: "password", autocomplete: "off", placeholder: r.name + " API key" });
        input.setAttribute("aria-label", r.name + " API key");
        const msg = el("span", "muted");
        actions.replaceChildren(input, button("Save", async () => { try { await r.save(input.value.trim()); await render(); } catch (e) { msg.textContent = e.message; } }, "btn primary"), button("Cancel", () => render()), msg);
        input.focus();
      }, "btn");
      actions.append(edit);
      if (r.has && r.remove) actions.append(button("Remove", async () => { await r.remove(); await render(); }, "btn ghost"));
      if (r.link) actions.append(button("Get a key", () => r.link(), "btn ghost"));
      li.append(label, state, actions);
      list.append(li);
    }
    card.append(list);
  }
  await render();
}

// Computers: this PC, and the computers you pair through Tailscale (Linger's Settings → Computers).
export async function mountComputers(section, app) {
  const card = el("div", "settings-card");
  section.append(card);
  const hw = await app.library?.("hardware").catch(() => null);
  card.append(el("h3", "", "This computer"));
  const facts = el("ul", "computer-facts");
  const add = (k, v) => { if (v) { const li = el("li"); li.append(el("span", "muted", k), el("strong", "", String(v))); facts.append(li); } };
  if (hw) {
    const gib = (mib) => (mib / 1024).toFixed(1) + " GiB";
    add("System", systemName(hw.platform));
    add("Memory", hw.ramMiB ? gib(hw.ramMiB) + (hw.availableRamMiB ? " · " + gib(hw.availableRamMiB) + " free" : "") : "");
    add("Graphics", (hw.gpus || []).map((g) => g.name || g.Name).filter(Boolean).join(", "));
    add("Local models run on", gpuOf(hw) ? "GPU · " + gpuOf(hw).name + " (" + gib(gpuOf(hw).freeMiB) + " free)" : "CPU");
  }
  if (!facts.children.length) facts.append(el("li", "muted", "Hardware details are unavailable."));
  card.append(facts);
  card.append(el("h3", "", "Other computers"));
  const tn = await app.tailnet?.("snapshot").catch(() => null);
  card.append(el("p", "muted", tn?.signedIn ? "Tailscale is on (" + tn.address + "). Share a room so agents on your other computers can join." : tn?.installed ? "Sign in to Tailscale to pair your other computers privately." : "Pair other computers privately with Tailscale. Rooms you share can include agents running on them."));
  const actions = el("div", "agent-card-actions");
  actions.append(button("Open Tailscale pairing", () => app.openTailnet()));
  card.append(actions);
}
