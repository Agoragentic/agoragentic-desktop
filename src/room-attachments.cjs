"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const MAX_BYTES = 12 * 1024 * 1024,
  MAX_TOTAL_BYTES = 48 * 1024 * 1024,
  MAX_IMAGE_BYTES = 4 * 1024 * 1024,
  MAX_IMAGE_TOTAL_BYTES = 8 * 1024 * 1024,
  MAX_IMAGE_COUNT = 4,
  MAX_PREVIEW_BYTES = 10 * 1024;
const TEXT_TYPES = new Set([
  "text/plain",
  "text/markdown",
  "text/csv",
  "application/json",
  "application/xml",
]);
const IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);
const VISION_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
function sha256(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}
function hasImageSignature(bytes, mime) {
  const kind = String(mime || "").toLowerCase();
  if (kind === "image/png") return bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  if (kind === "image/jpeg") return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (kind === "image/webp") return bytes.length >= 12 && bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP";
  return false;
}
function cleanName(value) {
  const name = path
    .basename(String(value || "attachment"))
    .replace(/[\u0000-\u001f<>:"/\\|?*]/g, "_")
    .trim();
  return (name || "attachment").slice(0, 180);
}
function mimeFor(name, value) {
  const explicit = String(value || "")
    .toLowerCase()
    .split(";", 1)[0];
  if (explicit) return explicit.slice(0, 100);
  const byExtension = {
    ".txt": "text/plain",
    ".md": "text/markdown",
    ".csv": "text/csv",
    ".json": "application/json",
    ".xml": "application/xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".pdf": "application/pdf",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  };
  return (
    byExtension[path.extname(name).toLowerCase()] || "application/octet-stream"
  );
}
function isText(mime,name) {
  return TEXT_TYPES.has(mime) || mime.startsWith("text/") || /\.(txt|md|csv|tsv|jsonl?|xml|ya?ml|log|py|[cm]?[jt]sx?|css|html?|rs|go|java|sql|ini|toml)$/i.test(name);
}
function previewFor(bytes, mime, name) {
  if (isText(mime,name))
    return {
      kind: "text",
      text: Buffer.from(bytes.subarray(0, MAX_PREVIEW_BYTES)).toString("utf8"),
      truncated: bytes.length > MAX_PREVIEW_BYTES,
    };
  if (IMAGE_TYPES.has(mime))
    return { kind: "image", mime, bytes: bytes.length };
  return { kind: "file", bytes: bytes.length };
}
function createRoomAttachments({
  getState,
  updateState,
  dataDirectory,
  fsImpl = fs,
} = {}) {
  const root = path.resolve(
    String(dataDirectory || path.join(process.cwd(), "workspace-data")),
    "attachments",
  );
  const profileRoot = path.resolve(String(dataDirectory || path.join(process.cwd(), "workspace-data")));
  function checkPath(target,checkLeaf) {
    const absolute=path.resolve(target);
    let current=path.parse(absolute).root;
    const parts=path.relative(current,absolute).split(path.sep).filter(Boolean);
    for (const part of parts) {
      current=path.join(current,part);
      let stat;
      try {stat=fsImpl.lstatSync(current);}
      catch(error){if(error.code==="ENOENT")break;throw error;}
      if(stat.isSymbolicLink() || (checkLeaf && current===absolute && (!stat.isFile() || stat.nlink!==1)))
        throw Error("Attachment path uses an unsafe reparse point or linked file.");
    }
  }
  checkPath(profileRoot,false);
  const ensureContained=target=>{
    const absolute=path.resolve(target);
    const relative=path.relative(root,absolute);
    if(!relative || relative===".." || relative.startsWith(".."+path.sep) || path.isAbsolute(relative))
      throw Error("Attachment path leaves the workspace.");
    checkPath(absolute,true);return absolute;
  };

  const snapshot = () => getState(),
    rows = () => snapshot().roomAttachments || [],
    save = (fn) =>
      updateState((s) => {
        s.roomAttachments ??= [];
        return fn(s.roomAttachments);
      });
  const conversation = (id) => {
    const chat = (snapshot().conversations || []).find(
      (item) => item.id === String(id || ""),
    );
    if (!chat || !chat.roomId)
      throw Error("This room conversation is unavailable.");
    if (
      !(snapshot().roomLibrary?.rooms || []).some(
        (room) => room.id === chat.roomId,
      )
    )
      throw Error("This room no longer exists.");
    return chat;
  };
  const scope = (id) =>
      crypto.createHash("sha256").update(String(id)).digest("hex"),
    filePath = (c, id) => path.join(root, scope(c), id + ".bin"),
    publicRow = (row) => {
      const { storedPath, ...safe } = row;
      return safe;
    },
    sentIds = (chat) =>
      new Set(
        (chat.messages || []).flatMap((message) =>
          (message.attachments || []).map((ref) => String(ref.id || ref)),
        ),
      ),
    idPattern =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const rowPath = (chat, row) => {
    if (
      !idPattern.test(row.id) ||
      row.conversationId !== chat.id ||
      row.roomId !== chat.roomId
    )
      throw Error("Attachment scope is invalid.");
    return ensureContained(filePath(chat.id, row.id));
  };
  const validateRow = (chat,row) => {
    const target=rowPath(chat,row);
    if (!fsImpl.existsSync(target))
      throw Error("Attachment bytes are unavailable.");
    const stat = fsImpl.lstatSync(target);
    if (stat.isSymbolicLink() || stat.nlink > 1)
      throw Error("Attachment bytes use an unsafe reparse point.");
    if (stat.size !== Number(row.size) || stat.size > MAX_BYTES)
      throw Error("Attachment byte metadata is invalid.");
    if (row.sha256) {
      const digest = sha256(fsImpl.readFileSync(target));
      if (digest !== String(row.sha256).toLowerCase()) throw Error("Attachment bytes changed since they were staged. Select the file again.");
    }
    return target;
  };
  const inputBytes = (value) => {
    const bytes = Buffer.isBuffer(value)
      ? value
      : value instanceof Uint8Array
        ? Buffer.from(value)
        : typeof value === "string"
          ? Buffer.from(value, "base64")
          : null;
    if (!bytes || !bytes.length) throw Error("The attachment is empty.");
    if (bytes.length > MAX_BYTES)
      throw Error("Each attachment must be 12 MB or smaller.");
    return bytes;
  };
  function stage(payload = {}) {
    const chat = conversation(payload.conversationId),
      bytes = inputBytes(payload.bytes),
      name = cleanName(payload.name),
      mime = mimeFor(name, payload.mime),
      sent = sentIds(chat),
      pending = rows().filter(
        (row) =>
          row.conversationId === chat.id && row.roomId === chat.roomId &&
          row.status !== "removed" &&
          !sent.has(row.id),
      );
    if (pending.length >= 8)
      throw Error("A room draft can contain at most 8 files.");

    const used = pending.reduce(
      (total, row) => total + Number(row.size || 0),
      0,
    );
    if (used + bytes.length > MAX_TOTAL_BYTES)
      throw Error("This room has reached its 48 MB attachment limit.");
    const id = crypto.randomUUID(),
      target = filePath(chat.id, id),
      row = {
        id,
        roomId: chat.roomId,
        conversationId: chat.id,
        name,
        mime,
        size: bytes.length,
        sha256: sha256(bytes),
        status: "ready",
        createdAt: new Date().toISOString(),
        preview: {kind:isText(mime,name) ? "text" : IMAGE_TYPES.has(mime) ? "image" : "file"},
      };
    ensureContained(target);
    fsImpl.mkdirSync(path.dirname(target), {recursive:true});
    ensureContained(target);
    fsImpl.writeFileSync(target,bytes,{flag:"wx"});
    try {
      save(list=>list.push(row));
    } catch (error) {
      fsImpl.rmSync(target,{force:true});
      throw error;
    }
    return publicRow(row);
  }
  function find(payload,includeRemoved=false) {
    const chat=conversation(payload.conversationId);
    const row=rows().find(item=>item.id===payload.id && item.conversationId===chat.id &&
      item.roomId===chat.roomId && (includeRemoved || item.status!=="removed"));
    if (!row) throw Error("Attachment not found in this conversation.");
    rowPath(chat,row);
    return {chat,row};
  }
  function resolveDrafts(conversationId, ids) {
    const chat = conversation(conversationId),
      sent = sentIds(chat),
      requested = Array.isArray(ids) ? ids.map(String) : [];
    if (!requested.length || requested.length > 8)
      throw Error("Choose between 1 and 8 attachments.");
    const indexed=new Map(rows().map(row=>[row.id,row]));
    return requested.map((id) => {
      if (!idPattern.test(id) || sent.has(id))
        throw Error("Attachment is not an unsent draft.");
      const row=indexed.get(id);
      if (!row || row.roomId!==chat.roomId || row.conversationId!==chat.id || row.status!=="ready")
        throw Error("Attachment is not ready in this conversation.");
      const target=validateRow(chat,row);
      let context="File metadata only ("+row.mime+", "+row.size+" bytes)";
      if (isText(row.mime,row.name)) {
        const prefix=Buffer.alloc(Math.min(MAX_PREVIEW_BYTES,row.size));
        const fd=fsImpl.openSync(target,"r");
        try {context=prefix.subarray(0,fsImpl.readSync(fd,prefix,0,prefix.length,0)).toString("utf8");}
        finally {fsImpl.closeSync(fd);}
      }
      return {
        id: row.id,
        name: row.name,
        mime: row.mime,
        size: row.size,
        context,
      };
    });
  }
  function resolveImages(conversationId, ids) {
    const chat = conversation(conversationId), sent = sentIds(chat), requested = Array.isArray(ids) ? [...new Set(ids.map(String))] : [];
    if (!requested.length || requested.length > MAX_IMAGE_COUNT) throw Error(`Choose between 1 and ${MAX_IMAGE_COUNT} images.`);
    const indexed = new Map(rows().map(row => [row.id, row]));
    const images = [];
    let total = 0;
    for (const id of requested) {
      if (!idPattern.test(id) || sent.has(id)) throw Error("Image attachment is not an unsent draft.");
      const row = indexed.get(id);
      if (!row || row.roomId !== chat.roomId || row.conversationId !== chat.id || row.status !== "ready") throw Error("Image attachment is not ready in this conversation.");
      if (!VISION_IMAGE_TYPES.has(String(row.mime || "").toLowerCase())) throw Error("Only PNG, JPEG, and WebP attachments can be sent to a vision model.");
      const target = validateRow(chat, row), bytes = fsImpl.readFileSync(target);
      if (bytes.length > MAX_IMAGE_BYTES) throw Error("Each image must be 4 MB or smaller.");
      if (!hasImageSignature(bytes, row.mime)) throw Error("Image bytes do not match their PNG, JPEG, or WebP type. Select the original image again.");
      total += bytes.length;
      if (total > MAX_IMAGE_TOTAL_BYTES) throw Error("Images in one room turn must total 8 MB or less.");
      const digest = sha256(bytes);
      if (row.sha256 && String(row.sha256).toLowerCase() !== digest) throw Error("Image bytes changed since they were staged. Select the file again.");
      images.push({ id: row.id, name: row.name, mime: row.mime, size: bytes.length, sha256: digest, data: bytes });
    }
    const legacy = images.filter((image) => !indexed.get(image.id).sha256);
    if (legacy.length) save(list => { for (const image of legacy) { const row = list.find(item => item.id === image.id); if (row) row.sha256 = image.sha256; } });
    return {
      images,
      async recheck() {
        for (const image of images) {
          const row = indexed.get(image.id);
          const target = validateRow(chat, row), bytes = fsImpl.readFileSync(target);
          if (bytes.length !== image.size || sha256(bytes) !== image.sha256) throw Error("Image bytes changed before inference. Send the room message again.");
          image.data = bytes;
        }
        return true;
      },
    };
  }
  const attachments = function attachments(action, payload = {}) {
    if (action === "stage") return stage(payload);
    if (action === "list") {
      const chat = conversation(payload.conversationId),
        sent = sentIds(chat);
      return rows()
        .filter(
          (row) =>
            row.conversationId === chat.id && row.roomId === chat.roomId &&
            row.status !== "removed" &&
            !sent.has(row.id),
        )
        .map((row) => {
          rowPath(chat,row);
          try {validateRow(chat,row);return publicRow(row);}
          catch {return {...publicRow(row),status:"unavailable",error:"File unavailable. Remove it and add the original again."};}
        });
    }
    if (action === "get") return publicRow(find(payload).row);
    if (action === "readPreview") {
      const { chat, row } = find(payload);
      const bytes = fsImpl.readFileSync(validateRow(chat, row));
      const office = require("./office-preview.cjs");
      if (office.isOffice(row.name)) {
        try { return office.officePreview(bytes, row.name); }
        catch (error) { return { kind: "file", bytes: bytes.length, error: error.message }; }
      }
      const preview = previewFor(bytes, row.mime, row.name);
      if (preview.kind === "image") preview.data = new Uint8Array(bytes);
      return preview;
    }
    if (action === "remove") {
      const {row,chat}=find(payload,true);
      if (sentIds(chat).has(row.id)) throw Error("Sent attachments are immutable.");
      const target=rowPath(chat,row);
      if (row.status !== "removed") {
        try { validateRow(chat,row); }
        catch (error) { if (/unsafe reparse|scope|metadata/i.test(String(error.message))) throw error; }
      }
      if (row.status!=="removed") {
        save(list=>{
          const current=list.find(item=>item.id===row.id);
          current.status="removed";
          delete current.preview;
        });
      }
      fsImpl.rmSync(target,{force:true});
      return { removed: true };
    }
    throw Error("Unknown attachment action.");
  };
  // Finish prior deletions if Windows had temporarily locked their bytes.
  for (const row of rows().filter(r=>r.status==="removed" && idPattern.test(r.id))) {
    try {fsImpl.rmSync(ensureContained(filePath(row.conversationId,row.id)),{force:true});} catch {}
  }
  attachments.resolveDrafts = resolveDrafts;
  attachments.resolveImages = resolveImages;
  return attachments;
}
module.exports = {
  createRoomAttachments,
  previewFor,
  cleanName,
  MAX_BYTES,
  MAX_TOTAL_BYTES,
  MAX_IMAGE_BYTES,
  MAX_IMAGE_TOTAL_BYTES,
  MAX_IMAGE_COUNT,
};
