"use strict";
const fs=require("node:fs"),path=require("node:path"),{spawnSync}=require("node:child_process");
const root=path.resolve(__dirname,"..");
for(const dir of ["src","ui"]){
  for(const entry of fs.readdirSync(path.join(root,dir),{recursive:true,withFileTypes:true})){
    if(!entry.isFile()||!/[.](?:cjs|js|mjs)$/.test(entry.name))continue;
    const file=path.join(entry.parentPath,entry.name),result=spawnSync(process.execPath,["--check",file],{stdio:"inherit"});
    if(result.status!==0)process.exit(result.status||1);
  }
}
