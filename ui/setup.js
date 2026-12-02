import { mountDesktopInference } from "./desktop-inference.js";
import { mountLibrary } from "./library.js";
import { mountProviders } from "./providers.js";
import { gpuOf } from "./os.js";
import { mountUsageReporting } from "./usage-reporting.js";

const gib = bytes => (bytes / 1073741824).toFixed(1) + " GiB";

export function mountSetup(container, app) {
  const page = document.createElement("div");
  page.className = "setup-page";
  page.innerHTML = `
    <header class="setup-welcome"><img src="brand.png" alt="Agoragentic" width="50" height="50"><h1>Set up Agoragentic</h1><p class="setup-lede">Start a private conversation with a model that runs on this computer.</p></header>
    <section class="panel setup-quick" aria-label="Recommended setup">
      <h2 class="setup-model">Finding a model for this computer…</h2><p class="setup-hardware muted"></p><p class="setup-location muted"></p>
      <button class="btn primary setup-primary" data-action="quick" disabled>Quick setup</button>
      <p class="muted">After the reply test, this becomes your default local model. It also handles harder work when you use a smaller default model. You can change this in Settings → Models.</p>
      <progress hidden aria-label="Model transfer"></progress><p class="setup-progress" role="status" aria-live="polite"></p><button class="btn" data-action="cancel" hidden>Cancel transfer</button>
    </section>
    <details class="setup-inference"><summary>Use existing Codex, Claude or an API</summary><div></div></details>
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
  const primary = action("quick"), cancel=action("cancel"), meter=one("progress");
  const progress=one(".setup-progress"), custom=one("fieldset");
  let recommendation, loading=true, busy=false, operation="", poll, detectionFailed=false;
  if(app.onExit){
    const exit=document.createElement("button");exit.className="btn";exit.textContent="Back to workspace";
    exit.onclick=()=>{if(!busy)app.onExit()};page.append(exit);
  }
  function controls(){
    primary.disabled=busy||loading;custom.disabled=busy||loading;
    page.querySelectorAll("details").forEach(details=>details.inert=busy);
  }
  async function detect(refresh=false){
    loading=true;controls();
    try {
      if(refresh) await app.library("hardware", {refresh:true});
      const [hw,spec,library]=await Promise.all([app.library("hardware"),app.library("recommend"),app.library("list")]);
      recommendation=spec;detectionFailed=false;
      one(".setup-model").textContent=spec ? spec.label : "Included offline starter";
      one(".setup-hardware").textContent=[gpuOf(hw)?.name || "CPU inference",(hw.ramMiB/1024).toFixed(1)+" GiB RAM",gpuOf(hw) && (gpuOf(hw).freeMiB/1024).toFixed(1)+" GiB GPU memory free"].filter(Boolean).join(" · ");
      one(".setup-location").textContent=spec
        ? [spec.recommendation?.reason, gib(spec.bytes)+" model", spec.installed ? "Already on "+(spec.path || library.directory) : "Will save to "+library.directory].filter(Boolean).join(" · ")
        : "No larger catalog model fits the current estimate. The included Qwen2.5 0.5B starter is the basic fallback.";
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
    cancel.hidden=false;progress.textContent="Checking the model on your selected drive…";
    poll=setInterval(async()=>{try{const status=await app.library("status",{operationId:current});if(operation===current)report(status);}catch{}},600);
    try {await app.library("download",{id,operationId:current});}
    finally {clearInterval(poll);operation="";cancel.hidden=true;meter.hidden=true;}
  }
  async function finish(provider, fields={}){
    progress.textContent="Loading the model and testing a real reply…";
    const proof=await app.setup("verify",{provider,...fields});
    progress.textContent="Verified on "+(proof.device||proof.backend||provider)+". Opening Conversations…";
    await app.setup("finish",{provider,...fields,model:proof.model});
    app.onFinish();
  }
  async function run(fn){
    if(busy||loading)return;
    busy=true;controls();progress.textContent="";
    try{await fn();}catch(error){progress.textContent=error.message;primary.textContent="Retry quick setup";}
    finally{busy=false;controls();}
  }
  action("quick").onclick=()=>run(async()=>{
    if(detectionFailed)return detect();
    if(!recommendation)return finish("starter");
    await transfer(recommendation.id);await finish("library",{id:recommendation.id});
  });
  action("cancel").onclick=async()=>{if(operation){try{await app.library("cancel",{operationId:operation});}catch(error){progress.textContent=error.message;}}};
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
