import { controlIcon } from "./control-icon.js";

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(label, onClick, primary = false) {
  const node = el("button", "btn conversation-action" + (primary ? " conversation-action--primary" : ""), label);
  node.type = "button";
  node.addEventListener("click", onClick);
  return node;
}

function field(label, control) {
  const node = el("label", "field", label);
  if (!control.id) control.id = "code-edit-" + label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  node.htmlFor = control.id;
  node.append(control);
  return node;
}

export function codeEditPrompt({ head, app, conversationId, roomId, showDialog }) {
  if (!roomId) return;
  head.append(button("Edit code", async () => {
    const modal = showDialog("Propose a repository edit");
    const form = el("form", "code-edit-form stack");
    const project = el("select"), agent = el("select"), source = el("select"), test = el("select");
    const objective = el("textarea"), status = el("p", "status");
    const runtime = el("select");
    const runtimeField = field("Draft with", runtime);
    function selectRuntime() {
      const cli = agent.selectedOptions[0]?.dataset.runtime;
      runtime.replaceChildren(new Option("Local model", ""));
      if (cli) {
        const name = cli === "claude" ? "Claude Code" : "Codex";
        runtime.add(new Option(name + " · send the objective and selected source excerpt", cli));
      }
      runtimeField.hidden = !cli;
    }
    const submit = el("button", "btn primary", "Draft exact diff");
    const choose = button("Choose folder…", importFolder);
    const requestId = crypto.randomUUID();
    let epoch = 0, busy = false, loading = false;
    objective.rows = 2; objective.maxLength = 1400; objective.placeholder = "What should change in this file?";
    submit.type = "submit"; status.setAttribute("role", "status");
    const sync = () => {
      for (const option of test.options) option.disabled = option.value === source.value;
      if (test.selectedOptions[0]?.disabled) test.value = [...test.options].find(item => !item.disabled)?.value || "";
      submit.disabled = busy || loading || !project.value || !agent.value || !source.value || !test.value || !objective.value.trim();
    };
    const controls = el("div","row");
    controls.append(button("Cancel", () => modal.close()), submit);
    form.append(field("Repository", project), choose, field("Room agent", agent), field("Source file", source),
      field("Test file", test), field("Objective", objective), runtimeField, status, controls);
    modal.append(form);
    async function loadFiles() {
      const current = ++epoch;
      loading = true; source.replaceChildren(); test.replaceChildren(); agent.replaceChildren(); selectRuntime();
      status.textContent = ""; sync();
      try {
        if (!project.value) { status.textContent = "Choose a local Git repository."; return; }
        const list = await app.codeEdits("files", {conversationId, projectId:project.value});
        if (current !== epoch) return;
        for (const member of list.members) {
          const option = new Option(member.name,member.id);
          if (member.codingRuntime) option.dataset.runtime = member.codingRuntime;
          agent.add(option);
        }
        selectRuntime();
        for (const file of list.sources) source.add(new Option(file,file));
        for (const file of list.tests) test.add(new Option(file === "package.json" ? "npm test · package.json" : file,file));
        if (!agent.value) status.textContent = "Add a member to this room to propose an edit.";
        else if (!source.value || !test.value) status.textContent = "Choose a repo with a tracked source and a Node test, Python unittest file, or npm test script.";
      } catch (e) { if (current === epoch) status.textContent = e.message; }
      finally { if (current === epoch) { loading = false; sync(); } }
    }
    async function loadProjects(selected) {
      const {projects} = await app.projects("snapshot");
      project.replaceChildren(...projects.map(p => new Option(p.name,p.id)));
      if (selected) project.value = selected;
      await loadFiles();
    }
    async function importFolder() {
      choose.disabled = true;
      try {
        const result = await app.projects("importProject", {});
        if (!result.cancelled) await loadProjects((result.project || result).id);
      } catch (e) { status.textContent = e.message; }
      finally { choose.disabled = false; }
    }
    project.onchange = loadFiles;
    agent.onchange = selectRuntime;
    source.onchange = sync;
    form.oninput = sync;
    form.onsubmit = async event => {
      event.preventDefault(); if (submit.disabled) return;
      busy = true; sync();
      try {
        const result = await app.codeEdits("start", {conversationId,projectId:project.value,agentId:agent.value,
          source:source.value,test:test.value,objective:objective.value.trim(),requestId,
          ...(runtime.value ? {subscriptionRuntime:runtime.value} : {})});
        modal.close(); app.openChat(result.conversationId);
      } catch (e) { status.textContent = e.message; busy = false; sync(); }
    };
    sync();
    try { await loadProjects(); objective.focus(); } catch(e) { status.textContent = e.message; }
  }));
}

const states = { drafting: "Drafting", "awaiting-approval": "Ready for review", applying: "Applying", testing: "Running tests", passed: "Applied and tested", completed: "Verified", failed: "Needs attention", interrupted: "Interrupted", uncertain: "Reconcile required", stale: "Repository changed", discarded: "Discarded" };

export function codeEditCard(host, task, app) {
  if (!task || host.dataset.codeEditRevision === String(task.revision)) return;
  host.dataset.codeEditRevision = String(task.revision || 0); host.dataset.codeEditId = task.id;
  host.classList.add("code-edit-card"); host.replaceChildren();
  const state = states[task.status] || task.status || "Unknown";
  const meta = el("div", "code-edit-kicker");
  meta.append(el("span", "code-edit-eyebrow", "Repository edit"), el("span", "code-edit-status code-edit-status--" + task.status, state));
  const heading = el("div", "code-edit-heading");
  const identity = el("div", "code-edit-identity");
  const icon = el("span", "code-edit-file-icon"); icon.append(controlIcon("code"));
  identity.append(icon, el("div", "", task.source || "Selected file"));
  identity.append(el("small", "muted", [task.projectName, task.agentName].filter(Boolean).join("  ·  ")));
  heading.append(identity, el("div", "code-edit-revision", "Revision " + String(task.revision || 0)));
  host.append(meta, heading, el("h3", "code-edit-objective", task.objective || "Repository change"));
  const [ref, head] = JSON.parse(task.checkout || '["",""]');
  const checkout = [ref?.replace(/^refs\/heads\//, ""), head?.slice(0, 12)].filter(Boolean).join(" · ") || "Unborn branch";
  const scope = el("div", "code-edit-scope");
  scope.append(el("span", "code-edit-scope-item code-edit-scope-item--wide", task.root || "Selected repository"), el("span", "code-edit-scope-item", "Branch " + checkout), el("span", "code-edit-scope-item", "Test " + (task.test || "No test selected")));
  if (task.command) scope.append(el("span", "code-edit-scope-item code-edit-scope-item--command", "Run " + task.command));
  const trust = el("p", "code-edit-trust", "The selected test runs with your Windows account permissions.");
  const diff = el("details", "code-edit-section");
  diff.open = task.status === "awaiting-approval";
  const diffHeading = el("summary", "code-edit-section-head", "Exact diff");
  diff.append(diffHeading);
  if (task.diff) {
    const pre = el("pre","code-edit-diff");
    const lines = task.diff.match(/[^\n]*\n|[^\n]+$/g) || [];
    // Keep the text byte-for-byte available to copy while highlighting change blocks.
    let lastKind, span, changed = 0;
    for (const [index, line] of lines.entries()) {
      const kind = index < 2 || line.startsWith("@@") ? "header" :
        line.startsWith("+") ? "add" : line.startsWith("-") ? "remove" : "context";
      if (kind === "add" || kind === "remove") changed++;
      if (kind !== lastKind) {span=el("span","diff-"+kind);pre.append(span);lastKind=kind;}
      span.append(document.createTextNode(line));
    }
    diffHeading.append(el("span", "code-edit-change-count", changed + " changed line" + (changed === 1 ? "" : "s")));
    diff.append(pre); host.append(diff);
  }
  host.append(scope);
  if (task.status === "awaiting-approval") host.append(trust);
  const actions = el("div", "note-actions"), status = el("p", "status"); status.setAttribute("role", "status");
  let busy = false;
  let restoreActionState = () => {};
  const act = (label, action, getPayload = () => ({}), primary = false) => {
    const node = button(label, async () => {
      if (busy) return; busy = true; [...actions.querySelectorAll("button")].forEach(item => { item.disabled = true; });
      try { await app.codeEdits(action, { conversationId: task.conversationId, id: task.id, revision: task.revision, ...getPayload() }); }
      catch (error) { status.textContent = error.message; }
      finally { busy = false; [...actions.querySelectorAll("button")].forEach(item => { item.disabled = false; }); restoreActionState(); }
    }, primary); actions.append(node); return node;
  };
  if (task.status === "awaiting-approval" && task.after !== undefined) {
    const editor = el("textarea", "code-edit-editor"); editor.rows = 4; editor.value = task.after; editor.maxLength = 65536;
    editor.setAttribute("aria-label", "Exact edited file contents"); editor.spellcheck = false;
    const editDetails = el("details", "code-edit-editor-wrap"); editDetails.open = !task.diff;
    editDetails.append(el("summary", "code-edit-editor-label", "Edit proposed file"), editor); host.append(editDetails);
    const original = editor.value; const save = act("Save revision", "edit", () => ({ body: editor.value })); save.disabled = true;
    const approve = act("Approve, apply and test", "approve", () => ({ digest: task.digest }), true); approve.disabled = !task.digest;
    const syncEditorActions = () => { save.disabled = editor.value === original; approve.disabled = editor.value !== original || !task.digest; };
    restoreActionState = syncEditorActions;
    editor.addEventListener("input", syncEditorActions);
  } else if (task.after !== undefined) {
    const contents = el("details", "note-fold"); contents.append(el("summary", "", "File contents"), el("pre", "note-preview", task.after)); host.append(contents);
  }
  if (task.status === "awaiting-approval") act("Discard proposal", "discard", () => ({}));
  if (task.status === "uncertain") act("Reconcile existing edit", "reconcile", () => ({}), true);
  host.append(actions);
  if (task.receipt) {
    const receipt = el("details", "code-edit-receipt"); const tests = task.receipt.tests || {};
    const receiptSummary = el("summary", "", "Edit receipt");
    receipt.append(receiptSummary, el("span", "code-edit-receipt-state", tests.status || "unverified"), el("p", "note-digest", "Source " + task.receipt.source), el("p", "note-digest", "Before SHA-256 " + task.receipt.beforeSha256), el("p", "note-digest", "After SHA-256 " + task.receipt.afterSha256), el("p","note-digest","Observed SHA-256 "+(task.receipt.observedSha256 || "unverified")),
      el("p","note-digest","Approved revision "+task.receipt.approvalDigest),
      el("p","note-digest",new Date(task.receipt.at).toLocaleString()+(Number.isFinite(tests.durationMs)?" · "+tests.durationMs+" ms":"")),
      el("p", "note-digest", "Tests " + (tests.status || "not run") + (tests.exitCode == null ? "" : " · exit " + tests.exitCode)), el("p", "note-digest", "Receipt " + task.receipt.id));
    if (tests.executable) receipt.append(el("p","note-digest","Runner "+tests.executable));
    if (tests.output) receipt.append(el("pre", "note-preview", tests.output));
    host.append(receipt);
  }
  host.append(status, el("p", "note-latest", task.detail || task.events?.at(-1)?.detail || ""));
}

export function refreshCodeEdits(thread, messages, app) {
  const tasks = new Map(messages.filter(item => item.kind === "room-code-edit" && item.codeEdit).map(item => [item.codeEdit.id, item.codeEdit]));
  for (const card of thread.querySelectorAll("[data-code-edit-id]")) { const task = tasks.get(card.dataset.codeEditId); if (task && Number(card.dataset.codeEditRevision) < Number(task.revision)) codeEditCard(card, task, app); }
}
