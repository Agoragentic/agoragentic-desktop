"use strict";
const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto");
const {openStore,readWorkspaceFile,readWorkspaceSnapshot,atomic}=require("./store.cjs");
const {historyArchive,importHistory}=require("./workspace-backups.cjs");
const {carryDeploymentWarning}=require("./family-deployment-storage.cjs");
const {carryRevokeWarnings}=require("./family-revoke-storage.cjs");
const POINTER="recovered-profile.json", NAME=/^recovered-[a-f0-9-]{36}$/;
// Only a complete, locally created child profile may be selected. Never follow archive paths.
function resolveProfile(root){
 let current=path.resolve(root);const seen=new Set();
 for(let depth=0;depth<8;depth++){
  if(seen.has(current))throw Error("Workspace recovery pointer is cyclic.");seen.add(current);
  const file=path.join(current,POINTER);if(!fs.existsSync(file))return current;
  if(!fs.lstatSync(file).isFile()||fs.lstatSync(file).isSymbolicLink())throw Error("Invalid workspace recovery pointer.");
  const pointer=JSON.parse(fs.readFileSync(file,"utf8"));
  if(pointer.version!==1||!NAME.test(pointer.directory))throw Error("Invalid workspace recovery profile.");
  const next=path.join(current,pointer.directory);
  if(!fs.lstatSync(next).isDirectory()||fs.lstatSync(next).isSymbolicLink()||path.dirname(fs.realpathSync(next))!==fs.realpathSync(current))throw Error("Recovery profile must remain inside its original workspace.");
  if(!fs.existsSync(path.join(next,"workspace.sqlite")))throw Error("Recovery profile is incomplete; original files are preserved.");
  current=next;
 }throw Error("Too many workspace recovery profiles. Original files are preserved.");
}
function recoverHistory(root,snapshotFile){
 root=path.resolve(root);if(fs.existsSync(path.join(root,POINTER)))throw Error("This workspace already selected a recovered profile. Restart Desktop first.");
 // SQLite integrity, schema and committed revision are verified before creating or switching anything.
 const archive=historyArchive({created:new Date().toISOString(),workspace:readWorkspaceFile(snapshotFile,{verifyIntegrity:true})});
 const name="recovered-"+crypto.randomUUID(),directory=path.join(root,name);fs.mkdirSync(directory,{mode:0o700});
 let store;
 try{
  store=openStore(directory);const result=importHistory(store,archive);store.close();store=null;
  const state=readWorkspaceSnapshot(directory);if(state.conversations.length!==result.restored)throw Error("Recovered history verification failed.");
  carryDeploymentWarning(root,directory);
  carryRevokeWarnings(root,directory);
  atomic(path.join(root,POINTER),JSON.stringify({version:1,directory:name,created:new Date().toISOString()}));
  return {directory,...result};
 }finally{store?.close();}
 // An interrupted attempt may leave an unselected child; it never changes the original or selects partial work.
}
async function openRecoverableStore(directory,{dialog,restart,open=openStore}={}){
 try{return open(directory,{persistent:true});}catch(error){
  const answer=await dialog.showMessageBox({type:"error",title:"Recover workspace history",message:"This workspace could not be opened.",detail:"Your original files will be preserved. You can choose a verified rolling snapshot and recover its chats and receipts into a fresh profile. Accounts, wallets, approvals, schedules and jobs will not be copied or run.\n\n"+String(error.message).slice(0,600),buttons:["Quit","Recover history…"],defaultId:0,cancelId:0});
  if(answer.response!==1)throw error;
  const selected=await dialog.showOpenDialog({title:"Choose a workspace snapshot",defaultPath:path.join(directory,"backups"),properties:["openFile"],filters:[{name:"Desktop workspace snapshot",extensions:["sqlite"]}]});
  if(selected.canceled||!selected.filePaths?.[0])throw error;
  const recovered=recoverHistory(directory,selected.filePaths[0]);
  // Chromium has already initialized; a new process must select the fresh profile before ready.
  await restart(recovered);return null;
 }
}
module.exports={resolveProfile,recoverHistory,openRecoverableStore};
