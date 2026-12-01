"use strict";
const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto");
const asar=require("@electron/asar");
const hash=b=>crypto.createHash("sha256").update(b).digest("hex");
function checkProgram(relative, bytes) {
  if (/^src\/.*\.cjs$/.test(relative)) {
    const code = bytes.toString("utf8");
    new (require("node:vm").Script)(require("node:module").wrap(code), {filename:relative});
  } else if (/^ui\/.*\.js$/.test(relative)) {
    const checked = require("node:child_process").spawnSync(process.execPath, ["--input-type=module", "--check"], {
      input:bytes, encoding:"utf8", windowsHide:true,
    });
    if (checked.error || checked.status !== 0) throw Error(relative + "\n" + (checked.error?.message || checked.stderr));
  }
}
// The bundled tools each platform must carry, by resources folder. Windows: win-unpacked/resources. macOS: the
// app's Contents/Resources (pass "<name>.app/Contents" as appDir).
function runtimeFiles(mac){
  return mac
    ? [["prime","agoragentic-prime-sidecar"],["prime-agent","agoragentic-pa-runner"],["github-cli","gh"],["github-cli","LICENSE"],["starter","llama-server"]]
    : [["prime","agoragentic-prime-sidecar.exe"],["prime-agent","agoragentic-pa-runner.exe"],["github-cli","gh.exe"],["github-cli","LICENSE"],["voice","recognize.ps1"],["voice","README.md"]];
}
const MACHO=new Set(["feedfacf","cffaedfe","cafebabe","bebafeca"]);
// options.signed: a code-signed macOS app, whose executables were re-signed during packaging, so they can't match
// the unsigned source byte for byte; they must still be Mach-O programs (codesign --verify checks the signature).
function verifyPackage(appDir,source,{signed=false}={}) {
  const mac=fs.existsSync(path.join(appDir,"Info.plist")) && fs.existsSync(path.join(appDir,"MacOS"));
  const resources=path.join(appDir,mac?"Resources":"resources");
  const file=path.join(resources,"app.asar");
  const archive=fs.readFileSync(file),{header,headerSize}=asar.getRawHeader(file);
  const dataStart=8+headerSize;
  let files=0,sourceFiles=0;
  function check(tree,base=""){
    for(const [name,entry] of Object.entries(tree.files)){
      const relative=base+name;
      if(entry.files){check(entry,relative+"/");continue;}
      if(entry.link)continue;
      const start=dataStart+Number(entry.offset);
      const bytes=entry.unpacked?fs.readFileSync(path.join(file+".unpacked",relative)):archive.subarray(start,start+entry.size);
      if(bytes.length!==entry.size || !entry.integrity?.hash || hash(bytes)!==entry.integrity.hash)
        throw Error("Archive content failed verification: "+relative);
      if(/^(src\/|ui\/|docs\/|README\.md$|THIRD-PARTY-NOTICES\.txt$)/.test(relative)){
        if(!bytes.equals(fs.readFileSync(path.join(source,relative))))throw Error("Source differs from archive: "+relative);
        checkProgram(relative,bytes);
        sourceFiles++;
      }
      files++;
    }
  }
  check(header);
  for(const dir of ["src","ui"]){
    for(const entry of fs.readdirSync(path.join(source,dir),{recursive:true,withFileTypes:true})){
      if(!entry.isFile())continue;
      const relative=path.relative(source,path.join(entry.parentPath,entry.name));
      if(!asar.statFile(file,relative))throw Error("Missing packaged source: "+relative);
    }
  }
  const expectedVersion=JSON.parse(fs.readFileSync(path.join(source,"package.json"))).version;
  if(JSON.parse(asar.extractFile(file,"package.json")).version!==expectedVersion)throw Error("Wrong packaged version");
  for(const [dir,executable] of runtimeFiles(mac)){
    const packaged=fs.readFileSync(path.join(resources,dir,executable));
    if(mac&&signed&&executable!=="LICENSE"){
      if(!MACHO.has(packaged.subarray(0,4).toString("hex")))throw Error("Not a macOS program: "+executable);
      continue;
    }
    if(hash(packaged)!==hash(fs.readFileSync(path.join(source,"vendor",dir,executable))))throw Error("Unexpected runtime: "+executable);
  }
  const notice="licenses/OpenIntelligentUI-LICENSE.txt";
  if(!fs.readFileSync(path.join(mac ? resources : appDir,notice)).equals(fs.readFileSync(path.join(source,notice))))throw Error("OpenIntelligentUI license differs from source.");
  return {files,sourceFiles,version:expectedVersion,platform:mac?"darwin":"win32",asarSha256:hash(archive)};
}
// node scripts/verify-package.cjs <win-unpacked | Name.app/Contents> [source] [--signed]
if(require.main===module){
  const args=process.argv.slice(2).filter(a=>a!=="--signed");
  console.log(JSON.stringify(verifyPackage(path.resolve(args[0]),path.resolve(args[1]||"."),{signed:process.argv.includes("--signed")})));
}
module.exports={verifyPackage,checkProgram,runtimeFiles};
