"use strict";

const crypto = require("node:crypto");

const CADENCE = Object.freeze({
  daily: 24 * 60 * 60 * 1000,
  weekly: 7 * 24 * 60 * 60 * 1000,
});
const MAX_HISTORY = 20;

const clone = (value) => JSON.parse(JSON.stringify(value));
const id = (prefix) => prefix + "_" + crypto.randomUUID();
const stamp = (clock) => new Date(clock()).toISOString();

function createGoalRoutines({
  getState,
  updateState,
  runGoal,
  now = Date.now,
  maxHistory = MAX_HISTORY,
} = {}) {
  if (typeof getState !== "function" || typeof updateState !== "function")
    throw new TypeError("getState and updateState are required.");
  if (typeof runGoal !== "function")
    throw new TypeError("runGoal is required.");
  const active = new Set();
  let closing=false;

  function ensure(state) {
    if (!Array.isArray(state.goalRoutines)) state.goalRoutines = [];
    return state.goalRoutines;
  }
  function read() {
    return ensure(getState() || {});
  }
  function find(routineId) {
    const routine = read().find((item) => item.id === routineId);
    if (!routine) throw new Error("Unknown goal routine.");
    return routine;
  }
  function goalFor(state, goalId) {
    const goal = (state.primeGoals || []).find((item) => item.id === goalId);
    if (!goal) throw new Error("Choose an existing Prime goal.");
    if (goal.status !== "complete" || goal.checkpoint?.stage !== "verified")
      throw new Error("Only a completed, verified Prime goal can repeat.");
    return goal;
  }
  function write(mutator) {
    return updateState((state) => mutator(ensure(state), state));
  }
  function advance(routine, from) {
    const interval = CADENCE[routine.cadence];
    let next = Number(from);
    do next += interval;
    while (next <= now());
    return next;
  }
  function archive(item,record){
    item.history=[record,...(item.history||[])].slice(0,maxHistory);
    item.lastRun=null;item.updatedAt=stamp(now);
  }
  function recover(){
    if(!read().some(r=>r.lastRun?.status==="running"))return;
    write((items,state)=>{
      for(const item of items){
        const last=item.lastRun;
        if(last?.status!=="running")continue;
        const verified=state.primeGoals?.find(g=>g.scheduleRunId===last.id && g.status==="complete" && g.checkpoint?.stage==="verified");
        if(verified){
          archive(item,{...last,status:"complete",finishedAt:stamp(now),result:{id:verified.id,status:"complete"}});
        }else{
          archive(item,{...last,status:"interrupted",finishedAt:stamp(now),reason:"Desktop closed during this run."});
          const slot=Date.parse(last.scheduledAt);
          if(item.enabled && !last.retry && Number.isFinite(slot))item.retrySlot=slot;
        }
      }
    });
  }
  recover();

  async function execute(routineId) {
    if(closing || active.has(routineId))return;
    const routine=find(routineId);
    const retry=Number.isFinite(routine.retrySlot);
    if(!routine.enabled || routine.lastRun || (!retry && routine.nextRunAt>now()))return;
    const goal=goalFor(getState(),routine.goalId);
    const slot=retry?routine.retrySlot:routine.nextRunAt;
    const run={id:id("goal-run"),status:"running",goalId:goal.id,startedAt:stamp(now),scheduledAt:new Date(slot).toISOString(),retry};
    write(items=>{
      const item=items.find(r=>r.id===routineId);
      item.lastRun=run;delete item.retrySlot;
      item.nextRunAt=advance(item,slot);item.updatedAt=stamp(now);
    });
    active.add(routineId);
    let result;
    try {
      const done=await runGoal(goal.goal,{routineId,runId:run.id,scheduled:true});
      result=done?.status==="complete"?{status:"complete",result:{id:done.id,status:done.status}}:{status:"failed",reason:"The repeated goal did not complete verification."};
    }catch(e){result={status:"failed",reason:String(e?.message||e).slice(0,400)};}
    finally{active.delete(routineId);}
    if(closing)return;
    return write(items=>{
      const item=items.find(r=>r.id===routineId);
      if(item?.lastRun?.id!==run.id)return;
      const row={...run,...result,finishedAt:stamp(now)};archive(item,row);return row;
    });
  }
  async function tick(){
    if(closing)return [];
    const due=read().filter(r=>r.enabled && !r.lastRun && (Number.isFinite(r.retrySlot)||r.nextRunAt<=now()));
    const results=[];
    for(const item of due){if(closing)break;results.push(await execute(item.id));}
    return results;
  }
  function schedule(goalId, cadence) {
    if (!Object.hasOwn(CADENCE, cadence)) throw new Error("Choose daily or weekly.");
    const goal = goalFor(getState(), goalId);
    return write((items) => {
      const existing = items.find((item) => item.goalId === goal.id);
      if (existing) {
        delete existing.retrySlot;
        existing.cadence = cadence;
        existing.enabled = true;
        existing.nextRunAt = now() + CADENCE[cadence];
        existing.updatedAt = stamp(now);
        return clone(existing);
      }
      const routine = { id: id("goal-routine"), goalId: goal.id, goal: goal.goal, cadence, enabled: true, createdAt: stamp(now), updatedAt: stamp(now), nextRunAt: now() + CADENCE[cadence], lastRun: null, history: [] };
      items.unshift(routine);
      return clone(routine);
    });
  }
  function turnOff(routineId) {
    return write((items) => {
      const routine = items.find((item) => item.id === routineId);
      if (!routine) throw new Error("Unknown goal routine.");
      routine.enabled = false;
      delete routine.retrySlot;
      routine.updatedAt = stamp(now);
      return clone(routine);
    });
  }
  function snapshot() {
    return clone(read());
  }
  function rpc(action, payload = {}) {
    if (action === "snapshot") return snapshot();
    if (action === "schedule") return schedule(payload.goalId, payload.cadence);
    if (action === "turnOff") return turnOff(payload.routineId);
    if (action === "tick") return tick();
    throw new Error("Unknown goal routine action.");
  }
  return { rpc, snapshot, tick, close:()=>{closing=true;recover();} };
}

module.exports = { CADENCE, createGoalRoutines };
