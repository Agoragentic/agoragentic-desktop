"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const { execFileSync } = require("node:child_process");
const { createAgentMemory } = require("../src/agent-memory.cjs");
const { createProjectContext } = require("../src/project-context.cjs");
const { createPersonalAgents } = require("../src/personal-agents.cjs");

async function setup(t, history = false, override = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "project-evidence-"));
  const project = { name: "Demo", id: "demo", path: path.join(dir, "repo") };
  fs.mkdirSync(project.path);
  const state = { workspace: { projects: [project] }, conversations: [] };
  const store = { getState: () => state, updateState: fn => fn(state) };
  const memory = createAgentMemory(dir, store);
  t.after(async () => { await memory.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const put = (file, text) => fs.writeFileSync(path.join(project.path, file), text);
  put("README.md", "Receipt [assigned to](job.md)");
  put("job.md", "Review [evidenced by](record.md)");
  put("record.md", "The processing fee was USD 8.");
  const git = (...args) => execFileSync("git", args, { cwd: project.path, encoding: "utf8" });
  git("init", "-q");
  git("add", ".");
  git("-c", "user.name=Example", "-c", "user.email=test@example.org", "-c", "commit.gpgsign=false",
    "commit", "-qm", "Index receipt evidence");
  const sha = git("rev-parse", "HEAD").trim();
  put(".env", "SECRET=hidden-marker-123");
  await memory.recall([project], new AbortController().signal);
  const pc = createProjectContext({ ...store, dataDir: dir, projectHistory: memory.projectHistory, ...override });
  const pa = createPersonalAgents({ ...store, contextTools: (_who, access) => pc.tools(access) });
  const agent = await pa.rpc("save", { name: "Reader", tools: ["project.context", ...(history ? ["project.history"] : [])] });
  const conversation = { id: agent.conversationId, agentId: agent.id };
  const turn = pa.context(conversation);
  return { dir, pa, agent, turn, conversation, put, state, sha, pc, project, tool: turn.extra.find(t => t.wire === "project_context") };
}

const args = { project: "Demo", query: "proof of purchase", follow: ["assigned_to", "evidenced_by"], requirements: ["USD 8"] };

test("local project history requires an explicit additional grant and cannot enter hosted or preview calls", async t => {
  const { tool, pa, conversation, turn } = await setup(t);
  assert.equal(turn.privateMemory, false);
  assert(!tool.parameters.properties.history);
  assert.deepEqual(pa.context(conversation, { hosted: true }).extra, []);
  await assert.rejects(tool.execute({ ...args, history: true }), /unavailable/);
  const found = await tool.execute(args);
  assert.equal(found.history, undefined);
  assert.equal(found.verified_quotes, 1);
  assert.equal(found.status, "matched");
});

test("local commit memory is scoped, cited and kept separate from fresh file evidence", async t => {
  const { tool, sha, turn, put, pa, agent, conversation, dir } = await setup(t, true);
  assert.equal(turn.privateMemory, true);
  assert(!pa.context(conversation, { preview: true }).extra[0].parameters.properties.history);
  const r = await tool.execute({ ...args, history: true });
  assert.equal(r.status, "matched");
  assert.equal(r.history.items[0].commit, sha);
  assert.match(r.history.items[0].evidence_ids[0], /^ev_/);
  assert.equal(r.history.proves_merge_or_deployment, false);
  assert.equal(r.results.at(-1).quotes[0].quote, "USD 8");
  assert.doesNotMatch(JSON.stringify(r), /hidden-marker-123/);
  put("record.md", "The processing fee changed to USD 4.");
  const updated = await tool.execute({ ...args, history: true });
  assert.equal(updated.status, "partial");
  assert.equal(updated.verified_quotes, 0);
  assert.deepEqual(updated.missing, ["USD 8"]);
  assert.deepEqual(fs.readdirSync(path.join(dir, "ecf")), []);
  await pa.rpc("save", { id: agent.id, name: agent.name, tools: ["project.context"] });
  await assert.rejects(tool.execute({ ...args, history: true }), /unavailable/);
  await pa.rpc("save", { id: agent.id, name: agent.name, tools: [] });
  await assert.rejects(tool.execute(args), /unavailable/);
});

test("abort and link budget stop investigation and a changed project cannot receive the old answer", async t => {
  let remove;
  const { tool, state } = await setup(t, true, { projectHistory() { remove(); return { items: [] }; } });
  remove = () => { state.workspace.projects = []; };
  await assert.rejects(tool.execute(args, AbortSignal.abort()), { name: "AbortError" });
  await assert.rejects(tool.execute({ ...args, max_hops: 4 }), /Invalid/);
  await assert.rejects(tool.execute({ ...args, history: true }), /Choose one/);
});

test("room messages and mismatched conversations never get local history access", async t => {
  const { pa, conversation, state, tool } = await setup(t, true);
  for (const other of [{ ...conversation, roomId: "shared" }, { ...conversation, id: "other-thread" }]) {
    const ctx = pa.context(other);
    assert.equal(ctx.privateMemory, false);
    await assert.rejects(ctx.extra[0].execute({ ...args, history: true }), /unavailable/);
  }
  state.personalAgents.agents.find(a => a.id === conversation.agentId).conversationId = "new";
  await assert.rejects(tool.execute({ ...args, history: true }), /unavailable/);
});

test("replaced and rewritten repositories cannot retrieve their predecessor's unreachable commits", async t => {
  const { project, tool, sha } = await setup(t, true);
  const git = (...args) => execFileSync("git", args, { cwd: project.path, encoding: "utf8" });
  const commit = () => git("-c", "user.name=Example", "-c", "user.email=test@example.org",
    "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-qm", "Fresh project");
  git("checkout", "-q", "--orphan", "rewrite");
  commit();
  assert.deepEqual((await tool.execute({ ...args, history: true })).history.items, []);
  git("checkout", "-q", "--detach", sha);
  assert.equal((await tool.execute({ ...args, history: true })).history.items[0].commit, sha);
  fs.renameSync(path.join(project.path, ".git"), project.path + "-old-git");
  git("init", "-q");
  commit();
  assert.deepEqual((await tool.execute({ ...args, history: true })).history.items, []);
});

test("literal checks distinguish amounts and versions from longer identifiers", async t => {
  const { tool, put } = await setup(t);
  put("record.md", "The fee is USD 8.75 for R-123-old on 1.8.0-beta.");
  const requirements = ["USD 8", "R-123", "1.8.0"];
  const result = await tool.execute({ ...args, requirements });
  assert.equal(result.status, "partial");
  assert.deepEqual(result.missing, requirements);
  assert.equal(result.verified_quotes, 0);
});
