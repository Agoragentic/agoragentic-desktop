"use strict";
const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto"),zlib=require("node:zlib"),{promisify}=require("node:util");
const {validate,atomic}=require("./store.cjs");
const scrypt=promisify(crypto.scrypt),gzip=promisify(zlib.gzip),gunzip=promisify(zlib.gunzip);
const MAX=256*1024*1024, MAGIC=Buffer.from("AGBACKUP1\n");
function password(value){if(typeof value!=="string"||value.length<12||value.length>1024)throw Error("Use a backup passphrase of 12 to 1024 characters.");return value;}
function historyArchive(archive){
 validate(archive.workspace);
 if(typeof archive.created!=="string"||!Number.isFinite(Date.parse(archive.created))||archive.workspace.conversations.some(c=>(c.messages||[]).some(m=>!m||typeof m!=="object"||Array.isArray(m))||(c.actionReceipts!==undefined&&!Array.isArray(c.actionReceipts))))throw Error("The backup contains unsupported history records. No data was changed.");
 return archive;
}
function importHistory(store,archive,now=Date.now){
 historyArchive(archive);const ids=[];
 store.updateState(state=>{
  for(const original of archive.workspace.conversations){
   const id=crypto.randomUUID();ids.push(id);
   const messages=(original.messages||[]).map(message=>({role:message.role==="user"?"user":"assistant",kind:"restored-history",privateWork:true,content:typeof message.content==="string"&&message.content?message.content:"Restored record\n"+JSON.stringify(message,null,2),created:typeof message.created==="string"?message.created:archive.created,restoredRecord:message}));
   if(original.actionReceipts?.length)messages.push({role:"assistant",kind:"restored-history",privateWork:true,content:"Restored receipts (historical; no action will be replayed)\n"+JSON.stringify(original.actionReceipts,null,2),restoredRecord:{actionReceipts:original.actionReceipts}});
   state.conversations.push({id,title:"Restored · "+(typeof original.title==="string"?original.title:"Conversation").slice(0,140),messages,created:new Date(now()).toISOString(),updated:new Date(now()).toISOString(),restoredFrom:{created:archive.created,conversationId:original.id}});
  }
 });return {restored:ids.length,conversationIds:ids};
}
async function seal(state,passphrase){
 validate(state);const raw=Buffer.from(JSON.stringify({format:1,created:new Date().toISOString(),workspace:state}));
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
  const result=JSON.parse(plain.toString("utf8"));if(result.format!==1)throw Error("format");validate(result.workspace);return result;
 }catch{throw Error("Backup could not be verified. Check the passphrase and file; no workspace data was changed.");}finally{key?.fill(0);plain?.fill(0);}
}
function createWorkspaceBackups({store,directory,now=Date.now}){
 const folder=path.join(directory,"backups");let pending=null,busy=null,dirty=true,lastError=null,lastBackup=null;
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
  status:()=>({lastBackup,lastError,scope:"Workspace database only. Models, attachments and browser profiles are separate."}),
  async exportTo(file,passphrase){
   if(path.extname(file).toLowerCase()!==".agbackup")throw Error("Use an .agbackup file so workspace database files cannot be overwritten.");
   if(fs.existsSync(file)&&!fs.lstatSync(file).isFile())throw Error("Choose a regular backup file.");
   if(fs.existsSync(file)&&fs.lstatSync(file).isSymbolicLink())throw Error("Choose a backup file, not a link.");
   const bytes=await seal(store.getState(),passphrase);atomic(file,bytes);return {saved:true,path:file};
  },
  async preview(file,passphrase){
   pending=null;if(fs.statSync(file).size>MAX)throw Error("Backup file exceeds the supported size.");
   const archive=await unseal(fs.readFileSync(file),passphrase),token=crypto.randomUUID();
   historyArchive(archive);
   pending={archive,token,expires:now()+10*60*1000};
   return {token,created:archive.created,conversations:archive.workspace.conversations.length,messages:archive.workspace.conversations.reduce((n,c)=>n+(c.messages?.length||0),0),
    explanation:"Restores chat history and receipts as read-only records. Existing work stays intact. Connections, wallets, approvals, schedules and running jobs are not activated. Reconnect accounts on a different computer. Models and attached files are not in this backup."};
  },
  restore(token){
   if(!pending||pending.token!==token||now()>pending.expires)throw Error("Preview the backup again before restoring it.");
   const result=importHistory(store,pending.archive,now);pending=null;return result;
  },
  close(){unsubscribe?.();pending=null;},
 };
}
module.exports={createWorkspaceBackups,seal,unseal,historyArchive,importHistory};
