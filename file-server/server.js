#!/usr/bin/env node
// FCS home file server: holds the cave photos and map files (GeoTIFFs,
// shapefiles, scanned cave maps) on the survey's own Ubuntu machine, so the
// website's hosting doesn't have to store them.
//
// It only does what the website tells it to:
//   - GET /f/<area>/<path>?e=..&s=..  sends one file to a browser, only with a
//     short-lived link the website signed after checking the member's login
//     (and logging the download). No link, a wrong link or an old link: 403.
//   - /api/...  lets the website list, upload and delete files, only with a
//     request signed with the shared secret (see signing.js).
//   - /up  takes a file straight from a member's browser, in pieces, only
//     with an upload ticket the website signed for that one file. The file
//     never passes through the website's hosting.
// Every uploaded file is virus-scanned with ClamAV before it's stored
// (virus-scan.js); an infected file is deleted.
// Nothing else is served. No libraries needed: plain Node.js 20 or newer.
//
// Settings (environment variables, e.g. from /etc/fcs-files.env):
//   FILE_SERVER_SECRET  required; the same value as on the website
//   SITE_ORIGIN         required; the website's address, e.g. https://example.org
//   PICTURES_DIR        folder for cave photos
//   MAPS_DIR            folder for maps (geotiff/, shapefiles/, cavemaps/ inside)
//   HOST, PORT          where to listen (default 127.0.0.1:8787 - only this
//                       machine; Cloudflare Tunnel connects to it locally)
//   MAX_UPLOAD_MB       largest file the website itself may send (default 250);
//                       browser uploads are limited by their ticket instead
//   VIRUS_SCAN          clamdscan (default), clamscan, or off (tests only)
"use strict";
const http = require("http");
const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const signing = require("./signing");
const { createScanner } = require("./virus-scan");
// Recognises attacks in a request (shared with the website: installed here
// as attack-detect.js; in the repository it's lib/attack-detect.js)
let attackDetect = null;
for (const where of ["./attack-detect", "../lib/attack-detect"]) {
  try { attackDetect = require(where); break; } catch { /* try the next */ }
}

// What a file's first bytes must look like for its name, so a file can't
// pass itself off as a photo or map it isn't
const IMAGE_MAGIC = [
  { exts: [".jpg", ".jpeg"], test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { exts: [".png"], test: (b) => b.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { exts: [".gif"], test: (b) => /^GIF8[79]a/.test(b.slice(0, 6).toString("latin1")) },
  { exts: [".webp"], test: (b) => b.slice(0, 4).toString("latin1") === "RIFF" && b.slice(8, 12).toString("latin1") === "WEBP" },
];
const isTiff = (b) => ["49492a00", "4d4d002a", "49492b00", "4d4d002b"].includes(b.slice(0, 4).toString("hex"));

// Never store a video, whatever its name says
let videoCheck = null;
try { videoCheck = require("./video-check"); } catch { /* an older install without it */ }
let usageInfo = null;
try { usageInfo = require("./usage"); } catch { /* an older install without it */ }

// Which map files go where, and zips full of maps (older installs may not
// have these yet; then maps are stored as they come, as before)
let mapFiles = null;
let zipUnpack = null;
try { mapFiles = require("./map-files"); zipUnpack = require("./zip-unpack"); } catch { /* older install */ }

function contentMatchesName(check, rel, head) {
  const ext = path.extname(rel).toLowerCase();
  if (check === "image") return IMAGE_MAGIC.some((m) => m.exts.includes(ext) && m.test(head));
  if (mapFiles) return mapFiles.contentLooksRight(rel, head);
  if (ext === ".tif" || ext === ".tiff") return isTiff(head);
  return true;
}

async function readHead(file) {
  const fh = await fsp.open(file, "r");
  try {
    const buf = Buffer.alloc(16);
    const { bytesRead } = await fh.read(buf, 0, 16, 0);
    return buf.slice(0, bytesRead);
  } finally {
    await fh.close();
  }
}

const CHUNK_MAX = 96 * 1024 * 1024; // each piece stays under Cloudflare's 100 MB request limit
const FREE_SPACE_MARGIN = 1024 * 1024 * 1024; // keep 1 GB free

const CONTENT_TYPES = {
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".gif": "image/gif", ".webp": "image/webp",
  ".bmp": "image/bmp", ".tif": "image/tiff", ".tiff": "image/tiff", ".pdf": "application/pdf",
  ".zip": "application/zip", ".prj": "text/plain; charset=utf-8", ".cpg": "text/plain; charset=utf-8",
};

function createFileServer(options = {}) {
  const secret = options.secret;
  const siteOrigin = String(options.siteOrigin || "").replace(/\/+$/, "");
  const roots = { pictures: path.resolve(options.picturesDir), maps: path.resolve(options.mapsDir) };
  const maxUpload = (options.maxUploadMb || 250) * 1024 * 1024;
  const log = options.log || ((...a) => console.log(new Date().toISOString(), ...a));
  const scanner = options.scanner || createScanner({ command: options.virusScan, stream: options.virusScanStream !== false });
  const healthFile = options.healthFile === undefined ? "/var/lib/fcs-health/status.json" : options.healthFile;
  // The updater (fcs-update.path / fcs-update.sh, run as root) watches this
  // folder: the website asks for an update by having this server write
  // "requested" there, and the updater writes how it went to status.json.
  // This server can only ask; the updater fetches the update from the
  // website itself, so nothing this server says is ever run.
  const updateDir = options.updateDir === undefined ? "/var/lib/fcs-files-update" : options.updateDir;
  // The USB backup (backup.js, run as root by fcs-backup.path) works the same
  // way: this server leaves request.json (or "stop") in backupDir, and the
  // backup writes how it's going to backupStatusFile, in a folder only root
  // can write. It only ever acts on the few requests it knows.
  const backupDir = options.backupDir === undefined ? "/var/lib/fcs-files-backup" : options.backupDir;
  const backupStatusFile = options.backupStatusFile === undefined ? "/var/lib/fcs-backup/status.json" : options.backupStatusFile;
  if (!signing.checkSecret(secret)) throw new Error("FILE_SERVER_SECRET must be at least 32 characters.");
  if (!/^https?:\/\/[^/]+$/.test(siteOrigin)) throw new Error("SITE_ORIGIN must be the website's address, like https://example.org");
  for (const dir of Object.values(roots)) fs.mkdirSync(dir, { recursive: true });

  const seenNonces = new Map(); // nonce -> time seen, so a signed request can't be sent twice
  setInterval(() => {
    const cutoff = Date.now() - 2 * signing.API_WINDOW_SECONDS * 1000;
    for (const [n, t] of seenNonces) if (t < cutoff) seenNonces.delete(n);
  }, 60 * 1000).unref();

  // Unfinished browser uploads untouched for two days are removed
  setInterval(() => cleanPartials().catch(() => {}), 60 * 60 * 1000).unref();
  async function cleanPartials() {
    const cutoff = Date.now() - 48 * 3600 * 1000;
    for (const area of signing.AREAS) {
      const dir = path.join(roots[area], ".partial");
      let names = [];
      try { names = await fsp.readdir(dir); } catch { continue; }
      for (const n of names) {
        try {
          const st = await fsp.stat(path.join(dir, n));
          if (st.mtimeMs < cutoff) await fsp.unlink(path.join(dir, n));
        } catch { /* gone */ }
      }
    }
  }

  // Scans a finished upload and checks its content matches its name. Returns
  // null if it may be stored, or [status, message] to refuse it. A refused
  // file is deleted.
  // Viruses found lately, for the website's Security Alerts (it asks for
  // them with GET /api/virus-finds). Kept in memory: the website asks every
  // few minutes, and each find is in this server's log as well.
  const virusFinds = [];

  // Attacks on this server, for the website's Security Alerts (it collects
  // them with GET /api/security-finds, with the virus finds). At most 30 an
  // hour from one address are kept, 500 in all.
  const securityFinds = [];
  const findsPerIp = new Map(); // ip -> { hour, count }
  const clientIp = (req) => String(req.headers["cf-connecting-ip"] || req.socket.remoteAddress || "").replace(/^::ffff:/, "").slice(0, 60);
  function noteAttack(req, url, category, sample, extra = {}) {
    req.fcsAttack = true;
    const ip = clientIp(req);
    const hour = Math.floor(Date.now() / 3600000);
    const r = findsPerIp.get(ip);
    const rate = r && r.hour === hour ? r : { hour, count: 0 };
    findsPerIp.set(ip, rate);
    if (findsPerIp.size > 5000) findsPerIp.delete(findsPerIp.keys().next().value);
    if (++rate.count > 30) return;
    const address = (url.pathname + url.search).replace(/([?&])s=[^&]*/g, "$1s=[removed]").slice(0, 300);
    securityFinds.push({
      id: crypto.randomBytes(6).toString("hex"), at: Date.now(), ip, method: String(req.method).slice(0, 10), url: address,
      category, sample: String(sample).slice(0, 200), userAgent: String(req.headers["user-agent"] || "").slice(0, 200), ...extra,
    });
    if (securityFinds.length > 500) securityFinds.splice(0, securityFinds.length - 500);
    log(`security: ${category} from ${ip}: ${req.method} ${address}`);
  }
  const BLOCK = new Set(["sqli", "xss", "traversal", "command", "template", "nosql"]);
  async function vet(file, area, rel, check, who = {}) {
    let head;
    try { head = await readHead(file); } catch { head = Buffer.alloc(0); }
    if (videoCheck && (videoCheck.isVideoName(rel) || videoCheck.isVideoBytes(head))) {
      await fsp.unlink(file).catch(() => {});
      log(`refused ${area}/${rel}: it's a video`);
      return [415, videoCheck.VIDEO_MESSAGE];
    }
    if (!contentMatchesName(check, rel, head)) {
      await fsp.unlink(file).catch(() => {});
      log(`refused ${area}/${rel}: content doesn't match its file type`);
      return [415, check === "image"
        ? "That file isn't really a JPEG, PNG, GIF or WebP image."
        : "That file isn't really the kind of file its name says."];
    }
    const result = await scanner.scan(file);
    if (result.clean) return null;
    await fsp.unlink(file).catch(() => {});
    if (result.virus) {
      log(`VIRUS FOUND in upload ${area}/${rel}: ${result.virus} - deleted`);
      virusFinds.push({ id: crypto.randomBytes(6).toString("hex"), at: Date.now(), area, file: path.basename(rel), virus: String(result.virus).slice(0, 200), userId: who.userId || null, ip: who.ip || null });
      if (virusFinds.length > 200) virusFinds.splice(0, virusFinds.length - 200);
      return [422, `The virus scanner found ${result.virus} in this file, so it was deleted and not stored.`];
    }
    log(`virus scan failed for ${area}/${rel}: ${result.error}`);
    return [503, `${result.error} The file wasn't stored. Please tell the webmaster.`];
  }

  // The real file for an area + path, or null if it would fall outside the area
  function resolve(area, rel) {
    const clean = signing.cleanPath(rel);
    if (!signing.isArea(area) || !clean) return null;
    const full = path.resolve(roots[area], clean);
    return full.startsWith(roots[area] + path.sep) ? full : null;
  }

  function send(res, status, body, headers = {}) {
    const text = typeof body === "string" ? body : JSON.stringify(body);
    res.writeHead(status, {
      "Content-Type": typeof body === "string" ? "text/plain; charset=utf-8" : "application/json",
      "Content-Length": Buffer.byteLength(text),
      "Cache-Control": "no-store",
      ...headers,
    });
    res.end(text);
  }

  // A request logged as an attack, opened like a page in a browser, gets
  // the website's "you didn't say the magic word" screen, the same as an
  // attack on the website. Anything else (a script, the website's own
  // calls, an image that didn't load) gets the plain refusal.
  function refuse(req, res, status, body, headers = {}) {
    const asPage = (req.method === "GET" || req.method === "HEAD") && /text\/html/.test(String(req.headers.accept || ""));
    if (req.fcsAttack && asPage) {
      req.resume();
      return send(res, 302, "", { Location: `${siteOrigin}/security-lockout?mode=attack&from=files` });
    }
    return send(res, status, body, headers);
  }

  function corsHeaders(req) {
    if (req.headers.origin !== siteOrigin) return {};
    return {
      "Access-Control-Allow-Origin": siteOrigin,
      "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges, Content-Disposition",
    };
  }

  // ---- GET /f/<area>/<path> (browsers, with a signed link) ----
  async function serveFile(req, res, url) {
    const parts = url.pathname.split("/").slice(2); // ["", "f", area, ...]
    const area = parts.shift();
    let rel;
    try { rel = parts.map(decodeURIComponent).join("/"); } catch { return send(res, 404, "Not found"); }
    const download = url.searchParams.get("d") === "1";
    const cors = corsHeaders(req);
    if (!signing.isArea(area) || !signing.cleanPath(rel) ||
        !signing.verifyLink(secret, area, rel, url.searchParams.get("e"), download, url.searchParams.get("s"))) {
      // An expired link is normal; one that was never signed isn't
      if (!(signing.isArea(area) && signing.cleanPath(rel) && signing.linkWasSigned(secret, area, rel, url.searchParams.get("e"), download, url.searchParams.get("s")))) {
        noteAttack(req, url, "forged", url.searchParams.get("s") ? "a download link with a made-up or altered signature" : "a download link without a signature");
      }
      return refuse(req, res, 403, "This link has expired or isn't valid. Open the file from the website again.", cors);
    }
    const full = resolve(area, rel);
    let st;
    try { st = full && (await fsp.stat(full)); } catch { st = null; }
    if (!st || !st.isFile()) return send(res, 404, "Not found", cors);

    const ext = path.extname(full).toLowerCase();
    const type = CONTENT_TYPES[ext] || "application/octet-stream";
    const name = path.basename(full);
    const headers = {
      ...cors,
      "Content-Type": type,
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, max-age=300",
      "Last-Modified": st.mtime.toUTCString(),
      // Files are shown as files, never run as a page on this address
      "Content-Security-Policy": ext === ".pdf"
        ? `frame-ancestors ${siteOrigin}`
        : `default-src 'none'; frame-ancestors ${siteOrigin}; sandbox`,
      "Cross-Origin-Resource-Policy": "cross-origin",
    };
    if (download) {
      headers["Content-Disposition"] = `attachment; filename="${name.replace(/[^\w.-]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`;
    }

    let start = 0;
    let end = st.size - 1;
    let status = 200;
    const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ""));
    if (range && (range[1] || range[2]) && st.size > 0) {
      if (range[1]) {
        start = Number(range[1]);
        if (range[2]) end = Math.min(Number(range[2]), st.size - 1);
      } else {
        start = Math.max(0, st.size - Number(range[2]));
      }
      if (start > end || start >= st.size) {
        return send(res, 416, "Range not satisfiable", { ...cors, "Content-Range": `bytes */${st.size}` });
      }
      status = 206;
      headers["Content-Range"] = `bytes ${start}-${end}/${st.size}`;
    }
    headers["Content-Length"] = st.size === 0 ? 0 : end - start + 1;
    res.writeHead(status, headers);
    if (req.method === "HEAD" || st.size === 0) return res.end();
    const stream = fs.createReadStream(full, { start, end });
    stream.on("error", () => res.destroy());
    stream.pipe(res);
  }

  // ---- Addresses the website refuses (it sends the list: POST /api/blocked)
  // An address caught at one of the website's traps is refused here too, so
  // a scanner the website has blocked can't carry on here instead.
  let blockedUntil = new Map(); // address (signing.addressKey) -> ms
  const MAX_BLOCK_MS = 7 * 24 * 60 * 60 * 1000;
  function isBlocked(req) {
    if (typeof signing.addressKey !== "function") return false;
    const until = blockedUntil.get(signing.addressKey(clientIp(req)));
    return !!until && until > Date.now();
  }
  function readSmallBody(req, limit) {
    return new Promise((ok, fail) => {
      const parts = [];
      let size = 0;
      req.on("data", (c) => { size += c.length; if (size > limit) { fail(new Error("too big")); req.destroy(); } else parts.push(c); });
      req.on("end", () => ok(Buffer.concat(parts)));
      req.on("error", fail);
    });
  }

  // ---- /api/... (the website, with a signed request) ----
  function checkApiSignature(req, url) {
    const time = Number(req.headers["x-fcs-time"]);
    const nonce = String(req.headers["x-fcs-nonce"] || "");
    const bodyHash = String(req.headers["x-fcs-body-sha256"] || "");
    const sig = String(req.headers["x-fcs-signature"] || "");
    if (!Number.isInteger(time) || Math.abs(Date.now() / 1000 - time) > signing.API_WINDOW_SECONDS) return false;
    if (!/^[a-f0-9]{32}$/.test(nonce) || seenNonces.has(nonce) || !/^[a-f0-9]{64}$/.test(bodyHash)) return false;
    const expected = signing.apiSignature(secret, req.method, url.pathname + url.search, String(time), nonce, bodyHash);
    if (!signing.safeEqual(sig, expected)) return false;
    seenNonces.set(nonce, Date.now());
    return true;
  }

  async function listFiles(area, dir) {
    const base = dir ? resolve(area, dir) : roots[area];
    if (!base) return null;
    let names;
    try { names = await fsp.readdir(base, { withFileTypes: true }); } catch { return []; }
    const out = [];
    for (const d of names) {
      if (!d.isFile() || d.name.startsWith(".")) continue;
      try {
        const st = await fsp.stat(path.join(base, d.name));
        out.push({ name: d.name, size: st.size, mtime: st.mtime, birthtime: st.birthtime });
      } catch { /* removed meanwhile */ }
    }
    return out;
  }

  // { files, bytes } and, with usage.js, the breakdown by folder, kind of
  // file, biggest files and leftover hidden files
  async function usage(area) {
    if (usageInfo) return usageInfo.areaUsage(roots[area]);
    let files = 0;
    let bytes = 0;
    async function walk(dir, depth) {
      let entries;
      try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const d of entries) {
        if (d.name.startsWith(".")) continue;
        const p = path.join(dir, d.name);
        if (d.isDirectory() && depth < 3) await walk(p, depth + 1);
        else if (d.isFile()) { files++; try { bytes += (await fsp.stat(p)).size; } catch { /* gone */ } }
      }
    }
    await walk(roots[area], 0);
    return { files, bytes };
  }

  async function receiveUpload(req, res, area, rel, overwrite) {
    const full = resolve(area, rel);
    if (!full) return send(res, 400, { error: "Bad file name." });
    const declared = Number(req.headers["content-length"]);
    if (!Number.isFinite(declared) || declared > maxUpload) return send(res, 413, { error: "File too large." });
    if (!overwrite && fs.existsSync(full)) return send(res, 409, { error: "A file with that name already exists." });
    await fsp.mkdir(path.dirname(full), { recursive: true });
    const tmp = path.join(path.dirname(full), `.upload-${crypto.randomBytes(8).toString("hex")}`);
    const hash = crypto.createHash("sha256");
    let received = 0;
    const out = fs.createWriteStream(tmp, { flags: "wx" });
    const cleanup = () => fsp.unlink(tmp).catch(() => {});
    try {
      await new Promise((resolveP, rejectP) => {
        req.on("data", (chunk) => {
          received += chunk.length;
          if (received > maxUpload) { req.destroy(); rejectP(new Error("too large")); return; }
          hash.update(chunk);
          if (!out.write(chunk)) { req.pause(); out.once("drain", () => req.resume()); }
        });
        req.on("end", () => out.end(resolveP));
        req.on("error", rejectP);
        out.on("error", rejectP);
      });
    } catch {
      out.destroy();
      await cleanup();
      return send(res, 400, { error: "Upload failed." });
    }
    if (hash.digest("hex") !== req.headers["x-fcs-body-sha256"] || received !== declared) {
      await cleanup();
      return send(res, 400, { error: "The file didn't arrive intact." });
    }
    const refused = await vet(tmp, area, rel, area === "pictures" ? "image" : "map");
    if (refused) return send(res, refused[0], { error: refused[1] });
    try {
      if (overwrite) await fsp.rename(tmp, full);
      else { await fsp.link(tmp, full); await cleanup(); } // fails if the name was taken meanwhile
    } catch (err) {
      await cleanup();
      if (err.code === "EEXIST") return send(res, 409, { error: "A file with that name already exists." });
      throw err;
    }
    log(`stored ${area}/${rel} (${received} bytes)`);
    return send(res, 201, { stored: true, size: received });
  }

  // ---- /up (a member's browser, with an upload ticket) ----
  // GET tells the browser how much has arrived, so a broken upload can carry
  // on from there. PUT ?offset=N adds the next piece; the last piece
  // finishes the file: checked, virus-scanned, then put in place.
  const uploading = new Set();
  async function handleDirectUpload(req, res, url) {
    const cors = corsHeaders(req);
    if (req.method === "OPTIONS") {
      return send(res, 204, "", cors["Access-Control-Allow-Origin"] ? {
        ...cors,
        "Access-Control-Allow-Methods": "GET, PUT",
        "Access-Control-Allow-Headers": "X-FCS-Upload, Content-Type",
        "Access-Control-Max-Age": "600",
      } : {});
    }
    const t = signing.readUploadTicket(secret, String(req.headers["x-fcs-upload"] || ""));
    const full = t && resolve(t.area, t.rel);
    if (!t || !full) {
      const given = String(req.headers["x-fcs-upload"] || "");
      if (!signing.uploadTicketWasSigned(secret, given)) {
        noteAttack(req, url, given ? "forged" : "probe", given ? "an upload with a made-up or altered permission" : "an upload without the website's permission");
      }
      req.resume();
      return send(res, 403, { error: "This upload's permission has expired or isn't valid. Start the upload again from the website." }, cors);
    }
    const dir = path.join(roots[t.area], ".partial");
    const part = path.join(dir, t.id);
    const resultFile = path.join(dir, `${t.id}.result`);
    let have = 0;
    try { have = (await fsp.stat(part)).size; } catch { have = 0; }
    // How a finished upload ended: { done: true } or { status, error }
    const readResult = async () => { try { return JSON.parse(await fsp.readFile(resultFile, "utf8")); } catch { return null; } };
    const scanning = () => uploading.has(t.id) && have === t.size;

    if (req.method === "GET") {
      const result = await readResult();
      if (result && result.done) return send(res, 200, { received: t.size, done: true }, cors);
      if (result) return send(res, result.status || 400, { error: result.error, received: 0 }, cors);
      return send(res, 200, { received: have, done: false, scanning: scanning(), unpacking: unpackProgress.get(t.id) || null }, cors);
    }
    if (req.method !== "PUT") { req.resume(); return send(res, 405, { error: "Method not allowed." }, cors); }
    const earlier = await readResult();
    if (earlier) { req.resume(); return send(res, earlier.done ? 200 : earlier.status || 400, earlier.done ? { received: t.size, done: true } : { error: earlier.error }, cors); }
    if (uploading.has(t.id)) { req.resume(); return send(res, 409, { error: "This file is already being sent.", received: have, scanning: scanning() }, cors); }

    const offset = Number(url.searchParams.get("offset"));
    const declared = Number(req.headers["content-length"]);
    if (offset !== have) { req.resume(); return send(res, 409, { error: "Out of step.", received: have }, cors); }
    if (!Number.isInteger(declared) || declared < 1 || declared > CHUNK_MAX || offset + declared > t.size) {
      req.resume();
      return send(res, 400, { error: "That piece of the file is the wrong size." }, cors);
    }
    if (offset === 0) {
      if (fs.existsSync(full)) { req.resume(); return send(res, 409, { error: "A file with that name already exists." }, cors); }
      try {
        const s = await fsp.statfs(roots[t.area]);
        if (s.bavail * s.bsize < t.size + FREE_SPACE_MARGIN) {
          req.resume();
          log(`refused ${t.area}/${t.rel}: not enough free space for ${t.size} bytes`);
          return send(res, 507, { error: "The data server doesn't have enough free space for this file. Please tell the webmaster." }, cors);
        }
      } catch { /* older Node: no free-space check */ }
    }

    uploading.add(t.id);
    let finishing = false;
    try {
      await fsp.mkdir(dir, { recursive: true });
      let received = 0;
      const out = fs.createWriteStream(part, { flags: "a" });
      try {
        await new Promise((resolveP, rejectP) => {
          req.on("data", (chunk) => {
            received += chunk.length;
            if (received > declared) { req.destroy(); rejectP(new Error("too much")); return; }
            if (!out.write(chunk)) { req.pause(); out.once("drain", () => req.resume()); }
          });
          req.on("end", () => out.end(resolveP));
          req.on("aborted", () => rejectP(new Error("aborted")));
          req.on("error", rejectP);
          out.on("error", rejectP);
        });
      } catch {
        out.destroy();
        await fsp.truncate(part, offset).catch(() => {});
        if (!res.headersSent && !res.destroyed) send(res, 400, { error: "That piece didn't arrive. Trying again should work.", received: offset }, cors);
        return;
      }
      if (received !== declared) {
        await fsp.truncate(part, offset).catch(() => {});
        return send(res, 400, { error: "That piece didn't arrive whole.", received: offset }, cors);
      }
      const now = offset + received;
      if (now < t.size) return send(res, 200, { received: now, done: false }, cors);

      // The whole file is here. Checking and scanning a big file can take
      // minutes, longer than Cloudflare keeps a request open, so the browser
      // is answered now and asks (GET) until it's finished.
      finishing = true;
      send(res, 202, { received: t.size, done: false, scanning: true }, cors);
      // (behind the Cloudflare Tunnel the sender's address is in this header;
      // only used to describe a virus find, never to allow anything)
      t.ip = String(req.headers["cf-connecting-ip"] || req.socket.remoteAddress || "").slice(0, 60);
      finishUpload(t, part, full, resultFile).finally(() => uploading.delete(t.id));
    } finally {
      if (!finishing) uploading.delete(t.id);
    }
  }

  // Moves a checked file into place, without ever replacing one
  async function putInPlace(from, to) {
    await fsp.mkdir(path.dirname(to), { recursive: true });
    try {
      await fsp.link(from, to); // fails if the name was taken meanwhile
    } catch (err) {
      if (err.code !== "EXDEV") throw err;
      await fsp.copyFile(from, to, fs.constants.COPYFILE_EXCL);
    }
    await fsp.unlink(from).catch(() => {});
  }

  // A .tif without map coordinates is a scanned map, not one for the
  // interactive map: it goes to the collection
  async function sortedMapRel(file, rel) {
    if (!mapFiles || !/^geotiff\//.test(rel) || await mapFiles.tiffIsGeo(file)) return rel;
    return `cavemaps/${path.posix.basename(rel)}`;
  }

  // A zip of maps: each file in it is checked and virus-scanned like an
  // upload of its own, then filed where its kind goes
  const unpackProgress = new Map(); // upload id -> { done, total }
  async function unpackZip(t, part, record) {
    let entries;
    try {
      entries = await zipUnpack.listZip(part);
    } catch (err) {
      await fsp.unlink(part).catch(() => {});
      return record({ status: 400, error: `That zip couldn't be opened: ${err.message}.` });
    }
    const plan = mapFiles.planZip(entries);
    if (plan.keep) return null; // just one shapefile: kept whole
    if (plan.items.length === 0) {
      await fsp.unlink(part).catch(() => {});
      return record({ status: 400, error: "That zip has no cave map files in it.", skipped: plan.skipped.slice(0, 500) });
    }
    try {
      const s = await fsp.statfs(roots.maps);
      if (s.bavail * s.bsize < plan.bytes + FREE_SPACE_MARGIN) {
        await fsp.unlink(part).catch(() => {});
        log(`refused to unpack ${t.rel}: not enough free space for ${plan.bytes} bytes`);
        return record({ status: 507, error: "The data server doesn't have enough free space to unpack this zip. Please tell the webmaster." });
      }
    } catch { /* older Node: no free-space check */ }
    const stored = [];
    const skipped = [...plan.skipped];
    const dir = path.join(roots.maps, ".partial");
    unpackProgress.set(t.id, { done: 0, total: plan.items.length });
    try {
      for (let i = 0; i < plan.items.length; i++) {
        const { entry, name } = plan.items[i];
        let rel = plan.items[i].rel;
        const tmp = path.join(dir, `${t.id}-${i}`);
        try {
          await fsp.rm(tmp, { force: true });
          await zipUnpack.extractEntry(part, entry, tmp);
          const refused = await vet(tmp, "maps", rel, "map", { userId: t.u, ip: t.ip });
          if (refused) { skipped.push({ name, reason: refused[1] }); continue; }
          rel = await sortedMapRel(tmp, rel);
          const full = resolve("maps", rel);
          if (!full) { skipped.push({ name, reason: "its name can't be used" }); continue; }
          try {
            await putInPlace(tmp, full);
          } catch (err) {
            if (err.code === "EEXIST") { skipped.push({ name, reason: "a map file with that name is already on the site" }); continue; }
            throw err;
          }
          stored.push(rel);
        } catch (err) {
          skipped.push({ name, reason: err.message || "it couldn't be unpacked" });
        } finally {
          await fsp.rm(tmp, { force: true }).catch(() => {});
          unpackProgress.set(t.id, { done: i + 1, total: plan.items.length });
        }
      }
    } finally {
      unpackProgress.delete(t.id);
      await fsp.unlink(part).catch(() => {});
    }
    log(`unpacked ${t.rel}: ${stored.length} map file(s) stored, ${skipped.length} skipped`);
    return record({ done: true, unpacked: true, stored, skipped: skipped.slice(0, 2000) });
  }

  async function finishUpload(t, part, full, resultFile) {
    const record = (result) => fsp.writeFile(resultFile, JSON.stringify(result)).catch(() => {});
    try {
      const refused = await vet(part, t.area, t.rel, t.check, { userId: t.u, ip: t.ip });
      if (refused) return record({ status: refused[0], error: refused[1] });
      if (t.area === "maps" && mapFiles && zipUnpack && t.x && /\.zip$/i.test(t.rel)) {
        const done = await unpackZip(t, part, record);
        if (done !== null) return done;
      }
      let rel = t.rel;
      if (t.area === "maps") {
        rel = await sortedMapRel(part, t.rel);
        full = resolve("maps", rel) || full;
      }
      try {
        await putInPlace(part, full);
      } catch (err) {
        if (err.code === "EEXIST") {
          await fsp.unlink(part).catch(() => {});
          return record({ status: 409, error: "A file with that name already exists." });
        }
        throw err;
      }
      log(`stored ${t.area}/${rel} (${t.size} bytes, from a browser upload${scanner.enabled ? ", virus-scanned" : ""})`);
      return record({ done: true, stored: [rel] });
    } catch (err) {
      log(`couldn't finish upload ${t.area}/${t.rel}: ${err.message}`);
      await fsp.unlink(part).catch(() => {});
      return record({ status: 500, error: "The data server couldn't store the file." });
    }
  }

  // The management part's real addresses (method and path)
  const API_ACTIONS = new Set(["POST /api/blocked", "GET /api/health", "POST /api/request-update", "GET /api/usage", "GET /api/security-finds", "GET /api/backup", "POST /api/backup",
    "GET /api/virus-finds", "GET /api/upload-result", "GET /api/list", "GET /api/stat", "PUT /api/file", "POST /api/rename", "DELETE /api/file"]);

  async function handleApi(req, res, url) {
    if (!checkApiSignature(req, url)) {
      // Only the website can sign these. (A right signature outside the
      // time window is the clocks disagreeing, not an attack.)
      const t = Number(req.headers["x-fcs-time"]);
      const nonce = String(req.headers["x-fcs-nonce"] || "");
      const rightSig = Number.isInteger(t) && signing.safeEqual(String(req.headers["x-fcs-signature"] || ""),
        signing.apiSignature(secret, req.method, url.pathname + url.search, String(t), nonce, String(req.headers["x-fcs-body-sha256"] || "")));
      // A request that tries to sign itself, or that goes to one of the
      // real management addresses, is someone trying to pass for the
      // website. A bare guess at an address that isn't there (/api/.env,
      // /api/config.json), or at the generic /api/health, is a scanner
      // trying its list on every site: logged, but not urgent.
      const triedToSign = ["x-fcs-signature", "x-fcs-time", "x-fcs-nonce"].some((h) => req.headers[h] !== undefined);
      const realAction = API_ACTIONS.has(`${req.method} ${url.pathname}`) && url.pathname !== "/api/health";
      if (!rightSig && (triedToSign || realAction)) noteAttack(req, url, "forged", "a request to the management part (upload/list/delete) not signed by the website", { urgent: true });
      else if (!rightSig) noteAttack(req, url, "probe", "a guess at an address in the management part that isn't there (a scanner, nothing was run)");
      else if (seenNonces.has(nonce)) noteAttack(req, url, "forged", "a copy of an earlier request from the website, sent again", { urgent: true });
      else log(`refused a website request: the clocks differ by ${Math.round(Date.now() / 1000 - t)} s`);
      req.resume();
      return refuse(req, res, 403, { error: "Not allowed." });
    }
    const area = url.searchParams.get("area");
    const op = url.pathname;
    if (op === "/api/blocked" && req.method === "POST") {
      let body;
      try { body = await readSmallBody(req, 512 * 1024); } catch { return send(res, 413, { error: "Too big." }); }
      if (signing.sha256(body) !== req.headers["x-fcs-body-sha256"]) return send(res, 400, { error: "The list didn't arrive whole." });
      let list;
      try { list = JSON.parse(body.toString("utf8")).blocked; } catch { list = null; }
      if (!Array.isArray(list)) return send(res, 400, { error: "Bad list." });
      const now = Date.now();
      const next = new Map();
      for (const b of list.slice(0, 5000)) {
        if (!b || typeof b.address !== "string" || b.address.length > 60 || !Number.isFinite(b.until)) continue;
        if (b.until > now) next.set(b.address, Math.min(b.until, now + MAX_BLOCK_MS));
      }
      blockedUntil = next;
      return send(res, 200, { ok: true, blocked: next.size });
    }
    if (op === "/api/health" && req.method === "GET") {
      let free = null;
      let total = null;
      try { const s = await fsp.statfs(roots.maps); free = s.bavail * s.bsize; total = s.blocks * s.bsize; } catch { /* older Node */ }
      // What health-check.js (run by fcs-health.timer) last found, if anything
      let checks = null;
      if (healthFile) {
        try { checks = JSON.parse(await fsp.readFile(healthFile, "utf8")); } catch { checks = null; }
      }
      let update = null;
      if (updateDir) {
        try { update = JSON.parse(await fsp.readFile(path.join(updateDir, "status.json"), "utf8")); } catch { update = null; }
        if (!update) {
          try { await fsp.access(path.join(updateDir, "requested")); update = { state: "requested" }; } catch { /* none */ }
        }
      }
      let updater = false;
      if (updateDir) { try { await fsp.access(updateDir, fs.constants.W_OK); updater = true; } catch { updater = false; } }
      return send(res, 200, { ok: true, freeBytes: free, totalBytes: total, virusScan: scanner.name, checks, update, updater });
    }
    if (op === "/api/request-update" && req.method === "POST") {
      req.resume();
      if (!updateDir) return send(res, 501, { error: "Updating from the website isn't set up on this server." });
      try {
        await fsp.writeFile(path.join(updateDir, "requested"), new Date().toISOString() + "\n");
        // the old result goes, so the website shows this update's
        await fsp.rm(path.join(updateDir, "status.json"), { force: true }).catch(() => {});
      } catch {
        return send(res, 501, { error: "This server's updater isn't installed yet. Run the setup by hand once more (a new code from the website); after that the Update button works." });
      }
      log("the website asked for an update");
      return send(res, 202, { requested: true });
    }
    if (op === "/api/backup" && req.method === "GET") {
      let status = null;
      if (backupStatusFile) { try { status = JSON.parse(await fsp.readFile(backupStatusFile, "utf8")); } catch { status = null; } }
      let installed = false;
      if (backupDir) { try { await fsp.access(backupDir, fs.constants.W_OK); installed = true; } catch { installed = false; } }
      let pending = null;
      if (installed) { try { pending = JSON.parse(await fsp.readFile(path.join(backupDir, "request.json"), "utf8")).action || null; } catch { pending = null; } }
      return send(res, 200, { installed, pending, status });
    }
    if (op === "/api/backup" && req.method === "POST") {
      req.resume();
      if (!backupDir) return send(res, 501, { error: "Backing up from the website isn't set up on this server." });
      const action = url.searchParams.get("action");
      const write = async (name, text) => {
        try { await fsp.writeFile(path.join(backupDir, name), text, { mode: 0o640 }); return true; } catch { return false; }
      };
      let request;
      if (action === "scan" || action === "backup") request = { action };
      else if (action === "prepare") {
        const device = url.searchParams.get("device") || "";
        const serial = url.searchParams.get("serial") || "";
        const size = url.searchParams.get("size") || "";
        if (!/^\/dev\/(sd[a-z]{1,2}|nvme\d{1,2}n\d{1,2})$/.test(device) || !/^[A-Za-z0-9 ._:-]{0,60}$/.test(serial) || !/^\d{1,16}$/.test(size)) {
          return send(res, 400, { error: "That isn't a USB stick this server listed." });
        }
        request = { action, device, serial, size };
      } else if (action === "stop") {
        if (!(await write("stop", new Date().toISOString() + "\n"))) return send(res, 501, { error: "This server's backup isn't installed yet: press Update Home Server first." });
        log("the website asked to stop the backup");
        return send(res, 202, { requested: true });
      } else return send(res, 400, { error: "Unknown backup request." });
      try { await fsp.access(path.join(backupDir, "request.json")); return send(res, 409, { error: "The server hasn't picked up the last request yet; wait a few seconds." }); } catch { /* free */ }
      if (!(await write("request.json", JSON.stringify(request)))) {
        return send(res, 501, { error: "This server's backup isn't installed yet: press Update Home Server first." });
      }
      log(`the website asked the backup to ${action}`);
      return send(res, 202, { requested: true });
    }
    if (op === "/api/usage" && req.method === "GET") {
      return send(res, 200, { pictures: await usage("pictures"), maps: await usage("maps") });
    }
    if (op === "/api/security-finds" && req.method === "GET") {
      const since = Number(url.searchParams.get("since")) || 0;
      return send(res, 200, securityFinds.filter((f) => f.at > since));
    }
    if (op === "/api/virus-finds" && req.method === "GET") {
      const since = Number(url.searchParams.get("since")) || 0;
      return send(res, 200, virusFinds.filter((f) => f.at > since));
    }
    if (!signing.isArea(area)) { req.resume(); return send(res, 400, { error: "Unknown area." }); }
    // How a browser upload ended (which files a zip became, for one)
    if (op === "/api/upload-result" && req.method === "GET") {
      const id = url.searchParams.get("id") || "";
      if (!/^[a-f0-9]{32}$/.test(id)) return send(res, 400, { error: "Bad upload id." });
      try {
        return send(res, 200, JSON.parse(await fsp.readFile(path.join(roots[area], ".partial", `${id}.result`), "utf8")));
      } catch {
        return send(res, 404, { error: "Not found." });
      }
    }
    if (op === "/api/list" && req.method === "GET") {
      const dir = url.searchParams.get("dir") || "";
      const files = await listFiles(area, dir);
      return files ? send(res, 200, files) : send(res, 400, { error: "Bad folder name." });
    }
    const rel = url.searchParams.get("path") || "";
    const full = resolve(area, rel);
    if (op === "/api/stat" && req.method === "GET") {
      try {
        const st = full && (await fsp.stat(full));
        if (st && st.isFile()) return send(res, 200, { size: st.size, mtime: st.mtime, birthtime: st.birthtime });
      } catch { /* not found */ }
      return send(res, 404, { error: "Not found." });
    }
    if (op === "/api/file" && req.method === "PUT") {
      return receiveUpload(req, res, area, rel, url.searchParams.get("overwrite") === "1");
    }
    // Rename (or move within the area); never replaces an existing file
    if (op === "/api/rename" && req.method === "POST") {
      req.resume();
      const to = resolve(area, url.searchParams.get("to") || "");
      if (!full || !to) return send(res, 400, { error: "Bad file name." });
      try {
        await fsp.mkdir(path.dirname(to), { recursive: true });
        await fsp.link(full, to);
        await fsp.unlink(full);
        log(`renamed ${area}/${rel} to ${url.searchParams.get("to")}`);
        return send(res, 200, { renamed: true });
      } catch (err) {
        if (err.code === "EEXIST") return send(res, 409, { error: "A file with that name already exists." });
        if (err.code === "ENOENT") return send(res, 404, { error: "Not found." });
        throw err;
      }
    }
    if (op === "/api/file" && req.method === "DELETE") {
      if (!full) return send(res, 400, { error: "Bad file name." });
      try {
        await fsp.unlink(full);
        log(`deleted ${area}/${rel}`);
        return send(res, 200, { deleted: true });
      } catch (err) {
        if (err.code === "ENOENT") return send(res, 404, { error: "Not found." });
        throw err;
      }
    }
    req.resume();
    return send(res, 404, { error: "Unknown request." });
  }

  return http.createServer(async (req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    let url;
    try { url = new URL(req.url, "http://files.local"); } catch { return send(res, 400, "Bad request"); }
    // An address the website has blocked is refused here too (not logged
    // again: the website already has it)
    if (!req.headers["x-fcs-signature"] && isBlocked(req)) {
      req.fcsAttack = true;
      req.resume();
      return refuse(req, res, 403, "Not allowed");
    }
    // (requests to /api/ are checked by their signature instead: only the
    // website can make them, and one it didn't sign is logged as forged)
    if (attackDetect && !url.pathname.startsWith("/api/")) {
      const found = attackDetect.scanRequestLine({ originalUrl: req.url, path: url.pathname, userAgent: req.headers["user-agent"] });
      if (found.length) {
        found.slice(0, 3).forEach((f) => noteAttack(req, url, f.category, `${f.field ? f.field + ": " : ""}${f.sample}`));
        if (found.some((f) => BLOCK.has(f.category))) { req.resume(); return refuse(req, res, 403, "Not allowed"); }
      }
    }
    try {
      if (url.pathname === "/healthz") return send(res, 200, "ok");
      if (url.pathname.startsWith("/f/")) {
        if (req.method === "OPTIONS") {
          const cors = corsHeaders(req);
          return send(res, 204, "", cors["Access-Control-Allow-Origin"] ? {
            ...cors,
            "Access-Control-Allow-Methods": "GET, HEAD",
            "Access-Control-Allow-Headers": "Authorization, Range",
            "Access-Control-Max-Age": "600",
          } : {});
        }
        if (req.method === "GET" || req.method === "HEAD") return await serveFile(req, res, url);
        return send(res, 405, "Method not allowed");
      }
      if (url.pathname.startsWith("/api/")) return await handleApi(req, res, url);
      if (url.pathname === "/up") return await handleDirectUpload(req, res, url);
      return refuse(req, res, 404, "Not found");
    } catch (err) {
      log("error:", err.message);
      if (!res.headersSent) send(res, 500, { error: "Something went wrong on the file server." });
      else res.destroy();
    }
  });
}

module.exports = { createFileServer };

if (require.main === module) {
  const env = process.env;
  let server;
  try {
    server = createFileServer({
      secret: env.FILE_SERVER_SECRET,
      siteOrigin: env.SITE_ORIGIN,
      picturesDir: env.PICTURES_DIR || path.join(__dirname, "storage", "cave-pictures"),
      mapsDir: env.MAPS_DIR || path.join(__dirname, "storage", "cave-maps"),
      maxUploadMb: parseInt(env.MAX_UPLOAD_MB || "250", 10),
      virusScan: env.VIRUS_SCAN || "clamdscan",
      virusScanStream: env.VIRUS_SCAN_FDPASS !== "1", // VIRUS_SCAN_FDPASS=1: hand the open file over instead
      healthFile: env.HEALTH_FILE || "/var/lib/fcs-health/status.json",
      updateDir: env.UPDATE_DIR || "/var/lib/fcs-files-update",
      backupDir: env.BACKUP_DIR || "/var/lib/fcs-files-backup",
      backupStatusFile: env.BACKUP_STATUS_FILE || "/var/lib/fcs-backup/status.json",
    });
  } catch (err) {
    console.error("FATAL:", err.message);
    process.exit(1);
  }
  const host = env.HOST || "127.0.0.1";
  const port = parseInt(env.PORT || "8787", 10);
  server.requestTimeout = 30 * 60 * 1000; // big uploads on slow connections
  server.listen(port, host, () => {
    console.log(`FCS file server listening on http://${host}:${port}`);
    if ((env.VIRUS_SCAN || "clamdscan") === "off") console.warn("WARNING: virus scanning is OFF (VIRUS_SCAN=off). Turn it on before members upload files.");
  });
}
