const el = (tag, text = "", cls = "") => { const n=document.createElement(tag);n.textContent=text;if(cls)n.className=cls;return n; };
export async function mountMessagingGateways(root, app, agents = []) {
  const panel=el("details","","panel stack"), body=el("div","","stack"), status=el("p","","status");
  status.setAttribute("role","status");
  panel.append(el("summary","Messaging replies"),el("p","To ask for a reply, send a message like !agora Summarize this in the configured Slack or Discord channel. Only the configured owner can request replies. Replies use a separate channel conversation without private memory, Desktop tools or approval authority.","muted"),status,body);root.append(panel);
  async function render() {
    const snap=await app.messagingGateways("snapshot");if(!panel.isConnected)return;body.replaceChildren();
    for(const platform of ["slack","discord"]) {
      const label=platform==="slack"?"Slack":"Discord", row=snap.gateways[platform]||{}, card=el("article","","card stack");
      card.append(el("strong",label));
      const field=(name,tag="input")=>{const node=el(tag);node.setAttribute("aria-label",label+" "+name);const wrap=el("label",name,"stack");wrap.append(node);card.append(wrap);return node;};
      const channel=field("channel ID"),owner=field("owner ID"),agent=field("agent","select");
      channel.value=row.channelId||"";owner.value=row.ownerId||"";
      for(const a of agents){const option=el("option",a.name||a.id);option.value=a.id;agent.append(option);}if(row.agentId)agent.value=row.agentId;
      channel.disabled=owner.disabled=agent.disabled=Boolean(row.enabled);
      const modelNote=el("p","","muted");card.append(modelNote);
      const token=field("bot token");token.type="password";token.autocomplete="off";token.parentElement.hidden=Boolean(row.enabled);
      const tokenHint = el("small", "Enter your bot token each time you enable replies, including after stopping. You can reuse the same valid token.", "muted");
      tokenHint.id = platform + "-messaging-bot-token-hint";
      token.setAttribute("aria-describedby", tokenHint.id);
      token.parentElement.append(tokenHint);
      const confirm=el("input");confirm.type="checkbox";
      const consent=el("label","I confirm this owner, channel and model destination. Automatic replies are visible to channel readers.","muted");consent.prepend(confirm);consent.hidden=Boolean(row.enabled);card.append(consent);
      const enable=el("button","Enable replies","btn primary");enable.type="button";enable.hidden=Boolean(row.enabled);
      const selectedModel=()=>row.enabled?{model:row.replyModel}:snap.agentModels?.[agent.value];
      const refreshModel=()=>{const selected=selectedModel();modelNote.textContent=selected?.model?`${row.enabled?"Pinned model":"Reply model"}: ${selected.model.label||selected.model.model}. Destination: ${selected.model.destination||selected.model.provider}. Model readiness is checked when a reply runs.`:selected?.error||"No supported reply model is configured for this agent.";enable.disabled=!selected?.model;};
      agent.onchange=refreshModel;refreshModel();
      const action=async(button,run)=>{button.disabled=true;try{await run();await render();status.textContent="Settings updated.";}catch(error){status.textContent=error.message;}finally{button.disabled=false;}};
      enable.onclick=()=>action(enable,()=>app.messagingGateways("enable",{platform,channelId:channel.value,ownerId:owner.value,agentId:agent.value,replyModel:selectedModel()?.model,token:token.value,confirmOwnerChannel:confirm.checked}));
      const stop=el("button","Stop replies","btn");stop.type="button";stop.disabled=!row.enabled;stop.onclick=()=>action(stop,()=>app.messagingGateways("stop",{platform}));
      card.append(enable,stop,el("p",row.paused?"Paused. Check the channel and acknowledge unresolved outcomes below. Nothing will be resent automatically.":row.enabled?"Enabled. Checks run at most once a minute while Desktop is open and this computer is awake. Stop and re-enable to change the destination.":"Off. Enabling starts with new messages; earlier messages are not replayed.","muted"));
      if(row.lastError)card.append(el("p",row.lastError,"status"));
      if(row.pendingHistory)card.append(el("p","Collecting channel history before replying. This continues on the next check.","muted"));
      const receipts=(snap.receipts||[]).filter(r=>r.platform===platform),unresolved=receipts.filter(r=>r.state==="unknown");
      for(const receipt of unresolved){const item=el("div","","stack");item.append(el("span","Unconfirmed · source message "+receipt.messageId));const reconcile=el("button","Acknowledge without retry","btn");reconcile.type="button";reconcile.onclick=()=>action(reconcile,()=>app.messagingGateways("reconcile",{id:receipt.id,decision:"accept-unknown"}));item.append(reconcile);card.append(item);}
      const recent=receipts.filter(r=>r.state!=="unknown").slice(-5);card.append(el("p",recent.length?recent.map(r=>r.state+" · "+r.messageId).join("\n"):"No completed replies yet.","muted"));body.append(card);
    }
  }
  await render();
}
