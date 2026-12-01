"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("node:zlib");
const { officePreview } = require("../src/office-preview.cjs");

// A minimal zip writer (deflate), enough to build test Office files.
function zip(files) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text), data = zlib.deflateRawSync(raw), nameBuf = Buffer.from(name);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(raw.length, 24); central.writeUInt16LE(nameBuf.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, data); centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

test("Word: headings, bold runs, list items and tables", () => {
  const doc = `<w:document><w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Release plan</w:t></w:r></w:p>
    <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Ship</w:t></w:r><w:r><w:t xml:space="preserve"> on Thursday &amp; tell QA</w:t></w:r></w:p>
    <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/></w:numPr></w:pPr><w:r><w:t>Sign installer</w:t></w:r></w:p>
    <w:tbl><w:tr><w:tc><w:p><w:r><w:t>Owner</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Task</w:t></w:r></w:p></w:tc></w:tr>
      <w:tr><w:tc><w:p><w:r><w:t>Sam</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Notes</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
    <w:p/></w:body></w:document>`;
  const p = officePreview(zip({ "word/document.xml": doc }), "plan.docx");
  assert.equal(p.kind, "office");
  assert.deepEqual(p.blocks, [
    { type: "heading", level: 1, text: "Release plan" },
    { type: "paragraph", runs: [{ text: "Ship", bold: true, italic: false }, { text: " on Thursday & tell QA", bold: false, italic: false }] },
    { type: "item", runs: [{ text: "Sign installer", bold: false, italic: false }] },
    { type: "table", rows: [["Owner", "Task"], ["Sam", "Notes"]] },
  ]);
});

test("Excel: sheets in order with shared strings, numbers, booleans and gaps", () => {
  const p = officePreview(zip({
    "xl/workbook.xml": '<workbook><sheets><sheet name="Budget" sheetId="1" r:id="rId1"/><sheet name="Empty" sheetId="2" r:id="rId2"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>',
    "xl/sharedStrings.xml": "<sst><si><t>Item</t></si><si><t>Cost</t></si><si><r><t>Lap</t></r><r><t>top</t></r></si></sst>",
    "xl/worksheets/sheet1.xml": '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="3"><c r="A3" t="s"><v>2</v></c><c r="C3"><v>1200.5</v></c><c r="D3" t="b"><v>1</v></c></row></sheetData></worksheet>',
    "xl/worksheets/sheet2.xml": "<worksheet><sheetData/></worksheet>",
  }), "budget.xlsx");
  assert.deepEqual(p.sheets.map((s) => s.name), ["Budget", "Empty"]);
  assert.deepEqual(p.sheets[0].rows, [["Item", "Cost", "", ""], ["", "", "", ""], ["Laptop", "", "1200.5", "TRUE"]]);
  assert.deepEqual(p.sheets[1].rows, []);
});

test("PowerPoint: slides follow the presentation order with titles and text", () => {
  const slide = (title, ...lines) => `<p:sld><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>${title}</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:txBody>${lines.map((l) => `<a:p><a:r><a:t>${l}</a:t></a:r></a:p>`).join("")}</p:txBody></p:sp></p:sld>`;
  const p = officePreview(zip({
    "ppt/presentation.xml": '<p:presentation><p:sldIdLst><p:sldId id="257" r:id="rId3"/><p:sldId id="256" r:id="rId2"/></p:sldIdLst></p:presentation>',
    "ppt/_rels/presentation.xml.rels": '<Relationships><Relationship Id="rId2" Target="slides/slide1.xml"/><Relationship Id="rId3" Target="slides/slide2.xml"/></Relationships>',
    "ppt/slides/slide1.xml": slide("Second", "b"),
    "ppt/slides/slide2.xml": slide("Intro", "Why now", "What ships"),
  }), "deck.pptx");
  assert.deepEqual(p.slides, [{ number: 1, title: "Intro", body: ["Why now", "What ships"] }, { number: 2, title: "Second", body: ["b"] }]);
});

test("refuses legacy formats, junk and oversized entries", () => {
  assert.throws(() => officePreview(Buffer.from("x"), "old.doc"), /\.docx, \.xlsx and \.pptx/);
  assert.throws(() => officePreview(Buffer.from("not a zip at all"), "a.docx"), /valid Office/);
  const bomb = zip({ "word/document.xml": "<w:p>" + "A".repeat(30 * 1024 * 1024) + "</w:p>" });
  assert.throws(() => officePreview(bomb, "a.docx"), /too large/);
});
