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

test("springsheds: FDEP down, the statewide copy; a partial backup only when there's no copy yet", async () => {
  const fdep = ["ca.dep.state.fl.us", "ags.dep.state.fl.us"];
  const statewide = await mlc.fetchCopy("springsheds", { fetchImpl: fakeFetch(fdep), havePrevious: true });
  assert.match(statewide.sourceUrl, /Springsheds_PERCH/);
  assert.equal(statewide.partial, false);
  const down = [...fdep, "services1.arcgis.com"];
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

const cp = require("../lib/commercial-places");
const cc = require("../lib/cave-commercial");

test("OpenStreetMap places: shapes, websites, and government places left out", () => {
  const sq = [{ lat: 29, lon: -82 }, { lat: 29, lon: -81.99 }, { lat: 29.01, lon: -81.99 }, { lat: 29, lon: -82 }];
  const f = cp.toFeatures({ elements: [
    { type: "node", id: 1, lat: 29.5, lon: -82.5, tags: { name: "Test Springs Dive Resort", tourism: "camp_site", sport: "scuba_diving", website: "testsprings.example" } },
    { type: "way", id: 2, geometry: sq, tags: { name: "Test Cavern Campground", tourism: "camp_site", "contact:website": "https://camp.example/x" } },
    { type: "relation", id: 3, members: [{ role: "outer", geometry: sq }], tags: { name: "Test Grotto", tourism: "attraction" } },
    { type: "node", id: 4, lat: 29, lon: -82, tags: { name: "Test Springs State Park", tourism: "attraction" } },
    { type: "node", id: 5, lat: 29, lon: -82, tags: { name: "Test Sink", tourism: "attraction", "operator:type": "government" } },
    { type: "node", id: 6, lat: 29, lon: -82, tags: { tourism: "attraction" } },
    { type: "node", id: 7, lat: 29, lon: -82, tags: { name: "Bad Link Spring", tourism: "attraction", website: "javascript:alert(1)" } },
  ] });
  assert.deepEqual(f.map((x) => x.properties.name), ["Test Springs Dive Resort", "Test Cavern Campground", "Test Grotto", "Bad Link Spring"]);
  assert.equal(f[0].properties.website, "https://testsprings.example/");
  assert.equal(f[0].properties.kind, "dive site or resort");
  assert.equal(f[1].geometry.type, "Polygon");
  assert.equal(f[2].geometry.type, "MultiPolygon");
  assert.equal(f[3].properties.website, null, "only http(s) links");
});

test("commercial caves: inside a property or near a point; government land and far caves left out", () => {
  const places = { geojson: { features: [
    square({ name: "Test Campground", kind: "campground", website: "https://camp.example/" }),
    { type: "Feature", geometry: { type: "Point", coordinates: [-80.5, 27.5] }, properties: { name: "Test Dive Resort", kind: "dive site or resort", website: null } },
  ] } };
  const lands = { geojson: { features: [{ type: "Feature", properties: { MANAME: "Test State Park", MATYPE2: "State" },
    geometry: { type: "Polygon", coordinates: [[[-81.2, 29.8], [-81.0, 29.8], [-81.0, 30], [-81.2, 30], [-81.2, 29.8]]] } }] } };
  const r = cc.checkCaves([
    { id: "A", lat: 29.5, lng: -81.5 },
    { id: "B", lat: 29.5, lng: -81.5, entryStatus: "R" },
    { id: "C", lat: 29.5, lng: -81.5, entryStatus: "C", website: "https://own.example/" },
    { id: "D", lat: 27.501, lng: -80.5 },
    { id: "E", lat: 27.6, lng: -80.5 },
    { id: "F", lat: 29.9, lng: -81.1 },
    { id: "G" },
  ], places, lands, coords);
  assert.deepEqual(r.rows.map((x) => [x.id, x.status]), [["A", "fill"], ["B", "differs"], ["C", "same"], ["D", "fill"], ["F", "government"]]);
  assert.equal(r.rows[0].statusTo, "C");
  assert.equal(r.rows[0].websiteTo, "https://camp.example/");
  assert.equal(r.rows[2].websiteTo, null, "a cave's own website is kept");
  assert.equal(r.rows[3].inside, false);
  assert.ok(r.rows[3].metres > 100 && r.rows[3].metres < 120);
  assert.equal(r.notNear, 1);
  assert.equal(r.noLocation, 1);
});

test("commercial caves: the survey's own list is matched by county and name, Florida Caverns isn't on it", () => {
  const r = cc.checkCaves([
    { id: "FLV0001", county: "LV", name: "DEVIL'S DEN", entryStatus: "C" },
    { id: "FLV0002", county: "LV", name: "BLUE GROTTO", lat: 29.5, lng: -81.5 },
    { id: "FGC0003", county: "GC", name: "DEVILS EYE C SYSTEM DEVILS EAR", entryStatus: "N" },
    { id: "FMR0004", county: "MR", name: "PARADISE SPRING", entryStatus: "OD" },
    { id: "FAL0005", county: "AL", name: "DEVIL'S MILL HOPPER", lat: 25, lng: -80 },
    { id: "FJK0006", county: "JK", name: "Florida Caverns", lat: 25, lng: -80 },
    { id: "FMR0007", county: "LV", name: "Paradise Spring" },
  ], { geojson: { features: [] } }, null, coords);
  assert.deepEqual(r.rows.map((x) => [x.id, x.status, x.statusTo, x.websiteTo]), [
    ["FLV0001", "known", null, "https://devilsden.com/"],
    ["FLV0002", "known", "C", "https://www.divebluegrotto.com/"],
    ["FGC0003", "known", "C", "https://ginniespringsoutdoors.com/"],
    ["FMR0004", "known", "C", null],
  ]);
  assert.equal(r.notNear, 2);
});

test("the county boundaries copy asks only for Florida's counties", async () => {
  const asked = [];
  const fake = async (url) => {
    asked.push(url);
    const body = url.includes("/query?")
      ? { type: "FeatureCollection", features: [{ type: "Feature", properties: { NAME: "Test County", GEOID: "12999", INTPTLAT: "+29.5", INTPTLON: "-082.5", OBJECTID: 1 },
        geometry: { type: "Polygon", coordinates: [[[-83, 29], [-82, 29], [-82, 30], [-83, 29]]] } }] }
      : { name: "Counties", geometryType: "esriGeometryPolygon", drawingInfo: { renderer: { type: "simple", symbol: {} } } };
    return { ok: true, status: 200, text: async () => JSON.stringify(body), json: async () => body };
  };
  const copy = await mlc.fetchCopy("counties", { fetchImpl: fake });
  const q = asked.find((u) => u.includes("/query?"));
  assert.match(q, /tigerweb\.geo\.census\.gov/);
  assert.equal(new URL(q).searchParams.get("where"), "STATE='12'");
  assert.equal(new URL(q).searchParams.get("outFields"), "NAME,GEOID,INTPTLAT,INTPTLON");
  assert.equal(copy.geojson.features[0].properties.NAME, "Test County");
});
