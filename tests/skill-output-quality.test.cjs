"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {reviewSynthesis,repeatsPassage}=require("../src/skill-output-quality.cjs");
const phrase="one two three four five six seven eight";
test("quality check accepts a short or varied result and identifies a recurring passage",()=>{
  assert.equal(repeatsPassage(phrase.repeat(1)),false);
  assert.equal(repeatsPassage(Array(5).fill(phrase).join("\n")),true);
  assert.equal(repeatsPassage(Array.from({length:80},(_,i)=>"item"+i).join(" ")),false);
});
test("a local skill can replace one looping draft and blocks a second looping draft",async()=>{
  const bad=Array(12).fill(phrase).join(" ");
  const calls=[];
  const accepted=await reviewSynthesis(async retry=>{calls.push(retry);return retry?"The review is complete. Confirm the release owner.":bad;});
  assert.deepEqual(calls,[false,true]);assert.equal(accepted.attempts,2);
  let tries=0;await assert.rejects(reviewSynthesis(async()=>{tries++;return bad;}),/Both drafts/);assert.equal(tries,2);
});
