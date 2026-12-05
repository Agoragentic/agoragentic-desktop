const categories = {
  tool: "Agent tools", connector: "Connectors", provider: "Hosted inference",
  runtime: "Runtimes", gateway: "Gateways", integration: "Other features",
};
const availability = {
  "built-in": "Built in", optional: "Optional", pilot: "Pilot",
  "authorization-only": "Authorization only", disabled: "Unavailable", "discovery-only": "Discovery only",
};
const defaults = {
  "built-in": "Built in", "host-gated": "Available where the host permits", "agent-default": "Included in default agent tools",
  off: "Off until enabled", "requires-setup": "Requires setup", blocked: "Unavailable", "catalog-only": "Reference only",
};
const actions = {
  read: "Read", inference: "Inference", "local-write": "Local changes", "reviewed-write": "Reviewed changes",
  "reviewed-spend": "Authorized spend", delegation: "Delegate work", "approval-dependent": "Depends on tool and grant",
  "connect-only": "Connect account only", none: "No executable action",
};
const PAGE_SIZE = 16;

function el(tag, text) {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  return element;
}

export async function mountCapabilityInventory(host, app) {
  const card = el("section");
  card.className = "settings-card";
  const title = el("h3", "Capability inventory");
  const note = el("p", "See what Desktop can do, what each feature needs, and where provider testing has been recorded.");
  note.className = "muted";
  const status = el("p", "Loading capabilities…");
  status.setAttribute("role", "status");
  card.append(title, note, status);
  host.append(card);

  let inventory;
  try { inventory = await app.settings("capabilityInventory"); }
  catch (error) {
    status.textContent = "Could not load the capability inventory. " + error.message;
    return;
  }
  if (inventory?.schema !== "agoragentic.desktop.capability-inventory.v1" || !Array.isArray(inventory.entries)) {
    status.textContent = "Could not read this version of the capability inventory.";
    return;
  }

  const controls = el("div");
  controls.className = "row";
  const search = el("input");
  search.type = "search";
  search.maxLength = 160;
  search.placeholder = "Search capabilities";
  search.setAttribute("aria-label", "Search capabilities");
  const category = el("select");
  category.setAttribute("aria-label", "Capability category");
  for (const [value, label] of [["", "All categories"], ...Object.entries(categories)]) {
    const option = el("option", label);
    option.value = value;
    category.append(option);
  }
  controls.append(search, category);
  const results = el("div");
  const navigation = el("div");
  navigation.className = "row";
  const previous = el("button", "Previous");
  const next = el("button", "Next");
  for (const button of [previous, next]) {
    button.type = "button";
    button.className = "btn ghost small";
  }
  navigation.append(previous, next);
  card.append(controls, results, navigation);
  let page = 0;

  function renderEntry(row) {
    const item = el("section");
    item.className = "settings-card";
    item.append(el("h4", row.label), el("p", availability[row.availability] + " · " + actions[row.action]),
      el("p", "Default: " + defaults[row.defaultState]), el("p", "Access: " + row.authentication));
    const details = el("details");
    const live = row.live.status === "historical-observation" ?
      "Prior live observation: " + row.live.scope : "Current live qualification: not assessed.";
    const testStatus = row.testsPresent ? "Test files are present. Generation does not run them." : "No test file is bound to this entry.";
    const sourceList = el("ul");
    for (const file of row.sources) sourceList.append(el("li", file));
    const testList = el("ul");
    for (const file of row.tests) testList.append(el("li", file));
    details.append(el("summary", "Details and evidence"), el("p", row.detail), el("p", live), el("p", testStatus),
      el("p", "Source files"), sourceList);
    if (row.testsPresent) details.append(el("p", "Test files"), testList);
    if (row.live.reference) details.append(el("p", "Live evidence reference: " + row.live.reference));
    item.append(el("p", row.live.status === "historical-observation" ? "Prior live observation recorded" : "Live qualification not assessed"), details);
    return item;
  }

  function render() {
    const query = search.value.trim().toLowerCase();
    const filtered = inventory.entries.filter(row =>
      (!category.value || category.value === row.category) &&
      [row.label, row.id, row.detail, row.authentication, categories[row.category], availability[row.availability], actions[row.action]]
        .join(" ").toLowerCase().includes(query));
    const start = page * PAGE_SIZE;
    const end = Math.min(start + PAGE_SIZE, filtered.length);
    results.replaceChildren(...filtered.slice(start, end).map(renderEntry));
    status.textContent = filtered.length ? "Showing " + (start + 1) + "–" + end + " of " + filtered.length + " capabilities." : "No capabilities match.";
    previous.disabled = page === 0;
    next.disabled = end >= filtered.length;
    navigation.hidden = filtered.length <= PAGE_SIZE;
  }
  search.oninput = category.onchange = () => { page = 0; render(); };
  previous.onclick = () => { page--; render(); };
  next.onclick = () => { page++; render(); };
  render();
}
