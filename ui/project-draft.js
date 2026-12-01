export async function mountProjectDraft(root, app) {
  const card = document.createElement("section");
  card.className = "panel stack";
  root.append(card);
  const head = document.createElement("h2");
  head.textContent = "Draft a project handoff";
  const guidance = document.createElement("p");
  guidance.className = "muted";
  guidance.textContent =
    "The selected local model drafts a handoff, then reviews it against open project tasks. You can edit and save the result.";
  const project = document.createElement("select"),
    agent = document.createElement("select"),
    objective = document.createElement("textarea"),
    draft = document.createElement("textarea"),
    review = document.createElement("p"),
    status = document.createElement("p"),
    output = document.createElement("div");
  const field = (name, node) => {
    const l = document.createElement("label");
    l.className = "field";
    l.textContent = name;
    l.append(node);
    return l;
  };
  objective.maxLength = 1000;
  objective.rows = 2;
  draft.rows = 6;
  status.setAttribute("role", "status");
  output.className = "stack";
  output.hidden = true;
  const run = document.createElement("button"),
    save = document.createElement("button");
  run.className = "btn";
  run.textContent = "Draft and review locally";
  save.className = "btn primary";
  save.textContent = "Save reviewed handoff";
  output.append(field("Editable draft", draft), review, save);
  card.append(
    head,
    guidance,
    field("Source project", project),
    field("Handoff recipient", agent),
    field("Draft objective", objective),
    run,
    status,
    output,
  );
  async function options(snapshot) {
    const w = snapshot || (await app.projects("snapshot"));
    const previous = project.value;
    project.replaceChildren();
    for (const p of w.projects) project.append(new Option(p.name, p.id));
    if (w.projects.some((p) => p.id === previous)) project.value = previous;
    agent.replaceChildren(new Option("Unassigned", ""));
    for (const a of w.agents) agent.append(new Option(a.name, a.id));
    run.disabled = !w.projects.length;
    if (
      w.projects.length &&
      status.textContent === "Import a project to draft a handoff."
    )
      status.textContent = "";
    if (!w.projects.length)
      status.textContent = "Import a project to draft a handoff.";
  }
  let proof;
  run.onclick = async () => {
    run.disabled = true;
    status.textContent = "Drafting and checking the handoff locally…";
    output.hidden = true;
    try {
      proof = await app.projects("draftHandoff", {
        projectId: project.value,
        agentId: agent.value,
        objective: objective.value,
      });
      draft.value = proof.draft;
      review.textContent = "Review · " + proof.review;
      status.textContent = "Prepared by " + proof.model;
      output.hidden = false;
    } catch (e) {
      status.textContent = e.message;
    } finally {
      run.disabled = false;
    }
  };
  save.onclick = async () => {
    if (!proof) return;
    save.disabled = true;
    try {
      await app.projects("createHandoff", {
        projectId: proof.projectId,
        agentId: proof.agentId,
        title: proof.objective.slice(0, 80),
        objective: proof.objective,
        context: draft.value + "\n\nReview · " + proof.review,
        nextSteps: [],
        acceptance: [],
      });
      proof = null;
      output.hidden = true;
      status.textContent = "Reviewed handoff saved.";
      app.refreshProjects();
    } catch (e) {
      status.textContent = e.message;
    } finally {
      save.disabled = false;
    }
  };
  await options();
  return options;
}
