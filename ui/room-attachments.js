import { renderOffice } from "./office-preview.js";
import {controlIcon} from "./control-icon.js";
import {parseDelimited} from "./timeline.js";

const drafts = new Map();
const maxBytes = 12 * 1024 * 1024;
function el(tag, cls, text) {
  const node=document.createElement(tag);
  if (cls) node.className=cls;
  if (text) node.textContent=text;
  return node;
}
function button(text, cls, click) {
  const node=el("button",cls,text);
  node.type="button";
  node.addEventListener("click",click);
  return node;
}
function sizeLabel(n) {
  if (n>=1048576) return (n/1048576).toFixed(1)+" MiB";
  return n>=1024 ? Math.ceil(n/1024)+" KiB" : n+" B";
}
function previewCard(item, api, conversationId, liveUrls) {
  const card=el("details","attachment-file");
  const title=el("summary");
  title.title="Preview "+item.name;
  title.append(controlIcon("documents"),el("strong","attachment-name",item.name),el("small","attachment-size",sizeLabel(item.size)));
  const body=el("div","attachment-content");
  card.append(title,body);
  let ticket=0,url;
  function clear() {
    if (url) {URL.revokeObjectURL(url);liveUrls.delete(url);url=null;}
    body.replaceChildren();
  }
  card.addEventListener("toggle",async()=>{
    const current=++ticket;
    clear();
    if (!card.open) return;
    body.textContent="Opening preview…";
    try {
      const preview=await api.roomAttachments("readPreview",{conversationId,id:item.id});
      if (current!==ticket || !card.open || !card.isConnected) return;
      body.replaceChildren();
      if (preview.kind==="text" && /\.(csv|tsv)$/i.test(item.name||"")) {
        // Spreadsheet-like files show as a table, with the first row as headers.
        const {rows,truncated}=parseDelimited(preview.text,{delimiter:/\.tsv$/i.test(item.name)?"\t":","});
        const wrap=el("div","attachment-table-wrap"),table=el("table","attachment-table");
        const [header,...rest]=rows;
        if (header) { const tr=el("tr"); for (const h of header) tr.append(el("th","",h)); const thead=el("thead"); thead.append(tr); table.append(thead); }
        const tbody=el("tbody");
        for (const r of rest) { const tr=el("tr"); for (const c of r) tr.append(el("td","",c)); tbody.append(tr); }
        table.append(tbody); wrap.append(table); body.append(wrap);
        if (truncated || preview.truncated) body.append(el("small","","Preview shows the first "+rows.length+" rows"));
      } else if (preview.kind==="office") {
        renderOffice(body, preview);
      } else if (preview.kind==="text") {
        body.append(el("pre","attachment-preview-text",preview.text));
        if (preview.truncated) body.append(el("small","","Preview shortened"));
      } else if (preview.kind==="image" && preview.data) {
        url=URL.createObjectURL(new Blob([preview.data],{type:preview.mime}));
        liveUrls.add(url);
        const img=el("img","attachment-preview-image");
        img.alt="Preview of "+item.name;
        img.onerror=()=>{clear();body.textContent="This image could not be decoded.";};
        img.src=url;body.append(img);
      } else {
        body.textContent=(preview.error ? preview.error+" " : "")+(item.mime || "Binary file")+" · "+sizeLabel(item.size);
      }
    } catch {
      if (current===ticket && card.isConnected) body.textContent="Could not read the file. Close and reopen to retry.";
    }
  });
  return card;
}

export function createAttachmentComposer({root, dropTarget, toolbar, box, app, conversationId, onChange}) {
  let session=drafts.get(conversationId);
  if (!session) {session={rows:new Map(),render:null};drafts.set(conversationId,session);}
  const {rows}=session;
  const pendingUrls=new Set();
  let disposed=false, loaded=false, loadingError="";
  const panel=el("div","attachment-materials");
  const input=el("input");
  input.type="file";input.multiple=true;input.hidden=true;
  input.setAttribute("aria-label","Choose files");
  const choose=button("Files","btn conversation-action attachment-choose",()=>input.click());
  choose.prepend(controlIcon("documents"));
  choose.setAttribute("aria-label","Attach files");
  choose.title="Attach files · You can also drop or paste files into this chat";
  toolbar.insertBefore(choose,toolbar.querySelector(".model-picker"));
  root.insertBefore(panel,box);root.append(input);
  const refresh=()=>session.render?.();
  function render() {
    if (disposed) return;
    for (const url of pendingUrls) URL.revokeObjectURL(url);
    pendingUrls.clear();
    panel.replaceChildren();
    if (loadingError) panel.append(button("Reload attachments","attachment-retry",hydrate));
    for (const row of rows.values()) {
      const card=el("div","attachment-card attachment-"+row.status);
      card.dataset.attachmentId=row.id;
      if (row.status==="ready") card.append(previewCard(row,app,conversationId,pendingUrls));
      else {
        const info=el("div","attachment-progress");
        info.append(el("strong","attachment-name",row.name),el("small","attachment-status",row.error || "Adding file…"));
        card.append(info);
      }
      if (row.status==="failed" && row.file?.size<=maxBytes && row.file.size>0) {
        card.append(button("Retry","attachment-retry",()=>void stage(row)));
      }
      const remove=button("×","attachment-remove",()=>void removeRow(row));
      remove.setAttribute("aria-label","Remove "+row.name);
      card.append(remove);panel.append(card);
    }
    panel.hidden=!panel.childElementCount;
    onChange?.();
  }
  session.render=render;
  async function hydrate() {
    loaded=false;loadingError="";render();
    try {
      const prior=new Set([...rows.values()].filter(x=>x.status==="ready").map(x=>x.id));
      const list=await app.roomAttachments("list",{conversationId});
      if (disposed) return;
      for (const item of list) {rows.set(item.id,item);prior.delete(item.id);}
      for (const id of prior) rows.delete(id);
      loaded=true;
    } catch {loadingError="Could not load attachments";}
    render();
  }
  async function stage(row) {
    if (!rows.has(row.id) || row.status==="uploading") return;
    row.status="uploading";row.error="";refresh();
    try {
      if (!row.size || row.size>maxBytes) throw Error("Choose a nonempty file up to 12 MiB.");
      const bytes=new Uint8Array(await row.file.arrayBuffer());
      if (!rows.has(row.id)) return;
      const saved=await app.roomAttachments("stage",{conversationId,name:row.name,mime:row.file.type,bytes});
      if (!rows.has(row.id)) {
        await app.roomAttachments("remove",{conversationId,id:saved.id});
        return;
      }
      rows.delete(row.id);
      rows.set(saved.id,saved);
    } catch (error) {
      row.status="failed";
      row.error=error.message?.includes("48 M") || error.message?.includes("8 files") ? error.message.split("Error: ").at(-1) :
        (!row.size || row.size>maxBytes ? "Choose a nonempty file up to 12 MiB." : "Could not save this file.");
    }
    refresh();
  }
  async function removeRow(row) {
    if (row.status==="ready" || row.status==="unavailable") {
      try {await app.roomAttachments("remove",{conversationId,id:row.id});}
      catch {row.error="Could not remove this file.";row.status="remove-failed";refresh();return;}
    } else if (row.status==="remove-failed") {
      row.status="ready";return removeRow(row);
    }
    rows.delete(row.id);refresh();
  }
  function accept(files) {
    for (const file of files) {
      const row={id:crypto.randomUUID(),file,name:file.name || "Pasted file",size:file.size,status:"new"};
      rows.set(row.id,row);void stage(row);
    }
  }
  input.onchange=()=>{accept(input.files);input.value="";};
  const filesDrag=e=>Array.from(e.dataTransfer?.types || []).includes("Files");
  const drag=e=>{if(filesDrag(e)){e.preventDefault();root.classList.add("room-drop-active");}};
  const leave=e=>{if(!dropTarget.contains(e.relatedTarget))root.classList.remove("room-drop-active");};
  const drop=e=>{
    if (!filesDrag(e)) return;
    e.preventDefault();root.classList.remove("room-drop-active");accept(e.dataTransfer.files);
  };
  const paste=e=>{
    const data=e.clipboardData;
    const files=data?.files?.length ? [...data.files] : [...(data?.items || [])].filter(x=>x.kind==="file").map(x=>x.getAsFile()).filter(Boolean);
    if (files.length) {e.preventDefault();accept(files);}
  };
  const listeners={dragenter:drag,dragover:drag,dragleave:leave,drop,paste};
  for (const [name,fn] of Object.entries(listeners)) dropTarget.addEventListener(name,fn);
  void hydrate();
  return {
    getReady:()=>[...rows.values()].filter(x=>x.status==="ready"),
    hasDraft:()=>rows.size>0,
    canSubmit:()=>loaded && [...rows.values()].every(x=>x.status==="ready"),
    dispose() {
      disposed=true;
      if (session.render===render) session.render=null;
      for (const url of pendingUrls) URL.revokeObjectURL(url);
      for (const [name,fn] of Object.entries(listeners)) dropTarget.removeEventListener(name,fn);
      choose.remove();panel.remove();input.remove();
      if (!rows.size && drafts.get(conversationId)===session) drafts.delete(conversationId);
    },
  };
}

export function appendAttachmentMaterials(parent, attachments, {app,conversationId,liveUrls}) {
  const list=el("div","message-attachments");
  for (const item of attachments) list.append(previewCard(item,app,conversationId,liveUrls));
  parent.append(list);
}
