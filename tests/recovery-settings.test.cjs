"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {openStore}=require("../src/store.cjs");
const {createWorkspaceBackups,createBackupActions}=require("../src/workspace-backups.cjs");
const phrase="fictional recovery exercise";
function fixture(t){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),"history-ui-"));
  const file=path.join(directory,"history.agbackup"),store=openStore(directory);
  store.updateState(state=>{
    state.conversations=[{id:"sample",messages:[{role:"user",content:"Example",attachments:[{path:"absent.txt"}]}],actionReceipts:[{status:"unknown"}]}];
    state.roomGoals=[{id:"g"}];state.chatSchedules=[{id:"a"}];state.agentScans=[{id:"s1"},{id:"s2"}];
    state.settings.model="local-only";
  });
  const manager=createWorkspaceBackups({store,directory});
  t.after(()=>{manager.close();store.close();fs.rmSync(directory,{recursive:true,force:true})});
  return {store,manager,file};
}
async function render(t,settings){
  const prev=global.document;
  const element=tag=>({tag,children:[],value:"",append(...c){this.children.push(...c)},replaceChildren(...c){this.children=c},setAttribute(){}});
  global.document={createElement:element};
  t.after(()=>{global.document=prev});
  const {mountWorkspaceBackups}=await import("data:text/javascript;base64,"+fs.readFileSync(path.join(__dirname,"../ui/workspace-backups.js")).toString("base64"));
  const flatten=node=>typeof node==="string"?[]:[node,...node.children.flatMap(flatten)];
  const root=element("main");
  mountWorkspaceBackups(root,{app:{settings}});
  const all=()=>flatten(root),button=text=>all().find(n=>n.tag==="button"&&n.textContent===text);
  const pass=all().find(n=>n.tag==="input");
  const click=async(label,value=phrase)=>{pass.value=value;const target=button(label);assert.ok(target,label);await target.onclick();await new Promise(r=>setImmediate(r));};
  return {button,click,pass,words:()=>all().map(n=>n.textContent).filter(Boolean).join(" ")};
}
const preview="Preview a backup…",restore="Restore history as new conversations",save="Export encrypted backup…";
test("explain incompatible older versions before any file picker",async t=>{
  const ui=await render(t,async action=>{assert.equal(action,"backupStatus");return {}});
  assert.match(ui.words(),/Older JSON-only versions cannot read newer SQLite workspaces/);
});
test("preview cancellation is visible, resets the field and offers no restore",async t=>{
  const ui=await render(t,async a=>a==="backupStatus"?{}:null);
  await ui.click(preview);
  assert.match(ui.words(),/Preview cancelled/);
  assert.equal(ui.pass.value,"");assert.equal(ui.button(restore),undefined);
});
test("invalid passphrase length stays local and clears the field",async t=>{
  let picks=0;
  const ui=await render(t,async a=>{if(a!=="backupStatus")picks++;return null});
  for(const label of [save,preview])for(const bad of ["short","Z".repeat(1025)]){
    await ui.click(label,bad);assert.equal(ui.pass.value,"");assert.equal(picks,0);
  }
});
test("all actions are locked only while one operation is in flight",async t=>{
  let release;const picker=new Promise(r=>{release=r});
  const ui=await render(t,async a=>a==="backupStatus"?{}:picker);
  const result=ui.click(preview);
  assert.ok(ui.button(save).disabled);assert.ok(ui.pass.disabled);
  release(null);await result;assert.equal(ui.button(save).disabled,false);assert.equal(ui.pass.disabled,false);
});
test("the restored receipt retains exact skipped job counts through restart",async t=>{
  const {store,manager,file}=fixture(t);await manager.exportTo(file,phrase);
  const info=await manager.preview(file,phrase);
  const receipt=manager.restore(info.token).receipt;
  assert.deepEqual(receipt.skipped,{chatSchedules:1,sourceScans:2,roomGoals:1});
  assert.equal(receipt.actionReceipts,1);assert.equal(receipt.messages,1);
  assert.doesNotMatch(JSON.stringify(receipt),/absent\.txt|local-only|Example|fictional recovery/);
  const directory=path.dirname(file);manager.close();store.close();
  const reopened=openStore(directory);
  try{assert.deepEqual(reopened.getState().backupProvenanceReceipts[0],receipt)}
  finally{reopened.close()}
});
test("a completed history import is identified on the next preview of the same archive",async t=>{
  const {manager,file}=fixture(t);await manager.exportTo(file,phrase);
  const first=await manager.preview(file,phrase);
  const receipt=manager.restore(first.token).receipt;
  const second=await manager.preview(file,phrase);
  assert.equal(second.previousRestoreAt,receipt.at);
  await manager.exportTo(file,phrase);
  const third=await manager.preview(file,phrase);
  assert.equal(third.previousRestoreAt,null);
});
test("the backup picker cancels previous previews and ignores a late selection",async t=>{
  const {manager,file}=fixture(t);await manager.exportTo(file,phrase);
  let choose;
  const outstanding=new Promise(r=>{choose=r});
  const dialog={showOpenDialog:()=>outstanding,showSaveDialog:async()=>({canceled:true})};
  const actions=createBackupActions({workspaceBackups:manager,dialog,getWindow:()=>null});
  assert.deepEqual(Object.keys(actions).sort(),["backupStatus","exportBackup","previewBackup","restoreBackupHistory"]);
  const before=await manager.preview(file,phrase);
  const pending=actions.previewBackup({passphrase:phrase});
  assert.throws(()=>manager.restore(before.token),/Preview/);
  dialog.showOpenDialog=async()=>({canceled:true});
  assert.equal(await actions.previewBackup({passphrase:phrase}),null);
  choose({filePaths:[file]});
  await assert.rejects(pending,/replaced/);
  assert.deepEqual(await actions.exportBackup({passphrase:phrase}),{saved:false});
  assert.equal(manager.status().receipts.length,1);
});
test("a failed single-use restore clears the obsolete action and allows a fresh preview",async t=>{
  const {manager,file}=fixture(t);await manager.exportTo(file,phrase);
  const ui=await render(t,async a=>{
    if(a==="backupStatus")return manager.status();
    if(a==="previewBackup")return manager.preview(file,phrase);
    if(a==="restoreBackupHistory")throw Error("Preview the backup again before restoring it.");
    assert.fail(a);
  });
  await ui.click(preview);
  await ui.click(restore,"");
  assert.match(ui.words(),/Preview the backup again/);assert.equal(ui.button(restore),undefined);
  await ui.click(preview);assert.ok(ui.button(restore));
});
test("invalid local input removes the previous visible restore action",async t=>{
  const {manager,file}=fixture(t);await manager.exportTo(file,phrase);
  const ui=await render(t,async a=>a==="backupStatus"?manager.status():manager.preview(file,phrase));
  await ui.click(preview);assert.ok(ui.button(restore));
  await ui.click(preview,"short");assert.equal(ui.button(restore),undefined);
  assert.match(ui.words(),/12 to 1024/);
});
test("a prior restore of identical bytes warns before a deliberate second import",async t=>{
  const {manager,file,store}=fixture(t);await manager.exportTo(file,phrase);
  const info=await manager.preview(file,phrase); manager.restore(info.token);
  const ui=await render(t,async (a,input)=>{
    if(a==="backupStatus")return manager.status();
    if(a==="previewBackup")return manager.preview(file,input.passphrase);
    if(a==="restoreBackupHistory")return manager.restore(input.token);
    assert.fail(a);
  });
  await ui.click(preview);
  assert.match(ui.words(),/already restored here/);
  assert.equal(ui.button(restore),undefined);
  assert.equal(store.getState().conversations.length,2);
  await ui.click("Restore another copy as new conversations","");
  assert.equal(store.getState().conversations.length,3);
  assert.match(ui.words(),/Restored 1 conversation · 1 message · 1 historical action receipt\./);
  assert.equal(store.getState().chatSchedules.length,1);
});
