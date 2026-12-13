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
  const windowHandle=await app.browserWindow(page);
  // A fresh renderer can be ready while its native window is still occluded
  // behind the preceding smoke test. Exercise real clicks and visible frames.
  await windowHandle.evaluate(win => { if (win.isMinimized()) win.restore(); win.show(); win.focus(); });
  await page.bringToFront();
  await page.waitForFunction(() => !document.hidden && !!window.workspace, null, { polling: 100 });
  if(!(await page.evaluate(()=>window.workspace.settings("get"))).setupComplete){
    await page.getByRole("button",{name:"Set up a local model",exact:true}).click();
    await page.getByRole("button",{name:"Open workspace without setup",exact:true}).click();
  }
  const gameMode = mode => page.evaluate(mode => window.workspace.settings("gameMode", {mode}), mode);
  assert.equal((await page.evaluate(()=>window.workspace.settings("modelState"))).gameMode.mode, "auto");
  // Keep unrelated runner load from gating the media checks in this isolated profile.
  await gameMode("off");
  await page.locator('#add-chat').click();
  await page.getByRole("button",{name:"New conversation",exact:true}).last().click();
  const hero=page.locator('.workroom-cover');
  await hero.waitFor();
  await page.waitForFunction(()=>Array.from(document.querySelectorAll('.agent-artwork canvas')).length===3 && Array.from(document.querySelectorAll('.agent-artwork canvas')).every(c=>c._motion || c.dataset.avatarLoop));
  await page.waitForFunction(()=>Array.from(document.querySelectorAll('.agent-artwork canvas')).filter(c=>c.dataset.avatarLoop).length>=2);
  assert.equal(await hero.evaluate(e=>getComputedStyle(e).backgroundImage),'none');
  const portrait=page.locator('.agent-artwork canvas[data-avatar-loop]').first();
  const firstFrame=await portrait.evaluate(c=>c.toDataURL());
  await page.waitForFunction(previous=>document.querySelector('.agent-artwork canvas[data-avatar-loop]').toDataURL()!==previous,firstFrame);
  const playback=await portrait.evaluate(c=>({species:c.title,rosterId:c.dataset.avatarLoop,state:c.dataset.avatarLoopState,videoBacked:!c._motion}));
  assert.equal(playback.state,'idle');
  assert.equal(playback.videoBacked,true);
  await windowHandle.evaluate(win=>win.webContents.send('desk:resource-state',{level:'critical'}));
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const pressureFrame=await portrait.evaluate(c=>c.toDataURL());
  await page.evaluate(()=>new Promise(r=>setTimeout(r,125)));
  assert.ok((await portrait.evaluate(c=>c.toDataURL()))===pressureFrame,'memory pressure must stop portrait frames');
  await windowHandle.evaluate(win=>win.webContents.send('desk:resource-state',{level:'normal'}));
  await page.waitForFunction(previous=>document.querySelector('.agent-artwork canvas[data-avatar-loop]').toDataURL()!==previous,pressureFrame);
  await page.evaluate(()=>window.addEventListener("agoragentic:model-state", e=>{
    window.artworkPower = {away:e.detail.away, active:e.detail.gameMode?.active};
  }));
  async function expectPauseAndResume(pause, resume, field) {
    await pause();
    await page.waitForFunction(key=>window.artworkPower?.[key]===true,field,{polling:100});
    await new Promise(r=>setTimeout(r,250));
    const paused=await portrait.evaluate(c=>c.toDataURL());
    await new Promise(r=>setTimeout(r,500));
    assert.ok((await portrait.evaluate(c=>c.toDataURL()))===paused,field+" must stop portrait frames");
    await resume();
    await page.waitForFunction(key=>window.artworkPower?.[key]===false,field,{polling:100});
    try {
      await page.waitForFunction(previous=>document.querySelector('.agent-artwork canvas[data-avatar-loop]')?.toDataURL()!==previous,paused);
      // A single survivor used to hide failures in the other portraits.
      // Require two advances of each canvas and a healthy decoder set.
      for (let pass = 0; pass < 2; pass++) {
        const frames = await page.evaluate(()=>Array.from(document.querySelectorAll('.agent-artwork canvas[data-avatar-loop]'), c=>c.toDataURL()));
        assert.equal(frames.length,3);
        await page.waitForFunction(async previous=>{
          const state = (await import("./avatar-video.js")).avatarPlaybackState();
          const canvases = [...document.querySelectorAll('.agent-artwork canvas[data-avatar-loop]')];
          return !state.paused && !state.interrupted.length && !state.failed.length &&
            canvases.length === previous.length && canvases.every((c,i)=>c.toDataURL()!==previous[i]);
        },frames,{polling:100});
      }
    } catch (error) {
      console.error("Portrait restore",field,JSON.stringify(await windowHandle.evaluate(win=>({
        visible:win.isVisible(),focused:win.isFocused(),minimized:win.isMinimized()
      }))),JSON.stringify(await page.evaluate(async()=>{
        const s=await window.workspace.settings("modelState");
        const playback = (await import("./avatar-video.js")).avatarPlaybackState();
        return {playback,hidden:document.hidden,focus:document.hasFocus(),away:s.away,active:s.gameMode.active,
          level:s.resource?.level,battery:s.onBattery,canvases:document.querySelectorAll('.agent-artwork canvas[data-avatar-loop]').length};
      })));
      throw error;
    }
  }
  await expectPauseAndResume(()=>gameMode("on"),()=>gameMode("off"),"active");
  const restores = [];
  for (let cycle = 0; cycle < 4; cycle++) {
    await expectPauseAndResume(()=>windowHandle.evaluate(win=>win.minimize()),
      async()=>{
        await windowHandle.evaluate(win=>win.restore());
        await page.waitForFunction(()=>window.artworkPower?.away===false,null,{polling:100});
        await windowHandle.evaluate(win=>{win.show();win.focus();});
        await page.bringToFront();
      },"away");
    const restored = await page.evaluate(async ()=>(await import("./avatar-video.js")).avatarPlaybackState());
    console.log("Portrait restore cycle",cycle + 1,restored);
    restores.push(restored);
  }
  console.log("Game Mode and native minimize/restore playback passed on "+process.platform);
  const media = await page.evaluate(async () => {
    const {avatarLoopIds,avatarLoopPath}=await import('./avatar-video.js');
    const results=[];
    for(const id of avatarLoopIds) for(const variant of ['idle','working']) {
      const video=document.createElement('video');
      video.muted=video.defaultMuted=video.playsInline=video.loop=true;
      let timeout;
      try {
        video.src=avatarLoopPath(id,variant);
        const decoded=(async()=>{
          await video.play();
          if(typeof video.requestVideoFrameCallback !== 'function') throw Error('Pinned Electron runtime lacks requestVideoFrameCallback');
          const frame=()=>new Promise(resolve=>video.requestVideoFrameCallback((_,m)=>resolve(m.mediaTime)));
          const first=await frame();
          await new Promise(resolve=>setTimeout(resolve,125));
          const second=await frame();
          if(!(second>first)||video.videoWidth!==480||video.videoHeight!==480||video.error)
            throw Error('Portrait media did not decode and advance: '+id+':'+variant);
          return {id,variant,width:video.videoWidth,height:video.videoHeight,duration:video.duration,first,second};
        })();
        results.push(await Promise.race([decoded,new Promise((_,reject)=>{timeout=setTimeout(()=>reject(Error('Portrait media deadline: '+id+':'+variant)),8000);})]));
      } finally {
        clearTimeout(timeout); video.pause(); video.removeAttribute('src'); video.load();
      }
    }
    return results;
  });
  await page.evaluate(async()=>{const {setAvatarWorking}=await import('./avatar-gen.js');setAvatarWorking(document.querySelector('.agent-artwork'),true);});
  await page.waitForFunction(()=>document.querySelector('.agent-artwork canvas[data-avatar-loop]')?.dataset.avatarLoopState==='working');
  const workingFrame=await portrait.evaluate(c=>c.toDataURL());
  await page.waitForFunction(previous=>document.querySelector('.agent-artwork canvas[data-avatar-loop]').toDataURL()!==previous,workingFrame);
  await page.evaluate(async()=>{const {setAvatarWorking}=await import('./avatar-gen.js');setAvatarWorking(document.querySelector('.agent-artwork'),false);});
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
  assert.ok((await portrait.evaluate(c=>c.toDataURL()))===stopped,'reduced motion must stop local portrait playback');
  await windowHandle.evaluate(win=>{win.setFullScreen(false);win.unmaximize();win.setMinimumSize(600,600);win.setSize(780,900);});
  await page.waitForFunction(()=>innerWidth<800);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await page.screenshot({path:path.join(out,'workspace-narrow.png')});
  // Exercise the foreground transition last, after the frame and layout captures.
  if (process.platform === "darwin") {
    await require("./smoke-mac-game-mode.cjs").checkForeground(page, windowHandle);
  }
  fs.writeFileSync(path.join(out,'receipt.json'),JSON.stringify({status:'passed',platform:process.platform,playback,media,restores,realAgentWork:false,checks:['real-chat-empty-state','three-animal-portraits','video-frames-change-without-hover','resource-pressure-ipc-pauses-and-resumes','all-portraits-advance-after-game-mode-and-four-restores','every-bundled-idle-and-working-clip-decodes','synthetic-working-transition','no-logo-scene','reduced-motion-stops-frames','light-and-dark','narrow-no-overflow']},null,2));
  console.log('Artwork smoke passed: '+out);
})().catch(e=>{fs.writeFileSync(path.join(out,'failure.txt'),String(e.stack||e.message));console.error(e.stack||e.message);process.exitCode=1;}).finally(async()=>{await app?.close().catch(()=>{});});
