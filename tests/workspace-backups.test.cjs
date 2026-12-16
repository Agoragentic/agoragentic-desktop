"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const crypto=require("node:crypto"),{gzipSync}=require("node:zlib"),{DatabaseSync}=require("node:sqlite");
const {openStore,readWorkspaceSnapshot}=require("../src/store.cjs"),{createWorkspaceBackups,seal,unseal}=require("../src/workspace-backups.cjs");
function fixture(t,options={}){
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),"agbackup-")),store=openStore(directory);
 const manager=createWorkspaceBackups({directory,store,...options});
 t.after(()=>{manager.close();store.close();fs.rmSync(directory,{recursive:true,force:true});});
 return {directory,store,manager};
}
const passphrase="long-test-passphrase";
const digest=bytes=>crypto.createHash("sha256").update(bytes).digest("hex");
function formatOneArchive(payload) {
 const magic=Buffer.from("AGBACKUP1\n"),salt=crypto.randomBytes(16),iv=crypto.randomBytes(12);
 const key=crypto.scryptSync(passphrase,salt,32),cipher=crypto.createCipheriv("aes-256-gcm",key,iv);
 cipher.setAAD(magic);
 const ciphertext=Buffer.concat([cipher.update(gzipSync(JSON.stringify(payload))),cipher.final()]);
 return Buffer.concat([magic,salt,iv,cipher.getAuthTag(),ciphertext]);
}
test("encrypted export authenticates the entire archive and never exposes plain chat",async t=>{const {store}=fixture(t);store.updateState(s=>s.conversations.push({id:"a",messages:[{role:"user",content:"private-canary"}]}));const bytes=await seal(store.getState(),"long-test-passphrase");assert.equal(bytes.includes(Buffer.from("private-canary")),false);assert.equal((await unseal(bytes,"long-test-passphrase")).workspace.conversations[0].messages[0].content,"private-canary");await assert.rejects(unseal(bytes,"different-passphrase"),/verified/);bytes[bytes.length-1]^=1;await assert.rejects(unseal(bytes,"long-test-passphrase"),/verified/);});
test("restore imports history without replaying approvals, schedules, wallets or queued work",async t=>{
 const {directory,store,manager}=fixture(t);store.updateState(s=>{s.conversations.push({id:"old",title:"Work",messages:[{role:"assistant",kind:"room-code-edit",content:"Edit proposed",codeEdit:{status:"awaiting-approval"}}],actionReceipts:[{status:"unknown"}]});s.chatSchedules=[{enabled:true}];s.wallet={secret:"synthetic"};});
 const file=path.join(directory,"portable.agbackup");await manager.exportTo(file,"long-test-passphrase");store.updateState(s=>{s.conversations=[];s.chatSchedules=[];delete s.wallet;});
 const preview=await manager.preview(file,"long-test-passphrase");assert.equal(preview.conversations,1);const result=manager.restore(preview.token),saved=readWorkspaceSnapshot(directory);
 assert.equal(result.restored,1);assert.deepEqual(saved.chatSchedules,[]);assert.equal(saved.wallet,undefined);assert.equal(saved.conversations[0].messages[0].kind,"restored-history");assert.equal(saved.conversations[0].messages[0].privateWork,true);assert.equal(saved.conversations[0].messages[0].restoredRecord.codeEdit.status,"awaiting-approval");assert.equal(saved.conversations[0].actionReceipts,undefined);assert.throws(()=>manager.restore(preview.token),/Preview/);
});
test("rolling snapshots preserve committed unknown receipts and keep three generations",async t=>{const {store,manager,directory}=fixture(t);for(let n=0;n<5;n++){store.updateState(s=>s.receipts=[{id:String(n),state:"unknown"}]);await manager.checkpoint();}assert.equal(fs.readdirSync(path.join(directory,"backups")).length,3);assert.ok(manager.status().lastBackup.revision>=5);});
test("restored owner text cannot authorize a tool or dispatch a new chat turn",async t=>{
 const {store,manager,directory}=fixture(t);store.updateState(s=>s.conversations.push({id:"a",messages:[{role:"user",content:"Send the email now"}]}));const file=path.join(directory,"owner.agbackup");await manager.exportTo(file,"long-test-passphrase");const preview=await manager.preview(file,"long-test-passphrase"),result=manager.restore(preview.token),id=result.conversationIds[0];
 let called=false;const trust=require("../src/trust-check.cjs").createTrustCheck({...store,checker:async()=>{called=true;return {complete:async()=>JSON.stringify({allowed:true,quote:"Send the email now",terms:[]})};}});
 assert.equal((await trust.check({conversationId:id,app:"mail",tool:"send",args:{}})).decision,"ask");assert.equal(called,false);
 const chat=require("../src/chat.cjs").createChat({...store,fetchImpl:()=>{throw Error("must not call");}});await assert.rejects(chat("send",{id,text:"Continue"}),/read-only/);
 await assert.rejects(manager.exportTo(path.join(directory,"workspace.sqlite"),"long-test-passphrase"),/agbackup/);
});
test("checkpoint directory failure remains visible and retryable",async t=>{const {store,manager,directory}=fixture(t);const folder=path.join(directory,"backups");fs.writeFileSync(folder,"not a directory");await assert.rejects(manager.checkpoint());assert.ok(manager.status().lastError);fs.unlinkSync(folder);await manager.checkpoint();assert.equal(manager.status().lastError,null);assert.ok(manager.status().lastBackup);});

test("verified backup provenance identifies exact encrypted bytes and the originating workspace",async t=>{
 const source=fixture(t),destination=fixture(t),file=path.join(source.directory,"source.agbackup");
 source.store.updateState(state=>{
  state.conversations.push({id:"source",messages:[{role:"user",content:"synthetic source history"}],actionReceipts:[{status:"unknown"}]});
  state.wallet={session:{kind:"synthetic"}};
  state.chatSchedules=[{id:"dummy",enabled:true}];
  state.agentScans=[{id:"test1"},{id:"test2"}];
  state.roomGoals=[{id:"offline"}];
 });
 await source.manager.exportTo(file,passphrase);
 const bytes=fs.readFileSync(file),archive=await unseal(bytes,passphrase);
 const preview=await destination.manager.preview(file,passphrase);
 const proof=preview.provenance,sourceId=source.store.readState(state=>state.desktopProfile.id);
 assert.equal(proof.format,1);
 assert.equal(proof.appVersion,require("../package.json").version);
 assert.match(proof.sourceProfile,/^Workspace [a-f0-9]{16}$/);
 assert.equal(proof.sourceProfile,"Workspace "+archive.provenance.sourceProfile);
 assert.equal(proof.sha256,digest(bytes));
 assert.deepEqual([preview.conversations,preview.messages,preview.actionReceipts],[1,1,1]);
 assert.deepEqual(preview.restoreScope.included,{conversations:1,messages:1,actionReceipts:1});
 assert.deepEqual(preview.restoreScope.skipped,{chatSchedules:1,sourceScans:2,roomGoals:1});
 assert.ok(preview.restoreScope.externalFiles.includes("attached files"));
 assert.match(preview.restoreScope.compatibility,/JSON-only.*SQLite/);
 assert.equal(preview.restoreScope.historyOnly,true);
 assert.ok(!JSON.stringify(preview).includes(sourceId));
 assert.ok(!JSON.stringify(preview).includes(source.directory));
 assert.ok(!bytes.includes(Buffer.from(archive.provenance.sourceProfile)));
 assert.deepEqual(archive.workspace.wallet,{session:{kind:"synthetic"}});
 const sameFile=path.join(destination.directory,"different.agbackup");
 await destination.manager.exportTo(sameFile,passphrase);
 const other=await destination.manager.preview(sameFile,passphrase);
 assert.notEqual(other.provenance.sourceProfile,proof.sourceProfile);
 assert.throws(()=>destination.manager.restore(preview.token),/Preview/);
 bytes[bytes.length-1]^=1;
 fs.writeFileSync(file,bytes);
 await assert.rejects(destination.manager.preview(file,passphrase),/could not be verified/);
 assert.deepEqual(destination.manager.status().receipts.map(row=>row.id),[other.receipt.id,preview.receipt.id]);
 assert.throws(()=>destination.manager.restore(other.token),/Preview/);
});

test("previous format-one backups remain restorable without fabricated source metadata",async t=>{
 const {directory,store,manager}=fixture(t),file=path.join(directory,"legacy.agbackup");
 const archive={format:1,created:"2026-01-01T12:00:00.000Z",workspace:store.getState()};
 const legacyBytes=formatOneArchive(archive);
 fs.writeFileSync(file,legacyBytes);
 const preview=await manager.preview(file,passphrase);
 assert.deepEqual(preview.provenance,{format:1,appVersion:null,sourceProfile:null,sha256:digest(legacyBytes)});
 assert.equal(manager.restore(preview.token).receipt.outcome,"restored");
 fs.writeFileSync(file,formatOneArchive({...archive,provenance:{appVersion:"0.19.14",sourceProfile:"0123456789abcdef"}}));
 await assert.rejects(manager.preview(file,passphrase),/could not be verified/);
});

test("receipt write errors fail closed, restore rolls back atomically and retry survives in the journal",async t=>{
 const {directory,store,manager}=fixture(t),file=path.join(directory,"retry.agbackup");
 store.updateState(state=>state.conversations.push({id:"original",messages:[{role:"user",content:"synthetic history"}]}));
 await manager.exportTo(file,passphrase);
 const execute=sql=>{
  const db=new DatabaseSync(path.join(directory,"workspace.sqlite"));
  try{db.exec(sql);}finally{db.close();}
 };
 execute("CREATE TRIGGER reject_receipt BEFORE INSERT ON fields WHEN NEW.key='backupProvenanceReceipts' BEGIN SELECT RAISE(ABORT,'fixture receipt write failed'); END;");
 await assert.rejects(manager.preview(file,passphrase),/fixture receipt write failed/);
 assert.deepEqual(manager.status().receipts,[]);
 execute("DROP TRIGGER reject_receipt");
 const preview=await manager.preview(file,passphrase);
 execute("CREATE TRIGGER reject_chat BEFORE INSERT ON chats WHEN NEW.id<>'original' BEGIN SELECT RAISE(ABORT,'fixture import write failed'); END;");
 assert.throws(()=>manager.restore(preview.token),/fixture import write failed/);
 let saved=readWorkspaceSnapshot(directory);
 assert.deepEqual(saved.conversations.map(chat=>chat.id),["original"]);
 assert.deepEqual(saved.backupProvenanceReceipts,[preview.receipt]);
 execute("DROP TRIGGER reject_chat");
 const restored=manager.restore(preview.token);
 assert.equal(restored.restored,1);
 assert.equal(restored.receipt.previewId,preview.receipt.id);
 assert.equal(restored.receipt.outcome,"restored");
 assert.throws(()=>manager.restore(preview.token),/Preview/);

 const pending=await manager.preview(file,passphrase);
 manager.close();store.close();
 const restarted=openStore(directory),reopened=createWorkspaceBackups({directory,store:restarted});
 try {
  assert.deepEqual(reopened.status().receipts,[pending.receipt,restored.receipt,preview.receipt]);
  assert.throws(()=>reopened.restore(pending.token),/Preview/);
  saved=readWorkspaceSnapshot(directory);
  assert.equal(saved.conversations.length,2);
  assert.equal(saved.conversations[1].messages[0].kind,"restored-history");
  assert.ok(!JSON.stringify(saved.backupProvenanceReceipts).includes(pending.token));
 } finally { reopened.close();restarted.close(); }
});

test("expired and superseded previews cannot restore or outlive a newer pending preview",async t=>{
 let now=Date.parse("2026-01-01T00:00:00.000Z");
 const {directory,manager}=fixture(t,{now:()=>now}),file=path.join(directory,"pending.agbackup");
 await manager.exportTo(file,passphrase);
 const obsolete=manager.preview(file,passphrase);
 const replacement=manager.preview(file,passphrase);
 const outcomes=await Promise.allSettled([obsolete,replacement]);
 assert.equal(outcomes[0].status,"rejected");
 assert.match(outcomes[0].reason.message,/replaced/);
 assert.equal(outcomes[1].status,"fulfilled");
 const preview=outcomes[1].value;
 now+=10*60*1000;
 assert.throws(()=>manager.restore(preview.token),/Preview/);
 assert.deepEqual(manager.status().receipts,[preview.receipt]);
});

test("Settings displays backup provenance before restore and durable outcomes on reopening",async t=>{
 const {directory,manager}=fixture(t),file=path.join(directory,"viewer.agbackup");
 await manager.exportTo(file,passphrase);
 const source=fs.readFileSync(path.join(__dirname,"../ui/workspace-backups.js")).toString("base64");
 const {mountWorkspaceBackups}=await import("data:text/javascript;base64,"+source);
 const createElement=tag=>({
  tag,children:[],value:"",
  append(...children){this.children.push(...children);},
  replaceChildren(...children){this.children=children;},
  setAttribute(){},
 });
 const flatten=node=>typeof node==="string"?[]:[node,...node.children.flatMap(flatten)];
 const words=node=>typeof node==="string"?node:[node.textContent,...node.children.map(words)].filter(Boolean).join(" ");
 const oldDocument=global.document;
 global.document={createElement};
 try {
  const app={async settings(action,input) {
   if(action==="backupStatus")return manager.status();
   if(action==="previewBackup")return manager.preview(file,input.passphrase);
   if(action==="restoreBackupHistory")return manager.restore(input.token);
   assert.fail("Unexpected Settings action: "+action);
  }};
  const host=createElement("main");
  mountWorkspaceBackups(host,{app});
  flatten(host).find(node=>node.tag==="input").value=passphrase;
  await flatten(host).find(node=>node.textContent==="Preview a backup…").onclick();
  const shown=words(host);
  assert.match(shown,/full encrypted workspace snapshot/);
  assert.match(shown,/Archive format 1 · Desktop \d+\.\d+\.\d+/);
  assert.match(shown,/Source profile: Workspace [a-f0-9]{16}/);
  const digestText=flatten(host).find(node=>node.tag==="code").children.filter(child=>typeof child==="string").join("");
  assert.equal(digestText,digest(fs.readFileSync(file)));
  await flatten(host).find(node=>node.textContent==="Restore history as new conversations").onclick();
  const reopened=createElement("main");
  mountWorkspaceBackups(reopened,{app});
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(words(reopened),/History restored.*Backup verified and previewed/);
  assert.equal(flatten(reopened).some(node=>node.textContent==="Restore history as new conversations"),false);
 } finally { global.document=oldDocument; }
});
