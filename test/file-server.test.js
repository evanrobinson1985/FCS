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

const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000" + "1f15c4890000000a49444154789c6360000000020001e221bc330000000049454e44ae426082", "hex");

before(async () => {
  fileServer = createFileServer({ secret: SECRET, siteOrigin: SITE, picturesDir: HOME.pictures, mapsDir: HOME.maps, log: () => {} });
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
  for (const [username, role] of [["boss", "webmaster"], ["caver", "member"]]) {
    users.push({ id: `${role}-${username}`, username, email: `${username}@example.com`, passwordHash: await bcrypt.hash("SomePassword123!", 4),
      fullName: username, role, status: "active", allowedStates: [], created: new Date().toISOString(), isEmailVerified: true, loginIPs: [] });
  }
  fs.writeFileSync(path.join(process.env.DATA_DIR, "users.json"), JSON.stringify(users));

  request = require("supertest");
  app = require("../server");
  const login = async (u) => `Bearer ${(await request(app).post("/api/login").send({ username: u, password: "SomePassword123!" })).body.token}`;
  wm = { Authorization: await login("boss") };
  member = { Authorization: await login("caver") };
});

after(async () => {
  await new Promise((r) => fileServer.close(r));
});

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
  test("a narrative photo is stored on the file server and shown through a signed link", async () => {
    const up = await request(app).post("/upload-narrative-image").set(member).attach("image", PNG, "photo.png");
    assert.equal(up.status, 200, JSON.stringify(up.body));
    const name = path.basename(up.body.imageUrl);
    assert.ok(fs.existsSync(path.join(HOME.pictures, name)), "on the file server");
    assert.ok(!fs.existsSync(path.join(process.env.CAVE_PICTURES_DIR, name)), "not on the website's server");

    assert.equal((await request(app).get(up.body.imageUrl)).status, 401, "still needs a login");
    const res = await request(app).get(up.body.imageUrl).set(member);
    assert.equal(res.status, 302);
    assert.ok(res.headers.location.startsWith(`${base}/f/pictures/${name}?`));
    const img = await fetch(res.headers.location);
    assert.equal(img.status, 200);
    assert.deepEqual(Buffer.from(await img.arrayBuffer()), PNG);

    const dl = await request(app).get(`/download-narrative-image/${name}`).set(member);
    assert.equal(dl.status, 302);
    assert.match(dl.headers.location, /[?&]d=1/);
  });

  test("cave maps upload, list, check, download (logged) and delete on the file server", async () => {
    const up = await request(app).post("/api/cave-maps/upload").set(wm)
      .attach("mapFiles", Buffer.from("TIFFDATA"), "Gulch_Hollow_survey.tif")
      .attach("mapFiles", Buffer.from("shp"), "lines.shp")
      .attach("mapFiles", Buffer.from("shx"), "lines.shx")
      .attach("mapFiles", Buffer.from("dbf"), "lines.dbf");
    assert.equal(up.status, 200, JSON.stringify(up.body));
    assert.ok(fs.existsSync(path.join(HOME.maps, "geotiff", "Gulch_Hollow_survey.tif")));
    assert.ok(fs.existsSync(path.join(HOME.maps, "shapefiles", "lines.dbf")));
    assert.deepEqual(fs.readdirSync(path.join(process.env.DATA_DIR, "upload-tmp")), [], "temporary copies removed");

    const again = await request(app).post("/api/cave-maps/upload").set(wm).attach("mapFiles", Buffer.from("new"), "Gulch_Hollow_survey.tif");
    assert.equal(again.status, 400, "an existing map is never silently replaced");
    assert.equal(fs.readFileSync(path.join(HOME.maps, "geotiff", "Gulch_Hollow_survey.tif"), "utf8"), "TIFFDATA");

    const list = await request(app).get("/api/cave-maps/list").set(member);
    assert.ok(list.body.some((m) => m.type === "geotiff" && m.name === "Gulch_Hollow_survey"));
    assert.ok(list.body.some((m) => m.type === "shapefile" && m.name === "lines"));
    const check = await request(app).get("/api/cave-maps/validate/shapefile/lines").set(member);
    assert.equal(check.body.isValid, true);

    const go = await request(app).get("/cave-maps/geotiff/Gulch_Hollow_survey.tif").set(member);
    assert.equal(go.status, 302);
    assert.equal(await (await fetch(go.headers.location)).text(), "TIFFDATA");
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
      const up = await request(app).post("/upload-narrative-image").set(member).attach("image", PNG, "photo.png");
      assert.equal(up.status, 503);
      assert.equal((await request(app).get("/api/cave-database").set(member)).status, 200, "cave data still loads");
    } finally {
      fileServer = createFileServer({ secret: SECRET, siteOrigin: SITE, picturesDir: HOME.pictures, mapsDir: HOME.maps, log: () => {} });
      await new Promise((r) => fileServer.listen(Number(base.split(":").pop()), "127.0.0.1", r));
    }
  });
});
