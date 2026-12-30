"use strict";
const fs = require("node:fs"),
  path = require("node:path"),
  crypto = require("node:crypto");
const { createService } = require("./official-memory/src/service.cjs");
const scope = {
  project_id: "agoragentic-desktop",
  repo_id: "desktop/workspace",
};
const digest = (value) =>
  crypto.createHash("sha256").update(String(value)).digest("hex");
function createAgentMemory(directory, options = {}) {
  const getState = options.getState || (() => ({}));
  const updateState = options.updateState || ((fn) => fn(getState()));
  const githubSource = options.githubSource || null;
  const onRefresh = options.onRefresh || null;
  const memoryState = () => getState().memoryAgent || {};
  const writeMemory = (fn) => updateState((s) => fn((s.memoryAgent ??= {}), s));
  const stable = (value) => Array.isArray(value) ? value.map(stable) : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])])) : value;
  const root = path.join(directory, "Agent workspace");
  fs.mkdirSync(root, { recursive: true });
  const guide = path.join(root, "Desktop.md");
  if (!fs.existsSync(guide))
    fs.writeFileSync(
      guide,
      "# Agoragentic Desktop\nThe workspace agent reviews imported project tasks, local knowledge, connected sources and prior work. Its children research evidence, propose a next action and review the result. The Improvement lab checks guidance against examples. Open Agent activity to change the standing goal or pause its schedule.\n",
      { flag: "wx" },
    );
  let service;
  let githubGeneration = 0;
  function open() {
    if (!service) {
      service = createService({
        dataDir: path.join(directory, "Agoragentic Memory"),
      });
      service.ledger.registerRepository({
        scope,
        repo_path: root,
        request_id: "desktop-scope-" + digest(root).slice(0, 32),
        metadata: { adapter: "desktop" },
      });
    }
    return service;
  }
  async function recall(projects, signal) {
    const s = open(),
      repos = [];
    for (const p of projects.slice(0, 3)) {
      signal.throwIfAborted();
      if (!p.path || !fs.existsSync(path.join(p.path, ".git"))) continue;
      const local = {
        project_id: scope.project_id,
        repo_id: "project/" + digest(p.path).slice(0, 24),
      };
      try {
        await s.registerRepository({
          ...local,
          cwd: p.path,
          request_id: "register-" + digest(p.path).slice(0, 32),
        });
        await s.ingestGit({ ...local, max_commits: 5 });
        const brief = await s.briefing({
          ...local,
          max_items: 3,
          token_budget: 400,
        });
        repos.push({
          name: p.name,
          claims: (brief.data?.claims || [])
            .slice(0, 3)
            .map((claim) => ({
              id: claim.id || claim.memory_id,
              title: claim.title || claim.summary,
              evidence: (claim.evidence || [])
                .map((e) => e.evidence_id)
                .slice(0, 2),
            })),
        });
      } catch (e) {
        repos.push({
          name: p.name,
          error: e.code || "Git ingestion unavailable",
        });
      }
    }
    const brief = await s.briefing({
      ...scope,
      max_items: 4,
      token_budget: 600,
    });
    return {
      repositories: repos,
      claims: (brief.data?.claims || [])
        .slice(0, 4)
        .map((c) => ({ id: c.id || c.memory_id, title: c.title || c.summary })),
      ledger: "Agoragentic Memory SQLite",
    };
  }
  async function checkpoint({ receiptKey, summary, nextAction }) {
    const s = open(),
      request = "desktop-" + digest(receiptKey).slice(0, 32);
    const output = await s.checkpoint({
      ...scope,
      request_id: request,
      session_id: receiptKey.slice(0, 32),
      summary,
      next_action: nextAction,
    });
    const brief = await s.briefing({
        ...scope,
        max_items: 5,
        token_budget: 650,
      }),
      daily = await s.daily_summary({ ...scope });
    return {
      memoryId:
        output.data?.memory_id ||
        output.data?.checkpoint_id ||
        output.data?.structured_memory_ids?.[0],
      evidence: (output.evidence || []).map((e) => e.evidence_id).slice(0, 4),
      claimCount: brief.data?.claims?.length || 0,
      dailySummary: daily.schema || daily.data?.schema || "daily_summary",
      database: "Agoragentic Memory/agoragentic-memory.sqlite",
    };
  }
  // Only a host-approved local project may consult its previously ingested
  // Git observations. No broad workspace, account or GitHub fallback.
  function projectHistory(project, query, alternatives) {
    const { repositoryIdentity, runGit } = require("./official-memory/src/git/ingest.cjs");
    const { hybridSearch } = require("./official-memory/src/retrieval/hybrid.cjs");
    const local = { project_id: scope.project_id, repo_id: "project/" + digest(project.path).slice(0, 24) };
    const ledger = open().ledger;
    const registration = ledger.listRepositories({ project_id: local.project_id })
      .find(row => row.scope.repo_id === local.repo_id);
    if (!registration) return { status: "unindexed", items: [] };
    const identity = repositoryIdentity(project.path);
    if (registration.metadata.identity_digest !== identity.identity_digest ||
        identity.root !== fs.realpathSync.native(project.path)) throw Error("Project registration changed.");
    const search = hybridSearch(ledger, local, { query, alternatives, types: ["commit"] });
    // Paths alone are not repository identities. A checkout may have been
    // replaced or rewritten since ingestion. Bind this read to reachable HEAD.
    const head = () => runGit(identity.root, ["--no-replace-objects", "rev-parse", "--verify", "HEAD"]).trim();
    const tip = head();
    const candidates = search.items.filter(m => m.type === "commit" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(m.metadata?.sha) &&
      m.evidence.some(e => e.kind === "git_commit")).slice(0, 6);
    const reachable = candidates.filter(m => runGit(identity.root, ["--no-replace-objects", "merge-base", "--is-ancestor",
      m.metadata.sha, tip], { allowFailure: true, timeoutMs: 1500 }) !== null);
    if (tip !== head()) throw Error("Project revision changed.");
    const items = reachable.slice(0, 3).map(m => ({
        memory_id: m.id, title: m.title, commit: m.metadata.sha,
        evidence_ids: m.evidence.filter(e => e.kind === "git_commit").map(e => e.evidence_id),
      }));
    return { status: items.length ? reachable[0].retrieval.status : "missing", items,
      source_truncated: search.source_truncated || search.items.length > 6 || reachable.length > 3, proves_merge_or_deployment: false };
  }
  function repoChoice(repo, account) {
    if (!repo || !Number.isSafeInteger(Number(repo.id)) || !/^[^/]+\/[^/]+$/.test(String(repo.fullName || ""))) throw Error("Choose a valid GitHub repository from the offered list.");
    return { id: Number(repo.id), fullName: String(repo.fullName), private: repo.private === true, account: { id: Number(account.id), login: String(account.login || "") } };
  }
  async function configureGithub({ repositories = [], expectedAccount } = {}) {
    const generation = ++githubGeneration;
    if (!githubSource?.list) throw Error("GitHub memory is unavailable until the GitHub source is configured.");
    const offeredRepos = [];
    let offeredAccount = null;
    for (let page = 1; page <= 20; page++) {
      const offered = await githubSource.list({ page, perPage: 50 });
      if (generation !== githubGeneration) return githubBriefing();
      offeredAccount ||= offered.account;
      if (Number(offered.account?.id) !== Number(offeredAccount?.id)) throw Error("The connected GitHub account changed while listing repositories.");
      offeredRepos.push(...(offered.repositories || []));
      if (!offered.hasMore || !(offered.repositories || []).length) break;
    }
    const account = offeredAccount;
    if (expectedAccount && Number(expectedAccount.id) !== Number(account.id)) throw Error("The connected GitHub account changed. Reconnect it.");
    const map = new Map(offeredRepos.map((r) => [String(r.id), r]));
    const selected = repositories.slice(0, 8).map((r) => {
      const source = map.get(String(r.id));
      if (!source || String(source.fullName).toLowerCase() !== String(r.fullName).toLowerCase()) throw Error("Choose repositories from the current GitHub account.");
      return repoChoice(source, account);
    });
    writeMemory((m) => { m.enabled = selected.length > 0; m.status = selected.length ? "ready" : "empty"; m.account = { id: Number(account.id), login: String(account.login || "") }; m.repositories = selected; m.snapshots = {}; m.changes = []; m.updatedAt = new Date().toISOString(); });
    return refreshGithub();
  }
  async function refreshGithub() {
    const generation = githubGeneration;
    const current = memoryState();
    if (!current.enabled || !current.repositories?.length) return githubBriefing();
    if (!githubSource?.activity) throw Error("GitHub memory is unavailable.");
    const changes = [], snapshots = { ...(current.snapshots || {}) };
    for (const repo of current.repositories.slice(0, 8)) {
      if (generation !== githubGeneration) return githubBriefing();
      try {
        const activity = await githubSource.activity({ repoId: repo.id, fullName: repo.fullName, expectedAccount: current.account });
        if (generation !== githubGeneration) return githubBriefing();
        const bounded = { defaultBranch: String(activity.defaultBranch || "").slice(0, 80), pushedAt: activity.pushedAt || null, items: (activity.items || []).slice(0, 30).map((x) => ({ id: x.id, number: x.number, title: String(x.title || "").slice(0, 220), state: x.state, updatedAt: x.updatedAt, comments: x.comments, type: x.type === "pull-request" ? "pull-request" : "issue", source: /^https:\/\/github\.com\/[^/]+\/[^/]+\/(?:issues|pull)\/\d+$/.test(String(x.source || "")) ? x.source : "https://github.com/" + repo.fullName + "/" + (x.type === "pull-request" ? "pull" : "issues") + "/" + x.number })) };
        const digestValue = digest(JSON.stringify(stable(bounded)));
        const previous = snapshots[repo.fullName];
        if (previous && previous.digest !== digestValue) {
          const before = new Map((previous.activity?.items || []).map((item) => [String(item.id), item]));
          const changedItems = bounded.items.filter((item) => JSON.stringify(before.get(String(item.id)) || null) !== JSON.stringify(item)).slice(0, 8).map((item) => ({ title: item.title, state: item.state, type: item.type, source: item.source }));
          changes.push({ repo: repo.fullName, at: new Date().toISOString(), source: "https://github.com/" + repo.fullName, summary: changedItems.length ? `${changedItems.length} GitHub item${changedItems.length === 1 ? "" : "s"} changed` : "GitHub activity changed", items: changedItems, digest: digestValue });
        }
        snapshots[repo.fullName] = { digest: digestValue, activity: bounded, checkedAt: new Date().toISOString() };
      } catch (e) {
        const message = String(e?.message || e || "");
        const revoked = /account changed|access changed|reconnect|linked GitHub repository changed|HTTP (401|403|404)\b|sign in to GitHub/i.test(message);
        const status = revoked ? "revoked" : "offline";
        const error = revoked
          ? "GitHub access changed or was revoked."
          : "GitHub could not be reached; the last verified briefing was retained.";
        writeMemory((m) => {
          m.status = status; m.lastError = error;
          if (revoked) { m.enabled = false; delete m.account; delete m.repositories; delete m.snapshots; delete m.changes; }
        });
        const failed = { ...githubBriefing(), status, error };
        if (onRefresh) await onRefresh(failed).catch(() => {});
        return failed;
      }
    }
    writeMemory((m) => { m.status = "ready"; m.lastError = null; m.snapshots = snapshots; m.changes = [...changes, ...(m.changes || [])].slice(0, 40); m.updatedAt = new Date().toISOString(); });
    const briefing = githubBriefing();
    if (onRefresh) await onRefresh(briefing).catch(() => {});
    return briefing;
  }
  function githubBriefing() {
    const m = memoryState();
    if (!m.enabled || m.status === "revoked") return { enabled: false, status: m.status || "empty", account: null, repositories: [], changes: [], sources: [], ...(m.lastError ? { error: m.lastError } : {}), ...(m.agentId ? { agentId: m.agentId, conversationId: m.conversationId } : {}) };
    const repositories = (m.repositories || []).map((r) => { const a = m.snapshots?.[r.fullName]?.activity; return { fullName: r.fullName, private: r.private, defaultBranch: a?.defaultBranch || "", pushedAt: a?.pushedAt || null, recent: (a?.items || []).slice(0, 5).map((x) => ({ title: x.title, state: x.state, type: x.type === "pull-request" ? "pull-request" : "issue", updatedAt: x.updatedAt, source: /^https:\/\/github\.com\/[^/]+\/[^/]+\/(?:issues|pull)\/\d+$/.test(String(x.source || "")) ? x.source : "https://github.com/" + r.fullName + "/" + (x.type === "pull-request" ? "pull" : "issues") + "/" + x.number })) }; });
    return { enabled: true, status: m.status || "ready", account: m.account || null, repositories, changes: (m.changes || []).slice(0, 20), sources: repositories.map((r) => ({ title: r.fullName, url: "https://github.com/" + r.fullName })), ...(m.lastError ? { error: m.lastError } : {}), ...(m.agentId ? { agentId: m.agentId, conversationId: m.conversationId } : {}) };
  }
  async function memoryRpc(action, input = {}) {
    if (action === "snapshot" || action === "briefing") return githubBriefing();
    if (action === "configureGithub") return configureGithub(input);
    if (action === "refreshGithub") return refreshGithub();
    if (action === "setEnabled") { githubGeneration++; writeMemory((m) => { m.enabled = input.enabled === true && Array.isArray(m.repositories) && m.repositories.length > 0; m.status = m.enabled ? "ready" : "paused"; }); return githubBriefing(); }
    if (action === "forget") { githubGeneration++; writeMemory((m) => { delete m.account; delete m.repositories; delete m.snapshots; delete m.changes; delete m.lastError; delete m.agentId; delete m.conversationId; m.enabled = false; m.status = "empty"; }); return githubBriefing(); }
    throw Error("Unknown Memory Agent action.");
  }
  return {
    root,
    recall,
    projectHistory,
    checkpoint,
    memoryRpc,
    githubBriefing,
    async close() {
      if (service) await service.close();
      service = null;
    },
  };
}
module.exports = { createAgentMemory };
