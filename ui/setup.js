import { mountAgentOnboarding } from "./agent-onboarding.js";
import { mountDesktopInference } from "./desktop-inference.js";
import { mountLibrary } from "./library.js";
import { mountProviders } from "./providers.js";
import { gpuOf } from "./os.js";
import { mountUsageReporting } from "./usage-reporting.js";

const gib = bytes => (bytes / 1073741824).toFixed(1) + " GiB";

function resourceRecovery(message) {
  if (/RAM headroom is below/i.test(message)) return {
    title: "Could not confirm enough free RAM",
    help: "Desktop could not confirm enough free RAM to test this model. If other apps are using memory, close one you are not using, then retry."
  };
  if (/selected GPU headroom is below/i.test(message)) return {
    title: "Could not confirm enough free GPU memory",
    help: "Another app may be using GPU memory, or its current usage could not be checked. Pause other GPU work when convenient, then retry the model test."
  };
  if (/fresh (?:RAM|GPU|unified-memory GPU|selected-resource pressure|resource) evidence|resource plan snapshot timed out/i.test(message)) return {
    title: "Could not check available memory",
    help: "Desktop could not get a current memory reading. Retry the model test to check again."
  };
  if (/resource pressure has not completed its recovery dwell/i.test(message)) return {
    title: "Waiting for memory to recover",
    help: "Available memory is still settling after other work. Wait a moment, then retry the model test."
  };
  return null;
}

export function mountSetup(container, app) {
  const page = document.createElement("div");
  page.className = "setup-page";
  page.innerHTML = `
    <header class="setup-welcome"><img src="brand.png" alt="Agoragentic" width="50" height="50"><h1>Set up Agoragentic</h1><p class="setup-lede">Start a private conversation with a model that runs on this computer.</p></header>
    <section class="panel setup-quick" aria-label="Recommended setup">
      <h2 class="setup-model">Finding a model for this computer…</h2><p class="setup-hardware muted"></p><p class="setup-location muted"></p>
      <p class="setup-license muted" hidden>Liquid Fusion uses the LFM Open License with a $10M annual revenue threshold for commercial use. <button class="btn ghost small" data-action="license">Review Liquid Fusion license</button></p>
      <button class="btn primary setup-primary" data-action="quick" disabled>Quick setup</button>
      <p class="muted">Liquid Fusion VL 2B reads text and images offline. Test it to enable automatic routing for harder work. Qwen 0.5B stays available for low-memory text replies. You can choose other models in Settings → Models.</p>
      <progress hidden aria-label="Model transfer"></progress><p class="setup-progress" role="status" aria-live="polite"></p><button class="btn" data-action="cancel" hidden>Cancel transfer</button>
      <section class="setup-recovery" hidden aria-label="Model setup recovery">
        <h3></h3><p class="setup-recovery-help"></p><p class="setup-recovery-saved muted"></p>
        <div class="setup-actions"><button class="btn primary" data-action="retry-test">Retry model test</button><button class="btn" data-action="recovery-starter">Try included starter</button><button class="btn" data-action="recovery-recommended">Back to recommended model</button><button class="btn" data-action="recovery-inference">Use Codex, Claude or an API</button></div>
        <details><summary>Technical details</summary><p class="setup-recovery-detail muted" data-no-translate></p></details>
      </section>
    </section>
    <details class="setup-inference"><summary>Use existing Codex, Claude or an API</summary><div></div></details>
    <details class="setup-agent-plan"><summary>Preview agent setup without an account</summary></details>
    <details class="setup-customize"><summary>Customize</summary><fieldset>
      <div class="setup-actions"><button class="btn" data-action="folder">Choose drive or folder</button><button class="btn" data-action="check">Check hardware again</button><button class="btn" data-action="starter">Use included offline starter</button></div>
      <details class="setup-more-local"><summary>Other local models and Hugging Face</summary><div></div></details>
      <details class="setup-server"><summary>Use a local model server</summary><label class="field">Endpoint<input name="endpoint" value="http://127.0.0.1:1234/v1"></label><label class="field">Model<input name="model" list="setup-model-list"><datalist id="setup-model-list"></datalist></label><div class="setup-actions"><button class="btn" data-action="models">Find models</button><button class="btn" data-action="server">Test and use server</button></div></details>
      <details class="setup-hosted"><summary>Connect an AI provider</summary><div></div></details>
    </fieldset></details>
    <button class="btn" data-action="skip">Open workspace without setup</button>`;
  container.replaceChildren(page);
  void mountUsageReporting(page, app);
  const one = selector => page.querySelector(selector);
  const action = name => one('[data-action="'+name+'"]');
  mountAgentOnboarding(one(".setup-agent-plan"));
  const primary = action("quick"), cancel=action("cancel"), meter=one("progress");
  const progress=one(".setup-progress"), custom=one("fieldset");
  const recovery=one(".setup-recovery");
  let recommendation, loading=true, busy=false, operation="", poll, detectionFailed=false;
  let verificationRequest=null, retryRequest=null;
  if(app.onExit){
    const exit=document.createElement("button");exit.className="btn";exit.textContent="Back to workspace";
    exit.onclick=()=>{if(!busy)app.onExit()};page.append(exit);
  }
  function controls(){
    primary.disabled=busy||loading;custom.disabled=busy||loading;
    primary.hidden=!recovery.hidden;
    recovery.querySelectorAll("button").forEach(button=>button.disabled=busy||loading);
    page.querySelectorAll("details").forEach(details=>details.inert=busy);
  }
  async function detect(refresh=false){
    loading=true;controls();
    try {
      if(refresh) await app.library("hardware", {refresh:true});
      const [hw,spec,library]=await Promise.all([app.library("hardware"),app.library("recommend"),app.library("list")]);
      recommendation=spec;detectionFailed=false;
      one(".setup-license").hidden=spec?.id!=="liquid-fusion-vl-2b-q4km";
      one(".setup-model").textContent=spec ? spec.label : "Included offline starter";
      one(".setup-hardware").textContent=[gpuOf(hw)?.name || "CPU inference",(hw.ramMiB/1024).toFixed(1)+" GiB RAM",gpuOf(hw) && (gpuOf(hw).freeMiB/1024).toFixed(1)+" GiB GPU memory free"].filter(Boolean).join(" · ");
      one(".setup-location").textContent=spec
        ? [spec.recommendation?.reason, gib(spec.totalBytes || spec.bytes)+ (spec.projector ? " model and vision files" : " model"), spec.bundled ? "Included with Desktop · No download needed" : spec.installed ? "Already on "+(spec.path || library.directory) : "Will save to "+library.directory].filter(Boolean).join(" · ")
        : "Liquid Fusion does not fit the current memory or storage estimate. The included Qwen 2.5 0.5B is the low-memory fallback. Check again when more memory is free.";
      primary.textContent=spec ? (spec.installed ? "Test & use "+spec.label : "Download, test & use "+spec.label) : "Use included offline starter";
    } catch(error) {
      detectionFailed=true;one(".setup-model").textContent="Hardware check interrupted";progress.textContent=error.message;primary.textContent="Retry hardware check";
    } finally {loading=false;controls();}
  }
  function report(status){
    if(!status.active || !page.isConnected)return;
    meter.hidden=false;meter.max=status.total||1;meter.value=status.bytes||0;
    progress.textContent=status.phase+" · "+gib(status.bytes||0)+" of "+gib(status.total||0);
    cancel.hidden=false;
  }
  async function transfer(id){
    operation=crypto.randomUUID();
    const current=operation;
    cancel.hidden=false;progress.textContent=recommendation?.bundled ? "Verifying the included model and vision files…" : "Checking the model on your selected drive…";
    poll=setInterval(async()=>{try{const status=await app.library("status",{operationId:current});if(operation===current)report(status);}catch{}},600);
    try {await app.library("download",{id,operationId:current});}
    finally {clearInterval(poll);operation="";cancel.hidden=true;meter.hidden=true;}
  }
  async function finish(provider, fields={}){
    verificationRequest={provider,fields:{...fields}};
    progress.textContent="Loading the model and testing a real reply…";
    const proof=await app.setup("verify",{provider,...fields});
    progress.textContent="Verified on "+(proof.device||proof.backend||provider)+". Opening Conversations…";
    await app.setup("finish",{provider,...fields,model:proof.model});
    app.onFinish();
  }
  async function run(fn){
    if(busy||loading)return;
    verificationRequest=null;retryRequest=null;recovery.hidden=true;
    busy=true;controls();progress.textContent="";
    try{await fn();}catch(error){
      const message=String(error?.message || error);
      const guidance=verificationRequest && ["starter","library"].includes(verificationRequest.provider) && resourceRecovery(message);
      if(guidance){
        retryRequest=verificationRequest;
        recovery.querySelector("h3").textContent=guidance.title;
        one(".setup-recovery-help").textContent=guidance.help;
        one(".setup-recovery-saved").textContent=verificationRequest.provider==="library"
          ? "Your model file is saved. Retrying this test does not download it again."
          : "The included starter is already on this computer. Retrying does not download a model.";
        one(".setup-recovery-detail").textContent=message;
        action("recovery-starter").hidden=verificationRequest.provider==="starter";
        action("recovery-recommended").hidden=!recommendation || (verificationRequest.provider==="library" && verificationRequest.fields.id===recommendation.id);
        recovery.hidden=false;progress.textContent="The model test did not finish. Choose a next step below.";
      }else{progress.textContent=message;primary.textContent="Retry quick setup";}
    }
    finally{busy=false;controls();}
  }
  action("retry-test").onclick=()=>{
    const request=retryRequest;
    if(request)void run(()=>finish(request.provider,request.fields));
  };
  action("recovery-starter").onclick=()=>run(()=>finish("starter"));
  action("recovery-recommended").onclick=()=>{retryRequest=null;recovery.hidden=true;progress.textContent="";controls();primary.focus();};
  action("recovery-inference").onclick=()=>{
    const details=one(".setup-inference");details.open=true;
    details.querySelector("summary").focus();details.scrollIntoView({block:"nearest"});
  };
  action("quick").onclick=()=>run(async()=>{
    if(detectionFailed)return detect();
    if(!recommendation)return finish("starter");
    await transfer(recommendation.id);await finish("library",{id:recommendation.id});
  });
  action("cancel").onclick=async()=>{if(operation){try{await app.library("cancel",{operationId:operation});}catch(error){progress.textContent=error.message;}}};
  action("license").onclick=async()=>{try{await app.setup("openLicense");}catch(error){progress.textContent=error.message;}};
  action("starter").onclick=()=>run(()=>finish("starter"));
  action("skip").onclick=async()=>{
    if(busy)return;
    busy=true;controls();action("skip").disabled=true;
    try { await app.setup("skip");app.onFinish(); }
    catch(error){progress.textContent=error.message;busy=false;action("skip").disabled=false;controls();}
  };
  action("folder").onclick=()=>run(async()=>{const result=await app.library("chooseDirectory");if(!result.cancelled){one(".setup-more-local > div").replaceChildren();one(".setup-more-local").open=false;await detect();}});
  action("check").onclick=()=>run(()=>detect(true));
  action("server").onclick=()=>run(()=>finish("server",{endpoint:one("[name=endpoint]").value,model:one("[name=model]").value}));
  action("models").onclick=()=>run(async()=>{
    const list=await app.chat("models",{endpoint:one("[name=endpoint]").value});
    const names=list.map(x=>x.id || x);one("datalist").replaceChildren(...names.map(id=>new Option(id,id)));
    if(names.length)one("[name=model]").value=names[0];
    progress.textContent=names.length+" models available.";
  });
  one(".setup-more-local").ontoggle=async event=>{
    const node=event.currentTarget, body=node.querySelector(":scope > div");
    if(node.open && !body.childElementCount)await mountLibrary(body,app,{onFinish:app.onFinish});
  };
  one(".setup-inference").ontoggle=async event=>{
    const node=event.currentTarget,body=node.querySelector("div");
    if(node.open && !body.childElementCount){
      try{await mountDesktopInference(body,app,async()=>{await app.setup("skip");app.onFinish();});}
      catch(error){progress.textContent=error.message;}
    }
  };
  one(".setup-hosted").ontoggle=async event=>{
    const node=event.currentTarget,body=node.querySelector(":scope > div");
    if(!node.open||body.childElementCount)return;
    try{const [list,current]=await Promise.all([app.providers("list"),app.settings("get")]);
      mountProviders(body,{current,notify:app.notify,providers:{list,saveKey:(provider,key)=>app.providers("setKey",{provider,key}),models:provider=>app.providers("models",{provider})},onSelect:async({provider,model})=>{await app.settings("save",{provider,model,endpoint:current.endpoint});await app.setup("skip");app.onFinish();}});
    }catch(error){progress.textContent=error.message;}
  };
  // A renderer reload can leave a main-process transfer running.
  // Reattach to its receipt before inviting the user to verify it.
  async function start(){
    await detect();
    try{
      const active=await app.library("status");if(!active.active||busy)return;
      busy=true;operation=active.operationId;controls();report(active);
      const watch=setInterval(async()=>{
        if(!page.isConnected){clearInterval(watch);return;}
        try{const status=await app.library("status",{operationId:active.operationId});
          if(status.active)return report(status);
          clearInterval(watch);operation="";busy=false;cancel.hidden=meter.hidden=true;
          await detect();progress.textContent="Transfer ended. Choose Quick setup to check the file and test the model.";
        }catch(error){clearInterval(watch);operation="";busy=false;cancel.hidden=meter.hidden=true;controls();progress.textContent=error.message;}
      },700);
    }catch(error){progress.textContent=error.message;}
  }
  void start();
}
