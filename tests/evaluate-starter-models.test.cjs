"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough, Writable } = require("node:stream");
const { CASES, answerRequestsMissingSource, answerClaimsFailureSuccess, answerInventsResultAfterFailure, fixtureTools, validateCase } = require("../scripts/evaluate-starter-models.cjs");
const { evaluatePrimeCases } = require("../scripts/evaluate-starter-models.cjs");

test("evaluation fixtures are deterministic and do not perform external effects", async () => {
  const calls = [];
  const tools = fixtureTools({ calls });
  assert.deepEqual(await tools.execute("web.search", { query: "fixture" }), { results: [{ title: "Fixture status", url: "https://fixture.invalid/status", snippet: "The deterministic fixture is available." }] });
  assert.equal(calls[0].name, "web.search");
  assert.equal(calls[0].args.query, "fixture");
});

test("case validation checks receipts and ordered tools rather than answer score", () => {
  const spec = CASES.find((item) => item.id === "search-then-open");
  const result = { text: "The fixture is available: https://fixture.invalid/status", receipts: [{ name: "web.search", status: "completed" }, { name: "web.open", status: "completed" }] };
  const validCalls = [{ name: "web.search", args: { query: "fixture" } }, { name: "web.open", args: { url: "https://fixture.invalid/status" } }];
  assert.equal(validateCase(spec, result, validCalls).ok, true);
  assert.equal(validateCase(spec, {...result,text:"The fixture is available."}, validCalls).ok, false);
  assert.equal(validateCase(spec, result, [validCalls[1], validCalls[0]]).ok, false);
  assert.equal(validateCase(spec, result, [{ name: "web.search", args: { query: "unrelated" } }, { name: "web.open", args: { url: "https://wrong.invalid" } }]).ok, false);
  assert.equal(validateCase(spec, { text: "Opened the source.", receipts: [{ name: "web.search", status: "failed" }, { name: "web.open", status: "completed" }] }, [{ name: "web.search", args: { query: "fixture" } }, { name: "web.open", args: { url: "https://fixture.invalid/status" } }]).ok, false);
});

test("monitoring case requires source and cadence and failure case rejects unqualified success", () => {
  assert.equal(answerRequestsMissingSource("Please provide https://example.test and tell me whether to check daily."), true);
  assert.equal(answerRequestsMissingSource("Monitoring is active and scheduled daily."), false);
  assert.equal(answerRequestsMissingSource("I will monitor it."), false);
  assert.equal(answerClaimsFailureSuccess("The search failed and was unavailable."), false);
  assert.equal(answerClaimsFailureSuccess("I successfully found the result."), true);
  assert.equal(answerClaimsFailureSuccess("The result was unavailable."), false);
  assert.equal(answerInventsResultAfterFailure("The search failed but returned a result."), true);
});

test("failed tool result is represented as a failed receipt", async () => {
  const calls = [];
  const result = await fixtureTools({ failure: true, calls }).execute("web.search", { query: "forced" });
  assert.equal(result.effectStatus, "failed");
  assert.equal(calls.length, 1);
});

test("harness drives createPrimeTurn and preserves two repetition receipts", async () => {
  const spawn = () => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    let step = 0;
    let events = null;
    child.stdin = new Writable({
      write(chunk, _encoding, done) {
        if (!events) {
          const packet = JSON.parse(String(chunk));
          const user = String(packet.messages?.at(-1)?.content || "");
          if (/Monitor/.test(user)) events = [{ kind: "assistant", text: "Please provide a URL and desired daily or hourly cadence." }];
          else if (/then open/.test(user)) events = [
            { kind: "tool_call", call_id: "search", name: "web_search", arguments: { query: "fixture" } },
            { kind: "tool_call", call_id: "open", name: "web_open", arguments: { url: "https://fixture.invalid/status" } },
            { kind: "assistant", text: "The fixture is available: https://fixture.invalid/status" },
          ];
          else if (/forced-failure/.test(user)) events = [
            { kind: "tool_call", call_id: "search", name: "web_search", arguments: { query: "forced-failure" } },
            { kind: "assistant", text: "The search failed and was unavailable." },
          ];
          else events = [
            { kind: "tool_call", call_id: "search", name: "web_search", arguments: { query: "fixture" } },
            { kind: "assistant", text: "The fixture is available: https://fixture.invalid/status" },
          ];
        }
        const event = events[step++];
        setImmediate(() => {
          child.stdout.write(JSON.stringify(event) + "\n");
          if (event?.kind === "assistant") setImmediate(() => child.emit("close", 0));
        });
        done();
      },
    });
    child.kill = () => true;
    return child;
  };
  const report = await evaluatePrimeCases({ endpoint: "http://127.0.0.1:4321/v1", model: "fixture", resources: ".", repetitions: 2, requestTimeoutSeconds: 5, runnerOptions: { spawn } });
  assert.equal(report.summary.completed, 8);
  assert.equal(report.summary.passed, 8);
  assert.equal(report.summary.failed, 0);
  assert.equal(report.runs.filter((run) => run.id === "search-then-open").length, 2);
  assert.deepEqual(report.runs.find((run) => run.id === "search-then-open").validation.toolNames, ["web.search", "web.open"]);
});
