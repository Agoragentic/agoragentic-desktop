// Settings → Phone: chat with Prime from Telegram (Nod). You make the bot and paste its token; one paired chat only.
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};
const btn = (text, cls, run) => { const b = el("button", cls, text); b.type = "button"; b.onclick = run; return b; };

export async function mountTelegram(host, app) {
  if (typeof app.telegram !== "function") { host.append(el("p", "muted", "Telegram is unavailable here.")); return; }
  const card = el("div", "settings-card telegram-card");
  const status = el("p", "status"); status.setAttribute("role", "status");
  host.append(card);
  let st, refresh = null;
  const act = async (fn) => { try { st = await fn(); status.textContent = ""; draw(); } catch (e) { status.textContent = e.message; } };
  function draw() {
    clearTimeout(refresh);
    card.replaceChildren(el("h3", "", "Telegram"), el("p", "muted", "Message Prime from your phone. Desktop checks Telegram for new messages while it's running; nothing on this PC is opened to the internet. Only the chat you pair can talk to it. Approvals still wait for you in Desktop."));
    if (!st.hasToken) {
      const steps = el("ol", "telegram-steps");
      steps.append(el("li", "", "In Telegram, open @BotFather and send /newbot. Pick any name."), el("li", "", "Copy the token it gives you and paste it here."));
      const form = el("form", "vault-form telegram-form");
      const token = Object.assign(el("input"), { type: "password", placeholder: "123456789:AA…", autocomplete: "off" }); token.setAttribute("aria-label", "Bot token");
      const save = el("button", "btn primary", "Connect"); save.type = "submit";
      form.append(token, save);
      form.onsubmit = (e) => { e.preventDefault(); void act(() => app.telegram("setToken", { token: token.value })); };
      card.append(steps, form, status);
      return;
    }
    const line = el("p", "");
    line.append(el("strong", "", "@" + (st.bot || "your bot")), document.createTextNode(st.paired ? " · paired with " + st.who : " · not paired yet"));
    card.append(line);
    if (st.pairing && !st.paired) {
      const code = el("div", "telegram-code");
      code.append(el("span", "muted", "Send this to @" + st.bot + " within 10 minutes:"), el("code", "", "/start " + st.pairing.code));
      card.append(code);
      refresh = setTimeout(() => void act(() => app.telegram("status")), 3000);
    }
    const sw = el("label", "desktop-toggle");
    const box = Object.assign(el("input"), { type: "checkbox", checked: st.enabled }); box.setAttribute("role", "switch");
    box.onchange = () => act(() => app.telegram("setEnabled", { enabled: box.checked }));
    sw.append(box, el("span", "", "Answer messages from Telegram"));
    const actions = el("div", "owner-memory-actions");
    actions.append(btn(st.paired ? "Pair a different chat" : "New pairing code", "btn ghost", () => act(() => app.telegram("pair"))), btn("Remove bot", "btn ghost", () => act(() => app.telegram("remove"))));
    const remote = el("label", "desktop-toggle");
    const remoteBox = Object.assign(el("input"), { type: "checkbox", checked: st.approvalReview === true }); remoteBox.setAttribute("role", "switch");
    remoteBox.onchange = () => act(() => app.telegram("setApprovalReview", { enabled: remoteBox.checked }));
    remote.append(remoteBox, el("span", "", "Review Prime’s browser clicks in this paired chat"));
    card.append(sw, remote, el("p", "muted", "Use /approvals to see the page and button for each eligible click. Use /approve or /deny with the request ID. Review forms, connector writes and payments in Desktop."), actions, status);
    if (st.error) card.append(el("p", "status", st.error));
  }
  await act(() => app.telegram("status"));
}
