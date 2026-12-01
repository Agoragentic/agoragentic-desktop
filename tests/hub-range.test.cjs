const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs/promises"),
  path = require("node:path"),
  crypto = require("node:crypto");
const { createModelLibrary } = require("../src/model-library.cjs");
test("retries a prematurely ended range and verifies the complete model", async (t) => {
  const bytes = Buffer.alloc(16 * 1048576 + 49, 31),
    sha = crypto.createHash("sha256").update(bytes).digest("hex");
  const root = await fs.mkdtemp(path.resolve(__dirname, "../.smoke-range-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const spec = {
    id: "range",
    label: "fixture",
    repo: "fixture/demo",
    revision: "f".repeat(40),
    file: "model.gguf",
    bytes: bytes.length,
    sizeMiB: bytes.length / 1048576,
    sha256: sha,
  };
  let state = {},
    attempts = 0;
  const lib = createModelLibrary({
    getState: () => state,
    updateState: (f) => f(state),
    defaultDirectory: root,
    catalog: [spec],
    fetchImpl: async (_url, opt) => {
      const [a, b] = opt.headers.Range.slice(6).split("-").map(Number);
      const short = a === 0 && ++attempts === 1;
      return new Response(bytes.subarray(a, short ? a + 4096 : b + 1), {
        status: 206,
        headers: {
          "content-range": "bytes " + a + "-" + b + "/" + bytes.length,
        },
      });
    },
  });
  const saved = await lib("download", { id: "range" });
  assert.equal(attempts, 2);
  assert.equal((await fs.stat(saved.path)).size, bytes.length);
});
