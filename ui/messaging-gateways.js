const el = (tag, text = "", cls = "") => { const n=document.createElement(tag);n.textContent=text;if(cls)n.className=cls;return n; };

export async function mountMessagingGateways(root, app, agents = []) {
  const panel=el("details","","panel stack"), body=el("div","","stack"), status=el("p","","status");
  status.setAttribute("role","status");
  panel.append(el("summary","Messaging replies"),el("p","To ask for a reply, send a message like !agora Summarize this in the configured Slack or Discord channel. Only the configured owner can request replies. Replies use a separate channel conversation without private memory, Desktop tools or approval authority.","muted"),status,body);
  root.append(panel);
  const cards=new Map();
  let disposed=false, queued=false, refreshing=null, revision=0, actionBusy=false, needsSnapshot=true;
  let unsubscribe=()=>{};
  const live=()=>!disposed&&panel.isConnected;
  function close() {
    if(disposed)return;
    disposed=true; queued=false; revision++; unsubscribe();
    for(const card of cards.values()){card.token.value="";card.confirm.checked=false;}
  }
  function report(error) { if(live())status.textContent=error.message; }

  // One snapshot reader owns all commits. A state event or action invalidates
  // an older read; actions wait for a fresh snapshot before becoming clickable.
  function refresh() {
    if(!live()){close();return Promise.resolve();}
    queued=true;
    if(actionBusy)return Promise.resolve();
    if(refreshing)return refreshing;
    refreshing=Promise.resolve().then(async()=>{
      while(queued&&live()&&!actionBusy){
        queued=false;
        const expected=revision;
        let snap;
        try { snap=await app.messagingGateways("snapshot"); }
        catch(error) {
          if(!live()){close();return;}
          if(actionBusy||expected!==revision){queued=true;continue;}
          throw error;
        }
        if(!live()){close();return;}
        if(actionBusy||expected!==revision){queued=true;continue;}
        for(const platform of ["slack","discord"]){
          if(!cards.has(platform))cards.set(platform,buildCard(platform));
          updateCard(cards.get(platform),snap);
        }
        needsSnapshot=false;
        for(const card of cards.values())updateControls(card);
      }
    }).finally(()=>{
      refreshing=null;
      if(queued&&!actionBusy&&live())void refresh().catch(report);
    });
    return refreshing;
  }

  async function action(card, operation, input) {
    if(!live()||actionBusy||needsSnapshot)return;
    actionBusy=true; needsSnapshot=true; revision++; queued=true; card.busy=true;
    for(const item of cards.values())updateControls(item);
    try {
      await app.messagingGateways(operation,input);
      if(!live())return;
      if(operation==="enable"||operation==="stop"){card.token.value="";card.confirm.checked=false;}
      status.textContent="Settings updated.";
    } catch(error) { report(error); }
    finally {
      actionBusy=false; card.busy=false; revision++;
      if(live()){
        try { await refresh(); } catch(error) { report(error); }
        if(live())for(const item of cards.values())updateControls(item);
      } else close();
    }
  }

  function selectedModel(card) {
    return card.row?.enabled?{model:card.row.replyModel}:card.snapshot?.agentModels?.[card.agent.value];
  }
  function updateControls(card) {
    const enabled=Boolean(card.row?.enabled),selected=selectedModel(card);
    card.channel.disabled=card.owner.disabled=card.agent.disabled=enabled||card.busy;
    card.token.disabled=card.confirm.disabled=card.busy;
    card.token.parentElement.hidden=card.consent.hidden=card.enable.hidden=enabled;
    card.enable.disabled=actionBusy||needsSnapshot||!selected?.model;
    card.stop.disabled=actionBusy||needsSnapshot||!enabled;
    for(const item of card.unresolved.values())item.button.disabled=actionBusy||needsSnapshot;
    card.modelNote.textContent=selected?.model?`${enabled?"Pinned model":"Reply model"}: ${selected.model.label||selected.model.model}. Destination: ${selected.model.destination||selected.model.provider}. Model readiness is checked when a reply runs.`:selected?.error||"No supported reply model is configured for this agent.";
  }

  function timestamp(value) {
    if (Number.isFinite(value)) return new Date(value).getTime();
    if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return Date.parse(value);
    return NaN;
  }

  function when(value) {
    const ms = timestamp(value);
    return Number.isFinite(ms) ? new Date(ms).toLocaleString() : "";
  }

  function receiptTime(receipt) {
    const ms = timestamp(receipt.completedAt ?? receipt.at);
    return Number.isFinite(ms) ? ms : -Infinity;
  }

  function origin(receipt) {
    const channel = receipt.channelId ? "Channel " + receipt.channelId : "Channel unknown";
    return (receipt.currentConfiguration ? "" : "Earlier setup · ") + channel + " · source message " + receipt.messageId;
  }

  function describeReceipt(receipt) {
    const stage = receipt.progress?.stage;
    const labels = {"resource-wait":"Waiting for resources","model-request":"Preparing model response",sending:"Sending reply"};
    let result = "Delivery unconfirmed";
    if (receipt.state === "completed" && receipt.providerMessageId) result = "Delivered · answer unverified";
    if (receipt.state === "skipped") result = "Acknowledged without retry";
    if (receipt.state === "reserved") result = labels[stage] || "Work in progress";
    const time = when(receipt.state === "completed" ? receipt.completedAt : receipt.at);
    return origin(receipt) + " · " + result + (time ? " · " + (receipt.state === "completed" ? "" : "started ") + time : "");
  }

  function buildCard(platform) {
    const label=platform==="slack"?"Slack":"Discord",node=el("article","","card stack");
    node.append(el("strong",label));
    const field=(name,tag="input")=>{const input=el(tag);input.setAttribute("aria-label",label+" "+name);const wrap=el("label",name,"stack");wrap.append(input);node.append(wrap);return input;};
    const channel=field("channel ID"),owner=field("owner ID"),agent=field("agent","select");
    for(const a of agents){const option=el("option",a.name||a.id);option.value=a.id;agent.append(option);}
    const modelNote=el("p","","muted");node.append(modelNote);
    const token=field("bot token");token.type="password";token.autocomplete="off";
    const tokenHint=el("small","Enter your bot token each time you enable replies, including after stopping. You can reuse the same valid token.","muted");
    tokenHint.id=platform+"-messaging-bot-token-hint";token.setAttribute("aria-describedby",tokenHint.id);token.parentElement.append(tokenHint);
    const confirm=el("input");confirm.type="checkbox";confirm.setAttribute("aria-label",label+" destination confirmation");
    const consent=el("label","I confirm this owner, channel and model destination. Automatic replies are visible to channel readers.","muted");consent.prepend(confirm);node.append(consent);
    const enable=el("button","Enable replies","btn primary"),stop=el("button","Stop replies","btn");enable.type=stop.type="button";
    const note=el("p","","muted"),lastError=el("p","","status"),history=el("p","Collecting channel history before replying. This continues on the next check.","muted");
    const evidence=el("p","","muted"),unresolvedHost=el("div","","stack"),receipts=el("div","","stack");
    node.append(enable,stop,note,evidence,lastError,history,unresolvedHost,receipts);body.append(node);
    const card={platform,channel,owner,agent,modelNote,token,confirm,consent,enable,stop,note,evidence,lastError,history,unresolvedHost,receipts,unresolved:new Map(),row:null,snapshot:null,busy:false};
    agent.onchange=()=>updateControls(card);
    enable.onclick=()=>action(card,"enable",{platform,channelId:channel.value,ownerId:owner.value,agentId:agent.value,replyModel:selectedModel(card)?.model,token:token.value,confirmOwnerChannel:confirm.checked});
    stop.onclick=()=>action(card,"stop",{platform});
    return card;
  }

  function updateCard(card,snap) {
    const row=snap.gateways[card.platform]||{},enabled=Boolean(row.enabled),previous=card.row;
    // Disabled forms are user drafts. Background ledger updates never replace
    // their values, options, DOM nodes, focus or selection.
    if(!previous||enabled||previous.enabled){
      card.channel.value=row.channelId||"";card.owner.value=row.ownerId||"";
      if(row.agentId)card.agent.value=row.agentId;
    }
    if(enabled||previous?.enabled){card.token.value="";card.confirm.checked=false;}
    card.row=row;card.snapshot=snap;
    card.note.textContent=row.paused?"Paused. Check the channel and acknowledge unresolved outcomes below. Nothing will be resent automatically.":enabled?"Enabled. Checks run at most once a minute while Desktop is open and this computer is awake. Stop and re-enable to change the destination.":"Off. Enabling starts with new messages; earlier messages are not replayed.";
    const lastRead=when(row.lastReadAt);
    const operation=row.lastReadKind==="baseline"?"Setup read":"Last successful channel check";
    card.evidence.textContent=!enabled?"":lastRead
      ? operation+" · Channel "+row.channelId+" · "+lastRead
      : "No successful channel read recorded for this setup.";
    card.evidence.hidden=!enabled;
    card.lastError.textContent=enabled&&row.lastError||"";
    card.lastError.hidden=!card.lastError.textContent;
    card.history.hidden=!row.pendingHistory;
    card.history.textContent=enabled&&!row.paused
      ? "Collecting channel history before replying. This continues on the next check."
      : "Collecting channel history is paused.";
    const receipts=(snap.receipts||[]).filter(r=>r.platform===card.platform),unknown=receipts.filter(r=>r.state==="unknown");
    const ids=new Set(unknown.map(receipt=>receipt.id));
    for(const [id,item] of card.unresolved)if(!ids.has(id)){item.node.remove();card.unresolved.delete(id);}
    for(const receipt of unknown){
      let item=card.unresolved.get(receipt.id);
      if(!item){
        const node=el("div","","stack"),text=el("span"),button=el("button","Acknowledge without retry","btn");button.type="button";
        button.onclick=()=>action(card,"reconcile",{id:receipt.id,decision:"accept-unknown"});
        node.append(text,button);card.unresolvedHost.append(node);item={node,text,button};card.unresolved.set(receipt.id,item);
      }
      const stage=receipt.failureStage||receipt.progress?.stage;
      const labels={"resource-wait":"Waiting for resources","model-request":"Preparing model response",sending:"Sending reply"};
      const reason=receipt.progress?.reasonCode;
      item.text.textContent="Unconfirmed · "+origin(receipt)+(stage?" · "+(labels[stage]||"Work in progress"):"")+(reason?" ("+reason.replaceAll("-"," ")+")":"");
    }
    const recent=receipts.filter(r=>r.state!=="unknown")
      .sort((a,b)=>receiptTime(b)-receiptTime(a)).slice(0,5);
    const lines=recent.length?recent.map(describeReceipt):["No completed replies yet."];
    card.receipts.replaceChildren(...lines.map(text=>el("p",text,"muted")));
  }

  if(typeof app.onState==="function")unsubscribe=app.onState(()=>{revision++;void refresh().catch(report);})||(()=>{});
  try { await refresh(); } catch(error) { close();throw error; }
  return {refresh,close};
}
