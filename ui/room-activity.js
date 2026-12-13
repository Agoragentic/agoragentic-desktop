import {agentAvatar} from "./agent-avatar.js";
import {cheerAvatars} from "./avatar-gen.js";
// Each task's last status, so a task that just finished can make its agent's portrait cheer.
const lastStatus=new Map();
import {controlIcon} from "./control-icon.js";

function el(tag,cls,text) {
  const node=document.createElement(tag);
  if (cls) node.className=cls;
  if (text) node.textContent=text;
  return node;
}
export function mountRoomActivity({host,api,conversationId,roomId}) {
  const panel=el("details","room-activity");
  const summary=el("summary");
  const label=el("span","room-activity-label","Room activity");
  const indicator=el("span","room-activity-glance");
  const live=el("span","room-working");
  summary.append(controlIcon("autopilot"),label,indicator,live);
  const body=el("div","room-activity-body");
  body.tabIndex=0;
  panel.append(summary,body); host.prepend(panel);
  const key="room-activity/"+roomId;
  panel.open=sessionStorage.getItem(key)==="open";
  let disposed=false, running=false, again=false, last;
  function section(title,rows,activeAgentId) {
    const part=el("section");
    part.append(el("h3","",title));
    for (const item of rows) {
      const row=el("div","room-task-row");
      const avatar=item.agentId ? agentAvatar({working:item.status==="Working"||item.status==="Sending",name:item.owner,portrait:item.portrait,avatarSerial:item.avatarSerial,avatarSeed:item.avatarSeed}) : controlIcon("goal");
      avatar.setAttribute("aria-hidden","true");
      const busy=item.status==="Working"||item.status==="Sending", was=lastStatus.get(item.key);
      if (busy && activeAgentId && item.agentId===activeAgentId) avatar.dataset.activeRoomAgent=activeAgentId;
      if (item.key) { if ((was==="Working"||was==="Sending") && !busy && item.agentId) cheerAvatars(avatar); lastStatus.set(item.key,item.status); }
      const copy=el("div","room-task-copy");
      copy.append(el("b","",item.owner),el("span","room-task-type",item.type+(item.target?" · "+item.target:"")),el("p","",item.task));
      const state=el("span","room-task-state",item.status);
      state.dataset.active=String(item.status==="Working" || item.status==="Sending");
      row.append(avatar,copy,state); part.append(row);
    }
    return part;
  }
  async function refresh() {
    if (disposed || document.hidden) return;
    if (running) { again=true; return; }
    running=true;
    try {
      const view=await api.roomActivity("snapshot",{conversationId});
      if (disposed || !panel.isConnected) return;
      const next=JSON.stringify(view);
      if (next===last) return;
      last=next;
      // The activity snapshot orders live tasks first, newest first within that
      // group. Bind the animation to the same owner the summary actually shows.
      const first=view.tasks[0];
      const active=first?.status==="Working" || first?.status==="Sending";
      const glance=first ? first.status+" · "+first.owner : "Idle";
      indicator.textContent=active ? "" : glance;
      live.replaceChildren();
      if (active) {
        if (first.agentId) {
          const avatar=agentAvatar({name:first.owner,portrait:first.portrait,avatarSerial:first.avatarSerial,avatarSeed:first.avatarSeed,working:true});
          avatar.dataset.activeRoomAgent=first.agentId;
          avatar.classList.add("is-working"); live.append(avatar);
        }
        live.append(document.createTextNode(glance));
      }
      summary.title=first ? first.task : "Show recent room work";
      body.replaceChildren();
      if (view.tasks.length) body.append(section("Current work",view.tasks,active && first.agentId));
      else body.append(el("p","room-activity-empty","No work in progress."));
      if (view.recent.length) body.append(section("Recent work",view.recent));
    } catch(error) {
      if (!disposed) { last=undefined; indicator.textContent="Unavailable";live.replaceChildren();body.replaceChildren(el("p","room-activity-empty",error.message)); }
    } finally {
      running=false;
      if (again && !disposed) { again=false; void refresh(); }
    }
  }
  const removeListener=api.onBrief(()=>void refresh());
  const visible=()=>{if(!document.hidden)void refresh();};
  document.addEventListener("visibilitychange",visible);
  panel.ontoggle=()=>{sessionStorage.setItem(key,panel.open?"open":"closed");if(panel.open)void refresh();};
  const timer=setInterval(()=>{if(panel.open)void refresh();},5000);
  void refresh();
  return {dispose(){disposed=true;clearInterval(timer);removeListener();document.removeEventListener("visibilitychange",visible);}};
}
