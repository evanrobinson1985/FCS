// The survey's own file server for photos and maps (file-server/), and the
// website using it (FILE_SERVER_URL). Runs a real file server on a local
// port, then loads the website pointed at it.
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const bcrypt = require("bcryptjs");
const { createFileServer } = require("../file-server/server");
const signing = require("../file-server/signing");

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "fcs-files-"));
const SECRET = "a".repeat(20) + "file-server-test-secret-0123456789";
const SITE = "http://localhost:3000";
const HOME = { pictures: path.join(ROOT, "home", "pictures"), maps: path.join(ROOT, "home", "maps") };

let fileServer;
let base;
let app;
let request;
let wm;
let member;
let other2;

// Stands in for ClamAV: anything containing the test marker is "infected"
const fakeScanner = {
  enabled: true,
  name: "fake",
  scan: async (file) => (fs.readFileSync(file).includes("EICAR-TEST-MARKER") ? { clean: false, virus: "Eicar-Test-Signature" } : { clean: true }),
};
const HEALTH_FILE = path.join(ROOT, "home", "health", "status.json");
const UPDATE_DIR = path.join(ROOT, "home", "update");
fs.mkdirSync(UPDATE_DIR, { recursive: true });
const BACKUP_DIR = path.join(ROOT, "home", "backup-requests");
const BACKUP_STATUS = path.join(ROOT, "home", "backup-status.json");
fs.mkdirSync(BACKUP_DIR, { recursive: true });
const startFileServer = () => createFileServer({ secret: SECRET, siteOrigin: SITE, picturesDir: HOME.pictures, mapsDir: HOME.maps, log: () => {}, scanner: fakeScanner, healthFile: HEALTH_FILE, updateDir: UPDATE_DIR, backupDir: BACKUP_DIR, backupStatusFile: BACKUP_STATUS });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// A GeoTIFF: a TIFF whose first directory has a ModelTiepoint tag (33922)
const TIFF = Buffer.concat([
  Buffer.from("49492a0008000000", "hex"),            // II*, first directory at 8
  Buffer.from("0100" + "8284" + "0c00" + "06000000" + "00000000" + "00000000", "hex"), // 1 tag
  Buffer.from("TIFFDATA"),
]);
// A plain scan saved as .tif: no map coordinates
const PLAIN_TIFF = Buffer.concat([Buffer.from("49492a0008000000", "hex"), Buffer.from("0100" + "0001" + "0300" + "01000000" + "64000000" + "00000000", "hex")]);

const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000" + "1f15c4890000000a49444154789c6360000000020001e221bc330000000049454e44ae426082", "hex");

before(async () => {
  fileServer = startFileServer();
  await new Promise((r) => fileServer.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${fileServer.address().port}`;

  process.env.NODE_ENV = "test";
  process.env.JWT_SECRET = "test-jwt-secret-not-for-real-use-0123456789abcdef";
  process.env.DATA_ENCRYPTION_KEY = "0f".repeat(32);
  process.env.ALLOWED_ORIGINS = SITE;
  process.env.DATA_DIR = path.join(ROOT, "site", "data");
  process.env.SUBMISSIONS_FILE = path.join(ROOT, "site", "pending-submissions.json");
  process.env.NARRATIVE_DIR = path.join(ROOT, "site", "narratives");
  process.env.CAVE_MAPS_DIR = path.join(ROOT, "site", "cave-maps");
  process.env.CAVE_PICTURES_DIR = path.join(ROOT, "site", "cave-pictures");
  process.env.FILE_SERVER_URL = base;
  process.env.FILE_SERVER_SECRET = SECRET;
  fs.mkdirSync(process.env.DATA_DIR, { recursive: true });
  fs.writeFileSync(path.join(process.env.DATA_DIR, "cave-database.json"), JSON.stringify([
    { id: "FAL001", name: "Gulch Hollow Cave", state: "FL", county: "Alachua", latitude: "29.7", longitude: "-82.4" },
  ]));
  const users = [];
  for (const [username, role] of [["boss", "webmaster"], ["caver", "member"], ["other", "member"]]) {
    users.push({ id: `${role}-${username}`, username, email: `${username}@example.com`, passwordHash: await bcrypt.hash("SomePassword123!", 4),
      fullName: username, role, status: "active", allowedStates: [], created: new Date().toISOString(), isEmailVerified: true, loginIPs: [] });
  }
  fs.writeFileSync(path.join(process.env.DATA_DIR, "users.json"), JSON.stringify(users));

  request = require("supertest");
  app = require("../server");
  const login = async (u) => `Bearer ${(await request(app).post("/api/login").send({ username: u, password: "SomePassword123!" })).body.token}`;
  wm = { Authorization: await login("boss") };
  member = { Authorization: await login("caver") };
  other2 = { Authorization: await login("other") };
});

after(async () => {
  await new Promise((r) => fileServer.close(r));
});

// A browser upload straight to the file server: permission from the
// website, the file in `pieces` pieces, wait for the scan, then "finished"
async function directUpload(auth, { kind, name, type, body, caveId, bulk, pieces = 1 }) {
  // every map upload is paired with a cave (null: send none, to test that)
  if (kind === "map" && caveId === undefined) caveId = "FAL001";
  const start = await request(app).post("/api/uploads/start").set(auth).send({ kind, name, type, size: body.length, caveId: caveId === null ? undefined : caveId, bulk });
  if (start.status !== 200 || !start.body.direct) return { start };
  const { uploadUrl, ticket } = start.body;
  const step = Math.ceil(body.length / pieces);
  for (let off = 0; off < body.length; off += step) {
    const put = await fetch(`${uploadUrl}?offset=${off}`, { method: "PUT", headers: { "X-FCS-Upload": ticket, Origin: SITE }, body: body.subarray(off, off + step) });
    const putBody = await put.json();
    if (![200, 202].includes(put.status)) return { start, put: { status: put.status, body: putBody } };
  }
  let state;
  for (let i = 0; i < 100; i++) {
    const r = await fetch(uploadUrl, { headers: { "X-FCS-Upload": ticket } });
    state = { status: r.status, body: await r.json() };
    if (state.status !== 200 || state.body.done) break;
    await sleep(10);
  }
  if (state.status !== 200) return { start, state };
  const finish = await request(app).post("/api/uploads/finish").set(auth).send({ ticket });
  return { start, state, finish, ticket };
}

const signedFetch = (method, pathAndQuery, extra = {}) =>
  fetch(base + pathAndQuery, { method, headers: signing.apiHeaders(SECRET, method, pathAndQuery), ...extra });

describe("file names the file server accepts", () => {
  test("only plain names inside an area", () => {
    for (const bad of ["../etc/passwd", "geotiff/../../x", ".env", "geotiff/.hidden", "a\\b", "a/b/c/d", "", "x\u0000y"]) {
      assert.equal(signing.cleanPath(bad), null, bad);
    }
    assert.equal(signing.cleanPath("geotiff/My Cave (1).tif"), "geotiff/My Cave (1).tif");
    assert.equal(signing.isArea("pictures"), true);
    assert.equal(signing.isArea("../data"), false);
  });
});

describe("the file server on its own", () => {
  before(() => {
    fs.mkdirSync(path.join(HOME.maps, "geotiff"), { recursive: true });
    fs.writeFileSync(path.join(HOME.maps, "geotiff", "direct.tif"), "0123456789");
  });

  test("sends a file only with a valid, current link", async () => {
    const good = signing.makeLink(base, SECRET, "maps", "geotiff/direct.tif");
    const ok = await fetch(good, { headers: { Origin: SITE } });
    assert.equal(ok.status, 200);
    assert.equal(await ok.text(), "0123456789");
    assert.equal(ok.headers.get("access-control-allow-origin"), SITE);
    assert.match(ok.headers.get("content-security-policy"), /sandbox/);

    const elsewhere = await fetch(good, { headers: { Origin: "https://evil.example" } });
    assert.equal(elsewhere.headers.get("access-control-allow-origin"), null, "other sites can't read it from a member's browser");

    assert.equal((await fetch(`${base}/f/maps/geotiff/direct.tif`)).status, 403, "no link");
    assert.equal((await fetch(good.replace(/s=[^&]+/, "s=forged"))).status, 403, "forged signature");
    assert.equal((await fetch(good.replace("direct.tif", "other.tif"))).status, 403, "a link is for one file");
    const old = signing.makeLink(base, SECRET, "maps", "geotiff/direct.tif", { now: Date.now() - 60 * 60 * 1000 });
    assert.equal((await fetch(old)).status, 403, "expired");
    const wrongKey = signing.makeLink(base, "b".repeat(40), "maps", "geotiff/direct.tif");
    assert.equal((await fetch(wrongKey)).status, 403, "signed with another secret");
    const dl = await fetch(signing.makeLink(base, SECRET, "maps", "geotiff/direct.tif", { download: true }));
    assert.match(dl.headers.get("content-disposition"), /attachment/);
  });

  test("supports partial downloads", async () => {
    const res = await fetch(signing.makeLink(base, SECRET, "maps", "geotiff/direct.tif"), { headers: { Range: "bytes=2-4" } });
    assert.equal(res.status, 206);
    assert.equal(await res.text(), "234");
    assert.equal(res.headers.get("content-range"), "bytes 2-4/10");
  });

  test("the website's requests must be signed, and can't be replayed", async () => {
    assert.equal((await fetch(`${base}/api/list?area=maps&dir=geotiff`)).status, 403);
    const pq = "/api/list?area=maps&dir=geotiff";
    const headers = signing.apiHeaders(SECRET, "GET", pq);
    const first = await fetch(base + pq, { headers });
    assert.equal(first.status, 200);
    assert.ok((await first.json()).some((f) => f.name === "direct.tif"));
    assert.equal((await fetch(base + pq, { headers })).status, 403, "the same signed request twice");
    const tampered = signing.apiHeaders(SECRET, "GET", pq);
    assert.equal((await fetch(`${base}/api/list?area=pictures&dir=`, { headers: tampered })).status, 403, "signature covers the query");
    const oldTime = signing.apiHeaders(SECRET, "GET", pq, signing.EMPTY_SHA256, Date.now() - 20 * 60 * 1000);
    assert.equal((await fetch(base + pq, { headers: oldTime })).status, 403, "too old");
  });

  test("an upload must match the body that was signed", async () => {
    const pq = "/api/file?area=maps&path=geotiff%2Fswapped.tif&overwrite=0";
    const headers = { ...signing.apiHeaders(SECRET, "PUT", pq, signing.sha256("the real file")), "Content-Type": "application/octet-stream" };
    const res = await fetch(base + pq, { method: "PUT", headers, body: "something else!" });
    assert.equal(res.status, 400);
    assert.ok(!fs.existsSync(path.join(HOME.maps, "geotiff", "swapped.tif")));
    assert.deepEqual(fs.readdirSync(path.join(HOME.maps, "geotiff")).filter((f) => f.startsWith(".upload-")), [], "no leftovers");
  });

  test("paths can't leave the storage folders", async () => {
    const pq = `/api/file?area=maps&path=${encodeURIComponent("../../escape.txt")}&overwrite=0`;
    const headers = signing.apiHeaders(SECRET, "PUT", pq, signing.sha256("x"));
    assert.equal((await fetch(base + pq, { method: "PUT", headers, body: "x" })).status, 400);
    assert.equal((await signedFetch("GET", "/api/list?area=data&dir=")).status, 400);
  });
});

describe("the website with its files on the file server", () => {
  test("a narrative photo goes straight to the file server and is shown through a signed link", async () => {
    const r = await directUpload(wm, { kind: "photo", name: "photo.png", type: "image/png", body: PNG });
    assert.equal(r.finish.status, 200, JSON.stringify(r.finish.body));
    assert.equal(r.finish.body.pendingReview, false, "a webmaster's photo needs no review");
    const name = path.basename(r.finish.body.imageUrl);
    assert.ok(fs.existsSync(path.join(HOME.pictures, name)), "on the file server");
    assert.ok(!fs.existsSync(path.join(process.env.CAVE_PICTURES_DIR, name)), "not on the website's server");
    assert.deepEqual(fs.readdirSync(path.join(HOME.pictures, ".partial")).filter((f) => !f.endsWith(".result")), [], "no leftover pieces");

    assert.equal((await request(app).get(r.finish.body.imageUrl)).status, 401, "still needs a login");
    const res = await request(app).get(r.finish.body.imageUrl).set(member);
    assert.equal(res.status, 302);
    assert.ok(res.headers.location.startsWith(`${base}/f/pictures/${name}?`));
    const img = await fetch(res.headers.location);
    assert.equal(img.status, 200);
    assert.deepEqual(Buffer.from(await img.arrayBuffer()), PNG);

    const dl = await request(app).get(`/download-narrative-image/${name}`).set(member);
    assert.equal(dl.status, 302);
    assert.match(dl.headers.location, /[?&]d=1/);
  });

  test("uploads no longer pass through the website when there's a file server", async () => {
    const up = await request(app).post("/upload-narrative-image").set(member).attach("image", PNG, "photo.png");
    assert.equal(up.status, 400);
    const maps = await request(app).post("/api/cave-maps/upload").set(wm).attach("mapFiles", TIFF, "x.tif");
    assert.equal(maps.status, 400);
  });

  test("a member's photo waits for a reviewer before others can see it", async () => {
    const r = await directUpload(member, { kind: "photo", name: "mine.png", type: "image/png", body: PNG });
    assert.equal(r.finish.status, 200, JSON.stringify(r.finish.body));
    assert.equal(r.finish.body.pendingReview, true);
    const url = r.finish.body.imageUrl;
    const file = path.basename(url);

    const own = await request(app).get(url).set(member);
    assert.ok(own.headers.location.startsWith(`${base}/f/`), "the uploader sees it");
    const staff = await request(app).get(url).set(wm);
    assert.ok(staff.headers.location.startsWith(`${base}/f/`), "reviewers see it");
    const other = await request(app).get(url).set(other2);
    assert.equal(other.headers.location, "/images/photo-awaiting-approval.svg", "other members see a placeholder");

    assert.equal((await request(app).get("/api/photo-reviews").set(member)).status, 403);
    const list = await request(app).get("/api/photo-reviews").set(wm);
    assert.ok(list.body.some((p) => p.file === file && p.uploader === "caver"));

    assert.equal((await request(app).post(`/api/photo-reviews/${file}`).set(member).send({ decision: "approve" })).status, 403);
    assert.equal((await request(app).post(`/api/photo-reviews/${file}`).set(wm).send({ decision: "approve" })).status, 200);
    const after = await request(app).get(url).set(other2);
    assert.ok(after.headers.location.startsWith(`${base}/f/`), "shown to everyone once approved");
    // finishing the same upload again doesn't put it back in the queue
    await request(app).post("/api/uploads/finish").set(member).send({ ticket: r.ticket });
    assert.ok(!(await request(app).get("/api/photo-reviews").set(wm)).body.some((p) => p.file === file));
  });

  test("rejecting a photo deletes it and takes it out of the narrative", async () => {
    const r = await directUpload(member, { kind: "photo", name: "bad.png", type: "image/png", body: PNG });
    const url = r.finish.body.imageUrl;
    const file = path.basename(url);
    const saved = await request(app).post("/save-narrative").set(member).send({
      id: "FAL001", name: "Gulch Hollow Cave", html: `<p>Entrance</p><p><img src="${url}"></p>`, images: [{ url, alt: "bad" }],
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const list = await request(app).get("/api/photo-reviews").set(wm);
    assert.equal(list.body.find((p) => p.file === file).caveId, "FAL001");

    assert.equal((await request(app).post(`/api/photo-reviews/${file}`).set(wm).send({ decision: "reject" })).status, 200);
    assert.ok(!fs.existsSync(path.join(HOME.pictures, file)), "deleted from the file server");
    const narratives = (await request(app).get("/get-narrative?id=FAL001").set(member)).body;
    const mine = narratives.find((n) => n.user === "caver");
    assert.ok(!mine.html.includes(file) && !mine.images.some((i) => i.url.includes(file)));
    assert.match(mine.html, /Entrance/);
  });

  test("an infected upload is deleted, never stored", async () => {
    const infected = Buffer.concat([PNG, Buffer.from("EICAR-TEST-MARKER")]);
    const r = await directUpload(member, { kind: "photo", name: "virus.png", type: "image/png", body: infected });
    assert.equal(r.state.status, 422);
    assert.match(r.state.body.error, /Eicar-Test-Signature/);
    const name = JSON.parse(Buffer.from(r.start.body.ticket.split(".")[0], "base64url")).rel;
    assert.ok(!fs.existsSync(path.join(HOME.pictures, name)));
    assert.equal((await request(app).post("/api/uploads/finish").set(member).send({ ticket: r.start.body.ticket })).status, 409, "and can't be recorded");
    // ...and it shows in the website's Security Alerts, naming who sent it
    assert.ok((await app.locals.checkFileServerVirusFinds()) >= 1);
    const alerts = (await request(app).get("/api/security-alerts").set(wm)).body;
    const ev = alerts.groups.flatMap((g) => g.events).find((e) => e.categories.includes("virus"));
    assert.ok(ev, "a virus event is listed");
    assert.match(ev.samples[0].sample, /Eicar-Test-Signature in .+ from "caver"/);
    assert.equal(ev.severity, "high");
    assert.equal(await app.locals.checkFileServerVirusFinds(), 0, "and isn't listed twice");
  });

  test("a file must really be what its name says", async () => {
    const r = await directUpload(member, { kind: "photo", name: "fake.png", type: "image/png", body: Buffer.from("<svg onload=alert(1)>") });
    assert.equal(r.state.status, 415);
    const svg = await request(app).post("/api/uploads/start").set(member).send({ kind: "photo", name: "x.svg", type: "image/svg+xml", size: 10 });
    assert.equal(svg.status, 400);
  });

  test("an upload's ticket is for one file, one size, one member", async () => {
    const start = await request(app).post("/api/uploads/start").set(member).send({ kind: "photo", name: "p.png", type: "image/png", size: PNG.length });
    const { uploadUrl, ticket } = start.body;
    assert.equal((await fetch(`${uploadUrl}?offset=0`, { method: "PUT", body: PNG })).status, 403, "no ticket");
    const [token] = ticket.split(".");
    const body = JSON.parse(Buffer.from(token, "base64url"));
    const forged = Buffer.from(JSON.stringify({ ...body, size: 10 ** 12 })).toString("base64url") + "." + ticket.split(".")[1];
    assert.equal((await fetch(`${uploadUrl}?offset=0`, { method: "PUT", headers: { "X-FCS-Upload": forged }, body: PNG })).status, 403, "altered ticket");
    const tooBig = await fetch(`${uploadUrl}?offset=0`, { method: "PUT", headers: { "X-FCS-Upload": ticket }, body: Buffer.concat([PNG, PNG]) });
    assert.equal(tooBig.status, 400, "more than the ticket's size");
    // the piece arrives, but someone else can't record it as theirs
    await fetch(`${uploadUrl}?offset=0`, { method: "PUT", headers: { "X-FCS-Upload": ticket }, body: PNG });
    assert.equal((await request(app).post("/api/uploads/finish").set(other2).send({ ticket })).status, 403);
    const preflight = await fetch(uploadUrl, { method: "OPTIONS", headers: { Origin: SITE, "Access-Control-Request-Method": "PUT" } });
    assert.equal(preflight.headers.get("access-control-allow-origin"), SITE);
    assert.match(preflight.headers.get("access-control-allow-headers"), /X-FCS-Upload/);
  });

  test("only logged-in members can upload; logging out stops an upload", async () => {
    assert.equal((await request(app).post("/api/uploads/start").send({ kind: "photo", name: "p.png", type: "image/png", size: PNG.length })).status, 401, "no login, no ticket");
    const start = await request(app).post("/api/uploads/start").set(member).send({ kind: "photo", name: "p.png", type: "image/png", size: PNG.length * 2 });
    const { uploadUrl, ticket } = start.body;
    const body = JSON.parse(Buffer.from(ticket.split(".")[0], "base64url"));
    assert.ok(body.e * 1000 - Date.now() <= 30 * 60 * 1000 + 5000, "a ticket lasts 30 minutes");
    assert.equal((await fetch(`${uploadUrl}?offset=0`, { method: "PUT", headers: { "X-FCS-Upload": ticket }, body: PNG })).status, 200);
    // an expired ticket is refused by the file server
    const old = signing.makeUploadTicket(SECRET, { area: body.area, rel: body.rel, size: body.size, check: "image", k: "photo", u: body.u }, Date.now() - 31 * 60 * 1000, body.id).ticket;
    assert.equal((await fetch(`${uploadUrl}?offset=${PNG.length}`, { method: "PUT", headers: { "X-FCS-Upload": old }, body: PNG })).status, 403);
    // a fresh ticket needs a login, and the same member
    assert.equal((await request(app).post("/api/uploads/renew").send({ ticket })).status, 401);
    assert.equal((await request(app).post("/api/uploads/renew").set(other2).send({ ticket })).status, 403);
    const renewed = await request(app).post("/api/uploads/renew").set(member).send({ ticket: old });
    assert.equal(renewed.status, 200);
    const fresh = JSON.parse(Buffer.from(renewed.body.ticket.split(".")[0], "base64url"));
    assert.equal(fresh.id, body.id, "the same upload carries on");
    const r = await fetch(`${uploadUrl}?offset=${PNG.length}`, { method: "PUT", headers: { "X-FCS-Upload": renewed.body.ticket }, body: PNG });
    assert.equal(r.status, 202);
  });

  test("a map can't go up without the cave it goes with", async () => {
    for (const caveId of [undefined, "", "NOPE999"]) {
      const r = await request(app).post("/api/uploads/start").set(member).send({ kind: "map", name: "no-cave.gif", size: 10, caveId });
      assert.equal(r.status, 400, String(caveId));
      assert.equal(r.body.needCave, true);
      assert.ok(!r.body.ticket);
    }
    const ok = await request(app).post("/api/uploads/start").set(member).send({ kind: "map", name: "no-cave.gif", size: 10, caveId: "fal001" });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));    // only a webmaster's bulk upload may leave maps unpaired
    const notWm = await request(app).post("/api/uploads/start").set(member).send({ kind: "map", name: "bulk.gif", size: 10, bulk: true });
    assert.equal(notWm.status, 400);
    const bulk = await directUpload(wm, { kind: "map", name: "bulk-unpaired.gif", body: GIF, caveId: null, bulk: true });
    assert.equal(bulk.start.status, 200, JSON.stringify(bulk.start.body));
    assert.ok(fs.existsSync(path.join(HOME.maps, "cavemaps", "bulk-unpaired.gif")));
    const listed = (await request(app).get("/api/map-pairing/maps").set(wm)).body.maps.map((m) => m.key);
    assert.ok(listed.includes("scan:bulk-unpaired.gif"), "left for Pair Maps with Caves");
    const del = await request(app).post("/api/cave-maps/delete").set(wm).send({ key: "scan:bulk-unpaired.gif" });
    assert.equal(del.status, 200, JSON.stringify(del.body));
  });

  test("a big map goes up in pieces, and a broken upload carries on where it stopped", async () => {
    const big = Buffer.concat([TIFF, Buffer.alloc(300000, 7)]);
    const start = await request(app).post("/api/uploads/start").set(wm).send({ kind: "map", name: "Gulch Hollow big.tif", size: big.length, caveId: "fal001" });
    assert.equal(start.status, 200, JSON.stringify(start.body));
    const { uploadUrl, ticket } = start.body;
    const put = (off, end) => fetch(`${uploadUrl}?offset=${off}`, { method: "PUT", headers: { "X-FCS-Upload": ticket }, body: big.subarray(off, end) });
    assert.equal((await put(0, 100000)).status, 200);
    const skip = await put(200000, 300000);
    assert.equal(skip.status, 409, "a piece out of order");
    assert.equal((await skip.json()).received, 100000);
    const status = await (await fetch(uploadUrl, { headers: { "X-FCS-Upload": ticket } })).json();
    assert.equal(status.received, 100000, "the browser can ask where it got to");
    assert.equal((await put(100000, big.length)).status, 202);
    let state;
    for (let i = 0; i < 100 && !(state && state.done); i++) { await sleep(10); state = await (await fetch(uploadUrl, { headers: { "X-FCS-Upload": ticket } })).json(); }
    assert.equal(state.done, true);
    const fin = await request(app).post("/api/uploads/finish").set(wm).send({ ticket });
    assert.equal(fin.status, 200, JSON.stringify(fin.body));
    assert.equal(fin.body.linkedTo, "FAL001");
    assert.deepEqual(fs.readFileSync(path.join(HOME.maps, "geotiff", "Gulch_Hollow_big.tif")), big);
    const again = await request(app).post("/api/uploads/start").set(wm).send({ kind: "map", name: "Gulch Hollow big.tif", size: 5 , caveId: "FAL001" });
    assert.equal(again.status, 400, "an existing map is never silently replaced");
    assert.equal((await request(app).delete("/api/cave-maps/geotiff/Gulch_Hollow_big.tif").set(wm)).status, 200);
  });

  test("cave maps upload, list, check, download (logged) and delete on the file server", async () => {
    for (const [name, body] of [["Gulch_Hollow_survey.tif", TIFF], ["lines.shp", Buffer.from("shp")], ["lines.shx", Buffer.from("shx")], ["lines.dbf", Buffer.from("dbf")]]) {
      const r = await directUpload(wm, { kind: "map", name, body });
      assert.equal(r.finish && r.finish.status, 200, JSON.stringify(r.put || r.state || r.start.body));
    }
    assert.ok(fs.existsSync(path.join(HOME.maps, "geotiff", "Gulch_Hollow_survey.tif")));
    assert.ok(fs.existsSync(path.join(HOME.maps, "shapefiles", "lines.dbf")));

    const list = await request(app).get("/api/cave-maps/list").set(member);
    assert.ok(list.body.some((m) => m.type === "geotiff" && m.name === "Gulch_Hollow_survey"));
    assert.ok(list.body.some((m) => m.type === "shapefile" && m.name === "lines"));
    const check = await request(app).get("/api/cave-maps/validate/shapefile/lines").set(member);
    assert.equal(check.body.isValid, true);

    const go = await request(app).get("/cave-maps/geotiff/Gulch_Hollow_survey.tif").set(member);
    assert.equal(go.status, 302);
    assert.deepEqual(Buffer.from(await (await fetch(go.headers.location)).arrayBuffer()), TIFF);
    const save = await request(app).get("/cave-maps/geotiff/Gulch_Hollow_survey.tif?download=1").set(member);
    assert.match(save.headers.location, /[?&]d=1/, "the profile's Download link saves the file");
    const log = await request(app).get("/api/download-log").set(wm);
    assert.ok(JSON.stringify(log.body).includes("Gulch_Hollow_survey.tif"), "the download is logged");

    const profile = await request(app).get("/api/caves/FAL001/profile").set(member);
    assert.equal(profile.status, 200);
    assert.ok(profile.body.maps.some((m) => m.filename === "Gulch_Hollow_survey.tif"), "matched to the cave by name");

    assert.equal((await request(app).delete("/api/cave-maps/geotiff/Gulch_Hollow_survey.tif").set(member)).status, 403);
    assert.equal((await request(app).delete("/api/cave-maps/geotiff/Gulch_Hollow_survey.tif").set(wm)).status, 200);
    assert.equal((await request(app).delete("/api/cave-maps/shapefiles/lines").set(wm)).status, 200);
    assert.ok(!fs.existsSync(path.join(HOME.maps, "geotiff", "Gulch_Hollow_survey.tif")));
    assert.ok(!fs.existsSync(path.join(HOME.maps, "shapefiles", "lines.shp")));
  });

  test("scanned cave maps in the collection", async () => {
    fs.mkdirSync(path.join(HOME.maps, "cavemaps"), { recursive: true });
    fs.writeFileSync(path.join(HOME.maps, "cavemaps", "Gulch Hollow map.pdf"), "%PDF-1.4");
    // the list is cached for a few seconds; ask for one that wasn't listed yet
    const list = await request(app).get("/api/cave-maps-collection/list").set(member);
    assert.ok(list.body.some((m) => m.filename === "Gulch Hollow map.pdf"));
    const go = await request(app).get(`/cave-maps-collection/${encodeURIComponent("Gulch Hollow map.pdf")}`).set(member);
    assert.equal(go.status, 302);
    const pdf = await fetch(go.headers.location);
    assert.equal(pdf.headers.get("content-type"), "application/pdf");
    assert.doesNotMatch(pdf.headers.get("content-security-policy"), /sandbox/, "PDFs can still be shown in the page");
    const dl = await request(app).get(`/api/cave-maps-collection/download/${encodeURIComponent("Gulch Hollow map.pdf")}`).set(member);
    assert.equal(dl.status, 302);
    assert.match(dl.headers.location, /[?&]d=1/);
  });

  test("the security policy lets pages load files from the file server", async () => {
    const res = await request(app).get("/portal");
    const csp = res.headers["content-security-policy"];
    for (const d of ["img-src", "connect-src", "frame-src"]) {
      assert.match(csp, new RegExp(`${d} [^;]*${base.replace(/[.:/]/g, "\\$&")}`), d);
    }
  });

  test("the webmaster's storage check reports the file server", async () => {
    const res = await request(app).get("/api/diagnostics/storage-paths").set(wm);
    assert.equal(res.body.fileServer.mode, "remote");
    assert.equal(res.body.fileServer.reachable, true);
    assert.ok(res.body.fileServer.usage.pictures.files >= 1);
    assert.equal(res.body.directories.cavePictures, undefined);
  });

  test("when the file server is offline, the rest of the site keeps working", async () => {
    await new Promise((r) => fileServer.close(r));
    try {
      const list = await request(app).get("/api/cave-maps/list?fresh=1").set(member);
      // the list may still be cached for a few seconds; a fresh area isn't
      const collection = await request(app).get("/api/cave-maps/validate/shapefile/nothing").set(member);
      assert.ok([200, 503].includes(list.status));
      assert.equal(collection.status, 503);
      assert.match(collection.body.error, /isn't reachable/);
      const up = await request(app).post("/api/uploads/start").set(wm).send({ kind: "map", name: "offline.tif", size: 10 , caveId: "FAL001" });
      assert.equal(up.status, 503);
      assert.equal((await request(app).get("/api/cave-database").set(member)).status, 200, "cave data still loads");
    } finally {
      fileServer = startFileServer();
      await new Promise((r) => fileServer.listen(Number(base.split(":").pop()), "127.0.0.1", r));
    }
  });
});

describe("an address the website blocks is refused by the file server too", () => {
  test("a decoy visit on the website; the file server refuses that address; only the website can send the list", async () => {
    const BROWSER = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
    const get = (p, headers = {}) => fetch(base + p, { headers, redirect: "manual" });
    assert.equal((await get("/nothing-here", { "cf-connecting-ip": "203.0.113.170" })).status, 404, "not refused before");
    assert.equal((await request(app).get("/config.json").set({ "X-Forwarded-For": "203.0.113.170", "User-Agent": BROWSER })).status, 200);
    const sent = await app.locals.sendBlocksToFileServer();
    assert.ok(sent && sent.ok && sent.blocked >= 1, JSON.stringify(sent));
    assert.equal((await get("/nothing-here", { "cf-connecting-ip": "203.0.113.170" })).status, 403);
    const page = await get("/f/maps/x.tif", { "cf-connecting-ip": "203.0.113.170", accept: "text/html" });
    assert.equal(page.status, 302, "a browser is sent to the lockout screen");
    assert.match(page.headers.get("location"), /security-lockout\?mode=attack&from=files/);
    assert.equal((await get("/nothing-here", { "cf-connecting-ip": "203.0.113.171" })).status, 404, "other addresses aren't");
    // someone else sending an empty list doesn't lift the block
    const forged = await fetch(base + "/api/blocked", { method: "POST", headers: { "cf-connecting-ip": "203.0.113.172", "Content-Type": "application/json" }, body: JSON.stringify({ blocked: [] }) });
    assert.equal(forged.status, 403);
    assert.equal((await get("/nothing-here", { "cf-connecting-ip": "203.0.113.170" })).status, 403, "still refused");
    // and the website lifting it, lifts it there
    app.locals.blockedAddresses.clear();
    await app.locals.sendBlocksToFileServer();
    assert.equal((await get("/nothing-here", { "cf-connecting-ip": "203.0.113.170" })).status, 404);
  });
  test("the same address key on both sides: IPv6 by its /64", () => {
    assert.equal(signing.addressKey("2001:db8:1:2:3:4:5:6"), "2001:db8:1:2::/64");
    assert.equal(signing.addressKey("2001:db8:1:2::9"), "2001:db8:1:2::/64");
    assert.equal(signing.addressKey("::ffff:203.0.113.5"), "203.0.113.5");
    assert.equal(app.locals.clientAddress({ ip: "2001:0db8:0001:0002::1" }), "2001:db8:1:2::/64");
  });
});

describe("attacks on the file server show in the website's Security Alerts", () => {
  test("forged requests, made-up links and attack patterns are logged there; an expired link isn't", async () => {
    const get = (p, headers = {}) => fetch(base + p, { headers });
    // someone trying the management part without the website's signature
    assert.equal((await get("/api/list?area=maps", { "cf-connecting-ip": "203.0.113.150", "X-FCS-Signature": "bogus" })).status, 403);
    // a download link with a made-up signature, and an expired but genuine one
    assert.equal((await get("/f/maps/geotiff/x.tif?e=9999999999&s=made-up", { "cf-connecting-ip": "203.0.113.151" })).status, 403);
    const expired = signing.makeLink(base, SECRET, "maps", "geotiff/x.tif", { now: Date.now() - 3600 * 1000 });
    assert.equal((await fetch(expired, { headers: { "cf-connecting-ip": "203.0.113.152" } })).status, 403);
    // script injection in the address is refused outright; a probe for .env is just logged
    assert.equal((await get("/f/maps/%3Cscript%3Ealert(1)%3C/script%3E", { "cf-connecting-ip": "203.0.113.153" })).status, 403);
    assert.equal((await get("/.env", { "cf-connecting-ip": "203.0.113.154", "user-agent": "sqlmap/1.7" })).status, 404);
    // an upload with a made-up permission
    assert.equal((await fetch(base + "/up?offset=0", { method: "PUT", headers: { "X-FCS-Upload": "abc.def", "cf-connecting-ip": "203.0.113.155" }, body: "x" })).status, 403);
    // unsigned: a real management address, and a scanner's guesses at ones that aren't there
    assert.equal((await fetch(base + "/api/file?area=maps&path=geotiff/x.tif", { method: "DELETE", headers: { "cf-connecting-ip": "203.0.113.156" } })).status, 403);
    for (const guess of ["/api/.env", "/api/config.json", "/api/.git/config", "/api/health"]) {
      assert.equal((await get(guess, { "cf-connecting-ip": "203.0.113.157" })).status, 403, guess);
    }

    // opened like a page in a browser, an attack gets the magic word screen;
    // a script, or a genuine expired link, gets the plain refusal
    const page = { accept: "text/html,application/xhtml+xml", "cf-connecting-ip": "203.0.113.158" };
    for (const p of ["/api/.env", "/.git/config", "/api/list?area=maps", "/f/maps/geotiff/x.tif?e=9999999999&s=made-up"]) {
      const r = await fetch(base + p, { headers: page, redirect: "manual" });
      assert.equal(r.status, 302, p);
      assert.match(r.headers.get("location"), /\/security-lockout\?mode=attack&from=files$/, p);
    }
    assert.equal((await fetch(base + "/api/.env", { headers: { "cf-connecting-ip": "203.0.113.158" }, redirect: "manual" })).status, 403);
    assert.equal((await fetch(expired, { headers: { accept: "text/html", "cf-connecting-ip": "203.0.113.152" }, redirect: "manual" })).status, 403, "an expired link isn't an attack");
    assert.equal((await fetch(base + "/nothing-here", { headers: { accept: "text/html" }, redirect: "manual" })).status, 404, "a plain missing page isn't one either");
    const lock = await request(app).get("/security-lockout?mode=attack&from=files").set("Accept", "text/html").set("User-Agent", "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36");
    assert.equal(lock.status, 200);
    assert.match(lock.text, /<body data-mode="attack"/);

    await app.locals.checkFileServerVirusFinds();
    const groups = (await request(app).get("/api/security-alerts").set(wm)).body.groups;
    const g = (ip) => groups.find((x) => x.ip === ip);
    assert.ok(g("203.0.113.150").categories.forged);
    assert.equal(g("203.0.113.150").events[0].detail, "On the home file server (photos and maps)");
    assert.match(g("203.0.113.150").events[0].url, /^files: \/api\/list/);
    assert.equal(g("203.0.113.150").events[0].urgent, true, "a forged management request is emailed");
    assert.ok(g("203.0.113.151").categories.forged);
    assert.ok(!g("203.0.113.152"), "an expired link isn't an attack");
    assert.ok(g("203.0.113.153").categories.xss);
    assert.ok(g("203.0.113.154").categories.probe && g("203.0.113.154").categories.tool);
    assert.ok(g("203.0.113.155").categories.forged);
    assert.ok(g("203.0.113.156").categories.forged, "an unsigned delete is still a forgery");
    assert.equal(g("203.0.113.156").events[0].urgent, true);
    const scan = g("203.0.113.157");
    assert.ok(scan.categories.probe && !scan.categories.forged, "guesses at missing addresses are a scan, not a forgery");
    assert.ok(scan.events.every((e) => !e.urgent && e.severity !== "high"), JSON.stringify(scan.events.map((e) => [e.url, e.severity])));
    await app.locals.checkFileServerVirusFinds();
    const again = (await request(app).get("/api/security-alerts").set(wm)).body.groups.find((x) => x.ip === "203.0.113.150");
    assert.equal(again.count, 1, "nothing is listed twice");
  });
});

describe("the home server's health emails", () => {
  async function emailsDuring(action) {
    const originalLog = console.log;
    const lines = [];
    console.log = (...args) => { lines.push(args.join(" ")); originalLog(...args); };
    try { await action(); } finally { console.log = originalLog; }
    return lines.filter((l) => /Home file server: /.test(l));
  }
  const writeHealth = (problems) => {
    fs.mkdirSync(path.dirname(HEALTH_FILE), { recursive: true });
    fs.writeFileSync(HEALTH_FILE, JSON.stringify({ checkedAt: new Date().toISOString(), bootId: "b1", bootedAt: new Date().toISOString(), problems }));
  };
  const check = (now) => app.locals.checkHomeServerHealth(now);

  test("a new problem is emailed once; one that goes and comes back is emailed again", async () => {
    writeHealth([]);
    assert.deepEqual(await emailsDuring(() => check()), [], "nothing to say");
    writeHealth([{ id: "smart-failed:/dev/sda", severity: "critical", text: "The drive /dev/sda says it is failing." }]);
    let mails = await emailsDuring(() => check());
    assert.equal(mails.length, 1);
    assert.match(mails[0], /Home file server: SERIOUS problem/);
    assert.match(mails[0], /SERIOUS: The drive \/dev\/sda says it is failing/);
    assert.deepEqual(await emailsDuring(() => check()), [], "not again every 10 minutes");
    writeHealth([
      { id: "smart-failed:/dev/sda", severity: "critical", text: "The drive /dev/sda says it is failing." },
      { id: "power-cut:b1", severity: "info", text: "The server started again after a power cut." },
    ]);
    mails = await emailsDuring(() => check());
    assert.equal(mails.length, 1);
    assert.match(mails[0], /Home file server: restarted/);
    assert.match(mails[0], /Still open from before/);
    writeHealth([]);
    await emailsDuring(() => check());
    writeHealth([{ id: "smart-failed:/dev/sda", severity: "critical", text: "The drive /dev/sda says it is failing." }]);
    assert.equal((await emailsDuring(() => check())).length, 1, "it came back");
    const status = await request(app).post("/api/home-server/check").set(wm);
    assert.equal(status.body.reachable, true);
    assert.equal(status.body.health.problems[0].severity, "critical");
    assert.equal((await request(app).post("/api/home-server/check").set(member)).status, 403);
  });

  test("storage passing 80% full is emailed once, and again at 90%", async () => {
    writeHealth([]);
    await emailsDuring(() => check());
    const at = (step, sev) => ({ id: `space:/srv/fcs-files:${step}`, severity: sev, text: `The storage for photos and maps is ${step}% full.` });
    writeHealth([at(80, "warning")]);
    let mails = await emailsDuring(() => check());
    assert.equal(mails.length, 1);
    assert.match(mails[0], /Home file server: storage filling up/);
    assert.match(mails[0], /80% full/);
    assert.deepEqual(await emailsDuring(() => check()), [], "not again while it stays past 80%");
    writeHealth([at(90, "warning")]);
    mails = await emailsDuring(() => check());
    assert.equal(mails.length, 1);
    assert.match(mails[0], /90% full/);
    writeHealth([]);
    await emailsDuring(() => check());
  });

  test("not answering for 30 minutes is emailed once, and so is coming back", async () => {
    writeHealth([]);
    await new Promise((r) => fileServer.close(r));
    const t0 = Date.now();
    try {
      assert.deepEqual(await emailsDuring(() => check(t0)), [], "a short blip isn't emailed");
      const mails = await emailsDuring(() => check(t0 + 31 * 60 * 1000));
      assert.equal(mails.length, 1);
      assert.match(mails[0], /Home file server: not answering/);
      assert.deepEqual(await emailsDuring(() => check(t0 + 41 * 60 * 1000)), [], "once");
    } finally {
      fileServer = startFileServer();
      await new Promise((r) => fileServer.listen(Number(base.split(":").pop()), "127.0.0.1", r));
    }
    const back = await emailsDuring(() => check(t0 + 51 * 60 * 1000));
    assert.equal(back.length, 1);
    assert.match(back[0], /Home file server: back online/);
  });
});

describe("members' cave maps wait for review", () => {
  const list = async (auth) => (await request(app).get("/api/cave-maps/list").set(auth)).body.map((m) => m.name);

  test("a member's map is hidden from other members until approved, then linked to the cave they named", async () => {
    const r = await directUpload(member, { kind: "map", name: "Member Survey.tif", body: Buffer.concat([TIFF, Buffer.from("member")]), caveId: "FAL001" });
    assert.equal(r.finish.status, 200, JSON.stringify(r.finish.body));
    assert.equal(r.finish.body.pendingReview, true);
    assert.ok((await list(member)).includes("Member_Survey"), "the uploader sees it");
    assert.ok((await list(wm)).includes("Member_Survey"), "reviewers see it");
    assert.ok(!(await list(other2)).includes("Member_Survey"), "other members don't");
    assert.equal((await request(app).get("/cave-maps/geotiff/Member_Survey.tif").set(other2)).status, 404);
    assert.equal((await request(app).get("/cave-maps/geotiff/Member_Survey.tif").set(member)).status, 302);
    const profile = await request(app).get("/api/caves/FAL001/profile").set(wm);
    assert.equal(profile.status, 200);
    assert.ok(!JSON.stringify(profile.body).includes("Member_Survey"), "not on the cave profile yet");

    assert.equal((await request(app).get("/api/map-reviews").set(member)).status, 403);
    const reviews = (await request(app).get("/api/map-reviews").set(wm)).body;
    const entry = reviews.find((x) => x.name === "Member_Survey.tif");
    assert.ok(entry, JSON.stringify(reviews));
    assert.equal(entry.uploader, "caver");
    assert.equal(entry.caveId, "FAL001");
    assert.equal((await request(app).post(`/api/map-reviews/${encodeURIComponent(entry.key)}`).set(member).send({ decision: "approve" })).status, 403);
    const ok = await request(app).post(`/api/map-reviews/${encodeURIComponent(entry.key)}`).set(wm).send({ decision: "approve" });
    assert.equal(ok.status, 200);
    assert.ok((await list(other2)).includes("Member_Survey"), "everyone sees it now");
    const links = JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR, "map-links.json"), "utf8"));
    assert.equal(links.links[entry.key], "FAL001");
  });

  test("rejecting a member's shapefile deletes all its parts", async () => {
    for (const ext of ["shp", "shx", "dbf"]) {
      const r = await directUpload(member, { kind: "map", name: `Bad Map.${ext}`, body: Buffer.from(`part ${ext}`) });
      assert.equal(r.finish.status, 200, JSON.stringify(r.finish && r.finish.body || r));
    }
    assert.ok(!(await list(other2)).includes("Bad_Map"));
    const entry = (await request(app).get("/api/map-reviews").set(wm)).body.find((x) => x.key === "shapefile:Bad_Map");
    assert.deepEqual(entry.files.sort(), ["Bad_Map.dbf", "Bad_Map.shp", "Bad_Map.shx"]);
    const no = await request(app).post(`/api/map-reviews/${encodeURIComponent(entry.key)}`).set(wm).send({ decision: "reject" });
    assert.equal(no.status, 200);
    for (const ext of ["shp", "shx", "dbf"]) assert.ok(!fs.existsSync(path.join(HOME.maps, "shapefiles", `Bad_Map.${ext}`)), ext);
    assert.ok(!(await list(member)).includes("Bad_Map"));
    assert.equal((await request(app).get("/api/map-reviews").set(wm)).body.some((x) => x.key === entry.key), false);
  });
});

// A small .zip, built here: [[name, contents, deflate?]]
function makeZip(files) {
  const zlib = require("zlib");
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, data, deflate] of files) {
    const nameBuf = Buffer.from(name, "utf8");
    const body = deflate ? zlib.deflateRawSync(data) : data;
    const crc = zlib.crc32(data) >>> 0;
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x800, 6); h.writeUInt16LE(deflate ? 8 : 0, 8);
    h.writeUInt32LE(crc, 14); h.writeUInt32LE(body.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(nameBuf.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x800, 8); c.writeUInt16LE(deflate ? 8 : 0, 10);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(body.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(nameBuf.length, 28); c.writeUInt32LE(offset, 42);
    locals.push(h, nameBuf, body);
    centrals.push(c, nameBuf);
    offset += 30 + nameBuf.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 8); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, e]);
}
const PDF = Buffer.from("%PDF-1.4\n% a cave map\n");
const GIF = Buffer.from("GIF89a\x01\x00\x01\x00 a scan", "latin1");

describe("scanned maps and zips of maps", () => {
  const collection = async (auth) => (await request(app).get("/api/cave-maps-collection/list").set(auth)).body.map((m) => m.filename);
  const overlays = async (auth) => (await request(app).get("/api/cave-maps/list").set(auth)).body.map((m) => m.name);

  test("PDFs, GIFs and plain scanned TIFFs go on the Cave Maps page, not the Interactive Map", async () => {
    for (const [name, body] of [["0084-M10-Warren overlay.pdf", PDF], ["0084-M01F-WarrenCave.gif", GIF], ["Old Scan.tif", PLAIN_TIFF]]) {
      const r = await directUpload(wm, { kind: "map", name, body });
      assert.equal(r.finish && r.finish.status, 200, JSON.stringify(r.finish ? r.finish.body : r));
      assert.match(r.finish.body.message, /Cave Maps page/);
    }
    const files = await collection(wm);
    for (const f of ["0084-M10-Warren_overlay.pdf", "0084-M01F-WarrenCave.gif", "Old_Scan.tif"]) {
      assert.ok(files.includes(f), f);
      assert.ok(fs.existsSync(path.join(HOME.maps, "cavemaps", f)), f);
    }
    const o = await overlays(wm);
    assert.ok(!o.some((n) => /Warren|Old_Scan/.test(n)), JSON.stringify(o));
  });

  test("?link=1 gives a page a direct link it can read the map from", async () => {
    const r = await request(app).get("/cave-maps-collection/0084-M01F-WarrenCave.gif?link=1").set(wm);
    assert.equal(r.status, 200);
    assert.ok(r.body.url.startsWith(base + "/f/maps/cavemaps/"), r.body.url);
    const got = await fetch(r.body.url, { headers: { Origin: SITE } });
    assert.equal(got.status, 200);
    assert.equal(got.headers.get("access-control-allow-origin"), SITE);
    assert.equal(Buffer.from(await got.arrayBuffer()).toString("latin1"), GIF.toString("latin1"));
  });

  test("pairing maps with caves: members suggest, a webmaster approves, paired maps leave the list", async () => {
    const unpaired = async (auth) => { const r = await request(app).get("/api/map-pairing/maps").set(auth); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.maps.map((m) => m.key); };
    const key = "scan:0084-M01F-WarrenCave.gif";
    // maps that came before uploads had to name their cave aren't paired yet
    for (const k of [key, "scan:0084-M10-Warren_overlay.pdf"]) await request(app).post("/api/map-links").set(wm).send({ key: k, caveId: "FAL001", action: "unlink" });
    assert.ok((await unpaired(member)).includes(key));
    // a member's pairing waits
    let r = await request(app).post("/api/map-pairing").set(member).send({ key, caveId: "FAL001" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.pending, true);
    const listed = (await request(app).get("/api/map-pairing/maps").set(member)).body.maps.find((m) => m.key === key);
    assert.equal(listed.waiting[0].caveId, "FAL001");
    assert.equal((await request(app).post("/api/map-pairing").set(member).send({ key, caveId: "NOPE01" })).status, 400);
    const props = (await request(app).get("/api/map-pairing/proposals").set(wm)).body;
    assert.equal(props.length, 1);
    r = await request(app).post(`/api/map-pairing/proposals/${props[0].id}`).set(wm).send({ decision: "approve" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    // paired: gone from everyone's list, on the cave's profile, can't be paired again
    assert.ok(!(await unpaired(member)).includes(key));
    assert.ok(!(await unpaired(wm)).includes(key));
    const profile = (await request(app).get("/api/caves/FAL001/profile").set(member)).body;
    assert.ok(profile.maps.some((m) => m.key === key && m.link === "linked"));
    assert.equal((await request(app).post("/api/map-pairing").set(wm).send({ key, caveId: "FAL001" })).status, 409);
    // the same cave takes another map too, straight away from a webmaster
    r = await request(app).post("/api/map-pairing").set(wm).send({ key: "scan:0084-M10-Warren_overlay.pdf", caveId: "FAL001" });
    assert.equal(r.body.paired, true);
    const again = (await request(app).get("/api/caves/FAL001/profile").set(wm)).body.maps.filter((m) => m.link === "linked");
    for (const k of [key, "scan:0084-M10-Warren_overlay.pdf"]) assert.ok(again.some((m) => m.key === k), k);
    assert.equal((await request(app).get("/api/map-pairing/proposals").set(wm)).body.length, 0);
  });

  test("Website Management shows how full the home server's drive is", async () => {
    let r = await request(app).get("/api/home-server/storage?usage=1").set(wm);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.reachable, true);
    assert.ok(r.body.totalBytes > 0 && r.body.freeBytes > 0 && r.body.freeBytes <= r.body.totalBytes, JSON.stringify(r.body));
    assert.ok(r.body.usage.maps.files >= 2 && r.body.usage.maps.bytes > 0, JSON.stringify(r.body.usage));
    // broken down: by map folder, by kind of file, the biggest files, and leftovers
    const maps = r.body.usage.maps;
    assert.equal(Object.values(maps.folders).reduce((n, f) => n + f.bytes, 0), maps.bytes);
    assert.ok(maps.folders.cavemaps && maps.folders.cavemaps.files >= 1, JSON.stringify(maps.folders));
    assert.equal(Object.values(maps.types).reduce((n, f) => n + f.files, 0), maps.files);
    assert.ok(maps.largest.length >= 1 && maps.largest[0].bytes >= maps.largest[maps.largest.length - 1].bytes);
    fs.mkdirSync(path.join(HOME.maps, ".partial"), { recursive: true });
    fs.writeFileSync(path.join(HOME.maps, ".partial", "leftover.part"), Buffer.alloc(1234));
    try {
      const left = (await request(app).get("/api/home-server/storage?usage=1").set(wm)).body.usage.maps;
      assert.ok(left.hidden.bytes >= 1234, "an unfinished upload counts as a leftover, not a map");
      assert.equal(left.bytes, maps.bytes);
    } finally { fs.rmSync(path.join(HOME.maps, ".partial", "leftover.part"), { force: true }); }
    r = await request(app).get("/api/home-server/storage").set(wm);
    assert.equal(r.body.usage, null);
  });

  test("a GIF that isn't really one is refused", async () => {
    const r = await directUpload(wm, { kind: "map", name: "fake.gif", body: Buffer.from("not a picture at all") });
    assert.notEqual((r.finish || r.state || r.put || r.start).status, 200);
    assert.ok(!fs.existsSync(path.join(HOME.maps, "cavemaps", "fake.gif")));
  });

  test("a zip of maps is unpacked: each file checked, sorted, and the rest listed as skipped", async () => {
    const zip = makeZip([
      ["Maps/0092-L01-AlachuaGreenSink.gif", GIF, true],
      ["Maps/sub folder/0095 Daves.pdf", PDF, true],
      ["Maps/Geo Survey.tif", TIFF, false],
      ["Maps/Line Plot.shp", Buffer.from("shp"), true],
      ["Maps/Line Plot.shx", Buffer.from("shx"), true],
      ["Maps/Line Plot.dbf", Buffer.from("dbf"), true],
      ["Maps/trip.mp4", Buffer.from("not really a video"), false],
      ["Maps/notes.txt", Buffer.from("hello"), true],
      ["Maps/bogus.pdf", Buffer.from("not a pdf"), true],
      ["__MACOSX/Maps/._0095 Daves.pdf", Buffer.from("junk"), false],
      ["Maps/", Buffer.alloc(0), false],
    ]);
    const r = await directUpload(wm, { kind: "map", name: "All the maps.zip", body: zip });
    assert.equal(r.finish && r.finish.status, 200, JSON.stringify(r.finish ? r.finish.body : r));
    const b = r.finish.body;
    assert.equal(b.unpacked, true);
    assert.deepEqual(b.files.sort(), ["0092-L01-AlachuaGreenSink.gif", "0095_Daves.pdf", "Geo_Survey.tif", "Line_Plot.dbf", "Line_Plot.shp", "Line_Plot.shx"]);
    assert.deepEqual(b.skipped.map((x) => x.name).sort(), ["bogus.pdf", "notes.txt", "trip.mp4"]);
    assert.match(b.skipped.find((x) => x.name === "trip.mp4").reason, /YouTube/);
    assert.ok(fs.existsSync(path.join(HOME.maps, "cavemaps", "0095_Daves.pdf")));
    assert.ok(fs.existsSync(path.join(HOME.maps, "geotiff", "Geo_Survey.tif")));
    assert.ok(fs.existsSync(path.join(HOME.maps, "shapefiles", "Line_Plot.shp")));
    assert.ok(!fs.existsSync(path.join(HOME.maps, "shapefiles", "All_the_maps.zip")), "the zip itself isn't kept");
    assert.ok((await collection(wm)).includes("0092-L01-AlachuaGreenSink.gif"));
    const o = await overlays(wm);
    assert.ok(o.includes("Geo_Survey") && o.includes("Line_Plot"), JSON.stringify(o));
  });

  test("a file already on the site is skipped, not replaced", async () => {
    const r = await directUpload(wm, { kind: "map", name: "again.zip", body: makeZip([["0095 Daves.pdf", Buffer.from("%PDF-1.4 new"), true], ["fresh.pdf", PDF, true]]) });
    assert.equal(r.finish.status, 200, JSON.stringify(r.finish.body));
    assert.deepEqual(r.finish.body.files, ["fresh.pdf"]);
    assert.match(r.finish.body.skipped[0].reason, /already on the site/);
    assert.equal(fs.readFileSync(path.join(HOME.maps, "cavemaps", "0095_Daves.pdf"), "utf8"), PDF.toString());
  });

  test("a zip that is one shapefile is kept whole", async () => {
    const zip = makeZip([["Cave Line.shp", Buffer.from("s"), true], ["Cave Line.shx", Buffer.from("x"), true], ["Cave Line.dbf", Buffer.from("d"), true], ["Cave Line.prj", Buffer.from("p"), true]]);
    const r = await directUpload(wm, { kind: "map", name: "Cave Line.zip", body: zip });
    assert.equal(r.finish.status, 200, JSON.stringify(r.finish.body));
    assert.ok(fs.existsSync(path.join(HOME.maps, "shapefiles", "Cave_Line.zip")));
    assert.ok(!fs.existsSync(path.join(HOME.maps, "shapefiles", "Cave_Line.shp")));
  });

  test("a member's zip waits for review, file by file", async () => {
    const r = await directUpload(member, { kind: "map", name: "member maps.zip", body: makeZip([["m1.pdf", PDF, true], ["m2.gif", GIF, true]]) });
    assert.equal(r.finish.status, 200, JSON.stringify(r.finish.body));
    assert.equal(r.finish.body.pendingReview, true);
    assert.ok((await collection(member)).includes("m1.pdf"), "the uploader sees it");
    assert.ok(!(await collection(other2)).includes("m1.pdf"), "other members don't");
    assert.equal((await request(app).get("/cave-maps-collection/m1.pdf").set(other2)).status, 404);
    const reviews = (await request(app).get("/api/map-reviews").set(wm)).body.filter((x) => x.kind === "scan");
    assert.deepEqual(reviews.map((x) => x.name).sort(), ["m1.pdf", "m2.gif"]);
    for (const x of reviews) assert.equal((await request(app).post(`/api/map-reviews/${encodeURIComponent(x.key)}`).set(wm).send({ decision: x.name === "m1.pdf" ? "approve" : "reject" })).status, 200);
    assert.ok((await collection(other2)).includes("m1.pdf"));
    assert.ok(!fs.existsSync(path.join(HOME.maps, "cavemaps", "m2.gif")), "rejected scans are deleted");
  });
});

describe("webmasters rename map files", () => {
  const rename = (auth, key, name) => request(app).post("/api/cave-maps/rename").set(auth).send({ key, name });

  test("a scanned map is renamed on the file server, its cave pairing comes with it", async () => {
    const up = await directUpload(wm, { kind: "map", name: "old_scan_name.gif", body: GIF });
    assert.equal(up.finish.status, 200);
    await request(app).post("/api/map-pairing").set(wm).send({ key: "scan:old_scan_name.gif", caveId: "FAL001" });
    const r = await rename(wm, "scan:old_scan_name.gif", "0001-M01 Gulch Hollow.gif");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.filename, "0001-M01_Gulch_Hollow.gif");
    assert.ok(fs.existsSync(path.join(HOME.maps, "cavemaps", "0001-M01_Gulch_Hollow.gif")));
    assert.ok(!fs.existsSync(path.join(HOME.maps, "cavemaps", "old_scan_name.gif")));
    const profile = (await request(app).get("/api/caves/FAL001/profile").set(wm)).body;
    assert.ok(profile.maps.some((m) => m.key === "scan:0001-M01_Gulch_Hollow.gif" && m.link === "linked"));
    const list = (await request(app).get("/api/cave-maps-collection/list").set(wm)).body.map((m) => m.filename);
    assert.ok(list.includes("0001-M01_Gulch_Hollow.gif") && !list.includes("old_scan_name.gif"));
  });

  test("every part of a shapefile is renamed together", async () => {
    for (const ext of ["shp", "shx", "dbf", "prj"]) {
      const r = await directUpload(wm, { kind: "map", name: `outline.${ext}`, body: Buffer.from(ext) });
      assert.equal(r.finish.status, 200);
    }
    const r = await rename(wm, "shapefile:outline", "Gulch Hollow outline");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.key, "shapefile:Gulch_Hollow_outline");
    for (const ext of ["shp", "shx", "dbf", "prj"]) {
      assert.ok(fs.existsSync(path.join(HOME.maps, "shapefiles", `Gulch_Hollow_outline.${ext}`)), ext);
      assert.ok(!fs.existsSync(path.join(HOME.maps, "shapefiles", `outline.${ext}`)), ext);
    }
  });

  test("names that are taken and unknown maps are refused", async () => {
    const up = await directUpload(wm, { kind: "map", name: "second.gif", body: GIF });
    assert.equal(up.finish.status, 200);
    assert.equal((await rename(wm, "scan:second.gif", "0001-M01_Gulch_Hollow")).status, 409);
    assert.ok(fs.existsSync(path.join(HOME.maps, "cavemaps", "second.gif")));
    assert.equal((await rename(wm, "scan:nope.gif", "x")).status, 404);
    assert.equal((await rename(wm, "scan:second.gif", "second")).status, 400);
  });
});

describe("webmasters delete map files", () => {
  const del = (auth, key) => request(app).post("/api/cave-maps/delete").set(auth).send({ key });

  test("a GeoTIFF is deleted from the file server, with its cave pairing", async () => {
    const up = await directUpload(wm, { kind: "map", name: "to_delete_geo.tif", body: TIFF });
    assert.equal(up.finish.status, 200, JSON.stringify(up.finish.body));
    const key = "geotiff:to_delete_geo.tif";
    await request(app).post("/api/map-pairing").set(wm).send({ key, caveId: "FAL001" });
    assert.ok(fs.existsSync(path.join(HOME.maps, "geotiff", "to_delete_geo.tif")));
    const r = await del(wm, key);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(!fs.existsSync(path.join(HOME.maps, "geotiff", "to_delete_geo.tif")));
    const profile = (await request(app).get("/api/caves/FAL001/profile").set(wm)).body;
    assert.ok(!profile.maps.some((m) => m.key === key), "the pairing is gone too");
    assert.equal((await del(wm, key)).status, 404, "and it's gone");
  });

  test("every part of a shapefile goes, other shapefiles stay", async () => {
    for (const base of ["gone_outline", "kept_outline"]) for (const ext of ["shp", "shx", "dbf", "prj"]) {
      const r = await directUpload(wm, { kind: "map", name: `${base}.${ext}`, body: Buffer.from(ext) });
      assert.equal(r.finish.status, 200);
    }
    const r = await del(wm, "shapefile:gone_outline");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.removed, 4);
    for (const ext of ["shp", "shx", "dbf", "prj"]) {
      assert.ok(!fs.existsSync(path.join(HOME.maps, "shapefiles", `gone_outline.${ext}`)), ext);
      assert.ok(fs.existsSync(path.join(HOME.maps, "shapefiles", `kept_outline.${ext}`)), ext);
    }
  });

  test("a scanned map can be deleted; unknown maps and signed-out requests are refused", async () => {
    const up = await directUpload(wm, { kind: "map", name: "scan_to_delete.gif", body: GIF });
    assert.equal(up.finish.status, 200);
    assert.equal((await request(app).post("/api/cave-maps/delete").send({ key: "scan:scan_to_delete.gif" })).status, 401);
    assert.ok(fs.existsSync(path.join(HOME.maps, "cavemaps", "scan_to_delete.gif")));
    assert.equal((await del(wm, "scan:scan_to_delete.gif")).status, 200);
    assert.ok(!fs.existsSync(path.join(HOME.maps, "cavemaps", "scan_to_delete.gif")));
    assert.equal((await del(wm, "scan:never_there.gif")).status, 404);
    assert.equal((await del(wm, "")).status, 400);
  });
});

describe("webmasters rename photos", () => {
  test("the file and every narrative's link to it are renamed", async () => {
    const r = await directUpload(wm, { kind: "photo", name: "IMG_0001.png", type: "image/png", body: PNG });
    assert.equal(r.finish.status, 200);
    const old = path.basename(r.finish.body.imageUrl);
    fs.mkdirSync(process.env.NARRATIVE_DIR, { recursive: true });
    const nf = path.join(process.env.NARRATIVE_DIR, "REN001.json");
    fs.writeFileSync(nf, JSON.stringify([{ user: "caver1", timestamp: 1, html: `<p>x</p><img src="/cave-pictures/${old}">`, images: [{ url: `/cave-pictures/${old}`, alt: "a" }] }]));
    const res = await request(app).post("/api/cave-pictures/rename").set(wm).send({ file: old, name: "Gulch Hollow entrance" });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.file, "Gulch_Hollow_entrance.png");
    assert.ok(fs.existsSync(path.join(HOME.pictures, "Gulch_Hollow_entrance.png")));
    assert.ok(!fs.existsSync(path.join(HOME.pictures, old)));
    const n = JSON.parse(fs.readFileSync(nf, "utf8"))[0];
    assert.equal(n.images[0].url, "/cave-pictures/Gulch_Hollow_entrance.png");
    assert.ok(n.html.includes("/cave-pictures/Gulch_Hollow_entrance.png") && !n.html.includes(old));
    // a taken name, a missing photo
    const r2 = await directUpload(wm, { kind: "photo", name: "IMG_0002.png", type: "image/png", body: PNG });
    const second = path.basename(r2.finish.body.imageUrl);
    assert.equal((await request(app).post("/api/cave-pictures/rename").set(wm).send({ file: second, name: "Gulch_Hollow_entrance" })).status, 409);
    assert.equal((await request(app).post("/api/cave-pictures/rename").set(wm).send({ file: "nope.png", name: "x" })).status, 404);
    assert.equal((await request(app).post("/api/cave-pictures/rename").set(wm).send({ file: "../users.json", name: "x" })).status, 400);
    fs.unlinkSync(nf);
  });
});

describe("deleted and missing photos don't show on the cave profile", () => {
  test("a photo whose file is gone, or that was deleted, is left out of the text and the photo strip", async () => {
    const r = await directUpload(wm, { kind: "photo", name: "keep.png", type: "image/png", body: PNG });
    const keep = path.basename(r.finish.body.imageUrl);
    const r2 = await directUpload(wm, { kind: "photo", name: "gone.png", type: "image/png", body: PNG });
    const gone = path.basename(r2.finish.body.imageUrl);
    fs.mkdirSync(process.env.NARRATIVE_DIR, { recursive: true });
    const nf = path.join(process.env.NARRATIVE_DIR, "FAL001.json");
    const before = fs.existsSync(nf) ? fs.readFileSync(nf, "utf8") : null;
    fs.writeFileSync(nf, JSON.stringify([{ user: "caver1", timestamp: "t1",
      html: `<p>Hi</p><img src="/cave-pictures/${keep}"><img src="/cave-pictures/lost_long_ago.png"><img src="/cave-pictures/${gone}">`,
      images: [{ url: `/cave-pictures/${keep}` }, { url: "/cave-pictures/lost_long_ago.png" }, { url: `/cave-pictures/${gone}` }] }]));
    // deleting one takes it out of the text too
    const del = await request(app).delete("/delete-narrative-image").set(wm).send({ caveId: "FAL001", narrativeTimestamp: "t1", narrativeUser: "caver1", imageIndex: 2, imageUrl: `/cave-pictures/${gone}` });
    assert.equal(del.status, 200, JSON.stringify(del.body));
    const saved = JSON.parse(fs.readFileSync(nf, "utf8"))[0];
    assert.ok(!saved.html.includes(gone), "gone from the text");
    assert.ok(saved.html.includes(keep), "the other photos stay");
    const prof = (await request(app).get("/api/caves/FAL001/profile").set(member)).body;
    const n = prof.narratives[0];
    assert.deepEqual(n.images.map((im) => im.url), [`/cave-pictures/${keep}`], "only the photo that exists");
    assert.ok(!/<img/i.test(n.html), "no photos left in the text: one is missing, the other is in the strip");
    assert.match(n.html, /Hi/);
    if (before === null) fs.unlinkSync(nf); else fs.writeFileSync(nf, before);
  });
});

describe("videos are never uploaded", () => {
  const MP4 = Buffer.concat([Buffer.from("00000020667479706d703432", "hex"), Buffer.alloc(64, 1)]);
  test("a video by name or type is refused before anything is sent, with the YouTube message", async () => {
    for (const [kind, name, type] of [["photo", "dive.mp4", "video/mp4"], ["photo", "clip.jpg", "video/quicktime"], ["map", "survey.MOV", ""]]) {
      const r = await directUpload(member, { kind, name, type, body: MP4 });
      assert.equal(r.start.status, 415, name);
      assert.equal(r.start.body.video, true);
      assert.match(r.start.body.error, /YouTube/);
    }
  });
  test("a video renamed to look like a map is refused by the data server", async () => {
    const r = await directUpload(member, { kind: "map", name: "Sneaky.zip", body: MP4 });
    assert.equal(r.start.status, 200);
    assert.notEqual((r.finish || r.state || r.put).status, 200, JSON.stringify(r.finish || r.state || r.put));
    assert.match(JSON.stringify((r.finish || r.state || r.put).body), /YouTube/);
    assert.ok(!fs.existsSync(path.join(HOME.maps, "shapefiles", "Sneaky.zip")));
  });
});

describe("Update Home Server", () => {
  const SCRIPT = "/api/home-server/update-script";
  const fetchScript = (secret = SECRET) => request(app).get(SCRIPT).set(signing.apiHeaders(secret, "GET", SCRIPT)).set("User-Agent", "node");

  test("the script isn't given out before the button is pressed, or without the key", async () => {
    assert.equal((await fetchScript()).status, 409, "no update asked for");
    assert.equal((await request(app).get(SCRIPT).set("User-Agent", "node")).status, 404, "unsigned");
    assert.equal((await fetchScript("ab".repeat(32))).status, 404, "wrong key");
  });

  test("only a webmaster can press it", async () => {
    assert.equal((await request(app).post("/api/home-server/update").set(member)).status, 403);
    assert.equal((await request(app).post("/api/home-server/update")).status, 401);
  });

  test("pressing it asks the file server, which leaves the nudge for its updater; then the signed script is served once per signature", async () => {
    fs.writeFileSync(path.join(UPDATE_DIR, "status.json"), JSON.stringify({ state: "done", message: "Updated", at: "2026-01-01T00:00:00Z", log: "" }));
    const r = await request(app).post("/api/home-server/update").set(wm);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(fs.existsSync(path.join(UPDATE_DIR, "requested")), "the updater's nudge is written");
    assert.ok(!fs.existsSync(path.join(UPDATE_DIR, "status.json")), "the old result is cleared");

    const check = await request(app).post("/api/home-server/check").set(wm);
    assert.equal(check.body.health.updater, true);
    assert.equal(check.body.health.update.state, "requested");

    const headers = signing.apiHeaders(SECRET, "GET", SCRIPT);
    const got = await request(app).get(SCRIPT).set(headers).set("User-Agent", "node");
    assert.equal(got.status, 200);
    assert.ok(got.text.startsWith("#!/usr/bin/env bash"));
    assert.ok(got.text.includes(SECRET), "carries the shared key");
    assert.ok(got.text.includes("write_file fcs-update.sh"), "and the updater itself");
    assert.equal((await request(app).get(SCRIPT).set(headers).set("User-Agent", "node")).status, 404, "the same signed request can't be sent twice");

    // the updater's result shows, and a failure is emailed once
    fs.rmSync(path.join(UPDATE_DIR, "requested"), { force: true });
    fs.writeFileSync(path.join(UPDATE_DIR, "status.json"), JSON.stringify({ state: "failed", message: "The update stopped: no internet", at: "2026-12-20T10:00:00Z", log: "line 1\nStopped: no internet" }));
    const lines = [];
    const originalLog = console.log;
    console.log = (...a) => { lines.push(a.join(" ")); };
    try {
      await app.locals.checkHomeServerHealth();
      await app.locals.checkHomeServerHealth();
    } finally { console.log = originalLog; }
    assert.equal(lines.filter((l) => /Home file server: update failed/.test(l)).length, 1, lines.join("\n"));
    const after = await request(app).post("/api/home-server/check").set(wm);
    assert.equal(after.body.health.update.state, "failed");
    assert.match(after.body.health.update.log, /Stopped: no internet/);
    assert.equal((await fetchScript()).status, 409, "a finished update closes the door");
    fs.rmSync(path.join(UPDATE_DIR, "status.json"), { force: true });
  });
});

describe("Back Up to USB", () => {
  const REQ = path.join(BACKUP_DIR, "request.json");
  const ask = (body) => request(app).post("/api/home-server/backup").set(wm).send(body);

  test("only a webmaster can see it or press it", async () => {
    assert.equal((await request(app).get("/api/home-server/backup").set(member)).status, 403);
    assert.equal((await request(app).post("/api/home-server/backup").set(member).send({ action: "backup" })).status, 403);
    assert.equal((await request(app).post("/api/home-server/backup").send({ action: "backup" })).status, 401);
  });

  test("each button leaves the backup one request it knows; nothing else gets through", async () => {
    for (const action of ["scan", "backup"]) {
      const r = await ask({ action });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.deepEqual(JSON.parse(fs.readFileSync(REQ, "utf8")), { action });
      // a second one waits until the server has picked the first up
      assert.equal((await ask({ action: "scan" })).status, 502);
      fs.rmSync(REQ);
    }
    assert.equal((await ask({ action: "rm -rf /" })).status, 400);
    for (const device of ["/dev/sda; reboot", "/etc/passwd", "/dev/mmcblk0"]) {
      assert.equal((await ask({ action: "prepare", device, serial: "X1", size: "64000000000" })).status, 400, device);
    }
    assert.ok(!fs.existsSync(REQ));
    // signed by hand straight to the file server, a bad device is refused there too
    const bad = "/api/backup?action=prepare&device=%2Fdev%2Fsda%3Breboot&serial=x&size=1";
    const direct = await fetch(process.env.FILE_SERVER_URL + bad, { method: "POST", headers: signing.apiHeaders(SECRET, "POST", bad) });
    assert.equal(direct.status, 400);
    assert.ok(!fs.existsSync(REQ));

    const prep = await ask({ action: "prepare", device: "/dev/sdb", serial: "AA11", size: "64000000000" });
    assert.equal(prep.status, 200, JSON.stringify(prep.body));
    assert.deepEqual(JSON.parse(fs.readFileSync(REQ, "utf8")), { action: "prepare", device: "/dev/sdb", serial: "AA11", size: "64000000000" });
    fs.rmSync(REQ);

    assert.equal((await ask({ action: "stop" })).status, 200);
    assert.ok(fs.existsSync(path.join(BACKUP_DIR, "stop")));
    fs.rmSync(path.join(BACKUP_DIR, "stop"));
  });

  test("how it's going comes back from the home server, cleaned", async () => {
    fs.writeFileSync(BACKUP_STATUS, JSON.stringify({
      state: "done", job: "backup", message: "Backup finished. It's safe to unplug the stick.", safeToUnplug: true, passwordSet: true,
      usb: [{ device: "/dev/sdb", model: "Stick", serial: "AA11", size: 64e9, prepared: true, part: "/dev/sdb1" }],
      lastSuccess: { at: "2026-12-28T10:00:00Z", files: 12, bytes: 3000, snapshots: 2, secret: "nope" },
    }));
    const r = await request(app).get("/api/home-server/backup").set(wm);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.installed, true);
    assert.equal(r.body.state, "done");
    assert.equal(r.body.passwordSet, true);
    assert.equal(r.body.usb[0].prepared, true);
    assert.equal(r.body.usb[0].part, undefined);
    assert.equal(r.body.lastSuccess.files, 12);
    assert.equal(r.body.lastSuccess.secret, undefined);
    fs.rmSync(BACKUP_STATUS);
  });

  test("the backup itself: a request is checked before it's acted on", () => {
    const { readRequest } = require("../file-server/backup");
    const saved = process.env.FCS_BACKUP_REQUESTS;
    process.env.FCS_BACKUP_REQUESTS = BACKUP_DIR;
    try {
      // (backup.js reads its folders when it's loaded, so it's asked through a fresh copy)
      delete require.cache[require.resolve("../file-server/backup")];
      const fresh = require("../file-server/backup");
      fs.writeFileSync(REQ, JSON.stringify({ action: "prepare", device: "/dev/sda`reboot`", serial: "x", size: "1" }));
      assert.equal(fresh.readRequest(), null);
      assert.ok(!fs.existsSync(REQ), "a bad request is removed, not left to come round again");
      fs.symlinkSync(path.join(ROOT, "nowhere"), REQ);
      assert.equal(fresh.readRequest(), null, "a link isn't followed");
      assert.ok(!fs.existsSync(REQ) && !fs.lstatSync(BACKUP_DIR).isSymbolicLink());
      fs.writeFileSync(REQ, JSON.stringify({ action: "backup", extra: "ignored" }));
      assert.deepEqual(fresh.readRequest(), { action: "backup", device: undefined, serial: "", size: NaN });
      assert.ok(typeof readRequest === "function");
    } finally {
      if (saved === undefined) delete process.env.FCS_BACKUP_REQUESTS; else process.env.FCS_BACKUP_REQUESTS = saved;
      delete require.cache[require.resolve("../file-server/backup")];
    }
  });
});

describe("the ClamAV virus scan", () => {
  const { createScanner } = require("../file-server/virus-scan");
  // A stand-in for clamdscan that answers the way ClamAV does
  const fake = path.join(ROOT, "fake-clamdscan");
  before(() => {
    fs.writeFileSync(fake, `#!/bin/sh
f="$(eval echo \\$$#)"
if grep -q EICAR "$f"; then echo "$f: Eicar-Signature FOUND"; exit 1; fi
if grep -q BROKEN "$f"; then echo "ERROR: Can't connect to clamd"; exit 2; fi
echo "$f: OK"; exit 0
`, { mode: 0o755 });
  });

  test("clean, infected, and a scan that can't run", async () => {
    const scanner = createScanner({ command: fake });
    const file = path.join(ROOT, "scan-me");
    fs.writeFileSync(file, "hello");
    assert.deepEqual(await scanner.scan(file), { clean: true });
    fs.writeFileSync(file, "x EICAR x");
    assert.deepEqual(await scanner.scan(file), { clean: false, virus: "Eicar-Signature" });
    fs.writeFileSync(file, "BROKEN");
    const broken = await scanner.scan(file);
    assert.equal(broken.clean, false, "a failed scan never counts as clean");
    assert.match(broken.error, /Can't connect to clamd/);
    const missing = await createScanner({ command: path.join(ROOT, "no-such-clamdscan") }).scan(file);
    assert.equal(missing.clean, false);
    assert.match(missing.error, /isn't installed/);
    assert.equal(createScanner({ command: "off" }).enabled, false);
  });
});
