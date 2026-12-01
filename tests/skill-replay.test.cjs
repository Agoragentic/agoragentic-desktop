"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {evaluateSkillReplay} = require("../src/skill-replay.cjs");

const base = {objective:"Prepare a follow-up", original:"Please review this.", provider:"gmail", context:["Researcher: owner is pending."],
  approved:"Please review this and confirm the owner?", id:"one"};
function generator(messages) {
  const method = messages[0].content;
  return method.includes("explicit question") ? "Please review this and confirm the owner?" : "Please review this.";
}
test("candidate wins only on an independent held-out case and contains no private examples", async () => {
  const result = await evaluateSkillReplay({method:"Use current evidence.", train:[{...base,id:"train",approved:"Please review this and confirm the owner?"}],
    holdout:[base],generate:generator});
  assert.equal(result.accepted,true);
  assert.match(result.candidateMethod,/explicit question/);
  assert.doesNotMatch(result.candidateMethod,/owner is pending|Please review this/);
  assert.equal(result.scores.gate.perCaseNoRegression,true);
});
test("a tie or regression is retained as the incumbent", async () => {
  const result = await evaluateSkillReplay({method:"Use current evidence.", train:[{...base,id:"train"}],
    holdout:[base],generate:async()=> "Please review this."});
  assert.equal(result.accepted,false);
  assert.equal(result.scores.gate.freshGain,false);
});
test("past member context is supplied to both contests without reference text", async () => {
  const seen = [];
  await evaluateSkillReplay({method:"Use current evidence.",train:[{...base,id:"train"}],holdout:[base],
    generate:async messages=>{const payload=JSON.parse(messages[1].content);seen.push(payload);return base.approved;}});
  assert.equal(seen.length,2);assert.deepEqual(seen[0].contributions,base.context.join("\n\n"));
  assert.equal(JSON.stringify(seen).includes(base.approved),false);
});
test("format edits learn a bullet preference without copying private run text", async () => {
  const training = {...base, id:"train-bullets", original:"Send an update.", approved:"- Confirm owner\n- Confirm date"};
  const result = await evaluateSkillReplay({method:"Use current evidence.",train:[training],holdout:[{...training,id:"holdout-bullets",
    original:"Prepare the update.",approved:"- Confirm owner\n- Confirm date"}],
    generate:async messages=>messages[0].content.includes("bullet points") ? "- Confirm owner\n- Confirm date" : "Confirm owner and date"});
  assert.equal(result.accepted,true);
  assert.match(result.candidateMethod,/bullet points/);
  assert.doesNotMatch(result.candidateMethod,/Confirm owner/);
  assert.equal(result.scores.cases[0].regressionOnly,false);
});

test("a win on new cases cannot offset a regression on a protected run",async()=>{
  const edit={...base,original:"Please review.",approved:"- 提交明细\n- 核对预算",context:["Member: 提交明细, 核对预算"]};
  const verdict=await evaluateSkillReplay({method:"Write briefly.",train:[{...edit,id:"train"}],
    holdout:[{...edit,id:"fresh",objective:"new input"},{...edit,id:"protected",objective:"protected input",regressionOnly:true}],
    generate:async messages=>{
      const candidate=messages[0].content.includes("bullet points");
      const protectedCase=JSON.parse(messages[1].content).objective==="protected input";
      return candidate!==protectedCase?edit.approved:"unrelated words";
    }});
  assert.equal(verdict.scores.gate.loopersGate,true);
  assert.equal(verdict.scores.gate.perCaseNoRegression,false);
  assert.equal(verdict.accepted,false);
});
test("a reusable decision field can be learned without memorizing its private value",async()=>{
  const item={...base,original:"Review.",approved:"Owner: Ada\nDue date: Wednesday",context:["Planner: Ada, Wednesday"]};
  const originalMethod="Write to person@example.test using https://example.test/form.\n"+ "x".repeat(4050);
  const verdict=await evaluateSkillReplay({method:originalMethod,train:[{...item,id:"first"}],holdout:[{...item,id:"second"}],
    generate:async messages=>messages[0].content.includes("Include an Owner field")?item.approved:"Review."});
  assert.equal(verdict.accepted,true);
  assert.ok(verdict.candidateMethod.startsWith(originalMethod+"\n"));
  assert.match(verdict.candidateMethod,/Include a Due date field/);
  assert.doesNotMatch(verdict.candidateMethod,/Ada|Wednesday/);
});
test("a trial with an unchanged method abstains and an overlapping historical run is rejected",async()=>{
  let calls=0;const args={method:"Review.",train:[{...base,id:"train",approved:base.original}],holdout:[base],generate:async()=>{calls++;return "Review.";}};
  const verdict=await evaluateSkillReplay(args);assert.equal(verdict.accepted,false);assert.equal(calls,0);
  await assert.rejects(evaluateSkillReplay({...args,holdout:args.train}),/distinct completed run/);
});
test("an empty candidate on one test run vetoes gains on the others",async()=>{
  const item={...base,original:"Review.",approved:"- Confirm owner\n- Set date"};
  const verdict=await evaluateSkillReplay({method:"Draft.",train:[{...item,id:"t"}],holdout:[{...item,id:"a",objective:"first"},{...item,id:"b",objective:"second"}],
    generate:async messages=>{
      if(!messages[0].content.includes("bullet points"))return "";
      return JSON.parse(messages[1].content).objective==="first"?item.approved:"";
    }});
  assert.equal(verdict.scores.gate.perCaseNoRegression,true);
  assert.equal(verdict.scores.gate.valid,false);
  assert.equal(verdict.accepted,false);
});
