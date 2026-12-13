import {openBrief} from "./daily-brief.js";
const GROUP_LABELS = { attention: "Needs attention", active: "In progress", scheduled: "Scheduled" };
const EMPTY_LABELS = { attention: "No work needs attention.", active: "No work is in progress.", scheduled: "No upcoming work is scheduled." };

const element = (tag, className, label) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (label) node.textContent = label;
  return node;
};

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
function time(value) {
  const date = new Date(value);
  if (!value || !Number.isFinite(date.getTime())) return null;
  const node = element("time", "", dateFormat.format(date));
  node.dateTime = date.toISOString();
  return node;
}

function field(label, value, note) {
  const item = element("div", "work-overview-field");
  const definition = element("dd");
  definition.append(value);
  if (note) definition.append(element("small", "work-overview-note", note));
  item.append(element("dt", "", label), definition);
  return item;
}

function action(label, className, onClick) {
  const button = element("button", className, label);
  button.type = "button";
  button.addEventListener("click", onClick);
  return button;
}

function entry(row, group, openChat, openGoal, app) {
  const item = element("li", "work-overview-row");
  const title = element("div", "work-overview-row-title");
  title.append(element("p", "work-overview-kind", row.kind), element("h3", "", row.title));
  const status = element("span", "work-overview-status", row.status);
  status.dataset.category = group;
  title.append(status);

  const fields = element("dl", "work-overview-fields");
  fields.append(
    field("Owner", row.owner || "Unknown"),
    field("Model", row.model || "Not recorded"),
    field("Last activity", time(row.lastActivity?.at) || "Not recorded", row.lastActivity?.label),
    field("Next check", time(row.nextCheckAt) || "No time set")
  );

  item.append(title, fields);
  const follow = row.conversationId && openChat
    ? action("Open chat", "btn small", () => openChat(row.conversationId))
    : row.goalId && openGoal ? action("Open goal", "btn small", () => openGoal(row.goalId)) : null;
  if (follow) {
    follow.dataset.workKey = row.id;
    follow.setAttribute("aria-label", follow.textContent + " for " + row.title);
    item.append(follow);
  }
  if (["Chat schedule","Source scan"].includes(row.kind)) {
    item.append(action("History and controls","btn small",async()=>{
      const {showRunDetails}=await import("./run-details.js");
      await showRunDetails(app,row.kind,row.id.slice(row.kind.length+1));
    }));
  }
  return item;
}

export function mountWorkOverview(host, { app, openGoal }) {
  const view = element("section", "work-overview");
  view.setAttribute("aria-label", "Work overview");
  const head = element("header", "work-overview-head");
  const title = element("div");
  const worker = element("p", "work-overview-worker", "Scan worker status loading…");
  title.append(element("h1", "", "Work"), worker);
  const refreshButton = action("Refresh", "btn small", () => void refresh());
  const actions=element("div","chat-work-actions");
  if(app.proactive)actions.append(action("Today’s brief","btn small",()=>openBrief(app)));
  actions.append(refreshButton);
  head.append(title, actions);

  const filters = element("div", "work-overview-filters");
  filters.setAttribute("role", "group");
  filters.setAttribute("aria-label", "Filter work by status");
  const status = element("p", "work-overview-feedback", "Loading work…");
  status.setAttribute("role", "status");
  const results = element("div", "work-overview-groups");
  view.append(head, filters, status, results);
  host.append(view);

  let current = null;
  let selected = "all";
  let pending;
  let signature;
  let disposed = false;
  const tabs = new Map();
  for (const [id, label] of [["all", "All work"], ...Object.entries(GROUP_LABELS)]) {
    const button = action(label, "work-overview-filter", () => {
      selected = id;
      renderGroups();
    });
    button.setAttribute("aria-pressed", String(id === selected));
    tabs.set(id, button);
    filters.append(button);
  }

  function renderGroups() {
    for (const [id, tab] of tabs) tab.setAttribute("aria-pressed", String(id === selected));
    if (!current) return;
    const focused = document.activeElement?.dataset.workKey;
    const requested = selected === "all" ? current.groups : current.groups.filter(group => group.id === selected);
    const nodes = requested.map(group => {
      const section = element("section", "work-overview-group");
      const heading = element("h2", "", GROUP_LABELS[group.id]);
      const count = element("span", "work-overview-count", String(group.total));
      const header = element("header", "work-overview-group-head");
      header.append(heading, count);
      section.append(header);
      if (!group.rows.length) {
        section.append(element("p", "work-overview-empty", EMPTY_LABELS[group.id]));
      } else {
        const list = element("ul", "work-overview-list");
        for (const row of group.rows) list.append(entry(row, group.id, app.openChat?.bind(app), openGoal, app));
        section.append(list);
        if (group.total > group.rows.length) {
          section.append(element("p", "work-overview-empty", "Showing " + group.rows.length + " of " + group.total + " items."));
        }
      }
      return section;
    });
    results.replaceChildren(...nodes);
    if (focused) {
      const restored = Array.from(results.querySelectorAll("[data-work-key]")).find(button => button.dataset.workKey === focused);
      (restored || tabs.get(selected)).focus();
    }
  }

  function drawWorker(scanWorker) {
    const pulse = time(scanWorker.lastHeartbeatAt);
    if (!pulse) {
      worker.textContent = scanWorker.status === "stopped" ? "Scan worker stopped" : "No scan worker heartbeat recorded";
      return;
    }
    const detail = scanWorker.status === "stale" ? "Scan worker heartbeat stale" :
      scanWorker.status === "stopped" ? "Scan worker stopped. Last heartbeat" : "Scan worker last checked in";
    worker.replaceChildren(detail + " ", pulse);
  }

  async function refresh() {
    if (disposed || pending) return pending;
    refreshButton.disabled = true;
    pending = Promise.resolve().then(() => app.workInbox("overview")).then(snapshot => {
      if (disposed) return;
      current = snapshot;
      drawWorker(snapshot.scanWorker);
      const nextSignature = JSON.stringify(snapshot.groups);
      if (nextSignature !== signature) {
        renderGroups();
        signature = nextSignature;
      }
      status.textContent = "";
    }).catch(() => {
      if (disposed) return;
      status.textContent = current ? "Could not refresh Work. Showing the last loaded activity." : "Could not load Work. Try Refresh.";
    }).finally(() => {
      pending = null;
      refreshButton.disabled = false;
    });
    return pending;
  }

  void refresh();
  const heartbeatTimer = setInterval(() => { if (!document.hidden) void refresh(); }, 30000);
  return { refresh, dispose() { disposed = true; clearInterval(heartbeatTimer); } };
}
