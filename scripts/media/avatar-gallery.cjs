"use strict";

// Build the README's six-agent gallery from the same local loops shipped by
// Desktop. The command is deterministic: it strips metadata, uses fixed
// filters, and writes only the requested GIF and reduced-motion PNG.
const fs = require("node:fs");
const crypto = require("node:crypto");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "../..");
const outputDir = path.join(root, "assets/readme");
const scratch = path.resolve(process.env.AG_AVATAR_GALLERY_SCRATCH || path.join(root, ".media-work/avatar-gallery"));
const ids = [3, 8, 9, 24, 31, 55];
const names = ["Pangolin", "Veiled chameleon", "American bison", "Scarlet macaw", "Giant panda", "Tiger"];
const inputs = ids.map(id => path.join(root, "ui", `avatar-loop-${String(id).padStart(3, "0")}-idle.mp4`));
const manifestPath = path.join(root, "ui/avatar-loops-manifest.json");
const outputGif = path.join(outputDir, "agent-room.gif");
const outputPng = path.join(outputDir, "agent-room.png");
const palette = path.join(scratch, "agent-room-palette.png");
const tiled = path.join(scratch, "agent-room-tiled.mp4");

function run(args) {
  const result = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", ...args], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`ffmpeg failed: ${result.stderr || result.stdout}`);
}
function probe(file) {
  const result = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration:stream=width,height,nb_frames,r_frame_rate", "-of", "json", file], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`ffprobe failed: ${result.stderr || result.stdout}`);
  return JSON.parse(result.stdout);
}
function sha256(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}
function assertInputFiles() {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  if (manifest.schema !== 1 || !manifest.assets) throw new Error("Unsupported avatar manifest.");
  for (const file of inputs) {
    const expected = manifest.assets[path.basename(file)];
    if (!fs.existsSync(file)) throw new Error(`Missing avatar loop: ${file}`);
    if (!expected || expected.bytes !== fs.statSync(file).size || expected.sha256 !== sha256(file)) {
      throw new Error(`Avatar loop differs from its reviewed manifest: ${path.basename(file)}`);
    }
  }
}
function tileFilter() {
  const cells = ids.map((_, i) => `[${i}:v]fps=15,scale=320:320:force_original_aspect_ratio=increase,crop=320:320,setsar=1[v${i}]`).join(";");
  return `${cells};[v0][v1][v2]hstack=inputs=3[top];[v3][v4][v5]hstack=inputs=3[bottom];[top][bottom]vstack=inputs=2,format=rgb24`;
}
function commonArgs() {
  return inputs.flatMap(file => ["-stream_loop", "-1", "-i", file]);
}
function makeTiled() {
  run([...commonArgs(), "-filter_complex", tileFilter(), "-t", "5", "-an", "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p", "-map_metadata", "-1", "-movflags", "+faststart", "-y", tiled]);
}
function makeGif() {
  run(["-i", tiled, "-vf", "fps=15,scale=960:-1:flags=lanczos,palettegen=max_colors=96:stats_mode=diff", "-frames:v", "1", "-y", palette]);
  run(["-i", tiled, "-i", palette, "-lavfi", "fps=15,scale=960:-1:flags=lanczos[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle", "-an", "-gifflags", "+transdiff", "-loop", "0", "-map_metadata", "-1", "-y", outputGif]);
}
function makeStill() {
  run(["-ss", "1.5", "-i", tiled, "-frames:v", "1", "-vf", "scale=960:-1:flags=lanczos", "-an", "-map_metadata", "-1", "-y", outputPng]);
}

fs.mkdirSync(outputDir, { recursive: true });
fs.mkdirSync(scratch, { recursive: true });
assertInputFiles();
makeTiled();
makeGif();
makeStill();
// Keep the full-color tiled MP4 in scratch for visual review; only the palette
// is disposable. The MP4 is reproducible and is not shipped in the README.
fs.rmSync(palette, { force: true });
const media = probe(outputGif), stream = media.streams?.[0];
const width = Number(stream?.width), height = Number(stream?.height), frames = Number(stream?.nb_frames), duration = Number(media.format?.duration), averageFps = frames / duration;
if (fs.statSync(outputGif).size > 8 * 1024 * 1024) throw new Error("README gallery GIF exceeds 8 MiB.");
if (![width, height, frames, duration, averageFps].every(Number.isFinite) || width !== 960 || height !== 640 || frames < 50 || duration < 4 || duration > 6 || averageFps < 12 || averageFps > 16) throw new Error("README gallery GIF failed its fixed media contract.");
const receipt = { schema: 1, ids, names, manifestSha256: sha256(manifestPath), inputs: inputs.map((file, i) => ({ id: ids[i], file: path.basename(file), sha256: sha256(file) })), outputs: { gif: { file: path.basename(outputGif), sha256: sha256(outputGif), bytes: fs.statSync(outputGif).size, width, height, frames, duration, averageFps }, png: { file: path.basename(outputPng), sha256: sha256(outputPng), bytes: fs.statSync(outputPng).size } } };
fs.writeFileSync(path.join(scratch, "agent-room-receipt.json"), JSON.stringify(receipt, null, 2) + "\n");
console.log(JSON.stringify({ ok: true, ids, names, gif: outputGif, png: outputPng, receipt: path.join(scratch, "agent-room-receipt.json"), bytes: { gif: receipt.outputs.gif.bytes, png: receipt.outputs.png.bytes }, averageFps }, null, 2));
