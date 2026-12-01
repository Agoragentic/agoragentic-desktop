"use strict";
const {randomUUID,createHash}=require("node:crypto");
const {sourceCatalog}=require("./room-skill-sources.cjs");

function validBody(body) {
  if(typeof body!=="string" || !body.trim() || body.length>12000 || /\u0000/.test(body))
    throw Error("Enter a follow-up of 1 to 12,000 characters.");
  return body;
}
const hash=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");

function createFollowUpActions({getState,updateState,prepare,dispatch,openExternal,now=Date.now}) {
  const locks=new Set();
  const stamp=()=>new Date(now()).toISOString();
  // A persisted reservation means the write may already have reached the service.
  const needsMigration=getState().conversations.some(c=>(c.actionReceipts||[]).some(r=>r.status==="sending") ||
    c.messages.some(m=>m.privateWork && m.followUpDraft && !m.draftId));
  if(needsMigration)updateState(s=>{
    for(const c of s.conversations){
      for(const m of c.messages)if(m.privateWork && m.followUpDraft && !m.draftId){m.draftId=randomUUID();m.draftRevision=1;}
      for(const r of c.actionReceipts||[])if(r.status==="sending"){r.status="unconfirmed";r.finished=stamp();}
    }
  });
  function find(s,p) {
    const c=s.conversations.find(c=>c.id===p.conversationId);
    const m=c?.messages.find(m=>m.privateWork && m.draftId===p.draftId && m.followUpDraft);
    const roomResult=c?.roomId && m?.roomSkillId && m?.skillRunId && Array.isArray(m.skillSourceKeys);
    if(!m || c.agentInbox || (c.roomId?!roomResult:!c.githubRepo?.selectionId))throw Error("This follow-up is no longer available in this conversation.");
    return {c,m};
  }
  function sources(c){
    return c.workSources?.selectionId===c.githubRepo.selectionId ? c.workSources : {revision:0,selected:[]};
  }
  function selection(c,m,state){
    return c.roomId ? targets(c,m,state).map(t=>t.key).sort() : [c.githubRepo.selectionId,sources(c).revision];
  }
  function version(m,p){
    if(m.draftRevision!==p.revision)throw Error("This draft changed. Reopen it to review the current version.");
  }
  function targets(c,m,state){
    if(c.roomId){
      const catalog=sourceCatalog(state);
      const skill=state.roomSkills?.find(s=>s.id===m.roomSkillId && s.conversationId===c.id);
      const run=state.roomSkillRuns?.find(r=>r.id===m.skillRunId && r.skillId===skill?.id && r.conversationId===c.id && r.status==="completed");
      if(!run || !m.skillSourceKeys.every(key=>run.sourceKeys.includes(key) && skill.sourceKeys.includes(key)))return [];
      const bound=m.skillSourceKeys.map(key=>catalog.find(s=>s.key===key));
      if(bound.some(s=>!s))return [];
      return bound.map(item=>{
        const parent=state.conversations.find(chat=>chat.id===item.conversationId);
        const source={provider:item.provider,accountKey:item.accountKey,id:item.sourceId,title:item.label,url:item.url};
        return {key:item.key,provider:item.provider,label:item.label,source,githubRepo:parent.githubRepo};
      });
    }
    const chosen=sources(c).selected.map(row=>({key:hash([row.provider,row.accountKey,row.id]),provider:row.provider,label:row.title,source:row}));
    if(c.githubRepo.account?.id && c.githubRepo.repo?.id)
      chosen.push({key:"github",provider:"github",label:c.githubRepo.repo.fullName});
    return chosen;
  }
  function snapshot(c,m,state=getState()){
    return {id:m.draftId,body:m.followUpDraft,revision:m.draftRevision,preview:m.actionPreview||null,
      targets:targets(c,m,state).map(({key,provider,label})=>({key,provider,label})),
      receipts:(c.actionReceipts||[]).filter(r=>r.draftId===m.draftId).map(r=>({...r,details:m.sentPreviews?.[r.id]||null}))};
  }
  function samePreview(c,m,id,state){
    const q=m.actionPreview;
    if(!q || q.id!==id || q.revision!==m.draftRevision || q.expires<=now() || hash(q.selection)!==hash(selection(c,m,state)))
      throw Error("This preview expired or changed. Prepare a fresh preview.");
    return q;
  }
  function duplicate(c,q){
    return (c.actionReceipts||[]).some(r=>r.fingerprint===q.fingerprint && ["sending","confirmed","unconfirmed"].includes(r.status));
  }
  async function rpc(action,p={}){
    const current=getState(),{c,m}=find(current,p),id=m.draftId;
    if(action==="get")return snapshot(c,m);
    if(action==="openReceipt"){
      const receipt=(c.actionReceipts||[]).find(r=>r.id===p.receiptId && r.draftId===id && r.status==="confirmed");
      const link=receipt && m.sentPreviews?.[receipt.id]?.receiptUrl;
      if(!link || !openExternal)throw Error("No provider link is available for this receipt.");
      const url=new URL(link),origin={gmail:"https://mail.google.com",github:"https://github.com",notion:"https://www.notion.so"}[receipt.provider];
      if(url.origin!==origin || url.username || url.password)throw Error("The provider receipt URL is invalid.");
      await openExternal(url.href);return true;
    }
    if(locks.has(id))throw Error("This follow-up is already being processed.");
    if(action==="save" || action==="discardPreview"){
      return updateState(s=>{
        const {c,m}=find(s,p);version(m,p);
        if(action==="save"){
          const body=validBody(p.body);
          if(body!==m.followUpDraft){m.followUpDraft=body;m.draftRevision++;c.updated=stamp();}
        }
        delete m.actionPreview;
        return snapshot(c,m);
      });
    }
    if(action!=="preview" && action!=="approve")throw Error("Unknown follow-up action.");
    version(m,p);
    locks.add(id);
    try {
      if(action==="preview"){
        const target=targets(c,m,current).find(t=>t.key===p.targetKey);
        if(!target)throw Error("Select a current destination from this conversation.");
        const scope=selection(c,m,current);
        const operation=await prepare({provider:target.provider,source:target.source,githubRepo:target.githubRepo||c.githubRepo,
          number:p.number,to:p.to,body:validBody(m.followUpDraft)});
        return updateState(s=>{
          const {c,m}=find(s,p);version(m,p);
          if(hash(scope)!==hash(selection(c,m,s)))throw Error("The selected sources changed. Choose the destination again.");
          const q={id:randomUUID(),revision:m.draftRevision,selection:scope,expires:now()+15*60*1000,operation,
            fingerprint:hash([id,operation.provider,operation.action,operation.accountKey||operation.account?.id,operation.repoId,operation.itemId||operation.targetId,operation.to,operation.subject,operation.body])};
          if(duplicate(c,q))throw Error("This draft already has a receipt for this operation. Check its status before taking further action.");
          m.actionPreview=q;
          return snapshot(c,m);
        });
      }
      const q=samePreview(c,m,p.previewId,current);
      let reserved=false;
      const beforeDispatch=()=>{
        if(reserved)throw Error("This action was already submitted.");
        updateState(s=>{
          const {c,m}=find(s,p);samePreview(c,m,q.id,s);
          if(duplicate(c,q))throw Error("This action already has a receipt.");
          c.actionReceipts??=[];m.sentPreviews??={};
          c.actionReceipts.push({id:q.id,draftId:id,revision:m.draftRevision,provider:q.operation.provider,
            fingerprint:q.fingerprint,status:"sending",approved:stamp()});
          m.sentPreviews[q.id]=q.operation;
          delete m.actionPreview;
        });
        reserved=true;
      };
      let result,status="confirmed";
      try {
        result=await dispatch(q.operation,beforeDispatch);
        if(!reserved)throw Error("The provider did not submit the reviewed action.");
      } catch(error){
        if(!reserved){
          // A changed provider target or credential requires another review.
          updateState(s=>{const c=s.conversations.find(c=>c.id===p.conversationId),m=c?.messages.find(m=>m.draftId===id);
            if(m?.actionPreview?.id===q.id)delete m.actionPreview;});
          throw error;
        }
        status=error?.definitelyRejected===true ? "rejected" : "unconfirmed";
      }
      return updateState(s=>{
        const chat=s.conversations.find(row=>row.id===p.conversationId);
        const receipt=chat?.actionReceipts?.find(r=>r.id===q.id);
        if(!receipt)throw Error("Receipt storage is unavailable. Check the destination before sending again.");
        Object.assign(receipt,{status,finished:stamp()});
        if(status==="confirmed"){receipt.remoteId=result.remoteId;}
        const draft=chat.messages.find(m=>m.draftId===id);
        if(draft && status==="confirmed" && result.url)draft.sentPreviews[receipt.id].receiptUrl=result.url;
        return draft?snapshot(chat,draft):{removed:true,receipt};
      });
    } finally {locks.delete(id);}
  }
  return rpc;
}
module.exports={createFollowUpActions};
