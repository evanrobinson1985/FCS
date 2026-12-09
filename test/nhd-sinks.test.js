const { test } = require("node:test");
const assert = require("node:assert/strict");
require("../httpdocs/js/nhd-sinks.js");
const { findSinks, osmToWater } = globalThis.NhdSinks;

// a 200 x 200 m area at 1 m, sloping gently west -> east, with a 3 m deep pit at (150, 100)
const b = { n: 29.0018, s: 29.0, e: -82.0, w: -82.00206 };
function grid() {
  const w = 200, h = 200, data = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const d = Math.hypot(x - 150, y - 100);
    data[y * w + x] = 20 - x * 0.02 - (d < 12 ? 3 * (1 - d / 12) : 0);
  }
  return { data, w, h, res: 1, bounds: b, nd: -100 };
}
const ll = (x, y) => [b.w + (x / 200) * (b.e - b.w), b.n - (y / 200) * (b.n - b.s)];

test("a stream that ends in a closed depression is a likely sink", () => {
  const nhd = { bounds: b, waterbodies: [], sinks: [], flowlines: [
    { id: "a", name: "Test Creek", ftype: 460, fcode: 46003, flowdir: 0, paths: [[ll(30, 100), ll(90, 100), ll(150, 100)]] },
  ] };
  const r = findSinks(nhd, grid());
  assert.equal(r.points.length, 1);
  assert.equal(r.points[0].verdict, "sinks");
  assert.ok(r.points[0].depression.depthM > 2);
  assert.equal(r.lines[0].sinkPoint, 1);
});

test("a stream that joins another, or reaches a lake, is not a sink", () => {
  const nhd = { bounds: b, sinks: [], flowlines: [
    { id: "a", ftype: 460, flowdir: 0, paths: [[ll(30, 40), ll(100, 60)]] },
    { id: "b", ftype: 460, flowdir: 0, paths: [[ll(100, 20), ll(100, 60), ll(110, 90)]] },
  ], waterbodies: [{ id: "w", ftype: 390, rings: [[ll(100, 80), ll(130, 80), ll(130, 110), ll(100, 110), ll(100, 80)]] }] };
  const r = findSinks(nhd, grid());
  assert.equal(r.points.length, 0);
});

test("a stream the map carries on underground is flagged as going underground", () => {
  const nhd = { bounds: b, waterbodies: [], sinks: [], flowlines: [
    { id: "a", name: "Santa Fe River", ftype: 558, flowdir: 0, paths: [[ll(20, 50), ll(80, 50)]] },
    { id: "c", name: "Santa Fe River", ftype: 420, flowdir: 0, paths: [[ll(80, 50), ll(190, 190)]] },
  ] };
  const r = findSinks(nhd, grid());
  assert.equal(r.points.length, 1);
  assert.equal(r.points[0].verdict, "underground");
});

test("OpenStreetMap water: streams, culverts, underground streams, lakes and sinkholes", () => {
  const g = (...xy) => xy.map(([x, y]) => { const [lon, lat] = ll(x, y); return { lon, lat }; });
  const osm = { elements: [
    { type: "way", id: 1, tags: { waterway: "stream", name: "Pit Run" }, geometry: g([30, 100], [90, 100], [150, 100]) },
    { type: "way", id: 2, tags: { waterway: "ditch", tunnel: "culvert" }, geometry: g([10, 10], [20, 10]) },
    { type: "way", id: 3, tags: { waterway: "stream", tunnel: "yes" }, geometry: g([10, 180], [40, 180]) },
    { type: "node", id: 4, tags: { natural: "sinkhole", sinkhole: "ponor", name: "Pit Swallet" }, ...(([lon, lat]) => ({ lon, lat }))(ll(150, 101)) },
    { type: "node", id: 5, tags: { natural: "sinkhole" }, ...(([lon, lat]) => ({ lon, lat }))(ll(60, 30)) },
    { type: "relation", id: 6, tags: { natural: "water" }, members: [
      { role: "outer", geometry: g([100, 150], [130, 150], [130, 180]) },
      { role: "outer", geometry: g([130, 180], [100, 180], [100, 150]) },
    ] },
  ] };
  const w = osmToWater(osm, b);
  assert.equal(w.source, "osm");
  assert.deepEqual(w.flowlines.map((f) => f.ftype), [460, 334, 420]);
  assert.equal(w.waterbodies.length, 1);
  assert.equal(w.waterbodies[0].rings[0].length, 5);
  assert.equal(w.sinks.length, 2);
  // a wetland around the pit
  w.wetlands = [{ code: "PFO1C", type: "Freshwater Forested/Shrub Wetland", acres: 0.2, rings: [[ll(140, 90), ll(160, 90), ll(160, 110), ll(140, 110), ll(140, 90)]] }];
  const r = findSinks(w, grid());
  const pit = r.points.find((p) => p.name === "Pit Run");
  assert.equal(pit.verdict, "sinks");
  assert.equal(pit.osmSinkhole, "swallet (ponor)");
  assert.equal(pit.wetland.code, "PFO1C");
  const lone = r.points.find((p) => p.how === "osm");
  assert.ok(lone, "an OpenStreetMap sinkhole on its own is still listed");
  assert.equal(r.wetlands.length, 1);
});
