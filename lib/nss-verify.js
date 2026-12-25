// NSS membership checks, recorded by hand: a webmaster or the Treasurer looks
// a member up in the NSS Member Directory (signed in to caves.org in their own
// browser; this site never holds NSS logins) and records what they found.
// A check goes stale after a year, when the NSS membership's expiry date
// passes, or when the member's NSS number changes.

const STALE_DAYS = 365;
const DAY = 86400000;
const STATES = ["active", "lapsed"];

const isDate = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + "T00:00:00Z"));

// What the list shows for one account
function view(user, now = Date.now()) {
  const v = user.nssVerify || null;
  const nss = user.nssNumber || "";
  const out = {
    state: v ? v.state : null,
    checkedAt: v ? v.at : null,
    by: v ? v.by : null,
    expires: v && v.expires ? v.expires : null,
    note: v && v.note ? v.note : "",
    checkedNumber: v ? v.nssNumber || "" : "",
    needsCheck: false,
    reason: "",
  };
  if (!nss) { out.needsCheck = true; out.reason = "No NSS number on the account"; return out; }
  if (!v) { out.needsCheck = true; out.reason = "Never checked"; return out; }
  if ((v.nssNumber || "") !== nss) { out.needsCheck = true; out.reason = "NSS number changed since the last check"; return out; }
  if (v.state === "lapsed") { out.needsCheck = true; out.reason = "Not an active NSS member at the last check"; return out; }
  if (v.expires && Date.parse(v.expires + "T23:59:59Z") < now) { out.needsCheck = true; out.reason = "NSS membership has expired since the last check"; return out; }
  if (now - Date.parse(v.at) > STALE_DAYS * DAY) { out.needsCheck = true; out.reason = "Last checked over a year ago"; return out; }
  return out;
}

// Check what a webmaster or the Treasurer sent; returns { error } or { entry }
// (entry null = clear the check)
function parse(body, user, by, now = Date.now()) {
  const b = body || {};
  if (b.state === "clear") return { entry: null };
  if (!STATES.includes(b.state)) return { error: 'state must be "active", "lapsed" or "clear".' };
  if (!user.nssNumber) return { error: "This account has no NSS number to check. Add it first." };
  let expires = null;
  if (b.expires != null && b.expires !== "") {
    if (!isDate(b.expires)) return { error: "Give the NSS expiry date as YYYY-MM-DD, or leave it blank." };
    expires = b.expires;
  }
  const note = String(b.note == null ? "" : b.note).replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 200);
  return { entry: { state: b.state, at: new Date(now).toISOString(), by, nssNumber: user.nssNumber, expires, note } };
}

// Only an https address can be the directory link
function cleanDirectoryUrl(s) {
  try {
    const u = new URL(String(s || "").trim());
    if (u.protocol !== "https:" || u.username || u.password) return null;
    return u.toString().slice(0, 300);
  } catch (_) { return null; }
}

module.exports = { view, parse, cleanDirectoryUrl, STALE_DAYS };
