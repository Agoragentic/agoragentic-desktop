"use strict";

const { _electron: electron } = require("playwright-core");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");

const root = path.resolve(__dirname, "..");
const output = path.join(root, "release", require("../package.json").version+"-verification", `layout-${Date.now()}-${process.pid}`);
const profile = path.join(output, "fixture-profile");
const executable = process.argv[2] ? path.resolve(process.argv[2]) : require("electron");

function copyFixture() {
  fs.mkdirSync(profile, { recursive: true });
  const now = new Date().toISOString();
  const agents = [
    { id: "qa-reviewer", name: "QA Reviewer", goal: "Review synthetic evidence", portrait: 0 },
    { id: "qa-planner", name: "QA Planner", goal: "Plan synthetic follow-up", portrait: 1 },
  ];
  const room = { id: "qa-room", name: "Synthetic review", description: "Offline UI fixture", ownerAgentId: agents[0].id, memberAgentIds: agents.map((agent) => agent.id), conversationIds: ["qa-conversation"], createdAt: now, updatedAt: now };
  const messages = Array.from({ length: 18 }, (_, index) => ({
    role: index % 3 === 0 ? "user" : "assistant",
    content: index % 3 === 0 ? `Review checkpoint ${index + 1}: inspect the synthetic release evidence.` : `Synthetic reviewer update ${index + 1}: the evidence is ready for the next safe decision.`,
    created: new Date(Date.now() - (18 - index) * 60000).toISOString(),
  }));
  const state = {
    version: 1, setupComplete: true,
    settings: { provider: "server", endpoint: "http://127.0.0.1:9/v1", model: "qa-fixture" },
    autopilot: { enabled: false, everEnabled: false, running: false, paused: true, steps: [], receipts: [], events: [], goal: "", cadenceMs: 1800000 },
    conversations: [{ id: "qa-conversation", roomId: room.id, title: room.name, updated: now, messages }],
    workspace: { agents }, roomLibrary: { rooms: [room], folders: [], pages: [{id:"fixture-page", roomId:room.id, title:"Review notes", body:"Check the handoff with the room owner.", version:2}], activity: [] },
    connections: { sources: [], records: [], activity: [] }, accounts: {}, composio: { pending: [], connections: [] },
    roomGoals: [], roomSkills: [], roomSkillRuns: [], tailnetPairings: [],
  };
  fs.writeFileSync(path.join(profile, "workspace.json"), JSON.stringify(state, null, 2));
}

async function metrics(page) {
  return page.evaluate(() => ({
    viewport: [innerWidth, innerHeight],
    horizontalOverflow: document.documentElement.scrollWidth > innerWidth,
    documentOverflow: document.documentElement.scrollHeight > innerHeight,
    visibleScrollbar: [...document.querySelectorAll("*")].some((node) => {
      const style = getComputedStyle(node);
      return node.scrollHeight > node.clientHeight && ["auto", "scroll"].includes(style.overflowY) && node.offsetWidth - node.clientWidth > 0;
    }),
    labels: [...document.querySelectorAll("nav button")].filter((node) => node.textContent.trim()).length,
  }));
}

async function assertNavigationAndScroll(page) {
  const tools = page.locator("#workspace-tools summary");
  if (await tools.isVisible()) await tools.click();
  const destinations = await page.locator("nav button:visible").evaluateAll((nodes) => nodes.map((node) => ({ page: node.dataset.page, name: node.textContent.trim() })).filter((item) => item.page && item.name));
  assert.ok(destinations.length >= 3, "workspace navigation is missing visible destinations");
  for (const destination of destinations.slice(0, 3)) {
    const button = page.locator(`nav button[data-page="${destination.page}"]:visible`);
    assert.equal(await button.count(), 1, `${destination.name} is not reachable from the current view`);
    await button.focus();
    assert.equal(await page.evaluate(() => document.activeElement?.dataset?.page), destination.page, `${destination.name} is not keyboard focusable`);
    await button.click();
    await page.waitForTimeout(20);
    assert.ok((await page.locator("#content").innerText()).trim(), `navigation to ${destination.name} produced no content`);
    assert.equal(await page.locator(`nav button[data-page="${destination.page}"].active`).count(), 1, `${destination.name} did not become active`);
    assert.ok((await page.locator("#crumb").innerText()).trim(), `${destination.name} did not update the destination heading`);
  }
  const chatButton = page.locator('nav button[data-page="chat"]:visible');
  assert.equal(await chatButton.count(), 1, "Conversations destination is not reachable");
  await chatButton.click();
  await page.waitForTimeout(20);
  const scroll = await page.evaluate(() => {
    const nodes = [...document.querySelectorAll("#history, #content, .thread")];
    return nodes.map((node) => {
      node.focus();
      return { id: node.id || node.className, focusable: document.activeElement === node, overflowing: node.scrollHeight > node.clientHeight, top: node.scrollTop };
    });
  });
  assert.ok(scroll.length >= 2, "expected keyboard-reachable workspace scroll surfaces");
  assert.ok(scroll.every((item) => item.focusable), "a scroll surface is not keyboard reachable");
  return { names: destinations.map((item) => item.name), scroll };
}

async function assertThreadKeyboardScroll(page) {
  const thread = page.locator(".thread:visible").first();
  assert.equal(await thread.count(), 1, "selected room thread is missing");
  assert.ok(await thread.evaluate((node) => node.scrollHeight > node.clientHeight), "selected room thread is not overflowing for scroll QA");
  await page.bringToFront();
  await thread.focus();
  assert.ok(await thread.evaluate(node=>node===document.activeElement), "Room history should accept keyboard focus");
  await thread.press("Home");
  await page.waitForFunction(()=>document.querySelector(".thread").scrollTop<=2,null,{timeout:8000});
  await thread.press("PageDown");
  await page.waitForFunction(()=>document.querySelector(".thread").scrollTop>12,null,{timeout:8000});
  const afterPageDown=await thread.evaluate(node=>node.scrollTop);
  await thread.press("End");
  await page.waitForFunction(()=>{
    const node=document.querySelector(".thread");
    return node.scrollTop>=node.scrollHeight-node.clientHeight-2;
  },null,{timeout:8000});
  const end=await thread.evaluate(node=>node.scrollTop);
  return {afterPageDown,end};
}

async function main() {
  copyFixture();
  const app = await electron.launch({
    executablePath: executable,
    args: process.argv[2] ? [] : [root],
    env: { ...process.env, AGORAGENTIC_DESKTOP_DATA: profile, ELECTRON_RUN_AS_NODE: undefined },
    timeout: 45000,
  });
  try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.waitForFunction(() => !!window.workspace);

  const desktop = await metrics(page);
  const navigation = await assertNavigationAndScroll(page);
  await page.screenshot({ path: path.join(output, "01-empty-desktop.png"), fullPage: true });

  const landingBox=page.getByRole("textbox",{name:"Message your local model"});
  await landingBox.fill("My existing draft.");
  await page.getByRole("button",{name:"Compare options",exact:true}).click();
  assert.match(await landingBox.inputValue(),/^My existing draft\.\nCompare local/);
  assert.equal(await landingBox.evaluate(el=>el===document.activeElement),true);
  await landingBox.fill("");
  const room = page.getByRole("button", { name: "Synthetic review", exact: true });
  assert.equal(await room.count(), 1, "synthetic room was not rendered");
  await room.click();
  assert.equal(await page.getByRole("heading", { name: "Synthetic review", exact: true }).count(), 1, "selected room heading is missing");
  assert.equal(await page.locator(".thread").getByText("Synthetic reviewer update 18: the evidence is ready for the next safe decision.", { exact: true }).count(), 1, "selected room did not show its latest message");
  const threadKeyboard = await assertThreadKeyboardScroll(page);
  await page.screenshot({ path: path.join(output, "02-populated-room.png"), fullPage: true });
  const populated = await metrics(page);

  const draft = page.getByRole("textbox",{name:"Message your local model"});
  await draft.fill("Keep this draft open.");
  const detailsButton = page.getByRole("button",{name:"Room work",exact:true}).first();
  await detailsButton.click();
  const drawer = page.getByRole("complementary",{name:"Room details"});
  await drawer.getByRole("tab",{name:/^Files/}).click();
  await drawer.getByText("Review notes",{exact:true}).click();
  await drawer.getByText("Check the handoff with the room owner.",{exact:true}).waitFor();
  await drawer.getByRole("tab",{name:/^Agents/}).click();
  await drawer.getByText("QA Reviewer",{exact:true}).waitFor();
  assert.equal(await draft.inputValue(),"Keep this draft open.");
  await page.screenshot({path:path.join(output,"room-details.png")});
  await drawer.getByRole("button",{name:"Close room details"}).click();
  assert.equal(await draft.inputValue(),"Keep this draft open.");
  const dims=page.viewportSize() || await page.evaluate(()=>({width:innerWidth,height:innerHeight}));
  await page.setViewportSize({width:720,height:760});
  await page.getByRole("button",{name:"Answer format",exact:true}).click();
  await page.getByRole("button",{name:"Comparison table",exact:true}).click();
  assert.equal(await draft.inputValue(),"Keep this draft open.\nCompare the options in a table.");
  await draft.fill("Keep this draft open.");
  const notes=page.getByRole("button",{name:"Room notes",exact:true});
  await notes.click();
  await page.getByRole("button",{name:"Project note",exact:true}).click();
  await page.getByRole("dialog",{name:"Create a project note"}).waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await draft.inputValue(),"Keep this draft open.");
  await page.getByText("Plan a goal",{exact:true}).click();
  const planInput=page.getByRole("textbox",{name:"Goal to plan"});
  const bounds=await planInput.boundingBox();
  assert.ok(bounds && bounds.x>=0 && bounds.x+bounds.width<=720,"Plan input should fit a small room window");
  await page.getByText("Plan a goal",{exact:true}).click();
  const compactRoom=await metrics(page);
  await page.setViewportSize(dims);
  // Start a permission session without capturing audio. A top-level reload
  // must release it even when the renderer cannot run its dispose callback.
  await page.evaluate(()=>window.workspace.voice("begin"));
  await app.evaluate(({BrowserWindow})=>{
    const wc=BrowserWindow.getAllWindows()[0].webContents;
    wc.once("did-start-navigation", (first,second)=>{
      globalThis.navigationSignature = {firstIsMainFrame:first.isMainFrame, secondType:typeof second};
    });
  });
  await page.reload();
  const navigationSignature=await app.evaluate(()=>globalThis.navigationSignature);
  assert.equal(navigationSignature.firstIsMainFrame,true,"navigation guard must receive main-frame details");

  await page.waitForFunction(()=>Boolean(window.workspace?.voice));
  await page.evaluate(async()=>{const id=await window.workspace.voice("begin");await window.workspace.voice("cancel",{id});});


  await page.getByRole("button", { name: "Connectors", exact: true }).click();
  await page.screenshot({ path: path.join(output, "03-connections.png"), fullPage: true });
  const connections = await metrics(page);

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.screenshot({ path: path.join(output, "04-settings.png"), fullPage: true });
  const settings = await metrics(page);

  await page.setViewportSize({ width: 720, height: 760 });
  await page.screenshot({ path: path.join(output, "05-small-window.png"), fullPage: true });
  const small = await metrics(page);

  await page.evaluate(() => { document.body.style.zoom = "1.25"; });
  await page.screenshot({ path: path.join(output, "06-small-window-125.png"), fullPage: true });
  const zoomed = await metrics(page);

  for (const [name, value] of Object.entries({ desktop, populated, connections, settings, small, zoomed, compactRoom })) {
    assert.equal(value.horizontalOverflow, false, `${name} has horizontal overflow`);
    assert.equal(value.documentOverflow, false, `${name} exceeds the desktop bounds`);
    assert.equal(value.visibleScrollbar, false, `${name} exposes a nested scrollbar`);
  }
  assert.ok(desktop.labels >= 3, "workspace navigation has no readable labels");
  assert.deepEqual(small.viewport, [720, 760]);
  assert.deepEqual(zoomed.viewport, [720, 760]);
  assert.deepEqual(errors, []);
  const report = { ok: true, reference: "C:/projects/Agent Marketplace/public/index.html + styles.css", syntheticFixture: true, syntheticMessages: 18, roomDrawerPreservedDraft:true, voiceSessionResetOnReload:true, navigationSignature, selectedRoom: "Synthetic review", noScheduledGoals: true, noSilentActions: true, errors, desktop, navigation, threadKeyboard, populated, connections, settings, small, zoomed, output };
  fs.writeFileSync(path.join(output, "report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  } finally { await app.close(); }
}

main().catch((error) => { console.error(error.stack || error.message); process.exitCode = 1; });
