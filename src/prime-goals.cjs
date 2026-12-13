"use strict";
const {randomUUID}=require("node:crypto");
const path=require("node:path");
const {openAccounting}=require("./goal-accounting.cjs");

function createPrimeGoals({getState,updateState,runTeam,evaluate,verifyReceipt,now=Date.now,sidecarPath,usageTask=null}) {
  const binary=sidecarPath||path.join(__dirname,"..","vendor","prime","agoragentic-prime-sidecar"+(process.platform==="win32"?".exe":""));
  const active=new Map();
  const snapshot=()=>getState().primeGoals||[];
  const find=id=>{const row=snapshot().find(g=>g.id===id);if(!row)throw Error("Unknown goal.");return row;};
  const patch=(id,fields)=>updateState(s=>{
    const row=s.primeGoals?.find(g=>g.id===id);
    if(!row||row.status!=="running")return row;
    Object.assign(row,fields,{updatedAt:now()});return row;
  });
  for(const row of snapshot())if(row.status==="running")patch(row.id,{status:"interrupted",reason:"Desktop restarted."});
  function stop(id) {
    const current=find(id);
    if(current.status!=="running")return current;
    const row=patch(id,{status:"stopped",reason:"Stopped by operator."});
    active.get(id)?.abort(Error("Goal stopped."));
    return row;
  }
  function launch(goal,options={}) {
    const objective=String(goal||"").trim();
    if(!objective||objective.length>4000)throw Error("Enter a goal of up to 4,000 characters.");
    if(active.size>=2)throw Error("Two goals are already running.");
    const controller=new AbortController(),id=randomUUID();
    const timeout=Math.max(1000,Math.min(1800000,options.timeoutMs||1800000));
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(timeout),...(options.signal?[options.signal]:[])]);
    signal.throwIfAborted();
    active.set(id,controller);
    const row={id,goal:objective,status:"running",startedAt:now(),updatedAt:now(),children:[],attempts:0,resumedFrom:options.resumedFrom||null,...(options.scheduleRunId?{scheduleRunId:options.scheduleRunId}:{})};
    updateState(s=>{
      const pinned=new Set((s.goalRoutines||[]).filter(r=>r.enabled).map(r=>r.goalId));
      const rows=s.primeGoals||[];
      s.primeGoals=[...rows.filter(g=>g.status==="running"||pinned.has(g.id)),...rows.filter(g=>g.status!=="running"&&!pinned.has(g.id)).slice(-60),row];
    });
    const completion=usageTask
      ? startBudgeted()
      : execute();
    async function startBudgeted(){
      try {
        return await usageTask(options.scheduleRunId ? "routines" : "primeGoals", execute, "goal:"+id);
      } catch(error) {
        // A malformed cap can reject before execute() enters its own finally.
        if(active.delete(id))patch(id,{status:"failed",reason:String(error.message).slice(0,400)});
        throw error;
      }
    }
    async function execute(){
      let accounting;
      try{
        accounting=openAccounting(binary,signal);
        const record=(command,fields={})=>accounting.request({command,run_id:id,...fields});
        await record("start",{goal:objective,max_steps:12,max_tokens:80000,timeout_ms:timeout});
        let feedback=options.resumeSummary||"";
        for(let attempt=1;attempt<=2;attempt++){
          signal.throwIfAborted();
          patch(id,{attempts:attempt,checkpoint:{stage:"delegating",at:now()}});
          const result=await runTeam({...options,goal:objective,feedback,receiptKey:options.receiptKey||id,signal,onChild:child=>{
            if(signal.aborted||find(id).status!=="running")return;
            const children=find(id).children.filter(x=>x.id!==child.id).concat(child).slice(-12);
            patch(id,{children});options.onChild?.(child);
          }});
          signal.throwIfAborted();
          if(!result?.children?.length)throw Error("Missing child receipts.");
          const ids=new Set();
          for(const c of result.children){
            if(!c.id||ids.has(c.id)||c.status!=="completed"||!c.output?.trim()||(verifyReceipt&&!verifyReceipt(c)))
              throw Error("Incomplete child receipt.");
            ids.add(c.id);
            await record("child_result",{id:c.id,status:c.status,exit_code:0,summary:c.output.slice(0,800)});
          }
          patch(id,{children:result.children,report:result.report,review:result.review,sources:result.citedSources||[],checkpoint:{stage:"reviewing",at:now()}});
          await record("checkpoint",{summary:"Received "+ids.size+" child receipts."});
          const verdict=await evaluate({...result,goal:objective,attempt,signal,evidence:options.evidence||[]});
          signal.throwIfAborted();
          const done=verdict?.passed===true&&verdict?.grounded===true;
          const receipt=await record("turn",{terminal:done,token_delta:Math.ceil(result.children.reduce((sum,c)=>sum+c.output.length,0)/2)});
          if(receipt.status==="budget_limited")throw Error("Prime goal reached its "+receipt.reason+" budget.");
          if(done&&receipt.status==="complete")
            return patch(id,{status:"complete",reason:"Verified workspace deliverable.",checkpoint:{stage:"verified",at:now()},accounting:{steps:receipt.steps,estimatedOutputTokens:receipt.tokens},fallback:result.fallback,model:result.model,planSource:result.planSource});
          feedback=String(verdict?.reason||"Provide evidence for the requested deliverable.").slice(0,450);
          if(attempt===2||verdict?.retryable===false)throw Error(feedback);
          patch(id,{checkpoint:{stage:"revising",summary:feedback,at:now()}});
        }
      }catch(error){patch(id,{status:signal.aborted&&controller.signal.aborted?"stopped":"failed",reason:String(error.message).slice(0,400)});throw error;}
      finally{accounting?.close();active.delete(id);}
    }
    return {row,completion};
  }
  function rpc(action,p={}){
    if(action==="snapshot")return snapshot();
    if(action==="get")return find(p.id);
    if(action==="stop")return stop(p.id);
    if(action==="checkpoint"){
      if(find(p.id).status!=="running")throw Error("Terminal goal cannot be checkpointed.");
      return patch(p.id,{checkpoint:{stage:"operator",summary:String(p.summary||"").slice(0,400),at:now()}});
    }
    throw Error("Unknown goal action.");
  }
  return {launch,run:(goal,options)=>launch(goal,options).completion,rpc,snapshot,close:()=>{for(const id of active.keys())stop(id);}};
}
module.exports={createPrimeGoals};
