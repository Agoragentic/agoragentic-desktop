"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {readProfileEvidence}=require("../src/profile-evidence.cjs");
test("GitHub evidence contains only material authored by the connected identity",async()=>{
  const proxy=async url=>url.endsWith("/user")?{login:"morgan"}:{items:[
    {user:{login:"Morgan"},title:"Release planning",body:"I maintain the schedule."},
    {user:{login:"other"},title:"Unrelated",body:"private quote"},
  ]};
  const out=await readProfileEvidence("github",proxy,{});
  assert.match(out,/maintain the schedule/);assert.doesNotMatch(out,/private quote/);
});
test("Gmail evidence requires the sent label and matching message identifier",async()=>{
  const proxy=async url=>{
    if(url.includes("labelIds=SENT"))return {messages:[{id:"yes"},{id:"no"},{id:"other"}]};
    if(url.includes("/yes?"))return {id:"yes",labelIds:["SENT"],snippet:"project planning"};
    return {id:"different",labelIds:["INBOX"],snippet:"private inbox"};
  };
  const out=await readProfileEvidence("gmail",proxy,{});
  assert.match(out,/project planning/);assert.doesNotMatch(out,/private inbox/);
});
test("Notion reads only the selected valid page IDs and treats authorship as unknown",async()=>{
  const target="0".repeat(32),calls=[];
  const out=await readProfileEvidence("notion",async url=>{calls.push(url);return {results:[{type:"paragraph",paragraph:{rich_text:[{plain_text:"Release checklist"}]}}]};},{data:{pages:[{id:target},{id:"https://other/"}]}});
  assert.equal(calls.length,1);assert.ok(calls[0].includes(target));assert.match(out,/unknown/);assert.match(out,/Release checklist/);
});
test("Gmail identity discovery searches the whole mailbox and reads message text transiently",async()=>{
  const b64=s=>Buffer.from(s).toString("base64").replace(/\+/g,"-").replace(/\//g,"_");
  const messages={
    cv:{id:"cv",labelIds:["SENT"],payload:{mimeType:"multipart/mixed",parts:[
      {mimeType:"text/plain",body:{data:b64("Hi Dana, attached is my resume. I founded Agoragentic in 2024.\nOn Tue, Dana wrote:\n> secret earlier thread")}},
      {mimeType:"application/pdf",filename:"Jordan-Rivera-Resume.pdf",body:{attachmentId:"a1"}}]}},
    offer:{id:"offer",labelIds:["INBOX"],payload:{mimeType:"text/html",body:{data:b64("<p>Welcome to the team at <b>Vbout</b>!</p><style>x{}</style>")}}},
  };
  const urls=[];
  const proxy=async url=>{
    urls.push(url);
    if(url.includes("labelIds=SENT"))return {messages:[]};
    if(url.includes("q="))return {messages:decodeURIComponent(url).includes("resume")?[{id:"cv"},{id:"cv"}]:decodeURIComponent(url).includes("offer letter")?[{id:"offer"},{id:"bad id!"}]:[]};
    const id=url.split("/messages/")[1].split("?")[0];
    return messages[id]||{id:"x"};
  };
  const out=await readProfileEvidence("gmail",proxy,{});
  assert.match(out,/\[CV or resume · Sent by the user\] Attachments \(contents not read\): Jordan-Rivera-Resume\.pdf/);
  assert.match(out,/I founded Agoragentic in 2024/);
  assert.doesNotMatch(out,/secret earlier thread/,"quoted replies are dropped");
  assert.match(out,/\[Employment · Received\]\nWelcome to the team at Vbout/);
  assert.doesNotMatch(out,/<p>|x\{\}/,"HTML and styles are stripped");
  assert.equal(urls.filter(u=>u.includes("/messages/cv?")).length,1,"each message is read once");
  assert.ok(!urls.some(u=>u.includes("bad")),"invalid ids are never requested");
});
test("Gmail identity discovery reads a CV attachment's text",async()=>{
  const b64=b=>Buffer.from(b).toString("base64").replace(/\+/g,"-").replace(/\//g,"_");
  const content="BT /F1 12 Tf 72 720 Td (Jordan Rivera) Tj 0 -16 Td (Founder, Agoragentic, 2024 to present) Tj ET";
  const pdf="%PDF-1.4\n3 0 obj\n<< /Type /Page /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>\nendobj\n4 0 obj\n<< /Length "+content.length+" >>\nstream\n"+content+"\nendstream\nendobj\n5 0 obj\n<< /Type /Font /BaseFont /Helvetica >>\nendobj\n%%EOF";
  const attachments=[];
  const proxy=async url=>{
    if(url.includes("labelIds=SENT"))return {messages:[]};
    if(url.includes("q="))return {messages:decodeURIComponent(url).includes("has:attachment")?[{id:"cv"}]:[]};
    if(url.includes("/attachments/")){attachments.push(url);return {data:b64(pdf),size:pdf.length};}
    return {id:"cv",labelIds:["INBOX"],payload:{mimeType:"multipart/mixed",parts:[
      {mimeType:"text/plain",body:{data:b64("Please find my CV attached.")}},
      {mimeType:"application/pdf",filename:"CV-2026.pdf",body:{attachmentId:"att1",size:pdf.length}},
      {mimeType:"image/png",filename:"logo.png",body:{attachmentId:"att2",size:10}}]}};
  };
  const out=await readProfileEvidence("gmail",proxy,{});
  assert.equal(attachments.length,1,"only the document attachment is downloaded");
  assert.match(out,/Attachment text, CV-2026\.pdf:\nJordan Rivera Founder, Agoragentic, 2024 to present/);
  assert.match(out,/Attachments \(contents not read\): logo\.png/);
  assert.ok(out.indexOf("Identity discovery")<out.indexOf("Sent-mail snippets"),"identity material comes first");
});
test("Gmail identity discovery stops at its message budget",async()=>{
  const {IDENTITY_QUERIES}=require("../src/profile-evidence.cjs");
  let n=0;const reads=[];
  const proxy=async url=>{
    if(url.includes("labelIds=SENT"))return {messages:[]};
    if(url.includes("q="))return {messages:[{id:"m"+(n++)},{id:"m"+(n++)},{id:"m"+(n++)}]};
    const id=url.split("/messages/")[1].split("?")[0];reads.push(id);
    return {id,labelIds:["INBOX"],snippet:"note "+id};
  };
  await readProfileEvidence("gmail",proxy,{});
  assert.equal(reads.length,12);
  assert.ok(IDENTITY_QUERIES.length>=6);
});
