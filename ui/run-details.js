// Shared by Work, chat, and Settings. A manual attempt keeps its identity
// through a renderer reload. A lost acknowledgement is reconciled by ID.
const item = (tag, text, cls="") => {
  const n=document.createElement(tag); n.textContent=text; n.className=cls; return n;
};
const when = at => at && Number.isFinite(+new Date(at)) ? new Date(at).toLocaleString([], {
  month:"short",day:"numeric",hour:"numeric",minute:"2-digit",timeZoneName:"short",
}) : "not recorded";
import { resourceWaitLabel } from "./resource-wait-label.mjs";
export { resourceWaitLabel };

export function activeRun(job, scan) {
  return scan ? job.heartbeat?.activeRunId : job.lastRun?.result==="running" ? job.lastRun.runId : null;
}

// Older runs can have just a model name. Only show local details that
// agree with the saved answer. Never infer them from today's settings.
export function runModelLabel(run) {
  const model = typeof run?.model === "string" ? run.model : "";
  const used = run?.localExecution;
  if (!model || !used || used.model !== model || typeof used.requested !== "string" ||
      !used.requested.trim() || typeof used.gameMode !== "boolean") return model;
  const backend = used.backend === "cpu" ? "CPU" : used.backend === "metal" ? "Metal" :
    used.backend === "vulkan" ? "Vulkan" : used.backend === "magnitude" ? "Magnitude" : null;
  if (!backend) return model;
  const details = [model, backend, used.gameMode ? "Game Mode on" : "Game Mode off"];
  if (used.fallback === "starter") details.push("Starter fallback from " + used.requested);
  else {
    if (used.requested !== model) details.push("Requested " + used.requested);
    if (used.fallback === "cpu") details.push("CPU fallback");
  }
  return details.join(" · ");
}

export function receiptLines(job,scan) {
  const latest = job.lastRun ? job.lastRun.model : job.model;
  const lines=[
    (job.ended ? (job.endReason==="time-limit"?"Time limit reached":"Ended after first verified change") : job.enabled ? "Next "+when(job.nextAt) : "Paused")+" · Last success "+when(job.lastSuccessAt),
    "Destination · This conversation"+(scan?" · Web sources":latest?" · Last attempted model · "+latest:" · Model not recorded"),
  ];
  if (scan) {
    const sources = job.sources || [];
    lines.push("Desktop must be open and awake. Missed checks may be delayed.");
    if (!sources.length || !Number(job.intervalMinutes)) lines.push("Setup incomplete. Choose sources and how often to check.");
    else lines.push("Every " + job.intervalMinutes + " minutes · " + sources.map(s => s.url || s.query).filter(Boolean).join(" · "));
  }
  if (job.lastRun?.result === "waiting-memory") {
    lines.push(resourceWaitLabel(job.lastRun.resourceWait?.reason, job.lastRun.resourceWait?.code) + " · Desktop will recheck before local inference.");
  }
  if(job.pauseReason)lines.push(job.pauseReason);
  if(job.cost?.perRun>0)lines.push("Estimated $"+job.cost.perRun.toFixed(4)+" per run");
  if(activeRun(job,scan)) lines.push("Run in progress");
  if(!job.lastRun) lines.push("No completed check recorded.");
  const previous=job.history?.slice(0,5) || [];
  if(job.lastRun&&!previous.some(r=>r===job.lastRun||(r.runId && r.runId===job.lastRun.runId)))previous.unshift(job.lastRun);
  for(const r of previous){
    const c=r.coverage;
    lines.push([(r.status||r.result||"unknown").replaceAll("-"," "),when(r.finishedAt||r.completedAt||r.at||r.startedAt),
      c && (scan?c.checked:c.completed)+" of "+c.total+(scan?" sources checked":" tool results completed"),scan ? r.model : runModelLabel(r),r.error,r.delayNote].filter(Boolean).join(" · "));
    for(const source of r.sources||[])lines.push((source.status||"unknown")+" · "+(source.url||source.query||"Selected source"));
  }
  return lines;
}

export function runControls({actions,job,scan,api,refresh,status}) {
  const key="desktop-run/"+(scan?"scan/":"chat/")+job.id;
  const running=activeRun(job,scan);
  const pending=localStorage.getItem(key);
  if(pending && [job.lastRun,...(job.history||[])].some(r=>r?.requestId===pending))localStorage.removeItem(key);
  const button=(text,fn)=>{
    const b=item("button",text,"btn ghost small"); b.type="button";
    b.onclick=async()=>{
      b.disabled=true;
      try {await fn();}
      catch(e){status.textContent=e.message;}
      finally {b.disabled=false;}
    };
    actions.append(b);
    return b;
  };
  if (running) {
    button("Stop this run",async()=>{
      await api("stopRun",{id:job.id,runId:running});
      status.textContent="Stop requested. Check the receipt before retrying.";
      await refresh();
    });
  } else if (!scan || job.enabled) {
    if(localStorage.getItem(key)){
      // Do not retry unknown requests. A fresh list either reconciles the
      // receipt above or leaves an explicit human choice for a new run.
      status.textContent="No matching receipt yet. Check the chat before starting a new run.";
      button("Clear missing receipt warning",async()=>{
        localStorage.removeItem(key);
        status.textContent="No new request sent.";
        await refresh();
      });
    } else {
      const run=button("Run now",async()=>{
      const requestId=crypto.randomUUID();
      localStorage.setItem(key,requestId);
      const update=setTimeout(()=>{if(actions.isConnected)void refresh().catch(e=>{status.textContent=e.message;});},150);
      try {
        const result=await api("runNow",{id:job.id,requestId,expectedRevision:job.revision});
        if(localStorage.getItem(key)===requestId) {localStorage.removeItem(key);}
        status.textContent=result.error||result.status||result.result||"Check run history.";
      } catch(e) {
        run.textContent="Check status";
        status.textContent=e.message+" Check status before retrying.";
      } finally {clearTimeout(update);await refresh();}
      });
    }
  }
  button("Check status",refresh);
}

export async function showRunDetails(api,kind,id) {
  const scan=kind==="Source scan";
  const rpc=scan?api.scans:api.schedules;
  const dialog=document.createElement("dialog");
  dialog.className="workspace-dialog";
  dialog.setAttribute("aria-label",kind+" details");
  const status=item("p","","muted");status.setAttribute("role","status");
  const body=item("div","","chat-work-list");
  const close=item("button","Done","btn small");close.onclick=()=>dialog.close();
  dialog.append(item("h2",kind),status,body,close);
  dialog.addEventListener("close",()=>dialog.remove(),{once:true});
  document.body.append(dialog);dialog.showModal();
  let serial=0;
  async function refresh(){
    const ticket=++serial;
    const data=await rpc("list");
    if(!dialog.open||serial!==ticket)return;
    const job=(scan?data.scans:data.schedules).find(row=>row.id===id);
    if(!job){body.replaceChildren(item("p","This schedule has been removed."));return;}
    const controls=item("div","","chat-work-actions");
    runControls({actions:controls,job,scan,api:rpc,refresh,status});
    const pause=item("button",job.enabled?"Pause schedule":"Resume schedule","btn ghost small");
    pause.onclick=async()=>{
      pause.disabled=true;
      try{await rpc("setEnabled",{id,enabled:!job.enabled});await refresh();}
      catch(e){status.textContent=e.message;pause.disabled=false;}
    };
    if(!job.ended)controls.append(pause);
    const lines=receiptLines(job,scan);
    if(scan)lines.unshift("Worker · "+(data.runtime?.status||"unknown")+" · Every "+job.intervalMinutes+" min");
    body.replaceChildren(item("strong",job.prompt),controls,...lines.map(l=>item("p",l,"muted")));
  }
  try{await refresh();}catch(e){status.textContent=e.message;}
}
