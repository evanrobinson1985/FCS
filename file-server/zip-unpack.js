// Reads .zip files without any outside program: lists what's inside and
// copies one entry out to a file. Handles ZIP64 (zips over 4 GB, or with
// more than 65535 files). Stored and deflated entries are supported, which
// covers zips made by Windows, macOS, phones and 7-Zip's default settings;
// anything else (encrypted, other compression) is reported, not unpacked.
"use strict";

const fs = require("fs");
const fsp = fs.promises;
const zlib = require("zlib");
const { pipeline } = require("stream/promises");
const { Transform } = require("stream");

const EOCD = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const ZIP64_EOCD = 0x06064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

async function readAt(fh, pos, len) {
  const buf = Buffer.alloc(len);
  const { bytesRead } = await fh.read(buf, 0, len, pos);
  return buf.subarray(0, bytesRead);
}

const big = (b, at) => {
  const v = b.readBigUInt64LE(at);
  if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("zip too large");
  return Number(v);
};

// Every entry: { name, dir, size, compressedSize, method, encrypted, offset, crc }
async function listZip(file, { maxEntries = 100000 } = {}) {
  const fh = await fsp.open(file, "r");
  try {
    const { size } = await fh.stat();
    if (size < 22) throw new Error("not a zip file");
    const tailLen = Math.min(size, 65535 + 22);
    const tail = await readAt(fh, size - tailLen, tailLen);
    let e = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === EOCD) { e = i; break; }
    }
    if (e < 0) throw new Error("not a zip file");
    let count = tail.readUInt16LE(e + 10);
    let cdSize = tail.readUInt32LE(e + 12);
    let cdOffset = tail.readUInt32LE(e + 16);
    if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      const locAt = size - tailLen + e - 20;
      const loc = locAt >= 0 ? await readAt(fh, locAt, 20) : Buffer.alloc(0);
      if (loc.length === 20 && loc.readUInt32LE(0) === ZIP64_LOCATOR) {
        const z = await readAt(fh, big(loc, 8), 56);
        if (z.length < 56 || z.readUInt32LE(0) !== ZIP64_EOCD) throw new Error("damaged zip file");
        count = big(z, 32);
        cdSize = big(z, 40);
        cdOffset = big(z, 48);
      }
    }
    if (count > maxEntries) throw new Error(`the zip holds more than ${maxEntries} files`);
    if (cdOffset + cdSize > size) throw new Error("damaged zip file");
    const cd = await readAt(fh, cdOffset, cdSize);
    const entries = [];
    let p = 0;
    for (let n = 0; n < count; n++) {
      if (p + 46 > cd.length || cd.readUInt32LE(p) !== CENTRAL) throw new Error("damaged zip file");
      const flags = cd.readUInt16LE(p + 8);
      const method = cd.readUInt16LE(p + 10);
      const crc = cd.readUInt32LE(p + 16);
      let compressedSize = cd.readUInt32LE(p + 20);
      let sz = cd.readUInt32LE(p + 24);
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const commentLen = cd.readUInt16LE(p + 32);
      let offset = cd.readUInt32LE(p + 42);
      const rawName = cd.subarray(p + 46, p + 46 + nameLen);
      const name = (flags & 0x800 ? rawName.toString("utf8") : rawName.toString("latin1")).replace(/\\/g, "/");
      // ZIP64 sizes and offset, for the fields that are full
      let x = p + 46 + nameLen;
      const xEnd = x + extraLen;
      while (x + 4 <= xEnd) {
        const id = cd.readUInt16LE(x);
        const len = cd.readUInt16LE(x + 2);
        if (id === 0x0001) {
          let q = x + 4;
          if (sz === 0xffffffff && q + 8 <= x + 4 + len) { sz = big(cd, q); q += 8; }
          if (compressedSize === 0xffffffff && q + 8 <= x + 4 + len) { compressedSize = big(cd, q); q += 8; }
          if (offset === 0xffffffff && q + 8 <= x + 4 + len) { offset = big(cd, q); q += 8; }
        }
        x += 4 + len;
      }
      entries.push({ name, dir: name.endsWith("/"), size: sz, compressedSize, method, encrypted: !!(flags & 1), offset, crc });
      p = xEnd + commentLen;
    }
    return entries;
  } finally {
    await fh.close();
  }
}

// Copies one entry to dest. Never writes more than the size the zip says
// the entry has, so a zip that lies about its sizes can't fill the disk.
async function extractEntry(file, entry, dest) {
  if (entry.encrypted) throw new Error("it's password-protected");
  if (entry.method !== 0 && entry.method !== 8) throw new Error("it uses a kind of compression that isn't supported");
  const fh = await fsp.open(file, "r");
  let dataStart;
  try {
    const h = await readAt(fh, entry.offset, 30);
    if (h.length < 30 || h.readUInt32LE(0) !== LOCAL) throw new Error("damaged zip file");
    dataStart = entry.offset + 30 + h.readUInt16LE(26) + h.readUInt16LE(28);
  } finally {
    await fh.close();
  }
  let written = 0;
  let crc = 0;
  const canCrc = typeof zlib.crc32 === "function";
  const limit = new Transform({
    transform(chunk, _enc, cb) {
      written += chunk.length;
      if (written > entry.size) return cb(new Error("the file is bigger than the zip says"));
      if (canCrc) crc = zlib.crc32(chunk, crc);
      cb(null, chunk);
    },
  });
  const source = entry.compressedSize > 0
    ? fs.createReadStream(file, { start: dataStart, end: dataStart + entry.compressedSize - 1 })
    : require("stream").Readable.from([]);
  const steps = [source];
  if (entry.method === 8) steps.push(zlib.createInflateRaw());
  steps.push(limit, fs.createWriteStream(dest, { flags: "wx" }));
  try {
    await pipeline(...steps);
  } catch (err) {
    await fsp.unlink(dest).catch(() => {});
    throw new Error(/bigger than the zip/.test(err.message) ? err.message : "it couldn't be unpacked (the zip may be damaged)");
  }
  if (written !== entry.size || (canCrc && (crc >>> 0) !== (entry.crc >>> 0))) {
    await fsp.unlink(dest).catch(() => {});
    throw new Error("it didn't unpack correctly (the zip may be damaged)");
  }
}

module.exports = { listZip, extractEntry };
