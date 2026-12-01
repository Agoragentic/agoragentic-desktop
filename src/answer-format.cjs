"use strict";

// These formats are rendered in the local conversation. A draft intended for a provider stays ordinary text.
function answerFormatGuidance(request) {
  const query = String(request || "");
  if (/\b(?:draft|email|send|post|reply to)\b/i.test(query)) return "";
  if (/\b(?:calculator|what.if|estimate|estimator)\b/i.test(query)) {
    return '\nFor an interactive estimate using quantity × unit amount + fixed amount, use a fenced agora-calculator JSON block with title, quantity, unitAmount, fixedAmount, units, source and optional descriptive quantityLabel, unitAmountLabel, fixedAmountLabel, totalLabel. Use finite nonnegative numeric inputs. Label illustrative assumptions or ask for missing rates. For a different formula, use ordinary text.';
  }
  if (/\b(?:bar chart|bar graph|plot|chart|graph)\b/i.test(query)) {
    return '\nFor a bar comparison with known numerical data, use a fenced agora-bar JSON block with title, source, and items of the form {"label":"…","value":1}. Give the units and where the numbers came from. When values are missing, explain that in text.';
  }
  if (/\b(?:compare|comparison|table|rank|side.by.side|versus)\b/i.test(query)) {
    return '\nFor a useful comparison, a Markdown table renders as a sortable table in chat. For a named table with explicit provenance you may use a fenced a2ui JSON array with these two operations: [{"createSurface":{"surfaceId":"answer","catalogId":"copilotkit://open-generative-ui-tables"}},{"updateComponents":{"surfaceId":"answer","components":[{"id":"root","component":"Table","title":"…","columns":["…"],"rows":[["…"]],"source":"…"}]}}]. Use exact values, units and genuine sources. Keep surrounding explanations as regular text.';
  }
  if (/\b(?:checklist|check list|steps|action items|todo|to-do|plan)\b/i.test(query)) {
    return '\nFor a compact interactive checklist, use a fenced agora-checklist JSON object with title, source and items (an array of concise strings). Each item must be a planning or verification step. This is a read-only local view. Do not put send, post, write, delete or other side effects in checklist items. Keep the surrounding explanation as regular text.';
  }
  // Give the model a small optional catalog contract for open-ended work.
  // Ordinary prose remains the default. This lets a capable model choose a
  // useful surface from the task itself without making the renderer keyword-driven.
  return '\nWhen the answer would be clearer as a local interactive view, you may choose exactly one read-only surface. Use ordinary prose for explanations. For a short ordered plan use a fenced agora-checklist JSON object with title, source and items (1–40 concise strings). For a numeric comparison use agora-bar or a Markdown table. For arithmetic assumptions use agora-calculator. These surfaces only display model output. Never represent sending, posting, editing, deleting, spending or another external effect as a UI control. Keep all real actions in the existing approval workflow.';
}
function answerPreview(message) {
  const content=String(message?.content || "").trim();
  if(message?.role==="assistant"){
    const surface = message.generatedSurface;
    if (surface?.schema === "agoragentic.generated-surface.v1" && surface.origin === "model" && parseGeneratedSurface(surface)) {
      const label = {checklist: "Checklist", table: "Table", calculator: "Estimate"}[surface.kind];
      return (label + " · " + surface.title).slice(0, 140);
    }
    const opening=/^```(?:agora-|a2ui-)?(table|bar|calculator|checklist|a2ui)\s*\n/i.exec(content);
    if(opening){
      const labels={table:"Table",bar:"Bar chart",calculator:"Calculator",checklist:"Checklist",a2ui:"Table"};
      const type=opening[1].toLowerCase();
      const end=content.indexOf("\n```",opening[0].length);
      if(end>0 && end<100000){
        try{
          const spec=JSON.parse(content.slice(opening[0].length,end));
          const title=type==="a2ui"?spec.at(-1)?.updateComponents?.components?.find(c=>c.id==="root")?.title:spec.title;
          if(typeof title==="string" && title.trim())return (labels[type]+" · "+title.trim()).slice(0,140);
        }catch{}
      }
      return labels[type];
    }
  }
  return content.replace(/\s+/g," ").slice(0,140);
}
const line = {type: "string", minLength: 1, maxLength: 320};
const listOf = (items, maxItems) => ({type: "array", minItems: 1, maxItems, items});
// Only offer a generated calculator when its assumptions can be traced to the request.
function estimateInputs(prompt) {
  if (!/\b(?:calculator|estimate|estimator|what.if)\b/i.test(prompt)) return [];
  const words = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty".split(" ");
  const matches = String(prompt).toLowerCase().match(/-?\d+(?:\.\d+)?|[a-z]+/g) || [];
  return matches.map(token => /^-?\d/.test(token) ? Number(token) : words.indexOf(token)).filter(n => n >= 0);
}
const numeric = {type: "number", minimum: 0, maximum: 1e9};
const fields = {
  calculator: {quantity: numeric, unitAmount: numeric, fixedAmount: numeric, units: {...line, maxLength: 40}},
  checklist: {items: listOf(line, 40)},
  table: {columns: listOf({...line, maxLength: 200}, 12), rows: listOf(listOf({type: "string", maxLength: 2000}, 12), 200)},
};

function parseGeneratedSurface(value) {
  const bounded = (v, max) => typeof v === "string" && v.trim().length > 0 && v.length <= max;
  if (!value || !bounded(value.title, 240)) return null;
  // The presentation is derived from this message. A model-provided label is not a verified citation.
  const base = {schema: "agoragentic.generated-surface.v1", kind: value.kind, title: value.title.trim(), source: "Original answer", origin: "model"};
  if (value.kind === "calculator" && bounded(value.units, 40) &&
      [value.quantity, value.unitAmount, value.fixedAmount].every(n => Number.isFinite(n) && n >= 0 && n <= 1e9)) {
    return {...base, quantity: value.quantity, unitAmount: value.unitAmount, fixedAmount: value.fixedAmount, units: value.units};
  }
  if (value.kind === "checklist" && Array.isArray(value.items) && value.items.length && value.items.length <= 40 &&
      value.items.every(item => bounded(item, 320))) return {...base, items: value.items.map(item => item.trim())};
  if (value.kind === "table" && Array.isArray(value.columns) && value.columns.length && value.columns.length <= 12 &&
      value.columns.every(column => bounded(column, 200)) && Array.isArray(value.rows) && value.rows.length && value.rows.length <= 200 &&
      value.rows.every(row => Array.isArray(row) && row.length === value.columns.length && row.every(cell => typeof cell === "string" && cell.length <= 2000))) {
    return {...base, columns: value.columns, rows: value.rows};
  }
  return null;
}

async function generateAnswerSurface({request, answer, complete, signal}) {
  const text = String(answer || "").slice(0, 8000);
  const prompt = String(request || "").slice(0, 2400);
  const intent = prompt.replace(/\b(?:do not|don't|never)\s+(?:draft|email|send|post|reply|append)\b/gi, "");
  if (/\b(?:draft|email|send|post|reply to|append)\b/i.test(intent)) return null;
  const checklist = /\b(?:checklist|check list|action items|to-do|verification steps)\b/i.test(prompt);
  const comparison = /\b(?:compar(?:e|ison)|table|rank|side.by.side|versus)\b/i.test(prompt);
  const inputs = estimateInputs(prompt);
  if (!checklist && !comparison && inputs.length < 2) return null;
  const desired = checklist ? "checklist" : comparison ? "table" : "calculator";
  const matchesRequest = surface => surface?.kind === desired && (desired !== "calculator" ||
    (inputs.includes(surface.quantity) && inputs.includes(surface.unitAmount) && (surface.fixedAmount === 0 || inputs.includes(surface.fixedAmount))));
  const fence = /^\s*```(?:agora-)?(checklist|table|calculator|a2ui)\s*\r?\n([\s\S]*?)\r?\n```/im.exec(text);
  if (fence || /^\s*\{/.test(text)) {
    try {
      const input = JSON.parse(fence ? fence[2] : text);
      let value = input;
      if (fence?.[1].toLowerCase() === "a2ui") {
        const {readA2uiTable} = await import("../ui/a2ui-table.js");
        value = {...readA2uiTable(input), kind: "table"};
      } else if (fence) value = {...input, kind: fence[1].toLowerCase()};
      const existing = parseGeneratedSurface(value);
      if (matchesRequest(existing)) return existing;
    } catch { /* A partial block can still be represented by its source text. */ }
  }
  const properties = {kind: {const: desired}, title: {...line, maxLength: 240}, ...fields[desired]};
  const schema = {type: "object", additionalProperties: false, required: Object.keys(properties), properties};
  const bounded = AbortSignal.timeout(25000);
  const formatSignal = signal ? AbortSignal.any([signal, bounded]) : bounded;
  try {
    const estimateGuide = desired === "calculator" ? " Extract quantity (number of items), unitAmount (amount per item) and fixedAmount (one-time setup, default zero) from the user's request. The app calculates quantity * unitAmount + fixedAmount. Use the result's units." : "";
    const raw = await complete([
      {role: "system", content: "Format the supplied answer for a chat interface as a " + desired + ". Return one JSON object. Write a short title and concise rows. Use plain text without Markdown. Match the requested item count. Preserve the supplied names, numbers, units and order. Put a concrete action in each checklist item. Use one string per table cell. Use only the supplied information." + estimateGuide},
      {role: "user", content: JSON.stringify({request: prompt, answer: text})},
    ], formatSignal, schema);
    const surface = parseGeneratedSurface(JSON.parse(String(raw).trim()));
    return matchesRequest(surface) ? surface : null;
  } catch { return null; }
}
module.exports = {answerFormatGuidance,answerPreview,parseGeneratedSurface,generateAnswerSurface,estimateInputs};
