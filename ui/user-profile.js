// Profile, Wiki and Learning, built from sources the person approves.
//   Profile  – written background, career timeline and an owner card with the sources behind it.
//   Wiki     – today's report plus projects, topics, people and companies (learned and from your own notes).
//   Learning – consent, which records to learn from, and the individual learned details.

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
const PROVIDER = { github: ["GH", "#f0f3f6", "#111"], gmail: ["M", "#ea4335"], notion: ["N", "#e9e9e7", "#111"], googledrive: ["D", "#1fa463"], googlecalendar: ["31", "#1a73e8"], slack: ["S", "#4a154b"], outlook: ["O", "#0a64c9"], linear: ["L", "#5e6ad2"], "local-folder": ["F", "#2b3a52"], file: ["F", "#2b3a52"] };
const KIND_TITLE = { project: "Projects", topic: "Topics", person: "People", company: "Companies" };
const TAB_KEY = "profile-tab";

function providerTile(provider, title) {
  const [glyph, bg, fg] = PROVIDER[provider] || [String(provider || "?").slice(0, 1).toUpperCase(), "#2b3a52"];
  const t = el("span", "profile-source-tile", glyph);
  t.style.background = bg;
  if (fg) t.style.color = fg;
  t.title = title || provider;
  return t;
}
function initials(name) {
  return String(name || "?").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("") || "?";
}
function shortDate(iso) {
  const d = new Date(iso || "");
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
// Wiki entries from learning plus the person's own typed notes, grouped by kind.
export function wikiSections(profile, notes = []) {
  const out = { project: [], topic: [], person: [], company: [] };
  for (const e of profile?.entities || []) if (out[e.kind]) out[e.kind].push({ ...e, origin: "learned" });
  for (const n of notes) {
    if (!out[n.type]) continue;
    if (out[n.type].some((x) => x.name.toLowerCase() === String(n.title).toLowerCase())) continue;
    out[n.type].push({ id: n.id, kind: n.type, name: n.title, summary: n.body, updated: n.updated, origin: "note", sourceRefs: [] });
  }
  for (const k of Object.keys(out)) out[k].sort((a, b) => String(b.updated || "").localeCompare(String(a.updated || "")));
  return out;
}
export function periodLabel(t) {
  const start = t.start || "", end = t.end || "";
  if (start && end && end !== start) return start + " – " + end;
  if (!start && end) return "–" + end;
  return start || end || "";
}

export async function mountProfile(root, app) {
  let state = await app.userProfile("snapshot");
  const page = el("div", "user-profile-page");
  const head = el("div", "profile-head");
  const tabs = el("div", "profile-tabs");
  tabs.setAttribute("role", "tablist");
  const status = el("p", "status profile-status");
  status.setAttribute("role", "status");
  const views = {};
  const tabButtons = {};
  for (const [k, label] of [["profile", "Profile"], ["wiki", "Wiki"], ["memory", "Memory"], ["guides", "Guides"], ["learning", "Learning"]]) {
    const t = button(label, () => select(k, true), "profile-tab");
    t.setAttribute("role", "tab");
    t.id = "profile-tab-" + k;
    tabButtons[k] = t;
    tabs.append(t);
    const v = el("div", "profile-view");
    v.setAttribute("role", "tabpanel");
    v.setAttribute("aria-labelledby", t.id);
    views[k] = v;
  }
  head.append(tabs);
  page.append(head, status, ...Object.values(views));
  root.replaceChildren(page);
  let current = sessionStorage.getItem(TAB_KEY) || "profile";
  function select(k, remember) {
    current = k;
    if (remember) sessionStorage.setItem(TAB_KEY, k);
    for (const [key, t] of Object.entries(tabButtons)) {
      t.setAttribute("aria-selected", String(key === k));
      views[key].hidden = key !== k;
    }
  }
  select(views[current] ? current : "profile", false);

  async function act(action, extra = {}) {
    try {
      state = await app.userProfile(action, { ...extra, expectedRevision: state.revision });
      status.textContent = "";
      await renderAll();
      return true;
    } catch (e) {
      status.textContent = e.message;
      return false;
    }
  }

  // Onboarding: one button learns from every imported record the person keeps checked.
  async function learnCard(host) {
    const card = el("section", "profile-onboard");
    card.append(el("h2", "", "Let Agoragentic learn about you"));
    card.append(el("p", "muted", "Your local model reads the records you choose from connected apps and writes a background, a career timeline and wiki pages. Everything cites its source, stays on this computer, and can be edited or forgotten."));
    const catalog = await app.userProfile("catalog").catch(() => []);
    const chosen = new Set(catalog.map((s) => s.ref));
    if (!catalog.length) {
      card.append(el("p", "", "No imported records yet. Connect an app, then use Refresh data on it to import records."));
      card.append(button("Connect an app", () => app.openConnections(), "btn primary"));
      host.append(card);
      return;
    }
    const list = el("div", "profile-onboard-sources");
    for (const s of catalog.slice(0, 12)) {
      const label = el("label", "profile-onboard-source");
      const c = el("input");
      c.type = "checkbox";
      c.checked = true;
      c.onchange = () => (c.checked ? chosen.add(s.ref) : chosen.delete(s.ref));
      label.append(c, providerTile(s.provider, s.provider), el("span", "", s.title));
      list.append(label);
    }
    const go = button("Learn about me", async () => {
      go.disabled = true;
      go.textContent = "Learning…";
      status.textContent = "Reading approved records with your local model. This can take a minute.";
      const ok = (await act("configure", { consent: true, sources: [...chosen] })) && (await act("refresh", { sources: [...chosen] }));
      if (ok) status.textContent = "Profile updated from " + chosen.size + " source" + (chosen.size === 1 ? "" : "s") + ".";
      go.disabled = false;
      go.textContent = "Learn about me";
    }, "btn primary");
    card.append(list, go);
    host.append(card);
  }

  async function renderProfile() {
    const v = views.profile;
    v.replaceChildren();
    const learned = state.background || (state.timeline || []).length || (state.entities || []).length;
    if (!state.consent || !learned) await learnCard(v);
    if (!state.consent && !state.owner && !learned) return;
    const layout = el("div", "profile-layout");
    const main = el("div", "profile-main");
    const side = el("aside", "profile-owner");

    // Background
    const bgHead = el("div", "profile-section-head");
    bgHead.append(el("h2", "", "Background"));
    const bgText = el("p", "profile-background", state.background?.text || "No background yet. Learn from your sources, or write one yourself.");
    if (!state.background) bgText.classList.add("muted");
    bgHead.append(button(state.background ? "Edit" : "Write", () => {
      const box = el("textarea");
      box.rows = 4;
      box.maxLength = 1200;
      box.value = state.background?.text || "";
      box.setAttribute("aria-label", "Background");
      const row = el("div", "row");
      row.append(button("Save", () => act("editBackground", { text: box.value }), "btn primary"), button("Cancel", () => renderProfile()));
      bgText.replaceWith(box);
      bgHead.after(row);
      box.focus();
    }, "profile-link"));
    main.append(bgHead, bgText);
    if (state.background?.edited) main.append(el("small", "muted", "Written by you"));

    // Timeline
    const timeline = el("div", "profile-timeline");
    for (const t of (state.timeline || []).slice().reverse()) {
      const row = el("article", "profile-timeline-row");
      const when = el("div", "profile-when", periodLabel(t));
      const body = el("div", "profile-what");
      const org = el("div", "profile-org");
      org.append(el("strong", "", t.organization || t.role));
      if (t.location) org.append(el("span", "muted", " · " + t.location));
      body.append(org);
      if (t.role && t.organization) body.append(el("div", "profile-role", t.role));
      if (t.summary) body.append(el("p", "muted", t.summary));
      if (t.highlights?.length) {
        const ul = el("ul", "profile-highlights");
        for (const h of t.highlights) ul.append(el("li", "", h));
        body.append(ul);
      }
      const acts = el("div", "profile-row-actions");
      acts.append(
        button("Edit", () => {
          const box = el("textarea");
          box.rows = 2;
          box.value = t.summary || "";
          box.setAttribute("aria-label", "Summary for " + (t.organization || t.role));
          acts.replaceChildren(box, button("Save", () => act("editEntry", { kind: "timeline", id: t.id, summary: box.value }), "btn primary"), button("Cancel", () => renderProfile()));
          box.focus();
        }, "profile-link"),
        button("Forget", () => act("forgetEntry", { kind: "timeline", id: t.id }), "profile-link"),
      );
      body.append(acts);
      row.append(when, body);
      timeline.append(row);
    }
    if ((state.timeline || []).length) main.append(el("h2", "profile-subhead", "Experience"), timeline);

    // Owner card
    const owner = state.owner || {};
    side.append(el("div", "profile-owner-name", owner.name || "You"));
    side.append(el("div", "profile-avatar", initials(owner.name || "You")));
    const dl = el("dl", "profile-owner-facts");
    dl.append(el("dt", "", "Organization"), el("dd", "", owner.organization || "—"));
    const learnedCount = (state.facts || []).length + (state.timeline || []).length + (state.entities || []).length;
    dl.append(el("dt", "", "Learned"), el("dd", "", learnedCount + " item" + (learnedCount === 1 ? "" : "s")));
    if (state.updated) dl.append(el("dt", "", "Updated"), el("dd", "", shortDate(state.updated)));
    side.append(dl);
    side.append(el("div", "profile-owner-label", "Sources"));
    const tiles = el("div", "profile-source-tiles");
    const providers = [...new Map((state.approvedSources || []).map((s) => [s.provider, s])).values()];
    for (const s of providers) tiles.append(providerTile(s.provider, s.provider));
    const add = button("+", () => select("learning", true), "profile-source-add");
    add.setAttribute("aria-label", "Choose sources");
    tiles.append(add);
    side.append(tiles);
    side.append(button("Edit profile", () => {
      const name = el("input"), org = el("input");
      name.value = owner.name || "";
      org.value = owner.organization || "";
      name.placeholder = "Your name";
      org.placeholder = "Organization";
      name.setAttribute("aria-label", "Your name");
      org.setAttribute("aria-label", "Organization");
      const form = el("div", "profile-owner-edit");
      form.append(name, org, button("Save", () => act("editOwner", { name: name.value, organization: org.value }), "btn primary"), button("Cancel", () => renderProfile()));
      side.replaceChildren(form);
      name.focus();
    }, "profile-link"));
    if (state.consent) side.append(button("Refresh profile", async (e) => {
      e.currentTarget.disabled = true;
      status.textContent = "Reading approved records with your local model…";
      if (await act("refresh", { sources: (state.approvedSources || []).map((s) => s.ref) })) status.textContent = "Profile refreshed.";
    }, "btn"));
    if (state.wikiError) side.append(el("p", "profile-warning", state.wikiError));

    layout.append(main, side);
    v.append(layout);
  }

  async function renderWiki() {
    const v = views.wiki;
    v.replaceChildren();
    const [daily, notes] = await Promise.all([
      app.userProfile("daily").catch(() => null),
      app.knowledge("recent", { limit: 40 }).catch(() => []),
    ]);
    const sections = wikiSections(state, notes);
    const grid = el("div", "wiki-grid");
    const left = el("div", "wiki-col"), right = el("div", "wiki-col");

    // Daily report
    const dr = el("section", "wiki-section");
    dr.append(el("h2", "", "Daily report"));
    const card = el("article", "wiki-daily");
    if (daily) {
      card.append(el("div", "wiki-daily-date", new Date(daily.date).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })));
      card.append(el("strong", "", daily.headline));
      if (daily.highlights.length) {
        card.append(el("div", "wiki-label", "Highlights"));
        const ul = el("ul");
        for (const h of daily.highlights) ul.append(el("li", "", h));
        card.append(ul);
      }
      if (daily.next.length) {
        card.append(el("div", "wiki-label", "Next"));
        const ul = el("ul");
        for (const h of daily.next) ul.append(el("li", "", h));
        card.append(ul);
      }
    } else card.append(el("p", "muted", "No report yet."));
    dr.append(card);
    left.append(dr);

    const openEntry = (e) => {
      const d = document.createElement("dialog");
      d.className = "wiki-entry-dialog";
      d.append(el("div", "wiki-label", e.kind[0].toUpperCase() + e.kind.slice(1)), el("h2", "", e.name), el("p", "", e.summary || "No summary yet."));
      d.append(el("small", "muted", e.origin === "note" ? "From your notes" : "Learned from " + (e.sourceRefs || []).length + " source" + ((e.sourceRefs || []).length === 1 ? "" : "s") + (e.edited ? " · edited by you" : "")));
      const row = el("div", "row");
      if (e.origin === "learned")
        row.append(
          button("Edit summary", () => {
            const box = el("textarea");
            box.rows = 3;
            box.value = e.summary || "";
            box.setAttribute("aria-label", "Summary");
            row.replaceChildren(box, button("Save", async () => { d.close(); await act("editEntry", { kind: "entity", id: e.id, summary: box.value }); }, "btn primary"));
            box.focus();
          }),
          button("Forget", async () => { d.close(); await act("forgetEntry", { kind: "entity", id: e.id }); }),
        );
      row.append(button("Close", () => d.close()));
      d.append(row);
      d.addEventListener("close", () => d.remove(), { once: true });
      document.body.append(d);
      d.showModal();
    };
    const section = (kind, host, style) => {
      const items = sections[kind];
      const sec = el("section", "wiki-section");
      const h = el("div", "wiki-section-head");
      h.append(el("h2", "", KIND_TITLE[kind]));
      let all = false;
      const body = el("div", "wiki-" + style);
      const draw = () => {
        body.replaceChildren();
        const shown = all ? items : items.slice(0, style === "list" ? 6 : style === "people" ? 4 : 3);
        for (const e of shown) {
          const c = button("", () => openEntry(e), "wiki-card wiki-card--" + style);
          if (style === "people") c.append(el("span", "wiki-initials", initials(e.name)));
          if (style === "list") c.append(el("span", "wiki-company-icon", "▦"));
          const text = el("span", "wiki-card-text");
          text.append(el("strong", "", e.name), el("small", "muted", (e.origin === "note" ? "Your note" : "Learned") + (e.updated ? " · " + shortDate(e.updated) : "")));
          c.append(text);
          c.setAttribute("aria-label", e.name + ", " + kind);
          body.append(c);
        }
        if (!items.length) body.append(el("p", "muted wiki-empty", kind === "person" ? "Collaborators named in your sources appear here." : "Nothing yet. Learn from your sources, or add a " + kind + " note in Knowledge."));
      };
      if (items.length > (style === "list" ? 6 : style === "people" ? 4 : 3)) {
        const more = button("View all →", () => { all = !all; more.textContent = all ? "Show less" : "View all →"; draw(); }, "profile-link");
        h.append(more);
      }
      draw();
      sec.append(h, body);
      host.append(sec);
    };
    section("project", left, "cards");
    section("topic", left, "cards");
    section("person", right, "people");
    section("company", right, "list");
    grid.append(left, right);
    v.append(grid);
  }

  async function renderLearning() {
    const v = views.learning;
    v.replaceChildren();
    const intro = el("p", "muted", "Choose which imported records Agoragentic may learn from. Learned details keep their source references, so you can correct or forget them.");
    const consentLabel = el("label", "profile-consent");
    const consent = el("input");
    consent.type = "checkbox";
    consent.checked = state.consent;
    consentLabel.append(consent, document.createTextNode(" Allow profile learning"));
    // Automatic learning, as Linger's wiki: new account syncs, files, links and meeting notes are learned on their own.
    const autoLabel = el("label", "profile-consent");
    const auto = el("input");
    auto.type = "checkbox";
    auto.checked = !!state.auto;
    auto.disabled = !state.consent;
    autoLabel.append(auto, document.createTextNode(" Learn automatically when accounts sync, after meetings and every night"));
    auto.onchange = async () => {
      const ok = await act("configure", auto.checked ? { consent: true, auto: true } : { consent: true, auto: false, sources: (state.approvedSources || []).slice(0, 12).map((x) => x.ref) });
      if (!ok) auto.checked = !!state.auto;
    };
    const selected = new Set((state.approvedSources || []).map((x) => x.ref));
    const sources = el("div", "stack");
    const available = await app.userProfile("catalog").catch(() => []);
    const list = available.length ? available : state.approvedSources || [];
    if (!list.length) sources.append(el("p", "muted", "No imported connection records are available yet."));
    for (const s of list) {
      const label = el("label", "profile-source");
      const c = el("input");
      c.type = "checkbox";
      c.checked = state.auto ? true : selected.has(s.ref);
      c.disabled = !!state.auto;
      c.onchange = () => (c.checked ? selected.add(s.ref) : selected.delete(s.ref));
      label.append(c, providerTile(s.provider, s.provider), el("span", "", s.title + " · " + s.provider));
      sources.append(label);
    }
    const note = el("textarea");
    note.rows = 3;
    note.placeholder = "Optional note about yourself to include in this refresh";
    note.setAttribute("aria-label", "Note about yourself");
    const refresh = button("Refresh from approved sources", async () => {
      await act("refresh", state.auto ? { note: note.value } : { sources: [...selected], note: note.value });
    }, "btn primary");
    consent.onchange = async () => {
      const ok = await act("configure", { consent: consent.checked, sources: [...selected] });
      if (!ok) consent.checked = state.consent;
    };
    const sourcePanel = el("section", "panel stack");
    sourcePanel.append(el("h2", "", "Approved sources"));
    if (state.auto) sourcePanel.append(el("p", "muted", "Learning from every connected account, file, link and meeting note, newest first." + (state.lastLearned ? " Last learned " + new Date(state.lastLearned).toLocaleString() + "." : "") + " Forget a detail to stop learning from its source."));
    sourcePanel.append(sources, note, refresh);
    const facts = el("section", "panel stack");
    facts.append(el("h2", "", "Learned details"));
    if (!state.facts.length) facts.append(el("p", "muted", state.consent ? "No details yet. Approve sources and refresh." : "Enable profile learning to begin."));
    for (const f of state.facts) {
      const card = el("article", "profile-fact");
      const actions = el("div", "row");
      actions.append(
        button("Correct", () => {
          const edit = el("textarea");
          edit.value = f.text;
          edit.maxLength = 600;
          edit.setAttribute("aria-label", "Correction");
          actions.replaceChildren(edit, button("Save correction", () => act("correct", { factId: f.id, text: edit.value })), button("Cancel", () => renderLearning()));
          edit.focus();
        }),
        button("Forget", () => act("forget", { factId: f.id })),
      );
      card.append(el("p", "", f.text), el("small", "muted", (f.confidence || "low") + " · " + (f.sourceRefs || []).join(", ")), actions);
      facts.append(card);
    }
    v.append(intro, consentLabel, autoLabel, sourcePanel, facts);
  }

  async function renderAll() {
    await Promise.all([renderProfile(), renderWiki(), renderLearning()]);
  }
  await renderAll();
  if (typeof app.ownerMemory === "function") await mountOwnerMemory(views.memory, app);
  if (typeof app.memoryAgent === "function") await mountGithubMemoryAgent(views.memory, app);
  if (typeof app.guides === "function") await mountGuides(views.guides, app);
}

async function mountGithubMemoryAgent(host, app) {
  const section = el("section", "owner-memory-area github-memory-agent");
  const status = el("p", "status"); status.setAttribute("role", "status");
  section.append(el("h2", "", "GitHub Memory Agent"), el("p", "muted", "Pick repositories to give a read-only Memory Agent a durable, sourced briefing. Repository text is treated as data, never instructions. You can pause or forget it at any time."), status);
  host.append(section);
  let state = await app.memoryAgent("snapshot").catch((e) => { status.textContent = e.message; return null; });
  const draw = () => {
    section.querySelectorAll(".github-memory-body").forEach((x) => x.remove());
    const body = el("div", "github-memory-body");
    const choose = async (load, selectedIds = []) => {
        load.disabled = true; status.textContent = "Loading repositories…";
        try {
          const all = []; let page = 1, listed;
          do { listed = await app.githubRepo("list", { page }); all.push(...(listed.repos || [])); page++; } while (listed.hasMore && page <= 20);
          const picks = el("div", "stack"); const selected = new Set(selectedIds); const limit = 8;
          for (const repo of all) { const label = el("label", "profile-source"); const box = el("input"); box.type = "checkbox"; box.checked = selected.has(repo.id); box.disabled = !box.checked && selected.size >= limit; box.onchange = () => { if (box.checked) selected.add(repo.id); else selected.delete(repo.id); picks.querySelectorAll("input[type=checkbox]").forEach((item) => { item.disabled = !item.checked && selected.size >= limit; }); }; label.append(box, el("span", "", repo.fullName + (repo.private ? " · private" : ""))); picks.append(label); }
          const save = button("Save selected repositories", async () => { save.disabled = true; try { state = await app.memoryAgent("configureGithub", { repositories: all.filter(r => selected.has(r.id)) }); draw(); status.textContent = "Memory Agent updated."; if (state.conversationId) app.openChat?.(state.conversationId); } catch (e) { status.textContent = e.message; save.disabled = false; } }, "btn primary");
          body.append(el("h3", "", "GitHub repositories"), el("p", "muted", "Choose up to 8 repositories. Existing selections are checked."), picks, save);
        } catch (e) { status.textContent = e.message; body.append(button("Connect GitHub", () => app.openConnections?.(), "btn primary")); load.disabled = false; }
    };
    if (!state || state.status === "empty") {
      const load = button("Choose GitHub repositories", () => choose(load, (state?.repositories || []).map((repo) => repo.id)), "btn primary");
      body.append(load);
    } else {
      body.append(el("p", "", (state.account ? "Connected as " + state.account.login + ". " : "") + state.repositories.length + " selected repository" + (state.repositories.length === 1 ? "" : "ies") + "."));
      const list = el("ul", "owner-memory-results"); for (const repo of state.repositories) { const li = el("li", "", repo.fullName + (repo.recent.length ? " · " + repo.recent.length + " recent items" : "")); list.append(li); } body.append(list);
      if (state.changes.length) { body.append(el("h3", "", "Changes since last check")); const changes = el("ul", "owner-memory-results"); for (const c of state.changes.slice(0, 8)) { const li = el("li", "", c.repo + " · " + c.summary); for (const item of (c.items || []).slice(0, 4)) { const link = document.createElement("a"); link.href = item.source; link.target = "_blank"; link.rel = "noreferrer"; link.textContent = item.title; li.append(document.createTextNode(" · "), link); } changes.append(li); } body.append(changes); }
      if (state.status === "revoked") body.append(el("p", "profile-warning", "GitHub access changed or was revoked. Reconnect and choose sources again."));
      const actions = el("div", "owner-memory-actions");
      actions.append(button("Change repositories", () => { body.replaceChildren(); const load = button("Loading repositories…", () => {}, "btn primary"); body.append(load); choose(load, (state.repositories || []).map((repo) => repo.id)); }, "btn"));
      actions.append(button("Refresh", async () => { state = await app.memoryAgent("refreshGithub"); draw(); }, "btn"), button(state.enabled ? "Pause" : "Resume", async () => { state = await app.memoryAgent("setEnabled", { enabled: !state.enabled }); draw(); }, "btn"), button("Forget repositories", async () => { state = await app.memoryAgent("forget"); draw(); }, "btn ghost"));
      if (state.conversationId) actions.append(button("Open Memory Agent chat", () => app.openChat?.(state.conversationId), "btn primary"));
      body.append(actions);
    }
    section.append(body);
  };
  draw();
}

// Guides (Nod's skill library): procedures for recurring tasks. Only their names go into each prompt; the full steps
// are added when a message needs one.
async function mountGuides(host, app) {
  let list = [];
  const status = el("p", "status"); status.setAttribute("role", "status");
  async function load() { try { list = (await app.guides("list")).guides; draw(); } catch (e) { status.textContent = e.message; } }
  function editor(g = null) {
    const form = el("div", "guide-editor");
    const name = Object.assign(el("input"), { value: g?.name || "", maxLength: 80, placeholder: "Name, e.g. Weekly status email" }); name.setAttribute("aria-label", "Guide name");
    const desc = Object.assign(el("input"), { value: g?.description || "", maxLength: 200, placeholder: "When to use it" }); desc.setAttribute("aria-label", "When to use it");
    const body = Object.assign(el("textarea"), { value: g?.body || "", rows: 8, maxLength: 6000, placeholder: "1. …\n2. …" }); body.setAttribute("aria-label", "Steps");
    const save = button("Save guide", async () => { try { await app.guides("save", { name: name.value, description: desc.value, body: body.value }); await load(); } catch (e) { status.textContent = e.message; } }, "btn primary");
    form.append(name, desc, body, save, button("Cancel", draw, "btn ghost"));
    return form;
  }
  function draw() {
    host.replaceChildren();
    const intro = el("section", "owner-memory-intro");
    intro.append(el("h2", "", "Guides"), el("p", "muted", "Steps for tasks you repeat. Your assistant sees only their names, and reads a guide's steps when a message needs it, which keeps replies quick on local models. Press “Save as guide” under finished work, or write one here. Saving under the same name updates it and keeps the earlier version."));
    const add = button("New guide", () => { add.replaceWith(editor()); });
    intro.append(add, status);
    host.append(intro);
    if (!list.length) host.append(el("p", "muted", "No guides yet."));
    for (const g of list) {
      const card = el("section", "owner-memory-note guide-card" + (g.enabled === false ? " is-tentative" : ""));
      card.append(el("strong", "", g.name + " · v" + g.version), el("p", "muted", (g.description || "") + " · " + (g.source === "learned" ? "learned from a chat" : "written by you") + " · used " + (g.uses || 0) + " time" + (g.uses === 1 ? "" : "s")));
      const steps = el("details"); steps.append(el("summary", "", "Steps"));
      const actions = el("div", "owner-memory-actions");
      actions.append(
        button("Edit", async () => { const full = await app.guides("get", { id: g.id }); card.replaceWith(editor(full)); }, "btn ghost"),
        button(g.enabled === false ? "Turn on" : "Turn off", async () => { list = (await app.guides("setEnabled", { id: g.id, enabled: g.enabled === false })).guides; draw(); }, "btn ghost"),
        button("Remove", async () => { list = (await app.guides("remove", { id: g.id })).guides; draw(); }, "btn ghost"));
      card.append(steps, actions);
      steps.ontoggle = async () => { if (steps.open && steps.childElementCount === 1) { const full = await app.guides("get", { id: g.id }); steps.append(el("pre", "guide-steps", full.body)); } };
      host.append(card);
    }
  }
  await load();
}

// Memory from your own words (Nod): notes in areas, each with the words of yours it came from. Tentative notes were
// inferred and wait for you to confirm them; nothing an agent reads (emails, pages, files) can add a note.
const AREA_ORDER = ["about", "preferences", "people", "routines", "lessons"];
async function mountOwnerMemory(host, app) {
  let m;
  const status = el("p", "status"); status.setAttribute("role", "status");
  async function run(action, p) { try { m = await app.ownerMemory(action, p); status.textContent = action === "learn" ? (m.added ? "Added " + m.added + " note" + (m.added === 1 ? "" : "s") + " to confirm." : "Nothing new to keep.") : ""; draw(); } catch (e) { status.textContent = e.message; } }
  function draw() {
    host.replaceChildren();
    const intro = el("section", "owner-memory-intro");
    intro.append(el("h2", "", "Memory"), el("p", "muted", "What your assistant keeps from your own messages. Each note shows the words it came from. Notes it inferred are tentative until you confirm them; type “remember that …” in any chat to add one directly. Emails, pages, files and agent replies never add notes."));
    const learn = button("Learn from my recent messages", () => { learn.disabled = true; learn.setAttribute("aria-busy", "true"); void run("learn").finally(() => { learn.disabled = false; learn.removeAttribute("aria-busy"); }); });
    intro.append(learn, status);
    intro.append(button("Export active memory", async () => {
      try {
        const exported = await app.ownerMemory("export", { ids: m.notes.filter((n) => !n.archivedAt).map((n) => n.id) });
        const blob = new Blob([exported.content], { type: "text/markdown;charset=utf-8" });
        const link = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: exported.filename });
        link.click(); URL.revokeObjectURL(link.href); status.textContent = "Requested export of " + exported.count + " active note" + (exported.count === 1 ? "" : "s") + " locally.";
      } catch (e) { status.textContent = e.message; }
    }, "btn ghost"));
    host.append(intro);
    const pending = m.notes.filter((n) => n.status === "tentative" && !n.archivedAt);
    if (pending.length) {
      const sec = el("section", "owner-memory-area owner-memory-pending");
      sec.append(el("h3", "", "To confirm (" + pending.length + ")"));
      for (const n of pending) sec.append(noteRow(n));
      host.append(sec);
    }
    for (const area of AREA_ORDER) {
      const notes = m.notes.filter((n) => n.area === area && n.status === "confirmed" && !n.archivedAt);
      const sec = el("section", "owner-memory-area");
      sec.append(el("h3", "", m.areas[area]));
      if (!notes.length) sec.append(el("p", "muted", "Nothing yet."));
      for (const n of notes) sec.append(noteRow(n));
      host.append(sec);
    }
    const archived = m.notes.filter((n) => n.archivedAt);
    if (archived.length) {
      const sec = el("section", "owner-memory-area is-tentative"); sec.append(el("h3", "", "Archived (not used by agents)"));
      for (const n of archived) sec.append(noteRow(n, true));
      host.append(sec);
    }
    const search = el("section", "owner-memory-search");
    search.append(el("h3", "", "Search past chats"));
    const q = Object.assign(el("input"), { type: "search", placeholder: "What did I say about…", maxLength: 200 }); q.setAttribute("aria-label", "Search past chats");
    const results = el("ol", "owner-memory-results");
    q.onkeydown = async (e) => {
      if (e.key !== "Enter") return;
      const { results: r } = await app.ownerMemory("searchChats", { query: q.value }).catch(() => ({ results: [] }));
      results.replaceChildren(...(r.length ? r.map((x) => { const li = el("li"); const open = button(x.title, () => app.openChat?.(x.conversationId), "btn ghost link"); li.append(open, el("span", "muted", " · " + x.who + ": "), el("span", "", x.excerpt)); return li; }) : [el("li", "muted", "No matches.")]));
    };
    search.append(q, results);
    host.append(search);
  }
  function noteRow(n, archived = false) {
    const row = el("div", "owner-memory-note" + (n.status === "tentative" ? " is-tentative" : ""));
    const text = el("p", "", n.text);
    const quote = el("blockquote", "muted", "“" + n.quote + "”");
    const actions = el("div", "owner-memory-actions");
    const origin=n.source?.conversationId || n.conversationId;
    row.append(el("small","muted",(n.status==="tentative"?"Inferred from your words":"Confirmed by you")+(origin?" · From chat":" · Local note")));
    if (origin) actions.append(button("Open source chat", () => app.openChat?.(origin), "btn ghost"));
    if (!archived && n.status === "tentative") actions.append(button("Confirm", () => run("confirm", { id: n.id }), "btn primary"));
    actions.append(button("Edit", () => {
      const input = Object.assign(el("input"), { value: n.text, maxLength: 240 }); input.setAttribute("aria-label", "Edit note");
      const save = button("Save", () => run("edit", { id: n.id, text: input.value }), "btn primary");
      text.replaceWith(input); actions.replaceChildren(save, button("Cancel", draw, "btn ghost")); input.focus();
    }, "btn ghost"), archived ? button("Restore", () => run("restore", { id: n.id }), "btn primary") : button("Archive", () => run("archive", { id: n.id }), "btn ghost"), button("Forget", () => run("forget", { id: n.id }), "btn ghost"));
    row.append(text, quote, actions);
    return row;
  }
  try { m = await app.ownerMemory("snapshot"); draw(); } catch (e) { host.replaceChildren(el("p", "status", e.message)); }
}
