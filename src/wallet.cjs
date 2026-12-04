"use strict";
const { createWalletConnect } = require("./wallet-connect.cjs");
const { createBrowserWallet } = require("./wallet-browser.cjs");

function createWallet(options = {}) {
  const readState = typeof options.readState === "function"
    ? () => options.readState(state => ({ wallet: state.wallet }))
    : options.getState || (() => ({}));
  const updateState = options.updateState || (() => {});
  const shared = { ...options, getState: readState, updateState };
  const wc = options.walletConnect || createWalletConnect(shared);
  const browser = options.browserWallet || createBrowserWallet(shared);
  let method = readState().wallet?.connectionMethod === "browser" ? "browser" : "walletconnect";
  let generation = 0, transition = 0, disposed = false;
  const transport = () => method === "browser" ? browser : wc;
  const changed = () => Error("Wallet connection changed. Start a new connection.");
  const status = () => ({ ...wc.status(), ...transport().status(), method,
    ...(transition || disposed ? { connected: false, address: null, chain: null, pairing: false } : {}) });
  const assertCurrent = (own, selected) => { if (disposed || own !== generation || selected !== transport()) throw changed(); };
  async function disconnectAll() {
    // Revoke both locally before awaiting remote teardown. The two adapters
    // share one public-session slot; obsolete cleanup must not erase its winner.
    const results = await Promise.allSettled([wc.rpc("disconnect"), browser.rpc("disconnect")]);
    if (results.some(result => result.status === "rejected")) throw Error("Wallet disconnect could not be saved. Try again before connecting.");
  }
  async function rpc(action, args = {}) {
    // A final browser-disconnect notification can reach the UI during quit.
    // It may read the disconnected snapshot without reviving either transport.
    if (action === "status") { if (!disposed && !transition) await transport().rpc("status"); return status(); }
    if (disposed) throw changed();
    if (!["connect", "connectBrowser", "disconnect", "setProjectId"].includes(action)) throw Error("Unknown wallet action.");
    const projectId = action === "setProjectId" ? String(args.projectId || "").trim() : null;
    if (projectId && !/^[a-f0-9]{32}$/i.test(projectId)) throw Error("A WalletConnect project ID is 32 hexadecimal letters and numbers.");
    const own = ++generation;
    transition = own;
    try {
      await disconnectAll();
      if (own !== generation || disposed) throw changed();
      if (action === "disconnect") return status();
      method = action === "connectBrowser" ? "browser" : "walletconnect";
      updateState(state => {
        state.wallet ??= {};
        state.wallet.connectionMethod = method;
        // The WC client was retired above. Persist synchronously; an obsolete
        // asynchronous setting operation cannot overwrite a newer preference.
        if (action === "setProjectId") {
          if (projectId) state.wallet.projectId = projectId;
          else delete state.wallet.projectId;
        }
      });
      transition = 0;
      if (action === "setProjectId") return status();
      const selected = transport();
      const result = await selected.rpc("connect", args);
      assertCurrent(own, selected);
      return result;
    } finally { if (transition === own) transition = 0; }
  }
  async function verify() {
    if (transition || disposed) throw changed();
    const own = generation, selected = transport(), result = await selected.verify();
    assertCurrent(own, selected); return result;
  }
  function signer(chain, options = {}) {
    if (transition || disposed) return null;
    const own = generation, selected = transport(), base = selected.signer(chain, options);
    if (!base) return null;
    const topic = base.sessionKey || base.topic || readState().wallet?.session?.topic || base.address;
    return { address: base.address, sessionKey: JSON.stringify([own, method, topic]),
      signTypedData: async args => {
        assertCurrent(own, selected);
        const result = await base.signTypedData(args, options);
        assertCurrent(own, selected); return result;
      },
    };
  }
  async function signTypedData(args, chain, options = {}) {
    const selected = signer(chain, options);
    if (!selected) throw Error("Connect a wallet on the requested network first.");
    return selected.signTypedData(args);
  }
  async function dispose() {
    disposed = true; generation++;
    // Quit/update is not an account disconnect. Keep WalletConnect's encrypted
    // session for restart; only the volatile browser bridge must be retired.
    await browser.dispose();
  }
  return { rpc, status, verify, signer, signTypedData, dispose };
}
module.exports = { createWallet };
