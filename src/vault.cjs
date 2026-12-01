"use strict";
// The vault, after Nod: logins you save for exact sites, encrypted with Windows' account encryption. When an agent
// needs to sign in, the app types the saved login into that site's sign-in form in the Agent browser itself; the
// username and password never go to any model and never appear in the chat. Only an exact origin match is filled
// (https, same host and port), so a look-alike site can't get it. Cards and one-time codes are not stored: you type
// those yourself.
const { randomUUID } = require("node:crypto");

const MAX = 100;
function originOf(url) {
  let u;
  try { u = new URL(String(url || "").trim()); } catch { throw Error("Enter the site's address, like https://example.com."); }
  if (u.protocol !== "https:" && !(u.protocol === "http:" && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname))) throw Error("Only https sites can use the vault.");
  return u.origin;
}

function createVault({ getState, updateState, encrypt, decrypt, now = () => Date.now() }) {
  const read = () => getState().vault?.logins || [];
  const view = (x) => ({ id: x.id, origin: x.origin, username: x.username, label: x.label || "", created: x.created, lastUsed: x.lastUsed || null });

  async function add({ site, username, password, label = "" }) {
    const origin = originOf(site);
    username = String(username || "").trim().slice(0, 200);
    password = String(password || "");
    if (!username) throw Error("Enter the username or email.");
    if (!password || password.length > 1000) throw Error("Enter the password.");
    const secret = await encrypt(password);
    const item = { id: randomUUID(), origin, username, label: String(label || "").trim().slice(0, 80), secret, created: new Date(now()).toISOString() };
    updateState((s) => {
      s.vault ??= { logins: [] };
      s.vault.logins = (s.vault.logins || []).filter((x) => !(x.origin === origin && x.username === username));
      if (s.vault.logins.length >= MAX) throw Error("Remove a saved login first (limit " + MAX + ").");
      s.vault.logins.push(item);
    });
    return view(item);
  }
  // For the Agent browser only: the login for this exact page origin, decrypted. Never returned to the renderer.
  async function loginFor(pageUrl) {
    let origin;
    try { origin = new URL(pageUrl).origin; } catch { return null; }
    const item = read().find((x) => x.origin === origin);
    if (!item) return null;
    const password = await decrypt(item.secret);
    updateState((s) => { const x = s.vault?.logins?.find((y) => y.id === item.id); if (x) x.lastUsed = new Date(now()).toISOString(); });
    return { origin, username: item.username, password };
  }
  const has = (pageUrl) => { try { const o = new URL(pageUrl).origin; return read().some((x) => x.origin === o); } catch { return false; } };

  async function rpc(action, p = {}) {
    if (action === "list") return { logins: read().map(view) };
    if (action === "add") { await add(p); return rpc("list"); }
    if (action === "remove") { updateState((s) => { if (s.vault) s.vault.logins = (s.vault.logins || []).filter((x) => x.id !== p.id); }); return rpc("list"); }
    throw Error("Unknown vault action.");
  }
  return { rpc, loginFor, has, originOf };
}

module.exports = { createVault, originOf };
