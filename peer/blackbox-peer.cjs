"use strict";
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const {createHash, randomUUID} = require("node:crypto");
const {createTailnetCompanion} = require("./tailnet-companion.cjs");
const {createPrimeAgent} = require("./prime-agent.cjs");
const {createStepQueue} = require("./step-queue.cjs");

const roomId = "blackbox-prime";
const member = "prime-reviewer";
const getState = () => ({
  workspace:{agents:[{id:member}]},
  roomLibrary:{rooms:[{id:roomId,name:"Blackbox Prime",memberAgentIds:[member]}]},
  conversations:[{roomId}],
});

function createAdvisor({turn, directory, model, endpoint}) {
  const journal = path.join(directory,"completed.json");
  let completed = fs.existsSync(journal) ? JSON.parse(fs.readFileSync(journal,"utf8")) : [];
  return async function advise(packet,{signal}) {
    const hash = createHash("sha256").update(JSON.stringify(packet)).digest("hex");
    const prior = completed.find(row => row.id === packet.id);
    if (prior) {
      if (prior.hash !== hash) throw Error("Handoff identifier already used.");
      return prior.text;
    }
    const result = await turn({model,endpoint,signal,tools:[],
      systemPrompt:"You are the Blackbox Prime peer in an Agoragentic Desktop room. Give one concise practical recommendation for the user’s goal. You have only the goal text. Leave external actions and their approval to the desktop room. Never claim to have inspected private sources or executed an action.",
      messages:[{role:"user",content:packet.objective}]});
    signal.throwIfAborted();
    const text = result.text?.trim().slice(0,4800);
    if (!text) throw Error("Prime returned no recommendation.");
    const next = [...completed.slice(-127), {id:packet.id,hash,text}];
    const staging = path.join(directory,randomUUID()+".tmp");
    try {
      fs.writeFileSync(staging,JSON.stringify(next),{flag:"wx",mode:0o600});
      fs.renameSync(staging,journal);
    } finally {fs.rmSync(staging,{force:true});}
    completed = next;
    return text;
  };
}

function createDelegatedWorker({directory,endpoint="http://127.0.0.1:11446/v1",model="blackbox-prime-qwen:27b",
  turn=createPrimeAgent({resources:__dirname,requestTimeoutSeconds:600}),checkMs}) {
  return createStepQueue({
    directory,checkMs,
    capacity:async()=>{
      const response=await fetch(new URL("/health",endpoint),{signal:AbortSignal.timeout(5000)});
      if(!response.ok)throw Error("Sampling queue unavailable.");
      return (await response.json()).queue;
    },
    run:async(payload,signal)=>{
      const result=await turn({model,endpoint,signal,tools:[],
        systemPrompt:"You are Blackbox Prime, performing one approved step for a room. Return the requested deliverable directly, concisely, using only the step text. You have no account, shell or action tools. When comparing items, a short Markdown table may be useful.",
        messages:[{role:"user",content:payload.objective}]});
      return result.text;
    }
  });
}

async function main() {
  const directory = path.join(os.homedir(),".local/share/agoragentic-desktop-peer");
  const config = JSON.parse(fs.readFileSync(path.join(directory,"pairing.json"),"utf8"));
  if (typeof config.peerNodeId !== "string" || !/^n[A-Za-z0-9]+$/.test(config.peerNodeId) ||
      !/^[A-Za-z0-9_-]{43}$/.test(config.token) || !Number.isInteger(config.port) ||
      config.port < 1024 || config.port > 65535) throw Error("Invalid Blackbox peer configuration.");
  const advise = createAdvisor({directory,turn:createPrimeAgent({resources:__dirname}),
    model:"blackbox-prime-qwen:27b",endpoint:"http://127.0.0.1:11446/v1"});
  const queue=createDelegatedWorker({directory});
  const transport = createTailnetCompanion({getState,onPacket:advise,delegatedQueue:queue});
  await transport.start({roomIds:[roomId],port:config.port,token:config.token,peerNodeId:config.peerNodeId});
  process.once("SIGTERM",async()=>{await queue.close();await transport.stop();});
}
if (require.main === module) main().catch(error => {console.error(error.message);process.exitCode=1;});
module.exports = {createAdvisor,createDelegatedWorker};
