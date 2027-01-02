// Spots video files, so no upload path ever stores one. Used by the website
// (server.js and, as a copy, the page) and by the home file server, which
// checks the file's first bytes as well, so a renamed video is caught too.
"use strict";

const VIDEO_MESSAGE =
  "Video files can't be uploaded to the website. Upload the video to YouTube instead, then paste its link into the cave's narrative.";

const VIDEO_EXTENSIONS = new Set([
  ".mp4", ".m4v", ".mov", ".qt", ".avi", ".wmv", ".asf", ".flv", ".f4v", ".mkv", ".webm",
  ".mpg", ".mpeg", ".mpe", ".m2v", ".m2ts", ".mts", ".ts", ".vob", ".3gp", ".3g2", ".ogv",
  ".rm", ".rmvb", ".divx", ".dv", ".mxf", ".insv", ".lrv",
]);

function isVideoName(name) {
  const m = /\.[A-Za-z0-9]+$/.exec(String(name || "").trim());
  return !!m && VIDEO_EXTENSIONS.has(m[0].toLowerCase());
}

function isVideoType(type) {
  const t = String(type || "").toLowerCase().trim();
  return t.startsWith("video/") || t === "application/x-mpegurl" || t === "application/vnd.rn-realmedia";
}

// Needs the first 16 bytes or so
function isVideoBytes(head) {
  if (!head || head.length < 12) return false;
  const b = Buffer.isBuffer(head) ? head : Buffer.from(head);
  const ascii = (s, e) => b.slice(s, e).toString("latin1");
  // MP4 / MOV / 3GP / M4V: "ftyp" box. (HEIC/AVIF photos use it too, so
  // those brands are let through; the photo check refuses them anyway.)
  if (ascii(4, 8) === "ftyp") {
    const brand = ascii(8, 12).toLowerCase();
    return !["heic", "heix", "heim", "heis", "hevc", "hevx", "mif1", "msf1", "avif", "avis"].includes(brand);
  }
  if (["moov", "mdat", "wide", "free"].includes(ascii(4, 8)) && b.readUInt32BE(0) >= 8 && b.readUInt32BE(0) < 1e9) return true; // old QuickTime
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "AVI ") return true;
  if (b.slice(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) return true; // Matroska / WebM
  if (b.slice(0, 16).equals(Buffer.from("3026b2758e66cf11a6d900aa0062ce6c", "hex"))) return true; // ASF / WMV
  if (ascii(0, 3) === "FLV") return true;
  if (b.slice(0, 4).equals(Buffer.from([0x00, 0x00, 0x01, 0xba]))) return true; // MPEG program stream
  if (b.slice(0, 4).equals(Buffer.from([0x00, 0x00, 0x01, 0xb3]))) return true; // MPEG video
  if (ascii(0, 4) === ".RMF") return true;
  return false;
}

module.exports = { VIDEO_MESSAGE, VIDEO_EXTENSIONS, isVideoName, isVideoType, isVideoBytes };
