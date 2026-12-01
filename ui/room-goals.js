import {mountRoomSkills} from "./room-skills.js";
import {addDelegationField} from "./delegated-step.js";
const node=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e;};

export async function mountRoomGoals(root, app, {conversationId, roomId}={}) {
  root.replaceChildren();
  const panel=node("section","room-goals-panel");
  panel.append(node("h2","","Room goals"),node("p","muted","Give the room one outcome. Members contribute in order and the shared result stays in this conversation."));
  const form=document.createElement("form"); form.className="room-goal-form";
  const input=document.createElement("textarea"); input.rows=2; input.required=true; input.maxLength=6000; input.placeholder="What should this room accomplish?"; input.setAttribute("aria-label","Room goal");
  const start=node("button","btn primary","Start room goal");start.type="submit";const status=node("p","status");form.append(input,start,status);const delegation=addDelegationField(form,app,{conversationId,roomId});panel.append(form);
  const list=node("div","room-goal-list"),skillSlot=node("div","room-skills-slot");panel.append(list,skillSlot);root.append(panel);
  let rendered="",skills=null,lastSkillsCheck=0,busy=false;
  async function refresh(){
    const goals=await app.roomGoals("snapshot",{conversationId,roomId});
    const signature=JSON.stringify(goals);
    if(signature===rendered){
      if(skills && Date.now()-lastSkillsCheck>15000){lastSkillsCheck=Date.now();await skills.refresh();}
      return;
    }
    rendered=signature;list.replaceChildren();
    for(const goal of goals){
      const card=node("article","card room-goal-card"); card.append(node("strong","",goal.objective),node("span","goal-status",goal.status));
      for(const contribution of goal.contributions||[]){const item=node("details","room-goal-contribution");item.append(node("summary","",contribution.agentName+" Â· contribution"),node("p","",contribution.content));card.append(item);}
      if(goal.result)card.append(node("pre","room-goal-result",goal.result));
      if(["queued","running"].includes(goal.status)){const stop=node("button","btn","Stop");stop.onclick=async()=>{await app.roomGoals("stop",{id:goal.id,conversationId});await refresh();};card.append(stop);}
      if(["failed","interrupted"].includes(goal.status)){
        if(goal.error)card.append(node("p","status",goal.error));
        const retry=node("button","btn primary",goal.skillId?"Run skill again":"Resume");
        retry.onclick=async()=>{try{
          if(goal.skillId)await app.roomSkills("run",{id:goal.skillId,conversationId});
          else await app.roomGoals("resume",{id:goal.id,conversationId});
          await refresh();
        }catch(error){status.textContent=error.message;}};
        card.append(retry);
      }
      list.append(card);
    }
    if(!skills && goals.some(g=>g.status==="completed" && g.result))
      skills=await mountRoomSkills(skillSlot,app,{conversationId,goals});
    else if(skills){skills.updateGoals(goals);await skills.refresh();}
  }
  form.onsubmit=async event=>{event.preventDefault();start.disabled=true;status.textContent="Startingâ€¦";try{await app.roomGoals("start",{conversationId,roomId,objective:input.value.trim(),delegateInstruction:delegation.value()});input.value="";delegation.clear();status.textContent="Room goal started.";
    const key="room-controls/"+roomId;
    sessionStorage.setItem(key,"closed");
    // Starting a goal can redraw the chat while IPC is settling. Close its current panel as well.
    const controls=document.querySelector(".room-work-controls");
    if(controls?.dataset.roomId===roomId)controls.open=false;
    await refresh();}catch(error){status.textContent=error.message;}finally{start.disabled=false;}};
  await refresh();
  const timer=setInterval(async()=>{
    if(!root.isConnected){clearInterval(timer);return;}
    if(busy)return;
    busy=true;try{await refresh();}catch(error){status.textContent=error.message;}finally{busy=false;}
  },1000);
  return {refresh,dispose:()=>clearInterval(timer)};
}
