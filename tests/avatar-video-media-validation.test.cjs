"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { assertAvatarMedia, probeAvatarMedia } = require("../scripts/avatar-media-validation.cjs");
const good = { streams: [{ codec_type: "video", codec_name: "h264", pix_fmt: "yuv420p", width: 480, height: 480, r_frame_rate: "24/1", duration: "5.04" }] };
test("media validator accepts the bounded avatar contract", () => assert.doesNotThrow(() => assertAvatarMedia(good, "good.mp4")));
for (const [label, change] of [
  ["wrong codec", { codec_name: "vp9" }], ["wrong dimensions", { width: 640 }], ["wrong rate", { r_frame_rate: "30/1" }],
  ["audio", { audio: true }], ["wrong duration", { duration: "8" }],
]) test(`media validator rejects ${label}`, () => {
  const metadata = structuredClone(good);
  if (change.audio) metadata.streams.push({ codec_type: "audio" }); else Object.assign(metadata.streams[0], change);
  assert.throws(() => assertAvatarMedia(metadata, `${label}.mp4`));
});
test("media validator reports ffprobe process failure", () => assert.throws(() => probeAvatarMedia("missing.mp4", { ffprobe: "definitely-not-an-ffprobe" }), /ffprobe failed/));
