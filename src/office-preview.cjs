"use strict";
// Office previews without third-party code: Word (.docx), Excel (.xlsx) and PowerPoint (.pptx) files become plain
// structured data (headings, paragraphs, lists, tables, sheets, slides) that the page draws as ordinary elements.
// Nothing from the file is ever run or inserted as HTML. Legacy .doc/.xls/.ppt aren't supported.
const zlib = require("node:zlib");

const MAX_FILE = 50 * 1024 * 1024, MAX_ENTRY = 24 * 1024 * 1024;
const LIMITS = { blocks: 1500, rows: 300, cols: 40, sheets: 12, slides: 120, cell: 400 };

function zipEntries(buf) {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw Error("This file isn't a valid Office document.");
  const map = new Map();
  let p = buf.readUInt32LE(eocd + 16);
  const count = buf.readUInt16LE(eocd + 10);
  for (let i = 0; i < count && p + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20), full = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28), extra = buf.readUInt16LE(p + 30), comment = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    map.set(buf.slice(p + 46, p + 46 + nameLen).toString("utf8"), { method, size, full, local });
    p += 46 + nameLen + extra + comment;
  }
  return {
    names: () => [...map.keys()],
    text(name) {
      const e = map.get(name);
      if (!e) return null;
      if (e.full > MAX_ENTRY) throw Error("This document is too large to preview.");
      const start = e.local + 30 + buf.readUInt16LE(e.local + 26) + buf.readUInt16LE(e.local + 28);
      const data = buf.slice(start, start + e.size);
      const out = e.method === 0 ? data : e.method === 8 ? zlib.inflateRawSync(data, { maxOutputLength: MAX_ENTRY }) : null;
      return out ? out.toString("utf8") : null;
    },
  };
}
const decode = (s) => String(s).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&amp;/g, "&");
const attr = (tag, name) => { const m = new RegExp("\\b" + name + '="([^"]*)"').exec(tag); return m ? decode(m[1]) : ""; };
const clip = (s, n) => (s.length > n ? s.slice(0, n) + "…" : s);
function relsMap(z, path) {
  const xml = z.text(path) || "";
  const out = {};
  for (const m of xml.matchAll(/<Relationship\b[^>]*>/g)) out[attr(m[0], "Id")] = attr(m[0], "Target");
  return out;
}

// Word: paragraphs keep heading level, list bullets and bold/italic runs; tables keep rows and cells.
function docxRuns(p) {
  const runs = [];
  for (const r of p.matchAll(/<w:r\b[\s\S]*?<\/w:r>/g)) {
    const props = /<w:rPr>([\s\S]*?)<\/w:rPr>/.exec(r[0])?.[1] || "";
    let text = "";
    for (const t of r[0].matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br\/>/g)) text += t[1] !== undefined ? decode(t[1]) : t[0] === "<w:tab/>" ? "\t" : "\n";
    if (!text) continue;
    const bold = /<w:b(?:\s+w:val="(?:1|true)")?\/>/.test(props), italic = /<w:i(?:\s+w:val="(?:1|true)")?\/>/.test(props);
    const last = runs[runs.length - 1];
    if (last && last.bold === bold && last.italic === italic) last.text += text;
    else runs.push({ text, bold, italic });
  }
  return runs;
}
function docx(z) {
  const xml = z.text("word/document.xml");
  if (!xml) throw Error("This Word file has no document body.");
  const body = /<w:body>([\s\S]*)<\/w:body>/.exec(xml)?.[1] || xml;
  const blocks = [];
  for (const m of body.matchAll(/<w:tbl>[\s\S]*?<\/w:tbl>|<w:p\b[\s\S]*?<\/w:p>|<w:p\b[^>]*\/>/g)) {
    if (blocks.length >= LIMITS.blocks) break;
    const part = m[0];
    if (part.startsWith("<w:tbl>")) {
      const rows = [];
      for (const tr of part.matchAll(/<w:tr\b[\s\S]*?<\/w:tr>/g)) {
        if (rows.length >= LIMITS.rows) break;
        rows.push([...tr[0].matchAll(/<w:tc\b[\s\S]*?<\/w:tc>/g)].slice(0, LIMITS.cols).map((tc) => clip([...tc[0].matchAll(/<w:p\b[\s\S]*?<\/w:p>/g)].map((p) => docxRuns(p[0]).map((r) => r.text).join("")).join("\n").trim(), LIMITS.cell)));
      }
      if (rows.length) blocks.push({ type: "table", rows });
      continue;
    }
    const runs = docxRuns(part);
    if (!runs.length) continue;
    const style = attr(/<w:pStyle\b[^>]*>/.exec(part)?.[0] || "", "w:val");
    const level = /^(?:Heading|heading)(\d)$/.exec(style)?.[1] || (style === "Title" ? "1" : "");
    if (level) blocks.push({ type: "heading", level: Math.min(4, +level), text: runs.map((r) => r.text).join("") });
    else blocks.push({ type: /<w:numPr>/.test(part) || /List/.test(style) ? "item" : "paragraph", runs });
  }
  return { format: "docx", blocks, truncated: blocks.length >= LIMITS.blocks };
}

// Excel: each sheet as a grid of displayed values (shared strings, inline strings, numbers, booleans).
const colIndex = (ref) => { let n = 0; for (const ch of /^[A-Z]+/.exec(ref)?.[0] || "A") n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };
function xlsx(z) {
  const book = z.text("xl/workbook.xml");
  if (!book) throw Error("This Excel file has no workbook.");
  const rels = relsMap(z, "xl/_rels/workbook.xml.rels");
  const shared = [];
  for (const si of (z.text("xl/sharedStrings.xml") || "").matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push([...si[1].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((t) => decode(t[1])).join(""));
  const sheets = [];
  for (const s of book.matchAll(/<sheet\b[^>]*>/g)) {
    if (sheets.length >= LIMITS.sheets) break;
    const target = rels[attr(s[0], "r:id")] || "";
    const path = target.startsWith("/") ? target.slice(1) : "xl/" + target.replace(/^\.\//, "");
    const xml = z.text(path);
    if (!xml) continue;
    const rows = [];
    let cols = 0, truncated = false;
    for (const r of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>|<row\b[^>]*\/>/g)) {
      const rowNum = +attr(r[0].slice(0, r[0].indexOf(">") + 1), "r") || rows.length + 1;
      if (rowNum > LIMITS.rows) { truncated = true; break; }
      const cells = [];
      for (const c of (r[1] || "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const col = colIndex(attr(c[1], "r"));
        if (col >= LIMITS.cols) { truncated = true; continue; }
        const type = attr(c[1], "t"), v = /<v>([\s\S]*?)<\/v>/.exec(c[2] || "")?.[1];
        let value = type === "s" ? shared[+v] ?? "" : type === "inlineStr" ? [...(c[2] || "").matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((t) => decode(t[1])).join("") : type === "b" ? (v === "1" ? "TRUE" : "FALSE") : v !== undefined ? decode(v) : "";
        cells[col] = clip(String(value), LIMITS.cell);
        cols = Math.max(cols, col + 1);
      }
      while (rows.length < rowNum - 1) rows.push([]);
      rows.push(cells);
    }
    sheets.push({ name: attr(s[0], "name") || "Sheet " + (sheets.length + 1), rows: rows.map((r) => Array.from({ length: cols }, (_, i) => r[i] ?? "")), truncated });
  }
  return { format: "xlsx", sheets };
}

// PowerPoint: slides in order, each with its title and the text of its other boxes, paragraph by paragraph.
function pptx(z) {
  const pres = z.text("ppt/presentation.xml");
  if (!pres) throw Error("This PowerPoint file has no slides.");
  const rels = relsMap(z, "ppt/_rels/presentation.xml.rels");
  const slides = [];
  for (const s of pres.matchAll(/<p:sldId\b[^>]*>/g)) {
    if (slides.length >= LIMITS.slides) break;
    const xml = z.text("ppt/" + (rels[attr(s[0], "r:id")] || "").replace(/^\.\//, ""));
    if (!xml) continue;
    let title = "";
    const body = [];
    for (const sp of xml.matchAll(/<p:sp\b[\s\S]*?<\/p:sp>/g)) {
      const isTitle = /<p:ph\b[^>]*type="(?:title|ctrTitle)"/.test(sp[0]);
      const paras = [...sp[0].matchAll(/<a:p\b[\s\S]*?<\/a:p>/g)].map((p) => [...p[0].matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((t) => decode(t[1])).join("")).filter((t) => t.trim());
      if (isTitle && !title) title = paras.join(" ");
      else body.push(...paras);
    }
    slides.push({ number: slides.length + 1, title: clip(title, 300), body: body.slice(0, 40).map((t) => clip(t, 600)) });
  }
  return { format: "pptx", slides };
}

function officePreview(buf, name = "") {
  if (!Buffer.isBuffer(buf) || !buf.length) throw Error("The file is empty.");
  if (buf.length > MAX_FILE) throw Error("This document is too large to preview.");
  const ext = /\.(docx|xlsx|pptx)$/i.exec(name)?.[1]?.toLowerCase();
  if (!ext) throw Error("Previews cover .docx, .xlsx and .pptx files.");
  const z = zipEntries(buf);
  return { kind: "office", ...(ext === "docx" ? docx(z) : ext === "xlsx" ? xlsx(z) : pptx(z)) };
}
const isOffice = (name) => /\.(docx|xlsx|pptx)$/i.test(String(name || ""));
module.exports = { officePreview, isOffice };
