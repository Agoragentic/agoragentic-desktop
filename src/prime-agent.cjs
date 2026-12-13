"use strict";
const path=require("node:path");
const {spawn:defaultSpawn}=require("node:child_process");
const {createHash}=require("node:crypto");
const {createPrimeProgress}=require("./prime-progress.cjs");
const LOCAL=/^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\/(?:v1|inference\/v1)\/?$/i;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_IMAGE_TOTAL_BYTES = 8 * 1024 * 1024;
const MAX_IMAGE_COUNT = 4;
const MAX_IMAGE_MIME = new Set(["image/png", "image/jpeg", "image/webp"]);
function validateImageMessages(messages) {
  let count = 0, total = 0, hasImage = false;
  for (const message of Array.isArray(messages) ? messages : []) {
    if (!Array.isArray(message?.content)) continue;
    for (const part of message.content) {
      if (part?.type !== "image") continue;
      hasImage = true; count++;
      if (count > MAX_IMAGE_COUNT) throw Error("Prime image limit exceeded.");
      if (!MAX_IMAGE_MIME.has(part.mimeType) || typeof part.data !== "string" || !part.data || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(part.data)) throw Error("Prime images must use bounded base64 PNG, JPEG, or WebP data.");
      const bytes = Buffer.from(part.data, "base64");
      if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) throw Error("Prime image exceeds the 4 MiB limit.");
      total += bytes.length;
      if (total > MAX_IMAGE_TOTAL_BYTES) throw Error("Prime image budget exceeded.");
    }
  }
  return { hasImage, count, totalBytes: total };
}
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==="object"?Object.fromEntries(Object.keys(v).sort().map(key=>[key,canonical(v[key])])):v;
const digest=v=>createHash("sha256").update(JSON.stringify(canonical(v))).digest("hex");

function createPrimeAgent({resources,spawn=defaultSpawn,requestTimeoutSeconds=120}={}) {
  if(!Number.isInteger(requestTimeoutSeconds) || requestTimeoutSeconds<1 || requestTimeoutSeconds>600)throw Error("Invalid local model request timeout.");
  const root=path.resolve(resources||".");
  const binary=path.join(root,"prime-agent","agoragentic-pa-runner"+(process.platform==="win32"?".exe":""));
  return function turn(input={}) {
    return new Promise((resolve,reject)=>{
      if(!LOCAL.test(input.endpoint))throw Error("Prime Agent needs a local /v1 or /inference/v1 model endpoint.");
      if(!input.model?.trim())throw Error("Prime Agent requires a model.");
      const tools=input.tools||[];
      if(!Array.isArray(tools)||tools.length>12)throw Error("Prime Agent tool limit exceeded.");
      input.signal?.throwIfAborted();
      const names=new Set(tools.map(t=>t.name)),receipts=new Map();
      if(names.size!==tools.length)throw Error("Duplicate Prime tool names are not allowed.");
      const progress=createPrimeProgress({idleTimeoutMs:requestTimeoutSeconds*1000});
      const toolController=new AbortController();
      const toolSignal=input.signal?AbortSignal.any([input.signal,toolController.signal]):toolController.signal;
      const imageBudget=validateImageMessages(input.messages);
      const packet=JSON.stringify({request_timeout_seconds:requestTimeoutSeconds,endpoint:input.endpoint,model:input.model,system_prompt:input.systemPrompt||"",messages:input.messages||[],tools,api_key:input.token||undefined});
      if(Buffer.byteLength(packet)>(imageBudget.hasImage ? 8 * 1024 * 1024 : 40000))throw Error("Prime context exceeds the local input budget.");
      const child=spawn(binary,[],{cwd:root,shell:false,windowsHide:true,stdio:["pipe","pipe","pipe"],
        env:{SystemRoot:process.env.SystemRoot,windir:process.env.SystemRoot}});
      let pending="",stderr="",finished=false,finalAnswer=null,lastRead="",repeats=0,recoveryUsed=false,chain=Promise.resolve();
      let persistence=Promise.resolve();
      const emitProgress=()=>{
        const snapshot=progress.snapshot();
        persistence=persistence.then(()=>input.onProgress?.(snapshot));
        return persistence;
      };
      const abort=()=>finish(Object.assign(Error("Prime Agent cancelled."),{name:"AbortError"}));
      const timer=setTimeout(()=>finish(Error("Prime Agent timed out.")),(requestTimeoutSeconds+30)*1000);
      const watchdog=setInterval(()=>{if(progress.checkIdle())finish(Error("Prime Agent stopped after an idle progress timeout."));},250);
      timer.unref?.();
      watchdog.unref?.();
      function finish(error,value){
        if(finished)return;
        finished=true;clearTimeout(timer);clearInterval(watchdog);input.signal?.removeEventListener("abort",abort);
        if(error){
          progress.abort(error.message||"Prime run stopped");
          toolController.abort(error);
          child.kill();
        }else progress.settle();
        const snapshot=progress.snapshot();
        // Terminal evidence is returned on the error even if durable storage failed.
        // Serialize saves so a late requested snapshot cannot overwrite unknown.
        persistence=persistence.catch(()=>{}).then(()=>input.onProgress?.(snapshot));
        persistence.then(()=>{
          if(error){error.primeProgress=snapshot;reject(error);}
          else resolve({...value,progress:snapshot});
        },storageError=>{
          const failure=new Error("Could not persist Prime progress.",{cause:storageError});
          failure.primeProgress=snapshot;reject(failure);
        });
      }
      function write(data){
        if(!finished)child.stdin.write(data+"\n",error=>{if(error)finish(error);});
      }
      async function consume(line){
        if(finished)return;
        const event=JSON.parse(line);
        if(event.kind==="error")throw Error(event.message||"Prime Agent failed.");
        if(event.kind==="assistant"){
          if(finalAnswer||!event.text?.trim())throw Error("Missing or duplicate Prime delivery.");
          if(progress.snapshot().receipts.some(row=>row.state==="unknown"))throw Error("Prime stopped because a tool effect is unknown.");
          finalAnswer=event;child.stdin.end();return;
        }
        if(event.kind!=="tool_call"||finalAnswer||!names.has(event.name)||!input.execute)throw Error("Unapproved Prime tool request.");
        if(progress.snapshot().receipts.some(row=>row.state==="unknown"))throw Error("Prime stopped because a tool effect is unknown.");
        if(typeof event.call_id!=="string"||!event.call_id||event.call_id.length>256)throw Error("Invalid tool receipt identifier.");
        const modelIdentity=digest([event.name,event.arguments]);
        const hostIdentity=await input.toolIdentity?.(event.name,event.arguments);
        const identity=hostIdentity==null?modelIdentity:digest([modelIdentity,hostIdentity]);
        const prior=receipts.get(event.call_id);
        if(prior){
          if(prior.identity!==identity)throw Error("A tool receipt identifier was reused for a different request.");
          write(prior.delivery);return;
        }
        if(receipts.size>=16)throw Error("Prime tool budget reached.");
        // A discovered call's read status belongs to its exact target. Resolve
        // once before execution so errors and repeat checks use the same decision.
        const readOnly=input.toolPolicy?.isReadOnly?.(event.name,event.arguments)===true;
        await input.reserveTool?.({identity,name:event.name,callId:event.call_id,readOnly});
        if(finished||toolSignal.aborted)return;
        progress.begin({id:event.call_id,name:event.name,identity});
        await emitProgress();
        if(finished||toolSignal.aborted)return;
        let result,failed=false;
        try{result=await input.execute(event.name,event.arguments,toolSignal,event.call_id);}
        catch(error){
          result={error:String(error.message).slice(0,320),effectStatus:readOnly?"failed":"unknown"};failed=true;
        }
        if(finished||toolSignal.aborted)return;
        if(result?.effectStatus==="failed")failed=true;
        const valueHash=digest([identity,result]);
        if(result?.effectStatus==="unknown")progress.unknown(event.call_id,{reason:result.reason||"tool effect was not observable"});
        else if(failed)progress.fail(event.call_id,{reason:"read-only tool callback failed"});
        else progress.complete(event.call_id,{resultDigest:valueHash});
        await emitProgress();
        if(finished||toolSignal.aborted)return;
        repeats=valueHash===lastRead?repeats+1:0;lastRead=valueHash;
        if(repeats>=2){
          const ledgerRow=progress.get(event.call_id);
          const checkpoint=ledgerRow?.state==="completed"&&ledgerRow.identity===identity&&ledgerRow.resultDigest===valueHash&&input.toolPolicy?.validateReadCheckpoint?.(event,result,ledgerRow,{identity,resultDigest:valueHash})===true;
          if(!readOnly||!checkpoint||recoveryUsed)throw Error("Prime stopped after repeated unverified tool results.");
          recoveryUsed=true;repeats=0;
          result={error:"The read result was unchanged. Perform one fresh read using the same approved read-only tool.",recovery:"validated_read_checkpoint"};
        }
        const delivery=JSON.stringify({kind:"tool_result",call_id:event.call_id,result,is_error:failed});
        if(Buffer.byteLength(delivery)>65536)throw Error("Tool result exceeds the desktop limit.");
        receipts.set(event.call_id,{identity,delivery});write(delivery);
      }
      child.stdin.on?.("error",error=>finish(error));
      child.stdout.setEncoding("utf8");child.stderr.setEncoding("utf8");
      child.stderr.on("data",data=>{stderr=(stderr+data).slice(-1000);});
      child.stdout.on("data",data=>{
        pending+=data;
        if(Buffer.byteLength(pending)>131072)return finish(Error("Prime delivery exceeds the output limit."));
        let i;
        while((i=pending.indexOf("\n"))>=0){
          const line=pending.slice(0,i).trim();pending=pending.slice(i+1);
          if(line)chain=chain.then(()=>consume(line)).catch(error=>finish(error));
        }
      });
      child.on("error",error=>finish(error));
      child.on("close",code=>{void chain.then(()=>{
        if(code!==0||!finalAnswer)finish(Error(stderr||"Prime Agent stopped without a complete delivery."));
        else finish(null,finalAnswer);
      });});
      input.signal?.addEventListener("abort",abort,{once:true});
      if(input.signal?.aborted)abort();
      else emitProgress().then(()=>write(packet)).catch(error=>finish(error));
    });
  };
}
module.exports={createPrimeAgent};
module.exports.validateImageMessages = validateImageMessages;
