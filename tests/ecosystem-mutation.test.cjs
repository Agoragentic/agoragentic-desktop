"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.join(__dirname, "..");
const probe = String.raw`
const fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {createEcosystem}=require("./src/ecosystem.cjs");
const root=fs.mkdtempSync(path.join(os.tmpdir(),"eco-mutant-")); fs.mkdirSync(path.join(root,".micro-ecf"));
fs.writeFileSync(path.join(root,".micro-ecf","harness-export.json"),JSON.stringify({schema:"agoragentic.agent-os.harness.v1",agent_manifest:{name:"Mutant",primary_goal:"Bounded"}}));
const mode=process.argv[2];
if(mode==="incomplete"){fs.writeFileSync(path.join(root,"large.md"),"x".repeat(17000));}
if(mode==="tail"){fs.writeFileSync(path.join(root,"large.md"),"x".repeat(16000)+"\napi_key: hidden-tail");}
let state={}; const api=createEcosystem({getState:()=>state,updateState:f=>f(state),pickFolder:async()=>root,saveMarkdown:async()=>null});
api("runPreview").then(run=>{if(mode==="incomplete")if(run.validation.valid!==false)throw Error("incomplete scan was accepted");if(mode==="tail")if(run.assessment.supplementalClear!==false)throw Error("tail trap was missed");fs.rmSync(root,{recursive:true,force:true});}).catch(e=>{console.error(e.message);process.exitCode=1});
`;

function runMutant(id, source, mode) {
  // ESM imports ignore NODE_PATH. Keep the isolated mutant under this checkout
  // so it resolves the same pinned packages regardless of the runner's TEMP.
  const dependencyRoot = path.join(root, ".build-cache", "ecosystem-mutations");
  fs.mkdirSync(dependencyRoot, { recursive: true });
  const dir = fs.mkdtempSync(path.join(dependencyRoot, `eco-${id}-`));
  fs.mkdirSync(path.join(dir, "src"));
  fs.writeFileSync(path.join(dir, "src", "ecosystem.cjs"), source);
  for (const file of ["ecosystem-validation.cjs", "component-manifest.json"]) {
    fs.copyFileSync(path.join(root, "src", file), path.join(dir, "src", file));
  }
  fs.writeFileSync(path.join(dir, "probe.cjs"), probe);
  return spawnSync(process.execPath, ["probe.cjs", mode], { cwd: dir, env: process.env, encoding: "utf8", timeout: 20000, windowsHide: true });
}

test("scan completeness and full trap input kill fail-open ecosystem mutants", () => {
  const original = fs.readFileSync(path.join(root, "src", "ecosystem.cjs"), "utf8");
  const incomplete = original.replace("project.complete !== false && packetValidation.valid", "packetValidation.valid");
  assert.notEqual(incomplete, original);
  const first = runMutant("incomplete", incomplete, "incomplete");
  assert.equal(first.status, 1, first.stdout + first.stderr);
  assert.match(first.stderr + first.stdout, /incomplete scan was accepted/);
  const tail = original.replace("file.scanContent ?? file.content", "file.content");
  assert.notEqual(tail, original);
  const second = runMutant("tail", tail, "tail");
  assert.equal(second.status, 1, second.stdout + second.stderr);
  assert.match(second.stderr + second.stdout, /tail trap was missed/);
});
