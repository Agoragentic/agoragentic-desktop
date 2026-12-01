"use strict";
const { _electron } = require("playwright-core");
const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const root = path.resolve(__dirname, ".."),
  output = fs.mkdtempSync(path.join(root, ".smoke-workspace-shell-"));
const profile = path.join(output, "profile"),
  exe = process.argv[2],
  now = new Date().toISOString();
const agents = [
  ["quill", "Quill", "Check the source behind each claim.", 1],
  ["ember", "Ember", "Prepare the release handoff.", 0],
  ["sage", "Sage", "Find decisions that still need an owner.", 2],
].map(([id, name, goal, portrait], i) => ({
  id,
  name,
  goal,
  portrait,
  avatarSerial: i + 1,
}));
fs.mkdirSync(profile);
fs.writeFileSync(
  path.join(profile, "workspace.json"),
  JSON.stringify({
    version: 1,
    setupComplete: true,
    settings: {
      provider: "starter",
      model: "",
      endpoint: "http://127.0.0.1:1234/v1",
    },
    workspace: { agents },
    autopilot: {
      enabled: false,
      everEnabled: true,
      paused: true,
      running: false,
      events: [],
      receipts: [],
      steps: [],
    },
    conversations: [
      {
        id: "room",
        roomId: "r",
        title: "Release desk",
        updated: now,
        messages: [
          { role: "user", content: "What is ready for the release handoff?" },
          {
            role: "assistant",
            agentId: "ember",
            agentName: "Ember",
            agentPortrait: 0,
            agentAvatarSerial: 2,
            content: "The installer and release notes are ready for review.",
          },
          {
            role: "assistant",
            agentId: "quill",
            agentName: "Quill",
            agentPortrait: 1,
            agentAvatarSerial: 1,
            content:
              "The verification receipt links the installer to the tested build. The release owner can review the draft in this room.",
          },
        ],
      },
      {
        id: "inbox",
        title: "Planning notes",
        updated: now,
        messages: [{ role: "user", content: "Review the agenda for Monday." }],
      },
    ],
    roomLibrary: {
      rooms: [
        {
          id: "r",
          name: "Release desk",
          memberAgentIds: agents.map((a) => a.id),
          conversationIds: ["room"],
        },
      ],
      pages: [],
      folders: [],
      activity: [],
    },
  }),
);
(async () => {
  const app = await _electron.launch({
    executablePath: exe || require("electron"),
    args: exe ? [] : [root],
    env: {
      ...process.env,
      AGORAGENTIC_DESKTOP_DATA: profile,
      ELECTRON_RUN_AS_NODE: undefined,
    },
  });
  try {
    const p = await app.firstWindow();
    p.setDefaultTimeout(12000);
    const version = await app.evaluate(({ app }) => app.getVersion());
    assert.equal(version, require("../package.json").version);
    await p.getByRole("button", { name: "Release desk", exact: true }).click();
    await p.getByRole("button", { name: "View Quill", exact: true }).waitFor();
    await p.screenshot({ path: path.join(output, "room.png") });
    await p.getByRole("button", { name: "View Quill", exact: true }).click();
    await p.getByText(agents[0].goal, { exact: true }).waitFor();
    await p.screenshot({ path: path.join(output, "agent.png") });
    await p
      .locator("dialog")
      .getByRole("button", { name: "Close", exact: true })
      .last()
      .click();
    const filter = p.getByRole("searchbox", { name: "Filter conversations" });
    await filter.fill("Monday");
    await p
      .getByRole("button", { name: "Release desk", exact: true })
      .waitFor({ state: "hidden" });
    await p
      .getByRole("button", { name: "Planning notes", exact: true })
      .waitFor();
    await filter.fill("");
    await p.locator("#add-chat").click();
    await p
      .getByRole("menu")
      .getByRole("button", { name: "Create room", exact: true })
      .waitFor();
    await p.keyboard.press("Escape");
    await p.setViewportSize({ width: 650, height: 760 });
    await p.locator("#list-toggle").click();
    await p
      .getByRole("button", { name: "Planning notes", exact: true })
      .click();
    await p
      .getByRole("heading", { name: "Planning notes", exact: true })
      .waitFor();
    await p.screenshot({ path: path.join(output, "narrow.png") });
    console.log(
      JSON.stringify({
        ok: true,
        version,
        exe,
        output,
        scenarios: [
          "room",
          "portrait and role",
          "preview search",
          "creation menu",
          "narrow navigation",
        ],
      }),
    );
  } finally {
    await app.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
