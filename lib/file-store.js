// Where the large files live: cave photos ("pictures") and map files
// ("maps": geotiff/, shapefiles/, cavemaps/).
//
// - Local (the default): folders on this server, as before.
// - Remote (FILE_SERVER_URL and FILE_SERVER_SECRET set): the survey's own
//   file server (file-server/server.js), reached over HTTPS. This server
//   still checks every login and logs every download; it then sends the
//   browser to a short-lived signed link on the file server, and uploads,
//   lists and deletes there with signed requests.
//
// Every method is async and takes an area and a path inside it, checked by
// signing.cleanPath(), so a caller can't reach outside the two areas.
const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const signing = require("../file-server/signing");

class FileStoreUnavailable extends Error {}

function createLocalStore(dirs) {
  const roots = { pictures: path.resolve(dirs.pictures), maps: path.resolve(dirs.maps) };
  const resolve = (area, rel) => {
    const clean = signing.cleanPath(rel);
    if (!signing.isArea(area) || !clean) return null;
    const full = path.resolve(roots[area], clean);
    return full.startsWith(roots[area] + path.sep) ? full : null;
  };
  return {
    remote: false,
    async setBlocked() { return { local: true }; }, // (the website itself refuses them)
    invalidate() {},
    root: (area) => roots[area],
    pathFor: resolve,
    async list(area, dir = "") {
      const base = dir ? resolve(area, dir) : roots[area];
      if (!base) return [];
      let entries;
      try { entries = await fsp.readdir(base, { withFileTypes: true }); } catch { return []; }
      const out = [];
      for (const d of entries) {
        if (!d.isFile() || d.name.startsWith(".")) continue;
        try {
          const st = await fsp.stat(path.join(base, d.name));
          out.push({ name: d.name, size: st.size, mtime: st.mtime, birthtime: st.birthtime });
        } catch { /* removed meanwhile */ }
      }
      return out;
    },
    async virusFinds() { return []; }, // (scanned in server.js instead)
    async securityFinds() { return []; }, // (the website itself sees every request)
    async stat(area, rel) {
      const full = resolve(area, rel);
      try {
        const st = full && (await fsp.stat(full));
        return st && st.isFile() ? { size: st.size, mtime: st.mtime, birthtime: st.birthtime } : null;
      } catch { return null; }
    },
    // source: a Buffer, or { file: "/path/to/temp/file" } (moved into place)
    async write(area, rel, source, { overwrite = false } = {}) {
      const full = resolve(area, rel);
      if (!full) throw new Error("Bad file name.");
      await fsp.mkdir(path.dirname(full), { recursive: true });
      if (Buffer.isBuffer(source)) {
        await fsp.writeFile(full, source, { flag: overwrite ? "w" : "wx" });
      } else {
        if (!overwrite && fs.existsSync(full)) {
          const err = new Error("exists"); err.code = "EEXIST"; throw err;
        }
        try { await fsp.rename(source.file, full); } catch { await fsp.copyFile(source.file, full); await fsp.unlink(source.file).catch(() => {}); }
      }
    },
    // Renames a file; never replaces one (an error with code EEXIST)
    async rename(area, rel, to) {
      const from = resolve(area, rel), dest = resolve(area, to);
      if (!from || !dest) throw new Error("Bad file name.");
      await fsp.mkdir(path.dirname(dest), { recursive: true });
      await fsp.link(from, dest);
      await fsp.unlink(from);
    },
    async remove(area, rel) {
      const full = resolve(area, rel);
      if (!full) return false;
      try { await fsp.unlink(full); return true; } catch (err) { if (err.code === "ENOENT") return false; throw err; }
    },
    async describe() {
      return { mode: "local", pictures: roots.pictures, maps: roots.maps };
    },
    async usage() {
      const { areaUsage } = require("../file-server/usage");
      return { pictures: await areaUsage(roots.pictures), maps: await areaUsage(roots.maps) };
    },
  };
}

function createRemoteStore({ url, secret, fetchImpl = globalThis.fetch, cacheMs = 30 * 1000 }) {
  const base = String(url).replace(/\/+$/, "");
  const listCache = new Map(); // "area:dir" -> { at, files }

  async function call(method, pathAndQuery, { body = null, bodyHash, headers = {}, timeout = 15000 } = {}) {
    const signed = signing.apiHeaders(secret, method, pathAndQuery, bodyHash || signing.EMPTY_SHA256);
    let res;
    try {
      res = await fetchImpl(base + pathAndQuery, {
        method,
        headers: { ...signed, ...headers },
        body,
        ...(body && typeof body.pipe === "function" ? { duplex: "half" } : {}),
        signal: AbortSignal.timeout(timeout),
        redirect: "error",
      });
    } catch (err) {
      throw new FileStoreUnavailable(`The photo and map server can't be reached (${err.name === "TimeoutError" ? "timed out" : err.message}).`);
    }
    let data = null;
    try { data = await res.json(); } catch { /* not JSON */ }
    return { status: res.status, data };
  }

  const q = (params) => "?" + new URLSearchParams(params).toString();
  const forget = (area) => { for (const k of listCache.keys()) if (k.startsWith(area + ":")) listCache.delete(k); };

  return {
    remote: true,
    url: base,
    // After a browser sent a file straight to the file server
    invalidate(area) { forget(area); },
    linkFor(area, rel, opts) {
      return signing.makeLink(base, secret, area, rel, opts);
    },
    async list(area, dir = "") {
      const key = `${area}:${dir}`;
      const hit = listCache.get(key);
      if (hit && Date.now() - hit.at < cacheMs) return hit.files;
      const { status, data } = await call("GET", "/api/list" + q({ area, dir }));
      if (status !== 200 || !Array.isArray(data)) throw new FileStoreUnavailable(`The photo and map server refused the request (${status}).`);
      const files = data.map((f) => ({ ...f, mtime: new Date(f.mtime), birthtime: new Date(f.birthtime) }));
      listCache.set(key, { at: Date.now(), files });
      return files;
    },
    // The file server's health: { ok, freeBytes, checks: { checkedAt, bootId,
    // bootedAt, problems: [{ id, severity, text }] } | null }. Throws if it
    // can't be reached.
    async health() {
      const { status, data } = await call("GET", "/api/health", { timeout: 10000 });
      if (status !== 200 || !data) throw new FileStoreUnavailable(`The photo and map server answered ${status}.`);
      return data;
    },
    // How much the photos and the maps take up: { pictures: { files, bytes }, maps: {...} }
    async usage() {
      const { status, data } = await call("GET", "/api/usage", { timeout: 60000 });
      if (status !== 200 || !data) throw new FileStoreUnavailable(`The photo and map server answered ${status}.`);
      return data;
    },
    // Ask the file server's updater to fetch the latest setup from the website
    // and run it. Resolves { requested: true }, or throws with the reason.
    async requestUpdate() {
      const { status, data } = await call("POST", "/api/request-update", { timeout: 15000 });
      if (status !== 202) throw new FileStoreUnavailable((data && data.error) || `The photo and map server answered ${status}.`);
      return data;
    },
    // The USB backup: how it's going ({ installed, pending, status }), and
    // asking it to check for sticks, prepare one, back up or stop
    async backupStatus() {
      const { status, data } = await call("GET", "/api/backup", { timeout: 15000 });
      if (data && /Unknown request/.test(data.error || "")) return { installed: false, outdated: true, status: null };
      if (status !== 200 || !data) throw new FileStoreUnavailable((data && data.error) || `The photo and map server answered ${status}.`);
      return data;
    },
    async requestBackup(action, params = {}) {
      const { status, data } = await call("POST", "/api/backup" + q({ action, ...params }), { timeout: 15000 });
      if (data && /Unknown request/.test(data.error || "")) throw new FileStoreUnavailable("The home server needs updating before it can back up: press Update Home Server first.");
      if (status !== 202) throw new FileStoreUnavailable((data && data.error) || `The photo and map server answered ${status}.`);
      return data;
    },
    // The addresses the website refuses, for the file server to refuse too
    async setBlocked(list) {
      const body = JSON.stringify({ blocked: list });
      const { status, data } = await call("POST", "/api/blocked", {
        body, bodyHash: signing.sha256(body), headers: { "Content-Type": "application/json" },
      });
      if (data && /Unknown request/.test(data.error || "")) return { outdated: true };
      if (status !== 200) throw new FileStoreUnavailable((data && data.error) || `The photo and map server answered ${status}.`);
      return data;
    },
    // Attacks on the file server after `since` (ms)
    async securityFinds(since = 0) {
      const { status, data } = await call("GET", "/api/security-finds" + q({ since: String(since) }));
      if (status !== 200 || !Array.isArray(data)) throw new FileStoreUnavailable(`The photo and map server refused the request (${status}).`);
      return data;
    },
    // Viruses the file server found in uploads after `since` (ms)
    async virusFinds(since = 0) {
      const { status, data } = await call("GET", "/api/virus-finds" + q({ since: String(since) }));
      if (status !== 200 || !Array.isArray(data)) throw new FileStoreUnavailable(`The photo and map server refused the request (${status}).`);
      return data;
    },
    // How a browser upload ended on the file server: { done, stored: [rel],
    // unpacked, skipped } or { status, error }; null if it doesn't say (an
    // older file server)
    async uploadResult(area, id) {
      if (!/^[a-f0-9]{32}$/.test(String(id))) return null;
      const { status, data } = await call("GET", "/api/upload-result" + q({ area, id }));
      if (status === 200 && data && typeof data === "object") return data;
      if (status === 404 || status === 400) return null;
      throw new FileStoreUnavailable(`The photo and map server refused the request (${status}).`);
    },
    async stat(area, rel) {
      const clean = signing.cleanPath(rel);
      if (!clean) return null;
      const { status, data } = await call("GET", "/api/stat" + q({ area, path: clean }));
      if (status === 404) return null;
      if (status !== 200) throw new FileStoreUnavailable(`The photo and map server refused the request (${status}).`);
      return { size: data.size, mtime: new Date(data.mtime), birthtime: new Date(data.birthtime) };
    },
    async write(area, rel, source, { overwrite = false } = {}) {
      const clean = signing.cleanPath(rel);
      if (!clean) throw new Error("Bad file name.");
      let body, size, hash;
      if (Buffer.isBuffer(source)) {
        body = source; size = source.length; hash = signing.sha256(source);
      } else {
        hash = await new Promise((resolveP, rejectP) => {
          const h = require("crypto").createHash("sha256");
          fs.createReadStream(source.file).on("data", (c) => h.update(c)).on("end", () => resolveP(h.digest("hex"))).on("error", rejectP);
        });
        size = (await fsp.stat(source.file)).size;
        body = fs.createReadStream(source.file);
      }
      try {
        const { status, data } = await call("PUT", "/api/file" + q({ area, path: clean, overwrite: overwrite ? 1 : 0 }), {
          body, bodyHash: hash, headers: { "Content-Type": "application/octet-stream", "Content-Length": String(size) }, timeout: 30 * 60 * 1000,
        });
        forget(area);
        if (status === 409) { const err = new Error("exists"); err.code = "EEXIST"; throw err; }
        if (status !== 201) throw new FileStoreUnavailable((data && data.error) || `The photo and map server couldn't store the file (${status}).`);
      } finally {
        if (!Buffer.isBuffer(source)) await fsp.unlink(source.file).catch(() => {});
      }
    },
    async rename(area, rel, to) {
      const from = signing.cleanPath(rel), dest = signing.cleanPath(to);
      if (!from || !dest) throw new Error("Bad file name.");
      const { status, data } = await call("POST", "/api/rename" + q({ area, path: from, to: dest }));
      forget(area);
      if (status === 409) { const err = new Error("exists"); err.code = "EEXIST"; throw err; }
      if (data && /Unknown request/.test(data.error || "")) throw new FileStoreUnavailable("The home file server needs updating before it can rename files: press Update Home Server in Website Management.");
      if (status === 404) { const err = new Error("missing"); err.code = "ENOENT"; throw err; }
      if (status !== 200) throw new FileStoreUnavailable((data && data.error) || `The photo and map server couldn't rename the file (${status}).`);
    },
    async remove(area, rel) {
      const clean = signing.cleanPath(rel);
      if (!clean) return false;
      const { status } = await call("DELETE", "/api/file" + q({ area, path: clean }));
      forget(area);
      if (status === 404) return false;
      if (status !== 200) throw new FileStoreUnavailable(`The photo and map server couldn't delete the file (${status}).`);
      return true;
    },
    async describe() {
      const out = { mode: "remote", url: base };
      try {
        const h = await call("GET", "/api/health", { timeout: 8000 });
        out.reachable = h.status === 200;
        out.status = h.status;
        if (h.data && h.data.freeBytes != null) out.freeBytes = h.data.freeBytes;
        if (out.reachable) {
          const u = await call("GET", "/api/usage", { timeout: 30000 });
          if (u.status === 200) out.usage = u.data;
        }
      } catch (err) {
        out.reachable = false;
        out.error = err.message;
      }
      return out;
    },
  };
}

function createFileStore({ remoteUrl, secret, dirs, fetchImpl }) {
  if (remoteUrl) {
    if (!signing.checkSecret(secret)) throw new Error("FILE_SERVER_SECRET must be set (at least 32 characters) when FILE_SERVER_URL is set.");
    return createRemoteStore({ url: remoteUrl, secret, fetchImpl });
  }
  return createLocalStore(dirs);
}

module.exports = { createFileStore, FileStoreUnavailable };
