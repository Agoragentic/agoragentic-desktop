"use strict";
const path=require("node:path");
const {spawn:defaultSpawn}=require("node:child_process");
const {createHash}=require("node:crypto");
const LOCAL=/^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\/v1\/?$/i;
const digest=v=>createHash("sha256").update(JSON.stringify(v)).digest("hex");

function createPrimeAgent({resources,spawn=defaultSpawn,requestTimeoutSeconds=120}={}) {
  if(!Number.isInteger(requestTimeoutSeconds) || requestTimeoutSeconds<1 || requestTimeoutSeconds>600)throw Error("Invalid local model request timeout.");
  const root=path.resolve(resources||".");
  const binary=path.join(root,"prime-agent","agoragentic-pa-runner"+(process.platform==="win32"?".exe":""));
  return function turn(input={}) {
    return new Promise((resolve,reject)=>{
      if(!LOCAL.test(input.endpoint))throw Error("Prime Agent needs a local /v1 model endpoint.");
      if(!input.model?.trim())throw Error("Prime Agent requires a model.");
      const tools=input.tools||[];
      if(!Array.isArray(tools)||tools.length>12)throw Error("Prime Agent tool limit exceeded.");
      input.signal?.throwIfAborted();
      const names=new Set(tools.map(t=>t.name)),receipts=new Map();
      const packet=JSON.stringify({request_timeout_seconds:requestTimeoutSeconds,endpoint:input.endpoint,model:input.model,system_prompt:input.systemPrompt||"",messages:input.messages||[],tools,api_key:input.token||undefined});
      if(Buffer.byteLength(packet)>40000)throw Error("Prime context exceeds the local input budget.");
      const child=spawn(binary,[],{cwd:root,shell:false,windowsHide:true,stdio:["pipe","pipe","pipe"],
        env:{SystemRoot:process.env.SystemRoot,windir:process.env.SystemRoot}});
      let pending="",stderr="",finished=false,finalAnswer=null,lastRead="",repeats=0,chain=Promise.resolve();
      const abort=()=>finish(Error("Prime Agent cancelled."));
      const timer=setTimeout(()=>finish(Error("Prime Agent timed out.")),(requestTimeoutSeconds+30)*1000);
      timer.unref?.();
      function finish(error,value){
        if(finished)return;
        finished=true;clearTimeout(timer);input.signal?.removeEventListener("abort",abort);
        if(error){child.kill();reject(error);}else resolve(value);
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
          finalAnswer=event;child.stdin.end();return;
        }
        if(event.kind!=="tool_call"||finalAnswer||!names.has(event.name)||!input.execute)throw Error("Unapproved Prime tool request.");
        if(typeof event.call_id!=="string"||!event.call_id||event.call_id.length>256)throw Error("Invalid tool receipt identifier.");
        const identity=digest([event.name,event.arguments]);
        const prior=receipts.get(event.call_id);
        if(prior){
          if(prior.identity!==identity)throw Error("A tool receipt identifier was reused for a different request.");
          write(prior.delivery);return;
        }
        if(receipts.size>=16)throw Error("Prime tool budget reached.");
        let result,failed=false;
        try{result=await input.execute(event.name,event.arguments,input.signal,event.call_id);}
        catch(error){result={error:String(error.message).slice(0,320)};failed=true;}
        const valueHash=digest([identity,result]);
        repeats=valueHash===lastRead?repeats+1:0;lastRead=valueHash;
        if(repeats>=2)throw Error("Prime stopped after three consecutive tool checks returned the same result.");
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
      write(packet);
    });
  };
}
module.exports={createPrimeAgent};
