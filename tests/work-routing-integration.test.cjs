"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const {createChat} = require("../src/chat.cjs");
const {createWorkRouting} = require("../src/work-routing.cjs");
const {activateTestedModel} = require("../src/model-setup.cjs");
const strong = require("../src/catalog.json").find(m => m.id === "qwen3-14b-q4km");
function harness(provider = "starter", model = "") {
  let state = {settings:{provider,model},conversations:[{id:"c",agentId:"prime",messages:[]}],
    modelLibrary:{selected:strong.id,models:{[strong.id]:{...strong,path:"D:/model.gguf"}}}};
  const store = {getState:()=>state,updateState:fn=>fn(state)};
  const proof = {provider:"library",libraryId:strong.id,sha256:strong.sha256,path:"D:/model.gguf",verifiedAt:"2026-12-02T00:00:00.000Z",replyMs:42};
  activateTestedModel(state,proof);
  const calls=[];
  const makeChat = (extra={}) => createChat({...store,workRouting:createWorkRouting(store),
    engine:{connect:async()=>({model:"starter",endpoint:"http://127.0.0.1:1/v1"})},providers:{},
    connectLibrary:async id=>{calls.push(id);return {model:id,endpoint:"http://127.0.0.1:1/v1"};},
    fetchImpl:async(_url,opts)=>{calls.push(JSON.parse(opts.body).model);return {ok:true,json:async()=>({choices:[{message:{content:"A checked answer."}}]})};},...extra});
  return {get state(){return state},set state(value){state=value},proof,calls,makeChat};
}
test("harder agent chat uses the tested Work model and keeps its handoff after a store restart",async()=>{
  const h=harness();
  await h.makeChat()("send",{id:"c",text:"Review this function for a bug"});
  assert.deepEqual(h.calls,[strong.id,strong.id]);
  assert.equal(h.state.conversations[0].messages.at(-1).modelRouting.automatic,true);
  h.state=JSON.parse(JSON.stringify(h.state));
  assert.equal(h.state.conversations[0].messages.at(-1).modelRouting.to.model,strong.id);
  assert.equal(createWorkRouting({getState:()=>h.state,updateState:f=>f(h.state)}).select({kind:"subagent",current:{provider:"starter"}}).model.model,strong.id);
});
test("simple chat stays on starter; explicit agent models remain pinned",async()=>{
  const h=harness();
  await h.makeChat()("send",{id:"c",text:"Hello"});
  assert.deepEqual(h.calls,["starter"]);
  assert.equal(h.state.conversations[0].messages.at(-1).modelRouting,undefined);
  h.calls.length=0;
  await h.makeChat({agentModel:()=>({provider:"starter"})})("send",{id:"c",text:"Review this function for a bug"});
  assert.deepEqual(h.calls,["starter"]);
});
test("the library model chosen in chat wins over an older library selection",async()=>{
  const h=harness("library","qwen3-4b-q4km");
  h.state.workRouting.enabled=false;
  await h.makeChat()("send",{id:"c",text:"Hello"});
  assert.deepEqual(h.calls,["qwen3-4b-q4km","qwen3-4b-q4km"]);
});
test("a changed model cannot inherit an old response test or activate routing",()=>{
  for(const field of ["sha256","path"]){
    const h=harness();delete h.state.workRouting;
    h.state.modelLibrary.models[strong.id][field]="changed";
    assert.throws(()=>activateTestedModel(h.state,h.proof),/changed after its test/);
    assert.equal(h.state.workRouting,undefined);
  }
});

test("incomplete server or hosted selections cannot become an automatic local switch",()=>{
  const h=harness();
  const routing=createWorkRouting({getState:()=>h.state,updateState:f=>f(h.state)});
  for(const current of [{provider:"server",model:""},{provider:"openai"},{provider:"subscription",model:""},null]){
    const result=routing.select({kind:"agent",current});
    assert.equal(result.automatic,false);
    assert.equal(result.model,null);
  }
});
