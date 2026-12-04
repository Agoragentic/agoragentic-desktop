"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {openStore,readWorkspaceFile,readWorkspaceSnapshot}=require("../src/store.cjs");
function fixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),"desktop-sql-"));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return {dir,store:openStore(dir)};}
test("transactions preserve nested edits, array operations and detached results across restart",t=>{
  const {dir,store}=fixture(t);
  store.updateState(s=>{s.conversations.push({id:"a",messages:[{content:"first"},{content:"second"}]});s.settings.uiScale=1.2;});
  const returned=store.updateState(s=>{const c=s.conversations[0];c.messages[0].content="edited";c.messages.splice(1,1,{content:"third"});c.messages.push({content:"fourth"});s.conversations=[...s.conversations];return c;});
  returned.messages[0].content="outside";
  const saved=openStore(dir).getState();
  assert.deepEqual(saved.conversations[0].messages.map(x=>x.content),["edited","third","fourth"]);
  assert.equal(saved.settings.uiScale,1.2);
  store.updateState(s=>{s.conversations[0].messages=s.conversations[0].messages.filter(m=>m.content!=="third");});
  assert.equal(openStore(dir).getState().conversations[0].messages.length,2);
});
test("failed transaction rolls back both memory and disk; no-op emits no update",t=>{
  const {dir,store}=fixture(t);let updates=0;store.subscribe(()=>updates++);
  store.updateState(s=>{s.settings.provider=s.settings.provider;});assert.equal(updates,0);
  assert.throws(()=>store.updateState(s=>{s.settings.provider="broken";throw Error("fail");}),/fail/);
  assert.equal(store.getState().settings.provider,"starter");assert.equal(openStore(dir).getState().settings.provider,"starter");
  assert.throws(()=>store.updateState(s=>{s.settings.self=s.settings;}),/circular/i);
  assert.equal(store.getState().settings.self,undefined);
});
test("legacy migration preserves original bytes and recent work is authoritative",t=>{
  const {dir,store}=fixture(t);store.close();fs.rmSync(path.join(dir,"workspace.sqlite"));
  const original=JSON.stringify({version:1,settings:{provider:"starter",uiScale:1.4},conversations:[{id:"legacy",messages:[{role:"user",content:"hello"}]}]});
  fs.writeFileSync(path.join(dir,"workspace.json"),original);
  const migrated=openStore(dir);migrated.updateState(s=>s.conversations[0].messages.push({role:"assistant",content:"preserved"}));
  assert.equal(fs.readFileSync(path.join(dir,"workspace.json"),"utf8"),original);
  assert.equal(fs.readFileSync(path.join(dir,migrated.getState().desktopProfile.backup),"utf8"),original);
  assert.equal(openStore(dir).getState().conversations[0].messages.length,2);
});
test("separate readers cannot overwrite a newer transaction with stale state",t=>{
  const {dir,store}=fixture(t),second=openStore(dir);
  store.updateState(s=>{s.settings.uiScale=1.4;});second.updateState(s=>{s.settings.modelIdleMinutes=15;});
  assert.deepEqual(openStore(dir).getState().settings,{provider:"starter",endpoint:"http://127.0.0.1:1234/v1",model:"",uiScale:1.4,modelIdleMinutes:15});
});
test("verified SQLite backup opens with the same committed receipts",async t=>{
  const {dir,store}=fixture(t);store.updateState(s=>{s.receipts=[{id:"x",state:"unknown"}];});
  const target=path.join(dir,"backup.sqlite");await store.backup(target);
  const restore=path.join(dir,"restored");fs.mkdirSync(restore);fs.copyFileSync(target,path.join(restore,"workspace.sqlite"));
  assert.deepEqual(openStore(restore).getState().receipts,[{id:"x",state:"unknown"}]);
});
test("a damaged committed database never resurrects legacy approvals",t=>{
  const {dir,store}=fixture(t);store.updateState(s=>{s.receipts=[{id:"x",state:"completed"}];});
  fs.writeFileSync(path.join(dir,"workspace.json"),JSON.stringify({version:1,settings:{provider:"starter"},conversations:[],receipts:[{id:"x",state:"waiting"}]}));
  const {DatabaseSync}=require("node:sqlite"),db=new DatabaseSync(path.join(dir,"workspace.sqlite"));db.exec("DELETE FROM meta");db.close();
  assert.throws(()=>openStore(dir),/commit marker/);
  assert.throws(()=>require("../src/store.cjs").readWorkspaceSnapshot(dir),/commit marker/);
});
test("descriptor edits roll back and captured drafts are revoked",t=>{
 const {dir,store}=fixture(t);let captured;
 assert.throws(()=>store.updateState(s=>{Object.getOwnPropertyDescriptor(s,"settings").value.model="broken";throw Error("rollback");}),/rollback/);
 assert.equal(store.getState().settings.model,"");
 store.updateState(s=>{captured=s.settings;captured.uiScale=1.2;});
 assert.throws(()=>{captured.uiScale=2;},/revoked/);
 assert.equal(store.getState().settings.uiScale,1.2);assert.equal(openStore(dir).getState().settings.uiScale,1.2);
});
test("backup revision describes the copied database despite another store committing",async t=>{
 const {dir,store}=fixture(t),second=openStore(dir);store.updateState(s=>s.a=1);second.updateState(s=>s.b=2);
 const result=await store.backup(path.join(dir,"new.sqlite"));assert.equal(result.revision,2);
});
test("legacy and newly added minimal conversations normalize messages immediately",t=>{
 const {dir,store}=fixture(t);store.updateState(s=>s.conversations.push({id:"new"}));assert.deepEqual(store.getState().conversations[0].messages,[]);
 assert.deepEqual(openStore(dir).getState().conversations[0].messages,[]);
 const legacy=path.join(dir,"legacy");fs.mkdirSync(legacy);fs.writeFileSync(path.join(legacy,"workspace.json"),JSON.stringify({version:1,settings:{provider:"starter"},conversations:[{id:"old"}]}));
 assert.deepEqual(openStore(legacy).getState().conversations[0].messages,[]);
});
test("room skill configuration works through durable transactions",async t=>{
 const {store,dir}=fixture(t);store.updateState(s=>{s.conversations=[{id:"room",messages:[]}];s.roomSkills=[{id:"skill",conversationId:"room",enabled:true,revision:1,sourceTrigger:{enabled:false}}];s.roomSkillRuns=[];});
 const skills=require("../src/room-skills.cjs").createRoomSkills({...store});
 await skills.rpc("disable",{id:"skill",conversationId:"room"});assert.equal(openStore(dir).getState().roomSkills[0].enabled,false);
});
test("sparse message deletion is rejected instead of resurrecting an old slot",t=>{const {store,dir}=fixture(t);store.updateState(s=>s.conversations.push({id:"a",messages:[{content:"preserve"}]}));assert.throws(()=>store.updateState(s=>{delete s.conversations[0].messages[0];}),/empty slots/);assert.equal(openStore(dir).getState().conversations[0].messages[0].content,"preserve");});

const posixModeTest = { skip: process.platform === "win32" && "Windows uses inherited ACLs instead of POSIX mode bits." };

test("new workspace, SQLite sidecars and rolling backup deny group and other access", posixModeTest, async t => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-private-"));
  const dir = path.join(parent, "profile");
  let store;
  t.after(() => { store?.close(); fs.rmSync(parent, { recursive: true, force: true }); });
  fs.chmodSync(parent, 0o755);
  store = openStore(dir, { persistent: true });
  store.updateState(state => { state.settings.model = "synthetic"; });
  const file = path.join(dir, "workspace.sqlite");
  const backup = path.join(parent, "rolling.sqlite");
  fs.writeFileSync(backup, "");
  fs.chmodSync(backup, 0o644);
  await store.backup(backup);
  assert.equal(fs.statSync(parent).mode & 0o777, 0o755);
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  for (const privateFile of [file, file + "-wal", file + "-shm", backup]) {
    assert.equal(fs.statSync(privateFile).mode & 0o777, 0o600, path.basename(privateFile));
  }
});

test("writable reopen tightens existing SQLite files and keeps safe owner permissions", posixModeTest, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-permissions-"));
  const first = openStore(dir, { persistent: true });
  t.after(() => { first.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  first.updateState(state => { state.settings.model = "synthetic"; });
  const file = path.join(dir, "workspace.sqlite");
  const wal = file + "-wal", shm = file + "-shm";
  fs.chmodSync(file, 0o640);
  fs.chmodSync(wal, 0o644);
  fs.chmodSync(shm, 0o700);
  assert.equal(readWorkspaceSnapshot(dir).settings.model, "synthetic");
  assert.equal(fs.statSync(file).mode & 0o777, 0o640);

  assert.equal(openStore(dir).getState().settings.model, "synthetic");
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(wal).mode & 0o777, 0o600);
  assert.equal(fs.statSync(shm).mode & 0o777, 0o700);
});

test("backup publication failure removes only the temporary snapshot", async t => {
  const { dir, store } = fixture(t);
  const target = path.join(dir, "existing-directory");
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(target, "keep"), "unchanged");
  await assert.rejects(store.backup(target));
  assert.equal(fs.readdirSync(dir).some(name => name.startsWith("existing-directory.")), false);
  assert.equal(fs.readFileSync(path.join(target, "keep"), "utf8"), "unchanged");
  assert.equal(store.updateState(state => { state.settings.model = "still writable"; return state.settings.model; }), "still writable");
});

test("read-only recovery reader verifies an explicit rolling SQLite snapshot", async t => {
  const { dir, store } = fixture(t);
  const target = path.join(dir, "selected.sqlite");
  const missing = path.join(dir, "missing.sqlite");
  store.updateState(state => { state.settings.model = "before backup"; });
  await store.backup(target);
  store.updateState(state => { state.settings.model = "latest"; });

  const bytes = fs.readFileSync(target);
  assert.equal(readWorkspaceFile(target, { verifyIntegrity: true }).settings.model, "before backup");
  assert.equal(readWorkspaceSnapshot(dir).settings.model, "latest");
  assert.deepEqual(fs.readFileSync(target), bytes);
  assert.throws(() => readWorkspaceFile(missing, { verifyIntegrity: true }));
  assert.equal(fs.existsSync(missing), false);
});
