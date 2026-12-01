function el(tag,cls,text) {
  const node=document.createElement(tag);
  if(cls)node.className=cls;
  if(text!==undefined)node.textContent=text;
  return node;
}
function button(label,fn,primary=false) {
  const b=el("button","btn conversation-action"+(primary?" conversation-action--primary":""),label);
  b.type="button";b.onclick=fn;return b;
}
function field(label,control) {
  const l=el("label","field",label);l.append(control);return l;
}
export function projectNotePrompt({head,app,conversationId,showDialog}) {
  head.append(button("Project note",async()=>{
    const modal=showDialog("Create a project note");
    const form=el("form","project-note-form stack");
    const project=el("select"),objective=el("textarea"),sources=el("fieldset","note-sources");
    const controls=el("div","row"),error=el("p","status");
    error.setAttribute("role","status");
    objective.rows=3;objective.maxLength=1400;objective.required=true;
    objective.placeholder="Write an onboarding guide for this repository";
    const create=el("button","btn primary","Draft locally");create.type="submit";
    const close=button("Cancel",()=>modal.close());
    const requestId=crypto.randomUUID();
    let target=conversationId,busy=false,epoch=0;
    const update=()=>{create.disabled=busy || !project.value || !objective.value.trim() || !sources.querySelector("input:checked");};
    async function pickSources() {
      const turn=++epoch;
      sources.replaceChildren(el("legend","","Sources for this task"));
      update();if(!project.value)return;
      try {
        const rows=await app.projectNotes("sources",{projectId:project.value});
        if(turn!==epoch)return;
        for(const row of rows) {
          const label=el("label","note-source"),check=el("input");check.type="checkbox";check.value=row.name;
          check.disabled=!row.available;check.checked=row.available;check.onchange=update;
          label.append(check,document.createTextNode(row.name+(row.available?"":" · unavailable")));sources.append(label);
        }
      } catch(e){error.textContent=e.message;}
      update();
    }
    async function loadProjects(selectId) {
      const {projects}=await app.projects("snapshot");
      project.replaceChildren(...projects.map(p=>new Option(p.name,p.id)));
      if(selectId)project.value=selectId;
      if(!projects.length)project.append(new Option("Choose a project folder",""));
      await pickSources();
    }
    const choose=button("Choose folder…",async()=>{
      try {const result=await app.projects("importProject",{});if(!result?.cancelled)await loadProjects(result.project?.id || result.id);}
      catch(e){error.textContent=e.message;}
    });
    objective.oninput=update;project.onchange=pickSources;
    form.append(field("Project",project),choose,field("What should the note accomplish?",objective),sources,
      el("p","muted","Your local model reads the selected excerpts. You review the Markdown before Desktop creates a new file in this folder."),error,controls);
    controls.append(close,create);modal.append(form);create.disabled=true;
    form.onsubmit=async event=>{
      event.preventDefault();if(create.disabled || busy)return;busy=true;update();
      try {
        if(!target)target=(await app.chat("new")).id;
        const result=await app.projectNotes("start",{conversationId:target,projectId:project.value,objective:objective.value.trim(),
          sources:[...sources.querySelectorAll("input:checked")].map(x=>x.value),requestId});
        modal.close();app.openChat(result.conversationId);
      } catch(e){error.textContent=e.message;busy=false;update();}
    };
    try {await loadProjects();objective.focus();} catch(e){error.textContent=e.message;}
  }));
}
const labels={steering:"Updating goal",drafting:"Drafting locally",pausing:"Pause requested",stopping:"Stop requested",paused:"Paused",stopped:"Stopped",
  failed:"Needs attention",stale:"Sources or approval changed",interrupted:"Interrupted",writing:"Saving file",uncertain:"Check file outcome",
  "awaiting-approval":"Ready for review",completed:"File verified",partial:"Closed · unconfirmed"};
export function projectNoteCard(host,t,app) {
  if(host.dataset.noteRevision===String(t.revision))return;
  host.classList.add("project-note-card");host.dataset.noteId=t.id;host.dataset.noteRevision=String(t.revision);
  host.replaceChildren();
  const meta=el("div","note-meta");
  meta.append(el("span","","Project note"),el("strong","note-state",labels[t.status] || "Unknown state"));
  host.append(meta,el("h3","",t.objective),el("p","muted",t.projectName+(t.model?" · "+t.runtime+" · "+t.model:"")));
  if(t.plan) {
    const plan=el("details","note-fold");
    plan.append(el("summary","","Task plan"));
    const names={read:"Read selected source excerpts",draft:"Draft with the local model",approve:"Review and approve the new file",verify:"Verify the saved bytes and record the receipt"};
    const steps=el("ol");for(const step of t.plan)steps.append(el("li","",names[step.kind] || step.kind));
    plan.append(steps);if(t.capability)plan.append(el("p","muted",t.capability.device+" · "+t.capability.route+" · "+t.capability.grant));host.append(plan);
  }
  if(t.sources.length) {
    const refs=el("details","note-fold");refs.append(el("summary","","Sources · "+t.sources.map(x=>x.name).join(", ")));
    for(const source of t.sources)refs.append(el("p","note-digest",source.name+" · lines "+source.lines+" · SHA-256 "+source.sha256));
    if(t.context)refs.append(el("p","note-digest","Micro ECF source map · Harness policy receipt "+t.context.policyReceipt));
    host.append(refs);
  }
  const actions=el("div","note-actions"),status=el("p","status");
  status.setAttribute("role","status");
  let busy=false,restoreEditControls=()=>{};
  function action(label,name,extra=()=>({}),primary=false) {
    const b=button(label,async()=>{
      if(busy)return;busy=true;
      for(const btn of actions.querySelectorAll("button"))btn.disabled=true;
      try {await app.projectNotes(name,{conversationId:t.conversationId,id:t.id,revision:t.revision,...extra()});}
      catch(e){status.textContent=e.message;}
      finally {busy=false;for(const btn of actions.querySelectorAll("button"))btn.disabled=false;restoreEditControls();}
    },primary);actions.append(b);return b;
  }
  if(t.draft) {
    const dest=el("details","note-fold note-destination");
    dest.append(el("summary","",t.file),el("p","note-digest",t.root));
    host.append(el("strong","note-caption",t.receipt?"Verified file":"Proposed new file"),dest);
    if(t.status==="awaiting-approval") {
      const edit=el("textarea","note-editor");edit.rows=7;edit.maxLength=18000;edit.value=t.draft;
      edit.setAttribute("aria-label","Exact Markdown to create");
      host.append(edit);
      const save=action("Save draft edits","edit",()=>({body:edit.value}));
      const approve=action("Approve and create file","approve",()=>({digest:t.digest}),true);
      const dirty=()=>{save.disabled=edit.value===t.draft || !edit.value.trim();approve.disabled=edit.value!==t.draft;};
      restoreEditControls=dirty;edit.oninput=dirty;dirty();
    } else {
      const preview=el("details","note-fold");preview.append(el("summary","","View file contents"),el("pre","note-preview",t.draft));host.append(preview);
    }
  }
  if(["drafting","awaiting-approval","failed","paused","interrupted","stale"].includes(t.status)) {
    const fold=el("details","note-fold");fold.append(el("summary","","Revise goal"));
    const revised=el("textarea");revised.rows=2;revised.maxLength=1400;revised.value=t.objective;
    revised.setAttribute("aria-label","Revised project goal");
    const send=button("Draft revised goal",async()=>{
      send.disabled=true;
      try {await app.projectNotes("steer",{id:t.id,conversationId:t.conversationId,revision:t.revision,objective:revised.value.trim()});}
      catch(e){status.textContent=e.message;send.disabled=false;}
    });
    send.disabled=true;revised.oninput=()=>{send.disabled=!revised.value.trim() || revised.value.trim()===t.objective;};
    fold.append(revised,send);host.append(fold);
  }
  if(["drafting","awaiting-approval"].includes(t.status))action("Pause","pause");
  if(["drafting","awaiting-approval","paused","interrupted","stale","failed"].includes(t.status))action("Stop","stop");
  if(["paused","interrupted","stale","failed"].includes(t.status))action("Regenerate locally","resume",undefined,true);
  if(t.status==="uncertain"){action("Check existing file","reconcile",undefined,true);action("Close as unconfirmed","closeUncertain");}
  if(t.receipt) {
    const receipt=el("details","note-fold");
    receipt.append(el("summary","","Local file receipt · "+t.receipt.bytes+" bytes"),
      el("p","note-digest","SHA-256 "+t.receipt.sha256),el("p","note-digest","Approval "+t.receipt.approvalDigest),
      el("p","note-digest","Receipt "+t.receipt.id),el("p","note-digest",t.memory?.id?"Memory checkpoint "+t.memory.id:"Memory checkpoint pending"));
    host.append(receipt);
    if(!t.memory?.id)action("Save memory checkpoint","checkpoint");
  }
  const ledger=el("details","note-fold");
  ledger.append(el("summary","","Task history · "+t.events.length));
  for(const event of t.events)ledger.append(el("p","","#"+event.cursor+" · "+new Date(event.at).toLocaleTimeString()+" · "+event.detail));
  host.append(el("p","note-latest",t.events.at(-1)?.detail || ""),actions,status,ledger);
}
export function refreshProjectNotes(thread,messages,app) {
  const tasks=new Map(messages.filter(m=>m.kind==="project-note-task").map(m=>[m.projectTask.id,m.projectTask]));
  for(const card of thread.querySelectorAll("[data-note-id]")) {
    const t=tasks.get(card.dataset.noteId);
    if(t && Number(card.dataset.noteRevision)<t.revision)projectNoteCard(card,t,app);
  }
}
