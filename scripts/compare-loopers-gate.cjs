"use strict";
const assert = require("node:assert/strict");
const {spawnSync} = require("node:child_process");
const {acceptLoopersStep} = require("../src/skill-replay.cjs");
const root = process.cwd();
const checkout = process.argv[2] || "D:/Agoragentic/research/Recursive-Self-Improving-Loopers";
const pythonExe = process.argv[3] || "D:/AI/ComfyUI_windows_portable/python_embeded/python.exe";
const commit = spawnSync("git", ["-C", checkout, "rev-parse", "HEAD"], {encoding:"utf8"});
if (commit.status !== 0 || commit.stdout.trim() !== "765453d13878804c49876a656f39b57a4384dca4")
  throw Error("The comparison requires the pinned Loopers commit.");
const random = (() => { let value = 0x9e3779b9; return () => (value = (value * 1664525 + 1013904223) >>> 0) / 0xffffffff; })();
const make = () => {
  const base = {max_rep:Number((random() * 5).toFixed(2)), total_correct:Math.floor(random()*30),
    total_completed:Math.floor(random()*40), R3:{correct:Math.floor(random()*12)}, R4:{correct:Math.floor(random()*12)}, RK2:{correct:Math.floor(random()*12)}};
  const candidate = JSON.parse(JSON.stringify(base));
  candidate.max_rep = Number((random()*5).toFixed(2)); candidate.total_correct = Math.floor(random()*30);
  candidate.total_completed = Math.floor(random()*40);
  for (const regime of ["R3","R4","RK2"]) candidate[regime].correct = Math.floor(random()*12);
  return {base,candidate};
};
const pairs = [
  {base:{max_rep:1,total_correct:10,total_completed:20,R3:{correct:4},R4:{correct:3},RK2:{correct:3}},
    candidate:{max_rep:1,total_correct:11,total_completed:20,R3:{correct:4},R4:{correct:3},RK2:{correct:3}}},
  {base:{max_rep:1,total_correct:10,total_completed:20,R3:{correct:4},R4:{correct:3},RK2:{correct:3}},
    candidate:{max_rep:1,total_correct:10,total_completed:24,R3:{correct:4},R4:{correct:3},RK2:{correct:3}}},
  {base:{max_rep:1,total_correct:10,total_completed:20,R3:{correct:4},R4:{correct:3},RK2:{correct:3}},
    candidate:{max_rep:4,total_correct:11,total_completed:24,R3:{correct:4},R4:{correct:3},RK2:{correct:3}}},
  ...Array.from({length:197}, make),
];
const py = ["import json,runpy,sys",
  "f=runpy.run_path(sys.argv[1]+'/rse_looper/gspo.py')['accept_3regime_rsi_step']",
  "print(json.dumps([f(x['base'],x['candidate']) for x in json.load(sys.stdin)]))"].join(";");
const upstream = spawnSync(pythonExe, ["-c", py, checkout], {input:JSON.stringify(pairs), encoding:"utf8"});
if (upstream.status !== 0) throw Error(upstream.stderr || "Pinned Loopers comparison failed.");
const expected = JSON.parse(upstream.stdout);
const actual = pairs.map(pair => acceptLoopersStep(pair.base, pair.candidate));
assert.deepEqual(actual, expected);
const evidence = {ok:true, upstreamCommit:commit.stdout.trim(), samples:pairs.length,
  matches:actual.length, accepted:actual.filter(Boolean).length, python:pythonExe};
require("node:fs").writeFileSync(root+"/.build-cache/0.9-loopers-gate.json", JSON.stringify(evidence, null, 2));
console.log(JSON.stringify(evidence));
