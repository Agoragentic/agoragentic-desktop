"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createPrimeAgent } = require("../src/prime-agent.cjs");

test("Prime Agent wrapper rejects non-loopback endpoints before spawning", async () => {
  let called = false;
  const turn = createPrimeAgent({ resources: "D:/models", spawn: () => { called = true; } });
  await assert.rejects(turn({ endpoint: "https://example.com/v1", model: "m" }), /local/);
  assert.equal(called, false);
});

const {EventEmitter}=require("node:events");
const {PassThrough,Writable}=require("node:stream");
function scripted(events, requests=[]){
  return ()=>{
    const child=new EventEmitter();
    child.stdout=new PassThrough();child.stderr=new PassThrough();
    let index=0;
    child.stdin=new Writable({write(_chunk,_encoding,done){
      requests.push(JSON.parse(_chunk));
      const next=events[index++];
      if(next)setImmediate(()=>{
        child.stdout.write(JSON.stringify(next)+"\n");
        if(next.kind==="assistant")child.emit("close",0);
      });
      done();
    }});
    child.kill=()=>true;
    return child;
  };
}
const call=(id,q)=>({kind:"tool_call",name:"search",call_id:id,arguments:{query:q}});
const input={endpoint:"http://127.0.0.1:1234/v1",model:"test",tools:[{name:"search"}]};
test("duplicate delivery reuses the prior receipt",async()=>{
  let reads=0;
  const turn=createPrimeAgent({spawn:scripted([call("id","a"),call("id","a"),{kind:"assistant",text:"Done"}])});
  assert.equal((await turn({...input,execute:()=>++reads})).text,"Done");
  assert.equal(reads,1);
});
test("conflicting delivery and consecutive unchanged results stop the loop",async()=>{
  const conflict=createPrimeAgent({spawn:scripted([call("id","a"),call("id","b")])});
  await assert.rejects(conflict({...input,execute:()=>"same"}),/reused/);
  const repeat=createPrimeAgent({spawn:scripted([call("a","same"),call("b","same"),call("c","same")])});
  await assert.rejects(repeat({...input,execute:()=>"same"}),/same result/);
});

test("background peer sampling may wait ten minutes without changing the interactive deadline",async()=>{
  for(const [options,expected] of [[{},120],[{requestTimeoutSeconds:600},600]]){
    const requests=[];
    const turn=createPrimeAgent({...options,resources:".",spawn:scripted([{kind:"assistant",text:"ok"}],requests)});
    await turn({endpoint:"http://127.0.0.1:1234/v1",model:"m",messages:[{role:"user",content:"test"}]});
    assert.equal(requests[0].request_timeout_seconds,expected);
  }
  assert.throws(()=>createPrimeAgent({requestTimeoutSeconds:601}),/timeout/);
});
