"use strict";
const fs = require("node:fs");
const path = require("node:path");
const {randomUUID,createHash} = require("node:crypto");

function openStore(directory) {
  fs.mkdirSync(directory,{recursive:true});
  const file=path.join(directory,"workspace.json");
  function persist(next) {
    const temporary=path.join(directory,randomUUID()+".tmp");
    try {
      fs.writeFileSync(temporary,JSON.stringify(next),{flag:"wx",flush:true,mode:0o600});
      fs.renameSync(temporary,file);
    } finally {fs.rmSync(temporary,{force:true});}
  }
  let state={version:1,conversations:[],settings:{provider:"starter",endpoint:"http://127.0.0.1:1234/v1",model:""}};
  const original=fs.existsSync(file)?fs.readFileSync(file):null;
  if(original) {
    state=JSON.parse(original.toString("utf8"));
    if(state.version!==1 || !Array.isArray(state.conversations) || !state.settings)
      throw Error("Cannot read this workspace format. Your original file is preserved.");
  }
  if(!Object.hasOwn(state,"desktopProfile")) {
    let backup=null;
    if(original) {
      backup="workspace.pre-0.17-"+createHash("sha256").update(original).digest("hex").slice(0,16)+".json";
      const target=path.join(directory,backup);
      if(!fs.existsSync(target)) fs.writeFileSync(target,original,{flag:"wx",flush:true,mode:0o600});
      if(!fs.readFileSync(target).equals(original)) throw Error("Workspace migration backup could not be verified.");
    }
    state.desktopProfile={schema:1,id:randomUUID(),backgroundOnClose:false,backup};
    persist(state);
  } else if(state.desktopProfile?.schema!==1 || typeof state.desktopProfile.id!=="string" || !state.desktopProfile.id ||
    typeof state.desktopProfile.backgroundOnClose!=="boolean") {
    throw Error("Desktop profile version or settings are unsupported.");
  }
  return {
    getState:()=>structuredClone(state),
    updateState(mutator) {
      const next=structuredClone(state),result=mutator(next);
      persist(next);state=next;return result;
    },
  };
}
module.exports={openStore};
