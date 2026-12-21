"use strict";
// Exercise the production renderer with a silent stream and a local event source.
// No microphone permission, hosted voice account or real conversation is used.
const assert = require("node:assert/strict");
const path = require("node:path");

async function checkVoicePortraits(page, out, { checkWaveform = false } = {}) {
  await page.emulateMedia({ reducedMotion:"reduce" });
  const result = await page.evaluate(async () => {
    const { startLiveCall } = await import("./voice-live.js");
    const { PORTRAIT_NAMES } = await import("./agent-portraits-100.js");
    const { avatarPlaybackState } = await import("./avatar-video.js");
    const previous = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
    const input = new AudioContext();
    const stream = input.createMediaStreamDestination().stream;
    let emit, opened = 0, captures = 0;
    Object.defineProperty(navigator, "mediaDevices", { configurable:true, value:{
      async getUserMedia() { captures++; return stream; }
    } });
    const app = {
      voiceLive: async action => { if (action === "start") opened++; return { id:"portrait-check" }; },
      onVoiceLive(fn) { emit = event => fn({ id:"portrait-check", ...event }); return () => { emit = null; }; },
      notify(message) { throw Error(message); },
    };
    try {
      await startLiveCall(app, "synthetic", { avatarSeed:124 });
    } finally {
      if (previous) Object.defineProperty(navigator, "mediaDevices", previous);
      else delete navigator.mediaDevices;
    }
    const panel = document.querySelector(".voice-live");
    const face = panel.querySelector(".voice-portrait");
    const pick = panel.querySelector("select");
    const first = pick.value;
    const failures = [];
    emit({type:"state",state:"listening"});
    const sheet = new Image();
    sheet.src = "./agent-portraits-100.webp";
    await sheet.decode();
    const reference = document.createElement("canvas");
    reference.width = reference.height = 192;
    const ctx = reference.getContext("2d");
    // Yield for the already-mounted portrait to finish loading its shared image.
    for (let i=0; i<120 && !face.querySelector("canvas").getContext("2d").getImageData(96,96,1,1).data[3]; i++)
      await new Promise(resolve=>requestAnimationFrame(resolve));
    for (const [index, species] of PORTRAIT_NAMES.entries()) {
      pick.value = String(index+1);
      pick.dispatchEvent(new Event("change"));
      await Promise.resolve();
      const canvas = face.querySelector("canvas");
      ctx.clearRect(0,0,192,192);
      ctx.drawImage(sheet,(index%10)*192,Math.floor(index/10)*192,192,192,0,0,192,192);
      if (canvas.title !== species || canvas.dataset.avatarLoop !== pick.value ||
          canvas.toDataURL() !== reference.toDataURL() || canvas.getAnimations().length) failures.push(species);
    }
    pick.value = first;
    pick.dispatchEvent(new Event("change"));
    const audio = () => emit({type:"audio",pcm:new Uint8Array(48000)});
    audio();
    const working = face.querySelector("canvas").dataset.avatarLoopState;
    emit({type:"speech_started"});
    const interrupted = face.dataset.pose;
    window.voiceCheck = {
      speak() { audio(); emit({type:"response_done"}); },
      pulse() {
        // Chrome runs with --mute-audio. Send a known waveform through its real playback graph.
        const samples = Int16Array.from({length:48000}, (_,i)=>Math.round(2000 * Math.sin(i * Math.PI / 30)));
        emit({type:"audio", pcm:new Uint8Array(samples.buffer)});
        emit({type:"response_done"});
      },
      interrupt() { emit({type:"speech_started"}); },
      async cleanup() {
        const stopped = stream.getTracks().every(track=>track.readyState==="ended");
        await input.close();
        return { stopped, unsubscribed:emit===null };
      }
    };
    return { first, checked:PORTRAIT_NAMES.length, choices:pick.options.length, failures, working, interrupted,
      captures, opened, paused:avatarPlaybackState().paused };
  });
  assert.deepEqual(result, { first:"24", checked:100, choices:102, failures:[], working:"working",
    interrupted:"listening", captures:1, opened:1, paused:true });
  const dialog = page.getByRole("dialog", {name:"Live voice"});
  const select = dialog.getByRole("combobox", {name:"Call portrait"});
  await select.selectOption("100");
  assert.equal(await select.inputValue(), "100");
  const previous = dialog.getByRole("button",{name:"Previous portrait"});
  const next = dialog.getByRole("button",{name:"Next portrait"});
  await next.click();
  assert.equal(await select.inputValue(), "orb");
  await previous.focus();
  await previous.press("Enter");
  assert.equal(await select.inputValue(), "100");
  assert.equal(await previous.evaluate(el=>document.activeElement===el), true);
  assert.ok(await dialog.evaluate(el=>[...el.querySelectorAll(".voice-portrait-picker > *")].every(control=>{
    const rect = control.getBoundingClientRect();
    return rect.width >= 32 && rect.height >= 32 && rect.right <= el.getBoundingClientRect().right;
  })));
  await select.selectOption("owl");
  await dialog.locator(".voice-owl").waitFor({state:"visible"});
  await select.selectOption("orb");
  await dialog.locator(".voice-orb").waitFor({state:"visible"});
  await select.selectOption("24");
  await dialog.getByRole("button",{name:"Mute", exact:true}).click();
  assert.equal(await dialog.getByRole("status").textContent(), "Microphone muted");
  assert.equal(await page.evaluate(()=>{
    window.voiceCheck.speak();
    return document.querySelector(".voice-portrait").dataset.pose;
  }), "speaking");
  await page.waitForFunction(()=>document.querySelector(".voice-portrait")?.dataset.pose==="muted",null,{timeout:8000});
  await dialog.getByRole("button",{name:"Unmute", exact:true}).click();
  for (const theme of ["light","dark"]) {
    await page.evaluate(theme=>{document.documentElement.dataset.theme=theme;},theme);
    assert.equal(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth && el.getBoundingClientRect().right<=innerWidth),true);
    if (out) await dialog.screenshot({path:path.join(out,"voice-portrait-"+theme+".png")});
  }
  if (checkWaveform) {
    await page.emulateMedia({reducedMotion:"no-preference"});
    const face = dialog.locator(".voice-portrait");
    await page.waitForFunction(()=>document.querySelector(".voice-portrait:not([data-still])"));
    await page.evaluate(()=>window.voiceCheck.pulse());
    await page.waitForFunction(()=>Number(document.querySelector(".voice-portrait").style.getPropertyValue("--voice-power")) > .1,
      null, {timeout:5000});
    if (out) await dialog.screenshot({path:path.join(out,"voice-speaking.png")});
    await page.evaluate(()=>window.voiceCheck.interrupt());
    await select.selectOption("owl");
    await page.evaluate(()=>window.voiceCheck.pulse());
    await page.waitForFunction(()=>{
      const bill = document.querySelector(".owl-bill");
      return bill && new DOMMatrix(getComputedStyle(bill).transform).m42 > 1;
    }, null, {timeout:5000});
    if (out) await dialog.screenshot({path:path.join(out,"voice-owl.png")});
    await page.evaluate(()=>window.voiceCheck.interrupt());
    assert.equal(await face.getAttribute("data-pose"), "listening");
    assert.equal(await face.evaluate(el => el.style.getPropertyValue("--voice-power")), "0");
    await page.emulateMedia({reducedMotion:"reduce"});
    await page.waitForFunction(()=>document.querySelector(".voice-portrait[data-still]"));
  }
  await select.press("Escape");
  await dialog.waitFor({state:"detached"});
  const cleanup = await page.evaluate(async()=>{
    const result = await window.voiceCheck.cleanup();
    delete window.voiceCheck;
    return result;
  });
  assert.deepEqual(cleanup,{stopped:true,unsubscribed:true});
  console.log("Voice portrait checks",JSON.stringify(result));
  return result;
}
module.exports = { checkVoicePortraits };

// Run outside Electron too, with the app's styles and content security policy.
async function chrome() {
  const fs = require("node:fs");
  const { chromium } = require("playwright-core");
  const ui = path.resolve(__dirname, "../ui");
  const head = fs.readFileSync(path.join(ui,"index.html"),"utf8").split("</head>")[0];
  const types = {js:"text/javascript",mjs:"text/javascript",css:"text/css",woff2:"font/woff2",
    webp:"image/webp",png:"image/png",svg:"image/svg+xml",mp4:"video/mp4"};
  // Chromium loads AudioWorklet modules outside Playwright's page routing.
  // Bind the test fixture to loopback so the worklet uses the same origin and CSP as the page.
  const server = require("node:http").createServer((req,res) => {
    if (req.method !== "GET" || req.headers.host !== "127.0.0.1:" + server.address().port) {
      res.writeHead(403).end(); return;
    }
    if (req.url === "/") {
      res.writeHead(200, {"Content-Type":"text/html; charset=utf-8"});
      res.end(head + '</head><body><button>Begin</button></body></html>'); return;
    }
    const asset = /^\/([a-z0-9-]+\.([a-z0-9]+))$/i.exec(req.url);
    if (!asset || !Object.hasOwn(types,asset[2])) { res.writeHead(404).end(); return; }
    fs.readFile(path.join(ui,asset[1]), (err, data) => {
      if (err) { res.writeHead(404).end(); return; }
      res.writeHead(200, {"Content-Type":types[asset[2]], "Content-Length":data.length});
      res.end(data);
    });
  });
  let browser;
  try {
    await new Promise((resolve,reject)=>server.once("error",reject).listen(0,"127.0.0.1",resolve));
    const origin = "http://127.0.0.1:" + server.address().port;
    browser = await chromium.launch({args:["--mute-audio"], ...(process.env.DESKTOP_TEST_CHROMIUM
      ? { executablePath:process.env.DESKTOP_TEST_CHROMIUM } : { channel:"chrome" })});
    const page = await browser.newPage({ reducedMotion:"reduce", serviceWorkers:"block" });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    for (const width of [380,1280]) {
      await page.setViewportSize({width,height:800});
      await page.goto(origin);
      await page.getByText("Begin",{exact:true}).click();
      const out = process.env.AG_PORTRAIT_SMOKE_DIR && path.join(process.env.AG_PORTRAIT_SMOKE_DIR,String(width));
      if (out) fs.mkdirSync(out,{recursive:true});
      await checkVoicePortraits(page, out, { checkWaveform:true });
    }
    assert.deepEqual(errors,[]);
  } finally {
    server.close();
    await browser?.close();
  }
}
if (require.main === module) chrome().catch(e=>{ console.error(e); process.exitCode=1; });
