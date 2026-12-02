"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {stopOwned}=require("../scripts/benchmark-local-starters.cjs");
test("cleanup refuses a reused PID or missing launch identity before termination",async()=>{
  for(const identity of [undefined,{ProcessId:123,created:"original"}]) {
    let terminated=false;
    const result=await stopOwned({pid:123,exitCode:null},identity,{snapshot:async()=>[{ProcessId:123,created:"replacement"}],terminate:async()=>{terminated=true;}});
    assert.equal(result.status,"unknown");assert.equal(terminated,false);
  }
});
test("cleanup confirms the owned tree exited and does not treat PID reuse as its survivor",async()=>{
  const root={ProcessId:123,created:"original"},descendant={ProcessId:124,created:"child"};
  let snapshot=0,terminated=0;
  const result=await stopOwned({pid:123,exitCode:null},root,{snapshot:async()=>++snapshot===1?[root,descendant]:[{ProcessId:124,created:"new-owner"}],terminate:async(cmd,args)=>{assert.equal(cmd,"taskkill.exe");assert.deepEqual(args,["/PID","123","/T","/F"]);terminated++;}});
  assert.equal(result.status,"confirmed-observed-tree-exit");assert.equal(terminated,1);
});
