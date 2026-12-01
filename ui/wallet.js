// Settings → Wallet: connect your own wallet with WalletConnect (Desktop holds no keys), set what agents may spend
// with x402 pay-per-request (per payment and per month), try a paid address yourself, and see every payment.
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
const btn = (text, cls, fn) => { const b = el("button", cls || "btn", text); b.type = "button"; b.onclick = fn; return b; };
const usd = (v) => { const n = Number(v || 0); return "$" + (n && n < 0.01 ? n.toFixed(4) : n.toFixed(2)); };
const short = (a) => (a ? a.slice(0, 6) + "…" + a.slice(-4) : "");

export async function mountWallet(host, app) {
  const status = el("p", "status"); status.setAttribute("role", "status");
  let qrFor = null;
  async function render() {
    const [w, pay] = await Promise.all([app.wallet("status"), app.payments("payments")]);
    host.replaceChildren(el("h2", "", "Wallet"));
    host.append(el("p", "muted", "Connect your own crypto wallet so agents can pay for web services that charge per request (x402, in USDC on Base). Desktop never holds your keys: every payment is checked against your limits and then approved by you in your wallet app."));

    // 1. Connect
    const conn = el("div", "settings-card");
    conn.append(el("h3", "", "Your wallet"));
    if (w.connected) {
      const row = el("div", "wallet-connected"); row.append(el("span", "wallet-dot"), el("strong", "", w.walletName + " · " + short(w.address)), el("span", "muted", w.chainName));
      conn.append(row, btn("Disconnect", "btn", async () => { await app.wallet("disconnect"); render(); }));
    } else {
      const id = el("input"); id.placeholder = "WalletConnect project ID"; id.setAttribute("aria-label", "WalletConnect project ID"); id.autocomplete = "off";
      conn.append(el("p", "muted", w.hasProjectId ? "Project ID saved. Connect with a wallet app (MetaMask, Coinbase Wallet, Rainbow and others)." : "First, create a free project at dashboard.reown.com and paste its project ID here. It's yours; Desktop only uses it to reach your wallet."));
      if (!w.hasProjectId) { const r = el("div", "row"); r.append(id, btn("Save", "btn", async () => { try { await app.wallet("setProjectId", { projectId: id.value }); render(); } catch (e) { status.textContent = e.message; } })); conn.append(r); }
      else {
        const qrBox = el("div", "wallet-qr");
        const go = btn(w.pairing ? "Waiting for your wallet…" : "Connect wallet", "btn primary", async () => {
          go.disabled = true;
          try {
            const { uri, qrSvg } = await app.wallet("connect"); qrFor = uri;
            qrBox.replaceChildren();
            const svg = qrSvg && new DOMParser().parseFromString(qrSvg, "image/svg+xml").documentElement;
            if (svg?.tagName === "svg") { svg.setAttribute("role", "img"); svg.setAttribute("aria-label", "Scan with your wallet app"); qrBox.append(document.importNode(svg, true)); }
            const copy = btn("Copy link", "btn ghost small", async () => { await navigator.clipboard.writeText(uri); status.textContent = "Link copied: paste it into your wallet app."; });
            qrBox.append(el("p", "muted", "Scan with your wallet app, or copy the link into a desktop wallet. Approve the connection there."), copy);
          } catch (e) { status.textContent = e.message; go.disabled = false; }
        });
        conn.append(go, qrBox, btn("Change project ID", "btn ghost small", async () => { await app.wallet("setProjectId", { projectId: "" }); render(); }));
      }
    }
    host.append(conn);

    // 2. Limits
    const lim = el("div", "settings-card");
    lim.append(el("h3", "", "Spending limits"), el("p", "muted", "Agents can't pay more than this, and a payment you didn't ask for in your own words waits for your approval. Spent this month: " + usd(pay.spentThisMonth) + " of " + usd(pay.limits.monthlyUsd) + "."));
    const per = el("input"); per.type = "number"; per.min = "0.01"; per.step = "0.01"; per.value = pay.limits.perPaymentUsd; per.setAttribute("aria-label", "Most per payment, in dollars");
    const month = el("input"); month.type = "number"; month.min = "1"; month.step = "1"; month.value = pay.limits.monthlyUsd; month.setAttribute("aria-label", "Most per month, in dollars");
    const lr = el("div", "wallet-limits");
    const f1 = el("label", "field", "Most per payment ($)"); f1.append(per); const f2 = el("label", "field", "Most per month ($)"); f2.append(month);
    lr.append(f1, f2, btn("Save limits", "btn", async () => { try { await app.payments("setLimits", { perPaymentUsd: Number(per.value), monthlyUsd: Number(month.value) }); status.textContent = "Limits saved."; render(); } catch (e) { status.textContent = e.message; } }));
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
          out.replaceChildren(el("p", "", "It costs " + usd(q.amountUsd) + " USDC on " + q.networkName + ", paid to " + short(q.payTo) + "."), btn("Pay " + usd(q.amountUsd), "btn primary", async () => {
            out.append(el("p", "muted", "Approve the payment in your wallet app…"));
            try { const r = await app.payments("payNow", { url: url.value.trim(), payTo: q.payTo, network: q.network, amountUsd: q.amountUsd }); out.replaceChildren(el("p", "", r.refused || ("Paid " + usd(r.paid) + ". It answered " + r.status + ".")), el("pre", "wallet-body", String(r.body || "").slice(0, 1200))); render(); }
            catch (e) { out.append(el("p", "status", e.message)); }
          }));
        } catch (e) { out.replaceChildren(el("p", "status", e.message)); }
      }), out);
      host.append(tryCard);
    }

    // 4. Payments
    const list = el("div", "settings-card");
    list.append(el("h3", "", "Payments"));
    if (!pay.payments.length) list.append(el("p", "muted", "No payments yet."));
    for (const p of pay.payments) {
      const row = el("div", "wallet-payment");
      let host_ = p.url; try { host_ = new URL(p.url).host; } catch {}
      row.append(el("strong", "", usd(p.amountUsd)), el("span", "", host_), el("span", "muted", (p.agentName || "") + " · " + new Date(p.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) + " · " + p.status + (p.tx ? " · " + short(p.tx) : "")));
      list.append(row);
    }
    host.append(list, status);
  }
  app.onWallet?.(() => { if (host.isConnected) render(); });
  await render();
}
