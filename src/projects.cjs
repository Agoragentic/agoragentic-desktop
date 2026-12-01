"use strict";

const crypto = require("node:crypto");
const path = require("node:path");
const fs = require("node:fs");

const now = () => new Date().toISOString();
const id = (prefix) => `${prefix}_${crypto.randomUUID()}`;

function ensureWorkspace(state) {
  if (!state.workspace || typeof state.workspace !== "object")
    state.workspace = {};
  for (const key of ["projects", "agents", "tasks", "handoffs", "activity"]) {
    if (!Array.isArray(state.workspace[key])) state.workspace[key] = [];
  }
  return state.workspace;
}

function text(value, fallback = "") {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function required(value, label) {
  const result = text(value);
  if (!result) throw new Error(`${label} is required`);
  return result;
}

const taskStatuses = new Set(["todo", "in_progress", "blocked", "done"]);
const handoffStatuses = new Set(["ready", "in_progress", "blocked", "done"]);

function readAgentHarness(projectPath) {
  try {
    const root = fs.realpathSync(projectPath);
    const manifestPath = path.join(
      root,
      ".agoragentic",
      "agent-os-harness.json",
    );
    const stat = fs.lstatSync(manifestPath);
    if (!stat.isFile() || stat.size > 256 * 1024) return null;
    const realManifest = fs.realpathSync(manifestPath);
    if (realManifest !== manifestPath) return null;
    const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    const manifest = parsed?.agent_manifest;
    if (
      parsed?.schema !== "agoragentic.agent-os.harness.v1" ||
      !manifest ||
      typeof manifest !== "object"
    )
      return null;
    if (
      ![manifest.name, manifest.framework, manifest.primary_goal].every(
        (value) => typeof value === "string" && value.trim(),
      )
    )
      return null;
    return {
      name: manifest.name.trim(),
      framework: manifest.framework.trim(),
      goal: manifest.primary_goal.trim(),
      source: manifestPath,
    };
  } catch {
    return null;
  }
}

function findOrThrow(items, key, value, label) {
  const item = items.find((entry) => entry[key] === value);
  if (!item) throw new Error(`${label} not found`);
  return item;
}

function handoffMarkdown(handoff, project, agent) {
  const lines = [
    `# ${handoff.title}`,
    "",
    `- Project: ${project ? project.name : "Unassigned"}`,
    `- Project path: ${project?.path || "Not selected"}`,
    `- Agent: ${agent ? agent.name : "Unassigned"}`,
    `- Created: ${handoff.createdAt}`,
    `- Status: ${handoff.status}`,
    "",
    "## Objective",
    "",
    handoff.objective || "Define the intended outcome.",
    "",
    "## Context",
    "",
    handoff.context || "No additional context supplied.",
    "",
    "## Next steps",
    "",
    ...(handoff.nextSteps.length
      ? handoff.nextSteps.map((step) => `- ${step}`)
      : ["- Add the first concrete step."]),
    "",
    "## Acceptance criteria",
    "",
    ...(handoff.acceptance.length
      ? handoff.acceptance.map((item) => `- [ ] ${item}`)
      : ["- Record the observed result and evidence."]),
    "",
    "## Progress log",
    "",
    ...(handoff.progress.length
      ? handoff.progress.map((entry) => `- ${entry.at} — ${entry.summary}`)
      : ["- No progress recorded yet."]),
    "",
  ];
  return `${lines.join("\n")}\n`;
}

function createProjects({
  getState,
  updateState,
  pickFolder,
  saveMarkdown,
  getLocalRunner,
}) {
  const drafting = new Set();
  if (typeof getState !== "function" || typeof updateState !== "function")
    throw new TypeError("getState and updateState are required");
  const state = getState();
  ensureWorkspace(state);

  return async function projects(action, payload = {}) {
    const current = getState();
    const workspace = ensureWorkspace(current);
    switch (action) {
      case "snapshot":
        return JSON.parse(JSON.stringify(workspace));
      case "importProject": {
        const path = await pickFolder?.();
        if (!path) return { cancelled: true };
        const existing = workspace.projects.find(
          (item) => item.path.toLowerCase() === String(path).toLowerCase(),
        );
        if (existing) return { duplicate: true, project: existing };
        const harness = readAgentHarness(path);
        const project = {
          id: id("project"),
          name: text(
            payload.name,
            path.split(/[\\/]/).filter(Boolean).pop() || "Project",
          ),
          path,
          description: text(payload.description),
          agentManifest: harness || null,
          agentId: null,
          createdAt: now(),
          updatedAt: now(),
        };
        updateState((next) => {
          const w = ensureWorkspace(next);
          w.projects.push(project);
          if (harness) {
            const linked = {
              id: id("agent"),
              name: harness.name,
              framework: harness.framework,
              goal: harness.goal,
              endpoint: "",
              operator: "",
              capabilities: [],
              source: harness.source,
              projectId: project.id,
              createdAt: now(),
              status: "available",
            };
            w.agents.push(linked);
            require("./room-agents.cjs").assignPortraits(w.agents);
            project.agentId = linked.id;
          }
          return project;
        });
        return project;
      }
      // A room agent's own model (as Linger's per-agent Runtime settings): a checked settings object, or null.
      case "setAgentModel": {
        const model = payload.model;
        if (model && !(["starter", "library", "subscription"].includes(model.provider) || /^[a-z][a-z0-9-]{1,40}$/.test(model.provider || ""))) throw Error("Unknown model.");
        let found = null;
        updateState((next) => {
          ensureWorkspace(next);
          const agent = (next.workspace.agents || []).find((a) => a.id === payload.id);
          if (!agent) throw Error("That agent no longer exists.");
          if (!model) delete agent.model;
          else agent.model = { provider: model.provider, model: String(model.model || "").slice(0, 200), ...(model.runtime ? { runtime: String(model.runtime) } : {}), ...(model.effort ? { effort: String(model.effort) } : {}) };
          // A personal agent in a room is the same agent: its model is set on the personal agent too.
          const personal = agent.personal && next.personalAgents?.agents?.find((a) => a.id === agent.id);
          if (personal) { if (agent.model) personal.model = agent.model; else delete personal.model; }
          found = { id: agent.id, name: agent.name, model: agent.model || null };
        });
        return found;
      }
      case "registerAgent": {
        const agent = {
          id: id("agent"),
          name: required(payload.name, "Agent name"),
          goal: text(payload.goal).slice(0,600),
          portrait: Number.isInteger(payload.portrait) ? payload.portrait : undefined,
          // A new agent without a chosen portrait gets its own generated look.
          ...(Number.isInteger(payload.portrait) ? {} : { avatarSeed: Number.isSafeInteger(payload.avatarSeed) && payload.avatarSeed > 0 && payload.avatarSeed <= 0xffffffff ? payload.avatarSeed : require("./portrait-library.cjs").pickSeed(require("./portrait-library.cjs").usedSeeds(getState())) }),
          endpoint: text(payload.endpoint),
          operator: text(payload.operator),
          capabilities: Array.isArray(payload.capabilities)
            ? payload.capabilities.map(String).filter(Boolean)
            : [],
          createdAt: now(),
          status: "available",
        };
        updateState((next) => {
          const agents=ensureWorkspace(next).agents;
          agents.push(agent);
          require("./room-agents.cjs").assignPortraits(agents);
          return agent;
        });
        return agent;
      }
      case "createTask": {
        findOrThrow(workspace.projects, "id", payload.projectId, "Project");
        if (payload.assigneeId)
          findOrThrow(workspace.agents, "id", payload.assigneeId, "Agent");
        const task = {
          id: id("task"),
          projectId: payload.projectId,
          assigneeId: payload.assigneeId || null,
          title: required(payload.title, "Task title"),
          description: text(payload.description),
          status: "todo",
          createdAt: now(),
          updatedAt: now(),
          progress: [],
        };
        updateState((next) => {
          ensureWorkspace(next).tasks.push(task);
          return task;
        });
        return task;
      }
      case "setTaskStatus": {
        if (!taskStatuses.has(payload.status))
          throw new Error("Invalid task status");
        let result;
        updateState((next) => {
          const w = ensureWorkspace(next);
          result = findOrThrow(w.tasks, "id", payload.taskId, "Task");
          result.status = payload.status;
          result.updatedAt = now();
          return result;
        });
        return result;
      }
      case "recordProgress": {
        const summary = text(payload.summary);
        if (!summary) throw new Error("Progress summary is required");
        if (payload.status !== undefined && !taskStatuses.has(payload.status))
          throw new Error("Invalid task status");
        let result;
        updateState((next) => {
          const w = ensureWorkspace(next);
          result = findOrThrow(w.tasks, "id", payload.taskId, "Task");
          const entry = {
            at: now(),
            summary,
            source: text(payload.source, "operator"),
          };
          result.progress.push(entry);
          result.updatedAt = entry.at;
          if (payload.status) result.status = payload.status;
          return result;
        });
        return result;
      }
      case "draftHandoff": {
        const project = findOrThrow(
          workspace.projects,
          "id",
          payload.projectId,
          "Project",
        );
        const agent = payload.agentId
          ? findOrThrow(workspace.agents, "id", payload.agentId, "Agent")
          : null;
        const objective = required(payload.objective, "Objective");
        if (objective.length > 1000)
          throw Error("Keep the handoff objective under 1,000 characters.");
        if (drafting.has(project.id))
          throw Error("A draft is already running for this project.");
        drafting.add(project.id);
        try {
          const model = await getLocalRunner();
          const signal = AbortSignal.timeout(150000);
          const tasks = workspace.tasks
            .filter((t) => t.projectId === project.id && t.status !== "done")
            .slice(-10)
            .map((t) => ({ title: t.title.slice(0, 180), status: t.status }));
          const packet = JSON.stringify({
            project: project.name,
            assignee: agent?.name,
            objective,
            tasks,
          }).slice(0, 4500);
          const draft = await model.complete(
            [
              {
                role: "system",
                content:
                  "Draft a short project handoff with next steps, dependencies, and an acceptance check. Use only the supplied facts. Identify missing facts explicitly.",
              },
              { role: "user", content: packet },
            ],
            signal,
          );
          const review = await model.complete(
            [
              {
                role: "system",
                content:
                  "Review this draft handoff against the given project facts. Identify the most important unsupported claim or missing acceptance check, or report that you found none. Respond in two sentences.",
              },
              {
                role: "user",
                content: packet + "\nDraft:\n" + draft.slice(0, 2500),
              },
            ],
            signal,
          );
          if (!draft || !review)
            throw Error("The local model returned an incomplete handoff.");
          return {
            model: model.model,
            draft,
            review,
            projectId: project.id,
            agentId: agent?.id || null,
            objective,
          };
        } finally {
          drafting.delete(project.id);
        }
      }
      case "createHandoff": {
        const project = findOrThrow(
          workspace.projects,
          "id",
          payload.projectId,
          "Project",
        );
        if (payload.agentId)
          findOrThrow(workspace.agents, "id", payload.agentId, "Agent");
        const handoff = {
          id: id("handoff"),
          projectId: project.id,
          agentId: payload.agentId || null,
          title: required(payload.title, "Handoff title"),
          objective: required(payload.objective, "Handoff objective"),
          context: text(payload.context),
          nextSteps: Array.isArray(payload.nextSteps)
            ? payload.nextSteps
                .map(String)
                .map((v) => v.trim())
                .filter(Boolean)
            : [],
          acceptance: Array.isArray(payload.acceptance)
            ? payload.acceptance
                .map(String)
                .map((v) => v.trim())
                .filter(Boolean)
            : [],
          progress: [],
          status: "ready",
          createdAt: now(),
          updatedAt: now(),
        };
        updateState((next) => {
          ensureWorkspace(next).handoffs.push(handoff);
          return handoff;
        });
        return handoff;
      }
      case "recordHandoffProgress": {
        const summary = text(payload.summary);
        if (!summary) throw new Error("Progress summary is required");
        if (
          payload.status !== undefined &&
          !handoffStatuses.has(payload.status)
        )
          throw new Error("Invalid handoff status");
        let result;
        updateState((next) => {
          const w = ensureWorkspace(next);
          result = findOrThrow(w.handoffs, "id", payload.handoffId, "Handoff");
          const entry = {
            at: now(),
            summary,
            source: text(payload.source, "operator"),
          };
          result.progress.push(entry);
          result.status = payload.status || "in_progress";
          result.updatedAt = entry.at;
          return result;
        });
        return result;
      }
      case "exportHandoff": {
        const handoff = findOrThrow(
          workspace.handoffs,
          "id",
          payload.handoffId,
          "Handoff",
        );
        const project = workspace.projects.find(
          (item) => item.id === handoff.projectId,
        );
        const agent = workspace.agents.find(
          (item) => item.id === handoff.agentId,
        );
        const path = await saveMarkdown?.(
          `${
            handoff.title
              .replace(/[^a-z0-9]+/gi, "-")
              .replace(/^-|-$/g, "")
              .toLowerCase() || "handoff"
          }.md`,
          handoffMarkdown(handoff, project, agent),
        );
        return path ? { path, handoffId: handoff.id } : { cancelled: true };
      }
      case "recordActivity": {
        const entry = {
          id: id("activity"),
          at: now(),
          kind: text(payload.kind, "note"),
          summary: text(payload.summary, "Activity recorded"),
          projectId: payload.projectId || null,
          source: text(payload.source, "operator"),
        };
        updateState((next) => {
          ensureWorkspace(next).activity.unshift(entry);
          return entry;
        });
        return entry;
      }
      default:
        throw new Error(`Unknown projects action: ${action}`);
    }
  };
}

module.exports = { createProjects, handoffMarkdown };
