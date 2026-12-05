// Timeline helpers shared by the conversation view: reactions and day separators.

// Must match REACTIONS and messageFingerprint in src/chat.cjs.
export const REACTIONS = ["👍", "✅", "❤️", "🎉", "👀", "🤔"];
export function messageFingerprint(m) {
  return m?.created ? "t:" + m.created : "c:" + (m?.role || "") + ":" + String(m?.content || "").slice(0, 120);
}

// Progress and completed receipts are the same message. Retention can shift the
// whole window without changing its length; counts alone cannot track it.
export function timelineKey(m) {
  return JSON.stringify([m?.id, m?.created, m?.role,
    m?.scanReceipt?.runId || m?.scanOffer?.draftId || m?.content,
    m?.kind === "gateway-reply" ? m.gatewayDelivery : null]);
}
export function timelineDelta(previous, next) {
  for (let trim = 0; trim <= previous.length; trim++) {
    const retained = previous.length - trim;
    if (retained <= next.length && previous.slice(trim).every((key, i) => key === next[i]))
      return { trim, appendFrom: retained };
  }
  return { trim: previous.length, appendFrom: 0 };
}

// Local calendar day for a timestamp, or "" when there is none.
export function dayKey(iso) {
  const d = new Date(iso || "");
  if (!iso || Number.isNaN(d.getTime())) return "";
  return d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate();
}
export function dayLabel(iso, now = new Date()) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const start = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((start(now) - start(d)) / 86400000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  const opts = { weekday: "long", month: "long", day: "numeric" };
  if (d.getFullYear() !== now.getFullYear()) opts.year = "numeric";
  return d.toLocaleDateString(undefined, opts);
}

// Small CSV/TSV parser for previews: quoted fields, escaped quotes, CRLF. Caps rows and columns.
export function parseDelimited(text, { delimiter, maxRows = 50, maxCols = 12 } = {}) {
  const src = String(text || "");
  const sep = delimiter || (src.split("\n", 1)[0].includes("\t") ? "\t" : ",");
  const rows = [];
  let row = [], field = "", quoted = false, i = 0, truncated = false;
  const pushRow = () => {
    row.push(field);
    field = "";
    if (row.length > maxCols) { row = row.slice(0, maxCols); truncated = true; }
    if (!(row.length === 1 && row[0] === "")) rows.push(row);
    row = [];
  };
  while (i < src.length) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { field += '"'; i += 2; continue; }
      if (c === '"') { quoted = false; i++; continue; }
      field += c; i++; continue;
    }
    if (c === '"' && field === "") { quoted = true; i++; continue; }
    if (c === sep) { row.push(field); field = ""; i++; continue; }
    if (c === "\r") { i++; continue; }
    if (c === "\n") {
      pushRow();
      if (rows.length > maxRows) { truncated = true; break; }
      i++;
      continue;
    }
    field += c; i++;
  }
  if (rows.length <= maxRows && (field !== "" || row.length)) pushRow();
  if (rows.length > maxRows) { rows.length = maxRows; truncated = true; }
  return { rows, truncated };
}
