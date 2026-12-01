const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};
function button(text, handler, primary = false) {
  const b = el("button", primary ? "btn primary" : "btn", text);
  b.type = "button";
  b.onclick = handler;
  return b;
}
function field(label, node) {
  const n = el("label", "field", label);
  n.append(node);
  return n;
}
function box(value, rows = 2) {
  const n = el("textarea");
  n.value = value;
  n.rows = rows;
  return n;
}
function section(title) {
  const n = el("section", "panel stack");
  n.append(el("h2", "", title));
  return n;
}
export async function mountLab(root, app) {
  root.append(
    el("h1", "", "Improvement lab"),
    el(
      "p",
      "muted",
      "Test local chat instructions against your own examples. Review each answer before adopting a revision.",
    ),
  );
  const form = section("New evaluation"),
    results = el("div", "stack"),
    error = el("p", "chat-error");
  const goal = box(
      "Write concise project handoffs that name the owner and the next action.",
    ),
    baseline = box("Summarize the work in one sentence.");
  const examples = el("div", "stack"),
    rows = [];
  function example(prompt = "", phrase = "") {
    if (rows.length >= 4) return;
    const a = box(prompt, 1),
      b = box(phrase, 1),
      r = el("div", "row");
    r.append(field("Example request", a), field("Required phrase", b));
    rows.push([a, b]);
    examples.append(r);
  }
  example(
    "Sam will run the release check tomorrow. Write a handoff with an Owner heading.",
    "Owner",
  );
  const limit = el("select");
  for (const n of [1, 2, 3]) limit.append(new Option(String(n), n));
  limit.value = "2";
  form.append(
    field("Improvement goal", goal),
    field("Current instruction", baseline),
    examples,
    button("Add test example", () => example()),
    field("Maximum revisions", limit),
  );
  const execute = button(
    "Run local evaluation",
    async () => {
      error.textContent = "";
      execute.disabled = true;
      try {
        await app.lab("start", {
          goal: goal.value,
          baseline: baseline.value,
          examples: rows.map(([a, b]) => ({
            prompt: a.value,
            expected: b.value,
          })),
          limit: Number(limit.value),
        });
        await render();
      } catch (e) {
        error.textContent = e.message;
      } finally {
        execute.disabled = false;
      }
    },
    true,
  );
  form.append(execute, error);
  root.append(form, results);
  let timer;
  async function act(action, id) {
    try {
      await app.lab(action, { id });
      await render();
    } catch (e) {
      app.notify(e.message);
    }
  }
  async function render() {
    clearTimeout(timer);
    if (!root.isConnected) return;
    const data = await app.lab("snapshot");
    results.replaceChildren();
    const active = section("Guidance used in local chats");
    active.append(
      el(
        "p",
        "",
        data.active?.instruction || "Default Agoragentic instructions",
      ),
    );
    if (data.history.length)
      active.append(button("Roll back guidance", () => act("rollback")));
    results.append(active);
    for (const run of data.runs) {
      const card = section(run.goal);
      card.append(
        el(
          "p",
          "muted",
          [run.model, run.status, new Date(run.startedAt).toLocaleString()]
            .filter(Boolean)
            .join(" · "),
        ),
      );
      function evidence(label, rule, items) {
        const d = el("details");
        d.append(
          el(
            "summary",
            "",
            label +
              " · " +
              items.filter((x) => x.pass).length +
              "/" +
              items.length +
              " passed",
          ),
          el("blockquote", "", rule),
        );
        for (const x of items)
          d.append(
            el("strong", "", x.prompt),
            el("p", "", x.output),
            el(
              "small",
              "muted",
              (x.pass ? "Passed" : "Missed") + " · " + x.expected,
            ),
          );
        card.append(d);
      }
      if (run.baselineResults.length)
        evidence("Baseline", run.baseline, run.baselineResults);
      run.trials.forEach((t, i) =>
        evidence(
          "Revision " + (i + 1) + (t.accepted ? " · improved" : " · rejected"),
          t.instruction,
          t.results,
        ),
      );
      if (run.error) card.append(el("p", "chat-error", run.error));
      if (run.status === "running")
        card.append(button("Stop evaluation", () => act("cancel", run.id)));
      else if (
        run.candidate &&
        ["passed", "iteration-limit", "no-improvement"].includes(run.status) &&
        run.baseVersion === (data.active?.id || null)
      )
        card.append(
          button(
            "Use improved instruction in local chats",
            () => act("adopt", run.id),
            true,
          ),
        );
      results.append(card);
    }
    if (data.runs.some((x) => x.status === "running"))
      timer = setTimeout(
        () => render().catch((e) => app.notify(e.message)),
        800,
      );
  }
  await render();
}
