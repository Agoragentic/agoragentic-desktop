export async function mountRoutines(container, app) {
  const panel = document.createElement("section");
  panel.className = "panel stack";
  container.append(panel);
  async function render() {
    const r = await app.routines("snapshot");
    if (!container.isConnected) return;
    panel.replaceChildren();
    const heading = document.createElement("h2");
    heading.textContent = "Workspace brief routine";
    const help = document.createElement("p");
    help.className = "muted";
    help.textContent =
      "Collect open tasks, blocked work and handoffs while Desktop is open. A missed brief runs when you next open the app.";
    const controls = document.createElement("div");
    controls.className = "row";
    const cadence = document.createElement("select");
    cadence.setAttribute("aria-label", "Brief schedule");
    for (const [val, label] of [
      ["manual", "On demand"],
      ["daily", "Every 24 hours"],
      ["weekly", "Every 7 days"],
    ])
      cadence.append(new Option(label, val));
    cadence.value = r.cadence;
    const check = document.createElement("button");
    check.textContent = "Generate brief";
    check.className = "btn";
    check.onclick = async () => {
      try {
        await app.routines("run");
        await render();
      } catch (e) {
        app.notify(e.message);
      }
    };
    cadence.onchange = async () => {
      try {
        await app.routines("schedule", { cadence: cadence.value });
        await render();
      } catch (e) {
        app.notify(e.message);
      }
    };
    controls.append(cadence, check);
    panel.append(heading, help, controls);
    if (r.next) {
      const next = document.createElement("small");
      next.textContent = "Next brief · " + new Date(r.next).toLocaleString();
      panel.append(next);
    }
    for (const report of r.reports.slice(0, 6)) {
      const details = document.createElement("details"),
        s = document.createElement("summary");
      s.textContent =
        new Date(report.at).toLocaleString() +
        " · " +
        report.openTasks +
        " open · " +
        report.blocked +
        " blocked · " +
        report.handoffCount +
        " handoffs";
      details.append(s);
      for (const item of report.items) {
        const t = document.createElement("p");
        t.textContent = [item.kind, item.project, item.title, item.status]
          .filter(Boolean)
          .join(" · ");
        details.append(t);
      }
      panel.append(details);
    }
  }
  await render();
}
