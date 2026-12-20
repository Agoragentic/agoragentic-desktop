"use strict";
// Exercise the production renderer with a silent stream and a local event source.
// No microphone permission, hosted voice account or real conversation is used.
const assert = require("node:assert/strict");
const path = require("node:path");

async function checkVoicePortraits(page, out) {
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
  const origin = "https://desktop.invalid";
  const head = fs.readFileSync(path.join(ui,"index.html"),"utf8").split("</head>")[0];
  const browser = await chromium.launch(process.env.DESKTOP_TEST_CHROMIUM
    ? { executablePath:process.env.DESKTOP_TEST_CHROMIUM } : { channel:"chrome" });
  try {
    const page = await browser.newPage({ reducedMotion:"reduce", serviceWorkers:"block" });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === "/") return route.fulfill({contentType:"text/html",
        body: head + '</head><body><button>Begin</button></body></html>'});
      if (!/^\/[a-z0-9-]+\.(?:m?js|css|woff2|webp|png|svg)$/i.test(url.pathname)) return route.abort();
      const file = path.join(ui,url.pathname.slice(1));
      if (!fs.existsSync(file)) return route.abort();
      return route.fulfill({path:file, ...(/\.m?js$/.test(file) ? {contentType:"text/javascript"} : {})});
    });
    for (const width of [380,1280]) {
      await page.setViewportSize({width,height:800});
      await page.goto(origin);
      await page.getByText("Begin",{exact:true}).click();
      await checkVoicePortraits(page);
    }
    assert.deepEqual(errors,[]);
  } finally {
    await browser.close();
  }
}
if (require.main === module) chrome().catch(e=>{ console.error(e); process.exitCode=1; });
