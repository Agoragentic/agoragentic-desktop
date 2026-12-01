"use strict";
const {spawn}=require("node:child_process");
const {createInterface}=require("node:readline");

function openAccounting(binary,signal) {
  signal.throwIfAborted();
  const child=spawn(binary,[],{stdio:["pipe","pipe","ignore"],shell:false,windowsHide:true});
  const lines=createInterface({input:child.stdout});
  let waiter,ended;
  function fail(error){
    ended=error;
    if(waiter){const previous=waiter;waiter=null;previous.reject(error);}
  }
  const stop=()=>{fail(Error("Goal accounting stopped."));child.kill();};
  signal.addEventListener("abort",stop,{once:true});
  child.once("error",fail);
  child.stdin.on("error",fail);
  child.once("exit",()=>{fail(Error("Goal accounting exited."));signal.removeEventListener("abort",stop);});
  lines.on("line",line=>{
    const previous=waiter;waiter=null;
    if(!previous)return stop();
    try{
      const value=JSON.parse(line);
      if(!value.ok||value.run?.run_id!==previous.id)throw Error(value.error||"Invalid accounting receipt.");
      previous.resolve(value.run);
    }catch(error){previous.reject(error);stop();}
  });
  async function request(command){
    if(ended)throw ended;
    if(waiter)throw Error("Unexpected concurrent accounting request.");
    signal.throwIfAborted();
    return new Promise((resolve,reject)=>{
      waiter={id:command.run_id,resolve,reject};
      child.stdin.write(JSON.stringify(command)+"\n");
    });
  }
  return {request,close:stop};
}
module.exports={openAccounting};
