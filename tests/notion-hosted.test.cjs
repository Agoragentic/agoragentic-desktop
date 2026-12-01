const test = require("node:test");
const assert = require("node:assert/strict");
const { createNotionHosted } = require("../src/notion-hosted.cjs");

function harness() {
  let state = {};
  return {
    getState: () => state,
    updateState: (fn) => {
      const next = structuredClone(state);
      fn(next);
      state = next;
    },
    encrypt: (value) => `enc:${value}`,
    decrypt: (value) => value.replace(/^enc:/, ""),
    openExternal: async () => {},
    fetchImpl: async () => {
      throw new Error("fixture network disabled");
    },
  };
}

test("Notion hosted starts in ready state and cancellation is idempotent", async () => {
  const h = harness();
  const notion = createNotionHosted(h);
  const initial = notion.status();
  assert.equal(initial.provider, "notion");
  assert.equal(initial.method, "Notion hosted MCP");
  assert.equal(initial.status, "ready");
  const cancelled = notion.cancel();
  assert.equal(cancelled.status, "ready");
  notion.close();
});

test("Notion hosted rejects unbounded page reads before contacting MCP", async () => {
  const notion = createNotionHosted(harness());
  await assert.rejects(
    () => notion.query("readNotionPage", { pageId: "not-a-page-id" }),
    /Enter a Notion page ID/,
  );
  notion.close();
});

test("Notion hosted disconnect removes encrypted token state", async () => {
  const h = harness();
  h.updateState((state) => {
    state.notionHosted = h.encrypt(
      JSON.stringify({ tokens: { access_token: "secret" } }),
    );
  });
  const notion = createNotionHosted(h);
  const result = notion.disconnect();
  assert.equal(result.status, "ready");
  assert.equal(h.getState().notionHosted, undefined);
  notion.close();
});
