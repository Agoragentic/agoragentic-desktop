"use strict";

// Chromium seeks within a looping MP4 and can resume at a non-zero offset
// after a view is recreated. Serve the requested bytes, not a second copy
// of the file starting at byte zero. Files are local and bounded at build time.
function avatarMediaResponse(bytes, range) {
  const size = bytes.length;
  const headers = {
    "Content-Type": "video/mp4",
    "X-Content-Type-Options": "nosniff",
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
  };
  const part = /^bytes=(\d*)-(\d*)$/i.exec(range?.trim() || "");
  // Invalid ranges and multipart requests may be ignored. Never concatenate
  // ranges into a single segment.
  if (!part || (!part[1] && !part[2])) {
    headers["Content-Length"] = String(size);
    return new Response(bytes, { headers });
  }
  const start = part[1] ? Number(part[1]) : Math.max(0, size - Number(part[2]));
  const end = part[1] && part[2] ? Math.min(Number(part[2]), size - 1) : size - 1;
  if (start > end || start >= size) {
    headers["Content-Range"] = "bytes */" + size;
    return new Response(null, { status: 416, headers });
  }
  headers["Content-Range"] = "bytes " + start + "-" + end + "/" + size;
  headers["Content-Length"] = String(end - start + 1);
  return new Response(bytes.subarray(start, end + 1), { status: 206, headers });
}

module.exports = { avatarMediaResponse };
