"use strict";

const { spawnSync } = require("node:child_process");

const EXPECTED = Object.freeze({ width: 480, height: 480, fps: 24, minDuration: 4.5, maxDuration: 5.5 });

function probeAvatarMedia(file, { ffprobe = process.env.AG_FFPROBE || "ffprobe", timeout = 15000 } = {}) {
  const result = spawnSync(ffprobe, ["-v", "error", "-show_streams", "-show_format", "-of", "json", file], {
    encoding: "utf8", timeout, maxBuffer: 1024 * 1024,
  });
  if (result.error) throw Error(`ffprobe failed for ${file}: ${result.error.message}`);
  if (result.status !== 0) throw Error(`ffprobe failed for ${file}: ${(result.stderr || "exit " + result.status).trim()}`);
  let metadata;
  try { metadata = JSON.parse(result.stdout); } catch (error) { throw Error(`ffprobe returned invalid JSON for ${file}: ${error.message}`); }
  return metadata;
}

function assertAvatarMedia(metadata, file, expected = EXPECTED) {
  const streams = Array.isArray(metadata?.streams) ? metadata.streams : [];
  const video = streams.filter(stream => stream.codec_type === "video");
  const audio = streams.filter(stream => stream.codec_type === "audio");
  if (video.length !== 1 || audio.length) throw Error(`Avatar media must contain exactly one video stream and no audio: ${file}`);
  const stream = video[0];
  if (stream.codec_name !== "h264") throw Error(`Avatar media must use H.264: ${file}`);
  if (stream.pix_fmt !== "yuv420p") throw Error(`Avatar media must use yuv420p: ${file}`);
  if (Number(stream.width) !== expected.width || Number(stream.height) !== expected.height) throw Error(`Avatar media must be ${expected.width}x${expected.height}: ${file}`);
  const [num, den] = String(stream.r_frame_rate || "").split("/").map(Number);
  if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0 || num / den !== expected.fps) throw Error(`Avatar media must be ${expected.fps}fps: ${file}`);
  const duration = Number(stream.duration ?? metadata?.format?.duration);
  if (!Number.isFinite(duration) || duration < expected.minDuration || duration > expected.maxDuration) throw Error(`Avatar media duration must be ${expected.minDuration}-${expected.maxDuration}s: ${file}`);
  return { codec: stream.codec_name, pixelFormat: stream.pix_fmt, width: Number(stream.width), height: Number(stream.height), fps: num / den, duration };
}

module.exports = { EXPECTED, probeAvatarMedia, assertAvatarMedia };
