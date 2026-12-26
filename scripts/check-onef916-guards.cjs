"use strict";
// Run targeted tests on in-memory substitutions in separate Node processes.
// No source file, profile, production request or runtime guard is modified.
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const root = path.resolve(__dirname, "..");
const cases = [
  ["reader", "native public transport", 'method: "GET"', 'method: "POST"'],
  ["reader", "route schema is strict", "row.mod_state !== null", "false"],
  ["reader", "new feed skips pinned", "row?.pinned !== 1", "true"],
  ["reader", "search uses the exact", "new Date(row.created_at)", "new Date(row.created_at * 1000)"],
  ["emissary", "non-agent runner", "getLocalRunner(signal, false, choice", "getLocalRunner(signal, true, choice"],
  ["emissary", "evidence expires exactly", "age >= MAX_AGE", "age > MAX_AGE"],
  ["emissary", "newly withheld evidence", "r.withheldIds?.includes(source.id)", "false"],
  ["emissary", "newly withheld evidence", "&& !d.source.blocked && conflicts(s, d.source)", "&& false"],
  ["emissary", "only public read and draft verbs", "snapshot: z.strictObject({}),", "post: z.strictObject({}), snapshot: z.strictObject({}),"],
  ["emissary", "bounded retention keeps all", 'd.status === "dismissed");', "true);"],
];

if (process.env.EMISSARY_TEST_MUTATION === "baseline") {
  // No loader in the baseline child.
} else if (process.env.EMISSARY_TEST_MUTATION) {
  const [file, , original, replacement] = cases[Number(process.env.EMISSARY_TEST_MUTATION) - 1];
  const filename = path.join(root, "src", "onef916-" + file + ".cjs");
  const target = pathToFileURL(filename).href;
  const source = fs.readFileSync(filename, "utf8");
  assert.equal(source.split(original).length, 2, "Guard must match exactly once");
  require("node:module").registerHooks({
    load(url, context, next) {
      if (url !== target) return next(url, context);
      return { format: "commonjs", source: source.replace(original, replacement), shortCircuit: true };
    },
  });
} else {
  const run = (file, pattern, mutation = "") => spawnSync(process.execPath, [
    "--require", __filename, "--test", "--test-isolation=none", "--test-reporter=tap",
    "--test-name-pattern", pattern, "tests/onef916-" + file + ".test.cjs",
  ], { cwd: root, timeout: 90000, encoding: "utf8", windowsHide: true,
    env: { ...process.env, EMISSARY_TEST_MUTATION: String(mutation || "baseline") } });
  // The normal runs use the unmodified modules and the exact same test selectors.
  for (const file of ["reader", "emissary"]) {
    const names = cases.filter(c => c[0] === file).map(c => c[1]);
    const baseline = run(file, names.join("|"));
    assert.equal(baseline.status, 0, baseline.error?.message || baseline.stderr + baseline.stdout);
    for (const name of names) assert.ok(baseline.stdout.includes(" - " + name));
  }
  for (const [i, [file, name]] of cases.entries()) {
    const result = run(file, name, i + 1);
    assert.equal(result.status, 1, result.error?.message || result.stderr + result.stdout);
    assert.match(result.stdout, new RegExp("not ok [0-9]+ - " + name), result.stderr + result.stdout);
    console.log("Detected guard change · " + name);
  }
}
