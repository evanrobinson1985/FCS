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
// Nothing else is served. No libraries needed: plain Node.js 20 or newer.
//
// Settings (environment variables, e.g. from /etc/fcs-files.env):
//   FILE_SERVER_SECRET  required; the same value as on the website
//   SITE_ORIGIN         required; the website's address, e.g. https://example.org
//   PICTURES_DIR        folder for cave photos
//   MAPS_DIR            folder for maps (geotiff/, shapefiles/, cavemaps/ inside)
//   HOST, PORT          where to listen (default 127.0.0.1:8787 - only this
//                       machine; Cloudflare Tunnel connects to it locally)
//   MAX_UPLOAD_MB       largest file the website may upload (default 250)
"use strict";
const http = require("http");
const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const signing = require("./signing");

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
  if (!signing.checkSecret(secret)) throw new Error("FILE_SERVER_SECRET must be at least 32 characters.");
  if (!/^https?:\/\/[^/]+$/.test(siteOrigin)) throw new Error("SITE_ORIGIN must be the website's address, like https://example.org");
  for (const dir of Object.values(roots)) fs.mkdirSync(dir, { recursive: true });

  const seenNonces = new Map(); // nonce -> time seen, so a signed request can't be sent twice
  setInterval(() => {
    const cutoff = Date.now() - 2 * signing.API_WINDOW_SECONDS * 1000;
    for (const [n, t] of seenNonces) if (t < cutoff) seenNonces.delete(n);
  }, 60 * 1000).unref();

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
      return send(res, 403, "This link has expired or isn't valid. Open the file from the website again.", cors);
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

  async function usage(area) {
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

  async function handleApi(req, res, url) {
    if (!checkApiSignature(req, url)) {
      req.resume();
      return send(res, 403, { error: "Not allowed." });
    }
    const area = url.searchParams.get("area");
    const op = url.pathname;
    if (op === "/api/health" && req.method === "GET") {
      let free = null;
      try { const s = await fsp.statfs(roots.maps); free = s.bavail * s.bsize; } catch { /* older Node */ }
      return send(res, 200, { ok: true, freeBytes: free });
    }
    if (op === "/api/usage" && req.method === "GET") {
      return send(res, 200, { pictures: await usage("pictures"), maps: await usage("maps") });
    }
    if (!signing.isArea(area)) { req.resume(); return send(res, 400, { error: "Unknown area." }); }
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
      return send(res, 404, "Not found");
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
    });
  } catch (err) {
    console.error("FATAL:", err.message);
    process.exit(1);
  }
  const host = env.HOST || "127.0.0.1";
  const port = parseInt(env.PORT || "8787", 10);
  server.requestTimeout = 30 * 60 * 1000; // big uploads on slow connections
  server.listen(port, host, () => console.log(`FCS file server listening on http://${host}:${port}`));
}
