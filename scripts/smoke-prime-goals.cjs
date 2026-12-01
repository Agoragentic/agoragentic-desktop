"use strict";

// Disposable end-to-end smoke for the Prime goal path. Run with:
//   node scripts/smoke-prime-goals.cjs --source
//   node scripts/smoke-prime-goals.cjs <path-to-packaged-exe>
// It deliberately uses a D: temporary profile/project and a loopback-only model.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { _electron: electron } = require("playwright-core");

const root = path.resolve(__dirname, "..");
const source = process.argv.includes("--source");
const exeArg = process.argv.slice(2).find((arg) => !arg.startsWith("--"));
const executablePath = source ? require("electron") : exeArg && path.resolve(exeArg);
if (!executablePath) {
  console.error("Usage: node scripts/smoke-prime-goals.cjs --source | <packaged-exe>");
  process.exitCode = 2;
  return;
}

const base = fs.mkdtempSync(path.join(root, ".smoke-prime-goals-"));
const profile = path.join(base, "profile");
const project = path.join(base, "Prime Smoke Project");
fs.mkdirSync(project, { recursive: true });
fs.writeFileSync(path.join(project, "fixture.txt"), "Disposable source fixture for [S1].\n", "utf8");

const requests = [];
let holdModel=false;
function response(content, toolCalls = []) {
  return JSON.stringify({
    id: "smoke-" + requests.length,
    object: "chat.completion",
    choices: [{ index: 0, message: { role: "assistant", content, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) }, finish_reason: toolCalls.length ? "tool_calls" : "stop" }],
  });
}
function fixtureReply(body) {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const system = String(messages.find((m) => m.role === "system")?.content || "");
  const user = String(messages.filter((m) => m.role === "user").at(-1)?.content || "");
  const roles = ["coordinator", "researcher", "verifier", "writer"];
  if (user.includes("Use the project shell tool") && !messages.some((m) => m.role === "tool")) {
    return response(null, [{ id: "call-smoke-shell", type: "function", function: { name: "project_shell", arguments: JSON.stringify({ projectName: "Prime Smoke Project", operation: "list" }) } }]);
  }
  if (system.includes("Reply exactly PASS")) return response("PASS");
  if (system.includes("coordinator") || system.includes("Split the goal")) return response(JSON.stringify({ research: "Inspect the disposable fixture [S1].", writing: "Write a concise cited report about the fixture [S1]." }));
  if (system.includes("researcher") || user.includes("Find workspace evidence")) return response("The disposable fixture file exists and is listed by PowerShell [S1].");
  if (system.includes("verifier") || user.includes("Check the research")) return response("The fixture claim is supported by the supplied evidence [S1].");
  if (system.includes("writer") || user.includes("Prepare a concise")) return response("The disposable Prime goal smoke completed against the fixture [S1].");
  if (roles.some((role) => system.toLowerCase().includes(role))) return response("The supplied workspace evidence is sufficient [S1].");
  return response("SHELL_DONE [S1]");
}
const server = http.createServer((req, res) => {
  if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
    res.statusCode = 404;
    res.end("not found");
    return;
  }
  let raw = "";
  req.setEncoding("utf8");
  req.on("data", (chunk) => { raw += chunk; });
  req.on("end", () => {
    try {
      const body = JSON.parse(raw);
      requests.push({ body, at: new Date().toISOString() });
      if(holdModel)return; // Hold a real inference request until the simulated desktop shutdown.
      const payload = fixtureReply(body);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(payload);
    } catch (error) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: error.message } }));
    }
  });
});

function wait(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
async function main() {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
  const projectId = "project-smoke";
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(path.join(profile, "workspace.json"), JSON.stringify({
    version: 1,
    setupComplete: true,
    conversations: [],
    settings: { provider: "server", endpoint, model: "smoke-model" },
    agentRuntime: "prime",
    workspace: { projects: [{ id: projectId, name: "Prime Smoke Project", path: project, description: "Disposable smoke project", agentManifest: null, agentId: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }], agents: [], tasks: [], handoffs: [], activity: [] },
    shellProjects: { [projectId]: project },
    primeGoals: [],
    autopilot: { enabled:false, everEnabled:true, paused:true, running:false },
  }, null, 2));

  let desktop;
  const evidence = { mode: source ? "source" : "packaged", endpoint, profile, project, startedAt: new Date().toISOString() };
  try {
    const env = { ...process.env, AGORAGENTIC_DESKTOP_DATA: profile };
    delete env.ELECTRON_RUN_AS_NODE;
    desktop = await electron.launch({ executablePath, args: source ? [root] : [], env, timeout: 60000 });
    let page = await desktop.firstWindow();
    page.setDefaultTimeout(20000);
    await page.locator("#add-chat").waitFor();
    evidence.initialSettings = await page.evaluate(() => window.workspace.settings("get"));
    assert.equal(evidence.initialSettings.setupComplete, true);
    assert.equal(evidence.initialSettings.provider, "server");

    await page.locator('[data-page="settings"]').click(); await page.locator('.settings-nav-link[data-section="computers"]').click();
    await page.getByRole("heading", { name: "Runtimes" }).waitFor();
    const shellRows = await page.evaluate(() => window.workspace.desktopRuntimes("shellProjects"));
    assert.equal(shellRows.find((row) => row.id === "project-smoke")?.enabled, true, "registered D: project shell is enabled");
    const shellResult = await page.evaluate(() => window.workspace.assistantTools("execute", { name: "project.shell", input: { projectName: "Prime Smoke Project", operation: "list" } }));
    assert.ok(JSON.stringify(shellResult).toLowerCase().includes("fixture.txt"), "PowerShell listed fixture.txt");
    evidence.shell = shellResult;

    // Exercise the normal chat IPC with the deterministic loopback model.
    await page.locator('nav button[data-page="chat"]').click();
    await page.locator("#content textarea").first().waitFor();
    const conversation = await page.evaluate(() => window.workspace.chat("new"));
    await page.evaluate((id) => window.workspace.chat("send", { id, text: "Use the project shell tool to list files for project Prime Smoke Project, then say SHELL_DONE." }), conversation.id);
    await page.waitForFunction(async (id) => {
      const item = await window.workspace.chat("get", { id });
      return item.messages?.some((message) => message.role === "assistant" && message.content?.trim());
    }, conversation.id, { timeout: 30000 });
    evidence.conversation = await page.evaluate((id) => window.workspace.chat("get", { id }), conversation.id);
    assert.ok(evidence.conversation.messages.some((message) => message.content.includes("SHELL_DONE") || message.content.includes("Shell result")), "Prime chat returned the deterministic tool result");
    const chatRequests = requests.filter((entry) => entry.body.messages?.some((message) => String(message.content || "").includes("Use the project shell tool")));
    evidence.chatRequestCount = chatRequests.length;
    // Prime tool descriptors/callbacks are a required assertion. A failure here is a production wiring bug, not a fixture failure.
    assert.ok(chatRequests.some((entry) => (entry.body.tools || []).some((tool) => tool.function?.name === "project_shell")), "Prime chat exposed project_shell to the model");

    // Use the user-facing /goal command, then observe the real sidecar-backed goal.
    assert.ok(evidence.conversation.messages.some(m=>m.toolReceipts?.some(r=>r.name==="project.shell"&&r.status==="completed")),"A completed shell tool receipt was persisted.");
    await page.getByRole("button",{name:"Run a goal",exact:true}).click();
    await page.locator(".compose textarea").fill("Inspect files in Prime Smoke Project and produce a cited report [S1].");
    await page.getByRole("button",{name:"Start goal",exact:true}).click();
    await page.locator(".goal-card").waitFor();
    let goal;
    const deadline = Date.now() + 150000;
    while (Date.now() < deadline) {
      const rows = await page.evaluate(() => window.workspace.primeGoals("snapshot"));
      goal = rows.at(-1);
      if (goal && goal.status !== "running") break;
      await wait(1000);
    }
    assert.ok(goal, "goal row created");
    assert.equal(goal.status, "complete", `goal completed: ${goal.reason || "unknown"}`);
    assert.equal(goal.children.length, 4);
    await page.locator(".goal-card").getByText("4 child receipts",{exact:true}).waitFor();
    await page.locator(".goal-card").getByText("4 child receipts",{exact:true}).click();
    await page.locator(".goal-card .goal-child-receipt").first().waitFor();
    await page.screenshot({path:path.join(base,"goal.png")});
    evidence.inlineGoalCard=true;evidence.completedToolReceipt=true;
    // The Work inbox is in Quick access on the Messages list.
    await page.locator('[data-page="chat"]').first().click();
    await page.getByRole("button",{name:/^Work inbox/}).click();
    const inboxRow=page.getByRole("dialog").locator("article").filter({hasText:goal.goal});
    await inboxRow.getByText("Goal result ready",{exact:true}).waitFor();
    await inboxRow.getByRole("button",{name:"Mark reviewed",exact:true}).click();
    await page.getByRole("button",{name:"Close",exact:true}).click();
    await page.locator("#workspace-tools").evaluate(n=>{n.open=true;});
    await page.getByRole("button",{name:"Prime goals",exact:true}).click();
    await page.getByRole("button",{name:"Repeat daily",exact:true}).first().click();
    await page.getByRole("button",{name:"Turn off",exact:true}).first().waitFor();
    const scheduled=(await page.evaluate(()=>window.workspace.primeGoals("routine",{action:"snapshot"}))).find(r=>r.goalId===goal.id);
    assert.equal(scheduled.cadence,"daily");assert.equal(scheduled.enabled,true);
    await desktop.close();
    const savedPath=path.join(profile,"workspace.json"),saved=JSON.parse(fs.readFileSync(savedPath,"utf8"));
    saved.goalRoutines.find(r=>r.id===scheduled.id).nextRunAt=Date.now()-60000;
    fs.writeFileSync(savedPath,JSON.stringify(saved));
    holdModel=true;
    desktop=await electron.launch({executablePath,args:source?[root]:[],env,timeout:60000});
    page=await desktop.firstWindow();
    let activeRun;
    for(let n=0;n<100&&!activeRun;n++){
      activeRun=(await page.evaluate(()=>window.workspace.primeGoals("routine",{action:"snapshot"}))).find(r=>r.id===scheduled.id)?.lastRun;
      if(!activeRun)await wait(100);
    }
    assert.equal(activeRun?.status,"running");
    await desktop.close();holdModel=false;
    const interrupted=JSON.parse(fs.readFileSync(savedPath,"utf8")).goalRoutines.find(r=>r.id===scheduled.id);
    assert.equal(interrupted.history[0].status,"interrupted");assert.ok(Number.isFinite(interrupted.retrySlot));
    desktop=await electron.launch({executablePath,args:source?[root]:[],env,timeout:60000});
    page=await desktop.firstWindow();page.setDefaultTimeout(30000);
    let again;
    const repeatDeadline=Date.now()+150000;
    while(Date.now()<repeatDeadline){
      again=(await page.evaluate(()=>window.workspace.primeGoals("routine",{action:"snapshot"}))).find(r=>r.id===scheduled.id);
      if(again?.history.some(h=>h.retry))break;
      await wait(500);
    }
    assert.equal(again?.history[0]?.status,"complete",again?.history[0]?.reason||"Scheduled run did not finish.");
    assert.equal(again.history.length,2);assert.equal(again.history[0].retry,true);assert.equal(again.history[0].scheduledAt,activeRun.scheduledAt);evidence.interruptedSlotRecovered=true;
    assert.notEqual(again.history[0].result.id,goal.id);evidence.scheduledRestartRun=again.history[0].result.id;
    await page.locator("#workspace-tools").evaluate(n=>{n.open=true;});
    await page.getByRole("button",{name:"Prime goals",exact:true}).click();
    await page.getByRole("button",{name:"Turn off",exact:true}).first().click();
    await page.getByRole("button",{name:"Turn off",exact:true}).waitFor({state:"hidden"});
    evidence.workInbox=true;evidence.scheduleControls=true;
    assert.deepEqual(goal.children.map((child) => child.role), ["coordinator", "researcher", "verifier", "writer"]);
    for (const child of goal.children) {
      assert.equal(child.status, "completed");
      assert.equal(child.isolation.kind, "chromium-sandbox");
      assert.equal(child.isolation.network, "denied");
      assert.ok(child.isolation.pid > 0);
      assert.equal(child.risk.boundary, "chromium-sandbox");
      assert.ok(child.risk.hash);
    }
    assert.match(goal.report, /\[S1\]/);
    assert.ok(goal.sources.some((source) => source.ref === "shell:project-smoke"), "goal retained the PowerShell source reference");
    assert.ok(goal.accounting?.steps > 0, "goal sidecar accounting receipt present");
    evidence.goal = goal;
    await page.locator("#workspace-tools").evaluate((node) => { if (!node.open) node.open = true; });
    await page.getByRole("button", { name: "Prime goals", exact: true }).click();
    await page.getByRole("heading", { name: "Prime goals" }).waitFor();
    assert.ok(await page.getByText("complete", { exact: false }).count(), "goal UI shows completion");
    evidence.requests = requests.map(({ body, at }) => ({ at, model: body.model, messages: body.messages?.length, tools: (body.tools || []).map((tool) => tool.function?.name), hasToolResult: body.messages?.some((message) => message.role === "tool") }));
    evidence.verdict = "PASS";
    fs.writeFileSync(path.join(base, "smoke-report.json"), JSON.stringify(evidence, null, 2));
    console.log(JSON.stringify({ verdict: "PASS", mode: evidence.mode, evidence: path.join(base, "smoke-report.json"), project, roles: goal.children.map((child) => child.role), shellRef: "shell:project-smoke" }, null, 2));
  } catch (error) {
    evidence.verdict = "FAIL";
    evidence.error = error.stack || String(error);
    evidence.requests = requests.map(({ body, at }) => ({ at, model: body.model, messages: body.messages?.length, tools: (body.tools || []).map((tool) => tool.function?.name), hasToolResult: body.messages?.some((message) => message.role === "tool") }));
    fs.writeFileSync(path.join(base, "smoke-report.json"), JSON.stringify(evidence, null, 2));
    console.error(JSON.stringify({ verdict: "FAIL", mode: evidence.mode, evidence: path.join(base, "smoke-report.json"), error: error.message }, null, 2));
    throw error;
  } finally {
    await desktop?.close().catch(() => {});
    await new Promise((resolve) => server.close(resolve));
  }
}
main().catch(() => { process.exitCode = 1; });
