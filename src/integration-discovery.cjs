"use strict";

const catalog = () => require("./upstream-integrations.json");

function guideUrl(row, source) {
  const docs = String(row.docs || "").trim();
  if (!docs.split("/").every(part => /^[\w.-]+$/.test(part) && part !== "." && part !== "..")) return null;
  if (source.repository !== "Agoragentic/agoragentic-integrations" || !/^[a-f0-9]{40}$/.test(source.commit)) return null;
  return `https://github.com/${source.repository}/blob/${source.commit}/${docs}`;
}

function entry(row, source) {
  return {
    id: row.id, name: row.name, status: row.status, path: row.path,
    disposition: row.disposition, authority: "Discovery only", executable: false,
    guideUrl: guideUrl(row, source),
  };
}

function searchIntegrations({ query = "", offset = 0 } = {}) {
  if (typeof query !== "string" || query.length > 160 || !Number.isSafeInteger(offset) || offset < 0)
    throw Error("Invalid integration search.");
  const source = catalog();
  const needle = query.trim().toLowerCase();
  const matches = source.entries.filter((row) => [row.id, row.name, row.path, row.docs].some((s) => String(s || "").toLowerCase().includes(needle)));
  return {
    version: source.version, commit: source.commit, repository: source.repository,
    sourceUrl: source.sourceUrl, total: matches.length, catalogSize: source.entries.length, offset,
    entries: matches.slice(offset, offset + 10).map((row) => entry(row, source)),
    next: offset + 10 < matches.length ? offset + 10 : null,
  };
}

function integrationGuide(id) {
  if (typeof id !== "string" || !/^[\w.-]+$/.test(id)) throw Error("Invalid integration id.");
  const source = catalog();
  const row = source.entries.find((item) => item.id === id);
  if (!row) throw Error("Integration not found.");
  const url = guideUrl(row, source);
  if (!url) throw Error("This integration has no validated guide.");
  return { id: row.id, name: row.name, url, commit: source.commit, repository: source.repository };
}

module.exports = { searchIntegrations, integrationGuide };
