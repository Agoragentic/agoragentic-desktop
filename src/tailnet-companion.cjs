"use strict";
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");
const {execFile} = require("node:child_process");
const runFile = require("node:util").promisify(execFile);

const MAX_BYTES = 48 * 1024;
const routes = new Set(["/v1/agent-handoff", "/v1/agent-result", "/v1/agent-status", "/v1/delegated-step", "/v1/delegated-result", "/v1/delegated-cancel", "/v1/delegated-receipt"]);
const normalizeIp = value => String(value || "").replace(/^::ffff:/i,"");
function tailnetIp(value) {
  const ip = normalizeIp(value), [first, second] = ip.split(".").map(Number);
  return net.isIPv4(ip) && first === 100 && second >= 64 && second <= 127 ? ip : null;
}
function statusShape(status) {
  const running = status?.BackendState === "Running" && status.Self?.Online !== false;
  const selfIp = running ? (status.Self?.TailscaleIPs || status.TailscaleIPs || []).map(tailnetIp).find(Boolean) || null : null;
  const peers = selfIp ? Object.values(status.Peer || {}).filter(peer => peer.Online !== false)
    .flatMap(peer => (peer.TailscaleIPs || []).map(tailnetIp)).filter(ip => ip && ip !== selfIp) : [];
  return {selfIp, peers:[...new Set(peers)]};
}
function peerEntries(status) {
  return Object.values(status?.Peer || {}).flatMap(peer => {
    const ip = (peer.TailscaleIPs || []).map(tailnetIp).find(Boolean);
    return ip ? [{ip,nodeId:stableNodeId(peer.ID)}] : [];
  });
}
function stableNodeId(value) {
  const text = String(value || "").trim();
  return text && !/^https?:\/\//i.test(text) && !net.isIP(text) ? text : null;
}
async function officialStatus() {
  // Program Files on Windows; on macOS the Tailscale app carries its command line inside the bundle.
  const cli = require("./platform.cjs").tailscaleCandidates().find(file => fs.existsSync(file)) || (process.platform === "win32" ? "tailscale.exe" : "tailscale");
  const {stdout} = await runFile(cli,["status","--json"],{windowsHide:true,timeout:5500,maxBuffer:4*1024*1024});
  return JSON.parse(stdout);
}
function normalizeEndpoint(value) {
  const text = String(value || "").trim();
  const match = /^http:\/\/(\d+\.\d+\.\d+\.\d+):(\d{1,5})\/?$/.exec(text);
  if (!match || !tailnetIp(match[1]) || Number(match[2]) < 1 || Number(match[2]) > 65535) {
    throw Error("Use the exact Tailscale IPv4 address and port shown by the other desktop.");
  }
  return "http://" + match[1] + ":" + Number(match[2]);
}
function bounded(value, limit) {
  if (typeof value !== "string" || !value.trim() || value.length > limit) throw Error("Invalid agent handoff field.");
  return value;
}
function packetValue(input) {
  const keys = ["id","kind","goalId","objective","text"];
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length !== keys.length ||
      !keys.every(key => Object.hasOwn(input,key)) || input.kind !== "request") throw Error("Invalid typed agent handoff.");
  return {id:bounded(input.id,200),kind:"request",goalId:bounded(input.goalId,200),objective:bounded(input.objective,4000),text:bounded(input.text,8000)};
}
async function readJson(stream) {
  let length = 0;
  const chunks = [];
  for await (const chunk of stream) {
    length += chunk.length;
    if (length > MAX_BYTES) throw Error("Handoff payload too large.");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
function reply(res, status, value) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status,{"content-type":"application/json","cache-control":"no-store","x-content-type-options":"nosniff"});
  res.end(JSON.stringify(value));
}
function validKey(header, expected) {
  const value = Buffer.from(String(header || ""));
  const required = Buffer.from("Bearer " + expected);
  return value.length === required.length && crypto.timingSafeEqual(value,required);
}

function createTailnetCompanion({getState, onPacket, delegatedQueue, execFile:inspect = officialStatus, serverFactory = http.createServer,
  fetchImpl, testAdapter = false, now = Date.now, randomBytes = crypto.randomBytes, onPeerPinned}) {
  let offer = null;
  let transition = Promise.resolve();
  function serialize(operation) {
    const result = transition.then(operation);
    transition = result.catch(() => {});
    return result;
  }
  async function status() {
    try { return {installed:true, ...statusShape(await inspect())}; }
    catch (error) { return {installed:error.code !== "ENOENT", selfIp:null, peers:[]}; }
  }
  function snapshotFrom(state) {
    const workspace = getState(), agents = new Set((workspace.workspace?.agents || []).map(agent => agent.id));
    const rooms = (workspace.roomLibrary?.rooms || []).filter(room => (room.memberAgentIds || []).some(id => agents.has(id)) &&
      workspace.conversations?.some(chat => chat.roomId === room.id)).map(({id,name}) => ({id,name}));
    return {installed:state.installed,signedIn:Boolean(state.selfIp),sharing:Boolean(offer),roomId:offer?.roomId || null,
      address:state.selfIp,offerUrl:offer?.url || null,credential:offer?.token || null,rooms};
  }
  async function snapshot() {return snapshotFrom(await status());}
  function stopNow() {
    const active = offer;
    offer = null;
    if (!active) return Promise.resolve();
    for (const row of active.jobs.values()) row.controller.abort();
    active.jobs.clear();
    const stopped = new Promise(resolve => active.server.close(resolve));
    active.server.closeAllConnections?.();
    return stopped;
  }
  async function handler(active, req, res) {
    if (offer !== active || !active.url || req.headers.host !== active.host || req.method !== "POST" ||
        !routes.has(req.url) || req.headers.origin || !String(req.headers["content-type"] || "").startsWith("application/json")) {
      return reply(res,403,{error:"Private agent endpoint."});
    }
    const peerIp = normalizeIp(req.socket.remoteAddress);
    const raw = await inspect();
    const current = statusShape(raw);
    const peer = peerEntries(raw).find(item => item.ip === peerIp);
    const peerMatches = testAdapter && peerIp === "127.0.0.1"
      ? true
      : current.peers.includes(peerIp) && peer?.nodeId && (!active.peerNodeId || peer.nodeId === active.peerNodeId);
    if (current.selfIp !== active.selfIp || !peerMatches) {
      return reply(res,403,{error:"Peer is unavailable."});
    }
    if (!validKey(req.headers.authorization,active.token)) return reply(res,401,{error:"Invalid pairing key."});
    const input = await readJson(req);
    if (offer !== active) return reply(res,403,{error:"Offer revoked."});
    for (const [key,row] of active.jobs) if (row.expires <= now()) {row.controller.abort();active.jobs.delete(key);}
    if (!testAdapter && active.peerNodeId && active.peerNodeId !== peer.nodeId) return reply(res,403,{error:"Peer is unavailable."});
    if (!testAdapter && !active.peerNodeId) {
      if (req.url !== "/v1/agent-status") return reply(res,403,{error:"Pair the desktop first."});
      onPeerPinned?.(active.roomId, peer.nodeId);
      active.peerNodeId = peer.nodeId;
    }
    if (req.url === "/v1/agent-status") return reply(res,200,{ready:true});
    if (req.url.startsWith("/v1/delegated-") && !delegatedQueue)
      return reply(res,404,{error:"Delegated steps are unavailable."});
    if (req.url === "/v1/delegated-step") {
      if (!input || Object.keys(input).length!==3 || !["id","goalId","objective"].every(k=>Object.hasOwn(input,k))) return reply(res,400,{error:"Invalid delegated step."});
      try { return reply(res,202,{accepted:true, ...(await delegatedQueue.submit({...input, owner:peer?.nodeId || peerIp}))}); }
      catch (error) { return reply(res, error.statusCode || 503, {error:"The delegated step could not be accepted."}); }
    }
    if (req.url === "/v1/delegated-result") {
      const result = await delegatedQueue.status(bounded(input?.id,200), peer?.nodeId || peerIp);
      return result ? reply(res,200,result) : reply(res,404,{error:"Delegated step not found."});
    }
    if (req.url === "/v1/delegated-receipt") {
      const result=await delegatedQueue.acknowledge(bounded(input?.id,200),peer?.nodeId || peerIp);
      return result ? reply(res,200,{id:result.id,acknowledged:true}) : reply(res,404,{error:"Step not found."});
    }
    if (req.url === "/v1/delegated-cancel") {
      const result = await delegatedQueue.cancel(bounded(input?.id,200), peer?.nodeId || peerIp);
      return result ? reply(res,200,result) : reply(res,404,{error:"Delegated step not found."});
    }
    const id = bounded(input?.id,200);
    const job = active.jobs.get(id);
    if (job && peerIp !== job.peerIp) return reply(res,403,{error:"Unavailable."});
    if (req.url === "/v1/agent-result") {
      return job ? reply(res,200,{status:job.status,text:job.text}) : reply(res,404,{error:"Handoff expired or unavailable."});
    }
    const packet = packetValue(input);
    const digest = crypto.createHash("sha256").update(JSON.stringify(packet)).digest("hex");
    if (job && job.digest !== digest) return reply(res,409,{error:"Request id belongs to a different goal."});
    if (!job) {
      if (active.jobs.size >= 128 || [...active.jobs.values()].filter(row => row.status === "pending").length >= 4)
        return reply(res,429,{error:"The receiving room is busy."});
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal,AbortSignal.timeout(90000)]);
      const row = {peerIp,digest,controller,status:"pending",text:"",expires:now()+30*60000};
      active.jobs.set(id,row);
      Promise.resolve().then(() => onPacket(packet,{roomId:active.roomId,peerIp,signal})).then(answer => {
        signal.throwIfAborted();
        row.text = bounded(answer,8000);
        row.status = "completed";
      }).catch(() => {row.status = "failed";row.text = "";});
    }
    reply(res,200,{accepted:true,id});
  }
  async function startNow({roomIds = [],port = 0,token:requestedToken,peerNodeId} = {}) {
    if (roomIds.length !== 1) throw Error("Choose one receiving room.");
    if (offer && offer.roomId !== roomIds[0]) throw Error("Stop the existing offer before selecting another room.");
    const state = await status();
    if (!state.selfIp) throw Error("Tailscale must be connected on this computer.");
    const selection = snapshotFrom(state);
    if (!selection.rooms.some(room => room.id === roomIds[0])) throw Error("Choose a room with an agent.");
    if (!offer) {
      const bindIp = testAdapter ? "127.0.0.1" : state.selfIp;
      const token = requestedToken || randomBytes(32).toString("base64url");
      if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw Error("The pairing credential is invalid.");
      if (peerNodeId && !stableNodeId(peerNodeId)) throw Error("The peer node identity is invalid.");
      const active = {selfIp:state.selfIp,roomId:roomIds[0],token,peerNodeId:stableNodeId(peerNodeId),jobs:new Map()};
      const server = serverFactory((req,res) => {
        handler(active,req,res).catch(error => {
          const status=[400,403,404,409,429,503].includes(error?.statusCode)?error.statusCode:400;
          reply(res,status,{error:status===503?"Peer queue temporarily unavailable.":"Invalid agent request."});
        });
      });
      server.requestTimeout = 10000;
      server.headersTimeout = 8000;
      server.setTimeout?.(12000,socket => socket.destroy());
      await new Promise((resolve,reject) => {server.once("error",reject);server.listen(port,bindIp,()=>{server.off("error",reject);resolve();});});
      active.server = server;
      active.host = bindIp + ":" + server.address().port;
      active.url = "http://" + active.host;
      offer = active;
    }
    return {...snapshotFrom(state),url:offer.url,token:offer.token,port:offer.server.address().port,credential:offer.token,offerUrl:offer.url};
  }
  async function peerTarget(value, expectedNodeId, requireIdentity = true) {
    const url = normalizeEndpoint(value), ip = new URL(url).hostname, raw = await inspect(), state = statusShape(raw);
    if (!state.selfIp || !state.peers.includes(ip)) throw Error("This address is not a connected Tailscale peer.");
    const peer = peerEntries(raw).find(item => item.ip === ip);
    if (!testAdapter && requireIdentity && (!stableNodeId(expectedNodeId) || !peer?.nodeId || peer.nodeId !== expectedNodeId))
      throw Error("The connected Tailscale peer identity changed.");
    return {url,self:state.selfIp,peerId:peer?.nodeId || expectedNodeId || null};
  }
  async function peerIdentity(value) {
    const url = normalizeEndpoint(value), ip = new URL(url).hostname, raw = await inspect();
    const state = statusShape(raw);
    if (!state.selfIp || !state.peers.includes(ip)) throw Error("This address is not a connected Tailscale peer.");
    const peer = Object.values(raw.Peer || {}).find(item => (item.TailscaleIPs || []).map(tailnetIp).includes(ip));
    const nodeId = stableNodeId(peer?.ID);
    if (!testAdapter && !nodeId) throw Error("The connected Tailscale peer has no stable node identity.");
    return {url,ip,nodeId:nodeId || "local-test-peer"};
  }
  async function post(peer, route, value) {
    const target = await peerTarget(peer.url, peer.peerId);
    const limit = AbortSignal.timeout(10000);
    const signal = peer.signal ? AbortSignal.any([peer.signal,limit]) : limit;
    const headers = {"content-type":"application/json",authorization:"Bearer " + bounded(peer.token,256)};
    const body = JSON.stringify(value);
    if (fetchImpl) {
      const response = await fetchImpl(target.url+route,{method:"POST",headers,body,signal,redirect:"error"});
      if (!response.ok) throw Object.assign(Error("Peer rejected the request."),{statusCode:response.status});
      return response.json();
    }
    return new Promise((resolve,reject) => {
      const request = http.request(target.url+route,{method:"POST",localAddress:target.self,headers,signal,agent:false},response => {
        if (response.statusCode < 200 || response.statusCode >= 300) {response.destroy();return reject(Object.assign(Error("Peer rejected the request."),{statusCode:response.statusCode}));}
        readJson(response).then(resolve,reject);
      });
      request.on("error",reject);
      request.end(body);
    });
  }
  async function delegated(peer, route, value) {
    const result = await post(peer, route, value);
    if (!result || typeof result !== "object") throw Error("Invalid delegated response.");
    return result;
  }
  const api = {
    snapshot,
    start:input => serialize(() => startNow(input)),
    stop:() => serialize(stopNow),
    validatePeer:async url => (await peerTarget(url, undefined, false)).url,
    peerIdentity,
    probe:async peer => ({ready:(await post(peer,"/v1/agent-status",{}))?.ready === true}),
    send:async peer => {
      const packet = packetValue(peer.packet), ack = await post(peer,"/v1/agent-handoff",packet);
      return {accepted:ack?.accepted === true,id:ack?.id};
    },
    result:async peer => {
      const result = await post(peer,"/v1/agent-result",{id:bounded(peer.id,200)});
      if (!["pending","completed","failed"].includes(result?.status)) throw Error("Invalid agent response.");
      return {status:result.status,text:result.status === "completed" ? bounded(result.text,8000) : ""};
    },
    submitStep:async peer => delegated(peer,"/v1/delegated-step",{
      id:bounded(peer.step.id,200),goalId:bounded(peer.step.goalId,200),objective:bounded(peer.step.objective,4000),
    }),
    stepStatus:async peer => delegated(peer,"/v1/delegated-result",{id:bounded(peer.id,200)}),
    ackStep:async peer => delegated(peer,"/v1/delegated-receipt",{id:bounded(peer.id,200)}),
    cancelStep:async peer => delegated(peer,"/v1/delegated-cancel",{id:bounded(peer.id,200)}),
    rpc(action,input) {
      if (action === "snapshot") return snapshot();
      if (action === "start") return api.start(input);
      if (action === "stop") return api.stop().then(snapshot);
      throw Error("Unknown Tailscale action.");
    },
  };
  return api;
}
module.exports = {createTailnetCompanion,officialStatus,statusShape,normalizeEndpoint,packetValue};
