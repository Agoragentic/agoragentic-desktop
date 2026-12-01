"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { execFileSync } = require("node:child_process");
const { once } = require("node:events");
const { EventEmitter } = require("node:events");
const { randomUUID } = require("node:crypto");
const io = require("../src/repo-code-edit.cjs");
const { openStore } = require("../src/store.cjs");
const { createRoomCodeEdits } = require("../src/room-code-edit.cjs");
const tempRoot = () => fs.realpathSync.native(os.tmpdir());

function fixture(t, options = {}) {
  const root = fs.mkdtempSync(path.join(tempRoot(), "desk-room-edit-"));
  t.after(() => fs.rmSync(root, { recursive:true, force:true }));
  const repo = path.join(root,"repo"), profile = path.join(root,"profile");
  fs.mkdirSync(repo);
  const write = (file, body) => fs.writeFileSync(path.join(repo,file), body);
  // Its own package.json, so a package.json in a parent folder (such as Temp) can't change how answer.js loads.
  write("package.json", JSON.stringify({ name: "fixture", private: true, type: "commonjs" }) + "\n");
  write("answer.js", "module.exports = 1;\n");
  write("answer.test.cjs", "const assert = require('node:assert/strict'); assert.equal(require('./answer.js'), 3);\n");
  execFileSync("git", ["init","--quiet",repo], {windowsHide:true});
  execFileSync("git", ["-C",repo,"add","--","package.json","answer.js","answer.test.cjs"], {windowsHide:true});
  const store = openStore(profile), events = new EventEmitter();
  store.updateState(s => {
    s.workspace = {projects:[{id:"p",name:"A",path:repo}],agents:[{id:"agent",name:"Vera",goal:"Small code changes"}]};
    s.roomLibrary = {rooms:[{id:"r",memberAgentIds:["agent"]}]};
    s.conversations = [{id:"c",roomId:"r",messages:[]},{id:"else",messages:[]}];
  });
  const factory = (s = store) => createRoomCodeEdits({...s, io:options.io || io, now:options.now || Date.now,
    notify:() => events.emit("change"), runner:options.runner || (async () => ({model:"fixture",runtime:"Prime Agent",
      complete:async messages => {
        assert.equal(JSON.parse(messages[1].content).agent,"Vera");
        return JSON.stringify({find:"1",replace:"2"});
      }}))});
  const engine = factory(), get = () => store.getState().conversations[0].messages.at(-1)?.codeEdit;
  const wait = async pred => {
    while (!pred(get())) await once(events,"change",{signal:AbortSignal.timeout(7000)});
    return get();
  };
  const start = () => engine.rpc("start", {conversationId:"c",projectId:"p",agentId:"agent",source:"answer.js",
    test:"answer.test.cjs",objective:"Change the answer",requestId:randomUUID()});
  const action = (task, op, fields = {}) => engine.rpc(op,{conversationId:"c",id:task.id,revision:task.revision,...fields});
  return { root, repo, profile, write, store, factory, engine, wait, start, action, get };
}

test("the selected subscription drafts a diff only after explicit source sharing", async t => {
  const selected = {provider:"subscription", runtime:"claude", model:"sonnet"};
  const calls = [];
  const f = fixture(t, {runner:async (_signal, model) => {
    calls.push(model);
    return {runtime:model?.runtime || "local", model:model?.model || "starter",
      complete:async () => JSON.stringify({find:"1",replace:"2"})};
  }});
  f.store.updateState(s => { s.workspace.agents[0].model = selected; });
  const p = {conversationId:"c",projectId:"p",agentId:"agent",source:"answer.js",
    test:"answer.test.cjs",objective:"Change the answer",requestId:randomUUID()};
  await assert.rejects(f.engine.rpc("start",{...p,subscriptionRuntime:"codex"}),/runtime changed/);
  await f.engine.rpc("start",p);
  await f.wait(x=>x?.status==="awaiting-approval");
  assert.equal(calls[0],null);
  await f.engine.rpc("start",{...p,requestId:randomUUID(),subscriptionRuntime:"claude"});
  const draft = await f.wait(x=>x?.status==="awaiting-approval" && x.runtime==="claude");
  assert.deepEqual(calls[1],selected);
  assert.equal(draft.before,fs.readFileSync(path.join(f.repo,"answer.js"),"utf8"));
});

test("room edit requires current room member, explicit current revision, and exact source and test", async t => {
  const f = fixture(t);
  await assert.rejects(f.engine.rpc("files",{conversationId:"else",projectId:"p"}),/room/i);
  await f.start();
  const original = await f.wait(row => row?.status === "awaiting-approval");
  assert.ok(original.digest);
  assert.match(original.diff,/\+module.exports = 2/);
  assert.equal(fs.readFileSync(path.join(f.repo,"answer.js"),"utf8"), original.before);
  await f.action(original,"edit",{body:"module.exports = 3;\n"});
  const edited = f.get(); assert.notEqual(edited.digest, original.digest);
  await assert.rejects(f.action(original,"approve",{digest:edited.digest}),/revision/);
  await assert.rejects(f.action(original,"approve",{digest:original.digest}),/revision/);
  await assert.rejects(f.action(edited,"approve",{digest:original.digest}),/diff/);
  await f.action(edited,"approve",{digest:edited.digest});
  const done = await f.wait(row => row?.receipt);
  assert.equal(done.status,"passed");
  assert.equal(done.receipt.tests.exitCode,0);
  assert.equal(done.receipt.approvalDigest,edited.digest);
  assert.equal(done.receipt.observedSha256,edited.afterSha256);
  const reopened = openStore(f.profile);
  f.factory(reopened);
  assert.deepEqual(reopened.getState().conversations[0].messages[0].codeEdit.receipt,done.receipt);
  await assert.rejects(f.action(done,"approve",{digest:edited.digest}),/unavailable/);
});
test("changed source, changed test, expired approval and removed member cannot apply a diff", async t => {
  for (const variant of ["source","test","member","branch","expired"]) {
    let now = Date.now();
    const f = fixture(t,{now:()=>now});
    await f.start(); const row = await f.wait(t => t?.digest);
    if (variant === "source") f.write(row.source,"module.exports = 77;\n");
    if (variant === "test") f.write(row.test,"// new test\n");
    if (variant === "member") f.store.updateState(s => {s.roomLibrary.rooms[0].memberAgentIds=[];});
    if (variant === "branch") execFileSync("git", ["-C", f.repo, "symbolic-ref","HEAD","refs/heads/another-review"],{windowsHide:true});
    if (variant === "expired") now += 86400001;
    await assert.rejects(f.action(row,"approve",{digest:row.digest}), /changed|expired|no longer/);
    assert.equal(f.get().status,"stale");
    assert.notEqual(fs.readFileSync(path.join(f.repo, row.source),"utf8"),row.after);
  }
});
test("failing test is a durable failure; approved code stays on disk", async t => {
  const f = fixture(t);
  await f.start(); const row = await f.wait(t => t?.digest);
  await f.action(row,"approve",{digest:row.digest});
  const done = await f.wait(t => t?.receipt);
  assert.equal(done.status,"failed"); assert.equal(done.receipt.tests.status,"failed");
  assert.ok(done.receipt.tests.exitCode > 0); assert.equal(done.receipt.afterSha256,done.receipt.observedSha256);
  assert.match(done.receipt.tests.output,/assert|expected/i);
});
test("restart reconciliation reads the file without rerunning an uncertain edit or test", async t => {
  let calls = 0;
  const adapter = {...io,runSelectedTest:async () => {calls++; return new Promise(()=>{});}};
  const f = fixture(t,{io:adapter});
  await f.start(); const row = await f.wait(t => t?.digest);
  await f.action(row,"approve",{digest:row.digest}); assert.equal(f.get().status,"testing");
  f.engine.close();
  const reopened = openStore(f.profile), next=f.factory(reopened);
  const read=()=>reopened.getState().conversations[0].messages[0].codeEdit;
  const saved=fs.statSync(path.join(f.repo,row.source),{bigint:true});
  assert.equal(read().status,"uncertain");
  await next.rpc("reconcile",{conversationId:"c",id:row.id,revision:read().revision});
  assert.equal(read().receipt.observedSha256,row.afterSha256);
  assert.equal(read().receipt.tests.status,"unconfirmed");
  assert.equal(calls,1); assert.equal(fs.statSync(path.join(f.repo,row.source),{bigint:true}).mtimeNs,saved.mtimeNs);
});
