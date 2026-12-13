"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const MAX_TITLE = 160;
const MAX_BODY = 120000;
const cleanTitle = value => String(value ?? "").replace(/[\u0000-\u001f<>:"/\\|?*]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_TITLE) || "Agoragentic report";
const cleanId = value => typeof value === "string" && value.length > 0 && value.length <= 200 ? value : null;

function createChatReports({ readState, updateState, chooseLocation, showItemInFolder = () => {} } = {}) {
  if (typeof readState !== "function" || typeof updateState !== "function" || typeof chooseLocation !== "function")
    throw Error("Chat report storage is unavailable.");

  function conversation(state, id) {
    const conversationId = cleanId(id);
    const row = conversationId && state.conversations?.find(item => item.id === conversationId);
    if (!row || row.restoredFrom) throw Error("Choose a writable conversation.");
    return row;
  }

  function sourceMessage(state, input) {
    const chat = conversation(state, input.id);
    const created = typeof input.created === "string" ? input.created : "";
    const message = chat.messages?.find(item => item.role === "assistant" && item.created === created);
    if (!message || message.kind || message.working || typeof message.content !== "string" || !message.content.trim())
      throw Error("Choose an original plain assistant answer to save.");
    return message;
  }

  async function save(input = {}) {
    const id = cleanId(input.id);
    if (!id) throw Error("Choose a conversation.");
    const title = cleanTitle(input.title);
    if (typeof input.body !== "string" || !input.body.trim() || input.body.length > MAX_BODY)
      throw Error("The Markdown report must contain 1 to 120,000 characters.");
    const source = readState(state => sourceMessage(state, { id, created: input.created }));
    const result = await chooseLocation({
      title: "Save Markdown report",
      defaultPath: title + ".md",
      filters: [{ name: "Markdown", extensions: ["md"] }],
    });
    if (result?.canceled || !result?.filePath) return { saved: false };
    const filePath = path.resolve(String(result.filePath));
    if (path.extname(filePath).toLowerCase() !== ".md") throw Error("Choose a .md filename.");
    const reviewed = readState(state => sourceMessage(state, {id,created:input.created}));
    if(reviewed.content !== source.content) throw Error("The answer changed. Review the current answer first.");
    fs.writeFileSync(filePath, input.body, { flag: "wx", encoding: "utf8", mode: 0o600 });
    const reportId = "report_" + randomUUID();
    updateState(state => {
      conversation(state, id);
      state.chatReports ??= {};
      state.chatReports[id] ??= [];
      state.chatReports[id].unshift({ reportId, filePath, fileName: path.basename(filePath), created: source.created });
      state.chatReports[id] = state.chatReports[id].slice(0, 100);
    });
    return { saved: true, fileName: path.basename(filePath), reportId };
  }

  function list(input = {}) {
    const id = cleanId(input.id);
    if (!id) throw Error("Choose a conversation.");
    return { reports: readState(state => { conversation(state, id); return (state.chatReports?.[id] || []).map(({ reportId, fileName, created }) => ({ reportId, fileName, created })); }) };
  }

  function reveal(input = {}) {
    const id = cleanId(input.id), reportId = cleanId(input.reportId);
    if (!id || !reportId) throw Error("Choose a saved report.");
    const row = readState(state => {
      conversation(state, id);
      return (state.chatReports?.[id] || []).find(item => item.reportId === reportId) || null;
    });
    if (!row) throw Error("Saved report not found.");
    const filePath = path.resolve(String(row.filePath || ""));
    let stat;
    try { stat = fs.lstatSync(filePath); } catch { throw Error("Saved report is no longer available."); }
    if (!stat.isFile()) throw Error("Saved report is not a regular file.");
    showItemInFolder(filePath);
    return { revealed: true, fileName: row.fileName };
  }

  async function rpc(action, input = {}) {
    if (action === "saveReport") return save(input);
    if (action === "listReports") return list(input);
    if (action === "revealReport") return reveal(input);
    throw Error("Unknown chat report action.");
  }
  return { rpc, save, list, reveal };
}

module.exports = { createChatReports, MAX_TITLE, MAX_BODY };
