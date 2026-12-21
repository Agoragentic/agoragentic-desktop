"use strict";
// Offline build tool. Use only approved three-syllable calibration videos, never a recorded call.
// Decode once at build time. Live calls draw from one small, silent strip per speaker.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const size = 192;
const bytes = size * size * 3;
const clamp = x => Math.max(0, Math.min(1, x));
const smooth = x => clamp(x) ** 2 * (3 - 2 * clamp(x));

// Two long-billed birds came back with a moving throat below a sealed bill.
// Keep the calibrated head and articulate a lower mandible at the actual joint,
// using hand-traced lower contours and the opening in each sampled pose.
function lowerBill(frames, hinge, x, y, gap, pixel) {
  const start = hinge[0][0], end = hinge.at(-1)[0];
  if (!gap || x <= start || x >= end) return;
  const i = hinge.findIndex(([u]) => u >= x);
  const [u, v] = hinge[i-1], [w, z] = hinge[i];
  const top = v + (z - v) * (x - u) / (w - u);
  const t = (x - start) / (end - start);
  const depth = gap * Math.sin(t * Math.PI * .68);
  const height = y - top;
  if (height < -1 || height > depth + 1) return;
  const edge = smooth((height + 1) / 1.5) * smooth(depth + 1 - height) * smooth((end - x) / 6);
  const rim = smooth(1 - (depth - height) / (3.5 - 2*t));
  const base = ((Math.round(top)-3) * size + x) * 3;
  for (let c = 0; c < 3; c++) {
    const color = [42, 10, 17][c] * (1 - rim) + frames[base + c] * rim;
    pixel[c] = Math.round(pixel[c] + (color - pixel[c]) * edge);
  }
}

function strip(frames, { region, poses, bill, hinge, gaps }) {
  if (frames.length % bytes || frames.length / bytes < 66) throw Error("Incomplete 25 fps calibration clip");
  const [cx, cy, rx, ry] = region || [];
  // Keep the eyes, head and clothing stable. Feather just the moving snout, jaw or beak.
  const out = Buffer.alloc(bytes * 4);
  for (let tile = 0; tile < 4; tile++) {
    const index = [0, ...poses][tile];
    if (!Number.isInteger(index) || index < 0 || (index + 1) * bytes > frames.length) throw Error("Missing pose");
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const p = (y * size + x) * 3;
      const q = p + index * bytes;
      const dest = (y * size * 4 + x + tile * size) * 3;
      if (hinge) {
        const pixel = out.subarray(dest, dest + 3);
        pixel.set(frames.subarray(p, p + 3));
        if (tile) lowerBill(frames, hinge, x, y, gaps[tile-1], pixel);
        continue;
      }
      const distance = Math.hypot((x - cx) / rx, (y - cy) / ry);
      const weight = smooth((1 - distance) / .32);
      // The model can hallucinate human teeth inside a bill. Suppress newly introduced
      // white highlights only inside the reviewed bill opening, preserving the painted rim.
      let shade = 0;
      if (bill && tile && Math.hypot((x - bill[0]) / bill[2], (y - bill[1]) / bill[3]) < 1) {
        const light = Math.min(frames[q], frames[q + 1], frames[q + 2]);
        const old = Math.min(frames[p], frames[p + 1], frames[p + 2]);
        shade = smooth((light - 66) / 46) * smooth((light - old - 20) / 60);
      }
      for (let i = 0; i < 3; i++) {
        const raised = frames[q + i] * (1 - shade) + [83, 26, 32][i] * shade;
        out[dest + i] = Math.round(frames[p + i] + weight * (raised - frames[p + i]));
      }
    }
  }
  return out;
}

function build(dir, target, id, info) {
  const source = path.join(dir, id + ".mp4");
  const args = ["-loglevel","error","-threads","1","-i",source,"-an","-vf","fps=25,scale=192:192:flags=lanczos","-frames:v","75","-pix_fmt","rgb24","-f","rawvideo","-"];
  const frames = execFileSync("ffmpeg", args, { maxBuffer: bytes * 76, windowsHide: true });
  const name = "voice-poses-" + id.padStart(3, "0") + ".webp";
  const webp = execFileSync("ffmpeg", ["-loglevel","error","-f","rawvideo","-pix_fmt","rgb24","-s","768x192",
    "-i","-","-frames:v","1","-c:v","libwebp","-quality","88","-f","webp","-"],
    { input: strip(frames, info), windowsHide: true });
  fs.writeFileSync(path.join(target, name), webp);
}
function inventory(target) {
  const files = fs.readdirSync(target).filter(n => /^voice-poses-.*\.webp$/i.test(n)).sort();
  const specs = require("./voice-strip-poses.json");
  if (files.length !== 100 || Object.keys(specs).length !== 100) throw Error("Expected exactly 100 speech strips");
  const hashes = {};
  for (const [i, file] of files.entries()) {
    if (!specs[i+1] || file !== "voice-poses-" + String(i+1).padStart(3, "0") + ".webp") throw Error("Unexpected strip " + file);
    const bytes = fs.readFileSync(path.join(target, file));
    if (bytes.length > 128 * 1024 || bytes.toString("ascii",0,4) !== "RIFF" ||
        bytes.readUInt32LE(4) + 8 !== bytes.length || bytes.toString("ascii",8,16) !== "WEBPVP8 " ||
        bytes.readUInt16LE(26) !== 768 || bytes.readUInt16LE(28) !== 192) throw Error("Bad speech strip " + file);
    hashes[file] = require("node:crypto").createHash("sha256").update(bytes).digest("hex");
  }
  return hashes;
}
if (require.main === module && process.argv[2] === "--index") {
  const hashes = inventory(path.join(__dirname, "../ui"));
  fs.writeFileSync(path.join(__dirname, "voice-strip-hashes.json"), JSON.stringify(hashes, null, 2) + "\n");
} else if (require.main === module) {
  const [dir, target, ...ids] = process.argv.slice(2);
  if (!dir || !target) throw Error("Usage: node scripts/build-voice-strips.cjs <clips> <output> [ids...]");
  const specs = require("./voice-strip-poses.json");
  fs.mkdirSync(target, { recursive:true });
  for (const id of ids.length ? ids : Object.keys(specs)) {
    if (!/^(?:[1-9]\d?|100)$/.test(id) || !specs[id]) throw Error("Unknown portrait");
    build(dir, target, id, specs[id]);
  }
}
module.exports = { strip, inventory };
