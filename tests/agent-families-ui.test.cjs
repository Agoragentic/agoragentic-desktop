"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const { chromium } = require("playwright-core");
const { createAgentFamilies } = require("../src/agent-families.cjs");
const { createFamilyRevokeStorage } = require("../src/family-revoke-storage.cjs");

const root = "11111111-1111-4111-8111-111111111111";
const child = "22222222-2222-4222-8222-222222222222";

test("preload exposes only a bounded family RPC and never the owner token", async () => {
  const token = require("node:crypto").randomBytes(32).toString("hex");
  let ipcCalls = 0;
  const transport = createAgentFamilies({ token, fetchImpl: async (url, init) => {
    assert.equal(url, "http://127.0.0.1:47831/v1/families");
    assert.equal(init.headers.Authorization, "Bearer " + token);
    return { ok: true, text: async () => JSON.stringify({ families: [] }) };
  } });
  const renderer = {};
  const electron = {
    contextBridge: { exposeInMainWorld(name, value) { renderer[name] = value; } },
    ipcRenderer: { async invoke(channel, action, payload) {
      assert.equal(channel, "desk:agentFamilies");
      ipcCalls++;
      try { return { ok: true, value: await transport.rpc(action, payload) }; }
      catch (error) { return { ok: false, error: error.message }; }
    } },
  };
  require("node:vm").runInNewContext(fs.readFileSync(require.resolve("../src/preload.cjs"), "utf8"), {
    require(name) { assert.equal(name, "electron"); return electron; },
    process: { platform: "win32", env: {} },
  });
  assert.deepEqual(Object.keys(renderer), ["workspace"]);
  const { workspace } = renderer;
  assert.equal(workspace.token, undefined);
  assert.equal(workspace.process, undefined);
  assert.equal(workspace.ipcRenderer, undefined);
  assert.equal(JSON.stringify(workspace).includes(token), false);
  assert.deepEqual(await workspace.agentFamilies("list", { token: "ignored" }), { families: [] });
  await assert.rejects(workspace.agentFamilies("token"), /^Error: Unknown agent family action\.$/);
  assert.equal(ipcCalls, 2);
});

test("rendered Agent families navigation uses the synthetic bridge and loopback server", async (t) => {
  const calls = [];
  const server = http.createServer((req, res) => {
    calls.push({ method: req.method, path: req.url });
    let body = "";
    req.on("data", chunk => { body += chunk; });
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/v1/families") return res.end(JSON.stringify({ families: [{ rootId: root, goal: "UI goal", state: "running" }] }));
      if (req.url === `/v1/families/${root}`) return res.end(JSON.stringify({ rootId: root, ownerId: "owner", agents: [{ id: child, parent: null, depth: 0, state: "running", goal: "Root", verification: "verified", used: 1, remaining: 2, tools: ["read"], scopes: ["workspace"], permissions: { filesystem: "workspace" } }], receipts: [] }));
      if (req.url === `/v1/families/${root}/actions`) return res.end(JSON.stringify({ ok: true, action: JSON.parse(body).action, reason: "Owner policy allowed pause." }));
      res.statusCode = 404; res.end(JSON.stringify({ error: "missing" }));
    });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const api = createAgentFamilies({ origin: `http://127.0.0.1:${server.address().port}`, token: "u".repeat(32) });
  const source = fs.readFileSync(require.resolve("../ui/agent-families.js"), "utf8");
  const chrome = [chromium.executablePath(), "/usr/bin/google-chrome", "/usr/bin/chromium",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(fs.existsSync);
  assert.ok(chrome, "Chrome or Edge is required for the rendered UI test");
  const browser = await chromium.launch({ headless: true, executablePath: chrome });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent("<main id='root'></main>");
  await page.exposeFunction("familyRpc", (action, input) => api.rpc(action, input));
  await page.evaluate(async code => {
    const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
    window.mountAgentFamilies = (await import(url)).mountAgentFamilies;
    URL.revokeObjectURL(url);
  }, source);
  await page.evaluate(async () => { const app = { agentFamilies: (action, input) => action === "familyRevokeState" ? [] : window.familyRpc(action, input) }; window.familyCleanup = await window.mountAgentFamilies(document.querySelector("#root"), app); });
  await page.getByRole("button", { name: "Inspect" }).click();
  await page.getByText("Root", { exact: true }).waitFor();
  assert.equal(await page.getByRole("status").getAttribute("aria-live"), "polite");
  assert.equal(await page.getByText("Effective permissions").count(), 1);
  await page.getByRole("button", { name: "Pause" }).click();
  await page.getByText("Owner policy allowed pause.", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Pause" }).isEnabled(), true, "supported controls re-enable after refresh");
  assert.ok(calls.some(call => call.method === "POST" && call.path === `/v1/families/${root}/actions`));
  const beforeNavigation = calls.length;
  await page.evaluate(() => { document.querySelector("#root").replaceChildren(); });
  await new Promise(resolve => setTimeout(resolve, 5200));
  assert.equal(calls.length, beforeNavigation, "refresh polling stops after navigation cleanup");
  // Keep B selected when an outstanding command for family A eventually returns.
  await page.evaluate(async () => {
    window.familyCleanup();
    const app = { async agentFamilies(op, input) {
      if (op === "familyRevokeState") return [];
      if (op === "list") return { families: [{rootId: "A"}, {rootId: "B"}] };
      if (op === "control") return new Promise(resolve => { window.finishA = resolve; });
      return { rootId: input.rootId, agents: [{ id: input.rootId, state: "active" }] };
    } };
    window.familyCleanup = await window.mountAgentFamilies(document.querySelector("#root"), app);
  });
  const inspect = page.getByRole("button", { name: "Inspect" });
  await inspect.nth(0).click();
  await page.getByRole("button", { name: "Pause" }).click();
  await page.waitForFunction(() => typeof window.finishA === "function");
  await inspect.nth(1).click();
  await page.getByRole("heading", {name: "Family B"}).waitFor();
  await page.evaluate(() => window.finishA({ reason: "A paused" }));
  await page.waitForFunction(() => !document.querySelector("[data-family-control]").disabled);
  assert.equal(await page.locator("h2").innerText(), "Family B");
  assert.doesNotMatch(await page.getByRole("status").innerText(), /A paused/);

  // The old response must be checked against A, even while B is on screen.
  page.on("dialog", dialog => dialog.accept());
  await page.evaluate(() => {
    window.familyCleanup();
    window.mode = "active";
    window.commands = 0;
    const app = { async agentFamilies(op, input) {
      if (op === "familyRevokeState") return [];
      if (op === "list") return { families: [{ rootId: "A" }, { rootId: "B" }] };
      if (op === "control") {
        window.commands++;
        return new Promise(resolve => { window.resolveRevoke = resolve; });
      }
      if (op === "supervisorStatus") return { active: true };
      const member = { state: window.mode === "active" ? "active" : "revoked", remaining: 0, deploymentState: "stopped", workerId: null };
      const agents = [{ ...member, id: input.rootId }];
      if (input.rootId === "A" && window.mode !== "missing") agents.push({ ...member, id: "C", parent: "A", workerId: window.mode === "worker" ? "working" : null });
      if (window.mode === "new" || window.mode === "complete") agents.push({ ...member, id: "D", parent: "C", state: window.mode === "new" ? "active" : "revoked" });
      if (window.mode === "moved") { agents[1].parent = null; agents[0].state = "active"; }
      return { rootId: input.rootId, ownerId: window.mode === "owner" ? "unrelated" : "owner", agents };
    } };
    return window.mountAgentFamilies(document.querySelector("#root"), app).then(stop => { window.familyCleanup = stop; });
  });
  await inspect.first().click();
  await page.getByRole("button", { name: "Revoke" }).first().click();
  await page.waitForFunction(() => !!window.resolveRevoke);
  await inspect.nth(1).click();
  await page.getByRole("heading", {name: "Family B"}).waitFor();
  await page.evaluate(() => window.resolveRevoke({ rootId: "A", ownerId: "owner", agents: [
    { id: "A", state: "revoked", remaining: 0, deploymentState: "stopped", workerId: null }
  ] }));
  const warning = page.getByText("Revoke outcome unresolved", { exact: true });
  await warning.waitFor();
  await page.getByRole("heading", {name: "Family B"}).waitFor();
  for (const mode of ["missing", "worker", "owner", "new", "moved", "complete"]) {
    await page.evaluate(value => { window.mode = value; }, mode);
    await page.getByRole("button", { name: "Read-only reconcile" }).click();
    if (mode === "complete") await warning.waitFor({ state: "hidden" });
    else {
      await page.getByRole("status").filter({ hasText: "Revocation remains unresolved" }).waitFor();
      assert.equal(await warning.count(), 1);
      if (mode === "moved") assert.equal(await page.getByRole("button", { name: "Revoke" }).first().isDisabled(), true);
    }
  }
  assert.equal(await page.evaluate(() => window.commands), 1);
  await page.evaluate(() => window.familyCleanup());
});

test("keeps an interrupted revoke unresolved until a read-only exact-branch check confirms it", async (t) => {
  const source = fs.readFileSync(require.resolve("../ui/agent-families.js"), "utf8");
  const chrome = [chromium.executablePath(), "/usr/bin/google-chrome", "/usr/bin/chromium",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(fs.existsSync);
  assert.ok(chrome, "Chrome or Edge is required for the rendered UI test");
  const browser = await chromium.launch({ headless: true, executablePath: chrome });
  const page = await browser.newPage();
  let phase = "active";
  let controlCalls = 0;
  const familyState = { agentFamilyUnresolved: [] };
  const familyStorage = createFamilyRevokeStorage({ store: { getState: selector => structuredClone(selector(familyState)), updateState(mutator) { mutator(familyState); } } });
  page.on("dialog", dialog => dialog.accept());
  try {
    await page.setContent("<main id='root'></main>");
    await page.evaluate(async code => { const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" })); window.mountAgentFamilies = (await import(url)).mountAgentFamilies; URL.revokeObjectURL(url); }, source);
    await page.exposeFunction("familyRpc", async (action, input) => {
      if (action === "familyRevokeState") return familyStorage.snapshot();
      if (action === "supervisorStatus") return { mode: "external", state: "running", active: true };
      if (action === "list") return { supervisor: { authority: "sqlite", accepting: true }, families: [{ rootId: root, goal: "A", state: phase }] };
      if (action === "snapshot") return { rootId: root, ownerId: "owner", agents: [{ id: root, state: phase, depth: 0, goal: "A", deploymentState: phase === "revoked" ? "stopped" : "running", workerId: null, remaining: phase === "revoked" ? 0 : 2 }], receipts: [] };
      if (action === "control") { controlCalls++; if (input.familyIntent) familyStorage.remember(input.familyIntent); throw Error("Family revoke outcome is unresolved. Do not retry."); }
      throw Error("unexpected");
    });
    await page.evaluate(async () => { const app = { agentFamilies: (op, input) => window.familyRpc(op, input) }; window.familyCleanup = await window.mountAgentFamilies(document.querySelector("#root"), app); });
    await page.getByRole("button", { name: "Inspect" }).click();
    await page.getByRole("button", { name: "Revoke" }).click();
    await page.getByText("Revoke outcome unresolved", { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Revoke" }).isDisabled(), true);
    await page.getByRole("button", { name: "Read-only reconcile" }).click();
    await page.getByText(/Revocation remains unresolved/, { exact: false }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Revoke" }).isEnabled(), true, "a fresh read enables an explicitly confirmed emergency revoke");
    await page.getByRole("button", { name: "Revoke" }).click();
    await page.getByText(/Revocation remains unresolved/, { exact: false }).waitFor();
    assert.equal(controlCalls, 2, "the explicitly confirmed retry makes one new revoke request");
    await page.evaluate(async () => {
      window.familyCleanup();
      document.body.innerHTML = "<main id='root'></main>";
      const app = { agentFamilies: (op, input) => window.familyRpc(op, input) };
      window.familyCleanup = await window.mountAgentFamilies(document.querySelector("#root"), app);
    });
    await page.getByText("Revoke outcome unresolved", { exact: true }).waitFor();
    phase = "revoked";
    await page.getByRole("button", { name: "Read-only reconcile" }).click();
    await page.getByText(/Revocation confirmed for the exact branch/, { exact: false }).waitFor();
    assert.equal(await page.getByText("Revoke outcome unresolved", { exact: true }).count(), 0);
  } finally { await page.evaluate(() => window.familyCleanup?.()); await browser.close(); }
});

test("renders multi-family service controls and the governed deployment form", async () => {
  const source = fs.readFileSync(require.resolve("../ui/agent-families.js"), "utf8");
  const chrome = [chromium.executablePath(), "/usr/bin/google-chrome", "/usr/bin/chromium",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(fs.existsSync);
  assert.ok(chrome, "Chrome or Edge is required for the rendered UI test");
  const browser = await chromium.launch({ headless: true, executablePath: chrome });
  const page = await browser.newPage();
  try {
    await page.setContent("<main id='root'></main>");
    await page.evaluate(async code => { const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" })); window.mountAgentFamilies = (await import(url)).mountAgentFamilies; URL.revokeObjectURL(url); }, source);
    const deployments = [], controls = [];
    let pendingDeployment = null, reconciliations = 0;
    const requestRef = "sha256:" + "f".repeat(64);
    const writerEpoch = "33333333-3333-4333-8333-333333333333";
    await page.exposeFunction("familyRpc", async (action, input) => {
      if (action === "familyRevokeState") return [];
      if (action === "supervisorStatus") return { mode: "external", state: "running", active: true, runtimeConfigured: false, pendingDeployment };
      if (action === "reviewDeployment") return { cancelled: true };
      if (action === "reconcileDeployment") {
        assert.deepEqual(input, { attempt: writerEpoch, requestRef, rootId: root, ownerId: "owner" });
        reconciliations++;
        pendingDeployment = null;
        return { cleared: true };
      }
      if (action === "list") return { supervisor: { writerEpoch, authority: "postgresql", transport: "mtls", workerPool: "0123456789abcdef0123456789abcdef", workerPlacement: "attached", activeWorkers: 1, maxWorkers: 2, unavailable: 0, families: 2, accepting: true, observedAt: "2026-12-21T18:00:00.000Z" }, families: [{ rootId: root, goal: "A", state: "active" }, { rootId: child, goal: "B", state: "paused" }] };
      if (action === "snapshot") return { writerEpoch, requestRef, rootId: root, ownerId: "owner", workerPlacement: "attached", authority: "postgresql", transport: "mtls", workerPool: "0123456789abcdef0123456789abcdef", observedAt: "2026-12-21T18:00:00.000Z", revision: 9, agents: [{ id: root, state: "active", depth: 0, goal: "A", tools: ["read"], scopes: ["source"], permissions: { tools: ["read"] } }], receipts: [] };
      if (action === "control") { controls.push(input); return { reason: "Recorded pause" }; }
      if (action === "deploy") {
        deployments.push(input.mandate);
        if (deployments.length === 4) {
          pendingDeployment = { attempt: writerEpoch, requestRef, mode: "external", workerPool: "0123456789abcdef0123456789abcdef", writerEpoch };
          return { error: "Unconfirmed family deployment. Request " + requestRef };
        }
        return { cancelled: true };
      }
      throw Error("unexpected");
    });
    await page.evaluate(async () => {
      const app = { async agentFamilies(op, input) {
        const reply = await window.familyRpc(op, input);
        if (reply?.error) throw Error(reply.error);
        return reply;
      } };
      window.familyCleanup = await window.mountAgentFamilies(document.querySelector("#root"), app);
    });
    await page.getByText("Writer epoch · " + writerEpoch, { exact: true }).waitFor();
    await page.getByRole("button", { name: "Inspect" }).first().click();
    await page.getByRole("button", { name: "Pause" }).click();
    await page.getByText("Recorded pause", { exact: true }).waitFor();
    assert.deepEqual(controls, [{ rootId: root, target: root, action: "pause", expectedRevision: 9, expectedWriter: writerEpoch }]);
    await page.getByRole("button", { name: "Deploy family" }).click();
    await page.getByRole("heading", { name: "Deploy a governed family" }).waitFor();
    await page.getByRole("textbox", { name: "Goal", exact: true }).fill("sum these sources");
    await page.getByRole("textbox", { name: "Sources", exact: true }).fill("12\n30");
    assert.equal(await page.getByLabel("Require approval for child spawns").isChecked(), true);
    assert.equal(await page.getByLabel("Allow spawn/manage delegation").isChecked(), false);
    await new Promise(resolve => setTimeout(resolve, 5200));
    assert.equal(await page.getByRole("heading", { name: "Deploy a governed family" }).count(), 1, "polling must not replace an edited deployment form");
    const submit = page.getByRole("button", { name: "Preview and deploy" });
    await submit.click();
    await page.getByText(/explicit remote-worker data consent/).waitFor();
    assert.equal(deployments.length, 0);
    await page.getByLabel(/sharing its submitted source data/).check();
    await submit.click();
    await page.getByText("Deployment canceled.").waitFor();
    assert.equal(deployments.length, 1);
    assert.deepEqual(deployments[0].tools, ["read", "finish"]);
    assert.equal(deployments[0].model, "extract");
    assert.equal(deployments[0].workerPlacement, "attached");
    assert.equal(deployments[0].workerDataConsent, true);
    await submit.click();
    await page.waitForFunction(() => !document.querySelector("form button").disabled);
    assert.equal(deployments[1].requestId, deployments[0].requestId);
    await page.getByLabel("Allow spawn/manage delegation").check();
    await submit.click();
    await page.waitForFunction(() => !document.querySelector("form button").disabled);
    assert.ok(deployments[2].tools.includes("spawn"));
    assert.notEqual(deployments[0].requestId, deployments[2].requestId);

    // A missing deployment acknowledgement must leave the owner able to inspect and stop it.
    await submit.click();
    await page.getByText("Deployment unconfirmed", { exact: true }).waitFor();
    assert.equal(await submit.count(), 0);
    const create = page.getByRole("button", { name: "Deploy family", exact: true });
    assert.equal(await create.isDisabled(), true);
    await page.evaluate(() => window.familyCleanup());
    await page.reload();
    await page.setViewportSize({ width: 375, height: 740 });
    await page.setContent("<main id='root'></main>");
    await page.evaluate(async code => {
      const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
      const { mountAgentFamilies } = await import(url);
      URL.revokeObjectURL(url);
      window.familyCleanup = await mountAgentFamilies(document.querySelector("#root"), { agentFamilies: window.familyRpc });
    }, source);
    await page.getByText("Deployment unconfirmed", { exact: true }).waitFor();
    assert.equal(await create.isDisabled(), true);
    assert.equal(await page.getByRole("button", { name: "I checked the owner receipts" }).isDisabled(), true);
    await page.getByRole("button", { name: "Review a missing receipt…" }).click();
    await page.getByText("Review cancelled. Deployment remains blocked.").waitFor();
    assert.equal(await create.isDisabled(), true);
    await page.getByRole("button", { name: "Inspect" }).first().click();
    await page.getByText("Request reference · " + requestRef, { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Revoke" }).isEnabled(), true);
    assert.equal(await create.isDisabled(), true);
    assert.equal(deployments.length, 4);
    assert.equal(controls.length, 1);
    await page.getByRole("button", { name: "I checked the owner receipts" }).click();
    await page.getByText("Deployment receipt matched. No new deployment was sent.").waitFor();
    assert.equal(await create.isEnabled(), true);
    assert.equal(reconciliations, 1);
    assert.equal(deployments.length, 4);
  } finally { await page.evaluate(() => window.familyCleanup?.()); await browser.close(); }
});
