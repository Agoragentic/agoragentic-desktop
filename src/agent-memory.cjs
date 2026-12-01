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
function createAgentMemory(directory) {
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
  return {
    root,
    recall,
    checkpoint,
    async close() {
      if (service) await service.close();
      service = null;
    },
  };
}
module.exports = { createAgentMemory };
