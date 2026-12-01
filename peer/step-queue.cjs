"use strict";

const fs = require("node:fs");
const path = require("node:path");
const {createHash,randomUUID} = require("node:crypto");
const MAX_JOBS=128, MAX_PENDING=4;
const terminal=new Set(["completed","cancelled","failed"]);
const digest=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
function problem(message,statusCode){return Object.assign(Error(message),{statusCode});}

function createStepQueue({directory,run,capacity,checkMs=1500}) {
  const file=path.join(directory,"delegated-steps.json");
  fs.mkdirSync(directory,{recursive:true,mode:0o700});
  let rows=[];
  try {
    if(fs.existsSync(file))rows=JSON.parse(fs.readFileSync(file,"utf8"));
    if(!Array.isArray(rows) || rows.length>MAX_JOBS || rows.some(row=>!row?.id || !row.owner || !row.payload || !["queued","running",...terminal].includes(row.status)))
      throw Error("Invalid journal format.");
  } catch {
    // Preserve accepted work for recovery. An empty replacement would permit duplicate execution.
    const message="Delegated step journal is unreadable. Restore delegated-steps.json and restart the peer.";
    console.error(message);
    const unavailable=async()=>{throw problem(message,503);};
    return {submit:unavailable,status:unavailable,cancel:unavailable,acknowledge:unavailable,pump:async()=>{},close:async()=>{},snapshot:()=>[]};
  }
  let closed=false,busy=false,timer,active;
  function persist(next) {
    const temp=path.join(directory,randomUUID()+".tmp");
    try {
      const fd=fs.openSync(temp,"wx",0o600);
      try {fs.writeFileSync(fd,JSON.stringify(next));fs.fsyncSync(fd);} finally {fs.closeSync(fd);}
      fs.renameSync(temp,file);
      if(process.platform==="linux"){const dir=fs.openSync(directory,"r");try{fs.fsyncSync(dir);}finally{fs.closeSync(dir);}}
      rows=next;
    } finally {fs.rmSync(temp,{force:true});}
  }
  // A running inference has no external effects. Resume its original job ID on startup.
  if(rows.some(r=>r.status==="running"))persist(rows.map(r=>r.status==="running"?{...r,status:"queued"}:r));
  function update(row,changes){persist(rows.map(r=>r.id===row.id?{...r,...changes}:r));}
  function view(row){return row?{id:row.id,status:row.status,text:row.status==="completed"?row.text:"",error:row.status==="failed"?row.error:"",...(row.busyAt?{busyAt:row.busyAt}:{})}:null;}
  function later(ms=checkMs){
    if(closed || timer)return;
    timer=setTimeout(()=>{timer=null;void pump();},ms);timer.unref?.();
  }
  async function pump() {
    if(closed || busy || !rows.some(r=>r.status==="queued"))return;
    busy=true;
    try {
      const load=await capacity();
      if(closed)return;
      const row=rows.find(r=>r.status==="queued" && (!r.nextAttempt || r.nextAttempt<=Date.now()));
      if(!row || !Number.isInteger(load?.active) || load.active<0 || !Number.isInteger(load.waiting) || load.waiting<0)return;
      if(load.active || load.waiting){
        if(rows.some(r=>r.status==="queued" && !r.busyAt)){
          const at=new Date().toISOString();
          persist(rows.map(r=>r.status==="queued" && !r.busyAt?{...r,busyAt:at}:r));
        }
        // Prefer idle inference. On continuously shared servers, use an advertised free slot
        // after a short grace period. Never jump ahead of callers already in the upstream queue.
        const hasSlot=Number.isInteger(load.active_limit) && load.active<load.active_limit;
        if(load.waiting || !hasSlot || !row.busyAt || Date.now()-Date.parse(row.busyAt)<15000)return;
      }
      update(row,{status:"running",attempts:(row.attempts||0)+1,nextAttempt:null});
      active={id:row.id,controller:new AbortController()};
      try {
        const result=await run(row.payload,active.controller.signal);
        if(typeof result!=="string" || !result.trim())throw Error("Empty peer result.");
        const live=rows.find(r=>r.id===row.id);
        if(!closed && live?.status==="running")update(live,{status:"completed",text:result.trim().slice(0,8000),finishedAt:new Date().toISOString()});
      } catch {
        const live=rows.find(r=>r.id===row.id);
        if(!closed && live?.status==="running"){
          if(live.attempts<3)update(live,{status:"queued",nextAttempt:Date.now()+Math.min(30000,5000*live.attempts)});
          else update(live,{status:"failed",error:"The local inference worker could not complete the step.",finishedAt:new Date().toISOString()});
        }
      }
    }catch{
      // A health or disk error leaves the last durable entry authoritative.
    }finally{
      active=null;busy=false;
      if(!closed && rows.some(r=>r.status==="queued"))later();
    }
  }
  async function submit(input) {
    if(!input || Object.keys(input).length!==4 || !["id","goalId","owner","objective"].every(k=>typeof input[k]==="string" && input[k].trim() && input[k].length<=(k==="objective"?4000:200)))throw problem("Invalid delegated step.",400);
    const {id,goalId,objective,owner}=input;
    const payload={id,goalId,objective,owner},hash=digest(payload);
    const prior=rows.find(r=>r.id===id);
    if(prior){
      if(prior.owner!==owner || prior.hash!==hash)throw problem("Step identifier is unavailable.",409);
      return view(prior);
    }
    if(rows.filter(r=>!terminal.has(r.status)).length>=MAX_PENDING)throw problem("The Blackbox queue is full.",429);
    let next=rows;
    if(next.length>=MAX_JOBS) {
      const index=next.findIndex(r=>terminal.has(r.status) && r.acknowledged);
      if(index<0)throw problem("The Blackbox receipt store is full.",429);
      next=next.filter((_,i)=>i!==index);
    }
    const row={id,owner,payload,hash,status:"queued",createdAt:new Date().toISOString()};
    persist([...next,row]);later(0);return view(row);
  }
  async function status(id,owner){return view(rows.find(r=>r.id===id && r.owner===owner));}
  async function cancel(id,owner){
    const row=rows.find(r=>r.id===id && r.owner===owner);
    if(!row || terminal.has(row.status))return view(row);
    update(row,{status:"cancelled",finishedAt:new Date().toISOString()});
    if(active?.id===id)active.controller.abort();
    return status(id,owner);
  }
  async function acknowledge(id,owner){
    const row=rows.find(r=>r.id===id && r.owner===owner);
    if(!row)return null;
    if(!terminal.has(row.status))throw problem("Step is still active.",409);
    if(!row.acknowledged)update(row,{acknowledged:true});
    return view(row);
  }
  async function close(){
    closed=true;clearTimeout(timer);active?.controller.abort();
    if(rows.some(r=>r.status==="running"))persist(rows.map(r=>r.status==="running"?{...r,status:"queued"}:r));
  }
  later(0);
  return {submit,status,cancel,acknowledge,pump,close,snapshot:()=>rows.map(view)};
}
module.exports={createStepQueue,digest};
