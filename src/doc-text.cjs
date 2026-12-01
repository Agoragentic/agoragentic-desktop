"use strict";
// Plain text from document bytes, without third-party parsers. Used transiently by profile learning to read
// a CV or résumé attachment; nothing here writes to disk.
//   PDF  – Flate streams, object streams (PDF 1.5+), ToUnicode font maps, Tj/TJ/'/" text operators.
//   DOCX – the ZIP's word/document.xml, paragraphs and tabs kept.
//   Text – UTF-8 as is.
const zlib = require("node:zlib");

const MAX_INPUT = 8 * 1024 * 1024;

function inflate(buf) {
  for (const fn of [zlib.inflateSync, zlib.inflateRawSync, zlib.unzipSync]) {
    try { return fn(buf); } catch {}
  }
  return null;
}

// ---------- PDF ----------
function pdfObjects(src) {
  const objects = new Map();
  const re = /(\d+)\s+(\d+)\s+obj\b([\s\S]*?)endobj/g;
  let m;
  while ((m = re.exec(src))) {
    const body = m[3];
    const s = body.search(/\bstream\r?\n/);
    let dict = body, stream = null;
    if (s >= 0) {
      dict = body.slice(0, s);
      const start = s + body.slice(s).match(/^stream\r?\n/)[0].length;
      const end = body.lastIndexOf("endstream");
      let raw = body.slice(start, end < 0 ? undefined : end).replace(/\r?\n$/, "");
      stream = Buffer.from(raw, "latin1");
      if (/\/FlateDecode/.test(dict)) stream = inflate(stream);
    }
    objects.set(Number(m[1]), { dict, stream });
  }
  // Compressed object streams hold dictionaries such as fonts and pages.
  for (const [, obj] of [...objects]) {
    if (!/\/Type\s*\/ObjStm/.test(obj.dict) || !obj.stream) continue;
    const n = Number((obj.dict.match(/\/N\s+(\d+)/) || [])[1] || 0);
    const first = Number((obj.dict.match(/\/First\s+(\d+)/) || [])[1] || 0);
    const text = obj.stream.toString("latin1");
    const nums = text.slice(0, first).trim().split(/\s+/).map(Number);
    for (let i = 0; i < n && i * 2 + 1 < nums.length; i++) {
      const num = nums[i * 2], off = first + nums[i * 2 + 1];
      const next = i + 1 < n && i * 2 + 3 < nums.length ? first + nums[i * 2 + 3] : text.length;
      if (!objects.has(num)) objects.set(num, { dict: text.slice(off, next), stream: null });
    }
  }
  return objects;
}
const ref = (s) => { const m = String(s || "").match(/^\s*(\d+)\s+\d+\s+R/); return m ? Number(m[1]) : null; };
function dictValue(dict, key) {
  const i = dict.search(new RegExp("/" + key + "(?=[\\s/<\\[(])"));
  if (i < 0) return null;
  let rest = dict.slice(i + key.length + 1).trimStart();
  if (rest.startsWith("<<")) {
    let depth = 0, j = 0;
    for (; j < rest.length; j++) {
      if (rest.startsWith("<<", j)) { depth++; j++; }
      else if (rest.startsWith(">>", j)) { depth--; j++; if (!depth) break; }
    }
    return rest.slice(0, j + 1);
  }
  if (rest.startsWith("[")) return rest.slice(0, rest.indexOf("]") + 1);
  const r = rest.match(/^\d+\s+\d+\s+R/);
  if (r) return r[0];
  return (rest.match(/^\S+/) || [""])[0];
}
function resolveDict(objects, value) {
  const id = ref(value);
  return id !== null ? objects.get(id)?.dict || "" : value || "";
}
function parseCMap(text) {
  const map = new Map();
  let bytes = 1;
  const hex = (h) => h.replace(/\s+/g, "");
  const toStr = (h) => {
    h = hex(h);
    let out = "";
    for (let i = 0; i + 4 <= h.length; i += 4) out += String.fromCharCode(parseInt(h.slice(i, i + 4), 16));
    if (h.length % 4 === 2) out += String.fromCharCode(parseInt(h.slice(-2), 16));
    return out;
  };
  for (const block of text.match(/beginbfchar([\s\S]*?)endbfchar/g) || [])
    for (const [, src, dst] of block.matchAll(/<([0-9A-Fa-f\s]+)>\s*<([0-9A-Fa-f\s]*)>/g)) {
      bytes = Math.max(bytes, hex(src).length / 2);
      map.set(parseInt(hex(src), 16), toStr(dst));
    }
  for (const block of text.match(/beginbfrange([\s\S]*?)endbfrange/g) || [])
    for (const [, lo, hi, rest] of block.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(\[[^\]]*\]|<[0-9A-Fa-f]+>)/g)) {
      bytes = Math.max(bytes, lo.length / 2);
      const a = parseInt(lo, 16), b = Math.min(parseInt(hi, 16), a + 4096);
      if (rest.startsWith("[")) {
        const items = [...rest.matchAll(/<([0-9A-Fa-f]+)>/g)].map((x) => x[1]);
        for (let c = a; c <= b && c - a < items.length; c++) map.set(c, toStr(items[c - a]));
      } else {
        const start = parseInt(rest.slice(1, -1), 16);
        for (let c = a; c <= b; c++) map.set(c, String.fromCharCode(start + (c - a)));
      }
    }
  return { map, bytes };
}
function decodeLiteral(s) {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c !== "\\") { out += c; continue; }
    const n = s[++i];
    if (n === undefined) break;
    if (/[0-7]/.test(n)) {
      let oct = n;
      while (oct.length < 3 && /[0-7]/.test(s[i + 1])) oct += s[++i];
      out += String.fromCharCode(parseInt(oct, 8) & 255);
    } else out += { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", "\r": "", "\n": "" }[n] ?? n;
  }
  return out;
}
function decodeWith(font, raw) {
  if (!font?.map?.size) return raw.replace(/[^\x09\x0a\x0d\x20-\x7e\xa0-\xff]/g, "");
  let out = "";
  for (let i = 0; i + font.bytes <= raw.length; i += font.bytes) {
    let code = 0;
    for (let k = 0; k < font.bytes; k++) code = code * 256 + raw.charCodeAt(i + k);
    out += font.map.get(code) ?? "";
  }
  return out;
}
function contentText(content, fonts) {
  let out = "", font = null, lastY = null;
  const tokens = content.match(/\((?:\\.|[^\\()]|\((?:\\.|[^\\()])*\))*\)|<[0-9A-Fa-f\s]*>|\[|\]|\/[^\s/\[\]()<>]+|-?\d*\.?\d+|[A-Za-z'"*]+/g) || [];
  const stack = [];
  let inArray = null;
  const str = (t) => (t.startsWith("(") ? decodeLiteral(t.slice(1, -1)) : (() => { const h = t.slice(1, -1).replace(/\s+/g, ""); let s = ""; for (let i = 0; i < h.length; i += 2) s += String.fromCharCode(parseInt(h.slice(i, i + 2).padEnd(2, "0"), 16)); return s; })());
  for (const t of tokens) {
    if (t === "[") { inArray = []; continue; }
    if (t === "]") { stack.push(inArray || []); inArray = null; continue; }
    if (inArray) { inArray.push(t); continue; }
    if (/^[A-Za-z'"*]+$/.test(t)) {
      const op = t;
      if (op === "Tf") font = fonts.get(String(stack[stack.length - 2] || "").slice(1)) || null;
      else if (op === "Tj" || op === "'" || op === '"') {
        if (op !== "Tj") out += "\n";
        const s = stack[stack.length - 1];
        if (typeof s === "string" && /^[(<]/.test(s)) out += decodeWith(font, str(s));
      } else if (op === "TJ") {
        for (const part of stack[stack.length - 1] || []) {
          if (/^[(<]/.test(part)) out += decodeWith(font, str(part));
          else if (Number(part) < -180) out += " ";
        }
      } else if (op === "Td" || op === "TD") {
        const y = Number(stack[stack.length - 1]);
        if (y && Math.abs(y) > 1) out += "\n"; else out += " ";
      } else if (op === "Tm") {
        const y = Number(stack[stack.length - 1]);
        if (lastY !== null && Math.abs(y - lastY) > 1) out += "\n"; else out += " ";
        lastY = y;
      } else if (op === "T*") out += "\n";
      else if (op === "ET") out += " ";
      stack.length = 0;
      continue;
    }
    stack.push(t);
  }
  return out;
}
function pdfText(buf) {
  const objects = pdfObjects(buf.toString("latin1"));
  const parts = [];
  const pageIds = [...objects].filter(([, o]) => /\/Type\s*\/Page(?!s)\b/.test(o.dict)).map(([id]) => id).sort((a, b) => a - b);
  for (const id of pageIds) {
    const page = objects.get(id).dict;
    const resources = resolveDict(objects, dictValue(page, "Resources"));
    const fontDict = resolveDict(objects, dictValue(resources, "Font"));
    const fonts = new Map();
    for (const [, name, num] of fontDict.matchAll(/\/([^\s/<>\[\]]+)\s+(\d+)\s+\d+\s+R/g)) {
      const fd = objects.get(Number(num))?.dict || "";
      const tu = ref(dictValue(fd, "ToUnicode"));
      const cmap = tu !== null && objects.get(tu)?.stream ? parseCMap(objects.get(tu).stream.toString("latin1")) : null;
      fonts.set(name, cmap);
    }
    const contents = dictValue(page, "Contents") || "";
    const ids = contents.startsWith("[") ? [...contents.matchAll(/(\d+)\s+\d+\s+R/g)].map((x) => Number(x[1])) : [ref(contents)].filter((x) => x !== null);
    for (const cid of ids) {
      const s = objects.get(cid)?.stream;
      if (s) parts.push(contentText(s.toString("latin1"), fonts));
    }
    parts.push("\n");
  }
  return parts.join("");
}

// ---------- DOCX ----------
function zipEntry(buf, name) {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) return null;
  let p = buf.readUInt32LE(eocd + 16);
  const count = buf.readUInt16LE(eocd + 10);
  for (let i = 0; i < count && p + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extra = buf.readUInt16LE(p + 30), comment = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const entry = buf.slice(p + 46, p + 46 + nameLen).toString("utf8");
    if (entry === name) {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.slice(start, start + size);
      return method === 0 ? data : method === 8 ? zlib.inflateRawSync(data) : null;
    }
    p += 46 + nameLen + extra + comment;
  }
  return null;
}
function docxText(buf) {
  const xml = zipEntry(buf, "word/document.xml");
  if (!xml) return "";
  return xml.toString("utf8")
    .replace(/<w:tab\/>/g, "\t").replace(/<w:br\/>|<\/w:p>/g, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}

function extractDocText(buf, { name = "", mime = "" } = {}) {
  if (!Buffer.isBuffer(buf) || !buf.length || buf.length > MAX_INPUT) return "";
  const lower = name.toLowerCase();
  let text = "";
  try {
    if (mime === "application/pdf" || lower.endsWith(".pdf") || buf.slice(0, 5).toString() === "%PDF-") text = pdfText(buf);
    else if (lower.endsWith(".docx") || mime.includes("wordprocessingml")) text = docxText(buf);
    else if (/^text\//.test(mime) || /\.(txt|md|rtf)$/.test(lower)) text = buf.toString("utf8");
  } catch {
    return "";
  }
  return text.replace(/[ \t\f\v]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

module.exports = { extractDocText, pdfText, docxText, parseCMap };
