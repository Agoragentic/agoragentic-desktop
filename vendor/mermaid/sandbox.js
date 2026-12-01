// Runs only inside Agoragentic Desktop's hidden diagram window: no Node, no network, no navigation.
mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "dark", fontFamily: "Inter, Segoe UI, sans-serif", htmlLabels: false, flowchart: { htmlLabels: false } });
let count = 0;
window.renderMermaid = async (code) => {
  const id = "diagram" + (++count);
  try { return { svg: (await mermaid.render(id, code)).svg }; }
  catch (e) { document.getElementById("d" + id)?.remove(); return { error: String(e && e.message || e).split("\n").slice(0, 4).join(" ").slice(0, 300) }; }
};
