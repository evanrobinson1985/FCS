// Florida subsidence reports (lib/subsidence-reports.js) and how Sink Scan
// ties them to the depressions it finds (httpdocs/js/sinkhole-scan.js).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const sr = require("../lib/subsidence-reports");

const ctx = { window: {}, document: {}, console };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "httpdocs", "js", "sinkhole-scan.js"), "utf8"), ctx);
const { matchReports, isReported } = ctx.window.SinkholeScan;

test("never asks the service for the reporter's name, city or zip", () => {
  for (const f of ["RPT_NAME", "OCITY", "OZIP", "RPT_SOURCE", "ACCESS_"]) {
    assert.ok(!sr.OUT_FIELDS.includes(f), f);
  }
});

test("a row is cleaned to the map's fields only", () => {
  const r = sr.cleanReport({
    REF_NUM: " 09-123 ", EVENT_DATE: Date.UTC(2004, 8, 15), TRUE_SINK: "Y", LATDD: 28.54, LONGDD: -82.43,
    COUNTY: "CITRUS", ACCURACY: "GPSSA", SINLNGTH: 20, SINWIDTH: 15, SINDEPTH: 0, REPAIR_S: "Repaired",
    SINSHAPE: "C", SLOPE: 90, WATSIN: "U", CAVVIS: "Y", SUBRATE: "R", SOILTYPE: "UNKNOWN",
    RPT_NAME: "Someone", OCITY: "Somewhere",
  });
  assert.equal(r.ref, "09-123");
  assert.equal(r.date, "2004-09-15");
  assert.equal(r.verified, "Y");
  assert.equal(r.precise, true);
  assert.equal(r.depthFt, null);
  assert.equal(r.shape, "Round");
  assert.equal(r.water, null);
  assert.equal(r.cave, "Yes");
  assert.equal(r.soil, null);
  assert.ok(!JSON.stringify(r).includes("Someone"));
  assert.ok(!JSON.stringify(r).includes("Somewhere"));
});

test("rows without a Florida location are dropped; odd status becomes unverified", () => {
  assert.equal(sr.cleanReport({ LATDD: 0, LONGDD: 0 }), null);
  assert.equal(sr.cleanReport({ LATDD: null, LONGDD: -82 }), null);
  assert.equal(sr.cleanReport({ LATDD: 28, LONGDD: -82, TRUE_SINK: "?" }).verified, "U");
});

test("accuracy codes", () => {
  assert.equal(sr.isPrecise("GPSWAAS"), true);
  assert.equal(sr.isPrecise("Parcel (< 5 acres): Max 368 ft"), true);
  assert.equal(sr.isPrecise("TWNRNG"), false);
  assert.match(sr.accuracyNote("QTR2"), /quarter section/);
});

test("downloads every page", async () => {
  const pages = [1000, 1000, 3];
  let calls = 0;
  const fake = async (url) => {
    assert.match(url, /outFields=REF_NUM/);
    assert.doesNotMatch(url, /RPT_NAME|OCITY/);
    const n = pages[calls++];
    return { ok: true, json: async () => ({ features: Array.from({ length: n }, (_, i) => ({ attributes: { REF_NUM: String(i), LATDD: 28, LONGDD: -82, TRUE_SINK: "N" } })) }) };
  };
  const all = await sr.fetchAllReports(fake);
  assert.equal(calls, 3);
  assert.equal(all.length, 2003);
});

// a square depression ~40 m across centred on 28.5, -82.4
const D = 0.00018;
const basin = () => ({ lat: 28.5, lng: -82.4, diamM: 40, areaM2: 1600, outline: [[28.5 - D, -82.4 - D], [28.5 + D, -82.4 - D], [28.5 + D, -82.4 + D], [28.5 - D, -82.4 + D]] });
const report = (o) => Object.assign({ verified: "Y", precise: true, accuracy: "GPS location" }, o);

test("a report inside a depression is tied to it, and it's always shown", () => {
  const f = basin(), r = report({ lat: 28.50005, lng: -82.40005 });
  matchReports([f], [r]);
  assert.equal(r.match, f);
  assert.equal(f.reports.length, 1);
  assert.equal(isReported(f), true);
});

test("the smallest depression holding the report wins over a bigger one around it", () => {
  const big = basin(); big.areaM2 = 100000; big.diamM = 300;
  big.outline = big.outline.map(([a, b]) => [28.5 + (a - 28.5) * 8, -82.4 + (b + 82.4) * 8]);
  const small = basin(), r = report({ lat: 28.5, lng: -82.4 });
  matchReports([big, small], [r]);
  assert.equal(r.match, small);
});

test("a GPS report just off the rim matches; one far away doesn't", () => {
  const f = basin();
  const near = report({ lat: 28.5 + D + 0.00008, lng: -82.4 });   // ~9 m outside
  const far = report({ lat: 28.5 + 0.002, lng: -82.4 });           // ~220 m away
  matchReports([f], [near, far]);
  assert.equal(near.match, f);
  assert.equal(far.match, null);
});

test("a parcel-located report may be further off; a roughly located one never matches", () => {
  const f = basin();
  const parcel = report({ lat: 28.5 + D + 0.0003, lng: -82.4, accuracy: "Located to the property parcel" }); // ~33 m outside
  const rough = report({ lat: 28.5, lng: -82.4, precise: false, accuracy: "Located to a section" });
  matchReports([f], [parcel, rough]);
  assert.equal(parcel.match, f);
  assert.equal(rough.match, null);
});

test("a 'not a sinkhole' report alone doesn't force a depression into view", () => {
  const f = basin();
  matchReports([f], [report({ lat: 28.5, lng: -82.4, verified: "N" })]);
  assert.equal(f.reports.length, 1);
  assert.equal(isReported(f), false);
});

test("obvious coordinate slips are corrected; others still left out", () => {
  const a = sr.cleanReport({ LATDD: 30.0383, LONGDD: 82.9404, ACCURACY: "GPS" });
  assert.deepEqual([a.lat, a.lng], [30.0383, -82.9404]);
  assert.match(a.accuracy, /corrected/);
  const b = sr.cleanReport({ LATDD: -82.158575, LONGDD: 29.211347 });
  assert.ok(Math.abs(b.lat - 29.2113) < 1e-3 && Math.abs(b.lng + 82.1586) < 1e-3);
  assert.equal(sr.cleanReport({ LATDD: 28.78, LONGDD: 0 }), null);
  assert.equal(sr.cleanReport({ LATDD: 0, LONGDD: -81.02 }), null);
  assert.doesNotMatch(sr.cleanReport({ LATDD: 28.5, LONGDD: -82.2 }).accuracy, /corrected/);
});

test("field notes are kept, with the old '. END. . .' filler taken off", () => {
  const r = sr.cleanReport({ LATDD: 28.5, LONGDD: -82.2, COMMENTS: "15 FT. DIAMETER SOFT SAND. END. . . . .", COMMENTS_2: "Moved to address given." });
  assert.deepEqual(r.notes, ["15 FT. DIAMETER SOFT SAND.", "Moved to address given."]);
  assert.deepEqual(sr.cleanReport({ LATDD: 28.5, LONGDD: -82.2, COMMENTS: ". ." }).notes, []);
});
