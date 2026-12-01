"use strict";
const fs = require("node:fs");
const path = require("node:path");
const {execFile} = require("node:child_process");
const {promisify} = require("node:util");
const runFile = promisify(execFile);

// The executable, working directory, commands and arguments are all host-owned.
// Project content is data. Nothing from a project is sourced or executed.
const commands = Object.freeze({
  list: "Get-ChildItem -LiteralPath . -ErrorAction Stop | Select-Object -First 40 -Property Name,PSIsContainer,Length | ConvertTo-Json -Compress",
  summary: "Get-ChildItem -LiteralPath . -ErrorAction Stop | Where-Object { -not $_.PSIsContainer } | Select-Object -First 400 | Group-Object Extension | Sort-Object Count -Descending | Select-Object -First 20 -Property Name,Count | ConvertTo-Json -Compress",
});
// macOS (and Linux): the same two read-only listings, made with Node's file system calls instead of PowerShell,
// in the same shape (Name, PSIsContainer, Length / Name, Count) so agents see one format on every computer.
function listDirectory(dir,operation) {
  const entries=fs.readdirSync(dir,{withFileTypes:true});
  if(operation==="list")return entries.slice(0,40).map(e=>({Name:e.name,PSIsContainer:e.isDirectory(),Length:e.isFile()?fs.statSync(path.join(dir,e.name)).size:null}));
  const counts=new Map();
  for(const e of entries.filter(e=>e.isFile()).slice(0,400)){const ext=path.extname(e.name);counts.set(ext,(counts.get(ext)||0)+1);}
  return [...counts].sort((a,b)=>b[1]-a[1]).slice(0,20).map(([Name,Count])=>({Name,Count}));
}
function createProjectShell({getState,updateState,run=runFile,platform=process.platform}) {
  const windows=platform==="win32";
  function lookup(id) {
    const project = getState().workspace?.projects?.find(p=>p.id === id);
    if(!project)throw Error("Select an imported project.");
    return project;
  }
  function root(project) {
    if(windows ? (!path.win32.isAbsolute(project.path) || !/^[A-Z]:[\\/]/i.test(project.path)) : !path.posix.isAbsolute(String(project.path||"")))throw Error("Choose a local project drive.");
    const real=fs.realpathSync.native(project.path);
    if(real.toLowerCase() !== path.resolve(project.path).toLowerCase() || real === path.parse(real).root || !fs.statSync(real).isDirectory())
      throw Error("Choose a regular project folder.");
    return real;
  }
  function configure(id,enabled) {
    const project=lookup(id);
    const directory=enabled?root(project):null;
    updateState(s=>{s.shellProjects??={}; if(enabled)s.shellProjects[id]=directory; else delete s.shellProjects[id];});
    return snapshot();
  }
  function snapshot() {
    const state=getState();
    return (state.workspace?.projects||[]).map(p=>({id:p.id,name:p.name,enabled:Boolean(state.shellProjects?.[p.id])}));
  }
  async function inspect({projectId,operation="list",signal}) {
    if(!Object.hasOwn(commands,operation))throw Error("Choose list or summary.");
    const project=lookup(projectId), dir=root(project);
    if(getState().shellProjects?.[project.id]!==dir)throw Error("Enable project shell access under Runtimes.");
    if(!windows){
      signal?.throwIfAborted();
      const started=Date.now();
      return {project:project.name,projectId:project.id,operation,elapsedMs:Date.now()-started,items:listDirectory(dir,operation)};
    }
    const systemRoot=process.env.SystemRoot;
    const executable=path.join(systemRoot,"System32","WindowsPowerShell","v1.0","powershell.exe");
    const command="[Console]::OutputEncoding=[Text.Encoding]::UTF8; $ErrorActionPreference='Stop'; "+commands[operation];
    const started=Date.now();
    const result=await run(executable,["-NoLogo","-NoProfile","-NonInteractive","-Command",command],{
      cwd:dir,windowsHide:true,timeout:10000,maxBuffer:65536,signal,env:{SystemRoot:systemRoot,windir:systemRoot,SystemDrive:path.parse(systemRoot).root.slice(0,2),PSModulePath:path.join(path.dirname(executable),"Modules")},
    });
    const output=result.stdout.trim()?JSON.parse(result.stdout):[];
    return {project:project.name,projectId:project.id,operation,elapsedMs:Date.now()-started,items:Array.isArray(output)?output:[output]};
  }
  return {snapshot,configure,inspect};
}
module.exports={createProjectShell};
