import { readA2uiTable } from "./a2ui-table.js";
import { readScenario, appendScenario } from "./scenario-calculator.js";
import { readA2uiChecklist } from "./a2ui-checklist.js";

function node(tag, className, text) {
  const item = document.createElement(tag);
  if (className) item.className = className;
  if (text !== undefined) item.textContent = text;
  return item;
}

function readTable(props) {
  // Normalize our compact and Markdown forms through the same catalog used by A2UI senders.
  return readA2uiTable([
    {createSurface: {surfaceId: "answer", catalogId: "copilotkit://open-generative-ui-tables"}},
    {updateComponents: {surfaceId: "answer", components: [{title:"Answer table", source:"Assistant response", ...props, id:"root", component:"Table"}]}}
  ]);
}

function readBars(spec) {
  if (!spec || !Array.isArray(spec.items) || !spec.items.length || spec.items.length > 24) return null;
  const { title = "Comparison", source = "Assistant response", items } = spec;
  if (typeof title !== "string" || title.length > 300 || typeof source !== "string" || source.length > 1000) return null;
  if (!items.every(item => typeof item?.label === "string" && item.label.trim() && item.label.length <= 160 && Number.isFinite(item.value))) return null;
  return { title, source, items };
}

function appendSource(section, source) {
  section.append(node("small", "intelligent-answer-source", "Source · " + source));
}

export function appendOrderedTable(host, operations) {
  const table = readA2uiTable(operations);
  if (!table) throw Error("Invalid room plan table.");
  renderTable(host, table, true);
}

function renderTable(host, table, fixedOrder = false) {
  const section = node("section", "intelligent-answer intelligent-table");
  section.setAttribute("aria-label", table.title);
  const heading = node("div", "intelligent-answer-heading");
  const filter = node("input");
  filter.type = "search";
  filter.placeholder = "Filter rows";
  filter.setAttribute("aria-label", "Filter " + table.title);
  heading.append(node("strong", "", table.title), filter);

  const region = node("div", "intelligent-answer-table-scroll");
  region.tabIndex = 0;
  region.setAttribute("role", "region");
  region.setAttribute("aria-label", table.title + " table");
  const grid = node("table");
  const caption = node("caption", "sr-only", table.title);
  const head = grid.createTHead();
  const headerRow = head.insertRow();
  const body = grid.createTBody();
  let sortIndex = -1, direction = 1;
  const empty = node("small", "intelligent-answer-empty");
  empty.setAttribute("role", "status");

  function drawRows() {
    const query = filter.value.trim().toLocaleLowerCase();
    const rows = table.rows.filter(row => !query || row.some(cell => cell.toLocaleLowerCase().includes(query)));
    if (sortIndex >= 0) rows.sort((a,b) => direction * a[sortIndex].localeCompare(b[sortIndex], undefined, {numeric:true}));
    body.replaceChildren();
    for (const row of rows) {
      const tr = body.insertRow();
      for (const cell of row) tr.insertCell().textContent = cell;
    }
    empty.textContent = rows.length ? "" : (query ? "No matching rows." : "No rows to display.");
    empty.hidden = Boolean(rows.length);
  }
  table.columns.forEach((name, index) => {
    const th = node("th");
    th.scope = "col";
    if (fixedOrder) {
      th.textContent = name;
      headerRow.append(th);
      return;
    }
    const button = node("button", "btn intelligent-answer-control intelligent-answer-sort", name);
    button.type = "button";
    button.setAttribute("aria-label", "Sort by " + name);
    button.addEventListener("click", () => {
      direction = index === sortIndex ? -direction : 1;
      sortIndex = index;
      for (const cell of headerRow.cells) cell.removeAttribute("aria-sort");
      th.setAttribute("aria-sort", direction === 1 ? "ascending" : "descending");
      drawRows();
    });
    th.append(button);
    headerRow.append(th);
  });
  filter.addEventListener("input", drawRows);
  grid.prepend(caption);
  drawRows();
  region.append(grid, empty);
  if (!fixedOrder) section.append(heading);
  section.append(region);
  if (!fixedOrder) appendSource(section, table.source);
  host.append(section);
  return section;
}

function renderBars(host, chart) {
  const section = node("section", "intelligent-answer intelligent-bars");
  section.setAttribute("aria-label", chart.title);
  const heading = node("div", "intelligent-answer-heading");
  heading.append(node("strong", "", chart.title));
  const list = node("ol", "intelligent-bar-list");
  const max = Math.max(...chart.items.map(item => Math.abs(item.value))) || 1;
  const min = chart.items.some(item => item.value < 0) ? -max : 0;
  for (const {label, value} of chart.items) {
    const row = node("li"), meter = node("meter", "intelligent-bar-track");
    meter.min = min; meter.max = max; meter.value = value;
    meter.setAttribute("aria-label", label + ": " + value);
    row.append(node("span","",label), meter, node("b","",String(value)));
    list.append(row);
  }
  section.append(heading, list);
  appendSource(section, chart.source);
  host.append(section);
}

function readChecklist(spec) {
  if (!spec || typeof spec !== "object" || typeof spec.title !== "string" || typeof spec.source !== "string" || !Array.isArray(spec.items)) return null;
  return readA2uiChecklist([
    { createSurface: { surfaceId: "answer", catalogId: "agoragentic://open-generative-ui-checklists" } },
    { updateComponents: { surfaceId: "answer", components: [{ id: "root", component: "Checklist", title: spec.title, source: spec.source, items: spec.items }] } },
  ]);
}

function renderChecklist(host, checklist, viewKey = "", initial = []) {
  const section = node("section", "intelligent-answer intelligent-checklist");
  section.setAttribute("aria-label", checklist.title);
  const heading = node("div", "intelligent-answer-heading");
  const count = node("span", "intelligent-checklist-count");
  count.setAttribute("role", "status");
  heading.append(node("strong", "", checklist.title), count);
  const list = node("ul", "intelligent-checklist-list");
  const key = viewKey && "agoragentic.checklist." + viewKey;
  let saved = null;
  if (key) {
    try {
      const value = JSON.parse(localStorage.getItem(key));
      if (Array.isArray(value) && value.length === checklist.items.length && value.every(v => typeof v === "boolean")) saved = value;
    } catch { /* Storage can be unavailable for an isolated window. */ }
  }
  const inputs = checklist.items.map((item, index) => {
    const input = node("input");
    input.type = "checkbox";
    input.checked = (saved || initial)[index] === true;
    const label = node("label", "intelligent-checklist-item");
    label.append(input, node("span", "", item));
    const row = node("li");
    row.append(label);
    list.append(row);
    return input;
  });
  function update() { count.textContent = inputs.filter(input => input.checked).length + " / " + inputs.length; }
  list.addEventListener("change", () => {
    update();
    if (key) {
      try { localStorage.setItem(key, JSON.stringify(inputs.map(input => input.checked))); }
      catch { /* The controls still work for this session. */ }
    }
  });
  update();
  section.append(heading, list);
  appendSource(section, checklist.source);
  host.append(section);
  return section;
}

function appendGeneratedSurface(host, value, viewKey) {
  if (value?.schema !== "agoragentic.generated-surface.v1" || value.origin !== "model") return false;
  if (value.kind === "checklist") {
    const checklist = readChecklist(value);
    if (!checklist) return false;
    renderChecklist(host, checklist, viewKey).dataset.generatedSurface = "checklist";
    return true;
  }
  if (value.kind === "calculator") {
    const calculator = appendScenario(host, value);
    if (!calculator) return false;
    calculator.section.dataset.generatedSurface = "calculator";
    return true;
  }
  if (value.kind === "table") {
    const table = readTable(value);
    if (!table) return false;
    renderTable(host, table);
    host.lastElementChild.dataset.generatedSurface = "table";
    return true;
  }
  return false;
}

function renderMarkdownChecklist(host, items) {
  renderChecklist(host, { title: "Action checklist", source: "Assistant response", items: items.map(item => item.text) }, "", items.map(item => item.checked));
}

function numberedRun(lines, start) {
  const items = [];
  let i = start;
  let valid = true;
  while (i < lines.length) {
    const row = /^\s*\d+[.)]\s+(.+?)\s*$/.exec(lines[i]);
    if (!row) break;
    const parts = [row[1]];
    i++;
    while (i < lines.length && !/^\s*\d+[.)]\s+/.test(lines[i])) {
      if (!lines[i].trim()) { i++; continue; }
      if (!/^\s+\S/.test(lines[i])) break;
      parts.push(lines[i++].trim());
    }
    const text = parts.join(" ").replace(/\*\*/g, "").replace(/\s+/g, " ").trim();
    if (text.length > 1200 || !text) valid = false;
    items.push({ checked: false, text });
  }
  return { items, end: i, valid: valid && items.length > 0 && items.length <= 40 };
}

export function readNumberedChecklist(lines, start = 0) {
  const {items, end, valid} = numberedRun(lines, start);
  return valid ? {items, end} : null;
}

const catalog = new Map([
  ["a2ui", [readA2uiTable, renderTable]],
  ["table", [readTable, renderTable]],
  ["bar", [readBars, renderBars]],
  ["calculator", [readScenario, appendScenario]],
  ["checklist", [readChecklist, renderChecklist]]
]);

// Markdown for the prose parts of a reply: headings, paragraphs, bullet and numbered lists, quotes, code blocks, and
// inline bold, italic, code and links. Built as DOM nodes (never innerHTML), so nothing in a reply can inject markup.
function appendInline(parent, text) {
  const re = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*|__[^_\n]+__)|(\*[^*\s][^*\n]*\*|_[^_\s][^_\n]*_)|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g;
  let last = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > last) parent.append(document.createTextNode(text.slice(last, m.index)));
    if (m[1]) parent.append(node("code", "md-inline-code", m[1].slice(1, -1)));
    else if (m[2]) parent.append(node("strong", "", m[2].slice(2, -2)));
    else if (m[3]) parent.append(node("em", "", m[3].slice(1, -1)));
    else { const a = node("span", "md-link", m[4]); a.title = m[5]; parent.append(a, node("span", "md-link-url", " (" + m[5] + ")")); }
    last = re.lastIndex;
  }
  if (last < text.length) parent.append(document.createTextNode(text.slice(last)));
  return parent;
}
function appendCode(host, lang, body) {
  const wrap = node("div", "md-code");
  const head = node("div", "md-code-head");
  head.append(node("span", "", lang || "code"));
  const copy = node("button", "md-code-copy", "Copy"); copy.type = "button";
  copy.onclick = async () => { try { await navigator.clipboard.writeText(body); copy.textContent = "Copied"; setTimeout(() => { copy.textContent = "Copy"; }, 1400); } catch { copy.textContent = "Couldn't copy"; } };
  head.append(copy);
  const pre = node("pre"); pre.append(node("code", "", body));
  wrap.append(head, pre);
  host.append(wrap);
}
export function appendMarkdown(host, chunk) {
  const lines = String(chunk).split("\n");
  let para = [];
  const flushPara = () => { const t = para.join(" ").trim(); para = []; if (t) host.append(appendInline(node("p", "intelligent-answer-copy"), t)); };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const h = /^\s{0,3}(#{1,4})\s+(.+?)\s*#*\s*$/.exec(line);
    if (h) { flushPara(); host.append(appendInline(node("h" + Math.min(6, h[1].length + 2), "md-heading"), h[2])); continue; }
    const fence = /^\s*```([^\s`]*)\s*$/.exec(line);
    if (fence) {
      flushPara();
      let end = i + 1; while (end < lines.length && !/^\s*```\s*$/.test(lines[end])) end++;
      appendCode(host, fence[1], lines.slice(i + 1, end).join("\n")); i = end; continue;
    }
    if (/^\s*([-*•]|\d+[.)])\s+/.test(line)) {
      flushPara();
      const ordered = /^\s*\d+[.)]\s+/.test(line);
      const list = node(ordered ? "ol" : "ul", "md-list");
      if (ordered) { const start = parseInt(line, 10); if (start > 1) list.start = start; }
      while (i < lines.length && (ordered ? /^\s*\d+[.)]\s+/ : /^\s*[-*•]\s+/).test(lines[i])) {
        list.append(appendInline(node("li"), lines[i].replace(/^\s*([-*•]|\d+[.)])\s+/, "")));
        i++;
      }
      i--; host.append(list); continue;
    }
    if (/^\s*>\s?/.test(line)) {
      flushPara();
      const q = node("blockquote", "md-quote"); const parts = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) parts.push(lines[i++].replace(/^\s*>\s?/, ""));
      i--; host.append(appendInline(q, parts.join(" "))); continue;
    }
    if (/^\s*(?:---+|\*\*\*+)\s*$/.test(line)) { flushPara(); host.append(node("hr", "md-rule")); continue; }
    if (!line.trim()) { flushPara(); continue; }
    para.push(line);
  }
  flushPara();
}

function markdownCells(line) {
  return line.trim().replace(/^\||\|$/g, "").split("|").map(cell => cell.trim());
}

export function appendIntelligentAnswer(host, value, {role = "assistant", generatedSurface = null, viewKey = ""} = {}) {
  const raw = String(value ?? "");
  if (role === "assistant" && generatedSurface) {
    const surfaceHost = node("div", "intelligent-generated-surface");
    if (appendGeneratedSurface(surfaceHost, generatedSurface, viewKey)) {
      if (viewKey) surfaceHost.dataset.viewKey = viewKey;
      const original = node("details", "intelligent-original");
      original.append(node("summary", "", "Original answer"), node("p", "intelligent-answer-copy", raw));
      host.append(surfaceHost, original);
      return;
    }
  }
  const plain = chunk => {
    if (chunk.trim()) host.append(node("p", "intelligent-answer-copy", chunk));
  };
  if (role === "user" || raw.length > 100000) { plain(raw); return; }
  const prose = chunk => { if (chunk.trim()) appendMarkdown(host, chunk); };
  const lines = raw.split(/\r?\n/);
  const numberedChecklist = /\b(?:checklist|action items|to-do list)\b/i.test(raw);
  let pending = [];
  function flush() { prose(pending.join("\n").trim()); pending = []; }
  for (let i = 0; i < lines.length; i++) {
    if (numberedChecklist && /^\s*\d+[.)]\s+/.test(lines[i])) {
      const run = numberedRun(lines, i);
      if (run.valid) { flush(); renderMarkdownChecklist(host, run.items); }
      else pending.push(...lines.slice(i, run.end));
      i = run.end - 1;
      continue;
    }
    const task = /^\s*[-*]\s+\[([ xX])\]\s+(.+?)\s*$/.exec(lines[i]);
    if (task) {
      const start = i, items = [];
      while (i < lines.length) {
        const current = /^\s*[-*]\s+\[([ xX])\]\s+(.+?)\s*$/.exec(lines[i]);
        if (!current) break;
        items.push({ checked: current[1].toLowerCase() === "x", text: current[2] });
        i++;
      }
      if (items.length <= 40 && items.every(item => item.text.length <= 320)) { flush(); renderMarkdownChecklist(host, items); }
      else pending.push(...lines.slice(start, i));
      i--;
      continue;
    }
    const fence = /^\s*```([^\s`]*)\s*$/.exec(lines[i]);
    if (fence) {
      let end = i + 1;
      while (end < lines.length && !/^\s*```\s*$/.test(lines[end])) end++;
      const block = lines.slice(i, end + 1);
      const entry = catalog.get(fence[1].toLowerCase().replace(/^(?:agora-|a2ui-)/, ""));
      let data;
      if (entry && end < lines.length) {
        try { data = entry[0](JSON.parse(block.slice(1,-1).join("\n"))); } catch { /* Preserve malformed answers verbatim. */ }
      }
      if (data) { flush(); entry[1](host, data); } else pending.push(...block);
      i = end;
      continue;
    }
    if (lines[i].includes("|") && lines[i+1]?.includes("|")) {
      const columns = markdownCells(lines[i]), separator = markdownCells(lines[i+1]);
      if (columns.length === separator.length && separator.every(cell => /^:?-{3,}:?$/.test(cell))) {
        let end = i + 2;
        while (end < lines.length && lines[end].includes("|") && !lines[end].includes("\\|")) end++;
        const rows = lines.slice(i+2,end).map(markdownCells);
        const table = !lines[i].includes("\\|") && !lines[end]?.includes("\\|") && readTable({title:"Assistant table",columns,rows});
        if (table) { flush(); renderTable(host,table); i = end-1; continue; }
      }
    }
    pending.push(lines[i]);
  }
  flush();
}
