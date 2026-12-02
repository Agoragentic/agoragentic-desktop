const make = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

// This card uses only the main process's allowlisted preview, never workspace data.
export async function mountUsageReporting(host, app) {
  const card = make("section", "settings-card usage-reporting");
  card.setAttribute("aria-label", "Help improve Agoragentic");
  card.append(make("h3", "", "Help improve Agoragentic"));
  card.append(make("p", "muted", "Optional and off by default. Share a small daily report when you actively use Desktop so we can see which versions and operating systems people use."));
  const toggle = make("label", "desktop-toggle");
  const input = make("input");
  input.type = "checkbox";
  input.setAttribute("role", "switch");
  input.setAttribute("aria-label", "Share basic app usage");
  input.checked = false;
  input.disabled = true;
  const copy = make("span", "desktop-toggle-copy");
  copy.append(make("strong", "", "Share basic app usage"), make("small", "muted", "App version, operating system, CPU architecture, the day of use and a random reporting ID."));
  toggle.append(input, copy);
  const status = make("p", "status");
  status.setAttribute("role", "status");
  const details = make("details");
  details.append(make("summary", "", "Preview the report"));
  const preview = make("pre", "usage-report-preview");
  preview.style.whiteSpace = "pre-wrap";
  preview.style.overflowWrap = "anywhere";
  preview.style.fontSize = ".82rem";
  details.append(preview);
  card.append(toggle,
    make("p", "muted", "Sent only to agoragentic.com. No chats, prompts, files, account names, connector content, passwords, keys or wallet addresses. Your reporting ID is separate from your account and hardware."),
    make("p", "muted", "Turn this off anytime to stop future reports and clear the reporting ID on this computer. Previously sent daily records expire after 30 days; aggregate counts are retained for up to one year. This does not enable model training on your content."),
    details, status);
  host.append(card);
  let current;
  function render(snapshot) {
    current = snapshot;
    input.checked = snapshot.enabled === true;
    preview.textContent = JSON.stringify(snapshot.preview, null, 2);
    status.textContent = !input.checked ? "Off. No usage reports are sent." : snapshot.suppressionReason === "non-production"
      ? "Your choice is saved. Reporting is disabled in development and automated tests."
      : snapshot.lastSentDay ? "On. Last daily report: " + snapshot.lastSentDay + "." : "On. A daily report can be sent while you actively use Desktop.";
  }
  try { render(await app.settings("usageReporting")); input.disabled = false; }
  catch { status.textContent = "Usage reporting is unavailable. Nothing has been enabled."; }
  input.onchange = async () => {
    const requested = input.checked;
    input.disabled = true;
    try { render(await app.settings("setUsageReporting", { enabled: requested, consentVersion: "2026-12-02" })); }
    catch { input.checked = current?.enabled === true; status.textContent = "Could not save your choice. Try again."; }
    finally { input.disabled = false; }
  };
  details.addEventListener("toggle", () => {
    if (details.open) void app.settings("usageReporting").then(render).catch(() => {});
  });
  return card;
}
