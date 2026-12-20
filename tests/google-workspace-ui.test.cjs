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
    const service = createGoogleWorkspaceViewer({ transport, acquireGrant: async () => ({ signal: ctl.signal, scopes: ["https://www.googleapis.com/auth/gmail.readonly"] }), onClosed: event => listener?.(event) });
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
    if (action === "start") return { id: "view", googleServices: ["gmail"], expiresAt: Date.now() + 60_000 };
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
    if (action === "start") return { id: "view", googleServices: ["gmail"], expiresAt: Date.now() + 60000 };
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

test("Drive shows the title-prefix corpus, incomplete page and safe metadata without offering scope expansion", async t => {
  const calls = [], accountActions = [], controller = new AbortController();
  const grant = { accountKey: "fixture", generation: 1, signal: controller.signal,
    accessToken: "synthetic-token", scopes: ["https://www.googleapis.com/auth/drive.metadata.readonly"] };
  const acquireGrant = async () => grant;
  const transport = createGoogleWorkspaceMcp({ clientVersion: "0.19.16", acquireGrant, isGrantCurrent: () => true,
    fetchImpl: async (value, request) => {
      const url = new URL(value);
      calls.push({ url, method: request.method });
      if (!url.searchParams.has("pageToken"))
        return Response.json({ files: [], incompleteSearch: true, nextPageToken: "synthetic-provider-cursor" });
      return Response.json({ files: [{
        name: "Roadmap", webViewLink: "https://drive.google.com/open?id=fixture", contentSnippet: "PRIVATE_CONTENT",
      }] });
    },
  });
  const viewer = createGoogleWorkspaceViewer({ transport, acquireGrant });
  const { host, view } = await setup(t, { googleWorkspace: viewer.rpc, accounts: (...args) => accountActions.push(args) });
  await view.start();
  assert.match(words(host), /Drive matches the start of file titles in My Drive and files shared with you outside shared drives/);
  assert.doesNotMatch(words(host), /Enable Drive search in Google|broader Drive read/);
  const form = flatten(host).find(x => x.tag === "form" && x.children[0].attributes["aria-label"] === "Search Drive query");
  assert.equal(form.children[0].placeholder, "Start of Drive file title");
  form.children[0].value = "Road";
  form.events.submit({ preventDefault() {} }); await tick();
  assert.match(words(host), /incomplete Drive search.*No matching Drive files on this page/);
  assert.doesNotMatch(words(host), /No matching results in this view|synthetic-provider-cursor/);
  click(host, "Load next page"); await tick();
  assert.match(words(host), /Roadmap.*Link: https:\/\/drive.google.com\/open\?id=fixture/);
  assert.doesNotMatch(words(host), /PRIVATE_CONTENT/);
  assert.deepEqual(calls.map(({ url, method }) => [method, url.searchParams.get("q"), url.searchParams.get("pageToken")]), [
    ["GET", "trashed = false and name contains 'Road'", null],
    ["GET", "trashed = false and name contains 'Road'", "synthetic-provider-cursor"],
  ]);
  assert.deepEqual(accountActions, []);
  await view.close();
  assert.doesNotMatch(words(host), /Roadmap/);
});

test("only authorized controls appear and Calendar opens with an editable local hour, without reading", async t => {
  let listener;
  const calls = [], started = { id: "viewer", expiresAt: Date.now() + 60000, googleServices: ["googlecalendar"] };
  const { host, view } = await setup(t, {
    googleWorkspace: async action => { calls.push(action); return started; },
    onGoogleWorkspaceClosed: fn => { listener = fn; },
  });
  await view.start();
  assert.deepEqual(calls, ["start"]);
  assert.match(words(host), /List Calendar/);
  assert.doesNotMatch(words(host), /Search Gmail|Search Drive|Drive matches/);
  const fields = flatten(host).filter(x => x.type === "datetime-local");
  assert.equal(fields.length, 2);
  assert.ok(Date.parse(fields[1].value) > Date.parse(fields[0].value));
  assert.ok(Math.abs(Date.parse(fields[0].value) - Date.now()) < 61000);
  listener({ id: started.id });
  started.googleServices = ["gmail"];
  await view.start();
  const search = () => flatten(host).find(x => x.type === "search");
  search().value = "private query";
  search().events.input();
  listener({ id: started.id });
  await view.start();
  assert.equal(search().value, "");
  assert.doesNotMatch(words(host), /List Calendar|Search Drive/);
  listener({ id: started.id });
  started.googleServices = [];
  await view.start();
  assert.match(words(host), /Connect a Google service/);
  assert.equal(flatten(host).some(x => x.tag === "form"), false);
});

test("a host close that races the start reply clears the lock without displaying the revoked view", async t => {
  const pending = Promise.withResolvers(), released = [];
  let listener;
  const { host, view } = await setup(t, {
    onGoogleWorkspaceClosed(fn) { listener = fn; },
    googleWorkspace: async (action, input) => {
      if (action === "start") return pending.promise;
      if (action === "close") released.push(input.id);
    },
  });
  const start = view.start();
  listener({ id: "revoked" });
  pending.resolve({ id: "revoked", googleServices: ["gmail"], expiresAt: Date.now() + 60_000 });
  await start;
  assert.equal(flatten(host).some(x => x.type === "search"), false);
  assert.deepEqual(released, ["revoked"]);
});

test("Freefall remains blocked until the viewer removes results and paints the replacement", async t => {
  const frames = [], old = global.requestAnimationFrame, closed = [];
  global.requestAnimationFrame = fn => frames.push(fn);
  t.after(() => { global.requestAnimationFrame = old; });
  let close;
  const { host, view } = await setup(t, {
    onGoogleWorkspaceClosed(fn) { close = fn; },
    googleWorkspace: async (action, input) => {
      if (action === "start") return { id: "session", expiresAt: Date.now() + 60000, googleServices: ["gmail"] };
      if (action === "close") closed.push(input.id);
    },
  });
  await view.start();
  const search = flatten(host).find(x => x.type === "search");
  search.value = "private"; search.events.input();
  close({ id: "session" });
  assert.equal(flatten(host).some(x => x.type === "search"), false);
  assert.deepEqual(closed, []);
  frames.shift()();
  assert.deepEqual(closed, []);
  frames.shift()();
  assert.deepEqual(closed, ["session"]);
});
