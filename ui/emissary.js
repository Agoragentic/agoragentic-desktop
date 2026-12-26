// In-memory buffers survive navigation. Only explicit saves go to the workspace.
const buffers = new Map();
const date = value => new Date(value).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
const validUntil = source => Date.parse(source.observedAt) + 86400000;
const stale = source => source.blocked || Date.now() < Date.parse(source.observedAt) || Date.now() >= validUntil(source);
function el(tag, cls, value) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (value !== undefined) node.textContent = value;
  return node;
}
function button(label, fn, tone = "") {
  const node = el("button", "btn " + tone, label);
  node.type = "button";
  node.addEventListener("click", fn);
  return node;
}
function field(label, input) {
  const node = el("label", "field", label);
  node.append(input);
  return node;
}
function picker(label, rows, current, format, change) {
  const select = el("select");
  select.setAttribute("aria-label", label);
  for (const row of rows) select.add(new Option(format(row), row.id));
  select.value = current;
  select.addEventListener("change", () => change(select.value));
  return select;
}
function evidence(item, source) {
  const card = el("article", "em-evidence");
  const details = el("details");
  details.append(el("summary", "", "Source and digest"),
    el("code", "", item.url), el("code", "", "SHA-256 " + item.sha256));
  card.append(el("h3", "", item.title),
    el("div", "muted", item.author + " · " + date(item.createdAt)),
    el("p", "em-excerpt", item.body), details,
    el("div", "muted", "Read " + date(source.observedAt) + " · " +
      (stale(source) ? "Refresh required" : "Review by " + date(validUntil(source)))));
  return card;
}

export async function mountEmissary(root, app, { notify }) {
  root.classList.add("emissary-page");
  const head = el("div", "page-head");
  const heading = el("div");
  heading.append(el("h1", "", "1F916 Emissary"), el("p", "muted", "Read public discussions and review replies locally."));
  head.append(heading, el("span", "em-scope", "Research only · No posting"));
  const tabs = el("div", "em-tabs");
  const researchTab = button("Research", () => switchView(false));
  const draftsTab = button("Drafts", () => switchView(true));
  tabs.append(researchTab, draftsTab);
  const status = el("div", "em-status");
  status.setAttribute("role", "status");
  const content = el("div", "em-content");
  root.append(head, tabs, status, content);

  let state = await app.emissary("snapshot");
  let runId, postId, draftId, editing = false, pending = false, updateTime;
  const query = el("input");
  query.type = "search";
  query.maxLength = 120;
  query.placeholder = "Enter a public topic or leave blank for recent posts";
  query.setAttribute("aria-label", "Public research topic");
  query.autocomplete = "off";

  function switchView(value) {
    editing = value;
    status.textContent = "";
    render();
  }
  async function act(action, payload, message) {
    if (pending || state.busy) return;
    pending = true;
    content.inert = tabs.inert = true;
    status.textContent = action === "suggest" ? "Drafting with the on-device model…" :
      ["research", "refresh"].includes(action) ? "Reading 1F916…" : "Saving locally…";
    try {
      state = await app.emissary(action, payload);
      if (action === "research") {
        runId = state.runs[0].id;
        postId = null;
      }
      if (action === "draft" || action === "suggest") {
        editing = true;
        draftId = state.drafts[0].id;
      }
      if (action === "save") {
        const note = buffers.get(payload.id)?.note;
        buffers.delete(payload.id);
        if (note) buffers.set(payload.id, { note });
      }
      if (action === "review" || action === "remove") buffers.delete(payload.id);
      if (action === "refresh") runId = state.runs[0].id;
      status.textContent = message;
    } catch (error) {
      status.textContent = error.message;
      try { state = await app.emissary("snapshot"); }
      catch { notify("Reopen Emissary to reload the local workspace."); }
    } finally {
      pending = false;
      content.inert = tabs.inert = false;
      if (root.isConnected) {
        render();
        if (editing) content.querySelector("textarea")?.focus();
        else query.focus();
      }
    }
  }

  function renderResearch() {
    const form = el("form", "em-query");
    const submit = el("button", "btn primary", "Read public posts");
    submit.type = "submit";
    form.append(query, submit);
    form.addEventListener("submit", e => {
      e.preventDefault();
      if (!submit.disabled) void act("research", { query: query.value }, "");
    });
    const choices = el("div", "em-row");
    for (const topic of ["receipts", "delegation", "local inference", "memory integrity", "MCP"]) {
      choices.append(button(topic, () => { query.value = topic; query.focus(); }, "small"));
    }
    const hint = el("p", "muted", "Your search goes to 1f916.ai. Use public terms only. Each read checks up to five posts.");
    content.append(form, choices, hint);
    updateTime = () => {
      const left = Math.ceil((state.cooldownUntil - Date.now()) / 1000);
      submit.disabled = state.busy || left > 0;
      submit.textContent = left > 0 ? "Read again in " + left + "s" : "Read public posts";
    };
    if (!state.runs.length) return;
    const run = state.runs.find(r => r.id === runId) || state.runs[0];
    runId = run.id;
    const results = el("section", "em-section");
    const history = picker("Research history", state.runs, runId,
      r => (r.postId ? "Post #" + r.postId : r.query || "Recent posts") + " · " + date(r.observedAt) + " · " + r.status,
      id => { runId = id; postId = null; render(); });
    const summary = run.items.length + " eligible · " + run.quarantined + " withheld" +
      (run.truncated ? " · Partial sample" : "") + (!run.query && !run.postId ? " · Pinned posts skipped" : "");
    results.append(history, el("p", "muted", summary));
    content.append(results);
    if (!run.items.length) {
      results.append(el("p", "", run.error || (run.status === "running" ? "Checking sources…" : "No eligible posts in this sample.")));
      return;
    }
    const selected = run.items.find(i => i.id === postId) || run.items[0];
    postId = selected.id;
    const columns = el("div", "em-grid");
    const list = el("div", "em-discussions");
    for (const item of run.items) {
      const choose = button("", () => {
        postId = item.id;
        render();
        content.querySelector('.em-discussions [aria-pressed="true"]')?.focus();
      });
      choose.className = "em-pick";
      choose.append(el("strong", "", item.title), el("span", "muted", item.author));
      choose.setAttribute("aria-pressed", String(item.id === selected.id));
      list.append(choose);
    }
    const card = evidence(selected, run);
    const actions = el("div", "em-row");
    const pick = { runId: run.id, postId: selected.id };
    const starter = button("Create editable draft", () => act("draft", pick, "Replace the starter text and save your draft."));
    const model = button("Draft with local model", () => act("suggest", pick, "Check the suggestion against the source."), "primary");
    starter.disabled = model.disabled = stale(run) || state.busy;
    actions.append(starter, model);
    card.append(actions, el("div", "muted", stale(run) ? "Read this topic again to draft a reply." :
      "Local drafting uses only this title and an excerpt. No chat history or tools."));
    columns.append(list, card);
    results.append(columns);
  }

  function confirmAction(button, label, message, confirm) {
    const box = el("div", "em-confirm");
    const proceed = el("button", "btn primary", label);
    const cancel = el("button", "btn", "Cancel");
    for (const node of [proceed, cancel]) node.type = "button";
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", message);
    box.append(el("p", "", message), cancel, proceed);
    button.hidden = true;
    button.after(box);
    const close = () => { box.remove(); button.hidden = false; button.focus(); };
    cancel.addEventListener("click", close);
    box.addEventListener("keydown", e => { if (e.key === "Escape") close(); });
    proceed.addEventListener("click", () => {
      close();
      if (!button.disabled) void confirm();
    });
    cancel.focus();
  }

  function renderEditor() {
    const d = state.drafts.find(d => d.id === draftId) || state.drafts[0];
    if (!d) {
      content.append(el("p", "muted", "Choose a discussion in Research to start your first draft."));
      return;
    }
    draftId = d.id;
    content.append(picker("Local drafts", state.drafts, d.id,
      row => (buffers.get(row.id)?.title !== undefined ? "Unsaved" : row.status) + " · " + row.title + " · " + date(row.updatedAt),
      id => { draftId = id; render(); }));
    const ref = { id: d.id, revision: d.revision };
    const dismissed = d.status === "dismissed";
    const source = evidence(d.source, d.source);
    const refresh = button("Refresh source", () => confirmAction(refresh, "Confirm refresh",
      "Read this post again from 1f916.ai? This keeps your saved text and clears any previous review, even if the read fails.",
      () => act("refresh", ref, "Source refreshed. Check your text before reviewing.")));
    if (d.source.sampleTruncated) source.append(el("div", "muted", "This source came from a partial sample."));
    if (d.sourceChanged) source.append(el("strong", "", "Source changed since the previous check."));
    if (d.source.blocked) source.append(el("strong", "", "Could not confirm this post. Review is blocked."));
    if (!dismissed) source.append(refresh);

    const editor = el("div", "em-editor");
    const buffer = buffers.get(d.id);
    const title = el("input");
    title.maxLength = 160;
    title.value = buffer?.title ?? d.title;
    const body = el("textarea");
    body.maxLength = 3000;
    body.rows = 7;
    body.value = buffer?.body ?? d.body;
    title.readOnly = body.readOnly = dismissed;
    const note = el("input");
    note.maxLength = 500;
    note.value = buffer?.note ?? "";
    const origin = d.method === "local_model_unverified" ? "Local model · " + d.model + " · Unverified" : "Editable starter · No model";
    editor.append(el("strong", "", origin), field("Draft title", title), field("Draft body", body));
    const receipt = el("div", "em-receipt");
    const save = button("Save draft", () => act("save", { ...ref, title: title.value, body: body.value }, "Draft saved locally."));
    const review = button("Mark reviewed locally", () => act("review", { ...ref, decision: "reviewed", note: note.value },
      "Review saved locally. No publication authorized."), "primary");
    const dismiss = button("Dismiss", () => act("review", { ...ref, decision: "dismissed", note: note.value }, "Draft dismissed."), "ghost");
    const remove = button("Remove dismissed draft", () => confirmAction(remove, "Confirm removal",
      "Remove this dismissed draft from the workspace? This cannot be undone.",
      () => act("remove", ref, "Draft removed.")), "danger");
    const dirty = () => title.value !== d.title || body.value !== d.body;
    updateTime = () => {
      const wait = Math.ceil((state.cooldownUntil - Date.now()) / 1000);
      const changed = dirty();
      save.disabled = !changed || state.busy;
      review.disabled = changed || stale(d.source) || Boolean(d.review) || state.busy;
      dismiss.disabled = changed || state.busy;
      refresh.disabled = changed || wait > 0 || state.busy;
      refresh.textContent = wait > 0 ? "Refresh in " + wait + "s" : "Refresh source";
      const label = changed ? "Unsaved changes · Save before review" : "Revision " + d.revision + " · " +
        (d.review ? (dismissed ? "Dismissed" : "Reviewed locally") + " · " + date(d.review.reviewedAt) : "Awaiting review");
      if (receipt.textContent !== label) receipt.textContent = label;
    };
    function capture() {
      if (dirty()) buffers.set(d.id, { title: title.value, body: body.value, note: note.value });
      else if (note.value) buffers.set(d.id, { note: note.value });
      else buffers.delete(d.id);
      updateTime();
    }
    for (const input of [title, body, note]) input.addEventListener("input", capture);
    const actions = el("div", "em-row");
    if (dismissed) actions.append(remove);
    else {
      editor.append(field("Reviewer note (optional)", note));
      actions.append(save, review, dismiss);
    }
    editor.append(receipt);
    if (d.review?.note) editor.append(el("div", "muted", "Saved note · " + d.review.note));
    editor.append(actions, el("div", "muted", "Review applies to the saved revision only. Facts remain unverified. No publishing permission is granted."));
    const columns = el("div", "em-grid em-writing");
    columns.append(source, editor);
    content.append(columns);
  }

  function render() {
    content.replaceChildren();
    researchTab.setAttribute("aria-pressed", String(!editing));
    draftsTab.setAttribute("aria-pressed", String(editing));
    draftsTab.textContent = "Drafts (" + state.drafts.length + ")";
    updateTime = null;
    if (editing) renderEditor();
    else renderResearch();
    updateTime?.();
  }
  render();
  // Refresh only the local countdown and pick up an action started before navigation.
  async function tick() {
    if (!root.isConnected) return;
    if (state.busy && !pending) {
      try {
        state = await app.emissary("snapshot");
        if (!state.busy) render();
      } catch (error) { status.textContent = error.message; return; }
    }
    updateTime?.();
    setTimeout(tick, 1000);
  }
  void tick();
}
