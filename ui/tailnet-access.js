function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function field(label, input) {
  const wrapper = element("label", label, "field");
  wrapper.append(input);
  return wrapper;
}
function button(label, primary = false) {
  const control = element("button", label, primary ? "btn primary" : "btn");
  control.type = "button";
  return control;
}
export async function mountTailnetAccess(container, app) {
  const panel = element("section", "", "tailnet-access stack");
  const headline = element("div", "", "page-head");
  headline.append(element("h1", "Agent peers"));
  const status = element("p", "Checking Tailscale…", "tailnet-status muted");
  const check = button("Refresh");
  headline.append(check);
  const setup = button("Set up Tailscale");
  const feedback = element("p", "", "status");
  feedback.setAttribute("role", "status");
  const offer = element("section", "", "panel stack");
  const offerRoom = element("select");
  const start = button("Offer room agent", true);
  const stop = button("Stop offer");
  const secret = element("input");
  secret.type = "password";
  secret.readOnly = true;
  const address = element("input");
  address.readOnly = true;
  const reveal = button("Show key");
  const offered = element("div", "", "stack");
  offered.append(field("Pairing address", address), field("Temporary pairing key", secret), reveal, stop);
  offer.append(element("h2", "Offer an agent"), element("p", "Choose the room whose lead agent will answer goals from a paired desktop.", "muted"),
    field("Room to offer", offerRoom), start, offered);
  const connectPanel = element("section", "", "panel stack");
  const originRoom = element("select");
  const peerName = element("input");
  peerName.maxLength = 80;
  peerName.placeholder = "Blackbox Prime";
  const url = element("input");
  url.placeholder = "http://100.64.0.1:12345";
  const token = element("input");
  token.type = "password";
  token.autocomplete = "off";
  const connect = button("Connect agent peer", true);
  const automatic = document.createElement("input");
  automatic.type = "checkbox";
  automatic.id = "tailnet-automatic";
  const links = element("div", "", "stack");
  connectPanel.append(element("h2", "Connect a peer"), element("p", "This room sends goal text to the paired agent. Enable automatic use for scheduled and source-triggered goals. Replies appear in chat and inform the final answer.", "muted"),
    field("Local room", originRoom), field("Peer name (optional)",peerName), field("Peer pairing address", url), field("Peer pairing key", token),
    field("Use this peer for scheduled and source-triggered goals", automatic), connect, links);
  panel.append(headline, status, setup, feedback, offer, connectPanel);
  container.replaceChildren(panel);
  let current = {}, busy = false;
  function controls() {
    start.disabled = busy || !current.signedIn || !offerRoom.value;
    connect.disabled = busy || !current.signedIn || !originRoom.value || !url.value.trim() || !token.value.trim();
    stop.disabled = check.disabled = setup.disabled = busy;
  }
  function show(state) {
    current = state;
    const rooms = state.rooms || [];
    status.textContent = !state.installed ? "Install Tailscale on both computers to connect agents." :
      !state.signedIn ? "Open Tailscale and sign in on this computer." :
      !rooms.length ? "Tailscale is connected. Create a room with an agent to pair it." :
      "Tailscale is connected. Pairings are encrypted and restored after Desktop restarts.";
    setup.hidden = state.installed && state.signedIn;
    for (const select of [offerRoom, originRoom]) {
      const previous = select.value;
      select.replaceChildren(new Option("Choose a room", ""));
      for (const room of rooms) select.append(new Option(room.name,room.id));
      if (rooms.some(room => room.id === previous)) select.value = previous;
    }
    if (state.sharing && state.roomId) offerRoom.value = state.roomId;
    offerRoom.disabled = Boolean(state.sharing);
    start.hidden = Boolean(state.sharing);
    offered.hidden = !state.sharing;
    address.value = state.offerUrl || "";
    secret.value = state.credential || "";
    secret.type = "password";
    reveal.textContent = "Show key";
    links.replaceChildren();
    for (const link of state.links || []) {
      const row = element("div", "", "tailnet-link row");
      const remove = button("Disconnect");
      row.append(element("span", (rooms.find(room => room.id === link.roomId)?.name || "Room") + " · " + (link.name ? link.name + " · " : "") + link.url +
        (link.allowAutomatic ? " · automatic goals enabled" : " · manual goals only")), remove);
      remove.onclick = () => perform(() => app.tailnet("disconnect", {id:link.id}));
      links.append(row);
    }
    controls();
  }
  async function perform(action, done) {
    if (busy) return;
    busy = true;
    feedback.textContent = "";
    controls();
    try { show(await action()); done?.(); }
    catch (error) { feedback.textContent = error.message; }
    finally { busy = false; controls(); }
  }
  for (const node of [offerRoom,originRoom,url,token,automatic]) node.addEventListener("input", controls);
  reveal.onclick = () => {
    secret.type = secret.type === "password" ? "text" : "password";
    reveal.textContent = secret.type === "password" ? "Show key" : "Hide key";
    if (secret.type === "text") { secret.focus(); secret.select(); }
  };
  check.onclick = () => perform(() => app.tailnet("snapshot"));
  setup.onclick = () => app.tailnet("setup").catch(error => { feedback.textContent = error.message; });
  start.onclick = () => perform(() => app.tailnet("start", {roomIds:[offerRoom.value]}));
  stop.onclick = () => perform(() => app.tailnet("stop"));
  connect.onclick = () => perform(() => app.tailnet("connect",{roomId:originRoom.value,url:url.value.trim(),token:token.value.trim(),name:peerName.value,allowAutomatic:automatic.checked}),
    () => { token.value = ""; url.value = ""; peerName.value = ""; });
  await perform(() => app.tailnet("snapshot"));
}
