"use strict";
const {repeatsPassage}=require("./skill-output-quality.cjs");
const {roomSynthesisMessages}=require("./room-synthesis.cjs");

const {checkCriticalFacts}=require("./factual-answers.cjs");
const tokenize=text=>text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu)||[];
const average=values=>values.length?values.reduce((a,b)=>a+b,0)/values.length:0;
const percent=n=>Math.round(n*10000)/100;
const preferences=[
  {pattern:/^\s*[-*•]\s+/m,on:"Use concise bullet points when the result contains multiple actions.",off:"Write the follow-up in short prose paragraphs."},
  {pattern:/[?？]/,on:"Ask an explicit question when the recipient needs to make a decision.",off:"State the requested next action directly."},
  {pattern:/(?:^|\n)\s*(?:thanks|thank you|regards|best regards)[.!, ]*(?:\n[^\n]+)?$/i,on:"Close the follow-up with a short professional sign-off.",off:"Omit the closing sign-off."},
  {pattern:/^\s*(?:[-*•]\s*)?(?:owner|assignee)\s*:/im,on:"Include an Owner field. Use the named owner in the evidence or state that ownership is unconfirmed."},
  {pattern:/^\s*(?:[-*•]\s*)?(?:due(?: date)?|deadline)\s*:/im,on:"Include a Due date field. Report a deadline only when it appears in the evidence."},
  {pattern:/^\s*(?:[-*•]\s*)?(?:sources?|evidence)\s*:/im,on:"Include a Sources field identifying the evidence used. Keep unknown references explicit."},
  {pattern:/^\s*(?:[-*•]\s*)?(?:next (?:step|action)s?)\s*:/im,on:"Include a Next action field with the decision or follow-up requested by the evidence."}
];
const concise="Keep the handoff concise while preserving its facts, owners and next actions.";

function propose(method,base,train){
  // The authored method is immutable. Only known, locally generated instructions can be replaced.
  if(!method.startsWith(base))base=method;
  const additions=new Set(method.slice(base.length).split("\n").filter(Boolean));
  for(const {pattern,on,off} of preferences){
    const votes=train.map(c=>Number(pattern.test(c.approved))-Number(pattern.test(c.original)));
    const balance=votes.reduce((a,b)=>a+b,0);
    if(Math.abs(balance)<=train.length/2)continue;
    const add=balance>0?on:off,remove=balance>0?off:on;
    if(remove)additions.delete(remove);
    if(add && !base.includes(add))additions.add(add);
  }
  if(train.filter(c=>tokenize(c.approved).length<0.8*tokenize(c.original).length).length>train.length/2 && !base.includes(concise))
    additions.add(concise);
  const next=[base,...additions].join("\n");
  return next.length<=6000?next:method;
}
function bag(tokens){
  const counts=new Map();
  for(const token of tokens)counts.set(token,(counts.get(token)||0)+1);
  return counts;
}
function similarity(a,b){
  if(!a.length && !b.length)return 1;
  const counts=bag(a),reference=bag(b);
  let matched=0;
  for(const [word,count] of reference)matched+=Math.min(count,counts.get(word)||0);
  return 2*matched/(a.length+b.length);
}
function editAlignment(actual,original,approved,fallback){
  const before=bag(original),after=bag(approved),answer=bag(actual);
  let wanted=0,matched=0;
  for(const key of new Set([...before.keys(),...after.keys()])){
    const from=before.get(key)||0,to=after.get(key)||0,delta=to-from;
    const change=(answer.get(key)||0)-from;
    wanted+=Math.abs(delta);
    matched+=Math.min(Math.abs(delta),Math.max(0,Math.sign(delta)*change));
  }
  return wanted?matched/wanted:fallback;
}
function dimensions(answer,item){
  const empty=typeof answer!=="string" || !answer.trim();
  const repetition=!empty && repeatsPassage(answer);
  const factual=checkCriticalFacts(answer,item.approved);
  if(empty || repetition)return {reference:0,editAlignment:0,structure:0,score:0,empty,repetition,factual};
  const tokens=tokenize(answer),ref=tokenize(item.approved),original=tokenize(item.original);
  const pairs=words=>words.slice(1).map((word,i)=>words[i]+"\u0000"+word);
  const reference=0.75*similarity(tokens,ref)+0.25*similarity(pairs(tokens),pairs(ref));
  const edits=editAlignment(tokens,original,ref,reference);
  const requested=preferences.filter(p=>p.pattern.test(item.approved)!==p.pattern.test(item.original));
  const structure=average((requested.length?requested:preferences).map(p=>Number(p.pattern.test(answer)===p.pattern.test(item.approved))));
  return {reference,editAlignment:edits,structure,score:0.5*reference+0.3*edits+0.2*structure,empty,repetition,factual};
}

// Independent implementation of the numerical decision boundary in the pinned Loopers release.
function acceptLoopersStep(current,candidate,maxSingleRegimeDrop=2){
  const stable=candidate.max_rep<=Math.max(3.12,current.max_rep+1.6) &&
    ["R3","R4","RK2"].every(key=>current[key].correct-candidate[key].correct<=maxSingleRegimeDrop);
  const moreCorrect=candidate.total_correct>current.total_correct;
  const moreComplete=candidate.total_correct===current.total_correct && candidate.total_completed-current.total_completed>=4;
  return stable && (moreCorrect || moreComplete);
}
function regimeSummary(cases,side){
  const fresh=cases.filter(c=>!c.regressionOnly),summary={total_correct:0,total_completed:0,max_rep:0};
  for(const [regime,metric,threshold] of [["R3","reference",0.8],["R4","editAlignment",0.8],["RK2","structure",0.9]]){
    const correct=fresh.filter(c=>c[side][metric]>=threshold).length;
    summary[regime]={correct};summary.total_correct+=correct;
  }
  summary.total_completed=3*fresh.filter(c=>!c[side].empty && !c[side].repetition).length;
  summary.max_rep=percent(average(fresh.map(c=>Number(c[side].repetition))));
  return summary;
}
async function evaluateSkillReplay({method,baseMethod=method,train=[],holdout=[],generate,signal}){
  if(typeof generate!=="function" || typeof method!=="string" || !train.length || !holdout.some(c=>!c.regressionOnly))
    throw Error("Replay requires a saved method, training edits and independent test runs.");
  const all=[...train,...holdout];
  if(all.some(c=>!c.id || !c.objective || !Array.isArray(c.context) || !c.original || !c.approved) || new Set(all.map(c=>c.id)).size!==all.length)
    throw Error("Every training and test case must be a distinct completed run with an approved draft.");
  const candidateMethod=propose(method,baseMethod,train);
  if(candidateMethod===method)return {accepted:false,candidateMethod,reason:"The edits supplied no new reusable instruction.",scores:null};
  const results=[];
  for(const [i,item] of holdout.entries()){
    const row={id:item.id,provider:item.provider,regressionOnly:item.regressionOnly===true};
    // Alternate order across cases. Each output starts with an empty conversation and identical frozen evidence.
    for(const side of i%2?["candidate","baseline"]:["baseline","candidate"]){
      signal?.throwIfAborted();
      const messages=roomSynthesisMessages({method:side==="candidate"?candidateMethod:method,objective:item.objective,lead:item.lead||"Room lead",
        contributions:item.context,selectedSources:[]});
      const answer=await generate(messages,signal);
      signal?.throwIfAborted();row[side]=dimensions(answer,item);
    }
    results.push(row);
  }
  return {...scoreComparison(results),candidateMethod};
}
function scoreComparison(results){
  const oldGate=regimeSummary(results,"baseline"),newGate=regimeSummary(results,"candidate");
  const loopersGate=acceptLoopersStep(oldGate,newGate);
  const perCaseNoRegression=results.every(r=>r.candidate.score+1e-9>=r.baseline.score && r.candidate.reference+1e-9>=r.baseline.reference);
  const providers={baseline:{},candidate:{}};
  for(const p of new Set(results.map(r=>r.provider))){
    const group=results.filter(r=>r.provider===p);
    for(const side of ["baseline","candidate"])providers[side][p]=percent(average(group.map(row=>row[side].score)));
  }
  const providerNoRegression=Object.keys(providers.baseline).every(p=>providers.candidate[p]>=providers.baseline[p]);
  const valid=results.every(r=>!r.candidate.empty && !r.candidate.repetition);
  const factualGate=results.every(r=>r.candidate.factual?.pass===true);
  const fresh=results.filter(r=>!r.regressionOnly);
  const freshGain=average(fresh.map(r=>r.candidate.score-r.baseline.score))>=0.01;
  const accepted=valid && factualGate && perCaseNoRegression && providerNoRegression && freshGain && loopersGate;
  const reason=accepted?"The proposed method improved fresh runs and preserved the checked historical results.":
    !valid?"A proposed draft was empty or repeated a passage.":!factualGate?"A proposed draft failed an explicit critical-fact check.":!perCaseNoRegression?"The proposed method regressed on a past run.":
    !freshGain?"The proposed method did not improve the fresh test average by one point.":"The proposed method did not pass the three-part Loopers comparison.";
  const scores={baseline:percent(average(results.map(r=>r.baseline.score))),candidate:percent(average(results.map(r=>r.candidate.score))),
    cases:results.map(r=>({id:r.id,provider:r.provider,regressionOnly:r.regressionOnly,baseline:percent(r.baseline.score),candidate:percent(r.candidate.score),
      factual:{baseline:{pass:r.baseline.factual?.pass===true,reason:r.baseline.factual?.reason||null},candidate:{pass:r.candidate.factual?.pass===true,reason:r.candidate.factual?.reason||null}},
      dimensions:Object.fromEntries(["reference","editAlignment","structure"].map(m=>[m,[percent(r.baseline[m]),percent(r.candidate[m])]]))})),
    providers,gate:{valid,factualGate,perCaseNoRegression,providerNoRegression,freshGain,loopersGate,baseline:oldGate,candidate:newGate}};
  return {accepted,scores,reason};
}
module.exports={evaluateSkillReplay,acceptLoopersStep,scoreComparison,dimensions};
