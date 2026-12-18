import {mountConnectedApps} from "./connected-apps.js";
import {mountProfile} from "./user-profile.js";
function node(tag,txt,cls){const x=document.createElement(tag);if(txt)x.textContent=txt;if(cls)x.className=cls;return x;}
function button(text,fn,cls="btn"){const b=node("button",text,cls);b.type="button";b.onclick=fn;return b;}
function dialog(name){
  const d=node("dialog","","workspace-dialog welcome-dialog"),h=node("h2",name);
  d.setAttribute("aria-label",name);d.append(h);document.body.append(d);d.onclose=()=>d.remove();d.showModal();return d;
}
export function openAppPicker(app,onDone){
  const d=dialog("Connect an app"),host=node("div"),actions=node("div","","row");
  actions.append(button("Close",()=>d.close()));
  if(onDone){const next=button("Continue",async()=>{next.disabled=true;try{await onDone();d.close();}catch(e){app.notify(e.message);next.disabled=false;}},"btn primary");actions.append(next);}
  d.append(host,actions);
  d.classList.add("app-picker");
  host.className = "app-picker-body";
  const catalog = mountConnectedApps(host, app, { picker: true });
  d.addEventListener("close", () => catalog.then(view => view.close()), { once: true });
}
export async function mountWelcome(root,app){
  let state=await app.companion("snapshot");
  async function advance(stage){
    state=await app.companion("advance",{stage,expectedRevision:state.revision});draw();
  }
  function draw(){
    root.replaceChildren();
    if(state.stage==="done"){root.append(button("Connect an app",()=>openAppPicker(app)));return;}
    const help=node("p",state.stage==="apps"?"Give your agent a work source to get started.":"Your agent can learn about your work from sources you choose.","muted");
    const row=node("div","","row");
    if(state.stage==="apps"){
      row.append(button("Connect an app",()=>openAppPicker(app,()=>advance("sources")),"btn primary"),button("Skip for now",()=>advance("sources").catch(e=>app.notify(e.message))));
    }else{
      row.append(button("Personalize my agent",async()=>{
        const d=dialog("Personalize my agent"),host=node("div"),actions=node("div","","row");
        const importFile=button("Add a local document",async()=>{try{const outcome=await app.connections("importFile");if(!outcome?.cancelled)await mountProfile(host,app);}catch(e){app.notify(e.message);}});
        const refresh=button("Read connected apps",async()=>{
          refresh.disabled=true;
          try{const state=await app.managed("snapshot");for(const p of state.providers.filter(x=>x.connected&&x.canRead))await app.managed("read",{provider:p.id});await mountProfile(host,app);}
          catch(e){app.notify(e.message);}finally{refresh.disabled=false;}
        });
        actions.append(button("Close",()=>d.close()),button("Finish onboarding",async()=>{try{await advance("done");d.close();}catch(e){app.notify(e.message);}},"btn primary"));
        d.append(importFile,refresh,host,actions);await mountProfile(host,app);
      },"btn primary"),button("Skip for now",()=>advance("done").catch(e=>app.notify(e.message))));
    }
    root.append(help,row);
  }
  draw();
}
