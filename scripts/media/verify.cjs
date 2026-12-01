"use strict";
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict"),{pathToFileURL}=require("node:url"),{execFileSync}=require("node:child_process");
const {chromium}=require("playwright-core");
const root=path.resolve(__dirname,"../.."),out=path.join(root,"assets/readme/studio"),temp=path.join(root,".media-work/verify");
fs.mkdirSync(temp,{recursive:true});
const readme=fs.readFileSync(path.join(root,"README.md"),"utf8");
const pictures=[...readme.matchAll(/<picture>[\s\S]*?<\/picture>/g)].map(m=>m[0]);
assert(pictures.length>=15);
for(const match of readme.matchAll(/(?:src|srcset)="(assets\/[^" ]+)"/g))assert(fs.existsSync(path.join(root,match[1])),"Missing README media: "+match[1]);
const url=p=>pathToFileURL(p).href;
const preview=path.join(temp,"readme.html");
fs.writeFileSync(preview,`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><base href="${url(root+path.sep)}"><style>body{margin:0;background:#fff}main{max-width:830px;margin:32px auto;padding:0 24px}figure{margin:0 0 32px}img{max-width:100%;height:auto;display:block}</style><main>${pictures.map(p=>`<figure>${p}</figure>`).join('')}</main>`);
const report={pictures:pictures.length,variants:[],animations:[],bytes:{before:0,after:0}};
(async()=>{
 const browser=await chromium.launch({channel:"msedge",headless:true});
 try{
  for(const [name,width,reducedMotion] of [["desktop",1200,"no-preference"],["phone",390,"no-preference"],["reduced",1200,"reduce"]]){
   const context=await browser.newContext({viewport:{width,height:900},deviceScaleFactor:1,reducedMotion});
   const page=await context.newPage();const errors=[];page.on("pageerror",e=>errors.push(e.message));
   await page.goto(url(preview));await page.evaluate(async()=>Promise.all([...document.images].map(i=>i.decode())));
   const result=await page.evaluate(()=>({overflow:document.documentElement.scrollWidth>innerWidth,images:[...document.images].map(i=>({source:i.currentSrc,width:i.naturalWidth,displayWidth:i.width,ok:i.complete&&i.naturalWidth>0}))}));
   assert(!result.overflow,name+" horizontal overflow");assert(result.images.every(i=>i.ok));assert.equal(errors.length,0);
   if(reducedMotion==="reduce")assert(result.images.every(i=>!i.source.endsWith('.gif')),"Reduced motion must select stills");
   if(width<600)assert(result.images.some(i=>i.source.endsWith('room-mobile.webp')));
   await page.screenshot({path:path.join(temp,name+"-readme.png"),fullPage:true});
   report.variants.push({name,...result});await context.close();
  }
  for(const name of ["plan","provider","estimate","mention"]){
   const file=path.join(out,name+'.gif');
   const meta=JSON.parse(execFileSync('ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=width,height,nb_frames,duration','-of','json',file],{encoding:'utf8'})).streams[0];
   assert.equal(meta.width,960);assert(Number(meta.duration)>=7&&Number(meta.duration)<=12);assert(Number(meta.nb_frames)>2);
   report.animations.push({name,...meta});report.bytes.before+=fs.statSync(path.join(root,'assets/readme/tour',name+'.gif')).size;report.bytes.after+=fs.statSync(file).size;
  }
  assert(report.bytes.after<report.bytes.before*.5,'GIF payload must be less than half the old tour');
  for(const name of ['plan','estimate'])for(const ext of ['mp4','webm']){
   const file=path.join(out,name+'.'+ext);assert(fs.statSync(file).size>1000);
   const probe=JSON.parse(execFileSync('ffprobe',['-v','error','-show_entries','format=duration:stream=codec_type,width,height','-of','json',file],{encoding:'utf8'}));
   assert(Number(probe.format.duration)>7);assert(probe.streams.every(s=>s.codec_type==='video'));assert.equal(probe.streams[0].width,1280);
  }
 }finally{await browser.close()}
 fs.writeFileSync(path.join(temp,'report.json'),JSON.stringify(report,null,2));
 console.log(JSON.stringify({ok:true,pictures:report.pictures,variants:report.variants.map(v=>v.name),animations:report.animations,bytes:report.bytes},null,2));
})().catch(e=>{console.error(e);process.exitCode=1});
