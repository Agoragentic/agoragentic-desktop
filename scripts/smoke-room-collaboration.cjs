"use strict";
const assert=require("node:assert/strict");
const { _electron:electron }=require("playwright-core");
const fs=require("node:fs");
const path=require("node:path");
const http=require("node:http");

const root=path.resolve(__dirname,"..");
const reports=path.join(root,"release",require("../package.json").version.split(".").slice(0,2).join(".")+"-verification");
fs.mkdirSync(reports,{recursive:true});
const output=fs.mkdtempSync(path.join(reports,"room-"));
const profile=path.join(output,"profile");
fs.mkdirSync(profile);
const exe=process.argv[2] || require("electron");
const requests=[],errors=[];
let release;
const held=new Promise(resolve=>{release=resolve;});
const server=http.createServer(async(req,res)=>{
  res.setHeader("Content-Type","application/json");
  if (req.url==="/v1/models") return res.end(JSON.stringify({data:[{id:"fixture-room"}]}));
  if (req.url!=="/v1/chat/completions") {res.writeHead(404);return res.end();}
  let body="";for await(const part of req) body+=part;
  requests.push(JSON.parse(body));
  await held;
  res.end(JSON.stringify({choices:[{message:{role:"assistant",content:"Reviewed the launch notes and screenshot."}}]}));
});
const roomId="release-team",chatId="release-chat",otherId="other-chat";
const now=new Date().toISOString();
function seed() {
  const agents=[{id:"editor",name:"Editor",goal:"Edit release copy",portrait:0},{id:"reviewer",name:"Reviewer",goal:"Check the evidence",portrait:1},{id:"outsider",name:"Elsewhere",goal:"Separate room",portrait:2}];
  const room=(id,name,conversationId,members)=>({id,name,conversationIds:[conversationId],memberAgentIds:members,ownerAgentId:members[0],createdAt:now,updatedAt:now});
  const skill={id:"release-skill",roomId,conversationId:chatId,name:"Release check",enabled:true,revision:1,objective:"Review release evidence",method:{text:"Check the unique approval marker violet lighthouse."},memberAgentIds:["editor","reviewer"],sourceKeys:[],learning:{enabled:false},createdAt:now,updatedAt:now};
  const state={version:1,setupComplete:true,settings:{provider:"server",model:"fixture-room",endpoint:"http://127.0.0.1:"+server.address().port+"/v1"},
    workspace:{agents},conversations:[{id:chatId,roomId,title:"Launch room",messages:[],updated:now},{id:otherId,roomId:"other",title:"Separate room",messages:[],updated:now}],
    roomLibrary:{rooms:[room(roomId,"Launch room",chatId,["editor","reviewer"]),room("other","Separate room",otherId,["outsider"])],folders:[],pages:[],activity:[]},
    roomSkills:[skill],roomSkillRuns:[],roomGoals:[],autopilot:{enabled:false,running:false,paused:true,steps:[],receipts:[],events:[]},connections:{sources:[],records:[],activity:[]}};
  fs.writeFileSync(path.join(profile,"workspace.json"),JSON.stringify(state));
}
async function launch() {
  const app=await electron.launch({executablePath:exe,args:process.argv[2]?[]:[root],env:{...process.env,AGORAGENTIC_DESKTOP_DATA:profile,ELECTRON_RUN_AS_NODE:undefined},timeout:45000});
  try {
  const page=await app.firstWindow();
  page.setDefaultTimeout(12000);
  page.on("pageerror",e=>errors.push(e.message));
  await page.getByRole("button",{name:"Launch room",exact:true}).click();
  await page.getByRole("heading",{name:"Launch room",exact:true}).waitFor();
  return {app,page};
  } catch(error) {await app.close().catch(()=>{});throw error;}
}
async function drop(page,file) {
  const area=await page.locator(".chat-page").boundingBox();
  const cdp=await page.context().newCDPSession(page);
  try {
    const x=area.x+area.width/2, y=area.y+area.height/2;
    const data={items:[],files:[file],dragOperationsMask:1};
    for(const type of ["dragEnter","dragOver","drop"]) await cdp.send("Input.dispatchDragEvent",{type,x,y,data});
  } finally {await cdp.detach();}
}
async function pasteImage(page) {
  await page.locator(".compose textarea").evaluate(async box=>{
    const canvas=document.createElement("canvas");canvas.width=32;canvas.height=16;
    const ctx=canvas.getContext("2d");ctx.fillStyle="#ec835b";ctx.fillRect(0,0,32,16);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,"image/png"));
    const data=new DataTransfer();data.items.add(new File([blob],"chart.png",{type:"image/png"}));
    box.focus();box.dispatchEvent(new ClipboardEvent("paste",{clipboardData:data,bubbles:true,cancelable:true}));
  });
}
async function waitFor(predicate,label,ms=12000) {
  const until=Date.now()+ms;
  while(!await predicate()) {if(Date.now()>until)throw Error(label);await new Promise(r=>setTimeout(r,100));}
}
async function run() {
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));seed();
  let {app,page}=await launch();
  try {
    const blobDir=path.join(profile,"attachments");
    const preserved=path.join(profile,"attachments-available");
    const notes=path.join(output,"launch-notes.txt");
    fs.writeFileSync(notes,"The fixture release identifier is saffron atlas.");
    fs.mkdirSync(blobDir,{recursive:true});fs.renameSync(blobDir,preserved);fs.writeFileSync(blobDir,"temporary simulated disk failure");
    await drop(page,notes);
    await page.getByRole("button",{name:"Retry",exact:true}).waitFor();
    await page.locator(".compose textarea").fill("Check these files.");
    assert.ok(await page.locator(".compose .send").isDisabled(),"failed file must prevent incomplete send");
    fs.unlinkSync(blobDir);fs.renameSync(preserved,blobDir);
    await page.getByRole("button",{name:"Retry",exact:true}).click();
    await page.locator(".attachment-ready").first().waitFor();
    await page.locator(".compose textarea").evaluate(box=>{
      const source=new DataTransfer();
      source.items.add(new File([new Uint8Array([7,81,0,11])],"layout.bin",{type:"application/octet-stream"}));
      box.dispatchEvent(new ClipboardEvent("paste",{clipboardData:source,bubbles:true,cancelable:true}));
    });
    await page.locator(".attachment-ready").getByText("layout.bin",{exact:true}).click();
    await page.getByText("application/octet-stream · 4 B",{exact:true}).waitFor();
    await page.getByRole("button",{name:"Remove layout.bin",exact:true}).click();
    await page.getByRole("button",{name:"Remove layout.bin",exact:true}).waitFor({state:"detached"});
    await pasteImage(page);
    await waitFor(async()=>await page.locator(".attachment-ready").count()===2,"Expected one ready card per input.");
    await page.locator(".attachment-ready").getByText("chart.png",{exact:true}).click();
    await page.locator(".attachment-ready").getByText("launch-notes.txt",{exact:true}).click();
    await waitFor(async()=>page.locator(".attachment-preview-image").first().evaluate(img=>img.naturalWidth===32),"Pasted image failed to decode.");
    assert.match(await page.locator(".compose").innerText(),/saffron atlas/);
    await page.getByRole("button",{name:"Separate room",exact:true}).click();
    assert.equal(await page.locator(".attachment-ready").count(),0);
    await app.close();
    ({app,page}=await launch());
    await waitFor(async()=>await page.locator(".attachment-ready").count()===2,"Pending files lost on restart.");
    const box=page.locator(".compose textarea");
    await page.getByRole("button",{name:"Mention an agent or skill",exact:true}).click();
    await page.getByRole("option",{name:/Reviewer/i}).waitFor();
    await box.press("Escape");
    await box.fill("@Rev");
    await page.getByRole("option",{name:/Reviewer/i}).waitFor();
    await box.press("Enter");
    assert.equal(requests.length,0,"Selecting a mention sent the message.");
    await box.press("End");await box.pressSequentially(" @Rel");
    await page.getByRole("option",{name:/Release check/i}).click();
    await box.press("End");await box.pressSequentially(" Review these files.");
    await page.screenshot({path:path.join(output,"composer.png")});
    await page.locator(".compose .send").click();
    await waitFor(()=>requests.length>=1,"The selected room agent never reached the inference runner.");
    await page.locator(".room-activity > summary").click();
    await waitFor(async()=>{
      const text=await page.locator(".room-activity-body").innerText();
      return text.includes("Reviewer") && text.includes("Review these files") && text.includes("Working");
    },"Missing real in-flight task or wrong owner.");
    await page.screenshot({path:path.join(output,"activity.png")});
    release();
    await page.locator(".room-agent-turn").first().waitFor();
    const names=await page.locator(".room-agent-turn .turn-label").allTextContents();
    assert.deepEqual(names,["Reviewer"]);assert.equal(requests.length,1);
    const prompt=JSON.stringify(requests[0].messages);
    assert.match(prompt,/violet lighthouse/i);assert.match(prompt,/saffron atlas/i);
    assert.match(prompt,/chart\.png/i);
    const state=JSON.parse(fs.readFileSync(path.join(profile,"workspace.json")));
    const msg=state.conversations.find(c=>c.id===chatId).messages.find(m=>m.role==="user");
    assert.equal(msg.attachments.length,2);
    const id=msg.attachments[0].id;
    for(const [action,conversationId] of [["readPreview",otherId],["remove",chatId]]) {
      const blocked=await page.evaluate(async p=>{try {await window.workspace.roomAttachments(p.action,p.payload);return false;} catch{return true;}},{action,payload:{conversationId,id}});
      assert.ok(blocked,"Attachment scope or immutability failed.");
    }
    await app.close();({app,page}=await launch());
    await page.getByRole("log").getByText("Reviewed the launch notes and screenshot.",{exact:true}).waitFor();
    await waitFor(async()=>await page.locator(".turn.user").getByText("launch-notes.txt",{exact:true}).count()===1,"Missing posted attachment.");
    assert.equal(await page.locator(".attachment-ready").count(),0);
    const previewCard=page.locator(".turn.user").getByText("launch-notes.txt",{exact:true});
    await previewCard.click();
    await page.getByText(/fixture release identifier is saffron atlas/).first().waitFor();
    await page.locator(".turn.user").getByText("chart.png",{exact:true}).click();
    await waitFor(async()=>page.locator(".turn.user .attachment-preview-image").evaluate(img=>img.naturalWidth===32),"Archived PNG did not reopen.");
    await page.locator(".room-activity > summary").click();
    assert.match(await page.locator(".room-activity-body").innerText(),/Recent work[\s\S]*Reviewer[\s\S]*Completed/);
    let bundledReplyLength=0;
    if (process.argv[2]) {
      await app.close();
      const stateFile=path.join(profile,"workspace.json");
      const isolated=JSON.parse(fs.readFileSync(stateFile));
      isolated.settings={provider:"starter",model:"",endpoint:"http://127.0.0.1:1234/v1"};
      fs.writeFileSync(stateFile,JSON.stringify(isolated));
      ({app,page}=await launch());
      await page.getByRole("button",{name:"Separate room",exact:true}).click();
      await page.getByRole("heading",{name:"Separate room",exact:true}).waitFor();
      await drop(page,notes);
      await page.locator(".attachment-ready").waitFor();
      assert.equal(await page.locator(".compose textarea").inputValue(),"");
      await page.locator(".compose .send").click();
      const reply=page.locator(".room-agent-turn").first();
      await reply.waitFor({timeout:110000});
      assert.equal(await reply.locator(".turn-label").innerText(),"Elsewhere");
      assert.equal(requests.length,1);
      const final=JSON.parse(fs.readFileSync(stateFile)).conversations.find(c=>c.id===otherId);
      assert.equal(final.messages[0].attachments.length,1);
      assert.equal(final.messages[1].kind,"room-agent-reply");
      assert.ok(final.messages[1].content.trim().length>8);
      bundledReplyLength=final.messages[1].content.trim().length;
    }
    assert.deepEqual(errors,[]);
    const report={version:await app.evaluate(({app})=>app.getVersion()),executable:exe,drop:"Chromium native drag input",paste:"ClipboardEvent containing a binary file and a separate PNG",retry:"restored previously unavailable staging directory",preview:["text","decoded PNG"],selectedAgent:names[0],skillApplied:true,bundledModelFileOnlyReplyCharacters:bundledReplyLength,localModel:"isolated loopback fixture",liveTaskVisible:true,persistedAfterRestart:true,roomScope:true,immutablePostedFile:true,requests:requests.length,errors,output};
    fs.writeFileSync(path.join(output,"report.json"),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
  } catch (error) {
    if (page && !page.isClosed()) {
      await page.screenshot({path:path.join(output,"failure.png"),timeout:3500}).catch(()=>{});
      console.error((await page.locator("body").innerText().catch(()=>"")).slice(-3300));
    }
    throw error;
  } finally {release();await app.close().catch(()=>{});server.close();}
}
run().catch(e=>{console.error(e.stack);process.exitCode=1;server.close();});
