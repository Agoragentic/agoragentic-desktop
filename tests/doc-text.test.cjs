"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("node:zlib");
const { extractDocText, parseCMap } = require("../src/doc-text.cjs");

// Builds a PDF from numbered object bodies. Offsets are not needed by the extractor.
function pdf(objects) {
  let out = "%PDF-1.5\n";
  for (const [n, body] of objects) out += n + " 0 obj\n" + body + "\nendobj\n";
  return Buffer.from(out + "trailer\n<< /Root 1 0 R >>\n%%EOF\n", "latin1");
}
const stream = (dict, data, flate = false) => {
  const bytes = flate ? zlib.deflateSync(Buffer.from(data, "latin1")) : Buffer.from(data, "latin1");
  return dict.replace(">>", (flate ? " /Filter /FlateDecode" : "") + " /Length " + bytes.length + " >>") + "\nstream\n" + bytes.toString("latin1") + "\nendstream";
};

test("simple PDFs with literal strings and line moves", () => {
  const buf = pdf([
    [1, "<< /Type /Catalog /Pages 2 0 R >>"],
    [2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"],
    [3, "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>"],
    [4, stream("<< >>", "BT /F1 12 Tf 72 720 Td (Jordan Rivera) Tj 0 -16 Td (Founder, Agoragentic \\(2024\\)) Tj ET")],
    [5, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"],
  ]);
  assert.equal(extractDocText(buf, { name: "cv.pdf" }), "Jordan Rivera\nFounder, Agoragentic (2024)");
});

test("compressed PDFs with ToUnicode maps and fonts inside an object stream", () => {
  const cmap = "/CIDInit /ProcSet findresource begin\n1 begincodespacerange <0000> <FFFF> endcodespacerange\n" +
    "2 beginbfchar <0003> <0020> <0010> <0056> endbfchar\n" +
    "1 beginbfrange <0011> <0014> <0062> endbfrange\n" +
    "1 beginbfrange <0020> <0021> [<0041> <0049>] endbfrange\nendcmap";
  // Glyphs: 0010=V 0011..0014=b,c,d,e 0003=space 0020=A 0021=I
  const content = "BT /F7 11 Tf [<0010001100140003>-300<00200021>] TJ ET";
  const objstmBody = "6 0 << /Type /Font /Subtype /Type0 /BaseFont /Arial /ToUnicode 8 0 R >>";
  const header = "6 0 ";
  const buf = pdf([
    [1, "<< /Type /Catalog /Pages 2 0 R >>"],
    [3, "<< /Type /Page /Resources 9 0 R /Contents [4 0 R] >>"],
    [9, "<< /Font << /F7 6 0 R >> >>"],
    [4, stream("<< >>", content, true)],
    [7, stream("<< /Type /ObjStm /N 1 /First " + header.length + " >>", objstmBody, true)],
    [8, stream("<< >>", cmap, true)],
  ]);
  // 0010=V, 0011..0014 map to b..e, 0003=space; the -300 kern adds a space; 0020/0021 map to A and I.
  assert.equal(extractDocText(buf, { mime: "application/pdf" }), "Vbe AI");
});

test("CMap ranges and single characters decode", () => {
  const { map, bytes } = parseCMap("beginbfchar <01> <0041> endbfchar beginbfrange <02> <04> <0061> endbfrange");
  assert.equal(bytes, 1);
  assert.deepEqual([1, 2, 3, 4].map((c) => map.get(c)).join(""), "Aabc");
});

function zip(files) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, text] of files) {
    const data = zlib.deflateRawSync(Buffer.from(text));
    const n = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(data.length, 18); local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10); central.writeUInt32LE(data.length, 20); central.writeUInt16LE(n.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, n, data); centrals.push(central, n);
    offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

test("DOCX paragraphs, tabs and entities", () => {
  const buf = zip([["[Content_Types].xml", "<Types/>"], ["word/document.xml", '<w:document><w:body><w:p><w:r><w:t>Experience</w:t></w:r></w:p><w:p><w:r><w:t>2015</w:t></w:r><w:r><w:tab/><w:t>Vbout &amp; partners</w:t></w:r></w:p></w:body></w:document>']]);
  assert.equal(extractDocText(buf, { name: "Resume.docx" }), "Experience\n2015 Vbout & partners");
});

test("unknown, empty and oversized inputs return nothing", () => {
  assert.equal(extractDocText(Buffer.from("x"), { name: "photo.jpg" }), "");
  assert.equal(extractDocText(Buffer.alloc(0), { name: "a.pdf" }), "");
  assert.equal(extractDocText(Buffer.from("garbage"), { name: "a.pdf" }), "");
  assert.equal(extractDocText(Buffer.from("Plain notes"), { name: "notes.txt" }), "Plain notes");
});
