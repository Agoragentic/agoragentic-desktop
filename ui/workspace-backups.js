export function mountWorkspaceBackups(host,{app}){
 const el=(tag,text)=>{const n=document.createElement(tag);if(text)n.textContent=text;return n;};
 const card=el("section");card.className="settings-card";const title=el("h3","Backups & recovery"),note=el("p","Desktop keeps three recent workspace snapshots locally. Export an encrypted backup for safekeeping; models and attached files are separate. Restoring imports history and receipts without restarting old actions.");note.className="muted";
 const label=el("label","Backup passphrase"),pass=el("input");pass.type="password";pass.autocomplete="new-password";pass.minLength=12;pass.placeholder="At least 12 characters";label.append(pass);
 const status=el("p");status.setAttribute("role","status");const row=el("div");row.className="row";const preview=el("div");
 const action=(text,fn)=>{const b=el("button",text);b.type="button";b.className="btn";b.onclick=async()=>{b.disabled=true;try{await fn();}catch(e){status.textContent=e.message;}finally{b.disabled=false;}};return b;};
 row.append(action("Export encrypted backup…",async()=>{if(pass.value.length<12)throw Error("Enter a passphrase with at least 12 characters and keep it somewhere safe.");const r=await app.settings("exportBackup",{passphrase:pass.value});pass.value="";status.textContent=r.saved?"Encrypted backup saved to "+r.path:"Export cancelled.";}),action("Preview a backup…",async()=>{
  const r=await app.settings("previewBackup",{passphrase:pass.value});pass.value="";preview.replaceChildren();if(!r)return;
  preview.append(el("p",r.conversations+" conversations · "+r.messages+" messages · "+new Date(r.created).toLocaleString()),el("p",r.explanation),action("Restore history as new conversations",async()=>{const result=await app.settings("restoreBackupHistory",{token:r.token});preview.replaceChildren();status.textContent="Restored "+result.restored+" conversations. Existing work was preserved; no past action was replayed.";}));
 }));
 card.append(title,note,label,row,preview,status);host.append(card);
 app.settings("backupStatus").then(r=>{if(r.lastError)status.textContent="Local snapshot needs attention: "+r.lastError;else if(r.lastBackup)status.textContent="Latest verified local snapshot: revision "+r.lastBackup.revision+". "+r.scope;}).catch(e=>status.textContent=e.message);
}
