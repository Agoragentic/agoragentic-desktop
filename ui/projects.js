export function mountProjects(root, app) {
  let snapshot = {
    projects: [],
    agents: [],
    tasks: [],
    handoffs: [],
    activity: [],
  };
  const statuses = ["todo", "in_progress", "blocked", "done"];
  const esc = (value) =>
    String(value ?? "").replace(
      /[&<>"']/g,
      (char) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[char],
    );
  const options = (items, selected, label = (item) => item.name) =>
    items
      .map(
        (item) =>
          `<option value="${esc(item.id)}" ${item.id === selected ? "selected" : ""}>${esc(label(item))}</option>`,
      )
      .join("");
  const task = (id) => snapshot.tasks.find((item) => item.id === id);
  const project = (id) => snapshot.projects.find((item) => item.id === id);
  const agent = (id) => snapshot.agents.find((item) => item.id === id);
  const field = (label, control) =>
    `<label class="field">${label}${control}</label>`;
  const portraitOptions = (preferred = 0) => `<div class="portrait-picker" role="radiogroup" aria-label="Agent portrait">${[0, 1, 2, 3, 4, 5].map((portrait) => `<label class="portrait-choice"><input type="radio" name="portrait" value="${portrait}" ${portrait === preferred ? "checked" : ""}><span class="agent-portrait portrait-${portrait}" aria-hidden="true"></span><span class="sr-only">Portrait ${portrait + 1}</span></label>`).join("")}</div>`;
  const portraitOf = (item) => Number.isInteger(item?.portrait) && item.portrait >= 0 && item.portrait <= 5 ? item.portrait : 0;
  async function refresh() {
    try {
      snapshot = await app.projects("snapshot");
      render();
      app.onProjectsUpdated?.(snapshot);
    } catch (error) {
      app.notify(error.message);
    }
  }
  async function call(action, payload) {
    try {
      const result = await app.projects(action, payload);
      if (result?.duplicate)
        app.notify("That project folder is already imported.");
      else if (result?.handoffId && result?.path)
        app.notify(`Saved handoff to ${result.path}`);
      if (!result?.cancelled && !result?.duplicate) await refresh();
      return result;
    } catch (error) {
      app.notify(error.message);
      return null;
    }
  }
  function render() {
    const selectedTask =
      snapshot.tasks.find((item) => item.status !== "done") ||
      snapshot.tasks[0];
    const selectedProject = selectedTask
      ? project(selectedTask.projectId)
      : snapshot.projects[0];
    const selectedAgent = selectedTask?.assigneeId || "";
    root.innerHTML = `<div class="page-head"><div><div class="eyebrow">AGORAGENTIC WORKSPACE</div><h1>Projects and agents</h1><p class="muted">Give work to agents and track who has what, with every handoff written down.</p></div><form data-form="import" class="row"><input name="name" placeholder="Project name (optional)"><button class="btn" type="submit">Choose project folder</button></form></div>
      <div class="row"><section class="panel stack"><div class="section-title">Agents</div><p class="muted">Your own agents live on the Agents page and can take tasks here. You can also add an agent that runs somewhere else.</p><details class="add-outside-agent"><summary>Add an outside agent</summary><form data-form="agent" class="stack">${field("Name", '<input name="name" required placeholder="Agent or operator name">')}${field("Goal", '<input name="goal" placeholder="What should this agent own?">')}${field("Endpoint or link", '<input name="endpoint" placeholder="Optional URL or channel">')}${field("Operator identity", '<input name="operator" placeholder="Optional owner">')}<div class="field"><span>Portrait</span>${portraitOptions(snapshot.agents.length % 6)}</div><button class="btn primary" type="submit">Register agent</button></form></details><div class="list">${snapshot.agents.length ? snapshot.agents.map((item) => `<div class="card agent-card"><span class="agent-portrait portrait-${portraitOf(item)}" aria-hidden="true"></span><div><strong>${esc(item.name)}</strong><div class="muted">${esc(item.framework ? `${item.framework} · ${item.goal}` : item.goal || item.operator || item.endpoint || "No endpoint recorded")}</div></div></div>`).join("") : '<p class="muted">No agents registered yet.</p>'}</div></section>
      <section class="panel stack"><div class="section-title">Create a task</div><form data-form="task" class="stack">${field("Project", `<select name="projectId" required>${options(snapshot.projects, selectedProject?.id)}</select>`)}${field("Title", '<input name="title" required placeholder="Concrete outcome">')}${field("Description", '<textarea name="description" rows="3" placeholder="Context and constraints"></textarea>')}${field("Agent", `<select name="assigneeId"><option value="">Unassigned</option>${options(snapshot.agents, "")}</select>`)}<button class="btn primary" type="submit">Create task</button></form></section></div>
      <section class="panel stack"><div class="section-title">Projects</div><div class="list">${snapshot.projects.length ? snapshot.projects.map((item) => `<article class="card"><strong>${esc(item.name)}</strong><div class="muted">${esc(item.path)}</div><div>${esc(item.description)}</div>${item.agentManifest ? `<div class="status">${esc(item.agentManifest.name)} · ${esc(item.agentManifest.framework)}</div><div class="muted">${esc(item.agentManifest.goal)}</div>` : ""}<div class="status">${snapshot.tasks.filter((entry) => entry.projectId === item.id).length} tasks · ${snapshot.handoffs.filter((entry) => entry.projectId === item.id).length} handoffs</div></article>`).join("") : '<p class="muted">Choose a project folder to begin.</p>'}</div></section>
      <div class="row"><section class="panel stack"><div class="section-title">Tasks and progress</div><div class="list">${
        snapshot.tasks.length
          ? snapshot.tasks
              .map(
                (item) =>
                  `<article class="card"><strong>${esc(item.title)}</strong><div class="muted">${esc(project(item.projectId)?.name || "Unknown project")} · ${esc(agent(item.assigneeId)?.name || "Unassigned")}</div><div>${esc(item.description)}</div><div class="status">${esc(item.status)} · ${item.progress.length} updates</div>${
                    item.progress.length
                      ? `<div class="muted">${item.progress
                          .slice(-2)
                          .map(
                            (entry) =>
                              `${esc(entry.at)} — ${esc(entry.summary)}`,
                          )
                          .join("<br>")}</div>`
                      : ""
                  }<form data-form="status" data-task-id="${esc(item.id)}" class="row"><select name="status">${statuses.map((status) => `<option value="${status}" ${status === item.status ? "selected" : ""}>${status.replace("_", " ")}</option>`).join("")}</select><button class="btn" type="submit">Update status</button></form><form data-form="progress" data-task-id="${esc(item.id)}" class="row">${field("Progress", '<input name="summary" required placeholder="What changed?"><input type="hidden" name="source" value="operator">')}<button class="btn" type="submit">Record progress</button></form></article>`,
              )
              .join("")
          : '<p class="muted">No tasks yet.</p>'
      }</div></section>
      <section class="panel stack"><div class="section-title">Create a handoff</div><form data-form="handoff" class="stack">${field("Task", `<select name="taskId"><option value="">Choose a task</option>${options(snapshot.tasks, selectedTask?.id, (item) => item.title)}</select>`)}${field("Project", `<select name="projectId" required>${options(snapshot.projects, selectedProject?.id)}</select>`)}${field("Agent", `<select name="agentId"><option value="">Unassigned</option>${options(snapshot.agents, selectedAgent)}</select>`)}${field("Title", `<input name="title" required value="${esc(selectedTask ? `Handoff: ${selectedTask.title}` : "")}" placeholder="Handoff title">`)}${field("Objective", `<textarea name="objective" required rows="2" placeholder="What should the receiving agent achieve?">${esc(selectedTask?.description || "")}</textarea>`)}${field("Context", '<textarea name="context" rows="2" placeholder="Relevant context and evidence"></textarea>')}${field("Next steps", '<textarea name="nextSteps" rows="2" placeholder="One step per line"></textarea>')}${field("Acceptance criteria", '<textarea name="acceptance" required rows="2" placeholder="One criterion per line"></textarea>')}<button class="btn primary" type="submit">Create handoff</button></form><div class="section-title">Existing handoffs</div><div class="list">${
        snapshot.handoffs.length
          ? snapshot.handoffs
              .map(
                (item) =>
                  `<article class="card"><strong>${esc(item.title)}</strong><div class="muted">${esc(item.status)} · ${esc(project(item.projectId)?.name || "Unknown project")} · ${item.progress.length} updates</div>${
                    item.progress.length
                      ? `<div class="muted">${item.progress
                          .slice(-2)
                          .map(
                            (entry) =>
                              `${esc(entry.at)} — ${esc(entry.summary)}`,
                          )
                          .join("<br>")}</div>`
                      : ""
                  }<form data-form="handoff-progress" data-handoff-id="${esc(item.id)}" class="row">${field("Progress", '<input name="summary" required placeholder="What did the agent report?"><input type="hidden" name="source" value="operator">')}<button class="btn" type="submit">Record progress</button><button class="btn" type="button" data-export="${esc(item.id)}">Export Markdown</button></form></article>`,
              )
              .join("")
          : '<p class="muted">Create a handoff from a task.</p>'
      }</div></section></div>`;
  }
  root.addEventListener("change", (event) => {
    if (event.target.name !== "taskId") return;
    const selected = task(event.target.value);
    const form = event.target.form;
    if (!selected || !form) return;
    form.elements.projectId.value = selected.projectId;
    form.elements.agentId.value = selected.assigneeId || "";
    form.elements.title.value = `Handoff: ${selected.title}`;
    form.elements.objective.value = selected.description || "";
  });
  root.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-export]");
    if (button)
      await call("exportHandoff", { handoffId: button.dataset.export });
  });
  root.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.target;
    const data = Object.fromEntries(new FormData(form));
    if (form.dataset.form === "import")
      return call("importProject", { name: data.name });
    if (form.dataset.form === "agent") return call("registerAgent", { ...data, portrait: data.portrait == null ? undefined : Number(data.portrait) });
    if (form.dataset.form === "task")
      return call("createTask", {
        ...data,
        assigneeId: data.assigneeId || null,
      });
    if (form.dataset.form === "status")
      return call("setTaskStatus", {
        taskId: form.dataset.taskId,
        status: data.status,
      });
    if (form.dataset.form === "progress")
      return call("recordProgress", {
        taskId: form.dataset.taskId,
        summary: data.summary,
        source: data.source,
      });
    if (form.dataset.form === "handoff-progress")
      return call("recordHandoffProgress", {
        handoffId: form.dataset.handoffId,
        summary: data.summary,
        source: data.source,
      });
    if (form.dataset.form === "handoff")
      return call("createHandoff", {
        projectId: data.projectId,
        agentId: data.agentId || null,
        title: data.title,
        objective: data.objective,
        context: data.context,
        nextSteps: data.nextSteps.split(/\r?\n/).filter(Boolean),
        acceptance: data.acceptance.split(/\r?\n/).filter(Boolean),
      });
  });
  refresh();
  return { refresh };
}
