"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../ui/wallet.js"), "utf8");
const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };

function dom(options = {}) {
  const document = { activeElement: null };
  class Element {
    constructor(tag) { this.tagName = String(tag).toLowerCase(); this.children = []; this.parentElement = null; this.attributes = {}; this._text = ""; this._value = ""; this.hidden = false; this.disabled = false; this.type = ""; }
    get isConnected() { return Boolean(this.connectedRoot || this.parentElement?.isConnected); }
    get textContent() { return this._text + this.children.map(child => child.textContent).join(""); }
    set textContent(value) { this.replaceChildren(); this._text = String(value); }
    append(...nodes) { for (const node of nodes) { if (!node) continue; node.remove(); node.parentElement = this; this.children.push(node); } }
    replaceChildren(...nodes) { for (const child of [...this.children]) child.remove(); this._text = ""; this.append(...nodes); }
    remove() { if (this.parentElement) { const p = this.parentElement; p.children.splice(p.children.indexOf(this), 1); this.parentElement = null; } }
    setAttribute(key, value) { this.attributes[key] = String(value); }
    getAttribute(key) { return this.attributes[key]; }
    querySelectorAll(selector) { return all(this).filter(node => selector === "details input, details button" ? (node.tagName === "input" || node.tagName === "button") && all(this).some(parent => parent.tagName === "details" && parent.contains(node)) : false); }
    contains(node) { return this === node || this.children.some(child => child.contains(node)); }
    get value() { return this._value; }
    set value(value) { this._value = String(value); }
  }
  document.createElement = tag => new Element(tag);
  const root = new Element("main"); root.connectedRoot = options.detached !== true; document.body = root;
  return { document, root };
}
function all(node) { return [node, ...node.children.flatMap(all)]; }
function walletStatus(connected = false) {
  return connected ? { connected: true, address: "0x" + "a".repeat(40), chain: "eip155:84532", chainName: "Base Sepolia (test)", walletName: "Coinbase", usingDefaultProjectId: true } : { connected: false, address: null, chain: null, pairing: false, usingDefaultProjectId: true };
}
function setup(t, options = {}) {
  const { document, root } = dom(options);
  const listeners = new Set();
  const observers = new Set();
  const reads = options.reads || [];
  let firstSnapshot = true;
  let snapshotCount = 0;
  let funding = options.initial || { wallet: walletStatus(false), agents: [] };
  const app = {
    onWallet(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    async walletFunding(action) { assert.equal(action, "snapshot"); snapshotCount++; if (firstSnapshot) { firstSnapshot = false; if (options.initialError) throw Error(options.initialError); return structuredClone(funding); } return reads.length ? await reads.shift()() : structuredClone(funding); },
    async payments(action) { assert.equal(action, "payments"); return options.payments || { payments: [], reservations: [], spentThisMonth: 0, limits: { perPaymentUsd: 0, monthlyUsd: 0 } }; },
    wallet: async () => ({ }),
    onWalletListeners: listeners,
  };
  class MutationObserver { constructor(callback) { this.callback = callback; observers.add(this); } observe() {} disconnect() { observers.delete(this); } }
  const context = { document, DOMParser: class {}, MutationObserver, navigator: { clipboard: { writeText: async () => {} } } };
  vm.createContext(context);
  vm.runInContext(source.replace("export async function", "async function") + "\nthis.mountWallet = mountWallet;", context);
  const mounted = context.mountWallet(root, app);
  t.after(() => { root.replaceChildren(); listeners.clear(); });
  return { root, app, funding: value => { funding = value; }, emit: () => { for (const fn of [...listeners]) fn(); }, mutate: () => { for (const observer of [...observers]) observer.callback([]); }, mounted, get snapshotCount() { return snapshotCount; }, listeners };
}

test("budget display keeps wallet connection, limits, held receipts and platform status separate",async t=>{
  const wallet=walletStatus(true);
  const h=setup(t,{initial:{wallet, agents:[{id:"a",name:"Demo",canPay:true,budget:{chain:wallet.chain,address:wallet.address,perPaymentUsd:1,monthlyUsd:5}}]},
    payments:{payments:[],reservations:[{id:"pending",status:"unknown",at:new Date().toISOString(),amountUsd:2,url:"https://example.org"}],
    agentRemaining:{a:3},spentThisMonth:2,limits:{perPaymentUsd:1,monthlyUsd:10}}});
  await h.mounted;
  for(const label of [/Availability not verified/, /3.000000 USDC remaining/, /Outcome unconfirmed/, /wallet approval required/])assert.match(h.root.textContent,label);
});
test("mounted wallet panel refreshes after a successful browser connection event", async t => {
  const h = setup(t); const mounted = await h.mounted;
  assert.match(h.root.textContent, /Other wallets/);
  h.funding({ wallet: walletStatus(true), agents: [] }); h.emit(); await tick(); await tick();
  assert.match(h.root.textContent, /Coinbase/); assert.match(h.root.textContent, /Disconnect/);
  assert.doesNotMatch(h.root.textContent, /Other wallets · QR/);
  mounted.close(); assert.equal(h.listeners.size, 0);
});

test("remaining budgets include uncertain holds, UTC boundaries and the shared cap", async () => {
  const {createX402}=require("../src/x402-pay.cjs");
  const state={wallet:{limits:{monthlyUsd:6,perPaymentUsd:1},agentBudgets:{a:{monthlyUsd:4},b:{monthlyUsd:6}},
    payments:[{agentId:"a",at:"2026-12-01",status:"paid",amountMicros:"1500000"},{agentId:"b",at:"2026-11-30",status:"paid",amountMicros:"6000000"}],
    paymentReservations:[{agentId:"a",at:"2026-12-02",status:"unknown",amountMicros:"1250000"}]}};
  const service=createX402({getState:()=>state,updateState:fn=>fn(state),now:()=>Date.parse("2026-12-10"),
    fetchImpl:()=>assert.fail("no request"),wallet:{}});
  const result=await service.rpc("payments");
  assert.deepEqual(result.agentRemaining,{a:1.25,b:3.25});
  assert.equal(result.remainingThisMonth,3.25);
});
test("a burst of wallet events coalesces while a snapshot is pending", async t => {
  const gate = deferred(), h = setup(t, { reads: [() => gate.promise, () => ({ wallet: walletStatus(true), agents: [] })] }); await h.mounted;
  h.emit(); h.emit(); h.emit(); await tick();
  gate.resolve({ wallet: walletStatus(true), agents: [] }); await tick(); await tick();
  assert.equal(h.snapshotCount, 3); assert.match(h.root.textContent, /Coinbase/); assert.match(h.root.textContent, /Disconnect/);
});

test("connected wallet state refreshes to disconnected without navigation", async t => {
  const h = setup(t); await h.mounted;
  h.funding({ wallet: walletStatus(true), agents: [] }); h.emit(); await tick();
  assert.match(h.root.textContent, /Disconnect/);
  h.funding({ wallet: walletStatus(false), agents: [] }); h.emit(); await tick();
  assert.doesNotMatch(h.root.textContent, /Disconnect/); assert.match(h.root.textContent, /Other wallets · QR/);
});

test("a failed event refresh is surfaced in the mounted panel", async t => {
  const h = setup(t); await h.mounted;
  h.app.walletFunding = async () => { throw Error("Synthetic wallet snapshot failure"); };
  h.emit(); await tick(); await tick();
  assert.match(h.root.textContent, /Synthetic wallet snapshot failure/);
});

test("a failed refresh does not lose a newer queued wallet event", async t => {
  const first = deferred(), h = setup(t, { reads: [() => first.promise, () => ({ wallet: walletStatus(true), agents: [] })] }); await h.mounted;
  h.emit(); h.emit(); await tick(); first.reject(Error("Synthetic stale snapshot failure")); await tick(); await tick();
  assert.match(h.root.textContent, /Disconnect/); assert.doesNotMatch(h.root.textContent, /Synthetic stale snapshot failure/);
});

test("detached wallet panel ignores a late refresh", async t => {
  const gate = deferred(), h = setup(t); await h.mounted;
  h.app.walletFunding = async () => gate.promise;
  h.emit(); await tick(); h.root.connectedRoot = false; h.root.replaceChildren(); h.mutate(); gate.resolve({ wallet: walletStatus(true), agents: [] }); await tick();
  assert.equal(h.root.textContent, ""); assert.equal(h.listeners.size, 0);
});

test("close during a pending refresh fences the late result and unsubscribes", async t => {
  const gate = deferred(), h = setup(t); const mounted = await h.mounted;
  h.app.walletFunding = async () => gate.promise;
  h.emit(); await tick(); mounted.close();
  gate.resolve({ wallet: walletStatus(true), agents: [] }); await tick();
  assert.equal(h.listeners.size, 0); assert.doesNotMatch(h.root.textContent, /Disconnect/);
});

test("initial mount failure removes the wallet listener", async t => {
  const h = setup(t, { initialError: "Synthetic initial wallet failure" });
  await assert.rejects(h.mounted, /Synthetic initial wallet failure/);
  assert.equal(h.listeners.size, 0);
});

test("detached host at entry does not subscribe or render", async t => {
  const h = setup(t, { detached: true });
  const mounted = await h.mounted;
  assert.equal(h.listeners.size, 0);
  assert.equal(h.root.textContent, "");
  mounted.close();
});
