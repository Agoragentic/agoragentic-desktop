"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os"),
  { createDesktopInference } = require("../src/desktop-inference.cjs");

function fakeProvider(provider) {
  const root = fs.mkdtempSync(
      path.join(path.resolve(__dirname, ".."), ".smoke-cli-"),
    ),
    bin = path.join(root, "node_modules", "fake", "bin");
  fs.mkdirSync(bin, { recursive: true });
  const entry = path.join(bin, provider + ".js");
  fs.writeFileSync(
    entry,
    "const fs=require('fs'),path=require('path');let b='';process.stdin.on('data',c=>b+=c);process.stdin.on('end',()=>{fs.writeFileSync(path.resolve(process.cwd(),'..','capture.json'),JSON.stringify({argv:process.argv.slice(2),stdin:b}));process.stdout.write('synthetic '+process.argv[1]);});",
  );
  fs.writeFileSync(
    path.join(root, provider + ".cmd"),
    `@echo off\nnode_modules\\fake\\bin\\${provider}.js %*\n`,
  );
  const previous = process.env.PATH;
  process.env.PATH = root + path.delimiter + previous;
  const scratch = path.join(root, "scratch");
  fs.mkdirSync(scratch);
  let state = {};
  const api = createDesktopInference({
    getState: () => structuredClone(state),
    updateState: (fn) => {
      const next = structuredClone(state);
      fn(next);
      state = next;
    },
    encrypt: (v) => Buffer.concat([Buffer.from("enc:"), v]),
    decrypt: (v) => v.subarray(4),
    scratchRoot: scratch,
  });
  return {
    root,
    scratch,
    api,
    cleanup: () => {
      process.env.PATH = previous;
      if (
        path.dirname(root) !== path.resolve(__dirname, "..") ||
        !path.basename(root).startsWith(".smoke-cli-")
      )
        throw Error("Unexpected test directory");
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

for (const provider of ["codex", "claude"])
  test(`${provider} transport emits bounded noninteractive flags and model`, async () => {
    const f = fakeProvider(provider);
    try {
      f.api.rpc("save", { provider, model: "synthetic-model" });
      const answer = await f.api.complete([
        { role: "user", content: "hello stdin" },
      ]);
      assert.match(answer, /synthetic/);
      const capture = JSON.parse(
        fs.readFileSync(path.join(f.scratch, "capture.json"), "utf8"),
      );
      assert.match(capture.stdin, /USER:\nhello stdin/);
      assert.ok(capture.argv.includes("--model"));
      assert.ok(capture.argv.includes("synthetic-model"));
      if (provider === "codex") {
        assert.ok(capture.argv.includes("exec"));
        assert.ok(capture.argv.includes("--ephemeral"));
        assert.ok(capture.argv.includes("--sandbox"));
        assert.ok(capture.argv.includes("read-only"));
      } else {
        assert.ok(capture.argv.includes("-p"));
        assert.ok(capture.argv.includes("--no-session-persistence"));
        assert.ok(capture.argv.includes("--strict-mcp-config"));
      }
    } finally {
      f.cleanup();
    }
  });
