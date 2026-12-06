// Shared by the website (lib/file-store.js) and the home file server
// (file-server/server.js): how file paths are checked and how requests and
// download links are signed. Both sides hold the same secret
// (FILE_SERVER_SECRET); nothing else is needed to trust a request.
//
// Two kinds of signature, kept apart by their first line so one can never be
// passed off as the other:
//   - "link": a browser download link the website hands out after it has
//     checked the member's login. Short-lived, for one file.
//   - "api":  a request from the website itself (list, upload, delete...).
//     Covers the method, path, query, time, a one-time nonce and a hash of
//     the body, so it can't be altered, replayed or reused for another file.
const crypto = require("crypto");

const AREAS = ["pictures", "maps"];
const LINK_BUCKET_SECONDS = 300; // links last 5-10 minutes
const API_WINDOW_SECONDS = 300; // allowed clock difference between the two machines

// A path inside an area: up to three folder levels, no "..", no hidden
// files, no backslashes or control characters. Returns the cleaned path or
// null.
function cleanPath(rel) {
  if (typeof rel !== "string" || rel.length === 0 || rel.length > 400) return null;
  const parts = rel.split("/");
  if (parts.length > 3) return null;
  for (const p of parts) {
    if (!p || p.length > 200 || p.startsWith(".") || p.includes("..")) return null;
    if (/[\\\u0000-\u001f\u007f]/.test(p)) return null;
  }
  return parts.join("/");
}

const isArea = (a) => AREAS.includes(a);
const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const EMPTY_SHA256 = sha256("");
const hmac = (secret, text) => crypto.createHmac("sha256", secret).update(text).digest("base64url");

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function checkSecret(secret) {
  return typeof secret === "string" && secret.trim().length >= 32;
}

// ---- download links ----
function linkSignature(secret, area, rel, expires, download) {
  return hmac(secret, `link\n${area}\n${rel}\n${expires}\n${download ? 1 : 0}`);
}

// Rounded to the next 5-minute mark (plus one more), so the same file gets
// the same link for a few minutes and the browser can cache it.
function linkExpiry(now = Date.now()) {
  return (Math.floor(now / 1000 / LINK_BUCKET_SECONDS) + 2) * LINK_BUCKET_SECONDS;
}

function linkPath(area, rel) {
  return `/f/${area}/${rel.split("/").map(encodeURIComponent).join("/")}`;
}

function makeLink(baseUrl, secret, area, rel, { download = false, now = Date.now() } = {}) {
  const e = linkExpiry(now);
  const s = linkSignature(secret, area, rel, e, download);
  return `${String(baseUrl).replace(/\/+$/, "")}${linkPath(area, rel)}?e=${e}${download ? "&d=1" : ""}&s=${s}`;
}

function verifyLink(secret, area, rel, expires, download, signature, now = Date.now()) {
  const e = Number(expires);
  if (!Number.isInteger(e) || e * 1000 < now || e * 1000 > now + 3 * LINK_BUCKET_SECONDS * 1000) return false;
  return safeEqual(signature || "", linkSignature(secret, area, rel, e, download));
}

// ---- requests from the website ----
function apiSignature(secret, method, pathAndQuery, time, nonce, bodyHash) {
  return hmac(secret, `api\n${method.toUpperCase()}\n${pathAndQuery}\n${time}\n${nonce}\n${bodyHash}`);
}

function apiHeaders(secret, method, pathAndQuery, bodyHash = EMPTY_SHA256, now = Date.now()) {
  const time = String(Math.floor(now / 1000));
  const nonce = crypto.randomBytes(16).toString("hex");
  return {
    "X-FCS-Time": time,
    "X-FCS-Nonce": nonce,
    "X-FCS-Body-SHA256": bodyHash,
    "X-FCS-Signature": apiSignature(secret, method, pathAndQuery, time, nonce, bodyHash),
  };
}

module.exports = {
  AREAS, isArea, cleanPath, sha256, EMPTY_SHA256, safeEqual, checkSecret,
  LINK_BUCKET_SECONDS, API_WINDOW_SECONDS,
  linkSignature, linkExpiry, linkPath, makeLink, verifyLink,
  apiSignature, apiHeaders,
};
