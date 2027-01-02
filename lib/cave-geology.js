// Which mapped rock unit each cave sits on, from the website's copy of the
// Florida Geological Survey's geology map (lib/map-layer-copies.js), and
// the cave database's geology code that unit stands for. Used by Website
// Management -> Fill In Geology From the Map.
//
// The map shows the unit at or near the surface, which isn't always the
// rock a cave is in (a cave under a thin Hawthorn cover can be in the
// Ocala Limestone below), so codes are only suggested and the webmaster
// chooses which to apply.

// The database's codes (the Edit Cave Data list)
const CODES = {
  OC: "Ocala Limestone",
  CR: "Crystal River Formation",
  SU: "Suwannee Formation",
  MA: "Marianna Formation",
  CH: "Chattahoochee Formation",
  HA: "Hawthorne Formation",
};

// The map's unit symbols (genericSym) and names, to a code. Units with no
// code (sands, residuum, Avon Park, St. Marks...) and the mixed
// Suwannee-Marianna unit get none.
function codeForUnit(props) {
  const sym = String((props && props.genericSym) || "").trim();
  const name = String((props && props.name) || "").toLowerCase();
  if (sym === "To" || /^ocala limestone/.test(name)) return "OC";
  if (sym === "Ts" || /^suwannee limestone$/.test(name)) return "SU";
  if (sym === "Tch" || /^chat+ahoochee/.test(name)) return "CH";
  if (sym === "Tm" || sym === "Tmb" || /^marianna/.test(name)) return "MA";
  if (/^Th/.test(sym) || /^hawthorne? group/.test(name)) return "HA";
  if (/crystal river/.test(name)) return "CR";
  return null;
}

function inRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
const polygonsOf = (g) => (!g ? [] : g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : []);

// Metres from a point to the nearest edge of a polygon (flat-earth: fine
// over the few hundred metres that matter here)
function edgeMetres(lat, lng, polys) {
  const kx = 111320 * Math.cos((lat * Math.PI) / 180), ky = 110540;
  let best = Infinity;
  for (const poly of polys) for (const ring of poly) {
    for (let i = 1; i < ring.length; i++) {
      const ax = (ring[i - 1][0] - lng) * kx, ay = (ring[i - 1][1] - lat) * ky;
      const bx = (ring[i][0] - lng) * kx, by = (ring[i][1] - lat) * ky;
      const dx = bx - ax, dy = by - ay;
      const t = dx || dy ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy))) : 0;
      best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
    }
  }
  return best;
}

// The copy's boundaries are simplified to about 100 m, and many cave
// locations are rough, so a cave this close to a contact is flagged
const NEAR_EDGE_M = 250;

// One cave against the map: { unit, code, nearEdge } or null (not mapped)
function unitAt(features, lat, lng) {
  for (const f of features) {
    const polys = polygonsOf(f.geometry);
    if (!polys.some((p) => inRing(lng, lat, p[0]) && !p.slice(1).some((h) => inRing(lng, lat, h)))) continue;
    const props = f.properties || {};
    return {
      unit: String(props.name || props.genericSym || "Unnamed unit"),
      age: props.geologicHi ? String(props.geologicHi) : null,
      code: codeForUnit(props),
      nearEdge: edgeMetres(lat, lng, polys) < NEAR_EDGE_M,
    };
  }
  return null;
}

// Every cave with coordinates, sorted into what the map suggests:
//   fill     - no geology entered; the map's unit has a code
//   differs  - a different code entered than the map's unit
//   same     - the map agrees
//   noCode   - the map's unit has no code (sands, Avon Park...)
//   unmapped - outside the map's coverage
//   noLocation - no coordinates
function checkCaves(caves, copy, caveCoords) {
  const features = (copy && copy.geojson && copy.geojson.features) || [];
  const rows = [];
  for (const cave of caves) {
    if (!cave || !cave.id) continue;
    const current = typeof cave.geology === "string" ? cave.geology.trim().toUpperCase() : "";
    const base = { id: String(cave.id), name: String(cave.name || ""), current };
    const at = caveCoords(cave);
    if (!at) { rows.push({ ...base, status: "noLocation" }); continue; }
    const hit = unitAt(features, at.lat, at.lng);
    if (!hit) { rows.push({ ...base, status: "unmapped" }); continue; }
    const status = !hit.code ? "noCode" : !current ? "fill" : current === hit.code ? "same" : "differs";
    rows.push({ ...base, status, unit: hit.unit, age: hit.age, suggested: hit.code, nearEdge: hit.nearEdge });
  }
  return rows;
}

module.exports = { CODES, codeForUnit, unitAt, checkCaves, NEAR_EDGE_M, inRing, polygonsOf, edgeMetres };
