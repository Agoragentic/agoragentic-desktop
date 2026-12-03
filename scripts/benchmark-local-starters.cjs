"use strict";
// Opt-in local evaluation. Never edits app settings or reaches real connectors.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const net = require("node:net");
const crypto = require("node:crypto");
const { spawn, execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { setTimeout: sleep } = require("node:timers/promises");
const run = promisify(execFile);
const root = path.resolve(__dirname, "..");
const runtimeRoot = process.env.STARTER_RUNTIME_ROOT || "D:/Agoragentic/worktrees/desktop-model-experience/vendor";
const liquidRoot = process.env.LIQUID_MODEL_ROOT || "D:/Agoragentic/Models/Liquid-Fusion-VL-2B";
const sha = async file => { const h = crypto.createHash("sha256"); for await (const b of fs.createReadStream(file)) h.update(b); return h.digest("hex"); };
const pins = {
  starter: { file: path.join(runtimeRoot, "starter/starter.gguf"), hash: "74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db" },
  fusion: { file: path.join(liquidRoot, "Liquid-Fusion-VL-2B-Q4_K_M.gguf"), hash: "1e6ff29fd5e3748de091724ec6ff6ede22102668c10ce7cf45eefe014c44d670" },
  projector: { file: path.join(liquidRoot, "mmproj-Liquid-Fusion-VL-2B-F16.gguf"), hash: "af1c740ea59f8bb935a18f6113dada82485dbc6e20b1f8839276ee9538f9eb6d" },
};
async function freePort() { const s = net.createServer(); await new Promise((r,j)=>{s.once("error",j);s.listen(0,"127.0.0.1",r);}); const p=s.address().port; await new Promise(r=>s.close(r)); return p; }
async function sample(pid) {
  const base = { at: new Date().toISOString(), freeRamBytes: os.freemem(), totalRamBytes: os.totalmem() };
  if (process.platform !== "win32") return base;
  if (Number.isInteger(pid)) {
    try { const {stdout}=await run("powershell.exe",["-NoProfile","-Command",`$p=Get-Process -Id ${pid} -ErrorAction Stop; [pscustomobject]@{workingSetBytes=$p.WorkingSet64;peakWorkingSetBytes=$p.PeakWorkingSet64;privateBytes=$p.PrivateMemorySize64;cpuSeconds=$p.TotalProcessorTime.TotalSeconds}|ConvertTo-Json -Compress`],{windowsHide:true,timeout:5000}); base.process=JSON.parse(stdout); } catch { base.process=null; }
  }
  try { const {stdout}=await run("nvidia-smi",["--query-gpu=index,name,memory.total,memory.used,memory.free","--format=csv,noheader,nounits"],{windowsHide:true,timeout:5000}); base.gpuGlobal=stdout.trim(); } catch { base.gpuGlobal=null; }
  return base;
}
async function ownedProcessSnapshot(pid) {
  if(process.platform!=="win32")throw Error("This evaluation currently qualifies Windows process cleanup only");
  const script=`$all=@(Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CreationDate); $ids=@(${pid}); do { $next=@($all | Where-Object { $_.ParentProcessId -in $ids -and $_.ProcessId -notin $ids } | ForEach-Object ProcessId); $ids+= $next } while($next.Count); @($all | Where-Object { $_.ProcessId -in $ids } | Select-Object ProcessId,ParentProcessId,@{n='created';e={$_.CreationDate.ToUniversalTime().ToString('o')}}) | ConvertTo-Json -Compress`;
  const {stdout}=await run("powershell.exe",["-NoProfile","-Command",script],{windowsHide:true,timeout:8000});
  const value=stdout.trim()?JSON.parse(stdout):[];return Array.isArray(value)?value:[value];
}
async function stopOwned(child, expectedRoot, {snapshot=ownedProcessSnapshot,terminate=run}={}) {
  if(!child?.pid)return {status:"not-started"};
  const before=await snapshot(child.pid);
  const currentRoot=before.find(p=>p.ProcessId===child.pid);
  if(currentRoot&&(!expectedRoot||currentRoot.created!==expectedRoot.created))return {status:"unknown",reason:"root-process-identity-mismatch",before};
  // /T targets only the launched engine and its descendants. Never kill by name.
  let killResult="already-exited";
  if(child.exitCode===null) {
    if(!currentRoot)return {status:"unknown",reason:"root-process-not-observed",before};
    try {await terminate("taskkill.exe",["/PID",String(child.pid),"/T","/F"],{windowsHide:true,timeout:10000});killResult="owned-tree-terminated";}
    catch(error){killResult="termination-command-failed:"+String(error.code);}
  }
  for(let attempt=0;attempt<20;attempt++) {
    const remaining=(await Promise.all(before.map(p=>snapshot(p.ProcessId)))).flat().filter(p=>before.some(old=>old.ProcessId===p.ProcessId&&old.created===p.created));
    if(!remaining.length)return {status:"confirmed-observed-tree-exit",before,remaining,killResult};
    await sleep(250);
  }
  return {status:"unknown",before,killResult};
}
async function request(connection, body, stream=false) {
  const begin=performance.now(); let firstTokenMs=null, text="", count=0, usage, timings;
  const response=await fetch(connection.endpoint+"/chat/completions",{method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+connection.token},body:JSON.stringify({model:connection.model,max_tokens:128,temperature:0.1,top_p:1,top_k:50,min_p:0,repeat_penalty:1.1,chat_template_kwargs:{enable_thinking:false},...body,stream}),signal:AbortSignal.timeout(90000)});
  if(!response.ok) throw Error("HTTP "+response.status+": "+(await response.text()).slice(0,1000));
  if(!stream) { const data=await response.json(); return {elapsedMs:performance.now()-begin,text:data.choices?.[0]?.message?.content||"",finishReason:data.choices?.[0]?.finish_reason,usage:data.usage,timings:data.timings}; }
  let pending=""; const decoder=new TextDecoder();
  for await(const b of response.body) { pending+=decoder.decode(b,{stream:true}); let end; while((end=pending.indexOf("\n"))!==-1) { const line=pending.slice(0,end).trim();pending=pending.slice(end+1); if(!line.startsWith("data: ")||line==="data: [DONE]")continue; const d=JSON.parse(line.slice(6)); const part=d.choices?.[0]?.delta?.content; if(part){if(firstTokenMs===null)firstTokenMs=performance.now()-begin;text+=part;count++;} if(d.usage)usage=d.usage;if(d.timings)timings=d.timings; } }
  return {elapsedMs:performance.now()-begin,firstTokenMs,text,contentChunks:count,usage,timings};
}
async function main() {
  const mode=process.argv[2]||"fusion-cpu";
  if(!/^(starter|fusion)-(cpu|vulkan)$/.test(mode)) throw Error("Expected starter-cpu, fusion-cpu, starter-vulkan, or fusion-vulkan");
  const vision=mode.startsWith("fusion"), gpu=mode.endsWith("vulkan"), modelPin=vision?pins.fusion:pins.starter;
  const evidence=fs.mkdtempSync(path.join(root,".build-cache",mode+"-"));
  const receipt={mode,evidence,sourceHead:(await run("git",["rev-parse","HEAD"],{cwd:root})).stdout.trim(),startedAt:new Date().toISOString(),runtimeTag:"b12818",modelRevision:vision?"7c95c7bbfb2cf7d97ca23f36ffb266e2ee491dbc":"9217f5db79a29953eb74d5343926648285ec7e67",scope:"Local model and actual Prime harness, synthetic connector effects; not an installed-app or Mac qualification",config:{context:8192,threads:4,parallel:1,device:gpu?"Vulkan1":null},measurements:[],checks:[]};
  const save=()=>fs.writeFileSync(path.join(evidence,"receipt.json"),JSON.stringify(receipt,null,2));
  let child,childIdentity,monitor,serverLog="";
  try {
    for(const p of [modelPin,...(vision?[pins.projector]:[])]) { if(await sha(p.file)!==p.hash)throw Error("Model integrity mismatch: "+p.file); }
    receipt.models=[modelPin,...(vision?[pins.projector]:[])].map(p=>({path:p.file,sha256:p.hash,bytes:fs.statSync(p.file).size}));
    receipt.measurements.push({stage:"before-load",...await sample()});
    if(os.freemem()<5*1024**3)throw Error("Insufficient free host RAM for isolated evaluation; no model launched");
    const binary=path.join(runtimeRoot,"starter",...(gpu?["vulkan"]:[]),"llama-server.exe");
    const {stdout:identity}=await run("pwsh",["-NoProfile","-File",path.join(__dirname,"verify-evaluation-runtime.ps1"),"-RuntimeRoot",runtimeRoot,"-CacheRoot",path.join(path.dirname(runtimeRoot),".vendor-cache"),"-Backend",gpu?"vulkan":"cpu"],{windowsHide:true,timeout:30000,maxBuffer:1024*1024});
    receipt.runtimeIdentity=JSON.parse(identity);
    receipt.binary={path:binary,sha256:await sha(binary)};
    if(gpu) {
      const listed=await run(binary,["--list-devices"],{cwd:path.dirname(binary),windowsHide:true,timeout:10000});
      receipt.deviceListing=listed.stdout+listed.stderr;
      const selected=receipt.deviceListing.split(/\r?\n/).find(line=>/^\s*Vulkan1:/.test(line));
      if(!selected||!selected.includes("NVIDIA GeForce RTX 4080 Laptop GPU"))throw Error("Evaluation device identity changed; select and review a new device before running");
      receipt.selectedDevice=selected.trim();
    }
    const port=await freePort(),token=crypto.randomBytes(32).toString("hex"),model="eval-"+mode;
    const args=["--model",modelPin.file,"--host","127.0.0.1","--port",String(port),"--alias",model,"--ctx-size","8192","--parallel","1","--threads","4","--no-webui"];
    if(vision)args.push("--mmproj",pins.projector.file);
    if(gpu)args.push("--gpu-layers","all","--device","Vulkan1","--verbosity","4");
    const begin=performance.now();
    child=spawn(binary,args,{cwd:path.dirname(binary),windowsHide:true,stdio:["ignore","pipe","pipe"],env:{...process.env,LLAMA_API_KEY:token}});
    const exited=new Promise(r=>child.once("exit",(code,signal)=>r({code,signal})));
    for(const stream of [child.stdout,child.stderr])stream.on("data",b=>{serverLog=(serverLog+b.toString()).slice(-180000);});
    let launchError;child.on("error",e=>launchError=e);
    childIdentity=(await ownedProcessSnapshot(child.pid)).find(p=>p.ProcessId===child.pid);
    if(!childIdentity||child.exitCode!==null)throw Error("Could not establish launched engine identity");
    receipt.engineIdentity=childIdentity;
    const connection={endpoint:`http://127.0.0.1:${port}/v1`,token,model};
    let loaded=false;
    for(let i=0;i<480;i++) { if(launchError)throw launchError;if(child.exitCode!==null)throw Error("Engine exited during load"); try {const r=await fetch(connection.endpoint+"/models",{headers:{authorization:"Bearer "+token},signal:AbortSignal.timeout(750)});if(r.ok){loaded=true;break;}}catch{} await sleep(250); }
    if(!loaded)throw Error("Engine load timed out");
    receipt.loadMs=performance.now()-begin;
    receipt.enginePid=child.pid;
    receipt.measurements.push({stage:"loaded",...await sample(child.pid)});
    let minFreeRamBytes=os.freemem(); monitor=setInterval(()=>{minFreeRamBytes=Math.min(minFreeRamBytes,os.freemem());},1000);
    console.log(mode+" loaded in "+Math.round(receipt.loadMs)+" ms; "+evidence);
    for(let i=0;i<2;i++) {
      const response=await request(connection,{messages:[{role:"user",content:"Give exactly three short practical tips for organizing files. No introduction. Under 45 words."}]},true);
      receipt.checks.push({case:"text",repeat:i+1,...response});save();
    }
    if(vision)for(const file of ["vision-A.png","vision-B.png"]) {
      const image=fs.readFileSync(path.join(root,".build-cache",file));
      const response=await request(connection,{messages:[{role:"user",content:[{type:"text",text:"Read the card. Return only JSON with the exact reference code and total, as strings: {\"reference\":\"...\",\"total\":\"...\"}."},{type:"image_url",image_url:{url:"data:image/png;base64,"+image.toString("base64")}}]}]});
      const expected=file==="vision-A.png"?{reference:"K7M4-29",total:"$42.60"}:{reference:"P8R2-63",total:"$17.35"};
      let actual;try{actual=JSON.parse(response.text);}catch{}
      receipt.checks.push({case:"vision",fixture:file,expected,passed:!!actual&&actual.reference===expected.reference&&actual.total===expected.total&&Object.keys(actual).length===2,...response});save();
    }
    if(!process.argv.includes("--skip-prime")) {
      const {evaluatePrimeCases}=require("./evaluate-starter-models.cjs");
      receipt.prime=await evaluatePrimeCases({...connection,resources:runtimeRoot,evidenceDir:evidence,repetitions:2});save();
    }
    receipt.minFreeRamBytes=minFreeRamBytes;
    receipt.measurements.push({stage:"after-tests",...await sample(child.pid)});
    receipt.offload=serverLog.match(/offloaded \d+\/\d+ layers to GPU/gi)||[];
    receipt.cleanup=await stopOwned(child,childIdentity);
    if(receipt.cleanup.status!=="confirmed-observed-tree-exit")throw Error("Owned process cleanup is unknown; do not run the next benchmark");
    receipt.exit=await Promise.race([exited,sleep(10000,undefined,{ref:false}).then(()=>{throw Error("Owned engine did not exit");})]);
    await sleep(750);receipt.measurements.push({stage:"after-unload",...await sample()});
    receipt.completedAt=new Date().toISOString();save();console.log(mode+" evaluation complete: "+evidence);
  } catch(error) {receipt.error=error.stack||error.message;save();console.error(mode+": "+error.message);process.exitCode=1;} finally {
    clearInterval(monitor);
    if(child&&receipt.cleanup?.status!=="confirmed-observed-tree-exit")try{receipt.cleanup=await stopOwned(child,childIdentity);}catch(error){receipt.cleanup={status:"unknown",error:error.message};}
    fs.writeFileSync(path.join(evidence,"server.log"),serverLog);save();
  }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports={request,sample,stopOwned};
