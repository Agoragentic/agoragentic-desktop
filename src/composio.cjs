"use strict";
const ORIGIN = "https://backend.composio.dev/api/v3.1";
const CATALOG = Object.freeze({
  gmail: { summary: "Inbox message subjects and senders" },
  github: { summary: "Recently updated repositories" },
  notion: { summary: "Recently edited workspace pages" },
  googledrive: { summary: "Drive file names and links" },
  googlecalendar: { summary: "Upcoming calendar events" },
  slack: { summary: "Channels visible to your account" },
  outlook: { summary: "Recent Outlook messages" },
  onedrive: { summary: "OneDrive file and folder metadata" },
  microsoft_teams: { summary: "Teams you have joined" },
  googlemeet: { summary: "Recent Google Meet conference records" },
  linear: { summary: "Linear teams" },
  figma: { summary: "Connected Figma profile" },
  canva: { summary: "Recent Canva designs" },
  calendly: { summary: "Calendly profile" },
  discordbot: { summary: "Connected Discord bot profile" },
  facebook: { summary: "Connected Facebook profile" },
  granola_mcp: {
    summary: "Connect a Granola account",
    scheme: "DCR_OAUTH",
    authorizationOnly: true,
  },
  higgsfield_mcp: {
    summary: "Connect a Higgsfield account",
    scheme: "DCR_OAUTH",
    authorizationOnly: true,
  },
  fal_ai: {
    summary: "Connect a fal.ai account",
    scheme: "API_KEY",
    authorizationOnly: true,
  },
});
const text = (v, max = 300) => String(v || "").slice(0, max);
const slim = (items, keys) =>
  (Array.isArray(items) ? items : [])
    .slice(0, 8)
    .map((o) =>
      Object.fromEntries(
        keys
          .filter((k) => ["string", "number", "boolean"].includes(typeof o[k]))
          .map((k) => [k, typeof o[k] === "string" ? text(o[k]) : o[k]]),
      ),
    );
function createComposio({
  getState,
  updateState,
  encrypt,
  decrypt,
  openExternal,
  fetchImpl = fetch,
  env = process.env,
}) {
  const read = () => getState().composio || { pending: [], connections: [] };
  const tx = (fn) =>
    updateState((s) => {
      s.composio ??= { pending: [], connections: [] };
      return fn(s.composio);
    });
  const key = async () =>
    env.COMPOSIO_API_KEY || (read().apiKey ? await decrypt(read().apiKey) : "");
  async function request(path, method = "GET", body, projectKey) {
    const token = projectKey || (await key());
    if (!token) throw Error("Add a Composio project key to this workspace.");
    const response = await fetchImpl(ORIGIN + path, {
      method,
      headers: {
        "x-api-key": token,
        Accept: "application/json",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: "error",
      signal: AbortSignal.timeout(16000),
    });
    if (!response.ok) {
      await response.body?.cancel?.();
      throw Error("Composio returned HTTP " + response.status + ".");
    }
    if (response.status === 204) return {};
    let chunks = [],
      size = 0;
    if (response.body) {
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > 524288) throw Error("Connector response exceeded 512 KiB.");
        chunks.push(Buffer.from(chunk));
      }
    } else {
      const raw = await response.text();
      if (raw.length > 524288)
        throw Error("Connector response exceeded 512 KiB.");
      chunks = [Buffer.from(raw)];
    }
    const raw = Buffer.concat(chunks).toString("utf8");
    return raw ? JSON.parse(raw) : {};
  }
  async function authConfig(provider) {
    const name = "Agoragentic Desktop " + provider;
    const scheme = CATALOG[provider].scheme || "OAUTH2",
      managed = scheme === "OAUTH2";
    const path =
      "/auth_configs?" +
      new URLSearchParams({
        toolkit_slug: provider,
        is_composio_managed: String(managed),
        show_disabled: "false",
        limit: "50",
        search: name,
      });
    const result = await request(path);
    const existing = (result.items || []).find(
      (c) =>
        c.name === name &&
        c.toolkit?.slug === provider &&
        c.is_composio_managed === managed &&
        c.auth_scheme === scheme &&
        c.status !== "DISABLED",
    );
    if (existing && /^ac_[\w-]+$/.test(existing.id)) return existing.id;
    const created = await request("/auth_configs", "POST", {
      toolkit: { slug: provider },
      auth_config: managed
        ? { type: "use_composio_managed_auth", name, auth_scheme: scheme }
        : {
            type: "use_custom_auth",
            name,
            authScheme: scheme,
            credentials: {},
          },
    });
    if (
      created.toolkit?.slug !== provider ||
      !/^ac_[\w-]+$/.test(created.auth_config?.id || "")
    )
      throw Error("Composio returned an unexpected auth configuration.");
    return created.auth_config.id;
  }
  const publicRow = ({ redirectUrl, ...r }) => r;
  const row = (id) =>
    [...read().pending, ...read().connections].find((r) => r.id === id);
  async function status(id) {
    const saved = row(id);
    if (!saved) throw Error("Unknown connected account.");
    const result = await request(
      "/connected_accounts/" + encodeURIComponent(id),
    );
    if (
      result.user_id !== saved.userId ||
      result.toolkit?.slug !== saved.provider ||
      result.auth_config?.id !== saved.authConfigId ||
      (result.id && result.id !== id)
    )
      throw Error("Composio account identity did not match this workspace.");
    const updated = {
      ...saved,
      status: result.is_disabled
        ? "DISABLED"
        : String(result.status).toUpperCase(),
    };
    if (
      ![
        "ACTIVE",
        "INITIATED",
        "INITIALIZING",
        "PENDING",
        "FAILED",
        "REVOKED",
        "EXPIRED",
        "INACTIVE",
        "DISABLED",
      ].includes(updated.status)
    )
      throw Error("Unknown Composio account state.");
    tx((s) => {
      if (![...s.pending, ...s.connections].some((r) => r.id === id))
        throw Error("Connection was cancelled.");
      s.pending = s.pending.filter((r) => r.id !== id);
      s.connections = s.connections.filter((r) => r.id !== id);
      (updated.status === "ACTIVE" ? s.connections : s.pending).push(updated);
    });
    return updated;
  }
  async function readTool(p, profile = false, selected = false, events = false) {
    const saved = read().connections.find(
      (r) => r.userId === p.userId && r.provider === p.provider,
    );
    if (!saved || (await status(saved.id)).status !== "ACTIVE")
      throw Error("Reconnect this account.");
    if (p.arguments && Object.keys(p.arguments).length)
      throw Error("This workspace read uses fixed arguments.");
    const approvedWrite=selected && p.operation==="write";
    const dispatchKey=approvedWrite?await key():null;
    async function proxy(endpoint, method = "GET", body, parameters = []) {
      const result = await request("/tools/execute/proxy", "POST", {
        connected_account_id: saved.id,
        endpoint,
        method,
        parameters,
        ...(body ? { body } : {}),
      }, dispatchKey);
      if (!(result.status >= 200 && result.status < 300)){
        const e=Error("Provider returned HTTP "+Number(result.status||0)+".");
        e.definitelyRejected=[400,401,403,404,422].includes(Number(result.status));
        throw e;
      }
      return result.data;
    }
    if (selected) {
      const key = require("./delegation-policy.cjs").accountKey(saved.id);
      if (p.accountKey !== key) throw Error("The connected account changed. Select the source again.");
      const sourceAdapters = require("./selected-source-adapters.cjs");
      const result = p.operation === "write"
        ? await sourceAdapters.providerWrite(p.provider, p.action, p, proxy)
        : p.operation==="target" ? await sourceAdapters.providerTarget(p.provider,p,proxy) : await sourceAdapters.providerRead(p.provider, p.operation, p, proxy);
      p.signal?.throwIfAborted();
      if (p.operation!=="write" && (!read().connections.some(r=>r.id===saved.id && r.status==="ACTIVE") || (await status(saved.id)).status !== "ACTIVE"))
        throw Error("The connection closed during this read.");
      return {...result, accountKey:key};
    }
    if (events) {
      const list = await require("./app-events.cjs").readEvents(saved.provider, proxy);
      if (!read().connections.some(r=>r.id===saved.id && r.status==="ACTIVE")) throw Error("Connection closed during the event read.");
      return { provider: saved.provider, events: list };
    }
    if (profile) {
      if (!p.accountId || p.accountId !== saved.id) throw Error("Profile source account changed. Select the account again.");
      const result = await require("./profile-evidence.cjs").readProfileEvidence(saved.provider,proxy,p.record,p.signal);
      if(!read().connections.some(r=>r.id===saved.id && r.status==="ACTIVE")) throw Error("Connection closed during profile read.");
      return result;
    }
    let data;
    const graph = "https://graph.microsoft.com/v1.0/me";
    switch (p.provider) {
      case "gmail": {
        const list = await proxy(
          "https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=5&labelIds=INBOX",
        );
        data = {
          messages: await Promise.all(
            (list.messages || []).slice(0, 5).map(async (m) => {
              if (!/^[A-Za-z0-9_-]{1,128}$/.test(m.id))
                throw Error("Invalid Gmail message identifier.");
              const detail = await proxy(
                "https://gmail.googleapis.com/gmail/v1/users/me/messages/" +
                  m.id +
                  "?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Date",
              );
              const header = (k) =>
                text(
                  detail.payload?.headers?.find(
                    (h) => h.name.toLowerCase() === k,
                  )?.value,
                );
              return {
                id: m.id,
                subject: header("subject"),
                from: header("from"),
                date: header("date"),
              };
            }),
          ),
        };
        break;
      }
      case "github":
        data = {
          repositories: slim(
            await proxy(
              "https://api.github.com/user/repos?sort=updated&per_page=8",
            ),
            ["id", "full_name", "description", "updated_at", "private"],
          ),
        };
        break;
      case "notion": {
        const d = await proxy(
          "https://api.notion.com/v1/search",
          "POST",
          { page_size: 8, filter: { property: "object", value: "page" } },
          [{ type: "header", name: "Notion-Version", value: "2022-06-28" }],
        );
        data = {
          pages: (d.results || [])
            .slice(0, 8)
            .map((v) => ({
              id: text(v.id),
              url: text(v.url),
              title: text(
                Object.values(v.properties || {}).find(
                  (f) => f.type === "title",
                )?.title?.[0]?.plain_text,
              ),
              edited: text(v.last_edited_time),
            })),
        };
        break;
      }
      case "googledrive":
        data = {
          files: slim(
            (
              await proxy(
                "https://www.googleapis.com/drive/v3/files?pageSize=8&fields=files(id,name,mimeType,modifiedTime,webViewLink)",
              )
            ).files,
            ["id", "name", "mimeType", "modifiedTime", "webViewLink"],
          ),
        };
        break;
      case "googlecalendar": {
        const d = await proxy(
          "https://www.googleapis.com/calendar/v3/calendars/primary/events?maxResults=8&singleEvents=true&orderBy=startTime&timeMin=" +
            encodeURIComponent(new Date().toISOString()),
        );
        data = {
          events: (d.items || [])
            .slice(0, 8)
            .map((v) => ({
              id: text(v.id),
              title: text(v.summary),
              start: text(v.start?.dateTime || v.start?.date),
            })),
        };
        break;
      }
      case "slack": {
        const d = await proxy(
          "https://slack.com/api/conversations.list?limit=8&exclude_archived=true",
        );
        if (!d.ok) throw Error("Slack could not list channels.");
        data = { channels: slim(d.channels, ["id", "name", "is_member"]) };
        break;
      }
      case "outlook": {
        const d = await proxy(
          graph + "/messages?$top=8&$select=id,subject,receivedDateTime",
        );
        if (!d || !Array.isArray(d.value))
          throw Error("Outlook returned an incomplete message list.");
        data = { messages: slim(d.value, ["id", "subject", "receivedDateTime"]) };
        break;
      }
      case "onedrive":
        data = {
          files: slim(
            (
              await proxy(
                graph +
                  "/drive/root/children?$top=8&$select=id,name,lastModifiedDateTime,webUrl",
              )
            ).value,
            ["id", "name", "lastModifiedDateTime", "webUrl"],
          ),
        };
        break;
      case "microsoft_teams":
        data = {
          teams: slim(
            (
              await proxy(
                graph + "/joinedTeams?$select=id,displayName,description",
              )
            ).value,
            ["id", "displayName", "description"],
          ),
        };
        break;
      case "googlemeet":
        data = {
          conferences: slim(
            (
              await proxy(
                "https://meet.googleapis.com/v2/conferenceRecords?pageSize=5",
              )
            ).conferenceRecords,
            ["name", "startTime", "endTime"],
          ),
        };
        break;
      case "linear": {
        const result = await proxy("https://api.linear.app/graphql", "POST", {
          query:
            "query DesktopTeamNames { teams(first: 5) { nodes { id name key } } }",
        });
        if (result.errors) throw Error("Linear declined the team lookup.");
        data = {
          teams: slim(result.data?.teams?.nodes, ["id", "name", "key"]),
        };
        break;
      }
      case "figma":
        data = {
          profile: slim(
            [await proxy("https://api.figma.com/v1/me")],
            ["id", "handle"],
          )[0],
        };
        break;
      case "canva":
        data = {
          designs: slim(
            (await proxy("https://api.canva.com/rest/v1/designs?limit=5"))
              .items,
            ["id", "title", "updated_at"],
          ),
        };
        break;
      case "calendly":
        data = {
          profile: slim(
            [(await proxy("https://api.calendly.com/users/me")).resource || {}],
            ["name", "slug"],
          )[0],
        };
        break;
      case "discordbot":
        data = {
          profile: slim(
            [await proxy("https://discord.com/api/v10/users/@me")],
            ["id", "username", "global_name"],
          )[0],
        };
        break;
      case "facebook":
        data = {
          profile: slim(
            [await proxy("https://graph.facebook.com/me?fields=id,name")],
            ["id", "name"],
          )[0],
        };
        break;
      default:
        throw Error("This connection supports account authorization only.");
    }
    if (
      !read().connections.some(
        (r) => r.id === saved.id && r.status === "ACTIVE",
      )
    )
      throw Error("Connection closed while reading.");
    return { provider: p.provider, accountId:saved.id, observedAt: new Date().toISOString(), data };
  }
  async function rpc(action, p = {}) {
    if (action === "catalog") return CATALOG;
    if (action === "snapshot") {
      const s = read();
      return {
        configured: !!(env.COMPOSIO_API_KEY || s.apiKey),
        connections: s.connections.map(publicRow),
        pending: s.pending.map(publicRow),
        catalog: CATALOG,
      };
    }
    if (action === "configure") {
      if (env.COMPOSIO_API_KEY)
        throw Error("The deployment supplies the project key.");
      if (
        typeof p.apiKey !== "string" ||
        p.apiKey.length < 10 ||
        p.apiKey.length > 2048 ||
        /\s/.test(p.apiKey)
      )
        throw Error("Enter a valid project API key.");
      if (read().connections.length || read().pending.length)
        throw Error(
          "Disconnect existing managed accounts before changing the project.",
        );
      await request("/auth_configs?limit=1", "GET", undefined, p.apiKey);
      const sealed = await encrypt(p.apiKey);
      tx((s) => {
        s.apiKey = sealed;
      });
      return { configured: true };
    }
    if (action === "status") return status(p.id);
    if (action === "selectedSource") return readTool(p, false, true);
    if (action === "profileEvidence") return readTool(p, true);
    if (action === "read") return readTool(p);
    if (action === "events") return readTool(p, false, false, true);
    if (action === "connect") {
      if (
        !Object.hasOwn(CATALOG, p.provider) ||
        !/^desktop-[a-z0-9-]{20,50}$/i.test(p.userId)
      )
        throw Error("Unsupported provider or workspace identity.");
      const authConfigId = await authConfig(p.provider);
      const result = await request("/connected_accounts/link", "POST", {
        auth_config_id: authConfigId,
        user_id: p.userId,
        ...(p.callbackUrl ? { callback_url: p.callbackUrl } : {}),
      });
      const {
        connected_account_id: id,
        redirect_url: url,
        expires_at: expiresAt,
      } = result;
      let login;
      try {
        login = new URL(url);
      } catch {}
      if (
        !/^ca_[\w-]+$/.test(id || "") ||
        !login ||
        login.protocol !== "https:" ||
        !["connect.composio.dev", "connect.composio.io"].includes(
          login.hostname,
        ) ||
        login.username ||
        login.password ||
        login.port ||
        !(Date.parse(expiresAt) > Date.now())
      )
        throw Error("Composio returned an invalid or expired Connect Link.");
      const saved = {
        id,
        provider: p.provider,
        userId: p.userId,
        authConfigId,
        expiresAt,
        status: "INITIATED",
        createdAt: new Date().toISOString(),
      };
      tx((s) => s.pending.push(saved));
      try {
        await openExternal(login.href);
      } catch (e) {
        await rpc("cancel", { id });
        throw e;
      }
      return saved;
    }
    if (action === "disconnect" || action === "cancel") {
      const saved = row(p.id);
      if (!saved) return { cancelled: true };
      const base = "/connected_accounts/" + encodeURIComponent(saved.id);
      if (action === "disconnect") await request(base + "/revoke", "POST", {});
      else await request(base + "?revoke_on_delete=true", "DELETE");
      tx((s) => {
        s.pending = s.pending.filter((r) => r.id !== saved.id);
        s.connections = s.connections.filter((r) => r.id !== saved.id);
      });
      return { disconnected: true };
    }
    throw Error("Unknown Composio action.");
  }
  return rpc;
}
module.exports = { createComposio, CATALOG };
