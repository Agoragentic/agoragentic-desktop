import {agentAvatar} from "./agent-avatar.js";
import {controlIcon} from "./control-icon.js";

// Room panel: a tabbed side panel beside a room conversation.
//   Work   – everything running, queued or waiting on you, plus recent results, each linked to its card in the chat.
//   Files  – versioned room documents and every file shared in the conversation.
//   Agents – room members with what each is doing right now.

const TAB_KEY = "room-panel-tab";
const TABS = [["work", "Work"], ["files", "Files"], ["agents", "Agents"], ["routines", "Routines"]];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// "Every day at 9:00" / "Mon, Wed at 17:30" from a room skill schedule.
export function describeSchedule(schedule) {
  if (!schedule) return "";
  const time = new Date(2000, 0, 1, schedule.hour, schedule.minute).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (schedule.kind === "weekly") {
    const days = (schedule.weekdays || []).slice().sort();
    const label = days.join() === "1,2,3,4,5" ? "Weekdays" : days.map((d) => WEEKDAYS[d]).join(", ");
    return label + " at " + time;
  }
  return "Every day at " + time;
}
// "in 3 h" / "in 2 d" for a future timestamp (milliseconds or ISO).
export function untilTime(when, now = Date.now()) {
  const t = typeof when === "number" ? when : Date.parse(when || "");
  if (!Number.isFinite(t)) return "";
  const s = Math.round((t - now) / 1000);
  if (s <= 60) return "any moment";
  const m = Math.round(s / 60);
  if (m < 60) return "in " + m + " min";
  const h = Math.round(m / 60);
  if (h < 24) return "in " + h + " h";
  return "in " + Math.round(h / 24) + " d";
}
const ACTIVE = new Set(["Working", "Sending", "Submitting", "Stopping"]);
const WAITING = new Set(["Needs approval"]);

function element(tag, text, cls) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}
function sizeLabel(n) {
  if (!Number.isFinite(n)) return "";
  if (n >= 1048576) return (n / 1048576).toFixed(1) + " MB";
  return n >= 1024 ? Math.ceil(n / 1024) + " KB" : n + " B";
}
export function relativeTime(iso, now = Date.now()) {
  const t = Date.parse(iso || "");
  if (!Number.isFinite(t)) return "";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return m + " min ago";
  const h = Math.round(m / 60);
  if (h < 24) return h + " h ago";
  const d = Math.round(h / 24);
  return d < 7 ? d + " d ago" : new Date(t).toLocaleDateString();
}

// Groups snapshot tasks into what needs the person, what runs, and what waits.
export function groupWork(view) {
  const tasks = view?.tasks || [];
  return {
    waiting: tasks.filter((t) => WAITING.has(t.status)),
    running: tasks.filter((t) => ACTIVE.has(t.status)),
    queued: tasks.filter((t) => !WAITING.has(t.status) && !ACTIVE.has(t.status)),
    recent: view?.recent || [],
  };
}

// Finds the timeline card for a work item: delegated steps, plans, plan steps, code edits, notes or a message.
function findCard(thread, item) {
  if (!thread || !item) return null;
  if (item.key) {
    const k = CSS.escape(item.key);
    const card =
      thread.querySelector(`[data-step-id="${k}"]`) ||
      thread.querySelector(`[data-plan-id="${k}"]`) ||
      thread.querySelector(`[data-code-edit-id="${k}"]`) ||
      thread.querySelector(`[data-note-id="${k}"]`);
    if (card) return card;
  }
  return item.at ? thread.querySelector(`[data-created="${CSS.escape(item.at)}"]`) : null;
}
export function revealInThread(node) {
  if (!node) return false;
  const smooth = !matchMedia("(prefers-reduced-motion: reduce)").matches;
  node.scrollIntoView({block: "center", behavior: smooth ? "smooth" : "auto"});
  node.classList.remove("turn-flash");
  void node.offsetWidth;
  node.classList.add("turn-flash");
  setTimeout(() => node.classList.remove("turn-flash"), 1800);
  return true;
}

export async function openRoomDetails({app, root, roomId, conversationId, trigger}) {
  const existing = root.querySelector(".room-context");
  if (existing) { existing.querySelector(".context-close").click(); return; }
  const panel = element("aside", "", "room-context");
  panel.setAttribute("aria-label", "Room details");
  const bar = element("header");
  const close = element("button", "×", "context-close");
  close.type = "button";
  close.setAttribute("aria-label", "Close room details");
  close.title = "Close room details";
  bar.append(element("h2", "Room"), close);

  const tabs = element("div", "", "context-tabs");
  tabs.setAttribute("role", "tablist");
  tabs.setAttribute("aria-label", "Room panel");
  const views = {};
  const tabButtons = {};
  for (const [key, label] of TABS) {
    const tab = element("button", "", "context-tab");
    tab.type = "button";
    tab.id = "room-tab-" + key;
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-controls", "room-view-" + key);
    tab.append(element("span", label), element("span", "", "context-count"));
    tab.onclick = () => select(key, true);
    tabButtons[key] = tab;
    tabs.append(tab);
    const view = element("div", "", "context-body");
    view.id = "room-view-" + key;
    view.setAttribute("role", "tabpanel");
    view.setAttribute("aria-labelledby", tab.id);
    view.tabIndex = 0;
    views[key] = view;
  }
  tabs.addEventListener("keydown", (event) => {
    const order = TABS.map(([k]) => k);
    const i = order.indexOf(current);
    const n = order.length;
    const next = event.key === "ArrowRight" ? order[(i + 1) % n] : event.key === "ArrowLeft" ? order[(i + n - 1) % n] : null;
    if (!next) return;
    event.preventDefault();
    select(next, true);
    tabButtons[next].focus();
  });
  let current = sessionStorage.getItem(TAB_KEY) || "work";
  if (!views[current]) current = "work";
  function select(key, remember) {
    current = key;
    if (remember) sessionStorage.setItem(TAB_KEY, key);
    for (const [k, tab] of Object.entries(tabButtons)) {
      const on = k === key;
      tab.setAttribute("aria-selected", String(on));
      tab.tabIndex = on ? 0 : -1;
      views[k].hidden = !on;
    }
  }
  const setCount = (key, n, alert) => {
    const badge = tabButtons[key].querySelector(".context-count");
    badge.textContent = n ? String(n) : "";
    badge.classList.toggle("is-alert", !!alert);
  };

  panel.append(bar, tabs, ...Object.values(views));
  for (const view of Object.values(views)) view.append(element("p", "Loading…", "context-muted"));
  select(current, false);
  root.append(panel);
  root.classList.add("with-room-context");
  trigger.setAttribute("aria-expanded", "true");
  close.focus();

  let timer;
  close.onclick = () => {
    clearInterval(timer);
    root.classList.remove("with-room-context");
    panel.remove();
    trigger.setAttribute("aria-expanded", "false");
    trigger.focus();
  };
  panel.onkeydown = (event) => {
    if (event.key === "Escape") { event.stopPropagation(); close.click(); }
  };
  const thread = () => root.querySelector(".thread");

  function showButton(item, label = "Show in chat") {
    const go = element("button", label, "context-jump");
    go.type = "button";
    go.onclick = () => {
      if (!revealInThread(findCard(thread(), item))) app.notify?.("That item is no longer in this conversation.");
    };
    return go;
  }

  function workRow(item) {
    const row = element("div", "", "context-work-row");
    row.dataset.state = WAITING.has(item.status) ? "waiting" : ACTIVE.has(item.status) ? "active" : "idle";
    const avatar = item.agentId
      ? agentAvatar({name: item.owner, portrait: item.portrait, avatarSerial: item.avatarSerial, avatarSeed: item.avatarSeed})
      : controlIcon("goal");
    avatar.setAttribute("aria-hidden", "true");
    const copy = element("div", "", "context-work-copy");
    const head = element("div", "", "context-work-head");
    head.append(element("strong", item.owner), element("span", item.status, "context-pill"));
    copy.append(head, element("p", item.task || item.type, "context-work-task"));
    const meta = element("div", "", "context-work-meta");
    meta.append(element("span", [item.type, item.target].filter(Boolean).join(" · ")));
    const when = relativeTime(item.at);
    if (when) meta.append(element("span", when));
    if (findCard(thread(), item)) meta.append(showButton(item));
    copy.append(meta);
    row.append(avatar, copy);
    return row;
  }

  let lastWork = "";
  let activity = {tasks: [], recent: []};
  async function renderWork() {
    if (!conversationId || typeof app.roomActivity !== "function") {
      views.work.replaceChildren(element("p", "Room work is unavailable here.", "context-muted"));
      return;
    }
    try {
      activity = await app.roomActivity("snapshot", {conversationId});
    } catch (error) {
      views.work.replaceChildren(element("p", error.message, "context-muted"));
      return;
    }
    if (!panel.isConnected) return;
    const groups = groupWork(activity);
    setCount("work", groups.waiting.length + groups.running.length + groups.queued.length, groups.waiting.length > 0);
    const snapshot = JSON.stringify(activity);
    if (snapshot === lastWork) return;
    lastWork = snapshot;
    const parts = [];
    for (const [title, list] of [["Needs you", groups.waiting], ["Running", groups.running], ["Queued", groups.queued], ["Recent", groups.recent]]) {
      if (!list.length) continue;
      const section = element("section", "", "context-work-section");
      section.append(element("h3", title));
      for (const item of list) section.append(workRow(item));
      parts.push(section);
    }
    if (!parts.length || (!groups.waiting.length && !groups.running.length && !groups.queued.length))
      parts.unshift(element("p", "Nothing is running. Plans, delegated steps, code edits and goals started in this room appear here.", "context-muted context-empty"));
    views.work.replaceChildren(...parts);
  }

  async function renderFilesAndAgents() {
    try {
      const [data, chat] = await Promise.all([
        app.roomLibrary("snapshot", {roomId}),
        conversationId && typeof app.chat === "function" ? app.chat("get", {id: conversationId}).catch(() => null) : null,
      ]);
      if (!panel.isConnected) return;
      const room = data.rooms.find((item) => item.id === roomId);
      if (!room) throw Error("This room is unavailable.");

      // Files
      const pages = data.pages.filter((page) => page.roomId === roomId);
      const documents = element("section");
      documents.append(element("h3", "Documents"));
      if (!pages.length) documents.append(element("p", "No documents in this room yet.", "context-muted"));
      for (const page of pages) {
        const item = element("details", "", "context-document");
        const title = element("summary");
        const docIcon = element("span", "≡", "context-file");
        docIcon.setAttribute("aria-hidden", "true");
        title.append(docIcon, element("span", page.title), element("small", "v" + page.version));
        item.append(title, element("div", page.body || "This document is empty.", "context-page-body"));
        documents.append(item);
      }
      const shared = element("section");
      shared.append(element("h3", "Shared in chat"));
      const files = [];
      for (const m of chat?.messages || [])
        for (const a of m.attachments || [])
          if (a && typeof a === "object" && a.name) files.push({file: a, message: m});
      if (!files.length) shared.append(element("p", "Files you drop, paste or attach in this room appear here.", "context-muted"));
      for (const {file, message} of files.reverse()) {
        const row = element("div", "", "context-file-row");
        const icon = element("span", "", "context-file");
        icon.append(controlIcon("documents"));
        icon.setAttribute("aria-hidden", "true");
        const copy = element("div", "", "context-work-copy");
        copy.append(element("strong", file.name));
        const meta = element("div", "", "context-work-meta");
        const who = message.role === "user" ? "You" : message.agentName || "Agent";
        meta.append(element("span", [sizeLabel(file.size), who, relativeTime(message.created)].filter(Boolean).join(" · ")));
        if (message.created) meta.append(showButton({key: "", at: message.created}));
        copy.append(meta);
        row.append(icon, copy);
        shared.append(row);
      }
      setCount("files", pages.length + files.length);
      const manage = element("button", "Open rooms and library", "context-library");
      manage.type = "button";
      manage.onclick = () => app.openRooms();
      views.files.replaceChildren(documents, shared, manage);

      // Agents, with what each is doing now
      const members = element("section");
      members.append(element("h3", "Agents"));
      for (const id of room.memberAgentIds) {
        const member = data.agents.find((agent) => agent.id === id);
        if (!member) continue;
        const row = element("div", "", "context-agent");
        const copy = element("div");
        copy.append(element("strong", member.name));
        const subtitle = [id === room.ownerAgentId ? "Room owner" : null, member.goal].filter(Boolean).join(" · ");
        if (subtitle) copy.append(element("small", subtitle));
        const doing = (activity.tasks || []).find((t) => t.agentId === id);
        if (doing) {
          const now = element("span", doing.status + " · " + (doing.task || doing.type), "context-agent-now");
          now.dataset.state = ACTIVE.has(doing.status) ? "active" : WAITING.has(doing.status) ? "waiting" : "idle";
          copy.append(now);
        }
        row.append(agentAvatar(member), copy);
        members.append(row);
      }
      if (members.childElementCount === 1) members.append(element("p", "No agents assigned.", "context-muted"));
      setCount("agents", members.querySelectorAll(".context-agent").length);
      views.agents.replaceChildren(members);
    } catch (error) {
      if (!panel.isConnected) return;
      const retry = element("button", "Retry");
      retry.type = "button";
      retry.onclick = renderFilesAndAgents;
      views.files.replaceChildren(element("p", error.message, "context-muted"), retry);
      views.agents.replaceChildren(element("p", error.message, "context-muted"));
    }
  }

  // Routines: saved room skills that run on a schedule or when their sources change.
  let lastRoutines = "";
  async function renderRoutines(force = false) {
    if (!conversationId || typeof app.roomSkills !== "function") {
      views.routines.replaceChildren(element("p", "Routines are unavailable here.", "context-muted"));
      return;
    }
    let skills;
    try {
      skills = await app.roomSkills("snapshot", { conversationId });
    } catch (error) {
      views.routines.replaceChildren(element("p", error.message, "context-muted"));
      return;
    }
    if (!panel.isConnected) return;
    const triggerView = typeof app.eventTriggers === "function" ? await app.eventTriggers("list", { conversationId }).catch(() => null) : null;
    const triggers = triggerView?.triggers || [];
    const automated = skills.filter((s) => s.schedule || s.sourceTrigger?.enabled || triggers.some((t) => t.skillId === s.id));
    setCount("routines", automated.filter((s) => s.enabled).length);
    const snapshot = JSON.stringify([skills, triggers]);
    if (!force && current === "routines" && panel.contains(document.activeElement) && document.activeElement.closest?.(".context-trigger-form")) return; // don't redraw under the person's typing
    if (snapshot === lastRoutines) return;
    lastRoutines = snapshot;
    const parts = [];
    const intro = element("p", "", "context-muted");
    intro.textContent = skills.length
      ? "Saved room skills, and when they run on their own."
      : "Finish a room goal, then save it as a skill to repeat it here on a schedule or when its sources change.";
    parts.push(intro);
    for (const skill of skills) {
      const row = element("div", "", "context-routine");
      row.dataset.state = !skill.enabled ? "paused" : skill.scheduleError ? "error" : skill.schedule || skill.sourceTrigger?.enabled ? "on" : "manual";
      const head = element("div", "", "context-work-head");
      head.append(element("strong", skill.name), element("span", !skill.enabled ? "Paused" : skill.schedule ? "Scheduled" : skill.sourceTrigger?.enabled ? "Watching sources" : "Manual", "context-pill"));
      const when = [];
      if (skill.schedule) when.push(describeSchedule(skill.schedule));
      if (skill.sourceTrigger?.enabled) when.push("when its sources change");
      const meta = element("div", "", "context-work-meta");
      meta.append(element("span", when.length ? when.join(" · ") : "Runs when you start it"));
      if (skill.enabled && skill.nextRunAt) meta.append(element("span", "Next " + untilTime(skill.nextRunAt)));
      if (skill.lastTriggeredAt) meta.append(element("span", "Last " + relativeTime(skill.lastTriggeredAt)));
      const actions = element("div", "", "context-routine-actions");
      const act = (label, fn) => {
        const b = element("button", label, "context-jump");
        b.type = "button";
        b.onclick = async () => {
          b.disabled = true;
          try { await fn(); lastRoutines = ""; await renderRoutines(); void renderWork(); }
          catch (error) { app.notify?.(error.message); }
          finally { b.disabled = false; }
        };
        return b;
      };
      if (skill.enabled) actions.append(act("Run now", () => app.roomSkills("run", { id: skill.id, conversationId })));
      actions.append(act(skill.enabled ? "Pause" : "Resume", () => app.roomSkills(skill.enabled ? "disable" : "enable", { id: skill.id, conversationId })));
      row.append(head, element("p", skill.objective || "", "context-work-task"), meta);
      if (skill.scheduleError) row.append(element("p", skill.scheduleError, "context-routine-error"));
      if (triggerView) row.append(triggerBlock(skill, triggers.filter((t) => t.skillId === skill.id), triggerView.kinds));
      row.append(actions);
      parts.push(row);
    }
    const edit = element("button", skills.length ? "Change schedules in Goals and skills" : "Open Goals and skills", "context-library");
    edit.type = "button";
    edit.onclick = () => {
      const controls = root.querySelector("details.room-work-controls");
      if (controls) { controls.open = true; controls.scrollIntoView({ block: "nearest" }); controls.querySelector("summary")?.focus(); }
    };
    parts.push(edit);
    views.routines.replaceChildren(...parts);
  }

  // Event triggers under each routine: list, test, remove, and a compact form to add one.
  function triggerBlock(skill, list, kinds) {
    const box = element("div", "", "context-triggers");
    const refresh = async () => { lastRoutines = ""; await renderRoutines(true); };
    for (const t of list) {
      const item = element("div", "", "context-trigger");
      const appName = { github: "GitHub", linear: "Linear", slack: "Slack" }[t.app] || "an app";
      const label = t.kind === "email" ? "When an email mentions “" + t.match + "”" : t.kind === "goal-finished" ? "When a room goal finishes in this room"
        : t.kind === "app" ? "When something happens in " + appName + (t.match ? " mentioning “" + t.match + "”" : "") : "Webhook";
      item.append(element("span", label, "context-trigger-label"));
      if (t.url) {
        const url = element("code", t.url, "context-trigger-url");
        const copy = element("button", "Copy", "context-jump");
        copy.type = "button";
        copy.onclick = async () => { try { await navigator.clipboard.writeText(t.url); copy.textContent = "Copied"; } catch { app.notify?.("Copy failed."); } };
        item.append(url, copy);
      }
      if (t.lastResult) item.append(element("span", "Last: " + t.lastResult.result + " · " + relativeTime(t.lastResult.at), "context-trigger-last"));
      const actions = element("div", "", "context-routine-actions");
      for (const [name, act] of [["Test", () => app.eventTriggers("test", { id: t.id })], ["Remove", () => app.eventTriggers("remove", { id: t.id })]]) {
        const b = element("button", name, "context-jump");
        b.type = "button";
        b.setAttribute("aria-label", name + " trigger: " + label);
        b.onclick = async () => { b.disabled = true; try { const r = await act(); if (r?.result) app.notify?.("Trigger test: " + r.result); } catch (e) { app.notify?.(e.message); } await refresh(); };
        actions.append(b);
      }
      item.append(actions);
      box.append(item);
    }
    const form = element("div", "", "context-trigger-form");
    const kind = document.createElement("select");
    kind.setAttribute("aria-label", "New trigger for " + skill.name);
    kind.append(new Option("Add trigger…", ""));
    for (const [k, label] of Object.entries(kinds)) {
      if (k !== "app") { kind.append(new Option(label, k)); continue; }
      for (const [id, name] of [["github", "GitHub notification"], ["linear", "Linear issue update"], ["slack", "Slack mention or DM"]]) kind.append(new Option("When there's a new " + name, "app:" + id));
    }
    const match = document.createElement("input");
    match.placeholder = "Words in the sender or subject";
    match.setAttribute("aria-label", "Email words for " + skill.name);
    match.hidden = true;
    const add = element("button", "Add", "context-jump");
    add.type = "button";
    add.hidden = true;
    kind.onchange = () => {
      const isApp = kind.value.startsWith("app:");
      match.hidden = kind.value !== "email" && !isApp;
      match.placeholder = isApp ? "Only when it contains these words (optional)" : "Words in the sender or subject";
      match.setAttribute("aria-label", (isApp ? "Trigger words for " : "Email words for ") + skill.name);
      add.hidden = !kind.value;
      if (!match.hidden) match.focus();
    };
    add.onclick = async () => {
      try {
        const [k, appId] = kind.value.split(":");
        await app.eventTriggers("add", { kind: k, app: appId, skillId: skill.id, conversationId, match: match.value, roomId });
        await refresh();
      } catch (e) { app.notify?.(e.message); }
    };
    form.append(kind, match, add);
    box.append(form);
    return box;
  }

  await renderWork();
  await renderFilesAndAgents();
  await renderRoutines();
  // Work changes often; refresh it while the panel is open and the window is visible.
  timer = setInterval(() => {
    if (!panel.isConnected) return clearInterval(timer);
    if (document.hidden) return;
    void renderWork().then(() => (current === "agents" ? renderFilesAndAgents() : current === "routines" ? renderRoutines() : null));
  }, 5000);
}
