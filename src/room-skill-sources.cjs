"use strict";
const {createHash}=require("node:crypto");
const digest=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");

function sourceCatalog(state) {
  const catalog=[];
  for(const chat of state.conversations||[]){
    const binding=chat.githubRepo;
    if(chat.roomId || chat.agentInbox || !binding?.selectionId || !binding.account?.id || !binding.repo?.id)continue;
    const base={conversationId:chat.id,conversationTitle:chat.title,selectionId:binding.selectionId};
    const add=(provider,accountKey,sourceId,label,url,grant=null)=>{
      const key=digest([chat.id,binding.selectionId,provider,accountKey,sourceId,grant]);
      catalog.push({...base,key,provider,accountKey,sourceId,label,url});
    };
    add("github",String(binding.account.id),String(binding.repo.id),binding.repo.fullName,binding.repo.url);
    if(chat.workSources?.selectionId!==binding.selectionId)continue;
    for(const record of chat.workSources.selected||[]){
      if(["gmail","notion"].includes(record.provider) && record.accountKey && record.id)
        add(record.provider,record.accountKey,record.id,record.title,record.url,record.skillSourceGrant);
    }
  }
  return catalog;
}
function createSkillSourceReader({getState,githubSource,workAdapters}){
  function resolve(key){
    const state=getState(),source=sourceCatalog(state).find(item=>item.key===key);
    if(!source)throw Error("A selected skill source was removed or replaced. Choose its source again.");
    return {source,chat:state.conversations.find(c=>c.id===source.conversationId)};
  }
  async function readSource(key,{signal}={}){
    signal?.throwIfAborted();
    const {source,chat}=resolve(key);
    let snapshot,excerpt;
    if(source.provider==="github"){
      const binding=chat.githubRepo;
      const activity=await githubSource.activity({repoId:binding.repo.id,fullName:binding.repo.fullName,expectedAccount:binding.account,signal});
      snapshot=activity;
      excerpt=[binding.repo.fullName+" · last push "+(activity.pushedAt||"unavailable"),...activity.items.slice(0,8).map(item=>"#"+item.number+" "+item.title+" ("+item.state+", "+item.comments+" comments)")].join("\n");
    }else{
      const result=await workAdapters.read(source.provider,{id:source.sourceId,accountKey:source.accountKey,signal});
      if(result.accountKey!==source.accountKey || result.id!==source.sourceId)throw Error("The skill source account or record changed.");
      const entries=(result.entries||[]).map(row=>[String(row.id),String(row.text)]);
      snapshot={entries,title:result.title||"",partial:!!result.partial};
      excerpt=entries.slice(-8).map(([,text])=>text.slice(0,350)).join("\n");
    }
    signal?.throwIfAborted();resolve(key);
    return {key,version:digest(snapshot),provider:source.provider,label:source.label,url:source.url,excerpt:excerpt.slice(0,3000)};
  }
  return {listSources:()=>sourceCatalog(getState()),readSource,sourceValid:(key,state=getState())=>sourceCatalog(state).some(s=>s.key===key)};
}
module.exports={sourceCatalog,createSkillSourceReader};
