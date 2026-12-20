import {agentAvatar} from "./agent-avatar.js";
import {roomCue,trackCompletions} from "./agent-cues.mjs";
import {allowPortraitGesture} from "./avatar-video.js";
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
  const advance = trackCompletions();
  function section(title,rows,completed,activeAgentId) {
    const part=el("section");
    part.append(el("h3","",title));
    for (const item of rows) {
      const row=el("div","room-task-row");
      const cue=roomCue(item.status), busy=cue==="working";
      const avatar=item.agentId ? agentAvatar({working:busy,name:item.owner,portrait:item.portrait,avatarSerial:item.avatarSerial,avatarSeed:item.avatarSeed}) : controlIcon("goal");
      avatar.setAttribute("aria-hidden","true");
      avatar.dataset.pose=cue;
      if (busy && activeAgentId && item.agentId===activeAgentId) avatar.dataset.activeRoomAgent=activeAgentId;
      // Animate the wrapper once. Video frames keep their existing owner.
      if (completed.has(item) && panel.open && allowPortraitGesture()) {
        avatar.animate?.([{transform:"translateY(0)"},{transform:"translateY(3px) rotate(5deg)"},{transform:"translateY(0)"}],
          {duration:360,easing:"ease-in-out"});
      }
      const copy=el("div","room-task-copy");
      copy.append(el("b","",item.owner),el("span","room-task-type",item.type+(item.target?" · "+item.target:"")),el("p","",item.task));
      const state=el("span","room-task-state",item.status);
      state.dataset.active=String(busy);
      state.dataset.cue=cue;
      const mark={review:"◇",complete:"✓",error:"!",uncertain:"?",stopped:"–",waiting:"Ⅱ"}[cue];
      if (mark) {
        const icon=el("span","room-cue",mark);
        icon.setAttribute("aria-hidden","true");
        state.prepend(icon);
      }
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
      if (disposed || document.hidden || !panel.isConnected) return;
      const next=JSON.stringify(view);
      if (next===last) return;
      last=next;
      // The activity snapshot orders live tasks first, newest first within that
      // group. Bind the animation to the same owner the summary actually shows.
      const first=view.tasks[0];
      const active=roomCue(first?.status)==="working";
      const glance=first ? first.status+" · "+first.owner : "Idle";
      indicator.textContent=active ? "" : glance;
      live.replaceChildren();
      if (active) {
        if (first.agentId) {
          const avatar=agentAvatar({name:first.owner,portrait:first.portrait,avatarSerial:first.avatarSerial,avatarSeed:first.avatarSeed,working:true});
          avatar.dataset.pose="working";
          avatar.dataset.activeRoomAgent=first.agentId;
          avatar.classList.add("is-working"); live.append(avatar);
        }
        live.append(document.createTextNode(glance));
      }
      summary.title=first ? first.task : "Show recent room work";
      const completed=advance([...view.tasks,...view.recent]);
      body.replaceChildren();
      if (view.tasks.length) body.append(section("Current work",view.tasks,completed,active && first.agentId));
      else body.append(el("p","room-activity-empty","No work in progress."));
      if (view.recent.length) body.append(section("Recent work",view.recent,completed));
    } catch(error) {
      if (!disposed) { advance([]); last=undefined; indicator.textContent="Unavailable";live.replaceChildren();body.replaceChildren(el("p","room-activity-empty",error.message)); }
    } finally {
      running=false;
      if (again && !disposed) { again=false; void refresh(); }
    }
  }
  const removeListener=api.onBrief(()=>void refresh());
  const visible=()=>{if(document.hidden){advance([]);last=undefined;}else void refresh();};
  document.addEventListener("visibilitychange",visible);
  panel.ontoggle=()=>{sessionStorage.setItem(key,panel.open?"open":"closed");if(panel.open)void refresh();};
  const timer=setInterval(()=>{if(panel.open)void refresh();},5000);
  void refresh();
  return {dispose(){disposed=true;clearInterval(timer);removeListener();document.removeEventListener("visibilitychange",visible);}};
}
