// Florida Geological Survey / FDEP Subsidence Incident Reports, for the
// "Reported sinkholes" map layer.
//
// The public service holds about 4,500 reports. Each one records who
// reported it and their city, so this module only ever asks the service
// for the fields below and passes on nothing else.
const SERVICE_URL = "https://ca.dep.state.fl.us/arcgis/rest/services/OpenData/FGS_SUBSIDENCE/MapServer/0/query";

// Non-personal fields only. Never add RPT_NAME, OCITY, OZIP or the
// COMMENTS fields: those name people and places.
const OUT_FIELDS = [
  "REF_NUM", "EVENT_DATE", "TRUE_SINK", "LATDD", "LONGDD", "COUNTY",
  "ACCURACY", "SINLNGTH", "SINWIDTH", "SINDEPTH", "REPAIR_S",
  "SINSHAPE", "SLOPE", "WATSIN", "WATBLS", "LIMVIS", "CAVVIS", "SUBRATE",
  "PROPDAM", "DRAINSTR", "SOILTYPE",
];

const PAGE = 1000;

// The ACCURACY codes the service uses, as a rough plain-English accuracy.
function accuracyNote(code) {
  const c = String(code || "").trim().toUpperCase();
  if (!c || c === "UNKWN") return "Location accuracy unknown";
  if (c.startsWith("GPS") || c === "DCGPS") return "GPS location";
  if (c.startsWith("PARCEL")) return "Located to the property parcel";
  if (c.startsWith("QTR")) return "Located to a quarter section (up to ½ mile off)";
  if (c === "SECTION") return "Located to a section (up to 1 mile off)";
  if (c === "TWNRNG") return "Located to a township (several miles off)";
  if (c === "COUNTY") return "Located only to the county";
  return "Location accuracy: " + String(code).trim();
}

// Whether the location is good enough to show as a point, rather than
// somewhere within a mile or more.
function isPrecise(code) {
  const c = String(code || "").trim().toUpperCase();
  return c.startsWith("GPS") || c === "DCGPS" || c.startsWith("PARCEL");
}

// The service's Y/N/U answers. Unknown becomes null so it's left out.
const yn = (v) => {
  const c = String(v || "").trim().toUpperCase();
  return c === "Y" ? "Yes" : c === "N" ? "No" : null;
};
const text = (v) => {
  const t = String(v == null ? "" : v).trim();
  return t && !/^(unknown|unk|none|u)$/i.test(t) ? t : null;
};
const SHAPES = { C: "Round", E: "Elongated" };
const RATES = { R: "Sudden (collapsed quickly)", S: "Slow (gradual settling)" };

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};

// One service row to what the map needs. Returns null for rows without a
// usable Florida location.
function cleanReport(a) {
  if (!a) return null;
  const lat = Number(a.LATDD), lng = Number(a.LONGDD);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < 24 || lat > 31.2 || lng < -88 || lng > -79.8) return null;
  const v = String(a.TRUE_SINK || "").trim().toUpperCase();
  const date = Number(a.EVENT_DATE);
  return {
    ref: a.REF_NUM == null ? "" : String(a.REF_NUM).trim(),
    date: Number.isFinite(date) && date > 0 ? new Date(date).toISOString().slice(0, 10) : null,
    verified: v === "Y" || v === "N" ? v : "U",
    lat: Math.round(lat * 1e5) / 1e5,
    lng: Math.round(lng * 1e5) / 1e5,
    county: a.COUNTY ? String(a.COUNTY).trim() : "",
    accuracy: accuracyNote(a.ACCURACY),
    precise: isPrecise(a.ACCURACY),
    lengthFt: num(a.SINLNGTH),
    widthFt: num(a.SINWIDTH),
    depthFt: num(a.SINDEPTH),
    repaired: a.REPAIR_S ? String(a.REPAIR_S).trim() : "",
    shape: SHAPES[String(a.SINSHAPE || "").trim().toUpperCase()] || null,
    slopeDeg: num(a.SLOPE),
    water: yn(a.WATSIN),
    waterDepthFt: Number.isFinite(Number(a.WATBLS)) && a.WATBLS !== null && a.WATBLS !== "" ? Number(a.WATBLS) : null,
    limestone: yn(a.LIMVIS),
    cave: yn(a.CAVVIS),
    rate: RATES[String(a.SUBRATE || "").trim().toUpperCase()] || null,
    damage: yn(a.PROPDAM),
    drainage: text(a.DRAINSTR),
    soil: text(a.SOILTYPE),
  };
}

// Downloads every report, a page at a time. fetchImpl is injectable for tests.
async function fetchAllReports(fetchImpl = fetch) {
  const out = [];
  for (let offset = 0; offset < 50000; offset += PAGE) {
    const q = new URLSearchParams({
      where: "1=1",
      outFields: OUT_FIELDS.join(","),
      returnGeometry: "false",
      orderByFields: "OBJECTID",
      resultOffset: String(offset),
      resultRecordCount: String(PAGE),
      f: "json",
    });
    const r = await fetchImpl(SERVICE_URL + "?" + q, { signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new Error("Subsidence service answered " + r.status);
    const body = await r.json();
    if (body.error) throw new Error("Subsidence service: " + (body.error.message || "error"));
    const feats = body.features || [];
    for (const f of feats) {
      const c = cleanReport(f.attributes);
      if (c) out.push(c);
    }
    if (feats.length < PAGE && !body.exceededTransferLimit) break;
  }
  return out;
}

module.exports = { SERVICE_URL, OUT_FIELDS, accuracyNote, isPrecise, cleanReport, fetchAllReports };
