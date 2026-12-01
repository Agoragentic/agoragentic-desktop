"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { execFileSync, spawn } = require("node:child_process");
const { StringDecoder } = require("node:string_decoder");
const { projectRoot, sha: sha256 } = require("./project-note-files.cjs");

const MAX_FILE = 64 * 1024;
const MAX_OUTPUT = 32 * 1024;
const win = process.platform === "win32";
const samePath = (a,b) => win ? a.toLowerCase() === b.toLowerCase() : a === b;
const identity = st => String(st.dev) + "/" + String(st.ino);
const sourceType = /\.(?:c|cc|cpp|cs|css|go|h|hpp|html|java|js|jsx|json|cjs|mjs|py|rb|rs|scss|ts|tsx|vue|xml|yaml|yml)$/i;
const pythonTest = /(?:^|\/)(?:test_[^/]+|[^/]+_test)\.py$/i;
const testType = /\.(?:test|spec)\.(?:cjs|mjs|js)$/i;
function allowed(name) {
  if (typeof name !== "string" || Buffer.byteLength(name) > 480 || /[\u0000-\u001f\u007f\\:*?"<>|\[\]{}]/.test(name)) return false;
  const parts = name.split("/");
  return !parts.some(s => !s || s.startsWith(".") || /[ .]$/.test(s) ||
    /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s) ||
    /^(?:agents\.md|node_modules)$/i.test(s) || /credential|secret|private[-_]?key/i.test(s)) && sourceType.test(name);
}
function gitBinary() {
  if (!win) return fs.existsSync("/usr/bin/git") ? "/usr/bin/git" : "/usr/local/bin/git";
  for (const base of [process.env.ProgramW6432, process.env.ProgramFiles, process.env["ProgramFiles(x86)"],
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Programs")]) {
    if (base) {
      const candidate = path.join(base, "Git", "cmd", "git.exe");
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  throw Error("Install Git for Windows to edit a local repository.");
}
function git(root, args, allowMissing = false) {
  // Use an absolute executable. Git is invoked for local index reads only.
  try {
    return execFileSync(gitBinary(), ["--no-optional-locks","--literal-pathspecs","-c","core.fsmonitor=false",
      "-C",root.dir,...args], { encoding:"utf8", timeout:6000, maxBuffer:8*1024*1024, windowsHide:true,
      stdio:["ignore","pipe","pipe"], env:{...systemEnv(), GIT_TERMINAL_PROMPT:"0"} });
  } catch (e) { if (allowMissing && e.status === 1) return ""; throw Error(e.message.startsWith("Install Git") ? e.message : "Could not read the local Git repository index."); }
}
function rootFor(project) {
  const root = projectRoot(project);
  const top = git(root, ["rev-parse", "--show-toplevel"]).trimEnd();
  if (!samePath(path.resolve(top), root.dir)) throw Error("Choose the root folder of the Git worktree.");
  const branch = git(root, ["symbolic-ref","--quiet","HEAD"], true).trimEnd();
  const head = git(root, ["rev-parse","--verify","--quiet","HEAD"], true).trimEnd();
  return {...root, checkout: JSON.stringify([branch,head])};
}
function indexEntries(root, name) {
  const result = git(root, ["ls-files","--stage","-z","--",...(name ? [name] : [])]);
  return result.split("\0").filter(Boolean).map(line => {
    const tab = line.indexOf("\t");
    return {regular: /^100(?:644|755) [a-f0-9]+ 0$/.test(line.slice(0,tab)), name:line.slice(tab+1)};
  });
}
function listFiles(project) {
  const root = rootFor(project), sources = [], tests = [], seen = new Set();
  for (const row of indexEntries(root)) {
    if (!row.regular || !allowed(row.name)) continue;
    const key = win ? row.name.toLowerCase() : row.name;
    if (seen.has(key)) throw Error("Resolve duplicate tracked paths in this worktree first.");
    seen.add(key);
    if (testType.test(row.name) || pythonTest.test(row.name)) tests.push(row.name);
    else sources.push(row.name);
  }
  if (sources.includes("package.json")) {
    try { if (npmScripts(read(root,"package.json").text).length) tests.unshift("package.json"); }
    catch { /* Repositories may have a manifest without a runnable suite. */ }
  }
  return {sources, tests};
}
function read(root, name) {
  if (!allowed(name)) throw Error("Choose a supported tracked source or test file.");
  const entries = indexEntries(root,name);
  if (entries.length !== 1 || !entries[0].regular || entries[0].name !== name) throw Error("The file must be tracked and have no merge conflict.");
  const absolute = path.join(root.dir, ...name.split("/"));
  const before = fs.lstatSync(absolute, {bigint:true});
  if (!before.isFile() || before.nlink !== 1n || before.size > BigInt(MAX_FILE) ||
    !samePath(fs.realpathSync.native(absolute), absolute)) throw Error("Choose a regular UTF-8 file up to 64 KiB without links.");
  const fd = fs.openSync(absolute, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const st = fs.fstatSync(fd, {bigint:true});
    if (identity(st) !== identity(before) || st.size !== before.size || st.nlink !== 1n) throw Error("The file changed before reading.");
    const bytes = Buffer.alloc(Number(st.size));
    let pos = 0;
    while (pos < bytes.length) {
      const n = fs.readSync(fd, bytes, pos, bytes.length-pos, null);
      if (!n) throw Error("The file changed while reading.");
      pos += n;
    }
    const after = fs.fstatSync(fd,{bigint:true});
    if (after.size !== st.size || after.ctimeNs !== st.ctimeNs || after.nlink !== 1n ||
        identity(fs.lstatSync(absolute,{bigint:true})) !== identity(st) || !samePath(fs.realpathSync.native(absolute),absolute) ||
        projectRoot({path:root.dir}).identity !== root.identity) throw Error("The file or project changed while reading.");
    const text = new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes);
    if (/[\u0000-\u0008\u000b-\u000c\u000e-\u001f\u007f]/.test(text)) throw Error("Binary files cannot be edited in chat.");
    return {absolute, text, bytes:bytes.length, sha256:sha256(bytes), identity:identity(st), mode:Number(st.mode & 0o777n)};
  } finally { fs.closeSync(fd); }
}
// Retain line terminators, including CRLF and the absence of an EOF newline.
function unifiedDiff(name, before, after) {
  if (before === after) return "";
  const lines = s => s.match(/[^\n]*\n|[^\n]+$/g) || [];
  const a = lines(before), b = lines(after);
  let prefix = 0, suffix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  while (suffix < a.length-prefix && suffix < b.length-prefix && a[a.length-suffix-1] === b[b.length-suffix-1]) suffix++;
  const start = Math.max(0,prefix-3), endA = a.length-suffix, endB = b.length-suffix;
  const context = Math.min(suffix,3);
  const span = (start, n) => (n ? start+1 : start) + "," + n;
  const parts = ["--- a/" + name + "\t\n", "+++ b/" + name + "\t\n",
    "@@ -" + span(start,endA+context-start) + " +" + span(start,endB+context-start) + " @@\n"];
  function add(mark, lines) {
    for (const line of lines) parts.push(mark, line, line.endsWith("\n") ? "" : "\n\\ No newline at end of file\n");
  }
  add(" ", a.slice(start,prefix)); add("-", a.slice(prefix,endA)); add("+", b.slice(prefix,endB));
  add(" ", a.slice(endA,endA+context));
  return parts.join("");
}
function applyApproved(project, plan) {
  const root = rootFor(project);
  if (root.dir !== plan.projectPath || root.identity !== plan.projectIdentity || root.checkout !== plan.checkout) throw Error("The repository changed since approval.");
  const target = read(root, plan.file);
  if (target.sha256 !== plan.beforeSha256) throw Error("The selected file changed since the diff was approved.");
  const data = Buffer.from(plan.proposed);
  if (data.length > MAX_FILE || sha256(data) !== plan.afterSha256) throw Error("The approved contents do not match the proposal.");
  const temp = path.join(path.dirname(target.absolute), ".agoragentic-" + randomUUID() + ".tmp");
  const fd = fs.openSync(temp,"wx",target.mode);
  let replaced = false;
  try {
    try { fs.writeFileSync(fd,data); fs.fchmodSync(fd,target.mode); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    const current = read(root,plan.file);
    if (current.sha256 !== target.sha256 || current.identity !== target.identity || rootFor(project).checkout !== plan.checkout) throw Error("The selected file changed before replacement.");
    fs.renameSync(temp,target.absolute);
    replaced = true;
    const saved = read(root,plan.file);
    if (saved.sha256 !== plan.afterSha256) throw Error("Read-back verification failed.");
    return { afterSha256:saved.sha256, bytes:saved.bytes };
  } finally { if (!replaced) fs.rmSync(temp,{force:true}); }
}
function systemEnv() {
  return Object.fromEntries(["SystemRoot","WINDIR","ComSpec","PATH","TMP","TEMP","TMPDIR","LANG"].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
}
function npmScripts(text) {
  const scripts = JSON.parse(text.replace(/^\ufeff/, "")).scripts || {};
  if (typeof scripts.test !== "string" || !scripts.test.trim()) return [];
  return ["pretest","test","posttest"].filter(k => typeof scripts[k] === "string" && scripts[k].trim())
    .map(k => k + "  " + scripts[k]);
}
function hostTool(name, repo) {
  const fixed = win && name === "node" ? [process.env.ProgramFiles && path.join(process.env.ProgramFiles,"nodejs")] : [];
  for (const dir of [...fixed,...(process.env.PATH || "").split(path.delimiter)]) {
    if (!dir || !path.isAbsolute(dir) || /\\Microsoft\\WindowsApps(?:\\|$)/i.test(dir)) continue;
    const candidate = path.join(dir, name + (win ? ".exe" : ""));
    if (!fs.existsSync(candidate)) continue;
    const exe = fs.realpathSync.native(candidate), rel = path.relative(repo,exe);
    if (rel !== ".." && !rel.startsWith(".."+path.sep) && !path.isAbsolute(rel)) continue;
    return exe;
  }
  throw Error("Install " + name + " on this PC to run this test.");
}
function testArgs(file, text) {
  if (file === "package.json") {
    if (!npmScripts(text).length) throw Error("The selected package has no test script.");
    return ["--offline","test"];
  }
  if (allowed(file) && pythonTest.test(file))
    return ["-E","-s","-B","-m","unittest","discover","-s",path.posix.dirname(file),"-p",path.posix.basename(file)];
  if (!allowed(file) || !testType.test(file)) throw Error("Choose one tracked Node test file.");
  return ["--experimental-test-isolation=none","--test","--","./"+file];
}
function testCommand(file, text) {
  const tool = file === "package.json" ? "npm" : pythonTest.test(file) ? "python" : "node";
  const command = tool + " " + testArgs(file,text).map(x => x.includes(" ") ? JSON.stringify(x) : x).join(" ");
  return file === "package.json" ? [command,...npmScripts(text)].join("\n") : command;
}
async function runSelectedTest(project, file, {expectedTestSha256,expectedRootIdentity,expectedCheckout,testTemp,signal,timeoutMs=120000} = {}) {
  const root = rootFor(project), selected = read(root,file);
  if (root.identity !== expectedRootIdentity || root.checkout !== expectedCheckout || selected.sha256 !== expectedTestSha256) throw Error("The project or selected test changed since approval.");
  signal?.throwIfAborted();
  const env = systemEnv();
  if (testTemp) {
    fs.mkdirSync(testTemp,{recursive:true});
    env.TMPDIR = env.TEMP = env.TMP = testTemp;
  }
  const args = testArgs(file, selected.text);
  let executable = process.execPath;
  if (file === "package.json") {
    executable = hostTool("node",root.dir);
    const bin = path.dirname(executable);
    const npm = [path.join(bin,"node_modules/npm/bin/npm-cli.js"),path.resolve(bin,"../lib/node_modules/npm/bin/npm-cli.js"),
      ...(!win ? ["/usr/share/nodejs/npm/bin/npm-cli.js"] : [])].find(p=>fs.existsSync(p));
    if (!npm) throw Error("Install npm with Node.js to run the package test suite.");
    args.unshift(npm);
    env.npm_config_update_notifier = "false";
    env.npm_config_cache = path.join(env.TEMP || env.TMPDIR || require("node:os").tmpdir(),"agoragentic-npm");
  } else if (pythonTest.test(file)) executable = hostTool(win ? "python" : "python3",root.dir);
  else if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = "1";
  const start = Date.now();
  return new Promise((resolve,reject) => {
    const child = spawn(executable,args,{cwd:root.dir,env,shell:false,windowsHide:true,stdio:["ignore","pipe","pipe"]});
    let bytes = 0, output = "", timedOut = false, truncated = false;
    const decoder = new StringDecoder("utf8");
    function collect(chunk) {
      const n = Math.min(MAX_OUTPUT-bytes,chunk.length);
      output += decoder.write(chunk.subarray(0,n)); bytes += n;
      if (n < chunk.length) truncated = true;
    }
    child.stdout.on("data", collect); child.stderr.on("data", collect);
    const stop = () => { child.kill("SIGKILL"); };
    const timer = setTimeout(() => { timedOut = true; stop(); },Math.max(1,Math.min(120000,timeoutMs)));
    signal?.addEventListener("abort",stop,{once:true});
    const cleanup = () => { clearTimeout(timer); signal?.removeEventListener("abort",stop); };
    child.once("error", e => { cleanup(); reject(e); });
    child.once("exit", () => {
      // A test may start an independent child which retains its pipes. Stop collecting
      // once the observed runner exits instead of waiting indefinitely for that child.
      const drain = setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); },300);
      drain.unref(); child.once("close",()=>clearTimeout(drain));
    });
    child.once("close", (code, sig) => {
      cleanup();
      output += decoder.end();
      if (truncated) output += "\n[output truncated]";
      resolve({command:testCommand(file,selected.text), executable, exitCode:code, signal:sig, passed:code===0 && !timedOut && !signal?.aborted && !(pythonTest.test(file) && /\bRan 0 tests?\b/.test(output)),
        timedOut, truncated, durationMs:Date.now()-start,output});
    });
  });
}
module.exports = { MAX_FILE, sha256, rootFor, listFiles, read, unifiedDiff, applyApproved, testCommand, runSelectedTest };
