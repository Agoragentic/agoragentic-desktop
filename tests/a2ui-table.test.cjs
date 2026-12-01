"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { pathToFileURL } = require("node:url");
const path = require("node:path");
let readA2uiTable;
test.before(async () => {
  ({ readA2uiTable } = await import(pathToFileURL(path.resolve(__dirname, "../ui/a2ui-table.js")).href));
});

test("reads the upstream A2UI surface and preserves exact cell data", () => {
  const props = {
    title: "Quarterly sales",
    columns: ["Quarter", "Sales"],
    rows: [["Q1", "$100"], ["Q2", "$200"]],
    source: "User-provided data",
  };
  const operations = [
    { createSurface: { surfaceId: "test", catalogId: "copilotkit://open-generative-ui-tables" } },
    { updateComponents: { surfaceId: "test", components: [{ id: "root", component: "Table", ...props }] } },
  ];
  assert.equal(JSON.stringify(readA2uiTable(operations)), JSON.stringify(props));
});

test("rejects a mismatched row instead of relabeling its cells", () => {
  const result = readA2uiTable([
    { createSurface: { surfaceId: "test", catalogId: "copilotkit://open-generative-ui-tables" } },
    { updateComponents: { surfaceId: "test", components: [{ id: "root", component: "Table", title: "T", columns: ["A", "B"], rows: [["only A"]], source: "calculated" }] } },
  ]);
  assert.equal(result, null);
});

test("ignores unsupported catalogs, surfaces and components", () => {
  const props = { title: "T", columns: ["A"], rows: [["value"]], source: "user-provided" };
  assert.equal(readA2uiTable([{ createSurface: { surfaceId: "wrong", catalogId: "other" } }, { updateComponents: { surfaceId: "wrong", components: [{ id: "root", component: "Table", ...props }] } }]), null);
  assert.equal(readA2uiTable([{ createSurface: { surfaceId: "ok", catalogId: "copilotkit://open-generative-ui-tables" } }, { updateComponents: { surfaceId: "ok", components: [{ id: "root", component: "Chart", ...props }] } }]), null);
});

test("rejects oversized and non-text values without executing them", () => {
  const base = id => [{ createSurface: { surfaceId: "s", catalogId: "copilotkit://open-generative-ui-tables" } }, { updateComponents: { surfaceId: "s", components: [{ id: "root", component: "Table", title: "T", columns: ["A"], rows: [[id]], source: "user-provided" }] } }];
  assert.equal(JSON.stringify(readA2uiTable(base("<script>alert(1)</script>"))), JSON.stringify({ title: "T", columns: ["A"], rows: [["<script>alert(1)</script>"]], source: "user-provided" }));
  assert.equal(readA2uiTable(base({ toString: () => "executed" })), null);
  assert.equal(readA2uiTable(base("x".repeat(2001))), null);
});

test("enforces the upstream table bounds", () => {
  const columns = Array.from({ length: 13 }, (_, index) => "C" + index);
  const operations = [{ createSurface: { surfaceId: "s", catalogId: "copilotkit://open-generative-ui-tables" } }, { updateComponents: { surfaceId: "s", components: [{ id: "root", component: "Table", title: "T", columns, rows: [], source: "calculated" }] } }];
  assert.equal(readA2uiTable(operations), null);
});

test("unsupported extra operations do not disappear behind a valid table",()=>{
  const make={createSurface:{surfaceId:"s",catalogId:"copilotkit://open-generative-ui-tables"}};
  const update={updateComponents:{surfaceId:"s",components:[{id:"root",component:"Table",title:"T",source:"sample",columns:["A"],rows:[["2"]]}]}};
  assert.equal(readA2uiTable([make,update,{deleteSurface:{surfaceId:"s"}}]),null);
});
