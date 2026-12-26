import {projectNotePrompt,projectNoteCard,refreshProjectNotes} from "./project-note.js";
import {createReplyStream} from "./reply-stream.js";
import {openBrief} from "./daily-brief.js";
import {mountChatWork} from "./chat-work.js";
import {mountScanDraft} from "./scan-draft.js";
import {mountEmissary} from "./emissary.js";
import {showRunDetails,resourceWaitLabel} from "./run-details.js";
import {starterChoices} from "./chat-starters.js";
import {mountWorkOverview} from "./work-overview.js";
import {codeEditPrompt,codeEditCard,refreshCodeEdits} from "./code-edit.js";
import {mountRoomActivity} from "./room-activity.js";
import {createAttachmentComposer,appendAttachmentMaterials} from "./room-attachments.js";
import {mountRoomMentions} from "./room-mentions.js";
import {controlIcon} from "./control-icon.js";
import {appendLearningReceipt} from "./skill-learning.js";
import {appendSkillEvidence} from "./skill-run-evidence.js";
import {appendFollowUp,appendDetachedReceipts} from "./follow-up.js";
import {addWorkInbox} from "./work-inbox.js";
import {agentAvatar as renderAgentAvatar} from "./agent-avatar.js";
import {avatarElement,newSeed,nextSeed,cheerAvatars} from "./avatar-gen.js";
import {updateAvatarModelState,updateAvatarResourceState} from "./avatar-video.js";
import {agentArtwork} from "./agent-artwork.js";
// Replies whose agent portrait already did its happy hop.
const cheeredReplies=new Set();
import { mountLab } from "./workbench.js";
import { mountKnowledge } from "./knowledge-home.js";
import { mountSettingsPage } from "./settings-page.js";
import { REACTIONS, messageFingerprint, timelineKey, timelineDelta, dayKey, dayLabel } from "./timeline.js";
import { togglePocketNotes } from "./pocket-notes.js";
import { mountGlobalSearch } from "./quick-search.js";
import { mountProjectDraft } from "./project-draft.js";
import { mountRoutines } from "./routines.js";
import { mountEcosystem } from "./ecosystem.js";
import { mountTailnetAccess } from "./tailnet-access.js";
import { mountConnections } from "./connections.js";
import { mountLibrary } from "./library.js";
import { mountDesktopInference } from "./desktop-inference.js";
import { mountSetup } from "./setup.js";
import { mountProviders } from "./providers.js";
import { mountMarket } from "./market.js";
import { mountProjects } from "./projects.js";
import { mountAutopilot } from "./autopilot.js";
import { mountAgentFamilies } from "./agent-families.js";
import { mountDictation } from "./dictation.js";
import { openRoomDetails } from "./conversation-context.js";

import {mountWelcome,openAppPicker} from "./welcome.js";
import {mountProfile} from "./user-profile.js";
import {startLiveCall} from "./voice-live.js";
import {mermaidParts,appendDiagram} from "./mermaid-diagram.js";
import {mountMeetings,openRecorder} from "./meetings.js";
import {startI18n} from "./i18n.js";
import {startPlatform,modKey} from "./os.js";
import {mountAgents,openAgentPanel} from "./personal-agents.js";
import {appendMcpApprovals} from "./mcp-connectors.js";
import {mountAssistantTools} from "./assistant-tools.js";
import {mountRoomLibrary} from "./room-library.js";
import {mountPrimeGoals} from "./prime-goals.js";
import {mountRuntimes} from "./desktop-runtimes.js";
import {mountGithubFlow, appendGithubSources, mountWatchStatus} from "./github-flow.js";
import {mountWorkSources, appendWorkSources} from "./work-sources.js";
import {appendGoalCard} from "./goal-card.js";
import {appendProfileSetupCard} from "./profile-setup.js";
import {openModelPicker,chatModelLabel} from "./model-picker.js";
import {mountComposerPeek} from "./composer-peek.js";
import {openTeamGraph} from "./team-graph.js";
import {mountRoomGoals} from "./room-goals.js";
import {appendDelegatedStep,refreshDelegatedSteps} from "./delegated-step.js";
import {appendIntelligentAnswer} from "./intelligent-answer.js";
import {appendRoomPlan,refreshRoomPlans,mountPlanPrompt} from "./room-plan.js";
const replyStream = createReplyStream();
const api = { ...window.workspace, chat: async(action,input) => {
  if (action === "send") replyStream.begin(input.id);
  if (action === "cancel") { replyStream.end(input.id); drawReplyStream(input.id); }
  try { return await window.workspace.chat(action,input); }
  finally { if (action === "send") { replyStream.end(input.id); drawReplyStream(input.id); } }
} };
function drawReplyStream(id) {
  for (const node of document.querySelectorAll("[data-reply-stream]")) if (node.dataset.replyStream === id) {
    node.textContent=replyStream.text(id); node.hidden=!node.textContent;
  }
}
api.onChatText?.(event => { if (replyStream.accept(event)) drawReplyStream(event.conversationId); });
const content = document.querySelector("#content");
const history = document.querySelector("#history");
let page,
  ticket = 0,
  activeId = null,
  noticeTimer;
const drafts = new Map();
const sending = new Map();
let currentChatWork;
const sources = new Map();
let startingChat = false;
const messagePreviewUrls=new Set();
let currentDictation, currentActivity, currentAttachments, currentMentions;
const labels = {
  goals:"Prime goals",profile:"Wiki",agents:"Agents",meetings:"Meetings",runtimes:"Runtimes",rooms:"Rooms & library",assistant:"Assistant tools",
  autopilot: "Agent activity",
  families: "Agent families",
  chat: "Messages",
  work: "Work",
  market: "Marketplace",
  projects: "Projects & agents",
  settings: "Settings",
  setup: "Quick setup",
  models: "Models",
  connections: "Connectors",
  tailnet: "Tailscale",
  lab: "Improvement lab",
  knowledge: "Library",
  ecosystem: "Agoragentic tools",
  emissary: "1F916 Emissary",
};
function el(tag, cls, value) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (value !== undefined) node.textContent = value;
  return node;
}
function button(text, cls, handler) {
  const b = el("button", cls, text);
  b.type = "button";
  b.addEventListener("click", handler);
  return b;
}
function notify(message) {
  const notice = document.querySelector("#notice");
  notice.textContent = String(message);
  notice.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    notice.hidden = true;
  }, 6000);
}
const app = {
  ...api,
  notify,
  saveCredential: (p) => api.connections("saveCredential", p),
  openTailnet: () => navigate("tailnet"),
  openProfile:()=>navigate("profile"),openRooms:()=>navigate("rooms"),
  openSettings: () => navigate("settings"),openConnections:()=>navigate("connections"),
  go: (name, integrationId) => navigate(name, integrationId),
  refreshAgents: () => loadPersonalSeeds(),
  openMeeting: (id) => { focusMeetingId = id; navigate("meetings"); },
  openRecorder: () => openRecorder(app),
  openChat: (id) => {
    activeId = id;
    void api.chat("markRead",{id}).catch(()=>{});
    navigate("chat");
  },
  openChatWithContext: (context) => {
    const id = page === "chat" ? activeId : null;
    sources.set(id, context);
    activeId = id;
    navigate("chat");
  },
};
let historyRequest=0;
// The Messages list, as in Linger: Quick access (Prime, Pocket notes, Meetings, Work inbox), Pinned, then every room
// and chat together, newest first. Rows show working, failed and unread, and can be pinned.
async function refreshHistory() {
  const request=++historyRequest;
  const [items,library]=await Promise.all([api.chat("list"),api.roomLibrary("snapshot")]);
  if(request!==historyRequest)return;
  if(!personalAgentsById.size)await loadPersonalSeeds();
  const query=(document.querySelector("#history-filter")?.value||"").trim().toLowerCase();
  const roomOf=new Map();
  for(const room of library.rooms)for(const id of room.conversationIds)roomOf.set(id,room);
  const prime=[...personalAgentsById.values()].find(a=>a.primary);
  const primeChat=prime&&items.find(i=>i.agentId===prime.id);
  // Quick access: Prime's chat first.
  const slot=document.querySelector("#quick-prime");
  if(slot){
    slot.replaceChildren();
    if(prime){
      const b=button("","quick-row"+(primeChat&&activeId===primeChat.id&&page==="chat"?" chosen":""),async()=>{
        try{ const id=primeChat?.id||await api.personalAgents("open",{id:prime.id}); app.openChat(id); }catch(e){notify(e.message);}
      });
      b.setAttribute("aria-label",prime.name);b.setAttribute("aria-description","Your primary agent"+(primeChat?.unread?", unread":""));
      const face=el("span","quick-face");face.append(avatarElement(prime.avatarSeed,prime.name));
      b.append(face,el("span","quick-label",prime.name),statusDot(primeChat||{}));slot.append(b);
    }
  }
  const rowFor=(item)=>{
    const room=roomOf.get(item.id);
    if(room && room.conversationIds[0]!==item.id)return null;
    const title=room?room.name:item.title||"Untitled conversation";
    const agent=item.agentId?personalAgentsById.get(item.agentId):null;
    const last=String(item.preview||"").replace(/\s+/g," ").trim();
    if(query && !(title+" "+last).toLowerCase().includes(query))return null;
    const row=el("div","history-item"+(item.unread?" is-unread":"")+(item.pinned?" is-pinned":""));
    const link=button("","history-row "+(room?"room-link ":"")+(activeId===item.id&&page==="chat"?"chosen":""),()=>app.openChat(item.id));
    link.title=title;link.setAttribute("aria-label",title);
    const said=[item.working&&"Working",item.failed&&"Last run failed",item.unread&&"Unread"].filter(Boolean).join(", ");if(said)link.setAttribute("aria-description",said);
    let face;
    if(room){face=el("span","room-rail-roster");for(const m of room.memberAgentIds.map(mid=>library.agents.find(a=>a.id===mid)).filter(Boolean).slice(0,3))face.append(roomPortrait(m));face.setAttribute("aria-hidden","true");}
    else if(agent){face=el("span","history-avatar is-agent");face.append(avatarElement(agent.avatarSeed,agent.name,{size:30}));}
    else face=el("span","history-avatar",title.trim().slice(0,1).toUpperCase());
    const copy=el("span","history-copy");
    const status=item.working?"Working…":item.failed?"Last run failed":"";
    copy.append(el("span","history-title",title),el("span","history-last"+(status?" has-status":""),status||last||(room?"No messages yet":"No messages yet")));
    link.append(face,copy,statusDot(item));
    const pin=button(item.pinned?"Unpin":"Pin","history-pin",async(e)=>{e.stopPropagation();try{await api.chat("pin",{id:item.id,on:!item.pinned});await refreshHistory();}catch(err){notify(err.message);}});
    pin.setAttribute("aria-label",(item.pinned?"Unpin ":"Pin ")+title);
    row.append(link,pin);
    return row;
  };
  const groups=document.createDocumentFragment();
  const pinned=el("section","history-group"),all=el("section","history-group");
  pinned.append(el("h3","rail-heading","Pinned"));all.append(el("h3","rail-heading",query?"Results":"All messages"));
  for(const item of items){
    if(primeChat&&item.id===primeChat.id&&!query)continue;
    const row=rowFor(item);if(!row)continue;
    (item.pinned&&!query?pinned:all).append(row);
  }
  if(pinned.childElementCount<2)pinned.hidden=true;
  if(all.childElementCount<2)all.append(el("p","no-history",query?"No conversations match.":"No conversations yet."));
  groups.append(pinned,all);history.replaceChildren(groups);
}
function statusDot(item){
  const d=el("span","history-status"+(item.working?" is-working":item.failed?" is-failed":item.unread?" is-unread":""));
  d.setAttribute("aria-hidden","true");return d;
}
function roomPortrait(agent) { return renderAgentAvatar(agent); }
let refreshRepoThread,focusGoalId,focusMeetingId;
// A reaction on a reply cheers its author, as in Linger: the agent hops and smiles while hearts (for ❤️) or sparkles
// (for 👍 ✅ 🎉) float up behind it. 👀 and 🤔 don't cheer, and one message cheers at most every 3 seconds.
const CHEER_PARTICLES={"❤️":"💗","👍":"✨","✅":"✨","🎉":"✨"};
function reactionCheer(article,emoji){
  const particle=CHEER_PARTICLES[emoji];
  const now=performance.now();
  if(!particle||now-(article._cheeredAt||-1e9)<3000)return;
  article._cheeredAt=now;
  cheerAvatars(article.querySelector(".turn-label")||article);
  if(matchMedia("(prefers-reduced-motion: reduce)").matches)return;
  const anchor=article.querySelector(".turn-label")||article;
  const burst=el("span","cheer-burst");burst.setAttribute("aria-hidden","true");anchor.append(burst);
  for(let i=0;i<5;i++){
    const piece=el("span","cheer-piece",particle);burst.append(piece);
    const drift=Math.random()*40-20;
    piece.animate([{opacity:0,transform:"translate(-50%,0) scale(.6)"},{offset:.12,opacity:1},{opacity:0,transform:"translate(calc(-50% + "+drift+"px),-46px) scale(1.15)"}],{delay:i*120,duration:1300,easing:"ease-out",fill:"both"}).finished.then(()=>piece.remove(),()=>{});
  }
  setTimeout(()=>burst.remove(),2200);
}
// The waiting reply's status line (after Linger's Dock): it rolls to a new line as the wait grows, with the time so
// far. It says only what's true: how long it has been working.
const sendStartedAt=new Map();
function mountWorkingLine(article,id,taskId){
  const copy=article?.querySelector(".intelligent-answer-copy");
  if(!copy)return;
  if(!sendStartedAt.has(id))sendStartedAt.set(id,Date.now());
  const started=sendStartedAt.get(id);
  const line=el("div","working-line");line.setAttribute("role","status");
  const roll=el("span","working-roll"),time=el("span","working-time");
  const dots=el("span","working-dots");dots.append(el("i"),el("i"),el("i"));
  line.append(dots,roll,time);copy.replaceWith(line);
  const partial=el("div","reply-stream");partial.dataset.replyStream=id;partial.setAttribute("aria-label","Reply in progress");partial.textContent=replyStream.text(id);partial.hidden=!partial.textContent;line.before(partial);
  const phase=(s)=>s<15?"Writing a reply":s<45?"Still working on it":"Taking a while. You can keep using the app";
  let shown="",first=true;
  let resourceWait = null, reading = false;
  const cancel = button("Cancel", "turn-action", () => api.chat("cancel", {id,taskId}).catch(e => notify(e.message)));
  cancel.type = "button"; cancel.setAttribute("aria-label", "Cancel this reply"); line.append(cancel);
  const tick=()=>{
    // The first update runs before the thread is on the page; later ones stop once the line is gone.
    if(!first&&(!line.isConnected||!sending.has(id))){clearInterval(timer);if(!sending.has(id))sendStartedAt.delete(id);return;}
    const secs=Math.floor((Date.now()-started)/1000);
    if (!reading) { reading = true; void api.chat("get", {id,tail:1}).then(c => { resourceWait = c?.inFlight?.resourceWait || null; }).catch(() => {}).finally(() => { reading = false; }); }
    const text=resourceWait ? resourceWaitLabel(resourceWait.reason, resourceWait.code) : phase(secs);
    line.dataset.waiting = String(!!resourceWait);
    line.title = resourceWait ? text : "";
    if(text!==shown){
      const prev=roll.firstElementChild;
      if(prev&&shown){prev.className="roll-out";setTimeout(()=>prev.remove(),280);}
      roll.append(el("span",shown?"roll-in":"",text));shown=text;
    }
    time.textContent=secs>=3?secs+" s":"";
    first=false;
  };
  const timer=setInterval(tick,1000);tick();
}
// The lead's team plan in a room: the pattern, each member's assignment and who they hand to, as in Linger's
// collaboration panel.
function appendTeamPlan(host, team) {
  const card = el("div", "team-plan");
  const head = el("div", "team-plan-head");
  head.append(el("strong", "", team.leadName + "'s plan"), el("span", "team-plan-pattern", team.patternLabel));
  const list = el("ol", "team-plan-list");
  for (const a of team.assignments || []) {
    const li = el("li", "team-plan-row");
    const face = el("span", "team-plan-face"); face.setAttribute("aria-hidden", "true");
    if (a.avatarSeed) face.append(avatarElement(a.avatarSeed, a.name)); else face.textContent = (a.name || "?").slice(0, 1);
    const words = el("div", "team-plan-words"); words.append(el("strong", "", a.name), el("span", "", a.task));
    li.append(face, words);
    if (a.agentId !== team.leadId) li.append(el("span", "team-plan-to", "→ " + team.leadName));
    else li.append(el("span", "team-plan-to is-lead", "Lead"));
    list.append(li);
  }
  card.append(head, list);
  const graphBtn = button("Show team graph", "btn ghost small", () => openTeamGraph(team)); head.append(graphBtn);
  if (team.checkerName) card.append(el("p", "team-plan-note", "✓ " + team.checkerName + " checks the parts before " + team.leadName + " combines them."));
  if (team.deliverable?.length) card.append(el("p", "team-plan-note", "The final result will include: " + team.deliverable.join(" · ")));
  host.append(card);
}
// How many messages each chat showed last time, so only ones that arrive while you watch pop in (as in Linger).
const seenCounts=new Map();
const historyWindows=new Map();
let stateRefreshTimer,workView;
export function startActivityHeartbeatPoll({ thread, isHidden, isCurrent, list, draw, intervalMs = 30000, schedule = setInterval, cancel = clearInterval }) {
  let timer;
  const tick = () => {
    if (!thread.isConnected) { cancel(timer); return; }
    if (isHidden()) return;
    void list().then(snapshot => {
      if (thread.isConnected && isCurrent()) draw(snapshot?.heartbeats || []);
    }).catch(() => {});
  };
  timer = schedule(tick, intervalMs);
  return () => cancel(timer);
}
function refreshVisibleState(){
  if(document.hidden || stateRefreshTimer)return;
  stateRefreshTimer=setTimeout(()=>{
    stateRefreshTimer=null;
    void refreshHistory().catch(()=>{});
    if(page==="chat" && refreshRepoThread)void refreshRepoThread().catch(e=>notify(e.message));
    if(page==="work")void workView?.refresh();
  },200);
}
api.onState?.(refreshVisibleState);
document.addEventListener("visibilitychange",()=>{if(!document.hidden)refreshVisibleState();});
const lastTurn=(thread)=>{const all=thread.querySelectorAll(":scope > article.turn");return all[all.length-1]||null;};
function markEntering(article,role){if(!article)return;article.dataset.entering="true";if(role==="assistant")article.classList.add("is-sweeping");article.addEventListener("animationend",(e)=>{if(e.target===article&&e.animationName==="turn-pop")delete article.dataset.entering;});}
// Generated looks of personal agents, so their replies show their own face.
const personalSeeds=new Map();
// Personal agents by id (portrait seed, name and own model), for chat avatars and the model chip.
const personalAgentsById=new Map();
async function loadPersonalSeeds(){try{for(const a of (await window.workspace.personalAgents("snapshot")).agents){personalSeeds.set(a.id,a.avatarSeed);personalAgentsById.set(a.id,a);}}catch{}}
api.onOpenChat?.(id => app.openChat(id));
api.onBrief?.(id => {
  if (page === "chat" && activeId === id) {
    void currentChatWork?.refresh().catch(()=>{});
    if (refreshRepoThread) void refreshRepoThread().catch(e=>notify(e.message));
    else if (!sending.has(id) && !drafts.get(id) && !currentAttachments?.hasDraft?.()) void navigate("chat");
  }
  void refreshHistory().catch(e=>notify(e.message));
});

api.onOpenConnections?.(() => { void navigate("connections").catch(e => notify(e.message)); });

function newChat() {
  activeId = null;
  navigate("chat");
}
function openCreateMenu() {
  const existing=document.querySelector("#create-chat-menu");
  if(existing){ existing.remove(); return; }
  const menu=el("div","create-chat-menu");menu.id="create-chat-menu";menu.setAttribute("role","menu");
  menu.append(el("strong","","Create"),button("New conversation","menu-action",()=>{menu.remove();newChat();}),button("Create agent","menu-action",()=>{menu.remove();openCreateAgent();}),button("Create room","menu-action",()=>{menu.remove();openCreateRoom();}));
  const anchor=document.querySelector("#add-chat");anchor.parentElement.append(menu);
  menu.querySelector("button")?.focus();
  const close=(event)=>{if(!menu.contains(event.target)&&event.target!==anchor){menu.remove();document.removeEventListener("pointerdown",close);}};
  document.addEventListener("pointerdown",close);
  menu.addEventListener("keydown",(event)=>{if(event.key==="Escape"){menu.remove();document.removeEventListener("pointerdown",close);anchor.focus();}});
}
function openCreateAgent(onCreated) {
  const modal = showDialog("Create an agent");
  const form = el("form", "stack create-agent-dialog");
  const name = el("input"); name.name = "name"; name.required = true; name.placeholder = "Agent name";
  const goal = el("textarea"); goal.name = "goal"; goal.rows = 2; goal.placeholder = "What should this agent own?";
  const portraits = el("div", "portrait-picker"); portraits.setAttribute("role", "radiogroup"); portraits.setAttribute("aria-label", "Agent portrait");
  // First choice: one of the 100 animal-agent portraits; New look picks another.
  let genSeed = newSeed();
  { const label = el("label", "portrait-choice portrait-generated"); const input = el("input"); input.type = "radio"; input.name = "portrait"; input.value = "gen"; input.checked = true;
    const face = el("span", "generated-face"); face.append(avatarElement(genSeed, "New look")); face.setAttribute("aria-hidden", "true");
    const shuffle = button("New look", "btn ghost small", (e) => { e.preventDefault(); genSeed = nextSeed(genSeed); face.replaceChildren(avatarElement(genSeed, "New look")); input.checked = true; });
    label.append(input, face, el("span", "sr-only", "Generated look")); portraits.append(label, shuffle); }
  for (let portrait = 0; portrait < 6; portrait++) { const label = el("label", "portrait-choice"); const input = el("input"); input.type = "radio"; input.name = "portrait"; input.value = String(portrait); input.checked = false; const image = el("span", `agent-portrait portrait-${portrait}`); image.setAttribute("aria-hidden", "true"); label.append(input, image, el("span", "sr-only", `Portrait ${portrait + 1}`)); portraits.append(label); }
  const status = el("p", "status"); const save = button("Create agent", "btn primary");
  save.type = "submit"; form.append(fieldNode("Name", name), fieldNode("Goal", goal), fieldNode("Portrait", portraits), status, save); form.addEventListener("submit", async event => { event.preventDefault(); if (!name.value.trim()) return; save.disabled = true; try { await app.projects("registerAgent", { name: name.value.trim(), goal: goal.value.trim(), ...(form.elements.portrait.value === "gen" || form.elements.portrait.value === "" ? { avatarSeed: genSeed } : { portrait: Number(form.elements.portrait.value) }) }); modal.close(); notify("Agent created. You can add it to a room now."); onCreated?.(); } catch (error) { status.textContent = error.message; save.disabled = false; } }); modal.append(form, button("Close", "btn", () => modal.close()));
}
async function openCreateRoom() {
  const modal = showDialog("Create a room"); const host = el("div", "stack"); host.append(el("p", "muted", "Choose the agents who should reply sequentially to each message."));
  try {
    const snapshot = await app.roomLibrary("snapshot"); const form = el("form", "stack"); const name = el("input"); name.name = "name"; name.required = true; name.placeholder = "Room name"; form.append(fieldNode("Name", name));
    const members = el("div", "room-member-picker"); members.append(el("strong", "", "Members")); for (const agent of snapshot.agents || []) { const label = el("label", "room-member-option"); const check = el("input"); check.type = "checkbox"; check.name = "memberAgentIds"; check.value = agent.id; label.append(check, el("span", `agent-portrait portrait-${Number.isInteger(agent.portrait) ? agent.portrait : 0}`), el("span", "", agent.name)); members.append(label); } form.append(members);
    const owner = document.createElement("select"); owner.name = "ownerAgentId"; owner.append(new Option("Room owner (optional)", "")); for (const agent of snapshot.agents || []) owner.append(new Option(agent.name, agent.id)); form.append(owner);
    const status = el("p", "status"); const save = button("Create room", "btn primary"); save.type = "submit"; form.append(status, save); form.addEventListener("submit", async event => { event.preventDefault(); save.disabled = true; try { const ids = [...form.querySelectorAll('input[name="memberAgentIds"]:checked')].map(input => input.value); const room = await app.roomLibrary("createRoom", { name: name.value.trim(), memberAgentIds: ids, ownerAgentId: owner.value || ids[0] }); modal.close(); if (room?.conversationIds?.[0]) { activeId = room.conversationIds[0]; navigate("chat"); } } catch (error) { status.textContent = error.message; save.disabled = false; } }); host.append(form);
  } catch (error) { host.append(el("p", "chat-error", error.message)); }
  modal.append(host, button("Close", "btn", () => modal.close()));
}
function fieldNode(label, control) { const node = el("label", "field", label); node.append(control); return node; }
// Models and Runtimes live in Settings now (as in Linger); their old page names open the matching section.
let settingsSection = null;
async function navigate(name, integrationId, { historyScroll } = {}) {
  if (name === "models" || name === "runtimes") { settingsSection = name === "models" ? "models" : "computers"; name = "settings"; }
  const current = ++ticket;
  currentActivity?.dispose(); currentActivity=undefined;
  for (const url of messagePreviewUrls) URL.revokeObjectURL(url);
  messagePreviewUrls.clear();
  currentAttachments?.dispose(); currentAttachments=undefined;
  currentMentions?.dispose(); currentMentions=undefined;
  currentDictation?.dispose();
  currentDictation = undefined;
  refreshRepoThread = null;
  currentChatWork = null;
  workView?.dispose(); workView = null;
  if (name === "chat") {
    if (activeId) localStorage.setItem("lastConversation", activeId);
    else localStorage.removeItem("lastConversation");
  }
  const previous=page;
  page = name;
  const shell=document.querySelector("#shell");shell.classList.remove("booting");shell.classList.toggle("in-setup",name==="setup");
  document.querySelector("#workspace-tools").open=false;
  shell.classList.remove("list-open");document.querySelector("#list-toggle").setAttribute("aria-expanded","false");
  shell.classList.toggle("workspace-page",name!=="chat" && name!=="setup");
  document.querySelector("#crumb").textContent = labels[name];
  for (const b of document.querySelectorAll("[data-page]")) {
    b.classList.toggle("active", b.dataset.page === name);
    if (b.dataset.page === name) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  }
  const root = el("div", name === "chat" ? "chat-page" : "page");
  content.replaceChildren(root);
  content.scrollTop = 0;
  refreshHistory().catch((e) => notify(e.message));
  try {
    if(name==="work"){workView=mountWorkOverview(root,{app,openGoal:id=>{focusGoalId=id;return navigate("goals");}});return;}
    if (name==="goals"){const id=focusGoalId;focusGoalId=null;return await mountPrimeGoals(root,app,id);}
    if (name==="profile")return await mountProfile(root,app);
    if (name==="agents")return await mountAgents(root,app);
    if (name==="meetings"){const id=focusMeetingId;focusMeetingId=null;return await mountMeetings(root,app,id);}
    if (name==="runtimes")return await mountRuntimes(root,app);
    if (name==="rooms")return await mountRoomLibrary(root,app,{createAgent:openCreateAgent});
    if (name==="assistant")return await mountAssistantTools(root,app);
    if (name === "autopilot") return await mountAutopilot(root, app);
    if (name === "families") return await mountAgentFamilies(root, app);
    if (name === "setup") {
      root.classList.add("setup-view");
      return mountSetup(root, { ...app, onFinish: () => navigate("chat"), onExit: previous === "settings" || previous === "models" ? () => navigate(previous) : undefined });
    }
    if (name === "lab") return await mountLab(root, app);
    if (name === "knowledge") {
      const home = await mountKnowledge(root, app);
      return await mountRoutines(home.routinesSlot, app);
    }
    if (name === "ecosystem") return await mountEcosystem(root, app, integrationId);
    if (name === "emissary") return await mountEmissary(root, app, { notify });
    if (name === "tailnet") return await mountTailnetAccess(root, app);
    if (name === "connections") return await mountConnections(root, app);
    if (name === "market") return await mountMarket(root, app);
    if (name === "projects") {
      const primary = el("div"),
        assist = el("div");
      root.append(primary, assist);
      let updateDraft;
      await mountProjects(primary, {
        ...app,
        onProjectsUpdated: (s) => updateDraft?.(s),
      });
      updateDraft = await mountProjectDraft(assist, {
        ...app,
        refreshProjects: () => navigate("projects"),
      });
      return;
    }
    const settings = await api.settings("get");
    if (ticket !== current) return;
    if (name === "settings") { const section = settingsSection; settingsSection = null; return renderSettings(root, settings, "settings", { section }); }
    const chat = activeId ? await api.chat("get", { id: activeId, tail: historyWindows.get(activeId)||100 }) : null;
    if (ticket === current) renderChat(root, chat, settings, { historyScroll });
  } catch (e) {
    if (ticket === current) root.append(el("p", "chat-error", e.message));
  }
}
function showDialog(title) {
  const modal=el("dialog","workspace-dialog");
  const heading=el("h2","",title);heading.id="workspace-dialog-title";
  modal.setAttribute("aria-labelledby",heading.id);modal.append(heading);document.body.append(modal);
  modal.addEventListener("close",()=>modal.remove(),{once:true});modal.showModal();return modal;
}
let noteDraft="";
function openQuickNote() {
  const modal=showDialog("Quick note"),body=el("textarea"),label=el("label","field","Note");
  body.rows=5;body.maxLength=4000;body.value=noteDraft;body.placeholder="Write something to keep in Knowledge…";label.append(body);
  const status=el("p","status");status.setAttribute("role","status");
  const actions=el("div","row");const close=button("Close","btn",()=>modal.close());
  const save=button("Save note","btn primary",async()=>{
    const value=body.value.trim();if(!value)return;
    save.disabled=body.disabled=true;
    try{await app.knowledge("remember",{title:value.split("\n")[0].slice(0,100),body:value,type:"note",source:"Quick note"});noteDraft="";modal.close();notify("Saved to Knowledge.");}
    catch(e){status.textContent=e.message;save.disabled=body.disabled=false;}
  });
  save.disabled=!noteDraft.trim();body.oninput=()=>{noteDraft=body.value;save.disabled=!noteDraft.trim();};
  actions.append(close,save);modal.append(label,status,actions);body.focus();
}
async function openAgentBrief() {
  const modal=showDialog("Latest agent brief"),body=el("p","brief-body","Loading…");
  modal.append(body,button("Close","btn",()=>modal.close()));
  try{const note=await app.knowledge("latestAgentBrief");body.textContent=note?.body||"Your agent has not saved a brief yet.";
    if(note)body.before(el("p","muted",new Date(note.updated).toLocaleString()));}
  catch(e){body.textContent=e.message;}
}
function renderChat(root, chat, settings, { historyScroll } = {}) {
  const id = chat?.id || null;
  const head = el("div", "page-head conversation-header");

  const identity = el("div","conversation-identity");
  const actions = el("div","conversation-toolbar");
  const chatAgent = chat?.agentId ? personalAgentsById.get(chat.agentId) : null;
  const title = el("h1","",chatAgent ? chatAgent.name : chat?.messages.length || chat?.roomId ? chat.title : "New conversation");
  title.title = title.textContent;
  if (chatAgent) {
    // An agent's chat: its portrait, name and role, and its settings from the ⋯ button (Linger's layout).
    head.classList.add("agent-chat-header");
    const face = el("span","agent-chat-face"); face.setAttribute("aria-hidden","true");
    if (chatAgent.avatarSeed) face.append(avatarElement(chatAgent.avatarSeed, chatAgent.name, { working: sending.has(chat.id) }));
    const words = el("div","agent-chat-words");
    words.append(title, el("p","agent-chat-role muted",(chatAgent.role || (chatAgent.primary ? "Your primary agent" : "Personal agent")) + " · " + chatModelLabel(chatAgent.model || settings)));
    identity.append(face, words);
  } else identity.append(title);
  head.append(identity,actions);
  const note = button("Quick note","btn conversation-action conversation-action--icon quick-note",()=>togglePocketNotes(app,api));
  note.dataset.pocketToggle="";
  const notes = chat?.roomId ? el("div","room-notes-menu") : actions;
  notes.append(note);
  if (chat?.roomId) note.prepend(controlIcon("note")); else note.replaceChildren(controlIcon("note"));
  note.setAttribute("aria-label","Quick note");
  note.title = "Quick note";
  if (!chat?.githubRepo && !chat?.agentInbox) projectNotePrompt({head:notes,app,conversationId:id,showDialog});
  if (chatAgent) {
    const more = button("", "btn conversation-action conversation-action--icon agent-settings-toggle", () => openAgentPanel(app, chatAgent.id, { onChanged: async () => { await loadPersonalSeeds(); await refreshHistory(); if (activeId === id) navigate("chat"); } }));
    more.append(controlIcon("more")); more.setAttribute("aria-label", chatAgent.name + " settings"); more.title = chatAgent.name + " settings";
    actions.append(more);
  }
  if (chat?.roomId) {
    // The room's team as a graph (Linger's collaboration panel), once a goal has planned one.
    const lastPlan = [...(chat.messages || [])].reverse().find((m) => m.kind === "room-team-plan" && m.team);
    if (lastPlan) { const teamBtn = button("Team", "btn conversation-action room-team-toggle", () => openTeamGraph(lastPlan.team)); teamBtn.title = "Who does what, and who hands work to whom"; actions.append(teamBtn); }
    mountPlanPrompt(actions, app, id, chat.roomId);
    codeEditPrompt({head:actions,app,conversationId:id,roomId:chat.roomId,showDialog});
    const edit = actions.lastElementChild;
    edit.classList.add("room-edit-action");
    edit.prepend(controlIcon("code"));
    notes.popover = "auto";
    const more = button("", "btn room-more");
    more.setAttribute("aria-label","Room notes"); more.title = "Room notes";
    more.popoverTargetElement = notes; more.append(controlIcon("more"));
    notes.addEventListener("click",e=>{if(e.target.closest("button"))notes.hidePopover();});
    actions.append(more,notes);
  }
  mountWorkInboxRow();
  if (chat?.roomId) {
    head.classList.add("room-chat-header");
    const roster=el("div","chat-room-roster"); identity.append(roster);
    app.roomLibrary("snapshot",{roomId:chat.roomId}).then(view=>{
      if(!roster.isConnected)return;
      const room=view.rooms.find(r=>r.id===chat.roomId);
      for(const mid of room?.memberAgentIds||[]){
        const member=view.agents.find(a=>a.id===mid);if(!member)continue;
        const badge=button("","room-member-chip",async()=>{
          const modal=showDialog(member.name);
          modal.classList.add("agent-inspector");
          const portrait=roomPortrait(member);
          modal.append(portrait,el("p","",member.goal||"No role has been set."));
          // This room agent's own model, as in Linger: Default (the shared local model) or its own.
          const modelLine=el("p","agent-card-model");
          modelLine.append(el("span","muted","Model "),el("strong","",member.model?chatModelLabel(member.model):"Default (local)"),
            button("Change","btn ghost small",()=>{modal.close();openModelPicker(app,{agent:{id:member.id,name:member.name,model:member.model||null},
              saveChoice:(choice)=>app.projects("setAgentModel",{id:member.id,choice}),
              defaultLabel:"Shared local model",defaultNote:member.name+" uses the room's shared local model (Settings → Models).",
              onSaved:(saved)=>{notify(member.name+" now answers with "+(saved?.model?chatModelLabel(saved.model):"the default model")+".");navigate("chat");},
              openSettings:()=>navigate("models")});}));
          modal.append(modelLine);
          const list=await app.roomSkills("snapshot",{conversationId:id});
          const skills=list.filter(skill=>(skill.workflow?.agentIds||skill.memberAgentIds||[]).includes(mid));
          modal.append(el("h3","","Room skills"),el("p","muted",skills.map(skill=>skill.name).join(", ")||"No saved skills yet."),
            button("Close","btn",()=>modal.close()));
        });badge.title=member.name; badge.setAttribute("aria-label","View "+member.name);badge.append(roomPortrait(member),el("span","",member.name));roster.append(badge);
      }

    }).catch(e=>notify(e.message));
  }
  const inner = el("div", "chat-inner");
  root.append(head, inner);
  const roomBar = chat?.roomId ? el("div","room-work-bar") : null;
  if (roomBar) {
    inner.append(roomBar);
    currentActivity=mountRoomActivity({host:roomBar,api,conversationId:id,roomId:chat.roomId});
  }
  const roomGoalSlot = chat?.roomId ? el("div", "room-goal-slot") : null;
  const pending = sending.get(id) || chat?.activeTask?.title;
  const hosted = !["starter", "server", "library"].includes(settings.provider);
  const providerNames = {
    "desktop-inference": settings.providerLabel || "Desktop inference",
    openai: "OpenAI",
    anthropic: "Anthropic",
    gemini: "Google Gemini",
    openrouter: "OpenRouter",
  };
  if (settings.provider === "subscription") providerNames.subscription = settings.runtime === "claude" ? "Claude Code (your Claude plan)" : "Codex (your ChatGPT plan)";
  let updateGithubWatch;
  if (!chat?.messages.length && !pending) {
    const empty = el("div", "empty " + (chat?.roomId ? "empty--room" : "empty--direct"));
    const hero = el("div","workroom-cover");
    const intro = el("div","workroom-intro");
    intro.append(el("h2","empty-title",chat?.roomId ? "What should this room work on?" : chatAgent ? "What should "+chatAgent.name+" do?" : "What are we working on?"),
      el("p","empty-description",chat?.roomId ? "Give your agents a goal, or mention a member to bring them in."
        : chatAgent ? (chatAgent.primary ? "I keep track of your other agents, check in with you every day and can hand work to them." : chatAgent.instructions ? chatAgent.instructions.slice(0,160)+(chatAgent.instructions.length>160?"…":"") : chatAgent.role || "Your personal agent.") + " Settings are under ⋯."
        : hosted ? "Messages in this chat go to "+providerNames[settings.provider]+"." : "Work with your local agent."));
    hero.append(intro);
    const art = agentArtwork(chatAgent ? [chatAgent] : []);
    hero.append(art);
    if (chat?.roomId) app.roomLibrary("snapshot", { roomId: chat.roomId }).then(view => {
      if (!art.isConnected) return;
      const room = view.rooms.find(r => r.id === chat.roomId);
      const members = (room?.memberAgentIds || []).map(mid => view.agents.find(a => a.id === mid)).filter(Boolean);
      art.replaceWith(agentArtwork(members));
    }).catch(() => {});
    const starters = el("div","visual-starters");
    const suggestions = starterChoices({chat, attached:sources.has(id), hosted});
    for (const {icon:symbol,label,prompt,source} of suggestions) {
      const choice = button("", "visual-starter", () => {
        const next = box.value.trim() ? box.value.trimEnd()+"\n"+prompt : prompt;
        if (next.length > box.maxLength) { notify("Shorten the draft to add this starter."); box.focus(); return; }
        if (source) {
          mountGlobalSearch(app,{attachOnly:true,onSelect:context=>{
            sources.set(id,context);
            drafts.set(id,next);
            void navigate("chat");
          }});
          return;
        }
        box.value = next;
        box.dispatchEvent(new Event("input",{bubbles:true})); box.focus();
      });
      choice.append(controlIcon(symbol),el("span","",label),controlIcon("arrow"));
      starters.append(choice);
    }
    empty.append(hero,starters);
    const shortcuts=el("div","chat-shortcuts conversation-actions");
    if(!chat?.roomId){

      const github=el("div","github-welcome");
      shortcuts.append(github);
      mountGithubFlow(github,app,{conversationId:id,showExample:true,onSelected:result=>{
        if (!root.isConnected || id !== activeId || page !== "chat") return;
        if(result?.conversationId) activeId=result.conversationId;
        navigate("chat");
      }}).then(flow=>{ if (!flow) github.hidden=true; }).catch(e=>notify(e.message));
      const other=el("details","workspace-fold");
      other.append(el("summary","","Other connections and personalization"));
      const welcome=el("div","welcome-card"); other.append(welcome);
      mountWelcome(welcome,app).catch(e=>notify(e.message));
      if (!settings.setupComplete || settings.provider === "starter") shortcuts.append(button("Set up a local model","btn conversation-action conversation-action--primary",()=>navigate("setup")));
      shortcuts.append(other);
    }
    const brief=button("Read latest brief","btn conversation-action",()=>openAgentBrief());brief.hidden=true;
    shortcuts.append(brief);empty.append(shortcuts);
    app.knowledge("latestAgentBrief").then(note=>{if(note&&empty.isConnected)brief.hidden=false;}).catch(()=>{});
    inner.append(empty);
  } else {
    const thread = el("div", "thread");
    thread.setAttribute("role", "log");
    thread.setAttribute("aria-label","Conversation timeline");
    thread.tabIndex = 0;
    const activityPanel = el("section", "activity-trail");
    activityPanel.setAttribute("aria-label", "Live agent activity");
    const formatActivityTime = (value) => value ? new Date(value).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" }) : "";
    const activityTarget = (event) => {
      const target = event?.source || event?.target || {};
      if (typeof target.url === "string") return target.url;
      if (typeof target.webURL === "string") return target.webURL;
      if (typeof target.query === "string") return "Search: " + target.query;
      if (typeof event?.webURL === "string") return event.webURL;
      if (typeof event?.query === "string") return "Search: " + event.query;
      return "";
    };
    const drawActivity = (trail = [], heartbeats = []) => {
      const historyOpen = activityPanel.querySelector(".activity-trail-history")?.open || false;
      heartbeats = heartbeats.filter(heartbeat => heartbeat.conversationId === id || (chat?.agentId && heartbeat.agentId === chat.agentId));
      activityPanel.replaceChildren();
      const events = Array.isArray(trail) ? trail.slice(-24) : [];
      const active = events.filter(event => !["completed", "failed", "unknown", "interrupted"].includes(event.status));
      const completed = events.filter(event => ["completed", "failed", "unknown", "interrupted"].includes(event.status));
      if (!events.length && !heartbeats.length) { activityPanel.hidden = true; return; }
      activityPanel.hidden = false;
      const heading = el("div", "activity-trail-heading");
      heading.append(el("strong", "", "Live activity"), el("span", "muted", active.length ? active.length + " active" : "Recent work"));
      activityPanel.append(heading);
      const renderEvent = (event) => {
        const row = el("div", "activity-trail-event");
        row.append(el("span", "activity-trail-status activity-trail-status--" + String(event.status || "running").replace(/[^a-z-]/gi, ""), String(event.status || "running").replace(/[-_]/g, " ")),
          el("strong", "", event.name || "Agent activity"));
        if (event.agentName) row.append(el("span", "muted", event.agentName));
        const target = activityTarget(event);
        if (target) row.append(el("span", "muted", target));
        const times = [formatActivityTime(event.startedAt), formatActivityTime(event.completedAt)].filter(Boolean).join(" → ");
        if (times || Number.isFinite(event.elapsedMs)) row.append(el("small", "muted", times + (Number.isFinite(event.elapsedMs) ? " · " + event.elapsedMs + " ms" : "")));
        return row;
      };
      for (const event of active) activityPanel.append(renderEvent(event));
      if (completed.length) {
        const details = el("details", "activity-trail-history");
        details.open = historyOpen;
        details.append(el("summary", "", "Past activity · " + completed.length));
        for (const event of completed.slice().reverse()) details.append(renderEvent(event));
        activityPanel.append(details);
      }
      for (const heartbeat of heartbeats) {
        const row = el("div", "activity-heartbeat");
        row.append(el("strong", "", (heartbeat.name || heartbeat.agentId || "Agent") + " scan heartbeat"), el("span", "muted", String(heartbeat.status || "idle").replace(/[-_]/g, " ") +
          " · last tick " + formatActivityTime(heartbeat.lastTickAt) + " · next " + formatActivityTime(heartbeat.nextAt)));
        activityPanel.append(row);
      }
    };
    drawActivity(chat?.activityTrail);
    if (typeof api.scans === "function") void api.scans("list").then(snapshot => drawActivity(chat?.activityTrail, snapshot?.heartbeats || [])).catch(() => {});
    const scanSources = (text) => String(text || "").split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => {
      if (/^https?:\/\//i.test(line)) {
        const url = new URL(line);
        if (url.protocol !== "https:") throw new Error("Scan URLs must use HTTPS.");
        return { kind: "url", url: url.href };
      }
      return { kind: "search", query: line };
    });
    const appendScanOffer = (article, offer) => {
      const card = el("div", "schedule-offer scan-offer");
      card.setAttribute("role", "group");
      card.setAttribute("aria-label", "Source scan offer");
      if (offer.scanId) {
        card.append(el("strong", "", "Scan already saved"), el("p", "muted", "This monitoring request is already scheduled. You can run it again or manage it in Settings → Schedules."),
          button("History and controls","btn ghost small",()=>showRunDetails(api,"Source scan",offer.scanId)),
          button("Open settings", "btn ghost small", () => navigate("settings")));
        article.append(card);
        return;
      }
      card.append(el("strong", "", "Set up a source scan"), el("p", "muted", "Choose the HTTPS pages or search queries to check and how often. Desktop runs it while the app is open and awake."));
      const sourcesInput = el("textarea");
      sourcesInput.rows = 3;
      sourcesInput.placeholder = "https://example.com/news\nsearch query for updates";
      sourcesInput.setAttribute("aria-label", "Scan sources and queries");
      sourcesInput.value = (offer.sources || []).map(source => source.kind === "url" ? source.url : source.query).filter(Boolean).join("\n");
      const interval = el("input");
      interval.type = "number";
      interval.min = "15";
      interval.max = "1440";
      interval.step = "15";
      interval.value = String(Math.min(1440, Math.max(15, Number(offer.intervalMinutes) || 60)));
      interval.setAttribute("aria-label", "Scan interval in minutes");
      const fields = el("div", "scan-offer-fields");
      fields.append(el("label", "", "Sources or search queries"), sourcesInput, el("label", "", "Check every (minutes)"), interval);
      const status = el("p", "status");
      const save = button("Save & start", "btn primary small", async () => {
        save.disabled = true;
        try {
          const minutes = Number(interval.value);
          if (!Number.isInteger(minutes) || minutes < 15 || minutes > 1440) throw new Error("Choose an interval from 15 to 1440 minutes.");
          const sources = scanSources(sourcesInput.value);
          if (!sources.length) throw new Error("Add at least one HTTPS URL or search query.");
          if (sources.length > 8) throw new Error("Choose no more than 8 sources or queries.");
          const scan = await api.scans("create", { conversationId: activeId, prompt: offer.prompt, intervalMinutes: minutes, sources, draftId: offer.draftId });
          await api.scans("runNow", { id: scan.id, requestId:"first-"+offer.draftId, expectedRevision:1 });
          await navigate("chat");
        } catch (error) {
          status.textContent = error?.message || String(error);
          save.disabled = false;
        }
      });
      card.append(fields, status, save);
      article.append(card);
    };
    const appendScanResult = (article, message) => {
      const receipt = message.scanReceipt;
      if (!receipt) return;
      article.querySelectorAll(".scan-progress-card, .scan-result").forEach(node => node.remove());
      const card = el("div", "scan-result");
      card.setAttribute("role", "group");
      card.setAttribute("aria-label", "Source scan result");
      const status = String(receipt.status || "completed");
      const total = receipt.coverage?.total ?? (receipt.sources || []).length;
      const checked = (receipt.sources || []).filter(source => source.status === "checked").length;
      const incomplete = ["partial", "failed", "cancelled", "interrupted", "checking", "expired"].includes(status);
      const summary = incomplete ? "Comparison incomplete · checked " + checked + " of " + total + " selected source" + (total === 1 ? "" : "s") :
        status === "baseline" ? "Baseline recorded for " + checked + " selected source" + (checked === 1 ? "" : "s") :
        "Checked " + checked + " selected source" + (checked === 1 ? "" : "s");
      card.append(el("strong", "", "Source scan · " + status.replace(/[-_]/g, " ")), el("p", "muted", summary + (receipt.nextAt ? " · next " + new Date(receipt.nextAt).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" }) : "")));
      if (receipt.endReason) card.append(el("p","muted",receipt.endReason==="time-limit" ? "This watch reached its time limit." : "This watch ended after the first verified change."));
      for (const source of receipt.sources || []) {
        const row = el("div", "scan-result-source");
        row.append(el("strong", "", source.kind === "url" ? source.url : "Search: " + source.query), el("span", "muted", " · " + String(source.status || "checked").replace(/[-_]/g, " ")));
        for (const result of source.results || []) row.append(el("p", "muted", (result.title || result.url || "Result") + (result.url ? " · " + result.url : "") + (result.snippet ? " — " + result.snippet : "")));
        if (source.error) row.append(el("p", "muted", "Error: " + source.error));
        card.append(row);
      }
      if (receipt.changes?.length) {
        card.append(el("strong", "", "Changes"));
        for (const change of receipt.changes) card.append(el("p", "muted", (change.kind || "changed") + " · " + (change.title || change.url || "source")));
      } else if (incomplete) card.append(el("p", "muted", "No complete comparison is claimed for this run."));
      else if (status === "baseline") card.append(el("p", "muted", "This first successful check is the comparison baseline."));
      else card.append(el("p", "muted", "No changes were reported by the selected sources."));
      const actions = el("div", "owner-memory-actions");
      mountScanDraft(card,receipt,{notify});
      actions.append(button("History and controls","btn ghost small",()=>showRunDetails(api,"Source scan",receipt.scanId)));
      card.append(actions);
      article.append(card);
    };
    const appendScanProgress = (article, message) => {
      const receipt = message.scanReceipt;
      if (!receipt) return;
      article.querySelectorAll(".scan-progress-card, .scan-result").forEach(node => node.remove());
      const card = el("div", "scan-progress-card");
      card.setAttribute("role", "status");
      card.append(el("strong", "", "Source scan · checking"), el("p", "muted", "Started " + (receipt.startedAt ? new Date(receipt.startedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" }) : "now") + " · source progress updates as each selected source is read."));
      for (const source of receipt.sources || []) {
        const row = el("p", "muted");
        row.append(el("strong", "", source.kind === "url" ? source.url : "Search: " + source.query), document.createTextNode(" · " + String(source.status || "checking").replace(/[-_]/g, " ")));
        card.append(row);
      }
      card.append(button("Check live status","btn ghost small",()=>showRunDetails(api,"Source scan",receipt.scanId)));
      article.append(card);
    };
    thread.addEventListener("keydown", event => {
      if (event.target !== thread || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      const distance = Math.max(1, thread.clientHeight - 32);
      const positions = { Home:0, End:thread.scrollHeight, PageUp:thread.scrollTop-distance, PageDown:thread.scrollTop+distance };
      if (!Object.hasOwn(positions,event.key)) return;
      event.preventDefault();
      thread.scrollTop = positions[event.key];
    });
    const turn = (role, text, message) => {
      const article = el("article", "turn " + role);
      if (message?.created) article.dataset.created = message.created;
      if (message?.kind==="project-note-task") {projectNoteCard(article,message.projectTask,app);thread.append(article);return;}
      if (message?.kind==="room-code-edit") {codeEditCard(article,message.codeEdit,app);thread.append(article);return;}
      if (message?.kind === "delegated-step") {
        appendDelegatedStep(article, app, id, message);
        thread.append(article);
        return;
      }
      if (message?.kind === "room-plan") {
        appendRoomPlan(article, app, id, message);
        thread.append(article);
        return;
      }
      if (message?.agentId) article.classList.add("room-agent-turn");
      const identity = role === "user" ? "You" : (message?.agentName || "Agoragentic");
      const label = el("strong", "turn-label");
      if (message?.agentId) label.append(agentAvatar(message), document.createTextNode(identity));
      else label.textContent = identity;
      article.append(label);
      // A room goal run as a team (Linger's team.md): the lead's plan as a card, and each part with its assignment.
      if (message?.kind === "room-team-plan" && message.team) { appendTeamPlan(article, message.team); thread.append(article); return; }
      if (message?.kind === "room-goal-step" && message.assignment) article.append(el("p", "goal-step-task", "Assignment · " + message.assignment));
      if (message?.kind === "room-goal-check") article.append(el("p", "goal-step-task", "Checked the team's work"));
      if (message?.kind === "room-goal-verdict") article.append(el("p", "goal-step-task", "Picked the best candidate"));
      // Diagrams are drawn where their ```mermaid block was; the first text part goes through the usual answer view.
      const parts = role === "assistant" && text.includes("```mermaid") ? mermaidParts(text) : null;
      if (parts) text = parts[0]?.text || "";
      const responseBody = el("div", "response-body");
      article.append(responseBody);
      appendIntelligentAnswer(responseBody, text, {
        role,
        generatedSurface: message?.generatedSurface,
        viewKey: message?.created ? JSON.stringify([id, message.created, message.agentId || role]) : undefined,
      });
      for (const part of parts ? parts.slice(parts[0]?.text ? 1 : 0) : []) {
        if (part.diagram) appendDiagram(responseBody, app, part.diagram, messagePreviewUrls);
        else for (const chunk of part.text.split(/\n{2,}/)) responseBody.append(el("p", "intelligent-answer-copy", chunk));
      }
      if (message?.meetingId) { const open = button("Open meeting", "btn ghost small", () => app.openMeeting(message.meetingId)); article.append(open); }
      if (message?.kind === "profile-setup") appendProfileSetupCard(article, app, message);
      if (message?.kind === "profile-ready" && !message.failed) article.append(button("Open Your profile", "btn ghost small", () => app.openProfile()));
      if (message?.attachments?.length) appendAttachmentMaterials(article,message.attachments,{app,conversationId:id,liveUrls:messagePreviewUrls});
      if (message?.mentionLabels?.length) {
        const scope=el("div","room-message-refs");
        for (const item of message.mentionLabels) {
          scope.append(el("span","",(item.type==="skill"?"Skill · ":"To ")+item.label));
        }
        article.append(scope);
      }
      appendGithubSources(article, message?.githubSources, app, id);
      appendWorkSources(article, message?.workSources, app, id);
      const toolReceipts = [...(message?.toolReceipts || []), ...(message?.memberToolReceipts || []).map(r => ({...r,roomMemberReceipt:true}))];
      if(toolReceipts.length){
        const failed = toolReceipts.filter(r => r.status === "failed" || r.status === "unknown");
        if (failed.length) {
          const notice = el("aside", "response-notice");
          notice.setAttribute("role", "status");
          notice.append(el("strong", "", "Some work needs attention"));
          for (const r of failed) notice.append(el("p", "", r.name + " · " + (r.reason || (r.status === "unknown" ? "The result could not be confirmed. Check the source before trying again." : "The tool failed. This is not evidence that no results exist."))));
          article.insertBefore(notice, responseBody);
        }
        const receipts=el("details","tool-receipts");
        receipts.append(el("summary","", "Activity · " + toolReceipts.length + " tool call" + (toolReceipts.length===1?"":"s") + (failed.length ? " · " + failed.length + " need attention" : "")));
        for(const r of toolReceipts){
          receipts.append(el("p","muted",(r.agentName?r.agentName+" · ":"")+r.name+" · "+(r.reconciled?"verified "+r.reconciled:(r.status||"completed"))+(Number.isFinite(r.elapsedMs)?" · "+r.elapsedMs+" ms":"")));
          if (r.reason) receipts.append(el("p", "receipt-reason", r.reason));
          if(!r.roomMemberReceipt&&r.identity&&r.callId&&!r.reconciled&&["unknown","completed","failed"].includes(r.status)){
            for(const [outcome,label] of [["completed","I verified it completed"],["not-applied","I verified it did not happen"]]){
              const button=el("button","btn ghost small",label);
              button.onclick=async()=>{
                if(!confirm("Have you checked the affected source for "+r.name+"? This clears its hold without retrying the operation."))return;
                button.disabled=true;
                try{await api.chat("acknowledgePrimeOutcome",{id,identity:r.identity,callId:r.callId,outcome});await navigate("chat");}
                catch(error){button.disabled=false;notify(error.message||String(error));}
              };
              receipts.append(button);
            }
          }
        }
        article.append(receipts);
      }
      if (message?.goalId) appendGoalCard(article, message.goalId, app);
      if(message?.skillRunId && message.role==="assistant" && message.kind==="room-goal-result")appendSkillEvidence(article,app,id,message.skillRunId);
      if(message?.kind==="room-skill-learning")appendLearningReceipt(article,app,id,message);
      if (message?.followUpDraft) {
        if (message.draftId) article.dataset.followUpId = message.draftId;
        appendFollowUp(article,message,app,id);
      }
      if (message?.kind === "proactive" && message.proactive) appendProactiveFeedback(article, message.proactive);
      if (message && typeof message.content === "string" && message.content.trim()) appendTurnActions(article, role, message);
      thread.append(article);
    };
    // Proactive update: where it came from, and buttons that teach how to handle this kind next time.
    function appendProactiveFeedback(article, info) {
      const meta = el("div", "proactive-meta", [info.source, info.kind, info.reason === "quiet hours" ? "held until morning" : info.reason === "daily limit" ? "held for the daily limit" : info.reason === "follow up" ? "follow-up" : ""].filter(Boolean).join(" · "));
      if(info.kind==="briefing"){
        article.append(button("Review today’s work","btn ghost small",()=>openBrief(app)));
        return;
      }
      const bar = el("div", "proactive-feedback");
      bar.setAttribute("role", "group");
      bar.setAttribute("aria-label", "How to handle " + info.kind + " next time");
      const done = el("span", "proactive-learned");
      done.setAttribute("role", "status");
      for (const [decision, label] of [["tell", "Tell me right away"], ["later", "Later is fine"], ["silent", "Don't tell me about this kind"]]) {
        const b = button(label, "proactive-choice", async () => {
          try {
            await api.proactive("feedback", { kind: info.kind, decision });
            for (const x of bar.querySelectorAll("button")) x.setAttribute("aria-pressed", String(x === b));
            done.textContent = "Learned: " + info.kind + " → " + label.toLowerCase();
          } catch (e) { notify(e.message); }
        });
        b.type = "button";
        b.setAttribute("aria-pressed", "false");
        bar.append(b);
      }
      bar.append(done);
      article.insertBefore(meta, article.children[1] || null);
      article.append(bar);
    }
    // Hover/focus toolbar on each message: copy, reuse a prompt, and when it was sent.
    function appendTurnActions(article, role, message) {
      const bar = el("div", "turn-actions");
      bar.setAttribute("role", "toolbar");
      bar.setAttribute("aria-label", "Message actions");
      const copy = button("Copy", "turn-action", async () => {
        try {
          await navigator.clipboard.writeText(message.content);
          copy.textContent = "Copied";
          setTimeout(() => { if (copy.isConnected) copy.textContent = "Copy"; }, 1400);
        } catch { notify("Copy failed. Select the text and press Ctrl C."); }
      });
      copy.type = "button";
      copy.setAttribute("aria-label", "Copy message");
      bar.append(copy);
      if (role === "assistant" && message.content && !message.kind && !message.working && !chat?.restoredFrom) {
        bar.append(button("Save note","turn-action",()=>{
          const modal=showDialog("Save a local note or report");
          const label=el("label","field","Title"), title=el("input");
          title.maxLength=100;title.value=(chat?.title||"Agent reply").slice(0,100);label.append(title);
          const body=el("textarea");body.value=message.content;body.rows=10;body.setAttribute("aria-label","Note text");
          const save=button("Save to Knowledge","btn primary",async()=>{
            save.disabled=true;
            try {
              await api.knowledge("remember",{title:title.value,body:body.value,source:"Agent response · "+(message.created||"this chat"),type:"note"});
              modal.close();notify("Saved in Knowledge.");
            } catch (e) {notify(e.message);save.disabled=false;}
          });
          const actions=el("div","chat-work-actions");
          const error=el("p","status");error.setAttribute("role","status");
          const reports=el("div","chat-work-actions");
          async function loadReports(){
            const {reports:files}=await api.chat("listReports",{id});
            reports.replaceChildren();
            for(const f of files.filter(r=>r.created===message.created)){
              reports.append(button("Show "+f.fileName+" in folder","btn ghost small",async()=>{
                try {await api.chat("revealReport",{id,reportId:f.reportId});}
                catch(e){error.textContent=e.message;}
              }));
            }
          }
          const exportFile=button("Save Markdown…","btn ghost",async()=>{
            exportFile.disabled=body.disabled=title.disabled=save.disabled=true;
            try {
              const result=await api.chat("saveReport",{id,created:message.created,title:title.value,body:body.value});
              if(result.saved){error.textContent="Saved "+result.fileName;await loadReports();}
            } catch(e){error.textContent=e.message;}
            finally {exportFile.disabled=body.disabled=title.disabled=save.disabled=false;}
          });
          actions.append(save,exportFile,button("Close","btn ghost",()=>modal.close()));
          modal.append(label,el("p","muted","Review the text below. Knowledge stores up to 4,000 characters. Markdown saves the text to a new file, including links in the answer."),body,actions,error,reports);
          void loadReports().catch(e=>{error.textContent=e.message;});
        }));
      }
      if (role === "user") {
        const reuse = button("Edit as new", "turn-action", () => {
          if (box.disabled) return;
          box.value = message.content;
          drafts.set(id, box.value);
          box.dispatchEvent(new Event("input", { bubbles: true }));
          box.focus();
          box.setSelectionRange(box.value.length, box.value.length);
        });
        reuse.type = "button";
        reuse.title = "Put this message back in the composer to edit and send again";
        bar.append(reuse);
      }
      if (Number.isInteger(message._index)) {
        const reactions = el("div", "turn-reactions");
        let current = Array.isArray(message.reactions) ? [...message.reactions] : [];
        const react = async (emoji) => {
          try {
            const result = await api.chat("react", { id, index: message._index, fingerprint: messageFingerprint(message), emoji });
            const added = (result.reactions || []).includes(emoji) && !current.includes(emoji);
            current = result.reactions;
            if (added && role === "assistant") reactionCheer(article, emoji);
            drawReactions();
          } catch (e) { notify(e.message); }
        };
        const drawReactions = () => {
          reactions.replaceChildren(...current.map((emoji) => {
            const chip = button(emoji, "turn-reaction", () => react(emoji));
            chip.type = "button";
            chip.setAttribute("aria-pressed", "true");
            chip.setAttribute("aria-label", "Remove reaction " + emoji);
            return chip;
          }));
          reactions.hidden = !current.length;
        };
        drawReactions();
        article.insertBefore(reactions, null);
        const pick = button("React", "turn-action", () => {
          const open = picker.hidden;
          picker.hidden = !open;
          pick.setAttribute("aria-expanded", String(open));
          if (open) picker.querySelector("button")?.focus();
        });
        pick.type = "button";
        pick.setAttribute("aria-expanded", "false");
        pick.setAttribute("aria-label", "Add a reaction");
        const picker = el("div", "turn-reaction-picker");
        picker.hidden = true;
        picker.setAttribute("role", "group");
        picker.setAttribute("aria-label", "Reactions");
        for (const emoji of REACTIONS) {
          const b = button(emoji, "turn-reaction-option", async () => {
            picker.hidden = true;
            pick.setAttribute("aria-expanded", "false");
            await react(emoji);
          });
          b.type = "button";
          b.setAttribute("aria-label", "React with " + emoji);
          picker.append(b);
        }
        picker.addEventListener("keydown", (e) => { if (e.key === "Escape") { picker.hidden = true; pick.focus(); } });
        const forward = button("Forward", "turn-action", () => openForward(message));
        forward.type = "button";
        forward.title = "Send this message to another conversation as a draft";
        bar.append(pick, picker, forward);
      }
      if (message.created) {
        const when = new Date(message.created);
        if (!Number.isNaN(when.getTime())) {
          const time = el("time", "turn-time", when.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }));
          time.dateTime = when.toISOString();
          time.title = when.toLocaleString();
          bar.append(time);
        }
      }
      article.append(bar);
    }
    // Forward: pick another conversation; the message lands there as an editable draft, quoted with its source.
    async function openForward(message) {
      const modal = showDialog("Forward message");
      modal.classList.add("forward-dialog");
      const filter = el("input");
      filter.type = "search";
      filter.placeholder = "Find a conversation";
      filter.setAttribute("aria-label", "Find a conversation");
      const list = el("div", "forward-list");
      list.setAttribute("role", "listbox");
      list.setAttribute("aria-label", "Conversations");
      modal.append(filter, list, button("Cancel", "btn", () => modal.close()));
      let rows = [];
      try { rows = (await api.chat("list")).filter((c) => c.id !== id); } catch (e) { notify(e.message); }
      const from = chat?.title || "a conversation";
      const who = message.role === "user" ? "You" : message.agentName || "Agoragentic";
      const quoted = "Forwarded from " + from + " · " + who + ":\n" + message.content.split("\n").map((l) => "> " + l).join("\n") + "\n\n";
      const draw = () => {
        const q = filter.value.trim().toLowerCase();
        const shown = rows.filter((c) => !q || String(c.title || "").toLowerCase().includes(q));
        list.replaceChildren(...shown.map((c) => {
          const b = button(c.title || "Untitled conversation", "forward-row", () => {
            const target = c.id;
            drafts.set(target, (quoted + (drafts.get(target) || "")).slice(0, 6000));
            modal.close();
            app.openChat(target);
            notify("Forwarded as a draft. Edit it, then send.");
          });
          b.type = "button";
          b.setAttribute("role", "option");
          return b;
        }));
        if (!shown.length) list.append(el("p", "muted", rows.length ? "No conversations match." : "There are no other conversations yet."));
      };
      filter.oninput = draw;
      draw();
      filter.focus();
    }
    function agentAvatar(message) {
      return renderAgentAvatar({working:!!message.working,talking:!!message.talking,name:message.agentName,portrait:message.agentPortrait,avatarSerial:message.agentAvatarSerial,avatarSeed:message.agentAvatarSeed??personalSeeds.get(message.agentId)});
    }
    // Date separators between days, like "Today", "Yesterday" or "Friday, November 27".
    let lastDay = "";
    const renderedMessages = [];
    function appendMessage(m, index) {
      const day = dayKey(m.created);
      if (day && day !== lastDay) {
        const sep = el("div", "thread-day");
        sep.setAttribute("role", "separator");
        const label = el("span", "", dayLabel(m.created));
        sep.append(label);
        thread.append(sep);
        lastDay = day;
      }
      if (m.scanReceipt?.scanId && ["scan-progress", "scan-result"].includes(m.kind)) {
        [...thread.querySelectorAll("[data-scan-id]")].filter(node => node.dataset.scanId === m.scanReceipt.scanId && node.dataset.scanRunId === (m.scanReceipt.runId || "")).forEach(node => node.remove());
      }
      const viewMessage = Number.isInteger(index) ? { ...m, _index: index } : m;
      turn(
        m.role,
        m.content +
          (m.source
            ? "\n\nSource · " + m.source.title + " · " + m.source.source
            : ""),
        viewMessage,
      );
      const rendered = thread.lastElementChild;
      if (rendered && m.kind === "gateway-reply") {
        const labels = { prepared:"Prepared · delivery not yet confirmed", confirmed:"Delivered to " + (m.gatewaySource?.platform || "channel"), unknown:"Delivery unconfirmed · review gateway receipt", skipped:"Uncertain delivery acknowledged · not resent" };
        const delivery = el("div", "model-routing-receipt", labels[m.gatewayDelivery] || "Delivery not confirmed");
        delivery.setAttribute("aria-label", "Gateway delivery status");
        rendered.append(delivery);
      }
      renderedMessages.push({ node: rendered, message: viewMessage, key: timelineKey(m), created: m.created });
      if (rendered && m.scanReceipt?.scanId) {
        rendered.dataset.scanId = m.scanReceipt.scanId;
        rendered.dataset.scanRunId = m.scanReceipt.runId || "";
      }
      if(m.runtime)thread.lastElementChild.dataset.runtime = m.runtime;
      if (m.resourceFallback) {
        const note = el("div", "resource-fallback-receipt");
        note.append(el("strong", "", "Answered with " + (m.resourceFallback.modelLabel || m.model || "a smaller local model")), el("span", "", m.resourceFallback.reason));
        thread.lastElementChild.append(note);
      }
      if (m.role === "assistant" && m.modelRouting?.automatic) {
        const receipt = el("div", "model-routing-receipt");
        receipt.setAttribute("aria-label", "Model handoff");
        receipt.append(el("strong", "", "Stronger local model · " + (m.modelRouting.toLabel || m.model || m.modelRouting.to?.model)),
          el("span", "", m.modelRouting.reason));
        thread.lastElementChild.append(receipt);
      }
      // Which model lane answered, and a way to ask the other one.
      if(m.lane && m.role==="assistant"){
        const chip=el("div","lane-chip");
        chip.append(el("span","lane-chip-label",(m.lane==="quick"?"Quick":"Deep")+(m.laneMs&&m.lane==="quick"?" · "+(m.laneMs/1000).toFixed(1)+" s":"")+(m.laneReason?" · "+m.laneReason:"")));
        const prev=chat?.messages?.[index-1];
        const isLast=Number.isInteger(index) && index===chat.messages.length-1;
        if(isLast && prev?.role==="user" && !pending){
          const other=m.lane==="quick"?"work":"quick";
          chip.append(button(other==="work"?"Go deeper":"Quick answer","btn ghost small",async()=>{
            try{ sending.set(activeId,prev.content); await navigate("chat"); await api.chat("send",{id:activeId,text:prev.content,lane:other,replaceLast:true}); }
            catch(e){notify(e.message);} finally{ sending.delete(activeId); await navigate("chat"); }
          }));
        }
        thread.lastElementChild.append(chip);
      }
      // A schedule offer (Nod): schedule this, or run it now.
      if(m.scheduleOffer && m.role==="assistant" && typeof api.schedules==="function"){
        const o=m.scheduleOffer, card=el("div","schedule-offer");
        card.setAttribute("role","group");card.setAttribute("aria-label","Schedule offer");
        if(!o.explicit)card.append(el("span","muted","Want me to do this "+o.label+"?"));
        if(o.cost?.perMonth)card.append(el("span","muted","About $"+o.cost.perMonth.toFixed(2)+" a month ("+o.cost.runsPerMonth+" runs)"));
        else card.append(el("span","muted",o.perMonth+" runs a month · no extra cost on this model"));
        const yes=button("Schedule it","btn primary small",async()=>{yes.disabled=true;try{const s=await api.schedules("create",{conversationId:activeId,prompt:o.prompt,kind:o.kind,hour:o.hour,minute:o.minute,weekdays:o.weekdays,intervalMinutes:o.intervalMinutes});card.replaceChildren(el("span","","Scheduled "+s.label+". Manage it in Settings → Schedules."));}catch(e){yes.disabled=false;notify(e.message);}});
        card.append(yes);
        if(o.explicit)card.append(button("Run now","btn ghost small",async()=>{try{sending.set(activeId,o.prompt);await navigate("chat");await api.chat("send",{id:activeId,text:o.prompt});}catch(e){notify(e.message);}finally{sending.delete(activeId);await navigate("chat");}}));
        thread.lastElementChild.append(card);
      }
      if (m.scanOffer && m.role === "assistant" && typeof api.scans === "function") appendScanOffer(thread.lastElementChild, m.scanOffer);
      if (m.kind === "scan-progress") appendScanProgress(thread.lastElementChild, m);
      if (m.kind === "scan-result") appendScanResult(thread.lastElementChild, m);
      if(m.kind==="scheduled")thread.lastElementChild?.classList.add("is-scheduled");
      // Save the steps of finished work as a guide (Nod's learned procedures).
      if(m.role==="assistant" && !m.kind && Number.isInteger(index) && index===chat.messages.length-1 && !pending && typeof api.guides==="function" && (m.toolReceipts?.length || m.tools?.length || String(m.content||"").length>500 || m.guideUsed)){
        const row=el("div","guide-chip");
        if(m.guideUsed)row.append(el("span","muted","Used your guide “"+m.guideUsed.name+"” · v"+m.guideUsed.version));
        const save=button(m.guideUsed?"Update guide":"Save as guide","btn ghost small",async()=>{
          save.disabled=true;save.setAttribute("aria-busy","true");
          try{const g=await api.guides("learn",{conversationId:activeId,index,name:m.guideUsed?.name||""});notify("Saved guide “"+g.name+"” (v"+g.version+"). Find it in Wiki → Guides.");}
          catch(e){notify(e.message);} finally{save.disabled=false;save.removeAttribute("aria-busy");}
        });
        row.append(save);thread.lastElementChild.append(row);
      }
      // A research step's web sources, numbered as the agent cites them.
      if(m.webSources?.length){
        const list=el("ol","web-sources");list.setAttribute("aria-label","Sources");
        for(const src of m.webSources){let host="";try{host=new URL(src.url).host.replace(/^www\./,"");}catch{}const li=el("li");li.append(el("span","",src.title||host),el("small","muted"," · "+host));li.title=src.url;list.append(li);}
        thread.lastElementChild.append(el("p","goal-step-task","Sources"),list);
      }
      if(m.tool || m.kind==="agent-brief"){
        const meta=el("small","muted",(m.tool || "Agent update")+" · "+(m.sources?.slice(0,4).join(", ") || "Local workspace"));
        thread.lastElementChild.append(meta);
      }
    }
    const seenBefore=seenCounts.get(id);
    if(chat?.messageOffset>0){
      const earlier=button("Load earlier messages","btn history-earlier",async()=>{
        const height=thread.scrollHeight,top=thread.scrollTop;
        historyWindows.set(id,(historyWindows.get(id)||100)+100);
        await navigate("chat", undefined, { historyScroll: { conversationId: id, top, height } });
      });
      thread.append(earlier);
    }
    for (const [i, m] of (chat?.messages || []).entries()) { const index=i+(chat?.messageOffset||0);appendMessage(m, index); if (seenBefore !== undefined && index >= seenBefore) markEntering(lastTurn(thread), m.role); }
    if(chat?.actionReceipts)appendDetachedReceipts(thread,chat);
    if (chat) {
      refreshRepoThread = async () => {
        const updated = await api.chat("get",{id,tail:historyWindows.get(id)||100});
        if(!thread.isConnected || page !== "chat" || activeId !== id) return;
        // A serial follow-up started or ended outside the original send promise.
        // Rebind the composer to this task and preserve any unsent text.
        if (!sending.has(id) && (updated.activeTask?.id !== chat.activeTask?.id || (!!pending && !updated.activeTask))) {
          return navigate("chat");
        }
        const scanSnapshot = typeof api.scans === "function" ? await api.scans("list").catch(() => null) : null;
        if(!thread.isConnected || page !== "chat" || activeId !== id) return;
        chat.activityTrail = updated.activityTrail;
        drawActivity(chat.activityTrail, scanSnapshot?.heartbeats || []);
        const routing = updated.inFlight?.modelRouting;
        const workingLine = thread.querySelector(".working-line");
        if (workingLine && routing?.automatic) {
          let note = workingLine.querySelector(".model-routing-progress");
          if (!note) { note = el("span", "model-routing-progress"); workingLine.append(note); }
          note.textContent = "Using " + (routing.toLabel || routing.to?.model) + " · " + routing.reason;
        }
        const wasAtEnd = thread.scrollHeight-thread.scrollTop-thread.clientHeight < 32;
        const delta = timelineDelta(renderedMessages.map(item => item.key), updated.messages.map(timelineKey));
        for (const removed of renderedMessages.splice(0, delta.trim)) removed.node.remove();
        // Reuse retained cards so inline edits and open details survive a scan.
        // Reaction handlers share these objects and need their current indices.
        renderedMessages.forEach((item, index) => { item.message._index = index+(updated.messageOffset||0); });
        if (delta.trim) {
          thread.querySelectorAll(".thread-day").forEach(node => node.remove());
          lastDay = "";
          for (const item of renderedMessages) {
            const day = dayKey(item.created);
            if (day && day !== lastDay && item.node.isConnected) {
              const separator = el("div", "thread-day"); separator.setAttribute("role", "separator");
              separator.append(el("span", "", dayLabel(item.created))); thread.insertBefore(separator, item.node); lastDay = day;
            }
          }
        }
        chat.messages = updated.messages;
        for(const [i,m] of updated.messages.slice(delta.appendFrom).entries()) appendMessage(m, (updated.messageOffset||0)+delta.appendFrom+i);
        for (const message of updated.messages) {
          if (!message.scanReceipt?.scanId) continue;
          const article = [...thread.querySelectorAll("[data-scan-id]")].find(node => node.dataset.scanId === message.scanReceipt.scanId && node.dataset.scanRunId === (message.scanReceipt.runId || ""));
          if (!article) continue;
          const copy = article.querySelector(".intelligent-answer-copy");
          if (copy && typeof message.content === "string") copy.textContent = message.content;
          if (message.kind === "scan-progress") appendScanProgress(article, message);
          if (message.kind === "scan-result" && !article.querySelector(".scan-result")) appendScanResult(article, message);
        }
        refreshDelegatedSteps(thread, updated.messages);
        refreshRoomPlans(thread, updated.messages);
        refreshProjectNotes(thread,updated.messages,app);
        refreshCodeEdits(thread,updated.messages,app);
        if(wasAtEnd) thread.scrollTop=thread.scrollHeight;
        updateGithubWatch?.(updated.githubRepo?.watch);
      };
    }
    // Store state events refresh ordinary chats immediately. Scan heartbeats are an
    // in-memory liveness signal, so they need a cheap bounded snapshot refresh too;
    // do not reread chat history just to update the activity panel.
    const heartbeatPoll = typeof api.scans === "function" ? startActivityHeartbeatPoll({
      thread,
      isHidden: () => document.hidden,
      isCurrent: () => page === "chat" && activeId === id,
      list: () => api.scans("list"),
      draw: heartbeats => drawActivity(chat?.activityTrail, heartbeats),
    }) : null;
    // Keep the interval for an active remote repository watch, whose provider may
    // change without a local write; this path still refreshes the thread itself.
    const livePoll = chat?.githubRepo?.watch?.enabled ? setInterval(() => {
      if (!thread.isConnected) return clearInterval(livePoll);
      const refresh = refreshRepoThread;
      if (refresh && !document.hidden) void refresh().catch(() => {});
    }, 30000) : null;
    if (pending) {
      const pendingIsNew = seenBefore !== undefined && seenBefore <= (chat?.totalMessages ?? chat?.messages?.length ?? 0);
      turn("user", pending);
      if (pendingIsNew) markEntering(lastTurn(thread), "user");
      // The agent's portrait talks (small speaking beats) while it writes the reply.
      turn("assistant", "Generating a reply…", chat?.agentId ? { agentId: chat.agentId, agentName: chat.agentName || chat.title || "Agent", working: true, talking: true } : {working:true});
      if (pendingIsNew) markEntering(lastTurn(thread), "waiting");
      mountWorkingLine(lastTurn(thread), id, chat?.activeTask?.id);
    }
    seenCounts.set(id, (chat?.totalMessages ?? chat?.messages?.length ?? 0) + (pending ? 1 : 0));
    if (!pending) void app.refreshModelState?.();
    // Reading a chat marks it read, including a reply that arrives while it's open.
    const newest = chat?.messages?.at(-1);
    if (id && !pending && newest?.role === "assistant" && (!chat.lastRead || chat.lastRead < (newest.created || chat.updated))) void api.chat("markRead", { id }).then(() => refreshHistory()).catch(() => {});
    inner.append(activityPanel, thread);
    // While the room works on a goal, a live turn says who's doing what (Linger's status dock).
    if (chat?.roomId && !pending && typeof api.roomGoals === "function") api.roomGoals("live", { conversationId: id }).then((rows) => {
      const r = rows?.[0];
      if (!r || !thread.isConnected) return;
      const art = el("article", "turn assistant room-agent-turn room-live");
      const label = el("strong", "turn-label");
      if (r.agentAvatarSeed) label.append(renderAgentAvatar({ name: r.agentName, avatarSeed: r.agentAvatarSeed, working: true, talking: r.phase === "working" || r.phase === "writing up" }));
      label.append(document.createTextNode(r.agentName || "The team"));
      const text = r.phase === "judging" ? "Comparing the candidates" : r.phase === "searching" ? "Searching the web" + (r.assignment ? " for: " + r.assignment : "") : r.phase === "planning" ? "Planning who does what" : r.phase === "checking" ? "Checking the team's work" : r.phase === "writing up" ? "Putting the final result together" : r.assignment ? "Working on: " + r.assignment : "Working on the goal";
      const line = el("div", "working-line"); line.setAttribute("role", "status");
      const dots = el("span", "working-dots"); dots.append(el("i"), el("i"), el("i"));
      line.append(dots, el("span", "", text));
      art.append(label, line); thread.append(art);
      const nearEnd = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 160; if (nearEnd) thread.scrollTop = thread.scrollHeight;
    }).catch(() => {});
    // A reply that just arrived from an agent: its portrait does a quick happy hop, once.
    const lastMessage = chat?.messages?.at(-1);
    if (!pending && lastMessage?.role === "assistant" && lastMessage.agentId && Date.now() - Date.parse(lastMessage.created || 0) < 8000) {
      const key = id + "|" + lastMessage.created;
      if (!cheeredReplies.has(key)) { cheeredReplies.add(key); cheerAvatars([...thread.querySelectorAll(".turn.assistant")].at(-1)); }
    }
    // Ask-first tool calls from this conversation's agent wait here for approval.
    if (chat && (chat.agentId || chat.pendingMcp?.length) && typeof api.mcpConnectors === "function") {
      const approvals = el("div", "mcp-approvals");
      approvals.setAttribute("aria-label", "Waiting for your approval");
      const drawApprovals = async () => {
        approvals.replaceChildren();
        try { await appendMcpApprovals(approvals, app, id, async () => { await refreshRepoThread?.(); await drawApprovals(); }); } catch {}
      };
      inner.append(approvals);
      void drawApprovals();
    }
    // Floating "jump to latest" control, shown once the reader scrolls away from the newest message.
    const jump = button("Jump to latest", "jump-latest", () => {
      const smooth = !matchMedia("(prefers-reduced-motion: reduce)").matches;
      thread.scrollTo({ top: thread.scrollHeight, behavior: smooth ? "smooth" : "auto" });
      jump.classList.remove("has-new");
    });
    jump.type = "button";
    jump.hidden = true;
    jump.prepend(el("span", "jump-arrow", "↓"));
    const syncJump = () => {
      const away = thread.scrollHeight - thread.scrollTop - thread.clientHeight > 240;
      jump.hidden = !away;
      if (!away) jump.classList.remove("has-new");
    };
    thread.addEventListener("scroll", syncJump, { passive: true });
    new MutationObserver(() => {
      if (thread.scrollHeight - thread.scrollTop - thread.clientHeight > 240) jump.classList.add("has-new");
      syncJump();
    }).observe(thread, { childList: true });
    inner.append(jump);
    requestAnimationFrame(() => {
      if (!thread.isConnected || page !== "chat" || activeId !== id) return;
      thread.scrollTop = historyScroll?.conversationId === id
        ? historyScroll.top + thread.scrollHeight - historyScroll.height
        : thread.scrollHeight;
      syncJump();
    });
  }
  if(chat?.restoredFrom){const note=el("section","panel stack");note.append(el("p","muted","Restored history · read-only. Previous instructions and approvals cannot authorize new actions."),button("Start a new chat","btn",()=>{activeId=null;return navigate("chat");}));inner.append(note);return;}
  const error = el("div", "chat-error");
  error.setAttribute("role", "alert");
  const compose = el("form", "compose conversation-composer");
  const box = el("textarea");
  box.rows = 2;
  box.maxLength = 6000;
  box.placeholder = chat?.roomId ? "Message this room, or @mention an agent or skill…" : chat?.agentId ? "Message " + (personalAgentsById.get(chat.agentId)?.name || chat.title || "your agent") + "…" : hosted
    ? "Message " + providerNames[settings.provider] + "…"
    : "Message your local model…";
  box.setAttribute(
    "aria-label",
    hosted ? "Message hosted model" : "Message your local model",
  );
  box.value = drafts.get(id) || "";
  if (pending) box.placeholder = "Queue a follow-up or ask what’s running…";
  box.addEventListener("input", () => drafts.set(id, box.value));
  box.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.defaultPrevented && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      compose.requestSubmit();
    }
  });
  const toolbar = el("div", "toolbar conversation-meta");
  const send = el("button", "send conversation-action conversation-action--primary", pending ? "Queue ↑" : "Send ↑");
  send.type = "submit";
  send.disabled = !!pending;
  toolbar.append(
    el(
      "span",
      "model-name",
      settings.provider === "starter" || settings.provider === "subscription"
        ? chatModelLabel(settings)
        : (hosted ? providerNames[settings.provider] + " · " : "") +
            settings.model,
    ),
    send,
  );
  if (chat?.messages.length) {
    const formats = el("div", "answer-formats-menu");
    formats.popover = "auto";
    const formatButton = button("", "btn conversation-action answer-format-button", () => {});
    formatButton.title = "Answer format"; formatButton.setAttribute("aria-label", "Answer format");
    formatButton.popoverTargetElement = formats;
    formatButton.append(controlIcon("compare"), el("span", "", "Answer format"));
    formatButton.disabled = !!pending;
    for (const [label, instruction] of [
      ["Checklist", "Present the answer as an interactive checklist."],
      ["Comparison table", "Compare the options in a table."],
      ["Estimate", "Create an interactive estimate using the quantities and rates."],
    ]) {
      formats.append(button(label, "btn", () => {
        formats.hidePopover();
        const text = box.value.trimEnd();
        const next = (text ? text + "\n" : "") + instruction;
        if (next.length <= box.maxLength) {
          box.value = next;
          box.dispatchEvent(new Event("input", {bubbles: true}));
        } else notify("Shorten the draft to add an answer format.");
        box.focus();
      }));
    }
    toolbar.insertBefore(formatButton, send);
    compose.append(formats);
  }
  let goalMode=false;
  const selected = pending ? null : sources.get(id);
  if(!chat?.roomId && !chat?.agentInbox && !selected){
    const mode=button("Run a goal","btn conversation-action goal-mode",()=>{
      goalMode=!goalMode;mode.setAttribute("aria-pressed",String(goalMode));send.textContent=goalMode?"Start goal":"Send ↑";
      box.placeholder=goalMode?"What outcome should your agents deliver?":"Message your model…";box.focus();
    });
    mode.prepend(controlIcon("goal"));
    mode.setAttribute("aria-pressed","false");mode.disabled=!!pending;toolbar.insertBefore(mode,send);
  }
  if (!hosted) {
    const attach = button("＋ Source", "btn conversation-action", () =>
      mountGlobalSearch(app, {
        attachOnly: true,
        onSelect: (context) => {
          sources.set(id, context);
          navigate("chat");
        },
      }),
    );
    attach.replaceChildren(controlIcon("source"));
    attach.disabled = !!pending;
    attach.title = "Attach a workspace source";
    attach.classList.add("attach-source");
    attach.setAttribute("aria-label", "＋ Source");
    toolbar.insertBefore(attach, toolbar.firstChild);
  }
  if (selected) {
    const badge = button(
      "Source · " + selected.title + "  ×",
      "source-chip",
      () => {
        sources.delete(id);
        navigate("chat");
      },
    );
    badge.title = "Remove attached source";
    compose.append(badge);
  }
  const switchModel = toolbar.querySelector(".model-name");
  // Choose the model right here, as in Linger: local, a subscription (Codex, Claude Code) or a hosted key.
  // In an agent's chat the chip shows and edits that agent's own model, as in Linger.
  const chipAgent = chat?.agentId ? personalAgentsById.get(chat.agentId) : null;
  // An agent created since the list was loaded: load it, then draw the chip again.
  if (chat?.agentId && !chipAgent && !chat._agentReload) { chat._agentReload = true; void loadPersonalSeeds().then(() => { if (page === "chat" && activeId === chat.id) navigate("chat"); }); }
  const chipLabel = chipAgent?.model ? chatModelLabel(chipAgent.model) : (hosted && chat?.roomId ? "Local room model" : switchModel.textContent);
  const pick = button("Change model · " + chipLabel + "  ›", "model-picker", () =>
    openModelPicker(app, { agent: chipAgent ? { id: chipAgent.id, name: chipAgent.name, model: chipAgent.model || null } : null,
      onSaved: async (saved) => {
        if (chipAgent) { await loadPersonalSeeds(); const a = personalAgentsById.get(chipAgent.id); notify(chipAgent.name + " now answers with " + (a?.model ? chatModelLabel(a.model) : "the default model") + "."); }
        else notify("Replies now come from " + chatModelLabel(saved) + ".");
        navigate("chat");
      }, openSettings: () => navigate("models"), openSetup: () => navigate("setup") }),
  );
  pick.setAttribute("aria-label", "Choose a chat model");
  pick.title = "Change model. Choose a local model, Codex, Claude or an API provider.";
  switchModel.replaceWith(pick);
  if ((chipAgent?.model?.provider || settings.provider) === "starter") {
    const upgrade = el("div", "model-upgrade-hint");
    const modelHint = el("span", "", "Using Qwen 0.5B for low-memory replies. Try Liquid Fusion 2B if this computer has room.");
    upgrade.append(modelHint, button("Try Liquid Fusion", "btn ghost small", () => navigate("setup")));
    compose.append(upgrade);
    void api.settings("workRouting").then(route => {
      if (!upgrade.isConnected || !route.ready || !route.enabled) return;
      modelHint.textContent = chipAgent?.model
        ? "This agent is pinned to the starter. Choose Default in Change model to allow stronger-model routing."
        : "Quick replies use the starter. Harder work automatically uses " + (route.target?.label || route.model?.model) + ".";
    }).catch(() => {});
  }
  compose.append(box, toolbar);
  let attachments, mentionPicker;
  const canSend=()=> (!attachments || attachments.canSubmit()) &&
    Boolean(box.value.trim() || attachments?.getReady().length);
  const syncSend=()=>{ send.disabled = Boolean(currentDictation?.busy) || !canSend(); };
  if (chat?.roomId && !pending) {
    attachments=createAttachmentComposer({root:compose,dropTarget:root,toolbar,box,app,roomId:chat.roomId,conversationId:id,onChange:syncSend});
    currentAttachments=attachments;
    mentionPicker=mountRoomMentions({box,toolbar,app,conversationId:id,roomId:chat.roomId});
    currentMentions=mentionPicker;
  }
  currentDictation = mountDictation({
    box,
    toolbar,
    send,
    api,
    disabled: !!pending,
    allowTyping:true,
    canSend,
  });
  // Live voice: talk with this conversation's agent hands-free.
  if (chat && !chat.roomId && !chat.agentInbox && typeof api.voiceLive === "function") {
    const talk = button("", "btn conversation-action voice-talk", () => {
      const activeCall = document.querySelector(".voice-live");
      if (activeCall) { activeCall.querySelector(".voice-portrait-choice")?.focus(); return; }
      talk.disabled = true;
      void startLiveCall(app, id, { avatarSeed: chatAgent?.avatarSeed, onEnded: () => { talk.disabled = false; if (page === "chat" && activeId === id) navigate("chat"); } });
    });
    talk.append(controlIcon("mic"), el("span", "", "Talk"));
    talk.title = "Talk live with " + (chat.agentId ? chat.title : "the assistant");
    talk.setAttribute("aria-label", talk.title);
    talk.disabled = !!pending;
    toolbar.insertBefore(talk, send);
  }
  inner.append(error, compose);
  const taskBar = currentChatWork = mountChatWork({id,agentId:chat?.agentId,pending,api,compose,box,showDialog,notify,showRunDetails,
    openWork:()=>navigate("work")});
  // The agents you're writing to peek over the composer while you type (Linger's composer peek).
  let peek = { submitted() {} };
  if (chatAgent?.avatarSeed && !pending) peek = mountComposerPeek(compose, box, [{ seed: chatAgent.avatarSeed, name: chatAgent.name }]);
  else if (chat?.roomId && !pending) app.roomLibrary("snapshot", { roomId: chat.roomId }).then((view) => {
    if (!compose.isConnected) return;
    const room = view.rooms.find((r) => r.id === chat.roomId);
    const members = (room?.memberAgentIds || []).map((mid) => view.agents.find((a) => a.id === mid)).filter((a) => a?.avatarSeed);
    peek = mountComposerPeek(compose, box, members.map((a) => ({ seed: a.avatarSeed, name: a.name })));
  }).catch(() => {});
  if (roomGoalSlot) {
    const goals=el("details","room-work-controls"),key="room-controls/"+chat.roomId;
    goals.dataset.roomId=chat.roomId;
    goals.open=sessionStorage.getItem(key)==="open";
    goals.addEventListener("toggle",()=>sessionStorage.setItem(key,goals.open?"open":"closed"));
    goals.append(el("summary","","Goals and skills"),roomGoalSlot);
    roomBar.append(goals);
    mountRoomGoals(roomGoalSlot, app, {conversationId: id, roomId: chat.roomId})
      .catch(error => notify(error.message));
  }
  if(chat?.roomId) {
    const docs = button("Room work","btn conversation-action room-documents",event=>openRoomDetails({app,root,roomId:chat.roomId,conversationId:id,trigger:event.currentTarget}));
    docs.setAttribute("aria-expanded","false"); docs.title="Room work, files and agents";
    docs.prepend(controlIcon("documents"));
    actions.insertBefore(docs,actions.querySelector(".room-more"));
  }
  if(chat?.messages.length && !chat.roomId && !chat.agentInbox) {
    const choose = button("Choose GitHub repository", "btn conversation-action", () => {
      const modal = showDialog("Choose GitHub repository");
      const host = el("div");
      modal.append(host, button("Close", "btn", () => modal.close()));
      mountGithubFlow(host, app, {conversationId:id, onSelected:result => {
        if (!modal.open || !root.isConnected || id !== activeId) return;
        if (result?.conversationId) activeId = result.conversationId;
        modal.close(); navigate("chat");
      }}).catch(error => notify(error.message));
    });
    actions.append(choose);
    const sourcesButton = button("Choose work sources", "btn conversation-action", () => {
      const modal = showDialog("Choose work sources");
      const host = el("div");
      modal.append(host, button("Close", "btn", () => modal.close()));
      mountWorkSources(host, app, { conversationId:id, onSaved:() => {
        modal.close();
        if (root.isConnected) navigate("chat");
      }});
    });
    if(chat.githubRepo)actions.append(sourcesButton);
    const watchState = chat.githubRepo?.watch;
    if (watchState) {
      const status = el("div","github-watch-status");
      updateGithubWatch = mountWatchStatus(status, watchState, {
        onError: notify,
        async retry(watchId) {
          await app.githubRepo("retry", {conversationId:id, watchId});
          if (status.isConnected && activeId === id) await refreshRepoThread?.();
        },
        async stop() {
          await app.githubRepo("unwatch", {conversationId:id});
          if (status.isConnected && activeId === id) await navigate("chat");
        },
      });
      compose.insertBefore(status, box);
      if(watchState.enabled) {
        app.autopilot("snapshot").then(state=>{
          if(!state.canStartAtLogin || !compose.isConnected)return;
          const label=el("label","github-login-choice");
          const toggle=el("input");toggle.type="checkbox";toggle.checked=Boolean(state.startAtLogin);
          label.append(toggle,document.createTextNode("Open Desktop at Windows sign-in to resume checks"));
          toggle.onchange=async()=>{
            toggle.disabled=true;
            try{await app.autopilot("background",{enabled:toggle.checked});}
            catch(error){toggle.checked=!toggle.checked;notify(error.message);}
            finally{toggle.disabled=false;}
          };
          compose.insertBefore(label,box);
        }).catch(error=>notify(error.message));
      }
    }
  }
  compose.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (currentDictation?.busy) return;
    const value=box.value.trim();
    if (value) peek.submitted();
    const text=goalMode && value ? "/goal "+value : value;
    if (!canSend() || (!id && startingChat) || box.disabled) return;
    if (pending || (id && !selected && !attachments?.getReady().length && /^(?:what|are you|show|check|task status|work status)/i.test(text))) {
      box.disabled=true;
      try {
        if (await taskBar.submit(text)) { drafts.delete(id); box.value=""; return; }
      } catch(e) {notify(e.message);return;}
      finally {box.disabled=false;syncSend();if (compose.isConnected && !document.querySelector("dialog[open]")) box.focus();}
    }
    if (sending.has(id)) return;
    const attachmentIds=attachments?.getReady().map(file=>file.id) || [];
    const needsMentions=/(?:^|[\s(])@/u.test(text);
    send.disabled = true;
    box.disabled = true;
    let target = id;

    try {
      if (needsMentions && mentionPicker && await mentionPicker.ready===false) throw Error("Room mentions could not load. Reopen this room to retry.");
      const mentions=mentionPicker?.mentions;
      if (!target) {
        startingChat = true;
        const created = await api.chat("new");
        target = created.id;
        seenCounts.set(target, 0); // a brand-new chat: its first messages pop in
        if (page === "chat" && activeId === null) activeId = target;
        drafts.delete(null);
        if (selected) {
          sources.set(target, selected);
          sources.delete(null);
        }
      }
      drafts.delete(target);
      sending.set(target, text || "Review the attached files.");
      const response = api.chat("send", {
        id: target,
        text,
        ...(attachmentIds.length ? {attachmentIds} : {}),
        ...(mentions ? {mentions} : {}),
        ...(selected ? { sourceRef: selected.ref || selected.id } : {}),
      });

      if (page === "chat" && activeId === target) void navigate("chat");
      await response;
      sources.delete(target);
    } catch (e) {
      if (!drafts.has(target)) drafts.set(target,text);
      notify(e.message);
    } finally {
      startingChat = false;
      sending.delete(target);
      if (page === "chat" && activeId === target) await navigate("chat");
      else await refreshHistory();
    }
  });
}
async function renderSettings(root, settings, targetPage, { section, embedded } = {}) {
  if (targetPage === "settings") return mountSettingsPage(root, settings, { app, navigate, notify, section,
    mountModels: (host) => renderSettings(host, settings, "models", { embedded: true }),
    mountRuntimes: (host) => mountRuntimes(host, app, { embedded: true }) });
  if (!embedded) { const head = el("div", "page-head"); head.append(el("h1", "", "Models")); root.append(head); }
  if (targetPage === "models")
    await mountLibrary(root, app, { onFinish: () => navigate("models") });
  const form = el("form", "settings-grid");
  function field(title, control) {
    const label = el("label", "field", title);
    label.append(control);
    return label;
  }
  const engine = el("section", "panel stack");
  engine.append(el("h2", "", "Local inference"));
  const provider = el("select");
  for (const [value, title] of [
    ["starter", "Included Qwen 2.5 · 0.5B"],
    ["server", "Local model server"],
  ]) {
    const option = el("option", "", title);
    option.value = value;
    provider.append(option);
  }
  const hosted = !["starter", "server", "library"].includes(settings.provider);
  if (hosted) {
    const opt = el(
      "option",
      "",
      "Hosted · " + settings.provider + " / " + settings.model,
    );
    opt.value = settings.provider;
    provider.append(opt);
  }
  if (settings.provider === "library")
    provider.append(new Option("Downloaded · " + settings.model, "library"));
  provider.value = settings.provider;
  engine.append(field("Model source", provider));
  const server = el("div", "stack");
  const endpoint = el("input");
  endpoint.value = settings.endpoint;
  endpoint.placeholder = "http://127.0.0.1:1234/v1";
  const model = el("input");
  model.value = settings.model;
  model.setAttribute("list", "available-models");
  const choices = el("datalist");
  choices.id = "available-models";
  const probe = button("Find models", "btn", async () => {
    probe.disabled = true;
    try {
      const models = await api.chat("models", { endpoint: endpoint.value });
      choices.replaceChildren();
      for (const name of models) {
        const opt = el("option");
        opt.value = name;
        choices.append(opt);
      }
      if (!models.includes(model.value)) model.value = models[0] || "";
      status.textContent = models.length
        ? models.length + " model(s) available."
        : "The server has no available models.";
    } catch (e) {
      status.textContent = e.message;
    } finally {
      probe.disabled = false;
    }
  });
  const status = el("div", "status");
  status.setAttribute("role", "status");
  server.append(
    field("Server address", endpoint),
    field("Model identifier", model),
    choices,
    probe,
    status,
  );
  function sync() {
    server.hidden = provider.value !== "server";
  }
  provider.addEventListener("change", sync);
  sync();
  engine.append(server);
  const market = el("section", "panel stack");
  const key = el("input");
  key.type = "password";
  key.autocomplete = "off";
  key.placeholder = settings.hasToken
    ? "Saved on this Windows account"
    : "Paste a Marketplace API key";
  let remove = false;
  market.append(
    el("h2", "", "Marketplace account"),
    field("API key", key),
    el(
      "p",
      "muted",
      "Public discovery works without a key. Quotes and execution use your Agoragentic account.",
    ),
  );
  if (settings.hasToken)
    market.append(
      button("Remove saved key", "btn", () => {
        remove = true;
        key.value = "";
        key.placeholder = "Key will be removed when saved";
      }),
    );
  const storage = el("section", "panel stack");
  storage.append(
    el("h2", "", "Workspace data"),
    el("p", "muted footnote", settings.dataDirectory),
  );
  const save = el("button", "btn primary", "Save settings");
  save.type = "submit";
  const result = el("p", "status");
  result.setAttribute("role", "status");
  const actions = el("div", "row");
  actions.append(save, result);
  form.append(engine, actions);
  root.append(form);
  const cloud = el("section", "cloud-settings");
  if (targetPage === "models") root.append(cloud);
  if(targetPage==="models"){
    const desktop=el("div","cloud-settings");
    root.insertBefore(desktop,cloud);
    await mountDesktopInference(desktop,api,()=>navigate("models"));
  }
  const providerList = await api.providers("list");
  mountProviders(cloud, {
    current: hosted && settings.provider!=="desktop-inference" ? settings : {},
    providers: {
      list: providerList,
      saveKey: (provider, key) => api.providers("setKey", { provider, key }),
      models: (provider) => api.providers("models", { provider }),
    },
    notify,
    onSelect: async ({ provider, model }) => {
      await api.settings("save", {
        provider,
        model,
        endpoint: settings.endpoint,
      });
      await navigate("models");
      notify("Chat model selected.");
    },
  });
  storage.append(
    button("Open Quick setup", "btn", () => navigate("setup")),
  );
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    save.disabled = true;
    try {
      await api.settings("save", {
        provider: provider.value,
        endpoint: endpoint.value,
        model: model.value,
        ...(key.value.trim()
          ? { token: key.value.trim() }
          : remove
            ? { token: "" }
            : {}),
      });
      await navigate(targetPage);
      notify("Settings saved.");
    } catch (err) {
      result.textContent = err.message;
    } finally {
      save.disabled = false;
    }
  });
}
for (const nav of document.querySelectorAll(".sidebar-rail button[data-page]")) {
  const symbol = nav.querySelector(".nav-symbol");
  if (symbol) {
    symbol.replaceChildren(controlIcon(nav.dataset.page));
    // Labels show beside the icons when the rail is expanded; collapsed, a tooltip names each place.
  }
}
// The rail expands to show labels beside the icons (Linger's rail does the same); the choice is remembered.
{
  const shell = document.querySelector("#shell"), toggle = document.querySelector("#rail-toggle");
  const apply = (open) => {
    shell.classList.toggle("rail-expanded", open);
    toggle.setAttribute("aria-expanded", String(open));
    const label = open ? "Collapse sidebar" : "Expand sidebar";
    toggle.setAttribute("aria-label", label); toggle.title = label;
  };
  toggle.replaceChildren(controlIcon("more"));
  apply(localStorage.getItem("agoragentic.railExpanded") === "1");
  toggle.onclick = () => { const open = !shell.classList.contains("rail-expanded"); localStorage.setItem("agoragentic.railExpanded", open ? "1" : "0"); apply(open); };
}
// Account menu: your name and photo initial, this version, and whether an update is waiting.
async function refreshAccountMenu() {
  try {
    const p = typeof api.accountProfile === "function" ? await api.accountProfile("get") : null;
    const name = (p?.displayName || "").trim() || "You";
    const initials = name === "You" ? "Y" : name.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
    for (const a of document.querySelectorAll(".account-avatar")) a.textContent = initials;
    document.querySelector("#account-name").textContent = name;
    const s = await api.settings("get").catch(() => null);
    document.querySelector("#account-version").textContent = "Version " + (s?.about?.version || "");
    // As Linger: under the version, what's waiting ("Agoragentic Desktop 0.19.0 is ready to install"), a Restart to
    // Update button, and a red dot on the avatar while an update is ready or available.
    const u = await api.settings("updates").catch(() => null);
    const line = document.querySelector("#account-update");
    const product = "Agoragentic Desktop " + (u?.version || "");
    const text = u?.kind === "ready" ? product + " is ready to install"
      : u?.kind === "waiting" ? product + " installs when your agents finish"
      : u?.kind === "downloading" ? "Downloading " + product + "…"
      : u?.kind === "available" ? product + " is available"
      : u?.kind === "installing" ? "Installing " + product + "…" : "";
    line.textContent = text; line.hidden = !text;
    const ready = u?.kind === "ready" || u?.kind === "waiting";
    document.querySelector("#workspace-tools")?.classList.toggle("has-update", ready || u?.kind === "available");
    let action = document.querySelector("#account-restart-update");
    if (ready || u?.kind === "available") {
      if (!action) {
        action = document.createElement("button"); action.id = "account-restart-update"; action.type = "button"; action.className = "account-restart";
        line.after(action);
      }
      const label = u.kind === "available" ? "Download update" : u.kind === "waiting" ? "Cancel waiting" : "Restart to Update";
      action.replaceChildren(controlIcon("refresh"), document.createTextNode(label));
      action.disabled = false;
      action.onclick = async () => {
        action.disabled = true;
        try {
          if (u.kind === "available") await api.settings("openUpdatePage");
          else if (u.kind === "waiting") await api.settings("cancelUpdate");
          else {
            const st = await api.settings("restartToUpdate");
            if (st?.kind === "waiting") notify("Agents are still working. Desktop restarts to update as soon as they finish.");
          }
        } catch (e) { notify(e.message); }
        void refreshAccountMenu();
      };
    } else action?.remove();
    if (u?.kind === "installing") showUpdatingCard(u.version);
  } catch {}
}
// "Updating Agoragentic Desktop": shown while Desktop closes for the installer; it reopens on the new version.
function showUpdatingCard(version) {
  if (document.querySelector(".updating-card")) return;
  const veil = document.createElement("div"); veil.className = "updating-veil";
  const card = document.createElement("div"); card.className = "updating-card"; card.setAttribute("role", "status");
  const logo = document.createElement("img"); logo.src = "brand.png"; logo.alt = "";
  const h = document.createElement("h2"); h.textContent = "Updating Agoragentic Desktop";
  const p = document.createElement("p"); p.textContent = "Agoragentic Desktop is restarting on this computer with version " + (version || "the new version") + ". This takes about a minute; your agents and chats are kept.";
  card.append(logo, h, p); veil.append(card); document.body.append(veil);
}
api.onUpdates?.((st) => { void refreshAccountMenu(); if (st.kind === "installing") showUpdatingCard(st.version); });
// After an update, a one-time note that it worked.
{
  const last = localStorage.getItem("agoragentic.version");
  void api.settings("get").then((s) => {
    const v = s?.about?.version; if (!v) return;
    if (last && last !== v) notify("Updated to Agoragentic Desktop " + v + ".");
    localStorage.setItem("agoragentic.version", v);
  }).catch(() => {});
}
document.querySelector("#workspace-tools").addEventListener("toggle", (e) => { if (e.currentTarget.open) void refreshAccountMenu(); });
// The Work inbox row in Quick access: there from startup, not only once a conversation is open.
function mountWorkInboxRow(){const slot=document.querySelector("#work-inbox-slot");if(!slot)return;slot.replaceChildren();addWorkInbox(slot,{app,button,el,showDialog,goals:id=>{focusGoalId=id;navigate("goals");}});}
mountWorkInboxRow();
void refreshAccountMenu();
document.querySelector("#workspace-search").prepend(controlIcon("search"));
document.querySelector("#workspace-search").onclick = () =>
  mountGlobalSearch(app);
// Pocket notes and Record live in Messages → Quick access (Linger's layout); Ctrl+Shift+N works on every page.
{
  if (typeof api.meetings !== "function") document.querySelector("#quick-record")?.remove();
  document.querySelector("#quick-record")?.addEventListener("click", () => openRecorder(app));
  window.addEventListener("keydown", (e) => {
    if (modKey(e) && e.shiftKey && e.key.toLowerCase() === "n" && page !== "setup") {
      e.preventDefault();
      togglePocketNotes(app, api);
    }
  });
}
window.addEventListener("keydown", (e) => {
  if (modKey(e) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    if (page !== "setup" && !document.querySelector("dialog[open]"))
      mountGlobalSearch(app);
  }
});
for (const b of document.querySelectorAll("[data-page]"))
  {b.title=b.textContent.trim().replace(/^[◫▤⇄✦⚙]\s*/u,"");b.addEventListener("click", () => navigate(b.dataset.page));}
document.querySelector("#list-toggle").addEventListener("click",event=>{
  const shell=document.querySelector("#shell"),open=shell.classList.toggle("list-open");
  event.currentTarget.setAttribute("aria-expanded",String(open));
  if(open)document.querySelector("#history-filter").focus();
});
document.addEventListener("pointerdown",event=>{
  const tools=document.querySelector("#workspace-tools");
  if(tools.open && !tools.contains(event.target))tools.open=false;
});
document.addEventListener("keydown",event=>{
  if(event.key==="Escape"){
    document.querySelector("#workspace-tools").open=false;
    if(document.querySelector("#shell").classList.contains("list-open"))document.querySelector("#list-toggle").click();
  }
});
document.querySelector("#add-chat").addEventListener("click", openCreateMenu);
// The top-bar badge says whether a local model is loaded (using GPU or memory) or resting, and why it unloads.
{
  const badge=document.querySelector(".local-badge");
  const show=(st)=>{
    if(!badge||!st)return;
    const on=st.loaded?.length>0;
    badge.classList.toggle("is-resting",!on);
    badge.replaceChildren(el("i"),document.createTextNode(st.gameMode?.active ? "Game Mode" : on?"Model loaded":"Model resting"));
    const when=st.idleMinutes===0?"stays loaded (Always)":"unloads after "+(st.idleMinutes===1?"1 minute":st.idleMinutes+" minutes")+" unused";
    badge.title=(on?"Loaded: "+st.loaded.join(", ")+". It ":"No local model is using your GPU or memory. One loads when a chat or agent needs it, and ")+when+(st.smart&&(st.onBattery||st.away)?" ("+(st.onBattery?"on battery":"app in the background")+", so sooner)":"")+(st.smart&&st.onBattery?". Background learning waits for the charger.":".");
    if (st.gameMode?.active) badge.title = st.gameMode.reason + ". New local turns use fewer CPU threads and leave the GPU free. " + badge.title;
  };
  api.onModelState?.((st) => { show(st); updateAvatarModelState(st); window.dispatchEvent(new CustomEvent("agoragentic:model-state", { detail: st })); });
  api.onResourceState?.(updateAvatarResourceState);
  app.refreshModelState=()=>api.settings?.("modelState").then((st)=>{ show(st); updateAvatarModelState(st); window.dispatchEvent(new CustomEvent("agoragentic:model-state", { detail: st })); }).catch(()=>{});
  void app.refreshModelState();
}
document.querySelector("#quick-notes")?.addEventListener("click",()=>togglePocketNotes(app,api));
document.querySelector("#quick-meetings")?.addEventListener("click",()=>navigate("meetings"));
// The agent's own browser: a pill while it's open, to watch or close it, and a menu entry to open it.
{
  const pill=document.querySelector("#agent-browser-pill");
  let activeAgentId=null;
  const show=(st)=>{ if(!pill)return; const agents=Array.isArray(st?.agents)?st.agents:[]; const current=agents.find(a=>a.agentId===activeAgentId)||agents.find(a=>a.agentId!==null)||st; if(current?.agentId!==undefined) activeAgentId=current.agentId; const picker=pill.querySelector("[data-act=agent]"); if(picker){ picker.replaceChildren(...agents.map(a=>{const o=document.createElement("option");o.value=a.agentId||"";o.textContent=a.agentName||"Desktop";o.selected=a.agentId===activeAgentId;return o;})); picker.hidden=agents.length<2; } const open=Boolean(current?.open||agents.some(a=>a.open)); pill.hidden=!open; if(!open)return; let host=""; try{host=current.url&&current.url!=="about:blank"?new URL(current.url).host:"";}catch{} pill.querySelector(".agent-browser-title").textContent=(current.agentName?current.agentName+" · ":"")+"Agent browser"+(host?" · "+host:""); pill.querySelector("[data-act=show]").textContent=current.visible?"Hide":"Watch"; pill.querySelector("[data-act=takeover]").hidden=current.control==="user"; pill.querySelector("[data-act=returnControl]").hidden=current.control!=="user"; pill.dataset.visible=current.visible?"1":""; };
  api.onAgentBrowser?.(state=>{show(state);currentChatWork?.browserChanged(state);});
  pill?.addEventListener("change",async(e)=>{if(e.target.closest("[data-act=agent]")){activeAgentId=e.target.value||null;try{show(await api.agentBrowser("show",{agentId:activeAgentId}));}catch(err){notify(err.message);}}});
  pill?.addEventListener("click",async(e)=>{const act=e.target.closest("button")?.dataset.act; if(!act)return; try{ const action=act==="show"&&pill.dataset.visible?"hide":act; show(await api.agentBrowser(action,{agentId:activeAgentId})); }catch(err){notify(err.message);} });
  document.querySelector("#open-agent-browser")?.addEventListener("click",async()=>{document.querySelector("#workspace-tools").open=false; try{show(await api.agentBrowser("show",{agentId:activeAgentId}));}catch(err){notify(err.message);}});
  void api.agentBrowser?.("status").then(show).catch(()=>{});
}
document.querySelector("#history-filter")?.addEventListener("input", () => refreshHistory().catch(e=>notify(e.message)));
async function openWorkspace() {
  const last=localStorage.getItem("lastConversation");
  if(last && (await api.chat("list")).some(chat=>chat.id===last)) activeId=last;
  await navigate("chat");
}
startPlatform();
startI18n().finally(()=>loadPersonalSeeds().finally(()=>openWorkspace().catch(error=>notify(error.message))));
