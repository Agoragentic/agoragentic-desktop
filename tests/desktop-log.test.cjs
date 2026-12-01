"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const { createDesktopLog } = require("../src/desktop-log.cjs");
test("local logs allow only lifecycle fields and rotate to one bounded previous file", t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agora-log-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const log = createDesktopLog(directory, { maxBytes: 60 });
  log.write("started", { token: "SECRET", message: "PRIVATE", active: 0 });
  log.write("presence", { active: 2, awake: true, endpoint: "https://private.test" });
  log.write("arbitrary sensitive text", { active: 1 });
  const files = fs.readdirSync(log.folder);
  assert.deepEqual(files.sort(), ["desktop.jsonl", "desktop.previous.jsonl"]);
  const text = files.map(file => fs.readFileSync(path.join(log.folder, file), "utf8")).join("");
  assert.doesNotMatch(text, /SECRET|PRIVATE|private\.test|arbitrary/);
  assert.equal(JSON.parse(fs.readFileSync(log.file, "utf8")).active, 2);
});
