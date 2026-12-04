"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {spawn,execFile} = require("node:child_process");
const { isCompletionStream, readCompletionStream } = require("./inference-stream.cjs");
const runFile=require("node:util").promisify(execFile);

const PROVIDERS = new Set(["codex", "claude", "api"]);
// Windows installs npm shims (.cmd) or native .exe files; macOS has plain executables on PATH.
const COMMANDS = process.platform === "win32" ? { codex: ["codex.exe", "codex.cmd"], claude: ["claude.exe", "claude.cmd"] } : { codex: ["codex"], claude: ["claude"] };
const MAX_OUTPUT = 120000;
const MAX_API_RESPONSE = 2 * 1024 * 1024;

async function boundedJson(response) {
  const advertised = Number(response.headers?.get?.("content-length") || 0);
  if (advertised > MAX_API_RESPONSE) throw Error("Inference API response is too large.");
  if (!response.body?.getReader) throw Error("Inference API returned no readable response body.");
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      const chunk = Buffer.from(next.value);
      total += chunk.length;
      if (total > MAX_API_RESPONSE) {
        await reader.cancel();
        throw Error("Inference API response is too large.");
      }
      chunks.push(chunk);
    }
  } finally { reader.releaseLock?.(); }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw Error("Inference API returned invalid JSON."); }
}

function findCommand(provider) {
  const dirs = String(process.env.Path || process.env.PATH || "").split(path.delimiter).filter(Boolean);
  if (process.env.APPDATA) dirs.push(path.join(process.env.APPDATA, "npm"));
  for (const dir of dirs) for (const name of COMMANDS[provider] || []) {
    const candidate = path.join(dir, name);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

// Resolve Windows npm .cmd shims to node + JS entrypoints. This avoids cmd.exe
// parsing prompt text as command syntax.
function resolveCommand(provider) {
  const found = findCommand(provider);
  if (!found) return null;
  if (!found.toLowerCase().endsWith(".cmd")) return { file: found, prefix: [] };
  let text = "";
  try { text = fs.readFileSync(found, "utf8"); } catch { return null; }
  const match = text.match(/node_modules[\\/][^\r\n]*?\.(?:js|exe)/i);
  if (!match) return null;
  const relative = match[0].replace(/["']/g, "").replace(/\\/g, path.sep);
  const entry = path.resolve(path.dirname(found), relative);
  if (!fs.existsSync(entry)) return null;
  if (!entry.toLowerCase().endsWith(".js")) return { file: entry, prefix: [] };
  const runtime = process.versions.electron
    ? [path.dirname(found),...String(process.env.PATH || "").split(path.delimiter)].filter(dir=>path.isAbsolute(dir)).map(dir=>path.join(dir,"node.exe")).find(file=>fs.existsSync(file))
    : process.execPath;
  return runtime ? {file:runtime,prefix:[entry]} : null;
}

function cliEnvironment(cwd) {
  const allowed=/^(systemroot|windir|comspec|path|pathext|userprofile|homedrive|homepath|home|username|appdata|localappdata|programdata|programfiles(?:\(x86\))?|programw6432|temp|tmp|tmpdir|user|logname|shell|lang|os|processor_architecture|number_of_processors|codex_home|claude_config_dir)$/i;
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>allowed.test(key)));
  return {...env,...(cwd?{TEMP:cwd,TMP:cwd}:{}),CLAUDE_CODE_DISABLE_AUTO_MEMORY:"1",DISABLE_TELEMETRY:"1",NO_COLOR:"1"};
}
async function authAvailable(provider) {
  const command = resolveCommand(provider);
  if (!command) return false;
  const args = provider === "codex" ? [...command.prefix, "login", "status"] : [...command.prefix, "auth", "status"];
  try {
    const result=await runFile(command.file,args,{windowsHide:true,timeout:8000,maxBuffer:65536,env:cliEnvironment(),encoding:"utf8"});
    if(provider==="codex")return /logged\s*in|authenticated/i.test(result.stdout+" "+result.stderr);
    return JSON.parse(result.stdout).loggedIn===true;
  } catch { return false; }
}

function normalizeMessages(messages) {
  if (!Array.isArray(messages) || !messages.length) throw Error("Inference needs at least one message.");
  return messages.map((message) => ({
    role: ["system", "user", "assistant"].includes(message?.role) ? message.role : "user",
    content: String(message?.content || "").slice(0, 24000),
  }));
}

function identity(state) {
  const config = state?.desktopInference || {};
  const provider = PROVIDERS.has(config.provider) ? config.provider : "api";
  const endpoint = provider === "api" ? String(config.endpoint || "").trim() : "";
  const model = String(config.model || "").trim();
  return crypto.createHash("sha256").update(JSON.stringify({ provider, endpoint, model, credentialRevision:config.credentialRevision || 0 })).digest("hex");
}

function run(command, args, input, { cwd, signal, timeoutMs = 120000 }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command.file, [...command.prefix, ...args], {
      cwd, windowsHide: true, shell: false,
      env: cliEnvironment(cwd),
      stdio: ["pipe", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; if (output.length > MAX_OUTPUT) child.kill(); });
    child.stderr.on("data", () => {}); // Diagnostics can contain tokens; never expose them.
    const timer = setTimeout(() => child.kill(), timeoutMs);
    const abort = () => child.kill();
    signal?.addEventListener("abort", abort, { once: true });
    child.on("error", (error) => { clearTimeout(timer); reject(Error(`Inference process could not start: ${error.code || "spawn error"}.`)); });
    child.on("close", (code) => {
      clearTimeout(timer); signal?.removeEventListener("abort", abort);
      if (signal?.aborted) return reject(Object.assign(Error("Inference cancelled."), { name: "AbortError" }));
      if (code !== 0) return reject(Error(`Inference process exited with code ${code}.`));
      resolve(output.trim());
    });
    child.stdin.on("error",()=>{});
    child.stdin.end(input);
  });
}

function validateApiEndpoint(value) {
  let url;
  try { url = new URL(String(value || "")); } catch { throw Error("API endpoint must be an HTTPS URL or localhost HTTP URL."); }
  if (url.username || url.password || url.search || url.hash) throw Error("API endpoint cannot contain credentials, query parameters, or fragments.");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) throw Error("API endpoint must use HTTPS, except for localhost.");
  return url.toString();
}

function cliArguments(config,cwd){
    const chosenModel=config.model?["--model",config.model]:[];
    return config.provider === "codex"
      ? ["exec","--ephemeral","--ignore-user-config","--ignore-rules","--sandbox","read-only","--skip-git-repo-check",
         "-c",'approval_policy="never"',"-c",'web_search="disabled"',"-c","project_doc_max_bytes=0",
         "-c","tools.experimental_request_user_input.enabled=false","-c","tools.update_plan.enabled=false","-c","skills.include_instructions=false","-c","skills.bundled.enabled=false","-c","features.skip_host_skill_discovery=true",
         ...["shell_tool","unified_exec","browser_use","in_app_browser","computer_use","apps","plugins","hooks","memories",
           "multi_agent","multi_agent_v2","image_generation","view_image","goals","code_mode_host","remote_plugin","skill_search","workspace_dependencies","tool_suggest","sleep_tool","collaboration_modes"]
           .flatMap(name=>["-c","features."+name+"=false"]),...chosenModel,"-C",cwd,"-"]
      : ["-p","--safe-mode","--tools","","--no-chrome","--strict-mcp-config","--mcp-config",'{"mcpServers":{}}',
         "--no-session-persistence","--disable-slash-commands","--permission-mode","dontAsk",...chosenModel];
}

function createDesktopInference({ getState, readState = select => select(getState()), updateState, encrypt, decrypt, fetchImpl = globalThis.fetch, scratchRoot, detectAuth=authAvailable }) {
  let authenticated={codex:false,claude:false};
  const snapshot = () => {
    const config = getState().desktopInference || {};
    const provider = PROVIDERS.has(config.provider) ? config.provider : "api";
    return {
      provider, model: String(config.model || ""), endpoint: provider === "api" ? String(config.endpoint || "") : "",
      hasApiKey: Boolean(config.apiKey), detected: { codex: Boolean(resolveCommand("codex")), claude: Boolean(resolveCommand("claude")) },
      authenticated, identity: identity(getState()),
    };
  };
  const save = (input = {}) => {
    const provider = String(input.provider || "").trim();
    const model = String(input.model || "").trim().slice(0, 200);
    if (!PROVIDERS.has(provider)) throw Error("Choose Codex, Claude, or a custom API.");
    if (provider==="api" && !model) throw Error("Enter a model name.");
    if (input.apiKey!=null && (typeof input.apiKey!=="string" || input.apiKey.length>8192 || /[\r\n]/.test(input.apiKey)))throw Error("Enter a valid API key.");
    if(provider!=="api" && !resolveCommand(provider))throw Error("Install the selected CLI first.");
    const endpoint = provider === "api" ? validateApiEndpoint(input.endpoint) : "";
    updateState((state) => {
      const old = state.desktopInference || {};
      const sameEndpoint=provider==="api" && old.provider==="api" && old.endpoint===endpoint;
      const key=provider!=="api"?"":input.apiKey===undefined?(sameEndpoint?old.apiKey||"":""):
        input.apiKey?encrypt(Buffer.from(input.apiKey,"utf8")).toString("base64"):"";
      state.desktopInference = { provider, model, endpoint, apiKey: key,credentialRevision:(old.credentialRevision||0)+(key!==old.apiKey?1:0) };
      state.settings = { ...(state.settings || {}), provider: "desktop-inference", model:model || (provider==="codex"?"Codex default":"Claude default") };
    });
    return snapshot();
  };
  const complete = async (messages, signal, expectedIdentity, { onText } = {}) => {
    signal?.throwIfAborted();
    const normalized = normalizeMessages(messages);
    const current = readState(identity);
    if (expectedIdentity && expectedIdentity !== current) throw Error("Inference settings changed; review and retry.");
    const config = readState(state => state.desktopInference) || {};
    if (!PROVIDERS.has(config.provider)) throw Error("Select an inference provider first.");
    if (config.provider === "api") {
      const endpoint = validateApiEndpoint(config.endpoint);
      const streaming = typeof onText === "function" && /\/chat\/completions\/?$/.test(new URL(endpoint).pathname);
      const headers = { "content-type": "application/json" };
      if (config.apiKey) headers.authorization = `Bearer ${decrypt(Buffer.from(config.apiKey, "base64")).toString("utf8")}`;
      const response = await fetchImpl(endpoint, { method: "POST", headers, redirect: "error", body: JSON.stringify({ model: config.model, messages: normalized, stream: streaming }), signal });
      if (!response.ok) throw Error(`Inference API returned HTTP ${response.status}.`);
      const data = streaming && isCompletionStream(response)
        ? await readCompletionStream(response, { signal, onText: text => {
          if (readState(identity) !== current) throw Error("Inference settings changed during the request.");
          onText(text);
        } })
        : await boundedJson(response);
      signal?.throwIfAborted();
      const text = data.choices?.[0]?.message?.content || data.output_text || data.output;
      if (readState(identity) !== current) throw Error("Inference settings changed during the request.");
      if (typeof text !== "string" || !text.trim()) throw Error("The inference API returned no text.");
      return text.trim();
    }
    const command = resolveCommand(config.provider);
    if (!command) throw Error(`${config.provider} is not installed on this machine.`);
    const root = scratchRoot || path.join(os.tmpdir(), "agoragentic-inference");
    fs.mkdirSync(root, { recursive: true });
    const cwd = fs.mkdtempSync(path.join(root, "run-"));
    const prompt = normalized.map((message) => `${message.role.toUpperCase()}:\n${message.content}`).join("\n\n") + "\n\nAnswer only. Do not use tools, read files, access the network, or perform actions.";
    const args=cliArguments(config,cwd);
    try {
      const answer=await run(command,args,prompt,{cwd,signal});
      if(readState(identity)!==current)throw Error("Inference settings changed during the request.");
      return answer;
    }
    finally { fs.rmSync(cwd, { recursive: true, force: true }); }
  };
  async function inspect(){
    const [codex,claude]=await Promise.all([detectAuth("codex"),detectAuth("claude")]);
    authenticated={codex,claude};
    return snapshot();
  }
  return {snapshot,complete,identity:()=>identity(getState()),rpc(action,input={}){
    if(action==="snapshot")return inspect();
    if(action==="save")return save(input);
    throw Error("Unknown desktop inference action.");
  }};
}

module.exports = { createDesktopInference, detectCommand: findCommand, normalizeMessages, identity,cliArguments,resolveCommand,cliEnvironment,boundedJson };
