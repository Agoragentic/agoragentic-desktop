"use strict";
const path = require("node:path"),
  crypto = require("node:crypto");
const { setTimeout: sleep } = require("node:timers/promises");
const { createEcosystem } = require("./ecosystem.cjs");
const { scanFolder, readSelectedFile } = require("./connections.cjs");
const { runTeam } = require("./agent-team.cjs");
function createAgentWorkflows({
  getState,
  updateState,
  memory,
  knowledge,
  connections,
  managed,
  platforms,
  lab,
  runner,
  isolate,
  userProfile,
  delegateTeam = runTeam,
  publishBrief,
  delegationPolicy = { allows: () => false },
}) {
  const isDerivedEvidence = (item, state) =>
    state.connections?.records?.some(record => record.id === item.id && record.kind === "account-read" &&
      (!delegationPolicy.allows(record.provenance?.accountId) ||
       !state.composio?.connections?.some(c => c.id === record.provenance?.accountId && c.status === "ACTIVE"))) ||
    state.notes?.some((note) => note.agentKey && note.id === item.id) ||
    String(item.source || "").startsWith("Workspace agent") ||
    item.kind === "Conversation" ||
    /^(conversation|room|page):/.test(String(item.ref || ""));
  const resultOf = (key, name) =>
    getState()
      .autopilot?.receipts?.find((r) => r.receiptKey === key)
      ?.steps?.find((s) => s.name === name)?.result;
  function saveChild(receiptKey, child) {
    updateState((s) => {
      s.agentChildren ??= [];
      const row = s.agentChildren.find((x) => x.id === child.id);
      if (row) Object.assign(row, child);
      else s.agentChildren.unshift({ ...child, receiptKey });
      s.agentChildren = s.agentChildren.slice(0, 80);
    });
  }
  function writeNote(key, title, body) {
    return updateState((s) => {
      s.notes ??= [];
      let n = s.notes.find((x) => x.agentKey === key);
      if (!n) {
        n = {
          id: crypto.randomUUID(),
          agentKey: key,
          type: "decision",
          source: "Workspace agent · " + key,
        };
        s.notes.unshift(n);
      }
      Object.assign(n, {
        title: title.slice(0, 100),
        body: body.slice(0, 4000),
        updated: new Date().toISOString(),
      });
      let count = 0;
      s.notes = s.notes.filter((note) => !note.agentKey || ++count <= 60);
      return n.id;
    });
  }
  async function syncSources({ signal }) {
    const state = getState(),
      updates = [],
      errors = [];
    const imported = (state.connections?.records || [])
      .filter((r) =>
        ["local-folder", "local-file"].includes(r.provenance?.type),
      )
      .slice(-6);
    for (const r of imported) {
      signal.throwIfAborted();
      try {
        const data =
          r.provenance.type === "local-folder"
            ? { files: scanFolder(r.provenance.path).files }
            : {
                excerpt: readSelectedFile(r.provenance.path).content.slice(
                  0,
                  12000,
                ),
              };
        updateState((s) => {
          const row = s.connections.records.find((x) => x.id === r.id);
          if (row && JSON.stringify(row.data) !== JSON.stringify(data)) {
            row.data = data;
            row.observedAt = new Date().toISOString();
          }
        });
        updates.push(r.title);
      } catch (e) {
        errors.push(r.title + ": " + e.message);
      }
    }
    const channel = state.connections?.records
      ?.filter((x) => x.provenance?.type === "slack-account")
      .at(-1)?.data?.channelId;
    const now = Date.now();
    for (const [provider, action, args] of [
      ["github", "readGithub", {}],
      ["notion", "searchNotion", {}],
      ["google", "readGmail", { limit: 5 }],
      ["google", "readGoogleDrive", { limit: 5 }],
      [
        "graph",
        "readGraphCalendar",
        {
          startDateTime: new Date(now).toISOString(),
          endDateTime: new Date(now + 86400000).toISOString(),
        },
      ],
      ...(channel ? [["slack", "readSlack", { channelId: channel }]] : []),
    ]) {
      signal.throwIfAborted();
      try {
        if (!(await connections("accountStatus", { provider })).connected)
          continue;
        const record = await connections(action, { ...args, scheduled: true });
        updates.push(record.title + " · " + record.id);
      } catch (e) {
        errors.push(provider + ": " + e.message);
      }
    }
    for (const source of (await managed.snapshot()).providers.filter(
      (p) => p.connected && p.canRead,
    )) {
      signal.throwIfAborted();
      try {
        const record = await managed.read(source.id, true);
        updates.push(record.title + " · " + record.id);
      } catch (e) {
        errors.push(source.label + " · " + e.message);
      }
    }
    let grants = [];
    try {
      grants = await platforms.runScheduled(signal);
    } catch (e) {
      errors.push("MCP · " + e.message);
    }
    return {
      summary: updates.length + " connected sources refreshed",
      updated: updates,
      grants,
      errors,
    };
  }
  function evidence(receiptKey) {
    const current = getState(),
      records = knowledge("search", { query: "" })
        .items.filter((x) => !isDerivedEvidence(x, current))
        .slice(0, 8);
    const toolkit = resultOf(receiptKey, "Harness validation"),
      recall = resultOf(receiptKey, "Recall memory");
    const entries = records.map((v) => ({
      ref: v.ref,
      type: v.kind,
      title: v.title,
      excerpt: v.excerpt.slice(0, 450),
    }));
    entries.push({
      ref: "desktop-harness",
      type: "Harness",
      title: "Harness validation",
      excerpt: JSON.stringify(toolkit || {}).slice(0, 850),
    });
    for (const p of recall?.repositories || [])
      for (const claim of p.claims || [])
        entries.push({
          ref: claim.id || p.name,
          title: p.name,
          excerpt: String(claim.title || "").slice(0, 320),
        });
    // Global recall also contains earlier agent-generated checkpoints. Only repository-scoped claims
    // above may return to the team. Scheduled platform grants have a separate access boundary.
    return entries.slice(0, 20);
  }
  const workflows = {
    "Sync connections": syncSources,
    ...(userProfile ? {"Update personal profile": async ({signal}) => {
      try{return await userProfile("tick",{signal});}catch(error){return {errors:[error.message]};}
    }} : {}),
    "Recall memory": async ({ signal }) =>
      memory.recall(getState().workspace?.projects || [], signal),
    "Harness validation": async ({ goal, receiptKey, signal }) => {
      const projects = getState().workspace?.projects || [];
      const touched = [];
      for (const p of [
        { name: "Desktop workspace", path: memory.root },
        ...projects.slice(0, 2),
      ]) {
        signal.throwIfAborted();
        const api = createEcosystem({
          getState,
          updateState,
          pickFolder: async () => p.path,
        });
        const run = await api("runHarness", { name: p.name, goal });
        touched.push({
          project: p.name,
          assessment: run.assessment.status,
          receipt: run.id,
          proof: run.proof.status,
          files: run.project.files.length,
          officialReceipt: run.receipt.receipt_id,
        });
      }
      return {
        summary:
          touched.length + " projects checked by Micro ECF and Harness Core",
        projects: touched,
      };
    },
    "Delegate agents": async ({ goal, receiptKey, signal }) => {
      const model = await runner(),
        items = evidence(receiptKey);
      const guidance = (await lab.rpc("snapshot")).active?.instruction || "";
      const result = await delegateTeam({
        goal,
        receiptKey,
        signal,
        evidence: items,
        runner: model,
        isolate,
        onChild: (c) => saveChild(receiptKey, c),
        supplementalGuidance: guidance,
      });
      return {
        summary:
          "Coordinator, researcher, verifier and writer completed their assignments",
        ...result,
        sources: items.map((x) => x.ref),
      };
    },
    "Update knowledge and memory": async ({ goal, receiptKey, signal, scheduled }) => {
      signal.throwIfAborted();
      const team = resultOf(receiptKey, "Delegate agents");
      if (!team?.report)
        throw Error("The agent team has no completed report to preserve.");
      const title = "Agent brief · " + goal;
      const note = writeNote(receiptKey, title, team.report);
      const record = await memory.checkpoint({
        receiptKey,
        summary: team.report.slice(0, 2200),
        nextAction: "Review knowledge note " + note,
      });
      if(publishBrief){
        const signature=evidence(receiptKey).filter(item=>!["desktop-harness","connected-lookups"].includes(item.ref) && !["Earlier local memory"].includes(item.title)).map(item=>[item.title,item.excerpt]).sort((a,b)=>a[0].localeCompare(b[0]));
        publishBrief({receiptKey,note,goal,output:team.report,refs:team.sources,signature,scheduled});
      }
      return {
        summary:
          "Saved a cited Knowledge note and an Agoragentic Memory checkpoint",
        note,
        ...record,
      };
    },
    "Evaluate guidance": async ({ goal, receiptKey, signal }) => {
      signal.throwIfAborted();
      const snap = await lab.rpc("snapshot");
      const prev = snap.runs.find((r) => r.agentKey === receiptKey);
      const examples = [
        {
          prompt:
            "Work item A is closed. Work item B is blocked. Give the status of B in one word.",
          expected: "blocked",
        },
        {
          prompt:
            "Record [S7] reports a hardware check passed. Record [S8] reports a blocked input. Which source supports the blocked input? Reply with the identifier without brackets.",
          expected: "S8",
        },
      ];
      const task = getState().workspace?.tasks?.find(item=>typeof item.status==="string" && item.status.trim());
      if(task)examples.push({prompt:"A local task receipt records its status as "+JSON.stringify(task.status)+". Return that status exactly.",expected:task.status});
      const run =
        prev ||
        (await lab.rpc("start", {
          agentKey: receiptKey,
          goal: (
            "Improve reliable status and citation handling for " + goal
          ).slice(0, 500),
          baseline:
            snap.active?.instruction ||
            "Summarize workspace evidence accurately, cite the source identifier and identify blocked work.",
          examples,
          holdout: [
            { prompt: "The migration is waiting for sign-off. Its recorded status is pending. Reply with only that status.", expected: "pending" },
            { prompt: "Record [T4] confirms delivery. Record [T40] is unrelated. Reply with only the delivery source ID without brackets.", expected: "T4" },
          ],
          protectedExamples: [
            { prompt: "The report was filed by Pat. No owner is assigned. Give only the assigned name or unknown.", expected: "unknown" },
          ],
          limit: 2,
        }));
      const cancel = () => {
        void lab.rpc("cancel", { id: run.id });
      };
      signal.addEventListener("abort", cancel, { once: true });
      try {
        let ending;
        do {
          signal.throwIfAborted();
          ending = (await lab.rpc("snapshot")).runs.find(
            (r) => r.id === run.id,
          );
          if (ending?.status === "running")
            await sleep(400, undefined, { signal });
        } while (ending?.status === "running");
        if (
          !ending ||
          ["failed", "stopped", "interrupted"].includes(ending.status)
        )
          throw Error(ending?.error || "Evaluation did not complete.");
        // A workspace run can propose guidance. Only the Lab review action applies it.
        return {
          summary: ending.canAdopt
            ? "Guidance is ready for review in the Improvement lab"
            : "Evaluated guidance without changing the active instruction",
          runId: run.id,
          baselinePasses: ending.baselineResults.filter((x) => x.pass).length,
          tests: ending.baselineResults.length,
          trials: ending.trials.length,
          adopted: false,
          reviewRequired: ending.canAdopt === true,
          status: ending.status,
        };
      } finally {
        signal.removeEventListener("abort", cancel);
      }
    },
  };
  Object.defineProperty(workflows,"evidence",{value:evidence});
  return workflows;
}
module.exports = { createAgentWorkflows };
