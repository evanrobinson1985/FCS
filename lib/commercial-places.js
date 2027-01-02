// Businesses at Florida's caves and springs, from OpenStreetMap (via the
// public Overpass service): dive resorts and dive sites, and attractions,
// campgrounds and resorts named for a spring, cave, cavern, sink, grotto
// or den. Used by Website Management -> Find Commercial Caves
// (lib/cave-commercial.js). One statewide download, so no cave's location
// is sent anywhere. Places run by a government are left out (those caves
// are handled by the conservation lands tool). fetchImpl is injectable for
// tests.

const OVERPASS_URL = "https://overpass-api.de/api/interpreter";
const NAMES = "[Ss]pring|[Cc]ave|[Cc]avern|[Ss]ink|[Gg]rotto|[Dd]en$|[Dd]en |[Bb]lue [Hh]ole";
const QUERY = `[out:json][timeout:180];
area["ISO3166-2"="US-FL"]->.fl;
(
  nwr["tourism"~"^(attraction|camp_site|caravan_site|theme_park|resort)$"]["name"~"${NAMES}"](area.fl);
  nwr["leisure"~"^(resort|park|water_park|swimming_area|nature_reserve)$"]["name"~"${NAMES}"]["fee"="yes"](area.fl);
  nwr["leisure"="resort"]["sport"="scuba_diving"](area.fl);
  nwr["tourism"]["sport"="scuba_diving"](area.fl);
  nwr["amenity"="dive_centre"]["tourism"](area.fl);
  nwr["natural"~"^(cave_entrance|spring)$"]["fee"="yes"](area.fl);
);
out tags geom;`;

// Run by a government: state or national parks and forests, counties,
// cities, water management districts...
const GOVERNMENT = /\b(state park|state forest|national (park|forest|wildlife|preserve)|county|city of|town of|department of|florida park service|division of recreation|fish and wildlife|water management|wildlife management|recreation area|state of florida|national park service|forest service)\b/i;
function isGovernment(t) {
  if (/^(government|public|state|county|municipal|national|federal|regional|local)$/i.test(t["operator:type"] || "")) return true;
  if (/^(public|state|municipal|national|government)$/i.test(t.ownership || "")) return true;
  return GOVERNMENT.test(`${t.name || ""} | ${t.operator || ""} | ${t.owner || ""}`);
}

function website(t) {
  let w = String(t.website || t["contact:website"] || t.url || "").split(";")[0].trim();
  if (!w) return null;
  if (!/^https?:\/\//i.test(w)) w = "https://" + w;
  try {
    const u = new URL(w);
    return (u.protocol === "https:" || u.protocol === "http:") && w.length <= 300 && !/[\s<>"'`]/.test(w) ? u.href : null;
  } catch { return null; }
}

function kind(t) {
  if (t.sport === "scuba_diving" || t.amenity === "dive_centre") return "dive site or resort";
  if (t.tourism === "camp_site" || t.tourism === "caravan_site") return "campground";
  if (t.tourism === "attraction" || t.tourism === "theme_park") return "attraction";
  if (t.tourism === "resort" || t.leisure === "resort") return "resort";
  return "fee site";
}

const closed = (g) => g && g.length >= 4 && g[0].lat === g[g.length - 1].lat && g[0].lon === g[g.length - 1].lon;
const ring = (g) => g.map((p) => [Math.round(p.lon * 1e6) / 1e6, Math.round(p.lat * 1e6) / 1e6]);

function geometryOf(el) {
  if (el.type === "node" && Number.isFinite(el.lat)) return { type: "Point", coordinates: [el.lon, el.lat] };
  if (el.type === "way" && Array.isArray(el.geometry)) {
    if (closed(el.geometry)) return { type: "Polygon", coordinates: [ring(el.geometry)] };
    const mid = el.geometry[Math.floor(el.geometry.length / 2)];
    return mid ? { type: "Point", coordinates: [mid.lon, mid.lat] } : null;
  }
  if (el.type === "relation") {
    const outers = (el.members || []).filter((m) => m.role === "outer" && closed(m.geometry)).map((m) => [ring(m.geometry)]);
    if (outers.length) return { type: "MultiPolygon", coordinates: outers };
    const b = el.bounds;
    if (b) return { type: "Point", coordinates: [(b.minlon + b.maxlon) / 2, (b.minlat + b.maxlat) / 2] };
  }
  return null;
}

// Overpass's answer as GeoJSON features, government places left out
function toFeatures(body) {
  const out = [];
  const seen = new Set();
  for (const el of (body && body.elements) || []) {
    const t = el.tags || {};
    if (!t.name || isGovernment(t)) continue;
    const key = `${el.type}/${el.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const geometry = geometryOf(el);
    if (!geometry) continue;
    out.push({ type: "Feature", geometry, properties: { name: String(t.name).slice(0, 200), kind: kind(t), website: website(t), osm: key } });
  }
  return out;
}

async function fetchCommercialPlaces(fetchImpl = fetch) {
  const r = await fetchImpl(OVERPASS_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "FCKS-cave-database/1.0" },
    body: new URLSearchParams({ data: QUERY }).toString(),
    signal: AbortSignal.timeout(200000),
  });
  if (!r.ok) throw new Error(`answered ${r.status}`);
  const text = await r.text();
  if (text.length > 30 * 1024 * 1024) throw new Error("answer too large");
  let body;
  try { body = JSON.parse(text); } catch { throw new Error("answer wasn't JSON"); }
  if (body.remark && /error|timed out/i.test(body.remark) && !(body.elements || []).length) throw new Error(body.remark.slice(0, 200));
  const features = toFeatures(body);
  if (!features.length) throw new Error("no places returned");
  return { style: {}, name: "Commercial places", geojson: { type: "FeatureCollection", features } };
}

module.exports = { OVERPASS_URL, QUERY, isGovernment, toFeatures, fetchCommercialPlaces };
