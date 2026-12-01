"use strict";
const fs=require("node:fs");
const path=require("node:path");
const {createHash}=require("node:crypto");
const maxSource=256*1024;
const sourceNames=new Set(["README.md","package.json"]);
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
const equalPath=(a,b)=>process.platform==="win32"?a.toLowerCase()===b.toLowerCase():a===b;
const stamp=stat=>String(stat.dev)+"/"+String(stat.ino);
function projectRoot(project) {
  if (!project || typeof project.path!=="string" || !path.isAbsolute(project.path)) throw Error("Choose an imported local project.");
  const dir=path.resolve(project.path);
  if (dir===path.parse(dir).root || (process.platform==="win32" && !/^[A-Z]:\\/i.test(dir))) throw Error("Choose a project folder on a local drive.");
  const real=fs.realpathSync.native(dir);
  const stat=fs.lstatSync(dir,{bigint:true});
  if (!equalPath(real,dir) || !stat.isDirectory() || stat.isSymbolicLink()) throw Error("Project folder changed or uses a filesystem link.");
  return {dir,identity:stamp(stat)};
}
function readRegular(root,name,maxBytes) {
  const file=path.join(root.dir,name);
  const before=fs.lstatSync(file,{bigint:true});
  if (!before.isFile() || before.isSymbolicLink() || before.nlink!==1n || before.size>BigInt(maxBytes) || !equalPath(fs.realpathSync.native(file),file))
    throw Error(name+" must be a bounded regular file inside the project.");
  const fd=fs.openSync(file,fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW||0));
  try {
    const stat=fs.fstatSync(fd,{bigint:true});
    if (stamp(stat)!==stamp(before) || stat.size!==before.size || stat.nlink!==1n) throw Error(name+" changed. Read it again.");
    const data=Buffer.alloc(Number(stat.size));
    let used=0;
    while(used<data.length) {
      const n=fs.readSync(fd,data,used,data.length-used,null);
      if (!n) throw Error(name+" changed while reading.");
      used+=n;
    }
    const after=fs.fstatSync(fd,{bigint:true});
    if (after.mtimeNs!==stat.mtimeNs || after.size!==stat.size || projectRoot({path:root.dir}).identity!==root.identity ||
      stamp(fs.lstatSync(file,{bigint:true}))!==stamp(stat)) throw Error(name+" changed while reading.");
    return data;
  } finally {fs.closeSync(fd);}
}
function readSources(root,names) {
  if (!Array.isArray(names) || !names.length || names.length>sourceNames.size || new Set(names).size!==names.length || names.some(n=>!sourceNames.has(n)))
    throw Error("Select README.md or package.json for this task.");
  return names.map(name=>{
    const bytes=readRegular(root,name,maxSource);
    const content=new TextDecoder("utf-8",{fatal:true}).decode(bytes);
    if (!content.trim() || content.includes("\0")) throw Error(name+" is not a readable text source.");
    const excerpt=content.slice(0,2800);
    return {name,sha256:sha(bytes),bytes:bytes.length,lines:"1–"+excerpt.split(/\r?\n/).length,excerpt};
  });
}
function sourcesAvailable(root) {
  return [...sourceNames].map(name=>{
    try {readSources(root,[name]);return {name,available:true};}
    catch {return {name,available:false};}
  });
}
function artifactName(id) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) throw Error("Invalid task identity.");
  return "project-note-"+id+".md";
}
function createArtifact(root,id,body) {
  const name=artifactName(id), data=Buffer.from(body);
  const fd=fs.openSync(path.join(root.dir,name),"wx",0o600);
  try {
    if (projectRoot({path:root.dir}).identity!==root.identity) throw Error("Project changed before writing.");
    fs.writeFileSync(fd,data);fs.fsyncSync(fd);
  } finally {fs.closeSync(fd);}
}
function verifyArtifact(root,id,expected) {
  const name=artifactName(id),data=readRegular(root,name,72*1024);
  if (sha(data)!==expected) throw Error("The saved file differs from the approved contents.");
  return {name,sha256:expected,bytes:data.length};
}
module.exports={sha,projectRoot,readSources,sourcesAvailable,artifactName,createArtifact,verifyArtifact};
