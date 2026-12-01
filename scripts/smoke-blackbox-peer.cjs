"use strict";
// Runs against the assembled Linux bundle with a local deterministic inference endpoint.
const path = require("node:path");
const fs = require("node:fs");
const http = require("node:http");
const assert = require("node:assert/strict");
const root = path.resolve(process.argv[2]);
const {createAdvisor} = require(path.join(root,"blackbox-peer.cjs"));
const {createPrimeAgent} = require(path.join(root,"prime-agent.cjs"));
async function run() {
  const directory = fs.mkdtempSync(path.join(root,"test-state-"));
  let calls = 0;
  const fixture = http.createServer(async (req,res) => {
    let raw = ""; for await (const chunk of req) raw += chunk;
    const request = JSON.parse(raw);
    const valid = req.url === "/v1/chat/completions" && request.tools === undefined &&
      request.model === "blackbox-prime-qwen:27b" && request.messages.at(-1).content === "Review the sample goal.";
    if (!valid) {res.writeHead(400).end(); return;}
    calls++;
    res.setHeader("content-type","application/json");
    res.end(JSON.stringify({choices:[{message:{role:"assistant",content:"Review the sample milestone."},finish_reason:"stop"}]}));
  });
  await new Promise(resolve => fixture.listen(0,"127.0.0.1",resolve));
  try {
    const options = {directory,turn:createPrimeAgent({resources:root}),model:"blackbox-prime-qwen:27b",endpoint:"http://127.0.0.1:"+fixture.address().port+"/v1"};
    const packet = {kind:"request",id:"qa-retry",goalId:"qa-goal",objective:"Review the sample goal.",text:"Please contribute a recommendation."};
    const signal = AbortSignal.timeout(15000);
    assert.equal(await createAdvisor(options)(packet,{signal}),"Review the sample milestone.");
    assert.equal(await createAdvisor(options)(packet,{signal}),"Review the sample milestone.");
    await assert.rejects(createAdvisor(options)({...packet,objective:"Another goal"},{signal}),/already used/);
    assert.equal(calls,1);
    console.log("Native Linux Prime turn, tool-free request, restart replay and collision checks passed.");
  } finally {fixture.closeAllConnections(); await new Promise(resolve=>fixture.close(resolve));}
}
run().catch(error=>{console.error(error.message);process.exitCode=1;});
