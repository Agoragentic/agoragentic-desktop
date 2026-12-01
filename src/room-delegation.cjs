"use strict";
const { randomUUID } = require("node:crypto");

const finished = new Set(["completed","failed","declined","cancelled"]);
const pendingNetwork = new Set(["approved","queued","running","cancelling"]);

function createRoomDelegation({getState,updateState,tailnet,notify,onSettled,now=Date.now,pollMs=3500}) {
  const stamp = () => new Date(now()).toISOString();
  const controller = new AbortController();
  const retries = new Map();
  let timer, pumping = false, closed = false;
  function roomChat(state, conversationId) {
    const chat = state.conversations.find(c=>c.id===conversationId && c.roomId);
    if (!chat) throw Error("Open the room where this step was proposed.");
    return chat;
  }
  function messageFor(chat,id) {
    const message=chat.messages.find(m=>m.kind==="delegated-step" && m.step?.id===id);
    if (!message) throw Error("This step does not belong to this conversation.");
    return message;
  }
  function valid(state,chat,step) {
    const room=state.roomLibrary?.rooms?.find(r=>r.id===step.roomId && r.id===chat.roomId);
    const link=tailnet.stepLink(step.roomId);
    if (!room?.memberAgentIds.includes(step.agentId) || !link || step.linkId!==link.id || step.peerId!==link.peerId) return false;
    if (!step.goalId) return true;
    const goal=state.roomGoals?.find(g=>g.id===step.goalId && g.conversationId===chat.id);
    if (!goal || !["running","queued"].includes(goal.status) ||
        JSON.stringify(goal.memberAgentIds)!==JSON.stringify(room.memberAgentIds)) return false;
    if (!goal.skillId) return true;
    const skill=state.roomSkills?.find(s=>s.id===goal.skillId && s.conversationId===chat.id);
    return Boolean(link.allowAutomatic && skill?.enabled && skill.peerEnabled);
  }
  function record(message,stage,description) {
    const step=message.step;
    if(step.stage===stage) return;
    const at=stamp();
    step.stage=stage;
    step.receipts.push({stage,at,description});
    message.content=stage==="completed" ? step.peerName+" returned this step:\n"+step.result :
      description+"\n"+step.instruction;
  }
  function proposeIn(state,chat,{agentId,instruction,goalId=null}) {
    const room=state.roomLibrary?.rooms?.find(r=>r.id===chat.roomId);
    const agent=state.workspace?.agents?.find(a=>a.id===agentId && room?.memberAgentIds.includes(a.id));
    const link=tailnet.stepLink(chat.roomId);
    if (!agent || !link) throw Error("Pair a peer with this room in Connections first.");
    if (typeof instruction!=="string" || !instruction.trim() || instruction.trim().length>4000) throw Error("Enter a step between 1 and 4,000 characters.");
    if(chat.messages.filter(m=>m.step && (!finished.has(m.step.stage) || m.step.receiptPending)).length>=12) throw Error("Finish an open delegated step before adding another.");
    const step={id:"step_"+randomUUID(),goalId,roomId:chat.roomId,agentId,linkId:link.id,peerId:link.peerId,
      peerName:link.name||"Paired agent",instruction:instruction.trim(),result:"",receipts:[]};
    const message={kind:"delegated-step",role:"assistant",agentId,agentName:agent.name,created:stamp(),step};
    if(!valid(state,chat,step)) throw Error("This room or skill no longer permits this delegation.");
    record(message,"proposed",agent.name+" proposed a step for "+step.peerName+".");
    chat.messages.push(message);chat.updated=message.created;
    return step;
  }
  function finishGoal(state,chat,step) {
    if (!step.goalId || !finished.has(step.stage)) return;
    const goal=state.roomGoals?.find(g=>g.id===step.goalId && g.conversationId===chat.id && g.delegatedStepId===step.id);
    if (!goal || !["queued","running"].includes(goal.status)) return;
    goal.delegationSettled=true;
    if(step.stage==="completed") {
      goal.peerContribution=step.result;
      goal.peerContributionReceivedAt=stamp();
    }
  }
  function transition(conversationId,id,expected,stage,description,result="",remoteTerminal=false) {
    const changed=updateState(state=>{
      const chat=roomChat(state,conversationId),message=messageFor(chat,id),step=message.step;
      if(step.stage!==expected) return null;
      if(stage==="completed") step.result=result;
      if(remoteTerminal)step.receiptPending=true;
      record(message,stage,description);chat.updated=stamp();
      finishGoal(state,chat,step);
      return {goalId:step.goalId,done:finished.has(stage)};
    });
    if(changed) {
      notify(conversationId);
      if(changed.done){retries.delete(id);if(changed.goalId)onSettled(changed.goalId);}
    }
  }
  function decide(action,{conversationId,id}) {
    const state=getState(),chat=roomChat(state,conversationId),step=messageFor(chat,id).step;
    if(action==="approveStep") {
      if(step.stage!=="proposed") throw Error("This step already has a decision.");
      if(!valid(state,chat,step)) throw Error("The room or its pairing changed. Create a new step.");
      transition(conversationId,id,"proposed","approved","You approved the exact step for "+step.peerName+".");
    }else if(action==="declineStep" && step.stage==="proposed"){
      transition(conversationId,id,"proposed","declined","You kept this step local.");
    }else if(action==="cancelStep" && pendingNetwork.has(step.stage) && step.stage!=="cancelling"){
      transition(conversationId,id,step.stage,"cancelling","You requested cancellation.");
    }else throw Error("This step no longer accepts that action.");
    retries.delete(id);wake();
    return messageFor(roomChat(getState(),conversationId),id).step;
  }
  async function check(conversationId,id) {
    const state=getState(),chat=roomChat(state,conversationId),step=messageFor(chat,id).step;
    if(finished.has(step.stage)){
      if(!step.receiptPending || (retries.get(id)?.after||0)>now())return;
      const link=tailnet.stepLink(step.roomId);
      if(!link || link.id!==step.linkId || link.peerId!==step.peerId)return;
      let acknowledged=false;
      try{
        const receipt=await tailnet.exchangeStep("ackStep",step,controller.signal);
        if(receipt?.id!==id || receipt.acknowledged!==true)throw Error("Receipt pending.");
        acknowledged=true;
      }catch(error){
        if(error.statusCode!==404){retries.set(id,{after:now()+30000,failures:1});return;}
      }
      if(!closed){
        updateState(next=>{
          const delivered=messageFor(roomChat(next,conversationId),id).step;
          if(acknowledged)delivered.receiptSyncedAt=stamp();
          else delivered.receiptUnavailableAt=stamp();
          delete delivered.receiptPending;
        });
        notify(conversationId);
      }
      retries.delete(id);
      return;
    }
    const linked=tailnet.stepLink(step.roomId);
    const canCancel=step.stage==="cancelling" && linked?.id===step.linkId && linked.peerId===step.peerId;
    if(!canCancel && !valid(state,chat,step)){
      transition(conversationId,id,step.stage,"cancelled","The room, goal or pairing changed. Tracking stopped.");return;
    }
    if(!pendingNetwork.has(step.stage))return;
    const previous=retries.get(id) || {after:0,failures:0};
    if(previous.after>now())return;
    const action=step.stage==="approved"?"submitStep":step.stage==="cancelling"?"cancelStep":"stepStatus";
    try {
      const remote=await tailnet.exchangeStep(action,step,controller.signal);
      if(closed)return;
      const fresh=getState(),liveChat=roomChat(fresh,conversationId),live=messageFor(liveChat,id).step;
      if(live.stage!==step.stage)return;
      if(!canCancel && !valid(fresh,liveChat,live)) {
        transition(conversationId,id,live.stage,"cancelled","The room or pairing changed. Tracking stopped.");return;
      }
      if(remote?.id!==id || !["queued","running","completed","failed","cancelled"].includes(remote.status))throw Error("Invalid step response.");
      if(remote.status==="completed" && (typeof remote.text!=="string" || !remote.text.trim() || remote.text.length>8000))throw Error("Empty step delivery.");
      retries.delete(id);
      if(remote.busyAt && !step.busyAt && Number.isFinite(Date.parse(remote.busyAt))){
        updateState(next=>{
          const target=messageFor(roomChat(next,conversationId),id).step;
          if(target.stage!==step.stage || target.busyAt)return;
          target.busyAt=remote.busyAt;
          target.receipts.push({stage:"gpu-busy",at:stamp(),description:step.peerName+" held the step while its GPU was busy."});
        });
        notify(conversationId);
      }
      if(remote.status===step.stage)return;
      const descriptions={queued:step.peerName+" accepted the step into its GPU queue.",running:step.peerName+" is working on the step.",
        completed:step.peerName+" delivered the result.",cancelled:step.peerName+" confirmed cancellation.",failed:step.peerName+" could not finish the step."};
      // A cancellation can race a finished model turn. Keep its actual outcome.
      if(step.stage==="cancelling" && ["queued","running"].includes(remote.status))return;
      transition(conversationId,id,step.stage,remote.status,descriptions[remote.status],remote.text || "",finished.has(remote.status));
    }catch(error){
      if(closed)return;
      if(error.statusCode===404 && action==="cancelStep") {
        transition(conversationId,id,step.stage,"cancelled","The peer has no outstanding copy of this step.");return;
      }
      if([400,401,403,404,409,501].includes(error.statusCode)){
        const reason=error.statusCode===404 && action==="submitStep"?"Upgrade the paired Blackbox worker to accept delegated steps.":"The peer rejected this step or no longer has its receipt.";
        transition(conversationId,id,step.stage,"failed",reason);return;
      }
      const failures=Math.min(previous.failures+1,5);
      retries.set(id,{failures,after:now()+Math.min(60000,2000*2**failures)});
    }
  }
  function active(state=getState()) {
    return state.conversations.flatMap(chat=>chat.roomId?chat.messages.filter(m=>m.kind==="delegated-step" && m.step && (!finished.has(m.step.stage) || m.step.receiptPending))
      .map(m=>({conversationId:chat.id,id:m.step.id,stage:m.step.stage})):[]);
  }
  async function pump() {
    if(pumping || closed)return;
    pumping=true;
    try {for(const {conversationId,id} of active()) {if(closed)break;await check(conversationId,id);}}
    finally {pumping=false;}
  }
  function stopParent(conversationId,id){
    if(!id)return;
    const step=messageFor(roomChat(getState(),conversationId),id).step;
    if(step.stage==="proposed")transition(conversationId,id,"proposed","cancelled","The room stopped the goal before approval.");
    else if(pendingNetwork.has(step.stage) && step.stage!=="cancelling")decide("cancelStep",{conversationId,id});
  }
  function wake(){if(!closed)setImmediate(()=>{void pump().catch(()=>{});});}
  timer=setInterval(wake,pollMs);timer.unref();wake();
  return {proposeIn,decide,wake,pump,stopParent,link:roomId=>tailnet.stepLink(roomId),
    hasWork:()=>active().some(s=>pendingNetwork.has(s.stage)),
    close(){closed=true;clearInterval(timer);controller.abort();}};
}
module.exports={createRoomDelegation};
