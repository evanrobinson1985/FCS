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

// True if the link was made with the secret, even if it has expired (an
// expired link is normal; a wrong signature means someone made it up)
function linkWasSigned(secret, area, rel, expires, download, signature) {
  const e = Number(expires);
  return Number.isInteger(e) && safeEqual(signature || "", linkSignature(secret, area, rel, e, download));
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

// ---- uploads straight from a member's browser ----
// The website checks the member and the file name, then hands the browser a
// ticket for one file of one exact size. The browser sends the file to the
// file server in pieces with that ticket, so the file itself never passes
// through the website's hosting. The ticket is the website's signed word;
// the file server needs nothing else.
// A ticket lasts 30 minutes. A longer upload asks the website for a fresh
// one for the same file (same id) as it goes, which needs the member to be
// still logged in, so logging out or being suspended stops an upload.
const UPLOAD_TICKET_MINUTES = 30;

function makeUploadTicket(secret, fields, now = Date.now(), sameUploadAs = null) {
  const id = sameUploadAs && /^[a-f0-9]{32}$/.test(sameUploadAs) ? sameUploadAs : crypto.randomBytes(16).toString("hex");
  const body = { ...fields, id, e: Math.floor(now / 1000) + UPLOAD_TICKET_MINUTES * 60 };
  const token = Buffer.from(JSON.stringify(body)).toString("base64url");
  return { id, ticket: `${token}.${hmac(secret, `upload\n${token}`)}`, expires: body.e };
}

// True if the ticket was made with the secret, even if it has expired
function uploadTicketWasSigned(secret, ticket) {
  if (typeof ticket !== "string" || ticket.length > 4000) return false;
  const dot = ticket.lastIndexOf(".");
  return dot > 0 && safeEqual(ticket.slice(dot + 1), hmac(secret, `upload\n${ticket.slice(0, dot)}`));
}

// The ticket's fields if it's genuine, for a real file path and size, and
// not expired (graceSeconds lets the website accept a "finished" note a
// little after the upload's own deadline). Otherwise null.
function readUploadTicket(secret, ticket, { now = Date.now(), graceSeconds = 0 } = {}) {
  if (typeof ticket !== "string" || ticket.length > 4000) return null;
  const dot = ticket.lastIndexOf(".");
  if (dot < 1) return null;
  const token = ticket.slice(0, dot);
  if (!safeEqual(ticket.slice(dot + 1), hmac(secret, `upload\n${token}`))) return null;
  let body;
  try { body = JSON.parse(Buffer.from(token, "base64url").toString("utf8")); } catch { return null; }
  if (!body || typeof body !== "object") return null;
  if (!isArea(body.area) || cleanPath(body.rel) !== body.rel) return null;
  if (!Number.isSafeInteger(body.size) || body.size < 1 || !/^[a-f0-9]{32}$/.test(String(body.id))) return null;
  if (!Number.isInteger(body.e) || body.e * 1000 + graceSeconds * 1000 < now) return null;
  return body;
}

// The address a block is kept against, the same on the website and the
// file server: an IPv4 address as it is, an IPv6 one by its /64 (the block
// one customer is handed)
function addressKey(ip) {
  const a = String(ip || "unknown").replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, "");
  if (!a.includes(":")) return a;
  const [head, tail = ""] = a.toLowerCase().split("%")[0].split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const groups = a.includes("::") ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t] : h;
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}

module.exports = {
  addressKey,
  UPLOAD_TICKET_MINUTES, makeUploadTicket, readUploadTicket,
  AREAS, isArea, cleanPath, sha256, EMPTY_SHA256, safeEqual, checkSecret, linkWasSigned, uploadTicketWasSigned,
  LINK_BUCKET_SECONDS, API_WINDOW_SECONDS,
  linkSignature, linkExpiry, linkPath, makeLink, verifyLink,
  apiSignature, apiHeaders,
};
