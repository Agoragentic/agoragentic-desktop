"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");

test("interface text translates by exact match and keeps values in patterns", async () => {
  const { translateText, compile, LANGUAGES } = await import("../ui/i18n.js");
  const catalog = (await import("../ui/locale-zh-CN.js")).default;
  const pats = compile(catalog);
  assert.deepEqual(LANGUAGES.map((l) => l.tag), ["en", "zh-CN"]);
  assert.equal(translateText("  Settings ", catalog, pats), "  设置 ");
  assert.equal(translateText("12 tools", catalog, pats), "12 个工具");
  assert.equal(translateText("9 AM", catalog, pats), "上午 9 点");
  assert.equal(translateText("Edit Ops", catalog, pats), "编辑 Ops");
  assert.equal(translateText("Please review the Settings page", catalog, pats), null, "only whole strings are replaced, never words inside a sentence");
  for (const [k, v] of Object.entries(catalog)) {
    assert.ok(typeof v === "string" && v.length, k);
    for (const name of k.match(/\{\w+\}/g) || []) assert.ok(v.includes(name), "the translation keeps " + name + " for " + k);
  }
});

test("values inside a pattern are translated too", async () => {
  const { translateText, compile } = await import("../ui/i18n.js");
  const catalog = (await import("../ui/locale-zh-CN.js")).default;
  assert.equal(translateText("daily at 9 AM", catalog, compile(catalog)), "每天 上午 9 点");
  assert.equal(translateText("active 5 min ago", catalog, compile(catalog)), "5 分钟前活跃");
});
