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
const ERROR_CATEGORIES = new Set(["network", "timeout", "validation", "permission", "unavailable", "cancelled", "tool", "approval"]);
function safeToolText(value, fallback) {
  const text = String(value || fallback || "Tool failed.")
    .replace(/bearer\s+[a-z0-9._~+/=-]+/gi, "Bearer [redacted]")
    .replace(/(["']?(?:token|password|secret|api[_-]?key|authorization)["']?)\s*[:=]\s*["']?[^\s,;"']+["']?/gi, "$1=[redacted]")
    .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{12,}|github_pat_[A-Za-z0-9_]{12,})\b/g, "[redacted]")
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, "$1[redacted]@")
    .slice(0, 240);
  return text || fallback || "Tool failed.";
}
function toolFailure(name, error, readOnly, elapsedMs) {
  const reason = safeToolText(error?.reason || error?.message, readOnly ? "Read-only tool failed." : "Tool outcome is unknown; do not retry automatically.");
  const category = ERROR_CATEGORIES.has(String(error?.category || "")) ? String(error.category) : (error?.name === "AbortError" ? "cancelled" : "tool");
  const retryable = Boolean(readOnly && error?.retryable === true && category !== "cancelled");
  const status = readOnly ? "failed" : "unknown";
  return { result: { isError: true, effectStatus: status, error: reason, reason, category, retryable }, receipt: { name, status, reason, category, retryable, elapsedMs } };
}
function toolReceipt(name, value, elapsedMs) {
  const effectStatus = String(value?.effectStatus || "");
  const failed = value?.isError || value?.ok === false || ["failed", "unknown"].includes(effectStatus);
  const awaitingExternalApproval = effectStatus === "awaiting-external-approval" || value?.status === "approval_required";
  const status = failed ? (effectStatus === "unknown" ? "unknown" : "failed") : value?.needsApproval || awaitingExternalApproval ? "awaiting-approval" : "completed";
  const category = ERROR_CATEGORIES.has(String(value?.category || "")) ? String(value.category) : (value?.needsApproval || awaitingExternalApproval ? "approval" : failed ? "tool" : "success");
  const reason = failed ? safeToolText(value?.reason || value?.error, "Tool failed.") : value?.needsApproval || awaitingExternalApproval ? safeToolText(value?.message || value?.reason, "Approval required.") : null;
  return { name, status, reason, category, retryable: Boolean(failed && value?.retryable === true && status === "failed"), elapsedMs };
}
function customReadOnly(custom, args) {
  return Boolean(custom?.trustedReadOnly === true || custom?.isReadOnly === true || (typeof custom?.isReadOnly === "function" && custom.isReadOnly(args)));
}
function createPrimeTurn(resources, runnerOptions = {}) {
  const run = createPrimeAgent({...runnerOptions,resources});
  // agentTools (optional): {builtin:[names the agent may use], extra:[{wire,description,parameters,execute(args,signal)}]}
  return async ({endpoint,token,model,messages,signal,assistantTools,agentTools,onProgress,reserveTool,onToolActivity,activityRunId,riskFork,agentId,conversationId,approvalId})=>{
    const systemPrompt=messages.filter(m=>m.role==="system").map(m=>m.content).join("\n") + "\nA tool failure is not an empty result: report the failure explicitly, never invent a successful result, and never claim monitoring or a write completed without its receipt.";
    const history=messages.filter(m=>m.role==="user"||m.role==="assistant").map(m=>m.role==="user"
      ? {role:"user",content:m.content}
      : {role:"assistant",content:[{type:"text",text:m.content}],model,stopReason:"stop",usage:{}});
    const allowed=agentTools?new Set(agentTools.builtin||[]):null;
    const descriptors = assistantTools ? assistantTools.catalog().filter(t=>Object.hasOwn(supported,t.name)&&(!allowed||allowed.has(t.name))).map(t=>({
      name:t.name.replaceAll(".","_"),description:t.description,
      parameters:{type:"object",properties:supported[t.name],additionalProperties:false},
    })) : [];
    const pool=assistantTools&&agentTools ? agentTools.extra||[] : [];
    const slots=Math.max(0,12-descriptors.length);
    const search=pool.find(t=>t.discovery && t.wire==="tools_search");
    const request=history.findLast(m=>m.role==="user")?.content;
    const extra=search?.directFor && slots>=2
      ? [...search.directFor(typeof request==="string"?request:"",slots-2), ...pool.filter(t=>t.discovery)]
      : pool.slice(0,slots);
    for(const t of extra)descriptors.push({name:t.wire,description:t.description,parameters:t.parameters&&typeof t.parameters==="object"?t.parameters:{type:"object",properties:{}}});
    const tools=[],receipts=[], readCalls=new Set();
    const result = await run({endpoint,token,model,systemPrompt,messages:history,tools:descriptors,signal,onProgress,reserveTool,
      toolPolicy:{
        isReadOnly: (wire,args) => {
          const name=Object.keys(supported).find(n=>n.replaceAll(".","_")===wire);
          const custom=extra.find(t=>t.wire===wire);
          return Boolean((name&&READ_ONLY.has(name))||customReadOnly(custom,args));
        },
        validateReadCheckpoint: (event, result, ledgerRow, checkpoint) => {
          const name=Object.keys(supported).find(n=>n.replaceAll(".","_")===event.name);
          const custom=extra.find(t=>t.wire===event.name);
          return ledgerRow?.state==="completed"&&ledgerRow?.name===event.name&&ledgerRow?.identity===checkpoint?.identity&&ledgerRow?.resultDigest===checkpoint?.resultDigest&&/^[a-f0-9]{64}$/.test(checkpoint?.resultDigest||"")&&Boolean((name&&READ_ONLY.has(name))||customReadOnly(custom,event.arguments))&&!["unknown","failed"].includes(result?.effectStatus);
        },
      },
      toolIdentity: (wire,args) => {
        const custom=extra.find(t=>t.wire===wire);
        return custom?.host === "desktop-browser" && typeof custom.identity === "function"
          ? custom.identity(args&&typeof args==="object"?args:{})
          : custom && typeof custom.identity === "function" ? custom.identity(args&&typeof args==="object"?args:{}) : null;
      },
      execute:async(wire,args,toolSignal,callId)=>{
        const custom=extra.find(t=>t.wire===wire);
        const id = typeof callId === "string" && callId ? callId : randomUUID();
        const runId = typeof activityRunId === "string" && activityRunId ? activityRunId : randomUUID();
        const name = custom ? (typeof custom.resolveName === "function" ? custom.resolveName(args) : custom.label || wire) : Object.keys(supported).find(n=>n.replaceAll(".","_")===wire) || wire;
        const startedAt = new Date().toISOString(), started = Date.now();
        const source = activitySource(name, args);
        const activity = async (status, extraFields = {}) => {
          if (typeof onToolActivity !== "function") return;
          await onToolActivity({ id, runId, name, status, startedAt, ...(status !== "started" ? { completedAt: new Date().toISOString(), elapsedMs: Date.now() - started } : {}), ...(source ? { source } : {}), ...extraFields });
        };
        await activity("started");
        if(custom){
          if (customReadOnly(custom,args)) readCalls.add(id);
          try {
            // Custom agent tools execute through their owning module gates
            // (browser, MCP connector, marketplace, x402). Do not double-gate a
            // wire name this registry does not classify.
            const value=await custom.execute(args&&typeof args==="object"?args:{},toolSignal);
            const receipt = toolReceipt(name, value, Date.now() - started);
            await activity(receipt.status, { reason: receipt.reason, category: receipt.category, retryable: receipt.retryable });
            receipts.push({...receipt, callId:id});
            tools.push(name);
            return value;
          } catch (error) {
            if (toolSignal.aborted) throw error;
            const failed = toolFailure(name, error, customReadOnly(custom,args), Date.now() - started);
            await activity(failed.receipt.status, { reason: failed.receipt.reason, category: failed.receipt.category, retryable: failed.receipt.retryable });
            receipts.push({...failed.receipt, callId:id}); tools.push(name);
            return failed.result;
          }
        }
        const builtinName=Object.keys(supported).find(n=>n.replaceAll(".","_")===wire);
        if(!assistantTools || !builtinName || !descriptors.some(d=>d.name===wire)) { await activity("failed"); throw Error("Unknown Prime tool."); }
        const input={signal:toolSignal};
        for(const field of Object.keys(supported[builtinName]))if(typeof args?.[field]==="string")input[field]=args[field].slice(0,field==="url"?2048:400);
        try {
          if (riskFork) await riskFork.authorize({ route: "agent.tool", tool: builtinName, args: input, identity: { agentId, conversationId, runId: activityRunId, approvalId } });
          const value=await assistantTools.execute(builtinName,input,{agentId,conversationId,runId:activityRunId,approvalId});
          const receipt = toolReceipt(builtinName, value, Date.now() - started);
          await activity(receipt.status, { reason: receipt.reason, category: receipt.category, retryable: receipt.retryable });
          receipts.push({...receipt, callId:id});
          tools.push(builtinName);
          return value;
        } catch (error) {
          if (toolSignal.aborted) throw error;
          const failed = toolFailure(builtinName, error, READ_ONLY.has(builtinName), Date.now() - started);
          await activity(failed.receipt.status, { reason: failed.receipt.reason, category: failed.receipt.category, retryable: failed.receipt.retryable });
          receipts.push({...failed.receipt, callId:id}); tools.push(builtinName);
          return failed.result;
        }
      },
    });
    if(!result?.text?.trim())throw Error("Prime Agent returned no final answer.");
    const durableReceipts = receipts.map(receipt => {
      const row = result.progress?.receipts?.find(item => item.id === receipt.callId);
      const readOnly = READ_ONLY.has(receipt.name) || readCalls.has(receipt.callId);
      return row?.identity && !readOnly ? {...receipt,identity:row.identity} : receipt;
    });
    return {text:result.text,tools,receipts:durableReceipts,progress:result.progress,usage:result.message?.usage};
  };
}
module.exports={createPrimeTurn};
