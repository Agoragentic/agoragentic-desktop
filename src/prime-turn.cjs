"use strict";
const { randomUUID } = require("node:crypto");
const { createPrimeAgent } = require("./prime-agent.cjs");
const supported = Object.freeze({
  "workspace.snapshot": {},
  "integrations.search": {query:{type:"string"}},
  "knowledge.search": {query:{type:"string"}},
  "knowledge.latest_brief": {},
  "connections.snapshot": {},
  "web.search": {query:{type:"string"},recency:{type:"string",enum:["day","week","month","year"]},site:{type:"string"}},
  "web.open": {url:{type:"string"}},
  "plan.premortem": {plan:{type:"string"},audience:{type:"string"},success:{type:"string"}},
  "project.shell": {projectName:{type:"string"},operation:{type:"string",enum:["list","summary"]}},
});
const READ_ONLY = new Set(["workspace.snapshot", "integrations.search", "knowledge.search", "knowledge.latest_brief", "connections.snapshot", "web.search", "web.open", "project.shell"]);
function activitySource(name, args) {
  if (name === "web.open" && typeof args?.url === "string") {
    try { const u = new URL(args.url); u.username = ""; u.password = ""; u.search = ""; u.hash = ""; return { url: u.href.slice(0, 2048) }; } catch { return undefined; }
  }
  if (name === "web.search" && typeof args?.query === "string") return { query: args.query.slice(0, 400) };
  return undefined;
}
function createPrimeTurn(resources, runnerOptions = {}) {
  const run = createPrimeAgent({...runnerOptions,resources});
  // agentTools (optional): {builtin:[names the agent may use], extra:[{wire,description,parameters,execute(args,signal)}]}
  return async ({endpoint,token,model,messages,signal,assistantTools,agentTools,onProgress,reserveTool,onToolActivity,activityRunId})=>{
    const systemPrompt=messages.filter(m=>m.role==="system").map(m=>m.content).join("\n");
    const history=messages.filter(m=>m.role==="user"||m.role==="assistant").map(m=>m.role==="user"
      ? {role:"user",content:m.content}
      : {role:"assistant",content:[{type:"text",text:m.content}],model,stopReason:"stop",usage:{}});
    const allowed=agentTools?new Set(agentTools.builtin||[]):null;
    const descriptors = assistantTools ? assistantTools.catalog().filter(t=>Object.hasOwn(supported,t.name)&&(!allowed||allowed.has(t.name))).map(t=>({
      name:t.name.replaceAll(".","_"),description:t.description,
      parameters:{type:"object",properties:supported[t.name],additionalProperties:false},
    })) : [];
    const extra=assistantTools&&agentTools?(agentTools.extra||[]).slice(0,Math.max(0,12-descriptors.length)):[];
    for(const t of extra)descriptors.push({name:t.wire,description:t.description,parameters:t.parameters&&typeof t.parameters==="object"?t.parameters:{type:"object",properties:{}}});
    const tools=[],receipts=[];
    const result = await run({endpoint,token,model,systemPrompt,messages:history,tools:descriptors,signal,onProgress,reserveTool,
      toolPolicy:{
        isReadOnly: wire => {
          const name=Object.keys(supported).find(n=>n.replaceAll(".","_")===wire);
          const custom=extra.find(t=>t.wire===wire);
          return Boolean((name&&READ_ONLY.has(name))||(custom?.host === "desktop-browser"&&custom.trustedReadOnly===true));
        },
        validateReadCheckpoint: (event, result, ledgerRow, checkpoint) => {
          const name=Object.keys(supported).find(n=>n.replaceAll(".","_")===event.name);
          const custom=extra.find(t=>t.wire===event.name);
          return ledgerRow?.state==="completed"&&ledgerRow?.name===event.name&&ledgerRow?.identity===checkpoint?.identity&&ledgerRow?.resultDigest===checkpoint?.resultDigest&&/^[a-f0-9]{64}$/.test(checkpoint?.resultDigest||"")&&Boolean((name&&READ_ONLY.has(name))||(custom?.host === "desktop-browser"&&custom.trustedReadOnly===true))&&!["unknown","failed"].includes(result?.effectStatus);
        },
      },
      toolIdentity: (wire,args) => {
        const custom=extra.find(t=>t.wire===wire);
        return custom?.host === "desktop-browser" && typeof custom.identity === "function"
          ? custom.identity(args&&typeof args==="object"?args:{})
          : null;
      },
      execute:async(wire,args,toolSignal,callId)=>{
        const custom=extra.find(t=>t.wire===wire);
        const id = typeof callId === "string" && callId ? callId : randomUUID();
        const runId = typeof activityRunId === "string" && activityRunId ? activityRunId : randomUUID();
        const name = custom ? (custom.label || wire) : Object.keys(supported).find(n=>n.replaceAll(".","_")===wire) || wire;
        const startedAt = new Date().toISOString(), started = Date.now();
        const source = activitySource(name, args);
        const activity = async (status, extraFields = {}) => {
          if (typeof onToolActivity !== "function") return;
          await onToolActivity({ id, runId, name, status, startedAt, ...(status !== "started" ? { completedAt: new Date().toISOString(), elapsedMs: Date.now() - started } : {}), ...(source ? { source } : {}), ...extraFields });
        };
        await activity("started");
        if(custom){
          try {
            const value=await custom.execute(args&&typeof args==="object"?args:{},toolSignal);
            const status = value?.needsApproval ? "awaiting-approval" : value?.isError || value?.ok === false ? "failed" : "completed";
            await activity(status);
            receipts.push({name,status,elapsedMs:Date.now()-started});
            tools.push(custom.label||wire);
            return value;
          } catch (error) {
            await activity("failed");
            throw error;
          }
        }
        const builtinName=Object.keys(supported).find(n=>n.replaceAll(".","_")===wire);
        if(!assistantTools || !builtinName || !descriptors.some(d=>d.name===wire)) { await activity("failed"); throw Error("Unknown Prime tool."); }
        const input={signal:toolSignal};
        for(const field of Object.keys(supported[builtinName]))if(typeof args?.[field]==="string")input[field]=args[field].slice(0,field==="url"?2048:400);
        try {
          const value=await assistantTools.execute(builtinName,input);
          const status = value?.needsApproval ? "awaiting-approval" : value?.isError || value?.ok === false ? "failed" : "completed";
          await activity(status);
          receipts.push({name:builtinName,status,elapsedMs:Date.now()-started});
          tools.push(builtinName);
          return value;
        } catch (error) {
          await activity("failed");
          throw error;
        }
      },
    });
    if(!result?.text?.trim())throw Error("Prime Agent returned no final answer.");
    return {text:result.text,tools,receipts,progress:result.progress,usage:result.message?.usage};
  };
}
module.exports={createPrimeTurn};
