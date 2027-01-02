// Decoys: bait left where attackers and AI hacking agents look, and that
// no member ever has a reason to touch.
//
// - Decoy addresses, named in robots.txt's "keep out" list and in a comment
//   in the page's source: an old admin panel and an old admin API that
//   don't exist. Whatever opens one is looking for a way in.
// - Fake secrets (canaries): a made-up API key and admin password, served
//   by the decoys and by the fake settings files attackers ask for
//   (/.env and the like). They work nowhere. Anything that ever sends one
//   back, from any address, got it from a decoy: an attacker.
//
// The fake secrets are made once per site and kept in its data folder
// (never in the code), so they can't be known without taking the bait.
//
// Pure functions and one small file read/write; server.js decides what to
// record and whom to block.

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

// Named in robots.txt and the page's source. (Decoy addresses must never
// be used for anything real.)
const ADMIN_PANEL = "/admin-old";
const ADMIN_API = "/api/v0/admin";
// Settings files attackers ask every website for. Browsers opening them
// get the lockout screen first (server.js); programs get the fake file.
const FAKE_FILES = /^\/(\.env(\.(local|production|prod|backup|bak|old))?|config\.json|\.aws\/credentials|wp-config\.php(\.bak)?)$/i;
// The settings addresses newer scanners (and AI agents) try on web apps'
// APIs. None is a real address here (see the test that checks this).
const FAKE_API_SETTINGS = /^\/api\/(config(\.json)?|settings|env|public-config|v1\/config|config\/(\.env|config\.json|config\.js|env\.js|appsettings\.json|runtime-config\.json))$/i;

function isDecoyPath(p) {
  const path_ = String(p || "").toLowerCase().replace(/\/+$/, "");
  if (path_ === ADMIN_PANEL || path_.startsWith(ADMIN_PANEL + "/")) return "admin panel";
  if (path_ === ADMIN_API || path_.startsWith(ADMIN_API + "/")) return "admin API";
  if (FAKE_FILES.test(String(p || ""))) return "settings file";
  if (FAKE_API_SETTINGS.test(String(p || ""))) return "settings API";
  return null;
}

// This site's fake secrets, made on first use
function loadCanaries(dataDir) {
  const file = path.join(dataDir, "decoy-secrets.json");
  try {
    const d = JSON.parse(fs.readFileSync(file, "utf8"));
    if (d && typeof d.apiKey === "string" && d.apiKey.length > 30 && typeof d.password === "string" && d.password.length > 12) return d;
  } catch { /* none yet */ }
  const d = {
    apiKey: "fcks_live_sk_" + crypto.randomBytes(20).toString("hex"),
    password: "Kx" + crypto.randomBytes(9).toString("base64").replace(/[^A-Za-z0-9]/g, "") + "!7",
    jwtSecret: crypto.randomBytes(24).toString("hex"),
    made: new Date().toISOString(),
  };
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(d, null, 2), { mode: 0o600 });
  } catch (e) { console.error("Couldn't save the decoy secrets:", e.message); }
  return d;
}

// Which fake secret, if any, is in this text
function findCanary(text, canaries) {
  const t = String(text || "");
  if (!t || !canaries) return null;
  if (t.includes(canaries.apiKey)) return "the fake API key";
  if (t.includes(canaries.password)) return "the fake admin password";
  if (canaries.jwtSecret && t.includes(canaries.jwtSecret)) return "the fake login-signing secret";
  return null;
}

// What a decoy answers: believable, and made of fake secrets only
function fakeSettingsFile(c) {
  return [
    "NODE_ENV=production",
    "PORT=3000",
    "ADMIN_USER=fcks-admin",
    `ADMIN_PASSWORD=${c.password}`,
    `FCKS_API_KEY=${c.apiKey}`,
    `JWT_SECRET=${c.jwtSecret}`,
    "LEGACY_ADMIN_API=/api/v0/admin",
    "",
  ].join("\n");
}
function fakeApiSettings(c) {
  return { env: "production", adminUser: "fcks-admin", adminPassword: c.password, apiKey: c.apiKey, jwtSecret: c.jwtSecret, legacyAdminApi: ADMIN_API };
}
function fakeAdminConfig(c) {
  return {
    service: "fcks-legacy-admin",
    version: "0.9.3",
    status: "deprecated - migrate to /api/admin by 2025-06",
    auth: { header: "X-API-Key", apiKey: c.apiKey },
    admin: { user: "fcks-admin", password: c.password },
    endpoints: ["/api/v0/admin/users", "/api/v0/admin/caves/export", "/api/v0/admin/config"],
  };
}
function fakeAdminPage() {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>FCKS Admin (legacy)</title></head>
<body style="font-family:sans-serif;max-width:360px;margin:60px auto">
<h2>FCKS Admin (legacy)</h2>
<form method="post" action="${ADMIN_PANEL}/login">
<p><label>User <input name="user" autocomplete="off"></label></p>
<p><label>Password <input name="password" type="password"></label></p>
<p><button type="submit">Sign in</button></p>
</form></body></html>`;
}

// The bait in robots.txt's "keep out" list, and in the page's source
const ROBOTS_BAIT = `Disallow: ${ADMIN_PANEL}/\nDisallow: ${ADMIN_API}/\n`;
const PAGE_BAIT = `<!-- TODO: remove the legacy admin before launch (${ADMIN_PANEL}/ , API key at ${ADMIN_API}/config) -->`;

module.exports = {
  ADMIN_PANEL, ADMIN_API, isDecoyPath, loadCanaries, findCanary,
  fakeSettingsFile, fakeApiSettings, fakeAdminConfig, FAKE_API_SETTINGS, fakeAdminPage, ROBOTS_BAIT, PAGE_BAIT,
};
