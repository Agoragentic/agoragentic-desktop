"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const os = require("node:os");
const generator = path.join(__dirname, "..", "scripts", "generate-component-manifest.cjs");
const manifestPath = path.join(__dirname, "..", "src", "component-manifest.json");
const { generate, verify } = require(generator);

test("component manifest is deterministic and current", () => {
  const result = spawnSync(process.execPath, [generator, "--check"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  assert.equal(manifest.schema, "agoragentic.desktop.component-manifest.v1");
  assert.equal(manifest.productionPackageCount, 404);
  assert.ok(manifest.directDependencies.some(entry => entry.name === "parse5" && entry.version === "8.1.1"));
  assert.ok(manifest.productionPackages.some((entry) => entry.optional));
  assert.ok(manifest.productionPackages.every((entry) => entry.version && entry.license && (entry.location === "." || entry.integrity)));
  assert.ok(manifest.productionPackages.filter((entry) => entry.optional).every((entry) => Array.isArray(entry.os) || Array.isArray(entry.cpu) || Array.isArray(entry.libc) || entry.name === "undici"));
  assert.ok(manifest.directDependencies.some((entry) => entry.name === "@walletconnect/sign-client"));
  assert.ok(manifest.vendored.every((tree) => tree.files.length > 0 && tree.files.every((file) => /^[a-f0-9]{64}$/.test(file.sha256Utf8Lf))));
  assert.equal(manifest.integrationCatalog.authority, "discovery metadata only; not executable authority");
  assert.ok(manifest.declaredUpstreamRefs.every((entry) => entry.status === "declared-not-source-verified"));
});

test("manifest changes for lock, vendor, and catalog mutations", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "component-manifest-mutant-"));
  try {
    for (const file of ["package.json", "package-lock.json", "THIRD-PARTY-NOTICES.txt", "src/upstream-integrations.json"]) {
      const target = path.join(temp, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(path.join(__dirname, "..", file), target);
    }
    for (const tree of ["src/official-memory", "src/risk-fork"]) fs.cpSync(path.join(__dirname, "..", tree), path.join(temp, tree), { recursive: true });
    fs.mkdirSync(path.join(temp, "src"), { recursive: true });
    fs.copyFileSync(manifestPath, path.join(temp, "src", "component-manifest.json"));
    const baseline = generate(temp);
    assert.equal(verify(temp), true);
    const mutations = [
      ["package-lock.json", (value) => value.replace('"lockfileVersion": 3', '"lockfileVersion": 2')],
      ["src/risk-fork/constants.mjs", (value) => value + "\n// mutation\n"],
      ["src/upstream-integrations.json", (value) => value.replace('"version": "2.56.1"', '"version": "2.56.0"')],
    ];
    for (const [file, mutate] of mutations) {
      const target = path.join(temp, file);
      fs.writeFileSync(target, mutate(fs.readFileSync(target, "utf8")));
      assert.notEqual(generate(temp), baseline, `${file} mutation must change manifest`);
      assert.throws(() => verify(temp), /drift detected|identity mismatch/);
      fs.copyFileSync(path.join(__dirname, "..", file), target);
    }
    const manifestText = fs.readFileSync(path.join(temp, "src", "component-manifest.json"), "utf8");
    fs.writeFileSync(path.join(temp, "src", "component-manifest.json"), manifestText.replace(/\r\n?/g, "\n").replace(/\n/g, "\r\n"));
    assert.equal(verify(temp), true, "CRLF manifest should verify after LF normalization");
    const lockPath = path.join(temp, "package-lock.json");
    const mismatchedLock = JSON.parse(fs.readFileSync(lockPath, "utf8"));
    mismatchedLock.version += "-identity-mismatch";
    fs.writeFileSync(lockPath, JSON.stringify(mismatchedLock));
    assert.throws(() => verify(temp), /identity mismatch/);
    fs.copyFileSync(path.join(__dirname, "..", "package-lock.json"), lockPath);
    const link = path.join(temp, "src", "risk-fork", "unsupported-link");
    try {
      fs.symlinkSync(path.join(temp, "src", "risk-fork", "LICENSE"), link, "file");
      assert.throws(() => generate(temp), /symbolic link/);
    } catch (error) {
      if (error.code !== "EPERM" && error.code !== "EINVAL") throw error;
    } finally {
      try { fs.unlinkSync(link); } catch {}
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
