// Mermaid diagrams in messages: ```mermaid blocks become a drawn diagram (an SVG image from the sandboxed
// renderer), with the code one click away.
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};
// Text and diagrams in their original order: [{text}|{diagram}].
export function mermaidParts(text) {
  const parts = [];
  let last = 0;
  const src = String(text || "");
  for (const m of src.matchAll(/```mermaid[^\n]*\n([\s\S]*?)```/g)) {
    const before = src.slice(last, m.index).trim();
    if (before) parts.push({ text: before });
    parts.push({ diagram: m[1].trim() });
    last = m.index + m[0].length;
  }
  const rest = src.slice(last).trim();
  if (rest) parts.push({ text: rest });
  return parts;
}
export function splitMermaid(text) {
  const diagrams = [];
  const rest = String(text || "").replace(/```mermaid[^\n]*\n([\s\S]*?)```/g, (_, code) => { diagrams.push(code.trim()); return ""; });
  return { text: rest.replace(/\n{3,}/g, "\n\n").trim(), diagrams };
}
export function appendDiagram(host, app, code, liveUrls) {
  const card = el("figure", "mermaid-card");
  const frame = el("div", "mermaid-frame", "Drawing diagram…");
  const details = el("details", "mermaid-code");
  details.append(el("summary", "", "Diagram code"), el("pre", "", code));
  const actions = el("div", "mermaid-actions");
  const copy = el("button", "btn ghost small", "Copy code");
  copy.type = "button";
  copy.onclick = async () => { try { await navigator.clipboard.writeText(code); copy.textContent = "Copied"; } catch { app.notify?.("Copy failed."); } };
  actions.append(copy);
  card.append(frame, details, actions);
  host.append(card);
  if (typeof app.diagrams !== "function") { frame.textContent = "Diagrams aren't available in this build."; details.open = true; return card; }
  app.diagrams("render", { code }).then(({ svg }) => {
    if (!card.isConnected && !host.isConnected) return;
    const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
    liveUrls?.add(url);
    const img = el("img", "mermaid-image");
    img.alt = "Diagram: " + (code.split("\n")[0] || "Mermaid");
    img.src = url;
    frame.replaceChildren(img);
    const save = el("button", "btn ghost small", "Save SVG");
    save.type = "button";
    save.onclick = () => { const a = el("a"); a.href = url; a.download = "diagram.svg"; a.click(); };
    actions.append(save);
  }).catch((e) => { frame.replaceChildren(el("p", "mermaid-error", e.message)); details.open = true; });
  return card;
}
