// The website's copies of the map's FDEP layers (lib/map-layer-copies.js),
// for when FDEP's map servers are down.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const mlc = require("../lib/map-layer-copies");

// A fake ArcGIS world: hosts that are down answer 500
function fakeFetch(down) {
  const calls = [];
  const fn = async (url) => {
    calls.push(url);
    const host = new URL(url).host;
    if (down.includes(host)) return { ok: false, status: 500, text: async () => "" };
    const body = url.includes("/query?")
      ? { type: "FeatureCollection", features: [
        { type: "Feature", geometry: { type: "Polygon", coordinates: [[[-82, 29], [-81, 29], [-81, 30], [-82, 29]]] },
          properties: { OBJECTID: 1, name: "Test Limestone", genericSym: "Tx", Shape__Area: 5 } },
        { type: "Feature", geometry: null, properties: { name: "no shape" } },
      ] }
      : { name: "Layer", geometryType: "esriGeometryPolygon", drawingInfo: { renderer: { type: "uniqueValue", field1: "genericSym",
        uniqueValueInfos: [{ value: "Tx", label: "Test unit", symbol: { type: "esriSFS", color: [10, 20, 30, 255], outline: { color: [1, 2, 3, 255] } } }] } } };
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  };
  fn.calls = calls;
  return fn;
}

test("FDEP answers: the copy comes from FDEP, with its colours and without bookkeeping fields", async () => {
  const copy = await mlc.fetchCopy("geology", { fetchImpl: fakeFetch([]) });
  assert.match(copy.sourceUrl, /ca\.dep\.state\.fl\.us/);
  assert.equal(copy.geojson.features.length, 1);
  assert.deepEqual(copy.geojson.features[0].properties, { name: "Test Limestone", genericSym: "Tx" });
  assert.equal(copy.style.field, "genericSym");
  assert.deepEqual(copy.style.items[0], { value: "Tx", label: "Test unit", fill: [10, 20, 30, 255], line: [1, 2, 3, 255] });
});

test("both FDEP servers down: the backup source is used", async () => {
  const copy = await mlc.fetchCopy("aquifer", { fetchImpl: fakeFetch(["ca.dep.state.fl.us", "ags.dep.state.fl.us"]) });
  assert.match(copy.sourceUrl, /services1\.arcgis\.com/);
  assert.equal(copy.partial, false);
});

test("a partial backup is used only when there's no full copy yet", async () => {
  const down = ["ca.dep.state.fl.us", "ags.dep.state.fl.us"];
  const first = await mlc.fetchCopy("springsheds", { fetchImpl: fakeFetch(down) });
  assert.equal(first.partial, true);
  await assert.rejects(mlc.fetchCopy("springsheds", { fetchImpl: fakeFetch(down), havePrevious: true }));
});

test("everything down: an error naming each server", async () => {
  await assert.rejects(mlc.fetchCopy("geology", { fetchImpl: fakeFetch(["ca.dep.state.fl.us", "ags.dep.state.fl.us", "services1.arcgis.com"]) }),
    /ca\.dep.*ags\.dep.*services1/);
});
