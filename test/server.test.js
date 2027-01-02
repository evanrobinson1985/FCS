// Server-side test suite. Run with `npm test` (node --test test/).
//
// Every mutable data path (users, cave database, submissions, narratives,
// cave maps, cave pictures) is redirected into a throwaway temp directory
// before server.js is ever required, via the env-var overrides added to
// server.js for exactly this purpose - these tests can never read or write
// real application data.

const { test, describe, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

// The main page's code: portal.html and the script files it loads from
// httpdocs/js/portal/ (moved out of the page for the security policy)
function portalSource() {
  const dir = path.join(__dirname, "..", "httpdocs", "js", "portal");
  return [fs.readFileSync(path.join(__dirname, "..", "views", "portal.html"), "utf8"),
    ...fs.readdirSync(dir).sort().map((f) => fs.readFileSync(path.join(dir, f), "utf8"))].join("\n");
}
// A minimal GeoTIFF: a TIFF whose first directory has a ModelTiepoint tag
const GEO_TIFF = Buffer.from("49492a00080000000100828" + "40c000600000000000000000000000000", "hex");
const bcrypt = require("bcryptjs");
const XLSX = require("xlsx");

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "fcs-test-"));

process.env.JWT_SECRET = "test-jwt-secret-not-for-real-use-0123456789abcdef";
// Members' details are encrypted at rest (lib/data-crypto.js); the tests use a
// fixed key and read the account files through readUserList()/readPendingList()
process.env.DATA_ENCRYPTION_KEY = "0f".repeat(32);
const dataCrypto = require("../lib/data-crypto");
const TEST_DATA_KEY = dataCrypto.parseKey(process.env.DATA_ENCRYPTION_KEY);
function readUserList() {
  return dataCrypto.decryptRecords(TEST_DATA_KEY, JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR, "users.json"), "utf8")));
}
// A backup download: POST with a passphrase, an encrypted file back
const BACKUP_PASSPHRASE = "correct horse battery staple";
async function downloadBackup(headers, passphrase = BACKUP_PASSPHRASE) {
  return request(app).post("/api/backup-now").set(headers).send({ passphrase })
    .buffer(true).parse((r, cb) => { const c = []; r.on("data", (d) => c.push(d)); r.on("end", () => cb(null, Buffer.concat(c))); });
}
function openBackup(buffer, passphrase = BACKUP_PASSPHRASE) {
  return JSON.parse(require("zlib").gunzipSync(dataCrypto.openWithPassphrase(passphrase, buffer)).toString("utf8"));
}
function readPendingList() {
  return dataCrypto.decryptRecords(TEST_DATA_KEY, JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR, "pending-signups.json"), "utf8")));
}
process.env.DATA_DIR = path.join(TEST_ROOT, "data");
process.env.SUBMISSIONS_FILE = path.join(TEST_ROOT, "pending-submissions.json");
process.env.NARRATIVE_DIR = path.join(TEST_ROOT, "narratives");
process.env.CAVE_MAPS_DIR = path.join(TEST_ROOT, "cave-maps");
process.env.CAVE_PICTURES_DIR = path.join(TEST_ROOT, "cave-pictures");
process.env.SITE_UPDATES_FILE = path.join(TEST_ROOT, "site-updates.json");
fs.writeFileSync(
  process.env.SITE_UPDATES_FILE,
  JSON.stringify([
    { id: "older", date: "2026-01-01", title: "Older update", changes: ["a"] },
    { id: "newest", date: "2026-03-01", title: "Newest update", changes: ["b", "c"] },
    { id: "bad-date", date: "March", title: "Malformed", changes: [] },
    { id: "middle", date: "2026-02-01", title: "Middle update", changes: [] },
    {
      id: "webmaster-secret",
      date: "2026-04-01",
      title: "Webmaster secret update",
      changes: ["x"],
      webmasterOnly: true,
    },
  ])
);
process.env.NODE_ENV = "test";
process.env.ALLOWED_ORIGINS = "http://localhost:3000";

const request = require("supertest");
const jwt = require("jsonwebtoken");
const app = require("../server");

const WEBMASTER_PASSWORD = "WebmasterPass123!";
const MEMBER_PASSWORD = "MemberPass123!";

function usersFilePath() {
  return path.join(process.env.DATA_DIR, "users.json");
}

async function seedUser({ username, password, role, status = "active", allowedStates = [], extra = {} }) {
  const file = usersFilePath();
  const users = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : [];
  users.push({
    id: `${role}-${username}`,
    username,
    email: `${username}@example.com`,
    passwordHash: await bcrypt.hash(password, 10),
    fullName: username,
    role,
    status,
    allowedStates,
    created: new Date().toISOString(),
    lastLogin: null,
    loginAttempts: 0,
    isEmailVerified: true,
    loginIPs: [],
    ...extra,
  });
  fs.writeFileSync(file, JSON.stringify(users, null, 2));
}

// Signs up and opens the emailed confirmation link (logged to the console
// in tests, since no SMTP is set up) - a sign-up only becomes an account then.
async function signUpConfirmed(body) {
  const originalLog = console.log;
  let token = null;
  console.log = (...args) => {
    const m = args.join(" ").match(/\[DEV\] Email confirmation link for [^:]+: \S+verifyEmail=([a-f0-9]+)/);
    if (m) token = m[1];
    originalLog(...args);
  };
  let signup;
  try {
    signup = await request(app).post("/api/create-account").send({ nssNumber: testNss(), ...body });
  } finally {
    console.log = originalLog;
  }
  if (signup.status !== 200) return signup;
  assert.ok(token, "expected a [DEV] confirmation link to be logged");
  return request(app).post("/api/verify-email").send({ token });
}

// A different made-up NSS number for each test sign-up (the same one would
// give every test account the same member number)
let nssCounter = 20000;
const testNss = () => String(nssCounter++);

async function login(username, password) {
  const res = await request(app).post("/api/login").send({ username, password });
  assert.equal(res.status, 200, `login failed for ${username}: ${JSON.stringify(res.body)}`);
  return res.body.token;
}

before(async () => {
  await seedUser({ username: "webmaster1", password: WEBMASTER_PASSWORD, role: "webmaster" });
  // Florida access (matching every pre-multi-state test's implicit
  // assumption that member1 operates in a Florida-only world) plus Georgia
  // (used by the non-Florida-state submission test below). Tests that
  // specifically exercise state *restriction* use their own dedicated,
  // narrowly-scoped user instead - see "allowed states" describe block.
  await seedUser({ username: "member1", password: MEMBER_PASSWORD, role: "member", allowedStates: ["FL", "GA"] });
  // Many tests deliberately have a member try forbidden things, which would
  // otherwise get member1 automatically restricted part-way through the run.
  // "automatic restriction of suspicious accounts" below turns it back on.
  const wm = await login("webmaster1", WEBMASTER_PASSWORD);
  await request(app).post("/api/site-config").set("Authorization", `Bearer ${wm}`).send({ autoRestrictEnabled: false });
});

after(() => {
  fs.rmSync(TEST_ROOT, { recursive: true, force: true });
});

// Any cave in the test database (every map upload must name its cave)
async function anyCaveId(auth) {
  const r = await request(app).get("/api/cave-database").set(auth);
  return r.body.find((c) => c && c.id).id;
}

describe("login", () => {
  test("rejects missing credentials", async () => {
    const res = await request(app).post("/api/login").send({});
    assert.equal(res.status, 400);
  });

  test("rejects a wrong password with a generic error (no user-enumeration hint)", async () => {
    const res = await request(app)
      .post("/api/login")
      .send({ username: "webmaster1", password: "wrong-password" });
    assert.equal(res.status, 401);
    assert.equal(res.body.error, "Invalid username or password");
  });

  test("rejects a username that doesn't exist with the same generic error", async () => {
    const res = await request(app)
      .post("/api/login")
      .send({ username: "does-not-exist", password: "whatever123" });
    assert.equal(res.status, 401);
    assert.equal(res.body.error, "Invalid username or password");
  });

  test("logs in with correct credentials and returns a usable JWT", async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    assert.equal(token.split(".").length, 3);
  });

  test("locks the account out after repeated failed attempts", async () => {
    await seedUser({ username: "lockout-target", password: "CorrectPass123!", role: "member" });
    for (let i = 0; i < 5; i++) {
      const res = await request(app)
        .post("/api/login")
        .send({ username: "lockout-target", password: "wrong" });
      assert.equal(res.status, 401);
    }
    const lockedRes = await request(app)
      .post("/api/login")
      .send({ username: "lockout-target", password: "wrong" });
    assert.equal(lockedRes.status, 429);

    // Even the *correct* password is refused while locked out.
    const correctButLocked = await request(app)
      .post("/api/login")
      .send({ username: "lockout-target", password: "CorrectPass123!" });
    assert.equal(correctButLocked.status, 429);
  });

  test("the 5th wrong password warns, the 6th locks out (with the magic-word screen) - the same for a name that doesn't exist", async () => {
    await seedUser({ username: "warn-target", password: "CorrectPass123!", role: "member" });
    const run = async (username, ip) => {
      const replies = [];
      for (let i = 0; i < 6; i++) {
        const r = await request(app).post("/api/login").set("X-Forwarded-For", ip).send({ username, password: "wrong" + i });
        replies.push({ status: r.status, body: r.body });
      }
      return replies;
    };
    const real = await run("warn-target", "198.51.100.140");
    assert.deepEqual(real.slice(0, 4).map((r) => r.status), [401, 401, 401, 401]);
    assert.equal(real[3].body.attemptsLeft, undefined, "no warning before the 5th");
    assert.equal(real[4].status, 401);
    assert.equal(real[4].body.attemptsLeft, 1);
    assert.match(real[4].body.error, /One more wrong try and you'll be locked out for 15 minutes/);
    assert.match(real[4].body.error, /loud sound/);
    assert.equal(real[5].status, 429);
    assert.equal(real[5].body.lockout, "password");
    const fake = await run("no-such-warn-target", "198.51.100.141");
    assert.deepEqual(fake, real, "a made-up username gets exactly the same replies");
    const page = portalSource();
    assert.match(page, /response\.status === 429 && result && result\.lockout === 'password'\) \{\s*window\.location\.href = '\/security-lockout\?mode=password'/);
    assert.ok(!/failedLogins/.test(page), "the page no longer counts on its own");
  });

  test("a webmaster is never locked out by wrong passwords, and never gets the lockout reply", async () => {
    await seedUser({ username: "never-locked-wm", password: "CorrectPass123!", role: "webmaster" });
    for (let i = 0; i < 12; i++) {
      const r = await request(app).post("/api/login").set("X-Forwarded-For", "198.51.100.150").send({ username: "never-locked-wm", password: "wrong" + i });
      assert.equal(r.status, 401, `try ${i + 1}`);
      assert.equal(r.body.lockout, undefined);
      assert.equal(r.body.attemptsLeft, undefined);
    }
    const ok = await request(app).post("/api/login").set("X-Forwarded-For", "198.51.100.150").send({ username: "never-locked-wm", password: "CorrectPass123!" });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
  });

  test("the wrong-password screen goes back to the login page by itself", () => {
    const html = fs.readFileSync(path.join(__dirname, "..", "httpdocs", "js", "security-lockout.js"), "utf8");
    assert.match(html, /mode === "password"\) startCountdown\(AUTO_RETURN_SECONDS\)/);
    assert.match(html, /const RETURN_TO = "\/portal"/);
  });

  test("a username that doesn't exist locks out the same way (so lockout can't reveal real names)", async () => {
    for (let i = 0; i < 5; i++) {
      const res = await request(app).post("/api/login").send({ username: "no-such-caver", password: "wrong" });
      assert.equal(res.status, 401);
    }
    const res = await request(app).post("/api/login").send({ username: "no-such-caver", password: "wrong" });
    assert.equal(res.status, 429);
  });
});

// The "who's online" notice (a live count + "so-and-so just logged in") on
// Account Management - visible to webmaster, admin, and the Treasurer.
describe("active sessions / who's online (GET /api/active-sessions)", () => {
  before(async () => {
    await seedUser({ username: "sessions-admin", password: "SessionsAdminPass123!", role: "admin" });
    await seedUser({ username: "sessions-treasurer", password: "SessionsTreasurerPass123!", role: "member" });
    const wm = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    await request(app).post("/api/users/sessions-treasurer/treasurer").set(wm).send({ isTreasurer: true });
  });

  test("rejects a plain member", async () => {
    const token = await login("member1", MEMBER_PASSWORD);
    const res = await request(app).get("/api/active-sessions").set("Authorization", `Bearer ${token}`);
    assert.equal(res.status, 403);
  });

  test("rejects an unauthenticated request", async () => {
    const res = await request(app).get("/api/active-sessions");
    assert.equal(res.status, 401);
  });

  test("allows webmaster, admin, and the Treasurer", async () => {
    const wmToken = await login("webmaster1", WEBMASTER_PASSWORD);
    const adminToken = await login("sessions-admin", "SessionsAdminPass123!");
    const treasurerToken = await login("sessions-treasurer", "SessionsTreasurerPass123!");
    for (const token of [wmToken, adminToken, treasurerToken]) {
      const res = await request(app).get("/api/active-sessions").set("Authorization", `Bearer ${token}`);
      assert.equal(res.status, 200);
      assert.equal(typeof res.body.count, "number");
    }
  });

  test("logging in adds the account to the active count and users list", async () => {
    await seedUser({ username: "sessions-newuser", password: "SessionsNewUserPass123!", role: "member" });
    await login("sessions-newuser", "SessionsNewUserPass123!");

    const wmToken = await login("webmaster1", WEBMASTER_PASSWORD);
    const res = await request(app).get("/api/active-sessions").set("Authorization", `Bearer ${wmToken}`);
    assert.equal(res.status, 200);
    assert.ok(res.body.users.some((u) => u.username === "sessions-newuser"));
    assert.ok(res.body.count >= 1);
  });

  test("a login event appears once via ?since= and never again on a later poll", async () => {
    await seedUser({ username: "sessions-eventuser", password: "SessionsEventUserPass123!", role: "member" });

    const wmToken = await login("webmaster1", WEBMASTER_PASSWORD);
    const before = await request(app).get("/api/active-sessions").set("Authorization", `Bearer ${wmToken}`);
    const sinceSeq = before.body.latestSeq;

    await login("sessions-eventuser", "SessionsEventUserPass123!");

    const after = await request(app)
      .get("/api/active-sessions")
      .query({ since: sinceSeq })
      .set("Authorization", `Bearer ${wmToken}`);
    assert.ok(after.body.events.some((e) => e.username === "sessions-eventuser"));

    const again = await request(app)
      .get("/api/active-sessions")
      .query({ since: after.body.latestSeq })
      .set("Authorization", `Bearer ${wmToken}`);
    assert.ok(!again.body.events.some((e) => e.username === "sessions-eventuser"));
  });

  test("POST /api/logout removes the account from the active count right away", async () => {
    await seedUser({ username: "sessions-logout", password: "SessionsLogoutPass123!", role: "member" });
    const userToken = await login("sessions-logout", "SessionsLogoutPass123!");

    const wmToken = await login("webmaster1", WEBMASTER_PASSWORD);
    const before = await request(app).get("/api/active-sessions").set("Authorization", `Bearer ${wmToken}`);
    assert.ok(before.body.users.some((u) => u.username === "sessions-logout"));

    const logoutRes = await request(app).post("/api/logout").set("Authorization", `Bearer ${userToken}`);
    assert.equal(logoutRes.status, 200);

    const after = await request(app).get("/api/active-sessions").set("Authorization", `Bearer ${wmToken}`);
    assert.ok(!after.body.users.some((u) => u.username === "sessions-logout"));
  });
});

describe("route protection", () => {
  test("rejects unauthenticated access to the cave database", async () => {
    const res = await request(app).get("/api/cave-database");
    assert.equal(res.status, 401);
  });

  test("allows authenticated access to the cave database", async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    const res = await request(app).get("/api/cave-database").set("Authorization", `Bearer ${token}`);
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.body));
  });

  test("rejects a forged/garbage bearer token", async () => {
    const res = await request(app)
      .get("/api/cave-database")
      .set("Authorization", "Bearer not-a-real-token");
    assert.equal(res.status, 403);
  });

  test("rejects a member on a webmaster-only route", async () => {
    const token = await login("member1", MEMBER_PASSWORD);
    const res = await request(app).get("/api/users").set("Authorization", `Bearer ${token}`);
    assert.equal(res.status, 403);
  });

  test("allows a webmaster on a webmaster-only route", async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    const res = await request(app).get("/api/users").set("Authorization", `Bearer ${token}`);
    assert.equal(res.status, 200);
  });

  test("rejects a member from writing the cave database (admin/webmaster only)", async () => {
    const token = await login("member1", MEMBER_PASSWORD);
    const res = await request(app)
      .post("/api/save-cave-database")
      .set("Authorization", `Bearer ${token}`)
      .send({ action: "createNew", cave: { county: "01", name: "Should Not Be Created" } });
    assert.equal(res.status, 403);
  });
});

// A JWT's role/status claims are a snapshot from login time, trusted for up
// to 8 hours unless re-checked. authenticateToken re-verifies against the
// live account on every request so a webmaster cutting someone off takes
// effect immediately, not whenever that person's existing token happens to
// expire.
describe("an account's existing session is revoked the moment it's disabled, deleted, or demoted", () => {
  test("disabling an account immediately invalidates its already-issued token", async () => {
    await seedUser({ username: "revoke-on-disable", password: "RevokeOnDisablePass123!", role: "member" });
    const victimToken = await login("revoke-on-disable", "RevokeOnDisablePass123!");
    const before = await request(app).get("/api/cave-database").set("Authorization", `Bearer ${victimToken}`);
    assert.equal(before.status, 200);

    const wmToken = await login("webmaster1", WEBMASTER_PASSWORD);
    const disable = await request(app)
      .post("/api/toggle-user-status")
      .set("Authorization", `Bearer ${wmToken}`)
      .send({ username: "revoke-on-disable", isActive: false });
    assert.equal(disable.status, 200);

    const after = await request(app).get("/api/cave-database").set("Authorization", `Bearer ${victimToken}`);
    assert.equal(after.status, 401);
  });

  test("deleting an account immediately invalidates its already-issued token", async () => {
    await seedUser({ username: "revoke-on-delete", password: "RevokeOnDeletePass123!", role: "member" });
    const victimToken = await login("revoke-on-delete", "RevokeOnDeletePass123!");

    const wmToken = await login("webmaster1", WEBMASTER_PASSWORD);
    const del = await request(app)
      .delete("/api/delete-user")
      .set("Authorization", `Bearer ${wmToken}`)
      .send({ username: "revoke-on-delete" });
    assert.equal(del.status, 200);

    const after = await request(app).get("/api/cave-database").set("Authorization", `Bearer ${victimToken}`);
    assert.equal(after.status, 401);
  });

  test("a role change takes effect on the account's existing token immediately, not just on future logins", async () => {
    await seedUser({ username: "promote-live", password: "PromoteLivePass123!", role: "member" });
    const promotedToken = await login("promote-live", "PromoteLivePass123!");
    const before = await request(app).get("/api/users").set("Authorization", `Bearer ${promotedToken}`);
    assert.equal(before.status, 403); // still a member's token, per the stale JWT role claim

    const wmToken = await login("webmaster1", WEBMASTER_PASSWORD);
    const promote = await request(app)
      .post("/api/change-user-role")
      .set("Authorization", `Bearer ${wmToken}`)
      .send({ username: "promote-live", newRole: "webmaster" });
    assert.equal(promote.status, 200);

    // Same token string as `before` - only the live account's role changed.
    const after = await request(app).get("/api/users").set("Authorization", `Bearer ${promotedToken}`);
    assert.equal(after.status, 200);
  });
});

// Webmaster accounts sit at the top of the permission ladder and never hold
// any other role - the Account Management UI doesn't offer a role/status/
// delete control for webmaster rows at all, and these routes enforce the
// same rule server-side so a direct API call can't do what the UI hides.
describe("webmaster accounts are protected from other webmasters", () => {
  before(async () => {
    await seedUser({ username: "protectedwebmaster", password: "ProtectedPass123!", role: "webmaster" });
  });

  test("a webmaster cannot change another webmaster's role", async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    const res = await request(app)
      .post("/api/change-user-role")
      .set("Authorization", `Bearer ${token}`)
      .send({ username: "protectedwebmaster", newRole: "member" });
    assert.equal(res.status, 403);

    const usersRes = await request(app).get("/api/users").set("Authorization", `Bearer ${token}`);
    const stillWebmaster = usersRes.body.find((u) => u.username === "protectedwebmaster");
    assert.equal(stillWebmaster.role, "webmaster");
  });

  test("a webmaster cannot disable another webmaster's account", async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    const res = await request(app)
      .post("/api/toggle-user-status")
      .set("Authorization", `Bearer ${token}`)
      .send({ username: "protectedwebmaster", isActive: false });
    assert.equal(res.status, 403);
  });

  test("a webmaster cannot delete another webmaster's account", async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    const res = await request(app)
      .delete("/api/delete-user")
      .set("Authorization", `Bearer ${token}`)
      .send({ username: "protectedwebmaster" });
    assert.equal(res.status, 403);
  });

  test("a webmaster can still change a non-webmaster's role", async () => {
    await seedUser({ username: "promotable", password: "PromotablePass123!", role: "member" });
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    const res = await request(app)
      .post("/api/change-user-role")
      .set("Authorization", `Bearer ${token}`)
      .send({ username: "promotable", newRole: "admin" });
    assert.equal(res.status, 200);
  });
});

describe("password hashing", () => {
  test("stores a bcrypt hash, never the plaintext password, on self-registration", async () => {
    const res = await signUpConfirmed({ firstName: "Test", lastName: "Member",
      username: "newmember",
      email: "newmember@example.com",
      password: "SomeStrongPass123!",
    });
    assert.equal(res.status, 200);

    const users = readUserList();
    const created = users.find((u) => u.username === "newmember");
    assert.ok(created, "new user should be present in users.json");
    assert.equal(created.password, undefined, "plaintext password must never be stored");
    assert.ok(created.passwordHash.startsWith("$2"), "should store a bcrypt hash");
    assert.equal(created.status, "pending", "self-registration should start pending, not active");
  });

  test("rejects a password shorter than the minimum length", async () => {
    const res = await request(app).post("/api/create-account").send({ nssNumber: testNss(), firstName: "Test", lastName: "Member",
      username: "shortpw",
      email: "shortpw@example.com",
      password: "short1",
    });
    assert.equal(res.status, 400);
  });

  // Regression test for a stored-XSS chain: this route is unauthenticated,
  // and username/email are later rendered in the webmaster's Account
  // Management table - a username containing HTML/script syntax must never
  // be accepted in the first place (defense-in-depth alongside escaping it
  // on render).
  test("rejects a username containing HTML/script syntax", async () => {
    const res = await request(app).post("/api/create-account").send({ nssNumber: testNss(), firstName: "Test", lastName: "Member",
      username: '<img src=x onerror=alert(1)>',
      email: "xssattempt@example.com",
      password: "SomeStrongPass123!",
    });
    assert.equal(res.status, 400);

    const users = readUserList();
    assert.ok(!users.some((u) => u.email === "xssattempt@example.com"), "no account should have been created");
  });

  test("rejects an email address containing HTML/script syntax", async () => {
    const res = await request(app).post("/api/create-account").send({ nssNumber: testNss(), firstName: "Test", lastName: "Member",
      username: "emailxssattempt",
      email: '"><script>alert(1)</script>@example.com',
      password: "SomeStrongPass123!",
    });
    assert.equal(res.status, 400);
  });

  test("a freshly hashed password actually verifies on login", async () => {
    await signUpConfirmed({ firstName: "Test", lastName: "Member",
      username: "roundtrip",
      email: "roundtrip@example.com",
      password: "RoundTripPass123!",
    });
    // Activate the pending account directly (no client-facing endpoint
    // creates an already-active account other than webmaster-managed ones).
    const users = readUserList();
    const user = users.find((u) => u.username === "roundtrip");
    user.status = "active";
    fs.writeFileSync(usersFilePath(), JSON.stringify(users, null, 2));

    const token = await login("roundtrip", "RoundTripPass123!");
    assert.ok(token);
  });
});

describe("admin notification emails", () => {
  // No SMTP is configured in the test env, so these log to the console
  // instead of actually emailing (see sendAdminNotification in server.js) -
  // same capture pattern as the password-reset tests above.
  async function captureNotificationLog(action) {
    const originalLog = console.log;
    let capturedLine = null;
    console.log = (...args) => {
      const line = args.join(" ");
      if (line.startsWith('[DEV] Admin notification "')) capturedLine = line;
      originalLog(...args);
    };
    try {
      await action();
    } finally {
      console.log = originalLog;
    }
    return capturedLine;
  }

  before(async () => {
    await seedUser({ username: "notifyadmin", password: "NotifyAdminPass123!", role: "admin" });
    await seedUser({
      username: "notifypendingwebmaster",
      password: "NotifyPendingWmPass123!",
      role: "webmaster",
      status: "pending",
    });
    await seedUser({ username: "notifytreasurer", password: "NotifyTreasurerPass123!", role: "member" });
    await seedUser({
      username: "notifyinactivetreasurer",
      password: "NotifyInactiveTreasurerPass123!",
      role: "member",
      status: "inactive",
    });
    const wm = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    await request(app).post("/api/users/notifytreasurer/treasurer").set(wm).send({ isTreasurer: true });
    await request(app).post("/api/users/notifyinactivetreasurer/treasurer").set(wm).send({ isTreasurer: true });
  });

  test("a new self-registration notifies active webmasters and the Treasurer, not admins or inactive accounts", async () => {
    const line = await captureNotificationLog(async () => {
      const res = await signUpConfirmed({ firstName: "Test", lastName: "Member",
        username: "notifytestaccount",
        email: "notifytestaccount@example.com",
        password: "SomeStrongPass123!",
      });
      assert.equal(res.status, 200);
    });

    assert.ok(line, "expected a [DEV] admin notification to be logged");
    assert.match(line, /New Account Awaiting Approval/);
    assert.match(line, /webmaster1@example\.com/);
    assert.match(line, /notifytreasurer@example\.com/, "the Treasurer should be notified of a new account");
    assert.doesNotMatch(line, /notifyadmin@example\.com/, "admin should not be notified of a new account");
    assert.doesNotMatch(
      line,
      /notifypendingwebmaster@example\.com/,
      "a pending (not yet active) webmaster should not be notified"
    );
    assert.doesNotMatch(
      line,
      /notifyinactivetreasurer@example\.com/,
      "an inactive Treasurer should not be notified"
    );
  });

  test("a new pending submission notifies both active webmasters and admins", async () => {
    const memberToken = await login("member1", MEMBER_PASSWORD);

    const line = await captureNotificationLog(async () => {
      const res = await request(app)
        .post("/api/pending-submissions")
        .set("Authorization", `Bearer ${memberToken}`)
        .send({
          type: "new_cave",
          caveId: "F01NOTIFYTEMP",
          county: "AL",
          proposedData: { name: "Notification Test Cave", county: "AL", type: "Land Cave", lat: 29.1, lng: -82.1 },
        });
      assert.equal(res.status, 200);
    });

    assert.ok(line, "expected a [DEV] admin notification to be logged");
    assert.match(line, /Submission Pending Review/);
    assert.match(line, /webmaster1@example\.com/);
    assert.match(line, /notifyadmin@example\.com/);
  });
});

describe("webmaster-created user accounts (POST /api/create-user)", () => {
  test("a webmaster can create an active member account directly", async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    const res = await request(app)
      .post("/api/create-user")
      .set("Authorization", `Bearer ${token}`)
      .send({ firstName: "Test", lastName: "Member", username: "webcreated1", email: "webcreated1@example.com", password: "WebCreatedPass123!" });
    assert.equal(res.status, 200);

    const users = readUserList();
    const created = users.find((u) => u.username === "webcreated1");
    assert.ok(created, "new user should be present in users.json");
    assert.equal(created.role, "member");
    assert.equal(created.status, "active", "webmaster-created accounts should be active immediately, not pending");
    assert.equal(created.password, undefined, "plaintext password must never be stored");
    assert.ok(created.passwordHash.startsWith("$2"), "should store a bcrypt hash");

    // And it can actually log in right away, with no separate approval step.
    const loginToken = await login("webcreated1", "WebCreatedPass123!");
    assert.ok(loginToken);
  });

  test("requires a first and last name, and builds the full name from them", async () => {
    const wm = `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}`;
    const missing = await request(app)
      .post("/api/create-user")
      .set("Authorization", wm)
      .send({ username: "nofullname", email: "nofullname@example.com", password: "NoFullNamePass123!" });
    assert.equal(missing.status, 400);

    await request(app)
      .post("/api/create-user")
      .set("Authorization", wm)
      .send({ firstName: "Dana", lastName: "Rivers", username: "nofullname", email: "nofullname@example.com", password: "NoFullNamePass123!" });
    const users = readUserList();
    const created = users.find((u) => u.username === "nofullname");
    assert.equal(created.firstName, "Dana");
    assert.equal(created.lastName, "Rivers");
    assert.equal(created.fullName, "Dana Rivers");
  });

  test("a member cannot create a user account", async () => {
    const token = await login("member1", MEMBER_PASSWORD);
    const res = await request(app)
      .post("/api/create-user")
      .set("Authorization", `Bearer ${token}`)
      .send({ firstName: "Test", lastName: "Member", username: "shouldnotexist", email: "shouldnotexist@example.com", password: "SomePass123!" });
    assert.equal(res.status, 403);
  });

  test("rejects an unauthenticated request", async () => {
    const res = await request(app)
      .post("/api/create-user")
      .send({ username: "noauth", email: "noauth@example.com", password: "SomePass123!" });
    assert.equal(res.status, 401);
  });

  test("rejects a duplicate username", async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    const res = await request(app)
      .post("/api/create-user")
      .set("Authorization", `Bearer ${token}`)
      .send({ firstName: "Test", lastName: "Member", username: "member1", email: "different@example.com", password: "SomePass123!" });
    assert.equal(res.status, 400);
  });

  test("rejects a password shorter than the minimum length", async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    const res = await request(app)
      .post("/api/create-user")
      .set("Authorization", `Bearer ${token}`)
      .send({ firstName: "Test", lastName: "Member", username: "shortpwweb", email: "shortpwweb@example.com", password: "short1" });
    assert.equal(res.status, 400);
  });

  // Same regression as public self-registration: this username/email is
  // rendered in the Account Management table too.
  test("rejects a username containing HTML/script syntax", async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    const res = await request(app)
      .post("/api/create-user")
      .set("Authorization", `Bearer ${token}`)
      .send({ firstName: "Test", lastName: "Member", username: '<img src=x onerror=alert(1)>', email: "webxss@example.com", password: "SomePass123!" });
    assert.equal(res.status, 400);

    const users = readUserList();
    assert.ok(!users.some((u) => u.email === "webxss@example.com"), "no account should have been created");
  });
});

describe("statistics card preferences (GET/POST /api/stats-preferences)", () => {
  test("defaults to empty hidden/order before anything is ever saved", async () => {
    const token = await login("member1", MEMBER_PASSWORD);
    const res = await request(app).get("/api/stats-preferences").set("Authorization", `Bearer ${token}`);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { hidden: [], order: [] });
  });

  test("a member (not just admin/webmaster) can save and read back their own layout", async () => {
    const token = await login("member1", MEMBER_PASSWORD);
    const saveRes = await request(app)
      .post("/api/stats-preferences")
      .set("Authorization", `Bearer ${token}`)
      .send({ hidden: ["equipment", "geology"], order: ["nationwide", "summary"] });
    assert.equal(saveRes.status, 200);

    const getRes = await request(app).get("/api/stats-preferences").set("Authorization", `Bearer ${token}`);
    assert.equal(getRes.status, 200);
    assert.deepEqual(getRes.body, { hidden: ["equipment", "geology"], order: ["nationwide", "summary"] });
  });

  test("one account's saved layout doesn't affect another's", async () => {
    const memberToken = await login("member1", MEMBER_PASSWORD);
    await request(app)
      .post("/api/stats-preferences")
      .set("Authorization", `Bearer ${memberToken}`)
      .send({ hidden: ["dimensions"], order: [] });

    const webmasterToken = await login("webmaster1", WEBMASTER_PASSWORD);
    const res = await request(app).get("/api/stats-preferences").set("Authorization", `Bearer ${webmasterToken}`);
    assert.equal(res.status, 200);
    assert.ok(!res.body.hidden.includes("dimensions"), "webmaster1's own layout should be unaffected by member1's save");
  });

  test("rejects an unrecognized card id", async () => {
    const token = await login("member1", MEMBER_PASSWORD);
    const res = await request(app)
      .post("/api/stats-preferences")
      .set("Authorization", `Bearer ${token}`)
      .send({ hidden: ["not-a-real-card"], order: [] });
    assert.equal(res.status, 400);
  });

  test("rejects a non-array hidden/order", async () => {
    const token = await login("member1", MEMBER_PASSWORD);
    const res = await request(app)
      .post("/api/stats-preferences")
      .set("Authorization", `Bearer ${token}`)
      .send({ hidden: "summary", order: [] });
    assert.equal(res.status, 400);
  });

  test("rejects an unauthenticated request on both routes", async () => {
    const getRes = await request(app).get("/api/stats-preferences");
    assert.equal(getRes.status, 401);
    const postRes = await request(app).post("/api/stats-preferences").send({ hidden: [], order: [] });
    assert.equal(postRes.status, 401);
  });
});

describe("interactive map display preferences (GET/POST /api/map-preferences)", () => {
  test("defaults to an empty object before anything is ever saved", async () => {
    const token = await login("member1", MEMBER_PASSWORD);
    const res = await request(app).get("/api/map-preferences").set("Authorization", `Bearer ${token}`);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, {});
  });

  test("a member (not just admin/webmaster) can save and read back their own settings", async () => {
    const token = await login("member1", MEMBER_PASSWORD);
    const prefs = {
      basemap: "topo",
      multiAngleHillshade: true,
      hillshadeOpacity: 40,
      slopeLayer: true,
      slopeOpacity: 35,
      showWaypoints: false,
      waypointSize: 10,
      waypointsHeatmap: true,
      heatmapOpacity: 75,
      heatmapGradient: "vivid",
      contourInterval: 9,
      contourColor: "#AABBCC",
      labelSize: 12,
      labelOpacity: 60,
    };
    const saveRes = await request(app)
      .post("/api/map-preferences")
      .set("Authorization", `Bearer ${token}`)
      .send(prefs);
    assert.equal(saveRes.status, 200);

    const getRes = await request(app).get("/api/map-preferences").set("Authorization", `Bearer ${token}`);
    assert.equal(getRes.status, 200);
    assert.deepEqual(getRes.body, prefs);
  });

  test("keeps the slope layer settings only when they're the right type", async () => {
    const token = await login("member1", MEMBER_PASSWORD);
    const res = await request(app)
      .post("/api/map-preferences")
      .set("Authorization", `Bearer ${token}`)
      .send({ slopeLayer: "yes", slopeOpacity: 150 });
    assert.equal(res.status, 200);
    assert.equal(res.body.mapPreferences.slopeLayer, undefined);
    assert.equal(res.body.mapPreferences.slopeOpacity, undefined);
  });

  test("accepts osm as a valid basemap", async () => {
    const token = await login("member1", MEMBER_PASSWORD);
    const res = await request(app)
      .post("/api/map-preferences")
      .set("Authorization", `Bearer ${token}`)
      .send({ basemap: "osm" });
    assert.equal(res.status, 200);
    assert.equal(res.body.mapPreferences.basemap, "osm");
  });

  test("accepts classic and vivid as the only valid heatmap gradient styles", async () => {
    const token = await login("member1", MEMBER_PASSWORD);
    const classicRes = await request(app)
      .post("/api/map-preferences")
      .set("Authorization", `Bearer ${token}`)
      .send({ heatmapGradient: "classic" });
    assert.equal(classicRes.status, 200);
    assert.equal(classicRes.body.mapPreferences.heatmapGradient, "classic");

    const invalidRes = await request(app)
      .post("/api/map-preferences")
      .set("Authorization", `Bearer ${token}`)
      .send({ heatmapGradient: "rainbow" });
    assert.equal(invalidRes.status, 200);
    assert.equal(invalidRes.body.mapPreferences.heatmapGradient, undefined);
  });

  test("one account's saved settings don't affect another's", async () => {
    const memberToken = await login("member1", MEMBER_PASSWORD);
    await request(app)
      .post("/api/map-preferences")
      .set("Authorization", `Bearer ${memberToken}`)
      .send({ basemap: "hillshade" });

    const webmasterToken = await login("webmaster1", WEBMASTER_PASSWORD);
    const res = await request(app).get("/api/map-preferences").set("Authorization", `Bearer ${webmasterToken}`);
    assert.equal(res.status, 200);
    assert.notEqual(res.body.basemap, "hillshade");
  });

  test("silently drops unrecognized/invalid fields instead of rejecting the save", async () => {
    const token = await login("member1", MEMBER_PASSWORD);
    const res = await request(app)
      .post("/api/map-preferences")
      .set("Authorization", `Bearer ${token}`)
      .send({
        basemap: "not-a-real-basemap",
        waypointSize: 999,
        contourColor: "javascript:alert(1)",
        showWaypoints: true,
      });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.mapPreferences, { showWaypoints: true });
  });

  test("rejects a non-object body", async () => {
    const token = await login("member1", MEMBER_PASSWORD);
    const res = await request(app)
      .post("/api/map-preferences")
      .set("Authorization", `Bearer ${token}`)
      .send([1, 2, 3]);
    assert.equal(res.status, 400);
  });

  test("rejects an unauthenticated request on both routes", async () => {
    const getRes = await request(app).get("/api/map-preferences");
    assert.equal(getRes.status, 401);
    const postRes = await request(app).post("/api/map-preferences").send({});
    assert.equal(postRes.status, 401);
  });
});

describe("change password", () => {
  before(async () => {
    await seedUser({ username: "changepassuser", password: "OldPassword123!", role: "member" });
  });

  test("changes the password given the correct current password, and the old password stops working", async () => {
    const token = await login("changepassuser", "OldPassword123!");
    const res = await request(app)
      .post("/api/change-password")
      .set("Authorization", `Bearer ${token}`)
      .send({ currentPassword: "OldPassword123!", newPassword: "BrandNewPassword123!" });
    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);

    const newLogin = await login("changepassuser", "BrandNewPassword123!");
    assert.ok(newLogin);

    const oldLoginRes = await request(app)
      .post("/api/login")
      .send({ username: "changepassuser", password: "OldPassword123!" });
    assert.equal(oldLoginRes.status, 401);
  });

  test("rejects an incorrect current password", async () => {
    const token = await login("changepassuser", "BrandNewPassword123!");
    const res = await request(app)
      .post("/api/change-password")
      .set("Authorization", `Bearer ${token}`)
      .send({ currentPassword: "TotallyWrongPassword!", newPassword: "AnotherNewPassword123!" });
    assert.equal(res.status, 401);

    // The password must not have changed.
    const stillWorks = await login("changepassuser", "BrandNewPassword123!");
    assert.ok(stillWorks);
  });

  test("requires authentication", async () => {
    const res = await request(app)
      .post("/api/change-password")
      .send({ currentPassword: "BrandNewPassword123!", newPassword: "AnotherNewPassword123!" });
    assert.equal(res.status, 401);
  });

  test("rejects a new password shorter than the minimum length", async () => {
    const token = await login("changepassuser", "BrandNewPassword123!");
    const res = await request(app)
      .post("/api/change-password")
      .set("Authorization", `Bearer ${token}`)
      .send({ currentPassword: "BrandNewPassword123!", newPassword: "short1" });
    assert.equal(res.status, 400);
  });
});

describe("change username (POST /api/change-username)", () => {
  before(async () => {
    await seedUser({ username: "changeunameuser", password: "ChangeUnamePass123!", role: "member" });
    await seedUser({ username: "unametaken", password: "UnameTakenPass123!", role: "member" });
  });

  test("a member (not just admin/webmaster) can change their own username given the correct password", async () => {
    const token = await login("changeunameuser", "ChangeUnamePass123!");
    const res = await request(app)
      .post("/api/change-username")
      .set("Authorization", `Bearer ${token}`)
      .send({ newUsername: "renameduser1", currentPassword: "ChangeUnamePass123!" });
    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.username, "renameduser1");
    assert.ok(res.body.token, "should issue a fresh token carrying the new username");

    // The old username no longer exists; the new one works, same password.
    const oldLoginRes = await request(app)
      .post("/api/login")
      .send({ username: "changeunameuser", password: "ChangeUnamePass123!" });
    assert.equal(oldLoginRes.status, 401);
    const newLoginToken = await login("renameduser1", "ChangeUnamePass123!");
    assert.ok(newLoginToken);
  });

  test("the freshly issued token actually authenticates as the new username", async () => {
    const token = await login("renameduser1", "ChangeUnamePass123!");
    const res = await request(app)
      .post("/api/change-username")
      .set("Authorization", `Bearer ${token}`)
      .send({ newUsername: "renameduser2", currentPassword: "ChangeUnamePass123!" });
    assert.equal(res.status, 200);

    // Use the token the rename itself returned - not a fresh login - to
    // prove the new token is immediately valid for the renamed account,
    // the way the client is expected to swap it in without re-logging in.
    const changePassRes = await request(app)
      .post("/api/change-password")
      .set("Authorization", `Bearer ${res.body.token}`)
      .send({ currentPassword: "ChangeUnamePass123!", newPassword: "StillWorksPass123!" });
    assert.equal(changePassRes.status, 200);
  });

  test("rejects an incorrect current password", async () => {
    const token = await login("unametaken", "UnameTakenPass123!");
    const res = await request(app)
      .post("/api/change-username")
      .set("Authorization", `Bearer ${token}`)
      .send({ newUsername: "shouldnotapply", currentPassword: "TotallyWrongPassword!" });
    assert.equal(res.status, 401);

    const stillWorks = await login("unametaken", "UnameTakenPass123!");
    assert.ok(stillWorks);
  });

  test("rejects a username that's already taken", async () => {
    const token = await login("unametaken", "UnameTakenPass123!");
    const res = await request(app)
      .post("/api/change-username")
      .set("Authorization", `Bearer ${token}`)
      .send({ newUsername: "member1", currentPassword: "UnameTakenPass123!" });
    assert.equal(res.status, 400);
  });

  test("rejects a username containing HTML/script syntax", async () => {
    const token = await login("unametaken", "UnameTakenPass123!");
    const res = await request(app)
      .post("/api/change-username")
      .set("Authorization", `Bearer ${token}`)
      .send({ newUsername: '<img src=x onerror=alert(1)>', currentPassword: "UnameTakenPass123!" });
    assert.equal(res.status, 400);
  });

  test("requires authentication", async () => {
    const res = await request(app)
      .post("/api/change-username")
      .send({ newUsername: "shouldnotapply", currentPassword: "UnameTakenPass123!" });
    assert.equal(res.status, 401);
  });
});

describe("password reset", () => {
  // No SMTP is configured in the test env, so the server logs the reset
  // link to the console instead of emailing it (see sendPasswordResetEmail
  // in server.js) - capture that console.log call to get a real, valid
  // token to drive the rest of the flow with.
  // The server sends at most one reset email per account every 5 minutes;
  // these tests ask for several in a row, so clear that timer as if the
  // 5 minutes had passed (the limit itself is tested below)
  function forgetLastResetRequest(email) {
    const file = path.join(process.env.DATA_DIR, "users.json");
    const users = JSON.parse(fs.readFileSync(file, "utf8"));
    for (const u of users) if (String(dataCrypto.decryptRecord(TEST_DATA_KEY, u).email).toLowerCase() === email.toLowerCase()) delete u.resetRequestedAt;
    fs.writeFileSync(file, JSON.stringify(users, null, 2));
  }
  async function requestResetToken(email) {
    forgetLastResetRequest(email);
    const originalLog = console.log;
    let capturedUrl = null;
    console.log = (...args) => {
      const line = args.join(" ");
      const match = line.match(/\[DEV\] Password reset link for [^:]+: (\S+)/);
      if (match) capturedUrl = match[1];
      originalLog(...args);
    };
    try {
      const res = await request(app).post("/api/forgot-password").send({ email });
      assert.equal(res.status, 200);
    } finally {
      console.log = originalLog;
    }
    assert.ok(capturedUrl, "expected a [DEV] reset link to be logged");
    return new URL(capturedUrl).searchParams.get("resetToken");
  }

  test("sends at most one reset email per account every 5 minutes, with the same reply", async () => {
    const users = readUserList();
    const email = users.find((u) => u.username === "resetuser").email;
    await requestResetToken(email);
    const originalLog = console.log;
    let sent = false;
    console.log = (...args) => { if (/\[DEV\] Password reset link/.test(args.join(" "))) sent = true; else originalLog(...args); };
    let res;
    try { res = await request(app).post("/api/forgot-password").send({ email }); } finally { console.log = originalLog; }
    assert.equal(res.status, 200);
    assert.match(res.body.message, /If the email exists/);
    assert.equal(sent, false, "no second email within 5 minutes");
  });

  before(async () => {
    await seedUser({ username: "resetuser", password: "OldPassword123!", role: "member" });
  });

  test("returns the same generic response whether or not the email exists (no account enumeration)", async () => {
    const known = await request(app).post("/api/forgot-password").send({ email: "resetuser@example.com" });
    const unknown = await request(app).post("/api/forgot-password").send({ email: "nobody@example.com" });
    assert.equal(known.status, 200);
    assert.equal(unknown.status, 200);
    assert.deepEqual(known.body, unknown.body);
  });

  test("finds the account whatever the email's capitalisation", async () => {
    const token = await requestResetToken("ResetUser@Example.COM");
    assert.ok(token);
  });

  test("rejects a reset code that isn't a string", async () => {
    const res = await request(app).post("/api/reset-password").send({ token: { a: 1 }, newPassword: "NewPassword123!" });
    assert.equal(res.status, 400);
  });

  test("resets the password with a valid token, and the new password works on login", async () => {
    const token = await requestResetToken("resetuser@example.com");
    assert.ok(token);

    const resetRes = await request(app)
      .post("/api/reset-password")
      .send({ token, newPassword: "BrandNewPassword123!" });
    assert.equal(resetRes.status, 200);

    const newToken = await login("resetuser", "BrandNewPassword123!");
    assert.ok(newToken);

    // The old password must no longer work.
    const oldLoginRes = await request(app)
      .post("/api/login")
      .send({ username: "resetuser", password: "OldPassword123!" });
    assert.equal(oldLoginRes.status, 401);
  });

  test("rejects a reset token that has already been used once", async () => {
    const token = await requestResetToken("resetuser@example.com");
    const first = await request(app)
      .post("/api/reset-password")
      .send({ token, newPassword: "FirstUsePass123!" });
    assert.equal(first.status, 200);

    const second = await request(app)
      .post("/api/reset-password")
      .send({ token, newPassword: "SecondUsePass123!" });
    assert.equal(second.status, 400);
  });

  test("rejects a garbage/forged reset token", async () => {
    const res = await request(app)
      .post("/api/reset-password")
      .send({ token: "not-a-real-token", newPassword: "WhateverPass123!" });
    assert.equal(res.status, 400);
  });

  test("rejects a new password shorter than the minimum length", async () => {
    const token = await requestResetToken("resetuser@example.com");
    const res = await request(app).post("/api/reset-password").send({ token, newPassword: "short1" });
    assert.equal(res.status, 400);
  });
  // "Send reset link" in Account Management
  async function webmasterSendsReset(username) {
    const wm = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    const originalLog = console.log;
    let capturedUrl = null;
    console.log = (...args) => {
      const match = args.join(" ").match(/\[DEV\] Password reset link for [^:]+: (\S+)/);
      if (match) capturedUrl = match[1]; else originalLog(...args);
    };
    let res;
    try { res = await request(app).post(`/api/users/${username}/send-password-reset`).set(wm); } finally { console.log = originalLog; }
    return { res, token: capturedUrl && new URL(capturedUrl).searchParams.get("resetToken") };
  }
  function setResetExpiry(username, iso) {
    const file = path.join(process.env.DATA_DIR, "users.json");
    const users = JSON.parse(fs.readFileSync(file, "utf8"));
    const u = users.find((x) => x.username === username);
    if (iso === undefined) return u;
    u.resetTokenExpires = iso;
    fs.writeFileSync(file, JSON.stringify(users, null, 2));
    return u;
  }

  test("a webmaster can email a member a reset link that lasts 24 hours, and nothing changes until it's used", async () => {
    await seedUser({ username: "wmreset", password: "WmResetOld123!", role: "member" });
    const member = { Authorization: `Bearer ${await login("wmreset", "WmResetOld123!")}` };
    assert.equal((await request(app).post("/api/users/resetuser/send-password-reset").set(member)).status, 403, "members can't send them");

    const { res, token } = await webmasterSendsReset("wmreset");
    assert.equal(res.status, 200);
    assert.equal(res.body.hours, 24);
    assert.ok(token, "the link was emailed");
    const hoursLeft = (new Date(setResetExpiry("wmreset").resetTokenExpires) - Date.now()) / 3600000;
    assert.ok(hoursLeft > 23.9 && hoursLeft <= 24);
    await login("wmreset", "WmResetOld123!"); // the old password still works

    const again = await webmasterSendsReset("wmreset");
    assert.equal(again.res.status, 429, "at most one every 5 minutes");

    assert.equal((await request(app).post("/api/reset-password").send({ token, newPassword: "WmResetNew123!" })).status, 200);
    await login("wmreset", "WmResetNew123!");
    assert.equal((await request(app).post("/api/reset-password").send({ token, newPassword: "WmResetAgain123!" })).status, 400, "works only once");
  });

  test("an expired webmaster-sent link changes nothing", async () => {
    await seedUser({ username: "wmexpire", password: "WmExpireOld123!", role: "member" });
    const { token } = await webmasterSendsReset("wmexpire");
    setResetExpiry("wmexpire", new Date(Date.now() - 1000).toISOString());
    const res = await request(app).post("/api/reset-password").send({ token, newPassword: "WmExpireNew123!" });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /expired/);
    await login("wmexpire", "WmExpireOld123!");
    assert.equal((await request(app).post("/api/users/nobody-here/send-password-reset").set({ Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` })).status, 404);
  });
});

describe("cave database storage", () => {
  test("round-trips a cave name containing a double quote safely (regression for the old eval-based storage)", async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    const saveRes = await request(app)
      .post("/api/save-cave-database")
      .set("Authorization", `Bearer ${token}`)
      .send({
        action: "createNew",
        cave: { county: "BA", name: 'Cave "Quoted" Name', latitude: 29.1, longitude: -82.3 },
      });
    assert.equal(saveRes.status, 200);

    const getRes = await request(app).get("/api/cave-database").set("Authorization", `Bearer ${token}`);
    const stored = getRes.body.find((c) => c.name === 'Cave "Quoted" Name');
    assert.ok(stored, "cave with an embedded quote should be stored and readable as plain data");
  });

  test("creates a backup file before overwriting the cave database", async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    const backupDir = path.join(process.env.DATA_DIR, "backups");
    const before = fs.existsSync(backupDir) ? fs.readdirSync(backupDir).length : 0;

    await request(app)
      .post("/api/save-cave-database")
      .set("Authorization", `Bearer ${token}`)
      .send({ action: "createNew", cave: { county: "BF", name: "Backup Trigger Cave" } });

    const afterCount = fs.readdirSync(backupDir).length;
    assert.ok(afterCount > before, "expected a new backup file after the write");
  });

  test("defaults a new cave to Florida when no state is given (backward compatibility)", async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    const res = await request(app)
      .post("/api/save-cave-database")
      .set("Authorization", `Bearer ${token}`)
      .send({ action: "createNew", cave: { county: "AL", name: "No State Given Cave" } });
    assert.equal(res.status, 200);
    assert.match(res.body.caveId, /^FAL\d{3}$/);
  });

  test("generates a state-prefixed ID for a non-Florida state, numbered independently of Florida's same county code", async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);

    // Seed a Florida cave in county "CA" first...
    const flRes = await request(app)
      .post("/api/save-cave-database")
      .set("Authorization", `Bearer ${token}`)
      .send({ action: "createNew", cave: { state: "FL", county: "CA", name: "Florida Calhoun Cave" } });
    assert.equal(flRes.status, 200);

    // ...then a Georgia cave that happens to reuse "CA" as one of its own county
    // codes - must not collide with
    // or continue Florida's numbering for that same county-code string.
    const gaRes = await request(app)
      .post("/api/save-cave-database")
      .set("Authorization", `Bearer ${token}`)
      .send({ action: "createNew", cave: { state: "GA", county: "CA", name: "Georgia Same-Code Cave" } });
    assert.equal(gaRes.status, 200);
    assert.match(gaRes.body.caveId, /^GACA\d{3}$/);
    assert.notEqual(gaRes.body.caveId, flRes.body.caveId);

    const dbRes = await request(app).get("/api/cave-database").set("Authorization", `Bearer ${token}`);
    const gaCave = dbRes.body.find((c) => c.id === gaRes.body.caveId);
    assert.equal(gaCave.state, "GA");
    assert.equal(gaCave.county, "CA");
  });
});

// The map's "Move" tool (initiateMove() in portal.html) uses this route to
// save a cave's new position - a small, purpose-built request instead of
// re-uploading the entire cave database just to change one cave's
// coordinates, which used to be how a move was saved and was both needless
// load on the server and far more likely to fail outright on a slow or
// unstable connection than this one small, fast request is.
describe("moving a cave's pin on the map (POST /api/update-cave-location)", () => {
  let moveCaveId;
  before(async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    const res = await request(app)
      .post("/api/save-cave-database")
      .set("Authorization", `Bearer ${token}`)
      .send({ action: "createNew", cave: { county: "BK", name: "Movable Cave", latitude: 29.1, longitude: -82.3 } });
    moveCaveId = res.body.caveId;
  });

  test("updates both coordinate property names and persists them", async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    const res = await request(app)
      .post("/api/update-cave-location")
      .set("Authorization", `Bearer ${token}`)
      .send({ id: moveCaveId, latitude: 30.123456, longitude: -83.654321 });
    assert.equal(res.status, 200);

    const dbRes = await request(app).get("/api/cave-database").set("Authorization", `Bearer ${token}`);
    const moved = dbRes.body.find((c) => c.id === moveCaveId);
    assert.equal(moved.latitude, 30.123456);
    assert.equal(moved.longitude, -83.654321);
    assert.equal(moved.lat, 30.123456);
    assert.equal(moved.lng, -83.654321);
  });

  test("creates a backup file before moving a cave, same as a full database save", async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    const backupDir = path.join(process.env.DATA_DIR, "backups");
    const before = fs.existsSync(backupDir) ? fs.readdirSync(backupDir).length : 0;

    await request(app)
      .post("/api/update-cave-location")
      .set("Authorization", `Bearer ${token}`)
      .send({ id: moveCaveId, latitude: 29.5, longitude: -82.5 });

    const afterCount = fs.readdirSync(backupDir).length;
    assert.ok(afterCount > before, "expected a new backup file after the move");
  });

  test("rejects a member (admin/webmaster only)", async () => {
    const token = await login("member1", MEMBER_PASSWORD);
    const res = await request(app)
      .post("/api/update-cave-location")
      .set("Authorization", `Bearer ${token}`)
      .send({ id: moveCaveId, latitude: 29.5, longitude: -82.5 });
    assert.equal(res.status, 403);
  });

  test("rejects an unauthenticated request", async () => {
    const res = await request(app)
      .post("/api/update-cave-location")
      .send({ id: moveCaveId, latitude: 29.5, longitude: -82.5 });
    assert.equal(res.status, 401);
  });

  test("rejects missing or non-numeric coordinates", async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    const noCoords = await request(app)
      .post("/api/update-cave-location")
      .set("Authorization", `Bearer ${token}`)
      .send({ id: moveCaveId });
    assert.equal(noCoords.status, 400);

    const stringCoords = await request(app)
      .post("/api/update-cave-location")
      .set("Authorization", `Bearer ${token}`)
      .send({ id: moveCaveId, latitude: "29.5", longitude: "-82.5" });
    assert.equal(stringCoords.status, 400);
  });

  test("404s for a cave ID that doesn't exist", async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    const res = await request(app)
      .post("/api/update-cave-location")
      .set("Authorization", `Bearer ${token}`)
      .send({ id: "NOT-A-REAL-CAVE-ID", latitude: 29.5, longitude: -82.5 });
    assert.equal(res.status, 404);
  });
});

// The "Nationwide Overview"/"Caves by State" cards (and the
// GET /api/cave-database/state-counts route that backed them) were removed
// along with the rest of the site's multi-state machinery - this site only
// ever hosts Florida data, so a nationwide/per-state breakdown no longer
// has a purpose.
describe("nationwide cave counts have been removed", () => {
  test("GET /api/cave-database/state-counts no longer exists", async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    const res = await request(app).get("/api/cave-database/state-counts").set("Authorization", `Bearer ${token}`);
    assert.equal(res.status, 404);
  });
});

describe("public Florida cave count (header banner)", () => {
  test("GET /api/cave-count is public - no login token needed, for the logged-out login screen", async () => {
    const res = await request(app).get("/api/cave-count");
    assert.equal(res.status, 200);
    assert.equal(typeof res.body.count, "number");
  });

  test("counts distinct Florida caves only - adding one Florida cave increases it by exactly one, regardless of its entrance count", async () => {
    const before = await request(app).get("/api/cave-count");

    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    const createRes = await request(app)
      .post("/api/save-cave-database")
      .set("Authorization", `Bearer ${token}`)
      .send({
        action: "createNew",
        cave: {
          state: "FL",
          county: "AL",
          name: "Cave Count Banner Test Cave",
          entrances: [{ name: "Second Entrance" }, { name: "Third Entrance" }],
        },
      });
    assert.equal(createRes.status, 200);

    const after = await request(app).get("/api/cave-count");
    assert.equal(after.body.count, before.body.count + 1, "extra entrances on the same cave must not inflate the count");
  });

  test("does not count other states - adding a Wyoming cave leaves the Florida count unchanged", async () => {
    const before = await request(app).get("/api/cave-count");

    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    const createRes = await request(app)
      .post("/api/save-cave-database")
      .set("Authorization", `Bearer ${token}`)
      .send({ action: "createNew", cave: { state: "WY", county: "AL", name: "Cave Count Banner Wyoming Cave" } });
    assert.equal(createRes.status, 200);

    const after = await request(app).get("/api/cave-count");
    assert.equal(after.body.count, before.body.count, "a non-Florida cave must not change the Florida count");
  });

  test("collapses legacy lettered-suffix sibling records (FJK0227a/FJK0227b) into one cave", () => {
    const caves = [
      { id: "FJK0227a", name: "Jackson Blue Spring" },
      { id: "FJK0227b", name: "Source Nuveau" },
      { id: "FAL0001", name: "Alligator Hole" },
    ];
    assert.equal(app.countDistinctCaves(caves), 2, "the lettered pair must count as one cave, plus the unrelated one");
  });

  test("countTotalEntrances counts every entrance, nested or lettered-suffix, unlike countDistinctCaves", () => {
    const caves = [
      { id: "FJK0227a", name: "Jackson Blue Spring" },
      { id: "FJK0227b", name: "Source Nuveau" },
      { id: "FAL0001", name: "Alligator Hole", entrances: [{ name: "Second Entrance" }, { name: "Third Entrance" }] },
    ];
    assert.equal(app.countDistinctCaves(caves), 2);
    assert.equal(app.countTotalEntrances(caves), 2 + 3, "the lettered pair is 2 entrances, the nested-entrance cave is 1 + 2");
  });

  test("caveBaseId only strips a trailing lowercase letter after a digit, not a normal ID", () => {
    assert.equal(app.caveBaseId("FJK0227a"), "FJK0227");
    assert.equal(app.caveBaseId("FJK0227"), "FJK0227");
    assert.equal(app.caveBaseId(""), "");
    assert.equal(app.caveBaseId(null), null);
  });

  test("resolveCaveStateAndCounty resolves a lettered-suffix sibling (no explicit state/county) the same as its unsuffixed peer", () => {
    const plain = app.resolveCaveStateAndCounty({ id: "FJK0227" });
    const suffixed = app.resolveCaveStateAndCounty({ id: "FJK0227a" });
    assert.deepEqual(plain, { state: "FL", county: "JK" });
    assert.deepEqual(
      suffixed,
      plain,
      "a lettered-suffix sibling record predates the explicit state/county fields just like its unsuffixed peer, " +
        "and must resolve the same way - otherwise it silently drops out of every state-scoped cave count"
    );
  });
});

describe("state/county reference config", () => {
  test("GET /api/states is public (no login token) - the create-account form needs it before anyone is logged in", async () => {
    const res = await request(app).get("/api/states");
    assert.equal(res.status, 200);
    assert.equal(res.body.length, 50);
  });

  test("GET /api/states returns all 50 states with Florida's counties intact", async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    const res = await request(app).get("/api/states").set("Authorization", `Bearer ${token}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.length, 50);

    const florida = res.body.find((s) => s.code === "FL");
    assert.ok(florida, "Florida must be present");
    assert.equal(florida.caveIdPrefix, "F");
    assert.equal(florida.counties.length, 67);
    assert.ok(florida.counties.some((c) => c.code === "AL" && c.name === "Alachua"));

    // Every state has a unique 2-letter county code within itself, and a
    // non-empty county list - a regenerated config that broke either of
    // these would silently corrupt cave ID generation.
    for (const state of res.body) {
      assert.ok(state.counties.length > 0, `${state.code} has no counties`);
      const codes = state.counties.map((c) => c.code);
      assert.equal(new Set(codes).size, codes.length, `${state.code} has duplicate county codes`);
    }
  });

  test("a member (not just webmaster) can read the reference data", async () => {
    const token = await login("member1", MEMBER_PASSWORD);
    const res = await request(app).get("/api/states").set("Authorization", `Bearer ${token}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.length, 50);
  });
});

// Uses Texas throughout (never touched by any other test in this file) so
// these tests can assert on exact generated cave IDs without needing to
// know what other tests already did to Florida/Georgia's county numbering.
// The bulk Excel-import admin tool (and its now-removed
// GET /api/cave-database/import-template / POST /api/cave-database/import
// routes) was removed along with the rest of the multi-state machinery -
// this site only ever hosts Florida data, so a tool for onboarding a new
// state's spreadsheet no longer has a purpose.
describe("cave database Excel import has been removed", () => {
  test("GET /api/cave-database/import-template no longer exists", async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    const res = await request(app)
      .get("/api/cave-database/import-template?state=FL")
      .set("Authorization", `Bearer ${token}`);
    assert.equal(res.status, 404);
  });

  test("POST /api/cave-database/import no longer exists", async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    const res = await request(app)
      .post("/api/cave-database/import")
      .set("Authorization", `Bearer ${token}`)
      .field("state", "FL");
    assert.equal(res.status, 404);
  });
});

// This site only ever hosts Florida data, so there is nothing left to
// restrict any account to - every user, regardless of role or whatever
// may be stored in their own allowedStates field, is unrestricted (see
// getAllowedStatesForUser in server.js). There is no longer a route to
// set a per-user restriction (POST /api/change-user-states was removed
// along with the Account Management/account-creation UI that drove it).
describe("every account is unrestricted (this site only hosts Florida)", () => {
  before(async () => {
    // Even a user record that still has a leftover allowedStates array
    // (e.g. from data predating this change) must come back unrestricted.
    await seedUser({ username: "leftoverscopeduser", password: "ScopedPass123!", role: "member", allowedStates: ["FL"] });
  });

  test("GET /api/users reports null (unrestricted) for every account", async () => {
    const webmasterToken = await login("webmaster1", WEBMASTER_PASSWORD);
    const res = await request(app).get("/api/users").set("Authorization", `Bearer ${webmasterToken}`);
    assert.equal(res.status, 200);

    const wm = res.body.find((u) => u.username === "webmaster1");
    assert.equal(wm.allowedStates, null);

    const leftover = res.body.find((u) => u.username === "leftoverscopeduser");
    assert.equal(leftover.allowedStates, null);
  });

  test("POST /api/change-user-states no longer exists", async () => {
    const webmasterToken = await login("webmaster1", WEBMASTER_PASSWORD);
    const res = await request(app)
      .post("/api/change-user-states")
      .set("Authorization", `Bearer ${webmasterToken}`)
      .send({ username: "leftoverscopeduser", allowedStates: ["FL", "GA"] });
    assert.equal(res.status, 404);
  });

  test("a member with a leftover allowedStates array can still see every cave", async () => {
    const memberToken = await login("leftoverscopeduser", "ScopedPass123!");
    const res = await request(app).get("/api/cave-database").set("Authorization", `Bearer ${memberToken}`);
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.body));
  });
});

describe("two-factor authentication", () => {
  // No SMTP is configured in the test env, so the server logs the code to
  // the console instead of emailing it (see sendTwoFactorCode in server.js).
  async function captureDevLog(pattern, action) {
    const originalLog = console.log;
    let captured = null;
    console.log = (...args) => {
      const line = args.join(" ");
      const match = line.match(pattern);
      if (match) captured = match[1];
      originalLog(...args);
    };
    let result;
    try {
      result = await action();
    } finally {
      console.log = originalLog;
    }
    return { result, captured };
  }

  const CODE_PATTERN = /\[DEV\] Two-factor code for [^:]+: (\d{6})/;

  async function loginCapturingCode(username, password) {
    const { result, captured } = await captureDevLog(CODE_PATTERN, () =>
      request(app).post("/api/login").send({ username, password })
    );
    return { res: result, code: captured };
  }

  before(async () => {
    await seedUser({ username: "twofauser", password: "TwoFaPass123!", role: "member" });
    const loginToken = await login("twofauser", "TwoFaPass123!");
    const enableRes = await request(app)
      .post("/api/toggle-2fa")
      .set("Authorization", `Bearer ${loginToken}`)
      .send({ enabled: true });
    assert.equal(enableRes.status, 200);
    assert.equal(enableRes.body.twoFactorEnabled, true);
  });

  test("a login attempt on a 2FA-enabled account returns a pending token instead of a session, and emails a code", async () => {
    const { res, code } = await loginCapturingCode("twofauser", "TwoFaPass123!");
    assert.equal(res.status, 200);
    assert.equal(res.body.twoFactorRequired, true);
    assert.ok(res.body.twoFactorToken);
    assert.equal(res.body.success, undefined);
    assert.equal(res.body.token, undefined);
    assert.ok(code, "expected a [DEV] two-factor code to be logged");
  });

  test("a pending 2FA token cannot be used as a session token on a normal protected route", async () => {
    const { res } = await loginCapturingCode("twofauser", "TwoFaPass123!");
    const dbRes = await request(app)
      .get("/api/cave-database")
      .set("Authorization", `Bearer ${res.body.twoFactorToken}`);
    assert.equal(dbRes.status, 401);
  });

  test("verify-2fa rejects an incorrect code", async () => {
    const { res } = await loginCapturingCode("twofauser", "TwoFaPass123!");
    const verifyRes = await request(app)
      .post("/api/verify-2fa")
      .send({ twoFactorToken: res.body.twoFactorToken, code: "000000" });
    assert.equal(verifyRes.status, 401);
  });

  test("verify-2fa issues a real, working session token for the correct code", async () => {
    const { res, code } = await loginCapturingCode("twofauser", "TwoFaPass123!");
    const verifyRes = await request(app)
      .post("/api/verify-2fa")
      .send({ twoFactorToken: res.body.twoFactorToken, code });
    assert.equal(verifyRes.status, 200);
    assert.equal(verifyRes.body.success, true);
    assert.ok(verifyRes.body.token);

    const dbRes = await request(app)
      .get("/api/cave-database")
      .set("Authorization", `Bearer ${verifyRes.body.token}`);
    assert.equal(dbRes.status, 200);
  });

  test("verify-2fa locks out after too many incorrect attempts", async () => {
    const { res } = await loginCapturingCode("twofauser", "TwoFaPass123!");
    const pendingToken = res.body.twoFactorToken;

    let lastRes;
    for (let i = 0; i < 6; i++) {
      lastRes = await request(app)
        .post("/api/verify-2fa")
        .send({ twoFactorToken: pendingToken, code: "111111" });
    }
    assert.equal(lastRes.status, 429);
  });

  test("resend-2fa issues a new code that also works to complete login", async () => {
    const { res } = await loginCapturingCode("twofauser", "TwoFaPass123!");
    const pendingToken = res.body.twoFactorToken;

    const { result: resendRes, captured: newCode } = await captureDevLog(CODE_PATTERN, () =>
      request(app).post("/api/resend-2fa").send({ twoFactorToken: pendingToken })
    );
    assert.equal(resendRes.status, 200);
    assert.ok(newCode);

    const verifyRes = await request(app)
      .post("/api/verify-2fa")
      .send({ twoFactorToken: pendingToken, code: newCode });
    assert.equal(verifyRes.status, 200);
  });

  test("disabling 2FA requires the correct current password", async () => {
    const { res, code } = await loginCapturingCode("twofauser", "TwoFaPass123!");
    const verifyRes = await request(app)
      .post("/api/verify-2fa")
      .send({ twoFactorToken: res.body.twoFactorToken, code });
    const sessionToken = verifyRes.body.token;

    const wrongPasswordRes = await request(app)
      .post("/api/toggle-2fa")
      .set("Authorization", `Bearer ${sessionToken}`)
      .send({ enabled: false, password: "WrongPassword123!" });
    assert.equal(wrongPasswordRes.status, 401);

    const rightPasswordRes = await request(app)
      .post("/api/toggle-2fa")
      .set("Authorization", `Bearer ${sessionToken}`)
      .send({ enabled: false, password: "TwoFaPass123!" });
    assert.equal(rightPasswordRes.status, 200);
    assert.equal(rightPasswordRes.body.twoFactorEnabled, false);

    // 2FA is off again, so login should succeed directly, no code needed.
    const directRes = await request(app)
      .post("/api/login")
      .send({ username: "twofauser", password: "TwoFaPass123!" });
    assert.equal(directRes.status, 200);
    assert.equal(directRes.body.success, true);
    assert.ok(directRes.body.token);
  });
});

describe("pending submissions", () => {
  test("a member's submission records the authenticated username, ignoring a spoofed submittedBy", async () => {
    const memberToken = await login("member1", MEMBER_PASSWORD);
    const res = await request(app)
      .post("/api/pending-submissions")
      .set("Authorization", `Bearer ${memberToken}`)
      .send({
        type: "new_cave",
        caveId: "F01TEMP",
        county: "AL",
        submittedBy: "someone-else",
        proposedData: { name: "Submission Test Cave", county: "AL", type: "Land Cave", lat: 29.1, lng: -82.1 },
      });
    assert.equal(res.status, 200);
    assert.equal(res.body.submission.submittedBy, "member1");
    assert.equal(res.body.submission.status, "pending");
  });

  test("a member cannot approve or reject a submission", async () => {
    const memberToken = await login("member1", MEMBER_PASSWORD);
    const submitRes = await request(app)
      .post("/api/pending-submissions")
      .set("Authorization", `Bearer ${memberToken}`)
      .send({
        type: "new_cave",
        caveId: "F01TEMP2",
        county: "AL",
        proposedData: { name: "Member Cannot Approve Cave", county: "AL", type: "Land Cave", lat: 29.2, lng: -82.2 },
      });
    const submissionId = submitRes.body.submission.submissionId;

    const patchRes = await request(app)
      .patch(`/api/pending-submissions/${submissionId}`)
      .set("Authorization", `Bearer ${memberToken}`)
      .send({ status: "approved" });
    assert.equal(patchRes.status, 403);
  });

  test("approving a new_cave submission assigns a real cave ID and writes it into the cave database", async () => {
    const memberToken = await login("member1", MEMBER_PASSWORD);
    const webmasterToken = await login("webmaster1", WEBMASTER_PASSWORD);

    const submitRes = await request(app)
      .post("/api/pending-submissions")
      .set("Authorization", `Bearer ${memberToken}`)
      .send({
        type: "new_cave",
        caveId: "F03TEMP",
        county: "BF",
        proposedData: { name: "Approved New Cave", county: "BF", type: "Land Cave", lat: 29.3, lng: -82.3 },
      });
    const submissionId = submitRes.body.submission.submissionId;

    const approveRes = await request(app)
      .patch(`/api/pending-submissions/${submissionId}`)
      .set("Authorization", `Bearer ${webmasterToken}`)
      .send({ status: "approved", approvedBy: "spoofed-approver" });
    assert.equal(approveRes.status, 200);
    assert.equal(approveRes.body.submission.approvedBy, "webmaster1"); // never the spoofed body value
    const assignedId = approveRes.body.submission.assignedCaveId;
    assert.ok(assignedId && assignedId.startsWith("FBF"), `expected an assigned FBF cave id, got ${assignedId}`);

    const dbRes = await request(app).get("/api/cave-database").set("Authorization", `Bearer ${webmasterToken}`);
    const stored = dbRes.body.find((c) => c.id === assignedId);
    assert.ok(stored, "approved new cave should be written into the cave database");
    assert.equal(stored.name, "Approved New Cave");
  });

  test("approving a new_cave submission for a non-Florida state assigns that state's ID prefix", async () => {
    const memberToken = await login("member1", MEMBER_PASSWORD);
    const webmasterToken = await login("webmaster1", WEBMASTER_PASSWORD);

    const submitRes = await request(app)
      .post("/api/pending-submissions")
      .set("Authorization", `Bearer ${memberToken}`)
      .send({
        type: "new_cave",
        caveId: "GATEMP",
        state: "GA",
        county: "BA",
        proposedData: { name: "Georgia Bacon County Cave", state: "GA", county: "BA", type: "Land Cave", lat: 31.7, lng: -82.4 },
      });
    const submissionId = submitRes.body.submission.submissionId;
    assert.equal(submitRes.body.submission.state, "GA");

    const approveRes = await request(app)
      .patch(`/api/pending-submissions/${submissionId}`)
      .set("Authorization", `Bearer ${webmasterToken}`)
      .send({ status: "approved" });
    assert.equal(approveRes.status, 200);
    const assignedId = approveRes.body.submission.assignedCaveId;
    assert.match(assignedId, /^GABA\d{3}$/);

    const dbRes = await request(app).get("/api/cave-database").set("Authorization", `Bearer ${webmasterToken}`);
    const stored = dbRes.body.find((c) => c.id === assignedId);
    assert.equal(stored.state, "GA");
    assert.equal(stored.county, "BA");
  });

  test("approving an edit_cave submission merges proposedData into the existing cave", async () => {
    const memberToken = await login("member1", MEMBER_PASSWORD);
    const webmasterToken = await login("webmaster1", WEBMASTER_PASSWORD);

    const createRes = await request(app)
      .post("/api/save-cave-database")
      .set("Authorization", `Bearer ${webmasterToken}`)
      .send({ action: "createNew", cave: { county: "BR", name: "Original Name", notes: "original notes" } });
    const caveId = createRes.body.caveId;

    const submitRes = await request(app)
      .post("/api/pending-submissions")
      .set("Authorization", `Bearer ${memberToken}`)
      .send({
        type: "edit_cave",
        caveId,
        proposedData: { name: "Edited Name", notes: "edited notes" },
      });
    const submissionId = submitRes.body.submission.submissionId;

    const approveRes = await request(app)
      .patch(`/api/pending-submissions/${submissionId}`)
      .set("Authorization", `Bearer ${webmasterToken}`)
      .send({ status: "approved" });
    assert.equal(approveRes.status, 200);

    const dbRes = await request(app).get("/api/cave-database").set("Authorization", `Bearer ${webmasterToken}`);
    const stored = dbRes.body.find((c) => c.id === caveId);
    assert.equal(stored.name, "Edited Name");
    assert.equal(stored.notes, "edited notes");
    assert.equal(stored.id, caveId); // id itself is never overwritten by proposedData
  });

  test("rejecting a submission records the reason and leaves the cave database untouched", async () => {
    const memberToken = await login("member1", MEMBER_PASSWORD);
    const webmasterToken = await login("webmaster1", WEBMASTER_PASSWORD);

    const beforeDb = await request(app).get("/api/cave-database").set("Authorization", `Bearer ${webmasterToken}`);
    const beforeCount = beforeDb.body.length;

    const submitRes = await request(app)
      .post("/api/pending-submissions")
      .set("Authorization", `Bearer ${memberToken}`)
      .send({
        type: "new_cave",
        caveId: "F05TEMP",
        county: "BK",
        proposedData: { name: "Rejected Cave", county: "BK", type: "Land Cave", lat: 29.5, lng: -82.5 },
      });
    const submissionId = submitRes.body.submission.submissionId;

    const rejectRes = await request(app)
      .patch(`/api/pending-submissions/${submissionId}`)
      .set("Authorization", `Bearer ${webmasterToken}`)
      .send({ status: "rejected", rejectionReason: "Needs more detail", rejectedBy: "spoofed-rejector" });
    assert.equal(rejectRes.status, 200);
    assert.equal(rejectRes.body.submission.rejectedBy, "webmaster1");
    assert.equal(rejectRes.body.submission.rejectionReason, "Needs more detail");

    const afterDb = await request(app).get("/api/cave-database").set("Authorization", `Bearer ${webmasterToken}`);
    assert.equal(afterDb.body.length, beforeCount);
  });

  test("a submission cannot be approved twice", async () => {
    const memberToken = await login("member1", MEMBER_PASSWORD);
    const webmasterToken = await login("webmaster1", WEBMASTER_PASSWORD);

    const submitRes = await request(app)
      .post("/api/pending-submissions")
      .set("Authorization", `Bearer ${memberToken}`)
      .send({
        type: "new_cave",
        caveId: "F06TEMP",
        county: "BR",
        proposedData: { name: "Double Approve Cave", county: "BR", type: "Land Cave", lat: 29.6, lng: -82.6 },
      });
    const submissionId = submitRes.body.submission.submissionId;

    const firstApprove = await request(app)
      .patch(`/api/pending-submissions/${submissionId}`)
      .set("Authorization", `Bearer ${webmasterToken}`)
      .send({ status: "approved" });
    assert.equal(firstApprove.status, 200);

    const secondApprove = await request(app)
      .patch(`/api/pending-submissions/${submissionId}`)
      .set("Authorization", `Bearer ${webmasterToken}`)
      .send({ status: "approved" });
    assert.equal(secondApprove.status, 409);
  });

  // Regression test for a stored-XSS chain: a new_cave submission's county
  // used to be stored verbatim with no validation, and once approved it
  // gets baked unescaped into the new cave's ID (see generateNextCaveId)
  // - which is rendered unescaped in the interactive map's popup, including
  // inside onclick="...('...')" attributes. A member submitting a crafted
  // county could execute JS in whatever webmaster/admin next opened the
  // map. Must be rejected at submission time, not just escaped on render.
  test("rejects a new_cave submission whose county isn't a real code for the state", async () => {
    const memberToken = await login("member1", MEMBER_PASSWORD);
    const res = await request(app)
      .post("/api/pending-submissions")
      .set("Authorization", `Bearer ${memberToken}`)
      .send({
        type: "new_cave",
        caveId: "FXSSTEMP",
        county: "X'-alert(document.cookie)-'",
        proposedData: { name: "XSS Attempt Cave", county: "X'-alert(document.cookie)-'", type: "Land Cave", lat: 29.1, lng: -82.1 },
      });
    assert.equal(res.status, 400);
  });

  test("rejects a new_cave submission with a plausible-looking but unrecognized county code", async () => {
    const memberToken = await login("member1", MEMBER_PASSWORD);
    const res = await request(app)
      .post("/api/pending-submissions")
      .set("Authorization", `Bearer ${memberToken}`)
      .send({
        type: "new_cave",
        caveId: "FZZTEMP",
        county: "ZZ",
        proposedData: { name: "Bad County Code Cave", county: "ZZ", type: "Land Cave", lat: 29.1, lng: -82.1 },
      });
    assert.equal(res.status, 400);
  });

  test("rejects a new_cave submission with no county at all", async () => {
    const memberToken = await login("member1", MEMBER_PASSWORD);
    const res = await request(app)
      .post("/api/pending-submissions")
      .set("Authorization", `Bearer ${memberToken}`)
      .send({
        type: "new_cave",
        caveId: "FNOCOUNTYTEMP",
        proposedData: { name: "No County Cave", type: "Land Cave", lat: 29.1, lng: -82.1 },
      });
    assert.equal(res.status, 400);
  });
});

describe("cave-data routes are unrestricted (no per-user state scoping)", () => {
  let gaCaveId;

  before(async () => {
    await seedUser({ username: "flonlymember", password: "FlOnlyPass123!", role: "member", allowedStates: ["FL"] });

    // Seed one Florida cave and one "other state" cave - even though this
    // site only ever hosts Florida data in practice, nothing should choke
    // on a stray non-FL record, and a member must be able to see it.
    const webmasterToken = await login("webmaster1", WEBMASTER_PASSWORD);
    await request(app)
      .post("/api/save-cave-database")
      .set("Authorization", `Bearer ${webmasterToken}`)
      .send({ action: "createNew", cave: { state: "FL", county: "SA", name: "Scoping Test FL Cave" } });
    const gaRes = await request(app)
      .post("/api/save-cave-database")
      .set("Authorization", `Bearer ${webmasterToken}`)
      .send({ action: "createNew", cave: { state: "GA", county: "SA", name: "Scoping Test GA Cave" } });
    gaCaveId = gaRes.body.caveId;
  });

  test("GET /api/cave-database returns every cave to every account, regardless of their own allowedStates", async () => {
    const token = await login("flonlymember", "FlOnlyPass123!");
    const res = await request(app).get("/api/cave-database").set("Authorization", `Bearer ${token}`);
    assert.equal(res.status, 200);
    assert.ok(res.body.some((c) => c.name === "Scoping Test FL Cave"));
    assert.ok(res.body.some((c) => c.name === "Scoping Test GA Cave"));
  });

  test("a member can submit a proposal for any state, not just their own stored allowedStates", async () => {
    const token = await login("flonlymember", "FlOnlyPass123!");
    const res = await request(app)
      .post("/api/pending-submissions")
      .set("Authorization", `Bearer ${token}`)
      .send({
        type: "new_cave",
        caveId: "GATEMP2",
        state: "GA",
        county: "SC",
        proposedData: { name: "No Longer Rejected Cave", state: "GA", county: "SC" },
      });
    assert.equal(res.status, 200);
  });

  // edit_cave submission state is still resolved from the real cave server-
  // side, never trusted from the client - unrelated to allowedStates (there
  // is no longer any restriction to bypass), this just confirms the stored
  // submission accurately records which cave it's actually for.
  test("edit_cave submission state is resolved from the real cave, ignoring a mismatched client-supplied state", async () => {
    const token = await login("flonlymember", "FlOnlyPass123!");
    const res = await request(app)
      .post("/api/pending-submissions")
      .set("Authorization", `Bearer ${token}`)
      .send({
        type: "edit_cave",
        caveId: gaCaveId,
        state: "FL", // mismatched on purpose - must be ignored in favor of the cave's real state
        county: "SC",
        proposedData: { name: "Legitimate GA Edit" },
      });
    assert.equal(res.status, 200);

    const webmasterToken = await login("webmaster1", WEBMASTER_PASSWORD);
    const listRes = await request(app).get("/api/pending-submissions").set("Authorization", `Bearer ${webmasterToken}`);
    const stored = listRes.body.find((s) => s.caveId === gaCaveId && s.caveName === "Legitimate GA Edit");
    assert.ok(stored, "submission should exist");
    assert.equal(stored.state, "GA", "stored state must be the cave's real state, not the client-supplied FL");
  });
});

describe("X-Forwarded-Proto parsing (HTTPS-redirect middleware)", () => {
  // Regression test for a real production bug: this deployment's proxy
  // chain (nginx -> Apache) sends X-Forwarded-Proto as "https, https" (each
  // hop appends rather than replaces), not plain "https" - an exact-match
  // comparison against the header redirected every single request to
  // itself forever, even though the request genuinely was HTTPS
  // end-to-end. See the comment above isRequestOverHttps in server.js.
  const isRequestOverHttps = app.locals.isRequestOverHttps;

  test("treats a duplicated proxy chain value as HTTPS", () => {
    assert.equal(isRequestOverHttps("https, https"), true);
  });
  test("treats a plain value as HTTPS", () => {
    assert.equal(isRequestOverHttps("https"), true);
  });
  test("treats a value with mixed case/whitespace as HTTPS", () => {
    assert.equal(isRequestOverHttps(" HTTPS , http"), true);
  });
  test("treats plain http as not HTTPS", () => {
    assert.equal(isRequestOverHttps("http"), false);
  });
  test("treats a chain starting with http as not HTTPS", () => {
    assert.equal(isRequestOverHttps("http, https"), false);
  });
  test("returns null (no opinion) when the header is absent", () => {
    assert.equal(isRequestOverHttps(undefined), null);
  });
});

describe("photo import", () => {
  test("adds numbered photos to the narrative from the same report entry, picks by hand, and never twice", async () => {
    const caves = app.caveDatabaseForTests();
    const mine = [
      { id: "ZPI0001", name: "Photo Bat Cave", county: "Alachua" },
      { id: "ZPI0002", name: "Photo Twin Sink", county: "Alachua" },
      { id: "ZPI0003", name: "Photo Twin Sink", county: "Alachua" },
    ];
    caves.push(...mine);
    const dir = process.env.NARRATIVE_DIR;
    const source = "Test photo files";
    const text = "A cave with bats in it, visited many times by the survey over the years.";
    try {
      const auth = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
      // the narrative imported earlier from the report entry for this cave
      fs.writeFileSync(path.join(dir, "ZPI0001.json"), JSON.stringify([{ id: "ZPI0001", user: "webmaster1", html: `<p>${text}</p><p><em>Source: Caves report</em></p>`, images: [], timestamp: "2020-01-01" }]));
      const groups = [
        { key: "0003", files: ["0003-R01-P01.jpg", "0003-R01-P02.jpg"], name: "Photo Bat Cave", county: "Alachua", aka: [], text },
        { key: "0004", files: ["0004-R01-P01.jpg"], name: "Photo Twin Sink", county: "Alachua", aka: [] },
        { key: "WSF-R01-P01.jpg", files: ["WSF-R01-P01.jpg"] },
      ];
      const pv = await request(app).post("/api/narratives/photo-import/preview").set(auth).send({ source, groups });
      assert.equal(pv.status, 200);
      // a real report's entries are long: a batch of them is well over the site's usual 100 KB
      const big = Array.from({ length: 100 }, (_, i) => ({ key: String(5000 + i), files: [`${5000 + i}-R01-P01.jpg`], name: `Nowhere ${i}`, county: "Alachua", text: "x ".repeat(2000) }));
      assert.equal((await request(app).post("/api/narratives/photo-import/preview").set(auth).send({ source, groups: big })).status, 200);
      const rows = Object.fromEntries(pv.body.groups.map((g) => [g.key, g]));
      assert.equal(rows["0003"].cave.id, "ZPI0001");
      assert.equal(rows["0003"].into, "report");
      assert.deepEqual(rows["0004"].choose.map((c) => c.id), ["ZPI0002", "ZPI0003"]);
      assert.equal(rows["WSF-R01-P01.jpg"].cave, undefined);

      const photos = [{ url: "/cave-pictures/a1.jpg", name: "0003-R01-P01.jpg" }, { url: "/cave-pictures/a2.jpg", name: "0003-R01-P02.jpg" }];
      let r = await request(app).post("/api/narratives/photo-import/attach").set(auth).send({ caveId: "ZPI0001", source, text, photos });
      assert.equal(r.status, 200);
      assert.equal(r.body.added, 2);
      let list = JSON.parse(fs.readFileSync(path.join(dir, "ZPI0001.json"), "utf8"));
      assert.equal(list.length, 1, "added to the report's narrative, not a new one");
      assert.deepEqual(list[0].images.map((i) => i.url), ["/cave-pictures/a1.jpg", "/cave-pictures/a2.jpg"]);

      r = await request(app).post("/api/narratives/photo-import/attach").set(auth).send({ caveId: "ZPI0001", source, text, photos });
      assert.equal(r.body.added, 0, "the same photos again add nothing");
      assert.deepEqual((await request(app).post("/api/narratives/photo-import/preview").set(auth).send({ source, groups })).body.groups[0].already, ["0003-R01-P01.jpg", "0003-R01-P02.jpg"]);

      // picked by hand, no report entry: a narrative of its own, reused next time
      r = await request(app).post("/api/narratives/photo-import/attach").set(auth).send({ caveId: "ZPI0003", source, photos: [{ url: "/cave-pictures/b1.jpg", name: "WSF-R01-P01.jpg" }] });
      assert.equal(r.body.added, 1);
      await request(app).post("/api/narratives/photo-import/attach").set(auth).send({ caveId: "ZPI0003", source, photos: [{ url: "/cave-pictures/b2.jpg", name: "0004-R01-P01.jpg" }] });
      list = JSON.parse(fs.readFileSync(path.join(dir, "ZPI0003.json"), "utf8"));
      assert.equal(list.length, 1);
      assert.match(list[0].html, /Photos from Test photo files/);
      assert.equal(list[0].images.length, 2);
      // a second check: every group whose photos are all in is done, hand-picked ones too
      const second = Object.fromEntries((await request(app).post("/api/narratives/photo-import/preview").set(auth).send({ source, groups })).body.groups.map((g) => [g.key, g]));
      assert.equal(second["0003"].done, true);
      assert.equal(second["WSF-R01-P01.jpg"].done, true);
      assert.equal(second["WSF-R01-P01.jpg"].doneCave.id, "ZPI0003");
      assert.equal(second["0004"].done, true, "picked by hand last time");
      const partial = (await request(app).post("/api/narratives/photo-import/preview").set(auth).send({ source, groups: [{ ...groups[0], files: [...groups[0].files, "0003-R02-P01.jpg"] }] })).body.groups[0];
      assert.equal(partial.done, undefined);
      assert.deepEqual(partial.already, ["0003-R01-P01.jpg", "0003-R01-P02.jpg"]);

      // names spelled differently on the site: found through the narrative
      // imported from the same report entry, or preselected by close spelling
      caves.push({ id: "ZPI0004", name: "7 Chimneys", county: "Marion" }, { id: "ZPI0005", name: "Seven Chimney Cave", county: "Levy" }, { id: "ZPI0006", name: "Unrelated Hole", county: "Levy" });
      mine.push(...caves.slice(-3));
      const report = "Seven chimneys running up through the roof, with a long crawl to a lower room and a pool.";
      fs.writeFileSync(path.join(dir, "ZPI0004.json"), JSON.stringify([{ id: "ZPI0004", user: "webmaster1", html: `<p>${report}</p><p><em>Source: Caves report</em></p>`, timestamp: "2020-01-01" }]));
      const fuzzy = (await request(app).post("/api/narratives/photo-import/preview").set(auth).send({ source, groups: [
        { key: "0067", files: ["0067-R01-P01.jpg"], name: "Seven Chimneys Cave", county: "Marion", aka: [], text: report },
        { key: "0068", files: ["0068-R01-P01.jpg"], name: "Seven Chimneys Cave", county: "Levy", aka: [] },
        { key: "0069", files: ["0069-R01-P01.jpg"], name: "Completely Different", county: "Levy", aka: [] },
      ] })).body.groups;
      assert.equal(fuzzy[0].cave.id, "ZPI0004", "the cave the report's narrative went to");
      assert.equal(fuzzy[1].pick, "ZPI0005", "closest spelling in its county, filled in");
      assert.equal(fuzzy[1].choose[0].id, "ZPI0005");
      assert.equal(fuzzy[2].pick, undefined, "nothing close: left for the webmaster");
      // the same name in another county is offered, never filled in
      const elsewhere = (await request(app).post("/api/narratives/photo-import/preview").set(auth).send({ source, groups: [
        { key: "0070", files: ["0070-R01-P01.jpg"], name: "Unrelated Hole", county: "Pasco", aka: [] },
        { key: "0071", files: ["0071-R01-P01.jpg"], name: "Unrelated Hole Cave System", county: "Levy", aka: [] },
      ] })).body.groups;
      assert.equal(elsewhere[0].choose[0].id, "ZPI0006");
      assert.equal(elsewhere[0].pick, undefined);
      assert.equal(elsewhere[1].pick, "ZPI0006", "a name cut short in the database still fills in");
      caves.push({ id: "ZPI0007", name: "Example Hill Pool Cave", county: "Citrus" }, { id: "ZPI0008", name: "Hill Cave", county: "Citrus" });
      mine.push(...caves.slice(-2));
      const added = (await request(app).post("/api/narratives/photo-import/preview").set(auth).send({ source, groups: [
        { key: "1320", files: ["1320-R01-P01.jpg"], name: "Example Hill Cave", county: "Citrus", aka: [] },
      ] })).body.groups[0];
      assert.equal(added.pick, "ZPI0007", "the same name with a word added");

      // only real uploaded photos, only webmasters
      r = await request(app).post("/api/narratives/photo-import/attach").set(auth).send({ caveId: "ZPI0003", source, photos: [{ url: "https://evil.example/x.jpg", name: "x.jpg" }] });
      assert.equal(r.status, 400);
      const member = { Authorization: `Bearer ${await login("member1", MEMBER_PASSWORD)}` };
      assert.equal((await request(app).post("/api/narratives/photo-import/attach").set(member).send({ caveId: "ZPI0003", source, photos })).status, 403);
    } finally {
      for (const c of mine) { const i = caves.indexOf(c); if (i !== -1) caves.splice(i, 1); }
      for (const c of mine) fs.rmSync(path.join(dir, `${c.id}.json`), { force: true });
    }
  });
});

describe("path traversal protection", () => {
  test("does not escape the narrative-image directory via a traversal filename", async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    const res = await request(app)
      .get("/download-narrative-image/..%2f..%2f..%2fetc%2fpasswd")
      .set("Authorization", `Bearer ${token}`);
    assert.equal(res.status, 404); // sanitized to a nonexistent filename, never a leak
  });
});

describe("narrative import", () => {
  const extra = [
    { id: "FJK0224", name: "Import Test Cave" },
    { id: "FJK0227a", name: "Import Blue Spring" },
    { id: "FJK0227b", name: "Import Source" },
  ];
  test("matches entries to caves, flags shared numbers, skips unknown ones and never imports twice", async () => {
    const caves = app.caveDatabaseForTests();
    caves.push(...extra);
    try {
      const token = await login("webmaster1", WEBMASTER_PASSWORD);
      const entries = [
        { ref: "FJK 224", text: "First line <b>not html</b>\nSecond paragraph" },
        { ref: "FJK 227", text: "Spring narrative" },
        { ref: "FZZ 9999", text: "No such cave" },
        { ref: "FJK 1464", text: "" },
      ];
      const source = "Test Narrative File";
      const preview = await request(app).post("/api/narratives/import").set("Authorization", `Bearer ${token}`).send({ entries, source, preview: true });
      assert.equal(preview.status, 200);
      assert.deepEqual(preview.body.matched.map((m) => m.id), ["FJK0224"]);
      assert.deepEqual(preview.body.choose[0].candidates.map((c) => c.id), ["FJK0227a", "FJK0227b"]);
      assert.deepEqual(preview.body.unmatched.map((u) => u.ref), ["FZZ 9999"]);
      assert.deepEqual(preview.body.empty, ["FJK 1464"]);
      let list = await request(app).get("/get-narrative?id=FJK0224").set("Authorization", `Bearer ${token}`);
      assert.equal(list.body.length, 0, "a preview saves nothing");

      entries[1].id = "FJK0227a";
      const run = await request(app).post("/api/narratives/import").set("Authorization", `Bearer ${token}`).send({ entries, source });
      assert.equal(run.status, 200);
      assert.deepEqual(run.body.matched.map((m) => m.id), ["FJK0224", "FJK0227a"]);
      list = await request(app).get("/get-narrative?id=FJK0224").set("Authorization", `Bearer ${token}`);
      assert.equal(list.body.length, 1);
      assert.match(list.body[0].html, /<p>First line &lt;b&gt;not html&lt;\/b&gt;<\/p><p>Second paragraph<\/p>/);
      assert.match(list.body[0].html, /Source: Test Narrative File/);
      assert.equal(list.body[0].user, "webmaster1");
      assert.equal((await request(app).get("/get-narrative?id=FJK0227b").set("Authorization", `Bearer ${token}`)).body.length, 0);

      const again = await request(app).post("/api/narratives/import").set("Authorization", `Bearer ${token}`).send({ entries, source });
      assert.equal(again.body.matched.length, 0);
      assert.equal(again.body.already.length, 2);
      list = await request(app).get("/get-narrative?id=FJK0224").set("Authorization", `Bearer ${token}`);
      assert.equal(list.body.length, 1, "importing the same file again adds nothing");
    } finally {
      const live = app.caveDatabaseForTests();
      for (const c of extra) { const i = live.indexOf(c); if (i !== -1) live.splice(i, 1); }
    }
  });

  test("cave report records are matched by name and county, and a narrative a cave already has is skipped", async () => {
    const caves = app.caveDatabaseForTests();
    const mine = [
      { id: "ZRA0001", name: "Barbie's Cave", county: "Alachua" },
      { id: "ZRA0002", name: "Turtle Sink", county: "Alachua", alsoKnownAs: ["Newberry Turtle"] },
      { id: "ZRA0003", name: "Twin Cave", county: "Alachua" },
      { id: "ZRA0004", name: "Twin Cave", county: "Alachua" },
      { id: "ZRM0001", name: "Lonely Cave", county: "Marion" },
      // the site keeps a county as its two-letter code
      { id: "FAL9901", name: "Coded County Cave", county: "AL", state: "FL" },
      { id: "FWU9901", name: "Two County Sink", county: "WU", state: "FL" },
    ];
    caves.push(...mine);
    const dir = process.env.NARRATIVE_DIR;
    try {
      const token = await login("webmaster1", WEBMASTER_PASSWORD);
      const auth = { Authorization: `Bearer ${token}` };
      const long = "One-room cave with a deep lake that was checked by divers in the late 1950s and has no leads at all.";
      // someone already added the same words by hand to Barbie's Cave
      fs.writeFileSync(path.join(dir, "ZRA0001.json"), JSON.stringify([{ id: "ZRA0001", user: "member1", html: `<p>${long}</p>`, timestamp: "2020-01-01" }]));
      const entries = [
        { ref: "File 0002: Barbies Cave", name: "Barbies Cave", county: "Alachua", aka: [], text: long },
        { ref: "File 0003: Newberry Turtle", name: "Newberry Turtle", county: "Alachua", aka: [], text: "Found by its other name." },
        { ref: "File 0004: Turtle", name: "Turtle", county: "Alachua", aka: [], text: "Turtle without the word sink." },
        { ref: "File 0005: Twin Cave", name: "Twin Cave", county: "Alachua", aka: [], text: "Two caves share the name." },
        { ref: "File 0006: Lonely Cave", name: "Lonely Cave", county: "Alachua", aka: [], text: "Only in another county." },
        { ref: "File 0007: Nowhere Cave", name: "Nowhere Cave", county: "Alachua", aka: [], text: "No such cave." },
        { ref: "File 0008: Barbies Cave", name: "Barbies Cave", county: "Alachua", aka: [], text: "A different narrative for the same cave is still added." },
        { ref: "File 0009: Coded County Cave", name: "Coded County Cave", county: "Alachua -ACSA", aka: [], text: "Matched through the county code." },
        { ref: "File 0010: Two County Sink", name: "Two County Sink", county: "Leon/Wakulla -WKP", aka: [], text: "On the county line." },
      ];
      const source = "Caves Report 2004";
      const pv = (await request(app).post("/api/narratives/import").set(auth).send({ entries, source, preview: true })).body;
      assert.deepEqual(pv.already.map((x) => x.id), ["ZRA0001"], "the same words are already on the site");
      assert.deepEqual(pv.matched.map((x) => x.id).sort(), ["FAL9901", "FWU9901", "ZRA0001", "ZRA0002", "ZRA0002"]);
      const twin = pv.choose.find((x) => /Twin/.test(x.ref));
      assert.deepEqual(twin.candidates.map((c) => c.id), ["ZRA0003", "ZRA0004"]);
      const lonely = pv.choose.find((x) => /Lonely/.test(x.ref));
      assert.match(lonely.reason, /another county/);
      assert.deepEqual(pv.unmatched.map((x) => x.ref), ["File 0007: Nowhere Cave"]);

      const run = (await request(app).post("/api/narratives/import").set(auth).send({ entries, source })).body;
      assert.equal(run.matched.length, 5);
      const barbie = JSON.parse(fs.readFileSync(path.join(dir, "ZRA0001.json"), "utf8"));
      assert.equal(barbie.length, 2, "the hand-added one plus the different one; the duplicate isn't added");
      // again: nothing new
      const again = (await request(app).post("/api/narratives/import").set(auth).send({ entries, source })).body;
      assert.equal(again.matched.length, 0);
      assert.equal(again.already.length, 6);
    } finally {
      for (const c of mine) { const i = caves.indexOf(c); if (i !== -1) caves.splice(i, 1); }
      for (const id of ["ZRA0001", "ZRA0002", "FAL9901", "FWU9901"]) fs.rmSync(path.join(dir, `${id}.json`), { force: true });
    }
  });

  test("a report record fills the cave's empty survey fields, never one that has a value", async () => {
    const dbFile = path.join(process.env.DATA_DIR, "cave-database.json");
    const original = fs.readFileSync(dbFile, "utf8");
    try {
      const caves = JSON.parse(original);
      caves.push(
        { id: "ZRS0001", name: "Survey Fill Cave", county: "Columbia", fieldIndication: "B", entrances: [{ name: "Main Entrance", elevation: "" }] },
        { id: "ZRS0002", name: "Other Fill Cave", county: "Columbia", geology: "", overallLength: "" },
      );
      fs.writeFileSync(dbFile, JSON.stringify(caves));
      app.reloadCaveDatabaseForTests();
      const auth = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
      const entries = [
        { ref: "File 0101: Survey Fill Cave", name: "Survey Fill Cave", county: "Columbia", aka: [], text: "Notes for the survey fill cave.",
          survey: { fieldIndic: "spring", hostRock: "Ocala ls.", owner: "P", length: "1,200-", relief: "20/-45", elevation: "58~" } },
        { ref: "File 0102: Other Fill Cave", name: "Other Fill Cave", county: "Columbia", aka: [], text: "",
          survey: { fieldIndic: "pit", hostRock: "Marianna ls.?", owner: "R", length: "na", relief: "35", elevation: "" } },
      ];
      const pv = (await request(app).post("/api/narratives/import").set(auth).send({ entries, source: "Caves Report", preview: true })).body;
      const f1 = pv.filled.find((x) => x.id === "ZRS0001").fields;
      assert.deepEqual(f1, { "Geological Formation": "OC", Owner: "Private", "Overall Length (ft)": "1200", "Entrance Elevation (ft)": "58" }, "field indication kept (B); relief 20/-45 isn't a plain number");
      assert.deepEqual(pv.filled.find((x) => x.id === "ZRS0002").fields, { "Vertical Extent (ft)": "35" }, "unclear values are skipped");
      assert.equal(JSON.parse(fs.readFileSync(dbFile, "utf8")).find((c) => c.id === "ZRS0001").geology, undefined, "a preview saves nothing");

      const run = (await request(app).post("/api/narratives/import").set(auth).send({ entries, source: "Caves Report" })).body;
      assert.equal(run.filled.length, 2);
      const saved = JSON.parse(fs.readFileSync(dbFile, "utf8"));
      const c1 = saved.find((c) => c.id === "ZRS0001");
      assert.equal(c1.fieldIndication, "B");
      assert.equal(c1.geology, "OC");
      assert.equal(c1.entrances[0].elevation, "58");
      const c2 = saved.find((c) => c.id === "ZRS0002");
      assert.equal(c2.vertical, "35");
      assert.equal(c2.verticalExtent, "35");
      assert.equal(c2.geology, "");
      // again: everything's filled already
      const again = (await request(app).post("/api/narratives/import").set(auth).send({ entries, source: "Caves Report" })).body;
      assert.equal(again.filled.length, 0);
    } finally {
      fs.writeFileSync(dbFile, original);
      app.reloadCaveDatabaseForTests();
      fs.rmSync(path.join(process.env.NARRATIVE_DIR, "ZRS0001.json"), { force: true });
    }
  });

  test("the browser reads a cave report record without its location fields", () => {
    global.window = {}; global.document = {};
    // eslint-disable-next-line no-eval
    eval(fs.readFileSync(path.join(__dirname, "..", "httpdocs", "js", "narrative-import.js"), "utf8"));
    const rec = (n, name) => `File:\t000${n}\nName:\t${name}\nCounty:\tAlachua\t\nBrief:\tA brief.\nKeywords:\tsink\nAlt. Names:\t"Other Name"; Second\n\n7.5' Quad \tNewberry\nLatitude:\t293930\nLongitude:\t0823650\nR - T - S:\t17E 09S 33\nPoint Loc.\t3700N 1000W\n\nNotes:\n\n(1964) A note.\n\nReferences:\n\nA reference.\n`;
    const e = window.FCSNarrativeImport.parse(rec(1, "Alpha Cave") + rec(2, "Beta Sink") + rec(3, "Gamma Hole"));
    delete global.window; delete global.document;
    assert.equal(e.length, 3);
    assert.deepEqual([e[0].name, e[0].county, e[0].aka], ["Alpha Cave", "Alachua", ["Other Name", "Second"]]);
    assert.equal(e[0].text, "Brief: A brief.\n(1964) A note.\nReferences:\nA reference.");
    assert.ok(!/293930|0823650|17E|3700N/.test(e.map((x) => x.text).join(" ")), "no location data");
  });

  test("only a webmaster can import", async () => {
    const token = await login("member1", MEMBER_PASSWORD);
    const res = await request(app).post("/api/narratives/import").set("Authorization", `Bearer ${token}`)
      .send({ entries: [{ ref: "FJK 224", text: "x" }], source: "s" });
    assert.equal(res.status, 403);
  });
});

describe("narrative content", () => {
  test("strips <script> and event-handler attributes from saved narrative HTML", async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    const saveRes = await request(app)
      .post("/save-narrative")
      .set("Authorization", `Bearer ${token}`)
      .send({
        id: "F01001",
        name: "Test Cave",
        html: '<p>Trip report</p><script>alert(1)</script><img src="x" onerror="alert(2)">',
        images: [],
      });
    assert.equal(saveRes.status, 200);

    const getRes = await request(app)
      .get("/get-narrative?id=F01001")
      .set("Authorization", `Bearer ${token}`);
    const saved = getRes.body[0];
    assert.ok(!saved.html.includes("<script"), "script tag must be stripped");
    assert.ok(!saved.html.includes("onerror"), "event-handler attribute must be stripped");
  });

  test("attributes a narrative to the authenticated user, ignoring a client-supplied one", async () => {
    const token = await login("member1", MEMBER_PASSWORD);
    await request(app)
      .post("/save-narrative")
      .set("Authorization", `Bearer ${token}`)
      .send({ id: "F01002", name: "Test Cave 2", html: "<p>hi</p>", user: "someone-else", images: [] });

    const webmasterToken = await login("webmaster1", WEBMASTER_PASSWORD);
    const getRes = await request(app)
      .get("/get-narrative?id=F01002")
      .set("Authorization", `Bearer ${webmasterToken}`);
    assert.equal(getRes.body[0].user, "member1");
  });

  test("rejects an unsafe cave id instead of writing outside the narratives directory", async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    const res = await request(app)
      .post("/save-narrative")
      .set("Authorization", `Bearer ${token}`)
      .send({ id: "../../etc/evil", name: "x", html: "<p>hi</p>", images: [] });
    assert.equal(res.status, 400);
  });
});

// Regression tests for a file-upload vulnerability: the route used to trust
// the client-supplied Content-Type of the uploaded part and the extension
// of the client-supplied filename, so a script-capable file (e.g. an SVG
// document containing an inline <script>) could be uploaded as a fake
// "image/png" and stored/served with its real, executable .svg extension.
// The fix sniffs the actual file bytes and derives the stored extension
// from that, never from anything the client claims.
describe("narrative image upload validates real file content", () => {
  test("rejects an SVG (script-capable) file even when declared as image/png", async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    const svgBuffer = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const res = await request(app)
      .post("/upload-narrative-image")
      .set("Authorization", `Bearer ${token}`)
      .attach("image", svgBuffer, { filename: "poison.svg", contentType: "image/png" });
    assert.equal(res.status, 400);
  });

  test("rejects a video, pointing to YouTube", async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    const mp4 = Buffer.concat([Buffer.from("00000020667479706d703432", "hex"), Buffer.alloc(64, 1)]);
    const res = await request(app)
      .post("/upload-narrative-image")
      .set("Authorization", `Bearer ${token}`)
      .attach("image", mp4, { filename: "photo.jpg", contentType: "image/jpeg" });
    assert.equal(res.status, 415);
    assert.match(res.body.error, /YouTube/);
  });

  test("rejects plain text declared as an image", async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    const res = await request(app)
      .post("/upload-narrative-image")
      .set("Authorization", `Bearer ${token}`)
      .attach("image", Buffer.from("just some text, not an image"), {
        filename: "notreally.jpg",
        contentType: "image/jpeg",
      });
    assert.equal(res.status, 400);
  });

  test("accepts a real PNG and stores it with a .png extension regardless of the claimed filename", async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    // Minimal valid 1x1 PNG (magic bytes + IHDR/IDAT/IEND chunks).
    const pngBase64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const pngBuffer = Buffer.from(pngBase64, "base64");
    const res = await request(app)
      .post("/upload-narrative-image")
      .set("Authorization", `Bearer ${token}`)
      // Deliberately mismatched extension/claimed type - the response must
      // still reflect the DETECTED type (.png), not this claim.
      .attach("image", pngBuffer, { filename: "whatever.svg", contentType: "image/svg+xml" });
    assert.equal(res.status, 200);
    assert.match(res.body.imageUrl, /^\/cave-pictures\/\d+-[0-9a-f]{24}\.png$/);
  });
});

describe("disable large files mode", () => {
  after(async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    await request(app)
      .post("/api/site-config")
      .set("Authorization", `Bearer ${token}`)
      .send({ disableLargeFiles: false, disableLargeFilesMessage: "" });
  });

  test("blocks uploading a narrative photo, even for a webmaster", async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    await request(app)
      .post("/api/site-config")
      .set("Authorization", `Bearer ${token}`)
      .send({ disableLargeFiles: true, disableLargeFilesMessage: "Large files are off for testing." });

    const pngBuffer = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64"
    );
    const res = await request(app)
      .post("/upload-narrative-image")
      .set("Authorization", `Bearer ${token}`)
      .attach("image", pngBuffer, { filename: "whatever.png", contentType: "image/png" });
    assert.equal(res.status, 403);
    assert.equal(res.body.largeFilesDisabled, true);
    assert.equal(res.body.error, "Large files are off for testing.");

    await request(app)
      .post("/api/site-config")
      .set("Authorization", `Bearer ${token}`)
      .send({ disableLargeFiles: false, disableLargeFilesMessage: "" });
  });

  test("blocks uploading a cave map file", async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    await request(app)
      .post("/api/site-config")
      .set("Authorization", `Bearer ${token}`)
      .send({ disableLargeFiles: true });

    const res = await request(app)
      .post("/api/cave-maps/upload")
      .set("Authorization", `Bearer ${token}`)
      .attach("mapFiles", Buffer.from("not a real geotiff"), { filename: "test.tif", contentType: "image/tiff" });
    assert.equal(res.status, 403);
    assert.equal(res.body.largeFilesDisabled, true);

    await request(app)
      .post("/api/site-config")
      .set("Authorization", `Bearer ${token}`)
      .send({ disableLargeFiles: false });
  });

  test("blocks viewing/downloading an already-uploaded narrative photo", async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    const pngBuffer = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64"
    );
    const uploadRes = await request(app)
      .post("/upload-narrative-image")
      .set("Authorization", `Bearer ${token}`)
      .attach("image", pngBuffer, { filename: "whatever.png", contentType: "image/png" });
    assert.equal(uploadRes.status, 200);
    const imageUrl = uploadRes.body.imageUrl;

    // Sanity check: viewable normally before the toggle.
    const beforeRes = await request(app).get(imageUrl).set("Authorization", `Bearer ${token}`);
    assert.equal(beforeRes.status, 200);

    await request(app)
      .post("/api/site-config")
      .set("Authorization", `Bearer ${token}`)
      .send({ disableLargeFiles: true });

    const afterRes = await request(app).get(imageUrl).set("Authorization", `Bearer ${token}`);
    assert.equal(afterRes.status, 403);
    assert.equal(afterRes.body.largeFilesDisabled, true);

    await request(app)
      .post("/api/site-config")
      .set("Authorization", `Bearer ${token}`)
      .send({ disableLargeFiles: false });
  });

  test("does not block submitting a new cave proposal or saving a narrative", async () => {
    const webmasterToken = await login("webmaster1", WEBMASTER_PASSWORD);
    await request(app)
      .post("/api/site-config")
      .set("Authorization", `Bearer ${webmasterToken}`)
      .send({ disableLargeFiles: true });

    const memberToken = await login("member1", MEMBER_PASSWORD);
    const submissionRes = await request(app)
      .post("/api/pending-submissions")
      .set("Authorization", `Bearer ${memberToken}`)
      .send({ type: "new_cave", caveId: "FLGTEMP", state: "FL", county: "AL", proposedData: { name: "Large Files Off Test Cave" } });
    assert.equal(submissionRes.status, 200);

    const narrativeRes = await request(app)
      .post("/save-narrative")
      .set("Authorization", `Bearer ${memberToken}`)
      .send({ id: "FAL001", html: "<p>Written while large files are disabled.</p>" });
    assert.equal(narrativeRes.status, 200);

    await request(app)
      .post("/api/site-config")
      .set("Authorization", `Bearer ${webmasterToken}`)
      .send({ disableLargeFiles: false });
  });
});

// Deliberately last in the file: maintenance mode is a single global
// toggle (not partitionable the way a dedicated test state/user is for
// other describe blocks), so a test here that left it "on" would break
// every other describe block's member/unauthenticated-role assertions.
// The after() hook unconditionally restores the default (off) config,
// whatever happened in the tests above it.
describe("website management: site status, banner, and maintenance mode", () => {
  after(async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    await request(app)
      .post("/api/site-config")
      .set("Authorization", `Bearer ${token}`)
      .send({ maintenanceMode: false, maintenanceMessage: "", bannerEnabled: false, bannerMessage: "", bannerColor: "yellow" });
  });

  test("GET /api/site-status is public and defaults to everything off", async () => {
    const res = await request(app).get("/api/site-status");
    assert.equal(res.status, 200);
    assert.equal(res.body.maintenanceMode, false);
    assert.equal(res.body.bannerEnabled, false);
  });

  test("POST /api/site-config requires webmaster", async () => {
    const memberToken = await login("member1", MEMBER_PASSWORD);
    const res = await request(app)
      .post("/api/site-config")
      .set("Authorization", `Bearer ${memberToken}`)
      .send({ bannerEnabled: true });
    assert.equal(res.status, 403);
  });

  test("banner message: a plain URL becomes a real link, a script tag does not survive", async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    const res = await request(app)
      .post("/api/site-config")
      .set("Authorization", `Bearer ${token}`)
      .send({
        bannerEnabled: true,
        bannerColor: "red",
        bannerMessage: 'Scheduled downtime Friday. Details: https://example.com/notice <script>alert(1)</script>',
      });
    assert.equal(res.status, 200);
    assert.match(res.body.bannerHtml, /<a href="https:\/\/example\.com\/notice" target="_blank" rel="noopener noreferrer">https:\/\/example\.com\/notice<\/a>/);
    assert.ok(!res.body.bannerHtml.includes("<script"), "a typed <script> tag must never survive into bannerHtml");
    assert.ok(!res.body.bannerHtml.includes("alert(1)"), "script tag contents must not survive either");

    const statusRes = await request(app).get("/api/site-status");
    assert.equal(statusRes.body.bannerEnabled, true);
    assert.equal(statusRes.body.bannerColor, "red");
    assert.equal(statusRes.body.bannerHtml, res.body.bannerHtml);
  });

  test("banner message: email addresses and links without http:// are clickable too", async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    const res = await request(app)
      .post("/api/site-config")
      .set("Authorization", `Bearer ${token}`)
      .send({
        bannerEnabled: true,
        bannerMessage:
          "Questions? Email webmaster@caves.org or see www.caves.org, fcs.caves.org/portal and https://example.com/a?x=1&y=2. " +
          "Info (https://en.wikipedia.org/wiki/Cave_(disambiguation)). Version 1.5 and Node.js aren't links.",
      });
    assert.equal(res.status, 200);
    const html = res.body.bannerHtml;
    assert.match(html, /<a href="mailto:webmaster@caves\.org">webmaster@caves\.org<\/a> or/);
    assert.match(html, /<a href="https:\/\/www\.caves\.org" target="_blank" rel="noopener noreferrer">www\.caves\.org<\/a>,/);
    assert.match(html, /<a href="https:\/\/fcs\.caves\.org\/portal" target="_blank" rel="noopener noreferrer">fcs\.caves\.org\/portal<\/a> and/);
    // query string kept, trailing full stop not part of the link
    assert.match(html, /<a href="https:\/\/example\.com\/a\?x=1&amp;y=2" target="_blank" rel="noopener noreferrer">https:\/\/example\.com\/a\?x=1&amp;y=2<\/a>\. /);
    // a bracket the link opened is kept; the sentence's closing bracket isn't
    assert.match(html, /href="https:\/\/en\.wikipedia\.org\/wiki\/Cave_\(disambiguation\)"[^>]*>https:\/\/en\.wikipedia\.org\/wiki\/Cave_\(disambiguation\)<\/a>\)\./);
    assert.ok(!/<a[^>]*>1\.5<\/a>/.test(html) && !/<a[^>]*>Node\.js<\/a>/.test(html), "ordinary dotted words aren't links");
  });

  test("banner message: links can't be used to sneak in markup or scripts", async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    const res = await request(app)
      .post("/api/site-config")
      .set("Authorization", `Bearer ${token}`)
      .send({
        bannerEnabled: true,
        bannerMessage: 'See "https://example.com/x" and <a href="javascript:alert(1)">click</a> or javascript:alert(2) <img src=x onerror=alert(3)>',
      });
    const html = res.body.bannerHtml;
    assert.ok(!html.includes("javascript:alert(1)\""), "typed <a> tags are dropped");
    assert.ok(!/href="javascript/i.test(html), "no javascript: links");
    assert.ok(!html.includes("<img") && !html.includes("onerror"), "no other tags or handlers");
    assert.match(html, /href="https:\/\/example\.com\/x"/); // quotes around a link aren't part of it
  });

  test("rejects an invalid bannerColor", async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    const res = await request(app)
      .post("/api/site-config")
      .set("Authorization", `Bearer ${token}`)
      .send({ bannerColor: "purple" });
    assert.equal(res.status, 400);
  });

  describe("maintenance mode enforcement", () => {
    before(async () => {
      const token = await login("webmaster1", WEBMASTER_PASSWORD);
      const res = await request(app)
        .post("/api/site-config")
        .set("Authorization", `Bearer ${token}`)
        .send({ maintenanceMode: true, maintenanceMessage: "Back soon." });
      assert.equal(res.status, 200);
    });

    after(async () => {
      // Belt-and-suspenders on top of the outer after() - later tests in
      // this same describe block need it off again, immediately.
      const token = await login("webmaster1", WEBMASTER_PASSWORD);
      await request(app)
        .post("/api/site-config")
        .set("Authorization", `Bearer ${token}`)
        .send({ maintenanceMode: false });
    });

    test("blocks a member's API calls with 503 while maintenance mode is on", async () => {
      const token = await login("member1", MEMBER_PASSWORD);
      const res = await request(app).get("/api/cave-database").set("Authorization", `Bearer ${token}`);
      assert.equal(res.status, 503);
      assert.equal(res.body.maintenance, true);
      assert.equal(res.body.error, "Back soon.");
    });

    test("blocks an unauthenticated API call too", async () => {
      const res = await request(app).get("/api/cave-database");
      assert.equal(res.status, 503);
    });

    test("does NOT block a webmaster's API calls", async () => {
      const token = await login("webmaster1", WEBMASTER_PASSWORD);
      const res = await request(app).get("/api/cave-database").set("Authorization", `Bearer ${token}`);
      assert.equal(res.status, 200);
    });

    test("does NOT block an admin's API calls", async () => {
      await seedUser({ username: "maintenanceadmin", password: "MaintenanceAdminPass123!", role: "admin" });
      const token = await login("maintenanceadmin", "MaintenanceAdminPass123!");
      const res = await request(app).get("/api/cave-database").set("Authorization", `Bearer ${token}`);
      assert.equal(res.status, 200);
    });

    test("login and site-status stay reachable during maintenance mode", async () => {
      const loginRes = await request(app).post("/api/login").send({ username: "member1", password: MEMBER_PASSWORD });
      assert.equal(loginRes.status, 200);

      const statusRes = await request(app).get("/api/site-status");
      assert.equal(statusRes.status, 200);
      assert.equal(statusRes.body.maintenanceMode, true);
    });

    test("GET / serves the maintenance page instead of the app", async () => {
      const res = await request(app).get("/");
      assert.equal(res.status, 200);
      assert.match(res.text, /Under Construction/);
    });

    test("GET /portal always serves the real app, maintenance mode or not", async () => {
      const res = await request(app).get("/portal");
      assert.equal(res.status, 200);
      assert.match(res.text, /Florida Cave and Karst Survey/);
      assert.ok(!/Under Construction/.test(res.text));
    });
  });

  test("GET / serves the real app when maintenance mode is off", async () => {
    const res = await request(app).get("/");
    assert.equal(res.status, 200);
    assert.ok(!/Under Construction/.test(res.text));
  });

  describe("scheduled maintenance window", () => {
    after(async () => {
      const token = await login("webmaster1", WEBMASTER_PASSWORD);
      await request(app)
        .post("/api/site-config")
        .set("Authorization", `Bearer ${token}`)
        .send({ scheduledMaintenanceStart: "", scheduledMaintenanceEnd: "" });
    });

    test("a window covering right now makes maintenance active automatically, without touching the manual toggle", async () => {
      const token = await login("webmaster1", WEBMASTER_PASSWORD);
      const start = new Date(Date.now() - 60_000).toISOString();
      const end = new Date(Date.now() + 60_000).toISOString();
      const res = await request(app)
        .post("/api/site-config")
        .set("Authorization", `Bearer ${token}`)
        .send({ scheduledMaintenanceStart: start, scheduledMaintenanceEnd: end });
      assert.equal(res.status, 200);
      assert.equal(res.body.maintenanceMode, false);
      assert.equal(res.body.maintenanceActive, true);

      const statusRes = await request(app).get("/api/site-status");
      assert.equal(statusRes.body.maintenanceActive, true);

      // and it actually gates API calls, same as the manual toggle
      const memberToken = await login("member1", MEMBER_PASSWORD);
      const gatedRes = await request(app).get("/api/cave-database").set("Authorization", `Bearer ${memberToken}`);
      assert.equal(gatedRes.status, 503);
    });

    test("a window entirely in the future does not activate maintenance yet", async () => {
      const token = await login("webmaster1", WEBMASTER_PASSWORD);
      const start = new Date(Date.now() + 3600_000).toISOString();
      const end = new Date(Date.now() + 7200_000).toISOString();
      const res = await request(app)
        .post("/api/site-config")
        .set("Authorization", `Bearer ${token}`)
        .send({ scheduledMaintenanceStart: start, scheduledMaintenanceEnd: end });
      assert.equal(res.status, 200);
      assert.equal(res.body.maintenanceActive, false);
    });

    test("rejects a start that is not before the end", async () => {
      const token = await login("webmaster1", WEBMASTER_PASSWORD);
      const now = new Date().toISOString();
      const res = await request(app)
        .post("/api/site-config")
        .set("Authorization", `Bearer ${token}`)
        .send({ scheduledMaintenanceStart: now, scheduledMaintenanceEnd: now });
      assert.equal(res.status, 400);
    });

    test("rejects setting only a start without an end", async () => {
      const token = await login("webmaster1", WEBMASTER_PASSWORD);
      const res = await request(app)
        .post("/api/site-config")
        .set("Authorization", `Bearer ${token}`)
        .send({ scheduledMaintenanceStart: new Date().toISOString() });
      assert.equal(res.status, 400);
    });
  });

  describe("read-only mode", () => {
    before(async () => {
      const token = await login("webmaster1", WEBMASTER_PASSWORD);
      const res = await request(app)
        .post("/api/site-config")
        .set("Authorization", `Bearer ${token}`)
        .send({ readOnlyMode: true, readOnlyMessage: "No new submissions right now." });
      assert.equal(res.status, 200);
    });

    after(async () => {
      const token = await login("webmaster1", WEBMASTER_PASSWORD);
      await request(app)
        .post("/api/site-config")
        .set("Authorization", `Bearer ${token}`)
        .send({ readOnlyMode: false, readOnlyMessage: "" });
    });

    test("blocks a member from submitting a new cave proposal", async () => {
      const token = await login("member1", MEMBER_PASSWORD);
      const res = await request(app)
        .post("/api/pending-submissions")
        .set("Authorization", `Bearer ${token}`)
        .send({ type: "new_cave", caveId: "FROTEMP", state: "FL", county: "AL", proposedData: { name: "Read Only Test Cave" } });
      assert.equal(res.status, 403);
      assert.equal(res.body.readOnly, true);
      assert.equal(res.body.error, "No new submissions right now.");
    });

    test("does not block reading the cave database", async () => {
      const token = await login("member1", MEMBER_PASSWORD);
      const res = await request(app).get("/api/cave-database").set("Authorization", `Bearer ${token}`);
      assert.equal(res.status, 200);
    });

    test("does not block a webmaster from writing directly to the cave database", async () => {
      const token = await login("webmaster1", WEBMASTER_PASSWORD);
      const res = await request(app)
        .post("/api/save-cave-database")
        .set("Authorization", `Bearer ${token}`)
        .send({ action: "createNew", cave: { state: "FL", county: "OR", name: "Webmaster Still Writes During Read-Only" } });
      assert.equal(res.status, 200);
    });
  });

  describe("hidden Upload Cave Maps is enforced by the server", () => {
    before(async () => { await seedUser({ username: "uploadadmin", password: "UploadAdminPass123!", role: "admin" }); });
    after(async () => {
      const token = await login("webmaster1", WEBMASTER_PASSWORD);
      await request(app).post("/api/site-config").set("Authorization", `Bearer ${token}`).send({ hiddenMapTools: [] });
    });

    test("an admin can't upload while it's hidden; a webmaster still can", async () => {
      const wm = await login("webmaster1", WEBMASTER_PASSWORD);
      await request(app).post("/api/site-config").set("Authorization", `Bearer ${wm}`).send({ hiddenMapTools: ["cave-map-upload"] });
      const admin = await login("uploadadmin", "UploadAdminPass123!");
      const blocked = await request(app).post("/api/cave-maps/upload").set("Authorization", `Bearer ${admin}`)
        .attach("mapFiles", Buffer.from("x"), { filename: "hidden-test.prj", contentType: "text/plain" });
      assert.equal(blocked.status, 403);
      const ok = await request(app).post("/api/cave-maps/upload").set("Authorization", `Bearer ${wm}`)
        .field("caveId", await anyCaveId({ Authorization: `Bearer ${wm}` }))
        .attach("mapFiles", Buffer.from("x"), { filename: "hidden-test.prj", contentType: "text/plain" });
      assert.equal(ok.status, 200);
      await request(app).delete("/api/cave-maps/shapefiles/hidden-test").set("Authorization", `Bearer ${wm}`);
    });
  });

  describe("Map layer copies (for when FDEP is down)", () => {
    const fake = async (url) => ({ ok: true, status: 200, text: async () => JSON.stringify(url.includes("/query?")
      ? { type: "FeatureCollection", features: [{ type: "Feature", geometry: { type: "LineString", coordinates: [[-82, 29], [-81, 30]] }, properties: { CONTOUR: 50 } }] }
      : { geometryType: "esriGeometryPolyline", drawingInfo: { renderer: { type: "simple", symbol: { type: "esriSLS", color: [1, 2, 3, 255] } } } }) });

    test("needs a login, and only names the three layers", async () => {
      assert.equal((await request(app).get("/api/map-layer-copy/aquifer")).status, 401);
      const token = await login("member1", MEMBER_PASSWORD);
      assert.equal((await request(app).get("/api/map-layer-copy/users").set("Authorization", `Bearer ${token}`)).status, 404);
      assert.equal((await request(app).get("/api/map-layer-copy/__proto__").set("Authorization", `Bearer ${token}`)).status, 404);
    });

    test("a member gets the saved copy", async () => {
      await app.locals.refreshMapLayerCopy("aquifer", fake);
      const token = await login("member1", MEMBER_PASSWORD);
      const res = await request(app).get("/api/map-layer-copy/aquifer").set("Authorization", `Bearer ${token}`);
      assert.equal(res.status, 200);
      assert.equal(res.body.geojson.features[0].properties.CONTOUR, 50);
      assert.deepEqual(res.body.style.line, [1, 2, 3, 255]);
      assert.ok(fs.existsSync(path.join(process.env.DATA_DIR, "map-layer-copies", "aquifer.json")));
      // the browser checks back each time, so a newer copy shows at once
      assert.match(res.headers["cache-control"], /no-cache/);
    });

    test("an old partial copy, saved before copies were marked as backups, is replaced", async () => {
      const file = path.join(process.env.DATA_DIR, "map-layer-copies", "springsheds.json");
      const old = { key: "springsheds", fetchedAt: Date.now() - 3 * 24 * 60 * 60 * 1000, source: "a district's layer", partial: true,
        style: {}, geojson: { type: "FeatureCollection", features: [{ type: "Feature", geometry: { type: "Point", coordinates: [-82, 29] }, properties: {} }] } };
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(old));
      const statewide = async (url) => {
        if (/dep\.state\.fl\.us/.test(url)) return { ok: false, status: 500, text: async () => "down" };
        return fake(url);
      };
      const copy = await app.locals.refreshMapLayerCopy("springsheds", statewide);
      assert.equal(copy.partial, false);
      assert.equal(app.locals.mapLayerCopyStale(old), true);
    });
  });

  describe("Florida sinkhole reports", () => {
    const cacheFile = () => path.join(process.env.DATA_DIR, "subsidence-reports.json");
    before(() => {
      // a fresh cached copy, so the test never calls the state's service
      fs.writeFileSync(cacheFile(), JSON.stringify({ fetchedAt: Date.now(), reports: [
        { ref: "1-1", date: "2001-02-03", verified: "Y", lat: 28.5, lng: -82.4, county: "CITRUS", accuracy: "GPS location", precise: true },
      ] }));
    });

    test("needs a login", async () => {
      assert.equal((await request(app).get("/api/subsidence-reports")).status, 401);
    });

    test("a member gets the cached reports", async () => {
      const token = await login("member1", MEMBER_PASSWORD);
      const res = await request(app).get("/api/subsidence-reports").set("Authorization", `Bearer ${token}`);
      assert.equal(res.status, 200);
      assert.equal(res.body.reports.length, 1);
      assert.equal(res.body.reports[0].verified, "Y");
    });

    test("hiding the layer blocks members but not webmasters", async () => {
      const wm = await login("webmaster1", WEBMASTER_PASSWORD);
      await request(app).post("/api/site-config").set("Authorization", `Bearer ${wm}`).send({ hiddenMapTools: ["reported-sinkholes"] });
      try {
        const member = await login("member1", MEMBER_PASSWORD);
        assert.equal((await request(app).get("/api/subsidence-reports").set("Authorization", `Bearer ${member}`)).status, 403);
        assert.equal((await request(app).get("/api/subsidence-reports").set("Authorization", `Bearer ${wm}`)).status, 200);
      } finally {
        await request(app).post("/api/site-config").set("Authorization", `Bearer ${wm}`).send({ hiddenMapTools: [] });
      }
    });

    test("the layer switch is saved with the map preferences", async () => {
      const token = await login("member1", MEMBER_PASSWORD);
      await request(app).post("/api/map-preferences").set("Authorization", `Bearer ${token}`).send({ reportedSinkholes: true });
      const res = await request(app).get("/api/map-preferences").set("Authorization", `Bearer ${token}`);
      assert.equal(res.body.reportedSinkholes ?? res.body.preferences?.reportedSinkholes, true);
    });
  });

  describe("Map Georeferencer login check", () => {
    test("is served at /map-georeferencer", async () => {
      const res = await request(app).get("/map-georeferencer");
      assert.equal(res.status, 200);
      assert.match(res.text, /\/portal\?next=georeferencer/);
    });

    test("the page itself only goes to signed-in members, never as a plain file", async () => {
      const loader = await request(app).get("/map-georeferencer");
      assert.ok(!/exportCOG|startGeoreference/.test(loader.text), "the loader holds none of the tool");
      for (const url of ["/map-georeferencer.html", "/views/map-georeferencer.html", "/httpdocs/map-georeferencer.html"]) {
        const r = await request(app).get(url);
        assert.ok(!/startGeoreference/.test(r.text || ""), url);
      }
      const old = await request(app).get("/map-georeferencer.html?map=a.pdf");
      assert.equal(old.status, 301);
      assert.equal(old.headers.location, "/map-georeferencer?map=a.pdf");
      assert.equal((await request(app).get("/api/pages/georeferencer")).status, 401);
      const token = await login("member1", MEMBER_PASSWORD);
      const page = await request(app).get("/api/pages/georeferencer").set("Authorization", `Bearer ${token}`);
      assert.equal(page.status, 200);
      assert.match(page.text, /startGeoreference/);
    });

    test("/api/caves/names lists each cave's id, name and county for members, with no locations", async () => {
      assert.equal((await request(app).get("/api/caves/names")).status, 401);
      const token = await login("member1", MEMBER_PASSWORD);
      const res = await request(app).get("/api/caves/names").set("Authorization", `Bearer ${token}`);
      assert.equal(res.status, 200);
      assert.ok(res.body.length > 0);
      assert.deepEqual(Object.keys(res.body[0]).sort(), ["county", "id", "name"]);
    });

    test("/api/session needs a valid login and reports who it is", async () => {
      assert.equal((await request(app).get("/api/session")).status, 401);
      assert.equal((await request(app).get("/api/session").set("Authorization", "Bearer nonsense")).status, 403);
      const token = await login("member1", MEMBER_PASSWORD);
      const res = await request(app).get("/api/session").set("Authorization", `Bearer ${token}`);
      assert.equal(res.status, 200);
      assert.deepEqual(res.body, { username: "member1", role: "member" });
    });
  });

  describe("Interactive Map tools hidden from non-webmasters", () => {
    after(async () => {
      const token = await login("webmaster1", WEBMASTER_PASSWORD);
      await request(app).post("/api/site-config").set("Authorization", `Bearer ${token}`).send({ hiddenMapTools: [] });
    });

    test("only a webmaster can change it", async () => {
      const token = await login("member1", MEMBER_PASSWORD);
      const res = await request(app).post("/api/site-config").set("Authorization", `Bearer ${token}`).send({ hiddenMapTools: ["georeferencer"] });
      assert.equal(res.status, 403);
    });

    test("rejects anything that isn't a list of known map tools", async () => {
      const token = await login("webmaster1", WEBMASTER_PASSWORD);
      for (const bad of ["georeferencer", ["georeferencer", "statistics"], [3]]) {
        const res = await request(app).post("/api/site-config").set("Authorization", `Bearer ${token}`).send({ hiddenMapTools: bad });
        assert.equal(res.status, 400, JSON.stringify(bad));
      }
    });

    test("saves a deduped list, and every visitor's site status carries it", async () => {
      const token = await login("webmaster1", WEBMASTER_PASSWORD);
      const res = await request(app).post("/api/site-config").set("Authorization", `Bearer ${token}`)
        .send({ hiddenMapTools: ["cave-map-upload", "georeferencer", "georeferencer"] });
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.hiddenMapTools.sort(), ["cave-map-upload", "georeferencer"]);
      const status = await request(app).get("/api/site-status");
      assert.deepEqual(status.body.hiddenMapTools.sort(), ["cave-map-upload", "georeferencer"]);
      // the hidden-tab setting is separate and untouched
      assert.deepEqual(status.body.hiddenTabs, []);
    });
  });

  describe("hidden tabs", () => {
    after(async () => {
      const token = await login("webmaster1", WEBMASTER_PASSWORD);
      await request(app)
        .post("/api/site-config")
        .set("Authorization", `Bearer ${token}`)
        .send({ hiddenTabs: [] });
    });

    test("rejects a non-array value", async () => {
      const token = await login("webmaster1", WEBMASTER_PASSWORD);
      const res = await request(app)
        .post("/api/site-config")
        .set("Authorization", `Bearer ${token}`)
        .send({ hiddenTabs: "statistics" });
      assert.equal(res.status, 400);
    });

    test("rejects a tab ID that isn't on the hideable list", async () => {
      const token = await login("webmaster1", WEBMASTER_PASSWORD);
      const res = await request(app)
        .post("/api/site-config")
        .set("Authorization", `Bearer ${token}`)
        .send({ hiddenTabs: ["statistics", "not-a-real-tab"] });
      assert.equal(res.status, 400);
    });

    // Account Management and Website Management must never be hideable -
    // hiding Website Management would remove the only way to ever un-hide
    // anything again.
    test("rejects account-management and website-management specifically", async () => {
      const token = await login("webmaster1", WEBMASTER_PASSWORD);
      for (const tabId of ["account-management", "website-management"]) {
        const res = await request(app)
          .post("/api/site-config")
          .set("Authorization", `Bearer ${token}`)
          .send({ hiddenTabs: [tabId] });
        assert.equal(res.status, 400, `${tabId} should be rejected`);
      }
    });

    test("accepts a valid list, dedupes it, and GET /api/site-status reflects it", async () => {
      const token = await login("webmaster1", WEBMASTER_PASSWORD);
      const postRes = await request(app)
        .post("/api/site-config")
        .set("Authorization", `Bearer ${token}`)
        .send({ hiddenTabs: ["statistics", "map-tab", "statistics"] });
      assert.equal(postRes.status, 200);
      assert.deepEqual(postRes.body.hiddenTabs.sort(), ["map-tab", "statistics"]);

      const statusRes = await request(app).get("/api/site-status");
      assert.equal(statusRes.status, 200);
      assert.deepEqual(statusRes.body.hiddenTabs.sort(), ["map-tab", "statistics"]);
    });

    test("an empty list means every tab is visible again", async () => {
      const token = await login("webmaster1", WEBMASTER_PASSWORD);
      const res = await request(app)
        .post("/api/site-config")
        .set("Authorization", `Bearer ${token}`)
        .send({ hiddenTabs: [] });
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.hiddenTabs, []);
    });
  });

  describe("configurable login lockout policy", () => {
    before(async () => {
      await seedUser({ username: "lockoutconfigtest", password: "LockoutConfigPass123!", role: "member" });
    });

    after(async () => {
      const token = await login("webmaster1", WEBMASTER_PASSWORD);
      await request(app)
        .post("/api/site-config")
        .set("Authorization", `Bearer ${token}`)
        .send({ loginLockoutThreshold: 5, loginLockoutMinutes: 15 });
    });

    test("rejects an out-of-range threshold", async () => {
      const token = await login("webmaster1", WEBMASTER_PASSWORD);
      const res = await request(app)
        .post("/api/site-config")
        .set("Authorization", `Bearer ${token}`)
        .send({ loginLockoutThreshold: 1 });
      assert.equal(res.status, 400);
    });

    test("rejects an out-of-range lockout window", async () => {
      const token = await login("webmaster1", WEBMASTER_PASSWORD);
      const res = await request(app)
        .post("/api/site-config")
        .set("Authorization", `Bearer ${token}`)
        .send({ loginLockoutMinutes: 0 });
      assert.equal(res.status, 400);
    });

    test("a lowered threshold takes effect immediately on the next failed login", async () => {
      const token = await login("webmaster1", WEBMASTER_PASSWORD);
      const configRes = await request(app)
        .post("/api/site-config")
        .set("Authorization", `Bearer ${token}`)
        .send({ loginLockoutThreshold: 3, loginLockoutMinutes: 15 });
      assert.equal(configRes.status, 200);

      for (let i = 0; i < 3; i++) {
        await request(app).post("/api/login").send({ username: "lockoutconfigtest", password: "WrongPassword!" });
      }
      const res = await request(app)
        .post("/api/login")
        .send({ username: "lockoutconfigtest", password: "LockoutConfigPass123!" });
      assert.equal(res.status, 429);
      assert.match(res.body.error, /15 minutes/);
    });
  });

  describe("GET /api/site-config (webmaster full view) and /api/backup-now", () => {
    test("GET /api/site-config requires webmaster", async () => {
      const token = await login("member1", MEMBER_PASSWORD);
      const res = await request(app).get("/api/site-config").set("Authorization", `Bearer ${token}`);
      assert.equal(res.status, 403);
    });

    test("GET /api/site-config includes the login lockout policy; GET /api/site-status does not", async () => {
      const token = await login("webmaster1", WEBMASTER_PASSWORD);
      const fullRes = await request(app).get("/api/site-config").set("Authorization", `Bearer ${token}`);
      assert.equal(fullRes.status, 200);
      assert.equal(typeof fullRes.body.loginLockoutThreshold, "number");
      assert.equal(typeof fullRes.body.loginLockoutMinutes, "number");

      const publicRes = await request(app).get("/api/site-status");
      assert.equal(publicRes.body.loginLockoutThreshold, undefined);
      assert.equal(publicRes.body.loginLockoutMinutes, undefined);
    });

    test("POST /api/backup-now requires webmaster", async () => {
      const token = await login("member1", MEMBER_PASSWORD);
      const res = await request(app).post("/api/backup-now").set("Authorization", `Bearer ${token}`).send({ passphrase: BACKUP_PASSPHRASE });
      assert.equal(res.status, 403);
    });

    test("POST /api/backup-now needs a passphrase of 12+ characters", async () => {
      const h = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
      assert.equal((await request(app).post("/api/backup-now").set(h).send({})).status, 400);
      assert.equal((await request(app).post("/api/backup-now").set(h).send({ passphrase: "short" })).status, 400);
    });

    test("POST /api/backup-now returns a passphrase-encrypted snapshot with the expected shape", async () => {
      const token = await login("webmaster1", WEBMASTER_PASSWORD);
      const res = await downloadBackup({ Authorization: `Bearer ${token}` });
      assert.equal(res.status, 200);
      assert.match(res.headers["content-disposition"], /attachment; filename="fcks-backup-\d{4}-\d{2}-\d{2}\.fcsbackup"/);
      assert.ok(dataCrypto.isPassphraseSealed(res.body), "the file is encrypted");
      assert.ok(!res.body.toString("latin1").includes("fcs-snapshot"), "nothing readable without the passphrase");
      assert.throws(() => openBackup(res.body, "the wrong passphrase"));
      const body = openBackup(res.body);
      assert.equal(body.format, "fcs-snapshot");
      assert.ok(body.createdAt);
      assert.ok(Array.isArray(JSON.parse(body.files.users)));
      assert.ok(Array.isArray(JSON.parse(body.files.caveDatabase)));
      assert.ok(body.files.siteConfig);
      assert.ok(body.narratives && typeof body.narratives === "object");
      assert.match(body.sha256, /^[a-f0-9]{64}$/);
    });
  });

  describe("GET /api/diagnostics/storage-paths", () => {
    test("requires webmaster", async () => {
      const token = await login("member1", MEMBER_PASSWORD);
      const res = await request(app).get("/api/diagnostics/storage-paths").set("Authorization", `Bearer ${token}`);
      assert.equal(res.status, 403);
    });

    test("reports app root and resolved paths for every storage directory, with file names but never content", async () => {
      const token = await login("webmaster1", WEBMASTER_PASSWORD);
      const res = await request(app).get("/api/diagnostics/storage-paths").set("Authorization", `Bearer ${token}`);
      assert.equal(res.status, 200);
      assert.ok(typeof res.body.appRoot === "string" && res.body.appRoot.length > 0);
      assert.ok(typeof res.body.nodeProcessCwd === "string" && res.body.nodeProcessCwd.length > 0);

      for (const key of ["narratives", "caveMaps", "cavePictures", "data"]) {
        const dir = res.body.directories[key];
        assert.ok(dir, `missing directories.${key}`);
        assert.equal(typeof dir.resolvedPath, "string");
        assert.equal(typeof dir.exists, "boolean");
        if (dir.exists) {
          assert.equal(typeof dir.entryCount, "number");
          assert.ok(Array.isArray(dir.sampleEntries));
          assert.ok(dir.sampleEntries.length <= 25);
        }
      }
    });
  });
});

describe("site updates", () => {
  test("require a login", async () => {
    const res = await request(app).get("/api/site-updates");
    assert.equal(res.status, 401);
  });

  test("lists valid updates newest first, with nothing seen yet for a new account", async () => {
    await seedUser({ username: "updates-reader", password: MEMBER_PASSWORD, role: "member" });
    const token = await login("updates-reader", MEMBER_PASSWORD);
    const res = await request(app).get("/api/site-updates").set("Authorization", `Bearer ${token}`);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.updates.map((u) => u.id), ["newest", "middle", "older"]);
    assert.equal(res.body.lastSeenUpdateId, null);
  });

  test("closing the card records the newest seen update, and never moves backwards", async () => {
    const token = await login("updates-reader", MEMBER_PASSWORD);
    const auth = { Authorization: `Bearer ${token}` };

    const bad = await request(app).post("/api/site-updates/seen").set(auth).send({ id: "no-such-update" });
    assert.equal(bad.status, 400);

    const seen = await request(app).post("/api/site-updates/seen").set(auth).send({ id: "newest" });
    assert.equal(seen.status, 200);
    let res = await request(app).get("/api/site-updates").set(auth);
    assert.equal(res.body.lastSeenUpdateId, "newest");
    assert.equal(res.body.lastSeenUpdateDate, "2026-03-01");

    await request(app).post("/api/site-updates/seen").set(auth).send({ id: "older" });
    res = await request(app).get("/api/site-updates").set(auth);
    assert.equal(res.body.lastSeenUpdateId, "newest");
  });

  test("hides a webmasterOnly update from a member", async () => {
    const token = await login("updates-reader", MEMBER_PASSWORD);
    const res = await request(app).get("/api/site-updates").set("Authorization", `Bearer ${token}`);
    assert.equal(res.status, 200);
    assert.ok(!res.body.updates.some((u) => u.id === "webmaster-secret"));
  });

  test("hides a webmasterOnly update from an admin too - only a webmaster sees it", async () => {
    await seedUser({ username: "updates-admin", password: MEMBER_PASSWORD, role: "admin" });
    const token = await login("updates-admin", MEMBER_PASSWORD);
    const res = await request(app).get("/api/site-updates").set("Authorization", `Bearer ${token}`);
    assert.equal(res.status, 200);
    assert.ok(!res.body.updates.some((u) => u.id === "webmaster-secret"));
  });

  test("shows a webmasterOnly update to a webmaster, newest first", async () => {
    const token = await login("webmaster1", WEBMASTER_PASSWORD);
    const res = await request(app).get("/api/site-updates").set("Authorization", `Bearer ${token}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.updates[0].id, "webmaster-secret");
  });

  describe("toggling an update's webmasterOnly flag", () => {
    test("requires a webmaster", async () => {
      const token = await login("updates-reader", MEMBER_PASSWORD);
      const res = await request(app)
        .post("/api/site-updates/visibility")
        .set("Authorization", `Bearer ${token}`)
        .send({ id: "older", webmasterOnly: true });
      assert.equal(res.status, 403);
    });

    test("rejects a missing id or a non-boolean webmasterOnly", async () => {
      const token = await login("webmaster1", WEBMASTER_PASSWORD);
      const auth = { Authorization: `Bearer ${token}` };
      const noId = await request(app).post("/api/site-updates/visibility").set(auth).send({ webmasterOnly: true });
      assert.equal(noId.status, 400);
      const badFlag = await request(app)
        .post("/api/site-updates/visibility")
        .set(auth)
        .send({ id: "older", webmasterOnly: "yes" });
      assert.equal(badFlag.status, 400);
    });

    test("404s on an unknown id", async () => {
      const token = await login("webmaster1", WEBMASTER_PASSWORD);
      const res = await request(app)
        .post("/api/site-updates/visibility")
        .set("Authorization", `Bearer ${token}`)
        .send({ id: "no-such-update", webmasterOnly: true });
      assert.equal(res.status, 404);
    });

    test("hides an update from a member and shows it again once unflagged", async () => {
      const webmasterToken = await login("webmaster1", WEBMASTER_PASSWORD);
      const memberToken = await login("updates-reader", MEMBER_PASSWORD);

      let res = await request(app)
        .post("/api/site-updates/visibility")
        .set("Authorization", `Bearer ${webmasterToken}`)
        .send({ id: "older", webmasterOnly: true });
      assert.equal(res.status, 200);

      let memberRes = await request(app).get("/api/site-updates").set("Authorization", `Bearer ${memberToken}`);
      assert.ok(!memberRes.body.updates.some((u) => u.id === "older"));

      res = await request(app)
        .post("/api/site-updates/visibility")
        .set("Authorization", `Bearer ${webmasterToken}`)
        .send({ id: "older", webmasterOnly: false });
      assert.equal(res.status, 200);

      memberRes = await request(app).get("/api/site-updates").set("Authorization", `Bearer ${memberToken}`);
      assert.ok(memberRes.body.updates.some((u) => u.id === "older"));
    });
  });

  test("hiding an update never changes the shipped update file, and is kept in the data directory", async () => {
    const before = fs.readFileSync(process.env.SITE_UPDATES_FILE, "utf8");
    const webmasterToken = await login("webmaster1", WEBMASTER_PASSWORD);
    const memberToken = await login("updates-reader", MEMBER_PASSWORD);
    const res = await request(app)
      .post("/api/site-updates/visibility")
      .set("Authorization", `Bearer ${webmasterToken}`)
      .send({ id: "middle", webmasterOnly: true });
    assert.equal(res.status, 200);
    assert.equal(fs.readFileSync(process.env.SITE_UPDATES_FILE, "utf8"), before);
    const stored = JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR, "site-updates-visibility.json"), "utf8"));
    assert.equal(stored.middle, true);

    // A deploy replaces the shipped file (here: a new entry on top). The
    // new entry shows up, and the hidden one stays hidden.
    const list = JSON.parse(before);
    list.unshift({ id: "after-deploy", date: "2026-03-01", title: "Posted by a later deploy", changes: ["z"] });
    fs.writeFileSync(process.env.SITE_UPDATES_FILE, JSON.stringify(list));
    try {
      const memberRes = await request(app).get("/api/site-updates").set("Authorization", `Bearer ${memberToken}`);
      const ids = memberRes.body.updates.map((u) => u.id);
      assert.ok(ids.includes("after-deploy"));
      assert.ok(!ids.includes("middle"));
      assert.equal(memberRes.headers["cache-control"], "no-store");

      // A webmaster can also show an update the shipped file marks hidden
      await request(app)
        .post("/api/site-updates/visibility")
        .set("Authorization", `Bearer ${webmasterToken}`)
        .send({ id: "webmaster-secret", webmasterOnly: false });
      const shown = await request(app).get("/api/site-updates").set("Authorization", `Bearer ${memberToken}`);
      assert.ok(shown.body.updates.some((u) => u.id === "webmaster-secret"));
    } finally {
      fs.writeFileSync(process.env.SITE_UPDATES_FILE, before);
      for (const [id, flag] of [["middle", false], ["webmaster-secret", true]]) {
        await request(app)
          .post("/api/site-updates/visibility")
          .set("Authorization", `Bearer ${webmasterToken}`)
          .send({ id, webmasterOnly: flag });
      }
    }
  });

  test("an update posted later with the same date as one already seen still counts as unseen", async () => {
    await seedUser({ username: "updates-sameday", password: MEMBER_PASSWORD, role: "member" });
    const token = await login("updates-sameday", MEMBER_PASSWORD);
    const auth = { Authorization: `Bearer ${token}` };
    let res = await request(app).get("/api/site-updates").set(auth);
    assert.equal(res.body.seenUpdateIds, null);
    const shownIds = res.body.updates.map((u) => u.id);
    const seenRes = await request(app).post("/api/site-updates/seen").set(auth).send({ id: shownIds[0], ids: shownIds.concat("made-up") });
    assert.deepEqual(seenRes.body.seenUpdateIds.slice().sort(), shownIds.slice().sort());

    const before = fs.readFileSync(process.env.SITE_UPDATES_FILE, "utf8");
    const list = JSON.parse(before);
    list.push({ id: "same-day-later", date: "2026-03-01", title: "Same day as newest", changes: ["q"] });
    list.push({ id: "backdated", date: "2025-12-01", title: "Dated before everything", changes: ["r"] });
    fs.writeFileSync(process.env.SITE_UPDATES_FILE, JSON.stringify(list));
    try {
      res = await request(app).get("/api/site-updates").set(auth);
      const seen = new Set(res.body.seenUpdateIds);
      const unseen = res.body.updates.filter((u) => !seen.has(u.id)).map((u) => u.id);
      assert.deepEqual(unseen.sort(), ["backdated", "same-day-later"]);
    } finally {
      fs.writeFileSync(process.env.SITE_UPDATES_FILE, before);
    }
  });

  describe("hiding one line of an update", () => {
    const lineKey = (text) => require("crypto").createHash("sha256").update(text).digest("hex").slice(0, 16);
    const setLine = (token, id, changeKey, hidden) =>
      request(app).post("/api/site-updates/visibility").set("Authorization", `Bearer ${token}`).send({ id, changeKey, hidden });
    const listFor = async (token) => (await request(app).get("/api/site-updates").set("Authorization", `Bearer ${token}`)).body.updates;

    test("a member stops seeing just that line; a webmaster still sees it, marked hidden", async () => {
      const wm = await login("webmaster1", WEBMASTER_PASSWORD);
      const member = await login("updates-reader", MEMBER_PASSWORD);
      assert.deepEqual((await listFor(member)).find((u) => u.id === "newest").changes, ["b", "c"]);

      const res = await setLine(wm, "newest", lineKey("b"), true);
      assert.equal(res.status, 200);

      const forMember = (await listFor(member)).find((u) => u.id === "newest");
      assert.deepEqual(forMember.changes, ["c"]);
      assert.equal(forMember.changeKeys, undefined, "members are sent no hide controls or hidden-line data");
      assert.equal(forMember.hiddenChangeKeys, undefined);

      const forWebmaster = (await listFor(wm)).find((u) => u.id === "newest");
      assert.deepEqual(forWebmaster.changes, ["b", "c"]);
      assert.deepEqual(forWebmaster.hiddenChangeKeys, [lineKey("b")]);

      assert.equal((await setLine(wm, "newest", lineKey("b"), false)).status, 200);
      assert.deepEqual((await listFor(member)).find((u) => u.id === "newest").changes, ["b", "c"]);
    });

    test("an update with every line hidden disappears for members, and comes back when one is shown", async () => {
      const wm = await login("webmaster1", WEBMASTER_PASSWORD);
      const member = await login("updates-reader", MEMBER_PASSWORD);
      await setLine(wm, "newest", lineKey("b"), true);
      await setLine(wm, "newest", lineKey("c"), true);
      assert.ok(!(await listFor(member)).some((u) => u.id === "newest"));
      assert.ok((await listFor(wm)).some((u) => u.id === "newest"));
      // an update that never had any lines is not affected
      assert.ok((await listFor(member)).some((u) => u.id === "middle"));

      await setLine(wm, "newest", lineKey("c"), false);
      assert.deepEqual((await listFor(member)).find((u) => u.id === "newest").changes, ["c"]);
      await setLine(wm, "newest", lineKey("b"), false);
    });

    test("the choice follows the line when the shipped file is reordered or added to", async () => {
      const wm = await login("webmaster1", WEBMASTER_PASSWORD);
      const member = await login("updates-reader", MEMBER_PASSWORD);
      await setLine(wm, "newest", lineKey("c"), true);
      const before = fs.readFileSync(process.env.SITE_UPDATES_FILE, "utf8");
      const list = JSON.parse(before);
      list.find((u) => u.id === "newest").changes = ["added later", "c", "b"];
      fs.writeFileSync(process.env.SITE_UPDATES_FILE, JSON.stringify(list));
      try {
        assert.deepEqual((await listFor(member)).find((u) => u.id === "newest").changes, ["added later", "b"]);
      } finally {
        fs.writeFileSync(process.env.SITE_UPDATES_FILE, before);
        await setLine(wm, "newest", lineKey("c"), false);
      }
    });

    test("needs a webmaster, a real update and a real line", async () => {
      const wm = await login("webmaster1", WEBMASTER_PASSWORD);
      const member = await login("updates-reader", MEMBER_PASSWORD);
      assert.equal((await setLine(member, "newest", lineKey("b"), true)).status, 403);
      assert.equal((await setLine(wm, "no-such-update", lineKey("b"), true)).status, 404);
      assert.equal((await setLine(wm, "newest", lineKey("not a line of it"), true)).status, 404);
      assert.equal((await setLine(wm, "newest", "nonsense", true)).status, 400);
      assert.equal((await setLine(wm, "newest", lineKey("b"), "yes")).status, 400);
    });
  });

  describe("changes from the GitHub commit history", () => {
    const apiCommit = (sha, date, message) => ({ sha: sha.padEnd(40, "0"), commit: { message, committer: { date } }, parents: [{}] });
    const listFor = async (token) => (await request(app).get("/api/site-updates").set("Authorization", `Bearer ${token}`)).body;
    after(() => app.setGithubCommitsForTest([]));

    test("appear alongside the hand-written updates, one entry per day", async () => {
      app.setGithubCommitsForTest([
        apiCommit("d1", "2026-03-05T15:00:00Z", "Add a waypoint size slider"),
        apiCommit("d2", "2026-03-05T14:00:00Z", "Fix the map legend"),
        apiCommit("d3", "2026-02-15T14:00:00Z", "Show who is online"),
      ]);
      const token = await login("updates-reader", MEMBER_PASSWORD);
      const body = await listFor(token);
      assert.deepEqual(body.updates.map((u) => u.id), ["github-2026-03-05", "newest", "github-2026-02-15", "middle", "older"]);
      const day = body.updates[0];
      assert.equal(day.source, "github");
      assert.deepEqual(day.changes, ["Add a waypoint size slider", "Fix the map legend"]);
      assert.match(day.url, /^https:\/\/github\.com\/.+\/commits\/d1/);
      assert.equal(body.github, undefined, "only webmasters are told about the GitHub connection");
    });

    test("a webmaster can hide one line of a GitHub day, or the whole day", async () => {
      app.setGithubCommitsForTest([
        apiCommit("e1", "2026-03-06T15:00:00Z", "Patch an internal security issue"),
        apiCommit("e2", "2026-03-06T14:00:00Z", "Faster map loading"),
      ]);
      const wm = await login("webmaster1", WEBMASTER_PASSWORD);
      const member = await login("updates-reader", MEMBER_PASSWORD);
      const key = require("crypto").createHash("sha256").update("Patch an internal security issue").digest("hex").slice(0, 16);
      const line = await request(app).post("/api/site-updates/visibility").set("Authorization", `Bearer ${wm}`)
        .send({ id: "github-2026-03-06", changeKey: key, hidden: true });
      assert.equal(line.status, 200);
      assert.deepEqual((await listFor(member)).updates.find((u) => u.id === "github-2026-03-06").changes, ["Faster map loading"]);

      const whole = await request(app).post("/api/site-updates/visibility").set("Authorization", `Bearer ${wm}`)
        .send({ id: "github-2026-03-06", webmasterOnly: true });
      assert.equal(whole.status, 200);
      assert.ok(!(await listFor(member)).updates.some((u) => u.id === "github-2026-03-06"));
      assert.ok((await listFor(wm)).updates.some((u) => u.id === "github-2026-03-06"));
      assert.ok((await listFor(wm)).github, "a webmaster gets the GitHub connection status");
    });

    test("a change added to a day already dismissed makes that day new again", async () => {
      await seedUser({ username: "updates-ghseen", password: MEMBER_PASSWORD, role: "member" });
      const token = await login("updates-ghseen", MEMBER_PASSWORD);
      const auth = { Authorization: `Bearer ${token}` };
      app.setGithubCommitsForTest([apiCommit("f1", "2026-03-07T15:00:00Z", "Morning change")]);
      const before = await listFor(token);
      const seen = await request(app).post("/api/site-updates/seen").set(auth)
        .send({ id: before.updates[0].id, ids: before.updates.map((u) => u.id) });
      assert.equal(seen.status, 200);
      assert.ok(seen.body.seenUpdateIds.includes("github-2026-03-07@1"));

      app.setGithubCommitsForTest([
        apiCommit("f2", "2026-03-07T20:00:00Z", "Evening change"),
        apiCommit("f1", "2026-03-07T15:00:00Z", "Morning change"),
      ]);
      const after = await listFor(token);
      const day = after.updates.find((u) => u.id === "github-2026-03-07");
      assert.equal(day.changes.length, 2);
      assert.ok(after.seenUpdateIds.includes("github-2026-03-07@1"), "the page compares this count to the day's current 2 changes");
    });
  });

  test("the shipped config/site-updates.json is valid", () => {
    const list = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "config", "site-updates.json"), "utf8"));
    assert.ok(Array.isArray(list) && list.length > 0);
    const ids = new Set();
    for (const u of list) {
      assert.equal(typeof u.id, "string");
      assert.ok(!ids.has(u.id), `duplicate update id ${u.id}`);
      ids.add(u.id);
      assert.match(u.date, /^\d{4}-\d{2}-\d{2}$/, `bad date on ${u.id}`);
      assert.equal(typeof u.title, "string");
      assert.ok(Array.isArray(u.changes) && u.changes.every((c) => typeof c === "string"), `bad changes on ${u.id}`);
    }
  });
});

describe("feature requests and bug reports", () => {
  test("require a login", async () => {
    const res = await request(app).post("/api/feedback").send({ type: "bug", title: "x", description: "y" });
    assert.equal(res.status, 401);
  });

  test("validate the type, title and description", async () => {
    const token = await login("member1", MEMBER_PASSWORD);
    const auth = { Authorization: `Bearer ${token}` };
    for (const body of [
      { type: "complaint", title: "t", description: "d" },
      { type: "bug", title: "   ", description: "d" },
      { type: "bug", title: "t".repeat(151), description: "d" },
      { type: "feature", title: "t", description: "" },
    ]) {
      const res = await request(app).post("/api/feedback").set(auth).send(body);
      assert.equal(res.status, 400, JSON.stringify(body));
    }
  });

  test("members see only their own items; webmasters see all and can manage them", async () => {
    await seedUser({ username: "feedback-other", password: MEMBER_PASSWORD, role: "member" });
    const member = { Authorization: `Bearer ${await login("member1", MEMBER_PASSWORD)}` };
    const other = { Authorization: `Bearer ${await login("feedback-other", MEMBER_PASSWORD)}` };
    const webmaster = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };

    const sent = await request(app).post("/api/feedback").set(member)
      .send({ type: "bug", title: "  Markers vanish  ", description: "After filtering by county." });
    assert.equal(sent.status, 201);
    assert.equal(sent.body.item.title, "Markers vanish");
    assert.equal(sent.body.item.status, "new");
    await request(app).post("/api/feedback").set(other).send({ type: "feature", title: "PDF export", description: "Please." });

    const mine = await request(app).get("/api/feedback").set(member);
    assert.equal(mine.status, 200);
    assert.equal(mine.body.canManage, false);
    assert.deepEqual(mine.body.items.map((f) => f.title), ["Markers vanish"]);
    assert.equal(mine.body.items[0].userAgent, undefined);

    const all = await request(app).get("/api/feedback").set(webmaster);
    assert.equal(all.body.canManage, true);
    assert.equal(all.body.items.length, 2);

    const id = sent.body.item.id;
    assert.equal((await request(app).patch(`/api/feedback/${id}`).set(member).send({ status: "done" })).status, 403);
    assert.equal((await request(app).patch(`/api/feedback/${id}`).set(webmaster).send({ status: "nope" })).status, 400);
    const patched = await request(app).patch(`/api/feedback/${id}`).set(webmaster).send({ status: "planned", response: "Thanks, on the list." });
    assert.equal(patched.status, 200);
    const mineAfter = await request(app).get("/api/feedback").set(member);
    assert.equal(mineAfter.body.items[0].status, "planned");
    assert.equal(mineAfter.body.items[0].response, "Thanks, on the list.");

    assert.equal((await request(app).delete(`/api/feedback/${id}`).set(member)).status, 403);
    assert.equal((await request(app).delete(`/api/feedback/${id}`).set(webmaster)).status, 200);
    assert.equal((await request(app).get("/api/feedback").set(member)).body.items.length, 0);
  });
});

describe("login IP history", () => {
  test("moves this login's address to the end (most recent) and keeps at most 50", async () => {
    await seedUser({ username: "ip-history", password: MEMBER_PASSWORD, role: "member" });
    // What supertest's requests arrive as
    const res0 = await request(app).post("/api/login").send({ username: "ip-history", password: MEMBER_PASSWORD });
    assert.equal(res0.status, 200);
    let users = readUserList();
    const myIP = users.find((u) => u.username === "ip-history").loginIPs.slice(-1)[0];

    // Pretend there's a long history with this address near the start
    const old = Array.from({ length: 60 }, (_, i) => `2600:387:f:d1a::${i.toString(16)}`);
    users.find((u) => u.username === "ip-history").loginIPs = [old[0], myIP, ...old.slice(1)];
    fs.writeFileSync(usersFilePath(), JSON.stringify(users, null, 2));

    await login("ip-history", MEMBER_PASSWORD);
    users = readUserList();
    const ips = users.find((u) => u.username === "ip-history").loginIPs;
    assert.equal(ips.length, 50);
    assert.equal(ips[ips.length - 1], myIP);
    assert.equal(ips.filter((ip) => ip === myIP).length, 1);
  });
});

describe("membership dues", () => {
  const dues = require("../lib/dues");
  // A date N days before today (Eastern), as YYYY-MM-DD
  const daysAgo = (n) => {
    const [y, m, d] = dues.todayISO().split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, d - n)).toISOString().slice(0, 10);
  };
  let wm, auth;
  before(async () => {
    wm = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    for (const u of ["dues-current", "dues-expired", "dues-soon", "dues-none"]) {
      await seedUser({ username: u, password: MEMBER_PASSWORD, role: "member" });
    }
    auth = async (u) => ({ Authorization: `Bearer ${await login(u, MEMBER_PASSWORD)}` });
  });

  test("settings default to $15, a 30-day reminder and blocking off; webmaster only", async () => {
    const res = await request(app).get("/api/dues/settings").set(wm);
    assert.equal(res.status, 200);
    assert.equal(res.body.duesAmount, 15);
    assert.equal(res.body.duesReminderDays, 30);
    assert.equal(res.body.duesEnforcement, false);
    assert.match(res.body.reminderUrl, /\/api\/dues\/run-reminders\?key=[0-9a-f]{32}$/);
    assert.equal((await request(app).get("/api/dues/settings").set(await auth("dues-none"))).status, 403);
    assert.equal((await request(app).post("/api/dues/settings").set(wm).send({ duesAmount: -1 })).status, 400);
    const changed = await request(app).post("/api/dues/settings").set(wm).send({ duesAmount: 20 });
    assert.equal(changed.body.duesAmount, 20);
    await request(app).post("/api/dues/settings").set(wm).send({ duesAmount: 15 });
  });

  test("recording a payment makes the membership good for a year", async () => {
    const today = dues.todayISO();
    const res = await request(app).post("/api/users/dues-current/dues/payments").set(wm).send({ paidOn: today, method: "paypal" });
    assert.equal(res.status, 201);
    assert.equal(res.body.dues.state, "paid");
    assert.equal(res.body.dues.expires, dues.addOneYear(today));
    assert.equal(res.body.dues.payments[0].amount, 15); // defaults to the current price
    const mine = await request(app).get("/api/my-membership").set(await auth("dues-current"));
    assert.equal(mine.body.state, "paid");
    assert.ok(mine.body.payLink.startsWith("https://www.paypal.com/"));
  });

  test("rejects bad payments, and payments for admins/webmasters", async () => {
    const future = dues.addOneYear(dues.todayISO());
    assert.equal((await request(app).post("/api/users/dues-current/dues/payments").set(wm).send({ paidOn: future })).status, 400);
    assert.equal((await request(app).post("/api/users/dues-current/dues/payments").set(wm).send({ paidOn: "2026-02-30" })).status, 400);
    assert.equal((await request(app).post("/api/users/dues-current/dues/payments").set(wm).send({ paidOn: daysAgo(1), method: "bitcoin" })).status, 400);
    assert.equal((await request(app).post("/api/users/webmaster1/dues/payments").set(wm).send({ paidOn: daysAgo(1) })).status, 400);
    assert.equal((await request(app).post("/api/users/dues-current/dues/payments").set(await auth("dues-none")).send({ paidOn: daysAgo(1) })).status, 403);
    const mine = await request(app).get("/api/my-membership").set(wm);
    assert.equal(mine.body.state, "exempt");
  });

  test("the dues email only goes to members whose membership has expired", async () => {
    assert.equal((await request(app).post("/api/users/dues-current/dues/notice").set(wm)).status, 409);
    assert.equal((await request(app).post("/api/users/dues-none/dues/notice").set(wm)).status, 409);
    const rec = await request(app).post("/api/users/dues-expired/dues/payments").set(wm).send({ paidOn: daysAgo(400) });
    assert.equal(rec.body.dues.state, "expired");
    const sent = await request(app).post("/api/users/dues-expired/dues/notice").set(wm);
    assert.equal(sent.status, 200);
    assert.ok(sent.body.dues.noticeSentAt);
  });

  test("automatic reminders go out once per membership year", async () => {
    await request(app).post("/api/users/dues-soon/dues/payments").set(wm).send({ paidOn: daysAgo(355) });
    const first = await app.runDuesReminders("http://localhost");
    assert.equal(first.sent, 1);
    const again = await app.runDuesReminders("http://localhost");
    assert.equal(again.sent, 0);
    const users = await request(app).get("/api/users").set(wm);
    const soon = users.body.find((u) => u.username === "dues-soon");
    assert.equal(soon.dues.state, "due-soon");
    assert.ok(soon.dues.reminderSentAt);
    assert.equal(users.body.find((u) => u.username === "webmaster1").dues.state, "exempt");
  });

  test("the scheduled-task URL needs the right key", async () => {
    assert.equal((await request(app).get("/api/dues/run-reminders?key=wrong")).status, 403);
    const { body } = await request(app).get("/api/dues/settings").set(wm);
    const key = new URL(body.reminderUrl).searchParams.get("key");
    const res = await request(app).get(`/api/dues/run-reminders?key=${key}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.sent, 0);
  });

  test("blocking (off by default) only affects expired members, and only when switched on", async () => {
    const expired = await auth("dues-expired");
    const none = await auth("dues-none");
    assert.equal((await request(app).get("/api/cave-database").set(expired)).status, 200);

    await request(app).post("/api/dues/settings").set(wm).send({ duesEnforcement: true });
    try {
      const blocked = await request(app).get("/api/cave-database").set(expired);
      assert.equal(blocked.status, 403);
      assert.equal(blocked.body.duesExpired, true);
      assert.equal((await request(app).get("/api/my-membership").set(expired)).status, 200);
      assert.equal((await request(app).get("/api/cave-database").set(none)).status, 200);
      assert.equal((await request(app).get("/api/cave-database").set(await auth("dues-current"))).status, 200);
      assert.equal((await request(app).get("/api/cave-database").set(wm)).status, 200);
    } finally {
      await request(app).post("/api/dues/settings").set(wm).send({ duesEnforcement: false });
    }
  });

  test("deleting a mistaken payment recalculates the expiry", async () => {
    const users = await request(app).get("/api/users").set(wm);
    const cur = users.body.find((u) => u.username === "dues-current");
    const id = cur.dues.payments[0].id;
    const res = await request(app).delete(`/api/users/dues-current/dues/payments/${id}`).set(wm);
    assert.equal(res.status, 200);
    assert.equal(res.body.dues.state, "none");
    const logs = await request(app).get("/api/security-logs").set(wm);
    assert.ok(logs.body.some((l) => l.action === "Dues Payment Deleted" && l.username === "dues-current"));
  });
});

describe("treasurer", () => {
  let wm;
  const auth = async (u) => ({ Authorization: `Bearer ${await login(u, MEMBER_PASSWORD)}` });
  before(async () => {
    wm = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    await seedUser({ username: "treasurer1", password: MEMBER_PASSWORD, role: "member" });
    await seedUser({ username: "new-signup", password: MEMBER_PASSWORD, role: "member", status: "pending" });
    await seedUser({ username: "an-admin", password: MEMBER_PASSWORD, role: "admin" });
  });

  test("only a webmaster can grant Treasurer access", async () => {
    const t = await auth("treasurer1");
    assert.equal((await request(app).post("/api/users/treasurer1/treasurer").set(t).send({ isTreasurer: true })).status, 403);
    assert.equal((await request(app).get("/api/dues/members").set(t)).status, 403);
    assert.equal((await request(app).post("/api/users/webmaster1/treasurer").set(wm).send({ isTreasurer: true })).status, 400);
    const res = await request(app).post("/api/users/treasurer1/treasurer").set(wm).send({ isTreasurer: true });
    assert.equal(res.status, 200);
    const loginRes = await request(app).post("/api/login").send({ username: "treasurer1", password: MEMBER_PASSWORD });
    assert.equal(loginRes.body.isTreasurer, true);
  });

  test("a Treasurer can list members, record payments and approve accounts", async () => {
    const t = await auth("treasurer1");
    const list = await request(app).get("/api/dues/members").set(t);
    assert.equal(list.status, 200);
    assert.ok(list.body.members.every((m) => m.username !== "webmaster1" && m.username !== "an-admin"));
    assert.ok(list.body.members.some((m) => m.username === "new-signup" && m.status === "pending"));

    const pay = await request(app).post("/api/users/new-signup/dues/payments").set(t).send({ paidOn: require("../lib/dues").todayISO() });
    assert.equal(pay.status, 201);
    const act = await request(app).post("/api/dues/members/new-signup/status").set(t).send({ active: true });
    assert.equal(act.status, 200);
    assert.equal(act.body.status, "active");
    assert.equal((await request(app).post("/api/login").send({ username: "new-signup", password: MEMBER_PASSWORD })).status, 200);

    const settings = await request(app).get("/api/dues/settings").set(t);
    assert.equal(settings.status, 200);
    assert.equal(settings.body.reminderUrl, null); // the scheduled-task link stays webmaster-only
  });

  test("a Treasurer can change the dues price, but not the other dues settings", async () => {
    const t = await auth("treasurer1");
    const res = await request(app).post("/api/dues/settings").set(t).send({ duesAmount: 17.5 });
    assert.equal(res.status, 200);
    assert.equal(res.body.duesAmount, 17.5);
    assert.equal((await request(app).post("/api/dues/settings").set(t).send({ duesReminderDays: 10 })).status, 403);
    assert.equal((await request(app).post("/api/dues/settings").set(t).send({ duesAmount: 20, duesEnforcement: true })).status, 403);
    assert.equal((await request(app).get("/api/dues/settings").set(wm)).body.duesAmount, 17.5);
    await request(app).post("/api/dues/settings").set(wm).send({ duesAmount: 15 });
  });

  test("a Treasurer can't do webmaster-only things", async () => {
    const t = await auth("treasurer1");
    assert.equal((await request(app).get("/api/users").set(t)).status, 403);
    assert.equal((await request(app).post("/api/dues/settings").set(t).send({ duesEnforcement: true })).status, 403);
    assert.equal((await request(app).post("/api/dues/members/an-admin/status").set(t).send({ active: false })).status, 403);
    assert.equal((await request(app).post("/api/dues/members/webmaster1/status").set(t).send({ active: false })).status, 403);
    assert.equal((await request(app).post("/api/dues/members/treasurer1/status").set(t).send({ active: false })).status, 400);
    assert.equal((await request(app).get("/api/security-logs").set(t)).status, 403);
  });

  test("removing Treasurer access takes effect straight away", async () => {
    const t = await auth("treasurer1");
    await request(app).post("/api/users/treasurer1/treasurer").set(wm).send({ isTreasurer: false });
    assert.equal((await request(app).get("/api/dues/members").set(t)).status, 403);
    const logs = await request(app).get("/api/security-logs").set(wm);
    assert.ok(logs.body.some((l) => l.action === "Account Activated" && l.username === "new-signup"));
    assert.ok(logs.body.some((l) => l.action === "Treasurer Access Removed" && l.username === "treasurer1"));
  });
});

describe("Cave Jump page", () => {
  test("is always available, even in maintenance mode", async () => {
    const res = await request(app).get("/cave-jump");
    assert.equal(res.status, 200);
    assert.match(res.text, /<title>Cave Jump/);
    const wm = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    await request(app).post("/api/site-config").set(wm).send({ maintenanceMode: true });
    try {
      const during = await request(app).get("/cave-jump");
      assert.equal(during.status, 200);
      assert.match(during.text, /<title>Cave Jump/);
      assert.equal((await request(app).get("/js/game.js")).status, 200);
    } finally {
      await request(app).post("/api/site-config").set(wm).send({ maintenanceMode: false });
    }
  });
});

describe("Cave Jump leaderboard", () => {
  const post = (h, body) => request(app).post("/api/cave-jump/scores").set(h).send(body);
  let wm;
  before(async () => {
    wm = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    for (let i = 1; i <= 12; i++) await seedUser({ username: `jumper${i}`, password: MEMBER_PASSWORD, role: "member" });
  });

  test("only logged-in players can see the board or add to it", async () => {
    assert.equal((await request(app).get("/api/cave-jump/leaderboard")).status, 401);
    const res = await request(app).get("/api/cave-jump/leaderboard").set(wm);
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.body.top));
    assert.equal((await request(app).post("/api/cave-jump/scores").send({ score: 10, seconds: 5 })).status, 401);
  });

  test("keeps each player's best score under their username, top 10 only", async () => {
    for (let i = 1; i <= 12; i++) {
      const h = { Authorization: `Bearer ${await login(`jumper${i}`, MEMBER_PASSWORD)}` };
      const r = await post(h, { score: i * 100, seconds: 60 });
      assert.equal(r.status, 200);
      assert.equal(r.body.isNewBest, true);
    }
    const h1 = { Authorization: `Bearer ${await login("jumper12", MEMBER_PASSWORD)}` };
    const lower = await post(h1, { score: 50, seconds: 60 });
    assert.equal(lower.body.isNewBest, false);
    assert.equal(lower.body.you.best, 1200);
    assert.equal(lower.body.you.rank, 1);

    const board = (await request(app).get("/api/cave-jump/leaderboard").set(h1)).body;
    assert.equal(board.top.length, 10);
    assert.deepEqual(board.top.slice(0, 3).map((e) => [e.rank, e.name, e.score]),
      [[1, "jumper12", 1200], [2, "jumper11", 1100], [3, "jumper10", 1000]]);
    assert.equal(board.top[9].name, "jumper3");
    assert.equal(board.top[0].id, undefined); // account ids only go to webmasters
  });

  test("rejects scores that don't fit the run", async () => {
    const h = { Authorization: `Bearer ${await login("jumper1", MEMBER_PASSWORD)}` };
    assert.equal((await post(h, { score: 100000, seconds: 10 })).status, 400);
    assert.equal((await post(h, { score: 1.5, seconds: 10 })).status, 400);
    assert.equal((await post(h, { score: 100, seconds: 0 })).status, 400);
    assert.equal((await post(h, { score: -1, seconds: 10 })).status, 400);
  });

  test("a webmaster can remove a score", async () => {
    const board = (await request(app).get("/api/cave-jump/leaderboard").set(wm)).body;
    assert.equal(board.canManage, true);
    const top = board.top[0];
    const h = { Authorization: `Bearer ${await login("jumper1", MEMBER_PASSWORD)}` };
    assert.equal((await request(app).delete(`/api/cave-jump/scores/${top.id}`).set(h)).status, 403);
    const res = await request(app).delete(`/api/cave-jump/scores/${top.id}`).set(wm);
    assert.equal(res.status, 200);
    assert.equal(res.body.top[0].name, "jumper11");
  });

  test("only a webmaster can reset the whole board", async () => {
    const h = { Authorization: `Bearer ${await login("jumper2", MEMBER_PASSWORD)}` };
    assert.equal((await request(app).delete("/api/cave-jump/scores").set(h)).status, 403);
    assert.equal((await request(app).delete("/api/cave-jump/scores")).status, 401);
    const res = await request(app).delete("/api/cave-jump/scores").set(wm);
    assert.equal(res.status, 200);
    assert.ok(res.body.removed > 0);
    assert.equal((await request(app).get("/api/cave-jump/leaderboard").set(wm)).body.top.length, 0);
    assert.equal((await post(h, { score: 300, seconds: 60 })).status, 200, "scores can be added again afterwards");
  });

  test("the board still works in maintenance mode", async () => {
    await request(app).post("/api/site-config").set(wm).send({ maintenanceMode: true });
    try {
      assert.equal((await request(app).get("/api/cave-jump/leaderboard").set(wm)).status, 200);
    } finally {
      await request(app).post("/api/site-config").set(wm).send({ maintenanceMode: false });
    }
  });
});

describe("legal first and last names", () => {
  test("sign-up requires a first and last name and stores them", async () => {
    const base = { username: "named-signup", email: "named-signup@example.com", password: "SomeStrongPass123!", states: ["FL"] };
    assert.equal((await request(app).post("/api/create-account").send(base)).status, 400);
    assert.equal((await request(app).post("/api/create-account").send({ nssNumber: testNss(), ...base, firstName: "Ann", lastName: "<b>x</b>" })).status, 400);
    const ok = await signUpConfirmed({ ...base, firstName: "  Mary-Jane ", lastName: "O'Neil" });
    assert.equal(ok.status, 200);
    const users = readUserList();
    const u = users.find((x) => x.username === "named-signup");
    assert.equal(u.firstName, "Mary-Jane");
    assert.equal(u.lastName, "O'Neil");
    assert.equal(u.fullName, "Mary-Jane O'Neil");
  });

  test("accepts names with accents and spaces", async () => {
    const res = await request(app).post("/api/create-account").send({ nssNumber: testNss(),
      username: "named-accent", email: "named-accent@example.com", password: "SomeStrongPass123!", states: ["FL"],
      firstName: "José", lastName: "St. John",
    });
    assert.equal(res.status, 200);
  });

  test("webmasters see names and can set them on existing accounts", async () => {
    const wm = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    const list = await request(app).get("/api/users").set(wm);
    assert.equal(list.body.find((u) => u.username === "named-signup").lastName, "O'Neil");
    const res = await request(app).post("/api/users/member1/name").set(wm).send({ firstName: "Pat", lastName: "Caver" });
    assert.equal(res.status, 200);
    assert.equal(res.body.fullName, "Pat Caver");
    assert.equal((await request(app).post("/api/users/member1/name").set(wm).send({ firstName: "", lastName: "Caver" })).status, 400);
    const member = { Authorization: `Bearer ${await login("member1", MEMBER_PASSWORD)}` };
    assert.equal((await request(app).post("/api/users/member1/name").set(member).send({ firstName: "Me", lastName: "Me" })).status, 403);
  });
});

describe("email checks at sign-up", () => {
  const base = { firstName: "Em", lastName: "Check", password: "SomeStrongPass123!", states: ["FL"] };
  test("sign-up rejects disposable inboxes and typo domains", async () => {
    const d = await request(app).post("/api/create-account").send({ nssNumber: testNss(), ...base, username: "disp1", email: "disp1@mailinator.com" });
    assert.equal(d.status, 400);
    const t = await request(app).post("/api/create-account").send({ nssNumber: testNss(), ...base, username: "typo1", email: "typo1@gmial.com" });
    assert.equal(t.status, 400);
    assert.equal(t.body.suggestion, "typo1@gmail.com");
  });

  test("the instant check route reports problems without revealing accounts", async () => {
    const bad = await request(app).post("/api/check-email").send({ email: "x@yopmail.com" });
    assert.equal(bad.status, 200);
    assert.equal(bad.body.ok, false);
    const good = await request(app).post("/api/check-email").send({ email: "member1@example.com" });
    assert.deepEqual(good.body, { ok: true }); // an existing member's email looks the same as any other
  });

  test("webmaster-created accounts are checked too", async () => {
    const wm = `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}`;
    const res = await request(app).post("/api/create-user").set("Authorization", wm)
      .send({ firstName: "A", lastName: "B", username: "wmdisp", email: "wmdisp@guerrillamail.com", password: "SomeStrongPass123!" });
    assert.equal(res.status, 400);
  });
});

// A member's proposal is written into the cave database when a reviewer
// approves it, and the reviewer's card can only show known cave fields - so
// the server must keep only those fields, with the right types.
describe("member proposals are reduced to known cave fields", () => {
  async function submit(token, body) {
    return request(app).post("/api/pending-submissions").set("Authorization", `Bearer ${token}`).send(body);
  }

  test("rejects markup in a coordinate instead of storing it for the review card", async () => {
    const token = await login("member1", MEMBER_PASSWORD);
    const res = await submit(token, {
      type: "new_cave",
      caveId: "FXSSLAT",
      county: "AL",
      proposedData: { name: "Lat Payload Cave", lat: '<img src=x onerror="alert(1)">', lng: -82.1 },
    });
    assert.equal(res.status, 400);
  });

  test("rejects markup in a measurement field", async () => {
    const token = await login("member1", MEMBER_PASSWORD);
    const res = await submit(token, {
      type: "new_cave",
      caveId: "FXSSPITCH",
      county: "AL",
      proposedData: { name: "Pitch Payload Cave", lat: 29.1, lng: -82.1, pitch: "<img src=x onerror=alert(1)>" },
    });
    assert.equal(res.status, 400);
  });

  test("rejects a caveId that isn't a plain record id", async () => {
    const token = await login("member1", MEMBER_PASSWORD);
    const res = await submit(token, {
      type: "new_cave",
      caveId: "<b>x</b>",
      county: "AL",
      proposedData: { name: "Bad Id Cave", lat: 29.1, lng: -82.1 },
    });
    assert.equal(res.status, 400);
  });

  test("drops unknown fields and keeps alternate names of one measurement in step", async () => {
    const token = await login("member1", MEMBER_PASSWORD);
    const res = await submit(token, {
      type: "new_cave",
      caveId: "FDROPTEMP",
      county: "AL",
      proposedData: {
        name: "Dropped Fields Cave",
        lat: 29.1,
        lng: -82.1,
        length: "100",
        caveLength: "999999",
        id: "FAKE001",
        updatedBy: "someone-else",
        surprise: "<script>alert(1)</script>",
      },
    });
    assert.equal(res.status, 200);
    const stored = res.body.submission.proposedData;
    assert.equal(stored.surprise, undefined);
    assert.equal(stored.id, undefined);
    assert.equal(stored.updatedBy, undefined);
    assert.equal(stored.length, "100");
    assert.equal(stored.caveLength, "100");
    assert.equal(stored.latitude, 29.1);
  });

  test("approving an edit applies only known fields, and records who made the change", async () => {
    const memberToken = await login("member1", MEMBER_PASSWORD);
    const webmasterToken = await login("webmaster1", WEBMASTER_PASSWORD);
    const createRes = await request(app)
      .post("/api/save-cave-database")
      .set("Authorization", `Bearer ${webmasterToken}`)
      .send({ action: "createNew", cave: { name: "Known Fields Cave", county: "AL", lat: 29.4, lng: -82.4, notes: "before" } });
    assert.equal(createRes.status, 200);
    const caveId = createRes.body.caveId;

    const submitRes = await submit(memberToken, {
      type: "edit_cave",
      caveId,
      proposedData: { notes: "after", hidden: "x", updatedBy: "webmaster1" },
    });
    assert.equal(submitRes.status, 200);
    const approveRes = await request(app)
      .patch(`/api/pending-submissions/${submitRes.body.submission.submissionId}`)
      .set("Authorization", `Bearer ${webmasterToken}`)
      .send({ status: "approved" });
    assert.equal(approveRes.status, 200);

    const dbRes = await request(app).get("/api/cave-database").set("Authorization", `Bearer ${webmasterToken}`);
    const cave = dbRes.body.find((c) => c.id === caveId);
    assert.equal(cave.notes, "after");
    assert.equal(cave.hidden, undefined);
    assert.equal(cave.updatedBy, "member1");
    assert.equal(cave.lat, 29.4); // untouched fields stay as they were
  });

  test("refuses to apply a queued proposal that holds a value of the wrong type", async () => {
    const webmasterToken = await login("webmaster1", WEBMASTER_PASSWORD);
    // As if it had been stored before proposals were checked on the way in
    const file = process.env.SUBMISSIONS_FILE;
    const submissions = JSON.parse(fs.readFileSync(file, "utf8"));
    submissions.push({
      submissionId: "legacy-bad-proposal",
      type: "new_cave",
      caveId: "FLEGACY",
      state: "FL",
      county: "AL",
      proposedData: { name: "Legacy", lat: "<img src=x onerror=alert(1)>", lng: 1 },
      submittedBy: "member1",
      submittedAt: new Date().toISOString(),
      status: "pending",
    });
    fs.writeFileSync(file, JSON.stringify(submissions, null, 2));

    const res = await request(app)
      .patch("/api/pending-submissions/legacy-bad-proposal")
      .set("Authorization", `Bearer ${webmasterToken}`)
      .send({ status: "approved" });
    assert.equal(res.status, 400);
    const rejectRes = await request(app)
      .patch("/api/pending-submissions/legacy-bad-proposal")
      .set("Authorization", `Bearer ${webmasterToken}`)
      .send({ status: "rejected" });
    assert.equal(rejectRes.status, 200);
  });
});

// The cave name saved with a narrative is shown in the activity log, and
// its images list decides which photo files its author may delete.
describe("narrative name and photo ownership", () => {
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("fake-png-body")]);

  before(async () => {
    await seedUser({ username: "photoowner", password: "PhotoOwnerPass123!", role: "member" });
    await seedUser({ username: "photothief", password: "PhotoThiefPass123!", role: "member" });
  });

  async function uploadPhoto(token) {
    const res = await request(app)
      .post("/upload-narrative-image")
      .set("Authorization", `Bearer ${token}`)
      .attach("image", PNG, { filename: "photo.png", contentType: "image/png" });
    assert.equal(res.status, 200);
    return res.body.imageUrl;
  }

  function photoExists(imageUrl) {
    return fs.existsSync(path.join(process.env.CAVE_PICTURES_DIR, path.basename(imageUrl)));
  }

  test("stores the cave name as plain text", async () => {
    const token = await login("photoowner", "PhotoOwnerPass123!");
    const res = await request(app)
      .post("/save-narrative")
      .set("Authorization", `Bearer ${token}`)
      .send({ id: "FNAME01", name: 'Fine Cave<img src=x onerror="alert(1)">', html: "<p>hi</p>", images: [] });
    assert.equal(res.status, 200);
    const logRes = await request(app).get("/get-all-narratives-log").set("Authorization", `Bearer ${token}`);
    const entry = logRes.body.find((n) => n.caveId === "FNAME01");
    assert.ok(entry);
    assert.ok(!/[<>]/.test(entry.caveName), `name still holds markup: ${entry.caveName}`);
  });

  test("rejects a cave name that isn't text", async () => {
    const token = await login("photoowner", "PhotoOwnerPass123!");
    const res = await request(app)
      .post("/save-narrative")
      .set("Authorization", `Bearer ${token}`)
      .send({ id: "FNAME02", name: { a: 1 }, html: "<p>hi</p>", images: [] });
    assert.equal(res.status, 400);
  });

  test("a member cannot attach, and then delete, another member's photo", async () => {
    const ownerToken = await login("photoowner", "PhotoOwnerPass123!");
    const thiefToken = await login("photothief", "PhotoThiefPass123!");
    const imageUrl = await uploadPhoto(ownerToken);
    await request(app)
      .post("/save-narrative")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ id: "FPHOTO01", name: "Owner Cave", html: `<p><img src="${imageUrl}"></p>`, images: [{ url: imageUrl }] });

    const saveRes = await request(app)
      .post("/save-narrative")
      .set("Authorization", `Bearer ${thiefToken}`)
      .send({ id: "FPHOTO02", name: "Thief Cave", html: "<p>x</p>", images: [{ url: imageUrl }] });
    assert.equal(saveRes.status, 200);
    const getRes = await request(app).get("/get-narrative?id=FPHOTO02").set("Authorization", `Bearer ${thiefToken}`);
    assert.deepEqual(getRes.body[0].images, []);

    const deleteRes = await request(app)
      .delete("/delete-narrative-image")
      .set("Authorization", `Bearer ${thiefToken}`)
      .send({ caveId: "FPHOTO02", narrativeTimestamp: getRes.body[0].timestamp, narrativeUser: "photothief", imageIndex: 0, imageUrl });
    assert.equal(deleteRes.status, 404);
    assert.ok(photoExists(imageUrl), "the owner's photo must still be on disk");
  });

  test("the uploader can attach their own photo and delete it", async () => {
    const ownerToken = await login("photoowner", "PhotoOwnerPass123!");
    const imageUrl = await uploadPhoto(ownerToken);
    await request(app)
      .post("/save-narrative")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({
        id: "FPHOTO03",
        name: "Own Photo Cave",
        html: `<p><img src="${imageUrl}"></p>`,
        images: [{ url: `http://localhost:3000${imageUrl}?token=abc`, alt: "entrance" }],
      });
    const getRes = await request(app).get("/get-narrative?id=FPHOTO03").set("Authorization", `Bearer ${ownerToken}`);
    assert.deepEqual(getRes.body[0].images, [{ url: imageUrl, alt: "entrance", caption: "" }]);

    const deleteRes = await request(app)
      .delete("/delete-narrative-image")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ caveId: "FPHOTO03", narrativeTimestamp: getRes.body[0].timestamp, narrativeUser: "photoowner", imageIndex: 0, imageUrl });
    assert.equal(deleteRes.status, 200);
    assert.ok(!photoExists(imageUrl));
  });

  test("a photo still used by another narrative is not removed from disk", async () => {
    const ownerToken = await login("photoowner", "PhotoOwnerPass123!");
    const imageUrl = await uploadPhoto(ownerToken);
    for (const id of ["FPHOTO04", "FPHOTO05"]) {
      await request(app)
        .post("/save-narrative")
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({ id, name: "Shared Photo Cave", html: `<p><img src="${imageUrl}"></p>`, images: [{ url: imageUrl }] });
    }
    const getRes = await request(app).get("/get-narrative?id=FPHOTO04").set("Authorization", `Bearer ${ownerToken}`);
    const deleteRes = await request(app)
      .delete("/delete-narrative-image")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ caveId: "FPHOTO04", narrativeTimestamp: getRes.body[0].timestamp, narrativeUser: "photoowner", imageIndex: 0, imageUrl });
    assert.equal(deleteRes.status, 200);
    assert.ok(photoExists(imageUrl), "still used by FPHOTO05");
  });
});

describe("a new password ends older sessions", () => {
  before(async () => {
    await seedUser({ username: "sessionchange", password: "SessionChangePass1!", role: "member" });
    await seedUser({ username: "sessionreset", password: "SessionResetPass1!", role: "member" });
  });

  test("changing the password rejects the old token and returns a working new one", async () => {
    const other = await login("sessionchange", "SessionChangePass1!"); // e.g. a thief's session
    const mine = await login("sessionchange", "SessionChangePass1!");
    const res = await request(app)
      .post("/api/change-password")
      .set("Authorization", `Bearer ${mine}`)
      .send({ currentPassword: "SessionChangePass1!", newPassword: "SessionChangePass2!" });
    assert.equal(res.status, 200);
    assert.ok(res.body.token);

    for (const stale of [other, mine]) {
      const staleRes = await request(app).get("/api/my-membership").set("Authorization", `Bearer ${stale}`);
      assert.equal(staleRes.status, 401);
    }
    const freshRes = await request(app).get("/api/my-membership").set("Authorization", `Bearer ${res.body.token}`);
    assert.equal(freshRes.status, 200);
  });

  test("resetting the password by emailed link rejects tokens issued before it", async () => {
    const old = await login("sessionreset", "SessionResetPass1!");
    const users = readUserList();
    const user = users.find((u) => u.username === "sessionreset");
    const rawToken = "a".repeat(64);
    user.resetTokenHash = require("crypto").createHash("sha256").update(rawToken).digest("hex");
    user.resetTokenExpires = new Date(Date.now() + 60000).toISOString();
    fs.writeFileSync(usersFilePath(), JSON.stringify(users, null, 2));

    const res = await request(app).post("/api/reset-password").send({ token: rawToken, newPassword: "SessionResetPass2!" });
    assert.equal(res.status, 200);
    const staleRes = await request(app).get("/api/my-membership").set("Authorization", `Bearer ${old}`);
    assert.equal(staleRes.status, 401);
    await login("sessionreset", "SessionResetPass2!");
  });
});

describe("login bookkeeping and the users file", () => {
  before(async () => {
    await seedUser({ username: "backupchurn", password: "BackupChurnPass1!", role: "member" });
    await seedUser({ username: "awaitingapproval", password: "AwaitingApproval1!", role: "member", status: "pending" });
  });

  function userBackupCount() {
    const dir = path.join(process.env.DATA_DIR, "backups");
    return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.startsWith("users.")).length : 0;
  }

  test("logins, failed or not, don't use up backups of the user list", async () => {
    const before = userBackupCount();
    for (let i = 0; i < 3; i++) {
      await request(app).post("/api/login").send({ username: "backupchurn", password: "wrong-password" });
    }
    await login("backupchurn", "BackupChurnPass1!");
    assert.equal(userBackupCount(), before);
  });

  test("an account awaiting approval isn't revealed to someone who doesn't know its password", async () => {
    const wrong = await request(app).post("/api/login").send({ username: "awaitingapproval", password: "not-the-password" });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.body.error, "Invalid username or password");
    const right = await request(app).post("/api/login").send({ username: "awaitingapproval", password: "AwaitingApproval1!" });
    assert.equal(right.status, 403);
  });

  test("an unreadable users file is never overwritten", async () => {
    const file = usersFilePath();
    const good = fs.readFileSync(file, "utf8");
    try {
      fs.writeFileSync(file, good.slice(0, Math.floor(good.length / 2))); // cut off mid-write
      const res = await request(app).post("/api/create-account").send({ nssNumber: testNss(),
        firstName: "New", lastName: "Person", username: "wouldwipe", email: "wouldwipe@example.com", password: "WouldWipePass123!",
      });
      assert.notEqual(res.status, 200);
      assert.equal(fs.readFileSync(file, "utf8"), good.slice(0, Math.floor(good.length / 2)));
    } finally {
      fs.writeFileSync(file, good);
    }
    await login("backupchurn", "BackupChurnPass1!"); // readable again, and writes resume
  });

  test("the proxy-header diagnostic is webmaster-only", async () => {
    assert.equal((await request(app).get("/api/debug-headers")).status, 401);
    const member = await login("member1", MEMBER_PASSWORD);
    assert.equal((await request(app).get("/api/debug-headers").set("Authorization", `Bearer ${member}`)).status, 403);
    const wm = await login("webmaster1", WEBMASTER_PASSWORD);
    assert.equal((await request(app).get("/api/debug-headers").set("Authorization", `Bearer ${wm}`)).status, 200);
  });
});

describe("a given-up username can't be picked up by someone else", () => {
  before(async () => {
    await seedUser({ username: "oldauthor", password: "OldAuthorPass123!", role: "member" });
    await seedUser({ username: "namegrabber", password: "NameGrabberPass1!", role: "member" });
    await seedUser({ username: "leavingmember", password: "LeavingMember123!", role: "member" });
  });

  test("a rename keeps the member's narratives, and reserves the old name", async () => {
    const authorToken = await login("oldauthor", "OldAuthorPass123!");
    await request(app)
      .post("/save-narrative")
      .set("Authorization", `Bearer ${authorToken}`)
      .send({ id: "FRENAME1", name: "Rename Cave", html: "<p>mine</p>", images: [] });

    const renameRes = await request(app)
      .post("/api/change-username")
      .set("Authorization", `Bearer ${authorToken}`)
      .send({ newUsername: "newauthor", currentPassword: "OldAuthorPass123!" });
    assert.equal(renameRes.status, 200);

    const getRes = await request(app).get("/get-narrative?id=FRENAME1").set("Authorization", `Bearer ${renameRes.body.token}`);
    assert.equal(getRes.body[0].user, "newauthor");

    const grabberToken = await login("namegrabber", "NameGrabberPass1!");
    for (const name of ["oldauthor", "OldAuthor"]) {
      const grabRes = await request(app)
        .post("/api/change-username")
        .set("Authorization", `Bearer ${grabberToken}`)
        .send({ newUsername: name, currentPassword: "NameGrabberPass1!" });
      assert.equal(grabRes.status, 400, `"${name}" must stay reserved`);
    }
    const signupRes = await request(app).post("/api/create-account").send({ nssNumber: testNss(),
      firstName: "Old", lastName: "Author", username: "oldauthor", email: "oldauthor2@example.com", password: "SomeStrongPass123!",
    });
    assert.equal(signupRes.status, 400);

    // The account that gave the name up may take it back
    const backRes = await request(app)
      .post("/api/change-username")
      .set("Authorization", `Bearer ${renameRes.body.token}`)
      .send({ newUsername: "oldauthor", currentPassword: "OldAuthorPass123!" });
    assert.equal(backRes.status, 200);
  });

  test("a name differing only by upper/lower case counts as taken", async () => {
    const grabberToken = await login("namegrabber", "NameGrabberPass1!");
    const res = await request(app)
      .post("/api/change-username")
      .set("Authorization", `Bearer ${grabberToken}`)
      .send({ newUsername: "Webmaster1", currentPassword: "NameGrabberPass1!" });
    assert.equal(res.status, 400);
    const signupRes = await request(app).post("/api/create-account").send({ nssNumber: testNss(),
      firstName: "Fake", lastName: "Admin", username: "WEBMASTER1", email: "fakeadmin@example.com", password: "SomeStrongPass123!",
    });
    assert.equal(signupRes.status, 400);
  });

  test("a deleted account's name stays reserved", async () => {
    const wm = await login("webmaster1", WEBMASTER_PASSWORD);
    const delRes = await request(app).delete("/api/delete-user").set("Authorization", `Bearer ${wm}`).send({ username: "leavingmember" });
    assert.equal(delRes.status, 200);
    const grabberToken = await login("namegrabber", "NameGrabberPass1!");
    const res = await request(app)
      .post("/api/change-username")
      .set("Authorization", `Bearer ${grabberToken}`)
      .send({ newUsername: "leavingmember", currentPassword: "NameGrabberPass1!" });
    assert.equal(res.status, 400);
  });
});

// Photo and map URLs carry a token (the browser can't send a header for an
// <img>), and URLs end up in logs - so that token must open photos and map
// files only.
describe("tokens in URLs are view-only", () => {
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("fake-png-body")]);
  let session, assetToken, imageUrl;

  before(async () => {
    await seedUser({ username: "assetviewer", password: "AssetViewerPass1!", role: "webmaster" });
    const res = await request(app).post("/api/login").send({ username: "assetviewer", password: "AssetViewerPass1!" });
    session = res.body.token;
    assetToken = res.body.assetToken;
    const up = await request(app)
      .post("/upload-narrative-image")
      .set("Authorization", `Bearer ${session}`)
      .attach("image", PNG, { filename: "p.png", contentType: "image/png" });
    imageUrl = up.body.imageUrl;
  });

  test("login returns a separate view-only token", () => {
    assert.ok(assetToken);
    assert.notEqual(assetToken, session);
  });

  test("the view-only token opens a photo from the URL", async () => {
    const res = await request(app).get(`${imageUrl}?token=${assetToken}`);
    assert.equal(res.status, 200);
  });

  test("the view-only token is refused everywhere else, in the URL or a header", async () => {
    for (const route of ["/api/cave-database", "/api/users", "/api/download-log", "/api/my-membership"]) {
      assert.equal((await request(app).get(`${route}?token=${assetToken}`)).status, 401, route);
      assert.equal((await request(app).get(route).set("Authorization", `Bearer ${assetToken}`)).status, 401, route);
    }
    const post = await request(app)
      .post("/save-narrative")
      .set("Authorization", `Bearer ${assetToken}`)
      .send({ id: "FASSET1", name: "x", html: "<p>x</p>" });
    assert.equal(post.status, 401);
  });

  test("a session token in the URL is refused for anything but photos and map files", async () => {
    assert.equal((await request(app).get(`/api/download-log?token=${session}`)).status, 401);
    assert.equal((await request(app).get(`/api/cave-database?token=${session}`)).status, 401);
    assert.equal((await request(app).get(`${imageUrl}?token=${session}`)).status, 200); // sessions begun before the change
    assert.equal((await request(app).get("/api/download-log").set("Authorization", `Bearer ${session}`)).status, 200);
  });

  test("a password change ends the view-only token too", async () => {
    const res = await request(app)
      .post("/api/change-password")
      .set("Authorization", `Bearer ${session}`)
      .send({ currentPassword: "AssetViewerPass1!", newPassword: "AssetViewerPass2!" });
    assert.equal(res.status, 200);
    assert.equal((await request(app).get(`${imageUrl}?token=${assetToken}`)).status, 401);
    assert.equal((await request(app).get(`${imageUrl}?token=${res.body.assetToken}`)).status, 200);
  });
});

describe("narrative styling is limited to what the editor produces", () => {
  test("keeps colours and alignment, drops positioning and link tricks", async () => {
    const token = await login("member1", MEMBER_PASSWORD);
    const html =
      '<p style="color: rgb(230, 0, 0); text-align: center;">red</p>' +
      '<div style="position: fixed; top: 0; left: 0; width: 100%; height: 100%; z-index: 9999; background: url(https://evil.example/x)">overlay</div>' +
      '<a href="data:text/html,<script>alert(1)</script>">link</a>' +
      '<img src="/cave-pictures/a.png" style="width: 200px; float: left; position: absolute;">';
    await request(app).post("/save-narrative").set("Authorization", `Bearer ${token}`).send({ id: "FSTYLE1", name: "Style Cave", html });
    const res = await request(app).get("/get-narrative?id=FSTYLE1").set("Authorization", `Bearer ${token}`);
    const saved = res.body[0].html;
    assert.match(saved, /color:\s*rgb\(230, 0, 0\)/);
    assert.match(saved, /text-align:\s*center/);
    assert.match(saved, /width:\s*200px/);
    assert.match(saved, /float:\s*left/);
    assert.ok(!/position|z-index|url\(/i.test(saved), saved);
    assert.ok(!/data:text/i.test(saved), saved);
  });

  test("a narrative stored under the older rules is cleaned when it's read", async () => {
    const token = await login("member1", MEMBER_PASSWORD);
    fs.writeFileSync(
      path.join(process.env.NARRATIVE_DIR, "FSTYLE2.json"),
      JSON.stringify([{ id: "FSTYLE2", name: "Old", user: "member1", timestamp: new Date().toISOString(), images: [],
        html: '<div style="position:fixed;inset:0;z-index:9999">old overlay</div>' }])
    );
    const res = await request(app).get("/get-narrative?id=FSTYLE2").set("Authorization", `Bearer ${token}`);
    assert.ok(!/position|z-index/i.test(res.body[0].html), res.body[0].html);
    assert.match(res.body[0].html, /old overlay/);
  });
});

describe("two-factor code re-sends are capped per login", () => {
  test("a fourth re-send is refused until the member logs in again", async () => {
    await seedUser({ username: "resendcap", password: "ResendCapPass123!", role: "member" });
    const users = readUserList();
    users.find((u) => u.username === "resendcap").twoFactorEnabled = true;
    fs.writeFileSync(usersFilePath(), JSON.stringify(users, null, 2));

    const first = await request(app).post("/api/login").send({ username: "resendcap", password: "ResendCapPass123!" });
    assert.ok(first.body.twoFactorToken);
    for (let i = 0; i < 3; i++) {
      const ok = await request(app).post("/api/resend-2fa").send({ twoFactorToken: first.body.twoFactorToken });
      assert.equal(ok.status, 200);
    }
    const capped = await request(app).post("/api/resend-2fa").send({ twoFactorToken: first.body.twoFactorToken });
    assert.equal(capped.status, 429);

    const again = await request(app).post("/api/login").send({ username: "resendcap", password: "ResendCapPass123!" });
    const fresh = await request(app).post("/api/resend-2fa").send({ twoFactorToken: again.body.twoFactorToken });
    assert.equal(fresh.status, 200);
  });
});

describe("email confirmation at sign-up", () => {
  const LINK_PATTERN = /\[DEV\] Email confirmation link for [^:]+: \S+verifyEmail=([a-f0-9]+)/;

  async function capture(pattern, action) {
    const originalLog = console.log;
    let captured = null;
    console.log = (...args) => {
      const match = args.join(" ").match(pattern);
      if (match) captured = match[1];
      originalLog(...args);
    };
    try {
      return { result: await action(), captured };
    } finally {
      console.log = originalLog;
    }
  }

  function signUp(username, email = `${username}@example.com`) {
    return capture(LINK_PATTERN, () =>
      request(app).post("/api/create-account").send({ nssNumber: testNss(),
        firstName: "Confirm", lastName: "Tester", username, email, password: "ConfirmTester123!",
      })
    );
  }

  function stored(username) {
    return readUserList().find((u) => u.username === username);
  }
  const pendingFile = () => path.join(process.env.DATA_DIR, "pending-signups.json");
  function expirePending(username) {
    const list = JSON.parse(fs.readFileSync(pendingFile(), "utf8"));
    list.filter((p) => p.username === username).forEach((p) => { p.emailVerifyExpires = new Date(Date.now() - 1000).toISOString(); });
    fs.writeFileSync(pendingFile(), JSON.stringify(list, null, 2));
  }

  test("no account exists until the emailed link is opened", async () => {
    const { result, captured: token } = await signUp("confirmme");
    assert.equal(result.status, 200);
    assert.match(result.body.message, /NOT been created yet/);
    assert.ok(token, "a confirmation link should have been produced");
    assert.equal(stored("confirmme"), undefined, "nothing is created before confirming");
    const waiting = JSON.parse(fs.readFileSync(pendingFile(), "utf8")).find((p) => p.username === "confirmme");
    assert.ok(waiting.passwordHash.startsWith("$2"));
    const minutesLeft = (new Date(waiting.emailVerifyExpires) - Date.now()) / 60000;
    assert.ok(minutesLeft > 9 && minutesLeft <= 10, `the link should last 10 minutes, got ${minutesLeft}`);
    assert.notEqual(waiting.emailVerifyTokenHash, token, "only a hash of the code is stored");

    const wm = await login("webmaster1", WEBMASTER_PASSWORD);
    const before = await request(app).get("/api/users").set("Authorization", `Bearer ${wm}`);
    assert.ok(!before.body.some((u) => u.username === "confirmme"), "reviewers don't see unconfirmed sign-ups");

    const res = await request(app).post("/api/verify-email").send({ token });
    assert.equal(res.status, 200);
    const after = stored("confirmme");
    assert.equal(after.isEmailVerified, true);
    assert.equal(after.status, "pending", "confirming the address doesn't approve the account");
    assert.ok(after.passwordHash.startsWith("$2"));
    assert.ok(!JSON.parse(fs.readFileSync(pendingFile(), "utf8")).some((p) => p.username === "confirmme"));

    const again = await request(app).post("/api/verify-email").send({ token });
    assert.equal(again.status, 400, "a link works once");
  });

  test("a wrong or expired link is refused, and nothing is created", async () => {
    assert.equal((await request(app).post("/api/verify-email").send({ token: "f".repeat(64) })).status, 400);
    assert.equal((await request(app).post("/api/verify-email").send({})).status, 400);

    const { captured: token } = await signUp("confirmlate");
    expirePending("confirmlate");
    assert.equal((await request(app).post("/api/verify-email").send({ token })).status, 400);
    assert.equal(stored("confirmlate"), undefined);
  });

  test("logging in before confirming says so, and a new link can be requested with the password", async () => {
    await signUp("confirmresend");
    const loginRes = await request(app).post("/api/login").send({ username: "confirmresend", password: "ConfirmTester123!" });
    assert.equal(loginRes.status, 403);
    assert.equal(loginRes.body.emailUnconfirmed, true);
    const wrongLogin = await request(app).post("/api/login").send({ username: "confirmresend", password: "not-it" });
    assert.equal(wrongLogin.status, 401, "a wrong password reveals nothing about the sign-up");

    const wrong = await request(app).post("/api/resend-verification").send({ username: "confirmresend", password: "not-it" });
    assert.equal(wrong.status, 401);
    const unknown = await request(app).post("/api/resend-verification").send({ username: "no-such-person", password: "not-it" });
    assert.equal(unknown.status, 401);

    const { result, captured: token } = await capture(LINK_PATTERN, () =>
      request(app).post("/api/resend-verification").send({ username: "confirmresend", password: "ConfirmTester123!" })
    );
    assert.equal(result.status, 200);
    assert.equal((await request(app).post("/api/verify-email").send({ token })).status, 200);

    const pendingRes = await request(app).post("/api/login").send({ username: "confirmresend", password: "ConfirmTester123!" });
    assert.equal(pendingRes.status, 403);
    assert.equal(pendingRes.body.emailUnconfirmed, undefined);
    assert.match(pendingRes.body.error, /approval/);
  });

  test("signing up again with the same address replaces the earlier attempt", async () => {
    const first = await signUp("confirmtwice", "twice@example.com");
    const second = await signUp("confirmtwice2", "twice@example.com");
    assert.equal(second.result.status, 200);
    assert.equal((await request(app).post("/api/verify-email").send({ token: first.captured })).status, 400);
    assert.equal((await request(app).post("/api/verify-email").send({ token: second.captured })).status, 200);
    assert.ok(stored("confirmtwice2"));
    assert.equal(stored("confirmtwice"), undefined);
  });

  test("whoever confirms first gets a username both asked for", async () => {
    const a = await signUp("confirmrace", "race-a@example.com");
    const b = await signUp("confirmrace", "race-b@example.com");
    assert.equal((await request(app).post("/api/verify-email").send({ token: b.captured })).status, 200);
    const late = await request(app).post("/api/verify-email").send({ token: a.captured });
    assert.equal(late.status, 409);
    assert.match(late.body.error, /different username/);
    assert.equal(stored("confirmrace").email, "race-b@example.com");
  });

  test("sign-up notifies reviewers only once the address is confirmed", async () => {
    const originalLog = console.log;
    const lines = [];
    console.log = (...args) => { lines.push(args.join(" ")); originalLog(...args); };
    let token;
    try {
      ({ captured: token } = await signUp("confirmnotify"));
      assert.ok(!lines.some((l) => /New Account Awaiting Approval/.test(l)), "nobody is asked to approve an unconfirmed sign-up");
      await request(app).post("/api/verify-email").send({ token });
      assert.ok(lines.some((l) => /New Account Awaiting Approval/.test(l)));
    } finally {
      console.log = originalLog;
    }
  });

  test("accounts from before email confirmation existed are left alone", async () => {
    // seedUser() accounts carry no confirmation token, like every existing account
    const wm = await login("webmaster1", WEBMASTER_PASSWORD);
    const usersRes = await request(app).get("/api/users").set("Authorization", `Bearer ${wm}`);
    for (const name of ["webmaster1", "member1"]) {
      assert.equal(usersRes.body.find((u) => u.username === name).emailUnconfirmed, false);
    }
    await login("member1", MEMBER_PASSWORD);
  });
});

describe("automatic restriction of suspicious accounts", () => {
  let wm;
  const setEnabled = (on) => request(app).post("/api/site-config").set(wm).send({ autoRestrictEnabled: on, autoRestrictMinutes: 60 });
  before(async () => {
    wm = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    await seedUser({ username: "snoop", password: "SnoopPass123!", role: "member" });
    await seedUser({ username: "prober", password: "ProberPass123!", role: "member" });
    await seedUser({ username: "calmmember", password: "CalmMemberPass1!", role: "member" });
    await seedUser({ username: "boldadmin", password: "BoldAdminPass123!", role: "admin" });
    await setEnabled(true);
  });
  after(async () => { await setEnabled(false); });

  test("repeatedly using webmaster-only features signs the account out and blocks login", async () => {
    const h = { Authorization: `Bearer ${await login("snoop", "SnoopPass123!")}` };
    for (let i = 0; i < 6; i++) assert.equal((await request(app).get("/api/users").set(h)).status, 403);
    assert.equal((await request(app).get("/api/cave-database").set(h)).status, 200, "not restricted yet");
    assert.equal((await request(app).get("/api/security-logs").set(h)).status, 403); // 7th: over the line
    const after = await request(app).get("/api/cave-database").set(h);
    assert.equal(after.status, 403);
    assert.equal(after.body.restricted, true);
    const relog = await request(app).post("/api/login").send({ username: "snoop", password: "SnoopPass123!" });
    assert.equal(relog.status, 403);
    assert.equal(relog.body.restricted, true);
    assert.match(relog.body.error, /temporarily restricted/);

    const list = await request(app).get("/api/users").set(wm);
    const row = list.body.find((u) => u.username === "snoop");
    assert.ok(row.restrictedUntil);
    assert.match(row.restrictedReason, /role can't use/);
    const logs = await request(app).get("/api/security-logs").set(wm);
    assert.ok(logs.body.some((l) => l.username === "snoop" && l.action === "Account Restricted"));
  });

  test("a webmaster can lift it early", async () => {
    const h = { Authorization: `Bearer ${await login("prober", "ProberPass123!")}` };
    assert.equal((await request(app).post("/api/users/prober/lift-restriction").set(h)).status, 403);
    for (let i = 0; i < 4; i++) await request(app).get("/api/cave-database?path=../../etc/passwd").set(h);
    assert.equal((await request(app).post("/api/login").send({ username: "prober", password: "ProberPass123!" })).status, 403);
    const lift = await request(app).post("/api/users/prober/lift-restriction").set(wm);
    assert.equal(lift.status, 200);
    await login("prober", "ProberPass123!");
    assert.equal((await request(app).post("/api/users/prober/lift-restriction").set(wm)).status, 400, "nothing left to lift");
  });

  test("probing for pages that don't exist counts too", async () => {
    const h = { Authorization: `Bearer ${await login("calmmember", "CalmMemberPass1!")}` };
    for (let i = 0; i < 19; i++) await request(app).get(`/api/admin-${i}`).set(h);
    assert.equal((await request(app).get("/api/cave-database").set(h)).status, 200, "19 points: still fine");
    await request(app).post("/api/users/calmmember/lift-restriction").set(wm);
  });

  test("admins can be restricted; webmasters never are", async () => {
    const a = { Authorization: `Bearer ${await login("boldadmin", "BoldAdminPass123!")}` };
    for (let i = 0; i < 7; i++) await request(app).get("/api/site-config").set(a);
    assert.equal((await request(app).get("/api/cave-database").set(a)).status, 403);
    await request(app).post("/api/users/boldadmin/lift-restriction").set(wm);
    for (let i = 0; i < 8; i++) await request(app).get("/api/cave-database?q=<script>x</script>").set(wm);
    assert.equal((await request(app).get("/api/users").set(wm)).status, 200);
  });

  test("turned off, nothing is restricted", async () => {
    await setEnabled(false);
    try {
      const h = { Authorization: `Bearer ${await login("calmmember", "CalmMemberPass1!")}` };
      for (let i = 0; i < 10; i++) await request(app).get("/api/users").set(h);
      assert.equal((await request(app).get("/api/cave-database").set(h)).status, 200);
    } finally {
      await setEnabled(true);
    }
  });

  test("by default it lasts until a webmaster lifts it", async () => {
    await seedUser({ username: "lingerer", password: "LingererPass123!", role: "member" });
    await request(app).post("/api/site-config").set(wm).send({ autoRestrictMinutes: 0 });
    try {
      const h = { Authorization: `Bearer ${await login("lingerer", "LingererPass123!")}` };
      for (let i = 0; i < 7; i++) await request(app).get("/api/users").set(h);
      const stored = readUserList().find((u) => u.username === "lingerer");
      assert.equal(stored.restrictedIndefinitely, true);
      assert.equal(stored.restrictedUntil, undefined, "no end time");
      const relog = await request(app).post("/api/login").send({ username: "lingerer", password: "LingererPass123!" });
      assert.equal(relog.status, 403);
      assert.match(relog.body.error, /webmaster needs to review it/);
      const row = (await request(app).get("/api/users").set(wm)).body.find((u) => u.username === "lingerer");
      assert.equal(row.restricted, true);
      assert.equal(row.restrictedUntil, null);
      assert.equal((await request(app).post("/api/users/lingerer/lift-restriction").set(wm)).status, 200);
      await login("lingerer", "LingererPass123!");
    } finally {
      await request(app).post("/api/site-config").set(wm).send({ autoRestrictMinutes: 60 });
    }
  });

  test("validates the settings", async () => {
    assert.equal((await request(app).post("/api/site-config").set(wm).send({ autoRestrictMinutes: 2 })).status, 400);
    assert.equal((await request(app).post("/api/site-config").set(wm).send({ autoRestrictMinutes: -1 })).status, 400);
    assert.equal((await request(app).post("/api/site-config").set(wm).send({ autoRestrictEnabled: "yes" })).status, 400);
  });
});

describe("Donate button switch", () => {
  test("a webmaster can hide the Donate button for everyone, and only a webmaster", async () => {
    const wm = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    assert.equal((await request(app).get("/api/site-status")).body.donateHidden, false, "shown by default");
    assert.equal((await request(app).post("/api/site-config").set(wm).send({ donateHidden: "yes" })).status, 400);
    await seedUser({ username: "donatemember", password: "DonateMember123!", role: "member" });
    const m = { Authorization: `Bearer ${await login("donatemember", "DonateMember123!")}` };
    assert.equal((await request(app).post("/api/site-config").set(m).send({ donateHidden: true })).status, 403);
    try {
      assert.equal((await request(app).post("/api/site-config").set(wm).send({ donateHidden: true })).status, 200);
      assert.equal((await request(app).get("/api/site-status")).body.donateHidden, true, "visitors who aren't logged in see it hidden");
    } finally {
      await request(app).post("/api/site-config").set(wm).send({ donateHidden: false });
    }
    assert.equal((await request(app).get("/api/site-status")).body.donateHidden, false);
  });
  test("a webmaster can change the PayPal account: the Donate link and members' dues links follow", async () => {
    const wm = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    assert.match((await request(app).get("/api/site-status")).body.donateUrl, /business=Floridacavesurvey%40gmail\.com/, "the old account by default");
    assert.equal((await request(app).post("/api/site-config").set(wm).send({ paypalAccount: "https://evil.example/paypal" })).status, 400);
    assert.equal((await request(app).post("/api/site-config").set(wm).send({ paypalAccount: "" })).status, 400);
    try {
      const saved = await request(app).post("/api/site-config").set(wm).send({ paypalAccount: " treasurer@example.org " });
      assert.equal(saved.status, 200);
      assert.equal(saved.body.paypalAccount, "treasurer@example.org");
      assert.match(saved.body.duesExampleUrl, /business=treasurer%40example\.org/);
      assert.match((await request(app).get("/api/site-status")).body.donateUrl, /business=treasurer%40example\.org/);
      await seedUser({ username: "paypalmember", password: "PaypalMember123!", role: "member" });
      const m = { Authorization: `Bearer ${await login("paypalmember", "PaypalMember123!")}` };
      const mine = await request(app).get("/api/my-membership").set(m);
      assert.match(mine.body.payLink, /business=treasurer%40example\.org/);
    } finally {
      await request(app).post("/api/site-config").set(wm).send({ paypalAccount: "Floridacavesurvey@gmail.com" });
    }
  });
  test("the page and the maintenance page start with the Donate button hidden until the setting says so", () => {
    const portal = fs.readFileSync(path.join(__dirname, "..", "views", "portal.html"), "utf8");
    assert.match(portal, /<a class="donate-btn" id="donate-link" style="display: none;"/);
    const maint = fs.readFileSync(path.join(__dirname, "..", "httpdocs", "maintenance.html"), "utf8");
    assert.match(maint, /id="donate-section"[^>]*display: none;/);
    assert.match(fs.readFileSync(path.join(__dirname, "..", "httpdocs", "js", "maintenance.js"), "utf8"), /!status\.donateHidden/);
  });
});

describe("more things Security Alerts watches for", () => {
  let wm;
  const groupFor = async (ip) => (await request(app).get("/api/security-alerts").set(wm)).body.groups.find((g) => g.ip === ip);
  async function capturing(action) {
    const originalLog = console.log;
    const lines = [];
    console.log = (...args) => { lines.push(args.join(" ")); originalLog(...args); };
    try { return { result: await action(), lines }; } finally { console.log = originalLog; }
  }
  const signIn = (username, password, ip) => request(app).post("/api/login").set("X-Forwarded-For", ip).send({ username, password });
  before(async () => {
    wm = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    await seedUser({ username: "codeguess", password: "CodeGuessPass123!", role: "member", extra: { twoFactorEnabled: true } });
    await seedUser({ username: "wmtravel", password: "WmTravelPass123!", role: "webmaster" });
    await seedUser({ username: "bulkfan", password: "BulkFanPass123!", role: "member" });
  });

  test("wrong two-factor codes after the right password are logged, and emailed from the third", async () => {
    const ip = "198.51.100.21";
    const { result: res } = await capturing(() => signIn("codeguess", "CodeGuessPass123!", ip));
    assert.equal(res.body.twoFactorRequired, true);
    const tries = [];
    for (let i = 0; i < 3; i++) {
      tries.push(await capturing(() => request(app).post("/api/verify-2fa").set("X-Forwarded-For", ip).send({ twoFactorToken: res.body.twoFactorToken, code: "000000" })));
    }
    tries.forEach((t) => assert.equal(t.result.status, 401));
    const emailed = (t) => t.lines.some((l) => /Security alert: Wrong two-factor code/.test(l));
    assert.ok(!emailed(tries[0]) && !emailed(tries[1]), "one or two typos aren't emailed");
    assert.ok(emailed(tries[2]), "the third wrong code is");
    const g = await groupFor(ip);
    assert.equal(g.categories.twofactor, 3);
    assert.equal(g.severity, "high");
    assert.match(g.events[0].samples[0].sample, /"codeguess"/);
  });

  test("a webmaster signing in from a new network is logged and emailed; the same network isn't", async () => {
    const first = await signIn("wmtravel", "WmTravelPass123!", "198.51.100.30");
    assert.equal(first.status, 200);
    assert.ok(!(await groupFor("198.51.100.30")), "a first sign-in has nothing to compare with");
    await signIn("wmtravel", "WmTravelPass123!", "198.51.7.31");
    assert.ok(!(await groupFor("198.51.7.31")), "a new address on the same network isn't flagged");
    const { lines } = await capturing(() => signIn("wmtravel", "WmTravelPass123!", "192.0.2.40"));
    const g = await groupFor("192.0.2.40");
    assert.ok(g && g.categories.newplace, "a new network is");
    assert.equal(g.severity, "medium");
    assert.ok(lines.some((l) => /Security alert: Staff sign-in from a new place/.test(l)), "and a webmaster's is emailed");
    await signIn("wmtravel", "wrong-password-here", "192.0.2.77");
    const wrong = await groupFor("192.0.2.77");
    assert.ok(!wrong || !wrong.categories.newplace, "only a sign-in with the right password counts");
  });

  test("many cave data exports in an hour are logged once at 5, without restricting the account", async () => {
    const h = { Authorization: `Bearer ${await login("bulkfan", "BulkFanPass123!")}`, "X-Forwarded-For": "198.51.100.50" };
    await request(app).post("/api/exports").set(h).send({ kind: "profile", caves: 1, caveId: "FAL0001" });
    for (let i = 0; i < 4; i++) assert.equal((await request(app).post("/api/exports").set(h).send({ kind: "csv", caves: 100 })).status, 200);
    assert.ok(!(await groupFor("198.51.100.50")), "four exports (and a single cave's profile) are fine");
    await request(app).post("/api/exports").set(h).send({ kind: "gpx", caves: 100 });
    await request(app).post("/api/exports").set(h).send({ kind: "excel", caves: 100 });
    const g = await groupFor("198.51.100.50");
    assert.equal(g.categories.bulkdownload, 1);
    assert.match(g.events[0].samples[0].sample, /"bulkfan".*5 times/);
    assert.equal((await request(app).get("/api/cave-database").set(h)).status, 200, "the account isn't restricted for it");
  });
});

describe("attack detection and Security Alerts", () => {
  let wm;
  const alerts = async () => (await request(app).get("/api/security-alerts").set(wm)).body;
  const groupFor = async (ip) => (await alerts()).groups.find((g) => g.ip === ip);
  before(async () => {
    wm = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    await seedUser({ username: "attacker1", password: "Attacker1Pass!", role: "member" });
    await seedUser({ username: "guessme", password: "GuessMePass123!", role: "member" });
  });

  test("an anonymous injection attempt is logged with its IP; only a sustained attack is emailed", async () => {
    const originalLog = console.log;
    const lines = [];
    console.log = (...args) => { lines.push(args.join(" ")); originalLog(...args); };
    const emailed = () => lines.some((l) => /Security alert: Script injection/.test(l) && /203\.0\.113\.9/.test(l));
    try {
      await request(app).get("/api/cave-count?q=%3Cscript%3Ealert(1)%3C%2Fscript%3E").set("X-Forwarded-For", "203.0.113.9");
      assert.ok(!emailed(), "a one-off bot attempt emails no webmaster");
      for (let i = 0; i < 9; i++) await request(app).get(`/api/cave-count?q=%3Cscript%3Ealert(${i})%3C%2Fscript%3E`).set("X-Forwarded-For", "203.0.113.9");
    } finally {
      console.log = originalLog;
    }
    const g = await groupFor("203.0.113.9");
    assert.ok(g, "logged under the attacker's address");
    assert.equal(g.whoType, "anonymous");
    assert.equal(g.severity, "high");
    assert.ok(g.categories.xss);
    assert.ok(emailed(), "10 in an hour from one address: webmasters are emailed");
  });

  test("only serious attacks are emailed", () => {
    const urgent = app.locals.securityEventIsUrgent;
    const ev = (type, severity) => ({ attribution: { type }, severity });
    assert.equal(urgent(ev("anonymous", "high"), 1), false, "a drive-by bot");
    assert.equal(urgent(ev("anonymous", "low"), 50), false, "lots of probing for files");
    assert.equal(urgent(ev("anonymous", "medium"), 50), false, "password guessing or an attack tool, no injection");
    assert.equal(urgent(ev("anonymous", "high"), 10), true, "a sustained attack");
    assert.equal(urgent(ev("forged", "high"), 1), true);
    assert.equal(urgent(ev("member", "medium"), 1), true);
    assert.equal(urgent(ev("member", "low"), 1), false);
    assert.equal(urgent(ev("ip-match", "high"), 1), true);
    assert.equal(urgent(ev("ip-match", "low"), 1), false);
  });

  test("counts the magic-word screen only when the site really sent someone there, and names the account", async () => {
    const before = (await alerts()).lockouts;
    assert.ok(before && before.today && before.total);
    // just opening the address (a bot following the link, or someone curious) counts as "opened directly"
    await request(app).get("/security-lockout").set("X-Forwarded-For", "203.0.113.84");
    await request(app).get("/security-lockout?mode=password").set("X-Forwarded-For", "203.0.113.84");
    await request(app).get("/security-lockout?mode=attack").set("X-Forwarded-For", "203.0.113.84");
    await request(app).get("/security-lockout?play=1").set("X-Forwarded-For", "203.0.113.83"); // the site's own fun link
    let after = (await alerts()).lockouts;
    assert.equal(after.today.password - before.today.password, 0);
    assert.equal(after.today.attack - before.today.attack, 0);
    assert.equal(after.today.curious - before.today.curious, 1, "once per address (a reload counts once)");
    assert.equal(after.recent[0].ip, "203.0.113.84");
    assert.equal(after.recent[0].mode, "curious");
    assert.ok(!after.recent.some((r) => r.ip === "203.0.113.83"), "the fun link isn't listed");
    // a real lockout: wrong passwords until the site locks this address out
    let res;
    for (let i = 0; i < 20; i++) {
      res = await request(app).post("/api/login").set("X-Forwarded-For", "203.0.113.81").send({ username: "lockme-test", password: "wrong-" + i });
      if (res.status === 429) break;
    }
    assert.equal(res.status, 429);
    assert.equal(res.body.lockout, "password");
    await request(app).get("/security-lockout?mode=password").set("X-Forwarded-For", "203.0.113.81");
    await request(app).get("/security-lockout?mode=password").set("X-Forwarded-For", "203.0.113.81"); // a reload
    after = (await alerts()).lockouts;
    assert.equal(after.today.password - before.today.password, 1);
    assert.equal(after.month.password - before.month.password, 1);
    assert.deepEqual([after.recent[0].ip, after.recent[0].mode, after.recent[0].who], ["203.0.113.81", "password", "lockme-test"]);
    const g = await groupFor("203.0.113.81");
    assert.ok(g && g.categories.bruteforce, "the lockout is in Security Alerts");
    assert.match(JSON.stringify(g), /lockme-test\\?" locked out after \d+ wrong passwords in a row \(no such account\)/);
  });

  test("a reset email asked for someone's account is listed (where from), without emailing webmasters", async () => {
    const originalLog = console.log;
    const lines = [];
    console.log = (...args) => { lines.push(args.join(" ")); originalLog(...args); };
    try {
      await request(app).post("/api/forgot-password").set("X-Forwarded-For", "203.0.113.77").send({ email: "guessme@example.com" });
      await request(app).post("/api/forgot-password").set("X-Forwarded-For", "203.0.113.77").send({ email: "nobody-here@example.com" });
      await new Promise((r) => setTimeout(r, 50));
    } finally {
      console.log = originalLog;
    }
    const g = await groupFor("203.0.113.77");
    assert.ok(g, "logged under the requester's address");
    assert.ok(g.categories.reset);
    assert.equal(g.severity, "low");
    assert.match(JSON.stringify(g), /guessme/);
    assert.ok(!lines.some((l) => /Security alert/.test(l) && /203\.0\.113\.77/.test(l)), "one request alone emails no webmaster");
  });

  test("a member's own login is named, including attacks in a JSON body", async () => {
    const h = { Authorization: `Bearer ${await login("attacker1", "Attacker1Pass!")}` };
    await request(app).post("/api/feedback").set(h).set("X-Forwarded-For", "198.51.100.20")
      .send({ type: "bug", title: "x' UNION SELECT passwordHash FROM users--", description: "hello there friend" });
    const g = await groupFor("198.51.100.20");
    assert.equal(g.whoType, "member");
    assert.match(g.who, /attacker1/);
    assert.ok(g.categories.sqli);
  });

  test("no login, but an address a member has used, is flagged as possibly a member", async () => {
    const ok = await request(app).post("/api/login").set("X-Forwarded-For", "198.51.100.33").send({ username: "attacker1", password: "Attacker1Pass!" });
    assert.equal(ok.status, 200);
    await request(app).get("/wp-login.php").set("X-Forwarded-For", "198.51.100.33");
    const g = await groupFor("198.51.100.33");
    assert.ok(g.categories.probe);
    assert.equal(g.whoType, "ip-match");
    assert.match(g.who, /attacker1/);
  });

  test("a forged login token is recognised and says who it pretends to be", async () => {
    const forged = jwt.sign({ username: "webmaster1", role: "webmaster" }, "not-the-real-secret");
    const res = await request(app).get("/api/users").set("Authorization", `Bearer ${forged}`).set("X-Forwarded-For", "192.0.2.50");
    assert.equal(res.status, 403);
    const g = await groupFor("192.0.2.50");
    assert.equal(g.whoType, "forged");
    assert.match(g.who, /webmaster1/);
  });

  test("attack tools and password guessing are recognised", async () => {
    await request(app).get("/api/cave-count").set("User-Agent", "sqlmap/1.7.2#stable").set("X-Forwarded-For", "192.0.2.60");
    assert.ok((await groupFor("192.0.2.60")).categories.tool);
    for (let i = 0; i < 6; i++) {
      await request(app).post("/api/login").set("X-Forwarded-For", "192.0.2.61").send({ username: "guessme", password: "wrong-guess" });
    }
    const g = await groupFor("192.0.2.61");
    assert.ok(g.categories.bruteforce);
    assert.match(JSON.stringify(g.events), /guessme/);
  });

  test("passwords and login tokens are never written to the log", async () => {
    await request(app).post("/api/login").set("X-Forwarded-For", "192.0.2.70").send({ username: "nobody-here", password: "<script>alert(1)</script>" });
    assert.equal(await groupFor("192.0.2.70"), undefined, "a password is never scanned");
    await request(app).get("/cave-pictures/x.php?token=SECRETTOKENVALUE").set("X-Forwarded-For", "192.0.2.71");
    const g = await groupFor("192.0.2.71");
    assert.ok(g);
    assert.doesNotMatch(JSON.stringify(g), /SECRETTOKENVALUE/);
  });

  test("ordinary cave text isn't flagged", async () => {
    const h = { Authorization: `Bearer ${await login("attacker1", "Attacker1Pass!")}` };
    await request(app).post("/api/feedback").set(h).set("X-Forwarded-For", "192.0.2.80").send({
      type: "bug", title: "Map overlay; cat food at entrance", description: "Select the union of both rooms, sleep (2 nights) at camp & id the bats. Depth: 30 ft; ls is fine.",
    });
    assert.equal(await groupFor("192.0.2.80"), undefined);
  });

  test("webmasters can export every alert as CSV or JSON, with formulas made harmless", async () => {
    await request(app).get("/api/cave-count?q=%3Cscript%3Ealert(1)%3C%2Fscript%3E").set("X-Forwarded-For", "198.51.100.77").set("User-Agent", "=HYPERLINK(\"http://evil\")");
    const h = { Authorization: `Bearer ${await login("member1", MEMBER_PASSWORD)}` };
    assert.equal((await request(app).get("/api/security-alerts/export").set(h)).status, 403);
    const csv = await request(app).get("/api/security-alerts/export").set(wm);
    assert.equal(csv.status, 200);
    assert.match(csv.headers["content-type"], /text\/csv/);
    assert.match(csv.headers["content-disposition"], /attachment; filename="fcks-security-alerts-\d{4}-\d{2}-\d{2}\.csv"/);
    assert.match(csv.text, /Time \(UTC\),IP address,Severity/);
    const row = csv.text.split("\r\n").find((l) => l.includes("198.51.100.77"));
    assert.ok(row, "the attack is in the export");
    assert.match(row, /"'=HYPERLINK/, "a formula from an attacker is plain text in a spreadsheet");
    const json = await request(app).get("/api/security-alerts/export?format=json").set(wm);
    assert.ok(json.body.events.some((e) => e.ip === "198.51.100.77"));
  });

  test("only webmasters can see, review or clear alerts", async () => {
    const h = { Authorization: `Bearer ${await login("member1", MEMBER_PASSWORD)}` };
    assert.equal((await request(app).get("/api/security-alerts").set(h)).status, 403);
    assert.equal((await request(app).delete("/api/security-alerts").set(h)).status, 403);
    assert.ok((await alerts()).unreviewed > 0);
    assert.equal((await request(app).post("/api/security-alerts/reviewed").set(wm)).status, 200);
    assert.equal((await alerts()).unreviewed, 0);
    const cleared = await request(app).delete("/api/security-alerts").set(wm);
    assert.equal(cleared.status, 200);
    assert.equal((await alerts()).groups.length, 0);
  });
});

describe("usernames can't contain profanity or gruesome words", () => {
  test("refused at sign-up, by a webmaster creating an account, and when renaming", async () => {
    const signup = await request(app).post("/api/create-account").send({ nssNumber: testNss(),
      firstName: "Rude", lastName: "Person", username: "Sh1t_Lord", email: "rude@example.com", password: "RudePerson123!",
    });
    assert.equal(signup.status, 400);
    assert.match(signup.body.error, /isn't allowed/);
    assert.doesNotMatch(signup.body.error, /shit/i, "doesn't repeat the word back");

    const wm = await login("webmaster1", WEBMASTER_PASSWORD);
    const created = await request(app).post("/api/create-user").set("Authorization", `Bearer ${wm}`).send({
      username: "CorpseEater", email: "corpse@example.com", password: "CorpseEater123!", role: "member", firstName: "C", lastName: "E",
    });
    assert.equal(created.status, 400);

    await seedUser({ username: "renamer", password: "RenamerPass123!", role: "member" });
    const h = { Authorization: `Bearer ${await login("renamer", "RenamerPass123!")}` };
    const rename = await request(app).post("/api/change-username").set(h).send({ newUsername: "Murder_Man", currentPassword: "RenamerPass123!" });
    assert.equal(rename.status, 400);
    const fine = await request(app).post("/api/change-username").set(h).send({ newUsername: "Sinkhole_Sam", currentPassword: "RenamerPass123!" });
    assert.equal(fine.status, 200);
  });

  test("joke or offensive first and last names are refused too", async () => {
    const signup = await request(app).post("/api/create-account").send({ nssNumber: testNss(),
      firstName: "Heywood", lastName: "Jablowme", username: "heywood1", email: "heywood@example.com", password: "HeywoodPass123!",
    });
    assert.equal(signup.status, 400);
    assert.match(signup.body.error, /real first and last name/);
    const wm = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    assert.equal((await request(app).post("/api/users/member1/name").set(wm).send({ firstName: "Mike", lastName: "Hunt" })).status, 400);
    assert.equal((await request(app).post("/api/users/member1/name").set(wm).send({ firstName: "Enos", lastName: "Slaughter" })).status, 200);
  });
});

describe("the access-denied lockout screen", () => {
  test("serves the wrong-password and attack versions with the visitor's address", async () => {
    const pw = await request(app).get("/security-lockout").set("X-Forwarded-For", "198.51.100.90");
    assert.equal(pw.status, 200);
    assert.match(pw.text, /<body data-mode="password"/);
    assert.match(pw.text, /data-ip="198\.51\.100\.90"/);
    assert.equal(pw.headers["cache-control"], "no-store");
    const attack = await request(app).get("/security-lockout?mode=attack").set("X-Forwarded-For", "198.51.100.90");
    assert.match(attack.text, /<body data-mode="attack"/);
    const odd = await request(app).get("/security-lockout?mode=<script>");
    assert.match(odd.text, /<body data-mode="password"/, "only the two known modes");
    // opened for fun from the portal's Magic Word link: the visitor's own real address
    const play = await request(app).get("/security-lockout?play=1").set("X-Forwarded-For", "198.51.100.91");
    assert.match(play.text, /data-ip="198\.51\.100\.91"/);
  });

  test("the magic-word voice line is served to visitors who aren't logged in", async () => {
    const page = await request(app).get("/security-lockout");
    assert.match(page.text, /\/js\/security-lockout\.js/);
    const code = fs.readFileSync(path.join(__dirname, "..", "httpdocs", "js", "security-lockout.js"), "utf8");
    const url = /const ALARM_SOUND_URL = "([^"]+)"/.exec(code)[1];
    const res = await request(app).get(url).buffer(true).parse((r, cb) => { const c = []; r.on("data", (d) => c.push(d)); r.on("end", () => cb(null, Buffer.concat(c))); });
    assert.equal(res.status, 200);
    assert.match(res.headers["content-type"], /audio\/(wav|wave|x-wav)/);
    assert.equal(res.body.slice(0, 4).toString(), "RIFF");
  });

  test("a browser opening a page with an attack in the address gets the attack screen instead", async () => {
    const res = await request(app).get("/portal?id=1%27%20UNION%20SELECT%20passwordHash%20FROM%20users--")
      .set("Accept", "text/html,application/xhtml+xml").set("X-Forwarded-For", "203.0.113.200");
    assert.equal(res.status, 403);
    assert.match(res.text, /<body data-mode="attack"/);
    assert.match(res.text, /203\.0\.113\.200/);
    await new Promise((r) => setTimeout(r, 20));
    const wm = await login("webmaster1", WEBMASTER_PASSWORD);
    const groups = (await request(app).get("/api/security-alerts").set("Authorization", `Bearer ${wm}`)).body.groups;
    const g = groups.find((x) => x.ip === "203.0.113.200");
    assert.ok(g, "still logged");
    assert.match(JSON.stringify(g.events), /lockout screen/);
  });

  test("ordinary pages and addresses members use are never blocked", async () => {
    const page = await request(app).get("/portal").set("Accept", "text/html").set("X-Forwarded-For", "203.0.113.201");
    assert.equal(page.status, 200);
    assert.doesNotMatch(page.text, /security-lockout\.html|const VISITOR_IP/);
    const api = await request(app).get("/api/cave-count?q=%3Cscript%3E").set("Accept", "application/json").set("X-Forwarded-For", "203.0.113.202");
    assert.equal(api.status, 403, "an attack in one of the page's own requests is refused");
    assert.equal(api.body.lockout, "attack", "with a reply that makes the page show the screen, not a page of HTML");
    await seedUser({ username: "sameplace", password: "SamePlacePass123!", role: "member" });
    await request(app).post("/api/login").set("X-Forwarded-For", "203.0.113.203").send({ username: "sameplace", password: "SamePlacePass123!" });
    const member = await request(app).get("/portal?q=%3Cscript%3E").set("Accept", "text/html").set("X-Forwarded-For", "203.0.113.203");
    assert.equal(member.status, 200, "could be a member: logged, not shown the screen");
  });
});

describe("Backups & Recovery", () => {
  const wmHeader = async () => ({ Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` });
  const caveFile = () => path.join(process.env.DATA_DIR, "cave-database.json");
  const narrativeDir = () => process.env.NARRATIVE_DIR;

  test("only webmasters can see, make or restore backups", async () => {
    const h = { Authorization: `Bearer ${await login("member1", MEMBER_PASSWORD)}` };
    assert.equal((await request(app).get("/api/snapshots").set(h)).status, 403);
    assert.equal((await request(app).post("/api/snapshots").set(h)).status, 403);
    assert.equal((await request(app).post("/api/snapshots/x-manual/restore").set(h).send({ password: MEMBER_PASSWORD })).status, 403);
  });

  test("a backup can undo damage to the caves, narratives and accounts", async () => {
    let wm = await wmHeader();
    fs.mkdirSync(narrativeDir(), { recursive: true });
    fs.writeFileSync(path.join(narrativeDir(), "BKP001.json"), JSON.stringify([{ user: "member1", html: "<p>Original story</p>", timestamp: "t1" }]));
    const made = await request(app).post("/api/snapshots").set(wm);
    assert.equal(made.status, 200);
    const id = made.body.snapshot.id;
    const goodCaves = fs.readFileSync(caveFile(), "utf8");

    // "Malicious" changes: caves wiped, a narrative defaced, a new one planted, an account removed
    fs.writeFileSync(caveFile(), "[]");
    fs.writeFileSync(path.join(narrativeDir(), "BKP001.json"), JSON.stringify([{ user: "x", html: "<p>defaced</p>", timestamp: "t2" }]));
    fs.writeFileSync(path.join(narrativeDir(), "PLANTED.json"), "[]");
    const users = readUserList();
    fs.writeFileSync(usersFilePath(), JSON.stringify(users.filter((u) => u.username !== "member1"), null, 2));

    const wrong = await request(app).post(`/api/snapshots/${id}/restore`).set(wm).send({ password: "not-my-password" });
    assert.equal(wrong.status, 401);

    const res = await request(app).post(`/api/snapshots/${id}/restore`).set(wm).send({ password: WEBMASTER_PASSWORD });
    assert.equal(res.status, 200);
    assert.ok(res.body.savedCurrentAs, "the damaged state was saved first, so the restore can be undone");
    assert.equal(fs.readFileSync(caveFile(), "utf8"), goodCaves);
    assert.match(fs.readFileSync(path.join(narrativeDir(), "BKP001.json"), "utf8"), /Original story/);
    assert.equal(fs.existsSync(path.join(narrativeDir(), "PLANTED.json")), false);
    assert.ok(readUserList().some((u) => u.username === "member1"));

    // the server's in-memory cave list is reloaded, and everyone was signed out
    assert.equal((await request(app).get("/api/snapshots").set(wm)).status, 401);
    wm = await wmHeader();
    const list = (await request(app).get("/api/snapshots").set(wm)).body;
    assert.equal(list.current.caves, made.body.snapshot.counts.caves);
    assert.ok(list.snapshots.some((m) => m.reason === "before-restore"));
    await login("member1", MEMBER_PASSWORD);
  });

  test("a downloaded backup restores the whole site from a file, and edited files are refused", async () => {
    const wm = await wmHeader();
    const download = await downloadBackup(wm);
    assert.equal(download.status, 200);
    const goodCaves = fs.readFileSync(caveFile(), "utf8");
    fs.writeFileSync(caveFile(), "[]");

    const tampered = openBackup(download.body);
    tampered.files.users = tampered.files.users.replace(/"role": "member"/, '"role": "webmaster"');
    const bad = await request(app).post("/api/snapshots/restore-upload").set(wm)
      .field("password", WEBMASTER_PASSWORD).attach("backup", Buffer.from(JSON.stringify(tampered)), "fcs-backup.json");
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /checksum/);

    const noPassphrase = await request(app).post("/api/snapshots/restore-upload").set(wm)
      .field("password", WEBMASTER_PASSWORD).attach("backup", download.body, "fcs-backup.fcsbackup");
    assert.equal(noPassphrase.status, 400);
    assert.equal(noPassphrase.body.needsPassphrase, true);
    const wrong = await request(app).post("/api/snapshots/restore-upload").set(wm)
      .field("password", WEBMASTER_PASSWORD).field("passphrase", "not the passphrase").attach("backup", download.body, "fcs-backup.fcsbackup");
    assert.equal(wrong.status, 400);
    assert.match(wrong.body.error, /passphrase/);

    const ok = await request(app).post("/api/snapshots/restore-upload").set(wm)
      .field("password", WEBMASTER_PASSWORD).field("passphrase", BACKUP_PASSPHRASE).attach("backup", download.body, "fcs-backup.fcsbackup");
    assert.equal(ok.status, 200);
    assert.equal(ok.body.narrativesIncluded, true);
    assert.equal(fs.readFileSync(caveFile(), "utf8"), goodCaves);
  });

  test("a backup that would lock everyone out is refused", async () => {
    const wm = await wmHeader();
    const download = openBackup((await downloadBackup(wm)).body);
    const noWebmaster = { exportedAt: "x", users: JSON.parse(download.files.users).filter((u) => u.role !== "webmaster"), caveDatabase: [] };
    const res = await request(app).post("/api/snapshots/restore-upload").set(wm)
      .field("password", WEBMASTER_PASSWORD).attach("backup", Buffer.from(JSON.stringify(noWebmaster)), "old.json");
    assert.equal(res.status, 400);
    assert.match(res.body.error, /webmaster/);
  });

  test("webmasters are emailed when a backup shows a big drop in data", async () => {
    const wm = await wmHeader();
    await request(app).post("/api/snapshots").set(wm);
    const goodCaves = fs.readFileSync(caveFile(), "utf8");
    assert.ok(JSON.parse(goodCaves).length >= 10, "the test cave database needs some caves");
    const originalLog = console.log;
    const lines = [];
    console.log = (...args) => { lines.push(args.join(" ")); originalLog(...args); };
    try {
      fs.writeFileSync(caveFile(), "[]");
      await request(app).post("/api/snapshots").set(wm);
    } finally {
      console.log = originalLog;
      fs.writeFileSync(caveFile(), goodCaves);
    }
    assert.ok(lines.some((l) => /Large drop in site data/.test(l) && /caves: \d+ -> 0/.test(l)));
  });
});

describe("deleting a cave (webmaster, Cave Database tab)", () => {
  const caveFile = () => path.join(process.env.DATA_DIR, "cave-database.json");
  test("only a webmaster can delete, the ID must be repeated, and a backup can bring it back", async () => {
    const caves = JSON.parse(fs.readFileSync(caveFile(), "utf8"));
    const victim = caves[caves.length - 1];
    const member = { Authorization: `Bearer ${await login("member1", MEMBER_PASSWORD)}` };
    assert.equal((await request(app).delete(`/api/caves/${victim.id}`).set(member).send({ confirmId: victim.id })).status, 403);

    let wm = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    assert.equal((await request(app).delete(`/api/caves/${victim.id}`).set(wm).send({})).status, 400, "needs the ID repeated");
    assert.equal((await request(app).delete("/api/caves/NO-SUCH-CAVE").set(wm).send({ confirmId: "NO-SUCH-CAVE" })).status, 404);

    const res = await request(app).delete(`/api/caves/${victim.id}`).set(wm).send({ confirmId: victim.id });
    assert.equal(res.status, 200);
    assert.equal(res.body.remaining, caves.length - 1);
    assert.ok(!JSON.parse(fs.readFileSync(caveFile(), "utf8")).some((c) => c.id === victim.id));
    const listed = (await request(app).get("/api/cave-database").set(wm)).body;
    assert.ok(!(Array.isArray(listed) ? listed : listed.caves || []).some((c) => c.id === victim.id), "gone from the live list too");

    // the backup made just before brings it back
    const restore = await request(app).post(`/api/snapshots/${res.body.backupId}/restore`).set(wm).send({ password: WEBMASTER_PASSWORD });
    assert.equal(restore.status, 200);
    assert.ok(JSON.parse(fs.readFileSync(caveFile(), "utf8")).some((c) => c.id === victim.id));
    wm = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    assert.equal((await request(app).get("/api/snapshots").set(wm)).status, 200);
  });
});

describe("moving a cave that has already been moved", () => {
  test("a member's move goes for approval, is recorded, and a second request warns webmasters", async () => {
    await seedUser({ username: "mover1", password: "Mover1Pass123!", role: "member" });
    await seedUser({ username: "mover2", password: "Mover2Pass123!", role: "member" });
    const caves = JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR, "cave-database.json"), "utf8"));
    const cave = caves.find((c) => Number.isFinite(Number(c.latitude ?? c.lat)));
    const m1 = { Authorization: `Bearer ${await login("mover1", "Mover1Pass123!")}` };
    const wm = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };

    // members can't move a cave directly
    assert.equal((await request(app).post("/api/update-cave-location").set(m1).send({ id: cave.id, latitude: 29.1, longitude: -82.1 })).status, 403);

    // first move: requested, then approved
    const first = await request(app).post("/api/pending-submissions").set(m1)
      .send({ type: "edit_cave", caveId: cave.id, caveName: cave.name, isMove: true, proposedData: { latitude: 29.123456, longitude: -82.654321 } });
    assert.equal(first.status, 200);
    assert.equal(first.body.submission.isMove, true);
    const approved = await request(app).patch(`/api/pending-submissions/${first.body.submission.submissionId}`).set(wm).send({ status: "approved" });
    assert.equal(approved.status, 200);
    const stored = JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR, "cave-database.json"), "utf8")).find((c) => c.id === cave.id);
    assert.equal(stored.latitude, 29.123456);
    assert.equal(stored.locationHistory.length, 1);
    assert.equal(stored.locationHistory[0].requestedBy, "mover1");
    assert.equal(stored.locationHistory[0].approvedBy, "webmaster1");
    assert.equal(stored.locationHistory[0].via, "move request");

    // second move by someone else: webmasters are emailed, and the request carries the history
    const m2 = { Authorization: `Bearer ${await login("mover2", "Mover2Pass123!")}` };
    const originalLog = console.log;
    const lines = [];
    console.log = (...args) => { lines.push(args.join(" ")); originalLog(...args); };
    let second;
    try {
      second = await request(app).post("/api/pending-submissions").set(m2)
        .send({ type: "edit_cave", caveId: cave.id, caveName: cave.name, isMove: true, proposedData: { latitude: 29.5, longitude: -82.5 } });
    } finally {
      console.log = originalLog;
    }
    assert.equal(second.status, 200);
    assert.ok(lines.some((l) => /asked to be moved again/.test(l) && /mover1/.test(l) && /webmaster1@example\.com/.test(l)));
    const pending = (await request(app).get("/api/pending-submissions").set(wm)).body
      .find((s) => s.submissionId === second.body.submission.submissionId);
    assert.equal(pending.priorLocationChanges.length, 1);
    assert.equal(pending.priorLocationChanges[0].requestedBy, "mover1");

    // an ordinary edit that doesn't touch the location doesn't email
    const linesB = [];
    console.log = (...args) => { linesB.push(args.join(" ")); originalLog(...args); };
    try {
      await request(app).post("/api/pending-submissions").set(m2).send({ type: "edit_cave", caveId: cave.id, proposedData: { notes: "Gate is locked now" } });
    } finally {
      console.log = originalLog;
    }
    assert.ok(!linesB.some((l) => /asked to be moved again/.test(l)));
  });

  test("direct moves and edits are recorded too, and the edit form can't wipe the history", async () => {
    const wm = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    const file = path.join(process.env.DATA_DIR, "cave-database.json");
    const cave = JSON.parse(fs.readFileSync(file, "utf8")).find((c) => !c.locationHistory && Number.isFinite(Number(c.latitude ?? c.lat)));
    assert.equal((await request(app).post("/api/update-cave-location").set(wm).send({ id: cave.id, latitude: 28.5, longitude: -81.5 })).status, 200);
    let stored = JSON.parse(fs.readFileSync(file, "utf8")).find((c) => c.id === cave.id);
    assert.equal(stored.locationHistory[0].via, "moved directly");

    const { locationHistory, ...formCopy } = stored; // the edit form sends the cave without its history
    formCopy.notes = "edited";
    const res = await request(app).post("/api/save-cave-database").set(wm).send({ action: "updateSingle", cave: formCopy });
    assert.equal(res.status, 200);
    stored = JSON.parse(fs.readFileSync(file, "utf8")).find((c) => c.id === cave.id);
    assert.equal(stored.locationHistory.length, 1, "kept, not wiped");
  });
});

describe("home file server setup command", () => {
  test("a webmaster's short code downloads the setup script with the key and the file server's code filled in", async () => {
    const wm = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    const tunnel = "eyJhIjoiMTIzNDU2Nzg5MGFiY2RlZiIsInQiOiJhYmMifQ==";
    const made = await request(app).post("/api/home-server/setup-code").set(wm).send({ tunnelToken: `sudo cloudflared service install ${tunnel}` });
    assert.equal(made.status, 200, JSON.stringify(made.body));
    assert.match(made.body.code, /^[A-HJKMNP-Z2-9]{6}$/);
    assert.match(made.body.command, new RegExp(`^curl -sLo setup\\.sh \\S+/hs/${made.body.code} && sudo bash setup\\.sh$`));
    const secret = made.body.newSecret || process.env.FILE_SERVER_SECRET;
    assert.match(secret, /^[0-9a-f]{64}$/);

    const got = await request(app).get(`/hs/${made.body.code.toLowerCase()}`).set("User-Agent", "curl/8.5.0");
    assert.equal(got.status, 200, "curl is let through, and the code isn't case-sensitive");
    const script = got.text;
    assert.ok(script.includes(`SHARED_SECRET='${secret}'`));
    assert.ok(script.includes(`TUNNEL_TOKEN='${tunnel}'`), "the command around the token is dropped");
    assert.ok(!/@@(SITE_ORIGIN|SECRET|TUNNEL_TOKEN|TAILSCALE_KEY|FILES)@@/.test(script), "every placeholder is filled in");
    const serverJs = fs.readFileSync(path.join(__dirname, "..", "file-server", "server.js"));
    const block = /write_file server\.js <<'B64'\n([\s\S]*?)B64/.exec(script);
    assert.ok(block && Buffer.from(block[1].replace(/\s+/g, ""), "base64").equals(serverJs), "the file server's code is inside, unchanged");
    const tmp = path.join(os.tmpdir(), `hs-${Date.now()}.sh`);
    fs.writeFileSync(tmp, script);
    try { require("child_process").execFileSync("bash", ["-n", tmp]); } finally { fs.rmSync(tmp, { force: true }); }

    await request(app).get(`/hs/${made.body.code}`).set("User-Agent", "curl/8.5.0");
    await request(app).get(`/hs/${made.body.code}`).set("User-Agent", "curl/8.5.0");
    assert.equal((await request(app).get(`/hs/${made.body.code}`).set("User-Agent", "curl/8.5.0")).status, 404, "3 downloads per code");
    assert.equal((await request(app).get("/hs/ZZZZZZ").set("User-Agent", "curl/8.5.0")).status, 404);
  });
  test("only a webmaster can make a code, and tokens are checked", async () => {
    const member = { Authorization: `Bearer ${await login("member1", MEMBER_PASSWORD)}` };
    assert.equal((await request(app).post("/api/home-server/setup-code").set(member).send({})).status, 403);
    const wm = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    assert.equal((await request(app).post("/api/home-server/setup-code").set(wm).send({ tunnelToken: "abc'; rm -rf /" })).status, 400);
    assert.equal((await request(app).post("/api/home-server/setup-code").set(wm).send({ tailscaleKey: "not-a-key" })).status, 400);
  });
});

describe("cave database history and undo", () => {
  const caveFile = () => path.join(process.env.DATA_DIR, "cave-database.json");
  beforeEach(() => {
    if (!fs.existsSync(caveFile())) fs.writeFileSync(caveFile(), JSON.stringify([{ id: "FAL0001", county: "AL", name: "Seed Cave", latitude: 29.6, longitude: -82.4 }]));
  });
  test("an import can be undone, only the cave database changes, and the undo can be undone", async () => {
    const wm = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    const before = fs.readFileSync(caveFile(), "utf8");
    try {
      const run = await request(app).post("/api/caves/import-missing").set(wm)
        .send({ caves: [{ county: "CI", number: 97001, name: "Undo Me Cave", latitude: 28.75, longitude: -82.45 }], source: "Undo Test" });
      assert.equal(run.status, 200);
      assert.match(run.body.undoTo, /^cave-database\..+\.json$/);
      assert.ok(JSON.parse(fs.readFileSync(caveFile(), "utf8")).some((c) => c.id === "FCI97001"));

      const hist = await request(app).get("/api/cave-database/history").set(wm);
      assert.equal(hist.status, 200);
      const latest = hist.body.changes[0];
      assert.equal(latest.file, run.body.undoTo);
      assert.deepEqual(latest.counts, { added: 1, removed: 0, changed: 0 });
      assert.equal(latest.added[0].id, "FCI97001");
      assert.match(latest.what, /Added 1 cave from Undo Test/);
      assert.equal(latest.by, "webmaster1");

      // (a password confirmed recently - signing in counts - is required)
      assert.equal((await request(app).post("/api/reauth").set(wm).send({ password: WEBMASTER_PASSWORD })).status, 200);
      assert.equal((await request(app).post("/api/cave-database/undo").set(wm).send({ file: "../users.json" })).status, 400);

      const undo = await request(app).post("/api/cave-database/undo").set(wm).send({ file: latest.file });
      assert.equal(undo.status, 200);
      assert.deepEqual(JSON.parse(fs.readFileSync(caveFile(), "utf8")), JSON.parse(before), "back exactly as it was");
      assert.ok(!app.caveDatabaseForTests().some((c) => c.id === "FCI97001"), "the live copy is reloaded");
      assert.equal((await request(app).get("/api/cave-database/history").set(wm)).status, 200, "still signed in");

      // and the undo itself is listed and can be undone
      const hist2 = await request(app).get("/api/cave-database/history").set(wm);
      assert.match(hist2.body.changes[0].what, /^Undo:/);
      assert.deepEqual(hist2.body.changes[0].counts, { added: 0, removed: 1, changed: 0 });
      const redo = await request(app).post("/api/cave-database/undo").set(wm).send({ file: hist2.body.changes[0].file });
      assert.equal(redo.status, 200);
      assert.ok(JSON.parse(fs.readFileSync(caveFile(), "utf8")).some((c) => c.id === "FCI97001"));
    } finally {
      fs.writeFileSync(caveFile(), before);
    }
  });
  test("only a webmaster can see the history or undo", async () => {
    const member = { Authorization: `Bearer ${await login("member1", MEMBER_PASSWORD)}` };
    assert.equal((await request(app).get("/api/cave-database/history").set(member)).status, 403);
    assert.equal((await request(app).post("/api/cave-database/undo").set(member).send({ file: "cave-database.2026-01-01T00-00-00-000Z.json" })).status, 403);
  });
});

describe("adding missing caves from an old index", () => {
  const caveFile = () => path.join(process.env.DATA_DIR, "cave-database.json");
  beforeEach(() => {
    if (!fs.existsSync(caveFile())) fs.writeFileSync(caveFile(), JSON.stringify([{ id: "FAL0001", county: "AL", name: "Seed Cave", latitude: 29.6, longitude: -82.4 }]));
  });
  test("adds only caves the database lacks, never changes existing ones, and refuses caves without coordinates", async () => {
    const wm = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    const before = fs.readFileSync(caveFile(), "utf8");
    try {
      const existing = JSON.parse(before).find((c) => /^F[A-Z]{2}\d+$/.test(c.id));
      const m = /^F([A-Z]{2})0*(\d+)$/.exec(existing.id);
      const caves = [
        { county: m[1], number: Number(m[2]), name: "Different Name Same Number", latitude: 29.5, longitude: -82.5 },
        { county: "CI", number: 98765, name: "Brand New Index Cave", latitude: 28.75, longitude: -82.45, elevation: "60", length: "120", equipment: "NK", reporter: "41539", date: "0409",
          entrances: [{ name: "Back Door", latitude: 28.7502, longitude: -82.4501 }] },
        { county: "CI", number: 98766, name: "No Coordinates Cave" },
        { county: "CI", number: 98767, name: "Not In Florida", latitude: 40.1, longitude: -82.4 },
        { county: "ZZ", number: 5, name: "Bad County", latitude: 29.1, longitude: -82.1 },
      ];
      const source = "Test Index 2004";
      const preview = await request(app).post("/api/caves/import-missing").set(wm).send({ caves, source, preview: true });
      assert.equal(preview.status, 200);
      assert.deepEqual(preview.body.added.map((a) => a.id), ["FCI98765"]);
      assert.equal(preview.body.existing[0].id, existing.id);
      assert.equal(preview.body.invalid.length, 3);
      assert.equal(fs.readFileSync(caveFile(), "utf8"), before, "a preview saves nothing");

      const run = await request(app).post("/api/caves/import-missing").set(wm).send({ caves, source });
      assert.equal(run.status, 200);
      const after = JSON.parse(fs.readFileSync(caveFile(), "utf8"));
      assert.deepEqual(after.find((c) => c.id === existing.id), existing, "the existing cave is left exactly as it was");
      const added = after.find((c) => c.id === "FCI98765");
      assert.equal(added.name, "Brand New Index Cave");
      assert.equal(added.lat, 28.75);
      assert.deepEqual(added.equipment, ["N", "K"]);
      assert.equal(added.caveLength, "120");
      assert.equal(added.reporterNSS, "41539");
      assert.equal(added.entrances[0].name, "Back Door");
      assert.match(added.notes, /Added from Test Index 2004/);
      assert.ok(!after.some((c) => c.id === "FCI98766" || c.id === "FCI98767"), "no cave without Florida coordinates is added");
      assert.equal(after.length, JSON.parse(before).length + 1);

      const again = await request(app).post("/api/caves/import-missing").set(wm).send({ caves, source });
      assert.equal(again.body.added.length, 0, "running it again adds nothing");
    } finally {
      fs.writeFileSync(caveFile(), before);
    }
  });

  test("skips a cave whose name matches one already in that county, unless ticked to add anyway", async () => {
    const wm = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    const before = fs.readFileSync(caveFile(), "utf8");
    try {
      const db = JSON.parse(before);
      db.push({ id: "FMR0901", county: "MR", name: "Devil's Millhopper", latitude: 29.2, longitude: -82.1, entrances: [{ name: "Air Raid Pit" }] });
      fs.writeFileSync(caveFile(), JSON.stringify(db));
      const caves = [
        { county: "MR", number: 9901, name: "AIRRAID PIT", latitude: 29.21, longitude: -82.11 },
        { county: "MR", number: 9902, name: "DEVILS MILHOPER", latitude: 29.22, longitude: -82.12 },
        { county: "MR", number: 9903, name: "Quiet Hollow", alsoKnownAs: ["Devil's Millhopper"], latitude: 29.23, longitude: -82.13 },
        { county: "MR", number: 9904, name: "Unnamed Cave #158", latitude: 29.24, longitude: -82.14 },
        { county: "AL", number: 9905, name: "Devil's Millhopper", latitude: 29.6, longitude: -82.3 },
      ];
      const preview = await request(app).post("/api/caves/import-missing").set(wm).send({ caves, source: "t", preview: true });
      assert.equal(preview.status, 200);
      const byRef = Object.fromEntries(preview.body.sameName.map((x) => [x.ref, x.matches[0].how]));
      assert.deepEqual(byRef, { "FMR 9901": "same name", "FMR 9902": "similar name", "FMR 9903": "same name" });
      assert.deepEqual(preview.body.added.map((a) => a.id).sort(), ["FAL9905", "FMR9904"], "a different county or a different number in the name isn't a match");

      const run = await request(app).post("/api/caves/import-missing").set(wm).send({ caves, source: "t", addAnyway: ["FMR 9902"] });
      assert.equal(run.status, 200);
      const ids = JSON.parse(fs.readFileSync(caveFile(), "utf8")).map((c) => c.id);
      assert.ok(ids.includes("FMR9902"), "ticked to add anyway");
      assert.ok(!ids.includes("FMR9901") && !ids.includes("FMR9903"));
    } finally {
      fs.writeFileSync(caveFile(), before);
    }
  });

  test("adds only the caves the webmaster kept ticked", async () => {
    const wm = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    const before = fs.readFileSync(caveFile(), "utf8");
    try {
      const caves = [
        { county: "LV", number: 9801, name: "Keep Me Cave", latitude: 29.3, longitude: -82.6 },
        { county: "LV", number: 9802, name: "Drop Me Cave", latitude: 29.31, longitude: -82.61 },
        { county: "LV", number: 9803, name: "Drop Me Cave", latitude: 29.32, longitude: -82.62 },
      ];
      const preview = await request(app).post("/api/caves/import-missing").set(wm).send({ caves, source: "t", preview: true });
      assert.deepEqual(preview.body.added.map((a) => a.ref), ["FLV 9801", "FLV 9802"]);
      assert.deepEqual(preview.body.sameName.map((a) => a.ref), ["FLV 9803"]);
      // FLV 9802 unticked: its same-named twin must not slip in in its place
      const run = await request(app).post("/api/caves/import-missing").set(wm).send({ caves, source: "t", only: ["FLV 9801"], addAnyway: [] });
      assert.equal(run.status, 200);
      assert.deepEqual(run.body.added.map((a) => a.ref), ["FLV 9801"]);
      const ids = JSON.parse(fs.readFileSync(caveFile(), "utf8")).map((c) => c.id);
      assert.ok(ids.includes("FLV9801") && !ids.includes("FLV9802") && !ids.includes("FLV9803"));
    } finally {
      fs.writeFileSync(caveFile(), before);
    }
  });

  test("only a webmaster can add caves this way", async () => {
    const res = await request(app).post("/api/caves/import-missing").set({ Authorization: `Bearer ${await login("member1", MEMBER_PASSWORD)}` })
      .send({ caves: [{ county: "CI", number: 98768, name: "x", latitude: 28.7, longitude: -82.4 }], source: "s" });
    assert.equal(res.status, 403);
  });
});

describe("choosing a new cave's ID", () => {
  const caveFile = () => path.join(process.env.DATA_DIR, "cave-database.json");
  const newCave = (extra) => ({ name: "Chosen ID Cave", state: "FL", county: "CI", latitude: 28.9, longitude: -82.4, ...extra });

  test("suggests the next free number, and checks a chosen one", async () => {
    const wm = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    const nums = JSON.parse(fs.readFileSync(caveFile(), "utf8")).filter((c) => /^FCI\d+$/.test(c.id)).map((c) => Number(c.id.slice(3)));
    const next = `FCI${String(Math.max(0, ...nums) + 1).padStart(3, "0")}`;
    const res = await request(app).get("/api/caves/id-check?county=CI").set(wm);
    assert.equal(res.status, 200);
    assert.equal(res.body.prefix, "FCI");
    assert.equal(res.body.nextId, next);
    if (nums.length) {
      const taken = await request(app).get(`/api/caves/id-check?county=CI&id=FCI${nums[0]}`).set(wm);
      assert.equal(taken.body.available, false, "FCI1 and FCI001 are the same cave number");
    }
    const free = await request(app).get("/api/caves/id-check?county=CI&id=FCI777").set(wm);
    assert.equal(free.body.available, true);
    assert.equal((await request(app).get("/api/caves/id-check?county=CI&id=FAL777").set(wm)).body.available, false, "wrong county prefix");
    const member = { Authorization: `Bearer ${await login("member1", MEMBER_PASSWORD)}` };
    assert.equal((await request(app).get("/api/caves/id-check?county=CI").set(member)).status, 403);
  });

  test("a webmaster's free ID is used; a taken one is refused; admins always get the next number", async () => {
    const wm = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    const made = await request(app).post("/api/save-cave-database").set(wm).send({ action: "createNew", requestedId: "FCI777", cave: newCave() });
    assert.equal(made.status, 200);
    assert.equal(made.body.caveId, "FCI777");
    assert.ok(JSON.parse(fs.readFileSync(caveFile(), "utf8")).some((c) => c.id === "FCI777"));

    const dup = await request(app).post("/api/save-cave-database").set(wm).send({ action: "createNew", requestedId: "FCI0777", cave: newCave({ name: "Second" }) });
    assert.equal(dup.status, 409);
    assert.match(dup.body.error, /already used by Chosen ID Cave/);
    const bad = await request(app).post("/api/save-cave-database").set(wm).send({ action: "createNew", requestedId: "FAL5", cave: newCave() });
    assert.equal(bad.status, 409);
    const padded = await request(app).post("/api/save-cave-database").set(wm).send({ action: "createNew", requestedId: "FCI42", cave: newCave({ name: "Padded" }) });
    assert.equal(padded.body.caveId, "FCI042");

    await seedUser({ username: "idadmin", password: "IdAdminPass123!", role: "admin" });
    const admin = { Authorization: `Bearer ${await login("idadmin", "IdAdminPass123!")}` };
    const auto = await request(app).post("/api/save-cave-database").set(admin).send({ action: "createNew", requestedId: "FCI900", cave: newCave({ name: "Admin cave" }) });
    assert.equal(auto.status, 200);
    assert.equal(auto.body.caveId, "FCI778", "admins get the next number after the highest");
  });
});

describe("security log: how long each session lasted", () => {
  const logsFor = async (username) => {
    const wm = await login("webmaster1", WEBMASTER_PASSWORD);
    return (await request(app).get("/api/security-logs").set("Authorization", `Bearer ${wm}`)).body.filter((l) => l.username === username);
  };

  test("a login opens a session; logging out closes it with its length", async () => {
    await seedUser({ username: "sessiontimer", password: "SessionTimer123!", role: "member" });
    const token = await login("sessiontimer", "SessionTimer123!");
    await request(app).get("/api/cave-database").set("Authorization", `Bearer ${token}`);
    let mine = await logsFor("sessiontimer");
    assert.ok(mine.some((l) => l.action === "Session (online now)" && /Online for/.test(l.details)));

    // pretend the session started 75 minutes ago
    const open = app.locals.sessionHistory.openSessions.get("sessiontimer");
    open.start = new Date(Date.now() - 75 * 60000).toISOString();
    await request(app).post("/api/logout").set("Authorization", `Bearer ${token}`);
    mine = await logsFor("sessiontimer");
    const ended = mine.find((l) => l.action === "Session");
    assert.ok(ended, "a finished session is listed");
    assert.match(ended.details, /Active for 1h 15m/);
    assert.match(ended.details, /logged out/);
    assert.ok(!mine.some((l) => l.action === "Login"), "sessions replace the old single 'Login' line");
  });

  test("logging in again or going quiet for 30 minutes ends a session", async () => {
    await seedUser({ username: "sessionquiet", password: "SessionQuiet123!", role: "member" });
    await login("sessionquiet", "SessionQuiet123!");
    await login("sessionquiet", "SessionQuiet123!");
    let mine = await logsFor("sessionquiet");
    assert.ok(mine.some((l) => l.action === "Session" && /logged in again/.test(l.details)));

    const open = app.locals.sessionHistory.openSessions.get("sessionquiet");
    open.lastSeen = new Date(Date.now() - 31 * 60000).toISOString();
    app.locals.sessionHistory.closeIdleSessions();
    mine = await logsFor("sessionquiet");
    assert.ok(mine.some((l) => /inactive for 30 minutes/.test(l.details)));
  });
});

describe("histoplasmosis hazard", () => {
  test("a member's proposal can include it, and it reaches the cave on approval", async () => {
    const caves = JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR, "cave-database.json"), "utf8"));
    const cave = caves[0];
    const member = { Authorization: `Bearer ${await login("member1", MEMBER_PASSWORD)}` };
    const sub = await request(app).post("/api/pending-submissions").set(member)
      .send({ type: "edit_cave", caveId: cave.id, proposedData: { hazards: { histoplasmosis: true, notes: "Heavy bat guano near the entrance" } } });
    assert.equal(sub.status, 200);
    assert.equal(sub.body.submission.proposedData.hazards.histoplasmosis, true);
    const bad = await request(app).post("/api/pending-submissions").set(member)
      .send({ type: "edit_cave", caveId: cave.id, proposedData: { hazards: { histoplasmosis: "yes" } } });
    assert.equal(bad.status, 400);
    const wm = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    await request(app).patch(`/api/pending-submissions/${sub.body.submission.submissionId}`).set(wm).send({ status: "approved" });
    const stored = JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR, "cave-database.json"), "utf8")).find((c) => c.id === cave.id);
    assert.equal(stored.hazards.histoplasmosis, true);
  });
});

describe("Cave Profile", () => {
  const caveFile = () => path.join(process.env.DATA_DIR, "cave-database.json");
  let cave, wm, member;
  before(async () => {
    cave = JSON.parse(fs.readFileSync(caveFile(), "utf8")).find((c) => c.name && c.name.replace(/\b(cave|sink|spring)\b/gi, "").replace(/[^a-z]/gi, "").length >= 5);
    wm = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    member = { Authorization: `Bearer ${await login("member1", MEMBER_PASSWORD)}` };
    fs.mkdirSync(process.env.NARRATIVE_DIR, { recursive: true });
    fs.writeFileSync(path.join(process.env.NARRATIVE_DIR, `${cave.id}.json`), JSON.stringify([
      { user: "member1", html: "<p>Trip report <script>alert(1)</script>with a gate</p>", timestamp: "2026-11-01T10:00:00Z", images: [{ url: "/cave-pictures/123-abc.jpg", caption: "Gate" }] },
    ]));
    // the photo's file exists (a photo whose file is gone isn't shown)
    fs.mkdirSync(process.env.CAVE_PICTURES_DIR, { recursive: true });
    fs.writeFileSync(path.join(process.env.CAVE_PICTURES_DIR, "123-abc.jpg"), "x");
    // a map whose name mentions the cave, and one that doesn't
    const geo = path.join(process.env.CAVE_MAPS_DIR, "geotiff");
    fs.mkdirSync(geo, { recursive: true });
    fs.writeFileSync(path.join(geo, `${cave.name.replace(/\s+/g, "_")}_old.tif`), "x");
    fs.writeFileSync(path.join(geo, "Unrelated_Place.tif"), "x");
  });

  test("gathers the record, narratives and possible maps; submissions only for admins and webmasters", async () => {
    const res = await request(app).get(`/api/caves/${cave.id}/profile`).set(member);
    assert.equal(res.status, 200);
    assert.equal(res.body.cave.id, cave.id);
    assert.equal(res.body.narratives.length, 1);
    assert.doesNotMatch(res.body.narratives[0].html, /<script/, "narrative HTML is cleaned");
    assert.equal(res.body.narratives[0].images[0].url, "/cave-pictures/123-abc.jpg");
    assert.equal(res.body.submissions, null, "members don't see the submission activity");
    assert.equal(res.body.canManageLinks, false);
    const possible = res.body.maps.find((m) => m.link === "possible");
    assert.ok(possible, "a file named after the cave is a possible match");
    assert.ok(!res.body.maps.some((m) => /Unrelated_Place/.test(m.filename)));

    const asWm = await request(app).get(`/api/caves/${cave.id}/profile`).set(wm);
    assert.ok(Array.isArray(asWm.body.submissions));
    assert.equal(asWm.body.canManageLinks, true);
    assert.equal((await request(app).get("/api/caves/NOPE999/profile").set(member)).status, 404);
    assert.equal((await request(app).get(`/api/caves/${cave.id}/profile`)).status, 401);
  });

  test("webmasters confirm or dismiss possible matches; members can't", async () => {
    const before = (await request(app).get(`/api/caves/${cave.id}/profile`).set(wm)).body.maps.find((m) => m.link === "possible");
    assert.equal((await request(app).post("/api/map-links").set(member).send({ key: before.key, caveId: cave.id, action: "link" })).status, 403);
    assert.equal((await request(app).post("/api/map-links").set(wm).send({ key: "geotiff:nope.tif", caveId: cave.id, action: "link" })).status, 404);
    assert.equal((await request(app).post("/api/map-links").set(wm).send({ key: before.key, caveId: cave.id, action: "link" })).status, 200);
    let maps = (await request(app).get(`/api/caves/${cave.id}/profile`).set(wm)).body.maps;
    assert.equal(maps.find((m) => m.key === before.key).link, "linked");
    await request(app).post("/api/map-links").set(wm).send({ key: before.key, caveId: cave.id, action: "unlink" });
    await request(app).post("/api/map-links").set(wm).send({ key: before.key, caveId: cave.id, action: "dismiss" });
    maps = (await request(app).get(`/api/caves/${cave.id}/profile`).set(wm)).body.maps;
    assert.ok(!maps.some((m) => m.key === before.key), "dismissed for this cave");
  });

  test("the narrative page gets the cave maps paired with the cave, not GeoTIFFs or unconfirmed ones", async () => {
    const scans = path.join(process.env.CAVE_MAPS_DIR, "cavemaps");
    fs.mkdirSync(scans, { recursive: true });
    fs.writeFileSync(path.join(scans, "Paired Map 1985.gif"), "GIF89a");
    fs.writeFileSync(path.join(scans, "Paired Map 2001.pdf"), "%PDF-1.4");
    const geo = (await request(app).get(`/api/caves/${cave.id}/profile`).set(wm)).body.maps.find((m) => m.kind === "geotiff");
    try {
      for (const f of ["Paired Map 1985.gif", "Paired Map 2001.pdf"]) {
        assert.equal((await request(app).post("/api/map-links").set(wm).send({ key: `scan:${f}`, caveId: cave.id, action: "link" })).status, 200);
      }
      if (geo) await request(app).post("/api/map-links").set(wm).send({ key: geo.key, caveId: cave.id, action: "link" });
      const res = await request(app).get(`/api/caves/${cave.id}/paired-maps`).set(member);
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.maps.map((m) => m.filename), ["Paired Map 1985.gif", "Paired Map 2001.pdf"]);
      assert.equal(res.body.maps[0].url, "/cave-maps/cavemaps/Paired%20Map%201985.gif");
      assert.equal((await request(app).get(`/api/caves/${cave.id}/paired-maps`)).status, 401);
      assert.equal((await request(app).get("/api/caves/NOPE999/paired-maps").set(member)).status, 404);
    } finally {
      for (const f of ["Paired Map 1985.gif", "Paired Map 2001.pdf"]) {
        await request(app).post("/api/map-links").set(wm).send({ key: `scan:${f}`, caveId: cave.id, action: "unlink" });
        fs.rmSync(path.join(scans, f), { force: true });
      }
      if (geo) await request(app).post("/api/map-links").set(wm).send({ key: geo.key, caveId: cave.id, action: "unlink" });
    }
  });

  test("hiding Cave Profile in Website Management keeps it for webmasters only", async () => {
    await request(app).post("/api/site-config").set(wm).send({ hiddenTabs: ["cave-profile"] });
    try {
      assert.equal((await request(app).get(`/api/caves/${cave.id}/profile`).set(member)).status, 403);
      assert.equal((await request(app).get(`/api/caves/${cave.id}/profile`).set(wm)).status, 200);
    } finally {
      await request(app).post("/api/site-config").set(wm).send({ hiddenTabs: [] });
    }
    assert.equal((await request(app).get(`/api/caves/${cave.id}/profile`).set(member)).status, 200);
  });

  test("one cave's waypoint, for the georeferencer", async () => {
    const r = await request(app).get(`/api/caves/${cave.id}/location`).set(member);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.id, cave.id);
    assert.ok(Number.isFinite(r.body.lat) && Number.isFinite(r.body.lng));
    assert.deepEqual(Object.keys(r.body).sort(), ["id", "lat", "lng", "name"], "nothing else about the cave");
    assert.equal((await request(app).get("/api/caves/NOPE999/location").set(member)).status, 404);
    assert.equal((await request(app).get(`/api/caves/${cave.id}/location`)).status, 401);
  });

  test("an upload can name its cave, which links the files", async () => {
    const res = await request(app).post("/api/cave-maps/upload").set(wm)
      .field("caveId", cave.id.toLowerCase())
      .attach("mapFiles", GEO_TIFF, { filename: "survey_plot.tif", contentType: "image/tiff" });
    assert.equal(res.status, 200);
    assert.equal(res.body.linkedTo, cave.id);
    const maps = (await request(app).get(`/api/caves/${cave.id}/profile`).set(member)).body.maps;
    assert.equal(maps.find((m) => m.filename === "survey_plot.tif").link, "linked");
  });
});

// The webmaster screens (inside Account Management and Website Management) are
// not in portal.html; the server sends them only to an account it confirms.
describe("webmaster screens are sent only to confirmed accounts (GET /api/panels/:name)", () => {
  before(async () => {
    await seedUser({ username: "panels-member", password: "PanelsMemberPass123!", role: "member" });
    await seedUser({ username: "panels-admin", password: "PanelsAdminPass123!", role: "admin" });
    await seedUser({ username: "panels-treasurer", password: "PanelsTreasurerPass123!", role: "member" });
    const wm = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    await request(app).post("/api/users/panels-treasurer/treasurer").set(wm).send({ isTreasurer: true });
  });

  test("the page itself carries no webmaster controls", () => {
    const page = require("fs").readFileSync(require("path").join(__dirname, "..", "views", "portal.html"), "utf8");
    for (const id of ["new-user-username", "user-list-table", "security-logs", "backup-upload-file", "maintenance-mode-toggle", "tab-visibility-list"]) {
      assert.ok(!page.includes(`id="${id}"`), `${id} should not be in portal.html`);
    }
  });

  test("a webmaster gets both screens in full", async () => {
    const wm = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    const am = await request(app).get("/api/panels/account-management").set(wm);
    assert.equal(am.status, 200);
    assert.match(am.headers["content-type"], /text\/html/);
    assert.equal(am.headers["cache-control"], "no-store");
    assert.match(am.text, /id="user-list-table"/);
    assert.match(am.text, /id="treasurer-view"/);
    const ws = await request(app).get("/api/panels/website-management").set(wm);
    assert.equal(ws.status, 200);
    assert.match(ws.text, /id="maintenance-mode-toggle"/);
  });

  test("the Treasurer gets the dues view only", async () => {
    const t = { Authorization: `Bearer ${await login("panels-treasurer", "PanelsTreasurerPass123!")}` };
    const am = await request(app).get("/api/panels/account-management").set(t);
    assert.equal(am.status, 200);
    assert.match(am.text, /id="treasurer-view"/);
    assert.doesNotMatch(am.text, /user-list-table|new-user-username|security-logs|webmaster-only/);
    assert.equal((await request(app).get("/api/panels/website-management").set(t)).status, 403);
  });

  test("the Upload Cave Maps box goes to everyone signed in (members' maps wait for review)", async () => {
    const page = require("fs").readFileSync(require("path").join(__dirname, "..", "views", "portal.html"), "utf8");
    assert.ok(!page.includes('id="cave-map-upload"'), "the upload box is not in portal.html");
    const as = async (u, pw) => request(app).get("/api/panels/cave-map-upload").set({ Authorization: `Bearer ${await login(u, pw)}` });
    const admin = await as("panels-admin", "PanelsAdminPass123!");
    assert.equal(admin.status, 200);
    assert.match(admin.text, /id="cave-map-upload"/);
    assert.equal((await as("webmaster1", WEBMASTER_PASSWORD)).status, 200);
    assert.equal((await as("panels-member", "PanelsMemberPass123!")).status, 200);
    assert.equal((await as("panels-treasurer", "PanelsTreasurerPass123!")).status, 200);
    assert.equal((await request(app).get("/api/panels/cave-map-upload")).status, 401);
  });

  test("a member or admin gets neither, and an unknown name or no login gets nothing", async () => {
    for (const [u, pw] of [["panels-member", "PanelsMemberPass123!"], ["panels-admin", "PanelsAdminPass123!"]]) {
      const h = { Authorization: `Bearer ${await login(u, pw)}` };
      for (const name of ["account-management", "website-management"]) {
        const r = await request(app).get(`/api/panels/${name}`).set(h);
        assert.equal(r.status, 403, `${u} ${name}`);
        assert.doesNotMatch(r.text, /<div|<input/);
      }
      assert.equal((await request(app).get("/api/panels/../server.js").set(h)).status, 404);
    }
    assert.equal((await request(app).get("/api/panels/website-management")).status, 401);
  });
});

// Fixes from the November 2026 security review
describe("security review fixes", () => {
  before(async () => {
    await seedUser({ username: "review-member", password: "ReviewMemberPass123!", role: "member" });
  });

  test("logging out ends that session at once, view-only token included; a new login works", async () => {
    const res = await request(app).post("/api/login").send({ username: "review-member", password: "ReviewMemberPass123!" });
    const h = { Authorization: `Bearer ${res.body.token}` };
    assert.equal((await request(app).get("/api/session").set(h)).status, 200);
    assert.equal((await request(app).post("/api/logout").set(h)).status, 200);
    const after = await request(app).get("/api/session").set(h);
    assert.equal(after.status, 401);
    assert.match(after.body.error, /logged out/);
    const picture = await request(app).get(`/cave-pictures/none.jpg?token=${res.body.assetToken}`);
    assert.equal(picture.status, 401, "the view-only token from that login is dead too");
    const again = await login("review-member", "ReviewMemberPass123!");
    assert.equal((await request(app).get("/api/session").set({ Authorization: `Bearer ${again}` })).status, 200);
  });

  test("tokens signed any other way (alg none, or a different secret) are refused", async () => {
    const jwt = require("jsonwebtoken");
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const none = `${b64({ alg: "none", typ: "JWT" })}.${b64({ username: "webmaster1", role: "webmaster" })}.`;
    assert.equal((await request(app).get("/api/users").set({ Authorization: `Bearer ${none}` })).status, 403);
    const forged = jwt.sign({ username: "webmaster1", role: "webmaster" }, "not-the-secret");
    assert.equal((await request(app).get("/api/users").set({ Authorization: `Bearer ${forged}` })).status, 403);
  });

  test("data replies are never cached", async () => {
    const h = { Authorization: `Bearer ${await login("review-member", "ReviewMemberPass123!")}` };
    for (const url of ["/api/cave-database", "/api/pending-submissions", "/get-caves-with-narratives"]) {
      assert.equal((await request(app).get(url).set(h)).headers["cache-control"], "no-store", url);
    }
  });

  test("signing up with an email that already has an account looks the same as a new sign-up", async () => {
    const users = readUserList();
    const taken = users.find((u) => u.username === "review-member").email;
    const fresh = await request(app).post("/api/create-account").send({ nssNumber: testNss(), username: "brandnewcaver", email: "brandnewcaver@gmail.com", password: "FreshSignUpPass123!", firstName: "Brand", lastName: "New" });
    const dup = await request(app).post("/api/create-account").send({ nssNumber: testNss(), username: "someoneelse", email: taken, password: "DifferentCaver123!", firstName: "Some", lastName: "One" });
    assert.equal(fresh.status, 200);
    assert.equal(dup.status, fresh.status);
    assert.deepEqual(dup.body, fresh.body);
    const pending = readPendingList();
    assert.ok(!pending.some((p) => p.username === "someoneelse"), "no sign-up is started for a taken address");
  });

  test("narratives can't embed images from other websites", async () => {
    const h = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    await request(app).post("/save-narrative").set(h).send({
      id: "F01001", name: "Test Cave", images: [],
      html: '<p>x</p><img src="https://tracker.example/pixel.png"><img src="//tracker.example/p.png"><img src="/cave-pictures/ok.jpg"><img src="data:image/png;base64,AAAA">',
    });
    const saved = (await request(app).get("/get-narrative?id=F01001").set(h)).body.pop();
    assert.ok(!saved.html.includes("tracker.example"), saved.html);
    assert.match(saved.html, /src="\/cave-pictures\/ok\.jpg"/);
    assert.match(saved.html, /src="data:image\/png/);
  });

  test("the security policy only allows the site's own map and data services", async () => {
    const csp = (await request(app).get("/portal")).headers["content-security-policy"];
    const directive = (name) => (csp.split(";").find((d) => d.trim().startsWith(name + " ")) || "").trim().split(/\s+/).slice(1);
    for (const name of ["img-src", "connect-src"]) {
      const sources = directive(name);
      assert.ok(sources.length, name);
      assert.ok(!sources.includes("https:") && !sources.includes("*"), `${name} is not open to every site: ${sources.join(" ")}`);
    }
    assert.ok(directive("connect-src").includes("https://tigerweb.geo.census.gov"));
  });

  test("the georeferencer's label reader works from this site alone", async () => {
    const csp = (await request(app).get("/portal")).headers["content-security-policy"];
    const directive = (name) => (csp.split(";").find((d) => d.trim().startsWith(name + " ")) || "").trim().split(/\s+/).slice(1);
    // compiling WebAssembly is allowed; eval() is not
    assert.ok(directive("script-src").includes("'wasm-unsafe-eval'"));
    assert.ok(!directive("script-src").includes("'unsafe-eval'"));
    assert.ok(!directive("connect-src").some((s) => /projectnaptha/.test(s)));
    const data = await request(app).get("/js/vendor/tessdata-4.0.0_best_int/eng.traineddata.gz").buffer(true).parse((res, cb) => { const b = []; res.on("data", (c) => b.push(c)); res.on("end", () => cb(null, Buffer.concat(b))); });
    assert.equal(data.status, 200);
    assert.ok(data.body[0] === 0x1f && data.body[1] === 0x8b, "the language data is there, gzipped");
  });

  test("a zip of maps is unpacked and sorted here too (no data server)", async () => {
    const zlib = require("zlib");
    const entries = [["scans/zip-local.pdf", Buffer.from("%PDF-1.4 x")], ["zip-local.gif", Buffer.from("GIF89a x")], ["zip-local-geo.tif", GEO_TIFF], ["zip-local.mov", Buffer.from("x")]];
    const parts = []; const central = []; let off = 0;
    for (const [name, data] of entries) {
      const n = Buffer.from(name); const crc = zlib.crc32(data) >>> 0;
      const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt32LE(crc, 14); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(n.length, 26);
      const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt32LE(crc, 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(off, 42);
      parts.push(h, n, data); central.push(c, n); off += 30 + n.length + data.length;
    }
    const cd = Buffer.concat(central); const e = Buffer.alloc(22);
    e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(entries.length, 8); e.writeUInt16LE(entries.length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
    const h = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    // a map can't go up without its cave
    const noCave = await request(app).post("/api/cave-maps/upload").set(h).attach("mapFiles", GEO_TIFF, "no-cave.tif");
    assert.equal(noCave.status, 400);
    assert.equal(noCave.body.needCave, true);
    assert.equal((await request(app).post("/api/cave-maps/upload").set(h).field("caveId", "NOPE999").attach("mapFiles", GEO_TIFF, "no-cave.tif")).status, 400, "not a cave on the site");
    const res = await request(app).post("/api/cave-maps/upload").set(h).field("caveId", await anyCaveId(h)).attach("mapFiles", Buffer.concat([...parts, cd, e]), "local maps.zip");
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.files.sort(), ["zip-local-geo.tif", "zip-local.gif", "zip-local.pdf"]);
    assert.deepEqual(res.body.skipped.map((x) => x.name), ["zip-local.mov"]);
    const coll = (await request(app).get("/api/cave-maps-collection/list").set(h)).body.map((m) => m.filename);
    assert.ok(coll.includes("zip-local.pdf") && coll.includes("zip-local.gif"));
    const overlays = (await request(app).get("/api/cave-maps/list").set(h)).body.map((m) => m.name);
    assert.ok(overlays.includes("zip-local-geo") && !overlays.includes("zip-local"));
  });

  test("an uploaded map never silently replaces one that's already there", async () => {
    const h = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    const caveId = await anyCaveId(h);
    const up = () => request(app).post("/api/cave-maps/upload").set(h).field("caveId", caveId).attach("mapFiles", GEO_TIFF, "review-dup.tif");
    assert.equal((await up()).status, 200);
    const second = await up();
    assert.equal(second.status, 400);
    assert.match(second.body.error, /already exists/);
  });
});

// Every download of cave data is logged; exports are registered and get an Export ID
describe("download log and export watermarks", () => {
  before(async () => {
    await seedUser({ username: "dl-member", password: "DlMemberPass123!", role: "member" });
  });
  const member = async () => ({ Authorization: `Bearer ${await login("dl-member", "DlMemberPass123!")}` });
  const webmaster = async () => ({ Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` });

  test("each cave database download is recorded with who, when, where and how many caves", async () => {
    const h = await member();
    const db = await request(app).get("/api/cave-database").set(h).set("User-Agent", "dl-test-agent");
    const log = await request(app).get("/api/download-log?q=dl-member&kind=database").set(await webmaster());
    assert.equal(log.status, 200);
    const e = log.body.entries[0];
    assert.equal(e.username, "dl-member");
    assert.equal(e.kind, "database");
    assert.equal(e.caves, db.body.length);
    assert.equal(e.userAgent, "dl-test-agent");
    assert.ok(e.at && e.ip);
  });

  test("an export gets an Export ID naming the member, and the ID looks up who it was for", async () => {
    const reg = await request(app).post("/api/exports").set(await member()).send({ kind: "csv", caves: 42 });
    assert.equal(reg.status, 200);
    assert.match(reg.body.exportId, /^EX-[0-9A-F]{10}$/);
    assert.equal(reg.body.username, "dl-member");
    const found = await request(app).get(`/api/download-log?q=${reg.body.exportId}`).set(await webmaster());
    assert.equal(found.body.total, 1);
    assert.equal(found.body.entries[0].username, "dl-member");
    assert.equal(found.body.entries[0].kind, "export-csv");
    assert.equal(found.body.entries[0].caves, 42);
    const profile = await request(app).post("/api/exports").set(await member()).send({ kind: "profile", caves: 1, caveId: "F01001" });
    assert.equal(profile.status, 200);
  });

  test("bad export requests are refused", async () => {
    const h = await member();
    assert.equal((await request(app).post("/api/exports").set(h).send({ kind: "everything", caves: 1 })).status, 400);
    assert.equal((await request(app).post("/api/exports").set(h).send({ kind: "csv", caves: "lots" })).status, 400);
    assert.equal((await request(app).post("/api/exports").set(h).send({ kind: "profile", caves: 1, caveId: "../x" })).status, 400);
    assert.equal((await request(app).post("/api/exports").send({ kind: "csv", caves: 1 })).status, 401);
  });

  test("map file downloads are recorded", async () => {
    const wm = await webmaster();
    await request(app).post("/api/cave-maps/upload").set(wm).field("caveId", await anyCaveId(wm)).attach("mapFiles", GEO_TIFF, "dl-log-map.tif");
    const got = await request(app).get("/cave-maps/geotiff/dl-log-map.tif").set(await member());
    assert.equal(got.status, 200);
    const log = await request(app).get("/api/download-log?q=dl-member&kind=map file").set(wm);
    assert.ok(log.body.entries.some((e) => e.file === "dl-log-map.tif"));
  });

  test("only webmasters can read the log, and it summarises each account's last 30 days", async () => {
    assert.equal((await request(app).get("/api/download-log").set(await member())).status, 403);
    const all = await request(app).get("/api/download-log").set(await webmaster());
    const me = all.body.summary.find((u) => u.username === "dl-member");
    assert.ok(me && me.database >= 1 && me.exports >= 2 && me.mapFiles >= 1, JSON.stringify(me));
  });
});

// Second security review pass
describe("security review, second pass", () => {
  test("a password published in the setup instructions is refused, even when it's correct", async () => {
    const published = "Test-Published-Pass-1";
    app.locals.publishedPasswordHashes.add(require("crypto").createHash("sha256").update(published).digest("hex"));
    await seedUser({ username: "published-pass-user", password: published, role: "webmaster" });
    const res = await request(app).post("/api/login").send({ username: "published-pass-user", password: published });
    assert.equal(res.status, 403);
    assert.match(res.body.error, /sample password/);
    assert.ok(!res.body.token);
  });

  test("anonymous requests can't send big JSON bodies, and bad JSON gets a clear 400", async () => {
    const big = JSON.stringify({ username: "x", email: "x@example.com", password: "y", pad: "a".repeat(300 * 1024) });
    const r = await request(app).post("/api/create-account").set("Content-Type", "application/json").send(big);
    assert.equal(r.status, 413);
    const bad = await request(app).post("/api/create-account").set("Content-Type", "application/json").send("{not json");
    assert.equal(bad.status, 400);
  });

  test("a signed-in admin can still save a large cave database", async () => {
    const h = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    const db = (await request(app).get("/api/cave-database").set(h)).body;
    const res = await request(app).post("/api/save-cave-database").set(h).send({ caves: db, pad: "a".repeat(300 * 1024) });
    assert.notEqual(res.status, 413);
  });

  test("text full of '<' no longer makes the attack check slow", () => {
    const attackDetect = require("../lib/attack-detect");
    const body = {};
    for (let i = 0; i < 200; i++) body["f" + i] = "<".repeat(20000);
    const t = Date.now();
    attackDetect.scanBody(body);
    assert.ok(Date.now() - t < 1500, `took ${Date.now() - t} ms`);
    assert.ok(attackDetect.scanBody({ a: "<img src=x onerror=alert(1)>" }).some((f) => f.category === "xss"), "still catches the real thing");
  });
});

// Third security review pass
describe("security review, third pass", () => {
  before(async () => {
    await seedUser({ username: "lockme-wm", password: "LockMeWebmaster123!", role: "webmaster" });
    await seedUser({ username: "stepup-target", password: "StepUpTarget123!", role: "member" });
  });

  test("sensitive webmaster actions need the password again once the login is over 10 minutes old", async () => {
    const jwt = require("jsonwebtoken");
    // a session that logged in long enough ago: a valid token whose session was never "recently confirmed"
    const res = await request(app).post("/api/login").send({ username: "lockme-wm", password: "LockMeWebmaster123!" });
    const claims = jwt.decode(res.body.token);
    const { iat, exp, ...rest } = claims; // eslint-disable-line no-unused-vars
    const stale = jwt.sign({ ...rest, sid: "stale-session-0001" }, process.env.JWT_SECRET, { expiresIn: "1h" });
    const h = { Authorization: `Bearer ${stale}` };
    const backup = await request(app).post("/api/backup-now").set(h).send({ passphrase: BACKUP_PASSPHRASE });
    assert.equal(backup.status, 401);
    assert.equal(backup.body.reauthRequired, true);
    assert.equal((await request(app).post("/api/change-user-role").set(h).send({ username: "stepup-target", newRole: "admin" })).status, 401);
    assert.equal((await request(app).post("/api/reauth").set(h).send({ password: "wrong-password" })).status, 401);
    assert.equal((await request(app).post("/api/reauth").set(h).send({ password: "LockMeWebmaster123!" })).status, 200);
    assert.equal((await request(app).post("/api/backup-now").set(h).send({ passphrase: BACKUP_PASSPHRASE })).status, 200, "allowed once the password is confirmed");
    // a fresh login counts as just confirmed
    assert.equal((await request(app).post("/api/backup-now").set({ Authorization: `Bearer ${res.body.token}` }).send({ passphrase: BACKUP_PASSPHRASE })).status, 200);
  });

  test("staff changes are recorded in the staff activity log, without passwords", async () => {
    const h = { Authorization: `Bearer ${await login("lockme-wm", "LockMeWebmaster123!")}` };
    assert.equal((await request(app).post("/api/change-user-role").set(h).send({ username: "stepup-target", newRole: "admin", password: "NotLogged123!" })).status, 200);
    const log = await request(app).get("/api/staff-activity?q=change-user-role").set(h);
    assert.equal(log.status, 200);
    const e = log.body.entries.find((x) => x.detail && x.detail.username === "stepup-target");
    assert.ok(e, JSON.stringify(log.body.entries.slice(0, 3)));
    assert.equal(e.username, "lockme-wm");
    assert.equal(e.detail.newRole, "admin");
    assert.ok(!JSON.stringify(log.body).includes("NotLogged123!"), "no password is ever recorded");
    const member = { Authorization: `Bearer ${await login("stepup-target", "StepUpTarget123!")}` };
    assert.equal((await request(app).get("/api/staff-activity").set(member)).status, 403);
  });

  test("wrong passwords lock out the guessing address, not the account owner", async () => {
    await seedUser({ username: "lockme-member", password: "LockMeMember123!", role: "member" });
    for (let i = 0; i < 6; i++) {
      await request(app).post("/api/login").set("X-Forwarded-For", "198.51.100.66").send({ username: "lockme-member", password: "wrong-" + i });
    }
    const attacker = await request(app).post("/api/login").set("X-Forwarded-For", "198.51.100.66").send({ username: "lockme-member", password: "LockMeMember123!" });
    assert.equal(attacker.status, 429, "the guessing address is locked out");
    const owner = await request(app).post("/api/login").set("X-Forwarded-For", "203.0.113.77").send({ username: "lockme-member", password: "LockMeMember123!" });
    assert.equal(owner.status, 200, "the owner, from their own address, still gets in");
  });

  test("narrative links can't take over the reader's tab", async () => {
    const h = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    await request(app).post("/save-narrative").set(h).send({ id: "F01001", name: "Test Cave", images: [], html: '<p><a href="https://example.org" target="_blank" rel="opener">link</a></p>' });
    const saved = (await request(app).get("/get-narrative?id=F01001").set(h)).body.pop();
    assert.match(saved.html, /rel="noopener noreferrer nofollow"/);
    assert.doesNotMatch(saved.html, /rel="opener"/);
  });
});


// Encryption at rest (lib/data-crypto.js)
describe("members' details and backups are encrypted at rest", () => {
  test("personal details in users.json are encrypted; usernames, roles and password hashes are not", async () => {
    await seedUser({ username: "crypt-member", password: "CryptMember123!", role: "member" });
    // any save (a login) writes the file in encrypted form
    await login("crypt-member", "CryptMember123!");
    const raw = fs.readFileSync(path.join(process.env.DATA_DIR, "users.json"), "utf8");
    const stored = JSON.parse(raw).find((u) => u.username === "crypt-member");
    assert.ok(dataCrypto.isEncryptedValue(stored.email), "email is encrypted");
    assert.ok(dataCrypto.isEncryptedValue(stored.loginIPs), "login IP history is encrypted");
    assert.ok(!raw.includes("crypt-member@example.com"), "the plain address isn't anywhere in the file");
    assert.equal(stored.role, "member");
    assert.match(stored.passwordHash, /^\$2[aby]\$/);
    // ...and the site still works with it: the address is found for a reset
    const users = readUserList();
    assert.equal(users.find((u) => u.username === "crypt-member").email, "crypt-member@example.com");
  });

  test("a value changed in the file is refused, not decrypted to garbage", () => {
    const v = dataCrypto.encryptValue(TEST_DATA_KEY, "someone@example.com");
    const raw = Buffer.from(v.slice(7), "base64");
    raw[raw.length - 1] ^= 1;
    assert.throws(() => dataCrypto.decryptValue(TEST_DATA_KEY, "enc:v1:" + raw.toString("base64")));
    assert.throws(() => dataCrypto.decryptValue(Buffer.alloc(32, 7), v), "a different key can't read it");
  });

  test("the backups kept on the server are encrypted with the data key", async () => {
    const h = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    const made = await request(app).post("/api/snapshots").set(h);
    assert.equal(made.status, 200);
    const file = path.join(process.env.DATA_DIR, "snapshots", `${made.body.snapshot.id}.json.gz`);
    assert.ok(dataCrypto.isKeySealed(fs.readFileSync(file)));
  });

  test("a downloaded backup restores on a server with a different data key", async () => {
    // the backup holds members' details decrypted (inside the passphrase encryption)
    const h = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    const snapshot = openBackup((await downloadBackup(h)).body);
    const users = JSON.parse(snapshot.files.users);
    assert.ok(users.every((u) => !u.email || !dataCrypto.isEncryptedValue(u.email)), "plain inside, so another key can encrypt it again");
  });
});

describe("the site's email can't be used to send someone else's message", () => {
  const untrusted = app.locals.untrustedEmailText;

  test("outside text in an email has its links disarmed and can't add lines", () => {
    const out = untrusted("Click https://evil.example/login\r\nFrom: Florida Cave Survey‮ now");
    assert.ok(!/https?:\/\//i.test(out), out);
    assert.ok(out.includes("hxxps[:]//evil[.]example/login"), out);
    assert.ok(!/[\r\n‮]/.test(out), "no line breaks or direction tricks");
    assert.ok(!/javascript:/i.test(untrusted("javascript:alert(1)")));
    assert.equal(untrusted("x".repeat(500), 20), "x".repeat(20) + "...");
    assert.equal(untrusted("Devil's Eye Spring"), "Devil's Eye Spring", "ordinary text is left alone");
  });

  test("the confirmation email doesn't repeat anything typed into the sign-up form", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
    const fn = src.slice(src.indexOf("async function sendVerificationEmail"), src.indexOf("// ---- Sign-ups waiting for their email"));
    assert.ok(fn.includes('"Hello,\\n\\n"'));
    assert.ok(!/firstName|lastName|fullName|username/.test(fn.replace(/\/\/.*$/gm, "")), "no name or username in it");
  });

  test("mail is sent over checked TLS unless the mail server is on this machine", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
    assert.ok(src.includes("requireTLS: !SMTP_IS_LOCAL"));
    assert.ok(src.includes('rejectUnauthorized: !(SMTP_IS_LOCAL && process.env.SMTP_ALLOW_SELF_SIGNED === "true")'));
  });

  test("only a few confirmation emails go to one address an hour", async () => {
    app.locals.resetVerificationMailLimit();
    const email = "flooded@example.com";
    const first = await request(app).post("/api/create-account").send({ nssNumber: testNss(),
      firstName: "Flood", lastName: "Target", username: "floodtarget", email, password: "SomeStrongPass123!",
    });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const statuses = [];
    for (let i = 0; i < 3; i++) {
      const r = await request(app).post("/api/resend-verification").send({ username: "floodtarget", password: "SomeStrongPass123!" });
      statuses.push(r.status);
    }
    assert.deepEqual(statuses, [200, 200, 502], "the fourth email to the same address is refused");
    app.locals.resetVerificationMailLimit();
  });
});

// Fourth security review: see "Security review, fourth pass" in SECURITY.md
describe("security review, fourth pass", () => {
  before(async () => {
    await seedUser({ username: "pass4-admin", password: "Pass4AdminPass123!", role: "admin" });
    await seedUser({ username: "pass4-member", password: "Pass4MemberPass123!", role: "member" });
    await seedUser({ username: "pass4-guess", password: "Pass4GuessPass123!", role: "member" });
    await seedUser({ username: "pass4-slow", password: "Pass4SlowPass123!", role: "member" });
  });

  test("resending a confirmation email can't be used to test passwords of existing accounts", async () => {
    const right = await request(app).post("/api/resend-verification").send({ username: "pass4-member", password: "Pass4MemberPass123!" });
    const wrong = await request(app).post("/api/resend-verification").send({ username: "pass4-member", password: "not-the-password" });
    assert.equal(right.status, 401);
    assert.equal(wrong.status, 401);
    assert.deepEqual(right.body, wrong.body, "a right and a wrong password look the same");
    const huge = await request(app).post("/api/resend-verification").send({ username: "pass4-member", password: "x".repeat(5000) });
    assert.equal(huge.status, 401);
  });

  test("a signed-in session is ended after five wrong password confirmations in a row", async () => {
    const token = await login("pass4-guess", "Pass4GuessPass123!");
    const h = { Authorization: `Bearer ${token}` };
    const replies = [];
    for (let i = 0; i < 5; i++) replies.push(await request(app).post("/api/reauth").set(h).send({ password: `guess-number-${i}` }));
    assert.deepEqual(replies.map((r) => r.status), [401, 401, 401, 401, 401]);
    assert.ok(!replies[3].body.signedOut);
    assert.equal(replies[4].body.signedOut, true);
    const after = await request(app).post("/api/reauth").set(h).send({ password: "Pass4GuessPass123!" });
    assert.ok([401, 403].includes(after.status), "the session no longer works, even with the right password");
    assert.ok(!after.body.ok);
  });

  test("one old wrong password doesn't count towards a lockout for ever", async () => {
    for (let i = 0; i < 2; i++) {
      assert.equal((await request(app).post("/api/login").send({ username: "pass4-slow", password: "wrong-one" })).status, 401);
    }
    // Age the failures past the lockout window, as if they happened long ago
    const file = usersFilePath();
    const users = readUserList();
    const stored = JSON.parse(fs.readFileSync(file, "utf8"));
    const index = users.findIndex((u) => u.username === "pass4-slow");
    assert.equal(users[index].loginAttempts, 2);
    stored[index].lastFailedLogin = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    fs.writeFileSync(file, JSON.stringify(stored, null, 2));
    assert.equal((await request(app).post("/api/login").send({ username: "pass4-slow", password: "wrong-again" })).status, 401);
    assert.equal(readUserList().find((u) => u.username === "pass4-slow").loginAttempts, 1, "the count starts again");
    await login("pass4-slow", "Pass4SlowPass123!");
  });

  test("sign-in refuses absurdly long usernames and passwords without checking them", async () => {
    const longName = await request(app).post("/api/login").send({ username: "a".repeat(500), password: "whatever-password" });
    const longPass = await request(app).post("/api/login").send({ username: "pass4-member", password: "p".repeat(5000) });
    assert.equal(longName.status, 401);
    assert.equal(longPass.status, 401);
  });

  test("addresses in one IPv6 network count as one visitor for the limits", () => {
    const addr = app.locals.clientAddress;
    assert.equal(addr({ ip: "203.0.113.9" }), "203.0.113.9");
    assert.equal(addr({ ip: "::ffff:203.0.113.9" }), "203.0.113.9");
    assert.equal(addr({ ip: "2001:db8:1:2:aaaa:bbbb:cccc:dddd" }), addr({ ip: "2001:0db8:0001:0002::1" }));
    assert.equal(addr({ ip: "2001:db8:1:2::1" }), "2001:db8:1:2::/64");
    assert.notEqual(addr({ ip: "2001:db8:1:2::1" }), addr({ ip: "2001:db8:1:3::1" }));
    assert.equal(addr({ ip: "::1" }), "0:0:0:0::/64");
  });

  test("new passwords can't be common ones, repeats, or the account's own name", async () => {
    const attempt = (username, password) =>
      request(app).post("/api/create-account").send({ nssNumber: testNss(), firstName: "Weak", lastName: "Password", username, email: `${username}@example.com`, password });
    for (const [username, password] of [
      ["weakpass-a", "password123"],
      ["weakpass-b", "abcabcabcabc"],
      ["weakpass-c", "aaaaaaaaaaaa"],
      ["weakpassword", "WeakPassword1!"],
      ["weakpass-d", "x".repeat(201)],
    ]) {
      const res = await attempt(username, password);
      assert.equal(res.status, 400, `${password.slice(0, 20)} should be refused`);
    }
  });

  test("nobody can sign up under a name that reads as the site's staff, or one JavaScript reserves", async () => {
    const attempt = (username) =>
      request(app).post("/api/create-account").send({ nssNumber: testNss(), firstName: "Some", lastName: "Body", username, email: `signup-${Date.now()}@example.com`, password: "AGoodLongPass123!" });
    for (const username of ["Admin", "webmaster", "Support", "__proto__", "constructor", "a b", "x".repeat(40)]) {
      const res = await attempt(username);
      assert.equal(res.status, 400, username);
    }
    assert.ok(!readPendingList().some((p) => ["admin", "webmaster", "support"].includes(String(p.username).toLowerCase())));
  });

  test("replacing the whole cave database is for a webmaster who has just confirmed their password", async () => {
    const adminH = { Authorization: `Bearer ${await login("pass4-admin", "Pass4AdminPass123!")}` };
    const wmH = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    const caves = (await request(app).get("/api/cave-database").set(wmH)).body;
    assert.ok(caves.length > 0);

    const asAdmin = await request(app).post("/api/save-cave-database").set(adminH).send(caves);
    assert.equal(asAdmin.status, 403);

    // (signing in counts as confirming the password for the next ten minutes)
    assert.equal((await request(app).post("/api/save-cave-database").set(wmH).send([])).status, 400, "an empty database is refused");
    assert.equal((await request(app).post("/api/save-cave-database").set(wmH).send([...caves, { id: "../../etc/passwd", name: "x" }])).status, 400);
    assert.equal((await request(app).post("/api/save-cave-database").set(wmH).send([...caves, caves[0]])).status, 400, "duplicate IDs are refused");
    assert.equal((await request(app).post("/api/save-cave-database").set(wmH).send([...caves, "not a cave"])).status, 400);
    const ok = await request(app).post("/api/save-cave-database").set(wmH).send(caves);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal((await request(app).get("/api/cave-database").set(wmH)).body.length, caves.length);
  });

  test("a new cave must be in a real state and county", async () => {
    const h = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    const make = (cave) => request(app).post("/api/save-cave-database").set(h).send({ action: "createNew", cave });
    assert.equal((await make({ state: "FL", county: "../", name: "Bad county" })).status, 400);
    assert.equal((await make({ state: "ZZ", county: "AL", name: "Bad state" })).status, 400);
    assert.equal((await make({ state: { $ne: 1 }, county: "AL", name: "Not text" })).status, 400);
    assert.equal((await request(app).post("/api/save-cave-database").set(h).send({ action: "createNew", cave: "text" })).status, 400);
  });

  test("moving a cave needs real coordinates and a text ID", async () => {
    const h = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    const id = (await request(app).get("/api/cave-database").set(h)).body[0].id;
    const move = (body) => request(app).post("/api/update-cave-location").set(h).send(body);
    assert.equal((await move({ id, latitude: 999, longitude: -82 })).status, 400);
    assert.equal((await move({ id, latitude: "29.1; DROP", longitude: -82 })).status, 400);
    assert.equal((await move({ id: { length: 1 }, latitude: 29, longitude: -82 })).status, 400);
  });

  test("addresses are matched exactly, so odd capitals can't slip past the per-address rules", async () => {
    assert.equal((await request(app).get("/API/users")).status, 404);
    assert.equal((await request(app).get("/Api/Cave-Database")).status, 404);
    assert.equal((await request(app).get("/api/users")).status, 401);
  });

  test("broken request bodies get a plain 400, and browsers are told to keep device features off", async () => {
    const res = await request(app).post("/api/login").set("Content-Type", "application/json").send('{"username": ');
    assert.equal(res.status, 400);
    assert.ok(!JSON.stringify(res.body).includes("JSON"), "no parser details in the reply");
    const page = await request(app).get("/portal");
    assert.match(page.headers["permissions-policy"], /camera=\(\)/);
    assert.equal(page.headers["cross-origin-resource-policy"], "same-origin");
  });

  test("the web-server rules hide the app's own files but none of the site's pages", () => {
    const guard = require("../lib/app-root-guard");
    const rules = [...guard.BLOCK.matchAll(/RedirectMatch 404 "(.+)"/g)].map((m) => new RegExp(m[1].replace(/\\\\/g, "\\")));
    assert.equal(rules.length, 4);
    const hidden = (url) => rules.some((r) => r.test(url));
    for (const url of ["/.env", "/.git/config", "/.htaccess", "/data/users.json", "/data", "/server.js", "/lib/data-crypto.js", "/package.json", "/package-lock.json", "/pending-submissions.json", "/httpdocs/cave-pictures/a.jpg", "/httpdocs/portal.html", "/node_modules/express/index.js", "/views/x.html", "/config/states.json", "/scripts/diagnose.js", "/sub/.hidden"]) {
      assert.ok(hidden(url), `${url} should be hidden`);
    }
    for (const url of ["/", "/portal", "/api/login", "/api/cave-database", "/js/vendor/leaflet.js", "/css/site.css", "/cave-pictures/a.jpg", "/cave-maps/a.pdf", "/.well-known/security.txt", "/database", "/libraries", "/server.json", "/fcks-logo.png", "/get-narrative"]) {
      assert.ok(!hidden(url), `${url} should stay reachable`);
    }
    // Other rules in the file are kept, and the block is never doubled
    const merged = guard.withBlock("ProxyPass / http://127.0.0.1:3000/\n");
    assert.ok(merged.startsWith(guard.BLOCK) && merged.includes("ProxyPass /"));
    assert.equal(guard.withBlock(merged), merged);
    assert.equal(guard.withBlock(""), guard.BLOCK);
  });

  test("a damaged encrypted value is refused rather than half-trusted", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "lib", "data-crypto.js"), "utf8");
    assert.equal((src.match(/createDecipheriv\(/g) || []).length, (src.match(/authTagLength: 16/g) || []).length);
  });

  test("the app listens only on this machine unless told otherwise", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
    assert.ok(src.includes('app.listen(PORT, process.env.HOST || "127.0.0.1"'));
  });

  test("probing for files and attacking the page's own requests bring up the lockout screen", async () => {
    const probe = await request(app).get("/wp-login.php").set("Accept", "text/html").set("X-Forwarded-For", "198.51.100.140");
    assert.equal(probe.status, 403);
    assert.match(probe.text, /<body data-mode="attack"/);
    assert.match(probe.text, /data-mode="attack"/);
    const env = await request(app).get("/.env").set("Accept", "text/html").set("X-Forwarded-For", "198.51.100.141");
    assert.equal(env.status, 403);
    const api = await request(app).get("/api/site-status?x=<script>alert(1)</script>").set("X-Forwarded-For", "198.51.100.142");
    assert.equal(api.status, 403);
    assert.equal(api.body.lockout, "attack");
    // ...but never for an ordinary visit
    const plain = await request(app).get("/api/site-status").set("X-Forwarded-For", "198.51.100.143");
    assert.equal(plain.status, 200);
    const src = portalSource();
    assert.ok(src.includes('body.lockout === "attack"') && src.includes("endedForWrongPasswords"));
  });
});

describe("tip pop-ups", () => {
  test("each account keeps its own tip setting and the tips it has read", async () => {
    await seedUser({ username: "tipreader", password: "TipReader123!", role: "member" });
    const h = { Authorization: `Bearer ${await login("tipreader", "TipReader123!")}` };
    assert.equal((await request(app).get("/api/tips-preferences")).status, 401);
    assert.deepEqual((await request(app).get("/api/tips-preferences").set(h)).body, { enabled: true, seen: [], helper: "sallie" });

    let res = await request(app).post("/api/tips-preferences").set(h).send({ seen: ["welcome", "map-3d"] });
    assert.deepEqual(res.body, { enabled: true, seen: ["welcome", "map-3d"], helper: "sallie" });
    res = await request(app).post("/api/tips-preferences").set(h).send({ seen: ["map-3d"] });
    assert.deepEqual(res.body.seen, ["welcome", "map-3d"], "no duplicates");
    assert.equal((await request(app).post("/api/tips-preferences").set(h).send({ seen: ["<script>"] })).status, 400);
    assert.equal((await request(app).post("/api/tips-preferences").set(h).send({ enabled: "no" })).status, 400);

    res = await request(app).post("/api/tips-preferences").set(h).send({ enabled: false });
    assert.deepEqual(res.body, { enabled: false, seen: ["welcome", "map-3d"], helper: "sallie" });
    res = await request(app).post("/api/tips-preferences").set(h).send({ enabled: true });
    assert.deepEqual(res.body, { enabled: true, seen: [], helper: "sallie" }, "turning tips back on shows them all again");
  });

  test("each account chooses Sallie or Clippy, and keeps the tips it has read", async () => {
    await seedUser({ username: "salfan", password: "SalFan12345!", role: "member" });
    const h = { Authorization: `Bearer ${await login("salfan", "SalFan12345!")}` };
    await request(app).post("/api/tips-preferences").set(h).send({ seen: ["welcome"] });
    let res = await request(app).post("/api/tips-preferences").set(h).send({ helper: "clippy" });
    assert.deepEqual(res.body, { enabled: true, seen: ["welcome"], helper: "clippy" });
    assert.equal((await request(app).get("/api/tips-preferences").set(h)).body.helper, "clippy");
    assert.equal((await request(app).post("/api/tips-preferences").set(h).send({ helper: "bob" })).status, 400);
    res = await request(app).post("/api/tips-preferences").set(h).send({ enabled: false });
    assert.equal(res.body.helper, "clippy", "turning tips off keeps the choice");
    res = await request(app).post("/api/tips-preferences").set(h).send({ seen: ["map-3d"] });
    assert.equal(res.body.helper, "clippy", "reading a tip keeps the choice");
  });

  test("Sallie is the default, even for accounts saved with Clippy before anyone could choose", async () => {
    await seedUser({ username: "oldtips", password: "OldTips12345!", role: "member", extra: { tipsPreferences: { enabled: true, seen: ["welcome"], helper: "clippy" } } });
    const h = { Authorization: `Bearer ${await login("oldtips", "OldTips12345!")}` };
    assert.deepEqual((await request(app).get("/api/tips-preferences").set(h)).body, { enabled: true, seen: ["welcome"], helper: "sallie" });
  });
});

describe("web server firewall", () => {
  // Plesk's ModSecurity (Comodo rule 243420) refuses any request carrying an
  // empty header, which blocked sign-up. The page sent an empty X-CSRF-Token
  // that the server never read.
  test("the page sends no empty X-CSRF-Token header", () => {
    const page = portalSource();
    assert.ok(!/X-CSRF-Token|getCSRFToken/.test(page));
  });
});

describe("bot and scraping prevention", () => {
  const guard = require("../lib/scrape-guard");
  const BROWSER = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

  test("robots.txt keeps crawlers out of everything but the front page, and AI crawlers out altogether", async () => {
    const res = await request(app).get("/robots.txt").set("User-Agent", "GPTBot/1.0");
    assert.equal(res.status, 200, "even a refused crawler can read the rules");
    assert.match(res.headers["content-type"], /text\/plain/);
    assert.match(res.text, /User-agent: GPTBot[\s\S]*?Disallow: \/\n/);
    assert.match(res.text, /User-agent: \*\nAllow: \/\$\nAllow: \/fcks-logo\.png\nAllow: \/favicon\.ico\nDisallow: \/\n/);
  });

  test("every reply tells search engines not to index or archive it", async () => {
    const api = await request(app).get("/api/site-status");
    assert.match(api.headers["x-robots-tag"], /noindex/);
    assert.match(api.headers["x-robots-tag"], /noai/);
    const front = await request(app).get("/");
    assert.doesNotMatch(front.headers["x-robots-tag"], /noindex/, "the front page can still be found by name");
    assert.match(front.headers["x-robots-tag"], /noarchive/);
  });

  test("AI and data crawlers are refused everywhere; scripts everywhere but the front page and status check", async () => {
    for (const ua of ["Mozilla/5.0 AppleWebKit/537.36 (compatible; GPTBot/1.2; +https://openai.com/gptbot)", "CCBot/2.0 (https://commoncrawl.org/faq/)", "Mozilla/5.0 (compatible; ClaudeBot/1.0)", "Mozilla/5.0 (compatible; Bytespider; spider-feedback@bytedance.com)", "Mozilla/5.0 (compatible; AhrefsBot/7.0)", "Scrapy/2.11 (+https://scrapy.org)"]) {
      assert.equal((await request(app).get("/").set("User-Agent", ua)).status, 403, ua);
      assert.equal((await request(app).get("/api/site-status").set("User-Agent", ua)).status, 403, ua);
    }
    for (const ua of ["python-requests/2.32.3", "curl/8.5.0", "Go-http-client/2.0", "Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/131.0"]) {
      assert.equal((await request(app).post("/api/login").set("User-Agent", ua).send({ username: "x", password: "y" })).status, 403, ua);
      assert.equal((await request(app).get("/portal").set("User-Agent", ua)).status, 403, ua);
      assert.equal((await request(app).get("/api/site-status").set("User-Agent", ua)).status, 200, `${ua} may check the site is up`);
      assert.notEqual(guard.automatedKind(ua, "/api/dues/run-reminders"), "script", `${ua}: Plesk's scheduled task can run the dues reminders`);
    }
    // Browsers, search engines and chat apps' link previews are untouched
    for (const ua of [BROWSER, "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)", "facebookexternalhit/1.1", "Slackbot-LinkExpanding 1.0", "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1", ""]) {
      assert.equal(guard.automatedKind(ua, "/portal"), null, ua);
    }
    assert.equal((await request(app).get("/").set("User-Agent", BROWSER)).status, 200);
  });

  test("the hidden trap link is in the page, and following it gets an unknown address refused", async () => {
    const page = fs.readFileSync(path.join(__dirname, "..", "views", "portal.html"), "utf8");
    assert.ok(page.includes(`<a href="${guard.TRAP_PATH}"`) && guard.ROBOTS_TXT.includes("Disallow: /\n"));
    const from = { "X-Forwarded-For": "198.51.100.200", "User-Agent": BROWSER };
    assert.equal((await request(app).get("/api/site-status").set(from)).status, 200);
    const trap = await request(app).get(guard.TRAP_PATH).set(from).set("Accept", "text/html");
    assert.equal(trap.status, 403);
    assert.match(trap.text, /<body data-mode=/);
    const after = await request(app).get("/api/site-status").set(from);
    assert.equal(after.status, 403);
    assert.equal(after.body.lockout, "attack");
    assert.equal((await request(app).get("/").set(from).set("Accept", "text/html")).status, 403);
    // Other visitors are unaffected, and the block ends
    assert.equal((await request(app).get("/api/site-status").set("X-Forwarded-For", "198.51.100.201")).status, 200);
    app.locals.blockedAddresses.clear();
    assert.equal((await request(app).get("/api/site-status").set(from)).status, 200);
  });

  test("decoys: named in robots.txt and the page's source, they hand out fake secrets and refuse the address", async () => {
    const decoys = require("../lib/decoys");
    const robots = (await request(app).get("/robots.txt")).text;
    assert.ok(robots.includes(`Disallow: ${decoys.ADMIN_PANEL}/`) && robots.includes(`Disallow: ${decoys.ADMIN_API}/`));
    const page = (await request(app).get("/").set("User-Agent", BROWSER)).text;
    assert.ok(page.includes(decoys.PAGE_BAIT), "the bait comment is in the page");
    assert.equal((page.match(/<!--/g) || []).length, 1, "and it's the only comment: the others explain how the site works");
    assert.ok(page.includes(`<a href="${guard.TRAP_PATH}"`), "the trap link is still there");
    assert.equal((await request(app).get("/portal.html").set("User-Agent", BROWSER)).text, page, "the file's own address sends the same");
    const c = app.locals.decoyCanaries();
    assert.match(c.apiKey, /^fcks_live_sk_[0-9a-f]{40}$/);

    const from = { "X-Forwarded-For": "198.51.100.220", "User-Agent": BROWSER };
    const cfg = await request(app).get(`${decoys.ADMIN_API}/config`).set(from);
    assert.equal(cfg.status, 200);
    assert.equal(cfg.body.auth.apiKey, c.apiKey, "the fake key is handed out");
    const after = await request(app).get("/api/site-status").set(from);
    assert.equal(after.status, 403, "then the address is refused");
    app.locals.blockedAddresses.clear();

    // a program asking for /.env gets a fake one (a browser gets the lockout screen)
    const env = await request(app).get("/.env").set({ "X-Forwarded-For": "198.51.100.221", "User-Agent": BROWSER });
    assert.equal(env.status, 200);
    assert.ok(env.text.includes(`ADMIN_PASSWORD=${c.password}`));
    assert.equal((await request(app).get("/.env").set({ "X-Forwarded-For": "198.51.100.222", "User-Agent": BROWSER, Accept: "text/html" })).status, 403);
    app.locals.blockedAddresses.clear();
  });

  test("decoy settings APIs newer scanners try; no real address is ever a decoy; one log entry per visit", async () => {
    const decoys = require("../lib/decoys");
    const router = app.router || app._router;
    const real = router.stack.filter((l) => l.route).flatMap((l) => [].concat(l.route.path)).filter((p) => typeof p === "string");
    assert.ok(real.length > 100);
    for (const p of real) assert.equal(decoys.isDecoyPath(p), null, `${p} is a real address`);
    const c = app.locals.decoyCanaries();
    const ip = "198.51.100.225";
    const res = await request(app).get("/api/config.json").set({ "X-Forwarded-For": ip, "User-Agent": BROWSER });
    assert.equal(res.status, 200);
    assert.equal(res.body.apiKey, c.apiKey);
    await new Promise((r) => setTimeout(r, 50));
    const wm = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    const g = (await request(app).get("/api/security-alerts").set(wm)).body.groups.find((x) => x.ip === ip);
    assert.equal(g.count, 1, "logged once, as a decoy, not also as a probe");
    app.locals.blockedAddresses.clear();
  });

  test("a fake secret sent back, from any address, is caught and emailed about", async () => {
    const c = app.locals.decoyCanaries();
    const from = { "X-Forwarded-For": "198.51.100.230", "User-Agent": BROWSER };
    const used = await request(app).get("/api/cave-database").set({ ...from, "X-API-Key": c.apiKey });
    assert.equal(used.status, 403);
    assert.equal(used.body.lockout, "attack");
    assert.equal((await request(app).get("/api/site-status").set(from)).status, 403, "the address is refused");
    // typed into the real login
    const other = { "X-Forwarded-For": "198.51.100.231", "User-Agent": BROWSER };
    assert.equal((await request(app).post("/api/login").set(other).send({ username: "fcks-admin", password: c.password })).status, 401);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal((await request(app).get("/api/site-status").set(other)).status, 403);
    const wm = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    const groups = (await request(app).get("/api/security-alerts").set(wm)).body.groups;
    for (const ip of ["198.51.100.230", "198.51.100.231"]) {
      const g = groups.find((x) => x.ip === ip);
      assert.ok(g && g.categories.canary, ip);
    }
    const ev = groups.find((x) => x.ip === "198.51.100.231").events.find((e) => e.categories.includes("canary"));
    assert.equal(ev.urgent, true);
    assert.ok(!JSON.stringify(groups).includes(c.password), "the log never repeats the secret");
    app.locals.blockedAddresses.clear();
  });

  test("a signed-in member who follows the trap isn't blocked by address, but is scored", async () => {
    await seedUser({ username: "trapmember", password: "TrapMemberPass123!", role: "member" });
    const from = { "X-Forwarded-For": "198.51.100.210" };
    const wm = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    await request(app).post("/api/site-config").set(wm).send({ autoRestrictEnabled: true, autoRestrictMinutes: 60 });
    const token = (await request(app).post("/api/login").set(from).send({ username: "trapmember", password: "TrapMemberPass123!" })).body.token;
    const h = { ...from, Authorization: `Bearer ${token}` };
    assert.equal((await request(app).get(guard.TRAP_PATH).set(h)).status, 403);
    assert.equal((await request(app).get("/api/cave-database").set(h)).status, 200, "once could be curiosity");
    assert.equal((await request(app).get(guard.TRAP_PATH).set(h)).status, 403);
    const restricted = await request(app).get("/api/cave-database").set(h);
    assert.equal(restricted.status, 403, "twice restricts the account");
    await request(app).post("/api/site-config").set(wm).send({ autoRestrictEnabled: false });
  });

  test("counting different items per account: repeats are free, the limit holds for the hour and the day", () => {
    const watch = new guard.BulkWatch({ perHour: 3, perDay: 5 });
    const t0 = 1_000_000_000_000;
    for (const item of ["a", "b", "c", "a", "b", "a"]) assert.equal(watch.take("ann", item, { now: t0 }).allowed, true);
    const refused = watch.take("ann", "d", { now: t0 + 1000 });
    assert.deepEqual([refused.allowed, refused.firstRefusal, refused.window], [false, true, "hour"]);
    assert.equal(watch.take("ann", "e", { now: t0 + 2000 }).firstRefusal, false, "reported once");
    assert.equal(watch.take("ann", "a", { now: t0 + 3000 }).allowed, true, "things already open still open");
    assert.equal(watch.take("bob", "d", { now: t0 + 1000 }).allowed, true, "other accounts are separate");
    assert.equal(watch.take("staff", "x4", { now: t0, scale: 5 }).allowed, true);
    const hour = 60 * 60 * 1000;
    assert.equal(watch.take("ann", "d", { now: t0 + hour + 1 }).allowed, true);
    assert.equal(watch.take("ann", "e", { now: t0 + hour + 2 }).allowed, true);
    const daily = watch.take("ann", "f", { now: t0 + hour + 3 });
    assert.deepEqual([daily.allowed, daily.window], [false, "day"]);
    assert.equal(watch.take("ann", "f", { now: t0 + 25 * hour }).allowed, true, "a day later it starts again");
  });

  test("an account opening hundreds of different narratives is stopped; staff have more room", async () => {
    await seedUser({ username: "bulkreader", password: "BulkReaderPass123!", role: "member" });
    const h = { Authorization: `Bearer ${await login("bulkreader", "BulkReaderPass123!")}` };
    const watch = app.locals.bulkWatches.narratives;
    for (let i = 0; i < watch.perHour; i++) watch.take("bulkreader", `FAL${String(i).padStart(3, "0")}`);
    assert.equal((await request(app).get("/get-narrative?id=FAL000").set(h)).status, 200, "one already opened");
    const refused = await request(app).get("/get-narrative?id=FBA999").set(h);
    assert.equal(refused.status, 429);
    assert.match(refused.body.error, /narratives/);
    const wm = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    for (let i = 0; i < watch.perHour; i++) watch.take("webmaster1", `FAL${String(i).padStart(3, "0")}`);
    assert.equal((await request(app).get("/get-narrative?id=FBA999").set(wm)).status, 200);
    const log = await request(app).get("/api/security-events").set(wm);
    if (log.status === 200) assert.match(JSON.stringify(log.body), /scraper/);
  });
});

describe("speed: cached accounts and browser caching", () => {
  test("a change made to users.json outside the server is seen on the next request", async () => {
    await login("member1", MEMBER_PASSWORD);   // the accounts are now cached
    await seedUser({ username: "cachecheck1", password: MEMBER_PASSWORD, role: "member" });
    const token = await login("cachecheck1", MEMBER_PASSWORD);
    assert.ok(token);
  });

  test("changing what loadUsers returned doesn't change the cached accounts", async () => {
    const before = readUserList().find((u) => u.username === "member1");
    await request(app).post("/api/login").send({ username: "member1", password: "wrong-password-xyz" });
    await login("member1", MEMBER_PASSWORD);
    const after = readUserList().find((u) => u.username === "member1");
    assert.equal(after.loginAttempts, 0);
    assert.equal(after.passwordHash, before.passwordHash);
  });

  test("versioned scripts are cached for a year; pages and unversioned files are not", async () => {
    const v = await request(app).get("/js/water-scan.js?v=4");
    assert.equal(v.status, 200);
    assert.match(v.headers["cache-control"] || "", /max-age=31536000/);
    const vendor = await request(app).get("/js/vendor/leaflet-1.9.4/leaflet.js");
    assert.match(vendor.headers["cache-control"] || "", /immutable/);
    const plain = await request(app).get("/js/water-scan.js");
    assert.doesNotMatch(plain.headers["cache-control"] || "", /max-age=31536000/);
    const page = await request(app).get("/");
    assert.doesNotMatch(page.headers["cache-control"] || "", /max-age=31536000/);
  });
});

describe("members can correct or withdraw their own pending submissions", () => {
  const auth = (t) => ({ Authorization: `Bearer ${t}` });
  async function submitNewCave(token, name) {
    const res = await request(app).post("/api/pending-submissions").set(auth(token)).send({
      type: "new_cave", caveId: "F01MINE", county: "AL",
      proposedData: { name, county: "AL", type: "Land Cave", lat: 29.1, lng: -82.1 },
    });
    assert.equal(res.status, 200);
    return res.body.submission;
  }
  before(async () => {
    await seedUser({ username: "ownsubs2", password: MEMBER_PASSWORD, role: "member", allowedStates: ["FL"] });
  });

  test("the submitter sees it in their own list; nobody else does", async () => {
    const m1 = await login("member1", MEMBER_PASSWORD);
    const m2 = await login("ownsubs2", MEMBER_PASSWORD);
    const sub = await submitNewCave(m1, "Mine To See Cave");
    const mine = await request(app).get("/api/my-submissions").set(auth(m1));
    assert.equal(mine.status, 200);
    assert.ok(mine.body.some((s) => s.submissionId === sub.submissionId && s.status === "pending"));
    const theirs = await request(app).get("/api/my-submissions").set(auth(m2));
    assert.ok(!theirs.body.some((s) => s.submissionId === sub.submissionId));
  });

  test("only the submitter can edit or delete it - not another member, not even a webmaster", async () => {
    const m1 = await login("member1", MEMBER_PASSWORD);
    const m2 = await login("ownsubs2", MEMBER_PASSWORD);
    const wm = await login("webmaster1", WEBMASTER_PASSWORD);
    const sub = await submitNewCave(m1, "Not Yours Cave");
    const body = { county: "AL", caveName: "Hijacked", proposedData: { name: "Hijacked", county: "AL", type: "Land Cave", lat: 29.2, lng: -82.2 } };
    for (const t of [m2, wm]) {
      assert.equal((await request(app).put(`/api/my-submissions/${sub.submissionId}`).set(auth(t)).send(body)).status, 404);
      assert.equal((await request(app).delete(`/api/my-submissions/${sub.submissionId}`).set(auth(t))).status, 404);
    }
    const stored = JSON.parse(fs.readFileSync(process.env.SUBMISSIONS_FILE, "utf8")).find((s) => s.submissionId === sub.submissionId);
    assert.equal(stored.proposedData.name, "Not Yours Cave");
    assert.equal((await request(app).put(`/api/my-submissions/${sub.submissionId}`).send(body)).status, 401);
  });

  test("the submitter can correct it; the correction is checked like a new submission", async () => {
    const m1 = await login("member1", MEMBER_PASSWORD);
    const sub = await submitNewCave(m1, "Typo Cavv");
    const bad = await request(app).put(`/api/my-submissions/${sub.submissionId}`).set(auth(m1))
      .send({ county: "ZZ", proposedData: { name: "Typo Cave", county: "ZZ", lat: 29.1, lng: -82.1 } });
    assert.equal(bad.status, 400);
    const res = await request(app).put(`/api/my-submissions/${sub.submissionId}`).set(auth(m1))
      .send({ county: "AL", caveName: "Typo Cave", proposedData: { name: "Typo Cave", county: "AL", type: "Land Cave", lat: 29.15, lng: -82.15, notAField: "dropped" } });
    assert.equal(res.status, 200);
    const stored = JSON.parse(fs.readFileSync(process.env.SUBMISSIONS_FILE, "utf8")).find((s) => s.submissionId === sub.submissionId);
    assert.equal(stored.proposedData.name, "Typo Cave");
    assert.equal(stored.caveName, "Typo Cave");
    assert.equal(stored.proposedData.notAField, undefined);
    assert.equal(stored.status, "pending");
    assert.equal(stored.submittedBy, "member1");
    assert.equal(stored.revision, 1);
    assert.ok(stored.editedAt);
  });

  test("the submitter can delete it before review", async () => {
    const m1 = await login("member1", MEMBER_PASSWORD);
    const sub = await submitNewCave(m1, "Changed My Mind Cave");
    const res = await request(app).delete(`/api/my-submissions/${sub.submissionId}`).set(auth(m1));
    assert.equal(res.status, 200);
    const all = JSON.parse(fs.readFileSync(process.env.SUBMISSIONS_FILE, "utf8"));
    assert.ok(!all.some((s) => s.submissionId === sub.submissionId));
    assert.equal((await request(app).delete(`/api/my-submissions/${sub.submissionId}`).set(auth(m1))).status, 404);
  });

  test("once reviewed it can't be changed or deleted any more", async () => {
    const m1 = await login("member1", MEMBER_PASSWORD);
    const wm = await login("webmaster1", WEBMASTER_PASSWORD);
    const sub = await submitNewCave(m1, "Already Decided Cave");
    const rej = await request(app).patch(`/api/pending-submissions/${sub.submissionId}`).set(auth(wm)).send({ status: "rejected", rejectionReason: "duplicate" });
    assert.equal(rej.status, 200);
    const body = { county: "AL", proposedData: { name: "Sneaky", county: "AL", lat: 29.1, lng: -82.1 } };
    assert.equal((await request(app).put(`/api/my-submissions/${sub.submissionId}`).set(auth(m1)).send(body)).status, 409);
    assert.equal((await request(app).delete(`/api/my-submissions/${sub.submissionId}`).set(auth(m1))).status, 409);
    const mine = await request(app).get("/api/my-submissions").set(auth(m1));
    const listed = mine.body.find((s) => s.submissionId === sub.submissionId);
    assert.equal(listed.status, "rejected");
    assert.equal(listed.rejectionReason, "duplicate");
  });

  test("a reviewer can't approve a version the member changed after they opened it", async () => {
    const m1 = await login("member1", MEMBER_PASSWORD);
    const wm = await login("webmaster1", WEBMASTER_PASSWORD);
    const sub = await submitNewCave(m1, "Moving Target Cave");
    // the reviewer opened it at revision 0; then the member corrects it
    const put = await request(app).put(`/api/my-submissions/${sub.submissionId}`).set(auth(m1))
      .send({ county: "AL", proposedData: { name: "Moving Target Cave Fixed", county: "AL", type: "Land Cave", lat: 29.3, lng: -82.3 } });
    assert.equal(put.status, 200);
    const stale = await request(app).patch(`/api/pending-submissions/${sub.submissionId}`).set(auth(wm)).send({ status: "approved", revision: 0 });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.changedByMember, true);
    const fresh = await request(app).patch(`/api/pending-submissions/${sub.submissionId}`).set(auth(wm)).send({ status: "approved", revision: 1 });
    assert.equal(fresh.status, 200);
    const caves = await request(app).get("/api/cave-database").set(auth(wm));
    const list = Array.isArray(caves.body) ? caves.body : caves.body.caves || [];
    assert.ok(list.some((c) => c.name === "Moving Target Cave Fixed"), "the corrected version is what got approved");
  });
});

// Member numbers belong to the person (first + last name), not the account:
// the founder is #1 on every account, others count up from 2, and a number
// is kept through lapsed dues, deletion and rejoining.
describe("member numbers", () => {
  async function seedNamed(username, firstName, lastName, extra = {}) {
    const file = usersFilePath();
    const users = readUserList();
    users.push({
      id: `member-${username}`, username, email: `${username}@example.com`,
      passwordHash: await bcrypt.hash("NumberedPass123!", 4),
      firstName, lastName, fullName: `${firstName} ${lastName}`,
      role: "member", status: "active", allowedStates: ["FL"],
      created: new Date().toISOString(), lastLogin: null, loginAttempts: 0,
      isEmailVerified: true, loginIPs: [], ...extra,
    });
    fs.writeFileSync(file, JSON.stringify(users, null, 2));
  }
  const numberOf = async (username) => {
    const wm = await login("webmaster1", WEBMASTER_PASSWORD);
    const res = await request(app).get("/api/users").set("Authorization", `Bearer ${wm}`);
    assert.equal(res.status, 200);
    const list = Array.isArray(res.body) ? res.body : res.body.users;
    const u = list.find((x) => x.username === username);
    assert.ok(u, `${username} listed`);
    return u.memberNumber;
  };

  test("every account of the founder is #1, whatever its username", async () => {
    await seedNamed("founder-a", "Evan", "Robinson");
    await seedNamed("founder-b", "evan", "ROBINSON");
    assert.equal(await numberOf("founder-a"), 1);
    assert.equal(await numberOf("founder-b"), 1);
  });

  test("new people get the next number; the same name shares one", async () => {
    await seedNamed("num-first", "Ada", "Lovelace");
    const a = await numberOf("num-first");
    assert.ok(a > 1);
    await seedNamed("num-second", "Grace", "Hopper");
    assert.equal(await numberOf("num-second"), a + 1);
    await seedNamed("num-first-alt", "Ada", "Lovelace");
    assert.equal(await numberOf("num-first-alt"), a);
  });

  test("lapsed dues keep the number", async () => {
    await seedNamed("num-lapse", "Lapsed", "Member");
    const n = await numberOf("num-lapse");
    const wm = await login("webmaster1", WEBMASTER_PASSWORD);
    const off = await request(app).post("/api/toggle-user-status").set("Authorization", `Bearer ${wm}`).send({ username: "num-lapse", isActive: false });
    assert.equal(off.status, 200);
    assert.equal(await numberOf("num-lapse"), n);
  });

  test("a pending sign-up waits for its number until approved", async () => {
    await seedNamed("num-pending", "Pending", "Person", { status: "pending" });
    assert.equal(await numberOf("num-pending"), null);
    const wm = await login("webmaster1", WEBMASTER_PASSWORD);
    await request(app).post("/api/toggle-user-status").set("Authorization", `Bearer ${wm}`).send({ username: "num-pending", isActive: true });
    assert.ok((await numberOf("num-pending")) > 1);
  });

  test("someone who leaves and rejoins years later gets their old number back", async () => {
    await seedNamed("num-leaver", "Returning", "Caver");
    const n = await numberOf("num-leaver");
    const wm = await login("webmaster1", WEBMASTER_PASSWORD);
    const auth = { Authorization: `Bearer ${wm}` };
    const del = await request(app).delete("/api/delete-user").set(auth).send({ username: "num-leaver" });
    assert.equal(del.status, 200);
    await seedNamed("num-newcomer", "Brand", "New");
    await seedNamed("num-rejoined", "Returning", "Caver");
    assert.equal(await numberOf("num-rejoined"), n);
    assert.notEqual(await numberOf("num-newcomer"), n);
  });

  test("the login reply carries the member number", async () => {
    await seedNamed("num-login", "Login", "Shown");
    const res = await request(app).post("/api/login").send({ username: "num-login", password: "NumberedPass123!" });
    assert.equal(res.status, 200);
    assert.ok(res.body.memberNumber > 1);
  });

  test("sign-up requires an NSS number and keeps it", async () => {
    const body = { firstName: "Nss", lastName: "Required", username: "nss-required", email: "nss-required@example.com", password: "NssRequiredPass123!" };
    for (const nssNumber of [undefined, "", "abc", "12-34", "123456789"]) {
      const res = await request(app).post("/api/create-account").send({ ...body, nssNumber });
      assert.equal(res.status, 400, `NSS "${nssNumber}" refused`);
      assert.match(res.body.error, /NSS/);
    }
    const ok = await signUpConfirmed({ ...body, nssNumber: "NSS #071234" });
    assert.equal(ok.status, 200);
    const u = readUserList().find((x) => x.username === "nss-required");
    assert.equal(u.nssNumber, "71234");
  });

  test("an account with the same NSS number gets the same member number, whatever its name", async () => {
    await seedNamed("nss-one", "Robert", "Smithers", { nssNumber: "55501" });
    const n = await numberOf("nss-one");
    await seedNamed("nss-two", "Bob", "Smithers", { nssNumber: "55501" });
    assert.equal(await numberOf("nss-two"), n);
    // same name, different NSS number: a different person
    await seedNamed("nss-namesake", "Robert", "Smithers", { nssNumber: "55502" });
    assert.notEqual(await numberOf("nss-namesake"), n);
  });

  test("the founder's NSS number is #1", async () => {
    await seedNamed("founder-nss", "E", "R", { nssNumber: "63985" });
    assert.equal(await numberOf("founder-nss"), 1);
  });

  test("adding a matching NSS number later joins the person's accounts under the lower number", async () => {
    await seedNamed("nss-early", "Early", "Account", { nssNumber: "55601" });
    const low = await numberOf("nss-early");
    await seedNamed("nss-later", "Later", "Different");
    const high = await numberOf("nss-later");
    assert.ok(high > low);
    const wm = await login("webmaster1", WEBMASTER_PASSWORD);
    const res = await request(app).post("/api/users/nss-later/name").set("Authorization", `Bearer ${wm}`)
      .send({ firstName: "Later", lastName: "Different", nssNumber: "#55601" });
    assert.equal(res.status, 200);
    assert.equal(res.body.nssNumber, "55601");
    assert.equal(res.body.memberNumber, low);
    assert.equal(await numberOf("nss-later"), low);
    const bad = await request(app).post("/api/users/nss-later/name").set("Authorization", `Bearer ${wm}`)
      .send({ firstName: "Later", lastName: "Different", nssNumber: "nope" });
    assert.equal(bad.status, 400);
  });

  test("a returning member's sign-up shows their old number before approval", async () => {
    await seedNamed("nss-gone", "Gone", "Away", { nssNumber: "55701" });
    const n = await numberOf("nss-gone");
    const wm = await login("webmaster1", WEBMASTER_PASSWORD);
    await request(app).delete("/api/delete-user").set({ Authorization: `Bearer ${wm}` }).send({ username: "nss-gone" });
    await seedNamed("nss-back", "Gone", "Away-Married", { nssNumber: "55701", status: "pending" });
    const res = await request(app).get("/api/users").set("Authorization", `Bearer ${wm}`);
    const list = Array.isArray(res.body) ? res.body : res.body.users;
    const p = list.find((x) => x.username === "nss-back");
    assert.equal(p.memberNumber, null);
    assert.equal(p.returningMemberNumber, n);
    await request(app).post("/api/toggle-user-status").set("Authorization", `Bearer ${wm}`).send({ username: "nss-back", isActive: true });
    assert.equal(await numberOf("nss-back"), n);
  });

  test("a webmaster can change a number, after confirming their password", async () => {
    await seedNamed("num-twin", "Same", "Name");
    const wm = await login("webmaster1", WEBMASTER_PASSWORD);
    const h = { Authorization: `Bearer ${wm}` };
    const url = "/api/users/num-twin/member-number";
    const noReauth = await request(app).post(url).set(h).send({ number: "new" });
    if (noReauth.status === 401) {
      assert.equal(noReauth.body.reauthRequired, true);
      assert.equal((await request(app).post("/api/reauth").set(h).send({ password: WEBMASTER_PASSWORD })).status, 200);
    }
    const before = await numberOf("num-twin");
    const fresh = await request(app).post(url).set(h).send({ number: "new" });
    assert.equal(fresh.status, 200);
    assert.ok(fresh.body.memberNumber > before);
    assert.equal(await numberOf("num-twin"), fresh.body.memberNumber);
    assert.equal((await request(app).post(url).set(h).send({ number: 999999 })).status, 400);
    assert.equal((await request(app).post(url).set(h).send({ number: 0 })).status, 400);
    const back = await request(app).post(url).set(h).send({ number: before });
    assert.equal(back.status, 200);
    assert.equal(await numberOf("num-twin"), before);
    const member = await login("member1", MEMBER_PASSWORD);
    assert.equal((await request(app).post(url).set({ Authorization: `Bearer ${member}` }).send({ number: "new" })).status, 403);
  });
});

describe("member votes and meetings", () => {
  const future = (h) => new Date(Date.now() + h * 3600000).toISOString();

  test("a webmaster sets up a secret vote; members vote once; the tab shows only while it's on", async () => {
    const member = { Authorization: `Bearer ${await login("member1", MEMBER_PASSWORD)}` };
    const webmaster = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    let sum = await request(app).get("/api/civic/summary").set(member);
    assert.equal(sum.body.showVotes, false);
    assert.equal((await request(app).post("/api/votes").set(member).send({})).status, 403);

    const made = await request(app).post("/api/votes").set(webmaster).send({
      title: "Adopt the new logo?", options: ["Yes", "No"], eligibility: "all",
      opensAt: new Date(Date.now() - 60000).toISOString(), closesAt: future(48),
    });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const id = made.body.vote.id;
    sum = await request(app).get("/api/civic/summary").set(member);
    assert.equal(sum.body.showVotes, true);
    assert.equal(sum.body.votesNeedingMe, 1);

    const list = await request(app).get("/api/votes").set(member);
    const v = list.body.votes.find((x) => x.id === id);
    assert.equal(v.canVote, true);
    const yes = v.options.find((o) => o.text === "Yes").id;
    assert.equal((await request(app).post(`/api/votes/${id}/ballot`).set(member).send({ choice: yes })).status, 200);
    assert.equal((await request(app).post(`/api/votes/${id}/ballot`).set(member).send({ choice: yes })).status, 409);
    const wm = await request(app).get("/api/votes").set(webmaster);
    const mv = wm.body.all.find((x) => x.id === id);
    assert.equal(mv.turnout, 1);
    assert.equal(mv.results, undefined, "totals hidden while open");
    // the webmaster's own ballot isn't in the staff log
    const wy = wm.body.votes.find((x) => x.id === id).options[0].id;
    assert.equal((await request(app).post(`/api/votes/${id}/ballot`).set(webmaster).send({ choice: wy })).status, 200);
    const staff = JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR, "staff-activity.json"), "utf8"));
    assert.ok(!staff.some((e) => e.path.endsWith("/ballot")));
    // the file links no account to a choice
    const saved = JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR, "votes.json"), "utf8")).find((x) => x.id === id);
    assert.deepEqual(Object.keys(saved.tally).sort(), [wy, yes].sort().filter((x, i, a) => a.indexOf(x) === i));
    assert.deepEqual(saved.voters, ["member1", "webmaster1"]);

    assert.equal((await request(app).patch(`/api/votes/${id}`).set(webmaster).send({ action: "close" })).status, 200);
    const done = (await request(app).get("/api/votes").set(member)).body.votes.find((x) => x.id === id);
    assert.equal(done.state, "closed");
    assert.equal(done.results.ballots, 2);
    assert.equal((await request(app).delete(`/api/votes/${id}`).set(webmaster)).status, 200);
  });

  test("dues-only votes turn away members without paid dues", async () => {
    const member = { Authorization: `Bearer ${await login("member1", MEMBER_PASSWORD)}` };
    const webmaster = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    const made = await request(app).post("/api/votes").set(webmaster).send({
      title: "Dues-paid only", options: ["A", "B"], eligibility: "dues",
      opensAt: new Date(Date.now() - 60000).toISOString(), closesAt: future(2),
    });
    const id = made.body.vote.id;
    const v = (await request(app).get("/api/votes").set(member)).body.votes.find((x) => x.id === id);
    assert.equal(v.canVote, false);
    assert.match(v.reason, /dues/);
    assert.equal((await request(app).post(`/api/votes/${id}/ballot`).set(member).send({ choice: v.options[0].id })).status, 403);
    await request(app).delete(`/api/votes/${id}`).set(webmaster);
  });

  test("meetings: announce with a Jitsi room, link shown only near the start, calendar file", async () => {
    const member = { Authorization: `Bearer ${await login("member1", MEMBER_PASSWORD)}` };
    const webmaster = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    const made = await request(app).post("/api/meetings").set(webmaster).send({ title: "Spring meeting", startsAt: future(72), durationMinutes: 90, location: "Ocala", video: "jitsi" });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.match(made.body.meeting.videoLink, /^https:\/\/meet\.jit\.si\/FCKS-/);
    const id = made.body.meeting.id;
    assert.equal((await request(app).get("/api/civic/summary").set(member)).body.showMeetings, true);
    const mine = (await request(app).get("/api/meetings").set(member)).body.meetings.find((x) => x.id === id);
    assert.equal(mine.videoLink, undefined, "room link not handed out days early");
    const ics = await request(app).get(`/api/meetings/${id}/calendar.ics`).set(member);
    assert.equal(ics.status, 200);
    assert.match(ics.text, /BEGIN:VEVENT[\s\S]*SUMMARY:Spring meeting[\s\S]*LOCATION:Ocala/);
    assert.equal((await request(app).post("/api/meetings").set(member).send({ title: "x" })).status, 403);
    assert.equal((await request(app).delete(`/api/meetings/${id}`).set(webmaster)).status, 200);
    assert.equal((await request(app).get("/api/civic/summary").set(member)).body.showMeetings, false);
  });
});

describe("vote and meeting announcements", () => {
  test("listed until acknowledged; the acknowledgement and today's date are saved per member", async () => {
    const member = { Authorization: `Bearer ${await login("member1", MEMBER_PASSWORD)}` };
    const webmaster = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    const m = (await request(app).post("/api/meetings").set(webmaster).send({ title: "Board meeting", startsAt: new Date(Date.now() + 3 * 86400000).toISOString(), location: "Ocala" })).body.meeting;
    const v = (await request(app).post("/api/votes").set(webmaster).send({ title: "Next trip", options: ["Lake", "Coast"], eligibility: "all", opensAt: new Date(Date.now() + 86400000).toISOString(), closesAt: new Date(Date.now() + 5 * 86400000).toISOString() })).body.vote;
    let items = (await request(app).get("/api/civic/notices").set(member)).body.items;
    const mi = items.find((i) => i.key === "meeting:" + m.id), vi = items.find((i) => i.key === "vote:" + v.id);
    assert.equal(mi.ackAt, null);
    assert.equal(vi.state, "scheduled");
    assert.equal((await request(app).post("/api/civic/notices/ack").set(member).send({ key: "meeting:" + m.id, today: "2026-12-09" })).status, 200);
    assert.equal((await request(app).post("/api/civic/notices/ack").set(member).send({ key: "meeting:nope", today: "2026-12-09" })).status, 404);
    assert.equal((await request(app).post("/api/civic/notices/ack").set(member).send({ key: "meeting:" + m.id, today: "soon" })).status, 400);
    items = (await request(app).get("/api/civic/notices").set(member)).body.items;
    const after = items.find((i) => i.key === "meeting:" + m.id);
    assert.ok(after.ackAt);
    assert.equal(after.remindedOn, "2026-12-09");
    // another member hasn't acknowledged it
    const wi = (await request(app).get("/api/civic/notices").set(webmaster)).body.items.find((i) => i.key === "meeting:" + m.id);
    assert.equal(wi.ackAt, null);
    // a cancelled meeting is no longer announced
    await request(app).patch(`/api/meetings/${m.id}`).set(webmaster).send({ action: "cancel" });
    items = (await request(app).get("/api/civic/notices").set(member)).body.items;
    assert.ok(!items.some((i) => i.key === "meeting:" + m.id));
    await request(app).delete(`/api/meetings/${m.id}`).set(webmaster);
    await request(app).delete(`/api/votes/${v.id}`).set(webmaster);
  });
});

describe("meeting reminder emails", () => {
  test("sent once, the day before, from 9 AM Eastern; again if the meeting moves", async () => {
    const webmaster = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    const start = "2030-03-12T23:00:00Z"; // 7 PM Eastern on March 12
    const m = (await request(app).post("/api/meetings").set(webmaster).send({ title: "Reminder test", startsAt: start, location: "Ocala" })).body.meeting;
    const file = path.join(process.env.DATA_DIR, "meetings.json");
    const flag = () => JSON.parse(fs.readFileSync(file, "utf8")).find((x) => x.id === m.id).dayBeforeReminderFor;
    assert.equal((await app.runMeetingReminders(Date.parse("2030-03-11T12:00:00Z"))).meetings, 0, "7 AM Eastern: too early"); // EDT from Mar 10
    assert.equal((await app.runMeetingReminders(Date.parse("2030-03-10T18:00:00Z"))).meetings, 0, "two days before");
    const r = await app.runMeetingReminders(Date.parse("2030-03-11T14:00:00Z"));
    assert.equal(r.meetings, 1);
    assert.ok(r.sent > 0);
    assert.equal(flag(), new Date(start).toISOString());
    assert.equal((await app.runMeetingReminders(Date.parse("2030-03-11T20:00:00Z"))).meetings, 0, "only once");
    await request(app).patch(`/api/meetings/${m.id}`).set(webmaster).send({ startsAt: "2030-03-14T23:00:00Z" });
    assert.equal(flag(), undefined);
    assert.equal((await app.runMeetingReminders(Date.parse("2030-03-13T14:00:00Z"))).meetings, 1);
    await request(app).delete(`/api/meetings/${m.id}`).set(webmaster);
  });
});

describe("NSS membership verification", () => {
  let wm;
  before(async () => {
    wm = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    await seedUser({ username: "nss-member", password: MEMBER_PASSWORD, role: "member", extra: { firstName: "Nora", lastName: "Spelunk", nssNumber: "54321" } });
  });

  test("a webmaster records a check and it shows in the list", async () => {
    let list = await request(app).get("/api/nss-verify").set(wm);
    assert.equal(list.status, 200);
    let m = list.body.members.find((x) => x.username === "nss-member");
    assert.equal(m.nss.needsCheck, true);
    assert.equal(m.nss.reason, "Never checked");
    assert.equal(list.body.canEditLink, true);
    const res = await request(app).post("/api/nss-verify/nss-member").set(wm).send({ state: "active", expires: "2099-01-31" });
    assert.equal(res.status, 200);
    assert.equal(res.body.nss.needsCheck, false);
    list = await request(app).get("/api/nss-verify").set(wm);
    m = list.body.members.find((x) => x.username === "nss-member");
    assert.equal(m.nss.state, "active");
    assert.equal(m.nss.by, "webmaster1");
    assert.equal((await request(app).post("/api/nss-verify/nss-member").set(wm).send({ state: "clear" })).body.nss.reason, "Never checked");
  });

  test("members can't see or change it; only webmasters change the link", async () => {
    const t = { Authorization: `Bearer ${await login("nss-member", MEMBER_PASSWORD)}` };
    assert.equal((await request(app).get("/api/nss-verify").set(t)).status, 403);
    assert.equal((await request(app).post("/api/nss-verify/nss-member").set(t).send({ state: "active" })).status, 403);
    assert.equal((await request(app).post("/api/nss-verify-settings").set(t).send({ directoryUrl: "https://example.com/" })).status, 403);
    assert.equal((await request(app).post("/api/nss-verify-settings").set(wm).send({ directoryUrl: "http://caves.org/" })).status, 400);
    const ok = await request(app).post("/api/nss-verify-settings").set(wm).send({ directoryUrl: "https://caves.org/directory" });
    assert.equal(ok.body.directoryUrl, "https://caves.org/directory");
    assert.equal((await request(app).get("/api/nss-verify").set(wm)).body.directoryUrl, "https://caves.org/directory");
  });
});

// A page script that doesn't parse stops everything in it from working
// (an unescaped quote in tips.js once did), so every one is checked here
describe("page scripts parse", () => {
  const vm = require("vm");
  const dir = path.join(__dirname, "..", "httpdocs", "js");
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".js"))) {
    test(f, () => {
      assert.doesNotThrow(() => new vm.Script(fs.readFileSync(path.join(dir, f), "utf8"), { filename: f }));
    });
  }
});

describe("filling in geology and owner from the map (webmaster)", () => {
  const caveFile = () => path.join(process.env.DATA_DIR, "cave-database.json");
  // one polygon over all of Florida, as each service would answer
  const fakeService = (props, renderer) => async (url) => ({ ok: true, status: 200, text: async () => JSON.stringify(url.includes("/query?")
    ? { type: "FeatureCollection", features: [{ type: "Feature", properties: props,
      geometry: { type: "Polygon", coordinates: [[[-88, 24], [-79, 24], [-79, 31.5], [-88, 31.5], [-88, 24]]] } }] }
    : { geometryType: "esriGeometryPolygon", drawingInfo: { renderer } }) });

  test("geology: members can't check; the check suggests, and applying sets only the picked caves", async () => {
    await app.locals.refreshMapLayerCopy("geology", fakeService({ name: "Ocala Limestone", genericSym: "To" }, { type: "simple", symbol: {} }));
    const member = { Authorization: `Bearer ${await login("member1", MEMBER_PASSWORD)}` };
    assert.equal((await request(app).post("/api/caves/geology-check").set(member).send({})).status, 403);
    const wm = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    const res = await request(app).post("/api/caves/geology-check").set(wm).send({});
    assert.equal(res.status, 200);
    const located = res.body.rows.filter((r) => r.status !== "noLocation" && r.status !== "unmapped");
    assert.ok(located.length > 0);
    assert.ok(located.every((r) => r.suggested === "OC" && r.unit === "Ocala Limestone"));

    assert.equal((await request(app).post("/api/caves/geology-apply").set(wm).send({ changes: [{ id: located[0].id, geology: "XX" }] })).status, 400, "only real codes");
    const target = located.find((r) => r.current !== "OC");
    if (!target) return;
    const applied = await request(app).post("/api/caves/geology-apply").set(wm).send({ changes: [{ id: target.id, geology: "OC" }] });
    assert.equal(applied.status, 200);
    assert.equal(applied.body.changed, 1);
    assert.ok(applied.body.undoTo);
    const caves = JSON.parse(fs.readFileSync(caveFile(), "utf8"));
    assert.equal(caves.find((c) => c.id === target.id).geology, "OC");
  });

  test("owner: the text is worked out on the server from the conservation land, not taken from the page", async () => {
    await app.locals.refreshMapLayerCopy("lands", fakeService(
      { MANAME: "Test Springs State Park", MATYPE2: "State", MANAGING_A: "Test Parks Division", OWNER: "Test Trust", MA_WEBSITE: "https://parks.example/" }, { type: "simple", symbol: {} }));
    const wm = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    const res = await request(app).post("/api/caves/owner-check").set(wm).send({});
    assert.equal(res.status, 200);
    const row = res.body.rows.find((r) => r.status === "fill" || r.status === "differs");
    assert.ok(row);
    const text = "Test Springs State Park (State land, managed by Test Parks Division; owner: Test Trust)";
    assert.equal(row.suggested, text);
    const applied = await request(app).post("/api/caves/owner-apply").set(wm).send({ ids: [row.id], ownerInfo: "something else" });
    assert.equal(applied.status, 200);
    assert.equal(applied.body.changed, 1);
    const stored = JSON.parse(fs.readFileSync(caveFile(), "utf8")).find((c) => c.id === row.id);
    assert.equal(stored.ownerInfo, text);
    if (!row.entryStatus || row.entryStatus === "P") assert.equal(stored.entryStatus, "G", "state land: government owned");
    if (row.websiteTo) assert.equal(stored.website, "https://parks.example/", "the managing agency's website");
    else assert.equal(stored.entryStatus, row.entryStatus, "a more exact entry status is kept");
  });
});

describe("cave websites and commercial caves", () => {
  const caveFile = () => path.join(process.env.DATA_DIR, "cave-database.json");

  test("a webmaster's edit keeps a web address and refuses anything else", async () => {
    const wm = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    const cave = JSON.parse(fs.readFileSync(caveFile(), "utf8"))[0];
    for (const bad of ["javascript:alert(1)", "not a site", "https://x.example/\"><b>"]) {
      const r = await request(app).post("/api/save-cave-database").set(wm).send({ action: "updateSingle", cave: { ...cave, website: bad } });
      assert.equal(r.status, 400, bad);
    }
    const ok = await request(app).post("/api/save-cave-database").set(wm).send({ action: "updateSingle", cave: { ...cave, website: "testcave.example/info" } });
    assert.equal(ok.status, 200);
    assert.equal(JSON.parse(fs.readFileSync(caveFile(), "utf8"))[0].website, "https://testcave.example/info");
  });

  test("commercial caves: members can't check; a cave at a business becomes C with the business's website", async () => {
    // a business covering all of Florida, as OpenStreetMap's service would answer
    const fake = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ elements: [
      { type: "way", id: 9, tags: { name: "Test Springs Dive Resort", tourism: "camp_site", website: "https://resort.example/" },
        geometry: [{ lat: 24, lon: -88 }, { lat: 24, lon: -79 }, { lat: 31.5, lon: -79 }, { lat: 31.5, lon: -88 }, { lat: 24, lon: -88 }] },
    ] }) });
    await app.locals.refreshMapLayerCopy("commercial", fake);
    // no conservation land anywhere, so nothing is left out as government land
    await app.locals.refreshMapLayerCopy("lands", async (url) => ({ ok: true, status: 200, text: async () => JSON.stringify(url.includes("/query?")
      ? { type: "FeatureCollection", features: [{ type: "Feature", properties: { MANAME: "Far Away" }, geometry: { type: "Polygon", coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] } }] }
      : { geometryType: "esriGeometryPolygon", drawingInfo: { renderer: { type: "simple", symbol: {} } } }) }));
    const member = { Authorization: `Bearer ${await login("member1", MEMBER_PASSWORD)}` };
    assert.equal((await request(app).post("/api/caves/commercial-check").set(member).send({})).status, 403);
    const wm = { Authorization: `Bearer ${await login("webmaster1", WEBMASTER_PASSWORD)}` };
    const res = await request(app).post("/api/caves/commercial-check").set(wm).send({});
    assert.equal(res.status, 200);
    const row = res.body.rows.find((r) => r.status === "fill" && r.statusTo === "C");
    assert.ok(row, "a cave to set");
    assert.equal(row.place, "Test Springs Dive Resort");
    const applied = await request(app).post("/api/caves/commercial-apply").set(wm).send({ ids: [row.id] });
    assert.equal(applied.status, 200);
    assert.equal(applied.body.changed, 1);
    const stored = JSON.parse(fs.readFileSync(caveFile(), "utf8")).find((c) => c.id === row.id);
    assert.equal(stored.entryStatus, "C");
    if (!row.websiteTo) return;
    assert.equal(stored.website, "https://resort.example/");
  });
});


describe("scripts written inside pages are refused", () => {
  test("the site's policy has no 'unsafe-inline' for scripts, and its pages have no inline <script>", async () => {
    const res = await request(app).get("/portal");
    const csp = res.headers["content-security-policy"];
    const scriptSrc = csp.split(";").find((d) => d.trim().startsWith("script-src "));
    assert.ok(scriptSrc && !scriptSrc.includes("unsafe-inline"), scriptSrc);
    for (const f of ["views/portal.html", "httpdocs/maintenance.html", "httpdocs/cave-jump.html", "views/security-lockout.html"]) {
      const html = fs.readFileSync(path.join(__dirname, "..", f), "utf8");
      const bare = html.replace(/<!--[\s\S]*?-->/g, "").replace(/<script[^>]*\ssrc=[^>]*>\s*<\/script>/gi, "");
      assert.ok(!/<script(\s[^>]*)?>\s*[^<\s]/i.test(bare), `${f} has a script written inside it`);
    }
  });

  test("the lockout screen gets its mode and address on <body>, not in a script", async () => {
    const page = await request(app).get("/security-lockout?mode=attack").set("X-Forwarded-For", "198.51.100.77");
    assert.match(page.text, /<body data-mode="attack" data-ip="[0-9a-f:.]+">/);
    assert.match(page.text, /<script src="\/js\/security-lockout\.js/);
  });

  test("the Map Georeferencer's own scripts are allowed by fingerprint, and only those", async () => {
    const res = await request(app).get("/map-georeferencer");
    const scriptSrc = res.headers["content-security-policy"].split(";").find((d) => d.trim().startsWith("script-src "));
    const crypto = require("crypto");
    const page = fs.readFileSync(path.join(__dirname, "..", "views", "map-georeferencer.html"), "utf8");
    const want = [...(res.text + page).matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => `'sha256-${crypto.createHash("sha256").update(m[1]).digest("base64")}'`);
    assert.ok(want.length >= 4);
    for (const h of want) assert.ok(scriptSrc.includes(h), "every one of its scripts is named");
    assert.ok(!scriptSrc.includes("unsafe-inline"));
    // other pages don't get those fingerprints
    const portal = await request(app).get("/portal");
    assert.ok(!portal.headers["content-security-policy"].includes("sha256-"));
  });
});

describe("button actions (no event handlers written into pages)", () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  const sources = () => {
    const list = ["views/portal.html", ...fs.readdirSync(path.join(__dirname, "..", "views", "panels")).map((f) => `views/panels/${f}`),
      ...fs.readdirSync(path.join(__dirname, "..", "httpdocs", "js", "portal")).map((f) => `httpdocs/js/portal/${f}`),
      ...fs.readdirSync(path.join(__dirname, "..", "httpdocs", "js")).filter((f) => f.endsWith(".js") && f !== "actions.js").map((f) => `httpdocs/js/${f}`),
      "views/map-georeferencer.html", "views/security-lockout.html", "httpdocs/maintenance.html", "httpdocs/cave-jump.html"];
    return list.map((f) => [f, read(f)]);
  };
  const loadActions = () => {
    const vm = require("vm");
    const ctx = { window: {}, document: { addEventListener() {} }, console, JSON, Set, Map, Object, Number, Error, setTimeout };
    ctx.window = ctx;
    vm.runInNewContext(read("httpdocs/js/actions.js"), ctx);
    return ctx.FCSActions;
  };

  test("the policy refuses handlers written into pages, and none are left", async () => {
    const csp = (await request(app).get("/portal")).headers["content-security-policy"];
    assert.match(csp, /script-src-attr 'none'/);
    for (const [f, text] of sources()) {
      const m = /\son(click|change|keypress|keydown|keyup|input|submit|load|error|focus|blur|mouse\w+)\s*=\s*["'`]/.exec(text);
      assert.ok(!m, `${f} still has ${m && m[0]}`);
    }
  });

  test("every button action names a function on the list, and every listed function exists", () => {
    const { parse, ALLOWED } = loadActions();
    const all = sources().map(([, t]) => t).join("\n");
    const used = new Set();
    for (const [f, text] of sources()) {
      for (const m of text.matchAll(/data-(?:click|change|enter)="((?:[^"$]|\$\{[^}]*\})*)"/g)) {
        // template values (${...}) stand for a quoted string
        const steps = parse(m[1].replace(/\$\{[^}]*\}/g, '"x"'));
        assert.ok(steps.length, `${f}: couldn't read ${m[1]}`);
        for (const s of steps) if (s.name) { used.add(s.name); assert.ok(ALLOWED.has(s.name) || ["clearValue", "hideElement"].includes(s.name), `${f}: ${s.name} isn't on the list`); }
      }
    }
    for (const name of ALLOWED) {
      assert.ok(used.has(name), `${name} is listed but no button uses it`);
      const short = name.split(".").pop();
      assert.ok(new RegExp(`function ${short}\\s*\\(|\\b${short}\\s*[:=](?!=)|${short}\\s*\\([^)]*\\)\\s*\\{`).test(all), `${name} isn't defined anywhere`);
    }
  });

  test("the action reader understands plain values only, never code", () => {
    const { parse } = loadActions();
    const s = parse(`editCaveFromMap("FAL\\"0001", { fromMap: true }); changeUserRole('ann', this.value); return false`);
    assert.deepEqual(JSON.parse(JSON.stringify(s)), [
      { name: "editCaveFromMap", args: [{ k: "v", v: 'FAL"0001' }, { k: "obj", v: [["fromMap", { k: "v", v: true }]] }] },
      { name: "changeUserRole", args: [{ k: "v", v: "ann" }, { k: "thisValue" }] },
      { stop: true },
    ]);
    for (const bad of ["alert(document.cookie)", "a(b())", "x = 1", "a(`t`)", "a(new Date())", "a(window)", "fetch('/x'+1)"]) {
      let steps = null;
      try { steps = parse(bad); } catch { steps = "refused"; }
      if (steps !== "refused") for (const st of steps) assert.ok(!st.name || st.name === "alert" || st.name === "fetch", bad);
    }
  });
});
