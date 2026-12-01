"use strict";
const {randomUUID,createHash}=require("node:crypto");
function createCompanion({getState,updateState}){
  const read=()=>getState().companion||{stage:"apps",revision:0};
  function snapshot(){const {stage,revision,conversationId}=read();return {stage,revision,conversationId};}
  function publish({receiptKey,note,goal,output,refs,signature,scheduled}){
    if(!output||!receiptKey)return;
    return updateState(state=>{
      const prefs=state.companion??={stage:"apps",revision:0};
      let chat=state.conversations.find(c=>c.id===prefs.conversationId);
      const seen=createHash("sha256").update(JSON.stringify([goal,signature])).digest("hex");
      if(prefs.lastReceipt===receiptKey || (scheduled&&prefs.lastDigest===seen))return;
      if(!chat){chat={id:randomUUID(),title:"Agent updates",messages:[],updated:new Date().toISOString(),agentInbox:true};state.conversations.push(chat);prefs.conversationId=chat.id;}
      chat.updated=new Date().toISOString();
      chat.messages.push({role:"assistant",content:String(output).slice(0,4000),kind:"agent-brief",sources:refs.slice(0,20),note,receiptKey,created:chat.updated});
      if(chat.messages.length>120)chat.messages=chat.messages.slice(-120);
      prefs.lastReceipt=receiptKey;prefs.lastDigest=seen;
      return chat.id;
    });
  }
  async function rpc(action,p={}){
    if(action==="snapshot")return snapshot();
    if(action!=="advance"||!["sources","done"].includes(p.stage))throw Error("Invalid onboarding action.");
    updateState(s=>{const v=s.companion??={stage:"apps",revision:0};if(v.revision!==p.expectedRevision)throw Error("Onboarding changed. Reopen the card.");if(v.stage==="done"||(v.stage==="sources"&&p.stage==="sources"))return;v.stage=p.stage;v.revision++;});
    return snapshot();
  }
  return {rpc,publish};
}
module.exports={createCompanion};
