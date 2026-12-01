"use strict";

const { _electron: electron } = require("playwright-core");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");

const root = path.resolve(__dirname, "..");
const output = path.join(root, ".build-cache", "0.12-ui", `intelligent-${Date.now()}-${process.pid}`);
const profile = path.join(output, "intelligent-answer-profile");
const executable = process.argv[2] ? path.resolve(process.argv[2]) : require("electron");

function prepareFixture() {
  fs.mkdirSync(profile, {recursive:true});
  const file=path.join(profile,"workspace.json");
  const conversation={id:"comparison-chat",roomId:"comparison-room",title:"Launch review",messages:[],updated:new Date().toISOString()};
  const workspace={version:1,setupComplete:true,agentRuntime:"pi",
    settings:{provider:"server",endpoint:"http://127.0.0.1:9/v1",model:"offline QA"},
    workspace:{agents:[{id:"research",name:"Researcher",goal:"Compare supplied data."}]},
    roomLibrary:{rooms:[{id:"comparison-room",name:"Launch review",memberAgentIds:["research"],ownerAgentId:"research",conversationIds:[conversation.id]}],pages:[],folders:[],activity:[]},
    conversations:[conversation],tailnetPairings:[],roomSkills:[],roomGoals:[],roomSkillRuns:[],
    accounts:{},connections:{sources:[],records:[],activity:[]},autopilot:{enabled:false,running:false,paused:true}
  };
  conversation.messages.push({ role: "assistant", content: ["Before the Markdown table.", "", "| Quarter | Count |", "| --- | ---: |", "| Q1 | 100 |", "| Q2 | 200 |", "", "After the Markdown table.", "", "```agora-bar", JSON.stringify({ title: "Delivery by quarter", items: [{ label: "Q1", value: 100 }, { label: "Q2", value: 200 }], source: "Fixture source" }), "```", "", "After the chart."].join("\n"), created: new Date().toISOString() });
  conversation.messages.push({ role: "assistant", content: ["Long answer before.", "", "```agora-table", JSON.stringify({ title: "Quarterly delivery", columns: ["Quarter", "Count"], rows: [["Q1", "100"], ["Q2", "200"], ["Q3", "<script>alert(1)</script>"]], source: "Fixture source" }), "```", "", "Long answer after.", "x".repeat(10050)].join("\n"), created: new Date().toISOString() });
  conversation.messages.push({ role: "assistant", content: ["A2UI catalog fixture.", "", "```a2ui", JSON.stringify([{ createSurface: { surfaceId: "qa", catalogId: "copilotkit://open-generative-ui-tables" } }, { updateComponents: { surfaceId: "qa", components: [{ id: "root", component: "Table", title: "Catalog table", columns: ["Name", "Score"], rows: [["Alpha", "9"]], source: "Catalog fixture" }] } }]), "```"].join("\n"), created: new Date().toISOString() });
  const surface = {schema:"agoragentic.generated-surface.v1",origin:"model",kind:"checklist",title:"Shared checklist",source:"Original answer",items:["Verify account"]};
  for (const [index, role] of ["assistant","assistant","user"].entries()) {
    conversation.messages.push({role, content:"Sample plain text "+index, created:new Date(Date.UTC(2026,1,1,0,0,index)).toISOString(), generatedSurface:surface});
  }
  fs.writeFileSync(file, JSON.stringify(workspace, null, 2));
}

async function main() {
  prepareFixture();
  const app = await electron.launch({ executablePath: executable, args: process.argv[2] ? [] : [root], env: { ...process.env, AGORAGENTIC_DESKTOP_DATA: profile, ELECTRON_RUN_AS_NODE: undefined }, timeout: 45000 });
  try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.waitForFunction(() => !!window.workspace);
  const room = page.getByRole("button", { name: "Launch review", exact: true });
  await room.click();
  await page.getByRole("table").first().waitFor();
  const checklists = page.locator('[data-generated-surface="checklist"]');
  assert.equal(await checklists.count(),2,"Only assistant messages may render a generated view");
  await checklists.nth(1).getByText("Verify account", {exact:true}).click();
  assert.equal(await checklists.first().getByRole("checkbox").isChecked(),false);
  assert.equal(await checklists.nth(1).getByRole("checkbox").isChecked(),true);
  await page.reload();
  await page.getByRole("button",{name:"Launch review",exact:true}).click();
  assert.equal(await checklists.first().getByRole("checkbox").isChecked(),false);
  assert.equal(await checklists.nth(1).getByRole("checkbox").isChecked(),true);
  assert.equal(await page.getByRole("table").count(), 3);
  assert.equal(await page.getByRole("columnheader").count(), 6);
  assert.equal(await page.getByRole("button", { name: "Sort by Quarter" }).count(), 2);
  assert.equal(await page.getByRole("searchbox", { name: "Filter Quarterly delivery" }).count(), 1);
  assert.equal(await page.getByText("Delivery by quarter", { exact: true }).count(), 1);
  assert.equal(await page.getByText("Before the Markdown table.", { exact: true }).count(), 1);
  assert.equal(await page.getByText("After the Markdown table.", { exact: true }).count(), 1);
  assert.equal(await page.getByText("Long answer after.", { exact: false }).count(), 1);
  assert.equal(await page.locator("table script, .intelligent-answer script").count(), 0, "renderer must not execute generated script tags");
  assert.equal(await page.getByRole("cell", { name: "<script>alert(1)</script>" }).count(), 1, "untrusted cell must remain text");
  const quarterly=page.getByRole("table",{name:"Quarterly delivery",exact:true});
  const sortQuarter=quarterly.getByRole("button",{name:"Sort by Quarter"});
  await sortQuarter.click();await sortQuarter.click();
  assert.equal(await quarterly.locator("tbody tr").first().locator("td").first().innerText(),"Q3");
  await page.getByRole("searchbox", { name: "Filter Quarterly delivery" }).fill("Q2");
  assert.equal(await page.getByRole("table").filter({ has: page.getByText("Quarterly delivery", { exact: true }) }).getByRole("row").count(), 2, "filter should keep header and one matching row");
  await page.screenshot({ path: path.join(output, "07-intelligent-answer.png"), fullPage: true });
  await page.setViewportSize({ width: 720, height: 760 });
  const narrow = await page.evaluate(() => ({ overflow: document.documentElement.scrollWidth > innerWidth, tables: document.querySelectorAll("table").length, bars: document.querySelectorAll(".intelligent-bar-list").length }));
  assert.equal(narrow.overflow, false, "native answer overflows narrow viewport");
  await page.screenshot({ path: path.join(output, "08-intelligent-answer-narrow.png"), fullPage: true });
  assert.deepEqual(errors, []);
  const report = { ok: true, upstream: "OpenIntelligentUI @ 8391a94c1c3939c679e40ddd7bfc08a9ef690e70", errors, narrow, output };
  fs.writeFileSync(path.join(output, "intelligent-answer-report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  } finally { await app.close(); }
}

main().catch((error) => { console.error(error.stack || error.message); process.exitCode = 1; });
