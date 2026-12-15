"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const { openStore } = require("../src/store.cjs");
const { saveModelSettings } = require("../src/model-settings.cjs");
const { serverModelChoices, resolveServerModelChoice } = require("../src/local-server-models.cjs");
const endpoint = "http://127.0.0.1:10100/inference/v1";

test("a saved Magnitude choice survives switching to the starter and a database restart", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-magnitude-models-"));
  let store = openStore(dir);
  t.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  store.updateState(s => { s.settings.modelIdleMinutes = 60; s.settings.uiScale = 1.2; });
  saveModelSettings(store, { provider: "server", endpoint, model: "exact/model-id" });
  saveModelSettings(store, { provider: "starter", model: "" });
  store.close(); store = openStore(dir);
  const state = store.getState();
  assert.equal(state.settings.provider, "starter");
  assert.equal(state.settings.modelIdleMinutes, 60);
  assert.equal(state.settings.uiScale, 1.2);
  assert.deepEqual(serverModelChoices(state), [{ endpoint, model: "exact/model-id", label: "Magnitude" }]);
  for (const runtime of ["prime", "pi", "desktop"]) assert.deepEqual(
    resolveServerModelChoice(state, { endpoint: endpoint + "/", model: "exact/model-id" }, runtime),
    { provider: "server", endpoint, model: "exact/model-id" });
  assert.throws(() => resolveServerModelChoice(state, { endpoint, model: "display-name" }, "prime"), /Connect and test/);
});

test("existing server settings migrate into choices without networking or secrets", () => {
  const state = { settings: { provider: "server", endpoint: endpoint + "/", model: "m", token: "example-must-not-leak" }, localServerModels: [
    { endpoint: "http://user:secret@127.0.0.1:10100/inference/v1", model: "bad" },
    { endpoint, model: "m", secret: "example-must-not-leak" },
  ] };
  assert.deepEqual(serverModelChoices(state), [{ endpoint, model: "m", label: "Magnitude" }]);
  assert.throws(() => resolveServerModelChoice(state, { endpoint: "https://example.com/v1", model: "m" }, "desktop"), /loopback/);
});

test("chat and per-agent pickers preserve Magnitude endpoint and save the selected server model", async () => {
  const element = tag => ({ tag, children: [], attrs: {}, value: "", isConnected: true,
    append(...nodes) { this.children.push(...nodes); }, replaceChildren(...nodes) { this.children = nodes; },
    setAttribute(k, v) { this.attrs[k] = v; }, addEventListener() {}, showModal() {}, close() {}, remove() {} });
  const flatten = n => [n, ...n.children.flatMap(flatten)];
  const previousDocument = global.document, previousOption = global.Option;
  const body = element("body");
  global.document = { body, createElement: element };
  global.Option = function(textContent, value) { Object.assign(this, element("option"), { textContent, value }); };
  try {
    const { openModelPicker, chatModelLabel } = await import("data:text/javascript;base64," + fs.readFileSync(path.join(__dirname, "../ui/model-picker.js")).toString("base64"));
    assert.equal(chatModelLabel({ provider: "server", endpoint, model: "exact/model-id" }), "exact/model-id · Magnitude");
    assert.doesNotThrow(() => chatModelLabel({ provider: "server", model: "legacy" }));
    for (const perAgent of [false, true]) {
      body.children = [];
      let saved;
      const current = { provider: "server", endpoint, model: "exact/model-id" };
      const data = { current, servers: serverModelChoices({ settings: current }), local: [{ id: "starter", kind: "starter", label: "Starter" }], subscriptions: [], hosted: [] };
      const app = { async settings(action, p) { if (action === "chatModels") return data; saved = p; return p; }, async personalAgents(action, p) { assert.equal(action, "setModel"); saved = p.choice; return p; } };
      await openModelPicker(app, perAgent ? { agent: { id: "agent", name: "Scout", model: current } } : {});
      const nodes = flatten(body), select = nodes.find(n => n.attrs["aria-label"] === "Runtime");
      assert.equal(select.value, "server:" + endpoint);
      assert.ok(nodes.some(n => /Saved connection/.test(n.textContent || "")));
      const save = nodes.find(n => n.textContent === "Save");
      assert.equal(save.disabled, false);
      await save.onclick();
      assert.deepEqual(saved, { kind: "server", endpoint, model: "exact/model-id" });
    }
  } finally { global.document = previousDocument; global.Option = previousOption; }
});
