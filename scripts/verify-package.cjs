"use strict";
const fs=require("node:fs"),path=require("node:path"),os=require("node:os"),crypto=require("node:crypto"),child=require("node:child_process");
const asar=require("@electron/asar");
const hash=b=>crypto.createHash("sha256").update(b).digest("hex");
// Check resolution inside the archive itself, never against the build machine's
// node_modules. A valid direct dependency can still have an omitted required child.
function verifyDependencyClosure(file) {
  const seen=new Set();
  function manifest(relative) {
    const native=relative.split("/").join(path.sep);
    try { asar.statFile(file,native); } catch { return null; }
    return JSON.parse(asar.extractFile(file,native).toString("utf8"));
  }
  function resolve(from,name) {
    if(!/^(?:@[a-z0-9_.-]+\/)?[a-z0-9_.-]+$/i.test(name))throw Error("Unsupported dependency name: "+name);
    let directory=from;
    for(;;){
      if(path.posix.basename(directory)!=="node_modules"){
        const candidate=path.posix.join(directory,"node_modules",name,"package.json"),pkg=manifest(candidate);
        if(pkg)return {file:candidate,pkg};
      }
      if(!directory||directory===".")return null;
      const parent=path.posix.dirname(directory);directory=parent==="."?"":parent;
    }
  }
  function visit(relative,pkg) {
    if(seen.has(relative))return;seen.add(relative);
    const optional=pkg.optionalDependencies||{}, required={...pkg.dependencies};
    for(const name of Object.keys(pkg.peerDependencies||{}))if(!pkg.peerDependenciesMeta?.[name]?.optional)required[name]=pkg.peerDependencies[name];
    for(const name of new Set([...Object.keys(required),...Object.keys(optional)])){
      const target=resolve(path.posix.dirname(relative),name);
      if(!target){if(Object.hasOwn(optional,name))continue;throw Error(`Missing packaged dependency ${name} required by ${relative}`);}
      visit(target.file,target.pkg);
    }
  }
  const root=manifest("package.json");if(!root)throw Error("Missing packaged package.json");
  visit("package.json",root);return seen.size-1;
}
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
    ? [["prime","agoragentic-prime-sidecar"],["prime","agoragentic-game-load"],["prime-agent","agoragentic-pa-runner"],["github-cli","gh"],["github-cli","LICENSE"],["starter","llama-server"]]
    : [["prime","agoragentic-prime-sidecar.exe"],["prime-agent","agoragentic-pa-runner.exe"],["github-cli","gh.exe"],["github-cli","LICENSE"],["voice","recognize.ps1"],["voice","README.md"]];
}
const MACHO=new Set(["feedfacf","cffaedfe","cafebabe","bebafeca"]);
const MOVED_FONT_LICENSES=new Set(["inter-OFL.txt","jetbrainsmono-OFL.txt","spacegrotesk-OFL.txt"]);
function isMachO(bytes){return MACHO.has(bytes.subarray(0,4).toString("hex"));}
function machOSegments(file){
  const text=child.execFileSync("/usr/bin/otool",["-m","-l",file],{encoding:"utf8"});
  const segments=[];let segment=null;
  for(const line of text.split(/\r?\n/)){
    const trimmed=line.trim();
    const command=trimmed.match(/^cmd (LC_SEGMENT(?:_64)?)$/);
    if(command){segment={kind:command[1]};segments.push(segment);continue;}
    if(!segment)continue;
    const field=trimmed.match(/^(segname|fileoff|filesize|vmaddr|vmsize)\s+(\S+)/);
    if(field)segment[field[1]]=field[2];
  }
  return segments.filter(s=>s.segname&&s.segname!=="__LINKEDIT").map(s=>({
    kind:s.kind,name:s.segname,fileoff:s.fileoff,filesize:s.filesize,vmaddr:s.vmaddr,vmsize:s.vmsize,
    bytes:hash(fs.readFileSync(file).subarray(Number(s.fileoff),Number(s.fileoff)+Number(s.filesize)))
  }));
}
function verifySignedNative(relative,packaged,sourceBytes,source){
  if(!isMachO(packaged))throw Error("Not a macOS program: "+relative);
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"agora-native-")), finalPath=path.join(dir,"final"), sourcePath=path.join(dir,"source");
  try{
    fs.writeFileSync(finalPath,packaged);fs.writeFileSync(sourcePath,sourceBytes);
    try{child.execFileSync("/usr/bin/codesign",["--verify","--strict",finalPath],{stdio:"ignore"});}
    catch(e){throw Error("Unsigned or invalid macOS native module: "+relative);}
    // codesign may rewrite header padding when it adds/removes LC_CODE_SIGNATURE.
    // Compare every loadable segment except __LINKEDIT (where signatures and
    // export/linkedit data live), rather than comparing post-strip file bytes.
    const packagedSegments=machOSegments(finalPath), sourceSegments=machOSegments(sourcePath);
    if(JSON.stringify(packagedSegments)!==JSON.stringify(sourceSegments))
      throw Error("Signed macOS native module differs from executable source: "+relative);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
}
// options.signed: a code-signed macOS app, whose executables were re-signed during packaging, so they can't match
// the unsigned source byte for byte; they must still be Mach-O programs (codesign --verify checks the signature).
function verifyPackage(appDir,source,{signed=false}={}) {
  require("./generate-component-manifest.cjs").verify(source);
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
      const signedNative=mac&&signed&&entry.unpacked&&isMachO(bytes);
      if(signedNative){
        const staged=fs.readFileSync(path.join(source,relative));
        if(!entry.integrity?.hash || hash(staged)!==entry.integrity.hash)throw Error("Staged native input differs from ASAR integrity: "+relative);
        if(bytes.length!==entry.size || hash(bytes)!==entry.integrity.hash)throw Error("Archive content failed verification: "+relative);
        verifySignedNative(relative,bytes,staged,source);
      }else if(bytes.length!==entry.size || !entry.integrity?.hash || hash(bytes)!==entry.integrity.hash)
        throw Error("Archive content failed verification: "+relative);
      if(/^(src\/|ui\/|docs\/|README\.md$|LICENSE$|NOTICE$|THIRD-PARTY-NOTICES\.txt$)/.test(relative)){
        if(!bytes.equals(fs.readFileSync(path.join(source,relative))))throw Error("Source differs from archive: "+relative);
        checkProgram(relative,bytes);
        sourceFiles++;
      }
      files++;
    }
  }
  check(header);
  for(const name of ["LICENSE","NOTICE"]){
    if(!asar.extractFile(file,name).equals(fs.readFileSync(path.join(source,name))))
      throw Error("Project license differs from source: "+name);
  }
  for(const dir of ["src","ui"]){
    for(const entry of fs.readdirSync(path.join(source,dir),{recursive:true,withFileTypes:true})){
      if(!entry.isFile())continue;
      const relative=path.relative(source,path.join(entry.parentPath,entry.name));
      if(dir==="ui" && MOVED_FONT_LICENSES.has(entry.name))continue;
      if(!asar.statFile(file,relative))throw Error("Missing packaged source: "+relative);
    }
  }
  const sourcePackage=JSON.parse(fs.readFileSync(path.join(source,"package.json"))),packagedPackage=JSON.parse(asar.extractFile(file,"package.json"));
  require("../src/release-oauth.cjs").verifyPublisherOAuth(sourcePackage, packagedPackage, process.env);
  const expectedVersion=sourcePackage.version;
  if(packagedPackage.version!==expectedVersion)throw Error("Wrong packaged version");
  for(const field of ["dependencies","optionalDependencies","peerDependencies","peerDependenciesMeta"]){
    if(!require("node:util").isDeepStrictEqual(packagedPackage[field]||{},sourcePackage[field]||{}))throw Error("Packaged dependency declarations differ from source: "+field);
  }
  const components=JSON.parse(asar.extractFile(file,path.join("src","component-manifest.json")));
  for(const dependency of components.directDependencies){
    const installed=JSON.parse(asar.extractFile(file,path.join("node_modules",dependency.name,"package.json")));
    if(installed.version!==dependency.version)throw Error("Packaged dependency differs from locked compatibility version: "+dependency.name);
  }
  const dependencyPackages=verifyDependencyClosure(file);
  // The Coinbase UI loads this exact pinned browser artifact rather than a CDN.
  for(const relative of ["node_modules/@base-org/account/dist/base-account.min.js","node_modules/@base-org/account/LICENSE"]){
    if(!asar.extractFile(file,relative.split("/").join(path.sep)).equals(fs.readFileSync(path.join(source,relative))))
      throw Error("Coinbase browser asset differs from packaged source: "+relative);
  }
  for(const [dir,executable] of runtimeFiles(mac)){
    const packaged=fs.readFileSync(path.join(resources,dir,executable));
      if(mac&&signed&&executable!=="LICENSE"){
      if(!isMachO(packaged))throw Error("Not a macOS program: "+executable);
      continue;
    }
    if(hash(packaged)!==hash(fs.readFileSync(path.join(source,"vendor",dir,executable))))throw Error("Unexpected runtime: "+executable);
  }
  const notice="licenses/OpenIntelligentUI-LICENSE.txt";
  if(!fs.readFileSync(path.join(mac ? resources : appDir,notice)).equals(fs.readFileSync(path.join(source,notice))))throw Error("OpenIntelligentUI license differs from source.");
  for(const name of MOVED_FONT_LICENSES){
    const packaged=path.join(mac ? resources : appDir,"licenses","fonts",name), staged=path.join(source,"ui",name);
    if(!fs.existsSync(packaged) || !fs.readFileSync(packaged).equals(fs.readFileSync(staged)))throw Error("Font license differs from source: "+name);
  }
  return {files,sourceFiles,dependencyPackages,version:expectedVersion,platform:mac?"darwin":"win32",asarSha256:hash(archive)};
}
// node scripts/verify-package.cjs <win-unpacked | Name.app/Contents> [source] [--signed]
if(require.main===module){
  const args=process.argv.slice(2).filter(a=>a!=="--signed");
  console.log(JSON.stringify(verifyPackage(path.resolve(args[0]),path.resolve(args[1]||"."),{signed:process.argv.includes("--signed")})));
}
module.exports={verifyPackage,verifyDependencyClosure,checkProgram,runtimeFiles};
