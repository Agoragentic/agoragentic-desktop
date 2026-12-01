const make = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
};

const actionButton = (text, cls, fn) => {
  const node = make("button", cls, text);
  node.type = "button";
  node.addEventListener("click", fn);
  return node;
};

function safeSourceUrl(value) {
  try {
    const url = new URL(String(value));
    if (url.protocol !== "https:") return null;
    if (!["github.com", "mail.google.com", "notion.so", "www.notion.so"].includes(url.hostname)) return null;
    return url.href;
  } catch (_) { return null; }
}

export function appendWorkSources(parent, sources, app, conversationId) {
  const links = (Array.isArray(sources) ? sources : []).map(item => ({
    label: String(item?.label || item?.title || item?.provider || "Source").slice(0, 180),
    url: safeSourceUrl(item?.url || item?.ref),
  })).filter(item => item.url);
  if (!links.length) return;
  const list = make("div", "github-sources work-source-links");
  list.append(make("small", "muted", "Sources"));
  for (const item of links) {
    const link = document.createElement("a");
    link.href = item.url;
    link.textContent = item.label;
    link.addEventListener("click", event => {
      event.preventDefault();
      app?.workSources?.("openSource", { conversationId, url: item.url }).catch(error => app.notify(error.message));
    });
    list.append(link);
  }
  parent.append(list);
}

export function mountWorkSources(root, app, {conversationId,onSaved}) {
  const panel=make("section","panel work-source-panel"),tabs=make("div","row"),results=make("div","stack work-source-items"),picks=make("div","stack work-source-selected");
  const search=make("input"),status=make("p","status"),authBar=make("div","row"),actions=make("div","row");
  search.type="search";search.placeholder="Search threads";search.setAttribute("aria-label","Search sources");status.setAttribute("role","status");
  let selected=[],revision=0,provider="gmail",seq=0,timer,cursor=null,rows=[],account=null,ready=false,closed=false;
  const key=i=>JSON.stringify([i.provider,i.accountKey,i.id]);
  const label=()=>provider==="gmail"?"Gmail":"Notion";
  const find=(p,items)=>items.some(i=>key(i)===key(p));
  function draw() {
    picks.replaceChildren();
    if(selected.length)picks.append(make("h3","","Selected sources"));
    for(const i of selected){
      const row=make("div","work-source-selected-row");
      row.append(make("span","",(i.provider==="gmail"?"Gmail":"Notion")+" · "+i.title),actionButton("Remove","btn",()=>{selected=selected.filter(v=>key(v)!==key(i));draw();}));
      picks.append(row);
    }
    results.replaceChildren();
    for(const i of rows){
      const row=make("label","work-source-item"),box=make("input");box.type="checkbox";box.checked=find(i,selected);
      box.onchange=()=>{selected=box.checked?[...selected,i]:selected.filter(x=>key(x)!==key(i));draw();};
      row.append(box,make("span","",i.title));results.append(row);
    }
    if(cursor)results.append(actionButton("Load more","btn",()=>load(true)));
  }
  async function load(more=false) {
    const which=provider,token=++seq;
    status.textContent="Loading…";
    try{
      const r=await app.workSources("list",{conversationId,provider:which,query:search.value.trim(),cursor:more?cursor:null});
      if(closed||token!==seq)return;
      const items=r.items.map(i=>({...i,provider:which,accountKey:r.accountKey}));
      rows=more?[...rows,...items.filter(i=>!find(i,rows))]:items;cursor=r.nextCursor;
      draw();status.textContent=rows.length?"":r.hint||"No matches.";
    }catch(e){if(token===seq)status.textContent=e.message;}
  }
  async function check() {
    const which=provider,token=++seq;clearTimeout(timer);
    try{
      const s=await app.workSources("status",{provider:which});
      if(closed||token!==seq)return;
      account=s;authBar.replaceChildren();
      if(s.connected){authBar.append(make("span","muted",s.accountLabel||"Connected"));await load();return;}
      rows=[];cursor=null;draw();
      if(s.authPending){
        status.textContent=s.userCode?"Enter "+s.userCode+" in the sign-in window.":"Finish sign-in in your browser.";
        authBar.append(actionButton("Cancel sign-in","btn",async()=>{try{await app.workSources("cancel",{provider:which});if(which===provider)await check();}catch(e){status.textContent=e.message;}}));
        timer=setTimeout(check,1600);
      }else{
        status.textContent=s.authMessage||"";
        authBar.append(actionButton("Connect "+label(),"btn primary",async()=>{
          try{await app.workSources("connect",{provider:which});if(which===provider)await check();}catch(e){status.textContent=e.message;}
        }),actionButton("Connection settings","btn",()=>{root.closest("dialog")?.close();app.openConnections();}));
      }
    }catch(e){if(token===seq)status.textContent=e.message;}
  }
  for(const [id,title] of [["gmail","Gmail"],["notion","Notion"]]){
    const b=actionButton(title,"btn",()=>{
      provider=id;search.value="";search.placeholder=id==="gmail"?"Search threads":"Search pages";rows=[];cursor=null;account=null;
      for(const v of tabs.children)v.setAttribute("aria-pressed",String(v===b));draw();if(ready)void check();
    });
    b.setAttribute("aria-pressed",String(id===provider));tabs.append(b);
  }
  search.addEventListener("input",()=>{clearTimeout(timer);if(account?.connected){++seq;timer=setTimeout(()=>load(),300);}});
  const save=actionButton("Save selected sources","btn primary",async()=>{
    save.disabled=true;
    try{const res=await app.workSources("save",{conversationId,revision,selected:selected.map(({provider,id,accountKey})=>({provider,id,accountKey}))});onSaved?.(res);}
    catch(e){status.textContent=e.message;}finally{save.disabled=false;}
  });
  save.disabled=true;actions.append(save);
  panel.append(make("p","muted","Choose threads and pages for this repository chat. The picker shows titles. Saving reads the selected records."),tabs,search,authBar,status,results,picks,actions);
  root.replaceChildren(panel);
  const close=()=>{closed=true;++seq;clearTimeout(timer);};root.closest("dialog")?.addEventListener("close",close,{once:true});
  app.workSources("snapshot",{conversationId}).then(v=>{if(closed)return;revision=v.revision;selected=v.selected;ready=true;save.disabled=false;draw();void check();}).catch(e=>{status.textContent=e.message;});
  return {close};
}
