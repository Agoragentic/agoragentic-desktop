"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  createRoomAttachments,
  previewFor,
} = require("../src/room-attachments.cjs");
function harness(initial = {}) {
  let failUpdates = false;
  let state = {
    conversations: [
      { id: "chat-a", roomId: "room-a", messages: [] },
      { id: "chat-b", roomId: "room-b", messages: [] },
    ],
    roomLibrary: { rooms: [{ id: "room-a" }, { id: "room-b" }] },
    ...initial,
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agora-attachments-"));
  return {
    dir,
    api: createRoomAttachments({
      dataDirectory: dir,
      getState: () => structuredClone(state),
      updateState: (fn) => {
        if (failUpdates) throw Error("persistence unavailable");
        const next = structuredClone(state);
        fn(next);
        state = next;
      },
    }),
    state: () => state,
    failUpdates: (value) => {
      failUpdates = value;
    },
  };
}
test("stages room attachment and returns safe text preview", () => {
  const h = harness();
  const row = h.api("stage", {
    conversationId: "chat-a",
    name: "notes.md",
    mime: "text/markdown",
    bytes: Buffer.from("# Handoff\nKeep this draft"),
  });
  assert.equal(row.status, "ready");
  assert.equal(row.preview.kind, "text");
  assert.equal(
    h.api("readPreview", { conversationId: "chat-a", id: row.id }).text,
    "# Handoff\nKeep this draft",
  );
  assert.equal(
    h.api("list", { conversationId: "chat-a" })[0].storedPath,
    undefined,
  );
});
test("keeps rooms isolated, bounds size and removes files", () => {
  const h = harness();
  const row = h.api("stage", {
    conversationId: "chat-a",
    name: "a.bin",
    bytes: Buffer.from("a"),
  });
  assert.equal(h.api("list", { conversationId: "chat-b" }).length, 0);
  assert.throws(
    () =>
      h.api("stage", {
        conversationId: "chat-a",
        name: "big",
        bytes: Buffer.alloc(12 * 1024 * 1024 + 1),
      }),
    /12 MB/,
  );
  assert.deepEqual(h.api("remove", { conversationId: "chat-a", id: row.id }), {
    removed: true,
  });
  assert.equal(h.api("list", { conversationId: "chat-a" }).length, 0);
});
test("preview classification never executes attachment bytes", () => {
  assert.deepEqual(
    previewFor(Buffer.from('{"x":1}'), "application/json", "x.json").kind,
    "text",
  );
  assert.deepEqual(
    previewFor(Buffer.from("MZ"), "application/octet-stream", "tool.exe").kind,
    "file",
  );
  assert.deepEqual(
    previewFor(Buffer.from([1, 2]), "image/png", "x.png").kind,
    "image",
  );
});

test("resolveDrafts validates every ordered id before inference and only resolves unsent files", () => {
  const h = harness();
  const first = h.api("stage", {
    conversationId: "chat-a",
    name: "first.md",
    bytes: Buffer.from("first context"),
  });
  const second = h.api("stage", {
    conversationId: "chat-a",
    name: "second.txt",
    bytes: Buffer.from("second context"),
  });
  assert.deepEqual(
    h.api.resolveDrafts("chat-a", [second.id, first.id]).map((row) => row.id),
    [second.id, first.id],
  );
  h.state().conversations[0].messages.push({ attachments: [{ id: first.id }] });
  assert.throws(() => h.api.resolveDrafts("chat-a", [first.id]), /unsent/);
  assert.throws(
    () => h.api.resolveDrafts("chat-b", [second.id]),
    /not ready|scope/,
  );
  assert.throws(
    () => h.api.resolveDrafts("chat-a", ["not-an-attachment"]),
    /unsent/,
  );
});

test("reopened image preview uses bounded binary bytes and sent files cannot be removed", () => {
  const h = harness();
  const image = h.api("stage", {
    conversationId: "chat-a",
    name: "pixel.png",
    mime: "image/png",
    bytes: Buffer.from([137, 80, 78, 71]),
  });
  const preview = h.api("readPreview", {
    conversationId: "chat-a",
    id: image.id,
  });
  assert.equal(preview.kind, "image");
  assert.ok(preview.data instanceof Uint8Array);
  h.state().conversations[0].messages.push({ attachments: [{ id: image.id }] });
  assert.throws(
    () => h.api("remove", { conversationId: "chat-a", id: image.id }),
    /immutable/,
  );
});

test("draft capacity excludes sent files and caps a draft at eight files", () => {
  const h = harness();
  const sent = h.api("stage", {
    conversationId: "chat-a",
    name: "sent.txt",
    bytes: Buffer.from("sent"),
  });
  h.state().conversations[0].messages.push({ attachments: [{ id: sent.id }] });
  for (let i = 0; i < 8; i++)
    h.api("stage", {
      conversationId: "chat-a",
      name: `draft-${i}.txt`,
      bytes: Buffer.from(String(i)),
    });
  assert.throws(
    () =>
      h.api("stage", {
        conversationId: "chat-a",
        name: "ninth.txt",
        bytes: Buffer.from("9"),
      }),
    /8 files/,
  );
  h.state().roomLibrary.rooms = h
    .state()
    .roomLibrary.rooms.filter((room) => room.id !== "room-a");
  assert.throws(
    () => h.api("list", { conversationId: "chat-a" }),
    /no longer exists/,
  );
});

test("retains a readable draft when removal cannot persist", () => {
  const h = harness();
  const row = h.api("stage", {
    conversationId: "chat-a",
    name: "temporary.txt",
    bytes: Buffer.from("temporary"),
  });
  h.failUpdates(true);
  assert.throws(
    () => h.api("remove", { conversationId: "chat-a", id: row.id }),
    /persistence unavailable/,
  );
  h.failUpdates(false);
  assert.equal(h.api("list",{conversationId:"chat-a"})[0].id,row.id);
  assert.equal(h.api("readPreview",{conversationId:"chat-a",id:row.id}).text,"temporary");
  assert.equal(h.api("remove",{conversationId:"chat-a",id:row.id}).removed,true);
});

test("a missing draft on disk can be removed and replaced after restart",()=>{
  const h=harness();
  const file=h.api("stage",{conversationId:"chat-a",name:"handler.ts",bytes:Buffer.from("export const ready = true")});
  assert.match(h.api.resolveDrafts("chat-a",[file.id])[0].context,/ready = true/);
  const dir=path.join(h.dir,"attachments",require("node:crypto").createHash("sha256").update("chat-a").digest("hex"));
  fs.unlinkSync(path.join(dir,file.id+".bin"));
  assert.equal(h.api("list",{conversationId:"chat-a"})[0].status,"unavailable");
  assert.throws(()=>h.api.resolveDrafts("chat-a",[file.id]),/unavailable/);
  h.api("remove",{conversationId:"chat-a",id:file.id});
  assert.equal(h.api("list",{conversationId:"chat-a"}).length,0);
});

test("rejects a junction in the attachment tree",()=>{
  if (process.platform !== "win32") return;
  const h=harness();
  const attachmentRoot=path.join(h.dir,"attachments");
  const scope=require("node:crypto").createHash("sha256").update("chat-a").digest("hex");
  const outside=fs.mkdtempSync(path.join(os.tmpdir(),"agora-outside-"));
  fs.mkdirSync(attachmentRoot,{recursive:true});
  fs.symlinkSync(outside,path.join(attachmentRoot,scope),"junction");
  assert.throws(()=>h.api("stage",{conversationId:"chat-a",name:"escape.txt",bytes:Buffer.from("no")}),/unsafe reparse|path/i);
  assert.equal(fs.readdirSync(outside).length,0);
});

test("rejects a hardlinked attachment leaf without deleting the outside sentinel",()=>{
  const h=harness();
  const file=h.api("stage",{conversationId:"chat-a",name:"linked.txt",bytes:Buffer.from("safe")});
  const scope=require("node:crypto").createHash("sha256").update("chat-a").digest("hex");
  const target=path.join(h.dir,"attachments",scope,file.id+".bin");
  const outside=path.join(h.dir,"outside-sentinel.txt");
  fs.writeFileSync(outside,"do not remove");
  fs.unlinkSync(target); fs.linkSync(outside,target);
  assert.throws(()=>h.api("readPreview",{conversationId:"chat-a",id:file.id}),/unsafe/);
  assert.throws(()=>h.api("remove",{conversationId:"chat-a",id:file.id}),/unsafe/);
  assert.equal(fs.readFileSync(outside,"utf8"),"do not remove");
});

test("attachment bytes and previews survive a change of workspace directory",()=>{
  const h=harness();
  const file=h.api("stage",{conversationId:"chat-a",name:"report.txt",bytes:Buffer.from("portable evidence")});
  const relocated=fs.mkdtempSync(path.join(os.tmpdir(),"agora-relocated-"));
  fs.cpSync(path.join(h.dir,"attachments"),path.join(relocated,"attachments"),{recursive:true});
  const service=createRoomAttachments({dataDirectory:relocated,getState:h.state,updateState:fn=>fn(h.state())});
  assert.equal(service("readPreview",{conversationId:"chat-a",id:file.id}).text,"portable evidence");
  assert.equal(h.state().roomAttachments[0].storedPath,undefined);
  assert.equal(h.state().roomAttachments[0].preview.text,undefined);
});
