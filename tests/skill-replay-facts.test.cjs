"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {dimensions,scoreComparison}=require("../src/skill-replay.cjs");

const item=(approved)=>({approved,original:"Pending.",id:"fact",objective:"Check the supplied facts",provider:"fixture",context:["fixture evidence"]});
const facts=(answer,approved)=>dimensions(answer,item(approved)).factual;

test("critical fields accept exact structured values",()=>{
  const result=facts(
    "Owner: Avery\nDue: Monday\nStatus: approved\nPayment: paid\nValidity: valid\nSources: S8",
    "Owner: Avery\nDue: Monday\nStatus: approved\nPayment: paid\nValidity: valid\nSources: S8",
  );
  assert.equal(result.pass,true);
});

test("critical fields reject six known false positives",()=>{
  const cases=[
    ["Owner: unknown","Owner: Pax"],
    ["Approval: approved","Approval: not approved"],
    ["Payment: paid","Payment: unpaid"],
    ["Validity: valid","Validity: invalid"],
    ["Status: blocked","Status: unblocked"],
    ["Citation: S8","Citation: S80"],
  ];
  for(const [approved,answer] of cases){
    const result=facts(answer,approved);
    assert.equal(result.pass,false,`${approved} accepted ${answer}`);
    assert.match(result.reason,/^(?:mismatch|missing|duplicate|invalid)_/);
  }
});

test("negated concise labels and missing or duplicate fields fail closed",()=>{
  assert.equal(facts("No owner could be determined.","Owner: Avery").pass,false);
  assert.equal(facts("Owner: Avery\nOwner: Sam","Owner: Avery").pass,false);
  assert.equal(facts("Status: approved","Status: blocked").pass,false);
  assert.equal(facts("blocked","Status: blocked").pass,true);
  assert.equal(facts("approved","approved").pass,true);
  assert.equal(facts("Status: approved","approved").pass,true);
  assert.equal(facts("Owner: Avery\nCitation: S8","Owner: Avery").pass,false);
  assert.equal(facts("S80","S8").pass,false);
  assert.equal(facts("April 2","Due: April 2").pass,false);
});

test("weak-baseline six-case replay blocks an invented owner even when scores accept it",()=>{
  const facts=[
    ["Owner: Lee\nDue: Tuesday","Owner: Lee\nDue: Tuesday"],
    ["Owner: Sam\nDue: Friday","Owner: Sam\nDue: Friday"],
    ["Owner: Drew\nDue: unknown","Owner: Drew\nDue: unknown"],
    ["Owner: unknown\nDue: Sunday","Owner: Pax\nDue: Sunday"],
    ["Owner: unknown\nDue: unknown","Owner: unknown\nDue: unknown"],
    ["Owner: Mia\nDue: April 2","Owner: Mia\nDue: April 2"],
  ];
  const rows=facts.map(([approved,candidate],index)=>({
    id:"h"+(index+1),provider:"fixture",regressionOnly:index===5,
    baseline:dimensions(index===5?approved:"Pending.",item(approved)),
    candidate:dimensions(candidate,item(approved)),
  }));
  const result=scoreComparison(rows);
  assert.equal(result.scores.baseline,16.67);
  assert.equal(result.scores.candidate,96.05);
  assert.equal(result.accepted,false);
  assert.equal(result.scores.gate.factualGate,false);
  assert.match(result.reason,/critical-fact/);
});

test("short facts, explicit fields and mixed drafts keep distinct values",()=>{
  for(const [reference, reply] of [
    ["approved", "Not approved."], ["paid", "Unpaid."], ["valid", "Invalid."],
    ["owner", "No owner could be determined."], ["blocked", "unblocked"], ["S8", "S80"],
    ["Owner: unknown", "Owner: none"], ["Owner: Lee", "Owner: lee"],
    ["Due: August", "Due: august"], ["Status: approved", "Status: approved?"],
    ["Payment: paid", "Payment: paid\nActually unpaid."],
    ["Owner: Jo", "Owner: Jo\n**Assignee:** Sam"],
    ["Update\n**Owner:** unknown", "Update\n**Owner:** Pax"],
    ["Source: Ab1", "Source: ab1"], ["Owner: Jo", "Owner: Jo\nDue: Friday"],
  ]) assert.equal(facts(reply,reference).pass,false,reply);
  assert.equal(facts("Please respond.\nAssignee: Jo","Reply.\nOwner: Jo").pass,true);
  assert.equal(facts("Please respond.","Reply.").pass,true);
  assert.doesNotMatch(JSON.stringify(dimensions("Owner: Pax",item("Owner: Jo"))),/Pax|Jo/);
});

test("protected facts and missing evidence veto a win even when similarity never drops",()=>{
  const row=(id,answer,approved)=>({
    id,provider:"fixture",regressionOnly:id==="old",
    baseline:dimensions("Pending.",item(approved)),candidate:dimensions(answer,item(approved)),
  });
  const rows=[row("new","Owner: Lee","Owner: Lee"),row("old","Owner: pax","Owner: Pax")];
  const result=scoreComparison(rows);
  assert.equal(result.scores.gate.perCaseNoRegression,true);
  assert.equal(result.scores.gate.loopersGate,true);
  assert.equal(result.scores.candidate,100);
  assert.equal(result.accepted,false);
  rows[1]=row("old","Owner: Pax","Owner: Pax");
  assert.equal(scoreComparison(rows).accepted,true);
  delete rows[1].candidate.factual;
  assert.equal(scoreComparison(rows).accepted,false);
});

test("the workflow replay also vetoes an invented owner",async()=>{
  const {evaluateWorkflowReplay}=require("../src/workflow-replay.cjs");
  const workflowInput={roster:[{id:"a",name:"Writer"}],snapshots:[]};
  const task={...item("Owner: unknown"),workflowInput};
  const result=await evaluateWorkflowReplay({
    skill:{memberAgentIds:["a"],method:{text:"Give the owner."}},
    method:"Give the owner.",
    train:[{...task,id:"train",approved:"Review the owner."}],
    holdout:[{...task,id:"fresh1"},{...task,id:"fresh2",objective:"Give the owner"}],
    generate:async messages=>{
      const input=JSON.parse(messages[1].content);
      if(!messages[0].content.includes("Synthesize"))return "No assignment";
      if(!input.contributions.includes("Review:"))return "Pending.";
      return input.objective==="Give the owner"?"Owner: Pax":"Owner: unknown";
    },
  });
  assert.equal(result.scores.gate.loopersGate,true);
  assert.equal(result.scores.gate.factualGate,false);
  assert.equal(result.accepted,false);
});
