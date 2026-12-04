"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {openStore,readWorkspaceSnapshot}=require("../src/store.cjs"),{resolveProfile,recoverHistory,openRecoverableStore}=require("../src/workspace-recovery.cjs");
async function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),"agrecover-"));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const store=openStore(root);store.updateState(s=>{s.conversations=[{id:"old",title:"Original",messages:[{role:"user",content:"Send my email"}],actionReceipts:[{status:"unknown"}]}];s.chatSchedules=[{enabled:true}];s.wallet={address:"synthetic"};s.settings.token="old-secret";});const snapshot=path.join(root,"snapshot.sqlite");await store.backup(snapshot);store.close();const db=path.join(root,"workspace.sqlite");fs.writeFileSync(db,"damaged database");return {root,snapshot,db};}
test("pre-start recovery preserves damaged files and selects only inert history in a fresh profile",async t=>{
 const {root,snapshot,db}=await fixture(t),before=fs.readFileSync(db);let chosen;
 const opened=await openRecoverableStore(root,{dialog:{showMessageBox:async()=>({response:1}),showOpenDialog:async()=>({filePaths:[snapshot]})},restart:r=>chosen=r.directory});
 assert.equal(opened,null);const store=openStore(resolveProfile(root));
 try{assert.ok(chosen.startsWith(root+path.sep));assert.equal(resolveProfile(root),chosen);assert.deepEqual(fs.readFileSync(db),before);
 const state=store.getState();assert.equal(state.wallet,undefined);assert.equal(state.chatSchedules,undefined);assert.equal(state.settings.token,undefined);
 assert.equal(state.conversations[0].messages[0].privateWork,true);assert.equal(state.conversations[0].messages[0].kind,"restored-history");assert.equal(state.conversations[0].messages[1].restoredRecord.actionReceipts[0].status,"unknown");
 assert.equal(readWorkspaceSnapshot(resolveProfile(root)).conversations.length,1);}finally{store.close();}
});
test("invalid snapshots or user cancellation never select a different profile",async t=>{
 const {root,db}=await fixture(t);assert.throws(()=>recoverHistory(root,db));assert.equal(resolveProfile(root),root);
 await assert.rejects(openRecoverableStore(root,{dialog:{showMessageBox:async()=>({response:0})},restart:()=>assert.fail("must not switch")}));assert.equal(resolveProfile(root),root);
});
test("recovery pointers cannot escape the original workspace or select incomplete work",t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),"agrecover-pointer-"));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.writeFileSync(path.join(root,"recovered-profile.json"),JSON.stringify({version:1,directory:"../other"}));assert.throws(()=>resolveProfile(root),/Invalid/);
 const name="recovered-"+require("node:crypto").randomUUID();fs.mkdirSync(path.join(root,name));fs.writeFileSync(path.join(root,"recovered-profile.json"),JSON.stringify({version:1,directory:name}));assert.throws(()=>resolveProfile(root),/incomplete/);
});
test("normal startup does not show a recovery prompt",t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),"agrecover-normal-"));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 return openRecoverableStore(root,{dialog:{showMessageBox:()=>assert.fail("not damaged")}}).then(store=>store.close());
});
