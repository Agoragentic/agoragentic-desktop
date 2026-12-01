"use strict";
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const {setTimeout:sleep}=require("node:timers/promises");
const {_electron}=require("playwright-core");
const root=path.resolve(__dirname,"..");
async function main(){
  const exe=path.resolve(process.argv[2]),modelRecord=JSON.parse(fs.readFileSync(process.argv[3],"utf8"));
  const base=fs.mkdtempSync(path.join(root,".smoke-local-prime-"));
  const profile=path.join(base,"profile");fs.mkdirSync(profile);
  const selected=modelRecord.modelLibrary.selected,spec=modelRecord.modelLibrary.models[selected];
  assert.ok(spec?.path&&fs.existsSync(spec.path));
  fs.writeFileSync(path.join(profile,"workspace.json"),JSON.stringify({
    version:1,conversations:[],setupComplete:true,agentRuntime:"prime",
    settings:{provider:"library",endpoint:"http://127.0.0.1:1234/v1",model:selected},
    modelLibrary:{directory:path.dirname(spec.path),selected,models:{[selected]:spec}},
    autopilot:{paused:true,running:false,everEnabled:true},
  }));
  const app=await _electron.launch({executablePath:exe,args:["--agent-background"],timeout:45000,env:{...process.env,ELECTRON_RUN_AS_NODE:undefined,AGORAGENTIC_DESKTOP_DATA:profile}});
  try{
    const page=await app.firstWindow();
    const reply=await page.evaluate(async()=>{
      const api=window.workspace;
      const chat=await api.chat("new");
      return (await api.chat("send",{id:chat.id,text:"What is two plus two? Reply with the digit only."})).messages.at(-1);
    });
    assert.equal(reply.runtime,"prime");assert.match(reply.content,/4/);
    console.log(JSON.stringify({runtime:reply.runtime,model:reply.model,actualReply:reply.content}));
    const goal=await page.evaluate(async()=>{
      const api=window.workspace;
      await api.knowledge("remember",{title:"Fixture delivery status",body:"The delivery is blocked pending the design review. The owner is Morgan."});
      return api.primeGoals("start",{goal:"Prepare a one-sentence brief stating the delivery status from the Fixture delivery status note. Cite its source."});
    });
    const deadline=Date.now()+360000;
    let row;
    do{await sleep(700);row=await page.evaluate(id=>window.workspace.primeGoals("get",{id}),goal.id);}while(row.status==="running"&&Date.now()<deadline);
    fs.writeFileSync(path.join(base,"result.json"),JSON.stringify({reply,goal:row},null,2));
    console.log(JSON.stringify({status:row.status,reason:row.reason,roles:row.children.map(x=>x.role),report:row.report,evidence:base}));
    assert.equal(row.status,"complete");
    assert.match(row.report,/blocked/i);
  }finally{await app.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
