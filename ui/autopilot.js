const make = (tag, className, text) => {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
};
const button = (text, handler, primary = false) => {
  const element = make("button", primary ? "btn primary" : "btn", text);
  element.type = "button";
  element.addEventListener("click", handler);
  return element;
};

export async function mountAutopilot(root, app) {
  const page = make("div", "autopilot-page");
  const hero = make("section", "autopilot-hero");
  hero.append(
    make("h1", "", "Agent activity"),
    make(
      "p",
      "muted",
      "Your agent refreshes sources, delegates research and saves a brief on the schedule below.",
    ),

  );
  const status = make("p", "autopilot-status");
  const goalPanel = make("section", "panel stack autopilot-goal");
  const activity = make("section", "panel stack autopilot-activity");
  const message = make("p", "status");
  const goal = make("textarea", "field");
  goal.placeholder =
    "Describe the one outcome this agent should keep moving toward…";
  goal.maxLength = 1000;
  const cadence = make("select", "field");
  [
    ["1800000", "Every 30 minutes"],
    ["3600000", "Every hour"],
    ["21600000", "Every 6 hours"],
    ["86400000", "Every day"],
  ].forEach(([value, label]) => {
    const option = make("option", "", label);
    option.value = value;
    cadence.append(option);
  });
  const background = make("input");
  background.type = "checkbox";
  const backgroundLabel = make(
    "label",
    "field",
    "Run in background at sign-in",
  );
  backgroundLabel.append(background);
  const save = button(
    "Save standing goal",
    () =>
      call("configure", {
        goal: goal.value,
        cadenceMs: Number(cadence.value),
        running: state.running,
      }),
  );
  const runNow = button("Run now", () => call("runNow"), true);
  const toggle = button("Start", () => call(state.running ? "stop" : "start"));
  goalPanel.append(
    make("h2", "section-title", "Standing goal"),
    make(
      "p",
      "muted",
      "Keep the goal bounded and reviewable. You can pause it at any time.",
    ),
    labeled("Goal", goal),
    labeled("Cadence", cadence),
    backgroundLabel,
    make("div", "row", ""),
  );
  goalPanel.querySelector(".row").append(save);
  const actions=make("div","row");
  actions.append(runNow,toggle);
  const result=make("section","panel stack");
  const briefTitle=make("h2","section-title","Latest agent brief");
  const briefDate=make("small","muted");
  const briefText=make("p","brief-body");
  result.append(briefTitle,briefDate,briefText);
  function fold(label,body) {
    const details=make("details","workspace-fold");
    details.append(make("summary","",label),body);
    return details;
  }
  page.append(hero,status,actions,message,result,fold("Goal and schedule",goalPanel),fold("Run details",activity));
  root.replaceChildren(page);
  let state = {
    goal: "",
    running: false,
    cadenceMs: 0,
    receipts: [],
    children: [],
    startAtLogin: false,
    error: "",
  };
  let busy = false;
  function labeled(text, control) {
    const label = make("label", "field", text);
    label.append(control);
    return label;
  }
  let dirty = false;
  goal.oninput = cadence.onchange = () => {
    dirty = true;
  };
  function render() {
    if (!dirty) {
      goal.value = state.goal || "";
      cadence.value = String(state.cadenceMs || 1800000);
    }
    background.checked = !!state.startAtLogin;
    goal.disabled = cadence.disabled = busy;
    background.disabled = busy || !state.canStartAtLogin;
    backgroundLabel.hidden = !state.canStartAtLogin;
    save.disabled = runNow.disabled = toggle.disabled = busy;
    toggle.textContent = state.running ? "Pause" : "Start";
    status.replaceChildren(
      make("span", `autopilot-dot ${state.running ? "" : "paused"}`),
      make("strong", "", state.running ? "Running" : "Paused"),
      make(
        "span",
        "muted",
        state.nextRunAt
          ? `Next run ${new Date(state.nextRunAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`
          : "No scheduled run",
      ),
    );
    message.textContent = state.error || "";
    message.className = state.error ? "status autopilot-error" : "status";
    activity.replaceChildren(
      make("h2", "section-title", "Receipts and child agents"),
    );
    if (!state.receipts?.length && !state.children?.length)
      activity.append(
        make("p", "muted", "Your first scheduled run will appear here."),
      );
    for (const receipt of (state.receipts || []).slice(0, 12)) {
      const card = make("article", "autopilot-receipt");
      card.append(
        make(
          "strong",
          "",
          `${receipt.status || "Run"} · ${receipt.id || "receipt"}`,
        ),
        make("p", "muted", receipt.startedAt || ""),
      );
      if (receipt.error)
        card.append(make("p", "autopilot-error", receipt.error));
      const steps = make("div", "receipt-meta");
      for (const step of receipt.steps || [])
        steps.append(
          make(
            "span",
            "autopilot-chip",
            `${step.name || "step"}: ${step.status || "recorded"}`,
          ),
        );
      card.append(steps);
      activity.append(card);
    }
    for (const child of state.children || []) {
      const card = make("article", "autopilot-receipt");
      card.append(
        make("strong", "", child.role || "Child agent"),
        make("p", "muted", child.assignment || child.id || ""),
        make("span", "autopilot-chip", child.status || "pending"),
      );
      if (child.risk?.level)
        card.append(
          make("span", "autopilot-chip", `risk: ${child.risk.level}`),
        );
      if (child.parentId)
        card.append(
          make(
            "p",
            "muted",
            "Delegated by " +
              (state.children.find((x) => x.id === child.parentId)?.role ||
                "parent agent"),
          ),
        );
      if (child.output)
        card.append(make("p", "muted", String(child.output).slice(0, 500)));
      activity.append(card);
    }
  }
  async function call(action, payload = {}) {
    if (busy) return;
    busy = true;
    render();
    try {
      await app.autopilot(action, payload);
      if (action === "configure") dirty = false;
      await refresh();
    } catch (error) {
      state.error = error.message;
      app.notify?.(error.message);
    } finally {
      busy = false;
      render();
    }
  }
  async function refresh() {
    const [next,brief] = await Promise.all([app.autopilot("snapshot"),app.knowledge("latestAgentBrief")]);
    briefDate.textContent=brief ? new Date(brief.updated).toLocaleString() : "";
    briefText.textContent=brief?.body || "Your agent’s first brief will appear here after a completed run.";
    if (next && typeof next === "object") state = { ...state, ...next };
    render();
  }
  background.addEventListener("change", () =>
    call("background", { enabled: background.checked }),
  );
  await refresh();
  const timer = setInterval(() => {
    if (!root.isConnected) {
      clearInterval(timer);
      return;
    }
    refresh().catch(() => {});
  }, 3000);
  return () => clearInterval(timer);
}
