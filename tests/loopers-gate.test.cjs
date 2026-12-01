"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {acceptLoopersStep} = require("../src/skill-replay.cjs");
const gate = (overrides = {}) => ({
  max_rep: 1, total_correct: 10, total_completed: 20,
  R3: {correct: 4}, R4: {correct: 3}, RK2: {correct: 3}, ...overrides,
});
test("matches strict total-correct and four-completion improvement", () => {
  assert.equal(acceptLoopersStep(gate(), gate({total_correct:11})), true);
  assert.equal(acceptLoopersStep(gate(), gate({total_correct:10, total_completed:24})), true);
  assert.equal(acceptLoopersStep(gate(), gate({total_correct:10, total_completed:23})), false);
  assert.equal(acceptLoopersStep(gate(), gate({total_correct:10})), false);
});
test("rejects repeat regressions and excessive regime drops", () => {
  assert.equal(acceptLoopersStep(gate(), gate({max_rep:4})), false);
  assert.equal(acceptLoopersStep(gate(), gate({max_rep:2.5, total_correct:11})), true);
  assert.equal(acceptLoopersStep(gate(), gate({R3:{correct:1}, total_correct:11})), false);
  assert.equal(acceptLoopersStep(gate(), gate({R3:{correct:2}, total_correct:11})), true);
});
test("keeps ties and honors the configurable regime-drop limit", () => {
  assert.equal(acceptLoopersStep(gate(), gate({R4:{correct:1}, total_correct:11})), true);
  assert.equal(acceptLoopersStep(gate(), gate({R4:{correct:1}, total_correct:11}), 3), true);
});
