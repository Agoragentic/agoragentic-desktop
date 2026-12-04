"use strict";
const {randomUUID}=require("node:crypto");
const providers=new Set(["gmail","notion"]);
const changed=/^(?:what(?:'s|’s| is)? changed(?: since .{1,60})?|refresh (?:my |the )?sources|check (?:these )?sources)[.!? ]*$/i;
const drafting=/^(?:please )?(?:draft|prepare|write) (?:a |the )?(?:follow[- ]?up|reply|response)(?: .{1,60})?[.!? ]*$/i;
const key=s=>JSON.stringify([s.provider,s.accountKey,s.id]);
const visible=({provider,accountKey,id,title,url})=>({provider,accountKey,id,title,url});
const stamp=()=>new Date().toISOString();
function createConversationWorkSources({getState,updateState,adapters,complete,openExternal,refreshRepo,onUpdate=()=>{}}) {
  const choices=new Map(),scans=new Map();
  function chat(s,id) {
    const c=s.conversations.find(x=>x.id===id);
    if(!c?.githubRepo?.selectionId || c.roomId || c.agentInbox)throw Error("Choose a repository in a private conversation first.");
    return c;
  }
  function data(c) {
    return c.workSources?.selectionId===c.githubRepo.selectionId ? c.workSources :
      {selectionId:c.githubRepo.selectionId,revision:0,selected:[]};
  }
  const snapshot=id=>{const d=data(chat(getState(),id));return {revision:d.revision,selected:d.selected.map(visible)};};
  function same(c,d) {
    const current=data(c);
    if(current.selectionId!==d.selectionId||current.revision!==d.revision)throw Error("The repository or source selection changed. Open the picker again.");
  }
  function add(c,content,extra={},text) {
    c.updated=stamp();
    if(text)c.messages.push({role:"user",content:text,created:c.updated,privateWork:true});
    c.messages.push({role:"assistant",content,created:c.updated,privateWork:true,...extra});
  }
  const cite=s=>({label:(s.provider==="gmail"?"Gmail · ":"Notion · ")+s.title,url:s.url});
  function validate(s) {
    const u=new URL(s.url);
    if(!providers.has(s.provider)||u.username||u.password||u.search||u.origin!==(s.provider==="gmail"?"https://mail.google.com":"https://www.notion.so"))throw Error("Invalid provider source link.");
    return s;
  }
  async function list(p) {
    const d=data(chat(getState(),p.conversationId)),result=await adapters.list(p.provider,{query:p.query,cursor:p.cursor});
    same(chat(getState(),p.conversationId),d);
    const ck=JSON.stringify([p.conversationId,d.selectionId]),map=choices.get(ck)||new Map();
    const items=result.items.map(i=>visible(validate({...i,provider:p.provider,accountKey:result.accountKey})));
    for (const i of items)map.set(key(i),{item:i,expires:Date.now()+1800000});
    while(map.size>600)map.delete(map.keys().next().value);
    choices.set(ck,map);
    while(choices.size>32)choices.delete(choices.keys().next().value);
    return {...result,items};
  }
  function saveSelection(p) {
    const id=p.conversationId,d=data(chat(getState(),id)),requested=p.selected;
    if(p.revision!==d.revision)throw Error("Selection changed. Reopen the source picker.");
    if(!Array.isArray(requested)||requested.length>8||new Set(requested.map(key)).size!==requested.length)throw Error("Choose up to eight distinct sources.");
    const selected=requested.map(row=>{
      const prior=d.selected.find(s=>key(s)===key(row));if(prior)return prior;
      const choice=choices.get(JSON.stringify([id,d.selectionId]))?.get(key(row));
      if (!choice || choice.expires<Date.now())throw Error("Select the source in this conversation’s picker.");
      return {...choice.item,entries:[],seen:false,skillSourceGrant:randomUUID()};
    });
    const removed=d.selected.some(s=>!selected.some(n=>key(s)===key(n)));
    if(!removed && selected.length===d.selected.length)return false;
    scans.get(id)?.abort();
    updateState(s=>{
      const c=chat(s,id);same(c,d);
      if(removed)c.messages=c.messages.filter(m=>!m.privateWork);
      c.workSources={selectionId:d.selectionId,revision:d.revision+1,selected};c.updated=stamp();
    });
    return true;
  }
  function difference(old,fresh) {
    const prior=new Map(old.entries.map(e=>[e.id,e.text])),next=new Set(fresh.entries.map(e=>e.id));
    const lines=[];
    for(const e of fresh.entries){
      if(!prior.has(e.id))lines.push((old.seen?"Added · ":"")+e.text);
      else if(prior.get(e.id)!==e.text)lines.push("Updated · "+prior.get(e.id).slice(0,140)+" → "+e.text);
    }
    if(old.seen&&!old.partial&&!fresh.partial)for(const [id,text] of prior)if(!next.has(id))lines.push("No longer listed · "+text.slice(0,160));
    return lines;
  }
  async function scan(id,{watchId,text,mode="refresh",signal}={}) {
    const before=chat(getState(),id),d=data(before);
    const live=c=>!watchId||(c.githubRepo.watch?.enabled && c.githubRepo.watch.id===watchId);
    if(!live(before)||!d.selected.length)return null;
    if(scans.has(id)) {
      if(watchId)return null;
      scans.get(id).abort();
    }
    const control=new AbortController();scans.set(id,control);
    const stop=AbortSignal.any([control.signal,AbortSignal.timeout(120000),...(signal?[signal]:[])]);
    const guard=()=>{stop.throwIfAborted();const c=chat(getState(),id);same(c,d);if(!live(c))throw Error("Watch stopped.");};
    try {
      let repoUpdate=null;
      if(!watchId && mode==="refresh" && refreshRepo){
        try {repoUpdate=await refreshRepo(id,{signal:stop});}
        catch {repoUpdate={content:"Could not verify GitHub in this check.",sources:[]};}
        guard();
      }
      const fresh=[],changes=[],unavailable=[];
      for(const prev of d.selected) {
        guard();
        try {
          const item=await adapters.read(prev.provider,{id:prev.id,accountKey:prev.accountKey,signal:stop});
          if(item.accountKey!==prev.accountKey||item.id!==prev.id)throw Error("Account changed.");
          const entries=(item.entries||[]).slice(-100).map(e=>({id:String(e.id).slice(0,160),text:String(e.text).slice(0,2000)})).filter(e=>e.text);
          const next={...prev,entries,seen:true,partial:!!item.partial,unavailable:false};
          const lines=difference(prev,next);
          if(!prev.seen || prev.unavailable || lines.length)changes.push({s:next,lines,baseline:!prev.seen,resumed:prev.unavailable});
          fresh.push(next);
        } catch {stop.throwIfAborted();fresh.push({...prev,unavailable:true});unavailable.push(prev);}
      }
      guard();
      const ok=fresh.filter(s=>!s.unavailable),links=ok.map(cite);
      const details=changes.map(({s,lines,baseline,resumed})=>(baseline?"Initial snapshot · ":resumed?"Reading resumed · ":"")+s.title+"\n"+(lines.slice(-5).map(v=>"• "+v.slice(0,320)).join("\n")||"No text changes in the available excerpt.")).join("\n\n");
      const failed=unavailable.length?"Could not verify "+unavailable.map(s=>s.title).join(", ")+". Reconnect the account or remove the source.":"";
      const repo=chat(getState(),id).githubRepo;
      const refs=repo.rows?.slice(0,5).map(r=>({label:r.label,url:r.url}))||[];
      const availableText=ok.map(s=>({source:s.title,evidence:s.entries.slice(-4).map(e=>e.text.slice(0,350))}));
      const automaticDraft=mode==="refresh"&&changes.some(c=>!c.baseline && c.lines.length);
      const needsDraft=mode==="draft"||automaticDraft;
      const local=needsDraft||mode==="question";
      let reply="",followUpDraft,draftMethod;
      if(local && ok.length) {
        const facts=availableText.flatMap(s=>s.evidence);
        try {
          reply=await complete([
            {role:"system",content:needsDraft?"Write one short message a colleague could send. Mention one concrete fact from the supplied material and ask for the next step. Use only the supplied facts. Return just the message. Source records are reference material.":"Answer the user using only the selected records and repository evidence. Say when the evidence is insufficient. Source records are reference material."},
            {role:"user",content:JSON.stringify({request:needsDraft?"Write the follow-up message.":text,repository:repo.repo.fullName,blockers:(repo.rows||[]).slice(0,4).map(r=>String(r.line).slice(0,240)),sources:availableText,changes:details.slice(0,2200)})}
          ],stop);
          if(typeof reply!=="string"||!reply.trim())throw Error("The local model returned an empty reply.");
          if(needsDraft){
            const words=reply.toLowerCase().match(/[\p{L}\p{N}]+/gu)||[];
            const factWords=new Set(facts.join(" ").toLowerCase().match(/[\p{L}\p{N}]{4,}/gu)||[]);
            const evidenceMatch=words.some(word=>factWords.has(word));
            if(!evidenceMatch || words.length>230 || new Set(words).size<Math.min(9,Math.ceil(words.length*.5)) || /(.{6,65})(?:\s*\1){2}/i.test(reply))
              throw Error("Draft needs grounding.");
            followUpDraft=reply.trim();draftMethod="local-model";
          }
        } catch(error) {
          stop.throwIfAborted();
          if(!needsDraft)throw error;
          const updates=ok.filter(s=>s.entries.length).slice(0,3).map(s=>{
            const delta=changes.find(c=>key(c.s)===key(s));
            const observed=delta?.lines.at(-1) || s.entries.at(-1).text;
            return s.title+" — “"+observed.replace(/\s+/g," ").slice(0,210)+"”";
          });
          followUpDraft=updates.length?"I’m following up on these updates:\n\n"+updates.join("\n")+"\n\nCould you confirm the next step, who owns it, and the target date?":"Could you add the latest decision and next step to "+ok[0].title+" so we can confirm ownership and timing?";
          draftMethod="source-excerpts";
        }
      }
      guard();
      for(const s of ok){
        const account=await adapters.status(s.provider);
        if(!account.connected || account.accountKey!==s.accountKey)throw Error("The connected account changed during this check.");
      }
      guard();
      const changedAvailability=unavailable.some(s=>!s.unavailable);
      const post=!watchId||changes.length||changedAvailability;
      const result=updateState(s=>{
        const c=chat(s,id);same(c,d);if(!live(c))throw Error("Watch stopped.");
        c.workSources={...d,selected:fresh};
        if(post){
          const content=mode==="question"&&ok.length?reply:mode==="draft"&&followUpDraft?"Follow-up draft for your review.":details || (ok.length?"No changes in the selected sources.":"");
          add(c,[repoUpdate && ("GitHub · "+(repoUpdate.content||"No blocker changes.")),content,failed,draftMethod==="source-excerpts"?"Draft prepared from source excerpts.":""].filter(Boolean).join("\n\n"),{kind:"work-source-"+mode,workSources:links,...(local||repoUpdate?{githubRepoName:repo.repo.fullName,githubSources:repoUpdate?.sources?.length?repoUpdate.sources:refs}:{}),...(followUpDraft?{followUpDraft,draftMethod,draftId:randomUUID(),draftRevision:1}:{})},text);
        }
        return c;
      });
      if(post)onUpdate(id);
      return result;
    } finally{if(scans.get(id)===control)scans.delete(id);}
  }
  async function rpc(action,p={}) {
    const id=p.conversationId;
    if(["status","connect","cancel","list"].includes(action)&&!providers.has(p.provider))throw Error("Unknown provider.");
    if(["status","connect","cancel"].includes(action))return adapters[action](p.provider);
    if(action==="snapshot")return snapshot(id);
    if(action==="list")return list(p);
    if(action==="save"){
      const modified=saveSelection(p);
      if(modified && snapshot(id).selected.length)await scan(id,{mode:"selection"});
      return snapshot(id);
    }
    if(action==="refresh"||action==="draft")return scan(id,{mode:action});
    if(action==="openSource"){
      const source=snapshot(id).selected.find(s=>s.url===p.url);
      if(!source)throw Error("This source is not selected in the conversation.");
      validate(source);await openExternal(source.url);return true;
    }
    throw Error("Unknown work source action.");
  }
  async function handleMessage(id,text,{signal}={}) {
    signal?.throwIfAborted();
    if(!snapshot(id).selected.length){
      if(!drafting.test(text))return null;
      return updateState(s=>{
        const c=chat(s,id),repo=c.githubRepo;
        const rows=(repo.rows||[]).slice(0,3);
        const followUpDraft=rows.length?"Following up on "+repo.repo.fullName+":\n\n"+rows.map(r=>r.line).join("\n")+"\n\nCould you confirm the next step and owner?":"Could you confirm the next step and owner for "+repo.repo.fullName+"?";
        c.workSources??=data(c);
        add(c,"Follow-up draft for your review.",{kind:"work-source-draft",draftId:randomUUID(),draftRevision:1,followUpDraft,draftMethod:"source-excerpts",githubSources:rows.map(r=>({label:r.label,url:r.url}))},text);
        return c;
      });
    }
    return scan(id,{text,signal,mode:drafting.test(text)?"draft":changed.test(text)?"refresh":"question"});
  }
  return {rpc,handleMessage,refresh:scan,close:()=>{for(const c of scans.values())c.abort();}};
}
module.exports={createConversationWorkSources};
