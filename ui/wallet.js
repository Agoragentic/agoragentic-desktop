// Settings → Wallet: connect your own wallet with WalletConnect (Desktop holds no keys), set what agents may spend
// with x402 pay-per-request (per payment and per month), try a paid address yourself, and see every payment.
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
const btn = (text, cls, fn) => { const b = el("button", cls || "btn", text); b.type = "button"; b.onclick = fn; return b; };
const usd = (v) => { const n = Number(v || 0); return "$" + (n && n < 0.01 ? n.toFixed(6).replace(/0+$/, "") : n.toFixed(2)); };
const short = (a) => (a ? a.slice(0, 6) + "…" + a.slice(-4) : "");

export async function mountWallet(host, app) {
  const status = el("p", "status"); status.setAttribute("role", "status");
  let renderVersion = 0;
  let pairingAttempt = 0;
  let pairingPhase = "idle";
  let pairingVisible = false;
  let pairingLink = null;
  let pairingMessage = null;
  let statusMessage = null;
  let activeRender = null;
  let renderAgain = false;
  let closed = false;
  let unsubscribe = null;
  let observer = null;
  let selectedNetwork = "eip155:8453";
  const setStatus = (message) => { statusMessage = message || ""; status.textContent = statusMessage; };
  async function renderOnce() {
    const version = ++renderVersion;
    const [funding, pay] = await Promise.all([app.walletFunding("snapshot"), app.payments("payments")]);
    if (!host.isConnected || version !== renderVersion) return;
    const w = funding.wallet;
    if (w.connected) { pairingPhase = "idle"; pairingVisible = false; pairingLink = null; pairingMessage = null; }
    else if (w.error && !w.pairing && pairingPhase === "awaiting") { pairingPhase = "idle"; pairingVisible = false; pairingLink = null; pairingMessage = null; }
    else if (w.error && !w.pairing && pairingPhase === "idle") { pairingVisible = false; pairingLink = null; pairingMessage = null; }
    const pairing = w.pairing || pairingVisible;
    host.replaceChildren(el("h2", "", "Wallet & agent funding"));
    host.append(el("p", "muted", "Funds stay in your wallet. A budget limits spending. Each payment still needs your wallet authorization."));
    host.append(el("p", "muted", "Marketplace paid execution · Availability not verified here. Connecting a wallet does not establish service availability."));
    if (w.error && pairingPhase === "idle") host.append(el("p", "status", w.error));

    // 1. Connect
    const conn = el("div", "settings-card");
    conn.append(el("h3", "", "Your wallet"));
    if (w.connected) {
      const row = el("div", "wallet-connected"); row.append(el("span", "wallet-dot"), el("strong", "", w.walletName + " · " + short(w.address)), el("span", "muted", w.chainName));
      conn.append(row, btn("Disconnect", "btn", async () => { await app.wallet("disconnect"); render(); }));
    } else {
      const qrBox = el("div", "wallet-qr");
      const cancel = btn("Cancel connection", "btn ghost small", async () => {
        pairingAttempt += 1;
        pairingPhase = "idle";
        pairingVisible = false;
        pairingLink = null;
        pairingMessage = null;
        statusMessage = null;
        try { await app.wallet("disconnect"); } catch (e) { setStatus(e.message || String(e)); }
        await render();
      });
      const network = el("select"); network.setAttribute("aria-label", "Coinbase wallet network");
      for (const [value, label] of [["eip155:8453", "Base"], ["eip155:84532", "Base Sepolia · test network"]]) {
        const option = el("option", "", label); option.value = value; network.append(option);
      }
      network.value = selectedNetwork;
      network.onchange = () => { if (pairingPhase === "idle") selectedNetwork = network.value; };
      network.disabled = pairing;
      const beginConnection = async (method, chain) => {
        const attempt = ++pairingAttempt;
        pairingPhase = "starting";
        pairingVisible = true;
        network.disabled = true;
        pairingLink = null;
        statusMessage = null;
        pairingMessage = method === "connectBrowser" ? "Continue in your browser with Coinbase. Keep the wallet page open after connecting." : "Pairing is pending. Cancel connection before changing WalletConnect project settings.";
        for (const control of conn.querySelectorAll("details input, details button")) control.disabled = true;
        try { await render(); } catch (e) {
          if (attempt === pairingAttempt) {
            pairingPhase = "idle"; pairingVisible = false; pairingLink = null; pairingMessage = null;
            setStatus(e.message || String(e));
            try { await render(); } catch {}
          }
          return;
        }
        if (attempt !== pairingAttempt || !pairingVisible) return;
        try {
          const { uri, qrSvg } = await app.wallet(method, chain ? { chain } : {});
          if (attempt !== pairingAttempt || !pairingVisible) return;
          pairingPhase = "awaiting";
          pairingLink = uri ? { uri, qrSvg } : null;
          if (method !== "connectBrowser") pairingMessage = null;
          await render();
        } catch (e) {
          if (attempt !== pairingAttempt) return;
          pairingPhase = "idle";
          pairingVisible = false;
          pairingLink = null;
          pairingMessage = null;
          setStatus(e.message || String(e));
          await render();
        }
      };
      const go = btn(pairing ? "Waiting for your wallet…" : "Other wallets · QR", "btn", () => beginConnection("connect"));
      const coinbase = btn("Coinbase / Base account", "btn primary", () => beginConnection("connectBrowser", network.value));
      function renderQr() {
        qrBox.replaceChildren();
        if (!pairingLink) return;
        const svg = pairingLink.qrSvg && new DOMParser().parseFromString(pairingLink.qrSvg, "image/svg+xml").documentElement;
        if (svg?.tagName === "svg") { svg.setAttribute("role", "img"); svg.setAttribute("aria-label", "Scan with your wallet app"); qrBox.append(document.importNode(svg, true)); }
        const uri = pairingLink.uri;
        const copy = btn("Copy link", "btn ghost small", async () => {
          if (!uri) { setStatus("Pairing link expired. Start a new connection."); await render(); return; }
          await navigator.clipboard.writeText(uri); pairingMessage = null; setStatus("Link copied: paste it into your wallet app."); await render();
        });
        qrBox.append(el("p", "muted", "Scan with your wallet app, or copy it into a desktop wallet. Approve the connection there."), copy);
      }
      go.disabled = pairing;
      coinbase.disabled = pairing;
      conn.append(el("p", "muted", "Coinbase uses its browser and passkey connection. Choose the network, then continue with your existing account. Other compatible wallets can scan a WalletConnect QR code."), network, coinbase, go, qrBox);
      conn.append(el("p", "muted", w.usingDefaultProjectId ? "WalletConnect is ready to use; no project setup is required." : "A custom WalletConnect project is configured."));
      renderQr();
      if (pairing) conn.append(cancel);
      const advanced = document.createElement("details");
      const summary = el("summary", "muted", "Advanced: use another WalletConnect project");
      const override = el("input"); override.placeholder = "32-character project ID"; override.setAttribute("aria-label", "WalletConnect project ID override"); override.autocomplete = "off";
      const save = btn(w.usingDefaultProjectId ? "Save override" : "Replace override", "btn ghost small", async () => { if (pairingVisible || pairingPhase !== "idle") return; try { await app.wallet("setProjectId", { projectId: override.value }); await render(); } catch (e) { setStatus(e.message); } });
      const clear = btn("Use Agoragentic default", "btn ghost small", async () => { if (pairingVisible || pairingPhase !== "idle") return; await app.wallet("setProjectId", { projectId: "" }); await render(); });
      override.disabled = pairing; save.disabled = pairing; clear.disabled = pairing;
      advanced.append(summary, el("p", "muted", "Only use a project you control. The ID is publishable; wallet session keys remain OS-encrypted."));
      if (pairing) advanced.append(el("p", "status", "Cancel the pending connection before changing WalletConnect project settings."));
      advanced.append(override, save, clear);
      conn.append(advanced);
    }
    host.append(conn);

    if (w.connected) {
      const funds = el("section", "settings-card wallet-funding");
      funds.append(el("h3", "", "1. Add funds to your wallet"), el("p", "muted", funding.note));
      const balance = el("p", "wallet-balance", funding.balance ? funding.balance.usdc + " USDC · observed " + new Date(funding.balance.at).toLocaleString() + " · block " + funding.balance.blockNumber : "Balance not checked yet");
      const qr = el("div", "wallet-qr");
      const amount = el("input"); amount.type = "text"; amount.inputMode = "decimal"; amount.placeholder = "Optional amount in USDC"; amount.setAttribute("aria-label", "Funding amount in USDC");
      const receive = btn("Show receive instructions", "btn primary", async () => {
        receive.disabled = true;
        try {
          const r = await app.walletFunding("receive", { amount: amount.value.trim() });
          qr.replaceChildren(el("strong", "", r.asset + " on " + r.network), el("code", "wallet-address", r.address));
          const svg = new DOMParser().parseFromString(r.qrSvg, "image/svg+xml").documentElement;
          if (svg.tagName === "svg") { svg.setAttribute("role", "img"); svg.setAttribute("aria-label", "Receive USDC on " + r.network); qr.append(document.importNode(svg, true)); }
          qr.append(btn("Copy receiving address", "btn", async () => { await navigator.clipboard.writeText(r.address); setStatus("Address copied. Select " + r.network + " and native USDC in the sending wallet."); }), el("p", "muted", r.notice));
          qr.append(el("p", "muted", "USDC token contract (not the receiving address): " + r.token));
        } catch (e) { setStatus(e.message); }
        finally { receive.disabled = false; }
      });
      const refresh = btn("Refresh balance", "btn", async () => {
        refresh.disabled = true; balance.textContent = "Checking the network…";
        try { const b = await app.walletFunding("refreshBalance"); balance.textContent = b.usdc + " USDC · observed " + new Date(b.at).toLocaleString() + " · block " + b.blockNumber; }
        catch (e) { balance.textContent = e.message + " Balance is unverified; try again later."; }
        finally { refresh.disabled = false; }
      });
      funds.append(balance, refresh, el("p", "muted", "Refresh sends your public wallet address to the Base network RPC provider. Its public endpoint is best effort. A balance is a point-in-time observation, not proof of a particular deposit or guaranteed funds for every agent."), amount, receive, qr);
      host.append(funds);
      const budgets = el("section", "settings-card");
      budgets.append(el("h3", "", "2. Give agents a spending budget"), el("p", "muted", "Each budget is tied to this wallet and network. It does not transfer or reserve funds on-chain. All agents also share the global limits below. Zero pauses spending."));
      for (const agent of funding.agents) {
        const card = el("div", "wallet-agent-budget");
        const matches = agent.budget?.chain === w.chain && agent.budget?.address?.toLowerCase() === w.address.toLowerCase();
        card.append(el("strong", "", agent.name), el("p", "muted", agent.canPay ? "Payment tool enabled · wallet approval required" : "Payment tool off · enable it in this agent’s settings when ready"));
        if (matches && Number.isFinite(pay.agentRemaining?.[agent.id])) {
          const remaining = pay.agentRemaining[agent.id];
          card.append(el("p", "muted", remaining.toFixed(6) + " USDC remaining this UTC month after shared limits and holds" +
            (remaining === 0 || !agent.budget.perPaymentUsd || !pay.limits.perPaymentUsd ? " · Spending paused" : "")));
        }
        if (agent.budget && !matches) card.append(el("p", "status", "Budget belongs to a different wallet or network. Review and save a new one."));
        const per = el("input"), month = el("input");
        for (const input of [per, month]) { input.type = "text"; input.inputMode = "decimal"; }
        per.value = matches ? agent.budget.perPaymentUsd : "0"; month.value = matches ? agent.budget.monthlyUsd : "0";
        per.setAttribute("aria-label", agent.name + " per-payment USDC limit"); month.setAttribute("aria-label", agent.name + " monthly USDC budget");
        const row = el("div", "wallet-limits");
        const p = el("label", "field", "Per payment (USDC)"); p.append(per);
        const m = el("label", "field", "Per UTC month (USDC)"); m.append(month);
        row.append(p, m, btn("Save " + agent.name + " budget", "btn", async () => {
          try { await app.walletFunding("setAgentBudget", { agentId: agent.id, perPaymentUsd: per.value.trim(), monthlyUsd: month.value.trim() }); setStatus("Budget saved. No funds moved and no tool permission changed. A record is in the agent’s chat if it has one."); await render(); }
          catch (e) { setStatus(e.message); }
        }));
        card.append(row); budgets.append(card);
      }
      host.append(budgets);
    }

    // 2. Limits
    const lim = el("div", "settings-card");
    lim.append(el("h3", "", "3. Global wallet limits"), el("p", "muted", "All agents and manual payments share these caps. Paid or held this month: " + usd(pay.spentThisMonth) + " of " + usd(pay.limits.monthlyUsd) + ". Uncertain payment outcomes remain held for review."));
    const per = el("input"); per.type = "number"; per.min = "0"; per.step = "0.000001"; per.value = pay.limits.perPaymentUsd; per.setAttribute("aria-label", "Most per payment, in USDC");
    const month = el("input"); month.type = "number"; month.min = "0"; month.step = "0.000001"; month.value = pay.limits.monthlyUsd; month.setAttribute("aria-label", "Most per month, in USDC");
    const lr = el("div", "wallet-limits");
    const f1 = el("label", "field", "Most per payment (USDC)"); f1.append(per); const f2 = el("label", "field", "Most per UTC month (USDC)"); f2.append(month);
    lr.append(f1, f2, btn("Save limits", "btn", async () => { try { await app.payments("setLimits", { perPaymentUsd: Number(per.value), monthlyUsd: Number(month.value) }); setStatus("Limits saved."); await render(); } catch (e) { setStatus(e.message); } }));
    lim.append(lr, el("p", "muted", "To let an agent pay, turn on \"Pay for web requests from your connected wallet\" in its settings on the Agents page."));
    host.append(lim);

    // 3. Try a paid address yourself
    if (w.connected) {
      const tryCard = el("div", "settings-card");
      const url = el("input"); url.placeholder = "https://… an address that charges per request"; url.setAttribute("aria-label", "Paid address");
      const out = el("div", "wallet-try-out");
      tryCard.append(el("h3", "", "Try a paid address"), el("p", "muted", "Check its price first; you pay only that, and your wallet app asks you to sign."), url, btn("Check price", "btn", async () => {
        out.replaceChildren(el("p", "muted", "Checking…"));
        try {
          const q = await app.payments("quote", { url: url.value.trim() });
          if (!q.quote) { out.replaceChildren(el("p", "", q.refused || ("No payment needed (it answered " + q.status + ")."))); return; }
          const quotedUrl = q.url;
          out.replaceChildren(el("p", "", "It costs " + usd(q.amountUsd) + " USDC on " + q.networkName + "."), el("p", "wallet-address", "From: " + (q.address || "No wallet connected")), el("p", "wallet-address", "To: " + q.payTo), el("p", "wallet-address", quotedUrl), btn("Pay " + usd(q.amountUsd), "btn primary", async () => {
            out.append(el("p", "muted", "Approve the payment in your wallet app…"));
            try { const r = await app.payments("payNow", { url: quotedUrl, payTo: q.payTo, network: q.network, amountUsd: q.amountUsd, address: q.address }); setStatus(r.refused || r.message || (r.paid > 0 ? "Provider reported payment: " + usd(r.paid) : "Payment outcome is not confirmed. Check the receipt before retrying.")); await render(); }
            catch (e) { setStatus(e.message + " Check the payment receipt before retrying."); await render(); }
          }));
        } catch (e) { out.replaceChildren(el("p", "status", e.message)); }
      }), out);
      host.append(tryCard);
    }

    // 4. Payments
    const list = el("div", "settings-card");
    list.append(el("h3", "", "Payment receipts"), el("p", "muted", "Unknown outcomes stay charged against the local budget. Do not retry them automatically. A provider-reported transaction is not an independent on-chain confirmation."));
    const receipts = [...pay.payments, ...(pay.reservations || [])].sort((a,b)=>String(b.at).localeCompare(String(a.at)));
    if (!receipts.length) list.append(el("p", "muted", "No payments yet."));
    for (const p of receipts) {
      const row = el("div", "wallet-payment");
      let host_ = p.url; try { host_ = new URL(p.url).host; } catch {}
      row.append(el("strong", "", usd(p.amountUsd)), el("span", "", host_), el("span", "muted", (p.agentName || "You") + " · " + new Date(p.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) + " · " + p.status));
      const detail = el("details"); detail.append(el("summary", "", "Receipt " + p.id));
      for (const text of ["Network: " + p.network, "From: " + (p.address || "not recorded"), "To: " + p.payTo, p.tx && "Provider-reported transaction: " + p.tx, p.resourceOutcome && "Resource request: " + p.resourceOutcome, p.error]) if (text) detail.append(el("p", "wallet-address", text));
      if (p.status === "unknown" || p.status === "submitted")
        row.append(el("p", "status", "Outcome unconfirmed. Review this receipt and your wallet activity before any retry."));
      row.append(detail);
      list.append(row);
    }
    status.textContent = statusMessage || pairingMessage || "";
    host.append(list, status);
  }
  async function render() {
    if (closed || !host.isConnected) return;
    if (activeRender) { renderAgain = true; return activeRender; }
    activeRender = (async () => {
      do {
        renderAgain = false;
        try { await renderOnce(); }
        catch (error) { if (!renderAgain || closed || !host.isConnected) throw error; }
      } while (renderAgain && !closed && host.isConnected);
    })();
    try { return await activeRender; }
    finally { activeRender = null; }
  }
  const close = () => {
    if (closed) return;
    closed = true;
    renderVersion++;
    renderAgain = false;
    unsubscribe?.();
    observer?.disconnect();
  };
  // A settings route can finish importing after navigation already detached
  // its host. Do not subscribe to wallet events or retain the app facade in
  // that case; there is no mounted panel to refresh.
  if (!host.isConnected) {
    close();
    return { close };
  }
  unsubscribe = app.onWallet?.(() => { if (!closed && host.isConnected) void render().catch(error => setStatus(error?.message || String(error))); });
  if (typeof MutationObserver === "function" && document.body) {
    observer = new MutationObserver(() => { if (!host.isConnected) close(); });
    observer.observe(document.body, { childList: true, subtree: true });
  }
  try { await render(); }
  catch (error) { close(); throw error; }
  return { close };
}
