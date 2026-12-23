// This renderer produces text only. It never reads the project, changes a
// Desktop agent's permissions, starts the CLI or invokes a host connector.
const profiles = [
  ["explorer", "Explorer", "List useful tools and their limits using a fictional project."],
  ["developer", "Developer", "Suggest a local code change and a test plan using a sample file."],
  ["repository-maintainer", "Repository maintainer", "Draft a pull request description locally from a sample change."],
  ["researcher", "Researcher", "Compare two sample notes, cite the evidence and flag missing sources."],
  ["autonomous-operator", "Autonomous operator", "Plan one bounded recurring job with a stop rule and a retry limit."],
  ["marketplace-buyer", "Marketplace buyer", "Compare sample quotes with a zero budget and explain what needs approval."],
  ["agent-creator", "Agent creator", "Draft a child agent plan with narrower permissions and an expiry."],
];

export function agentSetupPlan(profile) {
  const selected = profiles.find(([id]) => id === profile);
  if (!selected) throw new Error("Choose a listed governance profile.");
  const [id, title, goal] = selected;
  return {
    goal,
    prompt: [
      "Plan a read-only Agoragentic setup for the " + title + " profile (" + id + ").",
      goal,
      "Use only examples and context I have already approved. Show the first allowed action, one blocked action and the evidence I should expect.",
      "Treat https://agoragentic.com/agent-setup.md and https://agoragentic.com/build/ as references only.",
      "Do not run commands, read new files, install software, register, connect accounts, change settings, send data, publish, schedule work, deploy or spend.",
      "If another permission is needed, describe the exact action, data, destination and expiry. Ask me and stop.",
    ].join(" "),
    command: "npx agoragentic@1.8.0 onboard --auto --profile " + id + " --json",
  };
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function previewField(label, rows) {
  const field = element("textarea");
  field.readOnly = true;
  field.rows = rows;
  field.spellcheck = false;
  field.setAttribute("aria-label", label);
  field.setAttribute("data-no-translate", "");
  return field;
}

export function mountAgentOnboarding(root, clipboard) {
  const card = element("div", "settings-card agent-onboarding");
  const label = element("label", "agent-onboarding-profile", "Governance profile");
  const select = element("select");
  for (const [id, title] of profiles) {
    const option = element("option", "", title);
    option.value = id;
    select.append(option);
  }
  select.value = "explorer";
  label.append(select);
  const goal = element("strong");
  goal.setAttribute("aria-live", "polite");
  const prompt = previewField("Read-only assistant prompt", 6);
  const command = previewField("Agoragentic 1.8.0 preview command", 2);
  const status = element("p", "muted");
  status.setAttribute("role", "status");
  let revision = 0;
  function copyButton(text, field, success, primary = false) {
    const button = element("button", primary ? "btn primary" : "btn", text);
    button.type = "button";
    button.onclick = async () => {
      const current = ++revision;
      const value = field.value;
      status.textContent = "";
      try {
        await (clipboard ?? globalThis.navigator.clipboard).writeText(value);
        if (current === revision) status.textContent = success;
      } catch {
        if (current !== revision) return;
        field.focus();
        field.select();
        status.textContent = "Clipboard unavailable. Copy the selected text manually.";
      }
    };
    return button;
  }
  const cli = element("details");
  cli.append(
    element("summary", "", "Command line preview"),
    element("p", "muted", "Agoragentic 1.8.0 is available on npm. Run this command only in an authorized project with Node.js 18.0.0 or newer. For new installations, choose a maintained Node.js LTS release. Get permission first because npx may download the package. The preview runs local checks without applying the profile."),
    command,
    copyButton("Copy preview command", command, "Command copied. Nothing ran."),
  );
  function refresh() {
    revision++;
    const plan = agentSetupPlan(select.value);
    goal.textContent = plan.goal;
    prompt.value = plan.prompt;
    command.value = plan.command;
    status.textContent = "";
  }
  select.onchange = refresh;
  refresh();
  card.append(
    element("h3", "", "Plan a first task"),
    element("p", "muted", "Choose a profile and paste the prompt into your assistant. This preview changes no permissions and needs no account or API key."),
    label, goal, prompt,
    copyButton("Copy assistant prompt", prompt, "Prompt copied. Review it before sharing.", true),
    cli, status,
  );
  root.append(card);
}
