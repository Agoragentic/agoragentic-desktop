"use strict";
const {accountKey} = require("./delegation-policy.cjs");
const {GOOGLE_PILOT_MESSAGE} = require("./connections.cjs");
const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
const NOTION = "https://api.notion.com/v1";
const notionVersion = [{type:"header",name:"Notion-Version",value:"2022-06-28"}];
const trim = (s,n=240) => typeof s==="string" ? s.trim().slice(0,n) : "";
function valid(provider) {
  if (!["gmail","notion"].includes(provider)) throw Error("Unknown work source provider.");
}
function identifier(provider,value) {
  const id = String(value||"");
  if (!(provider==="notion" ? /^[a-f0-9]{32}$/i : /^[a-z0-9_-]{1,128}$/i).test(id)) throw Error("Invalid source identifier.");
  return id;
}
function ref(provider,id,address) {
  return provider==="gmail" ? "https://mail.google.com/mail/"+(address?"u/"+encodeURIComponent(address):"u/0")+"/#all/"+id : "https://www.notion.so/"+id;
}
function subject(msg) {
  return trim(msg?.payload?.headers?.find(h=>String(h.name).toLowerCase()==="subject")?.value);
}
async function providerRead(provider,op,p,request) {
  valid(provider); p.signal?.throwIfAborted();
  const query=trim(p.query,200),cursor=trim(p.cursor,1500);
  if(op==="list" && provider==="gmail") {
    const q=new URLSearchParams({maxResults:"12",fields:"threads(id),nextPageToken"});
    if(query)q.set("q",query);
    if(cursor)q.set("pageToken",cursor);
    const data=await request(GMAIL+"/threads?"+q);
    const items=await Promise.all((data.threads||[]).slice(0,12).map(async row=>{
      const id=identifier(provider,row.id);
      const info=await request(GMAIL+"/threads/"+id+"?format=metadata&metadataHeaders=Subject&fields=id,messages(payload(headers))");
      return {id,title:subject(info.messages?.[0])||"Thread "+id,url:ref(provider,id,p.address)};
    }));
    return {items,nextCursor:trim(data.nextPageToken,1500)||null};
  }
  if(op==="list") {
    const data=await request(NOTION+"/search","POST",{page_size:20,filter:{property:"object",value:"page"},...(query?{query}:{}),...(cursor?{start_cursor:cursor}:{})},notionVersion);
    return {items:(data.results||[]).filter(x=>!x.object||x.object==="page").slice(0,20).map(x=>{
      const id=identifier(provider,String(x.id).replaceAll("-",""));
      const prop=Object.values(x.properties||{}).find(v=>Array.isArray(v.title));
      return {id,title:trim(prop?.title.map(v=>v.plain_text).join(""))||"Untitled page",url:ref(provider,id)};
    }),nextCursor:data.has_more?trim(data.next_cursor,1500)||null:null};
  }
  if(op!=="read")throw Error("Unknown work source operation.");
  const id=identifier(provider,p.id);
  if(provider==="gmail") {
    const data=await request(GMAIL+"/threads/"+id+"?format=full&fields=id,messages(id,snippet,payload(headers(name,value)))");
    if(data.id!==id)throw Error("Gmail returned a different thread.");
    return {id,title:subject(data.messages?.[0])||"Thread "+id,url:ref(provider,id,p.address),
      entries:(data.messages||[]).slice(-30).map(m=>({id:identifier(provider,m.id),text:trim(m.snippet,1200)})).filter(e=>e.text),partial:(data.messages||[]).length>30};
  }
  const data=await request(NOTION+"/blocks/"+id+"/children?page_size=100","GET",undefined,notionVersion);
  return {id,url:ref(provider,id),entries:(data.results||[]).flatMap(b=>{
    const v=b[b.type]?.rich_text;
    const text=Array.isArray(v)&&trim(v.map(x=>x.plain_text).join(""),2000);
    return text?[{id:identifier(provider,String(b.id).replaceAll("-","")),text}]:[];
  }),partial:!!data.has_more || (data.results||[]).some(b=>b.has_children)};
}
function writeText(value, name, max = 12000) {
  if (typeof value !== "string" || !value.trim() || value.length > max)
    throw Error("A non-empty " + name + " is required.");
  return value.trim();
}
function messageBody(value, name, max = 12000) {
  if (typeof value !== "string" || !value.trim() || value.length > max)
    throw Error("A non-empty " + name + " is required.");
  return value;
}
function expectedTarget(provider, p) {
  valid(provider);
  const id = identifier(provider, p.id || p.threadId || p.pageId);
  if (p.expectedId && String(p.expectedId) !== id)
    throw Error("The approved target changed.");
  if (p.target?.id && String(p.target.id) !== id)
    throw Error("The approved target changed.");
  return id;
}
async function providerTarget(provider,p,request) {
  const id=expectedTarget(provider,p);
  if(provider==="notion"){
    const page=await request(NOTION+"/pages/"+id,"GET",undefined,notionVersion);
    if(page.object!=="page" || String(page.id).replaceAll("-","")!==id || page.archived || page.in_trash)
      throw Error("This Notion page is unavailable. Select a current page.");
    const title=Object.values(page.properties||{}).find(v=>Array.isArray(v.title))?.title.map(v=>v.plain_text).join("");
    const who=await request(NOTION+"/users/me","GET",undefined,notionVersion);
    if(!who.id)throw Error("Notion could not verify the connected integration.");
    return {id,title:title||"Untitled page",accountLabel:who.bot?.workspace_name||who.name||String(who.id),botId:who.id};
  }
  const thread=await request(GMAIL+"/threads/"+id+"?format=metadata&metadataHeaders=Message-Id&metadataHeaders=Subject");
  const message=thread.messages?.at(-1), headers=message?.payload?.headers||[];
  const replyId=headers.find(h=>String(h.name).toLowerCase()==="message-id")?.value?.trim();
  const title=headers.find(h=>String(h.name).toLowerCase()==="subject")?.value||"";
  if(thread.id!==id || !/^<[^<>\s]+@[^<>\s]+>$/.test(replyId||"") || /[\r\n]/.test(title) || title.length>900)
    throw Error("Gmail could not verify the current reply target.");
  const who=await request(GMAIL+"/profile");
  if(!who.emailAddress)throw Error("Gmail could not verify the sending mailbox.");
  return {id,title,replyId,address:who.emailAddress};
}
function encodeMessage({to,subject,body,replyId}) {
  const encodedSubject=/^[\x20-\x7e]*$/.test(subject)?subject:"=?UTF-8?B?"+Buffer.from(subject).toString("base64")+"?=";
  const content=Buffer.from(body.replace(/\r?\n/g,"\r\n"),"utf8").toString("base64").match(/.{1,76}/g).join("\r\n");
  return Buffer.from(["To: "+to,"Subject: "+encodedSubject,"In-Reply-To: "+replyId,"References: "+replyId,
    "MIME-Version: 1.0","Content-Type: text/plain; charset=UTF-8","Content-Transfer-Encoding: base64","",content].join("\r\n")).toString("base64url");
}
async function providerWrite(provider, action, p, request) {
  valid(provider);
  p.signal?.throwIfAborted();
  if(typeof p.beforeDispatch!=="function")throw Error("An explicit dispatch reservation is required.");
  const id=expectedTarget(provider,p);
  const body=messageBody(p.body,"follow-up");
  const current=await providerTarget(provider,p,request);
  if(current.title!==p.expectedTitle || (provider==="notion" && current.botId!==p.botId))throw Error("The destination changed. Prepare a fresh preview.");
  if(provider==="gmail" && action==="reply"){
    if(!/^[^\s@,;<>:]+@[^\s@,;<>:]+$/.test(p.to)||current.address!==p.addressApproved||current.replyId!==p.replyId||current.title!==p.subject)
      throw Error("The recipient or reply target changed. Prepare a fresh preview.");
    const payload={threadId:id,raw:encodeMessage({to:p.to,subject:p.subject,body,replyId:p.replyId})};
    if(p.checkAuthority)await p.checkAuthority();
    p.beforeDispatch();
    const response=await request(GMAIL+"/messages/send","POST",payload);
    if(!response?.id || response.threadId!==id)throw Error("Gmail delivery could not be confirmed.");
    return {provider,action,targetId:id,remoteId:String(response.id),url:ref(provider,id,current.address)};
  }
  if(provider==="notion" && action==="append"){
    const chars=Array.from(body),rich_text=[];
    for(let i=0;i<chars.length;i+=1000)rich_text.push({type:"text",text:{content:chars.slice(i,i+1000).join("")}});
    const payload={children:[{object:"block",type:"paragraph",paragraph:{rich_text}}]};
    if(p.checkAuthority)await p.checkAuthority();
    p.beforeDispatch();
    const result=await request(NOTION+"/blocks/"+id+"/children","PATCH",payload,notionVersion);
    const added=result?.results?.[0],remoteId=String(added?.id||"").replaceAll("-","");
    if(result?.results?.length!==1 || !/^[a-f0-9]{32}$/i.test(remoteId) || (added.parent?.page_id && added.parent.page_id.replaceAll("-","")!==id))
      throw Error("Notion could not confirm the appended paragraph.");
    return {provider,action,targetId:id,remoteId,url:ref(provider,id)+"#"+remoteId};
  }
  throw Error("Unsupported provider action.");
}
function createSelectedSourceAdapters({managed,nativeAccounts,notion,getCredential,fetchImpl=fetch,googleWorkspacePilot=false}) {
  async function direct(provider,access,url,method="GET",body,parameters=[],signal) {
    const response=await fetchImpl(url,{method,redirect:"error",headers:{Authorization:"Bearer "+access,...Object.fromEntries(parameters.map(v=>[v.name,v.value])),...(body?{"Content-Type":"application/json"}:{})},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.any([AbortSignal.timeout(18000),...(signal?[signal]:[])])});
    if(!response.ok){const e=Error("The "+provider+" source returned HTTP "+response.status+".");e.definitelyRejected=[400,401,403,404,422].includes(response.status);throw e;}
    const chunks=[];let bytes=0;
    for await(const c of response.body){bytes+=c.length;if(bytes>4*1024*1024)throw Error("Source response exceeded 4 MiB.");chunks.push(c);}
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  }
  async function route(provider) {
    valid(provider);
    let snapshot,managedError;
    try { snapshot=await managed?.snapshot?.(); }
    catch { managedError="Managed connection status is unavailable."; }
    let row=snapshot?.providers.find(r=>r.id===provider);
    if(row?.status==="pending" || (!managed?.snapshot && managed?.rpc)){
      try {
        snapshot=await managed.rpc("status",{provider});
        row=snapshot?.providers.find(r=>r.id===provider);
      } catch(error) {
        if(row?.sharingRef || row?.status==="pending")throw error;
      }
    }
    if(row?.connected || row?.status==="pending")return {kind:"managed",connected:row.connected,accountKey:row.sharingRef,accountLabel:row.label,authPending:row.status==="pending",authMessage:row.error};
    const raw=provider==="gmail" ? await nativeAccounts?.rpc("status",{provider:"google"}) : notion?.status();
    const manual=await getCredential?.(provider==="gmail"?"google":"notion");
    if(manual || (provider==="gmail" && raw?.connected)) {
      const access=manual || await nativeAccounts.token("google");
      const who=await direct(provider,access,provider==="gmail"?GMAIL+"/profile":NOTION+"/users/me","GET",undefined,provider==="notion"?notionVersion:[]);
      const identity=provider==="gmail"?trim(who.emailAddress).toLowerCase():trim(who.id);
      if(!identity)throw Error("Could not verify the connected account.");
      return {kind:"direct",connected:true,access,accountKey:accountKey(provider+":"+identity),accountLabel:provider==="gmail"?identity:trim(who.name)||"Notion integration",address:provider==="gmail"?identity:null};
    }
    if(provider==="notion" && raw?.connected)return {kind:"hosted",connected:true,accountKey:notion.selectionKey(),accountLabel:"Notion workspace"};
    const kind=raw?.status==="pending" || !snapshot?.configured ? (provider==="notion"?"hosted":"direct") : "managed";
    return {kind,connected:false,authPending:raw?.status==="pending",authMessage:raw?.error||row?.error||managedError||null,userCode:raw?.userCode||null};
  }
  async function status(provider){
    if(googleWorkspacePilot && provider==="gmail"){
      const snapshot=await managed?.snapshot?.();
      const row=snapshot?.providers.find(item=>item.id==="gmail");
      const native=await nativeAccounts?.rpc("status",{provider:"google"});
      return {connected:Boolean(row?.connected || native?.connected),canRead:false,accountKey:null,
        authPending:row?.status==="pending" || native?.status==="pending",authMessage:GOOGLE_PILOT_MESSAGE};
    }
    const {kind,access,address,...visible}=await route(provider);return visible;
  }
  async function auth(provider,action) {
    if(googleWorkspacePilot && provider==="gmail"){
      if(action==="connect")throw Error(GOOGLE_PILOT_MESSAGE);
      const snapshot=await managed?.snapshot?.();
      if(snapshot?.providers.some(row=>row.id==="gmail" && row.status==="pending"))await managed.rpc(action,{provider});
      else await nativeAccounts?.rpc(action,{provider:"google"});
      return status(provider);
    }
    const state=await route(provider);
    if(action==="connect"&&state.connected)return status(provider);
    if(state.kind==="managed")await managed.rpc(action,{provider});
    else if(provider==="gmail")await nativeAccounts.rpc(action,{provider:"google"});
    else await notion[action]();
    return status(provider);
  }
  async function invoke(provider,op,p={}) {
    if(googleWorkspacePilot && provider==="gmail")throw Error(GOOGLE_PILOT_MESSAGE);
    const s=await route(provider);
    if(!s.connected || (op!=="list" && p.accountKey!==s.accountKey))throw Error("The connected account changed. Select the source again.");
    let result;
    if(op==="target" || op==="write") {
      if(op==="write"){
        const currentRoute=s;
        p={...p,checkAuthority:async()=>{
          const current=await route(provider);
          if(!current.connected || current.kind!==currentRoute.kind || current.accountKey!==currentRoute.accountKey)
            throw Error("The connected account changed. Prepare a fresh preview.");
        }};
      }
      if (s.kind === "hosted") throw Error("To approve page updates, connect a Notion integration with insert-content access in Connections and select the page again.");
      if (s.kind === "managed") result = await managed.selectedSource(provider, op, { ...p, accountKey: s.accountKey });
      else {
        const request=(...args)=>direct(provider,s.access,args[0],args[1],args[2],args[3],p.signal);
        result=op==="target"?await providerTarget(provider,p,request):await providerWrite(provider,p.action,p,request);
      }
    } else if(s.kind==="managed")result=await managed.selectedSource(provider,op,{...p,accountKey:s.accountKey});
    else if(s.kind==="hosted")result=await notion.selected(op,p);
    else result=await providerRead(provider,op,{...p,address:s.address},(...args)=>direct(provider,s.access,args[0],args[1],args[2],args[3],p.signal));
    p.signal?.throwIfAborted();
    if(op!=="write" && (await route(provider)).accountKey!==s.accountKey)throw Error("The connected account changed during the read.");
    return {...result,...(result.items?{items:result.items.map(i=>({...i,accountKey:s.accountKey}))}:{}),accountKey:s.accountKey};
  }
  return {status,connect:p=>auth(p,"connect"),cancel:p=>auth(p,"cancel"),list:(p,input)=>invoke(p,"list",input),read:(p,input)=>invoke(p,"read",input),target:(provider,input)=>invoke(provider,"target",input),write:(provider,input)=>invoke(provider,"write",input)};
}
module.exports={createSelectedSourceAdapters,providerRead,providerWrite,providerTarget,expectedTarget};
