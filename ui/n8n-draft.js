const item=(tag,text,cls="")=>{
  const el=document.createElement(tag);
  el.className=cls;
  el.textContent=text;
  return el;
};
export async function previewN8nDraft({rpc,id,status}) {
  const { details, json, digest }=await rpc("n8nDraft",{id});
  const panel=item("dialog","","workspace-dialog");
  panel.setAttribute("aria-label","Preview n8n draft");
  panel.addEventListener("close",()=>panel.remove(),{once:true});
  const view=item("div","","chat-work-list");
  panel.append(view);
  view.append(item("h2","Preview n8n draft"),item("p","Inactive workflow · Manual trigger · Sample data only","muted"),
    item("strong",details.approved.objective),item("p",details.approved.method),
    item("p","The exported file includes the skill name, goal and method as text. Review these for private information before sharing. It contains no account connections.","muted"));
  const branches=item("div","","chat-work-card");
  branches.append(item("strong","Sample branches"));
  for(const preview of details.previews) branches.append(item("p",preview.sample+" → "+preview.action,"muted"));
  view.append(branches);
  for(const message of details.manualMapping) view.append(item("p",message,"muted"));
  const full=item("details","");
  const code=item("textarea","");
  code.readOnly=true;code.value=json;code.rows=10;code.setAttribute("aria-label","Exported JSON");
  full.append(item("summary","View exact JSON"),code);
  const save=item("button","Save JSON…","btn primary");
  const cancel=item("button","Cancel","btn ghost");
  const controls=item("div","","chat-work-actions"),error=item("p","","status");
  error.setAttribute("role","alert");
  controls.append(save,cancel);
  view.append(full,error,controls);
  cancel.onclick=()=>panel.close();
  save.onclick=async()=>{
    save.disabled=true;
    try {
      if ((await rpc("saveN8nDraft",{id,digest})).saved) {
        status.textContent="Inactive n8n draft saved. Import the JSON in n8n to review the sample branches.";
        panel.close();
      }
    } catch(e) {error.textContent=e.message;}
    finally {save.disabled=false;}
  };
  document.body.append(panel);
  panel.showModal();
}
