const test=require("node:test"),assert=require("node:assert/strict");
test("stream UI ignores late, reordered and foreign-turn deltas after cancel",async()=>{
 const {createReplyStream}=await import("../ui/reply-stream.js"),s=createReplyStream();s.begin("a");
 assert.equal(s.accept({conversationId:"a",turnId:"t",revision:1,textDelta:"Hello"}),true);
 assert.equal(s.accept({conversationId:"a",turnId:"old",revision:2,textDelta:"bad"}),false);
 assert.equal(s.accept({conversationId:"a",turnId:"t",revision:3,textDelta:"bad"}),false);s.end("a");
 assert.equal(s.accept({conversationId:"a",turnId:"t",revision:2,textDelta:"late"}),false);assert.equal(s.text("a"),"");
});
