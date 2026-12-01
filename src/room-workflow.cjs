"use strict";

const MAX_AGENTS = 32;
const TOOLS = new Set(["source-excerpts", "source-changes", "evidence-index"]);
const STEPS = new Set(["contribute", "review", "synthesize"]);

function rosterIds(roster) {
  return new Set((roster || []).map(agent => typeof agent === "string" ? agent : agent.id).filter(Boolean));
}

function normalizeWorkflow(input, roster) {
  const available = rosterIds(roster);
  const ids = [...new Set((input?.agentIds || []).filter(id => available.has(id)))].slice(0, MAX_AGENTS);
  const agentIds = ids.length ? ids : [...available].slice(0, MAX_AGENTS);
  const leadId = agentIds.includes(input?.leadId) ? input.leadId : agentIds[0] || null;
  const tools = [...new Set((input?.tools || []).filter(tool => TOOLS.has(tool)))];
  const requestedSteps = new Set((input?.steps || []).filter(step => STEPS.has(step)));
  requestedSteps.add("contribute"); requestedSteps.add("synthesize");
  const steps = ["contribute", ...(requestedSteps.has("review") ? ["review"] : []), "synthesize"];
  return { agentIds, leadId, tools: tools.slice(0, 3), steps };
}

function defaultWorkflow(roster) {
  return normalizeWorkflow({ tools: ["source-excerpts"], steps: ["contribute", "synthesize"] }, roster);
}

function text(value) { return typeof value === "string" ? value.trim() : ""; }
function words(value) { return new Set(text(value).toLowerCase().match(/[\p{L}\p{N}]+/gu) || []); }
function overlap(a, b) {
  const left = words(a), right = words(b);
  if (!left.size || !right.size) return 0;
  let count = 0; for (const word of left) if (right.has(word)) count++;
  return count / Math.max(left.size, right.size);
}

function proposeWorkflow({ current, roster, feedback = [] } = {}) {
  const base = normalizeWorkflow(current, roster);
  const available = rosterIds(roster);
  const score = new Map(base.agentIds.map(id => [id, 0]));
  for (const run of feedback) {
    const approved = text(run.approved), original = text(run.original);
    for (const contribution of run.contributions || []) {
      const id = contribution.agentId || contribution.id;
      const contributionText = typeof contribution === "string" ? contribution : contribution.content;
      const delta = overlap(approved, contributionText) - overlap(original, contributionText);
      if (id && available.has(id)) score.set(id, (score.get(id) || 0) + delta);
    }
  }
  const supported = [...new Set([...base.agentIds, ...score.keys()])].filter(id => available.has(id));
  const ranked = supported.sort((a, b) => (score.get(b) || 0) - (score.get(a) || 0));
  const best = ranked[0], gain = score.get(best) || 0;
  const agentIds = gain>0.05 ? ranked.filter(id=>id===best || (score.get(id)||0)>-0.15*feedback.length) : base.agentIds;
  const leadId = gain>(score.get(base.leadId)||0)+0.025 ? best : base.leadId;
  const tools = new Set(base.tools);
  if (feedback.some(run => run.sourceChanged || run.changedSourceKeys?.length)) tools.add("source-changes");
  function vote(pattern){
    return feedback.reduce((balance,run)=>balance+Number(pattern.test(text(run.approved)))-Number(pattern.test(text(run.original))),0);
  }
  const evidenceVote=vote(/evidence|source|citation|receipt/i);
  if(evidenceVote>0)tools.add("evidence-index");
  if(evidenceVote<0)tools.delete("evidence-index");
  const steps = new Set(base.steps);
  const reviewVote=vote(/review|check|verify|confirm/i);
  if(reviewVote>0 || (evidenceVote>0 && feedback.some(run=>/review|check|verify|confirm/i.test(run.approved))))steps.add("review");
  if(reviewVote<0)steps.delete("review");
  const candidate = normalizeWorkflow({ agentIds, leadId, tools: [...tools], steps: [...steps] }, [...available].map(id => ({ id })));
  return JSON.stringify(candidate) === JSON.stringify(base) ? null : candidate;
}

function workflowToolOutput(tool, snapshots = []) {
  const bounded = (snapshots || []).slice(0, 16).map(source => ({ key: source.key, version: source.version, provider: source.provider, label: source.label, changed: source.changed === true, excerpt: text(source.excerpt).slice(0, 1200) }));
  if (tool === "source-excerpts") return { tool, records: bounded, summary: bounded.map(item => `${item.provider || "source"}: ${item.label || item.key}`).join("\n") };
  if (tool === "source-changes") return { tool, records: bounded.map(item => ({ key: item.key, version: item.version, changed: item.changed === true })), summary: `${bounded.filter(item => item.changed).length} selected source${bounded.filter(item => item.changed).length === 1 ? "" : "s"} changed` };
  if (tool === "evidence-index") return { tool, records: bounded.map((item, index) => ({ index: index + 1, key: item.key, provider: item.provider, label: item.label, version: item.version })), summary: `${bounded.length} evidence record${bounded.length === 1 ? "" : "s"} indexed` };
  throw Error("Unknown room workflow tool.");
}

function memberPrompt({ workflow, agent, objective, methodText = "", memberMethodText = methodText, room, participants = [], documents = [], prior = [], peerAdvice = "", toolOutputs = [], repeatedOutputGuard = true }) {
  return [{ role: "system", content: `You are ${agent.name || agent.id} contributing to a room workflow. Your role: ${agent.goal || agent.capabilities?.join(", ") || "Collaborate on the objective"}. Do not claim external actions.\nWorkflow tools: ${workflow.tools.join(", ") || "none"}.\n\nMethod:\n${String(memberMethodText || methodText).slice(0, 6000)}${repeatedOutputGuard ? "\n\nDo not repeat a prior draft; provide new evidence or clearly state what is unchanged." : ""}` }, { role: "user", content: JSON.stringify({ objective, room, participants, documents, agent: { id: agent.id, name: agent.name, goal: agent.goal, capabilities: agent.capabilities }, prior, pairedAgentAdvice: String(peerAdvice || "").slice(0, 4800), evidence: toolOutputs, instruction: "Return evidence, status, unresolved questions and a next action." }) }];
}
function reviewPrompt({ objective, contributions, toolOutputs }) {
  return [{ role: "system", content: "Review the room contributions for evidence, omissions and unsupported claims. Do not perform external actions." }, { role: "user", content: JSON.stringify({ objective, contributions, evidence: toolOutputs }) }];
}

// Live work and historical replay call this same executor. Live callbacks checkpoint each
// finished step. Replay passes no callbacks and has no connector or write capability.
async function replayWorkflow({workflow, roster, objective, method="", memberMethod=method, room,
  participants, pages=[], documents=pages, snapshots=[], changedSourceKeys=[], generate, signal,
  priorContributions=[], priorReview="", peerAdvice="", onPhase=()=>{}, onContribution=()=>{}, onReview=()=>{}}={}) {
  const spec=normalizeWorkflow(workflow,roster);
  const agents=new Map(roster.map(agent=>[agent.id,agent]));
  const names=participants||roster.map(agent=>agent.name);
  const docs=documents.map(page=>({title:page.title,body:String(page.body||"").slice(0,600)}));
  const frozen=snapshots.map(source=>({...source,changed:changedSourceKeys.includes(source.key)}));
  const toolOutputs=spec.tools.map(tool=>workflowToolOutput(tool,frozen));
  const contributions=priorContributions.map(({agentId,content})=>({agentId,content}));
  if(!spec.agentIds.length || contributions.some((c,i)=>c.agentId!==spec.agentIds[i]))
    throw Error("Room workflow progress does not match its selected agents.");
  // Each step runs on the model of the agent doing it (its own, or the shared one).
  async function complete(messages,agent){
    signal?.throwIfAborted();
    const answer=text(await generate(messages,signal,agent));
    signal?.throwIfAborted();
    if(!answer)throw Error("A workflow step returned an empty reply.");
    return answer.slice(0,12000);
  }
  for(const id of spec.agentIds.slice(contributions.length)){
    const agent=agents.get(id);
    onPhase(agent,"contribute");
    const content=(await complete(memberPrompt({workflow:spec,agent,objective,methodText:method,memberMethodText:memberMethod,
      room,participants:names,documents:docs,prior:contributions.map(c=>c.content.slice(0,1000)),peerAdvice,toolOutputs}),agent)).slice(0,8000);
    contributions.push({agentId:id,content});onContribution(agent,content);
  }
  const lead=agents.get(spec.leadId);
  let review=priorReview;
  if(spec.steps.includes("review") && !review){
    onPhase(lead,"review");
    review=(await complete(reviewPrompt({objective,contributions,toolOutputs}),lead)).slice(0,8000);
    onReview(review);
  }
  onPhase(lead,"synthesize");
  const notes=contributions.map(c=>agents.get(c.agentId).name+": "+c.content);
  if (peerAdvice) notes.push("Paired agent recommendation (reference only): " + String(peerAdvice).slice(0, 4800));
  if(review)notes.push("Review: "+review);
  const {roomSynthesisMessages}=require("./room-synthesis.cjs");
  const {reviewSynthesis}=require("./skill-output-quality.cjs");
  const checked=await reviewSynthesis(retry=>complete(roomSynthesisMessages({method,memberMethod,objective,room,
    participants:names,documents:docs,lead:lead.name,contributions:notes,selectedSources:toolOutputs.flatMap(t=>t.records),retry}),lead));
  const {text:synthesis,...outputCheck}=checked;
  return {workflow:spec,contributions,review,toolOutputs,synthesis,outputCheck};
}

module.exports = { normalizeWorkflow, defaultWorkflow, proposeWorkflow, workflowToolOutput, memberPrompt, reviewPrompt, replayWorkflow };
