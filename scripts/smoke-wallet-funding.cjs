"use strict";
const { readSmokeWorkspace } = require("./smoke-workspace-storage.cjs");
// Native Electron test of the real Wallet UI/modules with synthetic wallet and RPC only.
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const root=path.resolve(__dirname,"..");
const out=process.env.AG_FUNDING_SMOKE_DIR;
if(!out || !path.isAbsolute(out))throw Error("Set AG_FUNDING_SMOKE_DIR to an isolated absolute test directory.");
if(process.versions.electron){
  // Electron does not initialize NODE_PATH the way the Node test runner does.
  // Reuse the explicitly selected test dependency tree; production uses its packaged modules.
  require("node:module")._initPaths();
  const {app,BrowserWindow,ipcMain,safeStorage}=require("electron");
  app.setPath("userData",path.join(out,"electron-profile"));
  app.whenReady().then(async()=>{
    const {openStore}=require("../src/store.cjs"),{createWalletConnect}=require("../src/wallet-connect.cjs"),{createWalletFunding}=require("../src/wallet-funding.cjs");
    const store=openStore(path.join(out,"workspace"));
    if(!store.getState().personalAgents)store.updateState(s=>{s.personalAgents={agents:[{id:"prime-test",name:"Prime",tools:[]}]};s.conversations=[{id:"chat",agentId:"prime-test",messages:[]}];});
    const events={};let win;let failNext=false;let gateNext=false;let releaseConnect=null;const approvalReleases=[];
    const fixture={topic:"synthetic-topic",expiry:Math.floor(Date.now()/1000)+86400,namespaces:{eip155:{accounts:["eip155:8453:0x1111111111111111111111111111111111111111"],methods:["eth_signTypedData_v4"]}},peer:{metadata:{name:"Synthetic wallet"}}};
    const SignClient={init:async(opts)=>{
      await opts.storage.setItem("test-only-session-key","synthetic-not-a-real-secret");
      return {on:(name,fn)=>{events[name]=fn;},session:{get:()=>fixture},connect:async()=>{if(gateNext){gateNext=false;await new Promise(r=>{releaseConnect=r;});}if(failNext){failNext=false;throw Error("Synthetic wallet connection failure.");}return {uri:"wc:synthetic@2?relay-protocol=irn&symKey=fixture",approval:async()=>new Promise((resolve,reject)=>approvalReleases.push({resolve,reject}))};},disconnect:async()=>{},request:async()=>{throw Error("Signing is disabled in this UI smoke test.");}};
    }};
    const wallet=createWalletConnect({...store,dataDir:path.join(out,"workspace"),SignClient,
      encrypt:(s)=>{if(!safeStorage.isEncryptionAvailable())throw Error("OS encryption unavailable");return safeStorage.encryptString(s).toString("base64");},
      decrypt:(s)=>safeStorage.decryptString(Buffer.from(s,"base64")),
      onChange:()=>{if(win&&!win.isDestroyed())win.webContents.send("wallet-change");}});
    const funding=createWalletFunding({...store,wallet,fetchImpl:async(url,init)=>{
      const p=JSON.parse(init.body),values={eth_chainId:"0x2105",eth_blockNumber:"0x123",eth_call:"0x1312d00",eth_getBalance:"0x10"};
      if(!Object.hasOwn(values,p.method))throw Error("Unexpected RPC");
      return {ok:true,text:async()=>JSON.stringify({result:values[p.method]})};
    }});
    ipcMain.handle("wallet-test",async(_e,name,action,p)=>{if(name==="wallet"&&action==="failNext"){failNext=true;return {ok:true};}if(name==="wallet"&&action==="gateNext"){gateNext=true;return {ok:true};}if(name==="wallet"&&action==="releaseConnect"){releaseConnect?.();releaseConnect=null;return {ok:true};}if(name==="wallet"&&action==="releaseApproval"){approvalReleases.shift()?.resolve(fixture);return {ok:true};}if(name==="wallet"&&action==="rejectApproval"){approvalReleases.shift()?.reject(Error("Synthetic wallet approval rejection."));return {ok:true};}if(name==="wallet"&&action==="notify"){if(win&&!win.isDestroyed())win.webContents.send("wallet-change");return {ok:true};}if(name==="wallet")return wallet.rpc(action,p);if(name==="walletFunding")return funding.rpc(action,p);if(name==="payments"&&action==="payments")return {payments:[],limits:{perPaymentUsd:1,monthlyUsd:10},spentThisMonth:0};if(name==="payments"&&action==="setLimits")return {ok:true};throw Error("Unexpected test action");});
    fs.writeFileSync(path.join(out,"preload.cjs"),'const {contextBridge,ipcRenderer}=require("electron");contextBridge.exposeInMainWorld("fixture",{wallet:(a,p)=>ipcRenderer.invoke("wallet-test","wallet",a,p),walletFunding:(a,p)=>ipcRenderer.invoke("wallet-test","walletFunding",a,p),payments:(a,p)=>ipcRenderer.invoke("wallet-test","payments",a,p),onWallet:(fn)=>{ipcRenderer.on("wallet-change",fn);}});');
    const fileURL=require("node:url").pathToFileURL;
    const css=["style.css","design-system.css","theme-light.css","theme-light-tuning.css"].map(f=>'<link rel="stylesheet" href="'+fileURL(path.join(root,"ui",f)).href+'">').join("");
    fs.writeFileSync(path.join(out,"start.mjs"),'import {mountWallet} from '+JSON.stringify(fileURL(path.join(root,"ui/wallet.js")).href)+';await mountWallet(document.getElementById("settings-wallet"),{...window.fixture,walletFunding:async(...args)=>{await window.__walletSnapshotHold;return window.fixture.walletFunding(...args);}});');
    fs.writeFileSync(path.join(out,"index.html"),'<!doctype html><html data-theme="light"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'self\' file:; style-src \'self\' file:; img-src \'self\' file:; font-src \'self\' file:"><title>Funding test — synthetic wallet</title>'+css+'<body><main class="page"><div id="settings-wallet" class="settings-section"></div></main><script type="module" src="start.mjs"></script></body></html>');
    win=new BrowserWindow({width:1180,height:1000,show:false,webPreferences:{preload:path.join(out,"preload.cjs"),contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false,offscreen:true}});
    win.webContents.session.webRequest.onBeforeRequest((details,done)=>done({cancel:!details.url.startsWith("file:")}));
    await win.loadFile(path.join(out,"index.html"));
  }).catch(e=>{console.error(e.message);app.exit(1);});
}else{
  let activeApp;
  (async()=>{
    fs.mkdirSync(out,{recursive:true});
    const {_electron}=require("playwright-core");
    const executablePath=require("electron");
    const childEnv={...process.env};delete childEnv.ELECTRON_RUN_AS_NODE;
    const launch=()=>_electron.launch({executablePath,args:[__filename],env:childEnv,timeout:30000});
    let app=activeApp=await launch();let page=await app.firstWindow();page.setDefaultTimeout(12000);const errors=[];page.on("pageerror",e=>errors.push(e.message));
    assert.equal(await page.getByRole("button",{name:"Cancel connection",exact:true}).count(),0,"idle disconnected view must not offer cancellation");
    await page.getByLabel("Coinbase wallet network",{exact:true}).selectOption("eip155:84532");
    await page.evaluate(() => window.fixture.wallet("gateNext"));
    await page.evaluate(() => { window.__walletSnapshotHold = new Promise(resolve => { window.__releaseWalletSnapshot = resolve; }); });
    await page.getByRole("button",{name:"Other wallets · QR",exact:true}).click();
    assert.equal(await page.getByLabel("Coinbase wallet network",{exact:true}).isDisabled(),true,"network choice must freeze before the start snapshot resolves");
    await page.evaluate(() => {
      const stale = document.querySelector('[aria-label="Coinbase wallet network"]');
      stale.value = "eip155:8453"; stale.dispatchEvent(new Event("change"));
      window.__releaseWalletSnapshot(); window.__walletSnapshotHold = null;
    });
    await page.getByRole("button",{name:"Cancel connection",exact:true}).waitFor();
    assert.equal(await page.getByLabel("Coinbase wallet network",{exact:true}).inputValue(),"eip155:84532","starting a connection must retain the selected network label");
    await page.locator("summary").filter({hasText:"Advanced: use another WalletConnect project"}).click();
    assert.equal(await page.getByRole("button",{name:"Save override",exact:true}).isDisabled(),true,"project changes must wait for cancellation");
    await page.evaluate(() => { window.__oldWalletCard = document.querySelector("#settings-wallet .settings-card"); });
    await page.getByRole("button",{name:"Save limits",exact:true}).click();
    await page.waitForFunction(() => !window.__oldWalletCard.isConnected);
    await page.evaluate(() => window.fixture.wallet("releaseConnect"));
    await page.getByRole("img",{name:"Scan with your wallet app",exact:true}).waitFor();
    assert.equal(await page.getByRole("button",{name:"Copy link",exact:true}).count(),1,"pairing link should be visible before approval");
    await page.evaluate(() => window.fixture.wallet("notify"));
    await page.getByRole("img",{name:"Scan with your wallet app",exact:true}).waitFor();
    assert.equal(await page.getByLabel("Coinbase wallet network",{exact:true}).inputValue(),"eip155:84532","wallet updates must retain the selected network");
    assert.equal(await page.getByRole("button",{name:"Copy link",exact:true}).count(),1,"pairing link should survive a wallet rerender");
    await page.getByRole("button",{name:"Cancel connection",exact:true}).click();
    await page.getByRole("button",{name:"Other wallets · QR",exact:true}).waitFor();
    assert.equal(await page.getByRole("button",{name:"Cancel connection",exact:true}).count(),0,"cancellation must return to idle state");
    await page.evaluate(() => window.fixture.wallet("releaseApproval"));
    await page.evaluate(() => window.fixture.wallet("failNext"));
    await page.evaluate(() => window.fixture.wallet("gateNext"));
    await page.getByRole("button",{name:"Other wallets · QR",exact:true}).click();
    await page.getByRole("button",{name:"Cancel connection",exact:true}).waitFor();
    await page.evaluate(() => { window.__startFailureWalletCard = document.querySelector("#settings-wallet .settings-card"); });
    await page.getByRole("button",{name:"Save limits",exact:true}).click();
    await page.waitForFunction(() => !window.__startFailureWalletCard.isConnected);
    await page.evaluate(() => window.fixture.wallet("releaseConnect"));
    await page.getByText(/Synthetic wallet connection failure\./).waitFor();
    assert.equal(await page.getByRole("button",{name:"Other wallets · QR",exact:true}).isEnabled(),true,"connect failure must leave an actionable Connect button");
    assert.equal(await page.getByRole("button",{name:"Cancel connection",exact:true}).count(),0,"connect failure must not leave a stale Cancel action");
    await page.evaluate(() => window.fixture.wallet("gateNext"));
    await page.getByRole("button",{name:"Other wallets · QR",exact:true}).click();
    await page.getByRole("button",{name:"Cancel connection",exact:true}).waitFor();
    await page.evaluate(() => { window.__retryWalletCard = document.querySelector("#settings-wallet .settings-card"); });
    await page.getByRole("button",{name:"Save limits",exact:true}).click();
    await page.waitForFunction(() => !window.__retryWalletCard.isConnected);
    await page.evaluate(() => window.fixture.wallet("releaseConnect"));
    await page.getByRole("img",{name:"Scan with your wallet app",exact:true}).waitFor();
    await page.evaluate(() => window.fixture.wallet("rejectApproval"));
    await page.getByText(/Wallet connection declined, expired, or unsupported/).waitFor();
    assert.equal(await page.getByRole("button",{name:"Other wallets · QR",exact:true}).isEnabled(),true,"approval rejection must leave an actionable connect button");
    assert.equal(await page.getByRole("button",{name:"Cancel connection",exact:true}).count(),0,"approval rejection must not leave a stale cancel action");
    await page.getByRole("button",{name:"Other wallets · QR",exact:true}).click();
    await page.getByRole("img",{name:"Scan with your wallet app",exact:true}).waitFor();
    await page.evaluate(() => window.fixture.wallet("releaseApproval"));
    await page.getByRole("heading",{name:"1. Add funds to your wallet"}).waitFor();
    await page.getByLabel("Funding amount in USDC",{exact:true}).fill("5");
    await page.getByRole("button",{name:"Show receive instructions"}).click();
    await page.getByRole("img",{name:"Receive USDC on Base",exact:true}).waitFor();
    await page.getByRole("button",{name:"Refresh balance"}).click();
    await page.getByText(/20.000000 USDC/).waitFor();
    await page.getByLabel("Prime per-payment USDC limit",{exact:true}).fill("0.1");
    await page.getByLabel("Prime monthly USDC budget",{exact:true}).fill("1");
    await page.getByRole("button",{name:"Save Prime budget"}).click();
    await page.getByText(/Budget saved. No funds moved/).waitFor();
    const capture=await app.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows()[0].webContents.capturePage({}, {stayHidden:true,stayAwake:true})).toPNG().toString("base64"));
    fs.writeFileSync(path.join(out,"funding-light.png"),Buffer.from(capture,"base64"));
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    await app.close();
    app=activeApp=await launch();page=await app.firstWindow();page.setDefaultTimeout(12000);page.on("pageerror",e=>errors.push(e.message));
    await page.getByRole("heading",{name:"1. Add funds to your wallet"}).waitFor();
    assert.equal(await page.getByLabel("Prime monthly USDC budget",{exact:true}).inputValue(),"1");
    const state=readSmokeWorkspace(path.join(out,"workspace"));
    assert.equal(state.personalAgents.agents[0].tools.length,0);
    assert.match(state.conversations[0].messages[0].content,/No payment was made/);
    assert.ok(!fs.readFileSync(path.join(out,"workspace/walletconnect.json"),"utf8").includes("synthetic-not-a-real-secret"));
    await page.getByRole("button",{name:"Disconnect",exact:true}).click();
    await page.getByRole("button",{name:"Other wallets · QR",exact:true}).waitFor();
    await app.close();assert.deepEqual(errors,[]);
    fs.writeFileSync(path.join(out,"receipt.json"),JSON.stringify({schema:"agoragentic.wallet-funding-ui-smoke.v1",status:"passed",native:process.platform,network:"synthetic-only",realFunds:false,checks:["idle-connect-no-cancel","pending-cancel","qr-before-approval","pending-rerender-qr","override-disabled-during-pairing","direct-connect-failure-rerender-recovery","approval-rejection-rerender-recovery","retry-success","receive-qr","balance-refresh","agent-budget","restart","chat-record","OS-encrypted-session","disconnect","no-horizontal-overflow"],errors},null,2));
    console.log("Funding UI smoke passed; no real wallet or network used.");
  })().catch(async e=>{console.error(e);if(activeApp){try{const page=await activeApp.firstWindow();fs.writeFileSync(path.join(out,"failure.txt"),String(e)+"\n"+await page.locator("body").innerText());try{await page.screenshot({path:path.join(out,"failure.png"),fullPage:true});}catch{}}catch{}try{await activeApp.close();}catch{}}process.exitCode=1;});
}
