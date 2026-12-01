"use strict";
const API = "https://api.github.com/";
const MAX_PAGE = 50;
const MAX_PRS = 6;
const MAX_BYTES = 4 * 1024 * 1024;
const labelPattern = /^(?:blocked|blocker|(?:status|state)\s*[:/]\s*blocked)$/i;
const clean = value => String(value ?? "").replace(/\s+/g, " ").trim();

function positiveId(value) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1) throw Error("A valid GitHub repository id or item number is required.");
  return id;
}
function repoName(value) {
  if (typeof value !== "string" || !/^[a-z0-9-]+\/[a-z0-9_.-]+$/i.test(value) || [".",".."].includes(value.split("/")[1])) throw Error("Invalid GitHub repository name.");
  return value;
}
function mapRepo(row) {
  const fullName = repoName(row.full_name);
  const url = "https://github.com/" + fullName;
  if (typeof row.html_url !== "string" || row.html_url.toLowerCase() !== url.toLowerCase()) throw Error("Unexpected GitHub repository link.");
  return {id:positiveId(row.id),fullName,private:Boolean(row.private),url};
}
function reasonFor(row) {
  const dependencyCount = row.issue_dependencies_summary?.blocked_by;
  if (Number.isSafeInteger(dependencyCount) && dependencyCount > 0)
    return "GitHub lists " + dependencyCount + " open blocking dependenc" + (dependencyCount === 1 ? "y." : "ies.");
  const label = row.labels?.find(l => typeof l?.name === "string" && labelPattern.test(l.name.trim()));
  if (label) return "Labeled “" + clean(label.name) + "” on GitHub.";
  // Only an explicit declaration at the start of a title or a status line is evidence.
  const lines = [row.title, ...String(row.body || "").split(/\r?\n/).slice(0,60)];
  for (const text of lines) {
    const line = clean(text);
    const declaration = /^(?:(?:status\s*:\s*|(?:this(?: issue| PR| task)?|we|I)\s+(?:is|are|am|remains?)\s+))?(?:blocked (?:by|until|pending)|waiting (?:on|for)|cannot proceed (?:until|without))\s+\S/i.test(line);
    if (declaration && !/[?<>\[\]]/.test(line) && !/\b(?:not|no longer|never|example|placeholder|if applicable)\b/i.test(line))
      return "Reported in the item: “" + line.slice(0,180) + "”.";
  }
  return "";
}
async function readJson(fetchImpl, route, token, signal) {
  const timeout = AbortSignal.timeout(20000);
  const response = await fetchImpl(API + route, {
    method:"GET", redirect:"error", signal:signal ? AbortSignal.any([signal,timeout]) : timeout,
    headers:{Authorization:"Bearer " + token, Accept:"application/vnd.github+json","User-Agent":"Agoragentic-Desktop"},
  });
  if (!response.ok) throw Error("GitHub returned HTTP " + response.status + ". Check repository access and rate limits.");
  let text;
  if (response.body?.getReader) {
    const reader=response.body.getReader(), chunks=[];
    let size=0;
    try {
      for (;;) {
        const {done,value}=await reader.read();
        if(done)break;
        size+=value.byteLength;
        if(size>MAX_BYTES){await reader.cancel();throw Error("GitHub response exceeded 4 MiB.");}
        chunks.push(Buffer.from(value));
      }
    }finally{reader.releaseLock();}
    text=Buffer.concat(chunks).toString("utf8");
  }else{text=await response.text();if(Buffer.byteLength(text)>MAX_BYTES)throw Error("GitHub response exceeded 4 MiB.");}
  try{return JSON.parse(text);}catch{throw Error("GitHub returned invalid JSON.");}
}
function createGithubRepoSource({getToken,nativeAccounts,fetchImpl=fetch,expectedAccount}={}) {
  async function session(signal,expected=expectedAccount) {
    const useCli=nativeAccounts?.cliLinked?.() === true;
    const token=useCli ? null : await getToken?.();
    if(!useCli && !token)throw Error("Sign in to GitHub to check this repository.");
    const read=route=>useCli ? nativeAccounts.githubApi(route,signal) : readJson(fetchImpl,route,token,signal);
    const user=await read("user");
    const account={id:positiveId(user.id),login:clean(user.login)};
    if(!account.login || (expected && Number(expected.id)!==account.id))throw Error("The connected GitHub account changed. Reconnect it.");
    return {read,account};
  }
  async function list({page=1,perPage=25,signal}={}) {
    if(!Number.isInteger(page)||page<1||page>1000||!Number.isInteger(perPage)||perPage<1||perPage>MAX_PAGE)throw Error("Invalid GitHub repository page.");
    const {account,read}=await session(signal);
    const rows=await read("user/repos?sort=updated&direction=desc&per_page="+perPage+"&page="+page);
    if(!Array.isArray(rows))throw Error("GitHub returned an invalid repository list.");
    return {account,page,repositories:rows.map(mapRepo),hasMore:rows.length===perPage && page<1000};
  }
  async function inspect(input) {
    const id=positiveId(input?.id ?? input?.repoId);
    const fullName=repoName(input.fullName || input.owner+"/"+input.name);
    const {account,read}=await session(input.signal,input.expectedAccount || input.account || expectedAccount);
    const route="repos/"+fullName;
    const repo=mapRepo(await read(route));
    if(repo.id!==id || repo.fullName.toLowerCase()!==fullName.toLowerCase())throw Error("The selected repository identity changed.");
    const [issues,pulls]=await Promise.all([read(route+"/issues?state=open&per_page=50"),read(route+"/pulls?state=open&per_page=50")]);
    if(!Array.isArray(issues)||!Array.isArray(pulls))throw Error("GitHub returned an incomplete blocker scan.");
    const items=new Map();
    function collect(row,isPr) {
      const number=positiveId(row.number),type=isPr ? "pull-request" : "issue";
      const ref=repo.url+"/"+(isPr?"pull":"issues")+"/"+number;
      if(typeof row.html_url!=="string" || row.html_url.toLowerCase()!==ref.toLowerCase())throw Error("GitHub returned an unexpected item link.");
      const previous=items.get(number);
      const reason=reasonFor(row) || previous?.reason || "";
      items.set(number,{number,type,title:clean(row.title).slice(0,220),reason,source:{ref,title:type+" #"+number}});
    }
    for(const row of issues)collect(row,Boolean(row.pull_request));
    for(const row of pulls)collect(row,true);
    const sampled=pulls.filter(row=>!row.draft).slice(0,MAX_PRS);
    const details=await Promise.all(sampled.map(row=>read(route+"/pulls/"+positiveId(row.number))));
    let pending=0;
    for(let i=0;i<details.length;i++){
      const detail=details[i], item=items.get(sampled[i].number);
      if(detail?.number!==item.number || (detail.html_url && detail.html_url.toLowerCase()!==item.source.ref.toLowerCase()))throw Error("GitHub returned a different pull request.");
      let reason="";
      if(detail.mergeable===false || detail.mergeable_state==="dirty")reason="GitHub reports merge conflicts.";
      else if(detail.mergeable_state==="blocked")reason="GitHub reports an unmet merge requirement.";
      else if(detail.mergeable==null || detail.mergeable_state==="unknown")pending++;
      if(reason)item.reason=[item.reason,reason].filter(Boolean).join(" ");
    }
    const findings=[...items.values()].filter(row=>row.reason);
    const limitations=["Checked "+items.size+" distinct open items from the first 50 open issue-list entries and 50 open pull requests, plus merge state for "+sampled.length+" of up to 6 non-draft PRs."+(pending?" GitHub had not calculated mergeability for "+pending+".":"")];
    return {account,repository:repo,findings,blocked:findings.length>0,complete:false,coverage:limitations[0],limitations,
      summary:findings.length?findings.length+" flagged items.":"No explicit blocker signal was found in the checked GitHub results."};
  }
  async function activity({repoId,fullName,expectedAccount,signal}){
    const name=repoName(fullName),route="repos/"+name;
    const {read}=await session(signal,expectedAccount);
    const raw=await read(route),repo=mapRepo(raw);
    if(repo.id!==positiveId(repoId) || repo.fullName.toLowerCase()!==name.toLowerCase())throw Error("The linked GitHub repository changed.");
    const rows=await read(route+"/issues?state=all&sort=updated&direction=desc&per_page=30");
    if(!Array.isArray(rows))throw Error("GitHub did not return the recent issues and pull requests.");
    const items=rows.slice(0,30).map(row=>({id:positiveId(row.id),number:positiveId(row.number),title:clean(row.title).slice(0,300),
      state:row.state,updatedAt:row.updated_at,comments:Number(row.comments)||0,type:row.pull_request?"pull-request":"issue",
      source:repo.url+"/"+(row.pull_request?"pull":"issues")+"/"+positiveId(row.number)}));
    return {pushedAt:raw.pushed_at||null,defaultBranch:raw.default_branch||"",items};
  }
  async function itemIdentity(input,read) {
    const fullName=repoName(input.fullName),number=positiveId(input.number);
    const repository=mapRepo(await read("repos/"+fullName));
    if(repository.id!==positiveId(input.repoId) || repository.fullName.toLowerCase()!==fullName.toLowerCase())throw Error("The selected GitHub repository changed.");
    const item=await read("repos/"+fullName+"/issues/"+number);
    const valid=["issues","pull"].some(type=>String(item.html_url).toLowerCase()===("https://github.com/"+fullName+"/"+type+"/"+number).toLowerCase());
    if(!valid || item.number!==number)throw Error("GitHub returned a different issue or pull request.");
    return {id:positiveId(item.id),title:clean(item.title),url:item.html_url,number,fullName};
  }
  async function target(input){
    const {account,read}=await session(input.signal,input.expectedAccount);
    return {...await itemIdentity(input,read),account};
  }
  async function comment(input){
    if(!input.expectedAccount?.id || typeof input.beforeDispatch!=="function" || typeof input.body!=="string" || !input.body.trim() || input.body.length>12000)throw Error("An approved GitHub comment is required.");
    const token=nativeAccounts?.cliLinked?.() ? await nativeAccounts.githubApprovalToken(input.expectedAccount,input.signal) : await getToken?.();
    if(!token)throw Error("Sign in to GitHub to apply this change.");
    const read=route=>readJson(fetchImpl,route,token,input.signal);
    const user=await read("user");
    if(positiveId(user.id)!==Number(input.expectedAccount.id))throw Error("The signed-in GitHub account changed.");
    const item=await itemIdentity(input,read);
    if(item.id!==input.itemId || item.title!==input.expectedTitle || item.url!==input.itemUrl)throw Error("The GitHub item changed. Prepare a fresh preview.");
    const route="repos/"+item.fullName+"/issues/"+item.number+"/comments";
    const options={method:"POST",redirect:"error",headers:{Authorization:"Bearer "+token,Accept:"application/vnd.github+json","Content-Type":"application/json","User-Agent":"Agoragentic-Desktop"},
      body:JSON.stringify({body:input.body}),signal:AbortSignal.any([AbortSignal.timeout(20000),...(input.signal?[input.signal]:[])])};
    input.beforeDispatch();
    const response=await fetchImpl(API+route,options);
    if(!response.ok){const error=Error("GitHub returned HTTP "+response.status);error.definitelyRejected=[400,401,403,404,422].includes(response.status);throw error;}
    const result=await response.json(),remoteId=positiveId(result.id);
    if(result.html_url.toLowerCase()!==(item.url+"#issuecomment-"+remoteId).toLowerCase() || result.body!==input.body)throw Error("GitHub did not confirm the reviewed comment.");
    return {remoteId:String(remoteId),url:result.html_url};
  }
  const nativeRpc=action=>nativeAccounts.rpc(action,{provider:"github"});
  async function status() {
    const raw=await nativeRpc("status");
    return {account:raw.connected && raw.account ? {id:raw.account.id,login:raw.account.login} : null,
      authPending:raw.status==="pending",authMessage:raw.error || (raw.status==="pending"?"Waiting for GitHub sign-in…":""),userCode:raw.userCode||null};
  }
  return {list,inspect,activity,target,comment,status,signIn:()=>nativeRpc("connect"),cancelSignIn:()=>nativeRpc("cancel")};
}
module.exports={createGithubRepoSource,mapRepo,isBlocked:row=>Boolean(reasonFor(row))};
