"use strict";
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const {_electron}=require("playwright-core");
const root=path.resolve(__dirname,"..");
const out=process.env.AG_ARTWORK_SMOKE_DIR || fs.mkdtempSync(path.join(root,".smoke-agent-artwork-"));
fs.mkdirSync(out,{recursive:true});
let app;
(async()=>{
  app=await _electron.launch({executablePath:process.argv[2]||require("electron"),args:process.argv[2]?[]:[root],
    env:{...process.env,ELECTRON_RUN_AS_NODE:undefined,AGORAGENTIC_DESKTOP_DATA:path.join(out,"profile")},timeout:45000});
  const page=await app.firstWindow();page.setDefaultTimeout(20000);
  if(!(await page.evaluate(()=>window.workspace.settings("get"))).setupComplete){
    await page.getByRole("button",{name:"Set up a local model",exact:true}).click();
    await page.getByRole("button",{name:"Open workspace without setup",exact:true}).click();
  }
  await page.locator('#add-chat').click();
  await page.getByRole("button",{name:"New conversation",exact:true}).last().click();
  const hero=page.locator('.workroom-cover');
  await hero.waitFor();
  await page.waitForFunction(()=>Array.from(document.querySelectorAll('.agent-artwork canvas')).length===3 && Array.from(document.querySelectorAll('.agent-artwork canvas')).every(c=>c._motion));
  assert.equal(await hero.evaluate(e=>getComputedStyle(e).backgroundImage),'none');
  const portrait=page.locator('.agent-artwork canvas').nth(1);
  await portrait.hover();
  await page.waitForFunction(()=>document.querySelectorAll('.agent-artwork canvas')[1]?._motion.hover===true);
  await page.waitForFunction(()=>document.querySelectorAll('.agent-artwork canvas')[1]?._motion.s.lift>1);
  const hover=await portrait.evaluate(c=>({hover:c._motion.hover,working:c._motion.working,species:c.title}));
  assert.equal(hover.working,false);
  for(const theme of ['light','dark']){
    await page.evaluate(t=>{document.documentElement.dataset.theme=t;},theme);
    await hero.screenshot({path:path.join(out,`agent-artwork-${theme}.png`)});
    await page.screenshot({path:path.join(out,`workspace-${theme}.png`)});
  }
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.evaluate(()=>{document.documentElement.dataset.theme='light';localStorage.setItem('agoragentic.portraitMotion','off');});
  await page.mouse.move(5,5);
  // Two animation frames let the already-scheduled frame observe the change.
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const stopped=await portrait.evaluate(c=>c.toDataURL());
  await page.evaluate(()=>new Promise(r=>setTimeout(r,250)));
  assert.equal(await portrait.evaluate(c=>c.toDataURL()),stopped,'reduced motion must stop an active hover animation');
  const windowHandle=await app.browserWindow(page);
  await windowHandle.evaluate(win=>{win.setFullScreen(false);win.unmaximize();win.setMinimumSize(600,600);win.setSize(780,900);});
  await page.waitForFunction(()=>innerWidth<800);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await page.screenshot({path:path.join(out,'workspace-narrow.png')});
  fs.writeFileSync(path.join(out,'receipt.json'),JSON.stringify({status:'passed',platform:process.platform,hover,realAgentWork:false,checks:['real-chat-empty-state','three-animal-portraits','no-logo-scene','hover-motion','reduced-motion-stops-frames','light-and-dark','narrow-no-overflow']},null,2));
  console.log('Artwork smoke passed: '+out);
})().catch(e=>{console.error(e.stack||e.message);process.exitCode=1;}).finally(async()=>{await app?.close().catch(()=>{});});
