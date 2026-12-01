"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {createRoomTurns}=require("../src/room-agents.cjs");
test("room mentions select responders, apply skill instructions, and persist metadata",async()=>{
 const state={workspace:{agents:[{id:"a",name:"Mira"},{id:"b",name:"Orbit"}]},roomLibrary:{rooms:[{id:"r",name:"Planning",memberAgentIds:["a","b"]}],pages:[]},conversations:[{id:"c",roomId:"r",messages:[]}],roomSkills:[{id:"skill-1",roomId:"r",conversationId:"c",enabled:true,name:"Evidence pass",method:{text:"Cite one concrete source and list the unresolved risk."}}]};
 const seen=[];const turns=createRoomTurns({getState:()=>state,updateState:fn=>fn(state),runner:async()=>({complete:async msgs=>{seen.push(msgs);return "reply";}})});
 const result=await turns.send("c","Review this",{mentions:{agents:["b"],skills:["skill-1"]}});
 assert.equal(seen.length,1);assert.match(seen[0][0].content,/Cite one concrete source/);assert.match(seen[0][1].content,/Review this/);
 assert.deepEqual(result.messages[0].mentions,{agents:["b"],skills:["skill-1"]});assert.deepEqual(result.messages.slice(1).map(row=>row.agentId),["b"]);
});
test("room mentions reject foreign agents and skills",async()=>{
 const state={workspace:{agents:[{id:"a",name:"Mira"}]},roomLibrary:{rooms:[{id:"r",name:"Planning",memberAgentIds:["a"]}],pages:[]},conversations:[{id:"c",roomId:"r",messages:[]}],roomSkills:[]};
 const turns=createRoomTurns({getState:()=>state,updateState:fn=>fn(state),runner:async()=>({complete:async()=>"reply"})});
 await assert.rejects(turns.send("c","Review",{mentions:{agents:["missing"]}}),/not a member/);await assert.rejects(turns.send("c","Review",{mentions:{skills:["missing"]}}),/not available/);
});

for (const change of ["room","skill","attachment"]) {
  test("a changed "+change+" during inference cannot commit a stale room turn",async()=>{
    const chat={id:"c",roomId:"r",messages:[]};
    const skill={id:"s",roomId:"r",conversationId:"c",name:"Evidence",enabled:true,method:{text:"Check facts"}};
    const state={workspace:{agents:[{id:"a",name:"Editor"}]},conversations:[chat],roomSkills:[skill],
      roomLibrary:{rooms:["r","other"].map(id=>({id,name:id,memberAgentIds:["a"]})),pages:[]}};
    let hasAttachment=true;
    const turns=createRoomTurns({
      getState:()=>structuredClone(state),updateState:fn=>fn(state),
      resolveAttachments(){
        if (!hasAttachment) throw Error("The draft is unavailable.");
        return [{id:"f",name:"notes.txt",context:"Selected file"}];
      },
      runner:async()=>({complete:async()=>{
        if (change==="room") chat.roomId="other";
        if (change==="skill") skill.enabled=false;
        if (change==="attachment") hasAttachment=false;
        return "Finished";
      }}),
    });
    await assert.rejects(turns.send("c","Review",{attachmentIds:["f"],mentions:{skills:["s"]}}),/room membership changed|skill changed|draft is unavailable/i);
    assert.equal(chat.messages.length,0);
    assert.deepEqual(turns.activity("c"),[]);
  });
}
