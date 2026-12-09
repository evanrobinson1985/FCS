const { test } = require("node:test");
const assert = require("node:assert/strict");
require("../httpdocs/js/nhd-sinks.js");
const { findSinks } = globalThis.NhdSinks;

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
