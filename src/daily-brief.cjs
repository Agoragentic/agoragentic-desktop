"use strict";
// Read-only projection shared by the Work preview and the scheduled inbox post.
// No model, connector, or approval operation is reachable from here.
const { projectWorkOverview } = require("./work-overview.cjs");
const { createHash } = require("node:crypto");
const { pendingApprovals } = require("./approval-rules.cjs");
const { dailyReport } = require("./profile-wiki.cjs");
const PROVIDERS = Object.freeze({gmail:"Gmail",outlook:"Outlook",googlecalendar:"Google Calendar",slack:"Slack"});
const selected = p => Array.isArray(p?.providers)
  ? Object.keys(PROVIDERS).filter(k=>p.providers.includes(k)) : p?.enabled===true ? Object.keys(PROVIDERS) : ["googlecalendar"];

const time = t => new Date(t).toLocaleTimeString([], {hour:"numeric",minute:"2-digit"});
const briefText = (raw, fallback="Review the original item.", max=128) => {
  const text=String(raw??"").replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/gu," ").replace(/\s+/g," ").trim();
  if (!text || /(?:https?:|www\.|[a-z0-9.-]+\.[a-z]{2,}\/|@|(?:sk-|ghp_|github_pat_|xox[bp]-|Bearer\s)[\w-]{6,}|(?:\d[\s().+-]*){4,}|(?:code|pin|otp|password|passphrase|verification|secret|token)\s*(?:is|:|=|#)\s*\S+)/i.test(text))
    return fallback;
  return text.slice(0,max);
};
function eventDate(value){
  if(/^\d{4}-\d\d-\d\d$/.test(value))return new Date(value+"T00:00:00").getTime();
  return Date.parse(value);
}
function approvalKey(s){
  // Match requests and revisions, not just a count that may stay constant.
  const ids=[
    ...pendingApprovals(s).map(row=>[row.type,row.conversationId,row.id,row.revision,row.digest]),
    ...(s.mcpConnectors?.pending||[]).filter(r=>r.status==="waiting").map(row=>["mcp",row.conversationId,row.id,row.created]),
  ];
  return ids.length?createHash("sha256").update(JSON.stringify(ids)).digest("hex"):null;
}
function dailyView(s, at=new Date()){
  const day = n => new Date(at.getFullYear(),at.getMonth(),at.getDate()+n).getTime();
  const start=day(0), end=day(1), next=day(2), p=s.proactive||{};
  const yesterdayStart=day(-1);
  const yesterday=dailyReport({...s,
    conversations:(s.conversations||[]).map(c=>({title:c.title,messages:(c.messages||[]).filter(m=>m.created && Date.parse(m.created)<start && Date.parse(m.created)>=yesterdayStart)})),
    roomGoals:(s.roomGoals||[]).filter(g=>Date.parse(g.completedAt||g.updatedAt)<start),
    primeGoals:(s.primeGoals||[]).filter(g=>new Date(g.updatedAt)>0 && new Date(g.updatedAt)<start),
    roomSkillRuns:(s.roomSkillRuns||[]).filter(r=>Date.parse(r.finishedAt)<start),
    notes:(s.notes||[]).filter(n=>Date.parse(n.updated)<start),
  },new Date(start-1));
  const overview=projectWorkOverview(s,{now:+at});
  const attention=overview.groups.find(g=>g.id==="attention");
  const chats=new Set((s.conversations||[]).filter(c=>!c.restoredFrom).map(c=>c.id));
  const tasks=[];
  const add=(title,kind,id,due)=>{
    tasks.push({title:briefText(title,"Review the original item."),kind,chatId:chats.has(id)?id:null,
      due:Number.isFinite(due)?new Date(due).toISOString():null});
  };
  for(const g of s.roomGoals||[]) if(g.status==="awaiting-approval")
    add("Approve room goal: "+g.objective,"Needs you",g.conversationId);
  for(const item of pendingApprovals(s)){
    const name=({"room-plan":"room plan","room-code-edit":"code change","project-note":"project note"})[item.type];
    add("Review a "+name,"Needs your approval",item.conversationId);
  }
  for(const row of attention.rows)
    add(row.title,row.status,row.conversationId);
  for(const c of s.conversations||[]){
    if(c.restoredFrom)continue;
    const sent=new Map((c.actionReceipts||[]).map(r=>[r.draftId,r.status]));
    const recent=(c.messages||[]).slice(-128);
    for(const m of recent)if(m.privateWork && m.followUpDraft && m.draftId && (!sent.has(m.draftId) || sent.get(m.draftId)==="rejected"))
      add("Review a draft in "+(c.title||"chat"),"Needs you",c.id);
    if([...sent.values()].some(status=>["sending","unknown","unconfirmed"].includes(status)))
      add("Check delivery before retrying in "+(c.title||"chat"),"Outcome unknown",c.id);
  }
  const seenTasks=new Set();
  for(const task of s.workspace?.tasks||[]){
    if(["done","completed","cancelled"].includes(task.status))continue;
    const due=eventDate(task.dueAt||task.dueDate);
    if(Number.isFinite(due) && due>+at+48*3600e3) continue;
    if(task.id && seenTasks.has(task.id)) continue;
    seenTasks.add(task.id);
    add(task.title,Number.isFinite(due)?due<+at?"Overdue":"Due soon":"Open task",task.conversationId,due);
  }
  tasks.sort((a,b)=>(a.due?Date.parse(a.due):Number.MAX_SAFE_INTEGER)-(b.due?Date.parse(b.due):Number.MAX_SAFE_INTEGER));
  const records=(s.connections?.records||[]).filter(r=>r.provenance?.provider==="googlecalendar");
  const calendarIncluded=selected(p).includes("googlecalendar");
  const events=new Map();
  if(calendarIncluded)for(const r of records)for(const item of r.data?.events||[]){
    const t=eventDate(item.start);
    if(!Number.isFinite(t)||t<start||t>=next||item.status==="cancelled")continue;
    const title=briefText(item.title,"Calendar event",80);
    events.set(String(item.id||title)+"|"+t,{title,when:new Date(t).toISOString(),label:/^\d{4}-\d\d-\d\d$/.test(item.start)?"All day":time(t),tomorrow:t>=end});
  }
  const calendar=[...events.values()].sort((a,b)=>a.when.localeCompare(b.when));
  const reminders=(p.followUps||[]).filter(f=>Date.parse(f.dueAt)<end && Object.entries(PROVIDERS).some(([key,name])=>
    selected(p).includes(key) && (f.source===name || (key==="googlecalendar" && f.source==="Calendar") || !f.source)))
    .sort((a,b)=>Date.parse(a.dueAt)-Date.parse(b.dueAt)).slice(0,5)
    .map(f=>({id:f.id,dueAt:f.dueAt,title:briefText(f.message),source:f.source}));
  const total=tasks.length+Math.max(0,attention.total-attention.rows.length);
  const deadline=tasks.find(t=>t.due)?.due;
  const summary=total?total+" "+(total===1?"item needs":"items need")+" review"+(deadline?" · Earliest due "+new Date(deadline).toLocaleString([], {weekday:"short",hour:"numeric",minute:"2-digit"}):"")+".":"No pending actions found in saved work.";
  const coverage=!calendarIncluded?"Calendar excluded.":records.length?"Calendar from saved records. Check the original for changes.":"No saved calendar records.";
  const lines=[summary];
  if(tasks.length)lines.push("","Waiting on you:",...tasks.slice(0,5).map(t=>"• "+t.title+(t.due?" · "+new Date(t.due).toLocaleString():"")));
  if(reminders.length)lines.push("","Follow-ups due today:",...reminders.map(f=>"• "+f.title));
  for(const tomorrow of [false,true]){
    const list=calendar.filter(e=>e.tomorrow===tomorrow);
    if(list.length)lines.push("",tomorrow?"Tomorrow on your calendar:":"Today on your calendar:",...list.slice(0,4).map(e=>"• "+e.label+" "+e.title));
  }
  if(yesterday.highlights.length)lines.push("","Yesterday: "+yesterday.headline+".",...yesterday.highlights.slice(0,3).map(t=>"• "+briefText(t,"Completed work")));
  lines.push("","Local snapshot · "+coverage);
  return {asOf:at.toISOString(),summary,coverage,total,tasks:tasks.slice(0,15),reminders,
    calendar:calendar.slice(0,12),highlights:yesterday.highlights.slice(0,3).map(t=>briefText(t,"Completed work")),
    message:lines.join("\n")};
}
module.exports={dailyView,briefText,approvalKey,PROVIDERS,selected};
