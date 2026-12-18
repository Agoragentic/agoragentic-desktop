"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");

function checkFreefallResult(bytes, os = process.platform, arch = process.arch) {
  assert.deepStrictEqual(JSON.parse(bytes), {
    freefall: "0.3.0", os, arch, provider: "fake:fixture", syntheticDisplay: true,
    approved: 5, declined: 1, task: "completed", removed: true,
  });
}

if (require.main === module) checkFreefallResult(fs.readFileSync(process.argv[2], "utf8"));
module.exports = { checkFreefallResult };
