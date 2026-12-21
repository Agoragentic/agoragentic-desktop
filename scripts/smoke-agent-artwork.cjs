"use strict";
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const {_electron}=require("playwright-core");
const root=path.resolve(__dirname,"..");
const out=process.env.AG_ARTWORK_SMOKE_DIR || fs.mkdtempSync(path.join(root,".smoke-agent-artwork-"));
fs.mkdirSync(out,{recursive:true});
let app;
(async()=>{
  app=await _electron.launch({executablePath:process.argv[2]||require("electron"),args:process.argv[2]?["--mute-audio"]:[root,"--mute-audio"],
    env:{...process.env,ELECTRON_RUN_AS_NODE:undefined,AGORAGENTIC_DESKTOP_DATA:path.join(out,"profile")},
    // Allow cold launches from external media without extending any interaction deadline.
    timeout:process.env.AG_ARTWORK_COLD_START === "1" ? 300000 : 45000});
  const page=await app.firstWindow();page.setDefaultTimeout(20000);
  const windowHandle=await app.browserWindow(page);
  const seek = await app.evaluate(async ({ net }) => {
    const url = "workspace://desktop/avatar-loop-007-idle.mp4";
    const full = await net.fetch(url);
    const source = Buffer.from(await full.arrayBuffer());
    const partial = await net.fetch(url + "?wake=1", {headers:{Range:"bytes=1024-2047"}});
    const segment = Buffer.from(await partial.arrayBuffer());
    return [full.status, partial.status, partial.headers.get("content-range"), source.length,
      segment.length, segment.equals(source.subarray(1024,2048))];
  });
  assert.deepEqual(seek,[200,206,"bytes 1024-2047/"+seek[3],seek[3],1024,true]);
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
  const githubWelcome = await require("./check-github-welcome.cjs").checkGithubWelcome(page, out);
  await hero.scrollIntoViewIfNeeded();
  const resource = level => windowHandle.evaluate((win, level) => win.webContents.send("desk:resource-state", {level}), level);
  await page.evaluate(async () => {
    window.playbackProbe = (await import("./avatar-video.js")).avatarPlaybackState;
    window.artworkSample = 0;
    window.workspace.onResourceState(state=>{
      if (Object.hasOwn(state,"capturedAt")) window.artworkSample++;
    });
  });
  await resource("normal");
  await page.waitForFunction(()=>Array.from(document.querySelectorAll('.agent-artwork canvas')).length===3 && Array.from(document.querySelectorAll('.agent-artwork canvas')).every(c=>c._motion || c.dataset.avatarLoop));
  await page.waitForFunction(()=>Array.from(document.querySelectorAll('.agent-artwork canvas')).filter(c=>c.dataset.avatarLoop).length>=2);
  assert.equal(await hero.evaluate(e=>getComputedStyle(e).backgroundImage),'none');
  const portrait=page.locator('.agent-artwork canvas[data-avatar-loop]').first();
  const firstFrame=await portrait.evaluate(c=>c.toDataURL());
  await page.waitForFunction(previous=>document.querySelector('.agent-artwork canvas[data-avatar-loop]').toDataURL()!==previous,firstFrame);
  const playback=await portrait.evaluate(c=>({species:c.title,rosterId:c.dataset.avatarLoop,state:c.dataset.avatarLoopState,videoBacked:!c._motion}));
  assert.equal(playback.state,'idle');
  assert.equal(playback.videoBacked,true);
  // Live telemetry publishes every five seconds, on the same IPC channel as
  // our test inputs. Start each measured window just after a real sample,
  // so a fresh reading cannot silently replace the condition under test.
  async function afterLiveSample() {
    const previous = await page.evaluate(()=>window.artworkSample);
    await page.waitForFunction(n=>window.artworkSample>n,previous,{polling:30,timeout:15000});
    return page.evaluate(()=>window.artworkSample);
  }
  const limitedRuns = [];
  async function checkLimited(reason, sampleNumber) {
    await page.waitForFunction(() => {
      const state = window.playbackProbe();
      const active = document.querySelector(".agent-artwork canvas[data-avatar-loop]");
      return state.frameLimit === 8 && state.streams === 1 && state.keys[0]===active.dataset.avatarLoop+":idle";
    },null,{polling:50,timeout:5000}).catch(async error => {
      console.error("Limited portrait failed", reason, JSON.stringify(await page.evaluate(()=>window.playbackProbe())));
      throw error;
    });
    const sample = await page.evaluate(async sampleNumber => {
      const [active,...rest] = document.querySelectorAll(".agent-artwork canvas[data-avatar-loop]");
      const stills = rest.map(c=>c.toDataURL());
      const key=active.dataset.avatarLoop+":idle";
      let last = active.toDataURL(), changes = 0;
      const start = performance.now();
      for (let i = 0; i < 16; i++) {
        await new Promise(r=>setTimeout(r,65));
        if (window.artworkSample!==sampleNumber) throw Error("Live telemetry superseded the playback test input");
        const state=window.playbackProbe();
        const retrying=state.streams===0 && state.interrupted.includes(key);
        if (state.frameLimit!==8 || (!retrying && (state.streams!==1 || state.keys[0]!==key)))
          throw Error("Lost active portrait during measurement: "+JSON.stringify(state));
        if (rest.some((c,i)=>c.toDataURL()!==stills[i])) throw Error("Secondary portrait changed during "+key);
        const next = active.toDataURL();
        if (next !== last) changes++;
        last = next;
      }
      return { elapsed:performance.now()-start, changes, key,
        staticOthers:rest.length===2 && rest.every((c,i)=>c.toDataURL()===stills[i]), state:window.playbackProbe() };
    }, sampleNumber);
    console.log("Limited portrait",reason,JSON.stringify(sample));
    assert.deepEqual(sample.state.keys,[sample.key]);
    assert.equal(sample.state.frameLimit,8);
    assert.ok(sample.staticOthers,reason+" must leave the two secondary portraits still");
    assert.ok(sample.changes >= 2 && sample.changes <= Math.floor(sample.elapsed / 125)+1,reason+" must honor the paint budget");
    limitedRuns.push({reason,...sample});
  }
  const memorySample=await afterLiveSample();
  await resource("constrained");
  await checkLimited("constrained",memorySample);
  await resource("critical");
  await page.waitForFunction(()=>window.playbackProbe().paused && !window.playbackProbe().streams);
  const pressureFrame=await portrait.evaluate(c=>c.toDataURL());
  await page.evaluate(()=>new Promise(r=>setTimeout(r,400)));
  assert.ok((await portrait.evaluate(c=>c.toDataURL()))===pressureFrame,'critical memory pressure must stop portrait frames');
  await resource("normal");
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
    // A live constrained sample can otherwise land immediately after the
    // restore and correctly reduce playback to one canvas during this check.
    await afterLiveSample();
    await resource("normal");
    try {
      await page.waitForFunction(previous=>document.querySelector('.agent-artwork canvas[data-avatar-loop]')?.toDataURL()!==previous,paused);
      // A single survivor used to hide failures in the other portraits.
      // Require two advances of each canvas and a healthy decoder set.
      for (let pass = 0; pass < 2; pass++) {
        const frames = await page.evaluate(()=>Array.from(document.querySelectorAll('.agent-artwork canvas[data-avatar-loop]'), c=>c.toDataURL()));
        assert.equal(frames.length,3);
        await page.waitForFunction(previous=>{
          const state = window.playbackProbe();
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
  await gameMode("on");
  await page.waitForFunction(()=>window.artworkPower?.active===true);
  const gameSample=await afterLiveSample();
  await resource("normal");
  await checkLimited("game-mode",gameSample);
  // Exercise the production room component with two synthetic live tasks.
  // Only the owner named by the current summary should get the single slot.
  await hero.evaluate(async host=>{
    const {mountRoomActivity}=await import("./room-activity.js");
    const tasks=[{agentId:"one",owner:"One",avatarSeed:23,status:"Working"},
      {agentId:"two",owner:"Two",avatarSeed:26,status:"Sending"}];
    let refresh;
    const activity=mountRoomActivity({host,conversationId:"artwork-test",roomId:"artwork-test",
      api:{roomActivity:async()=>({tasks,recent:[]}),onBrief:fn=>{refresh=fn;return ()=>{};}}});
    window.artworkRoom={transfer(){tasks.reverse();refresh();},dispose:()=>activity.dispose()};
  });
  const roomOwners=[];
  for (const [id,loop] of [["one",23],["two",26]]) {
    if(roomOwners.length) await page.evaluate(()=>window.artworkRoom.transfer());
    const live=page.locator('.room-working [data-active-room-agent="'+id+'"] canvas');
    await live.waitFor({state:"visible",timeout:5000});
    const initial=await live.evaluate(c=>c.toDataURL());
    await page.waitForFunction(({loop,initial})=>{
      const state=window.playbackProbe();
      const c=document.querySelector(".room-working canvas");
      return state.streams===1 && state.keys[0]===loop+":working" && c?.dataset.avatarLoopState==="working" &&
        c.toDataURL()!==initial;
    },{loop,initial},{polling:100,timeout:5000});
    roomOwners.push(await page.evaluate(()=>window.playbackProbe().keys[0]));
  }
  await page.evaluate(()=>{window.artworkRoom.dispose();document.querySelector(".workroom-cover .room-activity").remove();});
  await gameMode("off");
  await page.waitForFunction(()=>window.artworkPower?.active===false);
  await resource("normal");
  await page.waitForFunction(()=>window.playbackProbe().streams >= 3);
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
    assert.deepEqual(restored.recentErrors.filter(e => e.kind === "media" && e.code === 3), [],
      "decoder failed during startup or restore, even if playback recovered");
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
  // Decoding all 200 clips spans multiple telemetry updates. Explicitly
  // establish headroom again before checking the working-loop transition.
  await afterLiveSample();
  await resource("normal");
  await page.waitForFunction(()=>window.playbackProbe().streams>=3);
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
  // The reduced-motion case also set the app preference to off in this
  // isolated profile. Return it to default for the live waveform case.
  await page.evaluate(()=>localStorage.removeItem("agoragentic.portraitMotion"));
  const voicePortraits = await require("./smoke-voice-portraits.cjs").checkVoicePortraits(page, out, {
    checkWaveform:true,
    prepareWaveform:async () => { await afterLiveSample(); await resource("normal"); },
  });
  // Exercise the foreground transition last, after the frame and layout captures.
  if (process.platform === "darwin") {
    await require("./smoke-mac-game-mode.cjs").checkForeground(page, windowHandle);
  }
  const decoderErrors = await page.evaluate(() => window.playbackProbe().recentErrors.filter(e=>e.code===3));
  assert.deepEqual(decoderErrors, [], "portrait playback must not report a decoder failure");
  console.log("Portrait media checks", JSON.stringify({seek, clips:media.length, restores:restores.length, decoderErrors}));
  fs.writeFileSync(path.join(out,'receipt.json'),JSON.stringify({status:'passed',platform:process.platform,githubWelcome,seek,decoderErrors,voicePortraits,playback,media,restores,limitedRuns,roomOwners,realAgentWork:false,checks:['real-chat-empty-state','three-animal-portraits','video-frames-change-without-hover','constrained-and-game-mode-one-active-portrait','critical-pressure-ipc-pauses-and-resumes','all-portraits-advance-after-game-mode-and-four-restores','every-bundled-idle-and-working-clip-decodes','synthetic-working-transition','no-logo-scene','reduced-motion-stops-frames','light-and-dark','narrow-no-overflow']},null,2));
  console.log('Artwork smoke passed: '+out);
})().catch(e=>{fs.writeFileSync(path.join(out,'failure.txt'),String(e.stack||e.message));console.error(e.stack||e.message);process.exitCode=1;}).finally(async()=>{await app?.close().catch(()=>{});});
