"use strict";
// These reads are used only by the local profile builder after an account-specific grant.

// Searches over the whole mailbox that tend to surface identity-bearing mail, then recent sent work.
const IDENTITY_QUERIES = [
  ["CV or resume", 'from:me (resume OR "curriculum vitae" OR CV OR "my background" OR "about me")'],
  ["CV or resume", '(resume OR "curriculum vitae") has:attachment'],
  ["Introduction", 'from:me ("I am the" OR "I\'m the" OR "my name is" OR "introducing myself" OR "quick intro")'],
  ["Employment", '("offer letter" OR "offer of employment" OR "welcome to the team" OR onboarding OR "your first day")'],
  ["Education", '(admission OR graduation OR alumni OR diploma OR transcript OR "degree conferred")'],
  ["Company role", '(founder OR co-founder OR incorporation OR "board of directors" OR shareholder OR "articles of")'],
  ["Recent sent work", "from:me newer_than:180d -category:promotions"],
];
const MAX_IDENTITY_MESSAGES = 12;
const MAX_DOCUMENTS = 3;
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const CV_NAME = /(resume|résumé|\bcv\b|curriculum|vitae|bio)/i;
const { extractDocText } = require("./doc-text.cjs");

// PDF, Word and text attachments small enough to read.
function documentAttachments(payload) {
  const out = [];
  const walk = (part, depth = 0) => {
    if (!part || depth > 8) return;
    const name = String(part.filename || ""), mime = String(part.mimeType || "");
    const id = part.body?.attachmentId;
    if (name && id && /^[A-Za-z0-9_-]{1,1024}$/.test(id) && Number(part.body?.size || 0) <= MAX_ATTACHMENT_BYTES &&
        (/\.(pdf|docx|txt|md)$/i.test(name) || /pdf|wordprocessingml|^text\//.test(mime)))
      out.push({ filename: name.replace(/[^\p{L}\p{N} ._()-]/gu, "").slice(0, 80), mimeType: mime, attachmentId: id });
    for (const child of part.parts || []) walk(child, depth + 1);
  };
  walk(payload);
  return out;
}

function decodeBase64Url(data) {
  try { return Buffer.from(String(data || "").replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"); } catch { return ""; }
}
// Plain text of a Gmail message payload: prefers text/plain parts, falls back to stripped HTML.
function messageText(payload) {
  let plain = "", html = "";
  const walk = (part, depth = 0) => {
    if (!part || depth > 8) return;
    const mime = String(part.mimeType || "");
    if (part.body?.data && !part.filename) {
      if (mime === "text/plain") plain += decodeBase64Url(part.body.data) + "\n";
      else if (mime === "text/html") html += decodeBase64Url(part.body.data) + "\n";
    }
    for (const child of part.parts || []) walk(child, depth + 1);
  };
  walk(payload);
  const text = plain || html.replace(/<(style|script)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
  // Drop quoted replies so earlier messages by other people are not attributed to this one.
  return text.split(/\n(?:On .{0,200}wrote:|-{2,} ?Original Message ?-{2,}|From: )/)[0];
}
function attachmentNames(payload) {
  const names = [];
  const walk = (part, depth = 0) => {
    if (!part || depth > 8 || names.length >= 4) return;
    if (part.filename) names.push(String(part.filename).replace(/[^\p{L}\p{N} ._()-]/gu, "").slice(0, 80));
    for (const child of part.parts || []) walk(child, depth + 1);
  };
  walk(payload);
  return names.filter(Boolean);
}
async function readProfileEvidence(provider, proxy, record, signal) {
  const clean = (v, max=1000) => String(v || "").replace(/\s+/g," ").trim().slice(0,max);
  const out=[];
  signal?.throwIfAborted();
  if(provider==="gmail"){
    const base="https://gmail.googleapis.com/gmail/v1/users/me/messages";
    const list=await proxy(base+"?labelIds=SENT&maxResults=5");
    for(const item of (list.messages||[]).slice(0,5)){
      signal?.throwIfAborted();
      if(!/^[A-Za-z0-9_-]{1,128}$/.test(item.id))continue;
      const message=await proxy(base+"/"+item.id+"?format=full&fields=id,labelIds,snippet");
      if(message.labelIds?.includes("SENT") && message.id===item.id) out.push(clean(message.snippet,600));
    }
    const sections=["Sent-mail snippets; snippets can include quotations. Do not attribute quoted wording to the user.\n"+out.join("\n")];
    // Identity discovery, as in Linger's personal-profile skill: search the whole mailbox for material that
    // establishes who the person is (CVs, introductions, offers, education, company roles), then read a few
    // recent sent threads. Text is read transiently for the local model and never stored.
    const seen=new Set(), found=[];
    let readDocs=0;
    for(const [label,query] of IDENTITY_QUERIES){
      signal?.throwIfAborted();
      let page;
      try{page=await proxy(base+"?maxResults=3&q="+encodeURIComponent(query));}catch{continue;}
      for(const item of (page.messages||[]).slice(0,3)){
        if(found.length>=MAX_IDENTITY_MESSAGES)break;
        if(!/^[A-Za-z0-9_-]{1,128}$/.test(item.id)||seen.has(item.id))continue;
        seen.add(item.id);
        signal?.throwIfAborted();
        let message;
        try{message=await proxy(base+"/"+item.id+"?format=full&fields=id,labelIds,snippet,payload");}catch{continue;}
        if(message?.id!==item.id)continue;
        const body=clean(messageText(message.payload)||message.snippet,1100);
        if(!body)continue;
        const files=attachmentNames(message.payload);
        const who=message.labelIds?.includes("SENT")?"Sent by the user":"Received";
        // Read up to MAX_DOCUMENTS CV-like attachments (PDF, DOCX, text). Their text goes to the local model only.
        const docs=[];
        for(const att of documentAttachments(message.payload)){
          if(readDocs>=MAX_DOCUMENTS)break;
          if(label!=="CV or resume" && !CV_NAME.test(att.filename))continue;
          signal?.throwIfAborted();
          try{
            const res=await proxy(base+"/"+item.id+"/attachments/"+att.attachmentId);
            const text=extractDocText(Buffer.from(String(res?.data||"").replace(/-/g,"+").replace(/_/g,"/"),"base64"),{name:att.filename,mime:att.mimeType});
            if(text){readDocs++;docs.push("Attachment text, "+att.filename+":\n"+clean(text,3500));}
          }catch{}
        }
        const unread=files.filter(name=>!docs.some(d=>d.includes(name)));
        found.push("["+label+" · "+who+"]"+(unread.length?" Attachments (contents not read): "+unread.join(", ")+".":"")+"\n"+body+(docs.length?"\n"+docs.join("\n"):""));
      }
    }
    // Identity material goes first so a length cap trims recent snippets rather than a CV.
    if(found.length)sections.unshift("Identity discovery across the mailbox. Received mail can describe the person but was written by others; signatures, CVs and introductions the user sent are the strongest identity evidence.\n"+found.join("\n---\n"));
    return sections.join("\n\n");
  }
  if(provider==="github"){
    const user=await proxy("https://api.github.com/user");
    if(!/^[a-z0-9-]{1,39}$/i.test(user.login||""))throw Error("Could not identify the authorized GitHub account.");
    const data=await proxy("https://api.github.com/search/issues?q="+encodeURIComponent("author:"+user.login)+"&sort=updated&per_page=5");
    for(const item of (data.items||[]).slice(0,5)){
      if(item.user?.login?.toLowerCase()===user.login.toLowerCase())out.push(clean(item.title,160)+" "+clean(item.body));
    }
    return "Issues and pull requests authored by this account:\n"+out.join("\n");
  }
  if(provider==="notion"){
    for(const page of (record.data?.pages||[]).slice(0,3)){
      signal?.throwIfAborted();
      if(!/^(?:[a-f0-9]{32}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/i.test(page.id))continue;
      const res=await proxy("https://api.notion.com/v1/blocks/"+page.id+"/children?page_size=8","GET",undefined,[{type:"header",name:"Notion-Version",value:"2022-06-28"}]);
      for(const b of (res.results||[]).slice(0,8)){
        const bits=b[b.type]?.rich_text;
        if(Array.isArray(bits))out.push(clean(bits.map(v=>v.plain_text).join(""),400));
      }
    }
    return "Shared workspace pages. Authorship is unknown; use as project context only.\n"+out.join("\n");
  }
  return "";
}
module.exports={readProfileEvidence,IDENTITY_QUERIES,messageText};
