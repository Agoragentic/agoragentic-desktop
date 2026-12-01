"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

let readScenario;
let appendScenario;
const browserNodes = [];
const browserDocument = {
  createElement(tag) {
    const node = { tagName: tag, children: [], attrs: {}, className: "", value: "", textContent: "", listeners: {} };
    node.append = (...children) => node.children.push(...children);
    node.setAttribute = (name, value) => { node.attrs[name] = value; };
    node.addEventListener = (name, handler) => { node.listeners[name] = handler; };
    browserNodes.push(node);
    return node;
  },
};
test.before(() => {
  const source = fs.readFileSync(path.resolve(__dirname, "../ui/scenario-calculator.js"), "utf8")
    .replace("export function readScenario", "function readScenario")
    .replace("export function appendScenario", "function appendScenario")
    .replace("export const scenarioCalculatorInternals", "const scenarioCalculatorInternals") +
    "\nmodule.exports = { readScenario, appendScenario, scenarioCalculatorInternals };";
  const module = { exports: {} };
  vm.runInNewContext(`(function (module, exports) { ${source}\n})(module, module.exports);`, { module, console, document: browserDocument });
  ({ readScenario, appendScenario } = module.exports);
});

const base = () => ({
  title: "Projected worker time",
  quantityLabel: "Workers",
  unitAmountLabel: "Hours per worker",
  fixedAmountLabel: "Coordination hours",
  totalLabel: "Estimated hours",
  quantity: 3,
  unitAmount: 4,
  fixedAmount: 2,
  units: "hours",
  source: "Room planning estimate",
});

test("validates and normalizes a bounded scenario", () => {
  assert.deepEqual(JSON.parse(JSON.stringify(readScenario(base()))), base());
});

test("rejects invalid, non-finite, negative and oversized inputs", () => {
  for (const change of [
    { quantity: -1 },
    { unitAmount: Number.NaN },
    { fixedAmount: Infinity },
    { quantity: 1_000_000_001 },
    { source: "" },
    { title: "x".repeat(201) },
  ]) assert.equal(readScenario({ ...base(), ...change }), null);
});

test("renders accessible inputs and updates the total when inputs change", () => {
  const host = { children: [], append(...children) { this.children.push(...children); } };
  const result = appendScenario(host, base());
  assert.equal(result.result.textContent, "Estimated hours: 14 hours");
  result.inputs.quantity.value = "5";
  result.inputs.quantity.listeners.input();
  assert.equal(result.result.textContent, "Estimated hours: 22 hours");
  result.inputs.unitAmount.value = "2";
  result.inputs.unitAmount.listeners.input();
  assert.equal(result.result.textContent, "Estimated hours: 12 hours");
  assert.equal(result.section.attrs["aria-label"], "Projected worker time");
});
