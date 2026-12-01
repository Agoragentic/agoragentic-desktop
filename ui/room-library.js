import { avatarElement } from "./avatar-gen.js";
const el = (tag, className, value) => { const node = document.createElement(tag); if (className) node.className = className; if (value !== undefined) node.textContent = value; return node; };
export async function mountRoomLibrary(root, app, { createAgent } = {}) {
  root.replaceChildren(el("h1", "", "Rooms and library"), el("p", "muted", "Local rooms keep conversations, agents and pages together on this computer."));
  const create = document.createElement("form"); create.className = "panel stack room-create";
  const content = el("div", "room-library-content"), status = el("p", "status"); root.append(create, content, status);
  let selected = "", snapshot = { rooms: [], pages: [], agents: [] };
  async function call(action, payload) { try { return await app.roomLibrary(action, payload); } catch (error) { status.textContent = error.message; return null; } }
  async function refresh() {
    snapshot = await app.roomLibrary("snapshot", selected ? { roomId: selected } : {}); content.replaceChildren();
    create.replaceChildren(el("h2", "", "Create a room"));
    const roomName = document.createElement("input"); roomName.name = "name"; roomName.required = true; roomName.placeholder = "Room name"; create.append(roomName);
    const memberPicker = el("div", "room-member-picker"); memberPicker.append(el("strong", "", "Choose agents"));
    for (const agent of snapshot.agents || []) {
      const label = el("label", "room-member-option"); const check = document.createElement("input"); check.type = "checkbox"; check.name = "memberAgentIds"; check.value = agent.id; check.checked = selected ? snapshot.rooms.find(room => room.id === selected)?.memberAgentIds?.includes(agent.id) : false;
      label.append(check, portrait(agent), el("span", "", agent.name)); memberPicker.append(label);
    }
    if (!(snapshot.agents || []).length) {
      // Room agents are made for rooms (each gets a portrait and a goal); make the first one right here.
      memberPicker.append(el("p", "muted empty-note", "A room needs agents to talk to. Make the first one: give it a name and what it should own."));
      if (createAgent) { const make = el("button", "btn", "Create an agent"); make.type = "button"; make.onclick = () => createAgent(refresh); memberPicker.append(make); }
    }
    create.append(memberPicker);
    const owner = document.createElement("select"); owner.name = "ownerAgentId"; owner.setAttribute("aria-label", "Room owner"); owner.append(new Option("Room owner", ""));
    for (const agent of snapshot.agents || []) owner.append(new Option(agent.name, agent.id));
    if ((snapshot.agents || []).length) create.append(owner);
    create.append(action("Create room", "btn primary"));
    const rooms = el("section", "panel stack"); rooms.append(el("h2", "", "Rooms"));
    for (const room of snapshot.rooms) {
      const card = el("article", "card room-card"); card.append(el("strong", "", room.name), el("p", "muted", room.memberAgentIds.length + " agents · " + room.conversationIds.length + " conversations"));
      const roster = el("div", "room-roster");
      for (const member of (room.members || room.memberAgents || []).length ? (room.members || room.memberAgents) : room.memberAgentIds.map(id => snapshot.agents.find(agent => agent.id === id)).filter(Boolean)) { const item = el("span", "room-roster-member"); item.append(portrait(member), el("span", "", member.name || member.agentName || "Agent")); roster.append(item); }
      if (roster.childElementCount) card.append(roster);
      const select = el("button", "btn", room.id === selected ? "Selected" : "Select"); select.onclick = () => { selected = room.id; refresh(); }; card.append(select);
      if (room.conversationIds.length) { const open = el("button", "btn", "Open conversation"); open.onclick = () => app.openChat?.(room.conversationIds[0]); card.append(open); }
      if (room.id === selected) {
        const member = document.createElement("form"); member.className = "row"; member.innerHTML = '<select name="agentId" aria-label="Room agent"></select><button class="btn">Add agent</button>';
        for (const agent of snapshot.agents) member.elements.agentId.append(new Option(agent.name, agent.id));
        member.onsubmit = async (event) => { event.preventDefault(); if (await call("addMember", { roomId: room.id, agentId: member.elements.agentId.value })) await refresh(); }; card.append(member);
      }
      rooms.append(card);
    }
    if (!snapshot.rooms.length) rooms.append(el("p", "muted empty-note", "No rooms yet. Name one above and pick its agents; its conversation opens in Messages."));
    const selectedRoom = snapshot.rooms.find((room) => room.id === selected);
    if (selectedRoom) {
      const pageForm = document.createElement("form"); pageForm.className = "panel stack"; pageForm.innerHTML = '<h2>New page</h2><input name="title" required placeholder="Page title"><textarea name="body" required rows="4" placeholder="Page contents"></textarea><button class="btn primary">Save page</button><button type="button" class="btn" data-import>Import text file</button>';
      pageForm.onsubmit = async (event) => { event.preventDefault(); if (await call("createPage", { roomId: selectedRoom.id, agentId: selectedRoom.ownerAgentId, title: pageForm.elements.title.value, body: pageForm.elements.body.value })) { pageForm.reset(); await refresh(); } };
      pageForm.querySelector("[data-import]").onclick = async () => { if (await call("importDocument", { roomId: selectedRoom.id, agentId: selectedRoom.ownerAgentId })) await refresh(); }; content.append(rooms, pageForm);
    } else content.append(rooms);
    const pages = el("section", "panel stack"); pages.append(el("h2", "", "Saved pages"));
    for (const page of snapshot.pages) {
      const form = document.createElement("form"); form.className = "card stack"; form.innerHTML = '<strong></strong><input name="title"><textarea name="body" rows="3"></textarea><button class="btn">Save new version</button>';
      form.querySelector("strong").textContent = page.title; form.elements.title.value = page.title; form.elements.body.value = page.body;
      form.onsubmit = async (event) => { event.preventDefault(); const room = snapshot.rooms.find((item) => item.id === page.roomId); if (await call("updatePage", { pageId: page.id, agentId: room?.ownerAgentId, expectedVersion: page.version, title: form.elements.title.value, body: form.elements.body.value })) await refresh(); }; pages.append(form);
    }
    if (!snapshot.pages.length) pages.append(el("p", "muted empty-note", selectedRoom ? "No saved pages yet. Add one with New page above, or import a document." : "No saved pages yet. Select a room to add pages its agents can read."));
    content.append(pages);
  }
  create.onsubmit = async (event) => { event.preventDefault(); const members = [...create.querySelectorAll('input[name="memberAgentIds"]:checked')].map(input => input.value); const room = await call("createRoom", { name: create.elements.name.value, memberAgentIds: members, ownerAgentId: create.elements.ownerAgentId.value || members[0] || undefined }); if (room) { selected = room.id; create.reset(); await refresh(); } };
  await refresh(); return { refresh };
}

function action(text, className) { const node = document.createElement("button"); node.type = "submit"; node.className = className; node.textContent = text; return node; }
function portrait(agent) { if (Number.isSafeInteger(agent?.avatarSeed) && agent.avatarSeed > 0) { const node = el("span", "agent-portrait generated-face"); node.append(avatarElement(agent.avatarSeed, agent.name)); node.setAttribute("aria-hidden", "true"); return node; } const value = Number.isInteger(agent?.portrait) && agent.portrait >= 0 && agent.portrait <= 5 ? agent.portrait : 0; const node = el("span", `agent-portrait portrait-${value}`, ""); node.setAttribute("aria-hidden", "true"); return node; }
