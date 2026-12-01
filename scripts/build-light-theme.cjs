"use strict";
// Generates ui/theme-light.css from the app's stylesheets: every rule that sets a colour gets a light-mode twin under
// :root[data-theme="light"], with each colour remapped (lightness flipped, hue kept; brand and status colours kept
// readable; shadows stay dark but softer). Hand-tuned fixes live in ui/theme-light-tuning.css, loaded after it.
//   node scripts/build-light-theme.cjs        (rerun after changing colours in any stylesheet)
const fs = require("node:fs");
const path = require("node:path");

const UI = path.join(__dirname, "..", "ui");
const ORDER = [...fs.readFileSync(path.join(UI, "index.html"), "utf8").matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map((m) => m[1])
  .filter((f) => !/^theme-light/.test(f));
const SCOPE = ':root[data-theme="light"]';

// ---- colour maths ----
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
function parseColor(s) {
  s = s.trim().toLowerCase();
  let m;
  if ((m = s.match(/^#([0-9a-f]{3,8})$/))) {
    let h = m[1];
    if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join("");
    if (h.length !== 6 && h.length !== 8) return null;
    return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1 };
  }
  if ((m = s.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/))) {
    const a = m[4] == null ? 1 : m[4].endsWith("%") ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    return { r: +m[1], g: +m[2], b: +m[3], a };
  }
  if (s === "white") return { r: 255, g: 255, b: 255, a: 1 };
  if (s === "black") return { r: 0, g: 0, b: 0, a: 1 };
  return null;
}
function toHsl({ r, g, b }) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min, s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: h / 6, s, l };
}
function fromHsl({ h, s, l }) {
  if (s === 0) { const v = Math.round(l * 255); return { r: v, g: v, b: v }; }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const f = (t) => { t = (t + 1) % 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
  return { r: Math.round(f(h + 1 / 3) * 255), g: Math.round(f(h) * 255), b: Math.round(f(h - 1 / 3) * 255) };
}
const hex = (n) => n.toString(16).padStart(2, "0");
function fmt({ r, g, b }, a) {
  return a >= 0.999 ? "#" + hex(r) + hex(g) + hex(b) : "rgba(" + r + ", " + g + ", " + b + ", " + +a.toFixed(3) + ")";
}
// Light-mode twin of one colour.
function lighten(c, { shadow = false } = {}) {
  const { h, s, l } = toHsl(c);
  if (shadow) {
    // Shadows stay dark; on a light page they need less weight.
    if (l < 0.35) return fmt({ r: 15, g: 23, b: 42 }, c.a * 0.45);
    return fmt(c, c.a * 0.6);
  }
  // Brand orange and other strong mid-tone colours keep their hue, a touch deeper so text on white stays readable.
  if (s > 0.55 && l > 0.42 && l < 0.72) return fmt(fromHsl({ h, s: Math.min(1, s), l: clamp(l - 0.06, 0.38, 0.6) }), c.a);
  // Everything else: flip lightness (dark backgrounds become light, light text becomes dark); low-alpha overlays too.
  let nl = 1 - l;
  // The darkest surfaces (the page) become a soft grey and the slightly lighter ones (cards, panels) white, so cards
  // still stand out from the page as they do in dark mode; light text becomes near-black.
  if (c.a >= 0.999) nl = l < 0.22 ? clamp(0.955 + (l - 0.06) * 0.6, 0.94, 1) : l > 0.8 ? clamp(0.12 + (1 - l) * 0.6, 0.1, 0.3) : nl;
  // Pastel status text (greens, blues, reds made for dark backgrounds) becomes a deeper, more saturated version.
  const ns = s > 0.3 && l > 0.6 ? Math.min(1, s + 0.15) : s * 0.9;
  return fmt(fromHsl({ h, s: ns, l: nl }), c.a);
}
const COLOR = /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)|\b(?:white|black)\b/g;
function mapValue(value, prop) {
  const shadow = /shadow/.test(prop);
  return value.replace(COLOR, (m) => { const c = parseColor(m); return c ? lighten(c, { shadow }) : m; });
}

// ---- a small CSS reader: rules, @media/@supports blocks; comments dropped ----
function parse(css) {
  css = css.replace(/\/\*[\s\S]*?\*\//g, "");
  let i = 0;
  function block(end) {
    const out = [];
    while (i < css.length) {
      while (i < css.length && /\s/.test(css[i])) i++;
      if (i >= css.length || css[i] === "}") { i++; return out; }
      let j = i, depth = 0;
      while (j < css.length && !(css[j] === "{" && depth === 0) && !(css[j] === ";" && depth === 0)) { if (css[j] === "(") depth++; if (css[j] === ")") depth--; j++; }
      const head = css.slice(i, j).trim();
      if (css[j] === ";") { i = j + 1; continue; } // @import / @charset
      i = j + 1;
      if (/^@(media|supports|container)/.test(head)) out.push({ at: head, rules: block() });
      else if (/^@/.test(head)) { // @keyframes, @font-face: skip the whole block
        let d = 1; while (i < css.length && d > 0) { if (css[i] === "{") d++; if (css[i] === "}") d--; i++; }
      } else {
        let k = i, d = 0; while (k < css.length && !(css[k] === "}" && d === 0)) { if (css[k] === "{") d++; if (css[k] === "}") d--; k++; }
        out.push({ selector: head, body: css.slice(i, k) }); i = k + 1;
      }
    }
    return out;
  }
  return block();
}
const COLOR_PROPS = /^(color|background|background-color|background-image|border|border-(top|right|bottom|left)(-color)?|border-color|outline|outline-color|box-shadow|text-shadow|fill|stroke|caret-color|accent-color|text-decoration-color|column-rule-color|--[\w-]+)$/;
function declarations(body) {
  const out = []; let depth = 0, start = 0;
  for (let i = 0; i <= body.length; i++) {
    const ch = body[i];
    if (ch === "(") depth++; else if (ch === ")") depth--;
    if ((ch === ";" || i === body.length) && depth === 0) { const d = body.slice(start, i).trim(); if (d) out.push(d); start = i + 1; }
  }
  return out.map((d) => { const k = d.indexOf(":"); return k > 0 ? [d.slice(0, k).trim(), d.slice(k + 1).trim()] : null; }).filter(Boolean);
}
function scopeSelector(sel) {
  return sel.split(/,(?![^(]*\))/).map((part) => {
    part = part.trim();
    if (/^:root\b/.test(part)) return part.replace(/^:root/, SCOPE);
    if (/^html\b/.test(part)) return part.replace(/^html/, "html[data-theme=\"light\"]");
    return SCOPE + " " + part;
  }).join(",\n");
}
function emit(rules, indent = "") {
  let out = "";
  for (const r of rules) {
    if (r.at) { const inner = emit(r.rules, indent + "  "); if (inner) out += indent + r.at + " {\n" + inner + indent + "}\n"; continue; }
    const decls = declarations(r.body).filter(([p, v]) => COLOR_PROPS.test(p) && COLOR.test(v) && (COLOR.lastIndex = 0, true));
    COLOR.lastIndex = 0;
    const mapped = decls.map(([p, v]) => { COLOR.lastIndex = 0; return [p, mapValue(v, p)]; }).filter(([p, v], idx) => v !== decls[idx][1]);
    if (!mapped.length) continue;
    out += indent + scopeSelector(r.selector).replace(/\n/g, "\n" + indent) + " { " + mapped.map(([p, v]) => p + ": " + v).join("; ") + "; }\n";
  }
  return out;
}

let css = "/* Generated by scripts/build-light-theme.cjs from the app's stylesheets. Do not edit: change a stylesheet and\n   rerun it, or add a hand-tuned fix to ui/theme-light-tuning.css. */\n" + SCOPE + " { color-scheme: light; }\n";
let rules = 0;
for (const f of ORDER) {
  const file = path.join(UI, f);
  if (!fs.existsSync(file)) continue;
  const part = emit(parse(fs.readFileSync(file, "utf8")));
  if (part) { css += "\n/* " + f + " */\n" + part; rules += (part.match(/\{/g) || []).length; }
}
fs.writeFileSync(path.join(UI, "theme-light.css"), css);
console.log("ui/theme-light.css: " + rules + " rules from " + ORDER.length + " stylesheets");
module.exports = { lighten, parseColor, mapValue, scopeSelector, parse };
