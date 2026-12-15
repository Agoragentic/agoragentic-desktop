"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createVault, originOf } = require("../src/vault.cjs");

test("vault keeps secrets out of listings and fills only the exact origin", async () => {
  const state = {};
  const v = createVault({ getState: () => state, updateState: (f) => f(state), encrypt: (x) => "enc:" + Buffer.from(x).toString("base64"), decrypt: (x) => Buffer.from(x.slice(4), "base64").toString() });
  const list = await v.rpc("add", { site: "https://shop.example/login?next=/", username: "me@example.test", password: "example-not-a-real-password" });
  assert.equal(list.logins[0].origin, "https://shop.example");
  assert.ok(!JSON.stringify(list).includes("example-not-a-real-password"));
  assert.ok(!JSON.stringify(state).includes("example-not-a-real-password"), "stored encrypted only");
  assert.equal((await v.loginFor("https://shop.example/account")).password, "example-not-a-real-password");
  assert.equal(await v.loginFor("https://shop.example.evil.test/"), null);
  assert.equal(await v.loginFor("http://shop.example/"), null);
  assert.throws(() => originOf("http://shop.example"), /Only https/);
  assert.equal(originOf("http://127.0.0.1:3000/x"), "http://127.0.0.1:3000");
  await v.rpc("add", { site: "https://shop.example", username: "me@example.test", password: "changed" });
  assert.equal((await v.rpc("list")).logins.length, 1, "same site and user replaces");
});
