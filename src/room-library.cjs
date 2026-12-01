"use strict";
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const id = (prefix) => prefix + "_" + crypto.randomUUID();
const now = () => new Date().toISOString();
const text = (value, max = 4000) => String(value || "").trim().slice(0, max);
const clone = (value) => JSON.parse(JSON.stringify(value));

function ensure(state) {
  state.roomLibrary ??= { rooms: [], folders: [], pages: [], activity: [] };
  for (const key of ["rooms", "folders", "pages", "activity"])
    if (!Array.isArray(state.roomLibrary[key])) state.roomLibrary[key] = [];
  state.workspace ??= {};
  state.workspace.agents ??= [];
  return state.roomLibrary;
}

function createRoomLibrary({ getState, updateState, pickDocument, working=()=>null }) {
  if (typeof getState !== "function" || typeof updateState !== "function")
    throw new TypeError("getState and updateState are required");
  const write = (fn) => updateState((state) => fn(ensure(state), state));
  const find = (items, key, value, label) => {
    const item = items.find((entry) => entry[key] === value);
    if (!item) throw new Error(label + " not found.");
    return item;
  };
  const log = (library, roomId, kind, title) => {
    library.activity.unshift({ id: id("activity"), roomId, kind, title: text(title, 160), at: now() });
    library.activity = library.activity.slice(0, 200);
  };
  return async function rpc(action, payload = {}) {
    const state = getState();
    const library = ensure(state);
    if (action === "working") return working(payload.conversationId);
    if (action === "snapshot") {
      const roomId = text(payload.roomId, 100);
      return clone({
        rooms: library.rooms,
        agents: require("./room-agents.cjs").assignPortraits(state.workspace.agents).filter(a=>a.id&&a.name).map(({id,name,goal,portrait,avatarSerial,avatarSeed,model})=>({id,name,goal,portrait,avatarSerial,avatarSeed,model:model||null})),
        folders: library.folders.filter((x) => !roomId || x.roomId === roomId),
        pages: library.pages.filter((x) => !roomId || x.roomId === roomId),
        activity: library.activity.filter((x) => !roomId || x.roomId === roomId).slice(0, 50),
      });
    }
    if (action === "createRoom") {
      const name = text(payload.name, 120);
      if (!name) throw new Error("Room name is required.");
      const owner = payload.ownerAgentId ? find(state.workspace.agents, "id", payload.ownerAgentId, "Registered agent") : state.workspace.agents[0];
      const ids=payload.memberAgentIds ?? [];
      if (!Array.isArray(ids) || ids.length>24) throw Error("Choose up to 24 room members.");
      for (const member of ids) find(state.workspace.agents,"id",member,"Registered agent");
      const memberAgentIds=[...new Set([...(owner?[owner.id]:[]),...ids])];
      const room = { id: id("room"), name, description: text(payload.description, 500), ownerAgentId: owner?.id || null, memberAgentIds, conversationIds: [], createdAt: now(), updatedAt: now() };
      const conversation = { id: id("conversation"), title: name, updated: now(), messages: [], roomId: room.id };
      room.conversationIds.push(conversation.id);
      write((target, root) => { target.rooms.unshift(room); root.conversations ??= []; root.conversations.unshift(conversation); log(target, room.id, "room.created", name); });
      return clone(room);
    }
    const room = payload.roomId ? find(library.rooms, "id", payload.roomId, "Room") : null;
    const canWrite = (targetRoom) => {
      if (!targetRoom) throw new Error("Room not found.");
      if (!payload.agentId || !(targetRoom.memberAgentIds || []).includes(payload.agentId))
        throw new Error("An agent member must authorize this room change.");
    };
    if (action === "addMember" || action === "removeMember") {
      if (!room) throw new Error("Room not found.");
      const agent = find(state.workspace.agents, "id", payload.agentId, "Registered agent");
      write((target, root) => {
        const current = find(target.rooms, "id", room.id, "Room");
        const members = new Set(current.memberAgentIds || []);
        action === "addMember" ? members.add(agent.id) : members.delete(agent.id);
        current.memberAgentIds = [...members]; current.updatedAt = now();
        log(target, room.id, "room.membership", action === "addMember" ? "Agent added" : "Agent removed");
      });
      return clone(find(getState().roomLibrary.rooms, "id", room.id, "Room"));
    }
    if (action === "linkConversation") {
      if (!room) throw new Error("Room not found.");
      const conversationId = text(payload.conversationId, 100);
      if (!conversationId) throw new Error("Conversation is required.");
      const chat=(state.conversations||[]).find(x=>x.id===conversationId);
      if(!chat)throw Error("Conversation not found.");
      if(chat.githubRepo || chat.agentInbox || (chat.roomId && chat.roomId!==room.id))
        throw Error("Choose an unassigned conversation without private repository or account sources.");
      write((target, root) => {
        const current = find(target.rooms, "id", room.id, "Room");
        if (!current.conversationIds.includes(conversationId)) current.conversationIds.push(conversationId);
        root.conversations ??= [];
        const conversation = root.conversations.find((item) => item.id === conversationId);
        if (conversation) conversation.roomId = room.id;
        current.updatedAt = now(); log(target, room.id, "conversation.linked", "Conversation linked");
      });
      return { roomId: room.id, conversationId };
    }
    if (action === "createFolder") {
      if (!room) throw new Error("Room not found.");
      const name = text(payload.name, 120);
      if (!name) throw new Error("Folder name is required.");
      const folder = { id: id("folder"), roomId: room.id, name, createdAt: now() };
      write((target) => { target.folders.unshift(folder); log(target, room.id, "folder.created", name); });
      return clone(folder);
    }
    if (action === "createPage" || action === "updatePage") {
      const targetRoom = action === "updatePage" ? library.rooms.find((x) => x.id === find(library.pages, "id", payload.pageId, "Page").roomId) : room;
      canWrite(targetRoom);
      if (action === "updatePage") {
        const page = find(library.pages, "id", payload.pageId, "Page");
        if (payload.expectedVersion !== undefined && Number(payload.expectedVersion) !== page.version)
          throw new Error("Page changed. Reload before saving.");
        const title = text(payload.title ?? page.title, 160);
        const body = text(payload.body ?? page.body);
        if (!title || !body) throw new Error("Page title and body are required.");
        const version = page.version + 1;
        const updated = { ...page, title, body, version, updatedAt: now(), versions: [...page.versions, { version, title, body, updatedAt: now() }].slice(-20) };
        write((target) => { Object.assign(find(target.pages, "id", page.id, "Page"), updated); log(target, page.roomId, "page.updated", title); });
        return clone(updated);
      }
      if (!room) throw new Error("Room not found.");
      const title = text(payload.title, 160), body = text(payload.body);
      if (!title || !body) throw new Error("Page title and body are required.");
      const page = { id: id("page"), roomId: room.id, folderId: text(payload.folderId, 100) || null, title, body, version: 1, versions: [{ version: 1, title, body, updatedAt: now() }], createdAt: now(), updatedAt: now(), source: "local" };
      write((target) => { target.pages.unshift(page); log(target, room.id, "page.created", title); });
      return clone(page);
    }
    if (action === "importDocument") {
      canWrite(room);
      if (typeof pickDocument !== "function") throw new Error("Document picker is unavailable.");
      const picked = await pickDocument();
      if (!picked) return { cancelled: true };
      const pickedPath = typeof picked === "string" ? picked : picked.path;
      const allowed = new Set([".md", ".txt", ".json", ".yaml", ".yml"]);
      let content = typeof picked === "string" ? "" : picked.content;
      if (pickedPath) {
        if (!allowed.has(path.extname(pickedPath).toLowerCase())) throw new Error("Choose a text, Markdown, JSON or YAML file.");
        const stat = fs.statSync(pickedPath);
        if (!stat.isFile() || stat.size > 512 * 1024) throw new Error("The selected file is too large.");
        content = fs.readFileSync(pickedPath, "utf8");
      }
      const title = text((typeof picked === "string" ? pickedPath : picked.name || pickedPath || "").split(/[\\/]/).pop(), 160) || "Imported document";
      const body = text(content, 4000);
      if (!body) throw new Error("The selected file has no readable text.");
      const page = { id: id("page"), roomId: room.id, folderId: null, title, body, version: 1, versions: [{ version: 1, title, body, updatedAt: now() }], createdAt: now(), updatedAt: now(), source: "local-import" };
      write((target) => { target.pages.unshift(page); log(target, room.id, "page.imported", title); });
      return clone(page);
    }
    if (action === "context") {
      const conversation = find(state.conversations || [], "id", payload.conversationId, "Conversation");
      if (!conversation.roomId) return { room: null, pages: [], citations: [] };
      const linked = find(library.rooms, "id", conversation.roomId, "Room");
      const pages = library.pages.filter((page) => page.roomId === linked.id).slice(0, 12).map((page) => ({ id: page.id, title: page.title, body: page.body.slice(0, 4000), version: page.version, source: page.source }));
      return clone({ room: { id: linked.id, name: linked.name }, pages, citations: pages.map((page) => ({ ref: "page:" + page.id, title: page.title, source: page.source })) });
    }
    if (action === "search") {
      const query = text(payload.query, 200).toLowerCase();
      return clone({ pages: library.pages.filter((x) => !payload.roomId || x.roomId === payload.roomId).filter((x) => !query || (x.title + " " + x.body).toLowerCase().includes(query)).slice(0, 30).map((x) => ({ id: x.id, roomId: x.roomId, title: x.title, excerpt: x.body.slice(0, 500), version: x.version, source: x.source })) });
    }
    if (action === "activity") return clone(library.activity.filter((x) => !payload.roomId || x.roomId === payload.roomId).slice(0, 50));
    throw new Error("Unknown room library action.");
  };
}
module.exports = { createRoomLibrary };
