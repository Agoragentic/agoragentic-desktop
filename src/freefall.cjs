"use strict";
// A narrow adapter for Freefall's local MCP server. Never inherit a live
// session's mode, pass provider overrides or return image blocks to chat.
const path = require("node:path");

const modes = ["dry-run", "guide", "background"];
const definitions = {
  freefall_run_task: {
    description: "Start one screen task. Default to dry-run. Guide shows steps. Request background only for explicit changes. The mode stays set in Freefall. A task ID confirms submission only. Check its status before reporting completion.",
    properties: { text: { type: "string", minLength: 1, maxLength: 2000 }, mode: { type: "string", enum: modes, default: "dry-run" } },
    required: ["text"],
  },
  freefall_task_status: {
    description: "Check a Freefall task by its numeric task_id. Pass it as id. Relay needs_input questions. If the task is unknown, verify the outcome with the user before retrying.",
    properties: { id: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER } },
    required: ["id"],
  },
  freefall_tasks: {
    description: "List titles and statuses in the shared Freefall session. Use only when the user wants the whole list.",
    properties: {}, required: [],
  },
  freefall_stop: {
    description: "Stop the current task and pending commands in the shared Freefall session, including work started outside Desktop.",
    properties: {}, required: [],
  },
};

function command(executable = "") {
  if (typeof executable === "string") {
    const file = executable.trim();
    if (!file || file === "freefall") return "freefall";
    const windows = process.platform === "win32";
    const absolute = windows ? /^[a-z]:[\\/]/i.test(file) : path.isAbsolute(file);
    if (absolute && !/[\x00-\x1f"]/.test(file) &&
        (windows ? path.basename(file).toLowerCase() === "freefall.exe" : path.basename(file) === "freefall")) return file;
  }
  throw Error("Enter the full path to freefall or freefall.exe without quotes or arguments.");
}

function discover(tools, prior) {
  return Object.entries(definitions).map(([name, { description, properties, required }]) => {
    const matches = tools.filter(t => t.name === name);
    const input = matches[0]?.inputSchema;
    const params = input?.properties || {};
    const mode = params.mode?.anyOf?.find?.(v => v.type === "string") || params.mode;
    if (matches.length !== 1 || input?.type !== "object" ||
        Object.keys(properties).some(k => !Object.hasOwn(params, k)) ||
        (name === "freefall_run_task" && (params.text?.type !== "string" ||
          !Array.isArray(mode?.enum) || modes.some(m => !mode.enum.includes(m)))) ||
        (name === "freefall_task_status" && params.id?.type !== "integer") ||
        (input.required || []).some(k => !required.includes(k)))
      throw Error("Incompatible Freefall server. Check the CLI version and refresh. Expected " + name + ".");
    return { name, title: "", description, readOnly: false,
      schema: { type: "object", properties, required, additionalProperties: false },
      policy: prior.get(name)?.policy === "off" ? "off" : "ask" };
  });
}

function prepare(tool, args) {
  if (!Object.hasOwn(definitions, tool) || !args || typeof args !== "object" || Array.isArray(args) ||
      Object.keys(args).some(k => !Object.hasOwn(definitions[tool].properties, k)))
    throw Error("Unsupported Freefall tool or arguments.");
  if (tool === "freefall_run_task") {
    const { text, mode = "dry-run" } = args;
    if (!modes.includes(mode)) throw Error("Choose dry-run, guide or background.");
    if (typeof text !== "string" || !text.trim() || text.length > 2000)
      throw Error("Enter a Freefall task of 1 to 2,000 characters.");
    return { text, mode };
  }
  if (tool === "freefall_task_status") {
    if (!Number.isSafeInteger(args.id) || args.id <= 0) throw Error("Use the original numeric Freefall task ID.");
    return { id: args.id };
  }
  return {};
}

// Keep receipts readable in chat. Only pass through known task fields.
// A completed MCP call can still describe an active or unsuccessful task.
function task(value, detail = true) {
  const { task_id, state, title, notes, outcome } = value || {};
  if (!Number.isSafeInteger(task_id) || task_id <= 0 || !["active", "queued", "done", "stopped"].includes(state) ||
      typeof title !== "string" || !Array.isArray(notes) || !notes.every(n => typeof n === "string") ||
      (outcome != null && (state === "active" || state === "queued" || !["stopped", "completed", "needs_input"].includes(outcome))))
    throw Error("Freefall returned an incomplete task. Check the app before retrying.");
  const label = outcome === "needs_input" ? "needs your input" : outcome || state;
  const heading = "Task " + task_id + " · " + label + " · " + title;
  return detail ? [heading, ...notes].join("\n") : heading;
}

function format(tool, args, result, limit = 12000, observe = () => {}) {
  // FastMCP returns a structured dict, or wraps a list in {result: [...]}.
  // Older transports may only supply the corresponding JSON text blocks.
  const blocks = (result?.content || []).filter(c => c.type === "text");
  let data = result?.structuredContent;
  if (!data) {
    let values;
    try { values = blocks.map(c => JSON.parse(c.text)); }
    catch { throw Error("Freefall returned an unexpected response. Check the app before retrying."); }
    data = tool === "freefall_tasks" ? values.flat() : values[0];
  }
  let text;
  if (tool === "freefall_stop") {
    if (data?.stopped !== true) throw Error("Freefall did not confirm the stop. Check the app.");
    return "Freefall acknowledged the stop request for the current session.";
  } else if (tool === "freefall_tasks") {
    const tasks = Array.isArray(data) ? data : data?.result;
    if (!Array.isArray(tasks)) throw Error("Freefall did not return a task list.");
    text = tasks.map(t => task(t, false)).join("\n") || "No tasks in this Freefall session.";
    observe(tasks);
  } else if (tool === "freefall_run_task") {
    task(data);
    observe([data]);
    return "Freefall accepted task " + data.task_id + " (" + args.mode + "). Check its status for the outcome.";
  } else {
    if (args.id !== data?.task_id) throw Error("Freefall returned a different task ID. Check the app before retrying.");
    text = task(data);
    observe([data]);
  }
  const suffix = "\n… More in Freefall.";
  return text.length > limit ? text.slice(0, limit - suffix.length) + suffix : text;
}

module.exports = { command, discover, prepare, format };
