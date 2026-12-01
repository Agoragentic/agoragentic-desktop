"use strict";
// Render native HTML presentation plates around unchanged 2x product captures.
// Encode key moments with a shared GIF palette and a clean fade through the matte.
const fs = require("node:fs"), path = require("node:path"), { pathToFileURL } = require("node:url");
const { execFileSync } = require("node:child_process");
const { chromium } = require("playwright-core");
const root = path.resolve(__dirname, "../.."), input = path.join(__dirname, "inputs");
const out = path.join(root, "assets/readme/studio"), temp = path.join(root, ".media-work/motion");
fs.mkdirSync(temp, { recursive: true }); fs.mkdirSync(out, { recursive: true });
const url = p => pathToFileURL(p).href;
const css = `@font-face{font-family:Grotesk;src:url('${url(path.join(root,"ui/spacegrotesk.woff2"))}')}@font-face{font-family:Inter;src:url('${url(path.join(root,"ui/inter.woff2"))}')}*{box-sizing:border-box}body{margin:0;background:#f6f4ef;color:#172333;font:16px Inter}.film{padding:28px 32px 24px;width:960px}.head{display:flex;align-items:center;justify-content:space-between}.brand{display:flex;align-items:center;gap:8px;font:650 17px Grotesk;letter-spacing:-.6px}.mark{width:17px;height:17px;border:3px solid #e56139;border-radius:5px}.index{font:600 10px Inter;letter-spacing:.14em;text-transform:uppercase;color:#6b7078}h1{font:600 35px/1.08 Grotesk;letter-spacing:-1.35px;margin:23px 0 12px}p{font-size:16px;color:#606873;margin:0 0 22px;line-height:1.5}.stage{position:relative;background:#f5f7fa;border:1px solid #d4d9df;border-radius:12px;overflow:hidden;box-shadow:0 10px 28px #1020320c}.layer{position:absolute;inset:0;padding:24px;display:flex;justify-content:center;align-items:center}.image{width:100%;height:auto;display:block}.cut{position:relative;width:100%;overflow:hidden}.cut img{position:absolute;display:block;height:auto}.footer{display:flex;align-items:center;justify-content:space-between;gap:14px;margin-top:21px;min-height:24px}.caption{font:500 15px Inter}.steps{display:flex;gap:7px}.steps i{height:4px;width:24px;background:#d2d5d5;border-radius:2px}.steps i.active{background:#e56139}.sample{margin-top:13px;font:12px Inter;color:#747b84}`;
const definitions = {
  plan: { title:"Shape the plan before it runs", category:"Room plans", intro:"Review the steps, change the owner and keep the next action in your hands.", height:430,
    states:[
      {file:"plan-0",caption:"01 / Review each step and its owner",duration:3.1},
      {file:"plan-editor",caption:"02 / Edit the assignment and instruction",duration:3.5},
      {file:"plan-2",caption:"03 / Save revision 2. Approval is still yours.",duration:3.7}
    ]},
  provider:{title:"Bring the model you want",category:"Inference setup",intro:"Use your signed-in CLI or connect an OpenAI-compatible endpoint.",height:530,
    states:[
      {file:"provider-0",caption:"01 / Codex CLI",duration:2.7},
      {file:"provider-1",caption:"02 / Claude Code",duration:2.7},
      {file:"provider-2",caption:"03 / Your API or local model server",duration:4.1}
    ]},
  estimate:{title:"Work directly in the answer",category:"Interactive estimates",intro:"Change an assumption. See the result update in the same conversation.",height:325,
    states:[
      {file:"estimate-0",caption:"01 / Four reviews + setup = 70 minutes",duration:3.6},
      {file:"estimate-1",caption:"02 / Five reviews + setup = 85 minutes",duration:4.2}
    ]},
  mention:{title:"Bring the right agent into chat",category:"Agent mentions",intro:"Type @ to find a teammate, then write the request in the composer.",height:280,
    states:[
      {file:"mention-0",crop:[1348,1388,40,1110,1268,265],caption:"01 / Start in the room’s composer",duration:2.5},
      {file:"mention-1",crop:[1348,1388,40,1110,1268,265],caption:"02 / Find Scout with @Sc",duration:3.1},
      {file:"mention-2",crop:[1348,1388,40,1110,1268,265],caption:"03 / Write the request. Nothing is sent in this demo.",duration:3.3}
    ]}
};
function photo(state) {
  const src=url(path.join(input,state.file+".png"));
  if(!state.crop) return `<img class="image" src="${src}" alt="">`;
  const [sw,sh,x,y,w,h]=state.crop;
  return `<div class="cut" style="aspect-ratio:${w}/${h}"><img src="${src}" style="width:${sw/w*100}%;left:${-x/w*100}%;top:${-y/h*100}%" alt=""></div>`;
}
async function render(browser,name,def){
  const dir=path.join(temp,name);fs.mkdirSync(dir,{recursive:true});
  const file=path.join(dir,"film.html");
  fs.writeFileSync(file,`<!doctype html><meta charset="utf-8"><style>${css}</style><main class="film"><div class="head"><span class="brand"><i class="mark"></i>agoragentic</span><span class="index">${def.category}</span></div><h1>${def.title}</h1><p>${def.intro}</p><div class="stage" style="height:${def.height}px">${def.states.map((s,i)=>`<div class="layer" id="state-${i}" style="opacity:${i?0:1}">${photo(s)}</div>`).join('')}</div><div class="footer"><span class="caption"></span><span class="steps">${def.states.map(()=>'<i></i>').join('')}</span></div><div class="sample">Actual Desktop interface · sample data · no external actions</div></main>`);
  const context=await browser.newContext({viewport:{width:960,height:1000},deviceScaleFactor:1.5});
  const page=await context.newPage();await page.goto(url(file));
  await page.evaluate(async()=>{await document.fonts.ready;await Promise.all([...document.images].map(i=>i.decode()))});
  const frames=[];
  const state=async(i,alpha=1)=>page.evaluate(({i,alpha,caption})=>{
    document.querySelectorAll('.layer').forEach((node,j)=>node.style.opacity=j===i?alpha:0);
    document.querySelector('.caption').textContent=caption;
    document.querySelectorAll('.steps i').forEach((node,j)=>node.classList.toggle('active',j===i));
  },{i,alpha,caption:def.states[i].caption});
  const frame=async(duration)=>{const dest=path.join(dir,`${String(frames.length).padStart(3,"0")}.png`);await page.locator('.film').screenshot({path:dest,animations:"disabled"});frames.push({file:dest,duration});};
  for(let i=0;i<def.states.length;i++){
    if(i>0){await state(i-1,.4);await frame(.06);await state(i,0);await frame(.06);await state(i,.4);await frame(.06)}
    await state(i);await frame(def.states[i].duration);
    if(i===0) await page.locator('.film').screenshot({path:path.join(out,name+"-still.webp"),type:"webp",quality:96});
  }
  await state(def.states.length-1,.4);await frame(.06);await state(0,0);await frame(.06);await state(0,.4);await frame(.06);
  await state(0);await frame(.12);
  const concat=path.join(dir,"frames.txt");
  fs.writeFileSync(concat,frames.map(f=>`file '${f.file.replace(/\\/g,"/")}'\nduration ${f.duration}\n`).join('')+`file '${frames.at(-1).file.replace(/\\/g,"/")}'\n`);
  const args=["-hide_banner","-loglevel","error","-y","-f","concat","-safe","0","-i",concat];
  const ff=(tail)=>execFileSync("ffmpeg",[...args,...tail],{stdio:"pipe"});
  // A single palette avoids text and background shimmer between frames.
  ff(["-vf","scale=960:-2:flags=lanczos,palettegen=max_colors=192:stats_mode=full",path.join(dir,"palette.png")]);
  ff(["-i",path.join(dir,"palette.png"),"-lavfi","[0:v]scale=960:-2:flags=lanczos[x];[x][1:v]paletteuse=dither=sierra2_4a:diff_mode=rectangle","-fps_mode","vfr","-loop","0",path.join(out,name+".gif")]);
  if(name==="plan"||name==="estimate"){
    ff(["-vf","scale=1280:-2:flags=lanczos,fps=25","-c:v","libx264","-preset","slow","-crf","19","-pix_fmt","yuv420p","-movflags","+faststart","-an",path.join(out,name+".mp4")]);
    ff(["-vf","scale=1280:-2:flags=lanczos,fps=25","-c:v","libvpx-vp9","-crf","28","-b:v","0","-an",path.join(out,name+".webm")]);
  }
  await context.close();
  return {name,frames:frames.length,seconds:frames.reduce((sum,f)=>sum+f.duration,0),gifBytes:fs.statSync(path.join(out,name+".gif")).size};
}
(async()=>{const browser=await chromium.launch({channel:"msedge",headless:true});try{
  const report=[];for(const [name,def] of Object.entries(definitions)){const row=await render(browser,name,def);report.push(row);console.log(row)}
  fs.writeFileSync(path.join(temp,"report.json"),JSON.stringify(report,null,2));
}finally{await browser.close()}})().catch(e=>{console.error(e);process.exitCode=1});
