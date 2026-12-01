"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {createVoiceSession} = require("../src/voice-session.cjs");
const entry="workspace://desktop/index.html";
function fixture() {
  let writes=0;
  const session=createVoiceSession({
    preflight:async()=>({available:true}), cancel(){}, recordingPath:()=>"owned",
    writeRecording(){writes++;}, transcribe:async()=>({text:"release notes"}),
  },entry);
  return {session,writes:()=>writes};
}
function wave() {
  const buffer=Buffer.alloc(48);
  buffer.write("RIFF");buffer.writeUInt32LE(40,4);buffer.write("WAVEfmt ",8);
  buffer.writeUInt32LE(16,16);buffer.writeUInt16LE(1,20);buffer.writeUInt16LE(1,22);
  buffer.writeUInt32LE(16000,24);buffer.writeUInt32LE(32000,28);buffer.writeUInt16LE(2,32);
  buffer.writeUInt16LE(16,34);buffer.write("data",36);buffer.writeUInt32LE(4,40);
  return buffer;
}
test("permission exists only for microphone, main frame and an active recording",async()=>{
  const {session}=fixture();
  const details={isMainFrame:true,requestingUrl:entry,mediaTypes:["audio"]};
  assert.equal(session.permits("media",details),false);
  const id=await session.rpc("begin",{});
  try {
    assert.equal(session.permits("media",details),true);
    for(const patch of [{isMainFrame:false},{requestingUrl:"https://example.org/"},{mediaTypes:["video"]},{mediaTypes:["audio","video"]},{mediaTypes:[]},{mediaTypes:undefined,mediaType:"unknown"}]) {
      assert.equal(session.permits("media",{...details,...patch}),false);
    }
    assert.equal(session.permits("display-capture",details),false);
    const check={...details,mediaTypes:undefined,mediaType:"audio"};
    assert.equal(session.permits("media",check,"workspace://desktop/"),true);
    assert.equal(session.permits("media",check,"https://example.org"),false);
    await assert.rejects(session.rpc("begin",{}));
    await assert.rejects(session.rpc("cancel",{id:"stale"}));
  } finally { await session.rpc("cancel",{id}); }
  assert.equal(session.permits("media",details),false);
});
test("only the current session can submit one validated PCM buffer",async()=>{
  const {session,writes}=fixture();
  const id=await session.rpc("begin",{});
  await assert.rejects(session.rpc("finish",{id:"earlier",audio:wave()}));
  const changed=wave();changed.writeUInt16LE(2,22);
  await assert.rejects(session.rpc("finish",{id,audio:changed}),/format/);
  assert.equal(writes(),0);
  const next=await session.rpc("begin",{});
  assert.equal(await session.rpc("finish",{id:next,audio:wave()}),"release notes");
  await assert.rejects(session.rpc("finish",{id:next,audio:wave()}));
  assert.equal(writes(),1);
});
