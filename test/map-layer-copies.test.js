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

const geo = require("../lib/cave-geology");
const land = require("../lib/cave-land");
const square = (props) => ({ type: "Feature", properties: props, geometry: { type: "Polygon", coordinates: [[[-82, 29], [-81, 29], [-81, 30], [-82, 30], [-82, 29]]] } });
const coords = (c) => (c.lat == null ? null : { lat: c.lat, lng: c.lng });

test("geology: the map's units become the database's codes", () => {
  assert.equal(geo.codeForUnit({ genericSym: "To", name: "Ocala Limestone" }), "OC");
  assert.equal(geo.codeForUnit({ genericSym: "Thc", name: "Hawthorn Group, Coosawhatchie Formation" }), "HA");
  assert.equal(geo.codeForUnit({ genericSym: "Tch", name: "Chatahoochee Formation" }), "CH");
  assert.equal(geo.codeForUnit({ genericSym: "Tmb", name: "Marianna-Bridgeboro" }), "MA");
  assert.equal(geo.codeForUnit({ genericSym: "Ts", name: "Suwannee Limestone" }), "SU");
  assert.equal(geo.codeForUnit({ genericSym: "Tsm", name: "Suwannee Limestone - Marianna Limestone undiff" }), null, "mixed unit: no guess");
  assert.equal(geo.codeForUnit({ genericSym: "Qu", name: "Undifferentiated sediments" }), null);
});

test("geology: each cave is sorted by what the map says", () => {
  const copy = { geojson: { features: [square({ name: "Ocala Limestone", genericSym: "To" })] } };
  const rows = geo.checkCaves([
    { id: "A", lat: 29.5, lng: -81.5 },
    { id: "B", lat: 29.5, lng: -81.5, geology: "OC" },
    { id: "C", lat: 29.5, lng: -81.5, geology: "HA" },
    { id: "D", lat: 25, lng: -80 },
    { id: "E" },
    { id: "F", lat: 29.0005, lng: -81.5 },
  ], copy, coords);
  assert.deepEqual(rows.map((r) => r.status), ["fill", "same", "differs", "unmapped", "noLocation", "fill"]);
  assert.equal(rows[0].nearEdge, false);
  assert.equal(rows[5].nearEdge, true, "55 m from the edge");
});

test("owner: bare entries matching the land's kind are filled; other entries aren't replaced unasked", () => {
  const copy = { geojson: { features: [square({ MANAME: "Test Forest", MATYPE2: "Federal", MANAGING_A: "Test Service", OWNER: "Test Service" })] } };
  const rows = land.checkCaves([
    { id: "A", lat: 29.5, lng: -81.5 },
    { id: "B", lat: 29.5, lng: -81.5, ownerInfo: "Federal" },
    { id: "C", lat: 29.5, lng: -81.5, ownerInfo: "Private" },
    { id: "D", lat: 29.5, lng: -81.5, ownerInfo: "Test Forest, ranger station", entryStatus: "K" },
    { id: "E", lat: 25, lng: -80 },
  ], copy, coords);
  assert.deepEqual(rows.map((r) => r.status), ["fill", "fill", "differs", "same", "outside"]);
  assert.equal(rows[0].suggested, "Test Forest (Federal land, managed by Test Service)");
});

test("entry status: government conservation land sets G over an empty status or P only", () => {
  const gov = { geojson: { features: [square({ MANAME: "Test Forest", MATYPE2: "State", MANAGING_A: "Test Service" })] } };
  const rows = land.checkCaves([
    { id: "A", lat: 29.5, lng: -81.5 },
    { id: "B", lat: 29.5, lng: -81.5, entryStatus: "P" },
    { id: "C", lat: 29.5, lng: -81.5, entryStatus: "L" },
    { id: "D", lat: 29.5, lng: -81.5, entryStatus: "", ownerInfo: "Test Forest" },
  ], gov, coords);
  assert.deepEqual(rows.map((r) => r.statusTo), ["G", "G", null, "G"]);
  assert.equal(rows[3].status, "fill", "owner already right, status still to set");
  assert.equal(rows[3].ownerSame, true);
  const priv = { geojson: { features: [square({ MANAME: "Test Preserve", MATYPE2: "Private", MANAGING_A: "Test Trust" })] } };
  assert.equal(land.checkCaves([{ id: "E", lat: 29.5, lng: -81.5 }], priv, coords)[0].statusTo, null, "private conservation land isn't government");
});
