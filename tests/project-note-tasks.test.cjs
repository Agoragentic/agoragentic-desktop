"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {randomUUID}=require("node:crypto");
const {openStore}=require("../src/store.cjs");
const {createProjectNotes}=require("../src/project-note-tasks.cjs");
const {checkWorkspaceRequest}=require("../src/workspace-ipc.cjs");
const files=require("../src/project-note-files.cjs");
const tempRoot=()=>fs.realpathSync.native(os.tmpdir());
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function setup(t,more={}) {
  const dir=fs.mkdtempSync(path.join(tempRoot(),"note-test-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const project=path.join(dir,"project");fs.mkdirSync(project);
  const source=path.join(project,"README.md");fs.writeFileSync(source,"# Field guide\nUse two labels.");
  const store=openStore(path.join(dir,"profile"));
  store.updateState(s=>{s.workspace={projects:[{id:"p",path:project,name:"Example"}]};s.conversations=["c","other"].map(id=>({id,title:id,messages:[]}));});
  const cfg={...store,prepareContext:async(t,refs)=>({citations:refs.map(s=>({name:s.name,sha256:s.sha256})),policyReceipt:"test-governance"}),runner:async()=>({model:"local",runtime:"Test",complete:async()=>"Describe the two labels."}),
    checkpoint:async()=>({memoryId:"checkpoint",evidence:["e1"]}),...more};
  const service=createProjectNotes(cfg);
  const input={requestId:randomUUID(),objective:"Write a guide",projectId:"p",conversationId:"c",sources:["README.md"]};
  const task=()=>store.getState().conversations[0].messages[0]?.projectTask;
  const rpc=(a,p={})=>{const row=task();return service.rpc(a,{id:row.id,revision:row.revision,conversationId:"c",...p});};
  const start=async()=>{await service.rpc("start",input);await tick();return task();};
  return {dir,store,project,source,cfg,service,input,task,rpc,start};
}
test("migrates legacy workspace once with byte-exact backup and stable profile identity",t=>{
  const dir=fs.mkdtempSync(path.join(tempRoot(),"migrate-"));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const before=JSON.stringify({version:1,settings:{provider:"server"},conversations:[],existing:{important:true}},null,2);
  fs.writeFileSync(path.join(dir,"workspace.json"),before);
  const state=openStore(dir).getState();assert.deepEqual(state.existing,{important:true});
  assert.equal(state.desktopProfile.backgroundOnClose,false);
  assert.equal(fs.readFileSync(path.join(dir,state.desktopProfile.backup),"utf8"),before);
  assert.deepEqual(openStore(dir).getState().desktopProfile,state.desktopProfile);
  assert.equal(fs.readdirSync(dir).filter(f=>f.includes("pre-sqlite")).length,1);
});
test("dispatch rejects a foreign renderer, child frame, wrong document and malformed body",()=>{
  const url="workspace://desktop/index.html",frame={url},wc={mainFrame:frame};
  const authorize=(sender,senderFrame,body={})=>checkWorkspaceRequest({sender,senderFrame},wc,url,"snapshot",body);
  authorize(wc,frame);
  assert.throws(()=>authorize({},frame),/frame/);
  assert.throws(()=>authorize(wc,{url}),/frame/);
  frame.url="workspace://desktop/other.html";assert.throws(()=>authorize(wc,frame),/frame/);
  frame.url=url;assert.throws(()=>authorize(wc,frame,new Uint8Array(0)),/request/);
});
test("idempotent start and digest-bound editing create one file with observed receipt",async t=>{
  const f=setup(t),first=await f.start();
  const duplicate=await f.service.rpc("start",f.input);assert.equal(duplicate.id,first.id);
  await assert.rejects(f.service.rpc("start",{...f.input,objective:"Other"}),/identity/);
  await assert.rejects(f.rpc("approve",{conversationId:"other",digest:first.digest}),/changed/);
  await assert.rejects(f.rpc("approve",{digest:first.digest,executable:"ignored"}),/Invalid/);
  await f.rpc("edit",{body:"Reviewed notes\n"});
  await assert.rejects(f.rpc("approve",{digest:first.digest}),/match/);
  const edited=f.task();await f.rpc("approve",{digest:edited.digest});
  const final=f.task();assert.equal(final.status,"completed");assert.equal(final.memory.id,"checkpoint");
  assert.equal(final.receipt.approvalDigest,edited.digest);assert.equal(final.receipt.sha256,files.sha("Reviewed notes\n"));
  assert.equal(fs.readFileSync(path.join(f.project,final.file),"utf8"),"Reviewed notes\n");
  await assert.rejects(f.rpc("approve",{digest:edited.digest}),/unavailable/);
});
test("changed source, expired approval and paused draft cannot write",async t=>{
  let clock=Date.now();const f=setup(t,{now:()=>clock});
  const first=await f.start();fs.writeFileSync(f.source,"Changed");
  await assert.rejects(f.rpc("approve",{digest:first.digest}),/changed/);assert.equal(f.task().status,"stale");
  await f.rpc("resume");await tick();clock+=86401000;
  await assert.rejects(f.rpc("approve",{digest:f.task().digest}),/expired/);
  await f.rpc("resume");await tick();await f.rpc("pause");
  await assert.rejects(f.rpc("approve",{digest:first.digest}),/unavailable/);
  assert.equal(fs.existsSync(path.join(f.project,f.task().file)),false);
});
test("partial write stays uncertain until reconciled or explicitly closed",async t=>{
  let writes=0;const f=setup(t,{io:{...files,createArtifact(root,id){writes++;fs.writeFileSync(path.join(root.dir,files.artifactName(id)),"partial",{flag:"wx"});throw Error("write interrupted");}}});
  await f.start();await assert.rejects(f.rpc("approve",{digest:f.task().digest}),/interrupted/);
  assert.equal(f.task().status,"uncertain");await assert.rejects(f.rpc("reconcile"),/differs/);
  await assert.rejects(f.rpc("resume"),/unavailable/);assert.equal(writes,1);await f.rpc("closeUncertain");
  assert.equal(f.task().status,"partial");assert.equal(f.task().receipt,undefined);
});
test("stopping or pausing an in-flight model discards even a late result",async t=>{
  let resolve;const f=setup(t,{runner:async()=>({model:"local",runtime:"Test",complete:()=>new Promise(r=>{resolve=r;})})});
  await f.start();await f.rpc("pause");assert.equal(f.task().status,"pausing");
  resolve("outdated");await tick();assert.equal(f.task().status,"paused");
  await f.rpc("resume");await tick();await f.rpc("stop");
  resolve("late");await tick();assert.equal(f.task().status,"stopped");assert.equal(f.task().draft,undefined);
});
test("read-only checks dismiss a changed project or linked source before drafting",async t=>{
  const f=setup(t);await assert.rejects(f.service.rpc("start",{...f.input,sources:["elsewhere"]}),/Select/);
  const other=path.join(f.dir,"other.txt");fs.writeFileSync(other,"Outside");
  fs.unlinkSync(f.source);fs.linkSync(other,f.source);
  await assert.rejects(f.service.rpc("start",f.input),/regular file/);assert.equal(f.task(),undefined);
});

test("revising a running goal fences the old answer and keeps the task identity",async t=>{
  const answers=[];const f=setup(t,{runner:async()=>({model:"local",runtime:"Test",complete:()=>new Promise(resolve=>answers.push(resolve))})});
  const original=await f.start();
  await f.rpc("steer",{objective:"Write a revised field guide"});assert.equal(f.task().status,"steering");
  answers[0]("Obsolete material");await tick();assert.equal(f.task().status,"drafting");
  answers[1]("Reviewed replacement");await tick();
  assert.equal(f.task().id,original.id);assert.equal(f.task().objective,"Write a revised field guide");
  assert.match(f.task().draft,/Reviewed replacement/);assert.doesNotMatch(f.task().draft,/Obsolete/);
});

test("desktop and planner search the pinned directory without admitting executable tools",async()=>{
  const {searchIntegrations}=require("../src/integration-discovery.cjs");
  const {createAssistantTools}=require("../src/assistant-tools.cjs");
  const tools=createAssistantTools({getState:()=>({})});
  const result=await tools.route("/integrations agent-os");
  assert.deepEqual(result.result,searchIntegrations({query:"agent-os"}));
  assert.match(result.sources[0],/integrations.json$/);
  assert.equal(result.result.catalogSize,112);
  assert.ok(result.result.entries.some(x=>x.id==="agent-os"));
  assert.ok(result.result.entries.every(x=>x.executable===false));
  assert.throws(()=>searchIntegrations({offset:-1}),/Invalid/);
  const found=new Set();let offset=0;
  do {const page=searchIntegrations({offset});page.entries.forEach(row=>found.add(row.id));offset=page.next;}while(offset!==null);
  assert.equal(found.size,112);
});
