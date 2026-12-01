"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  createTailnetCompanion,
  statusShape,
  normalizeEndpoint,
  packetValue,
} = require("../src/tailnet-companion.cjs");
const fixtureState = () => ({
  workspace: { agents: [{ id: "agent-1", name: "Coordinator" }] },
  roomLibrary: {
    rooms: [
      { id: "room-1", name: "Coordination", memberAgentIds: ["agent-1"] },
    ],
  },
  conversations: [{ id: "chat-1", roomId: "room-1", messages: [] }],
});
function fixture(onPacket = async () => "final answer", status) {
  return createTailnetCompanion({
    getState: fixtureState,
    onPacket,
    testAdapter: true,
    execFile: async () =>
      status || {
        BackendState: "Running",
        Self: { Online: true, TailscaleIPs: ["100.100.1.2"] },
        Peer: { one: { Online: true, TailscaleIPs: ["100.100.1.3"] } },
      },
  });
}
const packet = {
  id: "request-1",
  kind: "request",
  goalId: "goal-1",
  objective: "Coordinate release",
  text: "Please inspect the local evidence.",
};

test("tailnet detector and packet allowlists fail closed", () => {
  assert.deepEqual(
    statusShape({
      BackendState: "Running",
      Self: { TailscaleIPs: ["192.168.1.2", "100.100.1.2"] },
      Peer: { x: { TailscaleIPs: ["100.100.1.3"] } },
    }),
    { selfIp: "100.100.1.2", peers: ["100.100.1.3"] },
  );
  assert.deepEqual(
    statusShape({
      BackendState: "Stopped",
      Self: { Online: false, TailscaleIPs: ["100.100.1.2"] },
      Peer: {},
    }),
    { selfIp: null, peers: [] },
  );
  assert.throws(
    () => normalizeEndpoint("https://100.100.1.3:9000"),
    /exact Tailscale/,
  );
  assert.throws(() => packetValue({ ...packet, extra: "no" }), /Invalid/);
  assert.throws(() => packetValue({ ...packet, kind: "shell" }), /Invalid/);
});

test("start requires one selected room and verified peer endpoint", async (t) => {
  const companion = fixture();
  t.after(() => companion.stop());
  await assert.rejects(companion.start({ roomIds: [] }), /one receiving room/);
  const started = await companion.start({
    roomIds: ["room-1"],
    peerEndpoints: ["http://100.100.1.3:9000"],
  });
  assert.equal(started.rooms[0].id, "room-1");
  assert.equal(started.credential.length, 43);
  assert.equal("peers" in started, false);
  await assert.rejects(
    companion.validatePeer("http://100.100.1.99:9000"),
    /connected Tailscale peer/,
  );
  await companion.stop();
});

test("signed-out or stopped daemon cannot start sharing", async () => {
  const stopped = fixture(async () => "", {
    BackendState: "Stopped",
    Self: { Online: false, TailscaleIPs: ["100.100.1.2"] },
    Peer: { one: { Online: true, TailscaleIPs: ["100.100.1.3"] } },
  });
  await assert.rejects(stopped.start({ roomIds: ["room-1"] }), /connected/);
});

test("incoming handoff authenticates peer and maps to the selected room", async (t) => {
  let received;
  const companion = fixture(async (packet, context) => {
    received = { packet, context };
    return "final answer";
  });
  t.after(() => companion.stop());
  const started = await companion.start({
    roomIds: ["room-1"],
    peerEndpoints: ["http://100.100.1.3:9000"],
  });
  const url = started.offerUrl + "/v1/agent-handoff";
  let response = await fetch(started.offerUrl + "/v1/other", {
    method: "POST",
    headers: {
      authorization: "Bearer " + started.credential,
      "content-type": "application/json",
    },
    body: JSON.stringify(packet),
  });
  assert.equal(response.status, 403);
  response = await fetch(url, {
    method: "POST",
    headers: {
      authorization: "Bearer wrong",
      "content-type": "application/json",
    },
    body: JSON.stringify(packet),
  });
  assert.equal(response.status, 401);
  response = await fetch(url, {
    method: "POST",
    headers: {
      authorization: "Bearer " + started.credential,
      "content-type": "application/json",
    },
    body: JSON.stringify(packet),
  });
  assert.equal(response.status, 200);
  const duplicate = await fetch(url, {
    method: "POST",
    headers: {
      authorization: "Bearer " + started.credential,
      "content-type": "application/json",
    },
    body: JSON.stringify(packet),
  });
  assert.deepEqual(await duplicate.json(), { accepted: true, id: packet.id });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(received.context.roomId, "room-1");
  assert.equal(received.context.peerIp, "127.0.0.1");
  assert.equal(received.packet.text, packet.text);
  const result = await fetch(started.offerUrl + "/v1/agent-result", {
    method: "POST",
    headers: {
      authorization: "Bearer " + started.credential,
      "content-type": "application/json",
    },
    body: JSON.stringify({ id: packet.id }),
  });
  assert.equal(result.status, 200);
  assert.equal((await result.json()).status, "completed");
  await companion.stop();
});

test("send/result use exact peer endpoint, no redirects, and stop revokes token", async (t) => {
  let request;
  const companion = fixture();
  t.after(() => companion.stop());
  const started = await companion.start({
    roomIds: ["room-1"],
    peerEndpoints: ["http://100.100.1.3:9000"],
  });
  const fetchImpl = async (url, options) => {
    request = { url, options };
    return {
      ok: true,
      json: async () => ({ accepted: true, id: "request-1" }),
    };
  };
  const sending = createTailnetCompanion({
    getState: fixtureState,
    testAdapter: true,
    execFile: async () => ({
      BackendState: "Running",
      Self: { Online: true, TailscaleIPs: ["100.100.1.2"] },
      Peer: { one: { Online: true, TailscaleIPs: ["100.100.1.3"] } },
    }),
    fetchImpl,
  });
  t.after(() => sending.stop());
  await sending.start({
    roomIds: ["room-1"],
    peerEndpoints: ["http://100.100.1.3:9000"],
  });
  const ack = await sending.send({
    url: "http://100.100.1.3:9000",
    token: started.credential,
    packet,
  });
  assert.equal(ack.accepted, true);
  assert.equal(request.options.redirect, "error");
  assert.match(request.options.headers.authorization, /Bearer/);
  await sending.stop();
  assert.equal((await sending.snapshot()).sharing, false);
  await companion.stop();
});

test("a changed peer node is rejected before any HTTP request", async () => {
  let calls = 0;
  const companion = createTailnetCompanion({
    getState: fixtureState,
    execFile: async () => ({BackendState:"Running",Self:{Online:true,TailscaleIPs:["100.100.1.2"]},
      Peer:{one:{Online:true,ID:"node-b",TailscaleIPs:["100.100.1.3"]}}}),
    fetchImpl: async () => { calls++; return {ok:true,json:async()=>({ready:true})}; },
  });
  await assert.rejects(companion.probe({url:"http://100.100.1.3:9000",peerId:"node-a",token:"A".repeat(43)}), /identity changed/);
  assert.equal(calls, 0);
});

test("a restored offer keeps its exact credential and port", async (t) => {
  const token = "Z".repeat(43), companion = fixture();
  t.after(() => companion.stop());
  const first = await companion.start({roomIds:["room-1"],token});
  const port = Number(new URL(first.offerUrl).port);
  await companion.stop();
  const second = await companion.start({roomIds:["room-1"],port,token});
  assert.equal(second.credential, token);
  assert.equal(Number(new URL(second.offerUrl).port), port);
  await companion.stop();
  assert.equal((await companion.snapshot()).sharing, false);
});

test("an incoming offer retains its verified desktop identity when restored", async () => {
  const {EventEmitter} = require("node:events");
  const {Readable} = require("node:stream");
  const ip="100.100.1.3", self="100.100.1.2", token="Z".repeat(43);
  let currentId="first-desktop", savedPin, handler, admissions=0;
  const make=()=>createTailnetCompanion({
    getState:fixtureState,onPacket:async()=>{admissions++;return "ready";},
    onPeerPinned:(roomId,nodeId)=>{assert.equal(roomId,"room-1");savedPin=nodeId;},
    execFile:async()=>({BackendState:"Running",Self:{TailscaleIPs:[self]},Peer:{one:{Online:true,ID:currentId,TailscaleIPs:[ip]}}}),
    serverFactory:listener=>{handler=listener;return Object.assign(new EventEmitter(),{
      listen(_port,_ip,ready){ready();},address(){return {port:4321};},close(done){done();}
    });}
  });
  const post=(route,data)=>new Promise(resolve=>{
    const request=Readable.from([Buffer.from(JSON.stringify(data))]);
    Object.assign(request,{url:route,method:"POST",headers:{host:self+":4321","content-type":"application/json",authorization:"Bearer "+token},socket:{remoteAddress:ip}});
    const response={writeHead(code){this.code=code;},end(){resolve(this.code);}};
    handler(request,response);
  });
  const first=make();
  await first.start({roomIds:["room-1"],token,port:4321});
  assert.equal(await post("/v1/agent-status",{}),200);
  assert.equal(savedPin,"first-desktop");
  await first.stop();
  currentId="second-desktop";
  const restored=make();
  await restored.start({roomIds:["room-1"],token,port:4321,peerNodeId:savedPin});
  assert.equal(await post("/v1/agent-handoff",packet),403);
  assert.equal(admissions,0);
  currentId="first-desktop";
  assert.equal(await post("/v1/agent-handoff",packet),200);
  assert.equal(admissions,1);
  await restored.stop();
});
