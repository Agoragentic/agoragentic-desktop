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
      "Test short factual answers. A revision must improve on unseen requests and pass every check. Only you can apply it here.",
    ),
  );
  const form = section("New evaluation"),
    results = el("div", "stack"),
    error = el("p", "chat-error");
  const goal = box("Report the assigned owner or say unknown when nobody is assigned."),
    baseline = box("Summarize the work in one sentence.");
  const examples = el("div", "stack");
  function group(label, hint, prompt, answer) {
    const items = el("div", "stack");
    const rows = [];
    const add = button("Add " + label.toLowerCase() + " example", () => append("", ""));
    function append(request, expected) {
      const a = box(request), b = box(expected, 1);
      const row = el("div", "stack");
      a.maxLength = 500;
      b.maxLength = 120;
      row.append(field(label + " request", a), field("Expected answer", b));
      const entry = { a, b };
      if (rows.length) {
        row.append(button("Remove example", () => {
          rows.splice(rows.indexOf(entry), 1);
          row.remove();
          add.disabled = false;
        }));
      }
      rows.push(entry);
      items.append(row);
      add.disabled = rows.length >= 4;
    }
    append(prompt, answer);
    examples.append(el("h3", "", label), el("p", "muted", hint), items, add);
    return () => rows.map(({ a, b }) => ({ prompt: a.value, expected: b.value }));
  }
  const development = group("Development", "The editor sees these requests and its previous replies.",
    "Sam owns the release check. Return only the assigned name.", "Sam");
  const holdout = group("Held-out", "Use a different request the editor has never seen. The revision must beat the current instruction here.",
    "Rae reported a delay. Jo is responsible for the fix. Return only the assigned name.", "Jo");
  const protectedCases = group("Protected", "Include an important case the revision must always get right.",
    "Pax reported a problem. Nobody is assigned. Reply with the assigned name or unknown.", "unknown");
  const limit = el("select");
  for (const n of [1, 2, 3]) limit.append(new Option(String(n), n));
  limit.value = "2";
  form.append(
    field("Improvement goal", goal),
    field("Current instruction", baseline),
    el("p", "muted", "Ask for the complete answer you expect, including exact names and IDs. Use a fresh held-out request after reviewing results."),
    examples,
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
          examples: development(),
          holdout: holdout(),
          protectedExamples: protectedCases(),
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
  let timer, activeVersion;
  const initialBaseline = baseline.value;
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
    const version = data.active?.id || null;
    if (version !== activeVersion) {
      if (data.active || activeVersion) baseline.value = data.active?.instruction || initialBaseline;
      baseline.readOnly = !!data.active;
      activeVersion = version;
    }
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
      if (run.validation) {
        for (const [name, group] of [["Held-out", run.validation.holdout], ["Protected", run.validation.protected]]) {
          if (Array.isArray(group?.baseline)) evidence(name + " baseline", run.baseline, group.baseline);
          if (Array.isArray(group?.candidate)) evidence(name + " revision", run.validation.instruction, group.candidate);
        }
      }
      if (run.reason) card.append(el("p", "muted", run.reason));
      if (run.canAdopt) card.append(el("blockquote", "", run.candidate));
      if (run.error) card.append(el("p", "chat-error", run.error));
      if (run.status === "running")
        card.append(button("Stop evaluation", () => act("cancel", run.id)));
      else if (run.canAdopt)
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
