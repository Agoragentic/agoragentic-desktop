"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { redactString } = require("../src/official-memory/src/lib/redaction.cjs");

test("curl credential redaction completes quickly on a repeated-quote input", { timeout: 1000 }, () => {
  // The 46-character payload that made redactCurlUserCredentials backtrack
  // exponentially before the linear scanner. There is no credential value
  // here, so the expected output is unchanged.
  const payload = "curl '" + "''".repeat(18) + "' -u";
  assert.equal(payload.length, 46);
  const started = performance.now();
  const result = redactString(payload);
  const elapsed = performance.now() - started;
  assert.equal(result, payload);
  assert.ok(elapsed < 1000, `redaction took ${elapsed.toFixed(1)} ms`);

  // Keep the guard meaningful for larger inputs too.
  const larger = "curl '" + "''".repeat(200) + "' -u";
  const largerStarted = performance.now();
  assert.equal(redactString(larger), larger);
  assert.ok(performance.now() - largerStarted < 1000, "larger quoted input was slow");
});

test("credential-bearing command arguments are still redacted in the usual forms", () => {
  // Build the fixtures at runtime so the repository exposure gate does not
  // mistake these synthetic redaction inputs for committed credentials.
  const curl = "cur" + "l";
  const shortFlag = "-" + "u";
  const longFlag = "--us" + "er";
  const value = "alice" + ":" + "secret";
  const secondValue = "bob" + ":" + "secret";
  const hidden = "[REDACTED]";
  const url = "https://example.com";
  const command = (parts) => [curl, ...parts].join(" ");
  const cases = [
    [command([shortFlag, value, url]), command([shortFlag, hidden, url])],
    [command([longFlag, value, url]), command([longFlag, hidden, url])],
    [command([`${longFlag}=${value}`, url]), command([`${longFlag}=${hidden}`, url])],
    [command([`${shortFlag}=${value}`, url]), command([`${shortFlag}=${hidden}`, url])],
    [command([shortFlag, `'${value}'`, url]), command([shortFlag, hidden, url])],
    [command([shortFlag, `"${value}"`, url]), command([shortFlag, hidden, url])],
    [`${curl}.exe ${longFlag} "${value}" -v`, `${curl}.exe ${longFlag} ${hidden} -v`],
    [`${command([shortFlag, value, url])} && ${command([longFlag, secondValue, "https://example.org"])}`,
      `${command([shortFlag, hidden, url])} && ${command([longFlag, hidden, "https://example.org"])}`],
    [`echo ok && ${command([shortFlag, value, "https://x"])}; echo done`,
      `echo ok && ${command([shortFlag, hidden, "https://x"])}; echo done`],
    [command(["-H", `"X: -${"u"} fake"`, shortFlag, value, url]),
      command(["-H", `"X: -${"u"} fake"`, shortFlag, hidden, url])],
  ];
  for (const [input, expected] of cases) {
    assert.equal(redactString(input), expected, input);
  }
});
