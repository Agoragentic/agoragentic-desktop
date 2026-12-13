"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createN8nDraft, previewSample, approvedSkill } = require("../src/n8n-draft.cjs");

const skill = { name: "Release watch", objective: "Review the selected repository changes", method: { text: "Read the approved evidence, compare changes and report what needs attention." }, sourceKeys: ["secret-source-key"], schedule: { kind: "daily", hour: 9, minute: 0 }, sourceTrigger: { enabled: true }, peerEnabled: true };

test("exports an inactive credential-free n8n workflow from approved skill fields", () => {
  const draft = createN8nDraft(skill);
  assert.equal(draft.active, false);
  assert.equal(draft.agoragenticDraft.credentialFree, true);
  assert.equal(draft.agoragenticDraft.published, false);
  assert.equal(draft.agoragenticDraft.scheduleEnabled, false);
  assert.match(draft.name, /Release watch/);
  assert.ok(draft.nodes.some(node => node.name === "Source changed?"));
  assert.ok(draft.connections["Source changed?"]);
  const json = JSON.stringify(draft);
  assert.doesNotMatch(json, /secret-source-key/);
  assert.doesNotMatch(json, /credentialId|accessToken|apiToken|n8nApiKey/i);
});

test("changed, unchanged and missing samples have explicit safe previews", () => {
  assert.deepEqual(previewSample("changed"), { sample: "changed", branch: "changed", wouldNotify: true, action: "Review and manually connect a notification step." });
  assert.equal(previewSample("unchanged").wouldNotify, false);
  assert.equal(previewSample("missing").branch, "missing");
  assert.equal(previewSample("unexpected").branch, "missing");
  const draft = createN8nDraft(skill);
  assert.deepEqual(draft.agoragenticDraft.previews.map(item => item.sample), ["changed", "unchanged", "missing"]);
});

test("rejects incomplete skills and exports only the approved method", () => {
  assert.throws(() => approvedSkill({ name: "x" }), /missing/);
  const draft = createN8nDraft({ ...skill, method: { text: "Approved method only" }, objective: "Approved objective" });
  assert.equal(draft.agoragenticDraft.approved.method, "Approved method only");
  assert.equal(draft.agoragenticDraft.approved.objective, "Approved objective");
  assert.ok(draft.agoragenticDraft.manualMapping.length >= 3);
});

test("the exported graph routes each sample to the previewed placeholder and contains no remote operation",()=>{
  const {nodes,connections}=createN8nDraft(skill);
  for(const [sample,expected] of [["changed","Changed"],["unchanged","Unchanged"],["missing","Missing"]]) {
    let node=nodes.find(x=>x.type==="n8n-nodes-base.manualTrigger");
    for (let steps=0;connections[node.name] && steps<8;steps++) {
      const condition=node.parameters.conditions?.conditions[0];
      let branch=0;
      if(condition) {
        assert.equal(condition.leftValue,"={{$json.sampleStatus}}");
        const match=condition.operator.operation==="equals"?sample===condition.rightValue:sample!==condition.rightValue;
        branch=match?0:1;
      }
      const next=connections[node.name].main[branch][0].node;
      node=nodes.find(x=>x.name===next);
    }
    assert.equal(node.type,"n8n-nodes-base.noOp");
    assert.equal(node.name.split(" ")[0],expected);
  }
});
test("export is scoped, verified again after the file picker and saves only the reviewed bytes",async t=>{
  const fs=require("node:fs"),os=require("node:os"),path=require("node:path");
  const {draftForRoom,saveDraft}=require("../src/n8n-draft.cjs");
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),"n8n-draft-"));
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  const filePath=path.join(folder,"draft.json"), input={id:"s",conversationId:"c"};
  const state={conversations:[{id:"c",roomId:"r"}],roomSkills:[{...skill,...input,roomId:"r",objective:"={{sample}}"}]};
  const {json,digest}=draftForRoom(state,input);
  assert.throws(()=>draftForRoom(state,{...input,conversationId:"other"}),/room/);
  assert.equal(JSON.parse(json).active,false);
  assert.doesNotMatch(json,/agoragenticDraft|secret-source-key|"value": "={{sample/);
  const write=pick=>saveDraft(f=>f(state),{...input,digest},pick);
  assert.deepEqual(await write(()=>({canceled:true})),{saved:false});
  assert.equal(fs.existsSync(filePath),false);
  await write(()=>({filePath}));
  assert.equal(fs.readFileSync(filePath,"utf8"),json);
  await assert.rejects(write(()=>({filePath})),/new filename/);
  await assert.rejects(write(()=>{state.roomSkills[0].name="Changed";return {filePath};}),/skill changed/);
});
