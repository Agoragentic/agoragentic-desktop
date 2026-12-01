"use strict";

const { _electron: electron } = require("playwright-core");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const assert = require("node:assert/strict");

const root = path.resolve(__dirname, "..");
const scriptArgs = process.argv.slice(2);
const exe = scriptArgs.find(value => value.toLowerCase().endsWith(".exe")) || require("electron");
const providedExecutable = scriptArgs.some(value => value.toLowerCase().endsWith(".exe"));
const peerUrl = process.env.PEER_URL?.trim() || "";
const gateDir = process.env.QA_GATE_DIR ? path.resolve(process.env.QA_GATE_DIR) : null;
const waitForBusy = process.env.QA_WAIT_FOR_BUSY === "1";
const evidenceRoot = fs.mkdtempSync(path.join(root, ".smoke-delegated-room-"));
const profile = path.join(evidenceRoot, "profile");
const roomId = "delegated-room";
const conversationId = "delegated-chat";
const agentId = "delegated-agent";
const objective = "Finish a bounded delegated review and record the result in this room.";
const instruction = "Review the release handoff and return one concrete completion criterion.";
const errors = [];

fs.mkdirSync(profile, { recursive: true });

function writeWorkspace(port) {
  const saved = {};
  saved.version = 1;
  saved.setupComplete = true;
  saved.settings = { provider: "server", endpoint: `http://127.0.0.1:${port}/v1`, model: "delegated-room-qa" };
  saved.agentRuntime = "pi";
  saved.workspace = { agents: [{ id: agentId, name: "Room coordinator", goal: "Coordinate bounded room work." }] };
  saved.roomLibrary = { rooms: [{ id: roomId, name: "Delegated review", memberAgentIds: [agentId], ownerAgentId: agentId, conversationIds: [conversationId] }], folders: [], pages: [], activity: [] };
  saved.conversations = [{ id: conversationId, roomId, title: "Delegated review", messages: [], updated: new Date().toISOString() }];
  saved.roomGoals = [];
  saved.roomSkills = [];
  saved.roomSkillRuns = [];
  saved.tailnetPairings = [];
  saved.accounts = { github: {}, gmail: {}, notion: {} };
  saved.connections = { sources: [], records: [], activity: [] };
  saved.autopilot = { enabled: false, running: false, paused: true, steps: [], receipts: [], events: [] };
  fs.writeFileSync(path.join(profile, "workspace.json"), JSON.stringify(saved));
}

async function readToken() {
  if (!peerUrl) return "";
  if (process.stdin.isTTY) throw Error("PEER_URL requires the pairing key on stdin.");
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  const value = Buffer.concat(chunks).toString("utf8").trim();
  if (!/^[A-Za-z0-9_-]{43}$/.test(value)) throw Error("Pairing key was missing or malformed.");
  return value;
}

function startModel() {
  let requests = 0;
  const prompts = [];
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    if (req.url === "/v1/models") { res.setHeader("content-type","application/json"); res.end(JSON.stringify({data:[{id:"delegated-room-qa"}]})); return; }
    if (req.url !== "/v1/chat/completions") { res.writeHead(404).end(); return; }
    requests++;
    const request=JSON.parse(body);
    prompts.push(request);
    const comparison=request.messages?.some(message=>message.role==="user" && message.content.includes("Compare the sample room counts"));
    const latest=request.messages?.filter(message=>message.role==="user").at(-1)?.content || "";
    const askedForCalculator=latest.includes("Estimate the sample run duration");
    let content="The completion criterion is an owner-confirmed result with a timestamped receipt.";
    if(comparison) {
      const table={id:"root",component:"Table",title:"Sample room counts",columns:["Room","Count"],rows:[["Design","2"],["Research","5"]],source:"User-provided sample counts"};
      const operations=[{createSurface:{surfaceId:"report",catalogId:"copilotkit://open-generative-ui-tables"}},{updateComponents:{surfaceId:"report",components:[table]}}];
      content=["The room counts you supplied.","```a2ui",JSON.stringify(operations),"```","Research has three more."].join("\n");
    }
    if(askedForCalculator) {
      const spec={title:"Run duration",quantity:3,quantityLabel:"Runs",unitAmountLabel:"Minutes per run",fixedAmountLabel:"Setup minutes",unitAmount:4,fixedAmount:2,units:"minutes",source:"User-provided timings"};
      content=["```agora-calculator",JSON.stringify(spec),"```"].join("\n");
    }
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }] }));
  });
  return { server, prompts, get requests() { return requests; } };
}

async function verifyRoomAnswers(page,model) {
  const composer=page.getByRole("textbox",{name:"Message your local model",exact:true});
  await composer.fill("Compare the sample room counts in a table. Design has 2 and Research has 5.");
  await composer.press("Enter");
  const table=page.getByRole("table",{name:"Sample room counts",exact:true});
  await table.waitFor();
  assert.equal(await table.getByRole("row").count(),3);
  await page.getByRole("searchbox",{name:"Filter Sample room counts"}).fill("Research");
  assert.equal(await table.getByRole("row").count(),2);
  assert.equal(await table.getByRole("cell",{name:"5",exact:true}).count(),1);
  assert.ok(model.prompts.some(prompt=>prompt.messages?.some(m=>m.role==="system" && m.content.includes("copilotkit://open-generative-ui-tables"))),"The comparison prompt must advertise the local table catalog");
  await table.scrollIntoViewIfNeeded();
  await page.screenshot({path:path.join(evidenceRoot,"intelligent-room.png")});
  await page.getByRole("textbox",{name:"Message your local model",exact:true}).fill("Estimate the sample run duration with a calculator. Three runs at four minutes plus two minutes of setup.");
  await page.getByRole("textbox",{name:"Message your local model",exact:true}).press("Enter");
  const scenario=page.getByRole("region",{name:"Run duration",exact:true});
  await scenario.waitFor();await scenario.getByRole("spinbutton",{name:"Runs",exact:true}).fill("5");
  assert.match(await scenario.getByRole("status").innerText(),/22 minutes/);
  await scenario.scrollIntoViewIfNeeded();
  await page.screenshot({path:path.join(evidenceRoot,"room-calculator.png")});
}

async function main() {
  const token = await readToken();
  const model = startModel();
  await new Promise(resolve => model.server.listen(0, "127.0.0.1", resolve));
  writeWorkspace(model.server.address().port);
  let app;
  let page;
  const launch = async () => {
    app = await electron.launch({ executablePath: exe, args: providedExecutable ? [] : [root], timeout: 60000, env: { ...process.env, AGORAGENTIC_DESKTOP_DATA: profile, ELECTRON_RUN_AS_NODE: undefined } });
    page = await app.firstWindow();
    page.setDefaultTimeout(30000);
    page.on("pageerror", error => errors.push(error.message));
    await page.waitForFunction(() => Boolean(window.workspace?.roomGoals));
  };
  const ipc = (group, action, payload = {}) => page.evaluate(([group, action, payload]) => window.workspace[group](action, payload), [group, action, { conversationId, ...payload }]);
  const snapshot = () => ipc("roomGoals", "snapshot");
  const chat = () => page.evaluate(id => window.workspace.chat("get", { id }), conversationId);
  const waitFor = async (check, label, timeout = 850000) => {
    const until = Date.now() + timeout;
    while (Date.now() < until) {
      const value = await check();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 1500));
    }
    throw Error(label);
  };
  try {
    if(scriptArgs.includes("--answers")){
      await launch();
      await page.getByRole("button",{name:"Delegated review",exact:true}).click();
      await verifyRoomAnswers(page,model);
      assert.deepEqual(errors,[]);
      console.log(JSON.stringify({ok:true,mode:"local-room-answers",exe,output:evidenceRoot,errors}));
      return;
    }
    if (!peerUrl) throw Error("Provide PEER_URL and the pairing key on stdin for this room delegation test.");
    await launch();
    if (peerUrl) {
      const linked = await page.evaluate(({ url, token, roomId }) => window.workspace.tailnet("connect", { roomId, url, name: "Blackbox Prime", token, allowAutomatic: true }), { url: peerUrl, token, roomId });
      assert.ok(linked.links.some(link => link.roomId === roomId && link.allowAutomatic));
    }
    await page.getByRole("button", { name: "Delegated review", exact: true }).click();
    const goalBox = page.getByRole("textbox", { name: "Room goal", exact: true });
    if (!(await page.locator(".room-work-controls").evaluate(panel => panel.open))) await page.locator(".room-work-controls > summary").click();
    await goalBox.fill(objective);
    const delegation = page.getByText(/Delegate a step to Blackbox Prime|Delegate a step to peer/, { exact: false });
    await delegation.waitFor();
    await delegation.click();
    await page.getByRole("textbox", { name: "Exact step for the peer", exact: true }).fill(instruction);
    await page.getByRole("button", { name: "Start room goal", exact: true }).click();
    const started = await waitFor(async () => (await snapshot()).find(goal => goal.objective === objective), "the room goal did not start", 30000);
    const initialChat = await chat();
    const proposed = initialChat.messages.find(message => message.kind === "delegated-step");
    assert.ok(proposed, "the delegated step must be visible in the room chat");
    assert.equal(proposed.step.stage, "proposed");
    assert.equal(proposed.step.instruction, instruction);
    assert.equal(initialChat.messages.filter(message => message.kind === "delegated-step").length, 1);
    await page.locator(`article[data-step-id="${proposed.step.id}"]`).scrollIntoViewIfNeeded();
    await page.screenshot({path:path.join(evidenceRoot,"approval.png")});
    if (gateDir) {
      fs.mkdirSync(gateDir, { recursive: true });
      fs.writeFileSync(path.join(gateDir, "proposed.json"), JSON.stringify({ id: proposed.step.id, goalId: started.id, roomId, conversationId, createdAt: new Date().toISOString() }, null, 2));
      await waitFor(() => fs.existsSync(path.join(gateDir, "approve.flag")), "QA_GATE_DIR is waiting for approve.flag", 120000);
    }
    await page.locator(`article[data-step-id="${proposed.step.id}"]`).getByRole("button", { name: "Approve and delegate", exact: true }).click();
    const approved = await waitFor(async () => {
      const current = (await chat()).messages.find(message => message.kind === "delegated-step" && message.step.id === proposed.step.id);
      return current && ["approved", "queued", "running", "completed"].includes(current.step.stage) ? current : null;
    }, "the approved step did not enter the peer queue", 20000);
    const queued = await waitFor(async () => {
      const current = (await chat()).messages.find(message => message.kind === "delegated-step" && message.step.id === proposed.step.id);
      if (current?.step.stage === "failed") throw Error(current.step.receipts.at(-1)?.description);
      return current?.step.stage === "queued" && (!waitForBusy || current.step.busyAt) ? current : null;
    }, "the accepted step did not reach queued state before restart", 30000);
    if (waitForBusy) assert.ok(queued.step.receipts.some(r=>r.stage==="gpu-busy"));
    if (gateDir) fs.writeFileSync(path.join(gateDir,"queued.json"),JSON.stringify({id:proposed.step.id,busyAt:queued.step.busyAt,stage:queued.step.stage}));
    const acceptedAt = new Date().toISOString();
    await app.close();
    app = null;
    if(gateDir && process.env.QA_RESTART_PEER==="1"){
      fs.writeFileSync(path.join(gateDir,"closed.json"), JSON.stringify({id:proposed.step.id}));
      await waitFor(()=>fs.existsSync(path.join(gateDir,"resume.flag")),"Timed out waiting for the worker to restart.",120000);
    }
    await launch();
    const restored = await waitFor(async () => {
      const current = (await chat()).messages.find(message => message.kind === "delegated-step" && message.step.id === proposed.step.id);
      return current && ["queued", "running", "completed"].includes(current.step.stage) ? current : null;
    }, "the delegated step was not restored after restart");
    const completed = await waitFor(async () => {
      const current = (await chat()).messages.find(message => message.kind === "delegated-step" && message.step.id === proposed.step.id);
      if(current?.step.stage==="failed")throw Error(current.step.receipts.at(-1)?.description || "Blackbox step failed.");
      return current?.step.stage === "completed" ? current : null;
    }, "the delegated step did not return to chat");
    const goal = await waitFor(async () => (await snapshot()).find(item => item.id === started.id && item.status === "completed"), "the parent room goal did not resume");
    assert.equal(goal.peerContribution, completed.step.result, "the parent must use the exact arbitrary peer result");
    const synthesized=model.prompts.some(prompt => prompt.messages?.some(message => {
      if(message.role!=="user")return false;
      try{return JSON.parse(message.content).contributions?.includes(completed.step.result);}catch{return false;}
    }));
    assert.ok(synthesized,"the synthesis prompt must contain the returned peer text");
    const finalChat = await chat();
    const finalSteps = finalChat.messages.filter(message => message.kind === "delegated-step" && message.step.id === proposed.step.id);
    assert.equal(finalSteps.length, 1);
    assert.ok(finalSteps[0].step.receipts.some(receipt => receipt.stage === "approved"));
    assert.ok(finalSteps[0].step.receipts.some(receipt => receipt.stage === "completed"));
    await app.close();
    app = null;
    await launch();
    await waitFor(async()=> (await chat()).messages.find(message=>message.step?.id===proposed.step.id)?.step.receiptSyncedAt,"Blackbox did not acknowledge the receipt",120000);
    const secondChat = await chat();
    assert.equal(secondChat.messages.filter(message => message.kind === "delegated-step" && message.step.id === proposed.step.id).length, 1);
    await page.getByRole("button",{name:"Delegated review",exact:true}).click();
    const card=page.locator(`article[data-step-id="${proposed.step.id}"]`);
    assert.equal(await card.locator(".step-badge").innerText(),"Delivered");
    await card.locator("details.step-receipts > summary").click();
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({path:path.join(evidenceRoot,"delegated-room.png")});
    if(process.env.QA_TEST_CATALOG==="1")await verifyRoomAnswers(page,model);
    assert.deepEqual(errors,[]);
    const report = { ok: true, exe, profile, roomId, conversationId, stepId: proposed.step.id, goalId: started.id, initialStage: proposed.step.stage, approvedStage: approved.step.stage, queuedStage: queued.step.stage, restoredStage: restored.step.stage, completedStage: completed.step.stage, acceptedAt, completedAt: completed.step.receipts.at(-1)?.at, parentStatus: goal.status, peerUrl: new URL(peerUrl).host, modelRequests: model.requests, nativeA2uiInRoom:process.env.QA_TEST_CATALOG==="1", rendererErrors: errors, busyAt:queued.step.busyAt, receipts:completed.step.receipts.map(r=>r.stage), resultSha256:crypto.createHash("sha256").update(completed.step.result).digest("hex"), stepCards: secondChat.messages.filter(message => message.kind === "delegated-step" && message.step.id === proposed.step.id).length, exactPeerResult: completed.step.result };
    fs.writeFileSync(path.join(evidenceRoot, "delegated-room.json"), JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ ok: true, report: path.join(evidenceRoot, "delegated-room.json"), status: goal.status, step: completed.step.stage }));
  } finally {
    await app?.close().catch(() => {});
    const statePath=path.join(profile,"workspace.json");
    if(fs.existsSync(statePath)){
      const isolated=JSON.parse(fs.readFileSync(statePath,"utf8"));isolated.tailnetPairings=[];
      fs.writeFileSync(statePath,JSON.stringify(isolated));
    }
    model.server.closeAllConnections();
    await new Promise(resolve => model.server.close(resolve));
  }
}

main().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
