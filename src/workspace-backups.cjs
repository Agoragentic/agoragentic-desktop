"use strict";
const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto"),zlib=require("node:zlib"),{promisify}=require("node:util");
const {validate,atomic}=require("./store.cjs");
const {sanitizeWorkspaceForBackup}=require("./backup-privacy.cjs");
const {version:appVersion}=require("../package.json");
const scrypt=promisify(crypto.scrypt),gzip=promisify(zlib.gzip),gunzip=promisify(zlib.gunzip);
const MAX=256*1024*1024, MAGIC=Buffer.from("AGBACKUP1\n");
const RECEIPT_LIMIT=32, PREVIEW_LIFETIME_MS=10*60*1000;
function password(value){if(typeof value!=="string"||value.length<12||value.length>1024)throw Error("Use a backup passphrase of 12 to 1024 characters.");return value;}
function historyArchive(archive){
 validate(archive.workspace);
 if(typeof archive.created!=="string"||!Number.isFinite(Date.parse(archive.created))||archive.workspace.conversations.some(c=>(c.messages||[]).some(m=>!m||typeof m!=="object"||Array.isArray(m))||(c.actionReceipts!==undefined&&!Array.isArray(c.actionReceipts))))throw Error("The backup contains unsupported history records. No data was changed.");
 return archive;
}
function appendHistory(state,archive,now){
 const ids=[];
  for(const original of archive.workspace.conversations){
   const id=crypto.randomUUID();ids.push(id);
   const messages=(original.messages||[]).map(message=>({role:message.role==="user"?"user":"assistant",kind:"restored-history",privateWork:true,content:typeof message.content==="string"&&message.content?message.content:"Restored record\n"+JSON.stringify(message,null,2),created:typeof message.created==="string"?message.created:archive.created,restoredRecord:message}));
   if(original.actionReceipts?.length)messages.push({role:"assistant",kind:"restored-history",privateWork:true,content:"Restored receipts (historical; no action will be replayed)\n"+JSON.stringify(original.actionReceipts,null,2),restoredRecord:{actionReceipts:original.actionReceipts}});
   state.conversations.push({id,title:"Restored · "+(typeof original.title==="string"?original.title:"Conversation").slice(0,140),messages,created:new Date(now()).toISOString(),updated:new Date(now()).toISOString(),restoredFrom:{created:archive.created,conversationId:original.id}});
  }
 return {restored:ids.length,conversationIds:ids};
}
function importHistory(store,archive,now=Date.now){
 historyArchive(archive);
 return store.updateState(state=>appendHistory(state,archive,now));
}
function sourceProfileLabel(state){
 const id=state.desktopProfile?.id;
 return id ? crypto.createHash("sha256").update("agoragentic-backup-source-v1\0").update(id).digest("hex").slice(0,16) : null;
}
function archiveProvenance(archive,bytes){
 const label=archive.provenance?.sourceProfile;
 return {
  format:archive.format,
  appVersion:archive.provenance?.appVersion??null,
  sourceProfile:label ? "Workspace "+label : null,
  sha256:crypto.createHash("sha256").update(bytes).digest("hex"),
 };
}
function validateProvenance(archive){
 const metadata=archive.provenance;
 if(metadata===undefined)return; // Archives from older versions have no provenance fields.
 if(!metadata||typeof metadata.appVersion!=="string"||metadata.appVersion.length>80||
    !/^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(metadata.appVersion)||
    metadata.sourceProfile!==sourceProfileLabel(archive.workspace))throw Error("provenance");
}
function appendReceipt(state,receipt){
 const previous=Array.isArray(state.backupProvenanceReceipts)?state.backupProvenanceReceipts:[];
 state.backupProvenanceReceipts=[receipt,...previous.slice(0,RECEIPT_LIMIT-1)];
}
async function seal(state,passphrase){
 validate(state);
 const provenance={appVersion,sourceProfile:sourceProfileLabel(state)};
 const raw=Buffer.from(JSON.stringify({format:1,created:new Date().toISOString(),provenance,workspace:sanitizeWorkspaceForBackup(state)}));
 if(raw.length>MAX)throw Error("Workspace exceeds the 256 MB portable backup limit.");
 const salt=crypto.randomBytes(16),iv=crypto.randomBytes(12),key=await scrypt(password(passphrase),salt,32),cipher=crypto.createCipheriv("aes-256-gcm",key,iv);
 try{cipher.setAAD(MAGIC);const compressed=await gzip(raw);const body=Buffer.concat([cipher.update(compressed),cipher.final()]);return Buffer.concat([MAGIC,salt,iv,cipher.getAuthTag(),body]);}finally{key.fill(0);raw.fill(0);}
}
async function unseal(bytes,passphrase){
 if(bytes.length>MAX||bytes.length<MAGIC.length+45||!bytes.subarray(0,MAGIC.length).equals(MAGIC))throw Error("Not a supported encrypted Desktop backup.");
 let key,plain;try{
  const offset=MAGIC.length;key=await scrypt(password(passphrase),bytes.subarray(offset,offset+16),32);
  const decipher=crypto.createDecipheriv("aes-256-gcm",key,bytes.subarray(offset+16,offset+28));decipher.setAAD(MAGIC);decipher.setAuthTag(bytes.subarray(offset+28,offset+44));
  const compressed=Buffer.concat([decipher.update(bytes.subarray(offset+44)),decipher.final()]);plain=await gunzip(compressed,{maxOutputLength:MAX});
  const result=JSON.parse(plain.toString("utf8"));if(result.format!==1)throw Error("format");validate(result.workspace);validateProvenance(result);return result;
 }catch{throw Error("Backup could not be verified. Check the passphrase and file; no workspace data was changed.");}finally{key?.fill(0);plain?.fill(0);}
}
// The encrypted archive captures workspace state. Only inert history is imported.
function restoreScope(workspace,counts){
 const count=key=>Array.isArray(workspace[key])?workspace[key].length:0;
 return {
  included:{...counts},
  skipped:{
   chatSchedules:count("chatSchedules"),
   sourceScans:count("agentScans"),
   roomGoals:count("roomGoals"),
  },
  externalFiles:["attached files","models","browser profiles"],
  historyOnly:true,
  compatibility:"Use a current Desktop build. Older JSON-only versions cannot read newer SQLite workspaces.",
 };
}
function createWorkspaceBackups({store,directory,now=Date.now}){
 const folder=path.join(directory,"backups");let pending=null,busy=null,dirty=true,lastError=null,lastBackup=null;
 let previewRevision=0,closed=false;
 const unsubscribe=store.subscribe?.(()=>{dirty=true;});
 async function checkpoint(){
  if(busy)return busy;if(!dirty)return lastBackup;dirty=false;
  busy=(async()=>{const destination=path.join(folder,`workspace-${now()}-${crypto.randomUUID()}.sqlite`);
    try{fs.mkdirSync(folder,{recursive:true,mode:0o700});if(process.platform!=="win32")fs.chmodSync(folder,0o700);lastBackup=await store.backup(destination);lastError=null;
    const prior=fs.readdirSync(folder).filter(n=>/^workspace-\d+-[a-f0-9-]+\.sqlite$/.test(n)).sort((a,b)=>a===path.basename(destination)?-1:b===path.basename(destination)?1:Number(b.split("-")[1])-Number(a.split("-")[1]));
    for(const name of prior.slice(3))fs.unlinkSync(path.join(folder,name));return lastBackup;
   }catch(error){dirty=true;lastError=error.message;throw error;}
  })();try{return await busy;}finally{busy=null;}
 }
 return {
  checkpoint,
  status:()=>({lastBackup,lastError,scope:"Workspace database only. Models, attachments and browser profiles are separate.",
   receipts:store.readState(state=>Array.isArray(state.backupProvenanceReceipts)?state.backupProvenanceReceipts.slice(0,RECEIPT_LIMIT):[])}),
  async exportTo(file,passphrase){
   if(path.extname(file).toLowerCase()!==".agbackup")throw Error("Use an .agbackup file so workspace database files cannot be overwritten.");
   if(fs.existsSync(file)&&!fs.lstatSync(file).isFile())throw Error("Choose a regular backup file.");
   if(fs.existsSync(file)&&fs.lstatSync(file).isSymbolicLink())throw Error("Choose a backup file, not a link.");
   const bytes=await seal(store.getState(),passphrase);atomic(file,bytes);return {saved:true,path:file};
  },
  async preview(file,passphrase){
   if(closed)throw Error("The workspace backup manager is closed.");
   const revision=++previewRevision;
   pending=null;
   // Supersede the old preview before opening the chooser, even if the user cancels.
   if(typeof file==="function"){
    file=await file();
    if(revision!==previewRevision)throw Error("This backup preview was replaced. Preview the backup again.");
    if(!file)return null;
   }
   if(fs.statSync(file).size>MAX)throw Error("Backup file exceeds the supported size.");
   const bytes=fs.readFileSync(file),archive=await unseal(bytes,passphrase);
   if(revision!==previewRevision)throw Error("This backup preview was replaced. Preview the backup again.");
   historyArchive(archive);
   const at=now(),token=crypto.randomUUID(),provenance=archiveProvenance(archive,bytes);
   const counts={
    conversations:archive.workspace.conversations.length,
    messages:archive.workspace.conversations.reduce((n,c)=>n+(c.messages?.length||0),0),
    actionReceipts:archive.workspace.conversations.reduce((n,c)=>n+(c.actionReceipts?.length||0),0),
   };
   const scope=restoreScope(archive.workspace,counts);
   const previousRestoreAt=store.readState(state=>{
    const rows=state.backupProvenanceReceipts;
    if(!Array.isArray(rows))return null;
    return rows.find(row=>row?.outcome==="restored" && row.provenance?.sha256===provenance.sha256)?.at ?? null;
   });
   const receipt={id:crypto.randomUUID(),skipped:scope.skipped,outcome:"previewed",at:new Date(at).toISOString(),created:archive.created,provenance,...counts};
   store.updateState(state=>appendReceipt(state,receipt));
   pending={archive,token,expires:at+PREVIEW_LIFETIME_MS,receipt};
   return {token,created:archive.created,provenance,receipt,...counts,previousRestoreAt,restoreScope:scope,
    explanation:"Adds history as read-only records. Your settings, accounts, wallets and approvals stay as they are. No job starts. Models and attached files are not in this backup."};
  },
  restore(token){
   const at=now();
   if(pending&&at>=pending.expires)pending=null;
   if(!pending||pending.token!==token)throw Error("Preview the backup again before restoring it.");
   const {archive,receipt:preview}=pending;
   const receipt={...preview,id:crypto.randomUUID(),previewId:preview.id,outcome:"restored",at:new Date(at).toISOString()};
   const result=store.updateState(state=>{
    const imported=appendHistory(state,archive,()=>at);
    appendReceipt(state,receipt);
    return imported;
   });
   pending=null;
   return {...result,receipt};
  },
  close(){unsubscribe?.();closed=true;previewRevision++;pending=null;},
 };
}
// The same four Settings actions serve the app and disposable-profile tests.
function createBackupActions({workspaceBackups,dialog,getWindow}){
 const filters=[{name:"Encrypted Desktop backup",extensions:["agbackup"]}];
 return Object.freeze({
  backupStatus:()=>workspaceBackups.status(),
  async exportBackup(input){
   const chosen=await dialog.showSaveDialog(getWindow(),{title:"Save encrypted workspace backup",defaultPath:"Agoragentic-backup.agbackup",filters});
   return chosen.canceled?{saved:false}:workspaceBackups.exportTo(chosen.filePath,input?.passphrase);
  },
  previewBackup(input){
   return workspaceBackups.preview(async()=>{
    const chosen=await dialog.showOpenDialog(getWindow(),{title:"Preview encrypted workspace backup",properties:["openFile"],filters});
    return chosen.canceled?null:chosen.filePaths?.[0];
   },input?.passphrase);
  },
  restoreBackupHistory:input=>workspaceBackups.restore(input?.token),
 });
}
module.exports={createBackupActions,createWorkspaceBackups,seal,unseal,historyArchive,importHistory};
