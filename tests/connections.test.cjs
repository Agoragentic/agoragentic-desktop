"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { createConnections } = require("../src/connections.cjs");

function harness(fetchImpl, selections = {}) {
  let state = {};
  const saved = [];
  const api = createConnections({
    getState: () => state,
    updateState: (mutator) => mutator(state),
    pickFolder: async () => selections.folder,
    pickFile: async () => selections.file,
    saveMarkdown: async (name, body) => {
      saved.push({ name, body });
      return `D:\\exports\\${name}`;
    },
    fetchImpl,
  });
  return { api, saved };
}
const publicFetch = async (url) => ({
  ok: true,
  status: 200,
  text: async () =>
    JSON.stringify(
      url.includes("index.json")
        ? { availability: { paid_execution: "available" } }
        : url.includes("capabilities")
          ? { capabilities: [{ id: "cap1" }] }
          : url.endsWith("/issues?state=open&per_page=20")
            ? [{ number: 1, title: "Open" }]
            : { full_name: "agoragentic/demo" },
    ),
});

test("refreshes fixed-host public proof and GitHub metadata, then exports provenance", async () => {
  const h = harness(publicFetch);
  const official = await h.api("refreshOfficial");
  const github = await h.api("refreshGithub", {
    owner: "agoragentic",
    repo: "demo",
  });
  assert.equal(official.provenance.type, "official-public");
  assert.equal(github.data.issues[0].number, 1);
  const exported = await h.api("exportRecord", { recordId: github.id });
  assert.match(exported.path, /agoragentic-demo\.md$/);
  assert.match(h.saved[0].body, /Provenance/);
});

test("imports bounded local artifacts and rejects unsupported files", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "connections-"));
  const folder = path.join(root, "project");
  fs.mkdirSync(folder);
  const good = path.join(folder, "README.md");
  const bad = path.join(folder, "secret.exe");
  fs.writeFileSync(good, "# Public project\nEvidence");
  fs.writeFileSync(bad, "binary");
  const h = harness(publicFetch, { folder, file: good });
  const imported = await h.api("importFolder", { label: "Project docs" });
  assert.equal(imported.data.files.length, 1);
  assert.equal(imported.provenance.scope.includes("regular files"), true);
  const selected = await h.api("importFile");
  assert.match(selected.data.excerpt, /Public project/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("rejects invalid GitHub coordinates before making a request", async () => {
  let requests = 0;
  const h = harness(async () => {
    requests += 1;
    return publicFetch("https://example.test");
  });
  await assert.rejects(
    () => h.api("refreshGithub", { owner: "bad/owner", repo: "demo" }),
    /Owner is invalid/,
  );
  assert.equal(requests, 0);
});

test("refreshes each named public ecosystem contract through fixed provenance", async () => {
  const urls = [];
  const h = harness(async (url) => {
    urls.push(url);
    if (url.endsWith("/api/commerce/interchange"))
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            schema: "agoragentic.agent-commerce.interchange-surface.v1",
            lifecycle: ["DISCOVERED"],
          }),
      };
    return {
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify(
          url.includes("/readme")
            ? { content: "README" }
            : url.includes("/contents/")
              ? { path: "risk-fork" }
              : { full_name: "public/source" },
        ),
    };
  });
  for (const source of [
    "ecf-core",
    "micro-ecf",
    "harness-core",
    "memory",
    "risk-fork",
    "triptych",
    "marketplace",
    "interchange",
  ]) {
    const item = await h.api("refreshEcosystem", { source });
    assert.equal(item.provenance.source, source);
    assert.equal(item.provenance.scope, "read-only public source");
    if (source === "interchange")
      assert.equal(
        item.data.schema,
        "agoragentic.agent-commerce.interchange-surface.v1",
      );
  }
  assert.ok(urls.includes("https://agoragentic.com/api/commerce/interchange"));
  assert.ok(
    urls.every(
      (url) =>
        url.startsWith("https://github.com/") ||
        url.startsWith("https://api.github.com/") ||
        url.startsWith("https://agoragentic.com/"),
    ),
  );
});

test("reads bounded Slack history with a transient vault credential", async () => {
  const token = `xoxb-${require("node:crypto").randomUUID()}`;
  const requests = [];
  const h = harness(async (url, options) => {
    requests.push({ url, options });
    return {
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          messages: [
            { ts: "1", user: "U1", text: "hello", token: "example-must-not-persist" },
          ],
          has_more: true,
        }),
    };
  });
  h.api = createConnections({
    getState: () => (h.state ||= {}),
    updateState: (mutator) => mutator(h.state),
    getCredential: async (provider) => (provider === "slack" ? token : null),
    fetchImpl: hFetch,
  });
  async function hFetch(url, options) {
    requests.push({ url, options });
    return {
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          messages: [
            { ts: "1", user: "U1", text: "hello", token: "example-must-not-persist" },
          ],
          has_more: true,
        }),
    };
  }
  const result = await h.api("readSlack", { channelId: "C01234567" });
  assert.equal(result.data.messages.length, 1);
  assert.equal(result.data.messages[0].text, "hello");
  assert.ok(
    requests[0].url.startsWith("https://slack.com/api/conversations.history?"),
  );
  assert.equal(requests[0].options.headers.Authorization, `Bearer ${token}`);
  assert.doesNotMatch(
    JSON.stringify(result),
    new RegExp(`${token}|example-must-not-persist`),
  );
});

test("reads Notion search and Graph calendar through fixed hosts", async () => {
  const urls = [];
  let state = {};
  const h = createConnections({
    getState: () => state,
    updateState: (mutator) => mutator(state),
    getCredential: async () => "credential-secret",
    fetchImpl: async (url) => {
      urls.push(url);
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify(
            url.startsWith("https://api.notion.com")
              ? {
                  results: [
                    {
                      id: "abc",
                      url: "https://notion.so/x",
                      properties: {
                        title: { title: [{ plain_text: "Page" }] },
                      },
                    },
                  ],
                }
              : {
                  value: [
                    {
                      id: "event",
                      subject: "Meeting",
                      start: { dateTime: "2026-01-01" },
                      end: { dateTime: "2026-01-01" },
                    },
                  ],
                },
          ),
      };
    },
  });
  const notion = await h("searchNotion", { query: "roadmap" });
  const graph = await h("readGraphCalendar", {
    startDateTime: "2026-01-01T00:00:00Z",
    endDateTime: "2026-01-02T00:00:00Z",
  });
  assert.equal(notion.data.results[0].title, "Page");
  assert.equal(graph.data.events[0].subject, "Meeting");
  assert.ok(
    urls.every(
      (url) =>
        url.startsWith("https://api.notion.com/") ||
        url.startsWith("https://graph.microsoft.com/"),
    ),
  );
  assert.doesNotMatch(JSON.stringify({ notion, graph }), /credential-secret/);
});

test("refuses invalid account inputs and reports disconnected vault", async () => {
  let state = {};
  const h = createConnections({
    getState: () => state,
    updateState: (mutator) => mutator(state),
    getCredential: async () => null,
    fetchImpl: async () => {
      throw new Error("must not request");
    },
  });
  assert.deepEqual(await h("accountStatus", { provider: "slack" }), {
    provider: "slack",
    connected: false,
  });
  await assert.rejects(
    () => h("readSlack", { channelId: "not valid" }),
    /channel ID/,
  );
  await assert.rejects(
    () =>
      h("readGraphCalendar", {
        startDateTime: "2026-01-01",
        endDateTime: "2026-02-15",
      }),
    /Calendar range/,
  );
  await assert.rejects(
    () => h("accountStatus", { provider: "discord" }),
    /Unsupported account provider/,
  );
});

test("reads bounded Gmail and Drive metadata with a separate Google vault credential", async () => {
  let state = {};
  const urls = [];
  let auth;
  const api = createConnections({
    getState: () => state,
    updateState: (mutator) => mutator(state),
    getCredential: async (provider) => {
      assert.equal(provider, "google");
      return "google-oauth-secret";
    },
    fetchImpl: async (url, options) => {
      urls.push(url);
      auth = options.headers.Authorization;
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify(
            url.includes("/messages/m1?")
              ? {payload:{headers:[{name:"Subject",value:"Meeting notes"}]}}
              : url.includes("gmail")
              ? {
                  messages: [{ id: "m1", threadId: "t1" }],
                  resultSizeEstimate: 1,
                }
              : {
                  files: [
                    {
                      id: "f1",
                      name: "Briefing",
                      mimeType: "text/plain",
                      modifiedTime: "2026-01-01T00:00:00Z",
                      webViewLink: "https://drive.google.com/file/f1",
                    },
                  ],
                },
          ),
      };
    },
  });
  const gmail = await api("readGmail", {
    query: "from:team@example.com",
    limit: 99,
  });
  const drive = await api("readGoogleDrive", {
    query: "name contains 'Briefing'",
    limit: 99,
  });
  assert.equal(gmail.data.messages[0].id, "m1");assert.equal(gmail.data.messages[0].subject,"Meeting notes");
  assert.equal(drive.data.files[0].name, "Briefing");
  assert.equal(auth, "Bearer google-oauth-secret");
  assert.ok(urls.every((url) => url.startsWith("https://www.googleapis.com/")));
  assert.doesNotMatch(JSON.stringify({ gmail, drive }), /google-oauth-secret/);
});

test("imports native Memory briefing JSON with summary and evidence links only", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "memory-briefing-"));
  const file = path.join(root, "briefing.json");
  fs.writeFileSync(
    file,
    JSON.stringify({
      schema: "agoragentic.memory.briefing.v1",
      generated_at: "2026-01-01T00:00:00Z",
      scope: "local-review",
      summary: "Owner review",
      evidence_links: [{ ref: "docs/source.md", title: "Source" }],
      raw_secret: "do-not-retain",
    }),
  );
  let state = {};
  const api = createConnections({
    getState: () => state,
    updateState: (mutator) => mutator(state),
    pickFile: async () => file,
    fetchImpl: async () => {
      throw new Error("must not request");
    },
  });
  const result = await api("importMemoryBriefing");
  assert.equal(result.data.schema, "agoragentic.memory.briefing.v1");
  assert.equal(result.data.evidenceLinks[0].ref, "docs/source.md");
  assert.doesNotMatch(JSON.stringify(result), /do-not-retain/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("accepts the native Memory v1 memories/evidence shape and preserves privacy scope", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "memory-native-"));
  const file = path.join(root, "briefing.json");
  fs.writeFileSync(
    file,
    JSON.stringify({
      schema: "agoragentic.memory.briefing.v1",
      briefing_id: `brief_${"a".repeat(32)}`,
      scope: {
        project_id: "project",
        repo_id: "repo",
        scope_key: `scope_${"b".repeat(40)}`,
      },
      generated_at: "2026-01-01T00:00:00Z",
      states: ["open"],
      counts: {
        proposed: 0,
        open: 1,
        in_progress: 0,
        blocked: 0,
        candidate_done: 0,
        verified_done: 0,
        abandoned: 0,
      },
      candidate_done_review_required: true,
      memories: [
        {
          id: `mem_${"c".repeat(32)}`,
          project_id: "project",
          repo_id: "repo",
          session_id: null,
          type: "open_loop",
          state: "open",
          title: "Review",
          summary: "Review evidence",
          next_action: "Inspect source",
          confidence: 0.8,
          salience: 0.8,
          sensitivity: "internal",
          observed_at: "2026-01-01T00:00:00Z",
          supersedes: [],
          metadata: {},
          dedupe_hash: "d".repeat(64),
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
          verified_at: null,
          evidence: [
            {
              id: `ev_${"e".repeat(32)}`,
              evidence_id: `ev_${"e".repeat(32)}`,
              memory_id: `mem_${"c".repeat(32)}`,
              scope_key: `scope_${"b".repeat(40)}`,
              kind: "note",
              outcome: "observed",
              source: "README.md",
              observed_at: "2026-01-01T00:00:00Z",
              digest: null,
              admissible: true,
              evidence_hash: "f".repeat(64),
            },
          ],
          evidence_total: 1,
          evidence_truncated: false,
          scope: {
            project_id: "project",
            repo_id: "repo",
            scope_key: `scope_${"b".repeat(40)}`,
          },
        },
      ],
    }),
  );
  let state = {};
  const api = createConnections({
    getState: () => state,
    updateState: (mutator) => mutator(state),
    pickFile: async () => file,
  });
  const result = await api("importMemoryBriefing");
  assert.equal(result.data.scope.scope_key, `scope_${"b".repeat(40)}`);
  assert.equal(result.data.evidenceLinks[0].ref, "README.md");
  assert.equal(result.provenance.privacy.includes("cited index"), true);
  fs.rmSync(root, { recursive: true, force: true });
});

test("marks missing public Memory repository unavailable with local fallback", async () => {
  let state = {};
  const api = createConnections({
    getState: () => state,
    updateState: (mutator) => mutator(state),
    fetchImpl: async () => ({
      ok: false,
      status: 404,
      text: async () => "not found",
    }),
  });
  const result = await api("refreshEcosystem", { source: "memory" });
  assert.equal(result.kind, "ecosystem-unavailable");
  assert.match(result.data.fallback, /Memory briefing JSON/);
});

test("rejects oversized remote JSON instead of truncating invalid payloads", async () => {
  let state = {};
  const api = createConnections({
    getState: () => state,
    updateState: (mutator) => mutator(state),
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      text: async () =>
        `${JSON.stringify({ ok: true })}${"x".repeat(256 * 1024)}`,
    }),
  });
  await assert.rejects(() => api("refreshOfficial"), /256 KiB/);
});
