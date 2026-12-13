"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createPrimeAgent, validateImageMessages } = require("../src/prime-agent.cjs");

test("Prime image envelope accepts bounded base64 vision parts only", () => {
  const data = Buffer.from("tiny-png-fixture").toString("base64");
  assert.deepEqual(validateImageMessages([{ role: "user", content: [{ type: "text", text: "Read this" }, { type: "image", mimeType: "image/png", data }] }]), { hasImage: true, count: 1, totalBytes: 16 });
  assert.throws(() => validateImageMessages([{ role: "user", content: [{ type: "image", mimeType: "image/png", data: "https://example.com/a.png" }] }]), /base64/);
  assert.throws(() => validateImageMessages([{ role: "user", content: [{ type: "image", mimeType: "image/gif", data }] }]), /base64/);
  assert.throws(() => validateImageMessages([{ role: "user", content: [{ type: "image", mimeType: "image/png", data: "AAAA" }, { type: "image", mimeType: "image/png", data: "AAAA" }, { type: "image", mimeType: "image/png", data: "AAAA" }, { type: "image", mimeType: "image/png", data: "AAAA" }, { type: "image", mimeType: "image/png", data: "AAAA" }] }]), /limit/);
});

test("Prime Agent wrapper rejects non-loopback endpoints before spawning", async () => {
  let called = false;
  const turn = createPrimeAgent({ resources: "D:/models", spawn: () => { called = true; } });
  await assert.rejects(turn({ endpoint: "https://example.com/v1", model: "m" }), /local/);
  assert.equal(called, false);
});

test("Prime Agent preserves Magnitude's inference base path", async () => {
  const requests = [];
  const turn = createPrimeAgent({
    spawn: scripted([{ kind: "assistant", text: "Done" }], requests),
  });
  await turn({ endpoint: "http://127.0.0.1:10100/inference/v1/", model: "m" });
  assert.equal(requests[0].endpoint, "http://127.0.0.1:10100/inference/v1/");
});

const {EventEmitter}=require("node:events");
const {PassThrough,Writable}=require("node:stream");
function keepFakeChildAlive(child){
  const hold=setInterval(()=>{},1000);
  const cleanup=()=>clearInterval(hold);
  child.once("close",cleanup);
  return cleanup;
}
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
    const cleanup=keepFakeChildAlive(child);
    child.kill=()=>{cleanup();return true;};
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
  await assert.rejects(repeat({...input,execute:()=>"same"}),/repeated unverified/);
});

test("an explicitly unknown tool effect blocks final delivery",async()=>{
  const turn=createPrimeAgent({spawn:scripted([call("unknown","x"),{kind:"assistant",text:"Done"}])});
  await assert.rejects(turn({...input,execute:()=>({effectStatus:"unknown",reason:"fixture effect unavailable"})}),/effect is unknown/);
});

test("unknown callback stops before a subsequent model tool call",async()=>{
  let calls=0;
  const turn=createPrimeAgent({spawn:scripted([call("write-1","x"),call("write-2","y")])});
  await assert.rejects(turn({...input,execute:()=>{calls++;throw Error("write result unavailable");}}),/effect is unknown/);
  assert.equal(calls,1);
});

test("actual agent emits bounded progress suitable for persisted inFlight state",async()=>{
  const snapshots=[];
  const turn=createPrimeAgent({spawn:scripted([call("id","a"),{kind:"assistant",text:"Done"}])});
  await turn({...input,execute:()=>"fresh",onProgress:(snapshot)=>snapshots.push(snapshot)});
  assert.ok(snapshots.some(s=>s.receipts.some(r=>r.state==="requested")));
  assert.ok(snapshots.some(s=>s.receipts.some(r=>r.state==="completed")));
  assert.equal(JSON.stringify(snapshots).includes("arguments"),false);
});

test("validated read checkpoint permits exactly one bounded recovery",async()=>{
  let calls=0;
  const turn=createPrimeAgent({spawn:scripted([call("a","same"),call("b","same"),call("c","same"),{kind:"assistant",text:"Recovered"}])});
  const result=await turn({...input,execute:()=>{calls++;return "unchanged";},toolPolicy:{isReadOnly:()=>true,validateReadCheckpoint:()=>true}});
  assert.equal(result.text,"Recovered");
  assert.equal(calls,3);
});

test("a second repeated read loop is rejected and never executes another callback",async()=>{
  let calls=0;
  const turn=createPrimeAgent({spawn:scripted([call("a","same"),call("b","same"),call("c","same"),call("d","same"),call("e","same")])});
  await assert.rejects(turn({...input,execute:()=>{calls++;return "unchanged";},toolPolicy:{isReadOnly:()=>true,validateReadCheckpoint:()=>true}}),/repeated unverified/);
  assert.equal(calls,5);
});

test("actual agent watchdog aborts a silent runner at the bounded idle deadline",async()=>{
  const silent=()=>{
    const child=new EventEmitter();
    child.stdout=new PassThrough();child.stderr=new PassThrough();
    child.stdin=new Writable({write(_chunk,_encoding,done){done();}});
    const cleanup=keepFakeChildAlive(child);
    child.kill=()=>{cleanup();child.emit("close",1);return true;};
    return child;
  };
  const turn=createPrimeAgent({requestTimeoutSeconds:1,spawn:silent});
  await assert.rejects(turn({...input}),/idle progress timeout/);
});

test("watchdog aborts an in-flight tool callback and does not leave it running",async()=>{
  const childFactory=scripted([call("slow","x")]);
  let aborted=false;
  const turn=createPrimeAgent({requestTimeoutSeconds:1,spawn:childFactory});
  await assert.rejects(turn({...input,execute:(_name,_args,signal)=>new Promise(resolve=>signal.addEventListener("abort",()=>{aborted=true;resolve({effectStatus:"unknown"});},{once:true}))}),/idle progress timeout/);
  assert.equal(aborted,true);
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
