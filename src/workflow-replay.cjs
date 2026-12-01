"use strict";
const {defaultWorkflow, normalizeWorkflow, proposeWorkflow, replayWorkflow} = require("./room-workflow.cjs");
const {dimensions, scoreComparison} = require("./skill-replay.cjs");

// Train from confirmed edits. Only the grader receives the held-out original and approved text.
async function evaluateWorkflowReplay({skill, train, holdout, method, generate, signal}) {
  const roster = skill.memberAgentIds;
  const previous = normalizeWorkflow(skill.workflow || defaultWorkflow(roster), roster);
  const training = train.filter(item => item.workflowInput);
  const cases = holdout.filter(item => item.workflowInput);
  if (!training.length || cases.filter(item => !item.regressionOnly).length < 2 ||
      holdout.some(item => item.regressionOnly && !item.workflowInput)) return null;
  const candidate = proposeWorkflow({current: previous, roster, feedback: training});
  if (!candidate) return null;
  const rows = [], traces = [];
  for (const [index, item] of cases.entries()) {
    const row = {id: item.id, provider: item.provider, regressionOnly: Boolean(item.regressionOnly)};
    const trace = {runId: item.id, sources: item.workflowInput.snapshots.map(({key, version}) => ({key, version}))};
    for (const side of index % 2 ? ["candidate", "baseline"] : ["baseline", "candidate"]) {
      signal?.throwIfAborted();
      const result = await replayWorkflow({...item.workflowInput, objective: item.objective,
        workflow: side === "candidate" ? candidate : previous, method, memberMethod: skill.method.memberText ?? skill.method.text,
        // Advice is frozen on the completed run and is reused by both arms; replay never contacts the peer.
        peerAdvice: item.peerAdvice || "",
        generate, signal});
      signal?.throwIfAborted();
      row[side] = dimensions(result.synthesis, item);
      trace[side] = {leadId: result.workflow.leadId, agents: result.contributions.map(c => c.agentId),
        tools: result.toolOutputs.map(t => t.tool), steps: result.workflow.steps};
    }
    rows.push(row);
    traces.push(trace);
  }
  const comparison = scoreComparison(rows);
  return {...comparison, reason: comparison.reason.replace(/proposed method/g,"proposed workflow"),
    previous, candidate, traces,
    agents: Object.fromEntries(training[0].workflowInput.roster.map(agent => [agent.id, agent.name || agent.id]))};
}
module.exports = {evaluateWorkflowReplay};
