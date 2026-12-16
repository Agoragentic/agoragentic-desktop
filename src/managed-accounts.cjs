"use strict";
const http = require("node:http"),
  crypto = require("node:crypto");
const { createComposio, CATALOG } = require("./composio.cjs");
const { GOOGLE_PILOT_MESSAGE } = require("./connections.cjs");
const terminalLink = status => ["EXPIRED", "REVOKED", "FAILED", "INACTIVE", "DISABLED"].includes(status);
const GOOGLE_MANAGED_PROVIDERS = new Set(["gmail", "googledrive", "googlecalendar", "googlemeet"]);
const labels = {
  gmail: "Gmail",
  github: "GitHub",
  notion: "Notion",
  googledrive: "Google Drive",
  googlecalendar: "Google Calendar",
  outlook: "Outlook",
  slack: "Slack",
  microsoft_teams: "Microsoft Teams",
  onedrive: "OneDrive",
  googlemeet: "Google Meet",
  figma: "Figma",
  linear: "Linear",
  canva: "Canva",
  calendly: "Calendly",
  discordbot: "Discord",
  facebook: "Facebook",
  granola_mcp: "Granola",
  higgsfield_mcp: "Higgsfield",
  fal_ai: "fal.ai",
};
function createManagedAccounts(io) {
  const heldForPilot = id => io.googleWorkspacePilot === true && GOOGLE_MANAGED_PROVIDERS.has(id);
  const canRead = id => Object.hasOwn(CATALOG,id) && !heldForPilot(id) && !CATALOG[id].authorizationOnly;
  function requireLegacyAccess(id) {
    if (heldForPilot(id)) throw Error(GOOGLE_PILOT_MESSAGE);
  }
  const api = createComposio({
    ...io,
    openExternal: async (value) => {
      const url = new URL(value);
      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        url.port ||
        !["connect.composio.dev", "connect.composio.io"].includes(url.hostname)
      )
        throw Error("Composio returned an unrecognized sign-in page.");
      await io.openExternal(url.href);
    },
  });
  const account =
    io.getState().managedUserId ||
    io.updateState((s) => (s.managedUserId = "desktop-" + crypto.randomUUID()));
  const callbacks = new Map(),
    errors = new Map(),
    polls = new Map(),
    locks = new Set();
  let closed = false,
    timer;
  function closeCallback(id) {
    const cb = callbacks.get(id);
    if (cb) {
      clearTimeout(cb.timer);
      cb.server.close();
      callbacks.delete(id);
    }
  }
  async function callback(id) {
    closeCallback(id);
    const nonce = crypto.randomBytes(24).toString("base64url"),
      path = "/connect/" + nonce;
    const server = http.createServer((req, res) => {
      const address = server.address();
      if (
        !address ||
        req.method !== "GET" ||
        req.headers.host !== "127.0.0.1:" + address.port ||
        String(req.url).split("?")[0] !== path
      ) {
        res.writeHead(404);
        return res.end();
      }
      // Browser return is a hint. Only an independent broker status check can activate an account.
      res.writeHead(200, {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      });
      res.end(
        "Return to Agoragentic Desktop to see the verified connection status.",
      );
      void poll(id);
      closeCallback(id);
      io.onReturn?.();
    });
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const expire = setTimeout(() => closeCallback(id), 600000);
    expire.unref();
    callbacks.set(id, { server, timer: expire });
    return "http://127.0.0.1:" + server.address().port + path;
  }
  async function snapshot() {
    const raw = await api("snapshot");
    // Reuse committed observations. Cancelled attempts, another account's rows
    // and a successful sign-in alone cannot serve as evidence of a read.
    const latest = state => {
      const byId = new Map();
      const byOwner = new Map();
      for (const r of state.connections?.records || []) {
        const p = r.provenance;
        if (r.kind !== "account-read" || p?.type !== "managed-account" || !p.accountId) continue;
        const at = Date.parse(r.observedAt);
        if (!Number.isFinite(at) || at > Date.now()) continue;
        const key = p.provider + "/" + p.accountId;
        if (!byId.has(key) || at > byId.get(key)) byId.set(key, at);
        // A disconnected account can retain history, but only when the record
        // carries this Desktop profile's stable managed-user binding. Never
        // surface another Desktop account's provider-wide observation.
        if (p.managedUserId === account) {
          const ownerKey = p.provider;
          const prior = byOwner.get(ownerKey);
          if (prior == null || at > prior) byOwner.set(ownerKey, at);
        }
      }
      return { byId: Object.fromEntries(byId), byOwner: Object.fromEntries(byOwner) };
    };
    // Historical reads remain visible after credentials are revoked or disconnected,
    // but are never treated as an active connection or current-account evidence.
    const history = io.readState ? io.readState(latest) : latest(io.getState());
    return {
      configured: raw.configured || !!(io.env || process.env).COMPOSIO_API_KEY,
      providers: Object.entries(CATALOG).map(([id, item]) => {
        const saved = raw.connections.find(
            (c) =>
              c.userId === account &&
              c.provider === id &&
              c.status === "ACTIVE",
          ),
          pending = raw.pending.find(
            (c) => c.userId === account && c.provider === id,
          );
        const observed = saved ? history.byId[id + "/" + saved.id] : null;
        const previous = saved ? null : history.byOwner[id];
        const ended = terminalLink(pending?.status);
        return {
          id,
          label: labels[id] || id,
          evidence: {
            connection: heldForPilot(id) ? "unavailable" : saved ? "connected" : ended ? pending.status.toLowerCase() : pending ? "pending" : "unlinked",
            source: "Composio",
            lastReadAt: observed == null ? null : new Date(observed).toISOString(),
            previousReadAt: previous == null ? null : new Date(previous).toISOString(),
            scope: canRead(id) ? "Account read" : "Authorization only",
          },
          description: item.summary,
          canRead: canRead(id),
          connected: !!saved,
          sharingRef: saved ? require("./delegation-policy.cjs").accountKey(saved.id) : null,
          status: saved ? "connected" : ended ? "expired" : pending ? "pending" : "available",
          error: heldForPilot(id) ? GOOGLE_PILOT_MESSAGE : errors.get(id) || null,
        };
      }),
    };
  }
  async function poll(id) {
    if (heldForPilot(id) || locks.has(id)) return;
    if (polls.has(id)) return polls.get(id);
    const work = (async () => {
      const raw = await api("snapshot"),
        row = raw.pending.find(
          (v) => v.provider === id && v.userId === account,
        );
      if (!row) return;
      try {
        const result = await api("status", { id: row.id });
        errors.delete(id);
        if (result.status === "ACTIVE") { closeCallback(id); io.onConnected?.(id); }
        else if (
          terminalLink(result.status) ||
          Date.now() >
            Date.parse(row.expiresAt || row.createdAt) +
              (!row.expiresAt ? 600000 : 0)
        ) {
          await api("cancel", { id: row.id });
          closeCallback(id);
          errors.set(id, "Sign-in " + (["REVOKED", "EXPIRED"].includes(result.status) ? result.status.toLowerCase() : "ended") + ". Connect again.");
        }
      } catch (e) {
        errors.set(id, e.message);
      }
    })();
    polls.set(id, work);
    try {
      await work;
    } finally {
      polls.delete(id);
    }
  }
  function schedule() {
    if (timer || closed) return;
    timer = setInterval(async () => {
      if (closed) return;
      try {
        const raw = await api("snapshot");
        const pending = raw.pending.filter(c => c.userId === account && !heldForPilot(c.provider));
        if (!pending.length) {
          clearInterval(timer);
          timer = null;
          return;
        }
        for (const item of pending) await poll(item.provider);
      } catch {}
    }, 4000);
    timer.unref();
  }
  schedule();
  async function read(id, scheduled, current = () => true) {
    requireLegacyAccess(id);
    const result = await api("read", { provider: id, userId: account });
    if (!current()) throw Error("Source check was cancelled.");
    const record = {
      id: crypto.randomUUID(),
      kind: "account-read",
      title: (labels[id] || id) + " · connected account",
      observedAt: result.observedAt || new Date().toISOString(),
      data: result.data,
      provenance: {
        type: "managed-account",
        provider: id,
        accountId: result.accountId,
        managedUserId: account,
        scope: "Composio authorized read",
        urls: ["https://composio.dev/toolkits/" + id],
      },
    };
    io.updateState((s) => {
      s.connections ??= {};
      s.connections.records ??= [];
      const prior =
        scheduled &&
        s.connections.records.find((x) => x.scheduleKey === "managed-" + id && x.provenance?.accountId === result.accountId);
      if (scheduled) record.scheduleKey = "managed-" + id;
      if (prior) {
        record.id = prior.id;
        Object.assign(prior, record);
      } else s.connections.records.push(record);
    });
    return {
      id: record.id,
      title: record.title,
      observedAt: record.observedAt,
      data: record.data,
      provenance: record.provenance,
    };
  }
  async function rpc(action, p = {}) {
    if (action === "snapshot") return snapshot();
    if (action === "openProjectSettings") {
      await io.openExternal("https://platform.composio.dev/");
      return true;
    }
    if (action === "configure") return api("configure", { apiKey: p.apiKey });
    const id = p.provider;
    if (!Object.hasOwn(CATALOG, id)) throw Error("Unknown connected app.");
    if (action === "read" || action === "connect") requireLegacyAccess(id);
    if (action === "status") {
      await poll(id);
      return snapshot();
    }
    if (locks.has(id)) throw Error("This connection is being updated.");
    locks.add(id);
    try {
      const raw = await api("snapshot"),
        pending = raw.pending.find(
          (c) => c.userId === account && c.provider === id,
        ),
        active = raw.connections.find(
          (c) =>
            c.userId === account && c.provider === id && c.status === "ACTIVE",
        );
      if (action === "connect") {
        if (active || (pending && !terminalLink(pending.status))) return snapshot();
        if (pending) {
          // Recheck after any in-flight status change. Never cancel a new
          // login or an account that became active while we were waiting.
          await polls.get(id);
          const latest = await api("snapshot");
          const owned = row => row.userId === account && row.provider === id;
          const old = latest.pending.find(owned);
          if (latest.connections.some(owned) || (old && (old.id !== pending.id || !terminalLink(old.status)))) return snapshot();
          if (old) await api("cancel", { id: old.id });
          closeCallback(id);
        }
        errors.delete(id);
        try {
          await api("connect", {
            provider: id,
            userId: account,
            callbackUrl: await callback(id),
          });
          schedule();
        } catch (e) {
          closeCallback(id);
          throw e;
        }
        return snapshot();
      }
      if (action === "read") return read(id, false);
      const row =
        action === "disconnect" ? active : action === "cancel" ? pending : null;
      if (!row) throw Error("Connection is unavailable.");
      await polls.get(id);
      await api(action, { id: row.id });
      closeCallback(id);
      errors.delete(id);
      return snapshot();
    } finally {
      locks.delete(id);
    }
  }
  return {
    rpc,
    snapshot,
    canRead,
    read,
    async selectedSource(provider, operation, input) {
      requireLegacyAccess(provider);
      return api("selectedSource", {...input,provider,operation,userId:account});
    },
    async events(provider) {
      requireLegacyAccess(provider);
      return api("events", { provider, userId: account });
    },
    async profileEvidence(source, signal) {
      requireLegacyAccess(source.provider);
      const record=io.getState().connections?.records?.find(r=>"connection:"+r.id===source.ref);
      if(!record || !source.accountId || record.provenance?.accountId!==source.accountId || record.provenance.provider!==source.provider)
        throw Error("Profile source account changed.");
      return api("profileEvidence",{provider:source.provider,accountId:source.accountId,userId:account,record,signal});
    },
    close() {
      closed = true;
      clearInterval(timer);
      for (const id of [...callbacks.keys()]) closeCallback(id);
    },
  };
}
module.exports = { createManagedAccounts };
