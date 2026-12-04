"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const OFFICIAL_ORIGIN = "https://agoragentic.com";
const GITHUB_ORIGIN = "https://api.github.com";
const GOOGLE_PILOT_MESSAGE = "Use the read-only Workspace viewer; Google automation is unavailable during the pilot.";
const ACCOUNT_ORIGINS = Object.freeze({
  github: GITHUB_ORIGIN,
  slack: "https://slack.com",
  notion: "https://api.notion.com",
  graph: "https://graph.microsoft.com",
  google: "https://www.googleapis.com",
});
const ECOSYSTEM_SOURCES = Object.freeze({
  "ecf-core": {
    label: "ECF Core",
    owner: "Agoragentic",
    repo: "agoragentic-ecf-core",
  },
  "micro-ecf": {
    label: "Micro ECF",
    owner: "rhein1",
    repo: "agoragentic-micro-ecf",
  },
  "harness-core": {
    label: "Harness Core",
    owner: "rhein1",
    repo: "agoragentic-harness-core",
  },
  memory: {
    label: "Agoragentic Memory",
    owner: "Agoragentic",
    repo: "agoragentic-memory",
  },
  "risk-fork": {
    label: "Risk Fork",
    owner: "Agoragentic",
    repo: "agoragentic-integrations",
    path: "risk-fork",
  },
  triptych: {
    label: "Triptych OS / Agent OS",
    url: `${OFFICIAL_ORIGIN}/api/index.json`,
    type: "json",
  },
  marketplace: {
    label: "Marketplace catalog",
    url: `${OFFICIAL_ORIGIN}/api/capabilities?limit=24`,
    type: "json",
  },
  interchange: {
    label: "Agent Commerce Interchange",
    url: `${OFFICIAL_ORIGIN}/api/commerce/interchange`,
    type: "json",
  },
});
const MAX_BYTES = 512 * 1024;
const MAX_REMOTE_BYTES = 256 * 1024;
const MAX_REMOTE_ITEMS = 20;
const MAX_FILES = 60;
const ALLOWED_EXTENSIONS = new Set([".md", ".txt", ".json", ".yaml", ".yml"]);
const now = () => new Date().toISOString();
const id = (prefix) => `${prefix}_${crypto.randomUUID()}`;

function ensure(state) {
  if (!state.connections || typeof state.connections !== "object")
    state.connections = {};
  for (const key of ["sources", "records", "activity"])
    if (!Array.isArray(state.connections[key])) state.connections[key] = [];
  return state.connections;
}

function text(value, fallback = "") {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}
function safeGithubPart(value, label) {
  const part = text(value);
  if (!/^[A-Za-z0-9_.-]{1,100}$/.test(part))
    throw new Error(`${label} is invalid`);
  return part;
}
function safeRecord(value) {
  return JSON.parse(JSON.stringify(value));
}

async function boundedBody(response) {
  const tooLarge = () =>
    new Error("Remote response exceeded the 256 KiB safety limit.");
  if (Number(response.headers?.get?.("content-length")) > MAX_REMOTE_BYTES) {
    await response.body?.cancel?.();
    throw tooLarge();
  }
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > MAX_REMOTE_BYTES) throw tooLarge();
    return text;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > MAX_REMOTE_BYTES) throw tooLarge();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size).toString("utf8");
}
async function fetchJson(fetchImpl, url, options = {}) {
  const response = await fetchImpl(url, {
    method: options.method || "GET",
    redirect: "error",
    headers: { Accept: "application/json", ...(options.headers || {}) },
    ...(options.body ? { body: options.body } : {}),
    signal: AbortSignal.timeout(15000),
  });
  const raw = await boundedBody(response);
  if (!response.ok) {
    const error = new Error(`${response.status} while reading ${url}`);
    error.status = response.status;
    error.url = url;
    throw error;
  }
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    throw new Error("The service returned invalid JSON.");
  }
}

function bounded(value, depth = 0) {
  if (depth > 3 || value == null) return value == null ? value : "[truncated]";
  if (typeof value === "string") return value.slice(0, 2000);
  if (typeof value !== "object") return value;
  if (Array.isArray(value))
    return value
      .slice(0, MAX_REMOTE_ITEMS)
      .map((item) => bounded(item, depth + 1));
  const output = {};
  for (const key of Object.keys(value).slice(0, 40)) {
    if (/token|secret|password|authorization|cookie|api[_-]?key/i.test(key))
      continue;
    output[key] = bounded(value[key], depth + 1);
  }
  return output;
}

function bearer(token) {
  if (
    typeof token !== "string" ||
    token.trim().length < 8 ||
    token.length > 4096
  )
    throw new Error("A valid account credential is unavailable.");
  return `Bearer ${token.trim()}`;
}

function safeAccountProvider(value) {
  const provider = text(value).toLowerCase();
  if (!Object.hasOwn(ACCOUNT_ORIGINS, provider))
    throw new Error("Unsupported account provider.");
  return provider;
}

function isoDate(value, label) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime()))
    throw new Error(`${label} must be a valid ISO date.`);
  return date;
}

async function fetchText(fetchImpl, url) {
  const response = await fetchImpl(url, {
    method: "GET",
    redirect: "error",
    headers: { Accept: "text/html, text/plain, application/json" },
    signal: AbortSignal.timeout(15000),
  });
  const body = await boundedBody(response);
  if (!response.ok) throw new Error(`${response.status} while reading ${url}`);
  return body.slice(0, 120000);
}

function readSelectedFile(filePath, rootPath = filePath) {
  const absolute = fs.realpathSync(filePath);
  const root = fs.realpathSync(rootPath);
  if (
    absolute !== root &&
    !absolute.toLowerCase().startsWith(`${root.toLowerCase()}${path.sep}`)
  )
    throw new Error("Selected artifact is outside the chosen folder.");
  const stat = fs.lstatSync(filePath);
  if (!stat.isFile() || stat.size > MAX_BYTES)
    throw new Error(
      "Selected artifact must be a regular file no larger than 512 KiB.",
    );
  const extension = path.extname(filePath).toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(extension))
    throw new Error("Choose a Markdown, text, JSON, YAML, or YML file.");
  return { absolute, content: fs.readFileSync(filePath, "utf8") };
}

function scanFolder(folderPath) {
  const root = fs.realpathSync(folderPath);
  const rootStat = fs.lstatSync(folderPath);
  if (!rootStat.isDirectory())
    throw new Error("The selected project path is not a folder.");
  const files = [];
  function walk(current, depth) {
    if (depth > 2 || files.length >= MAX_FILES) return;
    for (const entry of fs
      .readdirSync(current, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name))) {
      if ([".git", "node_modules", "vendor", "target"].includes(entry.name))
        continue;
      const candidate = path.join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        walk(candidate, depth + 1);
        continue;
      }
      if (
        !entry.isFile() ||
        !ALLOWED_EXTENSIONS.has(path.extname(entry.name).toLowerCase())
      )
        continue;
      const item = readSelectedFile(candidate, root);
      files.push({
        path: path.relative(root, item.absolute),
        excerpt: item.content.slice(0, 12000),
      });
      if (files.length >= MAX_FILES) return;
    }
  }
  walk(root, 0);
  return { root, files };
}

function record(kind, title, data, provenance) {
  return {
    id: id("connection"),
    kind,
    title,
    data: safeRecord(data),
    provenance,
    observedAt: now(),
  };
}

function createConnections({
  getState,
  updateState,
  pickFolder,
  pickFile,
  saveMarkdown,
  fetchImpl = fetch,
  getCredential,
  getCliGithub,
  clearCredential,
  googleWorkspacePilot = false,
} = {}) {
  if (typeof getState !== "function" || typeof updateState !== "function")
    throw new TypeError("getState and updateState are required");
  if (typeof fetchImpl !== "function")
    throw new TypeError("fetchImpl must be a function");
  ensure(getState());
  return async function connections(action, payload = {}) {
    if (googleWorkspacePilot && (action === "readGmail" || action === "readGoogleDrive"))
      throw Error(GOOGLE_PILOT_MESSAGE);
    const state = getState();
    const store = ensure(state);
    if (action === "snapshot") return safeRecord(store);
    if (action === "importFolder") {
      const selected = await pickFolder?.();
      if (!selected) return { cancelled: true };
      const scanned = scanFolder(selected);
      const source = {
        id: id("source"),
        kind: "local-folder",
        label: text(payload.label, path.basename(scanned.root)),
        path: scanned.root,
        fileCount: scanned.files.length,
        importedAt: now(),
      };
      const item = record(
        "local-documents",
        source.label,
        { files: scanned.files },
        {
          type: "local-folder",
          path: scanned.root,
          scope: "bounded depth 2, approved extensions, regular files only",
        },
      );
      item.sourceId = source.id;
      updateState((next) => {
        const target = ensure(next);
        target.sources.push(source);
        target.records.push(item);
        target.activity.unshift({
          at: now(),
          action: "importFolder",
          sourceId: source.id,
        });
        return item;
      });
      return item;
    }
    if (action === "importFile") {
      const selected = await pickFile?.();
      if (!selected) return { cancelled: true };
      const item = readSelectedFile(selected);
      const result = record(
        "local-document",
        path.basename(item.absolute),
        { excerpt: item.content.slice(0, 12000) },
        {
          type: "local-file",
          path: item.absolute,
          scope: "explicitly selected regular file",
        },
      );
      updateState((next) => {
        const target = ensure(next);
        target.records.push(result);
        target.activity.unshift({
          at: now(),
          action: "importFile",
          recordId: result.id,
        });
        return result;
      });
      return result;
    }
    if (action === "importMemoryBriefing") {
      const selected = await pickFile?.();
      if (!selected) return { cancelled: true };
      const item = readSelectedFile(selected);
      let briefing;
      try {
        briefing = JSON.parse(item.content);
      } catch {
        throw new Error(
          "Choose a native Agoragentic Memory briefing JSON file.",
        );
      }
      if (!briefing || typeof briefing !== "object" || Array.isArray(briefing))
        throw new Error("Memory briefing must be a JSON object.");
      const schema = text(briefing.schema, text(briefing.schema_version));
      const memories = Array.isArray(briefing.memories)
        ? briefing.memories
        : [];
      const evidence = Array.isArray(briefing.evidence_links)
        ? briefing.evidence_links
        : Array.isArray(briefing.evidence_refs)
          ? briefing.evidence_refs
          : Array.isArray(briefing.sources)
            ? briefing.sources
            : memories.flatMap((memory) =>
                Array.isArray(memory.evidence) ? memory.evidence : [],
              );
      if (
        schema !== "agoragentic.memory.briefing.v1" ||
        (!briefing.briefing &&
          !briefing.summary &&
          memories.length === 0 &&
          evidence.length === 0)
      )
        throw new Error(
          "JSON is not a recognized Agoragentic Memory briefing.",
        );
      const links = evidence
        .slice(0, MAX_REMOTE_ITEMS)
        .map((entry) =>
          typeof entry === "string"
            ? entry.slice(0, 500)
            : {
                id: text(entry.id),
                ref: text(entry.ref, text(entry.url, text(entry.source))),
                title: text(entry.title, text(entry.kind)),
              },
        )
        .filter((entry) =>
          typeof entry === "string" ? entry : entry.ref || entry.id,
        );
      const scope =
        briefing.scope && typeof briefing.scope === "object"
          ? {
              project_id: text(briefing.scope.project_id),
              repo_id: text(briefing.scope.repo_id),
              scope_key: text(briefing.scope.scope_key),
            }
          : text(
              briefing.scope,
              text(briefing.retention, "local selected file"),
            );
      const summary = text(
        briefing.summary,
        typeof briefing.briefing === "string"
          ? briefing.briefing.slice(0, 4000)
          : memories
              .slice(0, 8)
              .map(
                (memory) =>
                  `${text(memory.title, "Memory")}: ${text(memory.summary)}`,
              )
              .filter(Boolean)
              .join("\n"),
      );
      const result = record(
        "agoragentic-memory-briefing",
        text(briefing.title, "Agoragentic Memory briefing"),
        {
          schema,
          scope,
          observedAt: text(
            briefing.observed_at,
            text(briefing.generated_at, now()),
          ),
          summary:
            summary || "Briefing imported without raw payload retention.",
          states: Array.isArray(briefing.states)
            ? briefing.states.slice(0, 7)
            : [],
          counts:
            briefing.counts && typeof briefing.counts === "object"
              ? bounded(briefing.counts)
              : undefined,
          evidenceLinks: links,
          sourceCount: Number.isFinite(briefing.source_count)
            ? briefing.source_count
            : links.length,
        },
        {
          type: "local-memory-briefing",
          path: item.absolute,
          scope:
            "explicitly selected native JSON; summary and evidence links only",
          schema,
          privacy:
            "local-only redacted briefing; memory remains cited index, not authority",
        },
      );
      updateState((next) => {
        const target = ensure(next);
        target.records.push(result);
        target.activity.unshift({
          at: now(),
          action: "importMemoryBriefing",
          recordId: result.id,
        });
        return result;
      });
      return result;
    }
    if (action === "refreshOfficial") {
      const index = await fetchJson(
        fetchImpl,
        `${OFFICIAL_ORIGIN}/api/index.json`,
      );
      const capabilities = await fetchJson(
        fetchImpl,
        `${OFFICIAL_ORIGIN}/api/capabilities?limit=24`,
      );
      const result = record(
        "official-marketplace",
        "Agoragentic public proof",
        { index: bounded(index), capabilities: bounded(capabilities) },
        {
          type: "official-public",
          urls: [
            `${OFFICIAL_ORIGIN}/api/index.json`,
            `${OFFICIAL_ORIGIN}/api/capabilities?limit=24`,
          ],
          scope: "public read-only endpoints; bounded response",
        },
      );
      updateState((next) => {
        const target = ensure(next);
        target.records.push(result);
        target.activity.unshift({
          at: now(),
          action: "refreshOfficial",
          recordId: result.id,
        });
        return result;
      });
      return result;
    }
    if (action === "refreshGithub") {
      const owner = safeGithubPart(payload.owner, "Owner");
      const repo = safeGithubPart(payload.repo, "Repository");
      const base = `${GITHUB_ORIGIN}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
      const repository = await fetchJson(fetchImpl, base);
      const issues = await fetchJson(
        fetchImpl,
        `${base}/issues?state=open&per_page=20`,
      );
      const result = record(
        "github-public",
        `${owner}/${repo}`,
        {
          repository: bounded(repository),
          issues: Array.isArray(issues) ? bounded(issues) : [],
        },
        {
          type: "github-public",
          urls: [base, `${base}/issues?state=open&per_page=20`],
          scope: "public repository metadata and open issues; bounded response",
        },
      );
      updateState((next) => {
        const target = ensure(next);
        target.records.push(result);
        target.activity.unshift({
          at: now(),
          action: "refreshGithub",
          recordId: result.id,
        });
        return result;
      });
      return result;
    }
    if (action === "refreshEcosystem") {
      const key = text(payload.source);
      const source = ECOSYSTEM_SOURCES[key];
      if (!source) throw new Error("Unknown ecosystem source");
      let data;
      let urls;
      try {
        if (source.owner) {
          const base = `${GITHUB_ORIGIN}/repos/${source.owner}/${source.repo}`;
          const repository = await fetchJson(fetchImpl, base);
          const readme = await fetchJson(fetchImpl, `${base}/readme`);
          data = {
            repository: bounded(repository),
            readme: {
              name: text(readme.name),
              path: text(readme.path),
              size: Number.isFinite(readme.size) ? readme.size : undefined,
              encoding: text(readme.encoding),
              contentAvailable: typeof readme.content === "string",
            },
          };
          urls = [base, `${base}/readme`];
          if (source.path) {
            const pathUrl = `${base}/contents/${source.path}`;
            data.path = bounded(await fetchJson(fetchImpl, pathUrl));
            urls.push(pathUrl);
          }
        } else {
          data =
            source.type === "text"
              ? {
                  text: (await fetchText(fetchImpl, source.url)).slice(
                    0,
                    12000,
                  ),
                }
              : bounded(await fetchJson(fetchImpl, source.url));
          urls = [source.url];
        }
      } catch (error) {
        if (key !== "memory" || error.status !== 404) throw error;
        const unavailable = record(
          "ecosystem-unavailable",
          source.label,
          {
            available: false,
            reason: "public repository endpoint returned 404",
            fallback:
              "Import a native Agoragentic Memory briefing JSON from a selected local file.",
          },
          {
            type: "github-public",
            source: key,
            urls: [`${GITHUB_ORIGIN}/repos/${source.owner}/${source.repo}`],
            scope:
              "public GitHub fallback unavailable; local import remains available",
          },
        );
        updateState((next) => {
          const target = ensure(next);
          target.records.push(unavailable);
          target.activity.unshift({
            at: now(),
            action: "refreshEcosystem",
            source: key,
            recordId: unavailable.id,
          });
          return unavailable;
        });
        return unavailable;
      }
      const result = record("ecosystem-source", source.label, data, {
        type: source.owner ? "github-public" : "official-public",
        source: key,
        urls,
        scope: "read-only public source",
      });
      updateState((next) => {
        const target = ensure(next);
        target.records.push(result);
        target.activity.unshift({
          at: now(),
          action: "refreshEcosystem",
          source: key,
          recordId: result.id,
        });
        return result;
      });
      return result;
    }
    if (action === "accountStatus") {
      const provider = safeAccountProvider(payload.provider);
      if (googleWorkspacePilot && provider === "google") return {
        provider,
        connected: Boolean(state.accounts?.google?.token || state.connectorKeys?.google),
        canRead: false,
        reason: GOOGLE_PILOT_MESSAGE,
      };
      if (typeof getCredential !== "function")
        return { provider, connected: false, reason: "host vault unavailable" };
      const credential = await getCredential(provider);
      return {
        provider,
        connected: typeof credential === "string" && credential.length >= 8,
      };
    }
    if (action === "disconnectAccount") {
      const provider = safeAccountProvider(payload.provider);
      if (typeof clearCredential !== "function")
        return {
          provider,
          disconnected: false,
          reason: "host vault unavailable",
        };
      await clearCredential(provider);
      return { provider, disconnected: true };
    }
    if (
      [
        "readGithub",
        "readSlack",
        "searchNotion",
        "readNotionPage",
        "readGraphCalendar",
        "readGmail",
        "readGoogleDrive",
      ].includes(action)
    ) {
      if (
        action === "readSlack" &&
        !/^[A-Z0-9][A-Z0-9_-]{1,79}$/i.test(text(payload.channelId))
      )
        throw new Error(
          "Slack channel ID is required (for example C01234567).",
        );
      if (
        action === "readNotionPage" &&
        !/^[a-f0-9]{32}$/i.test(text(payload.pageId).replaceAll("-", ""))
      )
        throw new Error("Notion page ID is required.");
      if (action === "searchNotion" && text(payload.query).length > 200)
        throw new Error("Notion search is limited to 200 characters.");
      if (action === "readGraphCalendar") {
        const start = isoDate(payload.startDateTime, "Start date");
        const end = isoDate(payload.endDateTime, "End date");
        if (end <= start || end - start > 31 * 24 * 60 * 60 * 1000)
          throw new Error(
            "Calendar range must be positive and no longer than 31 days.",
          );
      }
      if (typeof getCredential !== "function")
        throw new Error(
          "Account vault is unavailable. Connect the account in Settings.",
        );
      const provider =
        action === "readGithub"
          ? "github"
          : action.startsWith("readSlack")
            ? "slack"
            : action.startsWith("searchNotion") ||
                action.startsWith("readNotion")
              ? "notion"
              : action.startsWith("readGmail") ||
                  action.startsWith("readGoogleDrive")
                ? "google"
                : "graph";
      const nativeGithub = provider === "github" && getCliGithub?.();
      const auth = nativeGithub ? null : bearer(await getCredential(provider));
      let url;
      let response;
      let data;
      if (provider === "github") {
        url = GITHUB_ORIGIN + "/user/repos?sort=updated&per_page=12";
        data = nativeGithub
          ? await nativeGithub()
          : await fetchJson(fetchImpl, url, {
              headers: {
                Authorization: auth,
                "User-Agent": "Agoragentic-Desktop",
              },
            });
        response = {
          repositories: data
            .slice(0, 12)
            .map((r) => ({
              name: r.full_name,
              description: String(r.description || "").slice(0, 200),
              updated: r.updated_at,
              private: !!r.private,
            })),
        };
      } else if (provider === "slack") {
        const channel = text(payload.channelId);
        if (!/^[A-Z0-9][A-Z0-9_-]{1,79}$/i.test(channel))
          throw new Error(
            "Slack channel ID is required (for example C01234567).",
          );
        url = `${ACCOUNT_ORIGINS.slack}/api/conversations.history?channel=${encodeURIComponent(channel)}&limit=${MAX_REMOTE_ITEMS}`;
        data = await fetchJson(fetchImpl, url, {
          headers: { Authorization: auth },
        });
        response = {
          channelId: channel,
          hasMore: Boolean(data.has_more),
          messages: Array.isArray(data.messages)
            ? data.messages.slice(0, MAX_REMOTE_ITEMS).map((item) => ({
                ts: text(item.ts),
                user: text(item.user, "unknown"),
                text: text(item.text).slice(0, 1000),
                threadTs: text(item.thread_ts) || undefined,
              }))
            : [],
        };
      } else if (provider === "notion") {
        if (action === "readNotionPage") {
          const pageId = text(payload.pageId).replaceAll("-", "");
          if (!/^[a-f0-9]{32}$/i.test(pageId))
            throw new Error("Notion page ID is required.");
          url = `${ACCOUNT_ORIGINS.notion}/v1/pages/${pageId}`;
          data = await fetchJson(fetchImpl, url, {
            headers: { Authorization: auth, "Notion-Version": "2022-06-28" },
          });
          response = {
            pageId,
            title: text(
              data.properties?.title?.title?.[0]?.plain_text,
              text(data.properties?.Name?.title?.[0]?.plain_text, "Untitled"),
            ),
            url: text(data.url),
            lastEditedTime: text(data.last_edited_time),
          };
        } else {
          const query = text(payload.query);
          if (query.length > 200)
            throw new Error("Notion search is limited to 200 characters.");
          url = `${ACCOUNT_ORIGINS.notion}/v1/search`;
          data = await fetchJson(fetchImpl, url, {
            method: "POST",
            body: JSON.stringify({
              query,
              page_size: MAX_REMOTE_ITEMS,
              filter: { property: "object", value: "page" },
            }),
            headers: {
              Authorization: auth,
              "Notion-Version": "2022-06-28",
              "Content-Type": "application/json",
            },
          });
          response = {
            query,
            results: Array.isArray(data.results)
              ? data.results.slice(0, MAX_REMOTE_ITEMS).map((item) => ({
                  id: text(item.id),
                  object: text(item.object),
                  url: text(item.url),
                  lastEditedTime: text(item.last_edited_time),
                  title: text(
                    item.properties?.title?.title?.[0]?.plain_text,
                    text(
                      item.properties?.Name?.title?.[0]?.plain_text,
                      "Untitled",
                    ),
                  ),
                }))
              : [],
            hasMore: Boolean(data.has_more),
          };
        }
      } else if (provider === "google") {
        if (action === "readGmail") {
          const max = Math.min(
            Math.max(Number(payload.limit) || MAX_REMOTE_ITEMS, 1),
            MAX_REMOTE_ITEMS,
          );
          const query = text(payload.query).slice(0, 200);
          url = `${ACCOUNT_ORIGINS.google}/gmail/v1/users/me/messages?maxResults=${max}${query ? `&q=${encodeURIComponent(query)}` : ""}`;
          data = await fetchJson(fetchImpl, url, {
            headers: { Authorization: auth },
          });
          const messages = Array.isArray(data.messages)
            ? data.messages.slice(0, max)
            : [];
          response = {
            query,
            resultSizeEstimate:
              Number(data.resultSizeEstimate) || messages.length,
            messages: await Promise.all(
              messages.slice(0, 10).map(async (item) => {
                const id = text(item.id);
                if (!/^[A-Za-z0-9_-]{1,128}$/.test(id))
                  throw Error("Google returned an invalid message identifier.");
                const detail = await fetchJson(
                  fetchImpl,
                  ACCOUNT_ORIGINS.google +
                    "/gmail/v1/users/me/messages/" +
                    id +
                    "?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date",
                  { headers: { Authorization: auth } },
                );
                const header = (name) =>
                  text(
                    detail.payload?.headers?.find(
                      (h) => String(h.name).toLowerCase() === name,
                    )?.value,
                  ).slice(0, 350);
                return {
                  id,
                  threadId: text(item.threadId),
                  from: header("from"),
                  subject: header("subject"),
                  date: header("date"),
                };
              }),
            ),
          };
        } else {
          const max = Math.min(
            Math.max(Number(payload.limit) || MAX_REMOTE_ITEMS, 1),
            MAX_REMOTE_ITEMS,
          );
          const query = text(payload.query).slice(0, 200);
          url = `${ACCOUNT_ORIGINS.google}/drive/v3/files?pageSize=${max}&fields=files(id,name,mimeType,modifiedTime,size,webViewLink),nextPageToken${query ? `&q=${encodeURIComponent(query)}` : ""}`;
          data = await fetchJson(fetchImpl, url, {
            headers: { Authorization: auth },
          });
          response = {
            query,
            files: Array.isArray(data.files)
              ? data.files.slice(0, max).map((item) => ({
                  id: text(item.id),
                  name: text(item.name).slice(0, 500),
                  mimeType: text(item.mimeType),
                  modifiedTime: text(item.modifiedTime),
                  size: Number.isFinite(Number(item.size))
                    ? Number(item.size)
                    : undefined,
                  webViewLink: text(item.webViewLink),
                }))
              : [],
            nextPageAvailable: Boolean(data.nextPageToken),
          };
        }
      } else {
        const start = isoDate(payload.startDateTime, "Start date");
        const end = isoDate(payload.endDateTime, "End date");
        if (end <= start || end - start > 31 * 24 * 60 * 60 * 1000)
          throw new Error(
            "Calendar range must be positive and no longer than 31 days.",
          );
        url = `${ACCOUNT_ORIGINS.graph}/v1.0/me/calendarView?startDateTime=${encodeURIComponent(start.toISOString())}&endDateTime=${encodeURIComponent(end.toISOString())}&$top=${MAX_REMOTE_ITEMS}`;
        data = await fetchJson(fetchImpl, url, {
          headers: { Authorization: auth, Prefer: 'outlook.timezone="UTC"' },
        });
        response = {
          startDateTime: start.toISOString(),
          endDateTime: end.toISOString(),
          events: Array.isArray(data.value)
            ? data.value.slice(0, MAX_REMOTE_ITEMS).map((item) => ({
                id: text(item.id),
                subject: text(item.subject, "(no subject)").slice(0, 500),
                start: text(item.start?.dateTime),
                end: text(item.end?.dateTime),
                webLink: text(item.webLink),
                isCancelled: Boolean(item.isCancelled),
              }))
            : [],
          nextLinkAvailable: Boolean(data["@odata.nextLink"]),
        };
      }
      const docs = {
        github:
          "https://docs.github.com/en/rest/repos/repos#list-repositories-for-the-authenticated-user",
        slack: "https://api.slack.com/methods/conversations.history",
        notion: "https://developers.notion.com/reference/post-search",
        graph:
          "https://learn.microsoft.com/graph/api/calendar-list-calendarview",
        google:
          action === "readGmail"
            ? "https://developers.google.com/gmail/api/reference/rest/v1/users.messages/list"
            : "https://developers.google.com/drive/api/reference/rest/v3/files/list",
      };
      const result = record("account-read", `${provider} read`, response, {
        type: `${provider}-account`,
        urls: [url],
        documentation: docs[provider],
        scope:
          "read-only official API; bounded records; source timestamp from response where present",
      });
      updateState((next) => {
        const target = ensure(next);
        if (payload.scheduled === true) {
          result.scheduleKey = action + ":" + (payload.channelId || "");
          const prior = target.records.find(
            (r) => r.scheduleKey === result.scheduleKey,
          );
          if (prior) {
            result.id = prior.id;
            Object.assign(prior, result);
          } else target.records.push(result);
        } else target.records.push(result);
        target.activity.unshift({
          at: now(),
          action,
          provider,
          recordId: result.id,
        });
        return result;
      });
      return result;
    }
    if (action === "exportRecord") {
      const item = store.records.find((entry) => entry.id === payload.recordId);
      if (!item) throw new Error("Connection record not found");
      const body = [
        `# ${item.title}`,
        "",
        `Observed: ${item.observedAt}`,
        `Kind: ${item.kind}`,
        "",
        "## Provenance",
        "",
        "```json",
        JSON.stringify(item.provenance, null, 2),
        "```",
        "",
        "## Data",
        "",
        "```json",
        JSON.stringify(item.data, null, 2),
        "```",
        "",
      ].join("\n");
      const output = await saveMarkdown?.(
        `${
          item.title
            .replace(/[^a-z0-9]+/gi, "-")
            .replace(/^-|-$/g, "")
            .toLowerCase() || "connection"
        }.md`,
        body,
      );
      return output ? { path: output, recordId: item.id } : { cancelled: true };
    }
    throw new Error(`Unsupported connection action: ${String(action)}`);
  };
}

module.exports = {
  createConnections,
  readSelectedFile,
  scanFolder,
  OFFICIAL_ORIGIN,
  GITHUB_ORIGIN,
  GOOGLE_PILOT_MESSAGE,
  ECOSYSTEM_SOURCES,
};
