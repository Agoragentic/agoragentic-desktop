"use strict";
const http = require("node:http"),
  crypto = require("node:crypto");
const ORIGIN = "https://mcp.notion.com",
  RESOURCE = ORIGIN + "/mcp";
function createNotionHosted({
  getState,
  updateState,
  encrypt,
  decrypt,
  openExternal,
  fetchImpl = fetch,
}) {
  let pending = null,
    refreshing = null,
    generation = 0,
    lastError = "";
  const read = () => getState().notionHosted;
  const stored = () => {
    const item = read();
    return item ? JSON.parse(decrypt(item)) : null;
  };
  const status = () => ({
    provider: "notion",
    configured: true,
    status: pending
      ? "pending"
      : lastError
        ? "error"
        : read()
          ? "connected"
          : "ready",
    connected: !!read(),
    method: "Notion hosted MCP",
    ...(lastError ? { error: lastError } : {}),
  });
  async function safeFetch(input, options = {}) {
    const u = new URL(
      typeof input === "string" || input instanceof URL ? input : input.url,
    );
    if (u.origin !== ORIGIN || u.username || u.password)
      throw Error("Notion returned an unexpected authorization origin.");
    const signals = [AbortSignal.timeout(18000)];
    if (options.signal) signals.push(options.signal);
    return fetchImpl(input, {
      ...options,
      redirect: "error",
      signal: AbortSignal.any(signals),
    });
  }
  function stop() {
    if (pending) {
      clearTimeout(pending.timer);
      pending.server.close();
      pending = null;
    }
  }
  function clear() {
    generation++;
    stop();
    lastError = "";
    updateState((s) => {
      delete s.notionHosted;
      delete s.notionSelectionKey;
    });
    return status();
  }
  function client(session, interactive) {
    const valid = () => {
      if (session.gen !== generation)
        throw Error("This sign-in session ended.");
    };
    return {
      redirectUrl: session.redirect,
      clientMetadata: {
        client_name: "Agoragentic Desktop",
        client_uri: "https://agoragentic.com",
        redirect_uris: [session.redirect],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      },
      state: () => session.state,
      clientInformation: () => session.client,
      saveClientInformation: (v) => {
        valid();
        session.client = v;
      },
      tokens: () => session.tokens,
      saveTokens: (v) => {
        valid();
        if (typeof v.access_token !== "string" || !v.access_token)
          throw Error("Notion did not issue an access token.");
        session.tokens = {
          ...v,
          refresh_token: v.refresh_token || session.tokens?.refresh_token,
        };
        session.expiresAt = Number(v.expires_in)
          ? Date.now() + Number(v.expires_in) * 1000
          : null;
        updateState((s) => {
          if (interactive || !s.notionSelectionKey) s.notionSelectionKey = crypto.randomUUID();
          s.notionHosted = encrypt(
            JSON.stringify({
              client: session.client,
              tokens: session.tokens,
              redirect: session.redirect,
              expiresAt: session.expiresAt,
            }),
          );
        });
        lastError = "";
      },
      saveCodeVerifier: (v) => {
        session.verifier = v;
      },
      codeVerifier: () => session.verifier,
      redirectToAuthorization: async (u) => {
        valid();
        if (!interactive) throw Error("Reconnect Notion in Connections.");
        if (u.origin !== ORIGIN || u.pathname !== "/authorize")
          throw Error("Unexpected Notion sign-in URL.");
        await openExternal(u.href);
      },
    };
  }
  async function connect() {
    if (pending) return status();
    const { auth } = require("@modelcontextprotocol/sdk/client/auth.js");
    lastError = "";
    const s = {
      gen: ++generation,
      state: crypto.randomBytes(32).toString("base64url"),
      busy: false,
    };
    const server = http.createServer(async (req, res) => {
      const u = new URL(req.url, "http://127.0.0.1");
      const reply = (code, text) => {
        res.writeHead(code, {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer",
        });
        res.end(text);
      };
      if (
        req.method !== "GET" ||
        u.pathname !== "/notion/callback" ||
        req.headers.host !== "127.0.0.1:" + server.address()?.port
      )
        return reply(404, "Unknown callback.");
      if (u.searchParams.get("state") !== s.state || s.busy)
        return reply(400, "Sign-in state did not match.");
      s.busy = true;
      try {
        const code = u.searchParams.get("code");
        if (u.searchParams.get("error") || !code || code.length > 4096)
          throw Error("Notion sign-in was declined or expired.");
        const result = await auth(client(s, true), {
          serverUrl: RESOURCE,
          authorizationCode: code,
          fetchFn: safeFetch,
        });
        if (result !== "AUTHORIZED")
          throw Error("Notion did not authorize this workspace.");
        reply(
          200,
          "Notion is connected. You can return to Agoragentic Desktop.",
        );
      } catch (e) {
        if (s.gen === generation) lastError = e.message;
        reply(
          400,
          "Sign-in did not finish. Return to Agoragentic Desktop for details.",
        );
      } finally {
        if (pending === s) stop();
      }
    });
    s.server = server;
    pending = s;
    try {
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
      });
      if (s.gen !== generation) throw Error("Sign-in cancelled.");
      s.redirect =
        "http://127.0.0.1:" + server.address().port + "/notion/callback";
      s.timer = setTimeout(
        () => {
          if (pending === s) {
            lastError = "Notion sign-in expired.";
            generation++;
            stop();
          }
        },
        5 * 60 * 1000,
      );
      s.timer.unref();
      await auth(client(s, true), { serverUrl: RESOURCE, fetchFn: safeFetch });
      return status();
    } catch (e) {
      if (pending === s) {
        lastError = e.message;
        stop();
      }
      throw e;
    }
  }
  async function access(force = false) {
    const s = stored();
    if (!s) throw Error("Connect Notion first.");
    if (!force && (!s.expiresAt || s.expiresAt > Date.now() + 60000))
      return s.tokens.access_token;
    if (!refreshing)
      refreshing = (async () => {
        const { auth } = require("@modelcontextprotocol/sdk/client/auth.js");
        s.gen = generation;
        const out = await auth(client(s, false), {
          serverUrl: RESOURCE,
          fetchFn: safeFetch,
        });
        if (out !== "AUTHORIZED")
          throw Error("Reconnect Notion in Connections.");
        return s.tokens.access_token;
      })().finally(() => {
        refreshing = null;
      });
    return refreshing;
  }
  async function query(action, p = {}, selectionOnly = false) {
    const search = action === "searchNotion";
    if (!search && action !== "readNotionPage")
      throw Error("Unsupported Notion read.");
    const name = search ? "notion-search" : "notion-fetch",
      args = search
        ? { query: String(p.query || "project").slice(0, 200) }
        : { id: String(p.pageId || "") };
    if (!search && !/^[a-f0-9]{32}$/i.test(args.id.replaceAll("-", "")))
      throw Error("Enter a Notion page ID.");
    const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
    const { StreamableHTTPClientTransport } = require("@modelcontextprotocol/sdk/client/streamableHttp.js");
    for (let i = 0; i < 2; i++) {
      const token = await access(i !== 0),
        mcp = new Client({ name: "agoragentic-desktop", version: "0.3.0" });
      const transport = new StreamableHTTPClientTransport(new URL(RESOURCE), {
        fetch: safeFetch,
        requestInit: { headers: { Authorization: "Bearer " + token } },
      });
      try {
        await mcp.connect(transport);
        const data = await mcp.callTool({ name, arguments: args }, undefined, {
          timeout: 20000,
        });
        if (data.isError)
          throw Error("Notion could not complete the requested read.");
        if (selectionOnly) return data;
        const text = (data.content || [])
          .filter((c) => c.type === "text")
          .map((c) => String(c.text).slice(0, 5000))
          .join("\n")
          .slice(0, 10000);
        const record = {
          id: crypto.randomUUID(),
          kind: "account-read",
          title: search ? "Notion search" : "Notion page",
          data: { text },
          provenance: {
            type: "notion-account",
            urls: [RESOURCE],
            scope: "Official Notion MCP · " + name,
          },
          observedAt: new Date().toISOString(),
        };
        updateState((s) => {
          s.connections ??= {};
          s.connections.records ??= [];
          const prior =
            p.scheduled &&
            s.connections.records.find((r) => r.scheduleKey === name);
          if (p.scheduled) record.scheduleKey = name;
          if (prior) {
            record.id = prior.id;
            Object.assign(prior, record);
          } else s.connections.records.push(record);
        });
        return record;
      } catch (e) {
        if (i === 1 || Number(e.code) !== 401) throw e;
      } finally {
        await mcp.close().catch(() => {});
      }
    }
  }
  return {
    connect,
    status,
    query,
    selectionKey() {
      if (!read()) return null;
      return getState().notionSelectionKey || updateState(s=>s.notionSelectionKey ||= crypto.randomUUID());
    },
    async selected(operation, input) {
      const list = operation==="list";
      if (!list && operation!=="read") throw Error("Unknown Notion selection operation.");
      if(list && !input.query?.trim())return {items:[],nextCursor:null,hint:"Search for a page by name."};
      const id=String(input.id||"").replaceAll("-","");
      const data=await query(list?"searchNotion":"readNotionPage",{query:input.query,pageId:id},true);
      const blocks=(data.content||[]).filter(v=>v.type==="text").map(v=>v.text);
      const parsed=blocks.flatMap(v=>{try{return [JSON.parse(v)];}catch{return [];}});
      if(list){
        const found=[data.structuredContent,...parsed].flatMap(v=>Array.isArray(v)?v:v?.results||[]);
        return {items:found.filter(v=>(v.type||v.object)==="page" && /^[a-f0-9]{32}$/i.test(String(v.id).replaceAll("-",""))).slice(0,30).map(v=>{
          const id=v.id.replaceAll("-","");return {id,title:String(v.title||"Untitled page").slice(0,240),url:"https://www.notion.so/"+id};
        }),nextCursor:null};
      }
      const value=parsed[0]?.text || data.structuredContent?.text || blocks.join("\n");
      return {id,url:"https://www.notion.so/"+id,entries:value?[{id,text:String(value).slice(0,6000)}]:[],partial:true};
    },
    disconnect: clear,
    cancel() {
      generation++;
      stop();
      lastError = "";
      return status();
    },
    close() {
      generation++;
      stop();
    },
  };
}
module.exports = { createNotionHosted };
