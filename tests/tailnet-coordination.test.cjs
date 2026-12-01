"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {createTailnetCoordination} = require("../src/tailnet-coordination.cjs");
const {createRoomTurns} = require("../src/room-agents.cjs");
const {checkProgram} = require("../scripts/verify-package.cjs");

test("stopping a receiving agent records a cancellation in its room", async () => {
  const state = {workspace:{agents:[{id:"a",name:"Quill"}]},roomLibrary:{rooms:[{id:"r",memberAgentIds:["a"]}]},
    conversations:[{id:"c",roomId:"r",messages:[]}]};
  const controller = new AbortController();
  let receive, started;
  const startedModel = new Promise(resolve => {started = resolve;});
  const coordinator = createTailnetCoordination({
    getState:() => state,updateState:fn => fn(state),notify:() => {},
    createTransport(options) {receive = options.onPacket;return {stop:async () => controller.abort()};},
    runner:async () => ({complete(_messages,signal) {
      started();
      return new Promise((_resolve,reject) => signal.addEventListener("abort",() => reject(signal.reason),{once:true}));
    }}),
  });
  const pending = receive({id:"x",objective:"Review the release"},{roomId:"r",peerIp:"100.65.1.2",signal:controller.signal});
  await startedModel;
  await coordinator.close();
  await assert.rejects(pending);
  assert.deepEqual(state.conversations[0].messages.map(item => item.handoffStage),["received","cancelled"]);
});

test("packaging reports the path of a broken main or renderer module", () => {
  for (const filename of ["src/rooms.cjs","ui/rooms.js"]) {
    assert.throws(() => checkProgram(filename,Buffer.from("const x = f(1, 2;")), error => String(error.stack).includes(filename));
  }
});

test("a linked room runs its peer agent and uses the returned recommendation in synthesis", async () => {
  const key = "A".repeat(43);
  const url = "http://100.65.1.2:49000";
  let respond, result, submitted, sent = 0;
  function host(name) {
    const state = {
      roomLibrary:{rooms:[{id:name,name,ownerAgentId:"a",memberAgentIds:["a"]}],pages:[]},
      conversations:[{id:"c",roomId:name,messages:[]}],
      workspace:{agents:[{id:"a",name:name+" lead",goal:"Work together."}]}
    };
    const store = {getState:() => structuredClone(state), updateState:fn => fn(state)};
    const coord = createTailnetCoordination({...store, notify:() => {},
      runner:async () => ({complete:async messages => {
        assert.deepEqual(JSON.parse(messages[1].content),{goal:"Compare two rollout options"});
        return "Recommend the staged rollout.";
      }}),
      createTransport(options) {
        if (name === "receiver") respond = options.onPacket;
        return {rpc:async () => ({}), stop:async () => {}, validatePeer:async () => url,peerIdentity:async()=>({nodeId:"test-node"}),
          probe:async () => ({ready:true}),
          send:async ({packet,signal}) => {
            sent++;submitted=packet;result=await respond(packet,{roomId:"receiver",peerIp:"100.65.1.1",signal});
            return {accepted:true,id:packet.id};
          },result:async () => ({status:"completed",text:result})};
      }
    });
    return {state,store,coord};
  }
  const receiver=host("receiver"),sender=host("sender");
  const linked=await sender.coord.rpc("connect",{roomId:"sender",url,token:key});
  assert.equal(JSON.stringify(linked).includes(key),false);
  const prompts=[];
  const room=createRoomTurns({...sender.store,peerContribution:sender.coord.contribute,
    runner:async () => ({complete:async messages => {prompts.push(messages);return "Local room reply.";}})});
  const goal=room.startGoal("c","Compare two rollout options");
  for(let i=0;i<100 && room.snapshot()[0].status!=="completed";i++) await new Promise(resolve=>setTimeout(resolve,5));
  assert.equal(room.snapshot()[0].status,"completed");
  assert.equal(submitted.id,goal.id);
  assert.equal(sent,1);
  assert.match(JSON.stringify(prompts.at(-1)),/Recommend the staged rollout/);
  assert.deepEqual(sender.state.conversations[0].messages.filter(m=>m.handoffStage).map(m=>m.handoffStage),["sent","contributed"]);
  assert.deepEqual(receiver.state.conversations[0].messages.map(m=>m.handoffStage),["received","replied"]);
  assert.equal(await sender.coord.contribute({...goal,automatic:true},new AbortController().signal),null);
  assert.equal(await sender.coord.contribute({...goal,skillId:"selected-source-skill"},new AbortController().signal),null);
  await sender.coord.rpc("disconnect",{id:linked.links[0].id});
  assert.equal(await sender.coord.contribute(goal,new AbortController().signal),null);
  assert.equal(sent,1);
  await Promise.all([sender.coord.close(),receiver.coord.close()]);
});

test("pairing records restore encrypted credentials and allow opted-in automatic goals", async () => {
  const state = {
    roomLibrary:{rooms:[{id:"r",name:"Room",ownerAgentId:"a",memberAgentIds:["a"]}]},
    conversations:[{id:"c",roomId:"r",messages:[]}],
    workspace:{agents:[{id:"a",name:"Agent"}]},
  };
  let saved = [];
  const transport = () => ({
    rpc:async () => ({installed:true,signedIn:true,sharing:false,rooms:[{id:"r",name:"Room"}]}),
    validatePeer:async url => url,
    peerIdentity:async () => ({nodeId:"blackbox-node"}),
    probe:async () => ({ready:true}),
    start:async () => ({credential:"Z".repeat(43),port:4567,offerUrl:"http://100.64.1.2:4567"}),
    stop:async () => {},
    send:async () => ({accepted:true,id:"goal"}),
    result:async () => ({status:"completed",text:"remote"}),
  });
  const first=createTailnetCoordination({getState:()=>state,updateState:fn=>fn(state),runner:async()=>({complete:async()=> "local"}),notify:()=>{},
    createTransport:transport,encryptToken:value=>"enc:"+value,decryptToken:value=>String(value).replace(/^enc:/,""),
    savePairings:rows=>{saved=rows},loadPairings:()=>[],loadOffer:()=>null,saveOffer:()=>{}});
  const linked=await first.rpc("connect",{roomId:"r",url:"http://100.64.1.2:4567",token:"Z".repeat(43),allowAutomatic:true});
  assert.equal(saved[0].peerId,"blackbox-node");assert.equal(saved[0].allowAutomatic,true);assert.match(saved[0].token,/^enc:/);
  await first.close();
  let restored;
  const second=createTailnetCoordination({getState:()=>state,updateState:fn=>fn(state),runner:async()=>({complete:async()=> "local"}),notify:()=>{},
    createTransport:transport,encryptToken:value=>"enc:"+value,decryptToken:value=>String(value).replace(/^enc:/,""),
    savePairings:rows=>{restored=rows},loadPairings:()=>saved,loadOffer:()=>null,saveOffer:()=>{}});
  const snapshot=await second.rpc("snapshot");assert.equal(snapshot.links[0].peerId,"blackbox-node");assert.equal(snapshot.links[0].allowAutomatic,true);
  await second.rpc("disconnect",{id:snapshot.links[0].id});assert.deepEqual(restored,[]);
  await second.close();
});
