"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { openStore } = require("../src/store.cjs");
const { createChat, normalizeEndpoint } = require("../src/chat.cjs");

test("local endpoints preserve loopback and reject forwarding hosts", () => {
  assert.equal(
    normalizeEndpoint("http://localhost:1234"),
    "http://localhost:1234/v1",
  );
  for (const url of [
    "https://example.com",
    "http://localhost@external.example",
    "file:///C:/",
    "http://localhost:1234/other",
  ])
    assert.throws(() => normalizeEndpoint(url));
});

test("conversation history survives restart and is sent on the next turn", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-chat-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let body;
  const fetchImpl = async (_url, opts) => {
    body = JSON.parse(opts.body);
    assert.equal(opts.redirect, "error");
    return Response.json({
      choices: [{ message: { content: "A local reply" } }],
    });
  };
  const engine = {
    connect: async () => ({
      endpoint: "http://127.0.0.1:12800/v1",
      model: "fixture",
    }),
  };
  let chat = createChat({ ...openStore(dir), engine, fetchImpl });
  const { id } = await chat("new");
  await chat("send", { id, text: "Remember the project name." });
  chat = createChat({ ...openStore(dir), engine, fetchImpl });
  await chat("send", { id, text: "Which project?" });
  assert.deepEqual(
    body.messages.slice(1).map((m) => m.content),
    ["Remember the project name.", "A local reply", "Which project?"],
  );
  assert.equal((await chat("list"))[0].id, id);
  assert.equal((await chat("get", { id })).messages.length, 4);
});

test("direct local chat stores the generated view with its answer and keeps a reply when formatting fails", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-chat-view-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const engine = { connect: async () => ({ endpoint: "http://127.0.0.1:12800/v1", model: "fixture" }) };
  let formatCalls = 0;
  const surface = { kind: "checklist", title: "Room readiness", source: "Assistant response", items: ["Open the room", "Check the members"] };
  const raw = "Open the room and check the members.";
  const fetchImpl = async (url, options) => {
    assert.equal(url, "http://127.0.0.1:12800/v1/chat/completions");
    const body = JSON.parse(options.body);
    if (body.response_format && ++formatCalls > 1) throw Error("Formatter offline");
    return Response.json({ choices: [{ message: { content: body.response_format ? JSON.stringify(surface) : raw } }] });
  };
  const chat = createChat({ ...openStore(dir), engine, fetchImpl });
  const { id } = await chat("new");
  await chat("send", { id, text: "Make a checklist for room readiness." });
  const first = openStore(dir).getState().conversations[0].messages.at(-1);
  assert.equal(first.content, raw);
  assert.ok(first.created);
  assert.equal(first.generatedSurface.title, surface.title);
  assert.deepEqual(first.generatedSurface.items, surface.items);
  const second = await chat("send", { id, text: "Make a checklist for another room." });
  assert.equal(second.messages.at(-1).content, raw);
  assert.equal(second.messages.at(-1).generatedSurface, undefined);
  assert.equal(formatCalls, 2);
});

test("failed sends preserve history and the store rolls back unsuccessful transactions", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-chat-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openStore(dir);
  const chat = createChat({
    ...store,
    engine: {
      connect: async () => {
        throw Error("unavailable");
      },
    },
  });
  const { id } = await chat("new");
  await assert.rejects(chat("send", { id, text: "Retry me" }), /unavailable/);
  assert.equal((await chat("get", { id })).messages.length, 0);
  assert.throws(() =>
    store.updateState((s) => {
      s.conversations = [];
      throw Error("abort");
    }),
  );
  assert.equal(openStore(dir).getState().conversations.length, 1);
});
