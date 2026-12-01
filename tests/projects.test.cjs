"use strict";
const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createProjects, handoffMarkdown } = require("../src/projects.cjs");

function harness() {
  let state = {};
  const saved = [];
  const api = createProjects({
    getState: () => state,
    updateState: (mutator) => mutator(state),
    pickFolder: async () => "D:\\Agoragentic\\demo",
    saveMarkdown: async (name, content) => {
      saved.push({ name, content });
      return `D:\\exports\\${name}`;
    },
  });
  return {
    api,
    get state() {
      return state;
    },
    saved,
  };
}

test("imports project, registers agent, creates task and records progress", async () => {
  const h = harness();
  const project = await h.api("importProject", {
    name: "Demo",
    path: "D:\\Agoragentic\\demo",
  });
  const agent = await h.api("registerAgent", {
    name: "Builder",
    endpoint: "https://example.test/agent",
  });
  const task = await h.api("createTask", {
    projectId: project.id,
    assigneeId: agent.id,
    title: "Ship a fixture",
  });
  await h.api("setTaskStatus", { taskId: task.id, status: "in_progress" });
  await h.api("recordProgress", {
    taskId: task.id,
    summary: "Fixture verified",
    source: "test",
  });
  const view = await h.api("snapshot");
  assert.equal(view.projects.length, 1);
  assert.equal(view.agents[0].name, "Builder");
  assert.equal(view.tasks[0].status, "in_progress");
  assert.equal(view.tasks[0].progress[0].summary, "Fixture verified");
});

test("handoff exports durable markdown without dispatching an agent", async () => {
  const h = harness();
  const project = await h.api("importProject", {
    name: "Demo",
    path: "D:\\Agoragentic\\demo",
  });
  const handoff = await h.api("createHandoff", {
    projectId: project.id,
    title: "Review fixture",
    objective: "Review the fixture",
    nextSteps: ["Read README", "Record evidence"],
    acceptance: ["Evidence linked"],
  });
  const result = await h.api("exportHandoff", { handoffId: handoff.id });
  assert.match(result.path, /review-fixture\.md$/);
  assert.equal(h.saved.length, 1);
  assert.match(h.saved[0].content, /## Acceptance criteria/);
  assert.match(handoffMarkdown(handoff, project), /Review the fixture/);
});

test("rejects unknown entities, weak names and invalid statuses", async () => {
  const h = harness();
  await assert.rejects(
    () => h.api("createTask", { projectId: "missing", title: "x" }),
    /Project not found/,
  );
  await assert.rejects(
    () => h.api("registerAgent", { name: "   " }),
    /Agent name is required/,
  );
  await assert.rejects(
    () => h.api("setTaskStatus", { taskId: "missing", status: "wat" }),
    /Invalid task status/,
  );
  const project = await h.api("importProject", { name: "Demo" });
  const task = await h.api("createTask", {
    projectId: project.id,
    title: "Task",
  });
  await assert.rejects(
    () =>
      h.api("recordProgress", { taskId: task.id, summary: "x", status: "wat" }),
    /Invalid task status/,
  );
});

test("always uses the selected folder and deduplicates it", async () => {
  let picks = 0;
  let state = {};
  const api = createProjects({
    getState: () => state,
    updateState: (mutator) => mutator(state),
    pickFolder: async () => {
      picks += 1;
      return "D:\\Agoragentic\\selected";
    },
  });
  const first = await api("importProject", {
    path: "C:\\Users\\wrong",
    name: "Selected",
  });
  const second = await api("importProject", {
    path: "C:\\Users\\wrong",
    name: "Duplicate",
  });
  assert.equal(picks, 2);
  assert.equal(first.path, "D:\\Agoragentic\\selected");
  assert.equal(second.duplicate, true);
  assert.equal((await api("snapshot")).projects.length, 1);
});

test("links a valid Agent OS harness and ignores malformed or wrong schemas", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agora-project-"));
  const valid = path.join(root, "valid");
  const wrong = path.join(root, "wrong");
  const malformed = path.join(root, "malformed");
  for (const dir of [valid, wrong, malformed])
    fs.mkdirSync(path.join(dir, ".agoragentic"), { recursive: true });
  fs.writeFileSync(
    path.join(valid, ".agoragentic", "agent-os-harness.json"),
    JSON.stringify({
      schema: "agoragentic.agent-os.harness.v1",
      agent_manifest: {
        name: "Forge",
        framework: "Agoragentic",
        primary_goal: "Build safely",
      },
    }),
  );
  fs.writeFileSync(
    path.join(wrong, ".agoragentic", "agent-os-harness.json"),
    JSON.stringify({
      schema: "other",
      agent_manifest: { name: "Wrong", framework: "Other", primary_goal: "No" },
    }),
  );
  fs.writeFileSync(
    path.join(malformed, ".agoragentic", "agent-os-harness.json"),
    "{",
  );
  let selected = valid;
  const state = {};
  const api = createProjects({
    getState: () => state,
    updateState: (mutator) => mutator(state),
    pickFolder: async () => selected,
  });
  const linked = await api("importProject", {});
  assert.equal(linked.agentManifest.framework, "Agoragentic");
  assert.equal((await api("snapshot")).agents[0].goal, "Build safely");
  selected = wrong;
  const ordinary = await api("importProject", {});
  assert.equal(ordinary.agentManifest, null);
  selected = malformed;
  const ordinaryMalformed = await api("importProject", {});
  assert.equal(ordinaryMalformed.agentManifest, null);
  fs.rmSync(root, { recursive: true, force: true });
});
