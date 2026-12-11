"use strict";
(() => {
  // The SDK sends the page URL to its popup. Remove the one-use bearer BEFORE
  // loading third-party code; never put it in storage, DOM, logs or errors.
  const fragment = new URLSearchParams(location.hash.slice(1));
  let token = fragment.get("token");
  const chain = fragment.get("chain");
  history.replaceState(null, "", location.pathname);
  fragment.delete("token");
  const $ = id => document.getElementById(id);
  const connect = $("connect"), sign = $("sign"), reject = $("reject"), disconnect = $("disconnect");
  const names = { "eip155:8453": "Base · real funds", "eip155:84532": "Base Sepolia · test network" };
  let provider, session = null, pending = null, active = true, connecting = false, signing = false, polling = false, identityLocked = false;
  let generation = 0, timer;
  const report = text => { $("status").textContent = text; };
  const sameAccount = (a, b) => String(a || "").toLowerCase() === String(b || "").toLowerCase();
  const currentRequest = request => active && session && pending?.id === request.id && pending.epoch === request.epoch &&
    pending.chain === request.chain && sameAccount(pending.address, request.address);
  async function api(route, input = {}) {
    if (!active || !token) throw Error("Connection closed.");
    const response = await fetch("/browser-wallet/" + route, {
      method: "POST", credentials: "omit", cache: "no-store", redirect: "error",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify(input), signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw Error("Desktop connection is unavailable or expired.");
    return response.json();
  }
  function finish(message) {
    active = false; generation++; token = null; session = null; pending = null;
    clearInterval(timer); connect.disabled = true; connect.textContent = "Connection ended"; sign.disabled = true; reject.disabled = true; disconnect.disabled = true;
    $("request").hidden = true; $("details").textContent = ""; $("account").textContent = ""; report(message);
  }
  async function cancel(message) {
    if (!active) return;
    const ending = api("cancel").catch(() => {});
    finish(message); await ending;
  }
  function showPending(value) {
    pending = value || null;
    $("request").hidden = !pending;
    $("details").textContent = pending ? JSON.stringify({ network: names[pending.chain], address: pending.address, ...pending.request }, null, 2) : "";
    sign.disabled = !pending || signing; reject.disabled = !pending || signing;
  }
  async function identity() {
    const accounts = await provider.request({ method: "eth_accounts" });
    const hex = await provider.request({ method: "eth_chainId" });
    if (!Array.isArray(accounts) || !/^0x[0-9a-f]{40}$/i.test(accounts[0] || "") ||
        !/^0x[0-9a-f]+$/i.test(String(hex)) || BigInt(hex) !== BigInt(chain.split(":")[1])) throw Error("Wallet identity changed.");
    return accounts[0];
  }
  async function poll() {
    if (!active || polling || connecting) return;
    polling = true;
    const own = generation, observedTopic = session?.topic;
    try {
      const data = session ? await api("heartbeat", { id: session.topic, address: session.address, chain: session.chain }) : await api("session");
      if (!active || own !== generation || connecting || observedTopic !== session?.topic) return;
      if (session && (!data.session || data.session.topic !== session.topic)) throw Error("Session changed.");
      if (!session && !data.pairing) throw Error("Pairing ended.");
      showPending(data.pending);
    } catch { if (active && own === generation && !connecting && observedTopic === session?.topic) await cancel("This connection ended. Reconnect from Desktop. Ignore any wallet prompt still open."); }
    finally { polling = false; }
  }
  connect.onclick = async () => {
    if (!provider || !active || connecting || session) return;
    connecting = true; connect.disabled = true;
    const own = ++generation;
    report("Continue in Coinbase. Connecting does not move funds.");
    try {
      // Begin inside the click handler so browsers allow the wallet popup.
      await provider.request({ method: "eth_requestAccounts" });
      if (!active || own !== generation) return;
      await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x" + Number(chain.split(":")[1]).toString(16) }] });
      if (!active || own !== generation) return;
      identityLocked = true;
      const address = await identity();
      if (!active || own !== generation) return;
      const data = await api("connect", { address, chain });
      if (!active || own !== generation) return;
      if (!data.session?.topic || !sameAccount(data.session.address, address) || data.session.chain !== chain) throw Error("Session changed.");
      session = data.session;
      $("account").textContent = session.address;
      connect.textContent = "Connected"; disconnect.textContent = "Disconnect";
      report("Connected to Desktop. Return to the app to check your balance or set agent budgets. Keep this page open.");
    } catch (error) {
      if (active && own === generation) await cancel(Number(error?.code) === 4001 ? "Connection declined. You can try again from Desktop." : "Coinbase could not complete this connection. Reconnect from Desktop and check your wallet network.");
    } finally { connecting = false; }
  };
  async function sendResult(request, result) {
    if (!currentRequest(request)) return false;
    await api("sign-result", { id: request.id, epoch: request.epoch, address: request.address, chain: request.chain, ...result });
    if (currentRequest(request)) showPending(null);
    return true;
  }
  reject.onclick = async () => {
    if (!pending || signing) return;
    const request = pending; reject.disabled = true; sign.disabled = true;
    try { if (await sendResult(request, { error: "user_rejected" }) && active) report("Request rejected. Desktop did not receive a signature."); }
    catch { await cancel("The request ended. Check its receipt in Desktop before retrying."); }
  };
  sign.onclick = async () => {
    if (!pending || signing || !session) return;
    const request = pending; signing = true; sign.disabled = true; reject.disabled = true;
    try {
      const account = await identity();
      if (!currentRequest(request) || !sameAccount(account, request.address)) throw Error("Request changed.");
      const domain = request.request.domain || {};
      if (Number(domain.chainId) !== Number(chain.split(":")[1])) throw Error("Network changed.");
      const fields = [["name", "string"], ["version", "string"], ["chainId", "uint256"], ["verifyingContract", "address"], ["salt", "bytes32"]]
        .filter(([key]) => domain[key] !== undefined).map(([name, type]) => ({ name, type }));
      const typed = { ...request.request, types: { EIP712Domain: fields, ...request.request.types } };
      const signature = await provider.request({ method: "eth_signTypedData_v4", params: [request.address, JSON.stringify(typed)] });
      const signedAccount = await identity();
      if (!currentRequest(request) || !sameAccount(signedAccount, request.address)) throw Error("Request changed.");
      if (await sendResult(request, { signature }) && active) report("Signature returned to Desktop. Check the app's receipt for the payment outcome.");
    } catch (error) {
      // This SDK maps popup channel loss to 4001 too. Only our own Reject button,
      // before invoking the wallet, establishes a known refusal. Wallet failures
      // and post-sign identity errors keep the outcome uncertain.
      try { await sendResult(request, { error: "disconnected" }); } catch {}
      if (active) report("The request could not finish. Check its receipt in Desktop before retrying.");
    } finally { signing = false; if (active) { sign.disabled = !pending; reject.disabled = !pending; } }
  };
  disconnect.onclick = () => cancel("Disconnected. Return to Desktop to reconnect.");
  window.addEventListener("pagehide", () => { if (active) { void api("cancel").catch(() => {}); finish("Connection closed."); } });
  if (location.hostname !== "127.0.0.1" || !/^[A-Za-z0-9_-]{43}$/.test(token || "") || !names[chain]) {
    finish("This connection link is invalid. Open a new connection from Desktop."); return;
  }
  $("network").textContent = names[chain];
  const sdkScript = document.createElement("script"); sdkScript.src = "/browser-wallet/sdk.js";
  sdkScript.onerror = () => cancel("Coinbase could not load. Open a new connection from Desktop.");
  sdkScript.onload = () => {
    if (!active) return;
    try {
      provider = window.createBaseAccountSDK({ appName: "Agoragentic Desktop", appChainIds: [Number(chain.split(":")[1])],
        preference: { telemetry: false }, subAccounts: { creation: "manual", defaultAccount: "universal", funding: "manual" } }).getProvider();
      for (const event of ["accountsChanged", "chainChanged", "disconnect"]) provider.on(event, () => {
        if (identityLocked && active) void cancel("Wallet account or network changed. Reconnect from Desktop.");
      });
      connect.disabled = false; connect.textContent = "Continue with Coinbase";
      report("Use your Coinbase account or passkey in the wallet window. No browser extension is required.");
      timer = setInterval(poll, 5000); void poll();
    } catch { void cancel("Coinbase could not initialize. Reconnect from Desktop."); }
  };
  document.head.append(sdkScript);
})();
