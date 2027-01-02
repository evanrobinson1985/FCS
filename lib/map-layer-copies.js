// The website's own copies of the Interactive Map's FDEP layers (geology,
// springsheds, the aquifer's water level), for when the state's map
// servers are down. The map always tries FDEP live first
// (httpdocs/js/data-layers.js); only when neither of FDEP's servers answers
// does it draw the copy kept here.
//
// Each copy is fetched from the first source that answers: FDEP's two
// servers, then a backup that holds the same (or the nearest) data. It's
// kept as simplified GeoJSON with the layer's colours, refreshed weekly.
// fetchImpl is injectable for tests.

const commercialPlaces = require("./commercial-places");

const FDEP_CA = "https://ca.dep.state.fl.us/arcgis/rest/services";
const FDEP_AGS = "https://ags.dep.state.fl.us/arcgis/rest/services";
// FDEP's own ArcGIS Online organisation (hosted by Esri, so it stays up
// when FDEP's servers don't)
const FDEP_AGOL = "https://services1.arcgis.com/nRHtyn3uE1kyzoYc/ArcGIS/rest/services";

const LAYERS = {
  geology: {
    sources: [
      { url: `${FDEP_CA}/OpenData/FGS_PUBLIC/MapServer/9`, label: "Florida Geological Survey (FDEP)" },
      { url: `${FDEP_AGS}/OpenData/FGS_PUBLIC/MapServer/9`, label: "Florida Geological Survey (FDEP)" },
      { url: `${FDEP_AGOL}/STATEMAP_Geology_NEW/FeatureServer/0`, label: "Florida Geological Survey (FDEP's ArcGIS Online copy)", backup: true },
    ],
  },
  springsheds: {
    sources: [
      { url: `${FDEP_CA}/OpenData/OFW/MapServer/2`, label: "FDEP (Outstanding Florida Springs)" },
      { url: `${FDEP_AGS}/OpenData/OFW/MapServer/2`, label: "FDEP (Outstanding Florida Springs)" },
      // FDEP's 27 Outstanding Florida Springs springsheds, statewide, as
      // copied to ArcGIS Online (its SPRINGSHED field names each one)
      { url: "https://services1.arcgis.com/59dBAbzYnRk8johU/arcgis/rest/services/Springsheds_PERCH/FeatureServer/0", label: "the 27 Outstanding Florida Springs springsheds (a copy of FDEP's layer on ArcGIS Online)", backup: true },
      // only the springs in its own district: used only when there's no
      // copy at all yet
      { url: "https://www25.swfwmd.state.fl.us/arcgis12/rest/services/BaseVector/MajorSpringsheds/MapServer/0", label: "Southwest Florida Water Management District (its district only)", partial: true, backup: true },
    ],
  },
  // Florida Natural Areas Inventory's conservation lands (FWC's server).
  // Not drawn from the copy (FWC's map is used live); kept so the cave
  // database's owner field can be filled in from it without sending any
  // cave's location to another server (Website Management). Finer
  // boundaries than the other layers: who owns a cave can turn on a park's
  // edge.
  lands: {
    offset: "0.0003",
    fields: ["MANAME", "MANAGING_A", "OWNER", "COOWNERS", "MATYPE2", "MA_WEBSITE", "MGRPHONE", "MGRINST"],
    sources: [
      { url: "https://gis.myfwc.com/mapping/rest/services/Projects_Other/Florida_Managed_Areas_FNAI/MapServer/0", label: "Florida Natural Areas Inventory (via FWC)" },
    ],
  },
  // Florida's 67 county boundaries (US Census Bureau TIGERweb), for the
  // Interactive Map's "Caves per county" layer (httpdocs/js/county-counts.js),
  // which counts the cave waypoints inside each one. INTPTLAT/INTPTLON is
  // the Census Bureau's point inside each county, where its count is shown.
  counties: {
    offset: "0.0005",
    where: "STATE='12'",
    fields: ["NAME", "GEOID", "INTPTLAT", "INTPTLON"],
    sources: [
      { url: "https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/State_County/MapServer/1", label: "US Census Bureau (TIGERweb)" },
    ],
  },
  // Businesses at caves and springs, from OpenStreetMap: for Website
  // Management -> Find Commercial Caves (lib/cave-commercial.js). Not a map
  // layer.
  commercial: {
    sources: [
      { url: commercialPlaces.OVERPASS_URL, label: "OpenStreetMap contributors", fetch: commercialPlaces.fetchCommercialPlaces },
    ],
  },
  aquifer: {
    sources: [
      { url: `${FDEP_CA}/OpenData/FGS_PUBLIC/MapServer/8`, label: "Florida Geological Survey (FDEP)" },
      { url: `${FDEP_AGS}/OpenData/FGS_PUBLIC/MapServer/8`, label: "Florida Geological Survey (FDEP)" },
      { url: `${FDEP_AGOL}/Sept2016_PotSurface_Contours_ExperienceBuildr/FeatureServer/11`, label: "FDEP's September 2016 contours (ArcGIS Online)", backup: true },
    ],
  },
};

const PAGE = 1000;
const MAX_FEATURES = 20000;
const MAX_BYTES = 16 * 1024 * 1024;
// bookkeeping fields nobody needs on the map
const SKIP_FIELD = /^(OBJECTID|FID|GlobalID|Shape|SHAPE)$|Shape__|SHAPE\.|STArea|STLength|Shape_Le|Shape_Ar|last_edited|created_|^OID$/i;

async function getJson(fetchImpl, url) {
  const r = await fetchImpl(url, { signal: AbortSignal.timeout(45000) });
  if (!r.ok) throw new Error(`answered ${r.status}`);
  const text = await r.text();
  if (text.length > MAX_BYTES) throw new Error("answer too large");
  let body;
  try { body = JSON.parse(text); } catch { throw new Error("answer wasn't JSON"); }
  if (body && body.error) throw new Error(body.error.message || "refused the request");
  return body;
}

const rgba = (c) => (Array.isArray(c) && c.length >= 3 ? c.slice(0, 4).map((n) => Math.max(0, Math.min(255, Number(n) || 0))) : null);

// The layer's colours, from its ArcGIS renderer
function styleFrom(info) {
  const r = (info && info.drawingInfo && info.drawingInfo.renderer) || {};
  const sym = (s) => {
    if (!s) return {};
    return { fill: s.type === "esriSLS" ? null : rgba(s.color), line: rgba(s.type === "esriSLS" ? s.color : s.outline && s.outline.color) };
  };
  const style = { geometry: String(info.geometryType || ""), field: null, items: [] };
  if (r.type === "uniqueValue" && r.field1) {
    style.field = String(r.field1);
    for (const u of (r.uniqueValueInfos || []).slice(0, 300)) {
      style.items.push({ value: String(u.value), label: String(u.label || u.value).slice(0, 120), ...sym(u.symbol) });
    }
    if (r.defaultSymbol) Object.assign(style, sym(r.defaultSymbol));
  } else if (r.type === "classBreaks") {
    Object.assign(style, sym((r.classBreakInfos || [])[0] && r.classBreakInfos[0].symbol));
  } else {
    Object.assign(style, sym(r.symbol));
  }
  return style;
}

function cleanProps(p) {
  const out = {};
  for (const [k, v] of Object.entries(p || {})) {
    if (SKIP_FIELD.test(k) || v == null || v === "") continue;
    out[k] = typeof v === "string" ? v.slice(0, 400) : v;
  }
  return out;
}

// One source's features, a page at a time where the service pages
async function fetchSource(src, fetchImpl, def = {}) {
  const info = await getJson(fetchImpl, `${src.url}?f=json`);
  const features = [];
  const paging = !!(info.advancedQueryCapabilities && info.advancedQueryCapabilities.supportsPagination);
  for (let offset = 0; offset < MAX_FEATURES; offset += PAGE) {
    const q = new URLSearchParams({
      where: def.where || "1=1", outFields: def.fields ? def.fields.join(",") : "*", returnGeometry: "true", outSR: "4326", f: "geojson",
      maxAllowableOffset: def.offset || "0.001", geometryPrecision: def.offset ? "5" : "4",
    });
    if (paging) { q.set("resultOffset", String(offset)); q.set("resultRecordCount", String(PAGE)); }
    const body = await getJson(fetchImpl, `${src.url}/query?${q}`);
    const feats = Array.isArray(body.features) ? body.features : [];
    for (const f of feats) {
      if (!f || !f.geometry || !/^(Multi)?(Polygon|LineString|Point)$/.test(f.geometry.type)) continue;
      features.push({ type: "Feature", geometry: f.geometry, properties: cleanProps(f.properties) });
    }
    if (!paging || (feats.length < PAGE && !body.exceededTransferLimit && !(body.properties && body.properties.exceededTransferLimit))) break;
  }
  if (!features.length) throw new Error("no features");
  return { style: styleFrom(info), name: String(info.name || ""), geojson: { type: "FeatureCollection", features } };
}

// The first source that answers. With FDEP down, a partial backup is used
// only when there's no earlier copy at all (havePrevious says if there is).
async function fetchCopy(key, { fetchImpl = fetch, havePrevious = false } = {}) {
  const def = LAYERS[key];
  if (!def) throw new Error("no such layer");
  const errors = [];
  for (const src of def.sources) {
    if (src.partial && havePrevious) continue;
    try {
      const got = src.fetch ? await src.fetch(fetchImpl) : await fetchSource(src, fetchImpl, def);
      return { key, fetchedAt: Date.now(), source: src.label, sourceUrl: src.url, partial: !!src.partial, fromBackup: !!src.backup, ...got };
    } catch (e) {
      errors.push(`${new URL(src.url).host}: ${e.message}`);
    }
  }
  throw new Error(errors.join("; "));
}

module.exports = { LAYERS, fetchCopy, styleFrom, cleanProps };
