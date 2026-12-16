"use strict";
const { randomUUID, createHash } = require("node:crypto");

const INTERVAL = 15 * 60 * 1000;
const ownerRepo = /^[a-z\d_.-]+\/[a-z\d_.-]+$/i;
const watchText = /^(?:please\s+)?(?:watch (?:this|this repo(?:sitory)?|it)|keep (?:watching|checking)(?: this(?: repo(?:sitory)?)?)?)[.!?]*$/i;
const stopText = /^(?:please\s+)?(?:unwatch(?: this)?|stop (?:watching|checking)(?: (?:this(?: repo(?:sitory)?)?|it))?)[.!?]*$/i;
const refreshText = /^(?:what(?:'s|’s| is) blocked(?: (?:here|now|in this repo(?:sitory)?))?|check (?:again|(?:for )?blockers)|refresh(?: the)? (?:brief|blockers))[.!?]*$/i;
function repoLink(value, fullName) {
  if (!ownerRepo.test(fullName) || typeof value !== "string") return false;
  try {
    const u = new URL(value);
    const parts = u.pathname.split("/").slice(1);
    return u.origin === "https://github.com" && !u.username && !u.password && !u.search && !u.hash &&
      parts.slice(0,2).join("/").toLowerCase() === fullName.toLowerCase() &&
      (parts.length === 2 || (["issues","pull","pulls"].includes(parts[2]) &&
        (parts.length === 3 || (parts.length === 4 && /^[1-9]\d*$/.test(parts[3])))));
  } catch { return false; }
}
function brief(scan) {
  const repo = scan.repository;
  const items = new Map();
  for (const f of scan.findings) {
    if (!repoLink(f.source?.ref, repo.fullName)) throw Error("GitHub returned an unexpected evidence link.");
    const key = f.source.ref;
    const line = "#" + f.number + " " + f.title + " — " + f.reason;
    items.set(key, {key, line, url:key, label:(f.type === "pull-request" ? "Pull request" : "Issue") + " #" + f.number});
  }
  const rows = [...items.values()].sort((a,b)=>a.key.localeCompare(b.key));
  const content = [repo.fullName, rows.length ? rows.map(i=>i.line).join("\n") : scan.summary, ...scan.limitations].filter(Boolean).join("\n\n");
  const sources = rows.map(({url,label})=>({url,label}));
  sources.push({url:"https://github.com/" + repo.fullName + "/issues", label:"Open issues"},
    {url:"https://github.com/" + repo.fullName + "/pulls", label:"Open pull requests"});
  const signature = createHash("sha256").update(JSON.stringify(rows.map(r=>[r.key,r.line]))).digest("hex");
  return {content, sources, rows, signature};
}
function createGithubRepoWatch({getState,updateState,source,openExternal,notify=()=>{},checkSources,now=Date.now}) {
  const listed = new Map();
  const busy = new Map();
  let timer = null, closed = false, ticking = false;
  const time = () => new Date(now()).toISOString();
  const getChat = (s,id) => {
    const chat=s.conversations.find(c=>c.id===id);
    if(!chat || chat.roomId || chat.agentInbox) throw Error("Choose a personal conversation for this repository.");
    return chat;
  };
  function append(chat, text, extra={}) {
    chat.updated=time();
    chat.messages.push({role:"assistant",content:text,created:chat.updated,...extra});
  }
  function guardAccount(actual, expected) {
    if (!actual?.id || String(actual.id)!==String(expected?.id)) throw Error("The linked GitHub account changed. Sign in and select the repository again.");
  }
  async function perform(id, fn, callerSignal) {
    if(closed) throw Error("Desktop is closing.");
    if(busy.has(id)) throw Error("This repository check is already in progress.");
    const controller=new AbortController(); busy.set(id,controller);
    const signal=callerSignal?AbortSignal.any([controller.signal,callerSignal]):controller.signal;
    try {signal.throwIfAborted();return await fn(signal);} finally {busy.delete(id);}
  }
  async function inspect(account,repo,signal) {
    guardAccount((await source.status()).account,account);
    signal.throwIfAborted();
    const [owner,name]=repo.fullName.split("/");
    const data=await source.inspect({id:repo.id,owner,name,expectedAccount:account,signal});
    signal.throwIfAborted();
    guardAccount(data.account,account);
    guardAccount((await source.status()).account,account);
    signal.throwIfAborted();
    if(String(data.repository?.id)!==String(repo.id) || data.repository.fullName.toLowerCase()!==repo.fullName.toLowerCase())
      throw Error("Repository identity changed. Pick the repository again.");
    return brief(data);
  }
  async function select(p) {
    const account=(await source.status()).account;
    const choice=listed.get(String(account?.id))?.get(Number(p.repoId));
    if(!choice || choice.fullName!==p.fullName) throw Error("Choose a repository from the signed-in account’s current list.");
    if(p.conversationId) getChat(getState(),p.conversationId);
    const id=p.conversationId||randomUUID();
    return perform(id,async signal=>{
      const result=await inspect(account,choice,signal);
      updateState(s=>{
        const chat=p.conversationId?getChat(s,id):{id,title:"New conversation",messages:[],updated:time()};
        if(!p.conversationId)s.conversations.push(chat);
        if(!chat.messages.length)chat.title=choice.fullName+" blockers";
        if(chat.workSources){delete chat.workSources;chat.messages=chat.messages.filter(m=>!m.privateWork);}
        chat.githubRepo={selectionId:randomUUID(),account:{id:account.id,login:account.login},repo:choice,signature:result.signature,rows:result.rows,lastCheckedAt:time(),watch:null};
        append(chat,result.content,{kind:"github-blocker-brief",githubRepoName:choice.fullName,githubSources:result.sources});
      });
      return {conversationId:id};
    });
  }
  function setWatch(id,enabled,text) {
    return updateState(s=>{
      const chat=getChat(s,id), current=chat.githubRepo;
      if(!current)throw Error("Choose a GitHub repository in this conversation first.");
      if(text)chat.messages.push({role:"user",content:text,created:time()});
      if(Boolean(current.watch?.enabled)!==enabled) {
        current.watch={id:randomUUID(),enabled,lastCheckedAt:current.lastCheckedAt,nextCheckAt:enabled?now()+INTERVAL:null,lastError:null,failures:0};
      }
      const message=enabled?"Watching "+current.repo.fullName+". I’ll check every 15 minutes while Desktop runs, check again when it reopens, and post changes here. Say “stop watching” to turn it off.":"Stopped watching "+current.repo.fullName+".";
      append(chat,message,{kind:"github-watch-status"});
      return chat;
    });
  }
  async function check(id,{background=false,text=null,combined=false,signal:callerSignal,manualRetry=false}={}) {
    const current=getChat(getState(),id).githubRepo;
    if(!current || (background && !current.watch?.enabled))return;
    const valid=(next)=>next?.selectionId===current.selectionId && (!background || (next.watch?.enabled && next.watch.id===current.watch.id));
    return perform(id,async signal=>{
      let result;
      try { result=await inspect(current.account,current.repo,signal); }
      catch(err) {
        if(!background || signal.aborted)throw err;
        // Manual attempts must not extend the scheduled backoff or post another failure.
        if(manualRetry)throw Error("Could not verify this repository. Check your GitHub connection and repository access.");
        const changed=updateState(s=>{
          const chat=getChat(s,id), next=chat.githubRepo;
          if(!valid(next))return false;
          const watch=next.watch;
          const message="Could not verify this repository. Check your GitHub connection and repository access. Desktop will retry.";
          const first=!watch.lastError;
          watch.lastError=message; watch.failures=(watch.failures||0)+1;
          watch.nextCheckAt=now()+Math.min(4*60*60*1000,INTERVAL*2**Math.min(4,watch.failures-1));
          if(first)append(chat,message,{kind:"github-watch-status"});
          return first;
        });
        if(changed)notify(id);
        return;
      }
      let checked=false,repoDelta=null;
      const chat=updateState(s=>{
        const chat=getChat(s,id), next=chat.githubRepo;
        if(!valid(next))return chat;
        checked=true;
        const changed=next.signature!==result.signature;
        const recovery=Boolean(next.watch?.lastError);
        if(text)chat.messages.push({role:"user",content:text,created:time()});
        if(combined) {
          const previous=new Map((next.rows||[]).map(row=>[row.key,row]));
          const added=result.rows.filter(row=>previous.get(row.key)?.line!==row.line);
          const dropped=[...previous.values()].filter(row=>!result.rows.some(now=>now.key===row.key));
          repoDelta={content:[...added.map(row=>row.line),...dropped.map(row=>row.label+" is no longer flagged.")].join("\n"),sources:[...added,...dropped].map(({url,label})=>({url,label}))};
        } else if(!background || changed) {
          const dropped=(next.rows||[]).filter(old=>!result.rows.some(row=>row.key===old.key));
          const previous=background && dropped.length ? "\n\nNo longer flagged in this scan: "+dropped.map(row=>row.label).join(", ")+".":"";
          append(chat,(background?"GitHub watch update\n\n":"")+result.content+previous,
            {kind:background?"github-watch-update":"github-blocker-brief",githubRepoName:next.repo.fullName,githubSources:[...result.sources,...(background?dropped.map(({url,label})=>({url,label:label+" · previous scan"})):[])]});
        }else if(recovery){append(chat,"GitHub checks have resumed. The blocker list is unchanged.",{kind:"github-watch-status"});}
        next.lastCheckedAt=time();next.rows=result.rows;next.signature=result.signature;
        if(next.watch?.enabled)Object.assign(next.watch,{lastCheckedAt:next.lastCheckedAt,nextCheckAt:now()+INTERVAL,lastError:null,failures:0});
        return chat;
      });
      if(background && checked){
        notify(id);
        if(checkSources && !manualRetry)await checkSources(id,{watchId:current.watch.id,signal});
      }
      return combined?repoDelta:chat;
    },callerSignal);
  }
  async function tick(startup=false) {
    if(closed||ticking)return;
    ticking=true;
    try {
      for(const c of getState().conversations) {
        if(closed)break;
        const w=c.githubRepo?.watch;
        if(w?.enabled && !busy.has(c.id) && ((startup&&!w.lastError)||w.nextCheckAt<=now())) {
          try{await check(c.id,{background:true});}catch{/* Retry on the next scheduled sweep. */}
        }
      }
    }finally{ticking=false;}
  }
  function start() {
    if(closed||timer)return;
    void tick(true).catch(()=>{});
    timer=setInterval(()=>void tick().catch(()=>{}),30000);
    timer.unref?.();
  }
  function close(){closed=true;clearInterval(timer);for(const c of busy.values())c.abort();}
  async function handleMessage(id,text,{signal}={}){
    signal?.throwIfAborted();
    if(stopText.test(text))return setWatch(id,false,text);
    if(watchText.test(text))return setWatch(id,true,text);
    if(refreshText.test(text))return check(id,{text,signal});
    return null;
  }
  async function rpc(action,p={}) {
    if(action==="status" || action==="snapshot"){
      const state=await source.status();
      const current=p.conversationId?getChat(getState(),p.conversationId).githubRepo:null;
      return {...state,selection:current?.repo||null,watch:current?.watch||null};
    }
    if(action==="signIn"){listed.clear();return source.signIn();}
    if(action==="cancelSignIn"){listed.clear();return source.cancelSignIn();}
    if(action==="list"){
      const page=Number(p.page||1);
      if(!Number.isSafeInteger(page)||page<1||page>1000)throw Error("Invalid repository page.");
      const data=await source.list({page});
      const key=String(data.account.id);
      if(page===1 || !listed.has(key))listed.set(key,new Map());
      const map=listed.get(key);
      const repos=data.repositories.map(({id,fullName,private:isPrivate})=>({id,fullName,private:Boolean(isPrivate)}));
      for(const repo of repos) map.set(repo.id,repo);
      return {page,repos,hasMore:data.hasMore};
    }
    if(action==="select")return select(p);
    if(action==="watch" || action==="unwatch"){setWatch(p.conversationId,action==="watch");return {conversationId:p.conversationId};}
    if(action==="retry"){
      const watch=getChat(getState(),p.conversationId).githubRepo?.watch;
      if(!watch?.enabled || !watch.lastError || !watch.id || watch.id!==p.watchId)
        throw Error("This watch no longer needs a retry. Refresh the conversation.");
      await check(p.conversationId,{background:true,manualRetry:true});
      return {conversationId:p.conversationId};
    }
    if(action==="openSource"){
      const chat=getChat(getState(),p.conversationId);
      if(!chat.messages.some(m=>m.githubRepoName && repoLink(p.url,m.githubRepoName) && m.githubSources?.some(link=>link.url===p.url)))
        throw Error("This link is not a GitHub source in this conversation.");
      await openExternal(p.url);return true;
    }
    throw Error("Unknown GitHub repository action.");
  }
  return {rpc,handleMessage,refreshForSources:(id,options)=>check(id,{...options,combined:true}),start,close,tick,hasActive:()=>getState().conversations.some(c=>c.githubRepo?.watch?.enabled)};
}
module.exports={createGithubRepoWatch,repoLink,INTERVAL};
