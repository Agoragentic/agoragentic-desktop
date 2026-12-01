// Draws an Office preview (Word, Excel or PowerPoint) from the structured data the main process reads.
// Everything is built as plain elements with text; no file content is ever inserted as HTML.
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};
function table(rows, headerRow = true) {
  const wrap = el("div", "attachment-table-wrap"), t = el("table", "attachment-table office-table");
  const [head, ...rest] = headerRow ? rows : [null, ...rows];
  if (head) { const thead = el("thead"), tr = el("tr"); for (const c of head) tr.append(el("th", "", c)); thead.append(tr); t.append(thead); }
  const tbody = el("tbody");
  for (const r of rest) { const tr = el("tr"); for (const c of r) tr.append(el("td", "", c)); tbody.append(tr); }
  t.append(tbody); wrap.append(t);
  return wrap;
}
export function renderOffice(host, preview) {
  const doc = el("div", "office-preview office-" + preview.format);
  if (preview.format === "docx") {
    let list = null;
    for (const b of preview.blocks) {
      if (b.type !== "item") list = null;
      if (b.type === "heading") doc.append(el("h" + Math.min(6, b.level + 2), "office-heading", b.text));
      else if (b.type === "table") doc.append(table(b.rows, false));
      else {
        const p = el(b.type === "item" ? "li" : "p");
        for (const r of b.runs) { const span = el(r.bold ? "strong" : r.italic ? "em" : "span", "", r.text); p.append(span); }
        if (b.type === "item") { if (!list) { list = el("ul", "office-list"); doc.append(list); } list.append(p); }
        else doc.append(p);
      }
    }
    if (!preview.blocks.length) doc.append(el("p", "muted", "This document has no text."));
    if (preview.truncated) doc.append(el("small", "muted", "Preview shows the start of the document."));
  } else if (preview.format === "xlsx") {
    const tabs = el("div", "office-sheet-tabs");
    tabs.setAttribute("role", "tablist");
    const panel = el("div", "office-sheet");
    const show = (i) => {
      [...tabs.children].forEach((b, j) => b.setAttribute("aria-selected", String(i === j)));
      const s = preview.sheets[i];
      panel.replaceChildren(s.rows.length ? table(s.rows) : el("p", "muted", "This sheet is empty."));
      if (s.truncated) panel.append(el("small", "muted", "Preview shows the first 300 rows and 40 columns."));
    };
    preview.sheets.forEach((s, i) => { const b = el("button", "office-sheet-tab", s.name); b.type = "button"; b.setAttribute("role", "tab"); b.onclick = () => show(i); tabs.append(b); });
    if (preview.sheets.length > 1) doc.append(tabs);
    doc.append(panel);
    if (preview.sheets.length) show(0); else panel.append(el("p", "muted", "This workbook has no sheets."));
  } else {
    for (const s of preview.slides) {
      const card = el("section", "office-slide");
      card.setAttribute("aria-label", "Slide " + s.number);
      card.append(el("small", "office-slide-number", "Slide " + s.number));
      if (s.title) card.append(el("h4", "", s.title));
      if (s.body.length) { const ul = el("ul"); for (const t of s.body) ul.append(el("li", "", t)); card.append(ul); }
      doc.append(card);
    }
    if (!preview.slides.length) doc.append(el("p", "muted", "This presentation has no slides."));
  }
  host.append(doc);
}
