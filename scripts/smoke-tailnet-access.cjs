"use strict";
const {_electron} = require("playwright-core");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const root = path.resolve(__dirname, "..");
const out = fs.mkdtempSync(path.join(root,".smoke-tailnet-access-"));
const profile = path.join(out,"profile");
const exe = process.argv[2];
fs.mkdirSync(profile);
fs.writeFileSync(path.join(profile,"workspace.json"), JSON.stringify({
  version:1,setupComplete:true,settings:{provider:"starter",model:""},
  workspace:{agents:[{id:"fixture-agent",name:"Quill",goal:"Review a goal"}]},
  roomLibrary:{rooms:[{id:"r",name:"Fixture room",ownerAgentId:"fixture-agent",memberAgentIds:["fixture-agent"],conversationIds:["c"]}],pages:[],folders:[],activity:[]},
  conversations:[{id:"c",title:"Fixture room",roomId:"r",updated:new Date().toISOString(),messages:[]}],
  autopilot:{enabled:false,everEnabled:true,paused:true,running:false,events:[],receipts:[],steps:[]},
}));
async function main() {
  const desktop = await _electron.launch({executablePath:exe || require("electron"),args:exe ? [] : [root],
    env:{...process.env,AGORAGENTIC_DESKTOP_DATA:profile,ELECTRON_RUN_AS_NODE:undefined}});
  try {
    const page = await desktop.firstWindow();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.getByRole("button",{name:"Connectors",exact:true}).click();
    await page.getByRole("button",{name:"Tailscale",exact:true}).click();
    await page.getByRole("heading",{name:"Agent peers",exact:true}).waitFor();
    const snapshot = await page.evaluate(() => window.workspace.tailnet("snapshot"));
    assert.equal(snapshot.sharing,false);
    assert.equal(snapshot.rooms.some(room=>room.id==="r"),true);
    await page.getByRole("combobox",{name:/^Room to offer/}).selectOption("r");
    await page.getByRole("combobox",{name:/^Local room/}).selectOption("r");
    if (snapshot.signedIn) {
      assert.equal(await page.getByRole("button",{name:"Offer room agent"}).isEnabled(),true);
      await page.getByLabel("Peer pairing address",{exact:true}).fill("http://127.0.0.1:1");
      await page.getByLabel("Peer pairing key",{exact:true}).fill("Q".repeat(43));
      await page.getByRole("button",{name:"Connect agent peer"}).click();
      await page.locator(".tailnet-access [role=status]").filter({hasText:/Tailscale|peer/i}).waitFor();
      await page.getByLabel("Peer pairing key",{exact:true}).fill("");
    }
    assert.equal((await page.evaluate(()=>window.workspace.tailnet("snapshot"))).links.length,0);
    assert.deepEqual(errors,[]);
    const report = {version:await desktop.evaluate(({app})=>app.getVersion()),ok:true,installed:snapshot.installed,
      signedIn:snapshot.signedIn,offering:false,rooms:1,invalidPeerRejected:snapshot.signedIn,rendererErrors:errors};
    fs.writeFileSync(path.join(out,"renderer.json"),JSON.stringify(report,null,2));
    console.log(JSON.stringify({...report,report:path.join(out,"renderer.json")}));
  } finally {await desktop.close();}
}
main().catch(error=>{console.error(error.stack);process.exitCode=1;});
