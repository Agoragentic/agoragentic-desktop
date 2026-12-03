"use strict";
// Behavioral mutations of synthetic payment boundaries. No real wallet or network.
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict"),{spawnSync}=require("node:child_process");
const root=path.resolve(__dirname,".."),out=process.env.AG_WALLET_MUTATION_DIR;
if(!out||!path.isAbsolute(out))throw Error("Set AG_WALLET_MUTATION_DIR to an isolated absolute directory.");
fs.mkdirSync(out,{recursive:true});
const original=fs.readFileSync(path.join(root,"src/x402-pay.cjs"),"utf8");
const cases=[
  {id:"lost-intent",name:"actual unknown payment retains fingerprint",change:s=>s.replace("intentFingerprint: who?.intentFingerprint || null, ","")},
  {id:"disconnected-signer",name:"disconnected signer after signature",change:s=>s.replace('String(currentSigner?.address || "")','String(currentSigner?.address || address)')},
  {id:"agent-widens-global-cap",name:"agent budget cannot widen",change:s=>s.replaceAll("agentPer < globalPer ? agentPer : globalPer","agentPer")},
  {id:"post-dispatch-release",name:"HTTP errors and misleading post-dispatch",change:s=>s.replace("!secondDispatched && (error?.code", "(error?.code")},
];
const results=[];
for(const c of cases){
  const dir=path.join(out,c.id),mutated=c.change(original);assert.notEqual(mutated,original,c.id+" mutation did not apply");
  fs.mkdirSync(path.join(dir,"src"),{recursive:true});fs.mkdirSync(path.join(dir,"tests"),{recursive:true});
  fs.writeFileSync(path.join(dir,"src/x402-pay.cjs"),mutated);
  fs.copyFileSync(path.join(root,"tests/x402-budget.test.cjs"),path.join(dir,"tests/x402-budget.test.cjs"));
  const run=spawnSync(process.execPath,["--test","--test-name-pattern",c.name,"tests/x402-budget.test.cjs"],{cwd:dir,env:{...process.env,NODE_PATH:path.join(root,"node_modules")},encoding:"utf8",timeout:20000,windowsHide:true});
  const log=(run.stdout||"")+(run.stderr||"");fs.writeFileSync(path.join(dir,"test.log"),log);
  assert.equal(run.status,1,c.id+" must be rejected by behavior");assert.match(log,/AssertionError|ERR_ASSERTION/,c.id+" must fail an assertion, not setup");assert.ok(log.includes(c.name),c.id+" owning regression must execute");assert.doesNotMatch(log,/Cannot find module|SyntaxError/);
  results.push({id:c.id,status:"killed",test:c.name,exit:run.status});
}
fs.writeFileSync(path.join(out,"receipt.json"),JSON.stringify({schema:"agoragentic.wallet-guard-mutations.v1",synthetic:true,realFunds:false,results},null,2));
console.log(results.length+"/"+cases.length+" wallet boundary mutations rejected by behavioral assertions.");
