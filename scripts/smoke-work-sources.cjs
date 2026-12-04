"use strict";
const { readSmokeWorkspace } = require("./smoke-workspace-storage.cjs");

// True Electron UI/backend rehearsal. The only synthetic boundary is remote
// HTTP: an Undici MockAgent is installed inside this isolated Electron main
// process before the renderer opens the work-source picker. No IPC or renderer
// methods are replaced.
const { _electron } = require("playwright-core");
const fs = require("node:fs");
const installedPath=process.argv.slice(2).find(arg=>!arg.startsWith("--"));
const realModel=process.argv.includes("--real-model");
const liveSeed=process.env.AGORA_PUBLIC_REPO_SMOKE_PROFILE;
const path = require("node:path");
const http = require("node:http");
const assert = require("node:assert/strict");

const root = path.resolve(__dirname, "..");
const electron = path.resolve(root, "node_modules/electron/dist/electron.exe");
const run = fs.mkdtempSync(path.join(root, ".smoke-work-sources-ui-"));
const profile = path.join(run, "profile"); fs.mkdirSync(profile, { recursive: true });
const chatId = "source-chat", userId = "desktop-smoke-user";
const gmailAccount = "ca_smoke_gmail", notionAccount = "ca_smoke_notion";
let repo = { fullName: "fixture-owner/source-project", url: "https://github.com/fixture-owner/source-project" };
let modelServer, desktop;

function seed(endpoint) {
  const live=liveSeed?readSmokeWorkspace(liveSeed):null;
  const selected=live?.conversations.find(c=>c.githubRepo)?.githubRepo;
  if(live && (!selected || selected.repo.private || !live.accounts.github.cliLinked)) throw Error("A public GitHub CLI smoke profile is required.");
  if(selected)repo=selected.repo;
  fs.writeFileSync(path.join(profile, "workspace.json"), JSON.stringify({
    version: 1, setupComplete: true, managedUserId: userId, ...(selected?{accounts:{github:{cliLinked:true,account:selected.account}}}:{}),
    settings: realModel?{provider:"starter",model:""}:{provider:"server", endpoint, model:"fixture"},
    composio: { pending: [], connections: [
      { id: gmailAccount, provider: "gmail", userId, authConfigId: "ac_smoke_gmail", status: "ACTIVE" },
      { id: notionAccount, provider: "notion", userId, authConfigId: "ac_smoke_notion", status: "ACTIVE" },
    ] },
    agentRuntime: "desktop",
    conversations: [{ id: chatId, title: "source-project blockers", updated: new Date().toISOString(), messages: [{ role: "assistant", kind: "github-blocker-brief", content: "Fixture repo selection" }], githubRepo: {
      selectionId: "repo-smoke-1", repo, rows: [{ line: "Design review is pending.", label: "Issue #7", url: repo.url + "/issues/7" }], ...(selected||{}), watch: null,
    } }],
    connections: { sources: [], records: [], activity: [] },
    autopilot: { enabled: false, everEnabled: true, running: false, paused: true, cadenceMs: 900000, steps: [], receipts: [], events: [] },
  }, null, 2));
}

function startModel() {
  return new Promise(resolve => {
    modelServer = http.createServer(async (req, res) => {
      for await (const _chunk of req) {}
      if (req.method !== "POST") { res.writeHead(404); return res.end(); }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ choices: [{ message: { content: "Smoke follow-up: design review is now approved; please confirm the rollout owner." } }] }));
    }).listen(0, "127.0.0.1", () => resolve("http://127.0.0.1:" + modelServer.address().port + "/v1"));
  });
}

async function installTransport(initial) {
  await desktop.evaluate(({ app },{root,initial}) => {
    const path = process.getBuiltinModule("node:path");
    const requireFromApp = process.getBuiltinModule("node:module").createRequire(path.join(root, "package.json"));
    const { MockAgent, setGlobalDispatcher } = requireFromApp("undici");
    const agent = new MockAgent(); agent.disableNetConnect(); agent.enableNetConnect(/^(127\.0\.0\.1|localhost)(:\d+)?$/);
    const broker = agent.get("https://backend.composio.dev");
    const generation = { value: initial }, calls = [];
    globalThis.__workSourceFixture = { agent, generation, calls };
    for (const [id, provider] of [["ca_smoke_gmail", "gmail"], ["ca_smoke_notion", "notion"]]) {
      broker.intercept({ method: "GET", path: "/api/v3.1/connected_accounts/" + id }).reply(200, { id, user_id: "desktop-smoke-user", toolkit: { slug: provider }, auth_config: { id: "ac_smoke_" + provider }, status: "ACTIVE" }).persist();
    }
    broker.intercept({ method: "POST", path: "/api/v3.1/tools/execute/proxy" }).reply(200, options => {
      const body = JSON.parse(Buffer.from(options.body).toString("utf8")); calls.push(body.endpoint);
      if (body.connected_account_id === "ca_smoke_gmail") {
        if (body.endpoint.includes("/threads?")) return { status: 200, data: { threads: [{ id: "thread_smoke_1" }], nextPageToken: null } };
        if (body.endpoint.includes("format=metadata")) return { status: 200, data: { id: "thread_smoke_1", messages: [{ payload: { headers: [{ name: "Subject", value: "Smoke design review" }] } }] } };
        if (body.endpoint.includes("format=full")) return { status: 200, data: { id: "thread_smoke_1", messages: [{ id: "message_smoke_1", snippet: generation.value === 1 ? "Design review is pending." : "Design review is approved." }] } };
      }
      if (body.connected_account_id === "ca_smoke_notion") {
        if (body.endpoint === "https://api.notion.com/v1/search") return { status: 200, data: { results: [{ object: "page", id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", url: "https://www.notion.so/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", properties: { Name: { title: [{ plain_text: "Smoke delivery plan" }] } } }], has_more: false } };
        if (body.endpoint.includes("/blocks/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/children")) return { status: 200, data: { results: [{ id: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", type: "paragraph", paragraph: { rich_text: [{ plain_text: generation.value === 1 ? "Awaiting design review." : "Design review approved." }] } }], has_more: false } };
      }
      throw new Error("Unexpected synthetic provider endpoint: " + body.endpoint);
    }).persist();
    setGlobalDispatcher(agent);
  },{root,initial});
}

async function poll(check, message, timeout = 30000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 150)); }
  throw Error(message);
}

(async () => {
  const endpoint = await startModel(); seed(endpoint);
  const errors=[];
  async function launch(generation) {
    desktop=await _electron.launch({executablePath:installedPath?path.resolve(installedPath):electron,args:installedPath?[]:[root],env:{...process.env,AGORAGENTIC_DESKTOP_DATA:profile,COMPOSIO_API_KEY:"synthetic-only",ELECTRON_RUN_AS_NODE:undefined},timeout:45000});
    await installTransport(generation);
    const p=await desktop.firstWindow();p.setDefaultTimeout(30000);p.on("pageerror",e=>errors.push(e.message));return p;
  }
  async function say(page,text) {
    const box=page.locator(".compose textarea");
    await box.fill(text);await box.press("Enter");
    await page.waitForFunction(()=>!document.querySelector(".compose textarea")?.disabled,{},{timeout:120000});
  }
  try {
    let page=await launch(1);
    await page.getByRole("button", { name: "source-project blockers", exact: true }).click();
    await page.getByRole("button", { name: "Choose work sources", exact: true }).click();
    await page.getByRole("button", { name: "Gmail", exact: true }).click();
    await poll(async () => (await page.locator(".work-source-item input[type=checkbox]").count()) > 0, "Gmail picker did not load source records.");
    await page.locator(".work-source-item input[type=checkbox]").first().check();
    await page.getByRole("button", { name: "Notion", exact: true }).click();
    await page.locator(".work-source-item input[type=checkbox]").first().check();
    await page.getByRole("button", { name: "Save selected sources", exact: true }).click();
    await poll(async () => (await page.evaluate(id => window.workspace.chat("get", { id }), chatId)).messages.some(message => message.workSources?.length === 2), "Picker save did not post source citations.");
    let chat = await page.evaluate(id => window.workspace.chat("get", { id }), chatId);
    assert.ok(chat.messages.some(message => message.kind === "work-source-selection"));
    await desktop.evaluate(() => { globalThis.__workSourceFixture.generation.value = 2; });
    await say(page,"what changed?");
    await poll(async () => (await page.evaluate(id => window.workspace.chat("get", { id }), chatId)).messages.some(message => message.kind === "work-source-refresh" && /approved/i.test(message.content)), "Changed source brief was not posted in the same chat.");
    chat = await page.evaluate(id => window.workspace.chat("get", { id }), chatId);
    assert.ok(chat.messages.some(message => message.workSources?.length === 2));
    assert.ok(chat.messages.some(m=>m.kind==="work-source-refresh" && m.followUpDraft),"Change brief did not automatically include its draft.");
    await say(page,"draft the follow-up");
    await page.getByText("Draft follow-up",{exact:true}).last().waitFor({timeout:120000});
    chat=await page.evaluate(id=>window.workspace.chat("get",{id}),chatId);
    const draft=chat.messages.findLast(m=>m.kind==="work-source-draft" && m.followUpDraft);assert.ok(draft.followUpDraft.trim());assert.equal(draft.workSources.length,2);
    assert.match(draft.followUpDraft,/design review|review.{0,30}approv/i);assert.ok(draft.followUpDraft.length<2000);
    await page.getByText("Draft follow-up",{exact:true}).last().click();
    await page.screenshot({path:path.join(run,"sources.png")});
    let restarted=false,duplicateSuppressed=false;
    if(liveSeed) {
      await say(page,"watch this");await page.getByRole("button",{name:"Stop watching",exact:true}).waitFor();
      const before=await page.evaluate(id=>window.workspace.chat("get",{id}),chatId);
      await desktop.close();page=await launch(1);
      const read=()=>page.evaluate(id=>window.workspace.chat("get",{id}),chatId);
      await poll(async()=>(await read()).messages.slice(before.messages.length).some(m=>m.kind==="work-source-refresh" && m.content.includes("pending")), "Source-only change was not delivered after restart.",90000);
      const first=await read();assert.equal(first.githubRepo.watch.id,before.githubRepo.watch.id);restarted=true;
      await desktop.close();page=await launch(1);
      await poll(async()=>{const c=await read(),calls=await desktop.evaluate(()=>globalThis.__workSourceFixture.calls);return c.githubRepo.lastCheckedAt!==first.githubRepo.lastCheckedAt && calls.some(x=>x.includes("/children"));},"No unchanged restart poll.",90000);
      assert.equal((await read()).messages.filter(m=>m.privateWork).length,first.messages.filter(m=>m.privateWork).length);duplicateSuppressed=true;
      await page.getByRole("button",{name:"source-project blockers",exact:true}).click();
      await say(page,"stop watching");
    }
    await page.getByRole("button",{name:"Choose work sources",exact:true}).click();
    const remove=page.getByRole("button",{name:"Remove",exact:true});await remove.first().click();await remove.first().click();
    await page.getByRole("button",{name:"Save selected sources",exact:true}).click();
    await poll(async()=>!(await page.evaluate(id=>window.workspace.workSources("snapshot",{conversationId:id}),chatId)).selected.length,"Source removal did not persist.");
    const after=await page.evaluate(id=>window.workspace.chat("get",{id}),chatId);assert.ok(!after.messages.some(m=>m.privateWork));
    assert.deepEqual(errors,[]);
    const evidence=path.join(run,"work-sources-ui.json");
    const receipt={ok:true,executable:installedPath||electron,realModel,ui:true,sameChat:true,changed:true,draft:draft.followUpDraft,draftMethod:draft.draftMethod,automaticDraft:true,sourceCount:draft.workSources.length,restarted,duplicateSuppressed,removed:true,rendererErrors:errors,providerTransport:"Synthetic managed Gmail and Notion over production Composio adapter",github:liveSeed?repo.fullName:"fixture"};
    fs.writeFileSync(evidence,JSON.stringify(receipt,null,2));console.log(JSON.stringify({...receipt,draft:true,evidence}));
  } finally {
    await desktop.evaluate(() => globalThis.__workSourceFixture?.agent?.close?.()).catch(() => {});
    await desktop.close(); modelServer.close();
  }
})().catch(error => { console.error(error.stack || error); try { modelServer?.close(); } catch {} process.exitCode = 1; });
