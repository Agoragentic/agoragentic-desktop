"use strict";
// Builds build/agoragentic.icns (the macOS app icon) from the largest image in build/agoragentic.ico, in plain Node
// so it runs on Windows or a Mac without extra tools. The .ico tops out at 256 px, so the 512 and 1024 px Retina
// sizes are smooth upscales; replace them with a 1024 px master later for a sharper Dock icon.
//   node scripts/make-icns.cjs [source.ico|source.png] [out.icns]
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

// Largest PNG inside an .ico (Vista-style PNG entries).
function largestIcoPng(buf) {
  let best = null;
  for (let k = 0, n = buf.readUInt16LE(4); k < n; k++) {
    const o = 6 + 16 * k, size = buf[o] || 256, len = buf.readUInt32LE(o + 8), off = buf.readUInt32LE(o + 12);
    const data = buf.subarray(off, off + len);
    if (data.subarray(0, 4).toString("hex") === "89504e47" && (!best || size > best.size)) best = { size, data };
  }
  if (!best) throw Error("The .ico has no PNG images.");
  return best.data;
}

// Decodes an 8-bit RGBA, non-interlaced PNG into {width, height, rgba}.
function decodePng(png) {
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
  if (png[24] !== 8 || png[25] !== 6 || png[28] !== 0) throw Error("Expected an 8-bit RGBA, non-interlaced PNG.");
  const idat = [];
  for (let o = 8; o < png.length;) {
    const len = png.readUInt32BE(o), type = png.toString("ascii", o + 4, o + 8);
    if (type === "IDAT") idat.push(png.subarray(o + 8, o + 8 + len));
    o += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat)), stride = width * 4, rgba = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)], line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= 4 ? rgba[y * stride + x - 4] : 0, b = y ? rgba[(y - 1) * stride + x] : 0, c = x >= 4 && y ? rgba[(y - 1) * stride + x - 4] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const pred = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter];
      if (pred === undefined) throw Error("Unknown PNG filter " + filter);
      rgba[y * stride + x] = (line[x] + pred) & 255;
    }
  }
  return { width, height, rgba };
}

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (const byte of buf) { c = (crc ^ byte) & 255; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; }
  return (crc ^ 0xffffffff) >>> 0;
}
function encodePng({ width, height, rgba }) {
  const chunk = (type, data) => {
    const head = Buffer.alloc(8); head.writeUInt32BE(data.length, 0); head.write(type, 4, "ascii");
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

// Resize with premultiplied alpha: area averaging when shrinking, bilinear when enlarging.
function resize(img, size) {
  const { width: w, height: h, rgba } = img, out = Buffer.alloc(size * size * 4);
  const px = (x, y, ch) => { const i = (Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))) * 4; return ch === 3 ? rgba[i + 3] : (rgba[i + ch] * rgba[i + 3]) / 255; };
  const scale = w / size;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const acc = [0, 0, 0, 0];
    if (scale >= 1) {
      const x0 = Math.floor(x * scale), x1 = Math.max(x0 + 1, Math.floor((x + 1) * scale)), y0 = Math.floor(y * scale), y1 = Math.max(y0 + 1, Math.floor((y + 1) * scale));
      for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) for (let ch = 0; ch < 4; ch++) acc[ch] += px(xx, yy, ch);
      for (let ch = 0; ch < 4; ch++) acc[ch] /= (x1 - x0) * (y1 - y0);
    } else {
      const sx = (x + 0.5) * scale - 0.5, sy = (y + 0.5) * scale - 0.5, fx = Math.floor(sx), fy = Math.floor(sy), dx = sx - fx, dy = sy - fy;
      for (let ch = 0; ch < 4; ch++)
        acc[ch] = px(fx, fy, ch) * (1 - dx) * (1 - dy) + px(fx + 1, fy, ch) * dx * (1 - dy) + px(fx, fy + 1, ch) * (1 - dx) * dy + px(fx + 1, fy + 1, ch) * dx * dy;
    }
    const o = (y * size + x) * 4, a = acc[3];
    for (let ch = 0; ch < 3; ch++) out[o + ch] = a ? Math.round(Math.min(255, (acc[ch] * 255) / a)) : 0;
    out[o + 3] = Math.round(a);
  }
  return { width: size, height: size, rgba: out };
}

// ICNS: "icns" + total length, then (type, length, PNG) entries. Types per Apple's icon family.
const TYPES = [["icp4", 16], ["icp5", 32], ["icp6", 64], ["ic07", 128], ["ic08", 256], ["ic09", 512], ["ic10", 1024],
  ["ic11", 32], ["ic12", 64], ["ic13", 256], ["ic14", 512]];
function makeIcns(source) {
  const png = source.subarray(0, 4).toString("hex") === "89504e47" ? source : largestIcoPng(source);
  const img = decodePng(png), cache = new Map();
  const entries = TYPES.map(([type, size]) => {
    if (!cache.has(size)) cache.set(size, size === img.width ? png : encodePng(resize(img, size)));
    const data = cache.get(size), head = Buffer.alloc(8);
    head.write(type, 0, "ascii"); head.writeUInt32BE(data.length + 8, 4);
    return Buffer.concat([head, data]);
  });
  const body = Buffer.concat(entries), head = Buffer.alloc(8);
  head.write("icns", 0, "ascii"); head.writeUInt32BE(body.length + 8, 4);
  return Buffer.concat([head, body]);
}
// Lists the (type, size) entries of an .icns, for checks.
function readIcns(buf) {
  if (buf.toString("ascii", 0, 4) !== "icns" || buf.readUInt32BE(4) !== buf.length) throw Error("Not an icns file.");
  const out = [];
  for (let o = 8; o < buf.length;) { const len = buf.readUInt32BE(o + 4); const png = buf.subarray(o + 8, o + len); out.push({ type: buf.toString("ascii", o, o + 4), width: png.readUInt32BE(16), height: png.readUInt32BE(20) }); o += len; }
  return out;
}

// macOS menu bar icon, as Linger draws its own: a template image (black, shape in alpha only) at 16 pt and @2x, so
// macOS tints it for light and dark menu bars. The icon's light outer square stays; the dark centre is cut out.
function trayTemplate(source, size) {
  const png = source.subarray(0, 4).toString("hex") === "89504e47" ? source : largestIcoPng(source);
  const img = resize(decodePng(png), size), out = Buffer.alloc(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const [r, g, b, a] = img.rgba.subarray(i * 4, i * 4 + 4);
    const luma = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    out[i * 4 + 3] = Math.round(a * Math.min(1, Math.max(0, (luma - 0.15) / 0.2)));
  }
  return encodePng({ width: size, height: size, rgba: out });
}

// macOS 26 and later (Tahoe, Golden Gate) draw app icons from an Icon Composer project (.icon) compiled into
// Assets.car; an app with only an .icns is shown shrunk on a light tile. The project's layer is full bleed: macOS
// applies its own squircle mask and Liquid Glass. The art is redrawn crisply at 1024 px from the .ico's design: the
// orange body (#E7603A) with the navy square (#0C1222) at half the width, corners about 17% of its size.
const ICON_BODY = [231, 96, 58], ICON_INNER = [12, 18, 34];
function iconComposerArt(size = 1024) {
  const rgba = Buffer.alloc(size * size * 4);
  const half = size / 4, r = size * 0.5 * 0.17, c = size / 2;
  // Signed distance to the rounded inner square, antialiased over one pixel.
  const inner = (x, y) => {
    const qx = Math.abs(x - c) - (half - r), qy = Math.abs(y - c) - (half - r);
    const d = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
    return Math.min(1, Math.max(0, 0.5 - d));
  };
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const t = inner(x + 0.5, y + 0.5), o = (y * size + x) * 4;
    for (let ch = 0; ch < 3; ch++) rgba[o + ch] = Math.round(ICON_BODY[ch] * (1 - t) + ICON_INNER[ch] * t);
    rgba[o + 3] = 255;
  }
  return encodePng({ width: size, height: size, rgba });
}
// The .icon bundle: icon.json (the shape opencode's working macOS 26 project uses) and Assets/mark.png.
const ICON_JSON = {
  groups: [{ name: "Agoragentic", layers: [{ name: "Agoragentic", "image-name": "mark.png", glass: false }],
    shadow: { kind: "none", opacity: 0 }, translucency: { enabled: false, value: 0.5 } }],
  "supported-platforms": { squares: ["macOS"] },
};
function writeIconComposer(dir) {
  fs.mkdirSync(path.join(dir, "Assets"), { recursive: true });
  fs.writeFileSync(path.join(dir, "icon.json"), JSON.stringify(ICON_JSON, null, 2) + "\n");
  fs.writeFileSync(path.join(dir, "Assets", "mark.png"), iconComposerArt(1024));
}

if (require.main === module && process.argv[2] === "--icon-composer") {
  // node scripts/make-icns.cjs --icon-composer  -> build/agoragentic.icon
  const dir = path.join(path.resolve(__dirname, ".."), "build", "agoragentic.icon");
  writeIconComposer(dir);
  console.log("Wrote " + dir);
} else if (require.main === module && process.argv[2] === "--tray") {
  // node scripts/make-icns.cjs --tray  -> ui/trayTemplate.png and ui/trayTemplate@2x.png
  const root = path.resolve(__dirname, "..");
  const source = fs.readFileSync(path.join(root, "build", "agoragentic.ico"));
  fs.writeFileSync(path.join(root, "ui", "trayTemplate.png"), trayTemplate(source, 16));
  fs.writeFileSync(path.join(root, "ui", "trayTemplate@2x.png"), trayTemplate(source, 32));
  console.log("Wrote ui/trayTemplate.png and ui/trayTemplate@2x.png");
} else if (require.main === module) {
  const root = path.resolve(__dirname, "..");
  const source = path.resolve(process.argv[2] || path.join(root, "build", "agoragentic.ico"));
  const out = path.resolve(process.argv[3] || path.join(root, "build", "agoragentic.icns"));
  const icns = makeIcns(fs.readFileSync(source));
  fs.writeFileSync(out, icns);
  console.log("Wrote " + out + " (" + readIcns(icns).map((e) => e.type + " " + e.width).join(", ") + ")");
}
module.exports = { makeIcns, readIcns, decodePng, encodePng, resize, largestIcoPng, trayTemplate, iconComposerArt, writeIconComposer, ICON_JSON };
