"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const {execFileSync} = require("node:child_process");
const io = require("../src/repo-code-edit.cjs");
const git = (dir,args,opt={}) => execFileSync("git",["-C",dir,"-c","core.autocrlf=false",...args],{windowsHide:true,...opt});
const tempRoot = () => fs.realpathSync.native(os.tmpdir());
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(tempRoot(),"desk-repo-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.mkdirSync(path.join(dir,"app folder"));
  git(dir,["init","--quiet"]);
  return {dir, project:{path:dir}, name:"app folder/source.js"};
}
test("the displayed patch applies byte for byte for CRLF, BOM, added and removed EOF newline, and empty files", t=>{
  const {dir,name} = fixture(t), all = path.join(dir,name);
  for (const [before,after] of [["","\n"],["line",""],["one\nTWO\nthree\n","one\ntwo\nthree\n"],["same","same\n"],
    ["same\n","same"],["\ufeffa\r\nb\r\nc\r\n","\ufeffa\r\nz\r\nc\r\n"],["abcd\r\n","abcd\n"],["ab\r\nc\nfoo","ab\r\nx\nfoo"]]) {
    fs.writeFileSync(all,before);
    const diff=io.unifiedDiff(name,before,after);
    git(dir,["apply","--whitespace=nowarn","-"],{input:Buffer.from(diff)});
    assert.ok(fs.readFileSync(all).equals(Buffer.from(after)));
  }
});
test("repo selection excludes unsupported files and rejects stale source, changed tests and hard links",async t=>{
  const {dir,project,name}=fixture(t),file=path.join(dir,name),testName="selected.test.cjs";
  fs.writeFileSync(file,"\ufefflet x=1;\r\n"); fs.writeFileSync(path.join(dir,testName),"// test\n");
  fs.writeFileSync(path.join(dir,".env.js"),"never"); fs.writeFileSync(path.join(dir,"AGENTS.md"),"fixture");
  git(dir,["add","."]);
  assert.deepEqual(io.listFiles(project),{sources:[name],tests:[testName]});
  const root=io.rootFor(project), before=io.read(root,name);
  assert.equal(before.sha256,io.sha256(before.text));
  const proposed="let x=2;\n";
  const plan={projectPath:root.dir,projectIdentity:root.identity,checkout:root.checkout,file:name,beforeSha256:before.sha256,
    proposed,afterSha256:io.sha256(proposed)};
  fs.writeFileSync(file,"let x=3;\n"); assert.throws(()=>io.applyApproved(project,plan),/changed/);
  await assert.rejects(io.runSelectedTest(project,testName,{expectedRootIdentity:root.identity,expectedCheckout:root.checkout,expectedTestSha256:"changed"}),/changed/);
  fs.linkSync(file,path.join(dir,"linked"));
  assert.throws(()=>io.read(root,name),/links/);
});
test("the selected Node runner times out and bounds its output",async t=>{
  const {dir,project}=fixture(t), root=io.rootFor(project), name="slow.test.cjs";
  fs.writeFileSync(path.join(dir,name),"process.stdout.write('a'.repeat(100000)); setTimeout(()=>{},20000);");
  git(dir,["add",name]);
  const result=await io.runSelectedTest(project,name,{expectedRootIdentity:root.identity,expectedCheckout:root.checkout,
    expectedTestSha256:io.read(root,name).sha256,timeoutMs:700});
  assert.equal(result.passed,false);assert.equal(result.timedOut,true);assert.ok(result.durationMs<10000);
  assert.equal(result.truncated,true);assert.ok(result.output.length<34000);
});
