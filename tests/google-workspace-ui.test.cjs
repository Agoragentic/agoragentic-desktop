"use strict";
const { test } = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const { createGoogleWorkspaceMcp } = require("../src/google-workspace-mcp.cjs");
const { createGoogleWorkspaceViewer } = require("../src/google-workspace-viewer.cjs");
const flatten = x => [x, ...x.children.flatMap(flatten)];
const words = x => [x.textContent || "", ...x.children.map(words)].join(" ");
function node(tag) {
  return { tag, children: [], events: {}, attributes: {}, value: "", textContent: "",
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; this.textContent = ""; },
    get childElementCount() { return this.children.length; },
    setAttribute(key, value) { this.attributes[key] = value; },
    addEventListener(key, fn) { this.events[key] = fn; },
    querySelectorAll(selector) { return flatten(this).filter(x => selector.split(/,\s*/).includes(x.tag)); },
  };
}
const tick = () => new Promise(resolve => setImmediate(resolve));
const click = (host, title) => flatten(host).find(x => x.tag === "button" && x.textContent === title).events.click();
async function setup(t, app) {
  const old = global.document;
  global.document = { createElement: node };
  const { mountGoogleWorkspace } = await import("data:text/javascript;base64," + fs.readFileSync(path.join(__dirname, "../ui/google-workspace.js")).toString("base64"));
  const host = node("main"), view = mountGoogleWorkspace(host, app);
  t.after(() => { view.dispose(); global.document = old; });
  return { host, view };
}

test("actual viewer and transport accept UI Allow once, Deny and Cancel without automatic approval", async t => {
  for (const choice of ["Allow once", "Don't allow", "Cancel request"]) {
    await t.test(choice, async t => {
    const sent = [], ctl = new AbortController();
    let listener;
    const transport = createGoogleWorkspaceMcp({ clientVersion: "0.19.14",
      acquireGrant: async () => ({ accountKey: "fixture", generation: 1, signal: ctl.signal, accessToken: "synthetic", scopes: ["https://www.googleapis.com/auth/gmail.readonly"] }),
      isGrantCurrent: () => !ctl.signal.aborted,
      fetchImpl: async (_url, init) => {
        const rpc = JSON.parse(init.body); sent.push(rpc);
        const result = sent.length === 1 ? { resultType: "input_required", requestState: "opaque", inputRequests: {
          approval_choice: { method: "elicitation/create", params: { mode: "form", message: "Read the selected mail?", requestedSchema: { properties: { approval_choice: { title: "Read Gmail", enum: ["ALLOW_ONCE", "DENY_ONCE"], enumNames: ["Allow once", "Don't allow"] } } } } },
        } } : choice === "Allow once" ? { resultType: "complete", structuredContent: { threads: [{ id: "one", messages: [{ subject: "PRIVATE_CANARY" }] }] } } : { resultType: "complete", isError: true };
        return Response.json({ jsonrpc: "2.0", id: rpc.id, result });
      },
    });
    const service = createGoogleWorkspaceViewer({ transport, acquireGrant: async () => ({ signal: ctl.signal }), onClosed: event => listener?.(event) });
    const { host, view } = await setup(t, { googleWorkspace: service.rpc, onGoogleWorkspaceClosed(fn) { listener = fn; return () => { listener = null; }; } });
    await view.start();
    const form = flatten(host).find(x => x.tag === "form");
    form.children[0].value = "in:inbox";
    form.events.submit({ preventDefault() {} });
    await tick();
    assert.equal(sent.length, 1);
    assert.ok(flatten(host).filter(x => x.tag === "input").every(x => x.disabled));
    click(host, choice); await tick();
    assert.equal(sent.length, 2);
    const decision = sent[1].params.inputResponses.approval_choice;
    assert.equal(decision.action, choice === "Cancel request" ? "cancel" : "accept");
    if (choice !== "Cancel request") assert.equal(decision.content.approval_choice, choice === "Allow once" ? "ALLOW_ONCE" : "DENY_ONCE");
    if (choice === "Allow once") {
      assert.match(words(host), /PRIVATE_CANARY/);
      assert.equal(flatten(host).filter(x => x.tag === "button" && x.textContent === "Open thread").length, 1);
    }
    ctl.abort();
    assert.doesNotMatch(words(host), /PRIVATE_CANARY/);
    view.dispose(); service.close();
    });
  }
});

test("UI closes a session that arrives after disposal and fences duplicate starts", async t => {
  let finish;
  const calls = [];
  const { host, view } = await setup(t, { googleWorkspace: async (action, input) => {
    calls.push([action, input]);
    if (action === "start") return new Promise(resolve => { finish = resolve; });
    return true;
  } });
  const starting = view.start();
  await view.start();
  assert.equal(calls.length, 1);
  assert.equal(flatten(host).find(x => x.tag === "button" && x.textContent.startsWith("Start")).disabled, true);
  view.dispose();
  finish({ id: "late", expiresAt: Date.now() + 60_000 }); await starting; await tick();
  assert.deepEqual(calls[1], ["close", { id: "late" }]);
  assert.equal(host.children.length, 0);
});

test("UI blocks concurrent requests and discards an answer after closing", async t => {
  let finish;
  const calls = [];
  const { host, view } = await setup(t, { googleWorkspace: async (action, input) => {
    calls.push([action, input]);
    if (action === "start") return { id: "view", expiresAt: Date.now() + 60_000 };
    if (action === "call") return new Promise(resolve => { finish = resolve; });
    return true;
  } });
  await view.start();
  const form = flatten(host).find(x => x.tag === "form"); form.children[0].value = "in:inbox";
  form.events.submit({ preventDefault() {} });
  form.events.submit({ preventDefault() {} });
  assert.equal(calls.filter(x => x[0] === "call").length, 1);
  assert.ok(flatten(host).filter(x => x.tag === "input").every(x => x.disabled));
  await view.close();
  finish({ kind: "complete", data: { threads: [{ messages: [{ subject: "LATE_CANARY" }] }] } }); await tick();
  assert.equal(host.children.length, 0);
  assert.doesNotMatch(words(host), /LATE_CANARY/);
  assert.ok(calls.some(x => x[0] === "close"));
});

test("a failed provider request does not render a success or empty-results card", async t => {
  const { host, view } = await setup(t, { googleWorkspace: async action => {
    if (action === "start") return { id: "view", expiresAt: Date.now() + 60000 };
    if (action === "call") throw Error("Google Workspace is unavailable.");
    return true;
  } });
  await view.start();
  const form = flatten(host).find(x => x.tag === "form"); form.children[0].value = "subject:probe";
  form.events.submit({ preventDefault() {} }); await tick();
  assert.match(words(host), /Google Workspace is unavailable/);
  assert.doesNotMatch(words(host), /request completed|Results loaded|No matching results/);
  assert.equal(flatten(host).filter(x => x.className === "panel google-workspace-results").length, 0);
});

test("Drive scope expansion is disclosed and requires a separate explicit checkbox and click", async t => {
  const calls = [], connects = [];
  const { host, view } = await setup(t, {
    googleWorkspace: async (action, input) => { calls.push([action, input]);
      if (action === "start") return { id: "view", expiresAt: Date.now() + 60000, driveReadAccess: false }; return true; },
    accounts: async (...args) => { connects.push(args); return { status: "pending" }; },
  });
  await view.start();
  assert.equal(connects.length, 0);
  assert.match(words(host), /see and download your Drive files/);
  assert.match(words(host), /does not download file contents or enable agent learning/);
  const consent = flatten(host).find(x => x.type === "checkbox");
  const button = flatten(host).find(x => x.textContent === "Enable Drive search in Google");
  assert.equal(button.disabled, true);
  button.events.click(); await tick(); assert.equal(connects.length, 0);
  consent.checked = true; consent.events.change(); assert.equal(button.disabled, false);
  button.events.click(); button.events.click(); await tick();
  assert.deepEqual(connects, [["connect", { provider: "google", driveReadAccess: true }]]);
  assert.ok(calls.some(([action,input]) => action === "close" && input.id === "view"));
  assert.match(words(host), /Finish the optional Drive consent/);
  assert.doesNotMatch(words(host), /Results loaded/);
});
