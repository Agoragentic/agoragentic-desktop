"use strict";
// Agent OS (agoragentic.com/agent-os): send a project you checked on "Check a project folder" to Agoragentic's hosted
// Agent OS, with the official agoragentic SDK and your own marketplace key. Preview is a no-spend check; Request
// deployment records a deployment request for review on your account (it charges nothing and starts nothing that
// costs money; hosted billing is authorized separately, on agoragentic.com). Deployments are listed with their status.
const clip = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);

function createAgentOs({ getState, updateState, getToken, client = (apiKey) => require("agoragentic")({ apiKey, timeout: 30000 }), now = () => Date.now() }) {
  function sdk() {
    const key = getToken();
    if (!key) throw Error("Add your Agoragentic marketplace key in Settings → Account first (or create a free account there).");
    return client(key);
  }
  function run(runId) {
    const r = (getState().ecosystem?.runs || []).find((x) => x.id === runId);
    if (!r?.packet) throw Error("That check is gone. Run it again on Check a project folder.");
    if (!r.packet.agent_os_preview_request) throw Error("This check has no Agent OS request in it. Use Preview with Micro ECF or Collect Harness evidence.");
    return r;
  }
  // The parts of a reply worth showing: status, readiness, blockers, and next steps.
  function summary(res) {
    const d = res?.deployment || res?.preview || res || {};
    const list = (v) => (Array.isArray(v) ? v : []).slice(0, 8).map((x) => clip(typeof x === "string" ? x : x?.message || x?.title || x?.reason || JSON.stringify(x), 240));
    return {
      id: d.id || d.deployment_id || null, status: clip(d.status || res?.status || (res?.ok === false ? "error" : "ok"), 60),
      ready: d.ready ?? d.readiness?.ready ?? res?.ready ?? null,
      blockers: list(d.blockers || d.readiness?.blockers || res?.blockers), nextSteps: list(d.next_steps || d.nextSteps || res?.next_steps),
      message: clip(res?.message || d.message || "", 400),
    };
  }
  function remember(runId, kind, s) {
    updateState((st) => { st.agentOs ??= {}; st.agentOs.log = [{ at: new Date(now()).toISOString(), runId, kind, ...s }, ...(st.agentOs.log || [])].slice(0, 40); });
  }
  async function preview(runId) {
    const r = run(runId);
    const s = summary(await sdk().deployPreview(r.packet));
    remember(runId, "preview", s);
    return s;
  }
  async function request(runId) {
    const r = run(runId);
    const s = summary(await sdk().createDeployment(r.packet));
    remember(runId, "request", s);
    return s;
  }
  async function deployments() {
    const res = await sdk().deployments();
    const items = Array.isArray(res) ? res : res?.deployments || res?.items || [];
    return items.slice(0, 20).map((d) => ({ id: d.id || d.deployment_id, name: clip(d.name || d.agent_name || d.id, 120), status: clip(d.status, 60), created: d.created_at || d.createdAt || null }));
  }
  async function rpc(action, p = {}) {
    if (action === "preview") return preview(String(p.runId || ""));
    if (action === "request") return request(String(p.runId || ""));
    if (action === "deployments") return deployments();
    if (action === "log") return (getState().agentOs?.log || []).slice(0, 20);
    throw Error("Unknown Agent OS action.");
  }
  return { rpc, summary };
}

module.exports = { createAgentOs };
