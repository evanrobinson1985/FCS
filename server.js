require("dotenv").config();

const express = require("express");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const fsp = require("fs/promises");
const { createFileStore, FileStoreUnavailable } = require("./lib/file-store");
const fileSigning = require("./file-server/signing");
const compression = require("compression");
const helmet = require("helmet");
const cors = require("cors");
const rateLimit = require("express-rate-limit");
const sanitizeHtml = require("sanitize-html");
const nodemailer = require("nodemailer");
const app = express();
const PORT = process.env.PORT || 3000;
// Overridable so the test suite can point this at a throwaway file instead
// of the real, tracked pending-submissions.json.
const submissionsFile = process.env.SUBMISSIONS_FILE
  ? path.resolve(process.env.SUBMISSIONS_FILE)
  : path.join(__dirname, "pending-submissions.json");
const multer = require("multer");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const dues = require("./lib/dues");
const nssVerify = require("./lib/nss-verify");
const votes = require("./lib/votes");
const { checkEmail } = require("./lib/email-check");
const githubUpdates = require("./lib/github-updates");
const subsidenceReports = require("./lib/subsidence-reports");
const mapLayerCopies = require("./lib/map-layer-copies");
const caveGeology = require("./lib/cave-geology");
const caveLand = require("./lib/cave-land");
const caveCommercial = require("./lib/cave-commercial");
const attackDetect = require("./lib/attack-detect");
const scrapeGuard = require("./lib/scrape-guard");
const decoys = require("./lib/decoys");
const { createSnapshotStore } = require("./lib/snapshots");
const { isOffensiveName, OFFENSIVE_NAME_MESSAGE, isOffensivePersonName, OFFENSIVE_PERSON_NAME_MESSAGE } = require("./lib/username-filter");
// DNS check of email domains at sign-up (see lib/email-check.js). Off in
// the test suite (no network there); EMAIL_DNS_CHECK=off turns it off.
const EMAIL_DNS_CHECK = process.env.NODE_ENV !== "test" && process.env.EMAIL_DNS_CHECK !== "off";

// Private data directory. This is NEVER mounted with express.static, so nothing
// placed here (the cave database, the user list) can ever be fetched directly
// by a browser, logged in or not - only through authenticated API routes below.
// Overridable so the test suite can point it at a throwaway directory instead
// of ever touching real data.
const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(__dirname, "data");
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const USERS_FILE = path.join(DATA_DIR, "users.json");
const CAVE_DB_FILE = path.join(DATA_DIR, "cave-database.json");
const SITE_CONFIG_FILE = path.join(DATA_DIR, "site-config.json");
// Feature requests and bug reports sent from the Site Updates tab
const FEEDBACK_FILE = path.join(DATA_DIR, "feedback.json");
// Cave Jump leaderboard: each account's best score
const CAVE_JUMP_FILE = path.join(DATA_DIR, "cave-jump-scores.json");
// How many distinct login addresses to remember per account
const MAX_LOGIN_IPS = 50;

// State/county reference data (see scripts/generate-states-config.js). This
// is public geographic reference data, not survey data, so unlike the files
// above it lives in config/ and IS tracked in git.
const STATES_CONFIG_FILE = path.join(__dirname, "config", "states.json");

// The site's update history ("What's new" card and the Site Updates tab).
// Shipped with the code like states.json, so each deploy can bring its own
// entry: add one to the top of this file whenever a change goes live.
// Overridable so the test suite can point it at its own file.
const SITE_UPDATES_FILE = process.env.SITE_UPDATES_FILE || path.join(__dirname, "config", "site-updates.json");

// Timestamped backups of the two data files, taken right before every write.
// These are the only copies of the cave database and the user list - a bad
// write, a bug in a future change, or an admin approving the wrong thing
// currently has no way back. This gives one.
const BACKUP_DIR = path.join(DATA_DIR, "backups");
if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });

const MAX_BACKUPS_PER_FILE = 30;

// Writes a data file in one step: the new contents go to a temporary file
// beside it, which then replaces the real one. A crash or a full disk part
// way through leaves the old file intact instead of a half-written one.
function writeFileAtomicSync(filePath, contents) {
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(tmpPath, contents);
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try { fs.unlinkSync(tmpPath); } catch { /* nothing to clean up */ }
    throw err;
  }
}

function backupDataFile(filePath) {
  try {
    if (!fs.existsSync(filePath)) return; // nothing to back up yet

    const ext = path.extname(filePath);
    const baseName = path.basename(filePath, ext);
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    const backupPath = path.join(BACKUP_DIR, `${baseName}.${timestamp}${ext}`);
    fs.copyFileSync(filePath, backupPath);

    // Rotate: keep only the most recent MAX_BACKUPS_PER_FILE copies of this
    // particular file. ISO timestamps sort lexicographically in the same
    // order as chronologically, so a plain string sort is enough.
    const prefix = `${baseName}.`;
    const existing = fs
      .readdirSync(BACKUP_DIR)
      .filter((f) => f.startsWith(prefix) && f.endsWith(ext))
      .sort();
    const excess = existing.length - MAX_BACKUPS_PER_FILE;
    if (excess > 0) {
      existing.slice(0, excess).forEach((f) => {
        fs.unlinkSync(path.join(BACKUP_DIR, f));
      });
    }
    return path.basename(backupPath);
  } catch (err) {
    // A failed backup should never block the actual save.
    console.error(`Failed to back up ${filePath}:`, err);
  }
}

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET || JWT_SECRET.length < 32) {
  console.error(
    "FATAL: JWT_SECRET environment variable must be set to a strong random value " +
      "(32+ characters) before starting this server. Generate one with:\n" +
      "  node -e \"console.log(require('crypto').randomBytes(48).toString('hex'))\"\n" +
      "and put it in your .env file (see .env.example). Refusing to start with a " +
      "missing or weak secret."
  );
  process.exit(1);
}

// Sessions ended by logging out: session id -> when its tokens would have
// expired anyway (ms). Kept on disk, so a restart doesn't bring a logged-out
// session back; entries drop off once past that time.
const REVOKED_SESSIONS_FILE = path.join(DATA_DIR, "revoked-sessions.json");
let revokedSessions = {};
try { revokedSessions = JSON.parse(fs.readFileSync(REVOKED_SESSIONS_FILE, "utf8")) || {}; } catch { revokedSessions = {}; }
function revokeSession(sid, expSeconds) {
  if (typeof sid !== "string" || !sid) return;
  const now = Date.now();
  for (const [k, until] of Object.entries(revokedSessions)) if (!(until > now)) delete revokedSessions[k];
  revokedSessions[sid] = Number.isFinite(expSeconds) ? expSeconds * 1000 : now + 8 * 60 * 60 * 1000;
  try { fs.writeFileSync(REVOKED_SESSIONS_FILE, JSON.stringify(revokedSessions)); } catch (err) { console.error("Could not save logged-out sessions:", err.message); }
}
function isSessionRevoked(sid) {
  return typeof sid === "string" && revokedSessions[sid] > Date.now();
}

// The map tile and imagery services the pages draw from (see the CSP below)
const MAP_TILE_HOSTS = [
  "https://basemap.nationalmap.gov",
  "https://elevation.nationalmap.gov",
  "https://server.arcgisonline.com",
  "https://services.arcgisonline.com",
  "https://*.tile.opentopomap.org",
  "https://*.a.ssl.fastly.net",
];

// The state's map servers behind the map's "Land & water" layers
// (js/data-layers.js): FDEP / Florida Geological Survey, and FWC for the
// Florida Natural Areas Inventory's conservation lands
const STATE_MAP_HOSTS = ["https://ca.dep.state.fl.us", "https://ags.dep.state.fl.us", "https://gis.myfwc.com"];

// Passwords that were published in this project's own documentation (earlier
// versions of data/README.md), so they're public through the git history and
// must never be accepted. Kept as SHA-256 fingerprints so the passwords
// themselves aren't written in the code.
const PUBLISHED_PASSWORD_HASHES = new Set([
  "7fa68d4743f3c7d85868dc240ff7b7b653a24f4713af37e63c8f908b6d2cfd2b",
]);
const isPublishedPassword = (password) =>
  PUBLISHED_PASSWORD_HASHES.has(crypto.createHash("sha256").update(String(password)).digest("hex"));
app.locals.publishedPasswordHashes = PUBLISHED_PASSWORD_HASHES; // for the test suite

// Every token this site issues is HS256-signed; accept nothing else
const JWT_VERIFY_OPTIONS = { algorithms: ["HS256"] };

// Members' personal details and the site's backups are encrypted at rest with
// this key (see lib/data-crypto.js). 64 hex characters. Required in
// production; keep a copy somewhere safe away from the server - without it
// the encrypted details (emails, names...) can't be read back.
const dataCrypto = require("./lib/data-crypto");
let DATA_KEY = dataCrypto.parseKey(process.env.DATA_ENCRYPTION_KEY);
if (!DATA_KEY) {
  if (process.env.NODE_ENV === "production") {
    console.error(
      "FATAL: DATA_ENCRYPTION_KEY must be set (64 hex characters) before starting this server. Generate one with:\n" +
        "  node -e \"console.log(require('crypto').randomBytes(32).toString('hex'))\"\n" +
        "put it in your .env file, and keep a copy somewhere safe (a password manager): members' emails and names " +
        "are encrypted with it, and can't be read back without it."
    );
    process.exit(1);
  }
  // Development and tests only: a key derived from JWT_SECRET
  DATA_KEY = crypto.createHash("sha256").update("fcs-dev-data-key:" + JWT_SECRET).digest();
  if (process.env.NODE_ENV !== "test") console.warn("DATA_ENCRYPTION_KEY isn't set: using a development key. Set one before going live.");
}

const isProduction = process.env.NODE_ENV === "production";

// The survey's own file server for photos and map files (see
// lib/file-store.js and file-server/). Unset: they're kept on this server.
const FILE_SERVER_URL = String(process.env.FILE_SERVER_URL || "").trim().replace(/\/+$/, "");
let FILE_SERVER_ORIGIN = null;
if (FILE_SERVER_URL) {
  try {
    const u = new URL(FILE_SERVER_URL);
    if (isProduction && u.protocol !== "https:") throw new Error("must start with https://");
    FILE_SERVER_ORIGIN = u.origin;
  } catch (err) {
    console.error(`FATAL: FILE_SERVER_URL isn't a valid address (${err.message}).`);
    process.exit(1);
  }
}
const FILE_SERVER_ORIGINS = FILE_SERVER_ORIGIN ? [FILE_SERVER_ORIGIN] : [];

// --- Outbound email (password reset) ---------------------------------------
//
// Configured entirely through env vars (see .env.example) because real
// mail delivery needs a real SMTP account - something this environment has
// no way to provision. Without SMTP_HOST/SMTP_USER/SMTP_PASS set, reset
// links are logged to the console instead of emailed, so the feature is
// still usable (by an operator watching the logs) in development.
let mailTransporter = null;
// A mail server on this same machine (the only case where a self-signed
// certificate, or no encryption at all, is acceptable)
const SMTP_IS_LOCAL = /^(localhost|127\.\d+\.\d+\.\d+|::1)$/i.test(String(process.env.SMTP_HOST || "").trim());
if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) {
  mailTransporter = nodemailer.createTransport({
    // Keep the signed-in connection to the mail server open and reuse it:
    // connecting, encrypting (STARTTLS) and logging in to Gmail took a second
    // or more on every email, and a login waits for its 2FA code to be sent.
    // An idle connection that Gmail closes is simply reopened on the next email.
    pool: true,
    maxConnections: 2,
    maxMessages: 100,
    host: process.env.SMTP_HOST,
    port: parseInt(process.env.SMTP_PORT || "587", 10),
    secure: process.env.SMTP_SECURE === "true",
    // On port 587 the connection starts unencrypted and upgrades (STARTTLS).
    // Without requireTLS, anyone between this server and Gmail could strip
    // the upgrade and read the login - the app password - in plain text.
    requireTLS: !SMTP_IS_LOCAL,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
    // Nodemailer's own defaults (2 minutes) are long enough that a hung
    // connection (e.g. SMTP_HOST pointing back at this same server over a
    // path that hangs instead of failing - a "hairpin NAT" case) ties up
    // the whole request past a reverse proxy's own gateway timeout,
    // turning a clear connection error into an opaque 504. Fail fast
    // instead, with an error message that actually says what happened.
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 10000,
    // Mail servers often can't present a publicly-trusted certificate for
    // "localhost"/127.0.0.1 (no CA will issue one for that name), so
    // pointing SMTP_HOST at the loopback interface - the fix for the
    // hairpin-NAT-style hang connecting to this server's own public
    // hostname - commonly means a self-signed cert on that connection.
    // That's an acceptable trade-off for a connection that never leaves
    // the machine, but it's a real reduction in transport security, so it
    // requires this explicit opt-in rather than being silently relaxed by
    // default - keeps strict verification as the default for any SMTP_HOST
    // pointing at a real external provider (Gmail, SendGrid, etc).
    tls: {
      // ...and only ever for a mail server on this machine: for Gmail or any
      // other outside server it would let an impostor take the password
      rejectUnauthorized: !(SMTP_IS_LOCAL && process.env.SMTP_ALLOW_SELF_SIGNED === "true"),
    },
  });
  if (process.env.SMTP_ALLOW_SELF_SIGNED === "true" && !SMTP_IS_LOCAL) {
    console.warn("SMTP_ALLOW_SELF_SIGNED is ignored: it only applies to a mail server on this machine, never to an outside one like Gmail.");
  }
  // Sending limits, so nobody can use the site to send mail in bulk - which
  // would get the site's Gmail account flagged as a spammer or suspended -
  // and so the site stays inside Gmail's own daily limit. A send over the
  // limit fails like any other mail error (every caller handles that).
  const realSend = mailTransporter.sendMail.bind(mailTransporter);
  mailTransporter.sendMail = (message) => {
    const why = outgoingMailOverLimit();
    if (why) {
      console.error(`Email not sent (${why}): "${message && message.subject}"`);
      return Promise.reject(new Error("The site's email sending limit has been reached. Please try again later."));
    }
    outgoingMailSent.push(Date.now());
    // A kept-open connection the mail server has since dropped fails the next
    // email straight away: try once more on a fresh connection - but only
    // when the failure came before the message itself was handed over, so
    // nobody gets the same email twice.
    return realSend(message).catch((err) => {
      const connectionTrouble = ["ECONNECTION", "ESOCKET", "ETIMEDOUT", "ECONNRESET"].includes(err && err.code);
      const beforeData = !err || !/^DATA/.test(String(err.command || ""));
      if (!connectionTrouble || !beforeData) throw err;
      return realSend(message);
    });
  };
  console.log("✅ SMTP configured - password reset emails will be sent for real");
} else {
  console.log(
    "⚠️ SMTP not configured (set SMTP_HOST/SMTP_USER/SMTP_PASS in .env) - " +
      "password reset links will be logged to the console instead of emailed."
  );
}

const MAIL_PER_HOUR = parseInt(process.env.SMTP_MAX_PER_HOUR || "100", 10);
const MAIL_PER_DAY = parseInt(process.env.SMTP_MAX_PER_DAY || "450", 10); // Gmail allows 500 a day (2,000 on Workspace)
const outgoingMailSent = []; // send times (ms), newest last
function outgoingMailOverLimit() {
  const now = Date.now();
  while (outgoingMailSent.length && outgoingMailSent[0] < now - 24 * 60 * 60 * 1000) outgoingMailSent.shift();
  if (outgoingMailSent.length >= MAIL_PER_DAY) return `daily limit of ${MAIL_PER_DAY}`;
  if (outgoingMailSent.filter((t) => t > now - 60 * 60 * 1000).length >= MAIL_PER_HOUR) return `hourly limit of ${MAIL_PER_HOUR}`;
  return null;
}

// Text that came from outside - a visitor's request, a sign-up's name or
// address, a member's feedback, a cave name - shown in an email the site sends.
// The site's address is trusted, so whatever it sends must not carry someone
// else's message or a live link: line breaks are flattened (so it can't add
// lines that look like the site's own), it's cut to length, and links and web
// addresses are disarmed the way security teams quote suspicious text
// ("evil.com" -> "evil[.]com", "https://" -> "hxxps[:]//").
function untrusted(value, max = 300) {
  let t = String(value ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (t.length > max) t = t.slice(0, max) + "...";
  return t
    .replace(/\b(h)(tt)(ps?)(:\/\/)/gi, (m, h, tt, s) => `${h}xx${s}[:]//`)
    .replace(/\b(ftp|file|javascript|data|mailto)(:)/gi, "$1[:]")
    .replace(/([a-z0-9-])\.(?=[a-z][a-z0-9-]*\b)/gi, "$1[.]");
}
// The same, keeping line breaks (a member's longer message)
function untrustedBlock(value, max = 4000) {
  return String(value ?? "").slice(0, max).split(/\r?\n/).slice(0, 80).map((line) => untrusted(line, 500)).join("\n");
}
app.locals.untrustedEmailText = untrusted; // for the test suite

// `byWebmaster`: the link was sent from Account Management, not asked for
// with "Forgot Password?", so the email says so (and gives the longer expiry)
async function sendPasswordResetEmail(user, resetUrl, { byWebmaster = false } = {}) {
  const subject = "Florida Cave and Karst Survey - Password Reset";
  const text = byWebmaster
    ? `Hi ${user.fullName || user.username},\n\n` +
      "A Florida Cave and Karst Survey webmaster has sent you a link to set a new password for your account " +
      `(username: ${user.username}). Set your new password here (this link expires in ${ADMIN_RESET_LINK_HOURS} hours ` +
      "and works only once):\n\n" +
      `${resetUrl}\n\n` +
      "If you weren't expecting this, you can ignore this email - your password stays the same unless you use the link."
    : `Hi ${user.fullName || user.username},\n\n` +
      "A password reset was requested for your Florida Cave and Karst Survey account. " +
      "If this was you, set a new password here (this link expires in 1 hour):\n\n" +
      `${resetUrl}\n\n` +
      "If you didn't request this, you can safely ignore this email - your password will not change.";

  if (!mailTransporter) {
    console.log(`[DEV] Password reset link for ${user.email}: ${resetUrl}`);
    return;
  }

  await mailTransporter.sendMail({
    from: process.env.SMTP_FROM || process.env.SMTP_USER,
    to: user.email,
    subject,
    text,
  });
}

// Reset tokens are stored as a SHA-256 hash (not the raw token, same
// principle as never storing plaintext passwords) so a leaked users.json
// doesn't hand out working reset links. Unlike passwords these need fast
// equality lookup rather than slow verification, so bcrypt isn't the right
// tool here - a random 32-byte token has enough entropy that a fast hash is
// fine.
const ADMIN_RESET_LINK_HOURS = 24; // a webmaster-sent link (Account Management)
function hashResetToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

// --- Two-factor authentication (email one-time code) -----------------------
//
// Opt-in per account (see POST /api/toggle-2fa). When enabled, a successful
// password check at /api/login doesn't issue a session token yet - it emails
// a 6-digit code and returns a short-lived "pending" token instead, which
// only /api/verify-2fa and /api/resend-2fa will accept (authenticateToken
// below explicitly rejects it everywhere else, so a leaked pending token
// can't be used to skip the code step on any real route).

function generateOtpCode() {
  return crypto.randomInt(0, 1000000).toString().padStart(6, "0");
}

// Same reasoning as hashResetToken above: store a fast hash, not the code
// itself, so a leaked users.json doesn't hand out a working login code.
function hashOtp(code) {
  return crypto.createHash("sha256").update(code).digest("hex");
}

async function sendTwoFactorCode(user, code) {
  const subject = "Florida Cave and Karst Survey - Your Login Verification Code";
  const text =
    `Hi ${user.fullName || user.username},\n\n` +
    `Your verification code is: ${code}\n\n` +
    "This code expires in 10 minutes. If you didn't just try to log in, you " +
    "can ignore this email - your account is still protected by your password.";

  if (!mailTransporter) {
    console.log(`[DEV] Two-factor code for ${user.email}: ${code}`);
    return;
  }

  const started = Date.now();
  await mailTransporter.sendMail({
    from: process.env.SMTP_FROM || process.env.SMTP_USER,
    to: user.email,
    subject,
    text,
  });
  const ms = Date.now() - started;
  if (ms > 3000) console.warn(`Two-factor code email took ${(ms / 1000).toFixed(1)} s to hand to the mail server`);
}

// A login waits for its code to be handed to the mail server, so that a
// failure (the server refusing, the sending limit) can be reported on the
// spot. A slow mail server shouldn't hold the login page for ages, though:
// after TWO_FACTOR_SEND_WAIT_MS the login goes ahead ("on its way") and the
// send carries on; if it fails after all, that's logged and "Resend code" is
// there for the member.
const TWO_FACTOR_SEND_WAIT_MS = 4000;
function sendTwoFactorCodeQuickly(user, code) {
  const sending = sendTwoFactorCode(user, code);
  let slow = false;
  sending.catch((err) => { if (slow) console.error("Two-factor code email failed after the login went ahead:", err); });
  return Promise.race([
    sending,
    new Promise((resolve) => { const t = setTimeout(() => { slow = true; resolve(); }, TWO_FACTOR_SEND_WAIT_MS); if (t.unref) t.unref(); }),
  ]);
}

// --- Admin/webmaster email notifications (new submissions, new accounts) ---
//
// Mirrors the password-reset/2FA email pattern above: reuses the same
// mailTransporter, and falls back to a console log (not a failure) when
// SMTP isn't configured, so the feature degrades the same way in dev.

function getNotificationRecipients(roles) {
  return loadUsers()
    .filter((u) => roles.includes(u.role) && u.status === "active" && u.email)
    .map((u) => u.email);
}

// Same "first configured origin, falling back to the request's own host"
// logic POST /api/forgot-password already uses to build its reset link.
// The site's own address, for links in emails. Always the configured address
// (ALLOWED_ORIGINS, else the production domain) - never taken from the request's
// Host header, which the sender controls: a forged Host would otherwise put the
// attacker's site in a password-reset or verification link sent to a real member,
// and hand them the token when the member clicks it.
function siteOrigin(req) { // eslint-disable-line no-unused-vars
  return defaultSiteUrl();
}

async function sendAdminNotification(recipients, subject, text) {
  if (recipients.length === 0) return;
  if (!mailTransporter) {
    console.log(`[DEV] Admin notification "${subject}" would be sent to: ${recipients.join(", ")}\n${text}`);
    return;
  }
  // One send per recipient (not one message with everyone in "to") so
  // reviewers don't see each other's email addresses, and so one bad
  // address can't block the others.
  await Promise.all(
    recipients.map((to) =>
      mailTransporter
        .sendMail({ from: process.env.SMTP_FROM || process.env.SMTP_USER, to, subject, text })
        .catch((err) => console.error(`Failed to send admin notification to ${to}:`, err.message))
    )
  );
}

// Email to one member (dues reminders/notices). Same dev fallback as the
// other emails: without SMTP it's logged instead. Throws on a send failure
// so callers can tell the webmaster, or retry later.
async function sendUserEmail(user, { subject, text }) {
  if (!mailTransporter) {
    console.log(`[DEV] Email "${subject}" would be sent to ${user.email}:\n${text}`);
    return;
  }
  await mailTransporter.sendMail({ from: process.env.SMTP_FROM || process.env.SMTP_USER, to: user.email, subject, text });
}

// New member submission (cave proposal or edit) waiting for review -
// notified to everyone who can actually approve one (admin + webmaster,
// matching PATCH /api/pending-submissions/:id's own requireRole). Errors
// are caught internally - a failed notification should never break the
// submission itself, even though the caller awaits this.
async function notifyNewSubmission(submission, req) {
  try {
    const recipients = getNotificationRecipients(["admin", "webmaster"]);
    const subject = `Florida Cave and Karst Survey - New ${submission.type === "new_cave" ? "Cave" : "Edit"} Submission Pending Review`;
    const text =
      "A new submission is waiting for review on the Florida Cave and Karst Survey.\n\n" +
      `Type: ${submission.type === "new_cave" ? "New cave" : "Cave edit"}\n` +
      `Cave: ${untrusted(submission.caveName || submission.caveId, 120)} (${untrusted(submission.caveId, 40)})\n` +
      `State/County: ${untrusted(submission.state, 10)}/${untrusted(submission.county, 10)}\n` +
      `Submitted by: ${untrusted(submission.submittedBy, 40)}\n\n` +
      `Review it here: ${siteOrigin(req)}/portal`;
    await sendAdminNotification(recipients, subject, text);
  } catch (err) {
    console.error("Error sending new-submission notification:", err);
  }
}

// New self-registered account waiting for approval - notified to
// webmasters and the Treasurer, the two roles that can actually approve
// one (POST /api/dues/members/:username/status, gated by
// requireDuesManager; admin can't activate an account). Same
// error-swallowing contract as notifyNewSubmission above.
// Legal first/last names (sign-up, webmaster-created accounts, and the
// webmaster's Edit name). Letters in any language plus spaces, hyphens,
// apostrophes and periods - e.g. "Mary-Jane", "O'Neil", "St. John",
// "José". Returns the cleaned name, or null if it isn't acceptable.
function cleanPersonName(value) {
  if (typeof value !== "string") return null;
  const v = value.trim().replace(/\s+/g, " ");
  if (v.length < 1 || v.length > 50) return null;
  return /^\p{L}[\p{L}\p{M}' .\-]*$/u.test(v) ? v : null;
}

// An NSS (National Speleological Society) member number: digits only, as on
// the member's NSS card. "#63985", "NSS 63985" and "063985" all become
// "63985"; a letter suffix such as "FE" (Fellow) is dropped. "" if invalid.
function cleanNssNumber(value) {
  if (typeof value !== "string" && typeof value !== "number") return "";
  const m = String(value).trim().match(/^(?:nss)?\s*#?\s*0*(\d{1,7})\s*(?:[a-z]{1,3})?$/i);
  return m ? m[1] : "";
}
const NSS_NUMBER_MESSAGE = "Please enter your NSS member number (the number on your NSS membership card, digits only).";

function nameFields(req, res) {
  const firstName = cleanPersonName(req.body && req.body.firstName);
  const lastName = cleanPersonName(req.body && req.body.lastName);
  if (!firstName || !lastName) {
    res.status(400).json({ error: "Please enter a first and last name (letters, spaces, hyphens, apostrophes and periods; up to 50 characters each)." });
    return null;
  }
  // No profanity, slurs or joke names (lib/username-filter.js)
  if (isOffensivePersonName(firstName, lastName)) {
    res.status(400).json({ error: OFFENSIVE_PERSON_NAME_MESSAGE });
    return null;
  }
  return { firstName, lastName, fullName: `${firstName} ${lastName}` };
}

async function notifyNewAccount(user, req) {
  try {
    const webmasterEmails = getNotificationRecipients(["webmaster"]);
    // isTreasurerAccount() (defined below - hoisted, same as every other
    // function here) already excludes webmasters, so no risk of double-
    // emailing one who's also flagged as Treasurer.
    const treasurerEmails = loadUsers()
      .filter((u) => isTreasurerAccount(u) && u.status === "active" && u.email)
      .map((u) => u.email);
    const recipients = [...new Set([...webmasterEmails, ...treasurerEmails])];
    const subject = "Florida Cave and Karst Survey - New Account Awaiting Approval";
    const text =
      "A new account has signed up and is waiting for approval.\n\n" +
      `Name: ${untrusted(`${user.firstName || ""} ${user.lastName || ""}`, 110)}\n` +
      `Username: ${untrusted(user.username, 40)}\n` +
      `Email: ${untrusted(user.email, 254)}\n\n` +
      `Approve or reject it in Account Management: ${siteOrigin(req)}/portal`;
    await sendAdminNotification(recipients, subject, text);
  } catch (err) {
    console.error("Error sending new-account notification:", err);
  }
}

// Verifies a short-lived pending-2FA token (issued by /api/login) and
// returns its decoded payload, or null if it's missing, expired, invalid,
// or isn't actually a pending-2FA token.
function verifyTwoFactorToken(token) {
  try {
    const decoded = jwt.verify(token, JWT_SECRET, JWT_VERIFY_OPTIONS);
    return decoded && decoded.pending2FA ? decoded : null;
  } catch {
    return null;
  }
}

// Trust the first proxy hop so req.ip / req.secure and the X-Forwarded-* headers
// used below are accurate when this app runs behind a TLS-terminating reverse
// proxy or load balancer (the normal deployment shape for this app).
app.set("trust proxy", 1);
// "/API/Login" is not "/api/login": several checks below go by the exact path
// (the maintenance gate, the no-cache rule, which paths a view-only token
// opens), so a differently-cased address must not reach a route at all.
app.set("case sensitive routing", true);

// The address a limit or lockout is counted against. An IPv6 customer is
// handed a whole /64 block (18 quintillion addresses), so counting each one
// separately would let a single machine walk past every per-address limit:
// IPv6 addresses are counted by their /64 instead.
function clientAddress(req) {
  return fileSigning.addressKey(req && req.ip);
}
app.locals.clientAddress = clientAddress; // for the test suite

// TEMPORARY diagnostic route - registered before anything else (including
// the HTTPS-redirect middleware right below) so it's reachable no matter
// what that logic does with a given request. Visit
// https://fcs.caves.org/api/debug-headers directly in a browser (no login
// needed) to see exactly what headers Plesk's reverse proxy is actually
// sending through - in particular x-forwarded-proto, which the redirect
// middleware below depends on matching exactly "https". Safe to remove
// once the live deployment issue this is diagnosing is resolved; it only
// echoes back the incoming request's own headers, nothing about the
// server's internals or any other request.
// Webmaster-only: it shows how the proxy in front of this app presents a
// request (addresses, forwarded headers), which nobody else needs to see.
app.get("/api/debug-headers", authenticateToken, requireRole("webmaster"), (req, res) => {
  res.json({
    headers: req.headers,
    ip: req.ip,
    ips: req.ips,
    secure: req.secure,
    protocol: req.protocol,
  });
});

// X-Forwarded-Proto can arrive as a comma-separated list when a request
// passes through more than one proxy hop and each one appends its own value
// instead of replacing it (confirmed live: this deployment's nginx->Apache
// chain sends "https, https", not "https" - an exact-match comparison here
// redirected every single request to itself forever, since "https, https"
// !== "https" even though the request genuinely was HTTPS end-to-end). Per
// the de-facto convention for this header, the first (leftmost) value is
// the one nearest the original client and is what matters here. Exported
// for direct unit testing since it's pure and easy to get subtly wrong.
function isRequestOverHttps(forwardedProtoHeader) {
  if (!forwardedProtoHeader) return null; // header absent - caller decides what that means
  return forwardedProtoHeader.split(",")[0].trim().toLowerCase() === "https";
}
app.locals.isRequestOverHttps = isRequestOverHttps;

// Force HTTPS in production. All traffic must be encrypted end-to-end; this
// redirects any request that reached us over plain HTTP (as reported by the
// TLS-terminating proxy via X-Forwarded-Proto) to the HTTPS URL instead of
// serving it.
app.use((req, res, next) => {
  const httpsResult = isRequestOverHttps(req.headers["x-forwarded-proto"]);
  if (isProduction && httpsResult === false) {
    return res.redirect(301, `https://${req.headers.host}${req.originalUrl}`);
  }
  next();
});

// Gzips every compressible response (HTML, JSON, CSS/JS served through
// Express rather than Apache's own static handling) before it goes out.
// Matters most for GET /portal (the ~430KB single-page app markup, sent on
// every visit) and the cave-database/states-config JSON payloads, which
// are plain text and compress 70-85% - directly cuts bandwidth on a
// hosting account with a monthly traffic allowance. Images (the actual
// biggest payload on the page) don't benefit - see the separate fix to
// httpdocs/fcs-logo.png (now fcks-logo.png), which was 2073x2081px (1.6MB) despite never being
// displayed larger than 100px anywhere on the site.
app.use(compression());

// Security headers: locks down where scripts/styles may load from (mitigates
// XSS), enables HSTS so browsers refuse to downgrade this site to plain HTTP,
// and sets the other standard hardening headers (X-Frame-Options, nosniff, etc).
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        // Every library is served from this site (httpdocs/js/vendor), not
        // a CDN: whole-CDN allowlists like unpkg.com let an attacker who
        // finds an injection point load any script ever published to npm,
        // and a compromised CDN could serve altered code to every visitor.
        // 'wasm-unsafe-eval' lets the page (and its workers) compile
        // WebAssembly - the Map Georeferencer's label reader (Tesseract) is
        // WebAssembly. It doesn't allow eval() or new Function().
        // No 'unsafe-inline': a <script> written inside a page doesn't run,
        // so text that slipped into a page can't be run as code. The pages'
        // own code is in files (httpdocs/js); the members-only Map
        // Georeferencer's is allowed by its exact fingerprint instead
        // (georefScriptPolicy below).
        scriptSrc: ["'self'", "'wasm-unsafe-eval'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        fontSrc: ["'self'", "data:"],
        // Only the services the site actually uses - not "any HTTPS site" - so
        // that even if a script injection bug ever slipped through, it would
        // have nowhere to send data (no fetch, and no image request, to an
        // outside server). Add a host here when a feature starts using one.
        // Map tiles and imagery:
        imgSrc: ["'self'", "data:", "blob:", ...MAP_TILE_HOSTS, ...STATE_MAP_HOSTS, ...FILE_SERVER_ORIGINS],
        // Data the page fetches: USGS elevation (3D view, Sink Scan), the US
        // Census road map (Sink Scan), place search (OpenStreetMap Nominatim,
        // Map Georeferencer), and the
        // Esri/USGS map services' own metadata requests:
        connectSrc: ["'self'", "blob:", ...MAP_TILE_HOSTS, "https://hydro.nationalmap.gov", "https://overpass-api.de", "https://fwspublicservices.wim.usgs.gov", "https://tigerweb.geo.census.gov", "https://nominatim.openstreetmap.org", ...STATE_MAP_HOSTS, ...FILE_SERVER_ORIGINS],
        // Scanned cave maps that are PDFs open in a frame; with a file
        // server they come from there
        frameSrc: ["'self'", ...FILE_SERVER_ORIGINS],
        workerSrc: ["'self'", "blob:"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        frameAncestors: ["'self'"],
        // Event handlers written into pages (onclick="...") don't run either:
        // buttons say what they do with data-click="..." instead, which
        // httpdocs/js/actions.js reads and carries out from a fixed list.
        scriptSrcAttr: ["'none'"],
        // helmet includes this directive by default, which tells the browser
        // to rewrite every http: subresource request on the page to https: -
        // including this app's own same-origin requests. That's correct once
        // this is actually served over HTTPS in production, but it silently
        // breaks every asset/API call when running locally over plain HTTP
        // (nothing is listening on 443, so the "upgraded" requests just fail).
        // Only send it once we're actually in production.
        "upgrade-insecure-requests": isProduction ? [] : null,
      },
    },
    crossOriginEmbedderPolicy: false,
    // Nothing on another website has any business loading this site's files
    crossOriginResourcePolicy: { policy: "same-origin" },
    // No "preload": only a registrable domain (caves.org) can be on the
    // browsers' preload list, so on fcs.caves.org it did nothing.
    hsts: {
      maxAge: 31536000,
      includeSubDomains: true,
    },
  })
);

// Browser features the site never uses are switched off for its pages, so
// an injected script couldn't turn on a camera or microphone either. (The map
// can show where you are, so location stays available to the site itself.)
app.use((req, res, next) => {
  res.set("Permissions-Policy", "camera=(), microphone=(), payment=(), usb=(), serial=(), bluetooth=(), midi=(), display-capture=(), browsing-topics=(), geolocation=(self)");
  next();
});

// CORS: only the configured front-end origin(s) may call this API with
// credentials. Set ALLOWED_ORIGINS in .env (comma-separated) for any origin
// besides the production domain (e.g. a local dev server).
const allowedOrigins = (process.env.ALLOWED_ORIGINS || "https://fcs.caves.org")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);

app.use(
  cors({
    origin(origin, callback) {
      // Same-origin requests (no Origin header, e.g. curl or the page's own
      // fetches when served from this app) are always allowed.
      if (!origin || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      callback(new Error("Not allowed by CORS"));
    },
    credentials: true,
  })
);

// Replies carrying site data (the cave database, accounts, narratives,
// submissions...) must never be kept in a browser's disk cache or by any proxy:
// on a shared or stolen computer that cache would still hold every cave
// location after the member logged out. A route that wants caching (map tiles)
// sets its own Cache-Control afterwards, which replaces this.
const NO_STORE_PATHS = /^\/(api\/|get-|save-|delete-|download-narrative-image|upload-narrative-image)/;
app.use((req, res, next) => {
  if (NO_STORE_PATHS.test(req.path)) res.set("Cache-Control", "no-store");
  next();
});

// ---- Staff activity log ----------------------------------------------------
// Every change a webmaster, admin or the Treasurer makes - approving accounts,
// roles, deletions, restores, settings, dues, cave approvals and edits - is
// recorded: who, what, on what, when and from where (never any password).
// Website Management > Staff Activity shows it, so misuse of a staff account,
// or a stolen one, leaves a trail.
const STAFF_LOG_FILE = path.join(DATA_DIR, "staff-activity.json");
const MAX_STAFF_LOG = 10000;
let staffLog = [];
try { const raw = JSON.parse(fs.readFileSync(STAFF_LOG_FILE, "utf8")); if (Array.isArray(raw)) staffLog = raw; } catch { staffLog = []; }
// Routine requests that aren't changes worth a line (or are logged elsewhere)
const STAFF_LOG_SKIP = new Set(["/api/logout", "/api/civic/notices/ack", "/api/reauth", "/api/site-updates/seen", "/api/stats-preferences", "/api/map-preferences", "/api/tips-preferences", "/api/exports", "/api/feedback", "/api/cave-jump/scores", "/api/security-alerts/reviewed", "/api/toggle-2fa", "/api/change-password", "/api/change-username"]);
// The request fields worth recording - names, ids and choices, never secrets
const STAFF_LOG_FIELDS = ["username", "name", "file", "newRole", "status", "id", "caveId", "isTreasurer", "enabled", "action", "key", "type", "newUsername", "reason", "rejectionReason", "maintenanceMode", "readOnlyMode", "bannerEnabled", "largeFilesDisabled", "donateHidden", "paypalAccount", "hiddenTabs", "hiddenMapTools", "amount", "paidOn", "firstName", "lastName"];
app.use((req, res, next) => {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return next();
  res.on("finish", () => { try {
    const u = req.user;
    if (!u || res.statusCode >= 400) return;
    const p = (req.originalUrl || "").split("?")[0];
    if (STAFF_LOG_SKIP.has(p)) return;
    if (/^\/api\/votes\/[^/]+\/ballot$/.test(p)) return; // a staff member's own ballot is secret too
    let isStaff = u.role === "admin" || u.role === "webmaster";
    if (!isStaff && /^\/api\/(dues|users\/[^/]+\/dues)/.test(p)) isStaff = true; // the Treasurer
    if (!isStaff) return;
    const detail = {};
    const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
    for (const k of STAFF_LOG_FIELDS) {
      if (body[k] === undefined) continue;
      const v = body[k];
      detail[k] = typeof v === "string" ? v.slice(0, 200) : Array.isArray(v) ? v.slice(0, 20) : v;
    }
    if (body.proposedData && typeof body.proposedData === "object") detail.fields = Object.keys(body.proposedData).slice(0, 30);
    if (Array.isArray(body.caves)) detail.caves = body.caves.length;
    staffLog.push({
      at: new Date().toISOString(), username: u.username, role: u.role,
      ip: String(req.ip || "").replace(/^::ffff:/, ""),
      method: req.method, path: p.slice(0, 200), detail,
    });
    if (staffLog.length > MAX_STAFF_LOG) staffLog.splice(0, staffLog.length - MAX_STAFF_LOG);
    try { writeFileAtomicSync(STAFF_LOG_FILE, JSON.stringify(staffLog)); } catch (err) { console.error("Could not save the staff activity log:", err.message); }
  } catch (err) { console.error("Staff activity logging failed:", err); } });
  next();
});
// ---- Suspicious activity: automatic, temporary account restriction --------
// Each logged-in account builds up a score from things ordinary use of the
// site never does: calling features its role can't use, probing for pages
// that don't exist, sending hacking-style input (path traversal, script
// tags, SQL fragments), flooding the API, or getting its own current
// password wrong while changing account settings (a hijacked session).
// Points expire after 10 minutes. At SUSPICION_THRESHOLD the account is
// signed out and can't log in until a webmaster lifts it (or, if a length
// is set in siteConfig.autoRestrictMinutes, until that runs out); the
// webmasters are emailed and it shows in Account Management, where a
// webmaster can lift it. Webmaster accounts are never restricted (so the
// site can't lock out its own owner), only reported in the server log.
const SUSPICION_WINDOW_MS = 10 * 60 * 1000;
const SUSPICION_THRESHOLD = 20;
const API_FLOOD_PER_MINUTE = 300;
const suspicionByUser = new Map(); // username -> [{ at, points, reason }]
const apiRateByUser = new Map(); // username -> { minute, count }
// (Attack patterns live in lib/attack-detect.js)

const SUSPICION_LABELS = {
  role: "tried features their role can't use",
  probe: "requested pages that don't exist",
  input: "sent hacking-style input (path tricks, script or database code)",
  flood: "sent an unusually large number of requests",
  password: "entered the wrong current password while changing account settings",
  scrape: "behaved like an automated collector (followed a link only a program can see)",
  decoy: "opened a decoy left for attackers, or used a fake secret from one",
};

function suspicionSummary(events) {
  const counts = {};
  events.forEach((e) => { counts[e.reason] = (counts[e.reason] || 0) + 1; });
  return Object.entries(counts)
    .map(([reason, n]) => `${SUSPICION_LABELS[reason] || reason} (${n}x)`)
    .join("; ");
}

function noteSuspicious(req, points, reason) {
  const username = (req.user && req.user.username) || req.suspectUsername;
  if (!username || !siteConfig.autoRestrictEnabled) return;
  const now = Date.now();
  const events = (suspicionByUser.get(username) || []).filter((e) => now - e.at < SUSPICION_WINDOW_MS);
  events.push({ at: now, points, reason });
  suspicionByUser.delete(username);
  suspicionByUser.set(username, events);
  while (suspicionByUser.size > 2000) suspicionByUser.delete(suspicionByUser.keys().next().value);
  const total = events.reduce((sum, e) => sum + e.points, 0);
  if (total >= SUSPICION_THRESHOLD) {
    suspicionByUser.delete(username);
    restrictAccount(username, suspicionSummary(events), req);
  }
}

function isRestricted(user) {
  if (!user) return false;
  if (user.restrictedIndefinitely) return true;
  return !!user.restrictedUntil && new Date(user.restrictedUntil).getTime() > Date.now();
}

function restrictedMessage(user) {
  if (user.restrictedIndefinitely) {
    return "This account has been restricted because of unusual activity. A webmaster needs to review it before you can log in again. If you think this is a mistake, contact a webmaster.";
  }
  const minutes = Math.max(1, Math.ceil((new Date(user.restrictedUntil).getTime() - Date.now()) / 60000));
  const wait = minutes >= 120 ? `about ${Math.round(minutes / 60)} hours` : `about ${minutes} minute${minutes === 1 ? "" : "s"}`;
  return `This account has been temporarily restricted because of unusual activity. You can log in again in ${wait}. If you think this is a mistake, contact a webmaster.`;
}

function restrictAccount(username, reason, req) {
  try {
    const users = loadUsers();
    const user = users.find((u) => u.username === username);
    if (!user || isRestricted(user)) return;
    if (user.role === "webmaster") {
      console.warn(`Suspicious activity from webmaster account ${username} (not restricted): ${reason}`);
      return;
    }
    const now = new Date();
    // 0 minutes means until a webmaster lifts it
    const minutes = siteConfig.autoRestrictMinutes;
    const howLong = minutes > 0 ? `for ${minutes} minutes` : "until a webmaster lifts it";
    if (minutes > 0) {
      user.restrictedUntil = new Date(now.getTime() + minutes * 60 * 1000).toISOString();
      delete user.restrictedIndefinitely;
    } else {
      user.restrictedIndefinitely = true;
      delete user.restrictedUntil;
    }
    user.restrictedReason = reason;
    user.restrictedAt = now.toISOString();
    user.restrictedIP = req.ip;
    // Ends every session it has open right now
    user.tokenVersion = (user.tokenVersion || 0) + 1;
    user.restrictionLog = [
      ...(user.restrictionLog || []),
      { at: user.restrictedAt, action: "Account Restricted", details: `Automatically, ${howLong}: ${reason}`, ip: req.ip },
    ].slice(-50);
    saveUsers(users);
    endActiveSession(username, "signed out: account restricted");
    console.warn(`Account ${username} automatically restricted ${howLong}: ${reason}`);
    sendAdminNotification(
      getNotificationRecipients(["webmaster"]),
      "Florida Cave and Karst Survey - Account automatically restricted",
      `The account "${untrusted(username, 40)}" (${user.role}) was automatically restricted ${howLong} ` +
        `because it ${untrusted(reason, 300)}.\n\nLast address: ${untrusted(req.ip, 60)}\nRequest (links disabled): ${req.method} ${untrusted(req.originalUrl, 200)}\n\n` +
        (minutes > 0
          ? "It has been signed out and can't log in until the restriction ends. You can lift it early in Account Management."
          : "It has been signed out and can't log in until you lift the restriction in Account Management.")
    ).catch((err) => console.error("Failed to send restriction notice:", err));
  } catch (err) {
    console.error("Failed to restrict account:", err);
  }
}

// ---- Attack detection and the Security Alerts log --------------------------
// Every request is checked for web attacks (lib/attack-detect.js): injection
// attempts in the address or JSON body, attack tools by User-Agent, probes
// for files attackers look for, forged login tokens, and (from /api/login)
// password guessing. Each detection is logged with the attacker's IP and who
// it appears to be - a member's own login, a forged one, an address a member
// has used before, or an anonymous visitor - and shown to webmasters in
// Website Management (Security Alerts), with an email for anything notable.
// A member's own login doing it also counts towards automatic restriction.
const SECURITY_EVENTS_FILE = path.join(DATA_DIR, "security-events.json");
const MAX_SECURITY_EVENTS = 2000;
const MAX_EVENTS_PER_IP_PER_HOUR = 100;
const SECURITY_EMAIL_PER_IP_MS = 6 * 60 * 60 * 1000;
const SECURITY_EMAILS_PER_HOUR = 10;

function loadSecurityEvents() {
  try {
    if (fs.existsSync(SECURITY_EVENTS_FILE)) {
      const data = JSON.parse(fs.readFileSync(SECURITY_EVENTS_FILE, "utf8"));
      if (data && Array.isArray(data.events)) return { events: data.events, reviewedAt: data.reviewedAt || null, virusFindsSeenUntil: Number(data.virusFindsSeenUntil) || 0, fileServerFindsSeenUntil: Number(data.fileServerFindsSeenUntil) || 0 };
    }
  } catch (err) {
    console.error("Error loading security events:", err);
  }
  return { events: [], reviewedAt: null };
}
let securityLog = loadSecurityEvents();
let securityLogSaveTimer = null;
function saveSecurityLogSoon() {
  if (securityLogSaveTimer) return;
  securityLogSaveTimer = setTimeout(() => {
    securityLogSaveTimer = null;
    try {
      writeFileAtomicSync(SECURITY_EVENTS_FILE, JSON.stringify(securityLog));
    } catch (err) {
      console.error("Failed to save security events:", err);
    }
  }, 1500);
  if (securityLogSaveTimer.unref) securityLogSaveTimer.unref();
}

// Usernames whose logins or sign-ups came from this IP (refreshed each minute)
let ipOwners = { at: 0, map: new Map() };
// True if a webmaster has logged in from (or signed up at) this address.
// Webmasters are never locked out or rate-limited at login from their own
// addresses (their account also needs an emailed code when email is set up).
function webmasterSeenAt(ip) {
  const names = membersSeenAt(ip);
  if (!names.length) return false;
  const users = loadUsers();
  return names.some((n) => { const u = users.find((x) => x.username === n); return !!u && u.role === "webmaster"; });
}
function membersSeenAt(ip) {
  if (!ip) return [];
  if (Date.now() - ipOwners.at > 60 * 1000) {
    const map = new Map();
    loadUsers().forEach((u) => {
      [...(Array.isArray(u.loginIPs) ? u.loginIPs : []), u.signupIP].filter(Boolean).forEach((addr) => {
        if (!map.has(addr)) map.set(addr, new Set());
        map.get(addr).add(u.username);
      });
    });
    ipOwners = { at: Date.now(), map };
  }
  return [...(ipOwners.map.get(ip) || [])];
}

function attributeRequest(req) {
  const username = (req.user && req.user.username) || req.suspectUsername;
  if (username) {
    const u = loadUsers().find((x) => x.username === username);
    return { type: "member", username, role: u ? u.role : "unknown" };
  }
  if (req.forgedClaim) return { type: "forged", username: req.forgedClaim, alsoSeenAt: membersSeenAt(req.ip) };
  const seen = membersSeenAt(req.ip);
  if (seen.length) return { type: "ip-match", usernames: seen.slice(0, 10) };
  return { type: "anonymous" };
}

const eventsPerIp = new Map(); // ip -> { hour, count, dropped }
const lastSecurityEmail = new Map(); // ip -> time
let securityEmailWindow = { hour: 0, count: 0 };

// opts.urgent: true - always worth an email (still at most one per address
// every 6 hours); false - never emailed; left out - decided by who sent it
// and how serious it is (securityEventIsUrgent). opts.noSuspicion: don't count it towards restricting the account
// (for events about an account rather than attacks sent from it)
function recordSecurityEvent(req, findings, extraDetail, opts = {}) {
  if (!findings.length) return;
  const hour = Math.floor(Date.now() / 3600000);
  const ip = req.ip || "unknown";
  const rate = eventsPerIp.get(ip);
  const r = rate && rate.hour === hour ? rate : { hour, count: 0, dropped: 0 };
  eventsPerIp.set(ip, r);
  if (eventsPerIp.size > 5000) eventsPerIp.delete(eventsPerIp.keys().next().value);
  if (r.count >= MAX_EVENTS_PER_IP_PER_HOUR) {
    r.dropped++;
    return;
  }
  r.count++;

  const categories = [...new Set(findings.map((f) => f.category))];
  const event = {
    id: crypto.randomBytes(6).toString("hex"),
    at: new Date().toISOString(),
    ip,
    method: req.method,
    url: attackDetect.cleanUrl(req.originalUrl),
    categories,
    severity: attackDetect.worstSeverity(categories),
    samples: findings.slice(0, 4).map((f) => ({ category: f.category, field: f.field || "", sample: String(f.sample || "").slice(0, 200) })),
    userAgent: String(req.headers["user-agent"] || "").slice(0, 200),
    attribution: attributeRequest(req),
  };
  if (extraDetail) event.detail = String(extraDetail).slice(0, 200);
  if (typeof opts.urgent === "boolean") event.urgent = opts.urgent;
  securityLog.events.push(event);
  if (securityLog.events.length > MAX_SECURITY_EVENTS) securityLog.events.splice(0, securityLog.events.length - MAX_SECURITY_EVENTS);
  saveSecurityLogSoon();
  console.warn(`Security event from ${ip} (${event.attribution.type}${event.attribution.username ? " " + event.attribution.username : ""}): ${categories.join(", ")} - ${event.method} ${event.url}`);

  // A member's own login sending attacks counts towards restricting it
  if (event.attribution.type === "member" && event.severity !== "low" && !opts.noSuspicion) noteSuspicious(req, 5, "input");
  maybeEmailSecurityEvent(event, r.count);
}

function describeAttribution(a) {
  switch (a.type) {
    case "member": return `Member account "${a.username}" (${a.role}), using its own login`;
    case "forged": return `Someone with a forged or tampered login token claiming to be "${a.username}"` +
      (a.alsoSeenAt && a.alsoSeenAt.length ? ` (this address has also been used by: ${a.alsoSeenAt.join(", ")})` : "");
    case "ip-match": return `No login, but this address has been used by member account(s): ${a.usernames.join(", ")}`;
    default: return "Anonymous: no login, and the address has never been used by a member (likely a random attack or bot)";
  }
}

// Only what is likely to matter is emailed; everything is still listed in
// Website Management > Security Alerts. Any public website gets a steady
// stream of bots trying the same tricks (even "high" ones like a path trick
// for /proc/self/environ), so an anonymous address is only emailed for a
// sustained attack.
const SUSTAINED_ATTACK_PER_HOUR = 10;
function securityEventIsUrgent(event, eventsFromIpThisHour) {
  if (typeof event.urgent === "boolean") return event.urgent;           // see recordSecurityEvent's opts.urgent
  const who = event.attribution.type;
  if (who === "forged") return true;                                    // someone holds a tampered login token
  if (who === "member") return event.severity !== "low";                // attacks from a member's own login
  if (who === "ip-match") return event.severity === "high";             // from an address a member has used
  return event.severity === "high" && eventsFromIpThisHour >= SUSTAINED_ATTACK_PER_HOUR;
}
app.locals.securityEventIsUrgent = securityEventIsUrgent; // for the test suite

function maybeEmailSecurityEvent(event, eventsFromIpThisHour) {
  if (!securityEventIsUrgent(event, eventsFromIpThisHour)) return;
  const now = Date.now();
  if (now - (lastSecurityEmail.get(event.ip) || 0) < SECURITY_EMAIL_PER_IP_MS) return;
  const hour = Math.floor(now / 3600000);
  if (securityEmailWindow.hour !== hour) securityEmailWindow = { hour, count: 0 };
  if (securityEmailWindow.count >= SECURITY_EMAILS_PER_HOUR) return;
  securityEmailWindow.count++;
  lastSecurityEmail.set(event.ip, now);
  if (lastSecurityEmail.size > 5000) lastSecurityEmail.delete(lastSecurityEmail.keys().next().value);

  const labels = event.categories.map((c) => attackDetect.CATEGORY_LABELS[c] || c).join(", ");
  const text =
    `The website detected ${event.urgent ? "something that needs a look" : "a possible attack"}.\n\n` +
    `What: ${labels} (severity: ${event.severity})\n` +
    `Who: ${untrusted(describeAttribution(event.attribution), 400)}\n` +
    `IP address: ${untrusted(event.ip, 60)}\n` +
    `When: ${event.at}\n` +
    "(Everything below came from the attacker's own request. Links in it are disabled: don't follow or copy anything from it.)\n" +
    `Request: ${event.method} ${untrusted(event.url, 300)}\n` +
    (event.samples.length ? `Matched: ${event.samples.map((s) => untrusted(`${s.field ? s.field + ": " : ""}${s.sample}`, 160)).join(" | ")}\n` : "") +
    (event.detail ? `Detail: ${untrusted(event.detail, 300)}\n` : "") +
    `Browser/tool: ${untrusted(event.userAgent || "(none given)", 200)}\n\n` +
    `You're only emailed about serious events: forged logins, repeated wrong two-factor codes, viruses in uploads, webmaster sign-ins from a new place, attacks from a member's login or address, and sustained attacks (${SUSTAINED_ATTACK_PER_HOUR}+ an hour from one address). Everything else is listed in Website Management > Security Alerts. You'll get at most one email per address every 6 hours.`;
  sendAdminNotification(getNotificationRecipients(["webmaster"]), `Florida Cave and Karst Survey - Security alert: ${labels}`, text)
    .catch((err) => console.error("Failed to send security alert:", err));
}

// The "access denied" lockout screen (views/security-lockout.html): a retro
// terminal that denies access, then a window with a cartoon caver - wagging
// a pointer finger for a wrong password ("password"), or giving the middle
// finger and showing the logged IP for an attack or a restricted account
// ("attack"). The template is read once; only the mode and the visitor's own
// address (digits, a-f, ":" and "." only) are put into it.
const LOCKOUT_TEMPLATE = fs.readFileSync(path.join(__dirname, "views", "security-lockout.html"), "utf8");

// How often the lockout screen was shown, by version, per day (Florida
// time), for Website Management > Security Alerts. Kept in a file of its
// own, so clearing the alerts log doesn't reset it. Opening it for fun from
// the Magic Word link (?play=1) isn't counted, and the same address seeing
// the same version again within 2 minutes (a reload) counts once.
const LOCKOUT_STATS_FILE = path.join(DATA_DIR, "lockout-stats.json");
const LOCKOUT_STATS_DAYS = 400;
let lockoutStats = (() => {
  try {
    if (fs.existsSync(LOCKOUT_STATS_FILE)) {
      const d = JSON.parse(fs.readFileSync(LOCKOUT_STATS_FILE, "utf8"));
      if (d && d.days && typeof d.days === "object" && d.total) return d;
    }
  } catch (err) {
    console.error("Error loading lockout counts:", err);
  }
  return { since: new Date().toISOString(), total: { password: 0, attack: 0 }, days: {} };
})();
if (!Array.isArray(lockoutStats.recent)) lockoutStats.recent = [];
const LOCKOUT_RECENT_MAX = 100;
let lockoutStatsTimer = null;
const lockoutSeen = new Map(); // "ip mode" -> time
const floridaDay = (t = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(t);
// mode: "password", "attack", or "curious" (the address opened by hand or by a bot)
function countLockout(req, mode, who = "") {
  const key = `${req.ip} ${mode}`;
  const now = Date.now();
  if (now - (lockoutSeen.get(key) || 0) < 2 * 60 * 1000) return;
  lockoutSeen.set(key, now);
  if (lockoutSeen.size > 5000) lockoutSeen.delete(lockoutSeen.keys().next().value);
  const day = floridaDay();
  const d = lockoutStats.days[day] || (lockoutStats.days[day] = { password: 0, attack: 0 });
  d[mode] = (d[mode] || 0) + 1;
  lockoutStats.recent.unshift({ at: new Date(now).toISOString(), ip: String(req.ip || "unknown").replace(/^::ffff:/, "").slice(0, 45), mode,
    who: String(who || "").slice(0, 60), agent: String(req.headers["user-agent"] || "").slice(0, 160) });
  lockoutStats.recent.length = Math.min(lockoutStats.recent.length, LOCKOUT_RECENT_MAX);
  lockoutStats.total[mode] = (lockoutStats.total[mode] || 0) + 1;
  const days = Object.keys(lockoutStats.days).sort();
  days.slice(0, Math.max(0, days.length - LOCKOUT_STATS_DAYS)).forEach((k) => delete lockoutStats.days[k]);
  if (!lockoutStatsTimer) {
    lockoutStatsTimer = setTimeout(() => {
      lockoutStatsTimer = null;
      try {
        writeFileAtomicSync(LOCKOUT_STATS_FILE, JSON.stringify(lockoutStats));
      } catch (err) {
        console.error("Failed to save lockout counts:", err);
      }
    }, 1500);
    if (lockoutStatsTimer.unref) lockoutStatsTimer.unref();
  }
}
// Totals for today, the last 7 and 30 days, and since counting began
function lockoutSummary() {
  const sum = (n) => {
    const out = { password: 0, attack: 0, curious: 0 };
    for (let i = 0; i < n; i++) {
      const d = lockoutStats.days[floridaDay(new Date(Date.now() - i * 86400000))];
      if (d) { out.password += d.password || 0; out.attack += d.attack || 0; out.curious += d.curious || 0; }
    }
    return out;
  };
  return { since: lockoutStats.since, today: sum(1), week: sum(7), month: sum(30), total: { curious: 0, ...lockoutStats.total }, recent: lockoutStats.recent.slice(0, 50) };
}

// The page itself can be opened by anyone (a bot following the Magic Word
// link, someone typing the address), so a visit to /security-lockout is only
// counted when this site really just sent that address there: a lockout, a
// session ended for wrong passwords, a restricted account or a blocked attack.
const lockoutsIssued = new Map(); // "ip mode" -> time
function noteLockoutIssued(req, mode, who = "") {
  lockoutsIssued.set(`${req.ip} ${mode}`, { at: Date.now(), who });
  if (lockoutsIssued.size > 5000) lockoutsIssued.delete(lockoutsIssued.keys().next().value);
}
function takeLockoutIssued(req, mode) {
  const key = `${req.ip} ${mode}`;
  const issued = lockoutsIssued.get(key); // kept, so a reload counts the same way (once, see countLockout)
  return issued && Date.now() - issued.at < 10 * 60 * 1000 ? issued : null;
}
function sendLockoutPage(req, res, mode, status = 200, count = mode, who = "") {
  if (count && req.query.play !== "1") countLockout(req, count, who);
  const ip = String(req.ip || "unknown").replace(/^::ffff:/, "").replace(/[^0-9A-Fa-f:.]/g, "").slice(0, 45) || "unknown";
  const html = LOCKOUT_TEMPLATE.replace("{{MODE}}", mode === "attack" ? "attack" : "password").replace("{{IP}}", ip);
  res.status(status).set({ "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }).send(html);
}
app.get("/security-lockout", (req, res) => {
  const mode = req.query.mode === "attack" ? "attack" : "password";
  const issued = takeLockoutIssued(req, mode);
  // sent here by the home file server for an attack on it
  if (!issued && mode === "attack" && req.query.from === "files") return sendLockoutPage(req, res, "attack", 200, "attack", "file server");
  // not sent here by the site: someone curious, or a bot following the link
  sendLockoutPage(req, res, mode, 200, issued ? mode : "curious", issued ? issued.who : "");
});

// Injection-type findings that, in a page a browser opens without a real
// login, mean an attack worth stopping (not just logging)
const BLOCKING_CATEGORIES = new Set(["sqli", "xss", "traversal", "command", "template", "nosql", "forged"]);
// For a page a browser opens, also: attack tools, and probes for files this
// site doesn't have (/.env, /wp-login.php, ...)
const PAGE_BLOCKING_CATEGORIES = new Set([...BLOCKING_CATEGORIES, "tool", "probe"]);

// ---- Automated collectors ("scrapers") - see lib/scrape-guard.js ----------
//
// What crawlers are told (robots.txt and a header on every reply), and the
// ones that are refused outright: AI and data-harvesting crawlers everywhere,
// scripts using a programming library's default name everywhere but the
// front page and the status check.
const blockedAddresses = new scrapeGuard.AddressBlocks();
app.locals.blockedAddresses = blockedAddresses; // for the test suite
// The home file server refuses the same addresses: it's sent the list a few
// seconds after each new block, and every 10 minutes (after it restarts)
let blockPushTimer = null;
function sendBlocksToFileServer() {
  if (!fileStore || !fileStore.remote || typeof fileStore.setBlocked !== "function") return Promise.resolve(null);
  return fileStore.setBlocked(blockedAddresses.list()).catch((e) => { console.error("Couldn't send the block list to the file server:", e.message); return null; });
}
function sendBlocksSoon() {
  if (blockPushTimer) return;
  blockPushTimer = setTimeout(() => { blockPushTimer = null; sendBlocksToFileServer(); }, 3000);
  if (blockPushTimer.unref) blockPushTimer.unref();
}
{
  const block = blockedAddresses.block.bind(blockedAddresses);
  blockedAddresses.block = (...args) => { block(...args); sendBlocksSoon(); };
}
if (process.env.NODE_ENV !== "test") setInterval(sendBlocksToFileServer, 10 * 60 * 1000).unref();
app.locals.sendBlocksToFileServer = sendBlocksToFileServer; // for the test suite
const TRAP_BLOCK_MS = 12 * 60 * 60 * 1000;
// (robots.txt's "keep out" list also names the decoys: see lib/decoys.js)
app.get("/robots.txt", (req, res) => res.type("text/plain").set("Cache-Control", "public, max-age=3600").send(scrapeGuard.ROBOTS_TXT + decoys.ROBOTS_BAIT));
app.use((req, res, next) => {
  res.setHeader("X-Robots-Tag", req.path === "/" ? scrapeGuard.ROBOTS_HEADER_FRONT_PAGE : scrapeGuard.ROBOTS_HEADER);
  const kind = scrapeGuard.automatedKind(req.headers["user-agent"], req.path);
  if (kind) {
    recordSecurityEvent(req, [{ category: "scraper", field: "User-Agent", sample: kind === "crawler" ? "A crawler that collects pages" : "A script, not a browser" }], "Refused");
    return res.status(403).type("text/plain").send("Automated access to this site is not allowed.");
  }
  // An address that followed the trap link is refused for a while
  if (blockedAddresses.isBlocked(clientAddress(req))) {
    if (req.method === "GET" && /text\/html/.test(String(req.headers.accept || ""))) return sendLockoutPage(req, res, "attack", 403);
    noteLockoutIssued(req, "attack");
    return res.status(403).json({ error: "Access denied.", lockout: "attack" });
  }
  next();
});

// Who a request claims to come from (from its login token), for scoring and
// attributing requests that never reach a route's own login check. Only
// ever used to add points or label an alert, never to grant access.
app.use((req, res, next) => {
  const h = req.headers["authorization"];
  const token = h && h.startsWith("Bearer ") ? h.slice(7) : typeof req.query.token === "string" ? req.query.token : null;
  const findings = attackDetect.scanRequestLine({
    originalUrl: req.originalUrl,
    path: req.path,
    userAgent: req.headers["user-agent"],
  });
  if (token) {
    try {
      const d = jwt.verify(token, JWT_SECRET, JWT_VERIFY_OPTIONS);
      if (d && !d.pending2FA && d.username) req.suspectUsername = d.username;
    } catch (err) {
      // An expired login is normal. A token that isn't signed with this
      // site's secret was made or altered by someone else.
      if (err && err.name === "JsonWebTokenError" && /signature|algorithm/i.test(err.message)) {
        const claimed = jwt.decode(token);
        req.forgedClaim = claimed && typeof claimed.username === "string" ? claimed.username.slice(0, 40) : "(no username)";
        findings.push({ category: "forged", field: "login token", sample: `claims to be "${req.forgedClaim}" (${err.message})` });
      }
    }
  }
  // A fake secret from a decoy, sent back: whoever sends it took the bait
  const canary = decoys.findCanary(`${req.originalUrl}\n${JSON.stringify(req.headers)}`, decoyCanaries());
  if (canary) return caughtWithCanary(req, res, canary);
  if (req.suspectUsername && req.path.startsWith("/api/") && !req.path.startsWith("/api/sqlite-hillshades/tiles/")) {
    const minute = Math.floor(Date.now() / 60000);
    const r = apiRateByUser.get(req.suspectUsername);
    const rate = r && r.minute === minute ? r : { minute, count: 0 };
    rate.count++;
    apiRateByUser.set(req.suspectUsername, rate);
    if (apiRateByUser.size > 2000) apiRateByUser.delete(apiRateByUser.keys().next().value);
    if (rate.count === API_FLOOD_PER_MINUTE) noteSuspicious(req, 10, "flood");
  }
  // A browser opening a page with an attack in its address, with no login of
  // its own (or a forged one), gets the lockout screen instead of the page.
  // Requests that could belong to a member (a valid login, or an address a
  // member has used) are only logged, never shown it, in case of a false alarm.
  const isPageLoad = req.method === "GET" && /text\/html/.test(String(req.headers.accept || ""));
  const blockable = findings.some((f) => (isPageLoad ? PAGE_BLOCKING_CATEGORIES : BLOCKING_CATEGORIES).has(f.category));
  // The page's own requests (/api/...) are refused the same way, with a reply
  // that makes the page show the lockout screen (see the fetch wrapper at the
  // top of portal.html)
  const isApiCall = !isPageLoad && req.path.startsWith("/api/");
  let blocked = false;
  if ((isPageLoad || isApiCall) && blockable && !req.suspectUsername && (req.forgedClaim || membersSeenAt(req.ip).length === 0)) {
    blocked = true;
  }

  // The JSON body is only read by each route, so it's checked once the
  // request is over (the routes' own validation and sanitizing still apply)
  // (Nothing in here may throw: an error in an event handler like this one
  // isn't tied to a request, so it would stop the whole server.)
  res.on("close", () => {
    try {
      // (a decoy logs its own visit: not again as a probe)
      const all = decoys.isDecoyPath(req.path) ? findings.filter((f) => f.category !== "probe") : findings.slice();
      if (req.body && typeof req.body === "object" && req.method !== "GET") {
        attackDetect.scanBody(req.body).forEach((f) => all.push(f));
        // (typed into a form, e.g. the fake admin password at the real login)
        const inBody = decoys.findCanary(JSON.stringify(req.body), decoyCanaries());
        if (inBody) caughtWithCanary(req, null, inBody);
      }
      if (all.length) recordSecurityEvent(req, all, blocked ? "Shown the lockout screen instead of the page" : undefined);
    } catch (err) {
      console.error("Attack check of a request failed:", err);
    }
  });
  if (blocked && isApiCall) { noteLockoutIssued(req, "attack"); return res.status(403).json({ error: "Access denied.", lockout: "attack" }); }
  if (blocked) return sendLockoutPage(req, res, "attack", 403);
  next();
});

// The trap: a link in the page that no person can see or click, and that
// robots.txt tells honest crawlers to leave alone. Whatever opens it is a
// program walking every link. A signed-in account is scored (twice restricts
// it); an address no member has used is refused for 12 hours.
app.all(scrapeGuard.TRAP_PATH, (req, res) => {
  const known = req.suspectUsername || membersSeenAt(req.ip).length > 0;
  recordSecurityEvent(req, [{ category: "scraper", field: "address", sample: "Followed the hidden trap link" }], known ? undefined : "Address refused for 12 hours");
  if (req.suspectUsername) noteSuspicious(req, 10, "scrape");
  else if (!known) blockedAddresses.block(clientAddress(req), TRAP_BLOCK_MS);
  if (webmasterSeenAt(req.ip)) return res.status(404).type("text/plain").send("Not found");
  sendLockoutPage(req, res, "attack", 403);
});

// Decoys (lib/decoys.js): a fake old admin panel and admin API, named only
// in robots.txt's "keep out" list and a comment in the page's source, and
// fake settings files (/.env and the like). They hand out fake secrets.
// Opening one is logged and, from an address no member has used, refused
// for 12 hours; a webmaster's own address just gets "Not found".
let decoyCanaryCache = null;
function decoyCanaries() {
  if (!decoyCanaryCache) decoyCanaryCache = decoys.loadCanaries(DATA_DIR);
  return decoyCanaryCache;
}
app.locals.decoyCanaries = decoyCanaries; // for the test suite
function blockUnlessMember(req) {
  if (req.suspectUsername) { noteSuspicious(req, 10, "decoy"); return false; }
  if (membersSeenAt(req.ip).length > 0) return false;
  blockedAddresses.block(clientAddress(req), TRAP_BLOCK_MS);
  return true;
}
// Someone sent back a fake secret: always worth an email
function caughtWithCanary(req, res, which) {
  const blocked = webmasterSeenAt(req.ip) ? false : blockUnlessMember(req);
  recordSecurityEvent(req, [{ category: "canary", field: "request", sample: `Used ${which}, which only the decoys hand out` }],
    blocked ? "Address refused for 12 hours" : undefined, { urgent: true });
  if (!res || res.headersSent) return;
  noteLockoutIssued(req, "attack");
  if (req.method === "GET" && /text\/html/.test(String(req.headers.accept || ""))) return sendLockoutPage(req, res, "attack", 403);
  res.status(403).json({ error: "Access denied.", lockout: "attack" });
}
app.use((req, res, next) => {
  const kind = decoys.isDecoyPath(req.path);
  if (!kind) return next();
  if (webmasterSeenAt(req.ip)) return res.status(404).type("text/plain").send("Not found");
  const blocked = blockUnlessMember(req);
  recordSecurityEvent(req, [{ category: "decoy", field: "address", sample: `Opened the decoy ${kind}` }], blocked ? "Given fake secrets; address refused for 12 hours" : "Given fake secrets");
  const c = decoyCanaries();
  res.set("Cache-Control", "no-store");
  if (kind === "settings file") return res.type("text/plain").send(decoys.fakeSettingsFile(c));
  if (kind === "admin API") return res.json(decoys.fakeAdminConfig(c));
  if (kind === "settings API") return res.json(decoys.fakeApiSettings(c));
  res.type("html").send(decoys.fakeAdminPage());
});

// Visitors who aren't signed in only need the sign-in page and its files.
// One address asking for much more than that is a program, not a person.
const anonymousLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 600,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: clientAddress,
  skip: (req) => process.env.NODE_ENV === "test" || !!req.suspectUsername,
  message: { error: "Too many requests. Please wait a few minutes and try again." },
});
app.use(anonymousLimiter);

// A signed-in account taking far more narratives, photos or maps than anyone
// reading the site would. Counts DIFFERENT items per account, per hour and
// per day; looking at the same one again never counts. Over the limit, more
// are refused until the time is up, and the webmasters are told once a day.
// Staff get five times the room, since bulk work is part of their role.
const BULK_LIMITS = {
  narratives: { label: "narratives", perHour: 150, perDay: 600 },
  photos: { label: "photos", perHour: 800, perDay: 3000 },
  maps: { label: "map files", perHour: 200, perDay: 600 },
};
const bulkWatches = Object.fromEntries(Object.entries(BULK_LIMITS).map(([k, v]) => [k, new scrapeGuard.BulkWatch(v)]));
app.locals.bulkWatches = bulkWatches; // for the test suite
function bulkGuard(kind, itemOf) {
  const { label } = BULK_LIMITS[kind];
  return (req, res, next) => {
    if (req.method !== "GET" || !req.user) return next();
    let item;
    try { item = itemOf(req); } catch { item = null; }
    if (!item) return next();
    const staff = req.user.role === "admin" || req.user.role === "webmaster";
    const result = bulkWatches[kind].take(req.user.username, item, { scale: staff ? 5 : 1 });
    if (result.allowed) return next();
    if (result.firstRefusal) {
      const taken = `${result.hour} different ${label} in the last hour, ${result.day} in the last day`;
      console.warn(`Possible scraping by ${req.user.username}: ${taken}`);
      try {
        recordSecurityEvent(req, [{ category: "scraper", field: label, sample: `Took ${taken}` }], "Further ones refused for now");
        sendAdminNotification(
          getNotificationRecipients(["webmaster"]),
          "Florida Cave and Karst Survey - Possible bulk copying by an account",
          `The account "${untrusted(req.user.username, 40)}" (${req.user.role}) opened ${taken}. That is far more than someone reading the site would, ` +
            `so more ${label} are being refused for that account until the ${result.window} is up. Nothing else about the account has changed.\n\n` +
            `Address: ${untrusted(req.ip, 60)}\n\nWhat it took is listed in Website Management > Download Log. If this is someone copying the survey's data, ` +
            `you can restrict the account in Account Management.`
        ).catch((err) => console.error("Failed to send bulk-copying alert:", err));
      } catch (err) {
        console.error("Could not report possible scraping:", err);
      }
    }
    res.status(429).json({ error: `You've opened a very large number of ${label}. Please try again ${result.window === "day" ? "tomorrow" : "in an hour"}.` });
  };
}

// ---- Website management: maintenance mode + site-wide banner --------------
//
// Runtime, webmaster-editable settings (Website Management tab). Stored the
// same way as users.json/cave-database.json - loaded once at boot, written
// (with a backup first) whenever a webmaster changes something via
// POST /api/site-config.
const DEFAULT_SITE_CONFIG = {
  // Where "Open the NSS Member Directory" goes (Account Management)
  nssDirectoryUrl: "https://caves.org/",
  maintenanceMode: false,
  maintenanceMessage: "",
  // Optional automatic window (ISO datetime strings): maintenance turns
  // itself on/off at these times without anyone needing to be online to
  // flip the manual toggle - see isMaintenanceActive() below. Either both
  // are set or neither is; a lone start or end is ignored.
  scheduledMaintenanceStart: "",
  scheduledMaintenanceEnd: "",
  bannerEnabled: false,
  bannerMessage: "",
  bannerColor: "yellow",
  // Lets content stay browsable while blocking new member-submitted
  // writes (proposals, narratives) - a lighter option than full
  // maintenance mode. See requireNotReadOnly() below.
  readOnlyMode: false,
  readOnlyMessage: "",
  // Blocks both uploading AND serving large files (narrative photos, cave
  // map GeoTIFFs/shapefiles) while the site's storage/bandwidth isn't set
  // up to handle them yet - everything else (submitting/editing cave data,
  // narratives themselves) keeps working normally. Unlike readOnlyMode,
  // this applies to every role including admin/webmaster - the constraint
  // is server capacity, not who's trusted to write. See
  // requireLargeFilesEnabled() below.
  disableLargeFiles: false,
  disableLargeFilesMessage: "",
  // Hides the PayPal Donate button everywhere (the header and the
  // maintenance page), e.g. while the PayPal account is being changed
  donateHidden: false,
  // The PayPal account the Donate button and the dues payment links go to:
  // its email address, or a paypal.com / paypal.me link (lib/dues.js)
  paypalAccount: dues.DEFAULT_PAYPAL_ACCOUNT,
  // Per-account login lockout policy (see /api/login) - was previously
  // hardcoded; exposed here so a webmaster can tune it without a deploy.
  loginLockoutThreshold: 6,
  loginLockoutMinutes: 15,
  // Automatic restriction of logged-in accounts that act maliciously (see
  // "Suspicious activity" below)
  autoRestrictEnabled: true,
  // 0 = until a webmaster lifts it
  autoRestrictMinutes: 0,
  // Tab IDs (data-tab values in portal.html's tab bar) currently hidden
  // site-wide - for taking a broken or in-progress feature out of
  // circulation without a deploy. Hidden from members and admins only:
  // webmasters always keep every tab (marked "hidden"), so they can keep
  // working on it. See HIDEABLE_TABS below for why Account Management and
  // Website Management can never be in this list.
  hiddenTabs: [],
  // Interactive Map tools hidden from everyone but webmasters (see HIDEABLE_MAP_TOOLS) - unlike
  // hiddenTabs, webmasters always keep them, so they can still use and manage them.
  hiddenMapTools: [],
  // Membership dues (see lib/dues.js). The access switch is OFF by
  // default: with it off, dues are only tracked and emailed about, and
  // nobody is ever blocked.
  duesAmount: 15,
  duesReminderDays: 30,
  duesEnforcement: false,
};

// The only tabs a webmaster is allowed to hide via hiddenTabs above.
// Account Management and Website Management are deliberately excluded -
// hiding Website Management would remove the only place to ever un-hide
// anything again, and hiding Account Management would do the same for
// user/role management. Keep this in sync with the data-tab values in
// portal.html's tab bar.
// Parts of the Interactive Map tab a webmaster can hide from everyone else (not from webmasters).
const HIDEABLE_MAP_TOOLS = ["cave-map-overlays", "cave-map-upload", "georeferencer", "reported-sinkholes"];

const HIDEABLE_TABS = [
  "pending-submissions",
  "approved-submissions",
  "cave-database",
  "map-tab",
  "statistics",
  "edit-cave-tab",
  "cave-maps-section",
  "narrative-tab",
  // Not a tab in the bar: the Cave Profile page. Hidden from everyone but
  // webmasters (who keep it, to work on it), and its data route refuses
  // other roles while it's hidden.
  "cave-profile",
];

function loadSiteConfig() {
  try {
    if (fs.existsSync(SITE_CONFIG_FILE)) {
      const data = JSON.parse(fs.readFileSync(SITE_CONFIG_FILE, "utf-8"));
      return { ...DEFAULT_SITE_CONFIG, ...data };
    }
  } catch (err) {
    console.error("Error loading site config, using defaults:", err);
  }
  return { ...DEFAULT_SITE_CONFIG };
}

function saveSiteConfig(config) {
  backupDataFile(SITE_CONFIG_FILE);
  writeFileAtomicSync(SITE_CONFIG_FILE, JSON.stringify(config, null, 2));
}

let siteConfig = loadSiteConfig();

// The *effective* maintenance state: either the manual toggle is on, or
// right now falls inside a configured scheduled window. Everything that
// gates on maintenance mode (the /api/* gate, "/" vs "/portal") checks
// this, not siteConfig.maintenanceMode directly, so a scheduled window
// actually takes effect without anyone needing to flip the switch live.
function isMaintenanceActive() {
  if (siteConfig.maintenanceMode) return true;
  if (!siteConfig.scheduledMaintenanceStart || !siteConfig.scheduledMaintenanceEnd) return false;
  const start = new Date(siteConfig.scheduledMaintenanceStart).getTime();
  const end = new Date(siteConfig.scheduledMaintenanceEnd).getTime();
  if (isNaN(start) || isNaN(end)) return false;
  const now = Date.now();
  return now >= start && now <= end;
}

// Blocks a member from creating/editing member-authored content (a new or
// edited cave proposal, a narrative, a narrative image) while read-only
// mode is on - content stays fully browsable, just not writable. Must run
// after authenticateToken. Admin/webmaster are never blocked, matching
// every other site-wide gate in this file.
function requireNotReadOnly(req, res, next) {
  const role = req.user && req.user.role;
  if (!siteConfig.readOnlyMode || role === "admin" || role === "webmaster") {
    return next();
  }
  res.status(403).json({
    error: siteConfig.readOnlyMessage || "The site is currently read-only. New submissions and edits are temporarily disabled.",
    readOnly: true,
  });
}

// Blocks uploading or serving narrative photos and cave map files (GeoTIFFs,
// shapefiles) while disableLargeFiles is on - see DEFAULT_SITE_CONFIG above.
// No role exemption, unlike requireNotReadOnly: this exists because the
// server isn't set up to handle large files yet, a constraint that applies
// regardless of who's uploading or downloading.
function requireLargeFilesEnabled(req, res, next) {
  if (!siteConfig.disableLargeFiles) return next();
  res.status(403).json({
    error:
      siteConfig.disableLargeFilesMessage ||
      "Photo and map file uploads/downloads are temporarily disabled while additional server storage is set up.",
    largeFilesDisabled: true,
  });
}

// Turns a webmaster-typed plain-text banner message into safe HTML, with
// links and email addresses made clickable so the webmaster never has to
// write HTML:
//   https://example.org/x, http://...    -> link (new tab)
//   www.caves.org, fcs.caves.org/portal  -> link to https://... (new tab)
//   someone@caves.org                    -> mailto: link (opens email app)
// A full stop, comma or closing bracket right after a link is treated as
// punctuation, not part of the link.
//
// Safety: the typed text is first reduced to plain, escaped text (any typed
// tags are dropped, <script> contents and all), the links are added to that,
// and the result goes through sanitize-html with a tight allowlist (only
// <a> with href/target/rel, only http/https/mailto) as the actual
// enforcement. Same defense-in-depth pattern as NARRATIVE_SANITIZE_OPTIONS
// below, with a far smaller allowlist for a one-line banner.
const BANNER_SANITIZE_OPTIONS = {
  allowedTags: ["a"],
  allowedAttributes: { a: ["href", "target", "rel"] },
  allowedSchemes: ["http", "https", "mailto"],
};

// Characters allowed inside a link: anything but whitespace, quotes and
// angle brackets - including the escaped forms of those (&quot; &lt; ...)
// that the plain-text step produces
const LINK_CHAR = String.raw`(?:(?!&(?:quot|#x27|#39|lt|gt|nbsp);)[^\s<>"'])`;
const BANNER_LINK_RE = new RegExp(
  String.raw`(?<![\w@./-])(?:` +
    // 1: full URL with a scheme
    String.raw`(https?:\/\/${LINK_CHAR}+)` +
    // 2: email address
    String.raw`|([A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})` +
    // 3: www. address without a scheme
    String.raw`|(www\.[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+(?:\/${LINK_CHAR}*)?)` +
    // 4: bare domain with a common ending, e.g. fcs.caves.org/portal
    String.raw`|((?:[A-Za-z0-9-]+\.)+(?:com|org|net|gov|edu|us|info|io|mil|biz)(?![A-Za-z0-9-])(?:\/${LINK_CHAR}*)?)` +
    String.raw`)`,
  "g"
);

// Sentence punctuation after a link isn't part of it; a closing bracket is
// kept only if the link itself opened one (e.g. Wikipedia-style links)
function splitTrailingPunctuation(link) {
  let end = link.length;
  for (;;) {
    const ch = link[end - 1];
    if (/[.,;:!?]/.test(ch)) { end--; continue; }
    if (ch === ")" || ch === "]") {
      const open = ch === ")" ? "(" : "[";
      const body = link.slice(0, end);
      if (body.split(open).length - 1 < body.split(ch).length - 1) { end--; continue; }
    }
    break;
  }
  return [link.slice(0, end), link.slice(end)];
}

function bannerMessageToHtml(text) {
  if (!text) return "";
  // Plain, escaped text: typed tags (and <script>/<style> contents) gone
  const plain = sanitizeHtml(String(text), { allowedTags: [], allowedAttributes: {} });
  const linkified = plain.replace(BANNER_LINK_RE, (match, url, email, www, bare) => {
    const [link, trailing] = splitTrailingPunctuation(match);
    if (!link) return match;
    if (email) return `<a href="mailto:${link}">${link}</a>${trailing}`;
    const href = url ? link : `https://${link}`;
    return `<a href="${href}" target="_blank" rel="noopener noreferrer">${link}</a>${trailing}`;
  });
  return sanitizeHtml(linkified, BANNER_SANITIZE_OPTIONS);
}

// Public - the banner and the "are we in maintenance mode" check both need
// to work for a visitor who isn't logged in yet (or ever will be). Login
// lockout policy is deliberately NOT included here (see GET /api/site-config
// below) - no reason to hand an attacker the exact threshold/window.
app.get("/api/site-status", (req, res) => {
  res.json({
    maintenanceMode: siteConfig.maintenanceMode,
    maintenanceActive: isMaintenanceActive(),
    maintenanceMessage: siteConfig.maintenanceMessage,
    scheduledMaintenanceStart: siteConfig.scheduledMaintenanceStart,
    scheduledMaintenanceEnd: siteConfig.scheduledMaintenanceEnd,
    bannerEnabled: siteConfig.bannerEnabled,
    bannerMessage: siteConfig.bannerMessage,
    bannerHtml: bannerMessageToHtml(siteConfig.bannerMessage),
    bannerColor: siteConfig.bannerColor,
    readOnlyMode: siteConfig.readOnlyMode,
    readOnlyMessage: siteConfig.readOnlyMessage,
    disableLargeFiles: siteConfig.disableLargeFiles,
    disableLargeFilesMessage: siteConfig.disableLargeFilesMessage,
    donateHidden: !!siteConfig.donateHidden,
    donateUrl: dues.paypalDonateLink(siteConfig.paypalAccount),
    hiddenTabs: siteConfig.hiddenTabs,
    hiddenMapTools: siteConfig.hiddenMapTools,
  });
});

// The links the PayPal setting makes, for the webmaster to try
function paypalPreview() {
  return {
    donateUrl: dues.paypalDonateLink(siteConfig.paypalAccount),
    duesExampleUrl: dues.paypalDuesLink(siteConfig.duesAmount, "example-member", siteConfig.paypalAccount),
  };
}

// Webmaster-only full view of the config, including the login lockout
// policy - used to populate the Website Management tab itself.
app.get("/api/site-config", authenticateToken, requireRole("webmaster"), (req, res) => {
  res.json({ ...siteConfig, maintenanceActive: isMaintenanceActive(), bannerHtml: bannerMessageToHtml(siteConfig.bannerMessage), ...paypalPreview() });
});

app.post(
  "/api/site-config",
  authenticateToken,
  requireRole("webmaster"),
  express.json(),
  (req, res) => {
    const {
      maintenanceMode,
      maintenanceMessage,
      scheduledMaintenanceStart,
      scheduledMaintenanceEnd,
      bannerEnabled,
      bannerMessage,
      bannerColor,
      readOnlyMode,
      readOnlyMessage,
      disableLargeFiles,
      disableLargeFilesMessage,
      donateHidden,
      paypalAccount,
      loginLockoutThreshold,
      loginLockoutMinutes,
      autoRestrictEnabled,
      autoRestrictMinutes,
      hiddenTabs,
      hiddenMapTools,
    } = req.body;

    if (
      hiddenTabs !== undefined &&
      (!Array.isArray(hiddenTabs) || hiddenTabs.some((t) => !HIDEABLE_TABS.includes(t)))
    ) {
      return res.status(400).json({
        error: `hiddenTabs must be an array of: ${HIDEABLE_TABS.join(", ")}.`,
      });
    }

    if (
      hiddenMapTools !== undefined &&
      (!Array.isArray(hiddenMapTools) || hiddenMapTools.some((t) => !HIDEABLE_MAP_TOOLS.includes(t)))
    ) {
      return res.status(400).json({
        error: `hiddenMapTools must be an array of: ${HIDEABLE_MAP_TOOLS.join(", ")}.`,
      });
    }

    if (bannerColor !== undefined && !["red", "yellow"].includes(bannerColor)) {
      return res.status(400).json({ error: "bannerColor must be 'red' or 'yellow'." });
    }

    if (scheduledMaintenanceStart || scheduledMaintenanceEnd) {
      if (!scheduledMaintenanceStart || !scheduledMaintenanceEnd) {
        return res.status(400).json({ error: "Set both a scheduled start and end, or clear both." });
      }
      const start = new Date(scheduledMaintenanceStart).getTime();
      const end = new Date(scheduledMaintenanceEnd).getTime();
      if (isNaN(start) || isNaN(end)) {
        return res.status(400).json({ error: "Scheduled start/end must be valid dates." });
      }
      if (start >= end) {
        return res.status(400).json({ error: "Scheduled start must be before the scheduled end." });
      }
    }

    if (
      loginLockoutThreshold !== undefined &&
      (!Number.isInteger(loginLockoutThreshold) || loginLockoutThreshold < 3 || loginLockoutThreshold > 20)
    ) {
      return res.status(400).json({ error: "loginLockoutThreshold must be a whole number between 3 and 20." });
    }
    if (
      loginLockoutMinutes !== undefined &&
      (!Number.isInteger(loginLockoutMinutes) || loginLockoutMinutes < 1 || loginLockoutMinutes > 1440)
    ) {
      return res.status(400).json({ error: "loginLockoutMinutes must be a whole number between 1 and 1440." });
    }
    if (donateHidden !== undefined && typeof donateHidden !== "boolean") {
      return res.status(400).json({ error: "donateHidden must be true or false." });
    }
    let paypalChecked = null;
    if (paypalAccount !== undefined) {
      paypalChecked = dues.checkPaypalAccount(paypalAccount);
      if (paypalChecked.error) return res.status(400).json({ error: paypalChecked.error });
    }
    if (autoRestrictEnabled !== undefined && typeof autoRestrictEnabled !== "boolean") {
      return res.status(400).json({ error: "autoRestrictEnabled must be true or false." });
    }
    if (
      autoRestrictMinutes !== undefined &&
      (!Number.isInteger(autoRestrictMinutes) || (autoRestrictMinutes !== 0 && (autoRestrictMinutes < 5 || autoRestrictMinutes > 10080)))
    ) {
      return res.status(400).json({ error: "autoRestrictMinutes must be 0 (until a webmaster lifts it) or a whole number between 5 and 10080 (one week)." });
    }

    const updated = { ...siteConfig };
    if (typeof maintenanceMode === "boolean") updated.maintenanceMode = maintenanceMode;
    if (typeof maintenanceMessage === "string") updated.maintenanceMessage = maintenanceMessage.slice(0, 2000);
    if (scheduledMaintenanceStart !== undefined) updated.scheduledMaintenanceStart = scheduledMaintenanceStart || "";
    if (scheduledMaintenanceEnd !== undefined) updated.scheduledMaintenanceEnd = scheduledMaintenanceEnd || "";
    if (typeof bannerEnabled === "boolean") updated.bannerEnabled = bannerEnabled;
    if (typeof bannerMessage === "string") updated.bannerMessage = bannerMessage.slice(0, 500);
    if (typeof bannerColor === "string") updated.bannerColor = bannerColor;
    if (typeof readOnlyMode === "boolean") updated.readOnlyMode = readOnlyMode;
    if (typeof readOnlyMessage === "string") updated.readOnlyMessage = readOnlyMessage.slice(0, 2000);
    if (typeof disableLargeFiles === "boolean") updated.disableLargeFiles = disableLargeFiles;
    if (typeof disableLargeFilesMessage === "string") updated.disableLargeFilesMessage = disableLargeFilesMessage.slice(0, 2000);
    if (donateHidden !== undefined) updated.donateHidden = donateHidden;
    if (paypalChecked) updated.paypalAccount = paypalChecked.value;
    if (loginLockoutThreshold !== undefined) updated.loginLockoutThreshold = loginLockoutThreshold;
    if (loginLockoutMinutes !== undefined) updated.loginLockoutMinutes = loginLockoutMinutes;
    if (autoRestrictEnabled !== undefined) updated.autoRestrictEnabled = autoRestrictEnabled;
    if (autoRestrictMinutes !== undefined) updated.autoRestrictMinutes = autoRestrictMinutes;
    if (hiddenTabs !== undefined) updated.hiddenTabs = [...new Set(hiddenTabs)];
    if (hiddenMapTools !== undefined) updated.hiddenMapTools = [...new Set(hiddenMapTools)];

    siteConfig = updated;
    saveSiteConfig(siteConfig);

    console.log(
      `Site config updated by ${req.user.username}: maintenanceMode=${siteConfig.maintenanceMode}, bannerEnabled=${siteConfig.bannerEnabled}, readOnlyMode=${siteConfig.readOnlyMode}, disableLargeFiles=${siteConfig.disableLargeFiles}`
    );
    res.json({ ...siteConfig, maintenanceActive: isMaintenanceActive(), bannerHtml: bannerMessageToHtml(siteConfig.bannerMessage), ...paypalPreview() });
  }
);

// Bundles the current data files into one downloadable JSON snapshot, and
// forces an immediate timestamped backup of each on top of the automatic
// ones taken before every write - useful right before a risky manual
// change, when "wait for the next write to trigger a backup" isn't good
// enough. Webmaster only; a direct-download link (see withAuthToken() /
// the ?token= fallback in authenticateToken), same as the narrative-image
// downloads.
// A downloaded backup is encrypted with a passphrase the webmaster chooses
// there and then (see lib/data-crypto.js): it leaves the server, so it mustn't
// be readable by whoever ends up with the file, and it has to restore on a
// different server too. The passphrase is never stored.
const MIN_BACKUP_PASSPHRASE = 12;
function backupPassphrase(req, res) {
  const p = req.body && req.body.passphrase;
  if (typeof p !== "string" || p.length < MIN_BACKUP_PASSPHRASE || p.length > 200) {
    res.status(400).json({ error: `Choose a passphrase of at least ${MIN_BACKUP_PASSPHRASE} characters for the backup file.` });
    return null;
  }
  return p;
}
function sendBackupFile(res, buffer, name) {
  res.setHeader("Content-Type", "application/octet-stream");
  res.setHeader("Content-Disposition", `attachment; filename="${name}"`);
  res.send(buffer);
}

app.post("/api/backup-now", authenticateToken, requireRole("webmaster"), requireRecentAuth, express.json(), (req, res) => {
  try {
    const passphrase = backupPassphrase(req, res);
    if (!passphrase) return;
    [USERS_FILE, CAVE_DB_FILE, submissionsFile, SITE_CONFIG_FILE].forEach((f) => backupDataFile(f));
    // Everything the site needs (accounts, caves, submissions, settings,
    // narratives...), in the same form "Restore from a file" accepts
    const snapshot = snapshots.capture("download", req.user.username);
    logDownload(req, { kind: "backup", caves: (snapshot.counts && snapshot.counts.caves) || 0 });
    sendBackupFile(res, snapshots.exportBuffer(snapshot, passphrase), `fcks-backup-${new Date().toISOString().slice(0, 10)}.fcsbackup`);
  } catch (err) {
    console.error("Error creating on-demand backup:", err);
    res.status(500).json({ error: "Failed to create backup." });
  }
});

// While maintenanceMode is on, every /api/* route 503s for anyone who isn't
// logged in as admin/webmaster - except the handful of routes needed to
// actually get a webmaster logged in (or tell a visitor the site's down) in
// the first place. Non-API requests (the page itself, styles.css, images)
// are untouched here - see the "/" and "/portal" routes further down for
// how the page shell is swapped between the real app and the static
// maintenance page.
const MAINTENANCE_MODE_ALLOWLIST = new Set([
  "/api/login",
  "/api/verify-2fa",
  "/api/resend-2fa",
  "/api/forgot-password",
  "/api/reset-password",
  "/api/verify-email",
  "/api/resend-verification",
  "/api/site-status",
  "/api/cave-count",
  // The daily scheduled task that sends dues reminders (key-protected)
  "/api/dues/run-reminders",
  // Cave Jump stays playable during maintenance (see /cave-jump)
  "/api/cave-jump/leaderboard",
  "/api/cave-jump/scores",
]);

app.use((req, res, next) => {
  if (!req.path.startsWith("/api/") || !isMaintenanceActive() || MAINTENANCE_MODE_ALLOWLIST.has(req.path)) {
    return next();
  }

  const authHeader = req.headers["authorization"];
  const token =
    authHeader && authHeader.startsWith("Bearer ")
      ? authHeader.slice(7)
      : typeof req.query.token === "string"
      ? req.query.token
      : null;

  let role = null;
  if (token) {
    try {
      const decoded = jwt.verify(token, JWT_SECRET, JWT_VERIFY_OPTIONS);
      if (!decoded.pending2FA) role = decoded.role;
    } catch (e) {
      // invalid/expired token - treated the same as no token
    }
  }

  if (role === "admin" || role === "webmaster") {
    return next();
  }

  res.status(503).json({
    error: siteConfig.maintenanceMessage || "The site is currently down for maintenance. Please check back soon.",
    maintenance: true,
  });
});

// ---- Site updates ("What's new") ------------------------------------------
// Two sources, shown together newest first:
//   - the GitHub commit history (see lib/github-updates.js): one entry per
//     day listing that day's changes, so every change that goes out shows up
//     without anyone having to write it up;
//   - config/site-updates.json: hand-written entries, for saying something in
//     more detail or plainer words than a commit message does. Read on every
//     request (the file is small) so a deploy that changes it is picked up
//     without a restart. Anything malformed is skipped.
//
// The commit history is fetched in the background every few minutes and kept
// in the data directory, so the list still shows (as of the last successful
// fetch) when GitHub can't be reached, and survives a restart.
//   SITE_UPDATES_GITHUB_REPO    owner/name (default evanrobinson1985/FCS)
//   SITE_UPDATES_GITHUB_BRANCH  branch to read (default: the commit this copy
//                               of the site was deployed from, if it can tell,
//                               else the repository's default branch)
//   SITE_UPDATES_GITHUB_TOKEN   optional; raises GitHub's rate limit
//   SITE_UPDATES_GITHUB=off     turns it off
const GITHUB_UPDATES_REPO = (process.env.SITE_UPDATES_GITHUB_REPO || githubUpdates.DEFAULT_REPO).trim();
const GITHUB_UPDATES_ENABLED = process.env.SITE_UPDATES_GITHUB !== "off" && /^[\w.-]+\/[\w.-]+$/.test(GITHUB_UPDATES_REPO);
const GITHUB_UPDATES_CACHE = path.join(DATA_DIR, "github-updates-cache.json");
const GITHUB_REFRESH_MS = 10 * 60 * 1000;
let githubCache = { commits: [], etag: null, fetchedAt: null, ref: null, error: null };
try {
  if (fs.existsSync(GITHUB_UPDATES_CACHE)) {
    const saved = JSON.parse(fs.readFileSync(GITHUB_UPDATES_CACHE, "utf-8"));
    if (saved && Array.isArray(saved.commits)) githubCache = { ...githubCache, ...saved, error: null };
  }
} catch (err) {
  console.error("Error loading the saved GitHub update history:", err);
}

// The commit this copy of the site is running, when the app folder is a git
// checkout - read straight from .git, no git command needed. Listing history
// from this commit means members only read about changes they actually have.
// (Plesk's Git deployment copies files without .git; then the branch setting
// or the repository's default branch is used instead.)
function deployedCommit() {
  try {
    const gitDir = path.join(__dirname, ".git");
    const head = fs.readFileSync(path.join(gitDir, "HEAD"), "utf-8").trim();
    if (/^[0-9a-f]{40}$/.test(head)) return head;
    const ref = /^ref: (refs\/[\w./-]+)$/.exec(head);
    if (!ref) return null;
    const loose = path.join(gitDir, ref[1]);
    if (fs.existsSync(loose)) {
      const sha = fs.readFileSync(loose, "utf-8").trim();
      return /^[0-9a-f]{40}$/.test(sha) ? sha : null;
    }
    const packed = fs.readFileSync(path.join(gitDir, "packed-refs"), "utf-8");
    const line = packed.split("\n").find((l) => l.endsWith(" " + ref[1]));
    return line ? line.slice(0, 40) : null;
  } catch {
    return null;
  }
}

let githubRefreshRunning = false;
async function refreshGithubUpdates() {
  if (!GITHUB_UPDATES_ENABLED || githubRefreshRunning) return;
  githubRefreshRunning = true;
  try {
    const ref = (process.env.SITE_UPDATES_GITHUB_BRANCH || "").trim() || deployedCommit() || null;
    const result = await githubUpdates.fetchCommits({
      repo: GITHUB_UPDATES_REPO,
      ref,
      token: process.env.SITE_UPDATES_GITHUB_TOKEN || null,
      etag: githubCache.ref === ref ? githubCache.etag : null,
    });
    const now = new Date().toISOString();
    if (result.notModified) {
      githubCache = { ...githubCache, fetchedAt: now, error: null };
    } else {
      githubCache = { commits: githubUpdates.simplifyCommits(result.commits), etag: result.etag, fetchedAt: now, ref, error: null };
    }
    writeFileAtomicSync(GITHUB_UPDATES_CACHE, JSON.stringify({ ...githubCache, error: undefined }, null, 2));
  } catch (err) {
    githubCache = { ...githubCache, error: err.message };
    console.error("Could not refresh site updates from GitHub:", err.message);
  } finally {
    githubRefreshRunning = false;
  }
}

if (process.env.NODE_ENV !== "test" && GITHUB_UPDATES_ENABLED) {
  setTimeout(refreshGithubUpdates, 5 * 1000).unref();
  setInterval(refreshGithubUpdates, GITHUB_REFRESH_MS).unref();
}

// for the test suite: stand in for a GitHub fetch with these API-shaped commits
app.setGithubCommitsForTest = (apiCommits) => {
  githubCache = { commits: githubUpdates.simplifyCommits(apiCommits), etag: null, fetchedAt: new Date().toISOString(), ref: null, error: null };
};

function githubUpdateEntries() {
  if (!GITHUB_UPDATES_ENABLED && process.env.NODE_ENV !== "test") return [];
  return githubUpdates.dailyEntries(githubCache.commits, GITHUB_UPDATES_REPO);
}

// What marks an update as dismissed in an account's seenUpdateIds. A day of
// GitHub changes keeps one id all day while changes are added to it, so its
// mark also records how many changes it had: one added after that makes the
// day count as new again.
function siteUpdateSeenMark(u) {
  return u.source === "github" ? `${u.id}@${u.changes.length}` : u.id;
}
// Which updates a webmaster has hidden from (or shown to) everyone else,
// as { updateId: true|false }. Kept in the private data directory, NOT in
// config/site-updates.json: that file ships with the code, so a change
// made to it on the server is either thrown away by the next deploy (the
// hidden update reappears) or blocks the deploy from replacing the file
// (the list stops receiving new updates). A choice stored here survives
// deploys and never touches a tracked file. An entry's own webmasterOnly
// flag in the shipped file is its default until a webmaster chooses.
const SITE_UPDATES_VISIBILITY_FILE = path.join(DATA_DIR, "site-updates-visibility.json");

function loadSiteUpdateVisibility() {
  try {
    if (fs.existsSync(SITE_UPDATES_VISIBILITY_FILE)) {
      const data = JSON.parse(fs.readFileSync(SITE_UPDATES_VISIBILITY_FILE, "utf-8"));
      if (isPlainObject(data)) return data;
    }
  } catch (err) {
    console.error("Error loading site update visibility:", err);
  }
  return {};
}

// Individual lines of an update can be hidden too. A line has no id of its
// own in the shipped file, so it is known by a short fingerprint of its
// text: the choice follows the line if lines are added or reordered around
// it, and a reworded line counts as a new one. Hidden lines are stored in
// the same file as hidden updates, under this key (never a real update id).
const HIDDEN_ITEMS_KEY = "#items";

function siteUpdateChangeKey(text) {
  return crypto.createHash("sha256").update(String(text)).digest("hex").slice(0, 16);
}

// What one account is sent: a webmaster gets everything, with what's
// hidden marked; everyone else gets only what they may see - hidden
// updates and hidden lines never reach their browser, and an update whose
// every line is hidden is left out altogether.
function siteUpdatesFor(role) {
  const all = loadSiteUpdates();
  if (role === "webmaster") return all;
  return all
    .filter((u) => !u.webmasterOnly)
    .map((u) => {
      const hidden = new Set(u.hiddenChangeKeys);
      return {
        id: u.id,
        date: u.date,
        title: u.title,
        changes: u.changes.filter((c, i) => !hidden.has(u.changeKeys[i])),
        source: u.source,
        url: u.url,
        hadChanges: u.changes.length > 0,
      };
    })
    .filter((u) => u.changes.length > 0 || !u.hadChanges)
    .map(({ hadChanges, ...u }) => u);
}

function loadSiteUpdates() {
  let written = [];
  try {
    const parsed = JSON.parse(fs.readFileSync(SITE_UPDATES_FILE, "utf-8"));
    if (Array.isArray(parsed)) written = parsed.filter((u) => !(u && typeof u.id === "string" && u.id.startsWith("github-")));
  } catch (err) {
    if (err.code !== "ENOENT") console.error("Error loading site updates:", err);
  }
  try {
    const list = written.concat(githubUpdateEntries());
    const visibility = loadSiteUpdateVisibility();
    const hiddenItems = isPlainObject(visibility[HIDDEN_ITEMS_KEY]) ? visibility[HIDDEN_ITEMS_KEY] : {};
    return list
      .filter(
        (u) =>
          u &&
          typeof u.id === "string" && u.id && u.id !== HIDDEN_ITEMS_KEY &&
          typeof u.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(u.date) &&
          typeof u.title === "string" &&
          Array.isArray(u.changes)
      )
      .map((u) => {
        const changes = u.changes.filter((c) => typeof c === "string");
        const changeKeys = changes.map(siteUpdateChangeKey);
        const hiddenForThis = Array.isArray(hiddenItems[u.id]) ? hiddenItems[u.id] : [];
        return { u, changes, changeKeys, hiddenChangeKeys: changeKeys.filter((k, i) => hiddenForThis.includes(k) && changeKeys.indexOf(k) === i) };
      })
      .map(({ u, changes, changeKeys, hiddenChangeKeys }) => ({
        id: u.id,
        date: u.date,
        title: u.title,
        changes,
        // For the webmaster's hide controls: one key per line, and the
        // keys of the lines currently hidden from everyone else
        changeKeys,
        hiddenChangeKeys,
        // Set on an entry describing a webmaster-only tool/feature (e.g. a
        // Website Management control) so it never reaches a member or
        // admin's device - see the filtering in GET /api/site-updates below,
        // the only place this ever gets read.
        webmasterOnly: typeof visibility[u.id] === "boolean" ? visibility[u.id] : u.webmasterOnly === true,
        source: u.source === "github" ? "github" : "site",
        url: u.source === "github" && typeof u.url === "string" ? u.url : undefined,
      }))
      .map((u, i) => ({ u, i }))
      .sort((a, b) => (a.u.date === b.u.date ? a.i - b.i : a.u.date < b.u.date ? 1 : -1))
      .map(({ u }) => u);
  } catch (err) {
    console.error("Error building site updates:", err);
    return [];
  }
}

// Every update, plus which one this account last dismissed, so the page can
// show the "What's new" card only for updates it hasn't seen yet. A
// webmasterOnly entry is dropped entirely for anyone but a webmaster (not
// admin - the request was specifically "only the webmaster should see
// them") rather than sent and merely hidden client-side, so its title/body
// never reaches a non-webmaster's browser at all.
app.get("/api/site-updates", authenticateToken, (req, res) => {
  const user = loadUsers().find((u) => u.username === req.user.username);
  const updates = siteUpdatesFor(req.user.role);
  // Always the current list - never a copy a browser or proxy kept
  res.set("Cache-Control", "no-store");
  res.json({
    updates,
    // Every update this account has dismissed (null until its first
    // dismissal after this was added - the two fields below cover that)
    seenUpdateIds: user && Array.isArray(user.seenUpdateIds) ? user.seenUpdateIds : null,
    lastSeenUpdateId: (user && user.lastSeenUpdateId) || null,
    lastSeenUpdateDate: (user && user.lastSeenUpdateDate) || null,
    // Webmasters are told when the GitHub history couldn't be refreshed
    github: req.user.role === "webmaster"
      ? { enabled: GITHUB_UPDATES_ENABLED, repo: GITHUB_UPDATES_REPO, fetchedAt: githubCache.fetchedAt, error: githubCache.error || null }
      : undefined,
  });
});

// Lets a webmaster hide a single update from everyone else, or show it
// again, from the Site Updates tab (a checkbox per entry). The choice is
// stored beside the other site data - see loadSiteUpdateVisibility().
app.post("/api/site-updates/visibility", authenticateToken, requireRole("webmaster"), express.json(), (req, res) => {
  const { id, webmasterOnly, changeKey, hidden } = req.body || {};
  if (typeof id !== "string" || !id) {
    return res.status(400).json({ error: "id is required." });
  }
  // Either the whole update ({ id, webmasterOnly }) or one line of it
  // ({ id, changeKey, hidden })
  const forLine = changeKey !== undefined;
  if (forLine) {
    if (typeof changeKey !== "string" || !/^[a-f0-9]{16}$/.test(changeKey)) {
      return res.status(400).json({ error: "changeKey is not valid." });
    }
    if (typeof hidden !== "boolean") {
      return res.status(400).json({ error: "hidden must be true or false." });
    }
  } else if (typeof webmasterOnly !== "boolean") {
    return res.status(400).json({ error: "webmasterOnly must be true or false." });
  }

  const update = loadSiteUpdates().find((u) => u.id === id);
  if (!update) {
    return res.status(404).json({ error: "No update with that id." });
  }
  if (forLine && !update.changeKeys.includes(changeKey)) {
    return res.status(404).json({ error: "That update has no such line." });
  }

  try {
    const visibility = loadSiteUpdateVisibility();
    if (forLine) {
      const items = isPlainObject(visibility[HIDDEN_ITEMS_KEY]) ? visibility[HIDDEN_ITEMS_KEY] : {};
      // Only keys of lines the update still has are kept
      const current = new Set((Array.isArray(items[id]) ? items[id] : []).filter((k) => update.changeKeys.includes(k)));
      if (hidden) current.add(changeKey);
      else current.delete(changeKey);
      if (current.size) items[id] = [...current];
      else delete items[id];
      visibility[HIDDEN_ITEMS_KEY] = items;
    } else {
      visibility[id] = webmasterOnly;
    }
    backupDataFile(SITE_UPDATES_VISIBILITY_FILE);
    writeFileAtomicSync(SITE_UPDATES_VISIBILITY_FILE, JSON.stringify(visibility, null, 2));
  } catch (err) {
    console.error("Error saving site update visibility:", err);
    return res.status(500).json({ error: "Could not save the change." });
  }

  console.log(
    forLine
      ? `A line of site update "${id}" ${hidden ? "hidden from" : "made visible to"} non-webmasters, by ${req.user.username}`
      : `Site update "${id}" ${webmasterOnly ? "hidden from" : "made visible to"} non-webmasters, by ${req.user.username}`
  );
  res.json({ success: true, updates: loadSiteUpdates() });
});

// ---- Feature requests and bug reports --------------------------------------
// Any logged-in account can send one (Site Updates tab). Webmasters are
// emailed, see every item, and can set its status, reply, or delete it;
// everyone else sees only their own items and the webmaster's status/reply.
const FEEDBACK_TYPES = ["feature", "bug"];
const FEEDBACK_STATUSES = ["new", "planned", "in-progress", "done", "declined"];

function loadFeedback() {
  try {
    if (fs.existsSync(FEEDBACK_FILE)) {
      const list = JSON.parse(fs.readFileSync(FEEDBACK_FILE, "utf-8"));
      return Array.isArray(list) ? list : [];
    }
  } catch (err) {
    console.error("Error loading feedback:", err);
  }
  return [];
}

function saveFeedback(list) {
  backupDataFile(FEEDBACK_FILE);
  writeFileAtomicSync(FEEDBACK_FILE, JSON.stringify(list, null, 2));
}

async function notifyNewFeedback(item, req) {
  try {
    const recipients = getNotificationRecipients(["webmaster"]);
    const kind = item.type === "bug" ? "Bug Report" : "Feature Request";
    const text =
      `A new ${kind.toLowerCase()} was sent from the Site Updates tab.\n\n` +
      `Title: ${untrusted(item.title, 150)}\n` +
      `From: ${untrusted(item.submittedBy, 40)}\n\n` +
      "(The member's message, with any links disabled:)\n" +
      `${untrustedBlock(item.description)}\n\n` +
      (item.userAgent ? `Browser: ${untrusted(item.userAgent, 200)}\n\n` : "") +
      `See and manage it on the Site Updates tab: ${siteOrigin(req)}/portal`;
    await sendAdminNotification(recipients, `Florida Cave and Karst Survey - New ${kind}: ${untrusted(item.title, 80)}`, text);
  } catch (err) {
    console.error("Error sending feedback notification:", err);
  }
}

// Keeps one account from flooding the list (or the webmasters' inboxes)
const feedbackLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "You've sent a lot of requests in the last hour. Please try again later." },
  keyGenerator: clientAddress,
  skip: () => process.env.NODE_ENV === "test",
});

app.post("/api/feedback", authenticateToken, feedbackLimiter, express.json(), async (req, res) => {
  const { type, title, description } = req.body || {};
  if (!FEEDBACK_TYPES.includes(type)) {
    return res.status(400).json({ error: "type must be 'feature' or 'bug'." });
  }
  const cleanTitle = typeof title === "string" ? title.trim() : "";
  const cleanDescription = typeof description === "string" ? description.trim() : "";
  if (!cleanTitle || cleanTitle.length > 150) {
    return res.status(400).json({ error: "Please give a short title (up to 150 characters)." });
  }
  if (!cleanDescription || cleanDescription.length > 5000) {
    return res.status(400).json({ error: "Please add a description (up to 5000 characters)." });
  }
  const item = {
    id: crypto.randomUUID(),
    type,
    title: cleanTitle,
    description: cleanDescription,
    submittedBy: req.user.username,
    created: new Date().toISOString(),
    status: "new",
    response: "",
    updated: null,
    userAgent: String(req.get("user-agent") || "").slice(0, 300),
  };
  try {
    const list = loadFeedback();
    list.unshift(item);
    saveFeedback(list);
  } catch (err) {
    console.error("Error saving feedback:", err);
    return res.status(500).json({ error: "Could not save your request. Please try again." });
  }
  await notifyNewFeedback(item, req);
  res.status(201).json({ success: true, item });
});

app.get("/api/feedback", authenticateToken, (req, res) => {
  const all = req.user.role === "webmaster";
  const list = loadFeedback().filter((f) => all || f.submittedBy === req.user.username);
  // Only webmasters see the sender's browser details
  res.json({ items: all ? list : list.map(({ userAgent, ...rest }) => rest), canManage: all });
});

app.patch("/api/feedback/:id", authenticateToken, requireRole("webmaster"), express.json(), (req, res) => {
  const { status, response } = req.body || {};
  if (status !== undefined && !FEEDBACK_STATUSES.includes(status)) {
    return res.status(400).json({ error: `status must be one of: ${FEEDBACK_STATUSES.join(", ")}.` });
  }
  if (response !== undefined && (typeof response !== "string" || response.length > 2000)) {
    return res.status(400).json({ error: "The reply must be text of up to 2000 characters." });
  }
  const list = loadFeedback();
  const item = list.find((f) => f.id === req.params.id);
  if (!item) return res.status(404).json({ error: "Not found." });
  if (status !== undefined) item.status = status;
  if (response !== undefined) item.response = response.trim();
  item.updated = new Date().toISOString();
  item.updatedBy = req.user.username;
  saveFeedback(list);
  res.json({ success: true, item });
});

app.delete("/api/feedback/:id", authenticateToken, requireRole("webmaster"), (req, res) => {
  const list = loadFeedback();
  const i = list.findIndex((f) => f.id === req.params.id);
  if (i < 0) return res.status(404).json({ error: "Not found." });
  list.splice(i, 1);
  saveFeedback(list);
  res.json({ success: true });
});

// ---- Member votes and meeting announcements ---------------------------------
// Rules live in lib/votes.js. Votes are secret ballots: votes.json keeps each
// choice's count and, separately, a sorted list of who has voted. Ballots are
// saved without the per-save backup copies other files get (a stream of
// copies could be compared to work out who picked what) and are never put in
// the staff activity log. Meetings can carry a private Jitsi room or any
// video link a webmaster pastes; the video itself never touches this server.
const VOTES_FILE = path.join(DATA_DIR, "votes.json");
const MEETINGS_FILE = path.join(DATA_DIR, "meetings.json");

function loadList(file, label) {
  try {
    if (fs.existsSync(file)) {
      const list = JSON.parse(fs.readFileSync(file, "utf-8"));
      return Array.isArray(list) ? list : [];
    }
  } catch (err) {
    console.error(`Error loading ${label}:`, err);
  }
  return [];
}
const loadVotes = () => loadList(VOTES_FILE, "votes");
const loadMeetings = () => loadList(MEETINGS_FILE, "meetings");
function saveVotes(list, { backup = true } = {}) {
  if (backup) backupDataFile(VOTES_FILE);
  writeFileAtomicSync(VOTES_FILE, JSON.stringify(list, null, 2));
}
function saveMeetings(list) {
  backupDataFile(MEETINGS_FILE);
  writeFileAtomicSync(MEETINGS_FILE, JSON.stringify(list, null, 2));
}

const voteLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many requests in the last hour. Please try again later." },
  keyGenerator: clientAddress,
  skip: () => process.env.NODE_ENV === "test",
});

const fmtWhen = (iso) => new Date(iso).toLocaleString("en-US", { timeZone: "America/New_York", dateStyle: "full", timeStyle: "short" }) + " (Eastern)";

// Email every active member with an address (one message each, so no one
// sees anyone else's address). Runs after the response; failures are logged.
function emailAllMembers(subject, text) {
  const people = loadUsers().filter((u) => u.status === "active" && u.email);
  (async () => {
    for (const u of people) {
      try { await sendUserEmail(u, { subject, text }); }
      catch (err) { console.error(`Failed to email ${u.username}:`, err.message); }
    }
  })();
  return people.length;
}

function meUser(req) {
  return loadUsers().find((u) => u.username === req.user.username);
}

// What the menu needs to know: is there a vote or meeting to show right now?
app.get("/api/civic/summary", authenticateToken, (req, res) => {
  const now = Date.now();
  const manager = req.user.role === "webmaster";
  const me = meUser(req);
  const duesState = me ? dues.duesStatus(me, duesOptions()).state : null;
  const shown = loadVotes().filter((v) => votes.visibleToMembers(v, now));
  const openToMe = shown.filter((v) => votes.voteState(v, now) === "open" && votes.eligibility(v, me, duesState).ok && !(v.voters || []).includes(req.user.username));
  const meetings = loadMeetings().filter((m) => votes.meetingListed(m, now));
  res.json({
    votes: shown.length, votesNeedingMe: openToMe.length,
    meetings: meetings.length,
    showVotes: manager || shown.length > 0,
    showMeetings: manager || meetings.length > 0,
    canManage: manager,
  });
});

app.get("/api/votes", authenticateToken, (req, res) => {
  const now = Date.now();
  const me = meUser(req);
  const duesState = me ? dues.duesStatus(me, duesOptions()).state : null;
  const list = loadVotes();
  const shown = list.filter((v) => votes.visibleToMembers(v, now))
    .sort((a, b) => (a.closesAt < b.closesAt ? 1 : -1))
    .map((v) => votes.memberView(v, { user: me, duesState, now }));
  const out = { votes: shown, canManage: req.user.role === "webmaster" };
  if (out.canManage) out.all = list.slice().sort((a, b) => (a.opensAt < b.opensAt ? 1 : -1)).map((v) => votes.managerView(v, now));
  res.json(out);
});

app.post("/api/votes", authenticateToken, requireRole("webmaster"), express.json(), (req, res) => {
  const c = votes.cleanVote(req.body);
  if (c.error) return res.status(400).json({ error: c.error });
  const vote = { id: crypto.randomUUID(), ...c.value, tally: {}, voters: [], createdBy: req.user.username, created: new Date().toISOString(), cancelled: false };
  const list = loadVotes();
  list.push(vote);
  saveVotes(list);
  let emailed = 0;
  if (req.body && req.body.notify === true) {
    const who = vote.eligibility === "dues" ? "members whose dues are paid up" : "all active members";
    emailed = emailAllMembers(
      `Florida Cave and Karst Survey - Member vote: ${vote.title}`,
      `A member vote has been set up on the members' site.\n\n${vote.title}\n` +
      (vote.description ? `\n${vote.description}\n` : "") +
      `\nChoices:\n${vote.options.map((o) => `  - ${o.text}`).join("\n")}\n\n` +
      `Voting opens: ${fmtWhen(vote.opensAt)}\nVoting closes: ${fmtWhen(vote.closesAt)}\nWho can vote: ${who}\n\n` +
      "Ballots are secret: the site records that you voted, not what you chose.\n\n" +
      `Sign in to vote on the Votes tab: ${siteOrigin(req)}/portal`
    );
  }
  res.status(201).json({ success: true, vote: votes.managerView(vote), emailed });
});

app.patch("/api/votes/:id", authenticateToken, requireRole("webmaster"), express.json(), (req, res) => {
  const list = loadVotes();
  const vote = list.find((v) => v.id === req.params.id);
  if (!vote) return res.status(404).json({ error: "Not found." });
  const b = req.body || {};
  const now = Date.now();
  if (b.action === "close") {
    if (votes.voteState(vote, now) !== "open") return res.status(409).json({ error: "Only an open vote can be closed early." });
    vote.closesAt = new Date(now).toISOString();
  } else if (b.action === "cancel") {
    vote.cancelled = true;
  } else if (b.action === "reopen") {
    vote.cancelled = false;
  } else {
    if (votes.voteState(vote, now) === "closed") return res.status(409).json({ error: "A finished vote can't be edited." });
    const c = votes.cleanVote(b, { existing: vote, now });
    if (c.error) return res.status(400).json({ error: c.error });
    Object.assign(vote, c.value);
    if (c.value.options) vote.tally = {};
  }
  vote.updated = new Date().toISOString();
  vote.updatedBy = req.user.username;
  saveVotes(list);
  res.json({ success: true, vote: votes.managerView(vote) });
});

app.delete("/api/votes/:id", authenticateToken, requireRole("webmaster"), (req, res) => {
  const list = loadVotes();
  const i = list.findIndex((v) => v.id === req.params.id);
  if (i < 0) return res.status(404).json({ error: "Not found." });
  list.splice(i, 1);
  saveVotes(list);
  res.json({ success: true });
});

app.post("/api/votes/:id/ballot", authenticateToken, voteLimiter, express.json(), (req, res) => {
  const list = loadVotes();
  const vote = list.find((v) => v.id === req.params.id);
  if (!vote) return res.status(404).json({ error: "Not found." });
  const me = meUser(req);
  const duesState = me ? dues.duesStatus(me, duesOptions()).state : null;
  const r = votes.castBallot(vote, me, req.body && req.body.choice, duesState);
  if (r.error) return res.status(r.status).json({ error: r.error });
  try {
    saveVotes(list, { backup: false });
  } catch (err) {
    console.error("Error saving a ballot:", err);
    return res.status(500).json({ error: "Your vote couldn't be saved. Please try again." });
  }
  res.json({ success: true });
});

app.get("/api/meetings", authenticateToken, (req, res) => {
  const now = Date.now();
  const manager = req.user.role === "webmaster";
  const list = loadMeetings();
  const shown = list.filter((m) => votes.meetingListed(m, now))
    .sort((a, b) => (a.startsAt < b.startsAt ? -1 : 1))
    .map((m) => votes.meetingView(m, { now, manager }));
  const out = { meetings: shown, canManage: manager };
  if (manager) out.all = list.slice().sort((a, b) => (a.startsAt < b.startsAt ? 1 : -1)).map((m) => votes.meetingView(m, { now, manager: true }));
  res.json(out);
});

function meetingEmail(m, req, heading) {
  return `${heading}\n\n${m.title}\n\nWhen: ${fmtWhen(m.startsAt)}, about ${m.durationMinutes} minutes\n` +
    (m.location ? `Where: ${m.location}\n` : "") +
    (m.video !== "none" ? "Video: a \"Join video meeting\" button appears on the Meetings tab 15 minutes before the start.\n" : "") +
    (m.details ? `\n${m.details}\n` : "") +
    `\nDetails and a calendar file are on the Meetings tab: ${siteOrigin(req)}/portal`;
}

app.post("/api/meetings", authenticateToken, requireRole("webmaster"), express.json(), (req, res) => {
  const c = votes.cleanMeeting(req.body);
  if (c.error) return res.status(400).json({ error: c.error });
  const m = { id: crypto.randomUUID(), ...c.value, createdBy: req.user.username, created: new Date().toISOString(), cancelled: false };
  const list = loadMeetings();
  list.push(m);
  saveMeetings(list);
  let emailed = 0;
  if (req.body && req.body.notify === true) {
    emailed = emailAllMembers(`Florida Cave and Karst Survey - Meeting: ${m.title}`, meetingEmail(m, req, "A meeting has been announced."));
  }
  res.status(201).json({ success: true, meeting: votes.meetingView(m, { manager: true }), emailed });
});

app.patch("/api/meetings/:id", authenticateToken, requireRole("webmaster"), express.json(), (req, res) => {
  const list = loadMeetings();
  const m = list.find((x) => x.id === req.params.id);
  if (!m) return res.status(404).json({ error: "Not found." });
  const b = req.body || {};
  if (b.action === "cancel") m.cancelled = true;
  else if (b.action === "reopen") m.cancelled = false;
  else {
    const c = votes.cleanMeeting(b, { existing: m });
    if (c.error) return res.status(400).json({ error: c.error });
    Object.assign(m, c.value);
    if (m.dayBeforeReminderFor && m.dayBeforeReminderFor !== m.startsAt) delete m.dayBeforeReminderFor;
  }
  m.updated = new Date().toISOString();
  m.updatedBy = req.user.username;
  saveMeetings(list);
  let emailed = 0;
  if (b.notify === true) {
    emailed = emailAllMembers(
      `Florida Cave and Karst Survey - Meeting ${m.cancelled ? "cancelled" : "updated"}: ${m.title}`,
      meetingEmail(m, req, m.cancelled ? "This meeting has been cancelled." : "A meeting has been updated.")
    );
  }
  res.json({ success: true, meeting: votes.meetingView(m, { manager: true }), emailed });
});

app.delete("/api/meetings/:id", authenticateToken, requireRole("webmaster"), (req, res) => {
  const list = loadMeetings();
  const i = list.findIndex((x) => x.id === req.params.id);
  if (i < 0) return res.status(404).json({ error: "Not found." });
  list.splice(i, 1);
  saveMeetings(list);
  res.json({ success: true });
});

// ---- Sallie/Clippy announcements of votes and meetings ---------------------
// Each member is told about every coming vote (they can vote in) and meeting
// until they tap the button to say they've seen it; after that, once a day
// up to the day itself (the browser decides which day, in the member's own
// time zone, and sends it as "today"). Stored per account in civicNotices:
// { "<kind>:<id>": { ackAt, remindedOn } }.
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
app.get("/api/civic/notices", authenticateToken, (req, res) => {
  const now = Date.now();
  const me = meUser(req);
  if (!me) return res.status(404).json({ error: "User not found" });
  const duesState = dues.duesStatus(me, duesOptions()).state;
  const acks = me.civicNotices || {};
  const items = [];
  for (const v of loadVotes()) {
    const state = votes.voteState(v, now);
    if (state !== "scheduled" && state !== "open") continue;
    if (!votes.eligibility(v, me, duesState).ok || (v.voters || []).includes(me.username)) continue;
    const a = acks["vote:" + v.id] || {};
    items.push({ key: "vote:" + v.id, kind: "vote", id: v.id, title: v.title, state, opensAt: v.opensAt, closesAt: v.closesAt, ackAt: a.ackAt || null, remindedOn: a.remindedOn || null });
  }
  for (const m of loadMeetings()) {
    if (m.cancelled) continue;
    const { start, end } = votes.meetingTimes(m);
    if (now >= end) continue;
    const a = acks["meeting:" + m.id] || {};
    items.push({ key: "meeting:" + m.id, kind: "meeting", id: m.id, title: m.title, state: now < start ? "upcoming" : "now", startsAt: m.startsAt, durationMinutes: m.durationMinutes, location: m.location || "", video: m.video, ackAt: a.ackAt || null, remindedOn: a.remindedOn || null });
  }
  res.json({ items });
});

app.post("/api/civic/notices/ack", authenticateToken, express.json(), (req, res) => {
  const { key, today } = req.body || {};
  if (typeof key !== "string" || !/^(vote|meeting):[\w-]{1,64}$/.test(key)) return res.status(400).json({ error: "Unknown notice." });
  if (typeof today !== "string" || !DAY_RE.test(today)) return res.status(400).json({ error: "today must be a date (YYYY-MM-DD)." });
  const [kind, id] = key.split(":");
  const exists = kind === "vote" ? loadVotes().some((v) => v.id === id) : loadMeetings().some((m) => m.id === id);
  if (!exists) return res.status(404).json({ error: "Not found." });
  const users = loadUsers();
  const user = users.find((u) => u.username === req.user.username);
  if (!user) return res.status(404).json({ error: "User not found" });
  // drop notes about votes and meetings that no longer exist
  const live = new Set(loadVotes().map((v) => "vote:" + v.id).concat(loadMeetings().map((m) => "meeting:" + m.id)));
  const next = {};
  for (const [k, v] of Object.entries(user.civicNotices || {})) if (live.has(k)) next[k] = v;
  next[key] = { ackAt: (next[key] && next[key].ackAt) || new Date().toISOString(), remindedOn: today };
  user.civicNotices = next;
  saveUsers(users, { backup: false });
  res.json({ success: true });
});

// The day before a meeting, every active member gets a reminder email.
// Checked hourly; sent once per meeting, from 9 AM Eastern (Florida time)
// on the day before. Moving the meeting to another day sends it again.
const easternDay = (t) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(t));
const easternHour = (t) => Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" }).format(new Date(t)));
async function runMeetingReminders(now = Date.now()) {
  if (easternHour(now) < 9) return { sent: 0, meetings: 0 };
  const tomorrow = easternDay(now + 24 * 3600000); // from 9 AM, a day on is always tomorrow, even across a clock change
  const list = loadMeetings();
  const due = list.filter((m) => !m.cancelled && !m.dayBeforeReminderFor && easternDay(m.startsAt) === tomorrow && Date.parse(m.startsAt) > now);
  if (!due.length) return { sent: 0, meetings: 0 };
  // mark first, so a crash halfway can't send everyone a second copy
  for (const m of due) m.dayBeforeReminderFor = m.startsAt;
  saveMeetings(list);
  const people = loadUsers().filter((u) => u.status === "active" && u.email);
  let sent = 0;
  for (const m of due) {
    const text = meetingEmail(m, null, "Reminder: this meeting is tomorrow.");
    for (const u of people) {
      try { await sendUserEmail(u, { subject: `Florida Cave and Karst Survey - Tomorrow: ${m.title}`, text }); sent++; }
      catch (err) { console.error(`Failed to send a meeting reminder to ${u.username}:`, err.message); }
    }
  }
  return { sent, meetings: due.length };
}
if (process.env.NODE_ENV !== "test") {
  setTimeout(() => runMeetingReminders().catch((e) => console.error("Meeting reminders failed:", e)), 90 * 1000).unref();
  setInterval(() => runMeetingReminders().catch((e) => console.error("Meeting reminders failed:", e)), 60 * 60 * 1000).unref();
}
app.runMeetingReminders = runMeetingReminders; // for the test suite

// "Add to calendar": a standard .ics file for one meeting
app.get("/api/meetings/:id/calendar.ics", authenticateToken, (req, res) => {
  const m = loadMeetings().find((x) => x.id === req.params.id);
  if (!m || m.cancelled) return res.status(404).json({ error: "Not found." });
  const { start, end } = votes.meetingTimes(m);
  const ics = (t) => new Date(t).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const esc = (s) => String(s || "").replace(/\\/g, "\\\\").replace(/;/g, "\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
  const desc = [m.details, m.video !== "none" ? `Video: join from the Meetings tab at ${siteOrigin(req)}/portal` : ""].filter(Boolean).join("\n\n");
  const body = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Florida Cave and Karst Survey//Meetings//EN", "BEGIN:VEVENT",
    `UID:${m.id}@fcks`, `DTSTAMP:${ics(Date.now())}`, `DTSTART:${ics(start)}`, `DTEND:${ics(end)}`,
    `SUMMARY:${esc(m.title)}`, m.location ? `LOCATION:${esc(m.location)}` : null, desc ? `DESCRIPTION:${esc(desc)}` : null,
    "END:VEVENT", "END:VCALENDAR",
  ].filter(Boolean).join("\r\n") + "\r\n";
  res.set("Content-Type", "text/calendar; charset=utf-8");
  res.set("Content-Disposition", `attachment; filename="meeting.ics"`);
  res.send(body);
});

// ---- Membership dues --------------------------------------------------------
// Logic lives in lib/dues.js. Per member account this stores:
//   duesPayments: [{ id, paidOn, amount, method, note, recordedBy, recordedAt }]
//   duesExpires: cached expiry date (recomputed from duesPayments on change)
//   duesReminderSentFor / duesReminderSentAt: the automatic reminder, once
//     per membership year (keyed to the expiry date it was sent for)
//   duesNoticeSentAt: the last "dues are due" email a webmaster sent
//   duesLog: [{ at, action, by, details }] - shown in Security Logs
const DUES_METHODS = ["paypal", "cash", "check", "other"];
const MAX_DUES_LOG = 200;

function duesOptions() {
  return { reminderDays: siteConfig.duesReminderDays };
}

function duesView(user) {
  const status = dues.duesStatus(user, duesOptions());
  if (status.state === "exempt") return { ...status };
  return {
    ...status,
    payments: (user.duesPayments || []).slice().sort((a, b) => (a.paidOn < b.paidOn ? 1 : -1)),
    reminderSentAt: user.duesReminderSentAt || null,
    noticeSentAt: user.duesNoticeSentAt || null,
  };
}

function addDuesLog(user, action, by, details) {
  user.duesLog = (user.duesLog || []).concat({ at: new Date().toISOString(), action, by: by || null, details });
  if (user.duesLog.length > MAX_DUES_LOG) user.duesLog = user.duesLog.slice(-MAX_DUES_LOG);
}

// Key for the scheduled-task URL, derived from the app's secret so there's
// nothing extra to configure. Only ever lets someone trigger the reminder
// check early, which is harmless (each reminder still goes out once).
function duesReminderKey() {
  return crypto.createHmac("sha256", String(JWT_SECRET)).update("dues-reminders").digest("hex").slice(0, 32);
}

// ---- Treasurer -------------------------------------------------------------
// A webmaster can give any member or admin account the Treasurer
// permission (user.isTreasurer). A Treasurer can see the members-and-dues
// list, record/delete payments, send dues emails, and set member accounts
// active or inactive - nothing else in Account Management. Checked against
// the live account record on every request, so removing the permission
// (or disabling the account) takes effect immediately.
function isTreasurerAccount(user) {
  return !!user && !!user.isTreasurer && user.role !== "webmaster";
}

// The webmaster screens (the inside of the Account Management and Website
// Management tabs) aren't part of portal.html: the page asks for them here
// after login, and only an account the server itself confirms gets them. A
// member who edits their role in the browser gets no webmaster controls at all,
// not just controls that don't work (everything they'd do is refused anyway).
// The Treasurer gets Account Management without its webmaster-only part, and
// admins get the Upload Cave Maps box (uploading is admin/webmaster only).
const PANEL_FILES = {
  "account-management": path.join(__dirname, "views", "panels", "account-management.html"),
  "website-management": path.join(__dirname, "views", "panels", "website-management.html"),
  "cave-map-upload": path.join(__dirname, "views", "panels", "cave-map-upload.html"),
};
// (each file's opening comment is for whoever edits it, so it isn't sent)
const PANELS = Object.fromEntries(Object.entries(PANEL_FILES).map(([k, f]) => [k, fs.readFileSync(f, "utf8").replace(/^<!--[\s\S]*?-->\s*/, "")]));
app.get("/api/panels/:name", authenticateToken, (req, res) => {
  const html = Object.prototype.hasOwnProperty.call(PANELS, req.params.name) ? PANELS[req.params.name] : null;
  if (!html) return res.status(404).json({ error: "Not found." });
  const isWebmaster = req.user.role === "webmaster";
  let out = null;
  if (isWebmaster) out = html;
  else if (req.params.name === "cave-map-upload") out = html; // members' maps wait for review
  else if (req.params.name === "account-management") {
    const me = loadUsers().find((u) => u.username === req.user.username);
    if (me && me.status === "active" && isTreasurerAccount(me)) {
      out = html.replace(/<!--webmaster-only-->[\s\S]*?<!--\/webmaster-only-->/g, "");
    }
  }
  if (out === null) {
    noteSuspicious(req, 3, "role");
    return res.status(403).json({ error: "You do not have permission to perform this action." });
  }
  res.set({ "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }).send(out);
});

function requireDuesManager(req, res, next) {
  if (req.user && req.user.role === "webmaster") return next();
  const me = loadUsers().find((u) => u.username === req.user.username);
  if (me && me.status === "active" && isTreasurerAccount(me)) return next();
  return res.status(403).json({ error: "Only webmasters and the Treasurer can do this." });
}

// Set an account's legal first/last name (webmaster) - e.g. for accounts
// created before names were asked for at sign-up
app.post("/api/users/:username/name", authenticateToken, requireRole("webmaster"), express.json(), (req, res) => {
  const names = nameFields(req, res);
  if (!names) return;
  const users = loadUsers();
  const user = users.find((u) => u.username === req.params.username);
  if (!user) return res.status(404).json({ error: "Account not found." });
  // the NSS number, when sent: "" clears it
  let nss = null;
  if (req.body.nssNumber !== undefined) {
    const given = String(req.body.nssNumber ?? "").trim();
    nss = given ? cleanNssNumber(given) : "";
    if (given && !nss) return res.status(400).json({ error: NSS_NUMBER_MESSAGE });
  }
  const before = user.firstName || user.lastName ? `${user.firstName || ""} ${user.lastName || ""}`.trim() : "(none)";
  if (`${user.firstName || ""} ${user.lastName || ""}` !== `${names.firstName} ${names.lastName}`) {
    addDuesLog(user, "Name Changed", req.user.username, `Legal name changed from ${before} to ${names.fullName}`);
  }
  Object.assign(user, names);
  if (nss !== null && nss !== (user.nssNumber || "")) {
    addDuesLog(user, "NSS Number Changed", req.user.username, `NSS number changed from ${user.nssNumber ? "#" + user.nssNumber : "(none)"} to ${nss ? "#" + nss : "(none)"}`);
    user.nssNumber = nss;
  }
  saveUsers(users);
  res.json({ success: true, firstName: user.firstName, lastName: user.lastName, fullName: user.fullName, nssNumber: user.nssNumber || "", memberNumber: user.memberNumber || null });
});

// A webmaster can change one account's member number - for two different
// members who happen to share a name, or an account under a misspelled name.
// The number can be one the person already has on another account, or
// "new" for the next unused number. Their name then keeps that number.
app.post("/api/users/:username/member-number", authenticateToken, requireRole("webmaster"), requireRecentAuth, express.json(), (req, res) => {
  const users = loadUsers();
  const user = users.find((u) => u.username === req.params.username);
  if (!user) return res.status(404).json({ error: "Account not found." });
  const wanted = req.body && req.body.number;
  const ledger = loadMemberNumbers();
  let number;
  if (wanted === "new") number = ledger.next++;
  else {
    number = Number(wanted);
    if (!Number.isInteger(number) || number < 1 || number >= ledger.next) {
      return res.status(400).json({ error: `Give a member number that's already in use (1 to ${ledger.next - 1}), or "new" for the next one (#${ledger.next}).` });
    }
  }
  const before = user.memberNumber;
  user.memberNumber = number;
  const key = personKey(personNameOf(user));
  if (key) ledger.people[key] = number;
  const nssKey = nssKeyOf(user);
  if (nssKey) ledger.nss[nssKey] = number;
  saveMemberNumbers(ledger);
  addDuesLog(user, "Member Number Changed", req.user.username, `Member number changed from ${before ? "#" + before : "(none)"} to #${number}`);
  saveUsers(users);
  // (another account with the same NSS number and a lower number wins)
  res.json({ success: true, memberNumber: user.memberNumber });
});

app.post("/api/users/:username/treasurer", authenticateToken, requireRole("webmaster"), requireRecentAuth, express.json(), (req, res) => {
  const { isTreasurer } = req.body || {};
  if (typeof isTreasurer !== "boolean") return res.status(400).json({ error: "isTreasurer must be true or false." });
  const users = loadUsers();
  const user = users.find((u) => u.username === req.params.username);
  if (!user) return res.status(404).json({ error: "Account not found." });
  if (user.role === "webmaster") return res.status(400).json({ error: "Webmasters can already manage dues." });
  user.isTreasurer = isTreasurer;
  addDuesLog(user, isTreasurer ? "Treasurer Access Granted" : "Treasurer Access Removed", req.user.username,
    isTreasurer ? "Can now manage dues and member account status" : "Can no longer manage dues");
  saveUsers(users);
  res.json({ success: true, isTreasurer: isTreasurerAccount(user) });
});

// The members-and-dues list for the Treasurer view (members only - admins
// and webmasters don't pay dues)
app.get("/api/dues/members", authenticateToken, requireDuesManager, (req, res) => {
  const list = loadUsers()
    .filter((u) => u.role === "member")
    .map((u) => ({
      username: u.username,
      memberNumber: u.memberNumber || null,
      nssNumber: u.nssNumber || "",
      fullName: u.firstName && u.lastName ? `${u.firstName} ${u.lastName}` : "",
      firstName: u.firstName || "",
      lastName: u.lastName || "",
      email: u.email || "",
      emailUnconfirmed: isEmailUnconfirmed(u),
      status: u.status,
      created: u.created || null,
      lastLogin: u.lastLogin || null,
      dues: duesView(u),
    }))
    .sort((a, b) => a.username.localeCompare(b.username));
  res.json({ members: list });
});

// Set a member's account active (e.g. approve a new sign-up once they've
// paid) or inactive. Members only, and never your own account.
app.post("/api/dues/members/:username/status", authenticateToken, requireDuesManager, express.json(), (req, res) => {
  const { active } = req.body || {};
  if (typeof active !== "boolean") return res.status(400).json({ error: "active must be true or false." });
  const users = loadUsers();
  const user = users.find((u) => u.username === req.params.username);
  if (!user) return res.status(404).json({ error: "Account not found." });
  if (user.role !== "member") return res.status(403).json({ error: "Only member accounts can be changed here." });
  if (user.username === req.user.username) return res.status(400).json({ error: "You can't change your own account's status." });
  const before = user.status;
  user.status = active ? "active" : "inactive";
  if (before !== user.status) {
    addDuesLog(user, active ? "Account Activated" : "Account Deactivated", req.user.username, `Status changed from ${before} to ${user.status}`);
  }
  saveUsers(users);
  res.json({ success: true, status: user.status });
});

// NSS membership checks (lib/nss-verify.js): the list, recording a check, and
// the directory link. Webmasters and the Treasurer; the site never signs in
// to caves.org itself.
app.get("/api/nss-verify", authenticateToken, requireDuesManager, (req, res) => {
  const now = Date.now();
  const list = loadUsers()
    .filter((u) => u.status !== "deleted")
    .map((u) => ({
      username: u.username,
      fullName: u.firstName && u.lastName ? `${u.firstName} ${u.lastName}` : "",
      firstName: u.firstName || "",
      lastName: u.lastName || "",
      memberNumber: u.memberNumber || null,
      nssNumber: u.nssNumber || "",
      role: u.role,
      status: u.status,
      nss: nssVerify.view(u, now),
    }))
    .sort((a, b) => (a.lastName || a.username).localeCompare(b.lastName || b.username) || a.username.localeCompare(b.username));
  res.json({ members: list, directoryUrl: siteConfig.nssDirectoryUrl || DEFAULT_SITE_CONFIG.nssDirectoryUrl, canEditLink: req.user.role === "webmaster", staleDays: nssVerify.STALE_DAYS });
});

app.post("/api/nss-verify/:username", authenticateToken, requireDuesManager, express.json(), (req, res) => {
  const users = loadUsers();
  const user = users.find((u) => u.username === req.params.username);
  if (!user) return res.status(404).json({ error: "Account not found." });
  const r = nssVerify.parse(req.body, user, req.user.username);
  if (r.error) return res.status(400).json({ error: r.error });
  if (r.entry) {
    user.nssVerify = r.entry;
    addDuesLog(user, "NSS Membership Checked", req.user.username,
      `NSS #${user.nssNumber}: ${r.entry.state === "active" ? "active member" : "not an active member"}${r.entry.expires ? `, expires ${r.entry.expires}` : ""}${r.entry.note ? ` (${r.entry.note})` : ""}`);
  } else if (user.nssVerify) {
    delete user.nssVerify;
    addDuesLog(user, "NSS Check Cleared", req.user.username, "NSS membership check cleared");
  }
  saveUsers(users);
  res.json({ success: true, nss: nssVerify.view(user) });
});

app.post("/api/nss-verify-settings", authenticateToken, requireRole("webmaster"), express.json(), (req, res) => {
  const url = nssVerify.cleanDirectoryUrl((req.body || {}).directoryUrl);
  if (!url) return res.status(400).json({ error: "Give the directory's full https:// address." });
  siteConfig = { ...siteConfig, nssDirectoryUrl: url };
  saveSiteConfig(siteConfig);
  res.json({ success: true, directoryUrl: url });
});

app.get("/api/dues/settings", authenticateToken, requireDuesManager, (req, res) => {
  res.json({
    duesAmount: siteConfig.duesAmount,
    duesReminderDays: siteConfig.duesReminderDays,
    duesEnforcement: siteConfig.duesEnforcement,
    // Only webmasters see the scheduled-task link
    reminderUrl: req.user.role === "webmaster" ? `${siteOrigin(req)}/api/dues/run-reminders?key=${duesReminderKey()}` : null,
  });
});

// Webmasters can change everything here; the Treasurer can change the
// price only (the reminder timing and the blocking switch stay
// webmaster-only).
app.post("/api/dues/settings", authenticateToken, requireDuesManager, express.json(), (req, res) => {
  const { duesAmount, duesReminderDays, duesEnforcement } = req.body || {};
  if (req.user.role !== "webmaster" && (duesReminderDays !== undefined || duesEnforcement !== undefined)) {
    return res.status(403).json({ error: "Only a webmaster can change the reminder timing or the blocking switch." });
  }
  if (duesAmount !== undefined && (typeof duesAmount !== "number" || !isFinite(duesAmount) || duesAmount < 0 || duesAmount > 10000)) {
    return res.status(400).json({ error: "The dues amount must be a number from 0 to 10000." });
  }
  if (duesReminderDays !== undefined && (!Number.isInteger(duesReminderDays) || duesReminderDays < 1 || duesReminderDays > 180)) {
    return res.status(400).json({ error: "Reminder days must be a whole number from 1 to 180." });
  }
  if (duesEnforcement !== undefined && typeof duesEnforcement !== "boolean") {
    return res.status(400).json({ error: "duesEnforcement must be true or false." });
  }
  const previousAmount = siteConfig.duesAmount;
  const updated = { ...siteConfig };
  if (duesAmount !== undefined) updated.duesAmount = Math.round(duesAmount * 100) / 100;
  if (duesReminderDays !== undefined) updated.duesReminderDays = duesReminderDays;
  if (duesEnforcement !== undefined) updated.duesEnforcement = duesEnforcement;
  siteConfig = updated;
  saveSiteConfig(siteConfig);
  if (duesAmount !== undefined && previousAmount !== siteConfig.duesAmount) {
    console.log(`Dues price changed from $${previousAmount} to $${siteConfig.duesAmount} by ${req.user.username}`);
  }
  console.log(`Dues settings updated by ${req.user.username}: amount=${siteConfig.duesAmount}, reminderDays=${siteConfig.duesReminderDays}, enforcement=${siteConfig.duesEnforcement}`);
  res.json({ duesAmount: siteConfig.duesAmount, duesReminderDays: siteConfig.duesReminderDays, duesEnforcement: siteConfig.duesEnforcement });
});

// The logged-in account's own membership status
app.get("/api/my-membership", authenticateToken, (req, res) => {
  const user = loadUsers().find((u) => u.username === req.user.username);
  if (!user) return res.status(404).json({ error: "Account not found." });
  const status = dues.duesStatus(user, duesOptions());
  res.json({
    ...status,
    duesAmount: siteConfig.duesAmount,
    enforcement: siteConfig.duesEnforcement,
    isTreasurer: isTreasurerAccount(user),
    payLink: status.state === "exempt" ? null : dues.paypalDuesLink(siteConfig.duesAmount, user.username, siteConfig.paypalAccount),
  });
});

function findMember(req, res) {
  const users = loadUsers();
  const user = users.find((u) => u.username === req.params.username);
  if (!user) { res.status(404).json({ error: "Account not found." }); return null; }
  if (dues.isExempt(user)) { res.status(400).json({ error: "Admins and webmasters don't pay dues." }); return null; }
  return { users, user };
}

app.post("/api/users/:username/dues/payments", authenticateToken, requireDuesManager, express.json(), (req, res) => {
  const found = findMember(req, res);
  if (!found) return;
  const { users, user } = found;
  const { paidOn, amount, method, note } = req.body || {};
  const today = dues.todayISO();
  if (!dues.isValidDate(paidOn) || paidOn < "2000-01-01" || dues.daysBetween(today, paidOn) > 1) {
    return res.status(400).json({ error: "Enter the date it was paid (not in the future)." });
  }
  const amt = amount === undefined || amount === "" ? siteConfig.duesAmount : Number(amount);
  if (!isFinite(amt) || amt < 0 || amt > 10000) {
    return res.status(400).json({ error: "The amount must be a number from 0 to 10000." });
  }
  if (method !== undefined && !DUES_METHODS.includes(method)) {
    return res.status(400).json({ error: `Method must be one of: ${DUES_METHODS.join(", ")}.` });
  }
  if (note !== undefined && (typeof note !== "string" || note.length > 300)) {
    return res.status(400).json({ error: "The note can be up to 300 characters." });
  }
  const payment = {
    id: crypto.randomUUID(),
    paidOn,
    amount: Math.round(amt * 100) / 100,
    method: method || "paypal",
    note: (note || "").trim(),
    recordedBy: req.user.username,
    recordedAt: new Date().toISOString(),
  };
  user.duesPayments = (user.duesPayments || []).concat(payment);
  user.duesExpires = dues.computeExpiry(user.duesPayments);
  addDuesLog(user, "Dues Payment Recorded", req.user.username,
    `$${payment.amount.toFixed(2)} paid ${payment.paidOn} by ${payment.method}; membership now expires ${user.duesExpires}`);
  saveUsers(users);
  res.status(201).json({ success: true, dues: duesView(user) });
});

app.delete("/api/users/:username/dues/payments/:paymentId", authenticateToken, requireDuesManager, (req, res) => {
  const found = findMember(req, res);
  if (!found) return;
  const { users, user } = found;
  const payment = (user.duesPayments || []).find((p) => p.id === req.params.paymentId);
  if (!payment) return res.status(404).json({ error: "Payment not found." });
  user.duesPayments = user.duesPayments.filter((p) => p.id !== payment.id);
  user.duesExpires = dues.computeExpiry(user.duesPayments);
  addDuesLog(user, "Dues Payment Deleted", req.user.username,
    `Removed $${Number(payment.amount).toFixed(2)} paid ${payment.paidOn}; membership now ${user.duesExpires ? "expires " + user.duesExpires : "has no payment recorded"}`);
  saveUsers(users);
  res.json({ success: true, dues: duesView(user) });
});

// "Send dues email": only for a member whose recorded membership has
// expired, so nobody gets an overdue notice by mistake.
app.post("/api/users/:username/dues/notice", authenticateToken, requireDuesManager, async (req, res) => {
  const found = findMember(req, res);
  if (!found) return;
  const { user } = found;
  const status = dues.duesStatus(user, duesOptions());
  if (status.state !== "expired") {
    return res.status(409).json({ error: "This member's dues aren't overdue, so no email was sent." });
  }
  if (!user.email) return res.status(400).json({ error: "This account has no email address." });
  try {
    await sendUserEmail(user, dues.overdueEmail(user, status, siteConfig.duesAmount, siteOrigin(req), siteConfig.paypalAccount));
  } catch (err) {
    console.error(`Failed to send dues notice to ${user.email}:`, err.message);
    return res.status(502).json({ error: "The email could not be sent: " + err.message });
  }
  // Reload before saving so a login or other change made while the email
  // was sending isn't overwritten
  const users = loadUsers();
  const fresh = users.find((u) => u.username === user.username);
  if (fresh) {
    fresh.duesNoticeSentAt = new Date().toISOString();
    addDuesLog(fresh, "Dues Email Sent", req.user.username, `Dues-overdue email sent to ${fresh.email}`);
    saveUsers(users);
  }
  res.json({ success: true, dues: duesView(fresh || user) });
});

// Sends the automatic "your membership expires in N days" reminders that
// are due. Safe to run as often as you like: each member gets it once per
// membership year. A failed send isn't marked, so it's retried next run.
let duesReminderRunning = false;
async function runDuesReminders(siteUrl) {
  if (duesReminderRunning) return { sent: 0, failed: 0, skipped: true };
  duesReminderRunning = true;
  let sent = 0, failed = 0;
  try {
    const opts = duesOptions();
    const due = loadUsers().filter((u) => dues.needsReminder(u, opts));
    for (const user of due) {
      const status = dues.duesStatus(user, opts);
      try {
        await sendUserEmail(user, dues.reminderEmail(user, status, siteConfig.duesAmount, siteUrl, siteConfig.paypalAccount));
      } catch (err) {
        failed++;
        console.error(`Failed to send dues reminder to ${user.email}:`, err.message);
        continue;
      }
      const users = loadUsers();
      const fresh = users.find((u) => u.username === user.username);
      if (fresh) {
        fresh.duesReminderSentFor = status.expires;
        fresh.duesReminderSentAt = new Date().toISOString();
        addDuesLog(fresh, "Dues Reminder Sent", null, `Automatic reminder: membership expires ${status.expires} (${status.daysLeft} days)`);
        saveUsers(users);
        sent++;
      }
    }
  } catch (err) {
    console.error("Error running dues reminders:", err);
  } finally {
    duesReminderRunning = false;
  }
  if (sent || failed) console.log(`Dues reminders: ${sent} sent, ${failed} failed`);
  return { sent, failed };
}

function defaultSiteUrl() {
  return (process.env.ALLOWED_ORIGINS || "https://fcs.caves.org").split(",")[0].trim();
}

// For a Plesk Scheduled Task ("Fetch a URL", once a day) - see README
app.get("/api/dues/run-reminders", async (req, res) => {
  const key = typeof req.query.key === "string" ? req.query.key : "";
  const expected = duesReminderKey();
  if (key.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(key), Buffer.from(expected))) {
    return res.status(403).json({ error: "Invalid key." });
  }
  const result = await runDuesReminders(siteOrigin(req));
  res.json({ success: true, ...result });
});

// Also checked hourly while the app is running (and shortly after it
// starts), in case the scheduled task isn't set up. Not in tests.
if (process.env.NODE_ENV !== "test") {
  setTimeout(() => runDuesReminders(defaultSiteUrl()), 60 * 1000).unref();
  setInterval(() => runDuesReminders(defaultSiteUrl()), 60 * 60 * 1000).unref();
}
app.runDuesReminders = runDuesReminders; // for the test suite
// for the test suite - the legacy lettered-suffix-sibling collapsing logic
// used by /api/cave-count is easiest to verify directly against plain
// objects, since the public API doesn't offer a way to create a cave with
// a specific (suffixed) ID.
app.caveBaseId = caveBaseId;
// for the test suite - the live cave list, so a test can add caves with
// specific (e.g. lettered) IDs for the narrative import to match against
app.caveDatabaseForTests = () => caveDatabase;
app.reloadCaveDatabaseForTests = () => reloadCaveDatabase();
app.countDistinctCaves = countDistinctCaves;
app.countTotalEntrances = countTotalEntrances;
app.resolveCaveStateAndCounty = resolveCaveStateAndCounty;

// ---- Cave Jump leaderboard --------------------------------------------------
// Top 10 of each account's best score, shown on /cave-jump and the
// maintenance page. Only logged-in accounts can see it or add to it (so
// every name on it is a real account, and usernames aren't public). Stored by account id, and
// shown with the account's current username (not the full name - the game
// page is public), so renames carry over and deleted accounts drop off.
// Scores come from the browser, so they're sanity-checked against how long
// the run lasted; that stops casual tampering, not a determined cheat.
const CAVE_JUMP_TOP = 10;
const CAVE_JUMP_MAX_POINTS_PER_SECOND = 80; // the game tops out near 50/s plus gems

function loadCaveJump() {
  try {
    if (fs.existsSync(CAVE_JUMP_FILE)) {
      const data = JSON.parse(fs.readFileSync(CAVE_JUMP_FILE, "utf-8"));
      if (data && typeof data.best === "object" && data.best) return data;
    }
  } catch (err) {
    console.error("Error loading Cave Jump scores:", err);
  }
  return { best: {} };
}

function saveCaveJump(data) {
  backupDataFile(CAVE_JUMP_FILE);
  writeFileAtomicSync(CAVE_JUMP_FILE, JSON.stringify(data, null, 2));
}

// Ranked list of every account's best, best first (ties: earlier score first)
function caveJumpRanking(data, users) {
  const byId = new Map(users.map((u) => [u.id, u]));
  return Object.entries(data.best)
    .filter(([id]) => byId.has(id))
    .map(([id, e]) => ({ id, name: byId.get(id).username, score: e.score, at: e.at }))
    .sort((a, b) => b.score - a.score || (a.at < b.at ? -1 : 1))
    .map((e, i) => ({ rank: i + 1, ...e }));
}

function leaderboardFor(viewer) {
  const users = loadUsers();
  const ranking = caveJumpRanking(loadCaveJump(), users);
  const me = viewer ? users.find((u) => u.username === viewer.username) : null;
  const mine = me ? ranking.find((e) => e.id === me.id) : null;
  const canManage = !!viewer && viewer.role === "webmaster";
  return {
    top: ranking.slice(0, CAVE_JUMP_TOP).map((e) => ({
      rank: e.rank, name: e.name, score: e.score, at: e.at, ...(canManage ? { id: e.id } : {}),
    })),
    you: me ? { name: me.username, best: mine ? mine.score : null, rank: mine ? mine.rank : null } : null,
    canManage,
  };
}

// Login required: the board lists account usernames, which shouldn't be
// handed to anyone on the internet (they're half of what a password-guessing
// attack needs).
app.get("/api/cave-jump/leaderboard", authenticateToken, (req, res) => {
  res.json(leaderboardFor(req.user));
});

const caveJumpLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many scores sent. Take a break and try again later." },
  keyGenerator: clientAddress,
  skip: () => process.env.NODE_ENV === "test",
});

app.post("/api/cave-jump/scores", caveJumpLimiter, authenticateToken, express.json(), (req, res) => {
  const { score, seconds } = req.body || {};
  if (!Number.isInteger(score) || score < 0 || score > 1000000) {
    return res.status(400).json({ error: "Invalid score." });
  }
  if (typeof seconds !== "number" || !isFinite(seconds) || seconds < 1 || seconds > 3 * 60 * 60) {
    return res.status(400).json({ error: "Invalid run length." });
  }
  if (score > seconds * CAVE_JUMP_MAX_POINTS_PER_SECOND + 300) {
    return res.status(400).json({ error: "That score doesn't match how long the run lasted." });
  }
  const me = loadUsers().find((u) => u.username === req.user.username);
  if (!me) return res.status(404).json({ error: "Account not found." });
  const data = loadCaveJump();
  const prev = data.best[me.id];
  const isNewBest = !prev || score > prev.score;
  if (isNewBest) {
    data.best[me.id] = { score, at: new Date().toISOString() };
    saveCaveJump(data);
  }
  res.json({ isNewBest, previousBest: prev ? prev.score : null, ...leaderboardFor(req.user) });
});

// Webmasters can take an entry off the board (e.g. an obviously fake score)
// Wipes the whole Top 10 (Website Management "Reset Scoreboard" button).
// The file is backed up first, like every other save of it.
app.delete("/api/cave-jump/scores", authenticateToken, requireRole("webmaster"), (req, res) => {
  const data = loadCaveJump();
  const removed = Object.keys(data.best).length;
  data.best = {};
  data.resetAt = new Date().toISOString();
  data.resetBy = req.user.username;
  saveCaveJump(data);
  console.log(`Cave Jump scoreboard reset by ${req.user.username} (${removed} score(s) removed)`);
  res.json({ success: true, removed });
});

app.delete("/api/cave-jump/scores/:userId", authenticateToken, requireRole("webmaster"), (req, res) => {
  const data = loadCaveJump();
  if (!data.best[req.params.userId]) return res.status(404).json({ error: "No score for that account." });
  delete data.best[req.params.userId];
  saveCaveJump(data);
  console.log(`Cave Jump score for account ${req.params.userId} removed by ${req.user.username}`);
  res.json({ success: true, ...leaderboardFor(req.user) });
});

// Called when the account closes the "What's new" card: records the newest
// update it has now seen, so the card stays away until there's a newer one.
app.post("/api/site-updates/seen", authenticateToken, express.json(), (req, res) => {
  const id = req.body && req.body.id;
  const all = loadSiteUpdates();
  const update = siteUpdatesFor(req.user.role).find((u) => u.id === id);
  if (!update) return res.status(400).json({ error: "Unknown update id." });
  const users = loadUsers();
  const user = users.find((u) => u.username === req.user.username);
  if (!user) return res.status(404).json({ error: "Account not found." });

  // Remember every update dismissed, not just the newest one. Going by
  // "the newest one seen" alone missed an update added later with the same
  // or an earlier date, and lost its place if that update was then hidden.
  // The page sends the ids it was showing; an older copy of the page sends
  // only the newest, which then stands for everything up to its date.
  const visible = siteUpdatesFor(req.user.role);
  const sent = Array.isArray(req.body.ids) ? new Set(req.body.ids.filter((x) => typeof x === "string")) : null;
  const nowSeen = visible.filter((u) => (sent ? sent.has(u.id) : u.date <= update.date) || u.id === update.id).map(siteUpdateSeenMark);
  const known = new Set(all.map((u) => u.id));
  // keep one mark per update (for a GitHub day, the one with the most changes seen), and only for updates that still exist
  const best = new Map();
  [...(Array.isArray(user.seenUpdateIds) ? user.seenUpdateIds : []), ...nowSeen].forEach((mark) => {
    if (typeof mark !== "string") return;
    const at = mark.lastIndexOf("@"), id = at > 0 ? mark.slice(0, at) : mark, n = at > 0 ? parseInt(mark.slice(at + 1), 10) || 0 : -1;
    if (!known.has(id)) return;
    const prev = best.get(id);
    if (!prev || n > prev.n) best.set(id, { mark, n });
  });
  user.seenUpdateIds = [...best.values()].map((v) => v.mark);

  // Never move backwards (e.g. an old tab closing the card after a newer
  // update was already dismissed elsewhere)
  if (!user.lastSeenUpdateDate || update.date >= user.lastSeenUpdateDate) {
    user.lastSeenUpdateId = update.id;
    user.lastSeenUpdateDate = update.date;
  }
  saveUsers(users, { backup: false });
  res.json({ success: true, lastSeenUpdateId: user.lastSeenUpdateId, seenUpdateIds: user.seenUpdateIds });
});

// Rate limiting on authentication-adjacent endpoints to blunt brute-force
// credential guessing and account-enumeration attempts.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many attempts. Please try again in a few minutes." },
  keyGenerator: clientAddress,
  // The test suite makes far more than 10 login/registration calls across
  // its run, all from the same source as far as this IP-based limiter is
  // concerned - skip it under NODE_ENV=test so tests exercise the actual
  // per-account lockout logic in /api/login instead of tripping over this
  // unrelated global limiter. Never skipped outside of tests.
  skip: (req) => process.env.NODE_ENV === "test" || webmasterSeenAt(req.ip),
});

// ---- Confirm your password ("step-up") -------------------------------------
// The most damaging things a staff account can do - download a backup (every
// account's password hash and personal details), change roles, create or
// delete accounts, delete caves - also need the password itself, entered in
// the last 10 minutes, not just a session token. So a session left open on a
// shared computer, or a stolen token, isn't enough on its own. Logging in
// counts (the password was just typed). The page asks for the password when a
// request comes back with reauthRequired, then repeats the request.
// A wrong password here is also a guess at it. A stolen session could
// otherwise try passwords without limit (and without ever meeting the login
// page's lockout or emailed code), so after a few wrong ones in a row the
// session itself is ended: whoever holds it has to log in again.
const PASSWORD_CONFIRM_MAX = 5;
const PASSWORD_CONFIRM_WINDOW_MS = 15 * 60 * 1000;
const PASSWORD_CONFIRM_SIGNED_OUT = "Too many wrong passwords. You've been signed out - please log in again.";
const passwordConfirmFailures = new Map(); // username -> { count, last }
// Call when a signed-in account gets its own password wrong. True means the
// session has just been ended.
function passwordConfirmFailed(req) {
  noteSuspicious(req, 3, "password");
  const name = req.user.username;
  const f = passwordConfirmFailures.get(name);
  const count = f && Date.now() - f.last < PASSWORD_CONFIRM_WINDOW_MS ? f.count + 1 : 1;
  passwordConfirmFailures.delete(name);
  passwordConfirmFailures.set(name, { count, last: Date.now() });
  while (passwordConfirmFailures.size > 5000) passwordConfirmFailures.delete(passwordConfirmFailures.keys().next().value);
  if (count < PASSWORD_CONFIRM_MAX) return false;
  passwordConfirmFailures.delete(name);
  if (req.user.sid) {
    revokeSession(req.user.sid, req.user.exp);
    recentAuth.delete(req.user.sid);
  } else {
    // a token from before sessions had ids: end every session of the account
    const users = loadUsers();
    const me = users.find((u) => u.username === name);
    if (me) { me.tokenVersion = (me.tokenVersion || 0) + 1; saveUsers(users, { backup: false }); }
  }
  endActiveSession(name, "signed out: too many wrong passwords");
  console.warn(`Session of ${name} ended after ${count} wrong passwords in a row`);
  return true;
}
function passwordConfirmRefusal(req, res, message) {
  const signedOut = passwordConfirmFailed(req);
  if (signedOut && req.user.role === "webmaster") {
    return res.status(401).json({ error: PASSWORD_CONFIRM_SIGNED_OUT, signedOut: true, quiet: true });
  }
  if (signedOut) {
    noteLockoutIssued(req, "password", req.user.username);
    recordSecurityEvent(req, [{ category: "bruteforce", field: "password",
      sample: `"${req.user.username}" signed out after ${PASSWORD_CONFIRM_MAX} wrong passwords in a row (confirming the password while logged in)` }], "Signed out", { urgent: false });
  }
  return res.status(401).json(signedOut ? { error: PASSWORD_CONFIRM_SIGNED_OUT, signedOut: true } : { error: message });
}
// A password to check against a stored hash: text of a sensible length
const isPasswordInput = (p) => typeof p === "string" && p.length > 0 && p.length <= MAX_PASSWORD_LENGTH;

const RECENT_AUTH_MS = 10 * 60 * 1000;
const recentAuth = new Map(); // session id -> confirmed until (ms)
function markRecentAuth(sid) {
  if (!sid) return;
  const now = Date.now();
  if (recentAuth.size > 5000) for (const [k, until] of recentAuth) if (until < now) recentAuth.delete(k);
  recentAuth.set(sid, now + RECENT_AUTH_MS);
}
function requireRecentAuth(req, res, next) {
  const until = req.user && req.user.sid ? recentAuth.get(req.user.sid) : 0;
  if (until && until > Date.now()) return next();
  res.status(401).json({ error: "Please confirm your password to do this.", reauthRequired: true });
}
app.post("/api/reauth", authLimiter, authenticateToken, express.json(), async (req, res) => {
  const password = req.body && req.body.password;
  const me = loadUsers().find((u) => u.username === req.user.username);
  const ok = isPasswordInput(password) && me && me.passwordHash && (await bcrypt.compare(password, me.passwordHash));
  if (!ok) return passwordConfirmRefusal(req, res, "That password isn't right.");
  passwordConfirmFailures.delete(req.user.username);
  markRecentAuth(req.user.sid);
  res.json({ success: true });
});

app.get("/api/staff-activity", authenticateToken, requireRole("webmaster"), (req, res) => {
  const q = typeof req.query.q === "string" ? req.query.q.trim().toLowerCase() : "";
  const rows = q
    ? staffLog.filter((r) => r.username.toLowerCase() === q || r.path.toLowerCase().includes(q) || JSON.stringify(r.detail).toLowerCase().includes(q))
    : staffLog;
  res.json({ entries: rows.slice(-500).reverse(), total: rows.length });
});

// Per-account caps on what one member can write in an hour, so a single
// account can't fill the disk or bury reviewers. Generous for real use.
// These run after authenticateToken, which is what sets req.user.
function perAccountLimiter(max, what) {
  return rateLimit({
    windowMs: 60 * 60 * 1000,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => `account:${req.user.username}`,
    message: { error: `You've sent a lot of ${what} in the last hour. Please try again later.` },
    skip: (req) => process.env.NODE_ENV === "test" || ["admin", "webmaster"].includes(req.user.role),
  });
}
const submissionLimiter = perAccountLimiter(60, "submissions");
const narrativeLimiter = perAccountLimiter(60, "narrative changes");
const photoUploadLimiter = perAccountLimiter(200, "photos");

// ---- Active session tracking ("who's online" notice) ----------------------
// In-memory only, by design - this is "right now" information, so losing it
// on a restart is fine (every genuinely active session touches an endpoint
// again within ACTIVE_SESSION_WINDOW_MS and is simply re-added). Never
// written to disk.
const ACTIVE_SESSION_WINDOW_MS = 5 * 60 * 1000; // no activity for 5 min drops someone from the count
const MAX_RECENT_LOGINS = 50;
const activeSessions = new Map(); // username -> { role, lastSeen }
const recentLogins = []; // [{ seq, username, fullName, role, at }], oldest first, capped
let loginEventSeq = 0;

// ---- Session history (Security Logs: how long each login lasted) ---------
// A session starts at login and runs while the account keeps using the
// site; it ends at logout, after SESSION_IDLE_MS without any request, or
// when the same account logs in again. Kept in data/session-log.json.
const SESSION_LOG_FILE = path.join(DATA_DIR, "session-log.json");
const SESSION_IDLE_MS = 30 * 60 * 1000;
const MAX_SESSION_LOG = 3000;
let sessionLog = (() => {
  try {
    if (fs.existsSync(SESSION_LOG_FILE)) {
      const data = JSON.parse(fs.readFileSync(SESSION_LOG_FILE, "utf8"));
      if (Array.isArray(data)) {
        // Sessions still open when the server last stopped ended at their last activity
        data.forEach((s) => { if (!s.end) { s.end = s.lastSeen; s.endReason = s.endReason || "server restarted"; } });
        return data;
      }
    }
  } catch (err) {
    console.error("Error loading the session log:", err);
  }
  return [];
})();
const openSessions = new Map(); // username -> its entry in sessionLog
let sessionLogSaveTimer = null;
function saveSessionLogSoon() {
  if (sessionLogSaveTimer) return;
  sessionLogSaveTimer = setTimeout(() => {
    sessionLogSaveTimer = null;
    try {
      writeFileAtomicSync(SESSION_LOG_FILE, JSON.stringify(sessionLog));
    } catch (err) {
      console.error("Failed to save the session log:", err);
    }
  }, 5000);
  if (sessionLogSaveTimer.unref) sessionLogSaveTimer.unref();
}
function closeSession(username, reason, at) {
  const s = openSessions.get(username);
  if (!s) return;
  openSessions.delete(username);
  s.end = new Date(at || Date.now()).toISOString();
  s.endReason = reason;
  saveSessionLogSoon();
}
function openSession(username, role, ip, continued) {
  const now = new Date().toISOString();
  const s = { username, role, ip: ip || "unknown", start: now, lastSeen: now, ...(continued ? { continued: true } : {}) };
  sessionLog.push(s);
  if (sessionLog.length > MAX_SESSION_LOG) sessionLog.splice(0, sessionLog.length - MAX_SESSION_LOG);
  openSessions.set(username, s);
  saveSessionLogSoon();
  return s;
}
// Closes sessions that have gone quiet, at the time of their last activity
function closeIdleSessions() {
  const cutoff = Date.now() - SESSION_IDLE_MS;
  for (const [username, s] of openSessions) {
    if (new Date(s.lastSeen).getTime() < cutoff) closeSession(username, "inactive for 30 minutes", s.lastSeen);
  }
}
if (process.env.NODE_ENV !== "test") setInterval(closeIdleSessions, 60 * 1000).unref();
app.locals.sessionHistory = { openSessions, closeIdleSessions, log: () => sessionLog };

function touchActiveSession(username, role, ip) {
  activeSessions.set(username, { role, lastSeen: Date.now() });
  let s = openSessions.get(username);
  if (s && Date.now() - new Date(s.lastSeen).getTime() > SESSION_IDLE_MS) {
    closeSession(username, "inactive for 30 minutes", s.lastSeen);
    s = null;
  }
  // Still logged in from before a restart or a quiet spell: a new session
  if (!s) s = openSession(username, role, ip, true);
  s.lastSeen = new Date().toISOString();
  saveSessionLogSoon();
}

function endActiveSession(username, reason = "logged out") {
  activeSessions.delete(username);
  closeSession(username, reason);
}

// A real login (not just any authenticated request) - also records the
// event so GET /api/active-sessions can tell an already-connected
// webmaster/admin/Treasurer "so-and-so just logged in" rather than just a
// raw count. user is the full user record, so the event can carry a
// display name.
// A staff account (webmaster or admin) signing in with the right password
// from a network it has never signed in from: how a stolen password usually
// shows up. Addresses are compared by network (the first two parts of an
// IPv4 address, the first three groups of an IPv6 one), so a home or phone
// connection getting a new address from the same provider isn't flagged.
// Webmaster ones are emailed.
function addressNetwork(ip) {
  const a = String(ip || "").replace(/^::ffff:/, "");
  if (/^\d+\.\d+\.\d+\.\d+$/.test(a)) return a.split(".").slice(0, 2).join(".");
  if (a.includes(":")) return a.toLowerCase().split(":").slice(0, 3).join(":");
  return a;
}
function noteStaffSignInPlace(req, user, ip) {
  if (user.role !== "webmaster" && user.role !== "admin") return;
  const known = Array.isArray(user.loginIPs) ? user.loginIPs : [];
  if (!known.length || !ip || ip === "unknown") return; // first sign-in: nothing to compare with
  const net = addressNetwork(ip);
  if (known.some((k) => addressNetwork(k) === net)) return;
  recordSecurityEvent(req, [{ category: "newplace", field: "account", sample: `"${user.username}" (${user.role}) signed in from a network it hasn't used before` }],
    "If this wasn't them, change the password and sign out all sessions",
    { urgent: user.role === "webmaster", noSuspicion: true });
}

function recordLogin(user) {
  ipOwners.at = 0; // a new login address: refresh who has used which address (Security Alerts)
  closeSession(user.username, "logged in again");
  const ip = Array.isArray(user.loginIPs) && user.loginIPs.length ? user.loginIPs[user.loginIPs.length - 1] : "unknown";
  openSession(user.username, user.role, ip, false);
  touchActiveSession(user.username, user.role, ip);
  loginEventSeq++;
  recentLogins.push({ seq: loginEventSeq, username: user.username, fullName: user.fullName || user.username, role: user.role, at: Date.now() });
  if (recentLogins.length > MAX_RECENT_LOGINS) recentLogins.shift();
}

// Active accounts right now, pruning anything stale as a side effect.
function getActiveSessions() {
  const cutoff = Date.now() - ACTIVE_SESSION_WINDOW_MS;
  const active = [];
  for (const [username, info] of activeSessions) {
    if (info.lastSeen >= cutoff) active.push({ username, role: info.role });
    else activeSessions.delete(username);
  }
  return active;
}

// Webmaster, admin, or the Treasurer - the roles the "who's online" notice
// is for. Same live-lookup pattern requireDuesManager uses for the
// Treasurer flag, since that isn't a role authenticateToken already puts
// on req.user.
function requireActiveSessionsViewer(req, res, next) {
  if (req.user && (req.user.role === "webmaster" || req.user.role === "admin")) return next();
  const me = loadUsers().find((u) => u.username === req.user.username);
  if (me && me.status === "active" && isTreasurerAccount(me)) return next();
  return res.status(403).json({ error: "Only webmasters, admins, and the Treasurer can view active sessions." });
}

// --- Auth middleware -------------------------------------------------------

// Requires a valid, unexpired JWT on the Authorization header. Populates
// req.user with the token's payload ({ id, username, role, fullName }).
function authenticateToken(req, res, next) {
  const authHeader = req.headers["authorization"];
  let token = authHeader && authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;

  // Fall back to a ?token= query parameter. This exists for the handful of
  // routes browsers request without any way to attach a custom header:
  // <img src>, <iframe src>, direct download links, and map-tile libraries
  // (Leaflet etc.) all issue plain GETs with no Authorization header, no
  // matter what the page's own JS does. Without this fallback, every cave
  // photo, map preview, and tile image would 401 the instant these routes
  // required a login (see the client-side withAuthToken() helper, which
  // appends this to every such URL). The header is still tried first and
  // is what every fetch()-based API call uses.
  let tokenFromUrl = false;
  if (!token && typeof req.query.token === "string") {
    token = req.query.token;
    tokenFromUrl = true;
  }

  if (!token) {
    return res.status(401).json({ error: "Authentication required" });
  }

  jwt.verify(token, JWT_SECRET, JWT_VERIFY_OPTIONS, (err, decoded) => {
    if (err) {
      return res.status(403).json({ error: "Invalid or expired session. Please log in again." });
    }
    // A pending-2FA token (issued by /api/login while a code is outstanding)
    // proves a correct password, not a completed login - it must never be
    // accepted here, only by /api/verify-2fa and /api/resend-2fa, which
    // check it explicitly themselves. Without this, a leaked pending token
    // could reach any authenticateToken-only route and skip the code step.
    if (decoded.pending2FA) {
      return res.status(401).json({ error: "Two-factor verification required." });
    }
    // A token in the URL, or a view-only token, opens photos and map files
    // only - see "View-only tokens".
    if ((tokenFromUrl || decoded.scope === "asset") && !isAssetRequest(req)) {
      return res.status(401).json({ error: "Authentication required" });
    }
    // The JWT's role/status claims are a snapshot from login time and are
    // trusted for up to 8 hours (the token's lifetime) unless re-checked
    // against the live account here. Without this lookup, a webmaster
    // disabling, deleting, or demoting an account wouldn't actually cut off
    // an already-issued session until it naturally expired - re-verify
    // against the current record on every request instead, same live-lookup
    // pattern requireDuesManager already uses below.
    const liveUser = loadUsers().find((u) => u.username === decoded.username);
    if (!liveUser || liveUser.status !== "active") {
      return res.status(401).json({ error: "Your account is no longer active. Please log in again or contact a webmaster." });
    }
    // The token must belong to this very account (not just to its current
    // username), and must not predate the account's last password change -
    // see issueSessionToken().
    if (
      (decoded.id && liveUser.id && decoded.id !== liveUser.id) ||
      (decoded.tv || 0) !== (liveUser.tokenVersion || 0)
    ) {
      // Restricting an account ends its sessions: say why
      if (isRestricted(liveUser) && (!decoded.id || decoded.id === liveUser.id)) {
        noteLockoutIssued(req, "attack");
        return res.status(403).json({ error: restrictedMessage(liveUser), restricted: true });
      }
      return res.status(401).json({ error: "Your session has ended. Please log in again." });
    }
    if (isRestricted(liveUser)) {
      noteLockoutIssued(req, "attack");
      return res.status(403).json({ error: restrictedMessage(liveUser), restricted: true });
    }
    // Logged out: the token (and its view-only partner) is dead from then on,
    // not only once it expires
    if (isSessionRevoked(decoded.sid)) {
      return res.status(401).json({ error: "You've logged out of this session. Please log in again." });
    }
    req.user = { ...decoded, role: liveUser.role };
    touchActiveSession(liveUser.username, liveUser.role, req.ip);
    // Dues access switch (Account Management, off by default): a member
    // whose recorded membership has expired can only reach the few routes
    // needed to see their status, pay, and get back in. Never applies to
    // admins/webmasters, or to members with no payment recorded.
    if (siteConfig.duesEnforcement && liveUser.role === "member") {
      const p = (req.originalUrl || "").split("?")[0];
      if (!DUES_EXPIRED_ALLOWED_PATHS.has(p)) {
        if (dues.duesStatus(liveUser, { reminderDays: siteConfig.duesReminderDays }).state === "expired") {
          return res.status(403).json({
            error: "Your membership has expired. Please pay your yearly dues to regain access.",
            duesExpired: true,
          });
        }
      }
    }
    next();
  });
}

// What an expired member can still use while the dues access switch is on
const DUES_EXPIRED_ALLOWED_PATHS = new Set([
  "/api/my-membership",
  "/api/site-updates",
  "/api/site-updates/seen",
  "/api/feedback",
  "/api/change-password",
  "/api/cave-jump/scores",
  "/api/cave-jump/leaderboard",
  "/api/session",
]);

// Restricts a route to one of the given roles. Must run after authenticateToken.
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      noteSuspicious(req, 3, "role");
      return res.status(403).json({ error: "You do not have permission to perform this action." });
    }
    next();
  };
}

// Returns the states a user may see/act on: `null` means unrestricted
// (every state). This site only ever hosts Florida data, so there is
// nothing left to restrict any account to - every user, regardless of
// role, is unrestricted. Kept as a function (rather than inlining `null`
// at each call site) so the one place this policy lives is obvious if
// that ever changes.
function getAllowedStatesForUser(user) {
  return null;
}

// Failed logins for usernames that don't exist, kept in memory so they
// lock out after the same number of tries as a real account (see /api/login).
const unknownLoginFailures = new Map(); // username -> { count, last }
const MAX_TRACKED_UNKNOWN_LOGINS = 5000;
// Lockouts are per account AND address: the configured number of wrong
// passwords (6 by default) locks that address out of that account, not the
// account for everyone - otherwise anyone who knew a webmaster's username could
// keep them locked out of their own site just by typing wrong passwords. The
// whole account is locked only after many more failures (a guessing attack
// spread over many addresses).
const ipLoginFailures = new Map(); // "username|ip" -> { count, last }
const lockoutWindowMs = () => siteConfig.loginLockoutMinutes * 60 * 1000;
const accountWideLockoutThreshold = () => Math.max(siteConfig.loginLockoutThreshold * 10, 50);
const ipFailureKey = (username, ip) => `${String(username).toLowerCase()}|${ip}`;
function isAddressLockedOut(username, ip) {
  const f = ipLoginFailures.get(ipFailureKey(username, ip));
  return !!f && f.count >= siteConfig.loginLockoutThreshold && Date.now() - f.last < lockoutWindowMs();
}
function recordAddressLoginFailure(username, ip) {
  const k = ipFailureKey(username, ip);
  const f = ipLoginFailures.get(k);
  const fresh = !f || Date.now() - f.last >= lockoutWindowMs();
  ipLoginFailures.delete(k);
  ipLoginFailures.set(k, { count: fresh ? 1 : f.count + 1, last: Date.now() });
  while (ipLoginFailures.size > MAX_TRACKED_UNKNOWN_LOGINS) ipLoginFailures.delete(ipLoginFailures.keys().next().value);
}
// The reply to a wrong password. The last try before the lockout carries a
// warning, and the try that reaches the limit gets the lockout reply (the
// page shows the "magic word" screen). Counted per username and address
// whether or not the account exists, so the warning gives nothing away.
function wrongPasswordReply(req, res, username) {
  const f = ipLoginFailures.get(ipFailureKey(username, clientAddress(req)));
  const left = siteConfig.loginLockoutThreshold - (f ? f.count : 0);
  const minutes = siteConfig.loginLockoutMinutes;
  if (left <= 0) {
    // the try that reaches the limit: say in Security Alerts which account
    noteLockoutIssued(req, "password", String(username).slice(0, 40));
    recordSecurityEvent(req, [{ category: "bruteforce", field: "username",
      sample: `"${String(username).slice(0, 40)}" locked out after ${siteConfig.loginLockoutThreshold} wrong passwords in a row${loadUsers().some((u) => u.username === username) ? "" : " (no such account)"}` }], "Locked out", { urgent: false });
    return res.status(429).json({
      error: `Too many failed login attempts. Please try again in ${minutes} minutes.`,
      lockout: "password",
    });
  }
  if (left === 1) {
    return res.status(401).json({
      error: `Invalid username or password. One more wrong try and you'll be locked out for ${minutes} minute${minutes === 1 ? "" : "s"}. ` +
        "Warning: the lockout screen plays a loud sound, so turn your volume down if you're not sure of your password.",
      attemptsLeft: 1,
    });
  }
  return res.status(401).json({ error: "Invalid username or password" });
}

function isUnknownLoginLockedOut(username) {
  const f = unknownLoginFailures.get(username);
  return !!f && f.count >= accountWideLockoutThreshold() &&
    Date.now() - f.last < lockoutWindowMs();
}
function recordUnknownLoginFailure(username) {
  const f = unknownLoginFailures.get(username);
  // (counted afresh once the lockout time has passed, exactly as for a real account)
  const fresh = !f || Date.now() - f.last >= lockoutWindowMs();
  unknownLoginFailures.delete(username); // re-insert so the map stays oldest-first
  unknownLoginFailures.set(username, { count: fresh ? 1 : f.count + 1, last: Date.now() });
  while (unknownLoginFailures.size > MAX_TRACKED_UNKNOWN_LOGINS) {
    unknownLoginFailures.delete(unknownLoginFailures.keys().next().value);
  }
}

app.post("/api/login", authLimiter, express.json(), async (req, res) => {
  try {
    const { username, password } = req.body;

    if (!username || !password) {
      return res
        .status(400)
        .json({ error: "Username and password are required" });
    }

    if (typeof username !== "string" || typeof password !== "string") {
      return res.status(400).json({ error: "Username and password are required" });
    }
    // No real username or password is this long; refusing them here keeps
    // oversized values out of the failed-login records and the hashing
    if (username.length > MAX_USERNAME_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
      return res.status(401).json({ error: "Invalid username or password" });
    }

    const users = loadUsers();
    const user = users.find((u) => u.username === username);

    if (!user) {
      // Behaves exactly like a real account, lockout included - otherwise
      // "too many attempts" after a few tries would show the name exists.
      if (isAddressLockedOut(username, clientAddress(req)) || isUnknownLoginLockedOut(username)) {
        recordSecurityEvent(req, [{ category: "bruteforce", field: "username", sample: `"${username.slice(0, 40)}" (no such account)` }]);
        noteLockoutIssued(req, "password", username.slice(0, 40));
        return res.status(429).json({
          error: `Too many failed login attempts. Please try again in ${siteConfig.loginLockoutMinutes} minutes.`,
          lockout: "password",
        });
      }
      // Signed up but hasn't opened the email link yet (only said once the
      // password is proven, like every other account status)
      if (await findPendingSignupByLogin(loadPendingSignups(), username, password)) {
        return res.status(403).json({
          error: "Please confirm your email address first, using the link we emailed you when you signed up. Your account is created when you do.",
          emailUnconfirmed: true,
        });
      }
      recordUnknownLoginFailure(username);
      recordAddressLoginFailure(username, clientAddress(req));
      return wrongPasswordReply(req, res, username);
    }

    // Lockout after repeated failed attempts, on top of the IP-based rate
    // limiter: this address is locked out of this account after the
    // webmaster-set number of tries (Website Management, 6 by default), and the
    // whole account only after many more (see isAddressLockedOut above).
    const lockoutMs = siteConfig.loginLockoutMinutes * 60 * 1000;
    // A webmaster is never locked out by wrong passwords (nor shown the
    // lockout screen): a plain "wrong password" each time. Repeated failures
    // are still logged as an alert, so a guessing attack shows up.
    if (user.role === "webmaster") {
      const ok = !!user.passwordHash && (await bcrypt.compare(password, user.passwordHash));
      if (!ok) {
        recordAddressLoginFailure(user.username, clientAddress(req));
        const f = ipLoginFailures.get(ipFailureKey(user.username, clientAddress(req)));
        if (f && f.count >= siteConfig.loginLockoutThreshold) {
          recordSecurityEvent(req, [{ category: "bruteforce", field: "username", sample: `"${user.username}" (a webmaster account, not locked)` }]);
        }
        return res.status(401).json({ error: "Invalid username or password" });
      }
    }
    const accountLocked = user.role !== "webmaster" &&
      user.loginAttempts >= accountWideLockoutThreshold() &&
      user.lastFailedLogin &&
      Date.now() - new Date(user.lastFailedLogin).getTime() < lockoutMs;
    if (accountLocked || (user.role !== "webmaster" && isAddressLockedOut(user.username, clientAddress(req)))) {
      recordSecurityEvent(req, [{ category: "bruteforce", field: "username", sample: `"${user.username}" (a real ${user.role} account)` }]);
      noteLockoutIssued(req, "password", user.username);
      return res.status(429).json({
        error: `Too many failed login attempts. Please try again in ${siteConfig.loginLockoutMinutes} minutes.`,
        lockout: "password",
      });
    }

    // Check password against the stored bcrypt hash. Plaintext passwords are
    // never stored, so there is nothing to fall back to.
    const passwordMatches =
      !!user.passwordHash && (await bcrypt.compare(password, user.passwordHash));

    if (!passwordMatches) {
      // Counted within the lockout time only. The count used to grow for good,
      // so once an account had ever collected enough failures, one wrong
      // password every few minutes - from a single machine - kept it locked
      // for everybody, its owner included.
      const stale = !user.lastFailedLogin || Date.now() - new Date(user.lastFailedLogin).getTime() >= lockoutMs;
      user.loginAttempts = stale ? 1 : (user.loginAttempts || 0) + 1;
      user.lastFailedLogin = new Date().toISOString();
      saveUsers(users, { backup: false });
      recordAddressLoginFailure(user.username, clientAddress(req));
      return wrongPasswordReply(req, res, user.username);
    }
    ipLoginFailures.delete(ipFailureKey(user.username, clientAddress(req)));

    // A password once printed in this project's own setup instructions is
    // public: anyone could log in with it, so it's never accepted, whichever
    // account has it.
    if (isPublishedPassword(password)) {
      noteSuspicious(req, 3, "password");
      return res.status(403).json({
        error: "This account still uses the sample password published in the setup instructions, so it can't be used. " +
          "Use \"Forgot password\" to set a new one, or ask the site administrator to reset it.",
      });
    }

    // Only said once the password has been proven, so it can't be used to
    // find out which usernames exist (or which are awaiting approval).
    if (user.status !== "active") {
      if (isEmailUnconfirmed(user)) {
        return res.status(403).json({
          error: "Please confirm your email address first, using the link we emailed you when you signed up.",
          emailUnconfirmed: true,
        });
      }
      return res.status(403).json({
        error: user.status === "pending"
          ? "This account is waiting for an administrator's approval."
          : "This account is inactive.",
      });
    }

    if (isRestricted(user)) {
      noteLockoutIssued(req, "attack");
      return res.status(403).json({ error: restrictedMessage(user), restricted: true });
    }

    // Update last login and reset login attempts
    user.lastLogin = new Date().toISOString();
    user.loginAttempts = 0;
    user.lastFailedLogin = null;

    // Track login IP
    const clientIP = req.ip || req.connection.remoteAddress || "unknown";
    noteStaffSignInPlace(req, user, clientIP);
    // Kept in order of most recent use (this login's address moves to the
    // end), and capped so it can't grow forever - phones on mobile data get
    // a new IPv6 address often.
    if (!Array.isArray(user.loginIPs)) user.loginIPs = [];
    user.loginIPs = user.loginIPs.filter((ip) => ip !== clientIP);
    user.loginIPs.push(clientIP);
    if (user.loginIPs.length > MAX_LOGIN_IPS) user.loginIPs = user.loginIPs.slice(-MAX_LOGIN_IPS);

    // The password is correct, but if this account has 2FA enabled that's
    // not enough to log in yet - email a code and hand back a short-lived
    // pending token instead of a real session token. The real token is only
    // issued once that code is confirmed at /api/verify-2fa.
    if (user.twoFactorEnabled || staffMustUseTwoFactor(user)) {
      if (twoFactorLocked(user)) {
        saveUsers(users, { backup: false });
        return res.status(429).json({ error: TWO_FACTOR_LOCKED_MESSAGE });
      }
      const code = generateOtpCode();
      user.twoFactorCodeHash = hashOtp(code);
      user.twoFactorCodeExpires = new Date(Date.now() + 10 * 60 * 1000).toISOString();
      user.twoFactorAttempts = 0;
      user.twoFactorResends = 0;
      saveUsers(users, { backup: false });

      try {
        await sendTwoFactorCodeQuickly(user, code);
      } catch (mailErr) {
        console.error("Failed to send two-factor code:", mailErr);
        return res.status(500).json({ error: "Could not send verification code. Please try again." });
      }

      const twoFactorToken = jwt.sign(
        { username: user.username, pending2FA: true },
        JWT_SECRET,
        { expiresIn: "10m" }
      );

      return res.json({
        twoFactorRequired: true,
        twoFactorToken,
        message: "A verification code has been sent to your email.",
      });
    }

    saveUsers(users, { backup: false });

    const sid = newSessionId();
    markRecentAuth(sid);
    const token = issueSessionToken(user, sid);
    recordLogin(user);

    res.json({
      success: true,
      token,
      assetToken: issueAssetToken(user, sid),
      username: user.username,
      fullName: user.fullName,
      role: user.role,
      nssNumber: user.nssNumber,
      memberNumber: user.memberNumber || null,
      twoFactorEnabled: !!user.twoFactorEnabled || staffMustUseTwoFactor(user),
      allowedStates: getAllowedStatesForUser(user),
      isTreasurer: isTreasurerAccount(user),
    });
  } catch (error) {
    console.error("Login error:", error);
    res.status(500).json({ error: "Internal server error" });
  }
});

// Second step of login for accounts with 2FA enabled: exchanges the pending
// token + emailed code for a real session token.
app.post("/api/verify-2fa", authLimiter, express.json(), async (req, res) => {
  try {
    const { twoFactorToken, code } = req.body;
    if (!twoFactorToken || !code) {
      return res.status(400).json({ error: "Verification token and code are required" });
    }

    const decoded = verifyTwoFactorToken(twoFactorToken);
    if (!decoded) {
      return res.status(401).json({ error: "Verification session expired. Please log in again." });
    }

    const users = loadUsers();
    const user = users.find((u) => u.username === decoded.username);
    if (!user || user.status !== "active" || !user.twoFactorCodeHash || !user.twoFactorCodeExpires) {
      return res.status(400).json({ error: "No pending verification for this account. Please log in again." });
    }
    if (twoFactorLocked(user)) {
      return res.status(429).json({ error: TWO_FACTOR_LOCKED_MESSAGE });
    }

    if (new Date(user.twoFactorCodeExpires) < new Date()) {
      delete user.twoFactorCodeHash;
      delete user.twoFactorCodeExpires;
      delete user.twoFactorAttempts;
      delete user.twoFactorResends;
      saveUsers(users, { backup: false });
      return res.status(401).json({ error: "Verification code expired. Please log in again." });
    }

    // Mirrors the per-account lockout on /api/login: the IP-based authLimiter
    // alone isn't enough to stop a 6-digit code from being brute-forced.
    const MAX_2FA_ATTEMPTS = 5;
    if ((user.twoFactorAttempts || 0) >= MAX_2FA_ATTEMPTS) {
      delete user.twoFactorCodeHash;
      delete user.twoFactorCodeExpires;
      delete user.twoFactorAttempts;
      delete user.twoFactorResends;
      saveUsers(users, { backup: false });
      return res.status(429).json({ error: "Too many incorrect attempts. Please log in again." });
    }

    if (typeof code !== "string" && typeof code !== "number") {
      return res.status(400).json({ error: "Verification token and code are required" });
    }
    if (hashOtp(String(code)) !== user.twoFactorCodeHash) {
      noteTwoFactorFailure(user);
      user.twoFactorAttempts = (user.twoFactorAttempts || 0) + 1;
      saveUsers(users, { backup: false });
      // Whoever this is got the password right. One typo is normal; three
      // wrong codes in a row looks like someone guessing, so that's emailed.
      recordSecurityEvent(req, [{ category: "twofactor", field: "account", sample: `"${user.username}" (${user.role}), wrong code ${user.twoFactorAttempts} of ${MAX_2FA_ATTEMPTS}` }],
        user.twoFactorAttempts >= 3 ? "Repeated wrong codes: this member's password may be known to someone else; they should change it" : undefined,
        { urgent: user.twoFactorAttempts >= 3, noSuspicion: true });
      return res.status(401).json({ error: "Incorrect verification code." });
    }

    delete user.twoFactorCodeHash;
    delete user.twoFactorCodeExpires;
    delete user.twoFactorAttempts;
    delete user.twoFactorResends;
    delete user.twoFactorFailCount;
    delete user.twoFactorFailSince;
    saveUsers(users, { backup: false });

    const sid = newSessionId();
    markRecentAuth(sid);
    const token = issueSessionToken(user, sid);
    recordLogin(user);

    res.json({
      success: true,
      token,
      assetToken: issueAssetToken(user, sid),
      username: user.username,
      fullName: user.fullName,
      role: user.role,
      nssNumber: user.nssNumber,
      memberNumber: user.memberNumber || null,
      twoFactorEnabled: !!user.twoFactorEnabled || staffMustUseTwoFactor(user),
      allowedStates: getAllowedStatesForUser(user),
      isTreasurer: isTreasurerAccount(user),
    });
  } catch (error) {
    console.error("2FA verification error:", error);
    res.status(500).json({ error: "Internal server error" });
  }
});

// Lets the client end its own active-session entry right away on logout,
// rather than waiting up to ACTIVE_SESSION_WINDOW_MS for it to age out -
// logout itself is otherwise purely client-side (clearing the stored
// token), so without this the "who's online" count stays stale for a
// few minutes after someone actually leaves. Best-effort: the client
// fires this and clears its own session regardless of whether it succeeds.
app.post("/api/logout", authenticateToken, (req, res) => {
  revokeSession(req.user.sid, req.user.exp);
  recentAuth.delete(req.user.sid);
  endActiveSession(req.user.username);
  res.json({ success: true });
});

// "Who's online" notice for webmaster/admin/Treasurer: the current active
// count plus any login events newer than ?since= (the client's own last-
// seen sequence number), so it can show "so-and-so just logged in" only
// once, for only genuinely new logins, instead of re-announcing the same
// ones every poll.
app.get("/api/active-sessions", authenticateToken, requireActiveSessionsViewer, (req, res) => {
  const since = parseInt(req.query.since, 10) || 0;
  const active = getActiveSessions();
  res.set("Cache-Control", "no-store");
  res.json({
    count: active.length,
    users: active.map((u) => ({ username: u.username, role: u.role })),
    events: recentLogins.filter((e) => e.seq > since),
    latestSeq: loginEventSeq,
  });
});

// Re-sends a fresh code for a login already in progress (the pending token
// from /api/login identifies which account, same as verify does).
app.post("/api/resend-2fa", authLimiter, express.json(), async (req, res) => {
  try {
    const { twoFactorToken } = req.body;
    if (!twoFactorToken) {
      return res.status(400).json({ error: "Verification token is required" });
    }

    const decoded = verifyTwoFactorToken(twoFactorToken);
    if (!decoded) {
      return res.status(401).json({ error: "Verification session expired. Please log in again." });
    }

    const users = loadUsers();
    const user = users.find((u) => u.username === decoded.username);
    if (!user || user.status !== "active") {
      return res.status(400).json({ error: "No pending verification for this account." });
    }
    if (twoFactorLocked(user)) {
      return res.status(429).json({ error: TWO_FACTOR_LOCKED_MESSAGE });
    }

    // Each re-send gives a fresh code and a fresh set of guesses, so the
    // number of re-sends per login is capped too.
    const MAX_2FA_RESENDS = 3;
    if ((user.twoFactorResends || 0) >= MAX_2FA_RESENDS) {
      return res.status(429).json({ error: "Too many codes requested. Please log in again." });
    }
    user.twoFactorResends = (user.twoFactorResends || 0) + 1;

    const code = generateOtpCode();
    user.twoFactorCodeHash = hashOtp(code);
    user.twoFactorCodeExpires = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    user.twoFactorAttempts = 0;
    saveUsers(users, { backup: false });

    await sendTwoFactorCodeQuickly(user, code);
    res.json({ message: "A new verification code has been sent." });
  } catch (error) {
    console.error("Resend 2FA error:", error);
    res.status(500).json({ error: "Internal server error" });
  }
});

// Each login gets a fresh code with a few tries, and nothing used to stop
// someone who already had the password from logging in again and again for
// more tries at the six digits. So wrong codes are also counted per account,
// across logins: after this many in an hour no new code is sent, and none is
// accepted, until the hour is up.
const TWO_FACTOR_FAIL_WINDOW_MS = 60 * 60 * 1000;
const TWO_FACTOR_MAX_FAILS = 15;
const TWO_FACTOR_LOCKED_MESSAGE =
  "Too many incorrect verification codes for this account. Wait an hour and try again - and if it wasn't you, change your password (\"Forgot password\").";
function twoFactorLocked(user) {
  return (user.twoFactorFailCount || 0) >= TWO_FACTOR_MAX_FAILS && !!user.twoFactorFailSince &&
    Date.now() - new Date(user.twoFactorFailSince).getTime() < TWO_FACTOR_FAIL_WINDOW_MS;
}
function noteTwoFactorFailure(user) {
  if (!user.twoFactorFailSince || Date.now() - new Date(user.twoFactorFailSince).getTime() >= TWO_FACTOR_FAIL_WINDOW_MS) {
    user.twoFactorFailSince = new Date().toISOString();
    user.twoFactorFailCount = 0;
  }
  user.twoFactorFailCount = (user.twoFactorFailCount || 0) + 1;
}

// Admins and webmasters can change or export the whole site, so a stolen or
// guessed password alone must not be enough to get in: they always get an
// emailed code at login, whatever their own 2FA setting. (Only once email is
// set up, so a site without email can't lock its own webmasters out.)
function staffMustUseTwoFactor(user) {
  return !!mailTransporter && !!user && (user.role === "admin" || user.role === "webmaster");
}

// Lets a logged-in user turn 2FA on or off for their own account. Turning it
// off weakens the account, so (unlike turning it on) it requires re-entering
// the current password - a hijacked session token alone isn't enough.
app.post("/api/toggle-2fa", authenticateToken, express.json(), async (req, res) => {
  try {
    const { enabled, password } = req.body;
    if (typeof enabled !== "boolean") {
      return res.status(400).json({ error: "enabled must be true or false" });
    }

    const users = loadUsers();
    const user = users.find((u) => u.username === req.user.username);
    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }

    if (!enabled && staffMustUseTwoFactor(user)) {
      return res.status(400).json({ error: "Two-factor sign-in is required for admins and webmasters, so it can't be turned off." });
    }
    if (!enabled) {
      const passwordMatches =
        isPasswordInput(password) && !!user.passwordHash && (await bcrypt.compare(password, user.passwordHash));
      if (!passwordMatches) return passwordConfirmRefusal(req, res, "Incorrect password.");
      passwordConfirmFailures.delete(req.user.username);
      user.twoFactorEnabled = false;
    } else {
      user.twoFactorEnabled = true;
    }

    saveUsers(users);
    res.json({
      message: `Two-factor authentication ${enabled ? "enabled" : "disabled"}.`,
      twoFactorEnabled: user.twoFactorEnabled,
    });
  } catch (error) {
    console.error("Toggle 2FA error:", error);
    res.status(500).json({ error: "Internal server error" });
  }
});

// Set when users.json exists but couldn't be read as a list of accounts.
// While it's set, nothing is written back (see saveUsers) - otherwise the
// empty list a failed read returns would be saved over the real file by the
// next sign-up or login, wiping every account.
let usersFileUnreadable = false;

// The decrypted accounts, kept in memory: reading and decrypting users.json
// (every account's encrypted fields) on each request - several times per
// request, counting the sign-in check - was most of the time a page spent on
// the server. The cache is tied to the file's size, change time and inode, so
// a change made outside this process (scripts/create-user.js, a restore) is
// still picked up on the next read. Each caller gets its own copy, so changing
// what loadUsers() returned still changes nothing until saveUsers().
let usersCache = null; // { stamp, users }
const fileStamp = (st) => `${st.ino}:${st.size}:${st.mtimeMs}`;

// ---- Member numbers ----------------------------------------------------------
// Every member has a member number, and it belongs to the person, not the
// account: it's matched by NSS number, or by first and last name, so someone
// with several accounts has one number on all of them, and a member who lets their dues
// lapse, is deleted, or rejoins years later gets the same number back. The
// founder (FOUNDER_NAME) is #1; everyone else is numbered in the order they
// joined, from 2. A number is never given to anyone else.
//
// member-numbers.json keeps the next number and which number each name and
// each NSS number has. Both are stored as keyed hashes (HMAC with the data
// key), not as text, so the file holds no one's name or NSS number.
//
// The NSS number is the surest match: two accounts with the same NSS number
// are the same person and always share one member number (the lower one, if
// they had different numbers before the NSS number was added). Without an
// NSS number on file, the first and last name decide - unless that name's
// number already belongs to someone with a different NSS number.
const MEMBER_NUMBERS_FILE = path.join(DATA_DIR, "member-numbers.json");
const FOUNDER_NAME = process.env.FOUNDER_NAME || "Evan Robinson";
const FOUNDER_NSS = process.env.FOUNDER_NSS || "63985";

function normalizePersonName(name) {
  return String(name || "")
    .normalize("NFKD").replace(/[\u0300-\u036f]/g, "")   // é -> e
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}
// "First Last" as the person gave it (the legal name, or the full name on older accounts)
function personNameOf(user) {
  if (!user) return "";
  if (user.firstName && user.lastName) return `${user.firstName} ${user.lastName}`;
  return user.fullName || "";
}
function personKey(name) {
  const n = normalizePersonName(name);
  return n ? crypto.createHmac("sha256", DATA_KEY).update("member-number:" + n).digest("hex").slice(0, 40) : "";
}
function nssKey(nss) {
  const n = cleanNssNumber(nss);
  return n ? crypto.createHmac("sha256", DATA_KEY).update("member-nss:" + n).digest("hex").slice(0, 40) : "";
}
const nssKeyOf = (user) => (user ? nssKey(user.nssNumber) : "");
function loadMemberNumbers() {
  let ledger = null;
  try {
    const data = JSON.parse(fs.readFileSync(MEMBER_NUMBERS_FILE, "utf8"));
    if (isPlainObject(data) && Number.isInteger(data.next) && isPlainObject(data.people)) ledger = data;
  } catch (_) { /* none yet */ }
  if (!ledger) ledger = { next: 2, people: {} };
  if (!isPlainObject(ledger.nss)) ledger.nss = {};
  // the founder is #1, by name and by NSS number
  const founder = personKey(FOUNDER_NAME);
  if (founder && !(founder in ledger.people)) ledger.people[founder] = 1;
  const founderNss = nssKey(FOUNDER_NSS);
  if (founderNss && !(founderNss in ledger.nss)) ledger.nss[founderNss] = 1;
  return ledger;
}
function saveMemberNumbers(ledger) {
  writeFileAtomicSync(MEMBER_NUMBERS_FILE, JSON.stringify(ledger, null, 2));
}
// The number an account without one would get (without giving it out):
// its NSS number's, else its name's (if that number isn't someone else's
// with a different NSS number), else null for the next unused number.
function existingMemberNumberFor(ledger, user) {
  const nk = nssKeyOf(user);
  if (nk && nk in ledger.nss) return ledger.nss[nk];
  const pk = personKey(personNameOf(user));
  if (pk && pk in ledger.people) {
    const n = ledger.people[pk];
    if (!nk || !Object.values(ledger.nss).includes(n)) return n;
  }
  return null;
}
// Gives every account that should have a number its number. Changes `users`
// in place; true if any account changed. New sign-ups waiting for approval
// get theirs when they're approved. An account with neither a name nor an
// NSS number gets one once either is filled in.
function assignMemberNumbers(users) {
  if (!Array.isArray(users) || !users.length) return false;
  const ledger = loadMemberNumbers();
  const before = JSON.stringify(ledger);
  let ledgerChanged = !fs.existsSync(MEMBER_NUMBERS_FILE);
  let changed = false;
  const hasNumber = (u) => Number.isInteger(u.memberNumber) && u.memberNumber >= 1;
  // Numbers already given, lowest first: remember each holder's name and NSS
  // number, and never hand the numbers out again. Accounts sharing an NSS
  // number are one person, so they all take the lowest of their numbers.
  for (const u of users.filter(hasNumber).sort((a, b) => a.memberNumber - b.memberNumber)) {
    const old = u.memberNumber;
    if (old >= ledger.next) ledger.next = old + 1;
    const nk = nssKeyOf(u);
    const pk = personKey(personNameOf(u));
    if (nk) {
      if (nk in ledger.nss && ledger.nss[nk] < old) { u.memberNumber = ledger.nss[nk]; changed = true; }
      else ledger.nss[nk] = old;
    }
    if (pk && (!(pk in ledger.people) || ledger.people[pk] === old)) ledger.people[pk] = u.memberNumber;
  }
  // then the rest, oldest account first
  const waiting = users
    .filter((u) => !hasNumber(u) && u.status !== "pending" && (nssKeyOf(u) || personKey(personNameOf(u))))
    .sort((a, b) => (Date.parse(a.created) || 0) - (Date.parse(b.created) || 0));
  for (const u of waiting) {
    const n = existingMemberNumberFor(ledger, u) ?? ledger.next++;
    const nk = nssKeyOf(u);
    const pk = personKey(personNameOf(u));
    if (nk && !(nk in ledger.nss)) ledger.nss[nk] = n;
    if (pk && !(pk in ledger.people)) ledger.people[pk] = n;
    u.memberNumber = n;
    changed = true;
  }
  if (ledgerChanged || JSON.stringify(ledger) !== before) saveMemberNumbers(ledger);
  return changed;
}

function loadUsers() {
  try {
    let st = null;
    try { st = fs.statSync(USERS_FILE); } catch (_) { st = null; }
    if (st && usersCache && usersCache.stamp === fileStamp(st)) {
      usersFileUnreadable = false;
      return structuredClone(usersCache.users);
    }
    if (st) {
      const data = JSON.parse(fs.readFileSync(USERS_FILE, "utf-8"));
      if (!Array.isArray(data)) throw new Error("users.json does not hold a list");
      let plain;
      try {
        plain = dataCrypto.decryptRecords(DATA_KEY, data);
      } catch (cryptErr) {
        throw new Error("users.json couldn't be decrypted - is DATA_ENCRYPTION_KEY the key it was saved with?");
      }
      usersFileUnreadable = false;
      // accounts added outside the site (scripts/create-user.js, a restore) get their numbers
      try {
        if (assignMemberNumbers(plain)) {
          writeFileAtomicSync(USERS_FILE, JSON.stringify(dataCrypto.encryptRecords(DATA_KEY, plain), null, 2));
          st = fs.statSync(USERS_FILE);
        }
      } catch (numErr) {
        console.error("Error giving out member numbers:", numErr);
      }
      usersCache = { stamp: fileStamp(st), users: structuredClone(plain) };
      return plain;
    }
    usersCache = null;
    usersFileUnreadable = false;
    return [];
  } catch (err) {
    usersCache = null;
    usersFileUnreadable = true;
    console.error("Error loading users:", err);
    return [];
  }
}

// Pass { backup: false } for routine bookkeeping (a login, a failed
// attempt, a one-time code, a display preference). Only 30 backups are
// kept, so backing up on every login let ordinary traffic - or anyone
// sending bad passwords - push every useful restore point out within
// minutes. Account changes (new/deleted accounts, roles, passwords, dues)
// still back up first.
function saveUsers(users, { backup = true } = {}) {
  if (usersFileUnreadable) {
    throw new Error(
      `${USERS_FILE} could not be read, so it was not overwritten. Fix or restore it (see ${BACKUP_DIR}) and try again.`
    );
  }
  try {
    if (backup) backupDataFile(USERS_FILE);
    usersCache = null;
    try { assignMemberNumbers(users); } catch (numErr) { console.error("Error giving out member numbers:", numErr); }
    writeFileAtomicSync(USERS_FILE, JSON.stringify(dataCrypto.encryptRecords(DATA_KEY, users), null, 2));
    // what was just written is what the next read would decrypt
    usersCache = { stamp: fileStamp(fs.statSync(USERS_FILE)), users: structuredClone(users) };
  } catch (err) {
    usersCache = null;
    console.error("Error saving users:", err);
  }
}

// ---- Usernames ---------------------------------------------------------------
// Narratives and feedback are tied to their author by username, and members
// can change their username. So that nobody can pick up someone else's old
// name (and with it their narratives): names differing only by upper/lower
// case count as the same name, a name given up by a rename or a deleted
// account stays reserved, and a rename carries the member's narratives and
// feedback over to the new name.
const RETIRED_USERNAMES_FILE = path.join(DATA_DIR, "retired-usernames.json");

function loadRetiredUsernames() {
  try {
    if (fs.existsSync(RETIRED_USERNAMES_FILE)) {
      const data = JSON.parse(fs.readFileSync(RETIRED_USERNAMES_FILE, "utf8"));
      if (isPlainObject(data)) return data;
    }
  } catch (err) {
    console.error("Error loading retired usernames:", err);
  }
  return {};
}

function retireUsername(username, userId) {
  const retired = loadRetiredUsernames();
  retired[String(username).toLowerCase()] = userId || "";
  writeFileAtomicSync(RETIRED_USERNAMES_FILE, JSON.stringify(retired, null, 2));
}

function unretireUsername(username) {
  const retired = loadRetiredUsernames();
  const key = String(username).toLowerCase();
  if (key in retired) {
    delete retired[key];
    writeFileAtomicSync(RETIRED_USERNAMES_FILE, JSON.stringify(retired, null, 2));
  }
}

// True if another account already has this name (ignoring case).
function isUsernameInUse(users, username, exceptUser) {
  const key = String(username).toLowerCase();
  return users.some((u) => u !== exceptUser && String(u.username).toLowerCase() === key);
}

// True if the name was given up by a different account. The account that
// gave it up may take it back.
function isUsernameRetired(username, userId) {
  const retired = loadRetiredUsernames();
  const key = String(username).toLowerCase();
  return key in retired && !(userId && retired[key] === userId);
}

// Moves a member's narratives and feedback to their new username.
function carryOverAuthoredContent(oldUsername, newUsername) {
  try {
    const files = fs.readdirSync(NARRATIVE_DIR).filter((f) => f.endsWith(".json") && f !== "deletion-log.json");
    for (const f of files) {
      const filePath = path.join(NARRATIVE_DIR, f);
      const narratives = readNarrativeFile(filePath);
      let changed = false;
      narratives.forEach((n) => {
        if (n && n.user === oldUsername) {
          n.user = newUsername;
          changed = true;
        }
      });
      if (changed) writeFileAtomicSync(filePath, JSON.stringify(narratives, null, 2));
    }
  } catch (err) {
    console.error("Error carrying narratives over to a new username:", err);
  }
  try {
    // their submissions, so they can still correct or withdraw them
    const submissions = JSON.parse(fs.readFileSync(submissionsFile, "utf8"));
    let changed = false;
    if (Array.isArray(submissions)) submissions.forEach((item) => {
      if (item && item.submittedBy === oldUsername) {
        item.submittedBy = newUsername;
        changed = true;
      }
    });
    if (changed) writeFileAtomicSync(submissionsFile, JSON.stringify(submissions, null, 2));
  } catch (err) {
    console.error("Error carrying submissions over to a new username:", err);
  }
  try {
    const feedback = loadFeedback();
    let changed = false;
    feedback.forEach((item) => {
      if (item && item.submittedBy === oldUsername) {
        item.submittedBy = newUsername;
        changed = true;
      }
    });
    if (changed) saveFeedback(feedback);
  } catch (err) {
    console.error("Error carrying feedback over to a new username:", err);
  }
}

// ---- Session tokens ----------------------------------------------------------
// Every session token carries the account's tokenVersion ("tv") as it was
// when the token was issued. Changing or resetting the password raises the
// account's tokenVersion, and authenticateToken refuses a token whose
// version is behind - so a new password signs out every older session,
// including one held by whoever the password was changed to lock out.
// Each login is a session with its own random id ("sid"), carried by both its
// session token and its view-only token, so logging out can end exactly that
// session (see revokeSession) without signing the account out everywhere.
function newSessionId() {
  return crypto.randomBytes(16).toString("hex");
}
function issueSessionToken(user, sid) {
  return jwt.sign(
    { id: user.id, username: user.username, role: user.role, fullName: user.fullName, tv: user.tokenVersion || 0, sid },
    JWT_SECRET,
    { expiresIn: "8h" }
  );
}

// ---- View-only tokens --------------------------------------------------------
// Photos, map files and direct downloads are requested by the browser
// itself (<img src>, a download link), which can't send the Authorization
// header, so their URLs carry a token instead - and URLs end up in server
// and proxy logs. That token is therefore a separate, view-only one: it
// opens photos and map files and nothing else, so a URL copied out of a log
// can't be used to read the cave database, change anything, or act as the
// account. Tied to the account's tokenVersion like a session token, so a
// password change ends it too.
function issueAssetToken(user, sid) {
  return jwt.sign(
    { id: user.id, username: user.username, tv: user.tokenVersion || 0, scope: "asset", sid },
    JWT_SECRET,
    { expiresIn: "8h" }
  );
}

// The only places a token in the URL (or a view-only token, however it
// arrives) is accepted: GET requests for photos and map files.
const ASSET_PATH_PREFIXES = [
  "/cave-pictures/",
  "/cave-maps/",
  "/cave-maps-collection/",
  "/tiles/sqlite-hillshades/",
  "/download-narrative-image/",
  "/api/cave-maps-collection/download/",
  "/api/sqlite-hillshades/tiles/",
];

function isAssetRequest(req) {
  if (req.method !== "GET" && req.method !== "HEAD") return false;
  const p = (req.originalUrl || "").split("?")[0];
  return ASSET_PATH_PREFIXES.some((prefix) => p.startsWith(prefix));
}

// ---- Email confirmation at sign-up -------------------------------------------
// A new sign-up is emailed a link to confirm the address really is theirs.
// Until it's confirmed the account shows as "email not confirmed" to the
// webmaster and Treasurer, and (when real email is set up) they aren't
// asked to review it - so a sign-up under someone else's address, or a
// made-up one, never reaches them as a request to approve. Approving is
// still their decision: they can activate an unconfirmed account if the
// member can't get the email.
//
// Only accounts created with this in place carry a confirmation token;
// accounts from before it are left exactly as they were.
// Short on purpose: the person is at the sign-up form and should have the
// email within a minute or two. An expired link just means signing up again.
const EMAIL_VERIFY_MINUTES = 10;

function isEmailUnconfirmed(user) {
  return !!user && !user.isEmailVerified && !!user.emailVerifyTokenHash;
}

// Sets a fresh confirmation token on the account and returns the link to
// email. Stored hashed, like a password-reset token.
function startEmailVerification(user, req) {
  const rawToken = crypto.randomBytes(32).toString("hex");
  user.emailVerifyTokenHash = hashResetToken(rawToken);
  user.emailVerifyExpires = new Date(Date.now() + EMAIL_VERIFY_MINUTES * 60 * 1000).toISOString();
  // /portal, not /, so the link also works while the site is in
  // maintenance mode
  return `${siteOrigin(req)}/portal?verifyEmail=${rawToken}`;
}

// Confirmation emails go to addresses nobody has proven yet, so they're the
// one kind of email a stranger can point at someone else's inbox. Limit them:
// a few per address an hour, and a site-wide cap so a flood of sign-ups can't
// use up the Gmail account's daily allowance (or get it flagged for spam).
const VERIFY_MAIL_PER_ADDRESS_HOUR = parseInt(process.env.VERIFY_MAX_PER_ADDRESS_HOUR || "3", 10);
const VERIFY_MAIL_PER_HOUR = parseInt(process.env.VERIFY_MAX_PER_HOUR || "30", 10);
const verifyMailSent = []; // { at, to }
function verificationMailOverLimit(address) {
  const now = Date.now();
  while (verifyMailSent.length && verifyMailSent[0].at < now - 60 * 60 * 1000) verifyMailSent.shift();
  const to = String(address || "").trim().toLowerCase();
  if (verifyMailSent.filter((m) => m.to === to).length >= VERIFY_MAIL_PER_ADDRESS_HOUR) return "address";
  if (verifyMailSent.length >= VERIFY_MAIL_PER_HOUR) return "site";
  return null;
}
app.locals.resetVerificationMailLimit = () => { verifyMailSent.length = 0; }; // for the test suite
async function sendVerificationEmail(user, verifyUrl) {
  const over = verificationMailOverLimit(user.email);
  if (over) {
    console.error(`Confirmation email to ${user.email} not sent: ${over === "address" ? "too many to this address" : "site-wide hourly limit"} reached`);
    throw new Error("Too many confirmation emails have been sent. Please try again in an hour.");
  }
  verifyMailSent.push({ at: Date.now(), to: String(user.email || "").trim().toLowerCase() });
  if (!mailTransporter) {
    console.log(`[DEV] Email confirmation link for ${user.email}: ${verifyUrl}`);
    return;
  }
  await sendUserEmail(user, {
    subject: "Florida Cave and Karst Survey - Confirm your email address",
    text:
      // No name here: this goes to an address nobody has proven is theirs, so
      // nothing typed into the sign-up form is put in front of its owner
      "Hello,\n\n" +
      "Thanks for signing up for the Florida Cave and Karst Survey. Please confirm this is your email address " +
      `by opening this link within ${EMAIL_VERIFY_MINUTES} minutes:\n\n` +
      `${verifyUrl}\n\n` +
      "Your account is created when you open the link, then it goes to an administrator for approval. If the link has expired, just sign up again.\n\n" +
      "If you didn't sign up, you can ignore this email - nothing will happen.",
  });
}

// ---- Sign-ups waiting for their email to be confirmed ---------------------
// A sign-up is NOT an account until its email address is confirmed: it waits
// here (not in users.json), so it can't log in, doesn't appear in Account
// Management, and simply disappears if the link isn't opened in time. Only
// opening the emailed link creates the account (still awaiting approval).
const PENDING_SIGNUPS_FILE = path.join(DATA_DIR, "pending-signups.json");
const MAX_PENDING_SIGNUPS = 500;

function loadPendingSignups() {
  let list = [];
  try {
    if (fs.existsSync(PENDING_SIGNUPS_FILE)) {
      const data = JSON.parse(fs.readFileSync(PENDING_SIGNUPS_FILE, "utf8"));
      if (Array.isArray(data)) list = dataCrypto.decryptRecords(DATA_KEY, data);
    }
  } catch (err) {
    console.error("Error loading pending sign-ups:", err);
  }
  const now = Date.now();
  return list.filter((p) => p && p.emailVerifyExpires && new Date(p.emailVerifyExpires).getTime() > now);
}

function savePendingSignups(list) {
  writeFileAtomicSync(PENDING_SIGNUPS_FILE, JSON.stringify(dataCrypto.encryptRecords(DATA_KEY, list), null, 2));
}

// Gives a waiting sign-up a fresh link (replacing any earlier one) and
// returns it to email.
function startPendingSignupVerification(pending, req) {
  const rawToken = crypto.randomBytes(32).toString("hex");
  pending.emailVerifyTokenHash = hashResetToken(rawToken);
  pending.emailVerifyExpires = new Date(Date.now() + EMAIL_VERIFY_MINUTES * 60 * 1000).toISOString();
  return `${siteOrigin(req)}/portal?verifyEmail=${rawToken}`;
}

// The waiting sign-up with this username whose password matches, or null.
// Always does exactly one bcrypt comparison, so it takes as long as a
// login attempt whether or not such a sign-up exists.
async function findPendingSignupByLogin(pendingList, username, password) {
  const candidates = pendingList.filter((p) => p.username === username);
  if (!candidates.length) {
    await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
    return null;
  }
  for (const p of candidates) {
    if (await bcrypt.compare(password, p.passwordHash)) return p;
  }
  return null;
}

// An unconfirmed sign-up whose link has run out doesn't hold on to its
// username or email address: a new sign-up using either replaces it.
function isAbandonedSignup(user) {
  return (
    isEmailUnconfirmed(user) &&
    user.status === "pending" &&
    !user.lastLogin &&
    !!user.emailVerifyExpires &&
    new Date(user.emailVerifyExpires) < new Date()
  );
}

// Compared against when a login names an account that doesn't exist, so
// that case takes as long as a wrong password for a real one.
const DUMMY_PASSWORD_HASH = bcrypt.hashSync("no-such-account", process.env.NODE_ENV === "test" ? 4 : 12);

// API endpoint to get current cave database - the whole point of this route
// is that it is NOT static and DOES require a valid login, unlike the old
// setup where cave-database.js sat in the public web root and was sent to
// anyone who requested it, logged in or not. Admin/webmaster see every
// state; a member only sees caves in states they've been granted (see
// getAllowedStatesForUser) - looked up fresh per request (not cached in the
// JWT) so a webmaster revoking/granting a state takes effect immediately,
// not after the member's session happens to expire and they log in again.
// Per-account limits on taking the cave data. Each login needs one copy of the
// database; nobody needs hundreds an hour, or hundreds of exports a day.
const perAccount = (windowMs, max, message) => rateLimit({
  windowMs, max, standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => `user:${req.user.username}`,
  message: { error: message },
  skip: () => process.env.NODE_ENV === "test",
});
const databaseDownloadLimiter = perAccount(60 * 60 * 1000, 60, "Too many downloads of the cave database. Please try again in an hour.");
const exportLimiter = perAccount(24 * 60 * 60 * 1000, 50, "That's the most exports one account can make in a day. Please try again tomorrow.");

// Just each cave's id, name and county - for picking a cave from a list
// (the Map Georeferencer). No locations, so it isn't a database download.
app.get("/api/caves/names", authenticateToken, (req, res) => {
  const user = loadUsers().find((u) => u.username === req.user.username);
  const allowed = getAllowedStatesForUser(user);
  const fl = statesConfig.find((st) => st.code === "FL");
  const out = [];
  for (const cave of caveDatabase) {
    if (!cave || !isSafeRecordId(cave.id)) continue;
    const where = resolveCaveStateAndCounty(cave);
    if (allowed !== null && !allowed.includes(where.state)) continue;
    const county = fl && where.state === "FL" ? (fl.counties.find((c) => c.code === where.county) || {}).name : "";
    out.push({ id: cave.id, name: String(cave.name || "").slice(0, 200), county: county || "" });
  }
  out.sort((a, b) => a.id.localeCompare(b.id));
  res.set("Cache-Control", "no-store").json(out);
});

app.get("/api/cave-database", authenticateToken, databaseDownloadLimiter, (req, res) => {
  const users = loadUsers();
  const user = users.find((u) => u.username === req.user.username);
  const allowed = getAllowedStatesForUser(user);
  const caves = allowed === null ? caveDatabase : caveDatabase.filter((cave) => allowed.includes(resolveCaveStateAndCounty(cave).state));
  logDownload(req, { kind: "database", caves: caves.length });
  res.json(caves);
});

// ---- Download log and export watermarks ----------------------------------
// Every time cave data leaves the site, who took it is recorded: each copy of
// the cave database a browser downloads, each export (CSV, Excel, GPX, the
// .js database file, a Cave Profile), each map file and each backup. Exports
// are registered here first and get an Export ID, which the page writes into
// the file with the member's name and the date (on every row of a
// spreadsheet). If a file turns up somewhere it shouldn't, a webmaster looks
// its Export ID up in Website Management > Data Downloads to see whose it was.
// The page refuses to make an export the server hasn't registered.
const DOWNLOAD_LOG_FILE = path.join(DATA_DIR, "download-log.json");
const MAX_DOWNLOAD_LOG = 20000;
let downloadLog = [];
try {
  const raw = JSON.parse(fs.readFileSync(DOWNLOAD_LOG_FILE, "utf8"));
  if (Array.isArray(raw)) downloadLog = raw;
} catch { downloadLog = []; }
// When the log is full, the oldest routine entries (database copies, map files)
// go first; exports and backups - the ones a leak would be traced by - are only
// dropped once there are more than MAX_KEPT_EXPORTS of them. So nobody can
// push their own export out of the log by downloading over and over.
const MAX_KEPT_EXPORTS = 20000;
const isTraceEntry = (r) => r.kind === "backup" || String(r.kind).startsWith("export-");
function trimDownloadLog() {
  let routine = downloadLog.filter((r) => !isTraceEntry(r)).length;
  let traced = downloadLog.length - routine;
  if (routine <= MAX_DOWNLOAD_LOG && traced <= MAX_KEPT_EXPORTS) return;
  downloadLog = downloadLog.filter((r) => {
    if (isTraceEntry(r)) { if (traced > MAX_KEPT_EXPORTS) { traced--; return false; } return true; }
    if (routine > MAX_DOWNLOAD_LOG) { routine--; return false; }
    return true;
  });
}
// One account taking copies of the cave data (exports and backups) many
// times within an hour. (The cave database the map loads on every visit
// isn't counted: that's every page load.)
const BULK_DOWNLOADS_PER_HOUR = 5;
function isCaveDataDownload(r) {
  return r.kind === "backup" || (/^export-/.test(String(r.kind || "")) && !r.caveId); // (one cave's profile isn't counted)
}
function noteBulkDownloads(req, record) {
  if (!record.username || !isCaveDataDownload(record)) return;
  const since = Date.now() - 3600 * 1000;
  const n = downloadLog.filter((r) => r.username === record.username && isCaveDataDownload(r) && Date.parse(r.at) >= since).length;
  if (n !== BULK_DOWNLOADS_PER_HOUR && n !== BULK_DOWNLOADS_PER_HOUR * 3) return; // once at 5, again at 15
  recordSecurityEvent(req, [{ category: "bulkdownload", field: "account", sample: `"${record.username}" (${record.role}) downloaded cave data ${n} times in the last hour` }],
    "See Download Log for what was taken", { urgent: false, noSuspicion: true });
}

function logDownload(req, entry) {
  const record = {
    at: new Date().toISOString(),
    username: req.user ? req.user.username : "",
    role: req.user ? req.user.role : "",
    ip: String(req.ip || "").replace(/^::ffff:/, ""),
    userAgent: String(req.get("user-agent") || "").slice(0, 200),
    ...entry,
  };
  downloadLog.push(record);
  trimDownloadLog();
  noteBulkDownloads(req, record);
  try { writeFileAtomicSync(DOWNLOAD_LOG_FILE, JSON.stringify(downloadLog)); } catch (err) { console.error("Could not save the download log:", err.message); }
  return record;
}
// A map file sent in full (a whole-file request, or the first part of a ranged one)
function logFileDownloads(kind) {
  return (req, res, next) => {
    if (req.method === "GET") {
      res.on("finish", () => {
        const range = String(req.get("range") || "");
        // 302: sent on to the file server (counted once, like a full download)
        if (res.statusCode === 200 || ((res.statusCode === 206 || res.statusCode === 302) && (!range || /^bytes=0-/.test(range)))) {
          let file = req.path;
          try { file = decodeURIComponent(req.path); } catch { /* logged as it was sent */ }
          try { logDownload(req, { kind, file: path.basename(file).slice(0, 200) }); } catch (err) { console.error("Could not log a download:", err); }
        }
      });
    }
    next();
  };
}

const EXPORT_KINDS = { csv: "CSV export", excel: "Excel export", gpx: "GPX export", kml: "KML export (Google Earth)", databasejs: "Database file (.js)", profile: "Cave Profile" };
app.post("/api/exports", authenticateToken, exportLimiter, express.json(), (req, res) => {
  const { kind, caves, caveId } = req.body || {};
  if (!Object.prototype.hasOwnProperty.call(EXPORT_KINDS, kind)) return res.status(400).json({ error: "Unknown export type." });
  if (!Number.isInteger(caves) || caves < 0 || caves > 1000000) return res.status(400).json({ error: "caves must be a whole number." });
  if (caveId !== undefined && !isSafeRecordId(String(caveId))) return res.status(400).json({ error: "Invalid cave ID." });
  const user = loadUsers().find((u) => u.username === req.user.username) || {};
  const exportId = "EX-" + crypto.randomBytes(5).toString("hex").toUpperCase();
  const record = logDownload(req, { kind: `export-${kind}`, caves, ...(caveId ? { caveId: String(caveId) } : {}), exportId });
  const name = user.fullName || [user.firstName, user.lastName].filter(Boolean).join(" ") || req.user.username;
  res.json({ exportId, at: record.at, username: req.user.username, name });
});

// Webmaster view: newest first, optionally narrowed to one Export ID, one
// account, or one kind; plus how much each account took over the last 30 days.
app.get("/api/download-log", authenticateToken, requireRole("webmaster"), (req, res) => {
  const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
  const kind = typeof req.query.kind === "string" ? req.query.kind : "";
  let rows = downloadLog;
  if (q) {
    const lq = q.toLowerCase();
    rows = rows.filter((r) => (r.exportId && r.exportId.toLowerCase() === lq) || r.username.toLowerCase() === lq || r.ip === q);
  }
  if (kind) rows = rows.filter((r) => r.kind === kind || (kind === "export" && r.kind.startsWith("export-")));
  const since = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const byUser = {};
  for (const r of downloadLog) {
    if (new Date(r.at).getTime() < since) continue;
    const u = (byUser[r.username] = byUser[r.username] || { username: r.username, database: 0, exports: 0, mapFiles: 0, backups: 0, ips: new Set(), last: r.at });
    if (r.kind === "database") u.database++;
    else if (r.kind.startsWith("export-")) u.exports++;
    else if (r.kind === "map file") u.mapFiles++;
    else if (r.kind === "backup") u.backups++;
    if (r.ip) u.ips.add(r.ip);
    if (r.at > u.last) u.last = r.at;
  }
  const summary = Object.values(byUser).map((u) => ({ ...u, ips: u.ips.size })).sort((a, b) => b.exports - a.exports || b.database - a.database);
  res.json({ entries: rows.slice(-500).reverse(), total: rows.length, summary, kinds: EXPORT_KINDS });
});

// Public Florida cave count for the "X caves and counting" banner shown on
// every page, including the logged-out login screen - deliberately no
// authenticateToken here. Counts distinct caves: a cave's extra entrances,
// whether nested in its own `entrances` array or (for a number of older
// caves) a separate lettered-suffix sibling record, don't count again.
app.get("/api/cave-count", (req, res) => {
  const floridaCaves = caveDatabase.filter((cave) => resolveCaveStateAndCounty(cave).state === "FL");
  res.json({ count: countDistinctCaves(floridaCaves) });
});

const MIN_PASSWORD_LENGTH = 10;
const MAX_PASSWORD_LENGTH = 200;
const MAX_USERNAME_LENGTH = 64;

// Passwords of 10 characters or more that are on every password-guessing
// list anyway (compared in lower case), plus this site's own obvious ones
const COMMON_PASSWORDS = new Set([
  "1234567890", "12345678910", "123456789a", "1234567890a", "1234567891", "0123456789", "0987654321", "9876543210",
  "1111111111", "0000000000", "1122334455", "1234512345", "123123123123", "qwertyuiop", "qwerty12345", "qwerty123456",
  "1q2w3e4r5t", "1q2w3e4r5t6y", "1qaz2wsx3edc", "qazwsxedcrfv", "zxcvbnm123", "asdfghjkl1", "asdfghjkl123", "abcdefghij",
  "abc1234567", "password123", "password1234", "password12345", "passwordpassword", "p@ssw0rd123", "passw0rd123",
  "letmein123", "welcome123", "welcome1234", "administrator", "adminadmin", "admin12345", "changeme123", "iloveyou123",
  "football123", "baseball123", "sunshine123", "princess123", "floridacave", "floridacaves", "cavesurvey", "cavesurvey1",
]);
// Why a new password can't be used, or null if it's fine. `about` is the
// account it's for, so the password can't simply be its username or email.
function passwordProblem(password, about = {}) {
  if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters long`;
  }
  if (password.length > MAX_PASSWORD_LENGTH) return `Password must be at most ${MAX_PASSWORD_LENGTH} characters long`;
  const lower = password.toLowerCase();
  if (isPublishedPassword(password) || COMMON_PASSWORDS.has(lower) || /^(.{1,3})\1+$/.test(lower)) {
    return "That password is too easy to guess. Please choose a different one.";
  }
  const own = [about.username, String(about.email || "").split("@")[0]]
    .filter((v) => typeof v === "string" && v.length >= 4)
    .map((v) => v.toLowerCase());
  if (own.some((v) => lower === v || lower.replace(/[^a-z]/g, "") === v.replace(/[^a-z]/g, ""))) {
    return "Your password can't be your username or email address. Please choose a different one.";
  }
  return null;
}

// Usernames: 3-32 letters, numbers, periods, underscores and hyphens. Names
// that mean something to JavaScript itself are refused (they're used as keys
// in the site's records), and nobody can sign up as, or rename themselves to,
// a name that reads as the site's own staff.
const USERNAME_MESSAGE = "Username must be 3-32 characters: letters, numbers, periods, underscores, and hyphens only.";
const UNUSABLE_USERNAMES = new Set(["__proto__", "constructor", "prototype", "hasownproperty", "tostring", "valueof", "__definegetter__", "__definesetter__", "__lookupgetter__", "__lookupsetter__", "isprototypeof", "propertyisenumerable", "tolocalestring"]);
const STAFF_LIKE_USERNAMES = new Set(["admin", "administrator", "webmaster", "moderator", "treasurer", "staff", "support", "security", "system", "root", "unknown", "anonymous", "fcks", "fcs"]);
function isValidUsername(username) {
  return typeof username === "string" && /^[A-Za-z0-9._-]{3,32}$/.test(username) && !UNUSABLE_USERNAMES.has(username.toLowerCase());
}
const isStaffLikeUsername = (username) => STAFF_LIKE_USERNAMES.has(String(username).toLowerCase());

// Transitional backward-compat default: every cave-creating route requires
// a `state`, but the client doesn't send one yet (multi-state frontend work
// lands in a later phase) - defaulting missing state to Florida keeps the
// existing, single-state UI working unmodified until it does. Once every
// client always sends `state` explicitly this default (and the two call
// sites that use it) can be removed.
const DEFAULT_STATE_CODE = "FL";

// Serve the main page - the static "under construction" page while
// maintenance mode is on, the real app otherwise. This app has no
// cookie-based session, so the server can't tell a plain "GET /" from the
// webmaster's own browser apart from anyone else's - see "/portal" below
// for how a webmaster actually gets back in to turn maintenance mode off.
//
// The real app's markup is named portal.html, not index.html, on purpose:
// on hosts where Apache's DocumentRoot is (or gets pointed at) this exact
// httpdocs/ folder, Apache's DirectoryIndex auto-serves a literal
// "index.html" directly for any bare "/" request - bypassing Passenger/
// Express entirely, which means the maintenance-mode check below would
// never even run. Giving the file a name DirectoryIndex won't auto-match
// forces every "/" request through this handler instead.
// The page is sent without its comments: they explain how the site works,
// which is for whoever reads the code here, not for whoever reads the page's
// source. The only comment left is the decoys' bait (lib/decoys.js).
// (in views/, not httpdocs/: Plesk's web server hands out httpdocs/ files itself,
// comments and all, without asking this code)
const PORTAL_PAGE = path.join(__dirname, "views", "portal.html");
let portalPageCache = { mtime: 0, html: "" };
function sendPortalPage(res) {
  let html;
  try {
    const mtime = fs.statSync(PORTAL_PAGE).mtimeMs;
    if (mtime !== portalPageCache.mtime) {
      const stripped = fs.readFileSync(PORTAL_PAGE, "utf8").replace(/<!--[\s\S]*?-->/g, "").replace(/\n[ \t]*\n(?:[ \t]*\n)+/g, "\n\n");
      portalPageCache = { mtime, html: stripped.replace("</body>", `${decoys.PAGE_BAIT}\n</body>`) };
    }
    html = portalPageCache.html;
  } catch (e) {
    console.error("Couldn't read the page:", e.message);
    return res.status(500).type("text/plain").send("The site couldn't load. Try again shortly.");
  }
  res.set({ "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" }).send(html);
}
app.get("/", (req, res) => {
  if (isMaintenanceActive()) {
    return res.sendFile(path.join(__dirname, "httpdocs", "maintenance.html"));
  }
  sendPortalPage(res);
});

// Always serves the real app, maintenance mode or not - the "staff door"
// a webmaster (or admin) navigates to directly in order to log in and flip
// maintenance mode back off while "/" is showing the maintenance page to
// everyone else. Not secret (login is still fully password/rate-limit
// protected either way), just not the address regular visitors are given.
app.get(["/portal", "/portal.html"], (req, res) => sendPortalPage(res));

// The Map Georeferencer: members only. The page itself (views/, outside the
// public web folder, so neither this server nor the web server in front of
// it hands it out as a plain file) is only sent to a signed-in member, by
// GET /api/pages/georeferencer. /map-georeferencer is a small loader: the
// login lives in the tab's sessionStorage, which a plain page request can't
// carry, so the loader fetches the page with it and shows it - or sends
// anyone not signed in to the login page, which brings them back here.
const GEOREF_LOADER = `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Florida Cave and Karst Survey - Map Georeferencer</title>
<style>body{font-family:system-ui,sans-serif;color:#475569;display:flex;align-items:center;justify-content:center;min-height:90vh;margin:0}</style>
</head><body><p id="m">Loading the Map Georeferencer…</p>
<script>
(async function () {
  var toLogin = function () { location.replace('/portal?next=georeferencer'); };
  var token = null;
  try { token = sessionStorage.getItem('sessionToken'); } catch (e) { token = null; }
  if (!token) return toLogin();
  try {
    var res = await fetch('/api/pages/georeferencer', { headers: { Authorization: 'Bearer ' + token }, cache: 'no-store' });
    if (res.status === 401 || res.status === 403) {
      var why = await res.json().catch(function () { return {}; });
      if (why && why.hidden) { document.getElementById('m').textContent = why.error; return; }
      return toLogin();
    }
    if (!res.ok) throw new Error('the server said ' + res.status);
    var html = await res.text();
    document.open(); document.write(html); document.close();
  } catch (e) {
    document.getElementById('m').textContent = 'Couldn\u2019t load the Map Georeferencer (' + e.message + '). Check your connection and try again.';
  }
})();
</script></body></html>`;
// The georeferencer's code stays inside its page, so it's only sent to
// members, not put in a public file. The site's security policy refuses
// scripts written inside pages, so the loader's own policy names these
// scripts by their SHA-256 fingerprint: exactly these run, nothing else
// written into the page. Worked out from the file as it is now (kept until
// the file changes), so an update never leaves the tool blocked.
const GEOREF_PAGE = path.join(__dirname, "views", "map-georeferencer.html");
function inlineScriptHashes(html) {
  const out = [];
  for (const m of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
    out.push(`'sha256-${crypto.createHash("sha256").update(m[1], "utf8").digest("base64")}'`);
  }
  return out;
}
let georefHashCache = { mtimeMs: -1, hashes: [] };
function georefScriptPolicy(policy) {
  try {
    const st = fs.statSync(GEOREF_PAGE);
    if (st.mtimeMs !== georefHashCache.mtimeMs) {
      georefHashCache = { mtimeMs: st.mtimeMs, hashes: inlineScriptHashes(fs.readFileSync(GEOREF_PAGE, "utf8")) };
    }
  } catch (e) {
    console.error("Couldn't read the Map Georeferencer page:", e.message);
  }
  const hashes = [...inlineScriptHashes(GEOREF_LOADER), ...georefHashCache.hashes].join(" ");
  return String(policy || "").replace(/script-src 'self'/, `script-src 'self' ${hashes}`);
}
app.get(["/map-georeferencer", "/map-georeferencer.html"], (req, res) => {
  // the old address: on to the new one, keeping ?map=
  if (req.path.endsWith(".html")) return res.redirect(301, "/map-georeferencer" + (req.originalUrl.includes("?") ? req.originalUrl.slice(req.originalUrl.indexOf("?")) : ""));
  const policy = res.getHeader("Content-Security-Policy");
  if (policy) res.setHeader("Content-Security-Policy", georefScriptPolicy(policy));
  res.set({ "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" }).send(GEOREF_LOADER);
});
app.get("/api/pages/georeferencer", authenticateToken, (req, res) => {
  if ((siteConfig.hiddenMapTools || []).includes("georeferencer") && req.user.role !== "webmaster") {
    return res.status(403).json({ hidden: true, error: "The Map Georeferencer isn't available right now: the webmasters have turned it off for the moment. Please check back later." });
  }
  res.set("Cache-Control", "no-store");
  res.sendFile(GEOREF_PAGE);
});

// Lets a standalone page (the Map Georeferencer) check that the session
// token it holds is still valid, without loading any real data.
app.get("/api/session", authenticateToken, (req, res) => {
  res.json({ username: req.user.username, role: req.user.role });
});

// The Cave Jump game on its own page - always available, maintenance mode
// or not (it's a static page that needs no login and no API).
app.get("/cave-jump", (req, res) => {
  res.sendFile(path.join(__dirname, "httpdocs", "cave-jump.html"));
});

// Overridable so cave pictures can live outside httpdocs (e.g. a private/
// directory not directly web-exposed) and so the test suite can point this
// at a throwaway directory. Declared here, ahead of the /upload-narrative-image
// and /cave-pictures routes further down that both need it, rather than
// where it used to sit much later in the file - that gap meant this route
// was built before this constant existed and was hardcoded to
// httpdocs/cave-pictures directly instead, which only coincidentally
// matched when CAVE_PICTURES_DIR was left at its default. The moment it's
// set to anything else - e.g. this site's own production config, which
// points it at a private/ directory outside httpdocs - uploaded images
// were being written to CAVE_PICTURES_DIR but served from the old
// hardcoded path, i.e. silently 404ing for every visitor.
const CAVE_PICTURES_DIR = process.env.CAVE_PICTURES_DIR
  ? path.resolve(process.env.CAVE_PICTURES_DIR)
  : path.join(__dirname, "httpdocs", "cave-pictures");
if (!fs.existsSync(CAVE_PICTURES_DIR)) {
  fs.mkdirSync(CAVE_PICTURES_DIR, { recursive: true });
}

// Narrative photos are member content - require login to view them, same as
// the narratives themselves. This MUST be registered before the general
// httpdocs static mount below: httpdocs/cave-pictures is a subdirectory of
// httpdocs, and Express matches middleware in registration order, not by
// specificity - if the unauthenticated catch-all mount ran first, it would
// happily serve files out of cave-pictures/ itself before this auth check
// ever ran, silently defeating it.
app.use(
  "/cave-pictures",
  authenticateToken,
  requireLargeFilesEnabled,
  bulkGuard("photos", (req) => req.path),
  photoReviewGate,
  FILE_SERVER_URL ? sendToFileServer("pictures") : express.static(CAVE_PICTURES_DIR)
);

// Serve static files - the public site shell (login page, styles, logo).
// Nothing sensitive lives directly under httpdocs/ any more; the cave
// database and user list live in the private data/ directory instead (see
// above), and cave-pictures/ is intercepted by the authenticated mount above
// before requests ever reach here.
// Files whose address carries their version - "?v=12" on the site's own
// scripts and styles, or a vendor library's version-numbered folder - never
// change at that address, so browsers may keep them for a year instead of
// asking the server about each of the ~50 files on every visit. Changing
// such a file means bumping its ?v= (as is already done). Everything else
// (pages, images, unversioned files) is still checked each time.
const VERSIONED_VENDOR_PATH = /^\/js\/vendor\/[a-z0-9-]+-\d+(\.\d+)+\//i;
app.use(express.static(path.join(__dirname, "httpdocs"), {
  setHeaders(res, filePath) {
    const req = res.req;
    if (!req || /\.html?$/i.test(filePath)) return;
    if (VERSIONED_VENDOR_PATH.test(req.path) || /^\d[\w.-]*$/.test(String((req.query && req.query.v) || ""))) {
      res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    }
  },
}));

// Add better-sqlite3 import (optional - only if you want SQLite support)
let Database;
try {
  Database = require("better-sqlite3");
  console.log("✅ better-sqlite3 available for SQLite hillshades");
} catch (err) {
  console.log("⚠️ better-sqlite3 not installed - SQLite hillshades disabled");
  Database = null;
}

// Middleware
// JSON bodies: 100 KB everywhere, which is plenty for every form on the site.
// The routes that genuinely send more (saving the whole cave database; a
// narrative with pasted pictures; a webmaster importing an old narrative file
// or cave index) parse their own, larger bodies - and only after the login and
// role checks, so nobody can make the server read and parse megabytes of JSON
// without being signed in.
const LARGE_JSON_PATHS = new Set(["/api/save-cave-database", "/save-narrative", "/api/narratives/import", "/api/caves/import-missing", "/api/narratives/photo-import/preview", "/api/narratives/photo-import/attach"]);
const smallJson = express.json({ limit: "100kb" });
const largeJson = express.json({ limit: "10mb" });
app.use((req, res, next) => (LARGE_JSON_PATHS.has(req.path) ? next() : smallJson(req, res, next)));
app.use(
  "/tiles/sqlite-hillshades",
  authenticateToken,
  express.static(path.join(__dirname, "cave-maps/sqlite-hillshades"))
);

// Load cave database for submission enhancement. Stored as plain JSON - no
// eval, no hand-rolled string escaping. The previous implementation stored
// this as a JS source file (`const caveDatabase = [...]`) and loaded it with
// `new Function(...)`, while writing values into it with naive string
// interpolation that never escaped quotes in cave names/notes. That combo
// meant a value containing a `"` could break out of its string literal and
// inject arbitrary JavaScript that would then be *executed* the next time the
// server read the file back in - a stored remote-code-execution bug. JSON has
// no such ambiguity, so we use it instead.
let caveDatabase = [];

function loadCaveDatabaseFromDisk() {
  try {
    if (!fs.existsSync(CAVE_DB_FILE)) return [];
    const raw = fs.readFileSync(CAVE_DB_FILE, "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    console.error("❌ Failed to load cave database:", error);
    return [];
  }
}

function reloadCaveDatabase() {
  caveDatabase = loadCaveDatabaseFromDisk();
  console.log(`✅ Loaded ${caveDatabase.length} caves from database`);
  return caveDatabase;
}

reloadCaveDatabase();

// State/county reference data - see scripts/generate-states-config.js and
// STATES_CONFIG_FILE above. Loaded once at startup: this is static
// geographic reference data checked into git, not something that changes
// while the server is running, unlike the cave database. Every dropdown,
// filter, and cave-ID prefix in the app is ultimately driven from this.
let statesConfig = [];

function loadStatesConfig() {
  let raw;
  try {
    raw = fs.readFileSync(STATES_CONFIG_FILE, "utf8");
  } catch (err) {
    console.error(
      `FATAL: Could not read ${STATES_CONFIG_FILE}. This file is tracked in git and ` +
        "should always be present - run `node scripts/generate-states-config.js` to " +
        `(re)generate it. Underlying error: ${err.message}`
    );
    process.exit(1);
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    console.error(`FATAL: ${STATES_CONFIG_FILE} is not valid JSON: ${err.message}`);
    process.exit(1);
  }

  if (!Array.isArray(parsed.states) || parsed.states.length === 0) {
    console.error(`FATAL: ${STATES_CONFIG_FILE} has no states array.`);
    process.exit(1);
  }

  statesConfig = parsed.states;
  console.log(`✅ Loaded ${statesConfig.length} states from reference config`);
  return statesConfig;
}

loadStatesConfig();

// Public reference data (real, published county/state names - no cave data,
// nothing sensitive). Deliberately NOT behind authenticateToken: the
// create-account form needs this to populate its state picker, and that
// happens before anyone has a login token at all. This is no more exposed
// than before this feature existed, when Florida's county list sat in
// plain, unauthenticated static HTML.
// Bounding boxes of Florida's 67 counties (US Census shapes, see the file),
// for "Pick location on the Interactive Map" on the Edit Cave Data tab.
// Public reference data, like /api/states.
const COUNTY_BOUNDS_FILE = path.join(__dirname, "config", "florida-county-bounds.json");
app.get("/api/county-bounds", (req, res) => {
  res.set("Cache-Control", "public, max-age=86400");
  res.sendFile(COUNTY_BOUNDS_FILE);
});

// Florida's Subsidence Incident Reports (FDEP / Florida Geological Survey)
// for the map's "Reported sinkholes" layer. Fetched from the state's public
// service at most once a day and kept in DATA_DIR, so the map still works
// from the last copy when the service is down. Only non-personal fields are
// kept: see lib/subsidence-reports.js.
const SUBSIDENCE_CACHE_FILE = path.join(DATA_DIR, "subsidence-reports.json");
const SUBSIDENCE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
let subsidenceCache = null;   // { fetchedAt, reports }
let subsidenceRefresh = null; // in-flight download, shared by callers
function loadSubsidenceCache() {
  if (subsidenceCache) return subsidenceCache;
  try {
    const c = JSON.parse(fs.readFileSync(SUBSIDENCE_CACHE_FILE, "utf8"));
    if (c && Array.isArray(c.reports)) subsidenceCache = c;
  } catch { /* none yet */ }
  return subsidenceCache;
}
function refreshSubsidenceReports() {
  if (!subsidenceRefresh) {
    subsidenceRefresh = subsidenceReports.fetchAllReports()
      .then((reports) => {
        if (!reports.length) throw new Error("no reports returned");
        subsidenceCache = { fetchedAt: Date.now(), reports };
        try { writeFileAtomicSync(SUBSIDENCE_CACHE_FILE, JSON.stringify(subsidenceCache)); } catch (e) { console.error("Subsidence cache write failed:", e.message); }
        return subsidenceCache;
      })
      .finally(() => { subsidenceRefresh = null; });
  }
  return subsidenceRefresh;
}
app.get("/api/subsidence-reports", authenticateToken, async (req, res) => {
  if (req.user.role !== "webmaster" && (siteConfig.hiddenMapTools || []).includes("reported-sinkholes")) {
    return res.status(403).json({ error: "The Reported sinkholes layer is turned off on this site." });
  }
  let c = loadSubsidenceCache();
  // (a copy saved before field notes were kept counts as old)
  const stale = !c || Date.now() - c.fetchedAt > SUBSIDENCE_MAX_AGE_MS || !c.reports.some((r) => Array.isArray(r.notes));
  if (stale) {
    if (c) {
      // Answer now from the old copy; refresh in the background.
      refreshSubsidenceReports().catch((e) => console.error("Subsidence refresh failed:", e.message));
    } else {
      try { c = await refreshSubsidenceReports(); } catch (e) {
        console.error("Subsidence download failed:", e.message);
        return res.status(502).json({ error: "The state's sinkhole report service isn't answering right now. Try again later." });
      }
    }
  }
  res.set("Cache-Control", "private, max-age=3600");
  // the field notes are long, so they're fetched one report at a time (below)
  const reports = c.reports.map(({ notes, ...r }) => (notes && notes.length ? { ...r, hasNotes: true } : r));
  res.json({ fetchedAt: new Date(c.fetchedAt).toISOString(), source: "Florida Department of Environmental Protection, Florida Geological Survey: Subsidence Incident Reports", reports });
});

// One report's field notes (a few report numbers are used twice, so each
// match comes with its location)
app.get("/api/subsidence-reports/notes", authenticateToken, (req, res) => {
  if (req.user.role !== "webmaster" && (siteConfig.hiddenMapTools || []).includes("reported-sinkholes")) {
    return res.status(403).json({ error: "The Reported sinkholes layer is turned off on this site." });
  }
  const ref = typeof req.query.ref === "string" ? req.query.ref.trim() : "";
  if (!ref || ref.length > 20) return res.status(400).json({ error: "Which report?" });
  const c = loadSubsidenceCache();
  if (!c) return res.status(404).json({ error: "Not found." });
  const matches = c.reports.filter((r) => r.ref === ref).map((r) => ({ lat: r.lat, lng: r.lng, notes: r.notes || [] }));
  if (!matches.length) return res.status(404).json({ error: "Not found." });
  res.set("Cache-Control", "private, max-age=3600");
  res.json({ ref, reports: matches });
});

// The website's own copies of the map's FDEP layers (geology, springsheds,
// the aquifer's water level), drawn only when neither of FDEP's map servers
// answers (js/data-layers.js). Kept in DATA_DIR and refreshed weekly, from
// FDEP when it answers and from a backup source when it doesn't: see
// lib/map-layer-copies.js.
const MAP_LAYER_COPY_DIR = path.join(DATA_DIR, "map-layer-copies");
const MAP_LAYER_COPY_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
// a copy from a backup source is tried again from FDEP sooner
const MAP_LAYER_BACKUP_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const mapLayerCopyCache = {};   // key -> { copy, body (gzip-ready JSON text) }
const mapLayerCopyRefresh = {}; // key -> in-flight download
const mapLayerCopyFile = (key) => path.join(MAP_LAYER_COPY_DIR, `${key}.json`);
function loadMapLayerCopy(key) {
  if (mapLayerCopyCache[key]) return mapLayerCopyCache[key].copy;
  try {
    const body = fs.readFileSync(mapLayerCopyFile(key), "utf8");
    const copy = JSON.parse(body);
    if (copy && copy.geojson && Array.isArray(copy.geojson.features)) { mapLayerCopyCache[key] = { copy, body }; return copy; }
  } catch { /* none yet */ }
  return null;
}
function mapLayerCopyStale(copy) {
  if (!copy) return true;
  // a backup, or a copy of only part of Florida, is replaced after a day.
  // (Copies saved before copies were marked fromBackup are known by partial.)
  return Date.now() - copy.fetchedAt > (copy.fromBackup || copy.partial ? MAP_LAYER_BACKUP_MAX_AGE_MS : MAP_LAYER_COPY_MAX_AGE_MS);
}
function refreshMapLayerCopy(key, fetchImpl) {
  if (!mapLayerCopyRefresh[key]) {
    const prev = loadMapLayerCopy(key);
    mapLayerCopyRefresh[key] = mapLayerCopies.fetchCopy(key, { fetchImpl, havePrevious: !!(prev && !prev.partial) })
      .then((copy) => {
        const body = JSON.stringify(copy);
        fs.mkdirSync(MAP_LAYER_COPY_DIR, { recursive: true });
        writeFileAtomicSync(mapLayerCopyFile(key), body);
        mapLayerCopyCache[key] = { copy, body };
        return copy;
      })
      .finally(() => { delete mapLayerCopyRefresh[key]; });
  }
  return mapLayerCopyRefresh[key];
}
// Keep the copies fresh whether or not anyone needs them, so there's one
// ready from FDEP before FDEP's next outage
function refreshStaleMapLayerCopies() {
  for (const key of Object.keys(mapLayerCopies.LAYERS)) {
    if (mapLayerCopyStale(loadMapLayerCopy(key))) refreshMapLayerCopy(key).catch((e) => console.error(`Map layer copy (${key}) refresh failed:`, e.message));
  }
}
if (process.env.NODE_ENV !== "test") {
  setTimeout(refreshStaleMapLayerCopies, 60 * 1000).unref();
  setInterval(refreshStaleMapLayerCopies, 6 * 60 * 60 * 1000).unref();
}
app.get("/api/map-layer-copy/:key", authenticateToken, async (req, res) => {
  const key = req.params.key;
  if (!Object.prototype.hasOwnProperty.call(mapLayerCopies.LAYERS, key)) return res.status(404).json({ error: "No such layer." });
  let copy = loadMapLayerCopy(key);
  if (mapLayerCopyStale(copy)) {
    // a stale partial copy (only part of Florida) waits for the new one,
    // rather than being handed out once more while it downloads
    if (copy && copy.partial) {
      try { copy = await refreshMapLayerCopy(key); } catch (e) {
        console.error(`Map layer copy (${key}) refresh failed:`, e.message);
        // shown under the layer, so a failed update can be seen
        res.set("X-Map-Copy-Update-Failed", String(e.message).replace(/[^\x20-\x7e]/g, "").slice(0, 300));
      }
    } else if (copy) refreshMapLayerCopy(key).catch((e) => console.error(`Map layer copy (${key}) refresh failed:`, e.message));
    else {
      try { copy = await refreshMapLayerCopy(key); } catch (e) {
        console.error(`Map layer copy (${key}) download failed:`, e.message);
        return res.status(502).json({ error: "Neither the state's map server nor the backup is answering right now. Try again later." });
      }
    }
  }
  // no-cache: the browser asks each time (a quick "not changed" answer,
  // by ETag, when it already has this copy), so a new copy shows at once
  res.set("Cache-Control", "private, no-cache");
  res.type("application/json").send(mapLayerCopyCache[key].body);
});
// (tests: fill a copy from a fake service)
app.locals.refreshMapLayerCopy = refreshMapLayerCopy;
app.locals.mapLayerCopyStale = mapLayerCopyStale;

// Website Management -> Fill In Geology From the Map: the rock unit each
// cave sits on in the geology layer's copy, and the code it stands for
// (lib/cave-geology.js). Checking changes nothing; the webmaster then
// applies the codes they pick.
app.post("/api/caves/geology-check", authenticateToken, requireRole("webmaster"), async (req, res) => {
  let copy = loadMapLayerCopy("geology");
  if (!copy || copy.partial) {
    try { copy = await refreshMapLayerCopy("geology"); } catch (e) {
      console.error("Geology copy download failed:", e.message);
      if (!copy) return res.status(502).json({ error: "The geology map couldn't be downloaded from the state or its backup. Try again later." });
    }
  }
  const rows = caveGeology.checkCaves(loadCaveDatabaseFromDisk(), copy, caveCoords);
  res.json({
    source: copy.source,
    savedAt: new Date(copy.fetchedAt).toISOString(),
    nearEdgeMetres: caveGeology.NEAR_EDGE_M,
    codes: caveGeology.CODES,
    rows,
  });
});

app.post("/api/caves/geology-apply", authenticateToken, requireRole("webmaster"), requireNotReadOnly, express.json({ limit: "1mb" }), (req, res) => {
  const list = Array.isArray(req.body && req.body.changes) ? req.body.changes.slice(0, 20000) : null;
  if (!list || !list.length) return res.status(400).json({ error: "No caves chosen." });
  const want = new Map();
  for (const c of list) {
    if (!isPlainObject(c) || typeof c.id !== "string" || typeof c.geology !== "string") continue;
    const code = c.geology.trim().toUpperCase();
    if (!Object.prototype.hasOwnProperty.call(caveGeology.CODES, code)) return res.status(400).json({ error: `"${code.slice(0, 10)}" isn't a geology code.` });
    want.set(c.id, code);
  }
  if (!want.size) return res.status(400).json({ error: "No caves chosen." });
  const caves = loadCaveDatabaseFromDisk();
  const now = new Date().toISOString();
  let changed = 0;
  for (const cave of caves) {
    if (!cave || !want.has(String(cave.id))) continue;
    const code = want.get(String(cave.id));
    if (cave.geology === code) continue;
    cave.geology = code;
    cave.lastUpdated = now;
    cave.updatedBy = req.user.username;
    changed++;
  }
  if (!changed) return res.json({ changed: 0 });
  try {
    makeSnapshot("before-geology-fill", req.user.username);
  } catch (err) {
    console.error("Backup before the geology fill failed:", err);
    return res.status(500).json({ error: "The backup that has to come first couldn't be made, so nothing was changed." });
  }
  console.log(`Geology fill by ${req.user.username}: ${changed} cave(s) changed`);
  persistCaveDatabase(caves, { what: `Set the geology of ${changed} cave${changed === 1 ? "" : "s"} from the geology map`, by: req.user.username })
    .then((undoTo) => res.json({ changed, undoTo }))
    .catch((err) => {
      console.error("Failed to write cave database:", err);
      res.status(500).json({ error: "Failed to save cave database." });
    });
});

// Website Management -> Fill In Owner From Conservation Lands: the
// conservation land (FNAI) each cave is on, matched on this server from
// the website's copy of the layer, so no cave's location leaves the site
// (lib/cave-land.js). Checking changes nothing.
async function landsCopy() {
  let copy = loadMapLayerCopy("lands");
  if (!copy) copy = await refreshMapLayerCopy("lands");
  return copy;
}
app.post("/api/caves/owner-check", authenticateToken, requireRole("webmaster"), async (req, res) => {
  let copy;
  try { copy = await landsCopy(); } catch (e) {
    console.error("Conservation lands copy download failed:", e.message);
    return res.status(502).json({ error: "The conservation lands map couldn't be downloaded from FWC. Try again later." });
  }
  res.json({
    source: copy.source,
    savedAt: new Date(copy.fetchedAt).toISOString(),
    nearEdgeMetres: caveLand.NEAR_EDGE_M,
    rows: caveLand.checkCaves(loadCaveDatabaseFromDisk(), copy, caveCoords),
  });
});

// Only cave IDs come from the page: the owner text is worked out again here
app.post("/api/caves/owner-apply", authenticateToken, requireRole("webmaster"), requireNotReadOnly, express.json({ limit: "1mb" }), async (req, res) => {
  const ids = new Set(Array.isArray(req.body && req.body.ids) ? req.body.ids.filter((x) => typeof x === "string").slice(0, 20000) : []);
  if (!ids.size) return res.status(400).json({ error: "No caves chosen." });
  let copy;
  try { copy = await landsCopy(); } catch {
    return res.status(502).json({ error: "The conservation lands map couldn't be downloaded from FWC. Try again later." });
  }
  const caves = loadCaveDatabaseFromDisk();
  const suggestions = new Map(caveLand.checkCaves(caves.filter((c) => c && ids.has(String(c.id))), copy, caveCoords)
    .filter((r) => r.suggested && (r.status === "fill" || r.status === "differs")).map((r) => [r.id, r]));
  const now = new Date().toISOString();
  let changed = 0;
  for (const cave of caves) {
    const row = cave && suggestions.get(String(cave.id));
    if (!row) continue;
    let did = false;
    if (!row.ownerSame && cave.ownerInfo !== row.suggested) { cave.ownerInfo = row.suggested; did = true; }
    // on government conservation land: "G - Government owned" (lib/cave-land.js)
    if (row.statusTo && cave.entryStatus !== row.statusTo) { cave.entryStatus = row.statusTo; did = true; }
    // the managing agency's website, where the cave has none
    const site = row.websiteTo ? cleanCaveWebsite(row.websiteTo) : null;
    if (site && !cave.website) { cave.website = site; did = true; }
    if (!did) continue;
    cave.lastUpdated = now;
    cave.updatedBy = req.user.username;
    changed++;
  }
  if (!changed) return res.json({ changed: 0 });
  try {
    makeSnapshot("before-owner-fill", req.user.username);
  } catch (err) {
    console.error("Backup before the owner fill failed:", err);
    return res.status(500).json({ error: "The backup that has to come first couldn't be made, so nothing was changed." });
  }
  console.log(`Owner fill by ${req.user.username}: ${changed} cave(s) changed`);
  persistCaveDatabase(caves, { what: `Set the owner, entry status and website of ${changed} cave${changed === 1 ? "" : "s"} from the conservation lands map`, by: req.user.username })
    .then((undoTo) => res.json({ changed, undoTo }))
    .catch((err) => {
      console.error("Failed to write cave database:", err);
      res.status(500).json({ error: "Failed to save cave database." });
    });
});

// Website Management -> Find Commercial Caves: caves at a business mapped
// in OpenStreetMap (dive resorts, spring campgrounds, attractions), matched
// on this server from the website's copy of those places
// (lib/cave-commercial.js). Checking changes nothing.
async function commercialCheck(caves) {
  let places = loadMapLayerCopy("commercial");
  if (!places) places = await refreshMapLayerCopy("commercial");
  let lands = null;
  try { lands = await landsCopy(); } catch { /* checked without it */ }
  return { places, lands, ...caveCommercial.checkCaves(caves, places, lands, caveCoords) };
}
app.post("/api/caves/commercial-check", authenticateToken, requireRole("webmaster"), async (req, res) => {
  let r;
  try { r = await commercialCheck(loadCaveDatabaseFromDisk()); } catch (e) {
    console.error("Commercial places download failed:", e.message);
    return res.status(502).json({ error: "OpenStreetMap's map service (Overpass) isn't answering right now. Try again later." });
  }
  res.json({
    source: r.places.source,
    savedAt: new Date(r.places.fetchedAt).toISOString(),
    places: r.places.geojson.features.length,
    checkedLands: !!r.lands,
    nearPointMetres: caveCommercial.NEAR_POINT_M,
    rows: r.rows,
    notNear: r.notNear,
    noLocation: r.noLocation,
  });
});

// Only cave IDs come from the page: the status and website are worked out
// again here
app.post("/api/caves/commercial-apply", authenticateToken, requireRole("webmaster"), requireNotReadOnly, express.json({ limit: "1mb" }), async (req, res) => {
  const ids = new Set(Array.isArray(req.body && req.body.ids) ? req.body.ids.filter((x) => typeof x === "string").slice(0, 20000) : []);
  if (!ids.size) return res.status(400).json({ error: "No caves chosen." });
  const caves = loadCaveDatabaseFromDisk();
  let r;
  try { r = await commercialCheck(caves.filter((c) => c && ids.has(String(c.id)))); } catch {
    return res.status(502).json({ error: "OpenStreetMap's map service (Overpass) isn't answering right now. Try again later." });
  }
  const rows = new Map(r.rows.filter((x) => x.status === "fill" || x.status === "differs" || x.status === "known").map((x) => [x.id, x]));
  const now = new Date().toISOString();
  let changed = 0;
  for (const cave of caves) {
    const row = cave && rows.get(String(cave.id));
    if (!row) continue;
    let did = false;
    if (row.statusTo && cave.entryStatus !== row.statusTo) { cave.entryStatus = row.statusTo; did = true; }
    const site = row.websiteTo ? cleanCaveWebsite(row.websiteTo) : null;
    if (site && !cave.website) { cave.website = site; did = true; }
    if (!did) continue;
    cave.lastUpdated = now;
    cave.updatedBy = req.user.username;
    changed++;
  }
  if (!changed) return res.json({ changed: 0 });
  try {
    makeSnapshot("before-commercial-fill", req.user.username);
  } catch (err) {
    console.error("Backup before the commercial fill failed:", err);
    return res.status(500).json({ error: "The backup that has to come first couldn't be made, so nothing was changed." });
  }
  console.log(`Commercial fill by ${req.user.username}: ${changed} cave(s) changed`);
  persistCaveDatabase(caves, { what: `Set ${changed} cave${changed === 1 ? "" : "s"} as commercial from OpenStreetMap`, by: req.user.username })
    .then((undoTo) => res.json({ changed, undoTo }))
    .catch((err) => {
      console.error("Failed to write cave database:", err);
      res.status(500).json({ error: "Failed to save cave database." });
    });
});

app.get("/api/states", (req, res) => {
  res.json(statesConfig);
});

// Promise-returning version so callers that need to await the write (e.g.
// the submission-approval route, which writes the cave database and then
// the submissions file) can do so without nesting callbacks.
// What a cave database change was, for the change history (Website
// Management -> Cave Database History). Keyed by the name of the backup taken
// just before the change; saves that pass no label are described by their
// differences alone.
const CAVE_CHANGE_LABELS_FILE = path.join(BACKUP_DIR, "cave-database-change-labels.json");
function readCaveChangeLabels() {
  try {
    const labels = JSON.parse(fs.readFileSync(CAVE_CHANGE_LABELS_FILE, "utf8"));
    return labels && typeof labels === "object" && !Array.isArray(labels) ? labels : {};
  } catch { return {}; }
}
function noteCaveChange(backupName, label) {
  if (!backupName || !label) return;
  try {
    const labels = readCaveChangeLabels();
    labels[backupName] = { what: String(label.what || "").slice(0, 200), by: String(label.by || "").slice(0, 100) };
    if (label.undoOf) labels[backupName].undoOf = String(label.undoOf).slice(0, 40);
    // forget labels whose backups have been rotated away
    const kept = new Set(fs.readdirSync(BACKUP_DIR));
    for (const k of Object.keys(labels)) if (!kept.has(k)) delete labels[k];
    writeFileAtomicSync(CAVE_CHANGE_LABELS_FILE, JSON.stringify(labels, null, 2));
  } catch (err) {
    console.error("Couldn't note what a cave database change was:", err);
  }
}

// Resolves with the name of the backup of the previous version (the one to
// go back to, to undo this save), when there was one.
function persistCaveDatabase(caves, label) {
  const backupName = backupDataFile(CAVE_DB_FILE);
  noteCaveChange(backupName, label);
  const json = JSON.stringify(caves, null, 2);
  return new Promise((resolve, reject) => {
    try {
      writeFileAtomicSync(CAVE_DB_FILE, json);
      reloadCaveDatabase();
      resolve(backupName || null);
    } catch (err) {
      reject(err);
    }
  });
}

function writeCaveDatabase(caves, res, successPayload) {
  persistCaveDatabase(caves)
    .then(() => res.json(successPayload))
    .catch((err) => {
      console.error("Failed to write cave database:", err);
      res.status(500).json({ error: "Failed to save cave database." });
    });
}

// ---- Member proposal validation ---------------------------------------------
// A member's proposal (POST /api/pending-submissions) is written into the
// real cave database when a reviewer approves it, so it is reduced to the
// known cave fields, each with the right type, before it is stored and
// again before it is applied. Anything else in the request is dropped.
// This is what guarantees the reviewer's card (which lists every one of
// these fields that would change) shows the whole change, and that no field
// can carry a value of an unexpected shape into the database.
const PROPOSAL_TEXT_FIELDS = { name: 200, type: 50, ownerInfo: 1000, reporterName: 200, reporterNSS: 50, notes: 10000 };
const PROPOSAL_CODE_FIELDS = [
  "entranceType", "fieldIndication", "entryStatus", "locationAccuracy",
  "mapType", "mapStatus", "geology", "topoProvince",
];
// The same measurement is stored under more than one name (see
// saveEditedCave() in portal.html). All names in a group always get the
// same value, so a proposal can't change one of them unseen.
const PROPOSAL_MEASURE_GROUPS = [
  ["overallLength"],
  ["length", "caveLength"],
  ["vertical", "verticalExtent"],
  ["waterDepth", "water", "maxWaterDepth"],
  ["pitch", "deepestPitch"],
  ["elevation"],
];
const PROPOSAL_CODE_RE = /^[A-Za-z0-9 _.\/-]{0,20}$/;
const PROPOSAL_MEASURE_RE = /^[^<>\u0000-\u001f]{0,40}$/;

function isPlainObject(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isCoordinate(v, limit) {
  return typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= limit;
}

function isMeasure(v) {
  return (typeof v === "number" && Number.isFinite(v)) || (typeof v === "string" && PROPOSAL_MEASURE_RE.test(v));
}

function firstPresent(obj, keys) {
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null) return obj[k];
  }
  return undefined;
}

// Returns { data } with the cleaned proposal, or { error } naming the
// first field that isn't acceptable.
// A cave's website: "" (none), or an http(s) address of at most 300
// characters. Returns the cleaned address, or null if it isn't one.
function cleanCaveWebsite(v) {
  if (v === undefined || v === null || v === "") return "";
  if (typeof v !== "string") return null;
  let t = v.trim();
  if (!t) return "";
  if (!/^https?:\/\//i.test(t)) t = "https://" + t;
  if (t.length > 300 || /[\s<>"'`]/.test(t)) return null;
  try {
    const u = new URL(t);
    return (u.protocol === "https:" || u.protocol === "http:") && u.hostname.includes(".") ? u.href : null;
  } catch { return null; }
}

function sanitizeProposedCave(raw) {
  if (!isPlainObject(raw)) return { error: "proposedData must be an object." };
  const out = {};
  const bad = (field) => ({ error: `The value for "${field}" is not valid.` });
  if (raw.website !== undefined && raw.website !== null) {
    const site = cleanCaveWebsite(raw.website);
    if (site === null) return { error: "The website must be a web address, like https://example.org." };
    out.website = site;
  }

  for (const [field, max] of Object.entries(PROPOSAL_TEXT_FIELDS)) {
    const v = raw[field];
    if (v === undefined || v === null) continue;
    if (typeof v !== "string" || v.length > max) return bad(field);
    out[field] = v;
  }
  for (const field of PROPOSAL_CODE_FIELDS) {
    const v = raw[field];
    if (v === undefined || v === null) continue;
    if (typeof v !== "string" || !PROPOSAL_CODE_RE.test(v)) return bad(field);
    out[field] = v;
  }
  for (const group of PROPOSAL_MEASURE_GROUPS) {
    const v = firstPresent(raw, group);
    if (v === undefined) continue;
    if (!isMeasure(v)) return bad(group[0]);
    group.forEach((field) => { out[field] = v; });
  }

  const lat = firstPresent(raw, ["lat", "latitude"]);
  const lng = firstPresent(raw, ["lng", "longitude"]);
  if (lat !== undefined) {
    if (!isCoordinate(lat, 90)) return bad("latitude");
    out.lat = out.latitude = lat;
  }
  if (lng !== undefined) {
    if (!isCoordinate(lng, 180)) return bad("longitude");
    out.lng = out.longitude = lng;
  }

  if (raw.state !== undefined && raw.state !== null && raw.state !== "") {
    if (typeof raw.state !== "string" || !/^[A-Z]{2}$/.test(raw.state)) return bad("state");
    out.state = raw.state;
  }
  if (raw.county !== undefined && raw.county !== null && raw.county !== "") {
    if (typeof raw.county !== "string" || raw.county.length > 100) return bad("county");
    out.county = raw.county; // checked against the state's real county list by the caller
  }

  for (const field of ["equipment", "exploration"]) {
    const v = raw[field];
    if (v === undefined || v === null) continue;
    if (!Array.isArray(v) || v.length > 20 || v.some((c) => typeof c !== "string" || !/^[A-Z]$/.test(c))) return bad(field);
    out[field] = [...new Set(v)];
  }

  if (raw.hazards !== undefined && raw.hazards !== null) {
    const h = raw.hazards;
    if (!isPlainObject(h)) return bad("hazards");
    const hazards = {};
    for (const flag of ["badAir", "unstable", "casualties", "histoplasmosis"]) {
      if (h[flag] === undefined || h[flag] === null) continue;
      if (typeof h[flag] !== "boolean") return bad("hazards");
      hazards[flag] = h[flag];
    }
    if (h.notes !== undefined && h.notes !== null) {
      if (typeof h.notes !== "string" || h.notes.length > 2000) return bad("hazards");
      hazards.notes = h.notes;
    }
    out.hazards = hazards;
  }

  if (raw.entrances !== undefined && raw.entrances !== null) {
    if (!Array.isArray(raw.entrances) || raw.entrances.length > 50) return bad("entrances");
    const entrances = [];
    for (const e of raw.entrances) {
      if (!isPlainObject(e)) return bad("entrances");
      const entrance = {};
      if (e.name !== undefined && e.name !== null) {
        if (typeof e.name !== "string" || e.name.length > 200) return bad("entrances");
        entrance.name = e.name;
      }
      for (const field of ["entranceType", "fieldIndication", "entryStatus", "locationAccuracy"]) {
        if (e[field] === undefined || e[field] === null) continue;
        if (typeof e[field] !== "string" || !PROPOSAL_CODE_RE.test(e[field])) return bad("entrances");
        entrance[field] = e[field];
      }
      for (const [field, limit] of [["latitude", 90], ["longitude", 180]]) {
        if (e[field] === undefined) continue;
        if (e[field] !== null && !isCoordinate(e[field], limit)) return bad("entrances");
        entrance[field] = e[field];
      }
      if (e.elevation !== undefined && e.elevation !== null) {
        if (!isMeasure(e.elevation)) return bad("entrances");
        entrance.elevation = e.elevation;
      }
      entrances.push(entrance);
    }
    out.entrances = entrances;
  }

  return { data: out };
}

// Applies proposedData from an approved submission onto the live cave
// database, normalizing lat/lng key aliases the way every other write path
// does. Returns the array of caves (mutated in place for new_cave) so the
// caller can persist it; throws with a { status, message } shape on
// validation failure so the route can turn it into the right HTTP response.
// ---- Cave location history ----------------------------------------------
// Every change to a cave's coordinates is recorded on the cave itself
// (locationHistory, newest last), so when someone later asks to move it
// again the reviewer can see it was already moved, by whom and from where.
function caveCoords(cave) {
  const lat = Number(cave && (cave.latitude ?? cave.lat));
  const lng = Number(cave && (cave.longitude ?? cave.lng));
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
}
function recordLocationChange(cave, before, details) {
  const after = caveCoords(cave);
  if (!after || (before && before.lat === after.lat && before.lng === after.lng)) return;
  cave.locationHistory = [
    ...(Array.isArray(cave.locationHistory) ? cave.locationHistory : []),
    { at: new Date().toISOString(), from: before, to: after, ...details },
  ].slice(-20);
}

// Emails webmasters when someone asks to move a cave whose location has
// already been changed, so it's looked at closely before approving
function notifyRepeatMove(submission, cave, history, req) {
  const fmt = (c) => (c ? `${c.lat}, ${c.lng}` : "(none)");
  const lines = history.slice(-5).map((h) =>
    `- ${h.at.slice(0, 10)}: ${fmt(h.from)} -> ${fmt(h.to)} (${untrusted(h.via, 40)}; asked by ${untrusted(h.requestedBy, 40)}, approved by ${untrusted(h.approvedBy, 40)})`
  );
  const now = caveCoords(cave);
  const proposed = { lat: submission.proposedData.lat ?? (now && now.lat), lng: submission.proposedData.lng ?? (now && now.lng) };
  sendAdminNotification(
    getNotificationRecipients(["webmaster"]),
    `Florida Cave and Karst Survey - Cave ${cave.id} asked to be moved again`,
    `${untrusted(submission.submittedBy, 40)} has asked to move cave ${untrusted(cave.id, 40)} (${untrusted(cave.name || "unnamed", 120)}), whose location has already been changed:\n\n` +
      lines.join("\n") +
      `\n\nNow: ${fmt(now)}\nRequested: ${fmt(proposed)}\n\n` +
      `Please check it before approving: ${siteOrigin(req)}/portal (Pending Submissions).`
  ).catch((err) => console.error("Failed to send repeat-move notice:", err));
}

function applyApprovedSubmission(submission, caves, approvedBy) {
  // Cleaned again here, not only when it was submitted, so a proposal that
  // was already waiting in the queue before this check existed can't be
  // applied with fields the reviewer wasn't shown.
  const cleaned = sanitizeProposedCave(submission.proposedData);
  if (cleaned.error) {
    throw { status: 400, message: `This submission can't be applied. ${cleaned.error} Reject it instead.` };
  }
  const proposed = cleaned.data;
  const now = new Date().toISOString();
  // Who changed the record and when come from the submission itself, never
  // from the proposal's own contents.
  const stamp = { lastUpdated: now, updatedBy: submission.submittedBy || "unknown" };

  if (submission.type === "new_cave") {
    const stateCode = submission.state || proposed.state || DEFAULT_STATE_CODE;
    const countyCode = submission.county || proposed.county;
    if (!countyCode) {
      throw { status: 400, message: "Submission is missing a county code; cannot assign a cave ID." };
    }
    const uniqueId = generateNextCaveId(stateCode, countyCode, caves);
    const newCave = {
      ...proposed,
      id: uniqueId,
      state: stateCode,
      county: countyCode,
      createdDate: now,
      createdBy: stamp.updatedBy,
      ...stamp,
    };
    if (newCave.lat !== undefined) {
      newCave.latitude = newCave.lat;
    } else if (newCave.latitude !== undefined) {
      newCave.lat = newCave.latitude;
    }
    if (newCave.lng !== undefined) {
      newCave.longitude = newCave.lng;
    } else if (newCave.longitude !== undefined) {
      newCave.lng = newCave.longitude;
    }
    caves.push(newCave);
    submission.assignedCaveId = uniqueId;
  } else if (submission.type === "edit_cave") {
    const caveIndex = caves.findIndex((c) => c.id === submission.caveId);
    if (caveIndex === -1) {
      throw { status: 404, message: `Cave with ID ${submission.caveId} no longer exists.` };
    }
    const before = caveCoords(caves[caveIndex]);
    const merged = { ...caves[caveIndex], ...proposed, ...stamp, id: caves[caveIndex].id };
    if (merged.lat !== undefined) {
      merged.latitude = merged.lat;
    } else if (merged.latitude !== undefined) {
      merged.lat = merged.latitude;
    }
    if (merged.lng !== undefined) {
      merged.longitude = merged.lng;
    } else if (merged.longitude !== undefined) {
      merged.lng = merged.longitude;
    }
    recordLocationChange(merged, before, {
      requestedBy: submission.submittedBy || "unknown",
      approvedBy: approvedBy || "unknown",
      via: submission.isMove ? "move request" : "edit request",
      submissionId: submission.submissionId,
    });
    caves[caveIndex] = merged;
  } else {
    throw { status: 400, message: `Unknown submission type: ${submission.type}` };
  }
  return caves;
}

// Save route with enhanced functionality to handle single cave updates and
// new cave creation. Restricted to admin/webmaster - this writes the
// authoritative cave database.
// The next free ID for a county, and whether a chosen number is free
// (Edit Cave Data's New Cave form)
app.get("/api/caves/id-check", authenticateToken, requireRole("admin", "webmaster"), (req, res) => {
  const county = String(req.query.county || "").toUpperCase();
  const fl = statesConfig.find((st) => st.code === DEFAULT_STATE_CODE);
  if (!fl || !fl.counties.some((c) => c.code === county)) return res.status(400).json({ error: "Unknown county." });
  const caves = loadCaveDatabaseFromDisk();
  const prefix = `${getCaveIdPrefix(DEFAULT_STATE_CODE)}${county}`;
  const nextId = generateNextCaveId(DEFAULT_STATE_CODE, county, caves);
  const result = { prefix, nextId };
  if (req.query.id) {
    const check = checkRequestedCaveId(req.query.id, DEFAULT_STATE_CODE, county, caves);
    Object.assign(result, check.error ? { available: false, error: check.error, usedBy: check.usedBy || null } : { available: true, id: check.id });
  }
  res.set("Cache-Control", "no-store");
  res.json(result);
});

app.post(
  "/api/save-cave-database",
  authenticateToken,
  requireRole("admin", "webmaster"),
  largeJson,
  (req, res) => {
    const requestData = req.body;
    if (!requestData || typeof requestData !== "object") {
      return res.status(400).json({ error: "Invalid data format" });
    }
    if ((requestData.action === "updateSingle" || requestData.action === "createNew") && !isPlainObject(requestData.cave)) {
      return res.status(400).json({ error: "Invalid data format" });
    }

    // Check if this is a single cave update request
    if (requestData.action === "updateSingle" && requestData.cave) {
      const updatedCave = requestData.cave;
      const caves = loadCaveDatabaseFromDisk();

      const caveIndex = caves.findIndex((c) => c.id === updatedCave.id);
      if (caveIndex === -1) {
        return res
          .status(404)
          .json({ error: `Cave with ID ${updatedCave.id} not found.` });
      }

      if (updatedCave.website !== undefined) {
        const site = cleanCaveWebsite(updatedCave.website);
        if (site === null) return res.status(400).json({ error: "The website must be a web address, like https://example.org." });
        if (site) updatedCave.website = site; else delete updatedCave.website;
      }
      // The location history is the server's own record: never taken from
      // (or wiped by) the edit form
      const before = caveCoords(caves[caveIndex]);
      updatedCave.locationHistory = caves[caveIndex].locationHistory;
      if (!updatedCave.locationHistory) delete updatedCave.locationHistory;
      caves[caveIndex] = updatedCave;

      // Normalize coordinates for the updated cave
      if (caves[caveIndex].lat !== undefined) {
        caves[caveIndex].latitude = caves[caveIndex].lat;
      } else if (caves[caveIndex].latitude !== undefined) {
        caves[caveIndex].lat = caves[caveIndex].latitude;
      }

      if (caves[caveIndex].lng !== undefined) {
        caves[caveIndex].longitude = caves[caveIndex].lng;
      } else if (caves[caveIndex].longitude !== undefined) {
        caves[caveIndex].lng = caves[caveIndex].longitude;
      }

      recordLocationChange(caves[caveIndex], before, { requestedBy: req.user.username, approvedBy: req.user.username, via: "edited directly" });
      console.log(`Updated cave ${updatedCave.id}`);
      writeCaveDatabase(caves, res, { message: "Cave updated successfully." });
    }

    // Check if this is a new cave creation request
    else if (requestData.action === "createNew" && requestData.cave) {
      const newCave = requestData.cave;
      const caves = loadCaveDatabaseFromDisk();

      // Generate a guaranteed unique ID on the server side
      const stateCode = newCave.state || DEFAULT_STATE_CODE;
      const countyCode = newCave.county || newCave.id?.substring(1, 3);
      if (!countyCode) {
        return res
          .status(400)
          .json({ error: "County code is required for new cave." });
      }
      // The state and county become part of the new cave's ID, which is used
      // as a file name and shown all over the site: only real ones are taken
      const stateConfig = typeof stateCode === "string" ? statesConfig.find((st) => st.code === stateCode) : null;
      if (!stateConfig || typeof countyCode !== "string" || !stateConfig.counties.some((c) => c.code === countyCode)) {
        return res.status(400).json({ error: "That isn't a valid state and county for a new cave." });
      }

      // A webmaster's chosen ID is used if it's free; otherwise (and for
      // admins) the next number in the county is assigned
      let uniqueId;
      if (requestData.requestedId && req.user.role === "webmaster") {
        const check = checkRequestedCaveId(requestData.requestedId, stateCode, countyCode, caves);
        if (check.error) return res.status(409).json({ error: check.error, usedBy: check.usedBy || null });
        uniqueId = check.id;
      } else {
        uniqueId = generateNextCaveId(stateCode, countyCode, caves);
      }
      newCave.id = uniqueId; // Override any client-provided ID
      newCave.state = stateCode;
      newCave.county = countyCode;

      console.log(
        `Generated unique cave ID: ${uniqueId} for state ${stateCode}, county ${countyCode}`
      );

      // Ensure coordinates are normalized for the new cave
      if (newCave.lat !== undefined) {
        newCave.latitude = newCave.lat;
      } else if (newCave.latitude !== undefined) {
        newCave.lat = newCave.latitude;
      }

      if (newCave.lng !== undefined) {
        newCave.longitude = newCave.lng;
      } else if (newCave.longitude !== undefined) {
        newCave.lng = newCave.longitude;
      }

      caves.push(newCave);

      console.log(`Created new cave ${uniqueId}`);
      writeCaveDatabase(caves, res, {
        message: "New cave created successfully.",
        caveId: uniqueId,
      });
    } else {
      // Handle full database update (existing behavior)
      const caveData = requestData;

      if (!Array.isArray(caveData)) {
        return res.status(400).json({ error: "Invalid data format" });
      }
      // Replacing the whole database at once can wipe or rewrite every cave,
      // and nothing on the site itself does it: webmasters only, with the
      // password confirmed, every record checked, and a backup made first.
      if (req.user.role !== "webmaster") {
        noteSuspicious(req, 3, "role");
        return res.status(403).json({ error: "Only a webmaster can replace the whole cave database." });
      }
      const confirmedUntil = req.user.sid ? recentAuth.get(req.user.sid) : 0;
      if (!(confirmedUntil > Date.now())) {
        return res.status(401).json({ error: "Please confirm your password to do this.", reauthRequired: true });
      }
      const ids = new Set();
      for (const cave of caveData) {
        if (!isPlainObject(cave) || !isSafeRecordId(cave.id) || ids.has(cave.id)) {
          return res.status(400).json({ error: "Every cave needs its own valid ID (letters, numbers, hyphens and underscores)." });
        }
        ids.add(cave.id);
      }
      if (!caveData.length) {
        return res.status(400).json({ error: "An empty cave database can't be saved." });
      }
      try {
        makeSnapshot("before-replace", req.user.username);
      } catch (err) {
        console.error("Backup before replacing the cave database failed:", err);
        return res.status(500).json({ error: "The backup that has to come first couldn't be made, so nothing was changed." });
      }

      // ── Normalize lat/lng keys on every cave ───────────────────────────
      caveData.forEach((cave) => {
        if (cave.lat !== undefined) {
          cave.latitude = cave.lat;
        }
        if (cave.lng !== undefined) {
          cave.longitude = cave.lng;
        }
      });

      writeCaveDatabase(caveData, res, {
        message: "Cave database saved successfully.",
      });
    }
  }
);

// Keep your existing update-cave-location endpoint
app.post(
  "/api/update-cave-location",
  authenticateToken,
  requireRole("admin", "webmaster"),
  (req, res) => {
    const { id, latitude, longitude } = req.body || {};
    if (typeof id !== "string" || !id || !isCoordinate(latitude, 90) || !isCoordinate(longitude, 180)) {
      return res.status(400).json({ error: "Missing or invalid parameters" });
    }

    const caves = loadCaveDatabaseFromDisk();
    const cave = caves.find((c) => c.id === id);
    if (!cave) {
      return res.status(404).json({ error: `Cave with ID ${id} not found.` });
    }

    const before = caveCoords(cave);
    cave.latitude = latitude;
    cave.longitude = longitude;
    cave.lat = latitude;
    cave.lng = longitude;
    recordLocationChange(cave, before, { requestedBy: req.user.username, approvedBy: req.user.username, via: "moved directly" });

    console.log(`Updated location for cave ${id}`);
    writeCaveDatabase(caves, res, {
      message: "Cave location updated successfully.",
    });
  }
);

// On startup, ensure the file exists
if (!fs.existsSync(submissionsFile)) {
  fs.writeFileSync(submissionsFile, "[]", "utf8");
}

// Fetch all pending submissions (enhanced with cave data)
app.get("/api/pending-submissions", authenticateToken, (req, res) => {
  console.log("→ [SERVER] GET /api/pending-submissions");

  fs.readFile(submissionsFile, "utf8", (err, data) => {
    if (err) {
      console.error("Failed to read pending submissions:", err);
      return res.status(500).json({ error: "Could not load submissions." });
    }
    try {
      const submissions = JSON.parse(data);

      // Enhance submissions with cave data
      const enhancedSubmissions = submissions.map((submission) => {
        if (submission.caveId) {
          // Look up cave data from database
          const caveData = caveDatabase.find(
            (cave) => cave.id === submission.caveId
          );

          if (caveData) {
            console.log(
              `Enhancing submission for cave ${submission.caveId}: ${caveData.name}`
            );
            const resolved = resolveCaveStateAndCounty(caveData);

            // Add missing cave information
            if (!submission.caveName) {
              submission.caveName = caveData.name;
            }

            if (!submission.caveType) {
              submission.caveType = caveData.type;
            }

            if (!submission.county) {
              submission.county = resolved.county;
            }

            if (!submission.state) {
              submission.state = resolved.state;
            }

            // For move submissions, ensure we have original coordinates
            if (
              (submission.type === "move" ||
                submission.type === "move_cave" ||
                submission.type === "move_location") &&
              !submission.originalCoordinates &&
              (caveData.latitude || caveData.lat)
            ) {
              submission.originalCoordinates = {
                lat: caveData.latitude || caveData.lat,
                lng: caveData.longitude || caveData.lng,
              };
              console.log(
                `Added original coordinates for ${submission.caveId}`
              );
            }

            // Earlier location changes, for the "already moved" warning
            if (Array.isArray(caveData.locationHistory) && caveData.locationHistory.length) {
              submission.priorLocationChanges = caveData.locationHistory;
            }

            // For edit submissions, add current cave data for comparison
            if (
              (submission.type === "edit" || submission.type === "edit_cave") &&
              !submission.currentCaveData
            ) {
              submission.currentCaveData = {
                id: caveData.id,
                name: caveData.name,
                state: resolved.state,
                county: resolved.county,
                type: caveData.type,
                latitude: caveData.latitude || caveData.lat,
                longitude: caveData.longitude || caveData.lng,
                elevation: caveData.elevation,
                entranceType: caveData.entranceType,
                fieldIndication: caveData.fieldIndication,
                entryStatus: caveData.entryStatus,
                ownerInfo: caveData.ownerInfo,
                equipment: caveData.equipment,
                length: caveData.length,
                vertical: caveData.vertical,
                waterDepth: caveData.waterDepth,
                mapType: caveData.mapType,
                mapStatus: caveData.mapStatus,
                geology: caveData.geology,
                topoProvince: caveData.topoProvince,
                pitch: caveData.pitch,
                notes: caveData.notes,
                reporterName: caveData.reporterName,
                reporterNSS: caveData.reporterNSS,
                hazards: caveData.hazards,
                entrances: caveData.entrances,
                exploration: caveData.exploration,
                locationAccuracy: caveData.locationAccuracy,
              };
              console.log(`Added current cave data for ${submission.caveId}`);
            }
          } else {
            console.log(`Cave ${submission.caveId} not found in database`);
          }
        }

        // Ensure status is set
        if (!submission.status) {
          submission.status = "pending";
        }

        // Normalize submitter information
        if (submission.submittedBy && !submission.submitter) {
          submission.submitter = {
            name: submission.submittedBy,
            date: submission.submittedAt,
          };
        }

        return submission;
      });

      console.log(
        `Enhanced ${enhancedSubmissions.length} submissions with cave data`
      );

      const users = loadUsers();
      const requestingUser = users.find((u) => u.username === req.user.username);
      const allowed = getAllowedStatesForUser(requestingUser);
      const visibleSubmissions =
        allowed === null ? enhancedSubmissions : enhancedSubmissions.filter((s) => allowed.includes(s.state));

      res.json(visibleSubmissions);
    } catch (parseErr) {
      console.error("Corrupt submissions file:", parseErr);
      res.status(500).json({ error: "Submissions file is invalid." });
    }
  });
});

// Fetch all approved submissions
app.get("/api/approved-submissions", authenticateToken, (req, res) => {
  console.log("→ [SERVER] GET /api/approved-submissions");

  fs.readFile(submissionsFile, "utf8", (err, data) => {
    if (err) {
      console.error("Failed to read approved submissions:", err);
      return res.status(500).json({ error: "Could not load submissions." });
    }
    try {
      const submissions = JSON.parse(data);

      // Filter for approved submissions only
      const approvedSubmissions = submissions.filter(
        (submission) => submission.status === "approved"
      );

      // Enhance approved submissions with cave data (same as pending)
      const enhancedSubmissions = approvedSubmissions.map((submission) => {
        if (submission.caveId) {
          // Look up cave data from database
          const caveData = caveDatabase.find(
            (cave) => cave.id === submission.caveId
          );

          if (caveData) {
            console.log(
              `Enhancing approved submission for cave ${submission.caveId}: ${caveData.name}`
            );
            const resolved = resolveCaveStateAndCounty(caveData);

            // Add missing cave information
            if (!submission.caveName) {
              submission.caveName = caveData.name;
            }

            if (!submission.caveType) {
              submission.caveType = caveData.type;
            }

            if (!submission.county) {
              submission.county = resolved.county;
            }

            if (!submission.state) {
              submission.state = resolved.state;
            }

            // For move submissions, ensure we have original coordinates
            if (
              (submission.type === "move" ||
                submission.type === "move_cave" ||
                submission.type === "move_location") &&
              !submission.originalCoordinates &&
              (caveData.latitude || caveData.lat)
            ) {
              submission.originalCoordinates = {
                lat: caveData.latitude || caveData.lat,
                lng: caveData.longitude || caveData.lng,
              };
            }

            // Earlier location changes, for the "already moved" warning
            if (Array.isArray(caveData.locationHistory) && caveData.locationHistory.length) {
              submission.priorLocationChanges = caveData.locationHistory;
            }

            // For edit submissions, add current cave data for comparison
            if (
              (submission.type === "edit" || submission.type === "edit_cave") &&
              !submission.currentCaveData
            ) {
              submission.currentCaveData = {
                id: caveData.id,
                name: caveData.name,
                state: resolved.state,
                county: resolved.county,
                type: caveData.type,
                latitude: caveData.latitude || caveData.lat,
                longitude: caveData.longitude || caveData.lng,
                elevation: caveData.elevation,
                entranceType: caveData.entranceType,
                fieldIndication: caveData.fieldIndication,
                entryStatus: caveData.entryStatus,
                ownerInfo: caveData.ownerInfo,
                equipment: caveData.equipment,
                length: caveData.length,
                vertical: caveData.vertical,
                waterDepth: caveData.waterDepth,
                mapType: caveData.mapType,
                mapStatus: caveData.mapStatus,
                geology: caveData.geology,
                topoProvince: caveData.topoProvince,
                pitch: caveData.pitch,
                notes: caveData.notes,
                reporterName: caveData.reporterName,
                reporterNSS: caveData.reporterNSS,
                hazards: caveData.hazards,
                entrances: caveData.entrances,
                exploration: caveData.exploration,
                locationAccuracy: caveData.locationAccuracy,
              };
            }
          } else {
            console.log(`Cave ${submission.caveId} not found in database`);
          }
        }

        // Normalize submitter information
        if (submission.submittedBy && !submission.submitter) {
          submission.submitter = {
            name: submission.submittedBy,
            date: submission.submittedAt,
          };
        }

        return submission;
      });

      console.log(`Found ${enhancedSubmissions.length} approved submissions`);

      const users = loadUsers();
      const requestingUser = users.find((u) => u.username === req.user.username);
      const allowed = getAllowedStatesForUser(requestingUser);
      const visibleSubmissions =
        allowed === null ? enhancedSubmissions : enhancedSubmissions.filter((s) => allowed.includes(s.state));

      res.json(visibleSubmissions);
    } catch (parseErr) {
      console.error("Corrupt submissions file:", parseErr);
      res.status(500).json({ error: "Submissions file is invalid." });
    }
  });
});

// Add a new pending submission. Any logged-in member can propose a new cave
// or an edit to an existing one; identity and timestamp are always derived
// from the authenticated session, never trusted from the request body, so a
// member can't submit a proposal under someone else's name.
// The checks a member's proposal must pass - the same for a new submission
// and for the member's later edit of it (PUT /api/my-submissions/:id).
// Reads proposedData, caveName, state and county from req.body. Returns
// { status, error } or { proposedData, targetCave, submissionState, submittedCounty }.
function checkProposal(req, type, caveId) {
  const { caveName, state, county } = req.body || {};
  if (!req.body.proposedData || typeof req.body.proposedData !== "object") {
    return { status: 400, error: "Missing required field: proposedData" };
  }
  // Only known cave fields, each of the right type, are kept - see
  // sanitizeProposedCave().
  const cleaned = sanitizeProposedCave(req.body.proposedData);
  if (cleaned.error) {
    return { status: 400, error: cleaned.error };
  }
  const proposedData = cleaned.data;
  if (caveName !== undefined && caveName !== null && (typeof caveName !== "string" || caveName.length > 200)) {
    return { status: 400, error: "Invalid caveName." };
  }
  if (state !== undefined && state !== null && state !== "" && (typeof state !== "string" || !/^[A-Z]{2}$/.test(state))) {
    return { status: 400, error: "Invalid state." };
  }
  if (county !== undefined && county !== null && typeof county !== "string") {
    return { status: 400, error: "Invalid county." };
  }
  let targetCave = null;
  if (type === "edit_cave") {
    targetCave = caveDatabase.find((cave) => cave.id === caveId);
    if (!targetCave) {
      return { status: 404, error: `Cave with ID ${caveId} not found.` };
    }
  }

  // For an edit, the authoritative state is the cave's REAL state, resolved
  // server-side - never the client-supplied `state`/`proposedData.state`.
  // Trusting the client value here would let a member submit (and, via the
  // "enhance with current cave data" step in GET /api/pending-submissions,
  // see the full existing record for) an edit to a cave in a state they
  // were never granted, simply by declaring a different state in the
  // request body. `new_cave` has no existing record to resolve a state
  // from, so the client-supplied value is legitimately used there, with
  // the same transitional Florida default as cave creation (see
  // DEFAULT_STATE_CODE) for clients that don't send one yet.
  const submissionState =
    type === "edit_cave"
      ? resolveCaveStateAndCounty(targetCave).state || DEFAULT_STATE_CODE
      : state || proposedData.state || DEFAULT_STATE_CODE;

  const submittingUser = loadUsers().find((u) => u.username === req.user.username);
  const allowedStates = getAllowedStatesForUser(submittingUser);
  if (allowedStates !== null && !allowedStates.includes(submissionState)) {
    return { status: 403, error: `You do not have access to submit for ${submissionState}.` };
  }

  // Once a webmaster approves a new_cave submission, this county gets baked
  // unescaped into the new cave's ID (see generateNextCaveId), and that ID
  // is later rendered unescaped - including inside onclick="...('...')"
  // attributes - in the interactive map's popup. An unvalidated county here
  // is a stored-XSS path from any member straight to whoever next opens the
  // map, webmaster included. Validate it the same way the Excel import
  // already does (see validCountyCodes above) rather than trusting it as
  // free text.
  const submittedCounty = county || proposedData.county || "";
  if (submittedCounty) {
    const stateConfigForCounty = statesConfig.find((s) => s.code === submissionState);
    const validCountyCodes = new Set(stateConfigForCounty ? stateConfigForCounty.counties.map((c) => c.code) : []);
    if (!validCountyCodes.has(submittedCounty)) {
      return { status: 400, error: `"${submittedCounty}" is not a valid county code for ${submissionState}.` };
    }
  } else if (type === "new_cave") {
    return { status: 400, error: "Missing required field: county" };
  }

  return { proposedData, targetCave, submissionState, submittedCounty };
}

app.post("/api/pending-submissions", authenticateToken, requireNotReadOnly, submissionLimiter, (req, res) => {
  const { type, caveId, caveName, state, county } = req.body || {};

  if (!type || !["new_cave", "edit_cave"].includes(type)) {
    return res
      .status(400)
      .json({ error: "type must be 'new_cave' or 'edit_cave'." });
  }
  if (!caveId) {
    return res.status(400).json({ error: "Missing required field: caveId" });
  }
  if (!isSafeRecordId(caveId)) {
    return res.status(400).json({ error: "Invalid caveId." });
  }
  const checked = checkProposal(req, type, caveId);
  if (checked.error) return res.status(checked.status).json({ error: checked.error });
  const { proposedData, targetCave, submissionState, submittedCounty } = checked;

  const submission = {
    submissionId: crypto.randomUUID(),
    type,
    caveId,
    caveName: caveName || proposedData.name || "",
    state: submissionState,
    county: submittedCounty,
    proposedData,
    submittedBy: req.user.username,
    submittedAt: new Date().toISOString(),
    status: "pending",
  };
  // Sent with "Click to Move" on the map rather than the edit form
  if (type === "edit_cave" && req.body.isMove === true) submission.isMove = true;
  const proposesNewLocation = type === "edit_cave" && (proposedData.lat !== undefined || proposedData.lng !== undefined);
  const earlierMoves = proposesNewLocation && targetCave && Array.isArray(targetCave.locationHistory) ? targetCave.locationHistory : [];

  console.log(
    "Received submission:",
    submission.type,
    "for cave:",
    submission.caveId,
    "from",
    submission.submittedBy
  );

  fs.readFile(submissionsFile, "utf8", (err, data) => {
    if (err) {
      console.error("Failed to read submissions:", err);
      return res.status(500).json({ error: "Could not load submissions." });
    }

    let submissions;
    try {
      submissions = JSON.parse(data);
    } catch {
      submissions = [];
    }

    submissions.push(submission);

    fs.writeFile(
      submissionsFile,
      JSON.stringify(submissions, null, 2),
      "utf8",
      (err) => {
        if (err) {
          console.error("Failed to save submission:", err);
          return res.status(500).json({ error: "Could not save submission." });
        }
        console.log("Submission saved successfully");
        if (earlierMoves.length) notifyRepeatMove(submission, targetCave, earlierMoves, req);
        notifyNewSubmission(submission, req).then(() => {
          res.json({ message: "Submission received.", submission });
        });
      }
    );
  });
});

// Update submission status (approve/reject). Approving a submission is the
// only place that ever writes a member's proposed change into the real cave
// database - it applies proposedData here, not at submission time. approvedBy
// / rejectedBy always come from the authenticated session, never the request
// body, so a reviewer can't attribute the decision to someone else.
app.patch(
  "/api/pending-submissions/:id",
  authenticateToken,
  requireRole("admin", "webmaster"),
  async (req, res) => {
    const submissionId = req.params.id;
    const { status, rejectionReason } = req.body || {};

    if (!status || !["approved", "rejected"].includes(status)) {
      return res
        .status(400)
        .json({ error: "Invalid status. Must be 'approved' or 'rejected'" });
    }

    let submissions;
    try {
      const data = await fs.promises.readFile(submissionsFile, "utf8");
      submissions = JSON.parse(data);
    } catch (err) {
      console.error("Failed to read submissions:", err);
      return res.status(500).json({ error: "Could not load submissions." });
    }

    const submissionIndex = submissions.findIndex(
      (sub) => sub.submissionId === submissionId || sub.caveId === submissionId
    );
    if (submissionIndex === -1) {
      return res.status(404).json({ error: "Submission not found" });
    }

    const submission = submissions[submissionIndex];
    if (submission.status !== "pending") {
      return res
        .status(409)
        .json({ error: `Submission has already been ${submission.status}.` });
    }
    // The member corrected it after this reviewer opened it: they'd be
    // approving (or rejecting) details they haven't seen
    const seenRevision = req.body && req.body.revision;
    if (seenRevision !== undefined && seenRevision !== null && Number(seenRevision) !== (submission.revision || 0)) {
      return res.status(409).json({
        error: "The member changed this submission after you opened it. Reload the list to see their latest version.",
        changedByMember: true,
      });
    }

    if (status === "approved") {
      const caves = loadCaveDatabaseFromDisk();
      try {
        applyApprovedSubmission(submission, caves, req.user.username);
      } catch (err) {
        if (err && err.status) {
          return res.status(err.status).json({ error: err.message });
        }
        console.error("Failed to apply approved submission:", err);
        return res.status(500).json({ error: "Failed to apply submission to cave database." });
      }

      try {
        await persistCaveDatabase(caves);
      } catch (err) {
        console.error("Failed to write cave database:", err);
        return res.status(500).json({ error: "Failed to save cave database." });
      }

      submission.status = "approved";
      submission.approvedBy = req.user.username;
      submission.approvedDate = new Date().toISOString();
    } else {
      submission.status = "rejected";
      submission.rejectedBy = req.user.username;
      submission.rejectedDate = new Date().toISOString();
      if (typeof rejectionReason === "string" && rejectionReason.trim()) {
        submission.rejectionReason = rejectionReason.trim().slice(0, 2000);
      }
    }

    try {
      await fs.promises.writeFile(
        submissionsFile,
        JSON.stringify(submissions, null, 2),
        "utf8"
      );
    } catch (err) {
      console.error("Failed to save submissions:", err);
      return res.status(500).json({ error: "Could not save submissions." });
    }

    console.log(`Updated submission ${submissionId} status to ${submission.status}`);
    res.json({
      message: `Submission ${submission.status} successfully`,
      submission,
    });
  }
);

// Remove/update pending submissions
app.delete(
  "/api/pending-submissions/:id",
  authenticateToken,
  requireRole("admin", "webmaster"),
  (req, res) => {
  const submissionId = req.params.id;

  fs.readFile(submissionsFile, "utf8", (err, data) => {
    if (err) {
      console.error("Failed to read submissions:", err);
      return res.status(500).json({ error: "Could not load submissions." });
    }

    let submissions;
    try {
      submissions = JSON.parse(data);
    } catch {
      submissions = [];
    }

    // Filter out the submission to remove
    const originalLength = submissions.length;
    submissions = submissions.filter(
      (sub) => sub.submissionId !== submissionId && sub.caveId !== submissionId
    );

    if (submissions.length === originalLength) {
      return res.status(404).json({ error: "Submission not found" });
    }

    fs.writeFile(
      submissionsFile,
      JSON.stringify(submissions, null, 2),
      "utf8",
      (err) => {
        if (err) {
          console.error("Failed to save submissions:", err);
          return res.status(500).json({ error: "Could not save submissions." });
        }
        console.log(`Removed submission ${submissionId}`);
        res.json({ message: "Submission removed successfully" });
      }
    );
  });
});

// ---- A member's own submissions ------------------------------------------
// Whoever sent a submission can see it, correct it or withdraw it while it
// is still waiting for review - and only they can (not other members, and
// not by guessing an ID: every check is against the signed-in username).
// Once a reviewer has approved or rejected it, it can no longer be changed.
// Read and written synchronously, so a reviewer's decision and the member's
// change can't interleave half-way.
function readSubmissionsSync() {
  const list = JSON.parse(fs.readFileSync(submissionsFile, "utf8"));
  if (!Array.isArray(list)) throw new Error("submissions file does not hold a list");
  return list;
}
const MY_SUBMISSIONS_RECENT_DAYS = 30;
function ownSubmission(req, res) {
  let submissions;
  try { submissions = readSubmissionsSync(); } catch (err) {
    console.error("Failed to read submissions:", err);
    res.status(500).json({ error: "Could not load submissions." });
    return null;
  }
  const id = req.params.id;
  const index = typeof id === "string" ? submissions.findIndex((s) => s && s.submissionId === id) : -1;
  // Someone else's submission answers exactly like one that doesn't exist
  if (index === -1 || submissions[index].submittedBy !== req.user.username) {
    res.status(404).json({ error: "Submission not found." });
    return null;
  }
  if (submissions[index].status && submissions[index].status !== "pending") {
    res.status(409).json({ error: `This submission has already been ${submissions[index].status}, so it can no longer be changed.` });
    return null;
  }
  return { submissions, index, submission: submissions[index] };
}

// Your submissions: those waiting for review, plus the ones decided in the
// last 30 days (so you can see what happened to them)
app.get("/api/my-submissions", authenticateToken, (req, res) => {
  let submissions;
  try { submissions = readSubmissionsSync(); } catch (err) {
    console.error("Failed to read submissions:", err);
    return res.status(500).json({ error: "Could not load submissions." });
  }
  const since = Date.now() - MY_SUBMISSIONS_RECENT_DAYS * 24 * 60 * 60 * 1000;
  const mine = submissions.filter((s) => {
    if (!s || s.submittedBy !== req.user.username) return false;
    if (!s.status || s.status === "pending") return true;
    const decided = Date.parse(s.approvedDate || s.rejectedDate || "");
    return Number.isFinite(decided) && decided >= since;
  }).map((s) => ({
    submissionId: s.submissionId, type: s.type, caveId: s.caveId, caveName: s.caveName,
    state: s.state, county: s.county, proposedData: s.proposedData, isMove: !!s.isMove,
    submittedAt: s.submittedAt, editedAt: s.editedAt || null, status: s.status || "pending",
    approvedDate: s.approvedDate || null, rejectedDate: s.rejectedDate || null,
    rejectionReason: s.rejectionReason || null, assignedCaveId: s.assignedCaveId || null,
  }));
  mine.sort((a, b) => String(b.submittedAt).localeCompare(String(a.submittedAt)));
  res.json(mine);
});

// Correct your own submission before it's reviewed. It stays the same kind
// of submission for the same cave; the new details pass exactly the same
// checks as a new submission.
app.put("/api/my-submissions/:id", authenticateToken, requireNotReadOnly, submissionLimiter, (req, res) => {
  const found = ownSubmission(req, res);
  if (!found) return;
  const { submissions, submission } = found;
  const checked = checkProposal(req, submission.type, submission.caveId);
  if (checked.error) return res.status(checked.status).json({ error: checked.error });
  const { caveName } = req.body || {};
  submission.proposedData = checked.proposedData;
  submission.caveName = caveName || checked.proposedData.name || submission.caveName || "";
  submission.state = checked.submissionState;
  submission.county = checked.submittedCounty;
  // Edited in the full form now, not a map "Click to Move" any more
  delete submission.isMove;
  submission.editedAt = new Date().toISOString();
  submission.revision = (Number.isInteger(submission.revision) ? submission.revision : 0) + 1;
  try {
    writeFileAtomicSync(submissionsFile, JSON.stringify(submissions, null, 2));
  } catch (err) {
    console.error("Failed to save submissions:", err);
    return res.status(500).json({ error: "Could not save your changes." });
  }
  console.log(`Submission ${submission.submissionId} edited by its submitter ${req.user.username}`);
  res.json({ message: "Your submission has been updated.", submission });
});

// Withdraw your own submission before it's reviewed
app.delete("/api/my-submissions/:id", authenticateToken, requireNotReadOnly, (req, res) => {
  const found = ownSubmission(req, res);
  if (!found) return;
  const { submissions, index, submission } = found;
  submissions.splice(index, 1);
  try {
    writeFileAtomicSync(submissionsFile, JSON.stringify(submissions, null, 2));
  } catch (err) {
    console.error("Failed to save submissions:", err);
    return res.status(500).json({ error: "Could not delete your submission." });
  }
  console.log(`Submission ${submission.submissionId} withdrawn by its submitter ${req.user.username}`);
  res.json({ message: "Your submission has been deleted." });
});

// Cave Maps API Endpoints
// Overridable so the test suite can point this at a throwaway directory.
const caveMapsDir = process.env.CAVE_MAPS_DIR
  ? path.resolve(process.env.CAVE_MAPS_DIR)
  : path.join(__dirname, "cave-maps");

// Map files live in three folders inside the maps area: GeoTIFF overlays,
// shapefiles, and the collection of scanned cave maps. Kept on this server,
// or on the survey's own file server when FILE_SERVER_URL is set.
const geotiffDir = path.join(caveMapsDir, "geotiff");
const shapefilesDir = path.join(caveMapsDir, "shapefiles");
// Inside caveMapsDir, so moving the maps folder moves these too (it used to
// stay in the app folder even when CAVE_MAPS_DIR pointed somewhere else)
const caveMapsCollectionDir = path.join(caveMapsDir, "cavemaps");

let fileStore;
try {
  fileStore = createFileStore({
    remoteUrl: FILE_SERVER_URL,
    secret: process.env.FILE_SERVER_SECRET,
    dirs: { pictures: CAVE_PICTURES_DIR, maps: caveMapsDir },
  });
} catch (err) {
  console.error(`FATAL: ${err.message}`);
  process.exit(1);
}
// Viruses the file server found in members' uploads go into Security
// Alerts too. It's asked every few minutes; what has been seen is remembered
// in the security log, so nothing is recorded twice after a restart.
async function checkFileServerVirusFinds() {
  if (!fileStore.remote) return 0;
  let finds;
  try { finds = await fileStore.virusFinds(securityLog.virusFindsSeenUntil || 0); } catch { return 0; }
  let n = 0;
  for (const f of finds) {
    if (!f || typeof f.at !== "number") continue;
    securityLog.virusFindsSeenUntil = Math.max(securityLog.virusFindsSeenUntil || 0, f.at);
    const u = f.userId ? loadUsers().find((x) => x.id === f.userId) : null;
    const who = u ? `"${u.username}"` : "an unknown account";
    const fakeReq = { ip: String(f.ip || "unknown"), method: "PUT", originalUrl: "/up (data server)", headers: {}, user: u ? { username: u.username, role: u.role } : null };
    recordSecurityEvent(fakeReq, [{ category: "virus", field: "file", sample: `${String(f.virus).slice(0, 120)} in ${String(f.file).slice(0, 80)} from ${who}` }],
      "The data server deleted the file", { urgent: true, noSuspicion: true });
    n++;
  }
  // ...and attacks on the file server itself, under the attacker's address
  let attacks = [];
  try { attacks = await fileStore.securityFinds(securityLog.fileServerFindsSeenUntil || 0); } catch { attacks = []; }
  for (const f of attacks) {
    if (!f || typeof f.at !== "number" || typeof f.category !== "string") continue;
    securityLog.fileServerFindsSeenUntil = Math.max(securityLog.fileServerFindsSeenUntil || 0, f.at);
    if (!attackDetect.CATEGORY_LABELS[f.category]) continue;
    const fakeReq = {
      ip: String(f.ip || "unknown").slice(0, 60),
      method: String(f.method || "GET").slice(0, 10),
      originalUrl: `files: ${String(f.url || "").slice(0, 280)}`,
      headers: { "user-agent": String(f.userAgent || "").slice(0, 200) },
      user: null,
    };
    recordSecurityEvent(fakeReq, [{ category: f.category, field: "file server", sample: String(f.sample || "").slice(0, 200) }],
      "On the home file server (photos and maps)", { noSuspicion: true, ...(f.urgent === true ? { urgent: true } : {}) });
    n++;
  }
  if (n) saveSecurityLogSoon();
  return n;
}
app.locals.checkFileServerVirusFinds = checkFileServerVirusFinds; // for the test suite
if (fileStore.remote && process.env.NODE_ENV !== "test") setInterval(() => { checkFileServerVirusFinds().catch(() => {}); }, 3 * 60 * 1000).unref();

// ---- Home file server health -------------------------------------------------
// The home server checks itself (file-server/health-check.js: disk errors,
// failing drives, a missing storage drive, low space, failed services,
// power cuts) and passes the result on in GET /api/health. Asked every 10
// minutes; webmasters are emailed about each new problem once, when the
// home server hasn't answered for 30 minutes, and when it's back.
const HOME_HEALTH_FILE = path.join(DATA_DIR, "home-server-health.json");
const HOME_OFFLINE_EMAIL_MS = 30 * 60 * 1000;
const HOME_CHECKS_STALE_MS = 2 * 60 * 60 * 1000;
function loadHomeHealth() {
  try { const s = JSON.parse(fs.readFileSync(HOME_HEALTH_FILE, "utf8")); if (s && typeof s === "object") return { emailed: {}, ...s }; } catch { /* first time */ }
  return { emailed: {}, offlineSince: null, offlineEmailed: false, lastReachableAt: null, lastCheckAt: null, health: null };
}
function saveHomeHealth(state) {
  try { writeFileAtomicSync(HOME_HEALTH_FILE, JSON.stringify(state, null, 2)); } catch (err) { console.error("Couldn't save the home server's health:", err.message); }
}
const HOME_SEVERITY_WORD = { critical: "SERIOUS", warning: "Warning", info: "Note" };
function describeHomeProblems(list) {
  return list.map((p) => `- ${HOME_SEVERITY_WORD[p.severity] || "Note"}: ${String(p.text || "").slice(0, 600)}`).join("\n");
}
function emailHomeServer(subject, text) {
  return sendAdminNotification(getNotificationRecipients(["webmaster"]), `Florida Cave and Karst Survey - Home file server: ${subject}`,
    text + "\n\nThe home file server holds the cave photos and map files. Details: Website Management -> Home File Server Setup -> Check Home Server.")
    .catch((err) => console.error("Couldn't email about the home server:", err));
}
async function checkHomeServerHealth(now = Date.now()) {
  if (!fileStore.remote) return null;
  const state = loadHomeHealth();
  state.lastCheckAt = new Date(now).toISOString();
  let health;
  try {
    health = await fileStore.health();
  } catch (err) {
    if (!state.offlineSince) state.offlineSince = new Date(now).toISOString();
    state.lastError = String(err.message || err).slice(0, 300);
    if (!state.offlineEmailed && now - Date.parse(state.offlineSince) >= HOME_OFFLINE_EMAIL_MS) {
      state.offlineEmailed = true;
      console.warn(`Home file server not answering since ${state.offlineSince}`);
      await emailHomeServer("not answering",
        `The home file server hasn't answered the website since ${state.offlineSince} (${state.lastError}).\n\n` +
        "Members can't see or upload photos and maps until it's back. Likely causes: the power or internet is off at the house, " +
        "the machine didn't start again after a power cut, or the Cloudflare tunnel is down. You'll get another email when it answers again.");
    }
    saveHomeHealth(state);
    return state;
  }
  const checks = health && health.checks && typeof health.checks === "object" ? health.checks : null;
  const problems = (checks && Array.isArray(checks.problems) ? checks.problems : [])
    .filter((p) => p && typeof p.id === "string")
    .slice(0, 50)
    .map((p) => ({ id: p.id.slice(0, 160), severity: ["critical", "warning", "info"].includes(p.severity) ? p.severity : "info", text: String(p.text || "").slice(0, 600) }));
  if (checks && checks.checkedAt && now - Date.parse(checks.checkedAt) > HOME_CHECKS_STALE_MS) {
    problems.push({ id: `stale:${String(checks.checkedAt).slice(0, 40)}`, severity: "warning", text: `The home server's health check last ran at ${String(checks.checkedAt).slice(0, 40)}, so its disks aren't being watched. On the server: systemctl status fcs-health.timer` });
  }
  const wasOffline = state.offlineEmailed;
  const since = state.offlineSince;
  state.offlineSince = null;
  state.offlineEmailed = false;
  state.lastError = null;
  state.lastReachableAt = new Date(now).toISOString();
  state.health = { freeBytes: health.freeBytes ?? null, totalBytes: health.totalBytes ?? null, checkedAt: checks ? checks.checkedAt || null : null, bootedAt: checks ? checks.bootedAt || null : null, problems };
  state.health.updater = health.updater === true;
  state.health.update = cleanHomeUpdate(health.update);
  const upd = state.health.update;
  if (upd && (upd.state === "done" || upd.state === "failed") && upd.at && state.updateEmailedAt !== upd.at) {
    state.updateEmailedAt = upd.at;
    homeUpdateRequest = null;
    if (upd.state === "failed") {
      await emailHomeServer("update failed",
        `The home file server's update didn't finish (${upd.at}): ${upd.message || "no reason given"}.\n\n` +
        "The file server keeps running the version it had. The last lines of its log:\n\n" + (upd.log || "(none)"));
    }
  }

  const fresh = problems.filter((p) => !state.emailed[p.id]);
  // forget problems that have gone, so they're emailed again if they come back
  const open = new Set(problems.map((p) => p.id));
  for (const id of Object.keys(state.emailed)) if (!open.has(id)) delete state.emailed[id];
  fresh.forEach((p) => { state.emailed[p.id] = new Date(now).toISOString(); });

  if (wasOffline) {
    console.log("Home file server answering again");
    await emailHomeServer("back online",
      `The home file server is answering again (it stopped at ${since}).` +
      (problems.length ? `\n\nIt reports:\n${describeHomeProblems(problems)}` : "\n\nIt reports no problems."));
  } else if (fresh.length) {
    const worst = fresh.some((p) => p.severity === "critical") ? "SERIOUS problem"
      : fresh.every((p) => String(p.id).startsWith("space:")) ? "storage filling up"
      : fresh.some((p) => p.severity === "warning") ? "problem found" : "restarted";
    console.warn(`Home file server: ${fresh.map((p) => p.id).join(", ")}`);
    await emailHomeServer(worst,
      `The home file server found ${fresh.length === 1 ? "this" : "these"}:\n${describeHomeProblems(fresh)}` +
      (problems.length > fresh.length ? `\n\nStill open from before:\n${describeHomeProblems(problems.filter((p) => !fresh.includes(p)))}` : ""));
  }
  saveHomeHealth(state);
  return state;
}
app.locals.checkHomeServerHealth = checkHomeServerHealth; // for the test suite
if (fileStore.remote && process.env.NODE_ENV !== "test") {
  setTimeout(() => { checkHomeServerHealth().catch(() => {}); }, 60 * 1000).unref();
  setInterval(() => { checkHomeServerHealth().catch(() => {}); }, 10 * 60 * 1000).unref();
}

// The status the home server's updater reports (file-server/fcs-update.sh)
function cleanHomeUpdate(u) {
  if (!u || typeof u !== "object" || !["requested", "running", "done", "failed"].includes(u.state)) return null;
  return {
    state: u.state,
    message: String(u.message || "").slice(0, 300),
    at: u.at ? String(u.at).slice(0, 40) : null,
    log: String(u.log || "").slice(-6000),
  };
}

// ---- "Update Home Server" ---------------------------------------------------
// The button asks the file server (signed) to update. Its updater then fetches
// the latest setup from /api/home-server/update-script, signed with the shared
// key, and runs it with no questions. That address only answers for 20 minutes
// after the button is pressed, and only to a request signed with the key.
let homeUpdateRequest = null; // { by, until }
const HOME_UPDATE_MS = 20 * 60 * 1000;
const homeUpdateNonces = new Map();

app.post("/api/home-server/update", authenticateToken, requireRole("webmaster"), requireNotReadOnly, requireRecentAuth, async (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!fileStore.remote) return res.status(400).json({ error: "The website isn't using a home file server (FILE_SERVER_URL isn't set)." });
  homeUpdateRequest = { by: req.user.username, until: Date.now() + HOME_UPDATE_MS };
  try {
    await fileStore.requestUpdate();
  } catch (e) {
    homeUpdateRequest = null;
    return res.status(502).json({ error: e.message || "The home server didn't take the request." });
  }
  console.log(`Home file server update requested by ${req.user.username}`);
  res.json({ requested: true });
});

// ---- "Back Up to USB" ------------------------------------------------------
// The home server backs up its photos and maps to a USB stick plugged into it
// (file-server/backup.js). These only pass the request on, signed; what the
// stick is and how it went come back from the home server.
function cleanBackup(d) {
  const st = (d && d.status) || {};
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
  const str = (v, n = 300) => (v == null ? null : String(v).slice(0, n));
  const done = (r) => (r && typeof r === "object" ? {
    at: str(r.at, 40), files: num(r.files), bytes: num(r.bytes), added: num(r.added), newFiles: num(r.newFiles),
    snapshots: num(r.snapshots), drive: str(r.drive, 80), driveSize: num(r.driveSize), driveFree: num(r.driveFree),
  } : null);
  return {
    installed: !!(d && d.installed),
    outdated: !!(d && d.outdated),
    pending: d && ["scan", "prepare", "backup"].includes(d.pending) ? d.pending : null,
    state: ["running", "preparing", "stopping", "done", "failed", "stopped"].includes(st.state) ? st.state : null,
    job: ["backup", "prepare"].includes(st.job) ? st.job : null,
    message: str(st.message, 600),
    at: str(st.at, 40),
    safeToUnplug: st.safeToUnplug !== false,
    passwordSet: !!st.passwordSet,
    progress: st.progress && typeof st.progress === "object" ? {
      percent: num(st.progress.percent), filesDone: num(st.progress.filesDone), totalFiles: num(st.progress.totalFiles),
      bytesDone: num(st.progress.bytesDone), totalBytes: num(st.progress.totalBytes), current: str(st.progress.current, 120),
    } : null,
    usb: Array.isArray(st.usb) ? st.usb.slice(0, 10).map((u) => ({
      device: str(u.device, 40), model: str(u.model, 80), serial: str(u.serial, 60), size: num(u.size),
      prepared: !!u.prepared, installer: !!u.installer,
    })) : null,
    scannedAt: str(st.scannedAt, 40),
    lastSuccess: done(st.lastSuccess),
    lastFailure: st.lastFailure ? { at: str(st.lastFailure.at, 40), message: str(st.lastFailure.message, 600) } : null,
  };
}

app.get("/api/home-server/backup", authenticateToken, requireRole("webmaster"), async (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!fileStore.remote) return res.status(400).json({ error: "The website isn't using a home file server (FILE_SERVER_URL isn't set)." });
  try {
    res.json(cleanBackup(await fileStore.backupStatus()));
  } catch (e) {
    res.status(502).json({ error: e.message || "The home server can't be reached." });
  }
});

app.post("/api/home-server/backup", authenticateToken, requireRole("webmaster"), requireNotReadOnly, express.json({ limit: "2kb" }), (req, res, next) => {
  // Erasing a stick needs the password typed again; the rest doesn't
  if (req.body && req.body.action === "prepare") return requireRecentAuth(req, res, next);
  next();
}, async (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!fileStore.remote) return res.status(400).json({ error: "The website isn't using a home file server (FILE_SERVER_URL isn't set)." });
  const action = req.body && req.body.action;
  if (!["scan", "prepare", "backup", "stop"].includes(action)) return res.status(400).json({ error: "Unknown backup request." });
  const params = {};
  if (action === "prepare") {
    const device = String(req.body.device || ""), serial = String(req.body.serial || ""), size = String(req.body.size || "");
    if (!/^\/dev\/(sd[a-z]{1,2}|nvme\d{1,2}n\d{1,2})$/.test(device) || !/^[A-Za-z0-9 ._:-]{0,60}$/.test(serial) || !/^\d{1,16}$/.test(size)) {
      return res.status(400).json({ error: "Pick a USB stick from the list." });
    }
    Object.assign(params, { device, serial, size });
  }
  try {
    await fileStore.requestBackup(action, params);
  } catch (e) {
    return res.status(502).json({ error: e.message || "The home server didn't take the request." });
  }
  if (action !== "scan") console.log(`Home server backup: ${action} asked for by ${req.user.username}${action === "prepare" ? ` (${params.device})` : ""}`);
  res.json({ requested: true });
});

app.get("/api/home-server/update-script", (req, res) => {
  res.set("Cache-Control", "no-store");
  const secret = process.env.FILE_SERVER_SECRET;
  const now = Date.now();
  const time = Number(req.get("X-FCS-Time"));
  const nonce = String(req.get("X-FCS-Nonce") || "");
  const bodyHash = String(req.get("X-FCS-Body-SHA256") || "");
  const sig = String(req.get("X-FCS-Signature") || "");
  for (const [n, at] of homeUpdateNonces) if (now - at > 15 * 60 * 1000) homeUpdateNonces.delete(n);
  const signed = !!secret && fileSigning.checkSecret(secret) && Number.isInteger(time) &&
    Math.abs(now / 1000 - time) <= 300 && /^[a-f0-9]{32}$/.test(nonce) && !homeUpdateNonces.has(nonce) &&
    /^[a-f0-9]{64}$/.test(bodyHash) &&
    fileSigning.safeEqual(sig, fileSigning.apiSignature(secret, "GET", req.originalUrl, String(time), nonce, bodyHash));
  if (!signed) {
    if (sig) recordSecurityEvent(req, [{ category: "forged", field: "X-FCS-Signature", sample: "Asked for the home server's update without the shared key" }], "Refused");
    return res.status(404).send("Not found\n");
  }
  homeUpdateNonces.set(nonce, now);
  if (!homeUpdateRequest || homeUpdateRequest.until < now) return res.status(409).send("No update was asked for from Website Management.\n");
  console.log(`Home file server fetched its update (asked for by ${homeUpdateRequest.by})`);
  res.type("text/plain").send(buildHomeSetupScript({ secret, tunnel: "", tailscale: "" }));
});

app.post("/api/home-server/check", authenticateToken, requireRole("webmaster"), async (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!fileStore.remote) return res.json({ configured: false });
  const state = await checkHomeServerHealth();
  res.json({ configured: true, reachable: !state.offlineSince, offlineSince: state.offlineSince, lastError: state.lastError || null, health: state.health, lastReachableAt: state.lastReachableAt });
});

// Website Management -> Home Server Storage: how full the home server's
// drive is, and how much the photos and the maps take
app.get("/api/home-server/storage", authenticateToken, requireRole("webmaster"), async (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!fileStore.remote) {
    // no home server yet: the files are on this server
    const out = { configured: false, freeBytes: null, totalBytes: null, usage: null };
    try { const s = await fs.promises.statfs(CAVE_PICTURES_DIR); out.freeBytes = s.bavail * s.bsize; out.totalBytes = s.blocks * s.bsize; } catch { /* older Node */ }
    if (req.query.usage === "1") {
      try { out.usage = await fileStore.usage(); } catch (err) { out.usageError = String(err.message || err).slice(0, 300); }
    }
    return res.json(out);
  }
  let health;
  try {
    health = await fileStore.health();
  } catch (err) {
    return res.json({ configured: true, reachable: false, error: String(err.message || err).slice(0, 300) });
  }
  const out = { configured: true, reachable: true, freeBytes: health.freeBytes ?? null, totalBytes: health.totalBytes ?? null, usage: null, checkedAt: new Date().toISOString() };
  if (req.query.usage === "1") {
    try { out.usage = await fileStore.usage(); } catch (err) { out.usageError = String(err.message || err).slice(0, 300); }
  }
  res.json(out);
});

// ---- Home file server setup -----------------------------------------------
// Website Management -> Home File Server Setup makes a short code (valid 30
// minutes, 3 downloads); on the home server the webmaster then types just
//     curl -sLo setup.sh <site>/hs/<CODE> && sudo bash setup.sh
// (downloaded first: on Ubuntu 26.04 sudo doesn't pass the keyboard to a
// script that comes through a pipe, so its questions could never be answered)
// and gets file-server/install-home-server.sh with the shared key, the
// website's address, the Cloudflare tunnel token (and a Tailscale key) and
// the file server's code filled in - nothing long has to be typed there.
// The script carries the shared key, so the code is webmaster-only, needs a
// recently confirmed password, is short-lived and is logged.
const HOME_SETUP_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I/L
const HOME_SETUP_MS = 30 * 60 * 1000;
const HOME_SETUP_DOWNLOADS = 3;
const homeSetupCodes = new Map(); // code -> { by, expires, uses, secret, tunnel, tailscale }
let homeSetupMisses = 0;
let homeSetupNewSecret = null; // made here when the website has no key yet
const HOME_SETUP_FILES = ["attack-detect.js", "server.js", "signing.js", "virus-scan.js", "video-check.js", "map-files.js", "zip-unpack.js", "usage.js", "health-check.js", "package.json", "fcs-files.service", "fcs-health.service", "fcs-health.timer", "fcs-files.env.example", "README.md", "fcs-update.sh", "fcs-update.service", "fcs-update.path", "backup.js", "fcs-backup", "fcs-backup.service", "fcs-backup.path"];
const SETUP_TOKEN_RE = /^[A-Za-z0-9_\-+/=.]{20,4000}$/;

function homeSetupSecret() {
  const own = process.env.FILE_SERVER_SECRET;
  if (own && fileSigning.checkSecret(own)) return { secret: own, generated: false };
  if (!homeSetupNewSecret) homeSetupNewSecret = crypto.randomBytes(32).toString("hex");
  return { secret: homeSetupNewSecret, generated: true };
}
function buildHomeSetupScript(entry) {
  const dir = path.join(__dirname, "file-server");
  let script = fs.readFileSync(path.join(dir, "install-home-server.sh"), "utf8");
  // every value is checked to be plain characters, so none can end the quotes
  const quoted = (v) => { if (/['\\\n]/.test(v)) throw new Error("bad value"); return v; };
  script = script
    .replace("'@@SITE_ORIGIN@@'", `'${quoted(defaultSiteUrl())}'`)
    .replace("'@@SECRET@@'", `'${quoted(entry.secret)}'`)
    .replace("'@@TUNNEL_TOKEN@@'", `'${quoted(entry.tunnel || "")}'`)
    .replace("'@@TAILSCALE_KEY@@'", `'${quoted(entry.tailscale || "")}'`);
  const files = HOME_SETUP_FILES.map((f) => {
    // (attack-detect.js is shared with the website: lib/attack-detect.js)
    const b64 = fs.readFileSync(f === "attack-detect.js" ? path.join(__dirname, "lib", f) : path.join(dir, f)).toString("base64").replace(/.{1,76}/g, "$&\n");
    return `write_file ${f} <<'B64'\n${b64}B64`;
  }).join("\n") + "\nFILES_FROM_WEBSITE=1";
  return script.replace("#@@FILES@@", () => files);
}

app.post("/api/home-server/setup-code", authenticateToken, requireRole("webmaster"), requireNotReadOnly, requireRecentAuth, express.json(), (req, res) => {
  const body = req.body || {};
  const tunnel = typeof body.tunnelToken === "string" ? body.tunnelToken.trim().replace(/^.*service install\s+/, "") : "";
  const tailscale = typeof body.tailscaleKey === "string" ? body.tailscaleKey.trim() : "";
  if (tunnel && !SETUP_TOKEN_RE.test(tunnel)) return res.status(400).json({ error: "That doesn't look like a Cloudflare tunnel token. Copy the long code after 'cloudflared service install' (or the whole command)." });
  if (tailscale && !/^tskey-[A-Za-z0-9_-]{10,200}$/.test(tailscale)) return res.status(400).json({ error: "A Tailscale auth key starts with tskey-." });
  const now = Date.now();
  for (const [c, e] of homeSetupCodes) if (e.expires < now) homeSetupCodes.delete(c);
  let code;
  do { code = Array.from(crypto.randomBytes(6), (b) => HOME_SETUP_ALPHABET[b % HOME_SETUP_ALPHABET.length]).join(""); } while (homeSetupCodes.has(code));
  const { secret, generated } = homeSetupSecret();
  homeSetupCodes.set(code, { by: req.user.username, expires: now + HOME_SETUP_MS, uses: 0, secret, tunnel, tailscale });
  homeSetupMisses = 0;
  const site = defaultSiteUrl().replace(/^https?:\/\//, "");
  console.log(`Home file server setup code made by ${req.user.username} (tunnel token: ${tunnel ? "yes" : "no"}, Tailscale key: ${tailscale ? "yes" : "no"}, new shared key: ${generated ? "yes" : "no"})`);
  res.set("Cache-Control", "no-store");
  res.json({
    code,
    command: `curl -sLo setup.sh ${site}/hs/${code} && sudo bash setup.sh`,
    expiresAt: new Date(now + HOME_SETUP_MS).toISOString(),
    downloads: HOME_SETUP_DOWNLOADS,
    // Only when the website has no key yet: it goes in the website's .env
    newSecret: generated ? secret : null,
    fileServerUrl: process.env.FILE_SERVER_URL || `https://files.${defaultSiteUrl().replace(/^https?:\/\/(www\.)?/, "")}`,
    websiteReady: !generated && !!process.env.FILE_SERVER_URL,
  });
});

app.get("/hs/:code", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.type("text/plain");
  const code = String(req.params.code || "").toUpperCase();
  const entry = homeSetupCodes.get(code);
  if (!entry || entry.expires < Date.now() || entry.uses >= HOME_SETUP_DOWNLOADS) {
    // A few wrong guesses use up every code there is
    if (++homeSetupMisses >= 20) { homeSetupCodes.clear(); homeSetupMisses = 0; }
    recordSecurityEvent(req, [{ category: "probe", field: "address", sample: "/hs/ (home server setup) with a wrong or used-up code" }], undefined, { noSuspicion: true });
    return res.status(404).send("echo 'That setup code is wrong, used up or more than 30 minutes old. Make a new one in Website Management -> Home File Server Setup.'\n");
  }
  entry.uses++;
  let script;
  try { script = buildHomeSetupScript(entry); } catch (err) {
    console.error("Couldn't build the home server setup script:", err);
    return res.status(500).send("echo 'The website could not build the setup script. Tell the webmaster.'\n");
  }
  console.log(`Home file server setup script downloaded from ${req.ip} with ${entry.by}'s code (${entry.uses} of ${HOME_SETUP_DOWNLOADS})`);
  res.send(script);
});

if (fileStore.remote) {
  console.log(`✅ Photos and map files are on the file server at ${FILE_SERVER_URL}`);
} else {
  for (const dir of [caveMapsDir, geotiffDir, shapefilesDir, caveMapsCollectionDir]) {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  }
}

// The file server can be switched off or offline: say so plainly instead of
// a bare "failed"
function fileStoreError(res, err, fallback) {
  if (err instanceof FileStoreUnavailable) {
    console.error(err.message);
    return res.status(503).json({ error: "The photo and map server isn't reachable right now. Please try again later." });
  }
  console.error(fallback, err);
  return res.status(500).json({ error: fallback });
}

// For the photo/map URLs (/cave-pictures/..., /cave-maps/...) when the files
// are on the file server: the login was checked (and the download logged)
// by the middleware before this, so send the browser on to a short-lived
// signed link for that one file.
function sendToFileServer(area, prefix = "") {
  return (req, res) => {
    // ?download=1 asks for "save as a file" (a page can't do that itself for
    // a file on another address)
    const download = req.query.download === "1";
    let rel;
    try { rel = decodeURIComponent(req.path.replace(/^\/+/, "")); } catch { rel = null; }
    rel = rel && fileSigning.cleanPath(prefix + rel);
    if (!rel) return res.status(404).json({ error: "File not found" });
    res.set("Cache-Control", "no-store");
    // ?link=1: the signed link as JSON, for a page that reads the file with
    // fetch() (a browser won't let it follow the redirect to the file
    // server and still read the answer)
    if (req.query.link === "1") return res.json({ url: fileStore.linkFor(area, rel, { download }) });
    res.redirect(302, fileStore.linkFor(area, rel, { download }));
  };
}

// The SQLite hillshade tiles stay on this server (they're read tile by tile)
const sqliteHillshadesDir = path.join(
  __dirname,
  "cave-maps",
  "sqlite-hillshades"
);

// Ensure SQLite hillshades directory exists
if (!fs.existsSync(sqliteHillshadesDir)) {
  fs.mkdirSync(sqliteHillshadesDir, { recursive: true });
  console.log("✅ Created SQLite hillshades directory");
}

const isGeotiffName = (f) => /\.(tif|tiff)$/i.test(f);
// Scanned and drawn maps (the Cave Maps page): see file-server/map-files.js
const mapFiles = require("./file-server/map-files");
const zipUnpack = require("./file-server/zip-unpack");
const isCollectionName = (f) => mapFiles.SCANS.has(mapFiles.extOf(f)) || mapFiles.GEOTIFF.has(mapFiles.extOf(f));

// Shapefiles: one entry per map. A .zip wins; otherwise a .shp needs its
// .shx and .dbf beside it.
function groupShapefiles(files) {
  const names = new Set(files.map((f) => f.name));
  const bases = new Map();
  for (const f of files) {
    const ext = path.extname(f.name).toLowerCase();
    const base = f.name.slice(0, -ext.length);
    if (ext === ".zip") bases.set(base, f);
    else if (ext === ".shp" && !bases.has(base)) {
      if (names.has(`${base}.shx`) && names.has(`${base}.dbf`)) bases.set(base, f);
      else console.warn(`Incomplete shapefile: ${base}`);
    }
  }
  return bases;
}

// API endpoint to list available cave maps
app.get("/api/cave-maps/list", authenticateToken, async (req, res) => {
  try {
    const maps = [];
    const reviews = loadMapReviews();
    const hidden = (key) => mapHiddenFrom(req.user, key, reviews);
    for (const f of (await fileStore.list("maps", "geotiff")).filter((x) => isGeotiffName(x.name))) {
      if (hidden(`geotiff:${f.name}`)) continue;
      maps.push({
        pendingReview: !!reviews[`geotiff:${f.name}`],
        id: `geotiff_${f.name}`,
        name: f.name.replace(/\.(tif|tiff)$/i, ""),
        type: "geotiff",
        url: `/cave-maps/geotiff/${f.name}`,
        size: f.size,
        dateAdded: f.birthtime,
      });
    }
    for (const [base, f] of groupShapefiles(await fileStore.list("maps", "shapefiles"))) {
      if (hidden(`shapefile:${base}`)) continue;
      maps.push({
        pendingReview: !!reviews[`shapefile:${base}`],
        id: `shapefile_${base}`,
        name: base,
        type: "shapefile",
        url: `/cave-maps/shapefiles/${f.name}`,
        baseUrl: `/cave-maps/shapefiles/${base}`,
        size: f.size,
        dateAdded: f.birthtime,
      });
    }
    res.json(maps);
  } catch (error) {
    fileStoreError(res, error, "Failed to scan cave maps directory");
  }
});

// Which parts of a shapefile are there (the map layer loads them by name)
app.get("/api/cave-maps/validate/:type/:filename", authenticateToken, async (req, res) => {
  const { type } = req.params;
  // path.basename strips any directory components (e.g. "../../etc/passwd")
  const filename = path.basename(req.params.filename);

  if (type !== "shapefile") {
    return res
      .status(400)
      .json({ error: "Only shapefile validation supported" });
  }

  try {
    const baseName = filename.replace(/\.(shp|zip)$/i, "");
    if (mapHiddenFrom(req.user, `shapefile:${baseName}`)) return res.status(404).json({ error: "Shapefile not found" });
    const files = new Map((await fileStore.list("maps", "shapefiles")).map((f) => [f.name, f]));

    const zip = files.get(`${baseName}.zip`);
    if (zip) {
      return res.json({
        filename: baseName,
        isValid: true,
        isZip: true,
        files: { zip: { exists: true, size: zip.size } },
        urls: { zip: `/cave-maps/shapefiles/${baseName}.zip` },
      });
    }

    const status = {};
    const urls = {};
    for (const ext of ["shp", "shx", "dbf", "prj"]) {
      const f = files.get(`${baseName}.${ext}`);
      status[ext] = { exists: !!f, size: f ? f.size : 0 };
      urls[ext] = f ? `/cave-maps/shapefiles/${baseName}.${ext}` : null;
    }
    res.json({
      filename: baseName,
      isValid: status.shp.exists && status.shx.exists && status.dbf.exists,
      isZip: false,
      files: status,
      urls,
    });
  } catch (error) {
    // Logged, not sent: file system errors name folders on the server
    fileStoreError(res, error, "Could not check that shapefile.");
  }
});

// API endpoint to list the collection of scanned cave maps (cavemaps folder)
app.get("/api/cave-maps-collection/list", authenticateToken, async (req, res) => {
  try {
    const reviews = loadMapReviews();
    const links = loadMapLinks().links || {};
    const maps = (await fileStore.list("maps", "cavemaps"))
      .filter((f) => isCollectionName(f.name) && !mapHiddenFrom(req.user, `scan:${f.name}`, reviews))
      .map((f) => ({
        pendingReview: !!reviews[`scan:${f.name}`],
        caveId: links[`scan:${f.name}`] || "", // the cave it's paired with
        filename: f.name,
        name: f.name.replace(/\.[^/.]+$/, ""), // Remove extension
        url: `/cave-maps/cavemaps/${f.name}`,
        size: f.size,
        dateAdded: f.birthtime,
      }));
    res.json(maps);
  } catch (error) {
    fileStoreError(res, error, "Failed to scan cave maps collection directory");
  }
});

// API endpoint to download cave map from collection
app.get(
  "/api/cave-maps-collection/download/:filename",
  authenticateToken,
  requireLargeFilesEnabled,
  bulkGuard("maps", (req) => "collection/" + req.params.filename),
  async (req, res) => {
    const filename = path.basename(req.params.filename);
    const rel = fileSigning.cleanPath(`cavemaps/${filename}`);
    try {
      if (!rel || mapHiddenFrom(req.user, `scan:${filename}`) || !(await fileStore.stat("maps", rel))) {
        return res.status(404).json({ error: "Cave map file not found" });
      }
      logDownload(req, { kind: "map file", file: filename });
      if (fileStore.remote) {
        res.set("Cache-Control", "no-store");
        return res.redirect(302, fileStore.linkFor("maps", rel, { download: true }));
      }
      res.download(fileStore.pathFor("maps", rel));
    } catch (error) {
      fileStoreError(res, error, "Could not download that map.");
    }
  }
);

// Serve cave maps collection files. These are cave location maps and are
// exactly the kind of data this app must keep away from anyone who isn't
// logged in - so this, like every other cave-maps route, requires a token.
app.use(
  "/cave-maps-collection",
  authenticateToken,
  requireLargeFilesEnabled,
  bulkGuard("maps", (req) => "collection" + req.path),
  (req, res, next) => {
    let name;
    try { name = decodeURIComponent(req.path.replace(/^\/+/, "")); } catch { return next(); }
    if (mapHiddenFrom(req.user, `scan:${name}`)) return res.status(404).json({ error: "File not found" });
    next();
  },
  logFileDownloads("map file"),
  FILE_SERVER_URL ? sendToFileServer("maps", "cavemaps/") : express.static(caveMapsCollectionDir)
);

// Upload endpoint for cave maps. GeoTIFFs go to geotiff/, shapefile
// components (.shp/.shx/.dbf/...) to shapefiles/, matched by extension.
// Files arrive in a temporary folder on this server first, then move to
// their place here or on the file server.
const CAVE_MAP_EXTENSIONS = mapFiles.MAP_EXTENSIONS;
const UPLOAD_TMP_DIR = path.join(DATA_DIR, "upload-tmp");
// Videos are never stored: members are asked to put them on YouTube and
// link them in the narrative instead
const videoCheck = require("./file-server/video-check");
// Without the file server, photos are virus-scanned here if VIRUS_SCAN names
// a ClamAV command (with the file server, it scans them itself)
const localScanner = require("./file-server/virus-scan").createScanner({ command: process.env.VIRUS_SCAN || "off" });
fs.mkdirSync(UPLOAD_TMP_DIR, { recursive: true });
// Unlike narrative image uploads, the name can't be fully randomized: a
// shapefile is only complete when its .shp/.shx/.dbf/.prj share one base
// name. So the original name is kept, stripped of anything that isn't a
// safe filename character.
const caveMapFileName = mapFiles.safeName;
const caveMapFolder = mapFiles.folderFor;

const caveMapUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, UPLOAD_TMP_DIR),
    filename: (req, file, cb) => cb(null, `${Date.now()}-${crypto.randomBytes(8).toString("hex")}`),
  }),
  limits: { fileSize: 200 * 1024 * 1024, files: 20 }, // GeoTIFFs can be large
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (videoCheck.isVideoName(file.originalname) || videoCheck.isVideoType(file.mimetype)) return cb(new Error(videoCheck.VIDEO_MESSAGE));
    if (!CAVE_MAP_EXTENSIONS.has(ext)) {
      return cb(new Error(`Unsupported file type: ${ext || "(no extension)"}`));
    }
    cb(null, true);
  },
});

app.post(
  "/api/cave-maps/upload",
  authenticateToken,
  requireNotReadOnly,
  requireLargeFilesEnabled,
  (req, res, next) => {
    // Hiding "Upload Cave Maps" in Website Management is enforced here as
    // well as in the page, so a hidden tool can't still be used directly.
    if (req.user.role !== "webmaster" && (siteConfig.hiddenMapTools || []).includes("cave-map-upload")) {
      return res.status(403).json({ error: "Uploading cave maps is turned off right now." });
    }
    next();
  },
  (req, res) => {
    // With the file server, maps go straight there from the browser (see
    // /api/uploads/start) and never pass through this server
    if (fileStore.remote) {
      req.resume();
      return res.status(400).json({ error: "Maps are sent straight to the data server now. Please reload the page and try again." });
    }
    caveMapUpload.array("mapFiles", 20)(req, res, async (err) => {
      const uploaded = req.files || [];
      const extracted = []; // files unpacked from zips, waiting here
      const discard = () => Promise.all([...uploaded.map((f) => f.path), ...extracted].map((p) => fsp.unlink(p).catch(() => {})));
      if (err) {
        await discard();
        return res.status(400).json({ error: err.message || "Upload failed" });
      }
      if (uploaded.length === 0) {
        return res.status(400).json({ error: "No files uploaded" });
      }
      if (!mapUploadCave(req.body && req.body.caveId) && !mapBulkUpload(req)) {
        await discard();
        return res.status(400).json({ error: MAP_NEEDS_CAVE, needCave: true });
      }
      // Never silently replace a map that's already there; delete the old
      // one first to replace it. A zip of maps is unpacked into its files
      // (one shapefile's zip is kept whole); a .tif without map coordinates
      // is a scanned map, for the Cave Maps page.
      const skipped = [];
      let planned = [];
      try {
        for (const f of uploaded) {
          const name = caveMapFileName(f.originalname);
          if (/\.zip$/i.test(name)) {
            let plan;
            try { plan = mapFiles.planZip(await zipUnpack.listZip(f.path)); } catch (e) { skipped.push({ name, reason: `the zip couldn't be opened: ${e.message}` }); continue; }
            if (plan.keep) { planned.push({ f, name, rel: `shapefiles/${name}` }); continue; }
            skipped.push(...plan.skipped);
            for (const item of plan.items) {
              const tmp = path.join(UPLOAD_TMP_DIR, `${Date.now()}-${crypto.randomBytes(8).toString("hex")}`);
              try { await zipUnpack.extractEntry(f.path, item.entry, tmp); } catch (e) { skipped.push({ name: item.name, reason: e.message }); continue; }
              extracted.push(tmp);
              planned.push({ f: { path: tmp }, name: item.name, rel: item.rel });
            }
            continue;
          }
          planned.push({ f, name, rel: `${caveMapFolder(name)}/${name}` });
        }
        const checked = [];
        for (const item of planned) {
          const head = Buffer.alloc(16);
          const fh = await fsp.open(item.f.path, "r");
          try { await fh.read(head, 0, 16, 0); } finally { await fh.close(); }
          if (videoCheck.isVideoBytes(head)) { skipped.push({ name: item.name, reason: videoCheck.VIDEO_MESSAGE }); continue; }
          if (!mapFiles.contentLooksRight(item.name, head)) { skipped.push({ name: item.name, reason: "it isn't really the kind of file its name says" }); continue; }
          if (localScanner.enabled) {
            const scan = await localScanner.scan(item.f.path);
            if (!scan.clean) {
              if (scan.virus) recordSecurityEvent(req, [{ category: "virus", field: "file", sample: `${scan.virus} in a map from "${req.user.username}"` }], "The file was deleted, not stored", { urgent: true, noSuspicion: true });
              skipped.push({ name: item.name, reason: scan.virus ? `the virus scanner found ${scan.virus} in it` : scan.error });
              continue;
            }
          }
          if (item.rel.startsWith("geotiff/") && !(await mapFiles.tiffIsGeo(item.f.path))) item.rel = `cavemaps/${item.name}`;
          checked.push(item);
        }
        planned = checked;
        const zipsOnly = uploaded.every((f) => /\.zip$/i.test(f.originalname));
        if (!zipsOnly) {
          for (const { name, rel } of planned) {
            if (await fileStore.stat("maps", rel)) {
              await discard();
              return res.status(400).json({ error: `A map file named ${name} already exists. Delete it first if you want to replace it.` });
            }
          }
        } else {
          const fresh = [];
          for (const item of planned) {
            if (await fileStore.stat("maps", item.rel)) skipped.push({ name: item.name, reason: "a map file with that name is already on the site" });
            else fresh.push(item);
          }
          planned = fresh;
        }
        if (planned.length === 0) {
          await discard();
          return res.status(400).json({ error: skipped.length ? `Nothing was stored: ${skipped.slice(0, 3).map((x) => `${x.name} (${x.reason})`).join("; ")}` : "No cave map files found.", skipped });
        }
        const stored = [];
        for (const { f, name, rel } of planned) {
          try {
            await fileStore.write("maps", rel, { file: f.path });
          } catch (writeErr) {
            await discard();
            if (writeErr.code === "EEXIST") {
              return res.status(400).json({ error: `A map file named ${name} already exists. Delete it first if you want to replace it.` });
            }
            throw writeErr;
          }
          stored.push(name);
        }
        await discard();
        console.log(`Uploaded ${stored.length} cave map file(s) by ${req.user.username}${skipped.length ? `, ${skipped.length} skipped` : ""}`);
        // Optional: the cave these files are for (shown on its Cave Profile)
        const linkTo = typeof req.body.caveId === "string" ? req.body.caveId.trim().toUpperCase() : "";
        let linked = null;
        if (!isReviewer(req.user)) {
          const caveId = linkTo && isSafeRecordId(linkTo) && caveDatabase.some((c) => c.id === linkTo) ? linkTo : "";
          for (const { name, rel } of planned) recordUploadedMap(rel, name, req.user, caveId);
          return res.json({
            message: `Uploaded ${stored.length} file(s)${skipped.length ? `; ${skipped.length} skipped` : ""}. A webmaster or admin will review ${stored.length === 1 ? "it" : "them"} before other members can see ${stored.length === 1 ? "it" : "them"}.`,
            files: stored,
            skipped,
            pendingReview: true,
          });
        }
        if (linkTo && isSafeRecordId(linkTo) && caveDatabase.some((c) => c.id === linkTo)) {
          const data = loadMapLinks();
          for (const name of stored) {
            data.links[mapReviewKey(name)] = linkTo;
          }
          saveMapLinks(data);
          linked = linkTo;
        }
        res.json({
          message: `Uploaded ${stored.length} file(s) successfully${skipped.length ? `; ${skipped.length} skipped` : ""}.${linked ? ` Linked to cave ${linked}.` : ""}`,
          files: stored,
          skipped,
          linkedTo: linked,
        });
      } catch (error) {
        await discard();
        fileStoreError(res, error, "Upload failed");
      }
    });
  }
);

// Delete a cave map (a shapefile's parts all go together)
app.delete(
  "/api/cave-maps/:type/:filename",
  authenticateToken,
  requireRole("admin", "webmaster"),
  async (req, res) => {
    const { type } = req.params;
    const filename = path.basename(req.params.filename);

    if (!["geotiff", "shapefiles"].includes(type)) {
      return res.status(400).json({ error: "Invalid map type" });
    }

    try {
      forgetMapReview(type === "geotiff" ? `geotiff:${filename}` : `shapefile:${filename}`);
      if (type === "geotiff") {
        if (await fileStore.remove("maps", `geotiff/${filename}`)) {
          console.log(`Deleted GeoTIFF: ${filename}`);
          res.json({ message: "Map deleted successfully" });
        } else {
          res.status(404).json({ error: "Map file not found" });
        }
      } else {
        let deletedFiles = 0;
        for (const ext of [".shp", ".shx", ".dbf", ".prj", ".cpg", ".sbn", ".sbx", ".zip"]) {
          if (await fileStore.remove("maps", `shapefiles/${filename}${ext}`)) deletedFiles++;
        }
        if (deletedFiles > 0) {
          console.log(`Deleted shapefile: ${filename} (${deletedFiles} files)`);
          res.json({ message: "Shapefile deleted successfully" });
        } else {
          res.status(404).json({ error: "Shapefile not found" });
        }
      }
    } catch (error) {
      fileStoreError(res, error, "Failed to delete map");
    }
  }
);

// Serve cave map files (GeoTIFFs, shapefiles, scanned maps). Auth required -
// see comment on /cave-maps-collection above.
app.use(
  "/cave-maps",
  authenticateToken,
  requireLargeFilesEnabled,
  bulkGuard("maps", (req) => req.path),
  mapReviewGate,
  logFileDownloads("map file"),
  FILE_SERVER_URL ? sendToFileServer("maps") : express.static(caveMapsDir)
);

// Overridable so the test suite can point this at a throwaway directory
// instead of the real narratives/ folder.
const NARRATIVE_DIR = process.env.NARRATIVE_DIR
  ? path.resolve(process.env.NARRATIVE_DIR)
  : path.join(__dirname, "narratives");
if (!fs.existsSync(NARRATIVE_DIR)) fs.mkdirSync(NARRATIVE_DIR, { recursive: true });

// Save narrative
// Rich-text editor content allowed when saving a narrative. Deliberately
// leaves out <script>, event handler attributes (onerror=, onclick=, ...),
// javascript: URLs, etc. - anything not on this list is stripped rather than
// stored, which is what stops a malicious narrative from becoming a stored
// XSS payload served back to every member who later views it.
const NARRATIVE_SANITIZE_OPTIONS = {
  allowedTags: sanitizeHtml.defaults.allowedTags.concat([
    "img",
    "u",
    "span",
    "font",
    "ins",
    "video",
  ]),
  // Only the editor's own "ql-..." classes (alignment, indent, size): an
  // open class attribute would let a narrative borrow the site's own
  // classes (e.g. a full-screen overlay) to dress up fake page content.
  allowedClasses: { "*": ["ql-*"] },
  allowedAttributes: {
    "*": ["style", "class"],
    a: ["href", "name", "target", "rel"],
    img: ["src", "alt", "width", "height"],
    font: ["color", "size", "face"],
  },
  allowedSchemes: ["http", "https", "mailto"],
  // data: is for pasted pictures only, never for a link
  // Pictures are this site's own uploads (/cave-pictures/..., a relative
  // address) or pasted ones (data:), never an image on another website: that
  // site would see every member who opens the narrative, and the page's
  // security policy doesn't load outside images anyway
  allowedSchemesByTag: { img: ["data"] },
  allowProtocolRelative: false,
  // Every link opens safely: the page it opens can't reach back and redirect
  // the member's own tab (reverse tabnabbing), and isn't told where they came from
  transformTags: { a: sanitizeHtml.simpleTransform("a", { rel: "noopener noreferrer nofollow" }, true) },
  // Only the formatting the editor itself produces. An open "style"
  // attribute would let a narrative cover the page with its own content
  // (position/z-index), e.g. a fake login box, or load remote files.
  allowedStyles: {
    "*": {
      color: [/^#[0-9a-f]{3,8}$/i, /^rgba?\(\s*[\d.]+%?(\s*,\s*[\d.]+%?){2,3}\s*\)$/i, /^[a-z]{3,20}$/i],
      "background-color": [/^#[0-9a-f]{3,8}$/i, /^rgba?\(\s*[\d.]+%?(\s*,\s*[\d.]+%?){2,3}\s*\)$/i, /^[a-z]{3,20}$/i],
      "text-align": [/^(left|right|center|justify)$/i],
      "font-size": [/^\d{1,3}(\.\d+)?(px|pt|em|rem|%)$/i],
      "font-weight": [/^(normal|bold|[1-9]00)$/i],
      "font-style": [/^(normal|italic)$/i],
      "text-decoration": [/^(none|underline|line-through)$/i],
    },
    img: {
      width: [/^\d{1,4}(\.\d+)?(px|%)?$/i],
      height: [/^(auto|\d{1,4}(\.\d+)?(px|%)?)$/i],
      float: [/^(left|right|none)$/i],
      display: [/^(inline|block|inline-block)$/i],
      margin: [/^(auto|\d{1,3}(px|em)?)(\s+(auto|\d{1,3}(px|em)?)){0,3}$/i],
    },
  },
  allowVulnerableTags: false,
};

// Cave narrative IDs are cave record IDs (e.g. "F01001"); this is also used
// directly to build a filename on disk, so it's restricted to a safe
// charset - otherwise a value like "../../../../etc/cron.d/x" could write
// outside the narratives directory entirely.
function isSafeRecordId(id) {
  return typeof id === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(id);
}

// ---- Narrative photos: who uploaded what ------------------------------------
// A narrative's "images" list decides which photo files the author may
// delete (see /delete-narrative-image), so it can't be taken as sent. Each
// upload is recorded here against the uploading account's id, and
// /save-narrative only keeps entries for photos that account uploaded.
const IMAGE_OWNERS_FILE = path.join(DATA_DIR, "narrative-image-owners.json");

function loadImageOwners() {
  try {
    if (fs.existsSync(IMAGE_OWNERS_FILE)) {
      const data = JSON.parse(fs.readFileSync(IMAGE_OWNERS_FILE, "utf8"));
      if (isPlainObject(data)) return data;
    }
  } catch (err) {
    console.error("Error loading narrative image owners:", err);
  }
  return {};
}

function saveImageOwners(owners) {
  writeFileAtomicSync(IMAGE_OWNERS_FILE, JSON.stringify(owners, null, 2));
}

// ---- Members' photos wait for a reviewer ----------------------------------
// A photo uploaded by a member (not an admin or webmaster) is "pending" until
// a reviewer approves it in Pending Submissions. Until then only its
// uploader and reviewers see it; everyone else sees a "waiting for approval"
// picture in its place. Rejecting it deletes the file and takes it out of
// the narrative.
const PHOTO_REVIEWS_FILE = path.join(DATA_DIR, "photo-reviews.json");
const isReviewer = (user) => !!user && ["admin", "webmaster"].includes(user.role);
let photoReviewsCache = null;

function loadPhotoReviews() {
  if (photoReviewsCache) return photoReviewsCache;
  let data = {};
  try {
    if (fs.existsSync(PHOTO_REVIEWS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(PHOTO_REVIEWS_FILE, "utf8"));
      if (isPlainObject(parsed)) data = parsed;
    }
  } catch (err) {
    console.error("Error loading photo reviews:", err);
  }
  photoReviewsCache = data;
  return data;
}

function savePhotoReviews(data) {
  writeFileAtomicSync(PHOTO_REVIEWS_FILE, JSON.stringify(data, null, 2));
  photoReviewsCache = data;
}

// Records a newly stored photo: who uploaded it, and (for members) that it
// waits for review. Returns true if it's waiting. Safe to call twice.
function recordUploadedPhoto(filename, user) {
  let isNew = true;
  try {
    const owners = loadImageOwners();
    isNew = !owners[filename];
    owners[filename] = user.id;
    saveImageOwners(owners);
  } catch (err) {
    console.error("Failed to record narrative image owner:", err);
  }
  if (isReviewer(user)) return false;
  const reviews = loadPhotoReviews();
  if (isNew && !reviews[filename]) {
    savePhotoReviews({ ...reviews, [filename]: { uploader: user.username, userId: user.id, uploadedAt: new Date().toISOString() } });
  }
  return !!loadPhotoReviews()[filename];
}

// In front of /cave-pictures: a photo still waiting for review is only sent
// to its uploader and reviewers
function photoReviewGate(req, res, next) {
  let file;
  try { file = path.basename(decodeURIComponent(req.path)); } catch { return next(); }
  const pending = loadPhotoReviews()[file];
  if (pending && !isReviewer(req.user) && pending.userId !== req.user.id) {
    res.set("Cache-Control", "no-store");
    return res.redirect(302, "/images/photo-awaiting-approval.svg");
  }
  next();
}

// Which cave's narrative uses a photo (for the reviewer's list)
function caveUsingPhoto(file) {
  const needle = `/cave-pictures/${file}`;
  let names = [];
  try { names = fs.readdirSync(NARRATIVE_DIR).filter((f) => f.endsWith(".json") && f !== "deletion-log.json"); } catch { return null; }
  for (const f of names) {
    const hit = readNarrativeFile(path.join(NARRATIVE_DIR, f)).find((n) => n && (
      (Array.isArray(n.images) && n.images.some((img) => img && typeof img.url === "string" && img.url.includes(needle))) ||
      (typeof n.html === "string" && n.html.includes(needle))));
    if (hit) return { caveId: f.slice(0, -5), caveName: hit.name || "" };
  }
  return null;
}

// Takes a rejected photo out of every narrative that shows it
function removePhotoFromNarratives(file) {
  const needle = `/cave-pictures/${file}`;
  const imgTag = new RegExp(`<img[^>]*${needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^>]*>`, "g");
  let names = [];
  try { names = fs.readdirSync(NARRATIVE_DIR).filter((f) => f.endsWith(".json") && f !== "deletion-log.json"); } catch { return; }
  for (const f of names) {
    const full = path.join(NARRATIVE_DIR, f);
    const list = readNarrativeFile(full);
    let changed = false;
    for (const n of list) {
      if (!n) continue;
      if (Array.isArray(n.images)) {
        const kept = n.images.filter((img) => !(img && typeof img.url === "string" && img.url.includes(needle)));
        if (kept.length !== n.images.length) { n.images = kept; changed = true; }
      }
      if (typeof n.html === "string" && n.html.includes(needle)) { n.html = n.html.replace(imgTag, ""); changed = true; }
    }
    if (changed) writeFileAtomicSync(full, JSON.stringify(list, null, 2));
  }
}

app.get("/api/photo-reviews", authenticateToken, requireRole("admin", "webmaster"), (req, res) => {
  const reviews = loadPhotoReviews();
  const list = Object.entries(reviews).map(([file, r]) => ({
    file,
    url: `/cave-pictures/${file}`,
    uploader: r.uploader,
    uploadedAt: r.uploadedAt,
    ...(caveUsingPhoto(file) || { caveId: null, caveName: "" }),
  }));
  list.sort((a, b) => String(a.uploadedAt).localeCompare(String(b.uploadedAt)));
  res.json(list);
});

app.post("/api/photo-reviews/:file", authenticateToken, requireRole("admin", "webmaster"), async (req, res) => {
  const file = path.basename(String(req.params.file || ""));
  const reviews = loadPhotoReviews();
  const entry = reviews[file];
  if (!entry) return res.status(404).json({ error: "That photo isn't waiting for review." });
  const decision = req.body && req.body.decision;
  if (!["approve", "reject"].includes(decision)) return res.status(400).json({ error: "decision must be approve or reject." });
  if (decision === "reject") {
    try {
      await fileStore.remove("pictures", file);
    } catch (err) {
      return fileStoreError(res, err, "Couldn't delete the photo.");
    }
    removePhotoFromNarratives(file);
    const owners = loadImageOwners();
    if (owners[file]) { delete owners[file]; saveImageOwners(owners); }
  }
  const rest = { ...reviews };
  delete rest[file];
  savePhotoReviews(rest);
  console.log(`Photo ${file} from ${entry.uploader} ${decision === "approve" ? "approved" : "rejected and deleted"} by ${req.user.username}`);
  res.json({ ok: true, decision });
});

// ---- Renaming a photo (webmasters) ----
// Renames the stored file and every narrative's link to it (pictures,
// the text, and edit history), plus its uploader and review records.
function renamePhotoInNarratives(from, to) {
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`/cave-pictures/${esc(from)}(?![A-Za-z0-9._-])`, "g");
  let names = [];
  try { names = fs.readdirSync(NARRATIVE_DIR).filter((f) => f.endsWith(".json")); } catch { return 0; }
  let changed = 0;
  for (const f of names) {
    const full = path.join(NARRATIVE_DIR, f);
    let text;
    try { text = fs.readFileSync(full, "utf8"); } catch { continue; }
    if (!re.test(text)) continue;
    re.lastIndex = 0;
    writeFileAtomicSync(full, text.replace(re, `/cave-pictures/${to}`));
    changed++;
  }
  return changed;
}

app.post("/api/cave-pictures/rename", authenticateToken, requireRole("webmaster"), requireNotReadOnly, express.json(), async (req, res) => {
  const { file, name } = req.body || {};
  if (typeof file !== "string" || typeof name !== "string") return res.status(400).json({ error: "Give the photo and its new name." });
  const from = path.basename(file.split("?")[0]);
  if (!from || from !== file.split("?")[0].replace(/^.*\/cave-pictures\//, "")) return res.status(400).json({ error: "Bad photo name." });
  const ext = path.extname(from);
  const base = mapFiles.safeName(name.trim().replace(/\.[A-Za-z0-9]{2,5}$/, "")).replace(/[._-]+$/, "").slice(0, 150);
  if (!base || base === "_") return res.status(400).json({ error: "Type a new name (letters, numbers, - and _)." });
  const to = base + ext;
  if (to === from) return res.status(400).json({ error: "That's its name already." });
  try {
    if (!(await fileStore.stat("pictures", from))) return res.status(404).json({ error: "That photo isn't on the site any more." });
    await fileStore.rename("pictures", from, to);
  } catch (err) {
    if (err.code === "EEXIST") return res.status(409).json({ error: `There's already a photo named ${to}. Pick another name.` });
    if (err.code === "ENOENT") return res.status(404).json({ error: "That photo isn't on the site any more." });
    return fileStoreError(res, err, "Couldn't rename the photo.");
  }
  const narratives = renamePhotoInNarratives(from, to);
  const owners = loadImageOwners();
  if (owners[from] !== undefined) { owners[to] = owners[from]; delete owners[from]; saveImageOwners(owners); }
  const reviews = loadPhotoReviews();
  if (reviews[from]) { const rest = { ...reviews, [to]: reviews[from] }; delete rest[from]; savePhotoReviews(rest); }
  console.log(`Photo ${from} renamed to ${to} by ${req.user.username} (${narratives} narrative file(s) updated)`);
  res.json({ ok: true, file: to, url: `/cave-pictures/${to}`, message: `Renamed to ${to}.` });
});

// ---- Members' cave maps wait for a reviewer ------------------------------
// A map a member uploads is stored, but until an admin or webmaster approves
// it in Pending Submissions only its uploader and reviewers see it in the
// lists or can open it. Approving links it to the cave the member named;
// rejecting deletes its files. Keyed like map links: "geotiff:<file>" or
// "shapefile:<base name>" (a shapefile's parts arrive one by one).
const MAP_REVIEWS_FILE = path.join(DATA_DIR, "map-reviews.json");
let mapReviewsCache = null;
function loadMapReviews() {
  if (mapReviewsCache) return mapReviewsCache;
  let data = {};
  try {
    if (fs.existsSync(MAP_REVIEWS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(MAP_REVIEWS_FILE, "utf8"));
      if (isPlainObject(parsed)) data = parsed;
    }
  } catch (err) {
    console.error("Error loading map reviews:", err);
  }
  mapReviewsCache = data;
  return data;
}
function saveMapReviews(data) {
  writeFileAtomicSync(MAP_REVIEWS_FILE, JSON.stringify(data, null, 2));
  mapReviewsCache = data;
}
const mapReviewKey = mapFiles.mapKey;
function recordUploadedMap(rel, name, user, caveId) {
  const key = mapReviewKey(name);
  const reviews = loadMapReviews();
  const entry = reviews[key] || { uploader: user.username, userId: user.id, uploadedAt: new Date().toISOString(), caveId: "", files: [] };
  if (!entry.files.includes(rel)) entry.files.push(rel);
  if (caveId) entry.caveId = caveId;
  saveMapReviews({ ...reviews, [key]: entry });
}
function forgetMapReview(key) {
  const reviews = loadMapReviews();
  if (!reviews[key]) return;
  const rest = { ...reviews };
  delete rest[key];
  saveMapReviews(rest);
}
// Is this map still waiting for review, and not this person's to see?
function mapHiddenFrom(user, key, reviews = loadMapReviews()) {
  const entry = reviews[key];
  return !!entry && !isReviewer(user) && entry.userId !== (user && user.id);
}
// In front of /cave-maps: a map waiting for review only opens for its
// uploader and reviewers
function mapReviewGate(req, res, next) {
  let rel;
  try { rel = decodeURIComponent(req.path.replace(/^\/+/, "")); } catch { return next(); }
  const m = /^(geotiff|shapefiles|cavemaps)\/([^/]+)$/.exec(rel);
  if (m && mapHiddenFrom(req.user, mapReviewKey(m[2]))) return res.status(404).json({ error: "File not found" });
  next();
}

app.get("/api/map-reviews", authenticateToken, requireRole("admin", "webmaster"), (req, res) => {
  const list = Object.entries(loadMapReviews()).map(([key, r]) => {
    const kind = key.startsWith("geotiff:") ? "geotiff" : key.startsWith("scan:") ? "scan" : "shapefile";
    const name = key.slice(key.indexOf(":") + 1);
    const cave = r.caveId ? caveDatabase.find((c) => c.id === r.caveId) : null;
    const main = kind !== "shapefile" ? r.files[0] : (r.files.find((f) => /\.zip$/i.test(f)) || r.files.find((f) => /\.shp$/i.test(f)) || r.files[0]);
    return {
      key, kind, name,
      files: r.files.map((f) => path.basename(f)),
      url: main ? `/cave-maps/${main}` : null,
      uploader: r.uploader, uploadedAt: r.uploadedAt,
      caveId: r.caveId || null, caveName: cave ? cave.name || "" : "",
    };
  });
  list.sort((a, b) => String(a.uploadedAt).localeCompare(String(b.uploadedAt)));
  res.json(list);
});

app.post("/api/map-reviews/:key", authenticateToken, requireRole("admin", "webmaster"), requireNotReadOnly, async (req, res) => {
  const key = String(req.params.key || "");
  const reviews = loadMapReviews();
  const entry = Object.prototype.hasOwnProperty.call(reviews, key) ? reviews[key] : null;
  if (!entry) return res.status(404).json({ error: "That map isn't waiting for review." });
  const decision = req.body && req.body.decision;
  if (!["approve", "reject"].includes(decision)) return res.status(400).json({ error: "decision must be approve or reject." });
  if (decision === "reject") {
    try {
      for (const rel of entry.files) {
        const clean = fileSigning.cleanPath(rel);
        if (clean && /^(geotiff|shapefiles|cavemaps)\//.test(clean)) await fileStore.remove("maps", clean);
      }
    } catch (err) {
      return fileStoreError(res, err, "Couldn't delete the map.");
    }
    fileStore.invalidate("maps");
  } else if (entry.caveId && caveDatabase.some((c) => c.id === entry.caveId)) {
    const data = loadMapLinks();
    if (!data.links[key]) { data.links[key] = entry.caveId; saveMapLinks(data); }
  }
  forgetMapReview(key);
  console.log(`Cave map ${key} from ${entry.uploader} ${decision === "approve" ? "approved" : "rejected and deleted"} by ${req.user.username}`);
  res.json({ ok: true, decision });
});

// The photo's file name from a /cave-pictures/ URL, or null if the URL
// isn't one of this site's narrative photos.
function narrativeImageFilename(url) {
  if (typeof url !== "string" || url.length > 500) return null;
  const marker = "/cave-pictures/";
  const i = url.lastIndexOf(marker);
  if (i === -1) return null;
  const file = url.slice(i + marker.length).split(/[?#]/)[0];
  if (!file || file.startsWith(".") || /[\/\\<>"'\u0000-\u001f]/.test(file) || file.length > 200) return null;
  return file;
}

function readNarrativeFile(filePath) {
  try {
    const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (Array.isArray(data)) return data;
    if (data && data.user) return [data];
  } catch {
    // unreadable or malformed - treated as no narratives
  }
  return [];
}

// True if any narrative other than the ones `skip` returns true for uses
// this photo, in its images list or in its text.
function isImageUsedByAnotherNarrative(file, skip) {
  const needle = `/cave-pictures/${file}`;
  let files;
  try {
    files = fs.readdirSync(NARRATIVE_DIR).filter((f) => f.endsWith(".json") && f !== "deletion-log.json");
  } catch {
    return false;
  }
  return files.some((f) => {
    const caveId = f.slice(0, -5);
    return readNarrativeFile(path.join(NARRATIVE_DIR, f)).some((n) => {
      if (!n || skip(n, caveId)) return false;
      const inImages = Array.isArray(n.images) && n.images.some((img) => img && typeof img.url === "string" && img.url.includes(needle));
      return inImages || (typeof n.html === "string" && n.html.includes(needle));
    });
  });
}

// Reduces a client-sent images list to entries this account may attach:
// photos it uploaded, photos already on the narrative being edited, and
// (for photos uploaded before uploads were recorded) ones no other
// member's narrative uses. Anything else is dropped.
function sanitizeNarrativeImages(images, reqUser, alreadyAttached) {
  if (!Array.isArray(images)) return [];
  const owners = loadImageOwners();
  const kept = [];
  const seen = new Set();
  for (const entry of images.slice(0, 100)) {
    if (!isPlainObject(entry)) continue;
    const file = narrativeImageFilename(entry.url);
    if (!file || seen.has(file)) continue;
    const owner = owners[file];
    const allowed = owner
      ? owner === reqUser.id
      : alreadyAttached.has(file) || !isImageUsedByAnotherNarrative(file, (n) => n.user === reqUser.username);
    if (!allowed) continue;
    seen.add(file);
    kept.push({
      url: `/cave-pictures/${file}`,
      alt: typeof entry.alt === "string" ? entry.alt.slice(0, 300) : "",
      caption: typeof entry.caption === "string" ? entry.caption.slice(0, 300) : "",
    });
  }
  return kept;
}

app.post("/save-narrative", authenticateToken, requireNotReadOnly, narrativeLimiter, largeJson, (req, res) => {
  const { id, isEditing, originalTimestamp } = req.body;
  // The author is always the authenticated user, never a client-supplied
  // value - otherwise anyone could save a narrative "as" another member.
  const user = req.user.username;

  if (!id || !req.body.html) {
    return res.status(400).json({ error: "Missing required fields" });
  }
  if (!isSafeRecordId(id)) {
    return res.status(400).json({ error: "Invalid cave id" });
  }
  if (typeof req.body.html !== "string") {
    return res.status(400).json({ error: "Invalid narrative content" });
  }
  // The cave's name is shown in the narrative activity log, so it is kept
  // as plain text of a sensible length.
  if (req.body.name !== undefined && req.body.name !== null && (typeof req.body.name !== "string" || req.body.name.length > 200)) {
    return res.status(400).json({ error: "Invalid cave name" });
  }
  const name = sanitizeHtml(req.body.name || "", { allowedTags: [], allowedAttributes: {} }).trim();

  const html = sanitizeHtml(req.body.html, NARRATIVE_SANITIZE_OPTIONS);

  const filePath = path.join(NARRATIVE_DIR, `${id}.json`);

  // Read existing narratives for this cave
  let existingNarratives = [];
  if (fs.existsSync(filePath)) {
    try {
      const fileData = JSON.parse(fs.readFileSync(filePath, "utf8"));
      // Handle both old single narrative format and new array format
      if (Array.isArray(fileData)) {
        existingNarratives = fileData;
      } else if (fileData.user) {
        // Convert old single narrative to array format
        existingNarratives = [fileData];
      }
    } catch (e) {
      console.log("Could not read existing narratives, starting fresh");
    }
  }

  const timestamp = new Date().toISOString();

  if (isEditing && originalTimestamp) {
    // Find and update existing narrative
    const narrativeIndex = existingNarratives.findIndex(
      (n) => n.user === user && n.timestamp === originalTimestamp
    );

    if (narrativeIndex !== -1) {
      const previous = existingNarratives[narrativeIndex].images;
      const alreadyAttached = new Set(
        (Array.isArray(previous) ? previous : []).map((img) => narrativeImageFilename(img && img.url)).filter(Boolean)
      );
      existingNarratives[narrativeIndex] = {
        id,
        name,
        html,
        user,
        images: sanitizeNarrativeImages(req.body.images, req.user, alreadyAttached),
        timestamp: existingNarratives[narrativeIndex].timestamp, // Keep original timestamp
        lastModified: timestamp,
      };
    }
  } else {
    // Add new narrative
    const newNarrative = {
      id,
      name,
      html,
      user,
      images: sanitizeNarrativeImages(req.body.images, req.user, new Set()),
      timestamp: timestamp,
    };
    existingNarratives.push(newNarrative);
  }

  fs.writeFile(filePath, JSON.stringify(existingNarratives, null, 2), (err) => {
    if (err) {
      console.error("Error saving narrative:", err);
      return res.status(500).json({ error: "Failed to save narrative" });
    }

    console.log(`Narrative saved for cave ${id} by ${user}`);
    res.json({ success: true, message: "Narrative saved successfully" });
  });
});

// ---- Importing an old narrative file ---------------------------------------
// A webmaster can bring in narratives written before this site existed (e.g.
// the survey's Word "Narrative File"): the page reads the file and sends one
// entry per cave, each named the way the file names it ("FJK 224"). Each is
// matched to its cave whatever the zero-padding ("FJK 224" = FJK224 =
// FJK0224), added as a narrative, and marked with where it came from, so
// importing the same file again adds nothing twice. With preview set, nothing
// is saved: the reply says which entries match a cave, which are already in,
// and which match no cave, for the webmaster to check first. A number shared
// by lettered records (FJK0227a, FJK0227b) needs the webmaster to pick one:
// the entry then comes back with that cave's id.
function caveRefKey(ref) {
  const m = /^\s*([A-Za-z]{2,4})[\s_-]*0*(\d{1,6})[a-z]?\s*$/.exec(String(ref || ""));
  return m ? `${m[1].toUpperCase()}${m[2]}` : null;
}

function importedNarrativeHtml(text, source) {
  const esc = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const paras = String(text).split(/\n+/).map((t) => t.trim()).filter(Boolean);
  const body = paras.map((t) => `<p>${esc(t)}</p>`).join("");
  return body + (source ? `<p><em>Source: ${esc(source)}</em></p>` : "");
}

// Records from the survey's cave report carry the survey's old file number,
// not the site's id: those (with "name") are matched by name within their
// county, trying the record's other names and each cave's "also known as"
// names too. One that fits more than one cave, or only a cave of that name
// in another county, waits for the webmaster to pick.
const normCaveName = (s) => String(s || "").toLowerCase().replace(/&/g, " and ").replace(/['’`]/g, "")
  .replace(/[^a-z0-9]+/g, " ").replace(/^the /, "").trim();
const GENERIC_CAVE_WORDS = /\b(cave|caves|cavern|caverns|sink|sinks|sinkhole|spring|springs|hole|pit|the|no)\b/g;
const looseCaveName = (s) => normCaveName(s).replace(GENERIC_CAVE_WORDS, " ").replace(/\s+/g, " ").trim();
const COUNTY_TYPOS = { sumpter: "sumter", suywannee: "suwannee", layfayette: "lafayette", miamidade: "dade" };
const normCounty = (s) => {
  const k = String(s || "").toLowerCase().replace(/\bcounty\b/g, "").replace(/[^a-z]+/g, "");
  return COUNTY_TYPOS[k] || k;
};
// The report's county, as written: "Levy -ACSA" (a survey area after the
// dash), "Leon/Wakulla -WKP" or "Alachua/Columbia" (on a line), "Pasco???"
function reportCounties(s) {
  const plain = String(s || "").replace(/\s+-\s*[A-Z]{2,6}\b.*$/, "").replace(/-\s*[A-Z]{3,6}$/, "").replace(/\?/g, "");
  return plain.split(/[\/,&]|-(?=\s*[A-Z][a-z])/).map(normCounty).filter(Boolean);
}
// A cave's county name, whether the record holds the two-letter code
// ("AL") or the name ("Alachua"); older records only have it in the id
function caveCountyLabel(cave) {
  const code = resolveCaveStateAndCounty(cave).county;
  const fl = statesConfig.find((st) => st.code === "FL");
  const hit = fl && code ? fl.counties.find((c) => c.code === code) : null;
  return hit ? hit.name : String(cave.county || "");
}
const caveCountyName = (cave) => normCounty(caveCountyLabel(cave));
// A narrative's words, for spotting the same one twice: no tags, no
// "Source:" line, no case, spacing or punctuation
function narrativeWords(html) {
  return String(html || "").replace(/<p><em>Source:[\s\S]*?<\/em><\/p>/gi, " ").replace(/<[^>]+>/g, " ")
    .replace(/&[a-z#0-9]+;/gi, " ").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}
function isSameNarrative(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= 80 && long.includes(short);
}
// The cave report's survey fields, in the site's terms (the Edit Cave Data
// codes). Anything not clear-cut is left out rather than guessed.
function reportSurveyFields(survey) {
  if (!survey || typeof survey !== "object") return {};
  const str = (k) => (typeof survey[k] === "string" ? survey[k].trim() : "");
  const number = (v, max) => {
    const m = /^~?\s*(\d[\d,]*)\s*[-+~]?$/.exec(v);
    if (!m) return null;
    const n = Number(m[1].replace(/,/g, ""));
    return Number.isFinite(n) && n > 0 && n <= max ? String(n) : null;
  };
  const out = {};
  const fi = str("fieldIndic").toLowerCase();
  const fiCode = /spring/.test(fi) ? "X" : /^sink(hole)?$/.test(fi) ? "S" : /bluff/.test(fi) ? "B" : /quarry/.test(fi) ? "Q"
    : /hillside/.test(fi) ? "H" : /flat ground/.test(fi) ? "F" : /^(pond|lake|pool)$/.test(fi) ? "P" : "";
  if (fiCode) out.fieldIndication = fiCode;
  const rock = str("hostRock").toLowerCase();
  if (rock && !rock.includes("?") && rock.length < 60) {
    const has = (w) => rock.includes(w);
    const code = has("marianna") && has("crystal") ? "" : has("ocala") && has("crystal") ? "CR" : has("ocala") ? "OC"
      : has("crystal river") ? "CR" : has("marianna") ? "MA" : has("hawthorn") ? "HA" : has("suwannee") ? "SU" : has("chattahoochee") ? "CH" : "";
    if (code) out.geology = code;
  }
  const owner = { P: "Private", F: "Federal", S: "State", G: "Government" }[str("owner").toUpperCase()];
  if (owner && str("owner").length === 1) out.ownerInfo = owner;
  const len = number(str("length"), 1000000);
  if (len) out.overallLength = len;
  const relief = number(str("relief"), 1000);
  if (relief) { out.vertical = relief; out.verticalExtent = relief; }
  const elev = number(str("elevation"), 400);
  if (elev) out.elevation = elev;
  return out;
}
const SURVEY_FIELD_LABELS = { fieldIndication: "Field Indication", geology: "Geological Formation", ownerInfo: "Owner", overallLength: "Overall Length (ft)", vertical: "Vertical Extent (ft)", elevation: "Entrance Elevation (ft)" };
const isBlankField = (v) => v === undefined || v === null || String(v).trim() === "";
// Fills the cave's empty survey fields from a report record; returns what
// it filled (label -> value), changing nothing that already has a value.
function fillEmptySurveyFields(cave, survey) {
  const filled = {};
  const want = reportSurveyFields(survey);
  for (const [k, v] of Object.entries(want)) {
    if (k === "verticalExtent") continue; // goes with "vertical"
    if (k === "elevation") {
      const first = Array.isArray(cave.entrances) && cave.entrances[0] && typeof cave.entrances[0] === "object" ? cave.entrances[0] : null;
      if (!isBlankField(cave.elevation) || (first && !isBlankField(first.elevation))) continue;
      cave.elevation = v;
      if (first) first.elevation = v;
    } else if (k === "vertical") {
      if (!isBlankField(cave.vertical) || !isBlankField(cave.verticalExtent)) continue;
      cave.vertical = v; cave.verticalExtent = v;
    } else {
      if (!isBlankField(cave[k])) continue;
      cave[k] = v;
    }
    filled[SURVEY_FIELD_LABELS[k]] = v;
  }
  return filled;
}

function caveNameMatcher() {
  const caves = caveDatabase.filter((c) => c && isSafeRecordId(c.id) && c.name);
  const names = (c) => [c.name, ...(Array.isArray(c.alsoKnownAs) ? c.alsoKnownAs : [])].filter((x) => typeof x === "string");
  return (entry) => {
    const counties = new Set(reportCounties(entry.county));
    const tried = [entry.name, ...(Array.isArray(entry.aka) ? entry.aka : [])].filter((x) => typeof x === "string" && x.trim()).slice(0, 20);
    for (const norm of [normCaveName, looseCaveName]) {
      for (const want of tried.map(norm).filter(Boolean)) {
        const hits = caves.filter((c) => names(c).some((n) => norm(n) === want));
        const here = hits.filter((c) => counties.has(caveCountyName(c)));
        if (here.length) return { caves: here, sameCounty: true };
        if (hits.length && norm === normCaveName) return { caves: hits, sameCounty: false };
      }
    }
    return { caves: [], sameCounty: false };
  };
}

app.post("/api/narratives/import", authenticateToken, requireRole("webmaster"), requireNotReadOnly, largeJson, async (req, res) => {
  const { entries, preview } = req.body || {};
  const source = typeof req.body.source === "string" ? req.body.source.trim().slice(0, 200) : "";
  if (!Array.isArray(entries) || !entries.length || entries.length > 5000) {
    return res.status(400).json({ error: "No narratives to import." });
  }
  if (!source) return res.status(400).json({ error: "Say where these narratives came from." });

  const byKey = new Map(); // "FJK227" -> every cave record with that number
  for (const cave of caveDatabase) {
    const key = cave && isSafeRecordId(cave.id) && caveRefKey(cave.id);
    if (!key) continue;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(cave);
  }

  const matchByName = caveNameMatcher();
  const result = { matched: [], already: [], unmatched: [], choose: [], empty: [], filled: [] };
  // survey fields go into a copy of the database, saved once at the end
  const caveCopies = new Map(); // id -> copy of the record
  const fillFrom = (ref, cave, survey) => {
    if (!survey) return;
    const copy = caveCopies.get(cave.id) || JSON.parse(JSON.stringify(cave));
    const filled = fillEmptySurveyFields(copy, survey);
    if (!Object.keys(filled).length) return;
    caveCopies.set(cave.id, copy);
    result.filled.push({ ref, id: cave.id, name: cave.name || "", fields: filled });
  };
  const toWrite = new Map(); // cave id -> narratives list
  const timestamp = new Date().toISOString();
  for (const entry of entries) {
    const ref = entry && typeof entry.ref === "string" ? entry.ref.trim().slice(0, 120) : "";
    const text = entry && typeof entry.text === "string" ? entry.text.trim().slice(0, 50000) : "";
    const byName = !!entry && typeof entry.name === "string" && !!entry.name.trim();
    // (a report record with no narrative can still fill survey fields)
    if (!text && !(byName && entry.survey)) { result.empty.push(ref); continue; }
    let candidates, otherCounty = false;
    if (byName) {
      const m = matchByName({ name: entry.name.slice(0, 200), county: typeof entry.county === "string" ? entry.county.slice(0, 60) : "", aka: entry.aka });
      candidates = m.caves;
      otherCounty = candidates.length > 0 && !m.sameCounty;
    } else {
      candidates = byKey.get(caveRefKey(ref)) || [];
    }
    if (!candidates.length) {
      result.unmatched.push({ ref, preview: text.slice(0, 120), ...(byName ? { county: String(entry.county || "").slice(0, 60) } : {}) });
      continue;
    }
    let cave = candidates.length === 1 && !otherCounty ? candidates[0] : null;
    if (typeof entry.id === "string") cave = candidates.find((c) => c.id === entry.id) || null;
    if (!cave) {
      result.choose.push({
        ref, preview: text.slice(0, 120),
        reason: otherCounty ? `No cave of this name in ${String(entry.county || "its").slice(0, 60)} County; ${candidates.length === 1 ? "one is" : "these are"} in another county` : byName ? "More than one cave has this name" : "This number has more than one record",
        candidates: candidates.slice(0, 20).map((c) => ({ id: c.id, name: c.name || "", county: caveCountyLabel(c) ? `${caveCountyLabel(c)} County` : "" })),
      });
      continue;
    }

    if (byName) fillFrom(ref, cave, entry.survey);
    if (!text) { result.empty.push(ref); continue; }
    const importKey = crypto.createHash("sha256").update(source + "\n" + text).digest("hex").slice(0, 32);
    let list = toWrite.get(cave.id);
    if (!list) {
      list = [];
      const filePath = path.join(NARRATIVE_DIR, `${cave.id}.json`);
      try {
        const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
        list = Array.isArray(data) ? data : data && data.user ? [data] : [];
      } catch { list = []; }
      toWrite.set(cave.id, list);
    }
    // already there: imported before, or the same words in any narrative
    // the cave has (another person's different narrative is still added)
    const words = narrativeWords(importedNarrativeHtml(text, ""));
    if (list.some((n) => n && (n.importKey === importKey || isSameNarrative(narrativeWords(n.html), words)))) {
      result.already.push({ ref, id: cave.id, name: cave.name || "" });
      continue;
    }
    list.push({
      id: cave.id,
      name: String(cave.name || "").slice(0, 200),
      html: sanitizeHtml(importedNarrativeHtml(text, source), NARRATIVE_SANITIZE_OPTIONS),
      user: req.user.username,
      images: [],
      timestamp,
      importedFrom: source,
      importKey,
    });
    list.changed = true;
    result.matched.push({ ref, id: cave.id, name: cave.name || "" });
  }

  if (!preview) {
    for (const [id, list] of toWrite) {
      if (!list.changed) continue;
      try {
        // (JSON.stringify leaves out the array's "changed" marker)
        writeFileAtomicSync(path.join(NARRATIVE_DIR, `${id}.json`), JSON.stringify(list, null, 2));
      } catch (err) {
        console.error(`Narrative import: could not save ${id}:`, err.message);
        return res.status(500).json({ error: `Could not save the narratives for ${id}. Those before it were saved; importing again finishes the rest.` });
      }
    }
    if (caveCopies.size) {
      // only empty fields were filled; the database is backed up first and
      // this can be undone from Backups & Recovery like any other change
      const caves = caveDatabase.map((c) => (c && caveCopies.has(c.id) ? caveCopies.get(c.id) : c));
      try {
        await persistCaveDatabase(caves, { what: `Filled empty survey fields of ${caveCopies.size} cave${caveCopies.size === 1 ? "" : "s"} from ${source}`, by: req.user.username });
      } catch (err) {
        console.error("Narrative import: could not save the survey fields:", err);
        return res.status(500).json({ error: "The narratives were saved, but the survey fields couldn't be. Importing again fills them." });
      }
    }
    console.log(`Narrative import by ${req.user.username}: ${result.matched.length} added, ${result.already.length} already in, ${result.unmatched.length} unmatched, ${result.filled.length} cave(s) given survey fields`);
  }
  res.json({ preview: !!preview, source, ...result });
});

// ---- Importing a batch of photos into cave narratives -----------------------
// Website Management > Import Photos (httpdocs/js/photo-import.js). The
// photos come from a collection named by the survey's file numbers
// ("0341-R01-P03.jpg"); the cave report says which cave each file number
// is (name and county), and that's matched to the database like the
// narrative import does. The browser uploads each photo to the data server
// itself, then this adds the uploaded photos to the cave's narrative: the
// one imported from that same report entry when there is one, otherwise a
// narrative of its own ("Photos from <source>"). A photo already added
// (same file name from the same source) is never added twice.
const PHOTO_IMPORT_NAME = /^[^/\\]{1,200}$/;
function loadNarrativeList(caveId) {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(NARRATIVE_DIR, `${caveId}.json`), "utf8"));
    return Array.isArray(data) ? data : data && data.user ? [data] : [];
  } catch {
    return [];
  }
}
// File names from this source already in the cave's narratives
function importedPhotoNames(list, source) {
  const out = new Set();
  for (const n of list) for (const im of (n && Array.isArray(n.images) ? n.images : [])) {
    if (im && im.importedFrom === source && typeof im.importName === "string") out.add(im.importName);
  }
  return out;
}

// Which cave already has each narrative (by its words): the narrative
// import put each report entry on a cave - matched, or picked by the
// webmaster - so a photo's report entry finds the same cave through it.
// Also which photos from this source are already in a narrative (any
// cave's: a group picked by hand last time is done too).
function narrativeWordsIndex(source) {
  const index = new Map(); // words -> Set of cave ids
  const imported = new Map(); // photo file name -> cave id
  index.imported = imported;
  let files = [];
  try { files = fs.readdirSync(NARRATIVE_DIR); } catch { return index; }
  for (const f of files) {
    const id = f.endsWith(".json") ? f.slice(0, -5) : "";
    if (!isSafeRecordId(id)) continue;
    for (const n of loadNarrativeList(id)) {
      for (const im of (n && Array.isArray(n.images) ? n.images : [])) {
        if (im && im.importedFrom === source && typeof im.importName === "string" && !imported.has(im.importName)) imported.set(im.importName, id);
      }
      if (!n || typeof n.html !== "string") continue;
      const w = narrativeWords(n.html);
      if (w.length < 40) continue;
      if (!index.has(w)) index.set(w, new Set());
      index.get(w).add(id);
    }
  }
  return index;
}
// How alike two cave names are, 0-1, ignoring "cave", "sink", "the" and the
// like (letter pairs in common), so "Seven Chimneys Cave" finds "7 Chimney Cave"
// only when the numbers are words too - close spellings, not meanings.
function caveNameLikeness(a, b) {
  const pairs = (t) => { const x = looseCaveName(t).replace(/\s+/g, " "); const out = []; for (let i = 0; i < x.length - 1; i++) out.push(x.slice(i, i + 2)); return out; };
  const pa = pairs(a), pb = pairs(b);
  if (!pa.length || !pb.length) return normCaveName(a) === normCaveName(b) ? 1 : 0;
  const counts = new Map();
  for (const x of pb) counts.set(x, (counts.get(x) || 0) + 1);
  let same = 0;
  for (const x of pa) { const c = counts.get(x) || 0; if (c) { same++; counts.set(x, c - 1); } }
  return (2 * same) / (pa.length + pb.length);
}

app.post("/api/narratives/photo-import/preview", authenticateToken, requireRole("webmaster"), largeJson, (req, res) => {
  const { groups } = req.body || {};
  const source = typeof req.body.source === "string" ? req.body.source.trim().slice(0, 200) : "";
  if (!source) return res.status(400).json({ error: "Say where these photos came from." });
  if (!Array.isArray(groups) || !groups.length || groups.length > 3000) return res.status(400).json({ error: "No photos to import." });
  const matchByName = caveNameMatcher();
  const byWords = narrativeWordsIndex(source);
  const doneAt = byWords.imported;
  const named = caveDatabase.filter((c) => c && isSafeRecordId(c.id) && c.name);
  const out = [];
  for (const g of groups) {
    const key = g && typeof g.key === "string" ? g.key.slice(0, 200) : "";
    const files = Array.isArray(g && g.files) ? g.files.filter((f) => typeof f === "string" && PHOTO_IMPORT_NAME.test(f)).slice(0, 2000) : [];
    if (!key || !files.length) continue;
    const row = { key, files: files.length };
    // every photo already in from an earlier run: nothing left to do
    const done = files.filter((f) => doneAt.has(f));
    if (done.length) row.already = done;
    if (done.length === files.length) {
      const id = doneAt.get(files[0]);
      const cave = caveDatabase.find((c) => c && c.id === id);
      row.done = true;
      if (cave) row.doneCave = { id: cave.id, name: String(cave.name || "") };
      out.push(row);
      continue;
    }
    let candidates = [], otherCounty = false;
    const reportWords = typeof g.text === "string" && g.text.trim() ? narrativeWords(importedNarrativeHtml(g.text.slice(0, 50000), "")) : "";
    const viaNarrative = reportWords ? [...(byWords.get(reportWords) || [])].map((id) => caveDatabase.find((c) => c && c.id === id)).filter(Boolean) : [];
    if (typeof g.caveId === "string" && g.caveId) {
      const cave = caveDatabase.find((c) => c && c.id === g.caveId);
      if (cave) candidates = [cave];
    } else if (viaNarrative.length === 1) {
      candidates = viaNarrative;
    } else if (typeof g.name === "string" && g.name.trim()) {
      const m = matchByName({ name: g.name.slice(0, 200), county: typeof g.county === "string" ? g.county.slice(0, 60) : "", aka: g.aka });
      candidates = m.caves;
      otherCounty = candidates.length > 0 && !m.sameCounty;
    }
    const label = (c) => ({ id: c.id, name: String(c.name || ""), county: caveCountyLabel(c) ? `${caveCountyLabel(c)} County` : "" });
    if (candidates.length === 1 && !otherCounty) {
      const cave = candidates[0];
      const list = loadNarrativeList(cave.id);
      const done = importedPhotoNames(list, source);
      const words = typeof g.text === "string" && g.text.trim() ? narrativeWords(importedNarrativeHtml(g.text.slice(0, 50000), "")) : null;
      const fromReport = words ? list.find((n) => n && typeof n.html === "string" && isSameNarrative(narrativeWords(n.html), words)) : null;
      row.cave = label(cave);
      row.already = files.filter((f) => done.has(f) || doneAt.has(f));
      row.into = fromReport ? "report" : list.some((n) => n && n.photoImport === source) ? "photos" : "new";
    } else if (typeof g.name === "string" && g.name.trim()) {
      // close spellings, best first; the county's own caves ahead of others
      const counties = new Set(reportCounties(g.county));
      const tried = [g.name, ...(Array.isArray(g.aka) ? g.aka : [])].filter((x) => typeof x === "string" && x.trim()).slice(0, 10);
      const scored = named.map((c) => {
        const names = [c.name, ...(Array.isArray(c.alsoKnownAs) ? c.alsoKnownAs : [])].filter((x) => typeof x === "string");
        let best = 0, prefix = false;
        for (const t of tried) for (const n of names) {
          best = Math.max(best, caveNameLikeness(t, n));
          // a name cut short in the database ("Seven Wells Comple")
          const a = normCaveName(n), b = normCaveName(t);
          if (a.length >= 10 && b.length > a.length && b.startsWith(a)) prefix = true;
          // one name is the other with a word added ("Example Hill Cave",
          // "Example Hill Pool Cave"): two or more real words in common
          const wa = looseCaveName(n).split(" ").filter(Boolean), wb = looseCaveName(t).split(" ").filter(Boolean);
          const [few, many] = wa.length <= wb.length ? [wa, wb] : [wb, wa];
          if (few.length >= 2 && few.every((w) => many.includes(w))) prefix = true;
        }
        return { c, score: prefix ? Math.max(best, 0.9) : best, prefix, here: counties.has(caveCountyName(c)) };
      }).filter((x) => x.score >= 0.6 && (x.here || x.score >= 0.85));
      scored.sort((a, b) => (b.here - a.here) || (b.prefix - a.prefix) || (b.score - a.score));
      const exact = new Set(candidates.map((c) => c.id));
      const list = [...candidates, ...viaNarrative, ...scored.map((x) => x.c)].filter((c, i, all) => all.findIndex((o) => o.id === c.id) === i).slice(0, 10);
      if (list.length) {
        row.choose = list.map(label);
        const top = scored[0], next = scored[1];
        // filled in only when it's clearly the one, and never a cave in
        // another county (the same name often belongs to several springs)
        if (!candidates.length && top && top.here && top.score >= 0.85 && !(next && next.here && next.prefix === top.prefix && next.score > top.score - 0.1)) row.pick = top.c.id;
        row.reason = candidates.length > 1 ? "More than one cave has this name"
          : candidates.length === 1 && otherCounty ? `Only a cave of this name in another county`
          : exact.size ? "" : row.pick ? "Closest name in its county - check it" : "No cave by this exact name; closest names";
      }
    }
    out.push(row);
  }
  res.set("Cache-Control", "no-store").json({ source, groups: out });
});

app.post("/api/narratives/photo-import/attach", authenticateToken, requireRole("webmaster"), requireNotReadOnly, express.json({ limit: "1mb" }), (req, res) => {
  const { caveId, photos } = req.body || {};
  const source = typeof req.body.source === "string" ? req.body.source.trim().slice(0, 200) : "";
  const text = typeof req.body.text === "string" ? req.body.text.slice(0, 50000) : "";
  if (!source) return res.status(400).json({ error: "Say where these photos came from." });
  if (!isSafeRecordId(caveId)) return res.status(400).json({ error: "Pick a cave." });
  const cave = caveDatabase.find((c) => c && c.id === caveId);
  if (!cave) return res.status(404).json({ error: "That cave isn't in the database." });
  const clean = (Array.isArray(photos) ? photos : []).slice(0, 500).filter((p) => p && typeof p.url === "string" && /^\/cave-pictures\/[A-Za-z0-9._-]{1,200}$/.test(p.url) && typeof p.name === "string" && PHOTO_IMPORT_NAME.test(p.name));
  if (!clean.length) return res.status(400).json({ error: "No photos to add." });
  const list = loadNarrativeList(caveId);
  const done = importedPhotoNames(list, source);
  const fresh = clean.filter((p) => !done.has(p.name));
  if (!fresh.length) return res.json({ ok: true, added: 0, skipped: clean.length });
  // the narrative imported from the same report entry, else this source's photo narrative, else a new one
  const words = text.trim() ? narrativeWords(importedNarrativeHtml(text, "")) : null;
  let target = words ? list.find((n) => n && typeof n.html === "string" && isSameNarrative(narrativeWords(n.html), words)) : null;
  if (!target) target = list.find((n) => n && n.photoImport === source) || null;
  if (!target) {
    target = {
      id: cave.id,
      name: String(cave.name || "").slice(0, 200),
      html: sanitizeHtml(importedNarrativeHtml(`Photos from ${source}.`, ""), NARRATIVE_SANITIZE_OPTIONS),
      user: req.user.username,
      images: [],
      timestamp: new Date().toISOString(),
      importedFrom: source,
      photoImport: source,
    };
    list.push(target);
  }
  if (!Array.isArray(target.images)) target.images = [];
  for (const p of fresh) {
    target.images.push({ url: p.url, alt: p.name.replace(/\.[^.]+$/, "").slice(0, 200), importName: p.name, importedFrom: source });
  }
  try {
    writeFileAtomicSync(path.join(NARRATIVE_DIR, `${caveId}.json`), JSON.stringify(list, null, 2));
  } catch (err) {
    console.error(`Photo import: could not save ${caveId}:`, err.message);
    return res.status(500).json({ error: `Could not save the narrative for ${caveId}.` });
  }
  console.log(`Photo import by ${req.user.username}: ${fresh.length} photo(s) added to ${caveId}`);
  res.json({ ok: true, added: fresh.length, skipped: clean.length - fresh.length });
});

// ---- Adding caves from an old index ----------------------------------------
// A webmaster can add caves listed in an older survey index (e.g. the 2004
// Florida Cave Survey Index, read from its scanned pages into a JSON file)
// that the database doesn't have yet. Only missing caves are added: a cave
// whose number is already in the database - however it is padded or
// lettered (FJK41 = FJK0041 = FJK0041a) - is skipped and left exactly as it
// is. So is one whose name (or an "also known as" name) is the same as, or
// close to, a cave or entrance already in that county, unless the webmaster
// ticks it to add anyway (addAnyway: its refs). Once the webmaster has
// picked from the preview, "only" lists the caves they chose, and nothing
// else in the file is added. Every cave must have
// coordinates in Florida; one without is refused.
// With preview set, nothing is saved: the reply lists what would be added
// and what is skipped, for the webmaster to check first.
const IMPORT_TEXT_LIMITS = {
  name: 200, notes: 10000, township: 6, range: 6, section: 3, sectionPart: 2, subPart: 2,
  usgsQuad: 12, topoSymbol: 2, ownership: 4, entryStatus: 4, entranceType: 2, fieldIndication: 2,
  locationInfo: 2, mapType: 2, mapStatus: 2, topoProvince: 2, locationAccuracy: 4, reporter: 10, date: 6,
};
const IMPORT_MEASURES = [["elevation"], ["overallLength"], ["length", "caveLength"], ["vertical", "verticalExtent"], ["waterDepth", "water", "maxWaterDepth"], ["pitch", "deepestPitch"]];
function importText(v, max) {
  if (typeof v !== "string" && typeof v !== "number") return undefined;
  const t = String(v).replace(/[\u0000-\u001f<>]/g, (c) => (c === "\n" ? "\n" : "")).trim().slice(0, max);
  return t || undefined;
}
function importCoord(v, lo, hi) {
  const n = typeof v === "number" ? v : Number.NaN;
  return Number.isFinite(n) && n >= lo && n <= hi ? Math.round(n * 1e6) / 1e6 : undefined;
}
function importLetters(v) {
  const t = typeof v === "string" ? v.toUpperCase().replace(/[^A-Z]/g, "") : Array.isArray(v) ? v.join("").toUpperCase().replace(/[^A-Z]/g, "") : "";
  return t ? [...new Set(t.slice(0, 10))] : undefined;
}
function importedCave(src, id, county, source, username) {
  const lat = importCoord(src.latitude, 24.3, 31.1);
  const lng = importCoord(src.longitude, -87.7, -79.8);
  if (lat === undefined || lng === undefined) return null;
  const cave = { id, state: "FL", county, latitude: lat, longitude: lng, lat, lng };
  for (const [k, max] of Object.entries(IMPORT_TEXT_LIMITS)) {
    const v = importText(src[k], max);
    if (v !== undefined) cave[k] = v;
  }
  if (!cave.name) return null;
  if (cave.reporter) cave.reporterNSS = cave.reporter;
  if (cave.date) cave.dateYYMM = cave.date;
  for (const group of IMPORT_MEASURES) {
    const v = importText(src[group[0]], 12);
    if (v !== undefined && /^\d{1,6}$/.test(v)) for (const k of group) cave[k] = v;
  }
  const equipment = importLetters(src.equipment);
  if (equipment) cave.equipment = equipment;
  const exploration = importLetters(src.exploration);
  if (exploration) cave.exploration = exploration;
  cave.entrances = (Array.isArray(src.entrances) ? src.entrances.slice(0, 60) : [])
    .filter(isPlainObject)
    .map((e) => {
      const out = { name: importText(e.name, 200) || cave.name };
      for (const k of ["entranceType", "fieldIndication", "entryStatus", "locationAccuracy"]) {
        const v = importText(e[k], 4);
        if (v !== undefined) out[k] = v;
      }
      const el = importText(e.elevation, 12);
      if (el && /^\d{1,6}$/.test(el)) out.elevation = el;
      out.latitude = importCoord(e.latitude, 24.3, 31.1) ?? null;
      out.longitude = importCoord(e.longitude, -87.7, -79.8) ?? null;
      return out;
    });
  const note = `Added from ${source}.`;
  cave.notes = cave.notes ? `${cave.notes}\n${note}` : note;
  const now = new Date().toISOString();
  Object.assign(cave, { createdDate: now, createdBy: username, lastUpdated: now, updatedBy: username });
  return cave;
}

// Names are compared the way a person would: case, spacing and punctuation
// don't matter ("AIRRAID PIT" = "Air Raid Pit"), common abbreviations are
// spelled out (SPG = SPRING), and a leading or trailing "The" is dropped.
const CAVE_NAME_WORDS = { SPG: "SPRING", SPGS: "SPRINGS", SPRG: "SPRING", SPRGS: "SPRINGS", MT: "MOUNT", ST: "SAINT", SH: "SINKHOLE", CN: "CAVERN", CY: "CANYON", HOL: "HOLLOW", NTRL: "NATURAL", BRG: "BRIDGE", RDG: "RIDGE", ENT: "ENTRANCE", NO: "NUMBER", NR: "NUMBER" };
function caveNameKey(name) {
  const words = String(name || "").toUpperCase().replace(/&/g, " AND ").replace(/['’`]/g, "").split(/[^A-Z0-9#]+/).filter(Boolean)
    .map((w) => CAVE_NAME_WORDS[w] || w);
  if (words[0] === "THE") words.shift();
  if (words[words.length - 1] === "THE") words.pop();
  return words.join("");
}
function nameSimilarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const m = a.length, n = b.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return 1 - prev[n] / Math.max(m, n);
}
// Names differing only in a number ("Unnamed Cave #158" / "#159") are
// different caves, never "similar"
function digitsOf(key) { return (key.match(/\d+/g) || []).join(","); }

app.post("/api/caves/import-missing", authenticateToken, requireRole("webmaster"), requireNotReadOnly, largeJson, (req, res) => {
  const { caves: incoming, preview } = req.body || {};
  const source = typeof req.body.source === "string" ? req.body.source.trim().slice(0, 200) : "";
  if (!Array.isArray(incoming) || !incoming.length || incoming.length > 10000) {
    return res.status(400).json({ error: "No caves to add." });
  }
  if (!source) return res.status(400).json({ error: "Say where these caves came from." });
  const florida = statesConfig.find((st) => st.code === "FL");
  const countyCodes = new Set(florida ? florida.counties.map((c) => c.code) : []);
  const prefix = getCaveIdPrefix("FL");

  const caves = loadCaveDatabaseFromDisk();
  const existing = new Map();
  const namesByCounty = new Map(); // county -> [{ key, cave, label }]
  const addName = (county, label, cave) => {
    const key = caveNameKey(label);
    if (!county || key.length < 3) return;
    if (!namesByCounty.has(county)) namesByCounty.set(county, []);
    namesByCounty.get(county).push({ key, cave, label: String(label) });
  };
  for (const c of caves) {
    if (!c || !c.id) continue;
    existing.set(caveIdNumberKey(caveBaseId(String(c.id))), c);
    const county = resolveCaveStateAndCounty(c).county;
    addName(county, c.name, c);
    for (const e of Array.isArray(c.entrances) ? c.entrances : []) if (e && e.name) addName(county, e.name, c);
  }
  // When the webmaster has picked caves in the preview, only those are added
  const only = Array.isArray(req.body.only) ? new Set(req.body.only.filter((x) => typeof x === "string").slice(0, 10000)) : null;
  const addAnyway = new Set(Array.isArray(req.body.addAnyway) ? req.body.addAnyway.filter((x) => typeof x === "string").slice(0, 10000) : []);
  // Existing caves with the same or a similar name in the same county
  const nameMatches = (county, names) => {
    const found = new Map();
    for (const label of names) {
      const key = caveNameKey(label);
      if (key.length < 3) continue;
      for (const known of namesByCounty.get(county) || []) {
        let how = null;
        if (known.key === key) how = "same name";
        else if (key.length >= 6 && known.key.length >= 6 && digitsOf(key) === digitsOf(known.key) && nameSimilarity(key, known.key) >= 0.85) how = "similar name";
        if (!how) continue;
        const prev = found.get(known.cave.id);
        if (!prev || (prev.how !== "same name" && how === "same name")) found.set(known.cave.id, { id: known.cave.id, name: known.cave.name || "", matched: known.label, how });
      }
    }
    return [...found.values()];
  };

  const result = { added: [], existing: [], sameName: [], invalid: [], notChosen: [] };
  const toAdd = [];
  for (const src of incoming) {
    if (!isPlainObject(src)) continue;
    const county = typeof src.county === "string" ? src.county.trim().toUpperCase() : "";
    const number = Number(src.number);
    const ref = `${prefix}${county} ${Number.isInteger(number) ? number : "?"}`;
    const name = importText(src.name, 200) || "";
    if (!countyCodes.has(county) || !Number.isInteger(number) || number < 1 || number > 999999) {
      result.invalid.push({ ref, name, reason: "not a valid county and cave number" });
      continue;
    }
    const id = `${prefix}${county}${String(number).padStart(4, "0")}`;
    if (only && !only.has(ref)) {
      result.notChosen.push({ ref, name });
      continue;
    }
    const have = existing.get(caveIdNumberKey(id));
    if (have) {
      result.existing.push({ ref, name, id: have.id, existingName: have.name || "" });
      continue;
    }
    const cave = importedCave(src, id, county, source, req.user.username);
    if (!cave) {
      result.invalid.push({ ref, name, reason: "no name or no coordinates in Florida" });
      continue;
    }
    const aliases = Array.isArray(src.alsoKnownAs) ? src.alsoKnownAs.filter((a) => typeof a === "string").slice(0, 20) : [];
    const matches = nameMatches(county, [cave.name, ...aliases]);
    if (matches.length && !addAnyway.has(ref)) {
      result.sameName.push({ ref, id, name: cave.name, matches });
      continue;
    }
    existing.set(caveIdNumberKey(id), cave); // a number listed twice is added once
    addName(county, cave.name, cave); // and a name listed twice is caught too
    toAdd.push(cave);
    result.added.push({ ref, id, name: cave.name, entrances: cave.entrances.length });
  }

  if (preview || !toAdd.length) return res.json({ preview: !!preview, source, ...result });
  try {
    makeSnapshot("before-cave-import", req.user.username);
  } catch (err) {
    console.error("Backup before importing caves failed:", err);
    return res.status(500).json({ error: "The backup that has to come first couldn't be made, so nothing was added." });
  }
  console.log(`Cave import by ${req.user.username}: ${toAdd.length} added, ${result.existing.length} already in the database, ${result.sameName.length} with a matching name skipped, ${result.invalid.length} refused`);
  persistCaveDatabase(caves.concat(toAdd), { what: `Added ${toAdd.length} cave${toAdd.length === 1 ? "" : "s"} from ${source || "an old index"}`, by: req.user.username })
    .then((undoTo) => res.json({ preview: false, source, undoTo, ...result }))
    .catch((err) => {
      console.error("Failed to write cave database:", err);
      res.status(500).json({ error: "Failed to save cave database." });
    });
});

// ---- Cave database history and undo ----------------------------------------
// Every save of the cave database first copies the previous version to
// BACKUP_DIR as cave-database.<time>.json (see backupDataFile; the last
// MAX_BACKUPS_PER_FILE are kept). So each of those copies marks one change:
// the copy is the database as it was just before it, and the next copy (or
// today's file) is the database just after. Undoing a change puts back that
// copy - the cave database only, nobody is signed out - and, being a save
// itself, first backs up the current version, so an undo can be undone too.
const CAVE_BACKUP_RE = /^cave-database\.(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)\.json$/;
function caveBackupTime(name) {
  const m = CAVE_BACKUP_RE.exec(name);
  if (!m) return null;
  const iso = m[1].replace(/T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/, "T$1:$2:$3.$4Z");
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}
function readCaveVersion(file) {
  try {
    const caves = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(caves) ? caves : null;
  } catch { return null; }
}
function caveVersionDiff(before, after) {
  const key = (c, i) => (c && typeof c.id === "string" && c.id) || `#${i}`;
  const was = new Map(before.map((c, i) => [key(c, i), c]));
  const now = new Map(after.map((c, i) => [key(c, i), c]));
  const pick = (c, id) => ({ id, name: (c && c.name) || "" });
  const added = [], removed = [], changed = [];
  const by = new Set();
  for (const [id, c] of now) {
    const old = was.get(id);
    if (!old) { added.push(pick(c, id)); if (c && c.createdBy) by.add(String(c.createdBy)); }
    else if (JSON.stringify(old) !== JSON.stringify(c)) { changed.push(pick(c, id)); if (c && c.updatedBy) by.add(String(c.updatedBy)); }
  }
  for (const [id, c] of was) if (!now.has(id)) removed.push(pick(c, id));
  const few = (list) => list.slice(0, 25);
  return {
    counts: { added: added.length, removed: removed.length, changed: changed.length },
    added: few(added), removed: few(removed), changed: few(changed),
    by: [...by].slice(0, 5),
  };
}

app.get("/api/cave-database/history", authenticateToken, requireRole("webmaster"), (req, res) => {
  let names = [];
  try { names = fs.readdirSync(BACKUP_DIR).filter((f) => CAVE_BACKUP_RE.test(f)).sort().reverse(); } catch { names = []; }
  const labels = readCaveChangeLabels();
  let after = caveDatabase;
  const changes = [];
  for (const name of names) {
    const before = readCaveVersion(path.join(BACKUP_DIR, name));
    if (!before) { changes.push({ file: name, at: caveBackupTime(name), unreadable: true }); continue; }
    const label = labels[name] || {};
    const diff = caveVersionDiff(before, after);
    changes.push({
      ...diff,
      file: name,
      at: caveBackupTime(name),
      cavesBefore: before.length,
      cavesAfter: after.length,
      what: label.what || "",
      undoOf: label.undoOf || null,
      // who saved it, or else who the changed caves were last updated by
      by: label.by || diff.by.join(", "),
    });
    after = before;
  }
  res.set("Cache-Control", "no-store");
  res.json({ current: caveDatabase.length, keep: MAX_BACKUPS_PER_FILE, changes });
});

app.post("/api/cave-database/undo", authenticateToken, requireRole("webmaster"), requireNotReadOnly, requireRecentAuth, express.json(), (req, res) => {
  const file = req.body && typeof req.body.file === "string" ? req.body.file : "";
  if (!CAVE_BACKUP_RE.test(file)) return res.status(400).json({ error: "Choose a change to undo." });
  const caves = readCaveVersion(path.join(BACKUP_DIR, file));
  if (!caves) return res.status(404).json({ error: "That saved version is gone or can't be read." });
  const at = caveBackupTime(file);
  console.log(`Cave database put back to before ${at} by ${req.user.username} (${caveDatabase.length} -> ${caves.length} caves)`);
  persistCaveDatabase(caves, { what: "Undo: put back the cave database as it was before", undoOf: at, by: req.user.username })
    .then((undoTo) => res.json({ success: true, restoredTo: at, caves: caves.length, undoTo }))
    .catch((err) => {
      console.error("Undoing a cave database change failed:", err);
      res.status(500).json({ error: "The cave database couldn't be put back." });
    });
});

// Delete a specific narrative
app.delete("/delete-narrative", authenticateToken, requireNotReadOnly, express.json(), (req, res) => {
  const { caveId, timestamp, logDeletion } = req.body;
  // Who is allowed to delete is decided from the verified token, never from
  // a client-supplied "user" field - otherwise anyone could delete anyone
  // else's narrative just by naming them in the request body.
  const user = req.user.username;
  const isModerator = ["admin", "webmaster"].includes(req.user.role);

  console.log(
    `[DELETE] Attempting to delete narrative for cave ${caveId}, timestamp: ${timestamp}, user: ${user}`
  );

  if (!caveId || !timestamp) {
    return res
      .status(400)
      .json({ error: "Missing required fields: caveId, timestamp" });
  }
  if (!isSafeRecordId(caveId)) {
    return res.status(400).json({ error: "Invalid cave id" });
  }

  const filePath = path.join(NARRATIVE_DIR, `${caveId}.json`);
  console.log(`[DELETE] Looking for file: ${filePath}`);

  // Check if narrative file exists
  if (!fs.existsSync(filePath)) {
    console.log(`[DELETE] File not found: ${filePath}`);
    return res.status(404).json({ error: "No narratives found for this cave" });
  }

  // Read existing narratives
  fs.readFile(filePath, "utf8", (err, data) => {
    if (err) {
      console.error(`[DELETE] Error reading file ${filePath}:`, err);
      return res.status(500).json({ error: "Failed to read narratives" });
    }

    console.log(
      `[DELETE] File read successfully, length: ${data.length} characters`
    );

    try {
      let narratives = [];
      const fileData = JSON.parse(data);
      console.log(`[DELETE] JSON parsed successfully, type:`, typeof fileData);

      // Handle both old single narrative format and new array format
      if (Array.isArray(fileData)) {
        narratives = fileData;
        console.log(
          `[DELETE] Found array with ${narratives.length} narratives`
        );
      } else if (fileData.user) {
        // Convert old single narrative to array format
        narratives = [fileData];
        console.log(`[DELETE] Converted single narrative to array format`);
      } else {
        console.log(`[DELETE] Unexpected data format:`, Object.keys(fileData));
        return res
          .status(500)
          .json({ error: "Unexpected narrative file format" });
      }

      // Find the narrative to delete
      console.log(
        `[DELETE] Looking for narrative with timestamp: ${timestamp} and user: ${user}`
      );
      narratives.forEach((n, index) => {
        console.log(
          `[DELETE] Narrative ${index}: timestamp=${n.timestamp}, user=${n.user}`
        );
      });

      // Members may only delete their own narrative; admins/webmasters may
      // moderate anyone's.
      const narrativeIndex = narratives.findIndex(
        (n) =>
          n.timestamp === timestamp && (n.user === user || isModerator)
      );

      if (narrativeIndex === -1) {
        console.log(
          `[DELETE] Narrative not found in ${narratives.length} narratives`
        );
        return res.status(404).json({
          error:
            "Narrative not found or you do not have permission to delete it",
        });
      }

      console.log(`[DELETE] Found narrative at index ${narrativeIndex}`);

      // Store deletion info before removing
      const deletedNarrative = narratives[narrativeIndex];

      // Remove the narrative
      narratives.splice(narrativeIndex, 1);
      console.log(`[DELETE] Removed narrative, ${narratives.length} remaining`);

      // Log the deletion if requested
      if (logDeletion) {
        try {
          logNarrativeDeletion(caveId, deletedNarrative, user);
          console.log(`[DELETE] Deletion logged successfully`);
        } catch (logError) {
          console.error(`[DELETE] Error logging deletion:`, logError);
          // Continue with deletion even if logging fails
        }
      }

      // Save the updated narratives array
      if (narratives.length === 0) {
        // If no narratives left, delete the file
        fs.unlink(filePath, (unlinkErr) => {
          if (unlinkErr) {
            console.error(`[DELETE] Error deleting empty file:`, unlinkErr);
            return res
              .status(500)
              .json({ error: "Failed to clean up empty narrative file" });
          }
          console.log(
            `[DELETE] Deleted empty narrative file for cave ${caveId}`
          );
          res.json({
            success: true,
            message: "Narrative deleted successfully and file removed",
            remainingNarratives: 0,
          });
        });
      } else {
        // Save remaining narratives
        fs.writeFile(
          filePath,
          JSON.stringify(narratives, null, 2),
          (writeErr) => {
            if (writeErr) {
              console.error(
                `[DELETE] Error saving updated narratives:`,
                writeErr
              );
              return res
                .status(500)
                .json({ error: "Failed to save updated narratives" });
            }
            console.log(
              `[DELETE] Updated narratives file for cave ${caveId}, ${narratives.length} remaining`
            );
            res.json({
              success: true,
              message: "Narrative deleted successfully",
              remainingNarratives: narratives.length,
            });
          }
        );
      }
    } catch (parseErr) {
      console.error(
        `[DELETE] Failed to parse JSON for cave ${caveId}:`,
        parseErr.message
      );
      console.error(`[DELETE] Parse error details:`, parseErr);
      res.status(500).json({ error: "Invalid narratives file format" });
    }
  });
});

// Function to log narrative deletions
function logNarrativeDeletion(caveId, deletedNarrative, deletedByUser) {
  const deletionLogPath = path.join(NARRATIVE_DIR, "deletion-log.json");

  // Fix the variable reference - use deletedNarrative instead of narrative
  let caveName = deletedNarrative.name || "Unknown Cave";
  if (!deletedNarrative.name && caveDatabase && caveDatabase.length > 0) {
    const cave = caveDatabase.find((c) => c.id === caveId);
    if (cave) caveName = cave.name || "Unnamed Cave";
  }

  const deletionEntry = {
    caveId: caveId,
    caveName: caveName,
    user: deletedByUser,
    originalUser: deletedNarrative.user,
    originalTimestamp: deletedNarrative.timestamp,
    timestamp: new Date().toISOString(),
    isDeleted: true,
    deletedNarrative: {
      originalUser: deletedNarrative.user,
      originalTimestamp: deletedNarrative.timestamp,
      wasEdited: !!deletedNarrative.lastModified,
    },
  };

  // Read existing deletion log
  let deletionLog = [];
  if (fs.existsSync(deletionLogPath)) {
    try {
      deletionLog = JSON.parse(fs.readFileSync(deletionLogPath, "utf8"));
    } catch (e) {
      console.log("Could not read deletion log, starting fresh");
    }
  }

  // Add new deletion entry
  deletionLog.push(deletionEntry);

  // Save updated deletion log
  fs.writeFileSync(deletionLogPath, JSON.stringify(deletionLog, null, 2));
  console.log(
    `Logged deletion of narrative by ${deletedNarrative.user} for cave ${caveId}`
  );
}

function cleanupImageUrls(htmlContent) {
  // Fix malformed ngrok URLs
  return htmlContent.replace(
    /https:\/\/[^\/\s]+\.ngrok-free\.app\s+https:\/\/[^\/\s]+\.ngrok-free\.apphttps:\/\/[^\/\s]+\.ngrok-free\.app/g,
    defaultSiteUrl()
  );
}

// Get all narratives across all caves for activity log
app.get("/get-all-narratives-log", authenticateToken, (req, res) => {
  try {
    const narrativesDir = NARRATIVE_DIR;

    if (!fs.existsSync(narrativesDir)) {
      return res.json([]);
    }

    const allNarratives = [];
    const files = fs
      .readdirSync(narrativesDir)
      .filter((file) => file.endsWith(".json") && file !== "deletion-log.json");

    // Process regular narrative files
    files.forEach((file) => {
      const caveId = file.replace(".json", "");
      const filePath = path.join(narrativesDir, file);

      try {
        const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
        let narratives = [];

        // Handle both array and single object formats
        if (Array.isArray(data)) {
          narratives = data;
        } else if (data.user) {
          narratives = [data];
        }

        // Add cave ID and name to each narrative
        narratives.forEach((narrative) => {
          // Prefer the name saved in the narrative; fall back to DB lookup
          let caveName = narrative.name || "Unknown Cave";
          if (!narrative.name && caveDatabase && caveDatabase.length > 0) {
            const cave = caveDatabase.find((c) => c.id === caveId);
            if (cave) caveName = cave.name || "Unnamed Cave";
          }

          allNarratives.push({
            caveId: caveId,
            caveName,
            user: narrative.user,
            timestamp: narrative.timestamp,
            lastModified: narrative.lastModified,
            isEdited: !!narrative.lastModified,
            isDeleted: false,
          });
        });
      } catch (e) {
        console.error(`Error reading narrative file ${file}:`, e);
      }
    });

    // Add deletion log entries
    const deletionLogPath = path.join(narrativesDir, "deletion-log.json");
    if (fs.existsSync(deletionLogPath)) {
      try {
        const deletionLog = JSON.parse(
          fs.readFileSync(deletionLogPath, "utf8")
        );
        deletionLog.forEach((deletion) => {
          allNarratives.push({
            caveId: deletion.caveId,
            caveName: deletion.name || deletion.caveName || "Unknown Cave",
            user: deletion.user, // User who deleted it
            timestamp: deletion.timestamp, // When it was deleted
            lastModified: deletion.timestamp,
            isEdited: false,
            isDeleted: true,
            originalUser: deletion.originalUser, // Original author
            originalTimestamp: deletion.originalTimestamp,
          });
        });
      } catch (e) {
        console.error("Error reading deletion log:", e);
      }
    }

    // Sort by most recent first (either timestamp or lastModified)
    allNarratives.sort((a, b) => {
      const dateA = new Date(a.lastModified || a.timestamp);
      const dateB = new Date(b.lastModified || b.timestamp);
      return dateB - dateA;
    });

    console.log(
      `Found ${allNarratives.length} total narrative activities for activity log`
    );
    res.json(allNarratives);
  } catch (error) {
    console.error("Error getting all narratives log:", error);
    res.status(500).json({ error: "Failed to load narratives log" });
  }
});

// Read-only diagnostic for exactly one question: "where on disk is this
// running process actually looking for its data?" Written after a live
// deployment turned out to have its File Manager view and its Node
// process's working directory pointing at two different `narratives/`
// folders (one with real content, one empty) with no way to tell from
// Plesk's UI alone which was which. Reports __dirname plus each
// env-overridable storage directory's resolved path, whether it exists,
// and (capped, filenames only - never file contents) what's in it, so a
// webmaster can compare this against what they see in Plesk's file
// manager instead of guessing. Webmaster-only: this reveals real
// filesystem paths on the server, which nobody outside ops needs to see.
app.get("/api/diagnostics/storage-paths", authenticateToken, requireRole("webmaster"), async (req, res) => {
  function describe(dirPath) {
    const resolved = path.resolve(dirPath);
    const exists = fs.existsSync(resolved);
    let entries = [];
    let entryCount = null;
    if (exists) {
      try {
        const all = fs.readdirSync(resolved);
        entryCount = all.length;
        entries = all.slice(0, 25);
      } catch (err) {
        entries = [`<error reading directory: ${err.message}>`];
      }
    }
    return { resolvedPath: resolved, exists, entryCount, sampleEntries: entries };
  }

  const directories = { narratives: describe(NARRATIVE_DIR), data: describe(DATA_DIR) };
  if (!fileStore.remote) {
    directories.caveMaps = describe(caveMapsDir);
    directories.cavePictures = describe(CAVE_PICTURES_DIR);
  }
  res.json({
    appRoot: __dirname,
    nodeProcessCwd: process.cwd(),
    directories,
    // Photos and map files: on this server, or on the survey's file server
    fileServer: fileStore.remote ? await fileStore.describe() : null,
  });
});

// Outbound-mail diagnostics. POST /api/forgot-password deliberately never
// reveals whether sending actually succeeded (that's what stops it being
// used to enumerate registered emails), so there's no way to tell from
// that endpoint alone whether a failure is "no account with that email" or
// "SMTP is misconfigured" or "SMTP auth is failing". This route exists
// purely to answer that, for a webmaster troubleshooting their own setup -
// it reports exactly what's configured, verifies the SMTP connection, and
// (POST only) sends a real test email to the calling webmaster's own
// account, surfacing the real error instead of swallowing it.
function describeMailConfig() {
  return {
    configured: !!mailTransporter,
    smtpHost: process.env.SMTP_HOST || null,
    smtpPort: process.env.SMTP_PORT || null,
    smtpSecure: process.env.SMTP_SECURE || null,
    smtpUser: process.env.SMTP_USER || null,
    smtpFrom: process.env.SMTP_FROM || process.env.SMTP_USER || null,
    missingEnvVars: ["SMTP_HOST", "SMTP_USER", "SMTP_PASS"].filter((name) => !process.env[name]),
  };
}

app.get("/api/diagnostics/test-email", authenticateToken, requireRole("webmaster"), async (req, res) => {
  const config = describeMailConfig();
  if (!mailTransporter) {
    return res.json({ ...config, verify: { ok: false, error: "SMTP not configured - see missingEnvVars." } });
  }
  try {
    await mailTransporter.verify();
    res.json({ ...config, verify: { ok: true } });
  } catch (err) {
    res.json({ ...config, verify: { ok: false, error: err.message, code: err.code } });
  }
});

app.post("/api/diagnostics/test-email", authenticateToken, requireRole("webmaster"), async (req, res) => {
  const config = describeMailConfig();
  if (!mailTransporter) {
    return res.json({ ...config, sendTest: { ok: false, error: "SMTP not configured - see missingEnvVars." } });
  }
  const users = loadUsers();
  const me = users.find((u) => u.id === req.user.id);
  if (!me || !me.email) {
    return res.status(400).json({ error: "Your account has no email address on file." });
  }
  try {
    await mailTransporter.sendMail({
      from: process.env.SMTP_FROM || process.env.SMTP_USER,
      to: me.email,
      subject: "Florida Cave and Karst Survey - test email",
      text: "This is a test email from the Website Management > Email Diagnostics panel. If you received this, outbound email is working.",
    });
    res.json({ ...config, sendTest: { ok: true, sentTo: me.email } });
  } catch (err) {
    res.json({ ...config, sendTest: { ok: false, sentTo: me.email, error: err.message, code: err.code } });
  }
});

// Sniffs the actual file type from its magic bytes rather than trusting the
// client-supplied Content-Type (multer's `file.mimetype`, which is just
// whatever the uploader's request declared). Without this, a file
// containing an SVG document - which can carry an inline <script> the
// browser will execute if the file is ever opened directly - could be
// uploaded with a spoofed "image/png" Content-Type and stored/served as a
// real image. Returns the detected format's extension/mimetype, or null if
// the bytes don't match any of the four formats this route accepts.
function detectImageType(buffer) {
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 &&
    buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
  ) {
    return { ext: "png", mimetype: "image/png" };
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { ext: "jpg", mimetype: "image/jpeg" };
  }
  if (
    buffer.length >= 6 &&
    buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x38 &&
    (buffer[4] === 0x37 || buffer[4] === 0x39) && buffer[5] === 0x61
  ) {
    return { ext: "gif", mimetype: "image/gif" };
  }
  if (
    buffer.length >= 12 &&
    buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46 &&
    buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50
  ) {
    return { ext: "webp", mimetype: "image/webp" };
  }
  return null;
}

// Buffered in memory (never trust-written to disk under a client-influenced
// name) so the route handler below can inspect the real file bytes with
// detectImageType() before it ever touches the filesystem - the saved
// filename's extension comes from that detection, never from the client's
// declared Content-Type or original filename.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB
});

app.post("/upload-narrative-image", authenticateToken, requireNotReadOnly, requireLargeFilesEnabled, photoUploadLimiter, (req, res) => {
  // With the file server, photos go straight there from the browser (see
  // /api/uploads/start) and never pass through this server
  if (fileStore.remote) {
    req.resume();
    return res.status(400).json({ error: "Photos are sent straight to the data server now. Please reload the page and try again." });
  }
  upload.single("image")(req, res, async (err) => {
    if (err) {
      return res.status(400).json({ error: err.message || "Upload failed" });
    }
    if (!req.file) return res.status(400).json({ error: "No file uploaded" });
    if (videoCheck.isVideoName(req.file.originalname) || videoCheck.isVideoType(req.file.mimetype) || videoCheck.isVideoBytes(req.file.buffer.subarray(0, 16))) {
      return res.status(415).json({ error: videoCheck.VIDEO_MESSAGE, video: true });
    }

    const detected = detectImageType(req.file.buffer);
    if (!detected) {
      return res.status(400).json({ error: "Only JPEG, PNG, GIF, and WebP images are allowed" });
    }

    const filename = `${Date.now()}-${crypto.randomBytes(12).toString("hex")}.${detected.ext}`;
    if (localScanner.enabled) {
      const tmp = path.join(UPLOAD_TMP_DIR, `scan-${filename}`);
      fs.writeFileSync(tmp, req.file.buffer);
      const result = await localScanner.scan(tmp);
      fs.rmSync(tmp, { force: true });
      if (!result.clean) {
        if (result.virus) {
          console.warn(`VIRUS FOUND in a photo from ${req.user.username}: ${result.virus}`);
          recordSecurityEvent(req, [{ category: "virus", field: "file", sample: `${result.virus} in a photo from "${req.user.username}"` }], "The file was deleted, not stored", { urgent: true, noSuspicion: true });
        }
        return res.status(result.virus ? 422 : 503).json({ error: result.virus ? `The virus scanner found ${result.virus} in this file, so it wasn't stored.` : result.error });
      }
    }
    try {
      await fileStore.write("pictures", filename, req.file.buffer);
    } catch (writeErr) {
      if (writeErr instanceof FileStoreUnavailable) return fileStoreError(res, writeErr, "Failed to save image.");
      console.error("Failed to save narrative image:", writeErr);
      return res.status(500).json({ error: "Failed to save image." });
    }

    const pendingReview = recordUploadedPhoto(filename, req.user);
    res.json({ imageUrl: `/cave-pictures/${filename}`, pendingReview });
  });
});

// ---- Uploads straight to the file server ----------------------------------
// With FILE_SERVER_URL set, a member's browser sends photos and maps to the
// survey's own file server itself, in pieces; none of the file passes
// through this server. This server only checks who's uploading what, signs a
// ticket for that one file (name, exact size, who), and afterwards records
// it. The file server checks the ticket, checks the content matches its
// name, and virus-scans the file before storing it.
// The cave a map upload is paired with: a cave in the database, or ""
const MAP_NEEDS_CAVE = "Pick the cave this map goes with first: search for it or choose it from the list.";
function mapUploadCave(value) {
  const id = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!id || !isSafeRecordId(id)) return "";
  const cave = caveDatabase.find((c) => c && String(c.id).toUpperCase() === id);
  return cave ? cave.id : "";
}
// A webmaster's bulk upload: many caves' maps at once, left unpaired, to be
// paired afterwards on Pair Maps with Caves. Nobody else may skip the cave.
function mapBulkUpload(req) {
  const b = req.body && req.body.bulk;
  return req.user && req.user.role === "webmaster" && (b === true || b === "1" || b === "true");
}
const DIRECT_CHUNK_BYTES = 32 * 1024 * 1024;
const DIRECT_MAX_PHOTO_MB = 50;
const DIRECT_MAX_MAP_GB = parseFloat(process.env.FILE_SERVER_MAX_DIRECT_UPLOAD_GB || "100");
const PHOTO_TYPES = { "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp" };

app.post(
  "/api/uploads/start",
  authenticateToken,
  requireNotReadOnly,
  requireLargeFilesEnabled,
  (req, res, next) => (req.body && req.body.kind === "photo" ? photoUploadLimiter(req, res, next) : next()),
  async (req, res) => {
    if (!fileStore.remote) return res.json({ direct: false });
    const { kind, name, type } = req.body || {};
    const size = Number(req.body && req.body.size);
    if (videoCheck.isVideoName(name) || videoCheck.isVideoType(type)) return res.status(415).json({ error: videoCheck.VIDEO_MESSAGE, video: true });
    if (!Number.isSafeInteger(size) || size < 1) return res.status(400).json({ error: "That file is empty." });
    let area, rel, check, label;
    let caveId = "";
    if (kind === "photo") {
      const ext = PHOTO_TYPES[String(type || "").toLowerCase()];
      if (!ext) return res.status(400).json({ error: "Only JPEG, PNG, GIF, and WebP images are allowed" });
      if (size > DIRECT_MAX_PHOTO_MB * 1024 * 1024) return res.status(400).json({ error: `Photos can be up to ${DIRECT_MAX_PHOTO_MB} MB.` });
      area = "pictures";
      rel = `${Date.now()}-${crypto.randomBytes(12).toString("hex")}.${ext}`;
      check = "image";
      label = rel;
    } else if (kind === "map") {
      if (req.user.role !== "webmaster" && (siteConfig.hiddenMapTools || []).includes("cave-map-upload")) {
        return res.status(403).json({ error: "Uploading cave maps is turned off right now." });
      }
      if (typeof name !== "string" || !name || name.length > 200) return res.status(400).json({ error: "Missing file name." });
      label = caveMapFileName(name);
      const ext = path.extname(label).toLowerCase();
      if (!CAVE_MAP_EXTENSIONS.has(ext)) return res.status(400).json({ error: `Unsupported file type: ${ext || "(no extension)"}` });
      if (size > DIRECT_MAX_MAP_GB * 1024 ** 3) return res.status(400).json({ error: `Map files can be up to ${DIRECT_MAX_MAP_GB} GB.` });
      area = "maps";
      rel = `${caveMapFolder(label)}/${label}`;
      check = "map";
      // every map goes with a cave: picked before it can be uploaded
      caveId = mapUploadCave(req.body.caveId);
      if (!caveId && !mapBulkUpload(req)) return res.status(400).json({ error: MAP_NEEDS_CAVE, needCave: true });
      try {
        if (await fileStore.stat("maps", rel)) {
          return res.status(400).json({ error: `A map file named ${label} already exists. Delete it first if you want to replace it.` });
        }
      } catch (err) {
        return fileStoreError(res, err, "Couldn't check the data server.");
      }
    } else {
      return res.status(400).json({ error: "Unknown kind of upload." });
    }
    // x: a zip of maps is unpacked on the data server (one shapefile's zip is kept whole)
    const unpack = kind === "map" && /\.zip$/i.test(rel) ? { x: 1 } : {};
    const { ticket } = fileSigning.makeUploadTicket(process.env.FILE_SERVER_SECRET, { area, rel, size, check, k: kind, u: req.user.id, c: caveId, ...unpack });
    res.json({ direct: true, uploadUrl: `${FILE_SERVER_URL}/up`, ticket, chunkBytes: DIRECT_CHUNK_BYTES, name: label });
  }
);

// A fresh ticket for an upload under way (tickets last 30 minutes). Only for
// the member who started it, and only while they're still logged in: this
// is what stops an upload once someone logs out or is suspended.
app.post("/api/uploads/renew", authenticateToken, requireNotReadOnly, requireLargeFilesEnabled, (req, res) => {
  if (!fileStore.remote) return res.status(400).json({ error: "There's no data server to upload to." });
  const t = fileSigning.readUploadTicket(process.env.FILE_SERVER_SECRET, req.body && req.body.ticket, { graceSeconds: 24 * 3600 });
  if (!t || t.u !== req.user.id) return res.status(403).json({ error: "This upload's permission isn't valid." });
  const { id: _id, e: _e, ...fields } = t;
  const { ticket } = fileSigning.makeUploadTicket(process.env.FILE_SERVER_SECRET, fields, Date.now(), t.id);
  res.json({ ticket });
});

// The browser says it has finished sending a file: check it's really there
// whole, then record it like an upload through this server
app.post("/api/uploads/finish", authenticateToken, requireNotReadOnly, async (req, res) => {
  if (!fileStore.remote) return res.status(400).json({ error: "There's no data server to upload to." });
  const t = fileSigning.readUploadTicket(process.env.FILE_SERVER_SECRET, req.body && req.body.ticket, { graceSeconds: 24 * 3600 });
  if (!t || t.u !== req.user.id) return res.status(403).json({ error: "This upload's permission isn't valid." });
  // Which files the upload became: a map can be filed elsewhere (a plain
  // scanned .tif goes to the Cave Maps page), and a zip becomes many
  let result = null;
  if (t.k === "map" && typeof fileStore.uploadResult === "function") {
    try { result = await fileStore.uploadResult(t.area, t.id); } catch (err) { return fileStoreError(res, err, "Couldn't check the data server."); }
    if (result && !result.done) return res.status(result.status || 400).json({ error: result.error || "The upload didn't finish." });
  }
  const stored = result && Array.isArray(result.stored) ? result.stored.filter((r) => fileSigning.cleanPath(r) === r) : [t.rel];
  if (!result || !result.unpacked) {
    let st;
    try {
      st = await fileStore.stat(t.area, stored[0]);
    } catch (err) {
      return fileStoreError(res, err, "Couldn't check the data server.");
    }
    if (!st || st.size !== t.size) return res.status(409).json({ error: "The file hasn't finished arriving on the data server." });
  }
  fileStore.invalidate(t.area);
  if (t.k === "photo") {
    const pendingReview = recordUploadedPhoto(t.rel, req.user);
    return res.json({ imageUrl: `/cave-pictures/${t.rel}`, pendingReview });
  }
  const names = stored.map((r) => path.posix.basename(r));
  const skipped = result && Array.isArray(result.skipped) ? result.skipped.slice(0, 2000) : [];
  const where = (rels) => {
    const scans = rels.filter((r) => r.startsWith("cavemaps/")).length;
    const overlays = rels.length - scans;
    return [scans ? `${scans} on the Cave Maps page` : "", overlays ? `${overlays} on the Interactive Map` : ""].filter(Boolean).join(", ");
  };
  const summary = result && result.unpacked
    ? `Unpacked ${names.length} map file${names.length === 1 ? "" : "s"} (${where(stored) || "none"})${skipped.length ? `; ${skipped.length} skipped` : ""}.`
    : `Uploaded ${names[0]} (${where(stored)}).`;
  console.log(`Uploaded cave map file(s) ${result && result.unpacked ? `from ${path.basename(t.rel)}: ${names.length} stored, ${skipped.length} skipped` : names[0]} (straight to the data server) by ${req.user.username}`);
  const caveId = t.c && caveDatabase.some((c) => c.id === t.c) ? t.c : "";
  if (!isReviewer(req.user)) {
    for (const rel of stored) recordUploadedMap(rel, path.posix.basename(rel), req.user, caveId);
    return res.json({ message: `${summary} A webmaster or admin will review ${names.length === 1 ? "it" : "them"} before other members can see ${names.length === 1 ? "it" : "them"}.`, files: names, skipped, unpacked: !!(result && result.unpacked), pendingReview: true });
  }
  let linked = null;
  if (caveId && names.length) {
    const data = loadMapLinks();
    for (const name of names) data.links[mapReviewKey(name)] = caveId;
    saveMapLinks(data);
    linked = caveId;
  }
  res.json({ message: `${summary}${linked ? ` Linked to cave ${linked}.` : ""}`, files: names, skipped, unpacked: !!(result && result.unpacked), linkedTo: linked });
});

const narrativesDir = NARRATIVE_DIR;

if (!fs.existsSync(narrativesDir)) {
  fs.mkdirSync(narrativesDir);
}

app.get("/get-narrative", authenticateToken, bulkGuard("narratives", (req) => (typeof req.query.id === "string" ? req.query.id : null)), (req, res) => {
  const caveId = req.query.id;
  if (!caveId) return res.status(400).json({ error: "Missing caveId" });
  if (!isSafeRecordId(caveId)) {
    return res.status(400).json({ error: "Invalid cave id" });
  }

  const filePath = path.join(NARRATIVE_DIR, `${caveId}.json`);
  if (!fs.existsSync(filePath)) return res.json([]);

  fs.readFile(filePath, "utf8", (err, data) => {
    if (err) {
      console.error("Error reading narratives:", err);
      return res.status(500).json({ error: "Failed to load narratives" });
    }

    try {
      const fileData = JSON.parse(data);
      // Handle both old single narrative format and new array format
      const list = Array.isArray(fileData) ? fileData : fileData.user ? [fileData] : [];
      // Cleaned again on the way out, so a narrative saved under older,
      // looser rules is held to the current ones when it's shown.
      res.json(
        list.map((n) =>
          n && typeof n.html === "string" ? { ...n, html: sanitizeHtml(n.html, NARRATIVE_SANITIZE_OPTIONS) } : n
        )
      );
    } catch (e) {
      console.error("Failed to parse narratives JSON:", e);
      res.json([]);
    }
  });
});

// Get list of caves that have narratives
app.get("/get-caves-with-narratives", authenticateToken, (req, res) => {
  try {
    const narrativesDir = NARRATIVE_DIR;

    if (!fs.existsSync(narrativesDir)) {
      return res.json([]);
    }

    const files = fs.readdirSync(narrativesDir);
    const caveIds = files
      .filter((file) => file.endsWith(".json"))
      .map((file) => file.replace(".json", ""))
      .filter((caveId) => {
        // Check if the file has actual narratives (not empty)
        try {
          const filePath = path.join(narrativesDir, `${caveId}.json`);
          const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
          // Handle both array and single object formats
          if (Array.isArray(data)) {
            return data.length > 0;
          } else if (data.user) {
            return true; // Single narrative object
          }
          return false;
        } catch {
          return false;
        }
      });

    console.log(`Found ${caveIds.length} caves with narratives`);
    res.json(caveIds);
  } catch (error) {
    console.error("Error getting caves with narratives:", error);
    res.status(500).json({ error: "Failed to load caves with narratives" });
  }
});

// Delete a specific image from a narrative
app.delete("/delete-narrative-image", authenticateToken, requireNotReadOnly, express.json(), (req, res) => {
  const { caveId, narrativeTimestamp, narrativeUser, imageIndex, imageUrl } =
    req.body;
  // Identity comes from the verified token, not a client-supplied
  // "currentUser" field (which previously let anyone pass someone else's
  // name and delete their images).
  const currentUser = req.user.username;
  const isModerator = ["admin", "webmaster"].includes(req.user.role);

  if (
    !caveId ||
    !narrativeTimestamp ||
    !narrativeUser ||
    imageIndex === undefined ||
    !imageUrl
  ) {
    return res.status(400).json({ error: "Missing required fields" });
  }
  if (!isSafeRecordId(caveId)) {
    return res.status(400).json({ error: "Invalid cave id" });
  }
  if (typeof imageUrl !== "string" || !Number.isInteger(imageIndex) || imageIndex < 0) {
    return res.status(400).json({ error: "Invalid image reference" });
  }

  // Verify user permission
  if (narrativeUser !== currentUser && !isModerator) {
    return res
      .status(403)
      .json({ error: "You can only delete images from your own narratives" });
  }

  const filePath = path.join(NARRATIVE_DIR, `${caveId}.json`);

  // Check if narrative file exists
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: "No narratives found for this cave" });
  }

  // Read existing narratives
  fs.readFile(filePath, "utf8", async (err, data) => {
    if (err) {
      console.error("Error reading narratives:", err);
      return res.status(500).json({ error: "Failed to read narratives" });
    }

    try {
      let narratives = [];
      const fileData = JSON.parse(data);

      // Handle both old single narrative format and new array format
      if (Array.isArray(fileData)) {
        narratives = fileData;
      } else if (fileData.user) {
        // Convert old single narrative to array format
        narratives = [fileData];
      }

      // Find the specific narrative
      const narrativeIndex = narratives.findIndex(
        (n) => n.timestamp === narrativeTimestamp && n.user === narrativeUser
      );

      if (narrativeIndex === -1) {
        return res.status(404).json({
          error:
            "Narrative not found or you do not have permission to modify it",
        });
      }

      const narrative = narratives[narrativeIndex];

      // Check if images array exists and has the specified index
      if (
        !narrative.images ||
        !Array.isArray(narrative.images) ||
        imageIndex >= narrative.images.length
      ) {
        return res.status(404).json({ error: "Image not found in narrative" });
      }

      // Get the image to delete
      const imageToDelete = narrative.images[imageIndex];

      // Verify the URL matches (security check)
      if (imageToDelete.url !== imageUrl) {
        return res.status(400).json({ error: "Image URL mismatch" });
      }

      // Extract filename from URL and delete the physical file
      let filename = "";
      try {
        // Handle different URL formats
        if (imageUrl.startsWith("/cave-pictures/")) {
          filename = imageUrl.replace("/cave-pictures/", "");
        } else if (imageUrl.includes("/cave-pictures/")) {
          filename = imageUrl.split("/cave-pictures/")[1];
        } else {
          // Extract filename from full URL
          const urlParts = imageUrl.split("/");
          filename = urlParts[urlParts.length - 1];
        }

        const baseFilename = path.basename(filename.split(/[?#]/)[0]);

        // The file itself is only removed when no other narrative uses it,
        // so taking a photo off one narrative can never break (or be used
        // to destroy) a photo that belongs to someone else's.
        const usedElsewhere = isImageUsedByAnotherNarrative(
          baseFilename,
          (n, otherCaveId) => otherCaveId === caveId && n.timestamp === narrativeTimestamp && n.user === narrativeUser
        );

        if (usedElsewhere) {
          console.log(`Image file kept (still used by another narrative): ${baseFilename}`);
        } else if (await fileStore.remove("pictures", baseFilename)) {
          const owners = loadImageOwners();
          if (owners[baseFilename]) {
            delete owners[baseFilename];
            saveImageOwners(owners);
          }
          console.log(`Deleted image file: ${baseFilename}`);
        } else {
          console.log(`Image file not found: ${baseFilename}`);
        }
      } catch (fileError) {
        console.error("Error deleting image file:", fileError);
        // Continue with removing from narrative even if file deletion fails
      }

      // Remove the image from the narrative's images array, and from its
      // text, where the editor also puts a copy
      narrative.images.splice(imageIndex, 1);
      if (typeof narrative.html === "string") {
        const name = path.basename(String(imageUrl).split("/cave-pictures/").pop().split(/[?#]/)[0]);
        if (name && !narrative.images.some((im) => im && typeof im.url === "string" && im.url.includes(`/cave-pictures/${name}`))) {
          const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          narrative.html = narrative.html.replace(new RegExp(`<img\\b[^>]*/cave-pictures/${esc}(?![A-Za-z0-9._-])[^>]*>`, "gi"), "");
        }
      }

      // Update the last modified timestamp
      narrative.lastModified = new Date().toISOString();

      console.log(
        `Removed image ${imageIndex} from narrative by ${narrativeUser} for cave ${caveId}`
      );

      // Save the updated narratives
      fs.writeFile(
        filePath,
        JSON.stringify(narratives, null, 2),
        (writeErr) => {
          if (writeErr) {
            console.error("Error saving updated narratives:", writeErr);
            return res
              .status(500)
              .json({ error: "Failed to save updated narratives" });
          }

          console.log(
            `Updated narratives file for cave ${caveId} after image deletion`
          );
          res.json({
            success: true,
            message: "Image deleted successfully",
            remainingImages: narrative.images.length,
          });
        }
      );
    } catch (parseErr) {
      console.error("Failed to parse narratives JSON:", parseErr);
      res.status(500).json({ error: "Invalid narratives file format" });
    }
  });
});

// Download narrative image with proper headers
app.get("/download-narrative-image/:filename", authenticateToken, requireLargeFilesEnabled, bulkGuard("photos", (req) => "/" + req.params.filename), async (req, res) => {
  const filename = path.basename(req.params.filename);
  let found;
  try {
    found = fileSigning.cleanPath(filename) && (await fileStore.stat("pictures", filename));
  } catch (error) {
    return fileStoreError(res, error, "Could not download that image.");
  }
  if (found && fileStore.remote) {
    res.set("Cache-Control", "no-store");
    return res.redirect(302, fileStore.linkFor("pictures", filename, { download: true }));
  }
  const filePath = found ? fileStore.pathFor("pictures", filename) : null;

  if (filePath) {
    // Set appropriate headers for download
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Content-Type", "application/octet-stream");

    // Send the file
    res.sendFile(filePath);
    console.log(`Downloaded narrative image: ${filename}`);
  } else {
    res.status(404).json({ error: "Image file not found" });
  }
});

// ---- Cave Profile: everything about one cave in one place ------------------
// The record, its narratives and photos, its maps and GIS files, its
// location history and (for admins/webmasters) its submissions. The tabs
// that own each kind of data stay as they are; this only gathers them.
//
// Map files were only ever connected to a cave by their file name, so
// links are stored here explicitly (set when uploading, or confirmed from
// a cave's profile); files whose name mentions the cave are offered as
// "possible matches" until a webmaster/admin confirms or dismisses them.
const MAP_LINKS_FILE = path.join(DATA_DIR, "map-links.json");
function loadMapLinks() {
  try {
    if (fs.existsSync(MAP_LINKS_FILE)) {
      const d = JSON.parse(fs.readFileSync(MAP_LINKS_FILE, "utf8"));
      return { links: isPlainObject(d.links) ? d.links : {}, dismissed: isPlainObject(d.dismissed) ? d.dismissed : {} };
    }
  } catch (err) {
    console.error("Error loading map links:", err);
  }
  return { links: {}, dismissed: {} };
}
function saveMapLinks(data) {
  backupDataFile(MAP_LINKS_FILE);
  writeFileAtomicSync(MAP_LINKS_FILE, JSON.stringify(data, null, 2));
}

// Every cave map file on the site, one entry per map (a shapefile's
// components count as one), keyed "<kind>:<file or base name>"
async function listAllMapFiles() {
  const reviews = loadMapReviews();
  return (await listAllMapFilesIncludingPending()).filter((m) => !reviews[m.key]);
}
async function listAllMapFilesIncludingPending() {
  const out = [];
  for (const f of await fileStore.list("maps", "geotiff")) {
    if (!isGeotiffName(f.name)) continue;
    out.push({ key: `geotiff:${f.name}`, kind: "geotiff", filename: f.name, name: f.name.replace(/\.(tif|tiff)$/i, ""), url: `/cave-maps/geotiff/${f.name}`, overlayId: `geotiff_${f.name}`, size: f.size });
  }
  for (const [base, f] of groupShapefiles(await fileStore.list("maps", "shapefiles"))) {
    out.push({ key: `shapefile:${base}`, kind: "shapefile", filename: f.name, name: base, url: `/cave-maps/shapefiles/${f.name}`, overlayId: `shapefile_${base}`, size: f.size });
  }
  for (const f of await fileStore.list("maps", "cavemaps")) {
    if (!isCollectionName(f.name)) continue;
    out.push({ key: `scan:${f.name}`, kind: "scan", filename: f.name, name: f.name.replace(/\.[^/.]+$/, ""), url: `/cave-maps/cavemaps/${f.name}`, size: f.size });
  }
  return out;
}

// Does a file name mention this cave (its ID, or its name)? IDs match with
// or without leading zeros ("FCI004", "fci4"); names need 5+ letters once
// words like "cave" and "sink" are left out, so short names can't misfire.
function caveIdTokens(text) {
  const out = new Set();
  for (const m of String(text || "").matchAll(/([A-Za-z]+)[\s_-]?0*(\d+)/g)) out.add(`${m[1].toLowerCase()}${m[2]}`);
  return out;
}
function mapNameMentionsCave(fileName, cave) {
  const idToken = [...caveIdTokens(cave.id)][0];
  if (idToken && caveIdTokens(fileName).has(idToken)) return true;
  const squash = (t) => String(t || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const caveName = squash(String(cave.name || "").replace(/\b(cave|cavern|caverns|sink|sinkhole|spring|springs|the)\b/gi, ""));
  return caveName.length >= 5 && squash(fileName).includes(caveName);
}

async function mapsForCave(cave) {
  const { links, dismissed } = loadMapLinks();
  return (await listAllMapFiles())
    .map((m) => {
      if (links[m.key] === cave.id) return { ...m, link: "linked" };
      if (links[m.key]) return null; // linked to another cave
      if ((dismissed[m.key] || []).includes(cave.id)) return null;
      return mapNameMentionsCave(m.filename, cave) ? { ...m, link: "possible" } : null;
    })
    .filter(Boolean)
    .sort((a, b) => (a.link === b.link ? a.name.localeCompare(b.name) : a.link === "linked" ? -1 : 1));
}

// The cave maps (scans, not GeoTIFFs or shapefiles) paired with a cave, for
// the narrative page, which shows them ahead of the cave's photos. Empty
// when the photo and map server can't be reached.
app.get("/api/caves/:id/paired-maps", authenticateToken, async (req, res) => {
  const id = String(req.params.id || "");
  if (!isSafeRecordId(id)) return res.status(400).json({ error: "Invalid cave id." });
  const cave = caveDatabase.find((c) => c.id === id);
  if (!cave) return res.status(404).json({ error: `No cave with ID ${id}.` });
  let maps = [];
  try {
    maps = (await mapsForCave(cave)).filter((m) => m.link === "linked" && m.kind === "scan")
      .map((m) => ({ name: m.name, filename: m.filename, url: `/cave-maps/cavemaps/${encodeURIComponent(m.filename)}` }));
  } catch (err) {
    if (!(err instanceof FileStoreUnavailable)) throw err;
  }
  res.set("Cache-Control", "no-store").json({ maps });
});

// One cave's waypoint (the georeferencer drops a map there to start from).
// Only for a cave the member may see (the same states as the cave database).
app.get("/api/caves/:id/location", authenticateToken, (req, res) => {
  const id = String(req.params.id || "");
  if (!isSafeRecordId(id)) return res.status(400).json({ error: "Invalid cave id." });
  const cave = caveDatabase.find((c) => c && c.id === id);
  const user = loadUsers().find((u) => u.username === req.user.username);
  const allowed = getAllowedStatesForUser(user);
  if (!cave || (allowed !== null && !allowed.includes(resolveCaveStateAndCounty(cave).state))) {
    return res.status(404).json({ error: `No cave with ID ${id}.` });
  }
  const lat = parseFloat(cave.lat ?? cave.latitude);
  const lng = parseFloat(cave.lng ?? cave.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return res.status(404).json({ error: "That cave has no coordinates in the database.", noCoords: true });
  }
  res.json({ id: cave.id, name: String(cave.name || ""), lat, lng });
});

app.get("/api/caves/:id/profile", authenticateToken, async (req, res) => {
  if ((siteConfig.hiddenTabs || []).includes("cave-profile") && req.user.role !== "webmaster") {
    return res.status(403).json({ error: "Cave profiles are temporarily unavailable." });
  }
  const id = String(req.params.id || "");
  if (!isSafeRecordId(id)) return res.status(400).json({ error: "Invalid cave id." });
  const cave = caveDatabase.find((c) => c.id === id);
  if (!cave) return res.status(404).json({ error: `No cave with ID ${id}.` });
  const manager = req.user.role === "admin" || req.user.role === "webmaster";

  // Photos whose file is gone (deleted, or lost) aren't shown at all. If
  // the photo store can't be read just now, everything listed is shown.
  let storedPhotos = null;
  try { storedPhotos = new Set((await fileStore.list("pictures")).map((f) => f.name)); } catch { storedPhotos = null; }
  const photoExists = (name) => !!name && (!storedPhotos || storedPhotos.has(name));
  const narratives = readNarrativeFile(path.join(NARRATIVE_DIR, `${id}.json`))
    .filter((n) => n && !n.isDeleted)
    .map((n) => {
      const images = Array.isArray(n.images) ? n.images.filter((im) => im && typeof im.url === "string" && photoExists(narrativeImageFilename(im.url)))
        .map((im) => ({ url: `/cave-pictures/${narrativeImageFilename(im.url)}`, caption: String(im.caption || im.alt || "").slice(0, 300) })) : [];
      const shown = new Set(images.map((im) => im.url));
      // a photo in the text is dropped when its file is gone or it's
      // already in the photo strip below the text
      const html = (typeof n.html === "string" ? sanitizeHtml(n.html, NARRATIVE_SANITIZE_OPTIONS) : "")
        .replace(/<img\b[^>]*>/gi, (tag) => {
          const m = tag.match(/src="([^"]*)"/i);
          if (!m || !m[1].includes("/cave-pictures/")) return tag;
          const name = narrativeImageFilename(m[1].replace(/&amp;/g, "&"));
          return !photoExists(name) || shown.has(`/cave-pictures/${name}`) ? "" : tag;
        });
      return { user: n.user || "", timestamp: n.timestamp || null, lastModified: n.lastModified || null, html, images };
    })
    .sort((a, b) => String(b.lastModified || b.timestamp || "").localeCompare(String(a.lastModified || a.timestamp || "")));

  let submissions = null;
  if (manager) {
    let all = [];
    try { all = JSON.parse(fs.readFileSync(submissionsFile, "utf8")); } catch { all = []; }
    submissions = all
      .filter((sub) => sub && (sub.caveId === id || sub.assignedCaveId === id))
      .map((sub) => ({
        submissionId: sub.submissionId, type: sub.type, isMove: !!sub.isMove, status: sub.status || "pending",
        submittedBy: sub.submittedBy || "", submittedAt: sub.submittedAt || null,
        approvedBy: sub.approvedBy || null, approvedDate: sub.approvedDate || null,
        rejectedBy: sub.rejectedBy || null, rejectedDate: sub.rejectedDate || null,
        changed: sub.proposedData && typeof sub.proposedData === "object" ? Object.keys(sub.proposedData).filter((k) => !["lat", "lng"].includes(k)).slice(0, 12) : [],
      }))
      .sort((a, b) => String(b.submittedAt || "").localeCompare(String(a.submittedAt || "")));
  }

  // The rest of the profile still shows if the file server is offline
  let maps = [];
  let mapsUnavailable = false;
  try {
    maps = await mapsForCave(cave);
  } catch (err) {
    if (!(err instanceof FileStoreUnavailable)) throw err;
    console.error(err.message);
    mapsUnavailable = true;
  }

  res.set("Cache-Control", "no-store");
  res.json({
    cave,
    narratives,
    maps,
    mapsUnavailable,
    submissions,
    canManageLinks: manager,
    largeFilesDisabled: !!siteConfig.disableLargeFiles,
  });
});

// Link a map file to a cave, unlink it, or dismiss a "possible match"
app.post("/api/map-links", authenticateToken, requireRole("admin", "webmaster"), express.json(), async (req, res) => {
  const { key, caveId, action } = req.body || {};
  if (!["link", "unlink", "dismiss"].includes(action)) return res.status(400).json({ error: "action must be link, unlink or dismiss." });
  let allMaps;
  try {
    allMaps = await listAllMapFiles();
  } catch (error) {
    return fileStoreError(res, error, "Could not read the map files.");
  }
  if (typeof key !== "string" || !allMaps.some((m) => m.key === key)) return res.status(404).json({ error: "No such map file." });
  if (action !== "unlink" && (!isSafeRecordId(caveId) || !caveDatabase.some((c) => c.id === caveId))) return res.status(400).json({ error: "Unknown cave." });
  const data = loadMapLinks();
  if (action === "link") {
    data.links[key] = caveId;
    if (data.dismissed[key]) data.dismissed[key] = data.dismissed[key].filter((c) => c !== caveId);
  } else if (action === "unlink") {
    delete data.links[key];
  } else {
    data.dismissed[key] = [...new Set([...(data.dismissed[key] || []), caveId])];
  }
  saveMapLinks(data);
  res.json({ success: true });
});

// ---- Renaming a map file (webmasters) ----
// Renames the file (every part of a shapefile) and carries its cave
// pairing, review and pairing suggestions over to the new name.
app.post("/api/cave-maps/rename", authenticateToken, requireRole("webmaster"), requireNotReadOnly, express.json(), async (req, res) => {
  const { key, name } = req.body || {};
  if (typeof key !== "string" || typeof name !== "string") return res.status(400).json({ error: "Give the map and its new name." });
  let all, shpFiles;
  try {
    all = await listAllMapFilesIncludingPending();
    shpFiles = key.startsWith("shapefile:") ? await fileStore.list("maps", "shapefiles") : [];
  } catch (error) {
    return fileStoreError(res, error, "Could not read the map files.");
  }
  const map = all.find((m) => m.key === key);
  if (!map) return res.status(404).json({ error: "That map isn't on the site any more." });
  // the new name: the same kind of file, so its extension stays
  const oldBase = map.kind === "shapefile" ? map.name : map.filename.replace(/\.[^.]+$/, "");
  const ext = map.kind === "shapefile" ? "" : map.filename.slice(oldBase.length);
  const newBase = mapFiles.safeName(name.trim().replace(/\.[A-Za-z0-9]{2,4}$/, (e) => (e.toLowerCase() === ext.toLowerCase() || map.kind === "shapefile" ? "" : e))).replace(/[._-]+$/, "").slice(0, 150);
  if (!newBase || newBase === "_") return res.status(400).json({ error: "Type a new name (letters, numbers, - and _)." });
  if (newBase === oldBase) return res.status(400).json({ error: "That's its name already." });
  const folder = map.kind === "geotiff" ? "geotiff" : map.kind === "scan" ? "cavemaps" : "shapefiles";
  const moves = map.kind === "shapefile"
    ? shpFiles.filter((f) => f.name.slice(0, f.name.length - path.extname(f.name).length) === oldBase)
      .map((f) => [`shapefiles/${f.name}`, `shapefiles/${newBase}${path.extname(f.name)}`])
    : [[`${folder}/${map.filename}`, `${folder}/${newBase}${ext}`]];
  const newKey = map.kind === "shapefile" ? `shapefile:${newBase}` : mapFiles.mapKey(`${newBase}${ext}`);
  if (all.some((m) => m.key === newKey)) return res.status(409).json({ error: `There's already a map named ${newBase}${ext}.` });
  const done = [];
  try {
    for (const [from, to] of moves) {
      await fileStore.rename("maps", from, to);
      done.push([from, to]);
    }
  } catch (err) {
    // put back what was renamed, so a shapefile never ends up half renamed
    for (const [from, to] of done.reverse()) await fileStore.rename("maps", to, from).catch(() => {});
    fileStore.invalidate("maps");
    if (err.code === "EEXIST") return res.status(409).json({ error: `There's already a file named ${newBase}. Pick another name.` });
    return fileStoreError(res, err, "Couldn't rename the map.");
  }
  fileStore.invalidate("maps");
  // everything that points at the old name follows it
  const links = loadMapLinks();
  if (links.links[key]) { links.links[newKey] = links.links[key]; delete links.links[key]; }
  if (links.dismissed[key]) { links.dismissed[newKey] = links.dismissed[key]; delete links.dismissed[key]; }
  saveMapLinks(links);
  const reviews = loadMapReviews();
  if (reviews[key]) {
    const rest = { ...reviews };
    const entry = { ...rest[key], files: rest[key].files.map((f) => (moves.find(([from]) => from === f) || [null, f])[1]) };
    delete rest[key];
    rest[newKey] = entry;
    saveMapReviews(rest);
  }
  const proposals = loadMapLinkProposals();
  if (proposals.some((p) => p.key === key)) saveMapLinkProposals(proposals.map((p) => (p.key === key ? { ...p, key: newKey } : p)));
  const newFile = map.kind === "shapefile" ? path.basename(moves.find(([, to]) => /\.(zip|shp)$/i.test(to))?.[1] || `${newBase}.shp`) : `${newBase}${ext}`;
  console.log(`Map ${key} renamed to ${newKey} by ${req.user.username}`);
  res.json({ ok: true, key: newKey, filename: newFile, name: newBase, message: `Renamed to ${map.kind === "shapefile" ? newBase : newFile}.` });
});

// A webmaster deletes a map from the site: every file it's made of (all of
// a shapefile's parts), and everything that points at it - its cave
// pairing, a pairing waiting for approval, its approval record.
app.post("/api/cave-maps/delete", authenticateToken, requireRole("webmaster"), requireNotReadOnly, express.json(), async (req, res) => {
  const { key } = req.body || {};
  if (typeof key !== "string" || !key) return res.status(400).json({ error: "Pick the map to delete." });
  let all, shpFiles;
  try {
    all = await listAllMapFilesIncludingPending();
    shpFiles = key.startsWith("shapefile:") ? await fileStore.list("maps", "shapefiles") : [];
  } catch (error) {
    return fileStoreError(res, error, "Could not read the map files.");
  }
  const map = all.find((m) => m.key === key);
  if (!map) return res.status(404).json({ error: "That map isn't on the site any more." });
  const folder = map.kind === "geotiff" ? "geotiff" : map.kind === "scan" ? "cavemaps" : "shapefiles";
  const files = map.kind === "shapefile"
    ? shpFiles.filter((f) => f.name.slice(0, f.name.length - path.extname(f.name).length) === map.name).map((f) => `shapefiles/${f.name}`)
    : [`${folder}/${map.filename}`];
  if (!files.length) return res.status(404).json({ error: "That map isn't on the site any more." });
  let removed = 0;
  try {
    for (const rel of files) {
      await fileStore.remove("maps", rel);
      removed++;
    }
  } catch (err) {
    fileStore.invalidate("maps");
    return fileStoreError(res, err, removed ? `Deleted ${removed} of the map's ${files.length} files, then couldn't delete the rest. Try again.` : "Couldn't delete the map.");
  }
  fileStore.invalidate("maps");
  const links = loadMapLinks();
  if (links.links[key] || links.dismissed[key]) { delete links.links[key]; delete links.dismissed[key]; saveMapLinks(links); }
  const reviews = loadMapReviews();
  if (reviews[key]) { const rest = { ...reviews }; delete rest[key]; saveMapReviews(rest); }
  const proposals = loadMapLinkProposals();
  if (proposals.some((p) => p.key === key)) saveMapLinkProposals(proposals.filter((p) => p.key !== key));
  const label = map.kind === "shapefile" ? map.name : map.filename;
  console.log(`Map ${key} (${files.length} file${files.length === 1 ? "" : "s"}) deleted by ${req.user.username}`);
  res.json({ ok: true, key, removed: files.length, message: `Deleted ${label}.` });
});

// ---- Pairing maps with caves (Cave Maps page) ----
// Anyone signed in can pair a map file with a cave from the database. A
// webmaster's or admin's pairing counts straight away; a member's waits on
// the Pending Submissions tab. A paired map leaves everyone's "not yet
// paired" list; a cave can have any number of maps (older and newer ones).
const MAP_LINK_PROPOSALS_FILE = path.join(DATA_DIR, "map-link-proposals.json");
function loadMapLinkProposals() {
  try {
    if (fs.existsSync(MAP_LINK_PROPOSALS_FILE)) {
      const d = JSON.parse(fs.readFileSync(MAP_LINK_PROPOSALS_FILE, "utf8"));
      if (Array.isArray(d)) return d.filter((p) => p && typeof p.id === "string" && typeof p.key === "string" && typeof p.caveId === "string");
    }
  } catch (err) {
    console.error("Error loading map pairings:", err);
  }
  return [];
}
function saveMapLinkProposals(list) {
  writeFileAtomicSync(MAP_LINK_PROPOSALS_FILE, JSON.stringify(list, null, 2));
}
const caveLabel = (id) => {
  const c = caveDatabase.find((x) => x.id === id);
  return c ? `${c.id} ${c.name || ""}`.trim() : id;
};

// The maps nobody has paired with a cave yet
app.get("/api/map-pairing/maps", authenticateToken, async (req, res) => {
  let all;
  try {
    all = await listAllMapFiles();
  } catch (error) {
    return fileStoreError(res, error, "Could not read the map files.");
  }
  const { links } = loadMapLinks();
  const proposals = loadMapLinkProposals();
  const me = req.user.username;
  const unpaired = all
    .filter((m) => !links[m.key])
    .map((m) => ({
      key: m.key, kind: m.kind, name: m.name, filename: m.filename,
      waiting: proposals.filter((p) => p.key === m.key).map((p) => ({ caveId: p.caveId, cave: caveLabel(p.caveId), mine: p.by === me })),
    }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  res.set("Cache-Control", "no-store");
  res.json({ maps: unpaired, pairedCount: all.length - unpaired.length, total: all.length });
});

app.post("/api/map-pairing", authenticateToken, requireNotReadOnly, express.json(), async (req, res) => {
  const { key, caveId } = req.body || {};
  if (typeof key !== "string" || key.length > 300) return res.status(400).json({ error: "Pick a map." });
  if (!isSafeRecordId(caveId) || !caveDatabase.some((c) => c.id === caveId)) return res.status(400).json({ error: "Pick a cave from the database." });
  let all;
  try {
    all = await listAllMapFiles();
  } catch (error) {
    return fileStoreError(res, error, "Could not read the map files.");
  }
  const map = all.find((m) => m.key === key);
  if (!map) return res.status(404).json({ error: "That map isn't on the site (or is still waiting for approval)." });
  const data = loadMapLinks();
  if (data.links[key]) return res.status(409).json({ error: `That map is already paired with ${caveLabel(data.links[key])}.` });
  const manager = req.user.role === "admin" || req.user.role === "webmaster";
  if (manager) {
    data.links[key] = caveId;
    if (data.dismissed[key]) data.dismissed[key] = data.dismissed[key].filter((c) => c !== caveId);
    saveMapLinks(data);
    saveMapLinkProposals(loadMapLinkProposals().filter((p) => p.key !== key));
    console.log(`Map ${key} paired with ${caveId} by ${req.user.username}`);
    return res.json({ ok: true, paired: true, message: `${map.filename} is now paired with ${caveLabel(caveId)}.` });
  }
  const proposals = loadMapLinkProposals();
  if (proposals.some((p) => p.key === key && p.caveId === caveId)) {
    return res.json({ ok: true, pending: true, message: `That pairing is already waiting for a webmaster or admin to approve it.` });
  }
  if (proposals.filter((p) => p.by === req.user.username).length >= 2000) return res.status(429).json({ error: "You have a lot of pairings waiting already. Try again once some are approved." });
  proposals.push({ id: crypto.randomBytes(8).toString("hex"), key, caveId, by: req.user.username, at: new Date().toISOString() });
  saveMapLinkProposals(proposals);
  res.json({ ok: true, pending: true, message: `Thanks! ${map.filename} → ${caveLabel(caveId)} will count once a webmaster or admin approves it.` });
});

app.get("/api/map-pairing/proposals", authenticateToken, requireRole("admin", "webmaster"), (req, res) => {
  const { links } = loadMapLinks();
  res.set("Cache-Control", "no-store");
  res.json(loadMapLinkProposals().map((p) => {
    const kind = p.key.slice(0, p.key.indexOf(":"));
    const filename = p.key.slice(p.key.indexOf(":") + 1);
    const folder = kind === "geotiff" ? "geotiff" : kind === "scan" ? "cavemaps" : null;
    return {
      id: p.id, key: p.key, kind, filename, caveId: p.caveId, cave: caveLabel(p.caveId), by: p.by, at: p.at,
      url: folder ? `/cave-maps/${folder}/${filename}` : null,
      alreadyPaired: links[p.key] ? caveLabel(links[p.key]) : null,
    };
  }));
});

app.post("/api/map-pairing/proposals/:id", authenticateToken, requireRole("admin", "webmaster"), requireNotReadOnly, express.json(), (req, res) => {
  const decision = req.body && req.body.decision;
  if (!["approve", "reject"].includes(decision)) return res.status(400).json({ error: "decision must be approve or reject." });
  const proposals = loadMapLinkProposals();
  const p = proposals.find((x) => x.id === String(req.params.id || ""));
  if (!p) return res.status(404).json({ error: "That pairing isn't waiting any more." });
  if (decision === "reject") {
    saveMapLinkProposals(proposals.filter((x) => x.id !== p.id));
    return res.json({ ok: true, decision });
  }
  if (!caveDatabase.some((c) => c.id === p.caveId)) return res.status(400).json({ error: "That cave is no longer in the database." });
  const data = loadMapLinks();
  if (data.links[p.key] && data.links[p.key] !== p.caveId) {
    return res.status(409).json({ error: `That map was already paired with ${caveLabel(data.links[p.key])}. Unpair it on that cave's profile first, or reject this one.` });
  }
  data.links[p.key] = p.caveId;
  saveMapLinks(data);
  // the map is paired now: any other suggestions for it are done with
  saveMapLinkProposals(proposals.filter((x) => x.key !== p.key));
  console.log(`Map pairing ${p.key} -> ${p.caveId} from ${p.by} approved by ${req.user.username}`);
  res.json({ ok: true, decision });
});

// Initialize global storage for database schemas
global.sqliteSchemas = {};

// GET /api/sqlite-hillshades/list
app.get("/api/sqlite-hillshades/list", authenticateToken, (req, res) => {
  console.log("→ [SERVER] GET /api/sqlite-hillshades/list");

  try {
    if (!fs.existsSync(sqliteHillshadesDir)) {
      console.log("Creating sqlite-hillshades directory...");
      fs.mkdirSync(sqliteHillshadesDir, { recursive: true });
      return res.json([]);
    }

    const files = fs
      .readdirSync(sqliteHillshadesDir)
      .filter(
        (file) =>
          file.endsWith(".sqlitedb") ||
          file.endsWith(".db") ||
          file.endsWith(".mbtiles")
      )
      .map((file) => {
        const filePath = path.join(sqliteHillshadesDir, file);
        const stats = fs.statSync(filePath);
        return {
          name: file,
          size: stats.size,
          modified: stats.mtime,
        };
      });

    console.log(`Found ${files.length} SQLite hillshade files`);
    res.json(files);
  } catch (error) {
    console.error("Error listing SQLite hillshades:", error);
    res.status(500).json({ error: "Failed to list SQLite hillshades" });
  }
});

// GET /api/sqlite-hillshades/bounds/:filename - FIXED FOR CUSTOM COORDINATES
app.get("/api/sqlite-hillshades/bounds/:filename", authenticateToken, (req, res) => {
  const filename = path.basename(req.params.filename);
  const dbPath = path.join(sqliteHillshadesDir, filename);

  console.log(`→ [SERVER] GET /api/sqlite-hillshades/bounds/${filename}`);

  if (!Database) {
    return res.status(500).json({
      error: "better-sqlite3 not available",
      bounds: [
        [24.5, -87.5],
        [31.0, -79.8],
      ],
      minZoom: 0,
      maxZoom: 18,
      method: "error_fallback",
    });
  }

  let db = null;
  try {
    db = new Database(dbPath, { readonly: true });

    // Get coordinate ranges and sample tile
    const ranges = db
      .prepare(
        `
      SELECT 
        MIN(z) as minZ, MAX(z) as maxZ,
        MIN(x) as minX, MAX(x) as maxX,
        MIN(y) as minY, MAX(y) as maxY,
        COUNT(*) as totalTiles
      FROM tiles
    `
      )
      .get();

    console.log(`Database ranges for ${filename}:`, ranges);

    // For now, return reasonable bounds for Florida cave mapping
    // You can adjust these based on your actual geographic coverage
    let bounds;

    if (filename.toLowerCase().includes("citrus")) {
      bounds = [
        [28.5, -82.8],
        [29.0, -82.2],
      ]; // Citrus County area
    } else if (filename.toLowerCase().includes("hernando")) {
      bounds = [
        [28.4, -82.7],
        [28.8, -82.3],
      ]; // Hernando County area
    } else if (filename.toLowerCase().includes("pasco")) {
      bounds = [
        [28.0, -82.8],
        [28.6, -82.2],
      ]; // Pasco County area
    } else if (filename.toLowerCase().includes("marion")) {
      bounds = [
        [28.8, -82.4],
        [29.4, -81.8],
      ]; // Marion County area
    } else if (filename.toLowerCase().includes("sumter")) {
      bounds = [
        [28.6, -82.2],
        [29.0, -81.8],
      ]; // Sumter County area
    } else {
      bounds = [
        [28.0, -83.0],
        [29.5, -81.5],
      ]; // General central Florida
    }

    const boundsData = {
      bounds: bounds,
      minZoom: ranges.minZ || 0,
      maxZoom: Math.min(ranges.maxZ + 5, 18), // Allow zooming beyond database max
      method: "county_based",
      tileCount: ranges.totalTiles,
      coordinateRanges: {
        x: [ranges.minX, ranges.maxX],
        y: [ranges.minY, ranges.maxY],
        z: [ranges.minZ, ranges.maxZ],
      },
    };

    console.log(`Bounds for ${filename}:`, boundsData);

    db.close();
    res.json(boundsData);
  } catch (error) {
    if (db && db.open) db.close(); // also when something went wrong part-way
    console.error(`Error getting bounds for ${filename}:`, error);
    res.status(500).json({
      error: "Could not read this hillshade.",
      bounds: [
        [28.0, -83.0],
        [29.5, -81.5],
      ],
      minZoom: 0,
      maxZoom: 18,
      method: "error_fallback",
    });
  }
});

// GET /api/sqlite-hillshades/tiles/:filename/:z/:x/:y - GEOGRAPHIC ALIGNMENT FIX
app.get("/api/sqlite-hillshades/tiles/:filename/:z/:x/:y", authenticateToken, (req, res) => {
  const { z, x, y } = req.params;
  const filename = path.basename(req.params.filename);
  const dbPath = path.join(sqliteHillshadesDir, filename);

  const webZ = parseInt(z);
  const webX = parseInt(x);
  const webY = parseInt(y);

  if (!Database || !fs.existsSync(dbPath)) {
    return res.status(404).send("Database file not found");
  }

  let db = null;
  try {
    db = new Database(dbPath, { readonly: true });

    // Get the highest zoom level and tile bounds
    const maxZoom = db.prepare(`SELECT MAX(z) as maxZ FROM tiles`).get().maxZ;
    const bounds = db
      .prepare(
        `
      SELECT 
        MIN(x) as minX, MAX(x) as maxX,
        MIN(y) as minY, MAX(y) as maxY
      FROM tiles WHERE z = ?
    `
      )
      .get(maxZoom);

    // ADJUSTED geographic bounds for better alignment
    // Based on your tile coordinates, let's try different bounds
    let lat1, lat2, lng1, lng2;

    if (filename.toLowerCase().includes("citrus")) {
      // More precise Citrus County bounds
      lat1 = 28.75;
      lat2 = 29.15; // Slightly adjusted
      lng1 = -82.75;
      lng2 = -82.25; // Slightly adjusted
    } else {
      // Default bounds
      lat1 = 28.5;
      lat2 = 29.0;
      lng1 = -82.8;
      lng2 = -82.2;
    }

    function deg2num(lat_deg, lon_deg, zoom) {
      const lat_rad = (lat_deg * Math.PI) / 180;
      const n = Math.pow(2, zoom);
      const xtile = Math.floor(((lon_deg + 180) / 360) * n);
      const ytile = Math.floor(
        ((1 - Math.asinh(Math.tan(lat_rad)) / Math.PI) / 2) * n
      );
      return [xtile, ytile];
    }

    // Calculate web mercator bounds
    const [webMinX, webMaxY] = deg2num(lat1, lng1, webZ);
    const [webMaxX, webMinY] = deg2num(lat2, lng2, webZ);

    // Check if tile is in coverage area
    if (webX < webMinX || webX > webMaxX || webY < webMinY || webY > webMaxY) {
      return res.status(404).send("Outside coverage area");
    }

    // IMPROVED mapping with sub-pixel precision
    const webRangeX = webMaxX - webMinX;
    const webRangeY = webMaxY - webMinY;
    const dbRangeX = bounds.maxX - bounds.minX;
    const dbRangeY = bounds.maxY - bounds.minY;

    // Use floating point for better precision
    const normalizedX = (webX - webMinX) / webRangeX;
    const normalizedY = (webY - webMinY) / webRangeY;

    const targetDbX = bounds.minX + normalizedX * dbRangeX;
    const targetDbY = bounds.minY + normalizedY * dbRangeY;

    // Round to nearest integer for tile lookup
    const dbX = Math.round(targetDbX);
    const dbY = Math.round(targetDbY);

    console.log(
      `→ [TILE] ${filename}/${webZ}/${webX}/${webY} -> db(${maxZoom},${dbX},${dbY})`
    );

    // Try exact match first, then closest
    let row = db
      .prepare(
        `
      SELECT image FROM tiles WHERE z = ? AND x = ? AND y = ?
    `
      )
      .get(maxZoom, dbX, dbY);

    if (!row) {
      // Find closest tile if exact match doesn't exist
      row = db
        .prepare(
          `
        SELECT image, x, y, ABS(x - ?) + ABS(y - ?) as distance
        FROM tiles WHERE z = ?
        ORDER BY distance LIMIT 1
      `
        )
        .get(dbX, dbY, maxZoom);
    }

    if (row && row.image) {
      res.set("Content-Type", "image/png");
      res.set("Cache-Control", "private, max-age=3600"); // signed-in content: not for shared caches
      res.send(row.image);
    } else {
      res.status(404).send("No tiles found");
    }

    db.close();
  } catch (error) {
    if (db && db.open) db.close(); // also when something went wrong part-way
    console.error(`Database error:`, error);
    res.status(500).send("Could not read this hillshade.");
  }
});

// Add this endpoint to help calibrate geographic bounds
app.get("/api/sqlite-hillshades/calibrate/:filename", authenticateToken, requireRole("webmaster"), (req, res) => {
  const filename = path.basename(req.params.filename);
  const dbPath = path.join(sqliteHillshadesDir, filename);

  if (!Database || !fs.existsSync(dbPath)) {
    return res.status(404).json({ error: "Database not found" });
  }

  let db = null;
  try {
    db = new Database(dbPath, { readonly: true });

    const maxZoom = db.prepare(`SELECT MAX(z) as maxZ FROM tiles`).get().maxZ;

    // Get corner tiles to help determine geographic bounds
    const corners = db
      .prepare(
        `
      SELECT 
        MIN(x) as minX, MAX(x) as maxX,
        MIN(y) as minY, MAX(y) as maxY
      FROM tiles WHERE z = ?
    `
      )
      .get(maxZoom);

    // Get sample tiles at corners
    const cornerTiles = [
      db
        .prepare(
          `SELECT x, y FROM tiles WHERE z = ? AND x = ? AND y = ? LIMIT 1`
        )
        .get(maxZoom, corners.minX, corners.minY),
      db
        .prepare(
          `SELECT x, y FROM tiles WHERE z = ? AND x = ? AND y = ? LIMIT 1`
        )
        .get(maxZoom, corners.maxX, corners.minY),
      db
        .prepare(
          `SELECT x, y FROM tiles WHERE z = ? AND x = ? AND y = ? LIMIT 1`
        )
        .get(maxZoom, corners.minX, corners.maxY),
      db
        .prepare(
          `SELECT x, y FROM tiles WHERE z = ? AND x = ? AND y = ? LIMIT 1`
        )
        .get(maxZoom, corners.maxX, corners.maxY),
    ].filter((t) => t);

    db.close();

    res.json({
      filename,
      maxZoom,
      tileCorners: corners,
      cornerTiles,
      suggestedTestUrls: [
        `http://localhost:3000/api/sqlite-hillshades/tiles/${filename}/0/${corners.minX}/${corners.minY}`,
        `http://localhost:3000/api/sqlite-hillshades/tiles/${filename}/0/${corners.maxX}/${corners.maxY}`,
      ],
    });
  } catch (error) {
    if (db && db.open) db.close(); // also when something went wrong part-way
    res.status(500).json({ error: "Could not read this hillshade." });
  }
});

// Add this debug route to check database structure
app.get("/api/sqlite-hillshades/debug/:filename", authenticateToken, requireRole("webmaster"), (req, res) => {
  const filename = path.basename(req.params.filename);
  const dbPath = path.join(sqliteHillshadesDir, filename);

  if (!Database || !fs.existsSync(dbPath)) {
    return res.status(404).json({ error: "Database not found" });
  }

  let db = null;
  try {
    db = new Database(dbPath, { readonly: true });

    // Check column names
    const columns = db.prepare("PRAGMA table_info(tiles)").all();

    // Get a sample tile to see what data is available
    const sample = db.prepare("SELECT * FROM tiles LIMIT 1").get();

    db.close();

    // Convert sample to show column names and data types (without binary data)
    const sampleInfo = {};
    if (sample) {
      Object.keys(sample).forEach((key) => {
        if (Buffer.isBuffer(sample[key])) {
          sampleInfo[key] = `<binary data, ${sample[key].length} bytes>`;
        } else {
          sampleInfo[key] = sample[key];
        }
      });
    }

    res.json({
      filename,
      columns: columns.map((c) => ({ name: c.name, type: c.type })),
      sampleData: sampleInfo,
    });
  } catch (error) {
    if (db && db.open) db.close(); // also when something went wrong part-way
    res.status(500).json({ error: "Could not read this hillshade." });
  }
});

// TEMPORARY: Debug your specific database
app.get("/api/sqlite-hillshades/debug-db/:filename", authenticateToken, requireRole("webmaster"), (req, res) => {
  const filename = path.basename(req.params.filename);
  const dbPath = path.join(sqliteHillshadesDir, filename);

  if (!Database || !fs.existsSync(dbPath)) {
    return res.status(404).json({ error: "Database not found" });
  }

  let db = null;
  try {
    db = new Database(dbPath, { readonly: true });

    // Get all tables
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table'")
      .all();
    console.log(
      `Tables in ${filename}:`,
      tables.map((t) => t.name)
    );

    // Get tiles table structure
    const columns = db.prepare("PRAGMA table_info(tiles)").all();
    console.log(`Columns in tiles table:`, columns);

    // Get a few sample rows
    const samples = db.prepare("SELECT * FROM tiles LIMIT 3").all();

    // Get total count
    const count = db.prepare("SELECT COUNT(*) as total FROM tiles").get();

    db.close();

    res.json({
      filename,
      tables: tables.map((t) => t.name),
      columns: columns,
      sampleCount: samples.length,
      totalTiles: count.total,
      sampleData: samples.map((row) => {
        const result = {};
        Object.keys(row).forEach((key) => {
          if (key === "tile_data" || key === "image") {
            result[key] = `<binary data, ${
              row[key] ? row[key].length : 0
            } bytes>`;
          } else {
            result[key] = row[key];
          }
        });
        return result;
      }),
    });
  } catch (error) {
    if (db && db.open) db.close(); // also when something went wrong part-way
    res.status(500).json({ error: "Could not read this hillshade." });
  }
});

// TEMPORARY: Check what coordinates exist in your database
app.get("/api/sqlite-hillshades/test-coords/:filename", authenticateToken, requireRole("webmaster"), (req, res) => {
  const filename = path.basename(req.params.filename);
  const dbPath = path.join(sqliteHillshadesDir, filename);

  if (!Database || !fs.existsSync(dbPath)) {
    return res.status(404).json({ error: "Database not found" });
  }

  let db = null;
  try {
    db = new Database(dbPath, { readonly: true });

    // Get coordinate ranges
    const ranges = db
      .prepare(
        `
      SELECT 
        MIN(z) as minZ, MAX(z) as maxZ,
        MIN(x) as minX, MAX(x) as maxX,
        MIN(y) as minY, MAX(y) as maxY,
        COUNT(*) as totalTiles
      FROM tiles
    `
      )
      .get();

    // Get some sample coordinates
    const samples = db
      .prepare(
        `
      SELECT z, x, y FROM tiles 
      ORDER BY z, x, y 
      LIMIT 10
    `
      )
      .all();

    db.close();

    res.json({
      filename,
      ranges,
      samples,
      testUrls: samples.map(
        (tile) =>
          `http://localhost:3000/api/sqlite-hillshades/tiles/${filename}/${tile.z}/${tile.x}/${tile.y}`
      ),
    });
  } catch (error) {
    if (db && db.open) db.close(); // also when something went wrong part-way
    res.status(500).json({ error: "Could not read this hillshade." });
  }
});

// Get all users (for account management)
app.get("/api/users", authenticateToken, requireRole("webmaster"), (req, res) => {
  try {
    const users = loadUsers();
    const numberLedger = loadMemberNumbers();
    
    // Remove passwords from response for security
    const safeUsers = users.map(user => ({
      id: user.id,
      username: user.username,
      email: user.email,
      fullName: user.fullName,
      firstName: user.firstName || "",
      lastName: user.lastName || "",
      nssNumber: user.nssNumber || "",
      memberNumber: user.memberNumber || null,
      // a sign-up awaiting approval: the number of the member it matches, if any
      ...(user.status === "pending" ? { returningMemberNumber: existingMemberNumberFor(numberLedger, user) } : {}),
      role: user.role,
      status: user.status,
      created: user.created,
      lastLogin: user.lastLogin,
      loginAttempts: user.loginAttempts,
      isEmailVerified: user.isEmailVerified,
      emailUnconfirmed: isEmailUnconfirmed(user),
      twoFactorEnabled: !!user.twoFactorEnabled || staffMustUseTwoFactor(user),
      allowedStates: getAllowedStatesForUser(user), // null for admin/webmaster = unrestricted
      loginIPs: user.loginIPs || [],
      signupIP: user.signupIP || null,
      restricted: isRestricted(user),
      restrictedUntil: isRestricted(user) && !user.restrictedIndefinitely ? user.restrictedUntil : null,
      restrictedReason: isRestricted(user) ? user.restrictedReason || "" : null,
      isActive: user.status === "active",
      isTreasurer: isTreasurerAccount(user),
      dues: duesView(user),
    }));
    
    res.json(safeUsers);
  } catch (error) {
    console.error('Error loading users:', error);
    res.status(500).json({ error: "Failed to load users" });
  }
});

// Lets a webmaster create a normal member account directly from Account
// Management, active immediately - unlike the public self-registration
// flow (POST /api/create-account above), which always starts "pending"
// and needs separate approval. A webmaster creating the account directly
// is already that approval, so this skips the pending step. Role is
// always "member"; use /api/change-user-role afterward to promote it.
app.post("/api/create-user", authenticateToken, requireRole("webmaster"), requireRecentAuth, express.json(), async (req, res) => {
  try {
    const { username, email, password } = req.body;

    if (!username || !email || !password || typeof username !== "string" || typeof email !== "string" || typeof password !== "string") {
      return res.status(400).json({ error: "Username, email, and password are required" });
    }
    const names = nameFields(req, res);
    if (!names) return;
    const nssGiven = req.body.nssNumber !== undefined && String(req.body.nssNumber).trim() !== "";
    const nssNumber = nssGiven ? cleanNssNumber(req.body.nssNumber) : "";
    if (nssGiven && !nssNumber) return res.status(400).json({ error: NSS_NUMBER_MESSAGE });
    // Same charset restriction as public self-registration - this username/
    // email is rendered in the Account Management table too (escapeStatsHtml()
    // on render is the other half of this defense-in-depth pair).
    if (!isValidUsername(username)) {
      return res.status(400).json({ error: USERNAME_MESSAGE });
    }
    // No profanity, slurs or gruesome words (lib/username-filter.js)
    if (isOffensiveName(username)) {
      return res.status(400).json({ error: OFFENSIVE_NAME_MESSAGE });
    }
    if (!/^[^\s<>"'&]+@[^\s<>"'&]+\.[^\s<>"'&]+$/.test(email)) {
      return res.status(400).json({ error: "Please enter a valid email address." });
    }
    // Real-looking address whose domain can actually receive email, not a
    // disposable inbox or a typo like gmial.com (lib/email-check.js)
    const emailCheck = await checkEmail(email, { dns: EMAIL_DNS_CHECK });
    if (!emailCheck.ok) {
      return res.status(400).json({ error: emailCheck.reason, suggestion: emailCheck.suggestion });
    }
    if (email.length > 254) {
      return res.status(400).json({ error: "Please enter a valid email address." });
    }
    const weak = passwordProblem(password, { username, email });
    if (weak) return res.status(400).json({ error: weak });

    const users = loadUsers();
    if (isUsernameInUse(users, username)) {
      return res.status(400).json({ error: "Username already exists" });
    }
    if (users.find((u) => String(u.email).toLowerCase() === email.toLowerCase())) {
      return res.status(400).json({ error: "Email already exists" });
    }
    // A webmaster may deliberately bring a given-up username back
    unretireUsername(username);

    const passwordHash = await bcrypt.hash(password, 12);

    const newUser = {
      id: `member-${Date.now()}`,
      username,
      email,
      passwordHash,
      firstName: names.firstName,
      lastName: names.lastName,
      fullName: names.fullName,
      nssNumber,
      role: "member",
      status: "active",
      created: new Date().toISOString(),
      lastLogin: null,
      loginAttempts: 0,
      isEmailVerified: true,
      twoFactorEnabled: false,
      loginIPs: [],
    };

    users.push(newUser);
    saveUsers(users);

    res.json({ success: true, message: `Account "${username}" created and active.` });
  } catch (error) {
    console.error("Error creating user:", error);
    res.status(500).json({ error: "Failed to create user" });
  }
});

// Change user role
app.post("/api/change-user-role", authenticateToken, requireRole("webmaster"), requireRecentAuth, express.json(), (req, res) => {
  try {
    const { username, newRole } = req.body;
    
    if (!username || !newRole) {
      return res.status(400).json({ error: "Username and new role are required" });
    }
    
    if (!['member', 'admin', 'webmaster'].includes(newRole)) {
      return res.status(400).json({ error: "Invalid role" });
    }
    
    const users = loadUsers();
    const userIndex = users.findIndex(u => u.username === username);

    if (userIndex === -1) {
      return res.status(404).json({ error: "User not found" });
    }

    // Webmaster accounts are the top of the permission ladder and never
    // hold any other role - mirrors the account-management UI, which
    // doesn't offer a role control for webmaster rows at all, and the
    // existing "can't delete a webmaster" rule below.
    if (users[userIndex].role === 'webmaster') {
      return res.status(403).json({ error: "Cannot change a webmaster's role." });
    }

    users[userIndex].role = newRole;
    saveUsers(users);
    
    res.json({ success: true, message: `Role changed to ${newRole}` });
  } catch (error) {
    console.error('Error changing user role:', error);
    res.status(500).json({ error: "Failed to change user role" });
  }
});

// Toggle user status (active/inactive)
// Ends an automatic restriction early (see "Suspicious activity")
app.post("/api/users/:username/lift-restriction", authenticateToken, requireRole("webmaster"), requireRecentAuth, (req, res) => {
  const users = loadUsers();
  const user = users.find((u) => u.username === req.params.username);
  if (!user) return res.status(404).json({ error: "User not found" });
  if (!isRestricted(user)) return res.status(400).json({ error: "This account isn't restricted." });
  delete user.restrictedUntil;
  delete user.restrictedIndefinitely;
  delete user.restrictedReason;
  user.restrictionLog = [
    ...(user.restrictionLog || []),
    { at: new Date().toISOString(), action: "Restriction Lifted", details: `Lifted early by ${req.user.username}`, ip: req.ip },
  ].slice(-50);
  saveUsers(users);
  suspicionByUser.delete(user.username);
  res.json({ success: true });
});

// "Send reset link" in Account Management: emails the account a one-time link
// to set a new password. Nothing changes unless they use it before it expires
// (ADMIN_RESET_LINK_HOURS); the webmaster never sees or sets the password.
// Sending again replaces the earlier link.
app.post("/api/users/:username/send-password-reset", authenticateToken, requireRole("webmaster"), async (req, res) => {
  const users = loadUsers();
  const user = users.find((u) => u.username === req.params.username);
  if (!user) return res.status(404).json({ error: "User not found" });
  if (user.status === "pending") return res.status(400).json({ error: "This account hasn't been approved yet." });
  if (!user.email) return res.status(400).json({ error: "This account has no email address." });
  // Same limit as "Forgot Password?": one reset email per account every 5 minutes
  if (user.resetRequestedAt && Date.now() - new Date(user.resetRequestedAt).getTime() < 5 * 60 * 1000) {
    return res.status(429).json({ error: "A reset email was sent to this account in the last 5 minutes. Please wait before sending another." });
  }
  const rawToken = crypto.randomBytes(32).toString("hex");
  try {
    await sendPasswordResetEmail(user, `${siteOrigin(req)}/?resetToken=${rawToken}`, { byWebmaster: true });
  } catch (err) {
    console.error(`Failed to send a password reset email to ${user.email}:`, err.message);
    return res.status(502).json({ error: "The email could not be sent. Check Email Diagnostics in Website Management." });
  }
  // Saved only once the email is on its way, on a fresh copy so a change made
  // while it was sending isn't lost
  const fresh = loadUsers();
  const target = fresh.find((u) => u.username === user.username);
  if (!target) return res.status(404).json({ error: "User not found" });
  target.resetRequestedAt = new Date().toISOString();
  target.resetTokenHash = hashResetToken(rawToken);
  target.resetTokenExpires = new Date(Date.now() + ADMIN_RESET_LINK_HOURS * 60 * 60 * 1000).toISOString();
  addDuesLog(target, "Password Reset Link Sent", req.user.username, `Reset link emailed to ${target.email}, valid ${ADMIN_RESET_LINK_HOURS} hours`);
  saveUsers(fresh, { backup: false });
  res.json({ success: true, email: target.email, hours: ADMIN_RESET_LINK_HOURS });
});

app.post("/api/toggle-user-status", authenticateToken, requireRole("webmaster"), express.json(), (req, res) => {
  try {
    const { username, isActive } = req.body;
    
    if (!username || typeof isActive !== 'boolean') {
      return res.status(400).json({ error: "Username and status are required" });
    }
    
    const users = loadUsers();
    const userIndex = users.findIndex(u => u.username === username);

    if (userIndex === -1) {
      return res.status(404).json({ error: "User not found" });
    }

    // Webmaster accounts can't be disabled from here - see the matching
    // note on /api/change-user-role.
    if (users[userIndex].role === 'webmaster') {
      return res.status(403).json({ error: "Cannot change a webmaster's status." });
    }

    users[userIndex].status = isActive ? "active" : "inactive";
    saveUsers(users);
    
    res.json({ success: true, message: `User ${isActive ? 'activated' : 'deactivated'}` });
  } catch (error) {
    console.error('Error toggling user status:', error);
    res.status(500).json({ error: "Failed to toggle user status" });
  }
});

// Delete user
app.delete("/api/delete-user", authenticateToken, requireRole("webmaster"), requireRecentAuth, express.json(), (req, res) => {
  try {
    const { username } = req.body;
    
    if (!username) {
      return res.status(400).json({ error: "Username is required" });
    }
    
    const users = loadUsers();
    const userIndex = users.findIndex(u => u.username === username);
    
    if (userIndex === -1) {
      return res.status(404).json({ error: "User not found" });
    }
    
    // Don't allow deleting webmaster accounts
    if (users[userIndex].role === 'webmaster') {
      return res.status(403).json({ error: "Cannot delete webmaster accounts" });
    }
    
    const [removed] = users.splice(userIndex, 1);
    saveUsers(users);
    // Keeps the name from being picked up by someone else, who would then
    // own this account's narratives
    retireUsername(removed.username, removed.id);

    res.json({ success: true, message: "User deleted successfully" });
  } catch (error) {
    console.error('Error deleting user:', error);
    res.status(500).json({ error: "Failed to delete user" });
  }
});

// Get security logs
// ---- Backups & Recovery: full-site snapshots ------------------------------
// One file holding every data file the site needs (lib/snapshots.js), made
// automatically once a day, on demand, and right before every restore, so
// the site's data can be put back in one step from Website Management.
// They're kept by date, so a burst of bad edits can't flush the good ones.
const SNAPSHOT_DIR = path.join(DATA_DIR, "snapshots");
const snapshots = createSnapshotStore({
  dir: SNAPSHOT_DIR,
  files: {
    users: USERS_FILE,
    caveDatabase: CAVE_DB_FILE,
    submissions: submissionsFile,
    siteConfig: SITE_CONFIG_FILE,
    feedback: FEEDBACK_FILE,
    votes: VOTES_FILE,
    meetings: MEETINGS_FILE,
    caveJump: CAVE_JUMP_FILE,
    siteUpdatesVisibility: SITE_UPDATES_VISIBILITY_FILE,
    retiredUsernames: RETIRED_USERNAMES_FILE,
    memberNumbers: MEMBER_NUMBERS_FILE,
    imageOwners: IMAGE_OWNERS_FILE,
    mapLinks: MAP_LINKS_FILE,
    mapLinkProposals: MAP_LINK_PROPOSALS_FILE,
  },
  narrativeDir: NARRATIVE_DIR,
  writeFileAtomicSync,
  // a snapshot holds members' details decrypted, so it restores on any server
  codec: {
    users: {
      decode: (text) => { try { return JSON.stringify(dataCrypto.decryptRecords(DATA_KEY, JSON.parse(text)), null, 2); } catch { return text; } },
      encode: (text) => { try { return JSON.stringify(dataCrypto.encryptRecords(DATA_KEY, JSON.parse(text)), null, 2); } catch { return text; } },
    },
  },
  // ...and the snapshot files kept here are encrypted with the data key
  seal: (buffer) => dataCrypto.sealWithKey(DATA_KEY, buffer),
  open: (buffer) => dataCrypto.openWithKey(DATA_KEY, buffer),
});

// Files written before encryption at rest are encrypted once, at startup: the
// account and sign-up files, the copies of the account file kept before each
// change, and the snapshot files. Nothing is lost if this is interrupted - it
// just carries on next time.
function encryptExistingData() {
  let done = 0;
  try {
    for (const file of [USERS_FILE, PENDING_SIGNUPS_FILE]) {
      if (!fs.existsSync(file)) continue;
      const list = JSON.parse(fs.readFileSync(file, "utf8"));
      if (dataCrypto.hasPlainFields(list)) { writeFileAtomicSync(file, JSON.stringify(dataCrypto.encryptRecords(DATA_KEY, list), null, 2)); done++; }
    }
    if (fs.existsSync(BACKUP_DIR)) {
      for (const f of fs.readdirSync(BACKUP_DIR)) {
        if (!/^users\..*\.json$/.test(f)) continue;
        const file = path.join(BACKUP_DIR, f);
        try {
          const list = JSON.parse(fs.readFileSync(file, "utf8"));
          if (dataCrypto.hasPlainFields(list)) { writeFileAtomicSync(file, JSON.stringify(dataCrypto.encryptRecords(DATA_KEY, list), null, 2)); done++; }
        } catch (err) { console.error(`Could not encrypt ${f}:`, err.message); }
      }
    }
    if (fs.existsSync(SNAPSHOT_DIR)) {
      for (const f of fs.readdirSync(SNAPSHOT_DIR)) {
        if (!f.endsWith(".json.gz")) continue;
        const file = path.join(SNAPSHOT_DIR, f);
        const buf = fs.readFileSync(file);
        if (dataCrypto.isKeySealed(buf)) continue;
        writeFileAtomicSync(file, dataCrypto.sealWithKey(DATA_KEY, buf));
        done++;
      }
    }
  } catch (err) {
    console.error("Encrypting existing data failed (will try again at the next start):", err.message);
  }
  if (done) console.log(`Encrypted ${done} existing data file(s) at rest.`);
}
encryptExistingData();

// Emails webmasters if a lot of data vanished since the previous backup -
// the most likely sign of a malicious or accidental mass deletion
function checkForDataLoss(previous, latest) {
  if (!previous || !latest) return null;
  const drops = [];
  for (const [key, label] of [["accounts", "accounts"], ["caves", "caves"], ["narratives", "narratives"], ["submissions", "submissions"]]) {
    const before = previous.counts[key] || 0;
    const after = latest.counts[key] || 0;
    if (before - after >= 5 && after <= before * 0.9) drops.push(`${label}: ${before} -> ${after}`);
  }
  if (!drops.length) return null;
  sendAdminNotification(
    getNotificationRecipients(["webmaster"]),
    "Florida Cave and Karst Survey - Large drop in site data",
    `The latest backup (${latest.createdAt}) has much less data than the one before it (${previous.createdAt}):\n\n` +
      drops.join("\n") +
      "\n\nIf that wasn't intended, restore the earlier backup in Website Management > Backups & Recovery."
  ).catch((err) => console.error("Failed to send data-loss alert:", err));
  return drops;
}

function makeSnapshot(reason, by) {
  const previous = snapshots.list()[0];
  const meta = snapshots.create(reason, by);
  const drops = checkForDataLoss(previous, meta);
  if (drops) console.warn(`Backup ${meta.id} shows a large drop in data: ${drops.join("; ")}`);
  return meta;
}

function lastAutomaticSnapshot() {
  return snapshots.list().find((m) => m.reason === "automatic");
}
function runDailySnapshot() {
  try {
    const last = lastAutomaticSnapshot();
    if (!last || Date.now() - new Date(last.createdAt).getTime() > 23.5 * 60 * 60 * 1000) {
      const meta = makeSnapshot("automatic", "system");
      console.log(`Daily backup made: ${meta.id}`);
    }
  } catch (err) {
    console.error("Daily backup failed:", err);
  }
}
if (process.env.NODE_ENV !== "test") {
  setTimeout(runDailySnapshot, 60 * 1000).unref();
  setInterval(runDailySnapshot, 60 * 60 * 1000).unref();
}

// Puts a checked snapshot back, after backing up what's there now, reloads
// what the server keeps in memory, and signs every account out (a restore
// may be undoing an attacker's changes, including their sessions)
function restoreSnapshot(snapshot, by) {
  const problem = snapshots.validate(snapshot);
  if (problem) return { error: problem };
  const before = makeSnapshot("before-restore", by);
  snapshots.apply(snapshot);
  reloadCaveDatabase();
  siteConfig = loadSiteConfig();
  const users = loadUsers();
  users.forEach((u) => { u.tokenVersion = (u.tokenVersion || 0) + 1; });
  writeFileAtomicSync(USERS_FILE, JSON.stringify(dataCrypto.encryptRecords(DATA_KEY, users), null, 2));
  ipOwners.at = 0;
  console.warn(`Site data restored by ${by} from a backup made ${snapshot.createdAt || "(unknown date)"}; previous data saved as ${before.id}`);
  return { before };
}

async function confirmWebmasterPassword(req, res) {
  const password = req.body && req.body.password;
  const me = loadUsers().find((u) => u.username === req.user.username);
  const ok = isPasswordInput(password) && me && me.passwordHash && (await bcrypt.compare(password, me.passwordHash));
  if (!ok) passwordConfirmRefusal(req, res, "That password isn't right. Restoring needs your current password.");
  else passwordConfirmFailures.delete(req.user.username);
  return !!ok;
}

app.get("/api/snapshots", authenticateToken, requireRole("webmaster"), (req, res) => {
  const list = snapshots.list();
  const last = list.find((m) => m.reason === "automatic");
  res.set("Cache-Control", "no-store");
  res.json({
    current: snapshots.currentCounts(),
    lastAutomaticAt: last ? last.createdAt : null,
    totalSize: list.reduce((n, m) => n + (m.size || 0), 0),
    snapshots: list,
  });
});

// Deletes one cave record (webmaster only; Cave Database tab). A full backup
// is made first, so a deleted cave can be put back from Backups & Recovery.
// The request must repeat the cave's ID as confirmation. Its narratives and
// photos are left in place.
app.delete("/api/caves/:id", authenticateToken, requireRole("webmaster"), requireRecentAuth, requireNotReadOnly, express.json(), async (req, res) => {
  const id = String(req.params.id || "");
  if (!req.body || req.body.confirmId !== id) {
    return res.status(400).json({ error: "Deleting a cave needs its ID repeated as confirmation." });
  }
  const caves = loadCaveDatabaseFromDisk();
  const index = caves.findIndex((c) => c && c.id === id);
  if (index === -1) return res.status(404).json({ error: `No cave with ID ${id}.` });
  const removed = caves[index];
  try {
    const backup = makeSnapshot("before-delete", req.user.username);
    caves.splice(index, 1);
    await persistCaveDatabase(caves);
    console.warn(`Cave ${id} (${removed.name || "unnamed"}) deleted by ${req.user.username}; backup ${backup.id}`);
    res.json({ success: true, id, name: removed.name || "", backupId: backup.id, remaining: caves.length });
  } catch (err) {
    console.error("Failed to delete cave:", err);
    res.status(500).json({ error: "The cave couldn't be deleted." });
  }
});

app.post("/api/snapshots", authenticateToken, requireRole("webmaster"), (req, res) => {
  try {
    const meta = makeSnapshot("manual", req.user.username);
    res.json({ success: true, snapshot: meta });
  } catch (err) {
    console.error("Manual backup failed:", err);
    res.status(500).json({ error: "The backup couldn't be made." });
  }
});

app.post("/api/snapshots/:id/download", authenticateToken, requireRole("webmaster"), requireRecentAuth, express.json(), (req, res) => {
  const file = snapshots.fileFor(req.params.id);
  if (!file) return res.status(404).json({ error: "Backup not found." });
  const passphrase = backupPassphrase(req, res);
  if (!passphrase) return;
  const { snapshot, error } = snapshots.read(req.params.id);
  if (error) return res.status(500).json({ error });
  logDownload(req, { kind: "backup", file: path.basename(file) });
  sendBackupFile(res, snapshots.exportBuffer(snapshot, passphrase), `fcks-backup-${req.params.id}.fcsbackup`);
});

app.post("/api/snapshots/:id/restore", authenticateToken, requireRole("webmaster"), express.json(), async (req, res) => {
  if (!(await confirmWebmasterPassword(req, res))) return;
  const { snapshot, error } = snapshots.read(req.params.id);
  if (error) return res.status(400).json({ error });
  const result = restoreSnapshot(snapshot, req.user.username);
  if (result.error) return res.status(400).json({ error: result.error });
  res.json({ success: true, restoredFrom: snapshot.createdAt, savedCurrentAs: result.before.id });
});

// Restore from a backup file downloaded earlier (for when the server's own
// copies are gone too)
const backupUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 200 * 1024 * 1024, files: 1 } });
app.post("/api/snapshots/restore-upload", authenticateToken, requireRole("webmaster"), (req, res) => {
  backupUpload.single("backup")(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.message || "Upload failed" });
    if (!req.file) return res.status(400).json({ error: "Choose a backup file first." });
    // (an error thrown in this callback belongs to no request, and would
    // stop the whole server instead of failing this one upload)
    try {
      if (!(await confirmWebmasterPassword(req, res))) return;
      const passphrase = req.body && typeof req.body.passphrase === "string" ? req.body.passphrase.slice(0, 200) : undefined;
      const { snapshot, error, needsPassphrase } = snapshots.parse(req.file.buffer, { passphrase });
      if (error) return res.status(400).json({ error, needsPassphrase: !!needsPassphrase });
      const result = restoreSnapshot(snapshot, req.user.username);
      if (result.error) return res.status(400).json({ error: result.error });
      res.json({
        success: true,
        restoredFrom: snapshot.createdAt,
        savedCurrentAs: result.before.id,
        narrativesIncluded: !!snapshot.narratives,
      });
    } catch (restoreErr) {
      console.error("Restoring from an uploaded backup failed:", restoreErr);
      if (!res.headersSent) res.status(500).json({ error: "The backup couldn't be restored." });
    }
  });
});

// Security Alerts (Website Management): detected attacks grouped by the
// address they came from, newest first
app.get("/api/security-alerts", authenticateToken, requireRole("webmaster"), (req, res) => {
  const reviewedAt = securityLog.reviewedAt ? new Date(securityLog.reviewedAt).getTime() : 0;
  const byIp = new Map();
  for (const e of securityLog.events) {
    let g = byIp.get(e.ip);
    if (!g) {
      g = { ip: e.ip, firstAt: e.at, lastAt: e.at, count: 0, unreviewed: 0, categories: {}, severity: "low", attributions: [], events: [] };
      byIp.set(e.ip, g);
    }
    g.count++;
    if (new Date(e.at).getTime() > reviewedAt) g.unreviewed++;
    if (e.at < g.firstAt) g.firstAt = e.at;
    if (e.at > g.lastAt) g.lastAt = e.at;
    e.categories.forEach((c) => { g.categories[c] = (g.categories[c] || 0) + 1; });
    g.severity = attackDetect.worstSeverity([...Object.keys(g.categories)]);
    const key = JSON.stringify(e.attribution);
    if (!g.attributions.some((a) => JSON.stringify(a) === key)) g.attributions.push(e.attribution);
    g.events.push(e);
  }
  const rank = { member: 4, forged: 3, "ip-match": 2, anonymous: 1 };
  const groups = [...byIp.values()]
    .map((g) => {
      g.attributions.sort((a, b) => (rank[b.type] || 0) - (rank[a.type] || 0));
      g.who = describeAttribution(g.attributions[0]);
      g.whoType = g.attributions[0].type;
      const dropped = eventsPerIp.get(g.ip);
      g.notLogged = dropped && dropped.hour === Math.floor(Date.now() / 3600000) ? dropped.dropped : 0;
      g.events = g.events.slice(-10).reverse();
      return g;
    })
    .sort((a, b) => (a.lastAt < b.lastAt ? 1 : -1));
  res.set("Cache-Control", "no-store");
  res.json({
    reviewedAt: securityLog.reviewedAt,
    unreviewed: groups.reduce((n, g) => n + g.unreviewed, 0),
    totalEvents: securityLog.events.length,
    categoryLabels: attackDetect.CATEGORY_LABELS,
    lockouts: lockoutSummary(),
    groups: groups.slice(0, 200),
  });
});

// Every logged attack as a spreadsheet (CSV) or JSON, for keeping a record
// or sending to someone. Attackers choose the URLs and browser names, so a
// cell that a spreadsheet would run as a formula is made plain text.
function csvCell(v) {
  let t = v == null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(t)) t = "'" + t;
  return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
}

app.get("/api/security-alerts/export", authenticateToken, requireRole("webmaster"), (req, res) => {
  const stamp = new Date().toISOString().slice(0, 10);
  const events = [...securityLog.events].reverse();
  res.set("Cache-Control", "no-store");
  if (req.query.format === "json") {
    res.set("Content-Disposition", `attachment; filename="fcks-security-alerts-${stamp}.json"`);
    return res.json({ exportedAt: new Date().toISOString(), exportedBy: req.user.username, reviewedAt: securityLog.reviewedAt, events });
  }
  const header = ["Time (UTC)", "IP address", "Severity", "Attack type", "Who", "Method", "Address requested", "What was sent", "Outcome", "Browser / tool"];
  const rows = events.map((e) => [
    e.at,
    e.ip,
    e.severity,
    e.categories.map((c) => attackDetect.CATEGORY_LABELS[c] || c).join("; "),
    describeAttribution(e.attribution || { type: "anonymous" }),
    e.method,
    e.url,
    (e.samples || []).map((x) => `${x.field ? x.field + ": " : ""}${x.sample}`).join(" | "),
    e.detail || "",
    e.userAgent,
  ]);
  console.log(`Security alerts exported by ${req.user.username} (${events.length} events)`);
  res.set("Content-Type", "text/csv; charset=utf-8");
  res.set("Content-Disposition", `attachment; filename="fcks-security-alerts-${stamp}.csv"`);
  res.send("\uFEFF" + [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n");
});

app.post("/api/security-alerts/reviewed", authenticateToken, requireRole("webmaster"), (req, res) => {
  securityLog.reviewedAt = new Date().toISOString();
  saveSecurityLogSoon();
  res.json({ success: true, reviewedAt: securityLog.reviewedAt });
});

app.delete("/api/security-alerts", authenticateToken, requireRole("webmaster"), (req, res) => {
  const removed = securityLog.events.length;
  securityLog = { events: [], reviewedAt: new Date().toISOString(), virusFindsSeenUntil: securityLog.virusFindsSeenUntil || 0, fileServerFindsSeenUntil: securityLog.fileServerFindsSeenUntil || 0 };
  saveSecurityLogSoon();
  console.log(`Security alerts cleared by ${req.user.username} (${removed} events)`);
  res.json({ success: true, removed });
});

app.get("/api/security-logs", authenticateToken, requireRole("webmaster"), (req, res) => {
  try {
    // Create a simple security log from user login data
    const users = loadUsers();
    const logs = [];
    
    // How long each login lasted (newest sessions; open ones are "online now")
    const durationText = (ms) => {
      const mins = Math.max(0, Math.round(ms / 60000));
      if (mins < 1) return "under a minute";
      const h = Math.floor(mins / 60), m = mins % 60;
      return h ? `${h}h ${m}m` : `${m}m`;
    };
    const withSessions = new Set();
    sessionLog.slice(-1000).forEach((s) => {
      withSessions.add(s.username);
      const open = !s.end;
      const endMs = new Date(open ? s.lastSeen : s.end).getTime();
      const length = durationText(endMs - new Date(s.start).getTime());
      logs.push({
        timestamp: s.start,
        action: open ? "Session (online now)" : "Session",
        username: s.username,
        ipAddress: s.ip || "unknown",
        details: open
          ? `Online for ${length} so far${s.continued ? " (continued from an earlier login)" : ""}`
          : `Active for ${length} - ${s.endReason || "ended"}` +
            (s.continued ? " (continued from an earlier login)" : ""),
        durationMinutes: Math.round((endMs - new Date(s.start).getTime()) / 60000),
      });
    });

    users.forEach(user => {
      // Logins from before session history existed
      if (user.lastLogin && !withSessions.has(user.username)) {
        logs.push({
          timestamp: user.lastLogin,
          action: "Login",
          username: user.username,
          ipAddress: user.loginIPs ? user.loginIPs[user.loginIPs.length - 1] : "unknown",
          details: `Successful login`
        });
      }
      
      if (user.created) {
        logs.push({
          timestamp: user.created,
          action: "Account Created",
          username: user.username,
          // Where a self sign-up came from. Accounts from before this was
          // recorded fall back to their first address if they've never
          // logged in (the list is reordered by later logins).
          ipAddress: user.signupIP || (!user.lastLogin && user.loginIPs && user.loginIPs[0]) || "not recorded",
          details: user.signupIP ? `Signed up as a ${user.role}` : `Account created with role: ${user.role}`
        });
      }

      (user.restrictionLog || []).forEach((entry) => {
        logs.push({
          timestamp: entry.at,
          action: entry.action,
          username: user.username,
          ipAddress: entry.ip || "unknown",
          details: entry.details,
        });
      });

      (user.duesLog || []).forEach((entry) => {
        logs.push({
          timestamp: entry.at,
          action: entry.action,
          username: user.username,
          ipAddress: "system",
          details: entry.by ? `${entry.details} (by ${entry.by})` : entry.details,
        });
      });
    });

    // Sort by timestamp (newest first)
    logs.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
    
    res.json(logs);
  } catch (error) {
    console.error('Error loading security logs:', error);
    res.status(500).json({ error: "Failed to load security logs" });
  }
});

// Create account endpoint
// This is the public "Create New Account" form on the login page (see
// handleCreateAccount() in views/portal.html) - it must stay reachable by
// anyone, so it's rate-limited instead of authenticated.
const SIGNUP_SENT_REPLY = {
  success: true,
  emailConfirmationSent: true,
  message:
    "Check your email. Your account has NOT been created yet: it is created only when you open the " +
    `confirmation link we just sent, and the link expires in ${EMAIL_VERIFY_MINUTES} minutes. An administrator then reviews it before you can log in.`,
};
app.post("/api/create-account", authLimiter, express.json(), async (req, res) => {
  try {
    const { username, email, password } = req.body;

    if (!username || !email || !password || typeof username !== "string" || typeof email !== "string" || typeof password !== "string") {
      return res.status(400).json({ error: "Username, email, and password are required" });
    }
    // This route is unauthenticated (anyone can self-register), and both
    // fields are later rendered as HTML in the webmaster's Account
    // Management tab - restricting the charset here is what stops someone
    // from signing up with a username/email containing HTML/JS syntax in
    // the first place, as defense-in-depth alongside escaping on render.
    if (!isValidUsername(username)) {
      return res.status(400).json({ error: USERNAME_MESSAGE });
    }
    // No profanity, slurs or gruesome words (lib/username-filter.js)
    if (isOffensiveName(username)) {
      return res.status(400).json({ error: OFFENSIVE_NAME_MESSAGE });
    }
    if (isStaffLikeUsername(username)) {
      return res.status(400).json({ error: "Username already exists" });
    }
    if (email.length > 254 || !/^[^\s<>"'&]+@[^\s<>"'&]+\.[^\s<>"'&]+$/.test(email)) {
      return res.status(400).json({ error: "Please enter a valid email address." });
    }
    // Real-looking address whose domain can actually receive email, not a
    // disposable inbox or a typo like gmial.com (lib/email-check.js)
    const emailCheck = await checkEmail(email, { dns: EMAIL_DNS_CHECK });
    if (!emailCheck.ok) {
      return res.status(400).json({ error: emailCheck.reason, suggestion: emailCheck.suggestion });
    }
    const weak = passwordProblem(password, { username, email });
    if (weak) return res.status(400).json({ error: weak });
    const names = nameFields(req, res);
    if (!names) return;
    const nssNumber = cleanNssNumber(req.body.nssNumber);
    if (!nssNumber) return res.status(400).json({ error: NSS_NUMBER_MESSAGE });

    let users = loadUsers();
    if (usersFileUnreadable) {
      // Can't tell whether the name or address is taken
      return res.status(500).json({ error: "Sign-up is temporarily unavailable. Please try again later." });
    }

    // An unconfirmed sign-up from before confirmation came first, whose
    // link ran out, gives way to this one
    const sameName = (u) => String(u.username).toLowerCase() === username.toLowerCase();
    const sameEmail = (u) => String(u.email).toLowerCase() === email.toLowerCase();
    const abandoned = users.filter((u) => isAbandonedSignup(u) && (sameName(u) || sameEmail(u)));
    if (abandoned.length) {
      users = users.filter((u) => !abandoned.includes(u));
      saveUsers(users);
    }

    // Check if username or email already belongs to an account
    if (isUsernameInUse(users, username) || isUsernameRetired(username, null)) {
      return res.status(400).json({ error: "Username already exists" });
    }
    // An address that already has an account gets the very same reply as a
    // new sign-up (after the same password-hashing time), and the email goes
    // to that account's owner instead - so sign-up can't be used to find out
    // whether someone is a member (forgot-password already works this way).
    const existingByEmail = users.find((u) => String(u.email).toLowerCase() === email.toLowerCase());
    if (existingByEmail) {
      await bcrypt.hash(password, 12);
      // at most one of these notices an hour per account
      const lastNotice = existingByEmail.signupAttemptNoticeAt ? new Date(existingByEmail.signupAttemptNoticeAt).getTime() : 0;
      if (Date.now() - lastNotice < 60 * 60 * 1000) return res.json(SIGNUP_SENT_REPLY);
      existingByEmail.signupAttemptNoticeAt = new Date().toISOString();
      saveUsers(users, { backup: false });
      try {
        await sendUserEmail(existingByEmail, {
          subject: "Florida Cave and Karst Survey - Someone tried to sign up with your email",
          text:
            `Hi ${existingByEmail.firstName || existingByEmail.username},\n\n` +
            "Someone just tried to create a new account with this email address, which already has an account. " +
            "No new account was created.\n\nIf it was you, log in with your existing account (or use \"Forgot password\" " +
            "on the login page). If it wasn't you, you can ignore this email.\n",
        });
      } catch (mailErr) {
        console.error("Failed to send the account-exists notice:", mailErr.message);
      }
      return res.json(SIGNUP_SENT_REPLY);
    }

    // Signing up again with the same address replaces the earlier attempt
    // (a new link, the new details). The same username with a different
    // address may also wait here; whichever is confirmed first gets it.
    let pendingList = loadPendingSignups().filter((p) => !sameEmail(p));
    if (pendingList.length >= MAX_PENDING_SIGNUPS) {
      return res.status(503).json({ error: "Too many sign-ups are waiting to be confirmed. Please try again later." });
    }

    const pending = {
      username,
      email,
      passwordHash: await bcrypt.hash(password, 12),
      firstName: names.firstName,
      lastName: names.lastName,
      fullName: names.fullName,
      nssNumber,
      created: new Date().toISOString(),
      signupIP: req.ip,
    };
    const verifyUrl = startPendingSignupVerification(pending, req);
    pendingList.push(pending);
    savePendingSignups(pendingList);

    try {
      await sendVerificationEmail(pending, verifyUrl);
    } catch (mailErr) {
      // Without the email there's no way to finish signing up, so don't keep it
      console.error(`Failed to send email confirmation to ${pending.email}:`, mailErr.message);
      savePendingSignups(loadPendingSignups().filter((p) => p !== pending && !sameEmail(p)));
      return res.status(502).json({ error: "We couldn't send the confirmation email. Please check the address and try again." });
    }

    res.json(SIGNUP_SENT_REPLY);
  } catch (error) {
    console.error("Error creating account:", error);
    res.status(500).json({ error: "Failed to create account" });
  }
});

// Instant email check for the sign-up form (when the email box loses
// focus). Only looks at the address/domain - never says whether an account
// with that email already exists, so it can't be used to find members.
const emailCheckLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many checks. Please try again in a few minutes." },
  keyGenerator: clientAddress,
  skip: () => process.env.NODE_ENV === "test",
});

app.post("/api/check-email", emailCheckLimiter, express.json(), async (req, res) => {
  const result = await checkEmail(req.body && req.body.email, { dns: EMAIL_DNS_CHECK });
  res.json(result.ok ? { ok: true } : { ok: false, reason: result.reason, suggestion: result.suggestion || null });
});

// Confirms a sign-up's email address from the emailed link.
app.post("/api/verify-email", authLimiter, express.json(), async (req, res) => {
  try {
    const token = req.body && req.body.token;
    if (typeof token !== "string" || !token) {
      return res.status(400).json({ error: "This confirmation link is missing its code." });
    }
    const users = loadUsers();
    const tokenHash = hashResetToken(token);

    // A sign-up waiting for this link: the account is created now
    const pendingList = loadPendingSignups();
    const pending = pendingList.find((p) => p.emailVerifyTokenHash === tokenHash);
    if (pending) {
      const remaining = pendingList.filter((p) => p !== pending);
      if (isUsernameInUse(users, pending.username) || isUsernameRetired(pending.username, null)) {
        savePendingSignups(remaining);
        return res.status(409).json({
          error: `Someone else took the username "${pending.username}" before this link was opened. Please sign up again with a different username.`,
        });
      }
      if (users.some((u) => String(u.email).toLowerCase() === pending.email.toLowerCase())) {
        savePendingSignups(remaining);
        return res.status(409).json({ error: "An account with this email address already exists. Try logging in, or reset your password." });
      }
      const now = new Date().toISOString();
      const newUser = {
        id: `member-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`,
        username: pending.username,
        email: pending.email,
        passwordHash: pending.passwordHash,
        firstName: pending.firstName,
        lastName: pending.lastName,
        fullName: pending.fullName,
        nssNumber: cleanNssNumber(pending.nssNumber),
        role: "member",
        status: "pending",
        created: now,
        signedUpAt: pending.created,
        lastLogin: null,
        loginAttempts: 0,
        isEmailVerified: true,
        emailVerifiedAt: now,
        twoFactorEnabled: false,
        loginIPs: pending.signupIP ? [pending.signupIP] : [],
        signupIP: pending.signupIP,
      };
      users.push(newUser);
      saveUsers(users);
      savePendingSignups(remaining);
      await notifyNewAccount(newUser, req);
      return res.json({
        success: true,
        message: "Your email address is confirmed and your account has been created. An administrator will now review it, and you'll be able to log in once it's approved.",
      });
    }

    // An account from before sign-ups waited here, confirming its address
    const user = users.find((u) => u.emailVerifyTokenHash === tokenHash);
    if (!user || !user.emailVerifyExpires || new Date(user.emailVerifyExpires) < new Date()) {
      return res.status(400).json({
        error: `This confirmation link is invalid or has expired (links work for ${EMAIL_VERIFY_MINUTES} minutes). No account was created. Please sign up again.`,
      });
    }
    user.isEmailVerified = true;
    user.emailVerifiedAt = new Date().toISOString();
    delete user.emailVerifyTokenHash;
    delete user.emailVerifyExpires;
    saveUsers(users);

    // Now it goes to the reviewers
    if (user.status === "pending") {
      await notifyNewAccount(user, req);
    }

    res.json({
      success: true,
      message:
        user.status === "active"
          ? "Your email address is confirmed. You can log in."
          : "Your email address is confirmed. An administrator will now review your account, and you'll be able to log in once it's approved.",
    });
  } catch (error) {
    console.error("Error confirming email:", error);
    res.status(500).json({ error: "Could not confirm your email address. Please try again." });
  }
});

// Sends a fresh confirmation link. Asks for the password as well as the
// username, so it can't be used to find out which accounts exist or to
// send email to someone else's address over and over.
app.post("/api/resend-verification", authLimiter, express.json(), async (req, res) => {
  try {
    const { username, password } = req.body || {};
    if (typeof username !== "string" || typeof password !== "string" || !username || !password) {
      return res.status(400).json({ error: "Username and password are required" });
    }
    if (username.length > MAX_USERNAME_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
      return res.status(401).json({ error: "Invalid username or password" });
    }
    // Counted against the same per-address lockout as logging in
    const address = clientAddress(req);
    if (isAddressLockedOut(username, address)) {
      return res.status(429).json({ error: `Too many failed attempts. Please try again in ${siteConfig.loginLockoutMinutes} minutes.` });
    }
    const users = loadUsers();
    const user = users.find((u) => u.username === username);

    // A sign-up still waiting for its link (no account yet)
    if (!user) {
      const pendingList = loadPendingSignups();
      const pending = await findPendingSignupByLogin(pendingList, username, password);
      if (!pending) {
        recordAddressLoginFailure(username, address);
        return res.status(401).json({ error: "Invalid username or password" });
      }
      const verifyUrl = startPendingSignupVerification(pending, req);
      savePendingSignups(pendingList);
      try {
        await sendVerificationEmail(pending, verifyUrl);
      } catch (mailErr) {
        console.error(`Failed to send email confirmation to ${pending.email}:`, mailErr.message);
        return res.status(502).json({ error: "The confirmation email could not be sent. Please try again later." });
      }
      return res.json({ success: true, message: "We've sent a new confirmation link to your email address." });
    }

    // Only an account that is actually waiting for its email to be confirmed
    // has its password checked here. For every other account this used to
    // answer differently for a right and a wrong password, which made it a
    // way to guess passwords that never met the login page's lockout: now
    // they all get the same reply (after the same hashing time), right or wrong.
    const waiting = isEmailUnconfirmed(user) && !!user.passwordHash;
    const passwordMatches = await bcrypt.compare(password, waiting ? user.passwordHash : DUMMY_PASSWORD_HASH);
    if (!waiting || !passwordMatches) {
      recordAddressLoginFailure(username, address);
      return res.status(401).json({ error: "Invalid username or password" });
    }
    const verifyUrl = startEmailVerification(user, req);
    saveUsers(users, { backup: false });
    try {
      await sendVerificationEmail(user, verifyUrl);
    } catch (mailErr) {
      console.error(`Failed to send email confirmation to ${user.email}:`, mailErr.message);
      return res.status(502).json({ error: "The confirmation email could not be sent. Please try again later." });
    }
    res.json({ success: true, message: "We've sent a new confirmation link to your email address." });
  } catch (error) {
    console.error("Error re-sending email confirmation:", error);
    res.status(500).json({ error: "Could not send the confirmation email." });
  }
});

// Forgot password endpoint
app.post("/api/forgot-password", authLimiter, express.json(), async (req, res) => {
  // Always the same response, whether or not the email exists - this
  // endpoint must not be usable to enumerate registered accounts.
  const genericResponse = {
    success: true,
    message: "If the email exists, a reset link has been sent",
  };

  try {
    const { email } = req.body;

    if (typeof email !== "string" || !email.trim() || email.length > 254) {
      return res.status(400).json({ error: "Email is required" });
    }

    const users = loadUsers();
    const wanted = email.trim().toLowerCase();
    const user = users.find((u) => typeof u.email === "string" && u.email.toLowerCase() === wanted);

    if (!user) {
      return res.json(genericResponse);
    }
    // Recorded in Security Alerts (where it came from, which browser, and
    // whether a member has used that address), so a member who gets a reset
    // email they didn't ask for can find out who asked for it
    recordSecurityEvent(req, [{ category: "reset", field: "account", sample: `"${user.username}"` }]);
    // At most one reset email per account every 5 minutes (same reply either
    // way), so the form can't be used to flood a member's inbox - or to burn
    // the site's sending reputation - from many addresses at once
    if (user.resetRequestedAt && Date.now() - new Date(user.resetRequestedAt).getTime() < 5 * 60 * 1000) {
      return res.json(genericResponse);
    }

    const rawToken = crypto.randomBytes(32).toString("hex");
    user.resetRequestedAt = new Date().toISOString();
    user.resetTokenHash = hashResetToken(rawToken);
    user.resetTokenExpires = new Date(Date.now() + 60 * 60 * 1000).toISOString(); // 1 hour
    saveUsers(users, { backup: false });

    const resetUrl = `${siteOrigin(req)}/?resetToken=${rawToken}`;

    // Sent in the background, not awaited: waiting for the mail server
    // would make the reply for a registered address noticeably slower than
    // for an unknown one, and that difference alone gives away which
    // addresses have accounts. A failure only goes to the log, for the
    // same reason (the [DEV] console fallback inside
    // sendPasswordResetEmail covers the no-SMTP case).
    Promise.resolve()
      .then(() => sendPasswordResetEmail(user, resetUrl))
      .catch((mailErr) => console.error("Failed to send password reset email:", mailErr));

    res.json(genericResponse);
  } catch (error) {
    console.error("Error handling forgot password:", error);
    res.status(500).json({ error: "Failed to process password reset" });
  }
});

// Complete a password reset started via /api/forgot-password.
app.post("/api/reset-password", authLimiter, express.json(), async (req, res) => {
  try {
    const { token, newPassword } = req.body;

    if (typeof token !== "string" || !token || !newPassword) {
      return res.status(400).json({ error: "Token and new password are required" });
    }
    if (token.length > 200) {
      return res.status(400).json({ error: "This reset link is invalid or has expired. Please request a new one." });
    }
    const tooSimple = passwordProblem(newPassword);
    if (tooSimple) return res.status(400).json({ error: tooSimple });

    const users = loadUsers();
    const tokenHash = hashResetToken(token);
    const user = users.find((u) => u.resetTokenHash === tokenHash);

    if (!user || !user.resetTokenExpires || new Date(user.resetTokenExpires) < new Date()) {
      return res.status(400).json({
        error: "This reset link is invalid or has expired. Please request a new one.",
      });
    }
    const weak = passwordProblem(newPassword, user);
    if (weak) return res.status(400).json({ error: weak });
    // The emailed code was just used: any wrong-code count starts again
    delete user.twoFactorFailCount;
    delete user.twoFactorFailSince;

    user.passwordHash = await bcrypt.hash(newPassword, 12);
    delete user.resetTokenHash;
    delete user.resetTokenExpires;
    user.loginAttempts = 0;
    user.lastFailedLogin = null;
    // Signs out every session opened with the old password
    user.tokenVersion = (user.tokenVersion || 0) + 1;
    saveUsers(users);

    res.json({ success: true, message: "Password updated. You can now log in with your new password." });
  } catch (error) {
    console.error("Error resetting password:", error);
    res.status(500).json({ error: "Failed to reset password" });
  }
});

// Self-service password change for an already-logged-in user (as opposed to
// /api/reset-password, which is for someone who's lost access and needs an
// emailed link). Requires the current password, same as disabling 2FA - a
// hijacked session token alone isn't enough to take over the account.
app.post("/api/change-password", authLimiter, authenticateToken, express.json(), async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;

    if (!currentPassword || !newPassword) {
      return res.status(400).json({ error: "Current password and new password are required" });
    }

    const users = loadUsers();
    const user = users.find((u) => u.username === req.user.username);
    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }
    const weak = passwordProblem(newPassword, user);
    if (weak) return res.status(400).json({ error: weak });

    const passwordMatches =
      isPasswordInput(currentPassword) && !!user.passwordHash && (await bcrypt.compare(currentPassword, user.passwordHash));
    if (!passwordMatches) return passwordConfirmRefusal(req, res, "Incorrect current password.");
    passwordConfirmFailures.delete(req.user.username);

    user.passwordHash = await bcrypt.hash(newPassword, 12);
    user.loginAttempts = 0;
    user.lastFailedLogin = null;
    // Signs out every other session; this one carries on with the fresh
    // token returned below (see handleChangePassword() in portal.html).
    user.tokenVersion = (user.tokenVersion || 0) + 1;
    saveUsers(users);

    // the same session carries on, with tokens that match the new password
    res.json({ success: true, message: "Password updated.", token: issueSessionToken(user, req.user.sid), assetToken: issueAssetToken(user, req.user.sid) });
  } catch (error) {
    console.error("Error changing password:", error);
    res.status(500).json({ error: "Failed to change password" });
  }
});

// Lets any logged-in account (member, admin, webmaster - no role
// restriction, this is self-service, not an admin action; webmaster-driven
// renames go through POST /api/create-user's role controls/the
// scripts/rename-user.js escape hatch instead) change their own username.
// Requires the current password, same as change-password, as
// confirmation for an identity-sensitive change on a session that might be
// left open on a shared/unattended machine.
app.post("/api/change-username", authLimiter, authenticateToken, express.json(), async (req, res) => {
  try {
    const { newUsername, currentPassword } = req.body;

    if (!newUsername || !currentPassword) {
      return res.status(400).json({ error: "New username and current password are required" });
    }
    // Same charset/length rule as every other username-accepting route
    // (POST /api/create-account, POST /api/create-user) - this username is
    // rendered in the Account Management table too (escapeStatsHtml() on
    // render is the other half of that defense-in-depth pair).
    if (!isValidUsername(newUsername)) {
      return res.status(400).json({ error: USERNAME_MESSAGE });
    }
    // No profanity, slurs or gruesome words (lib/username-filter.js)
    if (isOffensiveName(newUsername)) {
      return res.status(400).json({ error: OFFENSIVE_NAME_MESSAGE });
    }
    if (isStaffLikeUsername(newUsername) && req.user.role !== "webmaster") {
      return res.status(400).json({ error: "That username is already taken." });
    }

    const users = loadUsers();
    const user = users.find((u) => u.username === req.user.username);
    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }

    const passwordMatches =
      isPasswordInput(currentPassword) && !!user.passwordHash && (await bcrypt.compare(currentPassword, user.passwordHash));
    if (!passwordMatches) return passwordConfirmRefusal(req, res, "Incorrect current password.");
    passwordConfirmFailures.delete(req.user.username);

    if (newUsername === user.username) {
      return res.status(400).json({ error: "That's already your username." });
    }
    if (isUsernameInUse(users, newUsername, user) || isUsernameRetired(newUsername, user.id)) {
      return res.status(400).json({ error: "That username is already taken." });
    }

    const oldUsername = user.username;
    user.username = newUsername;
    saveUsers(users);
    // The old name stays reserved for this account, and everything written
    // under it moves to the new name - see "Usernames" above.
    retireUsername(oldUsername, user.id);
    unretireUsername(newUsername);
    carryOverAuthoredContent(oldUsername, newUsername);

    // The JWT the client is still holding has the OLD username baked into
    // its payload - authenticateToken, and every route that looks up
    // `users.find(u => u.username === req.user.username)`, would stop
    // finding this account on the very next request otherwise. Issue a
    // fresh token the same way login does, so the client can swap it in
    // immediately (see handleChangeUsername() in views/portal.html).
    const token = issueSessionToken(user, req.user.sid);

    res.json({ success: true, message: "Username updated.", username: user.username, token, assetToken: issueAssetToken(user, req.user.sid) });
  } catch (error) {
    console.error("Error changing username:", error);
    res.status(500).json({ error: "Failed to change username" });
  }
});

// Every card that can appear on the Statistics tab (see views/portal.html's
// data-card-id attributes and card.dataset.cardId assignments) - the
// allowlist a saved layout's hidden/order arrays are validated against
// below, so a user's own record can never end up holding arbitrary strings.
// "recent-activity", "nationwide", and "states" are retired cards (removed
// from the page - the latter two along with the rest of the site's
// multi-state machinery, since this site only ever hosts Florida data) -
// kept here only so layouts saved while they existed still validate.
const KNOWN_STATS_CARD_IDS = new Set([
  "summary", "nationwide", "access-status", "cave-types", "states", "counties",
  "entry-status", "equipment", "recent-activity", "dimensions",
  "historical-timeline", "geology", "hazards", "elevation",
  "documentation-coverage", "top-contributors", "map-status", "submission-funnel",
]);

// A personal display preference, not an admin action - any logged-in
// account (member, admin, webmaster alike) can set which Statistics cards
// they want hidden and what order they want the rest shown in. Saved on
// the account itself (not just the browser) so it follows them to any
// device.
// Tip pop-ups (js/tips.js): whether this account wants them, and which it has
// already read, saved on the account so a tip isn't shown again on another
// device. Turning tips back on shows them all again.
const TIP_ID = /^[a-z0-9-]{1,40}$/;
const MAX_SEEN_TIPS = 400;
// Who presents the tips: Sallie the salamander (the default), or Clippy the
// paperclip. Only a helper the member picked themselves counts
// (helperChosen): accounts saved before Sallie became the default hold
// "clippy" without having chosen it, and get Sallie.
const TIP_HELPERS = ["sallie", "clippy"];
const DEFAULT_TIP_HELPER = "sallie";
function tipsView(user) {
  const t = user.tipsPreferences || {};
  const helper = t.helperChosen && TIP_HELPERS.includes(t.helper) ? t.helper : DEFAULT_TIP_HELPER;
  return { enabled: t.enabled !== false, seen: Array.isArray(t.seen) ? t.seen : [], helper };
}
app.get("/api/tips-preferences", authenticateToken, (req, res) => {
  const user = loadUsers().find((u) => u.username === req.user.username);
  if (!user) return res.status(404).json({ error: "User not found" });
  res.json(tipsView(user));
});
app.post("/api/tips-preferences", authenticateToken, express.json(), (req, res) => {
  const { enabled, seen, helper } = req.body || {};
  if (enabled !== undefined && typeof enabled !== "boolean") return res.status(400).json({ error: "enabled must be true or false." });
  if (helper !== undefined && !TIP_HELPERS.includes(helper)) return res.status(400).json({ error: `helper must be one of: ${TIP_HELPERS.join(", ")}.` });
  if (seen !== undefined && (!Array.isArray(seen) || seen.length > MAX_SEEN_TIPS || !seen.every((id) => typeof id === "string" && TIP_ID.test(id)))) {
    return res.status(400).json({ error: "seen must be a list of tip names." });
  }
  const users = loadUsers();
  const user = users.find((u) => u.username === req.user.username);
  if (!user) return res.status(404).json({ error: "User not found" });
  const now = tipsView(user);
  let nextSeen = now.seen;
  if (seen) nextSeen = [...new Set(now.seen.concat(seen))].slice(-MAX_SEEN_TIPS);
  if (enabled === true && !now.enabled) nextSeen = []; // turned back on: show them all again
  const before = user.tipsPreferences || {};
  user.tipsPreferences = { enabled: enabled === undefined ? now.enabled : enabled, seen: nextSeen };
  if (helper !== undefined) Object.assign(user.tipsPreferences, { helper, helperChosen: true });
  else if (before.helperChosen) Object.assign(user.tipsPreferences, { helper: now.helper, helperChosen: true });
  saveUsers(users, { backup: false });
  res.json(tipsView(user));
});

app.get("/api/stats-preferences", authenticateToken, (req, res) => {
  const users = loadUsers();
  const user = users.find((u) => u.username === req.user.username);
  if (!user) {
    return res.status(404).json({ error: "User not found" });
  }
  res.json(user.statsPreferences || { hidden: [], order: [] });
});

app.post("/api/stats-preferences", authenticateToken, express.json(), (req, res) => {
  try {
    const { hidden, order } = req.body;
    if (!Array.isArray(hidden) || !Array.isArray(order)) {
      return res.status(400).json({ error: "hidden and order must be arrays" });
    }
    const isValidIdList = (list) => list.every((id) => typeof id === "string" && KNOWN_STATS_CARD_IDS.has(id));
    if (!isValidIdList(hidden) || !isValidIdList(order)) {
      return res.status(400).json({ error: "hidden/order contains an unrecognized card id" });
    }

    const users = loadUsers();
    const user = users.find((u) => u.username === req.user.username);
    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }
    user.statsPreferences = { hidden, order };
    saveUsers(users, { backup: false });
    res.json({ success: true, statsPreferences: user.statsPreferences });
  } catch (error) {
    console.error("Error saving statistics preferences:", error);
    res.status(500).json({ error: "Failed to save statistics preferences" });
  }
});

// A personal display preference, not an admin action - any logged-in
// account can save how they like the Interactive Map tab set up (basemap,
// waypoint visibility/size, hillshade/heatmap/contour toggles and
// opacities, cave-label size/transparency) and have it restored the same
// way on their next login, on any device. Saved on the account itself,
// same pattern as /api/stats-preferences above. Deliberately does NOT
// include the cave filters, search term, or map viewport (center/zoom) -
// those reset to their defaults on every fresh load, same as always.
function isPercent(n) {
  return typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 100;
}

app.get("/api/map-preferences", authenticateToken, (req, res) => {
  const users = loadUsers();
  const user = users.find((u) => u.username === req.user.username);
  if (!user) {
    return res.status(404).json({ error: "User not found" });
  }
  res.json(user.mapPreferences || {});
});

app.post("/api/map-preferences", authenticateToken, express.json(), (req, res) => {
  try {
    const prefs = req.body;
    if (typeof prefs !== "object" || prefs === null || Array.isArray(prefs)) {
      return res.status(400).json({ error: "Preferences must be an object." });
    }

    // Allowlist every known key/type, same spirit as KNOWN_STATS_CARD_IDS -
    // never let a user's own record end up holding arbitrary attacker-
    // controlled keys or values. Any field missing/invalid is just left
    // out, rather than rejecting the whole save.
    const sanitized = {};
    if (["satellite", "topo", "hillshade", "osm"].includes(prefs.basemap)) {
      sanitized.basemap = prefs.basemap;
    }
    if (typeof prefs.multiAngleHillshade === "boolean") sanitized.multiAngleHillshade = prefs.multiAngleHillshade;
    if (isPercent(prefs.hillshadeOpacity)) sanitized.hillshadeOpacity = prefs.hillshadeOpacity;
    if (typeof prefs.slopeLayer === "boolean") sanitized.slopeLayer = prefs.slopeLayer;
    if (isPercent(prefs.slopeOpacity)) sanitized.slopeOpacity = prefs.slopeOpacity;
    if (typeof prefs.showWaypoints === "boolean") sanitized.showWaypoints = prefs.showWaypoints;
    if (typeof prefs.waypointSize === "number" && prefs.waypointSize >= 3 && prefs.waypointSize <= 16) {
      sanitized.waypointSize = prefs.waypointSize;
    }
    if (typeof prefs.waypointsHeatmap === "boolean") sanitized.waypointsHeatmap = prefs.waypointsHeatmap;
    if (typeof prefs.reportedSinkholes === "boolean") sanitized.reportedSinkholes = prefs.reportedSinkholes;
    if (isPercent(prefs.heatmapOpacity)) sanitized.heatmapOpacity = prefs.heatmapOpacity;
    if (["classic", "vivid"].includes(prefs.heatmapGradient)) sanitized.heatmapGradient = prefs.heatmapGradient;
    if (typeof prefs.contourInterval === "number" && prefs.contourInterval >= 0 && prefs.contourInterval <= 21) {
      sanitized.contourInterval = prefs.contourInterval;
    }
    if (typeof prefs.contourColor === "string" && /^#[0-9a-fA-F]{6}$/.test(prefs.contourColor)) {
      sanitized.contourColor = prefs.contourColor;
    }
    if (typeof prefs.labelSize === "number" && prefs.labelSize >= 0 && prefs.labelSize <= 16) {
      sanitized.labelSize = prefs.labelSize;
    }
    if (isPercent(prefs.labelOpacity)) sanitized.labelOpacity = prefs.labelOpacity;

    const users = loadUsers();
    const user = users.find((u) => u.username === req.user.username);
    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }
    user.mapPreferences = sanitized;
    saveUsers(users, { backup: false });
    res.json({ success: true, mapPreferences: user.mapPreferences });
  } catch (error) {
    console.error("Error saving map preferences:", error);
    res.status(500).json({ error: "Failed to save map preferences" });
  }
});

// Every real Florida cave ID predating multi-state support looks like this:
// a single "F", exactly 2 letters (the county code), then digits. Used only
// as a fallback for records written before the explicit state/county fields
// existed - never for anything else, so it can't misfire on a new state's
// (2-letter-prefixed) IDs.
const LEGACY_FLORIDA_ID = /^F([A-Z]{2})\d+$/;

// The authoritative source of a cave's state/county is now the explicit
// `state`/`county` fields on the record - this only exists to fill in
// whichever of those a legacy Florida record is missing, parsed out of its
// ID. Replaces what used to be 6 separate `cave.id.substring(1, 3)` calls
// scattered across this file, all of which assumed a fixed 1-character
// state prefix that no longer holds once other states exist.
function resolveCaveStateAndCounty(cave) {
  if (!cave) return { state: null, county: null };
  let state = cave.state || null;
  let county = cave.county || null;
  if ((!state || !county) && cave.id) {
    // Match against the base ID (suffix letter stripped, see caveBaseId
    // below) - a legacy lettered-suffix sibling record (FJK0227a) predates
    // the explicit state/county fields just like its unsuffixed peers, and
    // without this its state/county silently resolved to null, dropping it
    // from every state-scoped cave count (the public cave-count endpoint,
    // the nationwide per-state breakdown) while it still counted toward
    // any unfiltered total - the two disagreeing is what surfaced this.
    const match = caveBaseId(cave.id).match(LEGACY_FLORIDA_ID);
    if (match) {
      state = state || "FL";
      county = county || match[1];
    }
  }
  return { state, county };
}

// A number of Florida's older multi-entrance caves predate the `entrances`
// array convention and are instead stored as separate sibling records with
// a single trailing lowercase letter on the ID (FJK0227a, FJK0227b, ...) -
// one top-level cave-database entry per physical entrance, rather than one
// entry for the cave with its extra entrances nested inside. Counting
// caveDatabase.length (or any per-row count) therefore overcounts distinct
// caves by however many of these legacy sibling groups exist. This strips
// that single trailing letter to recover the shared "real" cave identity,
// so siblings can be grouped back into one cave for counting purposes - a
// cave ID otherwise never ends directly in a lowercase letter.
function caveBaseId(id) {
  if (!id) return id;
  const m = /^(.+\d)[a-z]$/.exec(id);
  return m ? m[1] : id;
}

// Distinct cave count: one per group of legacy lettered-suffix siblings
// (FJK0227a/FJK0227b count once, as FJK0227), one per everything else.
function countDistinctCaves(caves) {
  return new Set(caves.map((c) => caveBaseId(c.id) || c.id)).size;
}

// Every entrance a cave has, however it's represented: the legacy sibling
// records above (each one is itself an entrance) plus any `entrances`
// nested inside a record (the newer convention). Always >= the distinct
// cave count, equal to it only when every cave has exactly one entrance.
function countTotalEntrances(caves) {
  return caves.reduce((sum, c) => sum + 1 + (Array.isArray(c.entrances) ? c.entrances.length : 0), 0);
}

// Looks up the ID prefix a state generates new cave IDs with (see
// config/states.json / scripts/generate-states-config.js) - "F" for
// Florida (preserving its existing, real IDs exactly), each other state's
// own 2-letter USPS code. Falls back to the state code itself if the state
// isn't in the config, which should never happen in practice but keeps
// this total rather than throwing.
function getCaveIdPrefix(stateCode) {
  const state = statesConfig.find((s) => s.code === stateCode);
  return state ? state.caveIdPrefix : stateCode;
}

function generateNextCaveId(stateCode, countyCode, existingCaves) {
  const prefix = getCaveIdPrefix(stateCode);

  // Filter for caves in this exact state + county, using the explicit
  // fields (with the legacy fallback above) rather than re-deriving them
  // from a fixed-offset substring of the ID, which broke the moment a
  // state's prefix could be more than one character.
  const matchingCaves = existingCaves.filter((cave) => {
    const resolved = resolveCaveStateAndCounty(cave);
    return resolved.state === stateCode && resolved.county === countyCode;
  });

  // Find the highest cave number for this state+county
  let maxNumber = 0;
  matchingCaves.forEach((cave) => {
    const caveNumber = parseInt(cave.id.slice(prefix.length + countyCode.length), 10);
    if (!isNaN(caveNumber) && caveNumber > maxNumber) {
      maxNumber = caveNumber;
    }
  });

  // Return the next sequential number
  const nextNumber = maxNumber + 1;
  const paddedNumber = nextNumber.toString().padStart(3, "0");
  return `${prefix}${countyCode}${paddedNumber}`;
}

// A webmaster may choose a new cave's number. The ID must be this county's
// prefix (e.g. "FCI" for Citrus) followed by digits, and no other cave may
// already have it (compared ignoring case and leading zeros, so FCI7 and
// FCI007 count as the same cave number).
function caveIdNumberKey(id) {
  const m = /^([A-Za-z]+)0*(\d+)$/.exec(String(id || ""));
  return m ? `${m[1].toUpperCase()}${m[2]}` : String(id || "").toUpperCase();
}
function checkRequestedCaveId(requestedId, stateCode, countyCode, caves) {
  const prefix = `${getCaveIdPrefix(stateCode)}${countyCode}`.toUpperCase();
  const id = String(requestedId || "").trim().toUpperCase();
  const m = new RegExp(`^${prefix}(\\d{1,6})$`).exec(id);
  if (!m) return { error: `The ID must be ${prefix} followed by a number, like ${prefix}007.` };
  if (Number(m[1]) === 0) return { error: "The cave number can't be zero." };
  const normalized = `${prefix}${m[1].length < 3 ? m[1].padStart(3, "0") : m[1]}`;
  const key = caveIdNumberKey(normalized);
  const clash = caves.find((c) => c && c.id && caveIdNumberKey(c.id) === key);
  if (clash) return { error: `${normalized} is already used by ${clash.name || "another cave"} (${clash.id}).`, usedBy: { id: clash.id, name: clash.name || "" } };
  return { id: normalized };
}

// ---- Catch-all JSON error handling ------------------------------------------
//
// Without these two, an unmatched route or an error thrown (or a rejected
// promise, from an async handler) by any route above falls through to
// Express's own default HTML error page - which is exactly what makes a
// client-side `response.json()` call fail with a confusing "Unexpected
// token '<' ... is not valid JSON" instead of a clear message. Every
// response this app sends back should be JSON; these guarantee that's true
// even for cases nothing above anticipated. Both must be registered after
// every other route/middleware above (nothing here can catch a request
// that already matched something earlier), which is why they sit right
// before app.listen().

// Reached only when nothing above matched - a mistyped URL, or a route a
// client is still calling that was since removed.
app.use((req, res) => {
  if (req.path.startsWith("/api/")) noteSuspicious(req, 1, "probe");
  res.status(404).json({ error: `Not found: ${req.method} ${req.path}` });
});

// Express-recognized error-handling middleware (it's the 4-parameter
// signature that marks it as one, not the name) - catches anything thrown,
// or any rejected promise from an async route handler (Express 5 forwards
// those here automatically), that wasn't already handled closer to where
// it happened.
app.use((err, req, res, next) => {
  if (!res.headersSent && err && err.type === "entity.too.large") {
    return res.status(413).json({ error: "That request is too large." });
  }
  if (!res.headersSent && err && err.message === "Not allowed by CORS") {
    return res.status(403).json({ error: "Requests from that website aren't allowed." });
  }
  if (!res.headersSent && err && (err.type === "entity.verify.failed" || err.type === "charset.unsupported" || err.type === "encoding.unsupported" || err.status === 400)) {
    return res.status(400).json({ error: "That request couldn't be read." });
  }
  if (!res.headersSent && err && err.type === "entity.parse.failed") {
    return res.status(400).json({ error: "That request isn't valid JSON." });
  }
  console.error(`Unhandled error on ${req.method} ${req.path}:`, err);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: "An unexpected server error occurred." });
});

// A crash outside of any single request (a bug in a setInterval callback,
// or anywhere a promise rejection wasn't caught) would otherwise take the
// whole process down with no trace
// of why in the log. Logging first, then exiting, means whatever supervises
// this process (Passenger, PM2, systemd) restarts it cleanly instead of it
// either disappearing silently or continuing in a possibly-broken state.
process.on("uncaughtException", (err) => {
  console.error("FATAL: uncaught exception:", err);
  process.exit(1);
});
process.on("unhandledRejection", (reason) => {
  console.error("FATAL: unhandled promise rejection:", reason);
  process.exit(1);
});

// Start server. Guarded on NODE_ENV (the test suite sets it to "test"
// before requiring this file - see test/server.test.js) rather than
// `require.main === module`, so the test suite can `require("../server")`
// to get the Express app (for supertest) without also binding a real port.
//
// This must NOT be guarded on require.main === module: Phusion Passenger
// loads this file via require(), not as the main script, so that check is
// always false under Passenger - meaning app.listen() never ran there and
// every request timed out waiting for a server that was never actually
// listening.
if (process.env.NODE_ENV !== "test") {
  // Only this machine can connect by default: visitors come through the web
  // server in front (Passenger, or a proxy to 127.0.0.1), which is what adds
  // HTTPS and the visitor's real address. Listening on every network
  // interface would let anyone who can reach the port skip that, over plain
  // HTTP, and claim any address they like to dodge the lockouts. Set
  // HOST=0.0.0.0 only where the proxy runs on a different machine or container.
  app.listen(PORT, process.env.HOST || "127.0.0.1", () => {
    console.log(`Webmaster portal running at http://localhost:${PORT}`);
    console.log("Cave maps directories:");
    console.log("  - GeoTIFF files: ./cave-maps/geotiff/");
    console.log("  - Shapefiles: ./cave-maps/shapefiles/");
    console.log("  - SQLite Hillshades: ./cave-maps/sqlite-hillshades/");
  });
}

module.exports = app;
