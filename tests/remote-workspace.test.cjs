"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), net = require("node:net");
const { createRemoteWorkspaces, workspaceRead, endpoint, SCHEMA } = require("../src/remote-workspace.cjs");
const { sshTarget, sshWorkspaceFetch } = require("../src/remote-workspace-ssh.cjs");
const { EventEmitter } = require("node:events"), { PassThrough } = require("node:stream");
async function freePort() { const server = net.createServer(); await new Promise(r => server.listen(0, "127.0.0.1", r)); const port = server.address().port; await new Promise(r => server.close(r)); return port; }
function fixture(options = {}) {
  let state = { conversations: [{id:"shared",title:"Roadmap",messages:[{role:"user",content:"Ship desktop"}]},{id:"hidden",title:"Private",messages:[{content:"never-share"}]}], modelLibrary:{models:{local:{id:"local",label:"Local model",path:"private-path"}}}, chatSchedules:[{id:"s1",conversationId:"shared",enabled:true,prompt:"not-a-status-field",next:100},{id:"s2",conversationId:"hidden",enabled:true}], ...options.state };
  const params = { getState: () => structuredClone(state), updateState: fn => { const draft = structuredClone(state); fn(draft); state = draft; }, encrypt: async x => "encrypted:" + x, decrypt: async x => { assert.ok(x.startsWith("encrypted:")); return x.slice(10); }, ...options };
  return { params, getState: () => state, api: createRemoteWorkspaces(params) };
}
async function connected(t) {
  const host = fixture(), client = fixture(); t.after(() => Promise.all([host.api.close(),client.api.close()]));
  const shared = await host.api.rpc("share", { conversationIds:["shared"], port:await freePort(), confirmReadAccess:true });
  const url = "http://127.0.0.1:" + shared.sharing.port;
  const probe = await client.api.rpc("probe", { url, token:shared.accessKey });
  const snapshot = await client.api.rpc("connect", { ticket:probe.ticket,confirmHostId:probe.hostId });
  return {host,client,url,shared,id:snapshot.connections[0].id};
}
test("actual HTTP route shares selected history, model names and schedule status only",async t=>{
  const {host,client,url,shared,id}=await connected(t);
  const sessions=await client.api.rpc("read",{id,operation:"sessions",query:{query:"Ship"}});
  assert.deepEqual(sessions.data.entries.map(x=>x.id),["shared"]);
  assert.equal(sessions.untrusted,true);
  const messages=await client.api.rpc("read",{id,operation:"messages",query:{id:"shared"}}); assert.equal(messages.data.entries[0].content,"Ship desktop");
  await assert.rejects(client.api.rpc("read",{id,operation:"messages",query:{id:"hidden"}}),/HTTP 400/);
  const models=await client.api.rpc("read",{id,operation:"models"}); assert.ok(!JSON.stringify(models).includes("private-path"));
  const schedules=await client.api.rpc("read",{id,operation:"schedules"}); assert.equal(schedules.data.entries.length,1); assert.ok(!JSON.stringify(schedules).includes("not-a-status-field"));
  assert.equal((await fetch(url+"/v1/workspace/sessions",{headers:{Authorization:"Bearer "+shared.accessKey,Origin:"https://attacker.example"}})).status,403);
  assert.equal((await fetch(url+"/v1/workspace/sessions",{method:"POST",headers:{Authorization:"Bearer "+shared.accessKey}})).status,403);
  assert.equal((await fetch(url+"/v1/workspace/sessions")).status,403);
  assert.equal((await fetch(url+"/v1/workspace/run",{headers:{Authorization:"Bearer "+shared.accessKey}})).status,400);
  assert.ok(!JSON.stringify(await client.api.rpc("snapshot")).includes(shared.accessKey));
  assert.ok(client.getState().remoteWorkspaces.connections[0].token.startsWith("encrypted:"));
  assert.equal(client.getState().remoteWorkspaces.receipts.length,4);
  await host.api.rpc("stopSharing"); assert.equal((await host.api.rpc("snapshot")).sharing.enabled,false);
});
test("pairings and receipts survive restart, disconnected identities cannot publish late reads",async t=>{
  const {client,url,shared,id}=await connected(t); await client.api.rpc("read",{id,operation:"models"}); await client.api.close();
  const restarted=createRemoteWorkspaces(client.params); t.after(()=>restarted.close());
  assert.equal((await restarted.rpc("snapshot")).connections[0].id,id); assert.equal((await restarted.rpc("snapshot")).receipts.length,1);
  await restarted.rpc("read",{id,operation:"models"});
  let release, entered; const began=new Promise(r=>entered=r);
  const slow=createRemoteWorkspaces({...client.params,fetchImpl:async(u,opts)=>{const response=await fetch(u,opts);entered();await new Promise(r=>release=r);return response;}});t.after(()=>slow.close());
  const pending=slow.rpc("read",{id,operation:"models"}); await began;await slow.rpc("disconnect",{id});release();await assert.rejects(pending,/cancelled/);
  assert.equal(client.getState().remoteWorkspaces.receipts.length,2);
  const probe=await restarted.rpc("probe",{url,token:shared.accessKey});await assert.rejects(restarted.rpc("connect",{ticket:probe.ticket,confirmHostId:"different"}),/confirm/);
});
test("host identity changes, redirects and invalid endpoints are rejected",async t=>{
  const {client,id}=await connected(t); let changed=fixture({state:client.getState(),fetchImpl:async()=>new Response(JSON.stringify({schema:SCHEMA,hostId:"00000000-0000-0000-0000-000000000000",data:{entries:[]}}),{headers:{"content-type":"application/json"}})});t.after(()=>changed.api.close());
  await assert.rejects(changed.api.rpc("read",{id,operation:"models"}),/identity changed/);
  for(const url of ["http://example.com","https://user:pass@example.com","https://example.com/path","https://example.com/?key=x"])assert.throws(()=>endpoint(url));
  assert.equal(endpoint("https://example.com/"),"https://example.com");
  await assert.rejects(client.api.rpc("read",{id,operation:"run"}),/Only workspace reads/);
  assert.throws(()=>workspaceRead(client.getState(),{conversationIds:["shared"]},"messages",{id:"shared",limit:5000}),/page size/);
});
test("schedule inventory includes only selected chat, scan, room and goal contexts with pagination",async t=>{
  const f=fixture();t.after(()=>f.api.close());const state=f.getState();state.agentScans=[{id:"scan",conversationId:"shared",enabled:true,lastRun:{status:"partial",completedAt:"2026-12-04T12:00:00Z"}}];state.roomSkills=[{id:"skill",conversationId:"shared",enabled:true,sourceTrigger:{enabled:true,nextPollAt:5}}];state.roomSkillRuns=[{skillId:"skill",status:"completed"},{skillId:"skill",status:"failed"}];state.primeGoals=[{id:"goal",conversationId:"hidden"},{id:"visible-goal",status:"complete"}];state.conversations[0].messages.push({goalId:"visible-goal"});state.goalRoutines=[{id:"hidden-routine",goalId:"goal",enabled:true},{id:"visible-routine",goalId:"visible-goal",enabled:true,lastRun:null,history:[{status:"complete",result:{id:"result-id",status:"complete"},finishedAt:"2026-12-04T12:00:00Z"},{status:"failed"}]}];
  const first=workspaceRead(state,{conversationIds:["shared"]},"schedules",{limit:2});assert.deepEqual(first.entries.map(x=>x.kind),["Chat schedule","Source scan"]);assert.equal(first.next,2);
  const second=workspaceRead(state,{conversationIds:["shared"]},"schedules",{limit:2,offset:first.next});assert.equal(second.entries.length,2);assert.equal(second.entries[0].lastRun.result,"completed");assert.equal(second.entries[1].lastRun.result,"complete");assert.equal(second.entries[1].lastRun.completed,"2026-12-04T12:00:00Z");assert.equal(second.next,null);
});
test("replacement bind and persistence failures preserve the working share and shutdown fences a pending change",async t=>{
  const {host,url,shared}=await connected(t), occupied=net.createServer();await new Promise(r=>occupied.listen(0,"127.0.0.1",r));t.after(()=>new Promise(r=>occupied.close(r)));
  const before=structuredClone(host.getState().remoteWorkspaces.share);
  await assert.rejects(host.api.rpc("share",{conversationIds:["shared"],port:occupied.address().port,confirmReadAccess:true}),/EADDRINUSE/);
  assert.deepEqual(host.getState().remoteWorkspaces.share,before);
  assert.equal((await fetch(url+"/v1/workspace/models",{headers:{Authorization:"Bearer "+shared.accessKey}})).status,200);
  let release,entered;const began=new Promise(r=>entered=r);const delayed=fixture({encrypt:async key=>{entered();await new Promise(r=>release=r);return "encrypted:"+key;}});t.after(()=>delayed.api.close());
  const replacing=delayed.api.rpc("share",{conversationIds:["shared"],port:await freePort(),confirmReadAccess:true});await began;const closing=delayed.api.close();release();await assert.rejects(replacing,/closed/);await closing;assert.equal(delayed.getState().remoteWorkspaces,undefined);
  const failure=fixture({updateState:()=>{throw Error("disk failure");}});t.after(()=>failure.api.close());const port=await freePort();await assert.rejects(failure.api.rpc("share",{conversationIds:["shared"],port,confirmReadAccess:true}),/disk failure/);assert.equal((await failure.api.rpc("snapshot")).sharing.enabled,false);
  const probe=net.createServer();await new Promise((resolve,reject)=>{probe.once("error",reject);probe.listen(port,"127.0.0.1",resolve);});await new Promise(r=>probe.close(r));
});
test("revoked sharing survives restart and key replacement invalidates previous key",async t=>{
  const {host,url,shared}=await connected(t);
  const replacement=await host.api.rpc("share",{conversationIds:["shared"],port:shared.sharing.port,confirmReadAccess:true});
  assert.notEqual(replacement.accessKey,shared.accessKey);
  assert.equal((await fetch(url+"/v1/workspace/models",{headers:{Authorization:"Bearer "+shared.accessKey}})).status,403);
  await host.api.rpc("stopSharing");await host.api.close();const restarted=createRemoteWorkspaces(host.params);t.after(()=>restarted.close());assert.equal((await restarted.rpc("snapshot")).sharing.enabled,false);
});
test("shutdown while the previous listener drains returns the already committed replacement key",async t=>{
  let draining,release;const entered=new Promise(r=>draining=r);let first=true;
  const host=fixture({serverFactory:handler=>{const server=require("node:http").createServer(handler);if(first){first=false;const close=server.close.bind(server);server.close=callback=>close(()=>{draining();release=callback;});}return server;}});t.after(()=>host.api.close());
  await host.api.rpc("share",{conversationIds:["shared"],port:await freePort(),confirmReadAccess:true});
  const changing=host.api.rpc("share",{conversationIds:["shared"],port:await freePort(),confirmReadAccess:true});await entered;
  const closing=host.api.close();release();const saved=await changing;await closing;
  assert.equal(host.getState().remoteWorkspaces.share.token,"encrypted:"+saved.accessKey);assert.equal(saved.sharing.configured,true);
});
test("SSH forwarding uses fixed argv, never puts access keys in argv or opens a remote shell",async()=>{
  let args,options,request="";const token="k".repeat(43),hostId="00000000-0000-0000-0000-000000000000";
  const body=JSON.stringify({schema:SCHEMA,hostId,data:{entries:[]}});
  const spawnImpl=(exe,a,o)=>{assert.equal(exe,"ssh");args=a;options=o;const child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();child.stderr=new PassThrough();child.kill=()=>true;child.stdin.on("data",x=>request+=x);child.stdin.on("finish",()=>{child.stdout.write(`HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);child.emit("close",0);});return child;};
  const result=await sshWorkspaceFetch({host:"test-host",user:"owner",workspacePort:18766},"http://127.0.0.1:18766/v1/workspace/models",{method:"GET",headers:{Authorization:"Bearer "+token}},{spawnImpl});assert.equal((await result.json()).hostId,hostId);
  assert.ok(args.includes("StrictHostKeyChecking=yes"));assert.ok(args.includes("BatchMode=yes"));assert.ok(args.includes("RemoteCommand=none"));assert.equal(args.at(-1),"owner@test-host");assert.ok(!args.join(" ").includes(token));assert.equal(options.shell,false);assert.equal(options.windowsHide,true);assert.match(request,/Authorization: Bearer/);
  assert.throws(()=>sshTarget({host:"-oProxyCommand=bad"}));assert.throws(()=>sshTarget({host:"test;bad"}));
});
