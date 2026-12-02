"use strict";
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
function createPrimeTurn(resources, runnerOptions = {}) {
  const run = createPrimeAgent({...runnerOptions,resources});
  // agentTools (optional): {builtin:[names the agent may use], extra:[{wire,description,parameters,execute(args,signal)}]}
  return async ({endpoint,token,model,messages,signal,assistantTools,agentTools,onProgress,reserveTool})=>{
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
      execute:async(wire,args,toolSignal)=>{
        const custom=extra.find(t=>t.wire===wire);
        if(custom){
          const start=Date.now();
          const value=await custom.execute(args&&typeof args==="object"?args:{},toolSignal);
          receipts.push({name:custom.label||wire,status:value?.needsApproval?"awaiting-approval":"completed",elapsedMs:Date.now()-start});
          tools.push(custom.label||wire);
          return value;
        }
        const name=Object.keys(supported).find(n=>n.replaceAll(".","_")===wire);
        if(!assistantTools || !name || !descriptors.some(d=>d.name===wire))throw Error("Unknown Prime tool.");
        const input={signal:toolSignal};
        for(const field of Object.keys(supported[name]))if(typeof args?.[field]==="string")input[field]=args[field].slice(0,field==="url"?2048:400);
        const start=Date.now();
        const value=await assistantTools.execute(name,input);
        receipts.push({name,status:"completed",elapsedMs:Date.now()-start});
        tools.push(name);
        return value;
      },
    });
    if(!result?.text?.trim())throw Error("Prime Agent returned no final answer.");
    return {text:result.text,tools,receipts,progress:result.progress,usage:result.message?.usage};
  };
}
module.exports={createPrimeTurn};
