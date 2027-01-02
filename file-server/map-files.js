// Which map files the site keeps, where each kind goes, and how a zip full
// of maps is sorted out. Shared by the website (server.js) and the home
// file server, so both always agree.
"use strict";

const path = require("path");
const videoCheck = require("./video-check");

const GEOTIFF = new Set([".tif", ".tiff"]);
const SHAPEFILE_PARTS = new Set([".shp", ".shx", ".dbf", ".prj", ".cpg", ".sbn", ".sbx"]);
// Scanned and drawn cave maps (the Cave Maps Collection): PDFs, every
// common picture type, and CAD drawings. (A .tif goes here too when it has
// no map coordinates in it: see tiffIsGeo.)
const SCANS = new Set([".pdf", ".gif", ".jpg", ".jpeg", ".jfif", ".png", ".bmp", ".webp", ".heic", ".heif", ".dxf", ".dwg"]);
const MAP_EXTENSIONS = new Set([...GEOTIFF, ...SHAPEFILE_PARTS, ".zip", ...SCANS]);

const extOf = (name) => path.extname(String(name)).toLowerCase();

// The name a map is stored under: the original, less anything that isn't a
// safe file name character. (Not random: a shapefile's parts must keep one
// shared base name.)
function safeName(original) {
  return path.basename(String(original)).replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "_").slice(0, 180);
}

function folderFor(name) {
  const ext = extOf(name);
  if (GEOTIFF.has(ext)) return "geotiff";
  if (SCANS.has(ext)) return "cavemaps";
  return "shapefiles";
}

// The review/link key the website uses for a stored map file
function mapKey(name) {
  const ext = extOf(name);
  if (GEOTIFF.has(ext)) return `geotiff:${name}`;
  if (SCANS.has(ext)) return `scan:${name}`;
  return `shapefile:${name.slice(0, -ext.length)}`;
}

// What a file's first bytes must look like for its kind
function contentLooksRight(name, head) {
  const ext = extOf(name);
  const b = Buffer.isBuffer(head) ? head : Buffer.from(head || []);
  const ascii = (s, e) => b.subarray(s, e).toString("latin1");
  if (GEOTIFF.has(ext)) return ["49492a00", "4d4d002a", "49492b00", "4d4d002b"].includes(b.subarray(0, 4).toString("hex"));
  if (ext === ".pdf") return ascii(0, 5) === "%PDF-";
  if (ext === ".gif") return /^GIF8[79]a/.test(ascii(0, 6));
  if (ext === ".jpg" || ext === ".jpeg") return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  if (ext === ".png") return b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (ext === ".bmp") return ascii(0, 2) === "BM";
  if (ext === ".jfif") return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  if (ext === ".webp") return ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP";
  if (ext === ".heic" || ext === ".heif") return ascii(4, 8) === "ftyp" && /^(heic|heix|heim|heis|hevc|hevx|mif1|msf1)$/.test(ascii(8, 12));
  if (ext === ".dwg") return ascii(0, 2) === "AC";
  if (ext === ".zip") return b.readUInt32LE && b.length >= 4 && [0x04034b50, 0x06054b50].includes(b.readUInt32LE(0));
  return true;
}

// Does this TIFF carry map coordinates (a GeoTIFF)? Looks for the GeoTIFF
// tags in its first directory; a plain scan has none.
async function tiffIsGeo(file) {
  const fsp = require("fs").promises;
  const fh = await fsp.open(file, "r");
  const read = async (pos, len) => { const buf = Buffer.alloc(len); const { bytesRead } = await fh.read(buf, 0, len, pos); return buf.subarray(0, bytesRead); };
  try {
    const h = await read(0, 16);
    if (h.length < 8) return false;
    const le = h[0] === 0x49;
    const u16 = (b, o) => (le ? b.readUInt16LE(o) : b.readUInt16BE(o));
    const u32 = (b, o) => (le ? b.readUInt32LE(o) : b.readUInt32BE(o));
    const bigTiff = u16(h, 2) === 43;
    const ifd = bigTiff ? Number(le ? h.readBigUInt64LE(8) : h.readBigUInt64BE(8)) : u32(h, 4);
    const countBuf = await read(ifd, bigTiff ? 8 : 2);
    const count = bigTiff ? Number(le ? countBuf.readBigUInt64LE(0) : countBuf.readBigUInt64BE(0)) : u16(countBuf, 0);
    if (!count || count > 5000) return false;
    const size = bigTiff ? 20 : 12;
    const tags = await read(ifd + (bigTiff ? 8 : 2), count * size);
    for (let i = 0; i + size <= tags.length; i += size) {
      // GeoKeyDirectory, ModelTiepoint, ModelPixelScale, ModelTransformation
      if ([34735, 33922, 33550, 34264].includes(u16(tags, i))) return true;
    }
    return false;
  } catch {
    return false;
  } finally {
    await fh.close();
  }
}

// Files that come along in zips but aren't anyone's map
const isJunk = (entryName) => {
  const parts = entryName.split("/");
  const base = parts[parts.length - 1];
  return parts.some((p) => p === "__MACOSX") || base.startsWith(".") || /^(thumbs\.db|desktop\.ini)$/i.test(base);
};

// Sorts a zip's entries (from zip-unpack's listZip). A zip that is just one
// shapefile's parts is kept whole, as a zipped shapefile; any other zip is
// unpacked: { keep: true } or { keep: false, items: [{ entry, name, rel }],
// skipped: [{ name, reason }], bytes }.
function planZip(entries) {
  const files = entries.filter((e) => !e.dir && !isJunk(e.name));
  const bases = new Set(files.map((e) => { const n = path.posix.basename(e.name); return n.slice(0, n.length - extOf(n).length).toLowerCase(); }));
  if (files.length > 0 && bases.size === 1 && files.every((e) => SHAPEFILE_PARTS.has(extOf(e.name)))) return { keep: true };
  const items = [];
  const skipped = [];
  const taken = new Set();
  let bytes = 0;
  for (const e of files) {
    const original = path.posix.basename(e.name);
    const name = safeName(original);
    const ext = extOf(name);
    let reason = null;
    if (videoCheck.isVideoName(original)) reason = "it's a video (put videos on YouTube and link them in the narrative)";
    else if (!MAP_EXTENSIONS.has(ext)) reason = `${ext || "files without an extension"} isn't a cave map file type`;
    else if (e.encrypted) reason = "it's password-protected";
    else if (e.method !== 0 && e.method !== 8) reason = "it uses a kind of compression that isn't supported";
    else if (e.size === 0) reason = "it's empty";
    else if (taken.has(name.toLowerCase())) reason = "the zip has another file with the same name";
    if (reason) { skipped.push({ name: original, reason }); continue; }
    taken.add(name.toLowerCase());
    items.push({ entry: e, name, rel: `${folderFor(name)}/${name}` });
    bytes += e.size;
  }
  return { keep: false, items, skipped, bytes };
}

module.exports = { tiffIsGeo, GEOTIFF, SHAPEFILE_PARTS, SCANS, MAP_EXTENSIONS, extOf, safeName, folderFor, mapKey, contentLooksRight, isJunk, planZip };
