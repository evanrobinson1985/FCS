// Which caves are at a business (from OpenStreetMap, lib/commercial-places.js)
// and so may be commercial: entry status "C - Commercial", and the
// business's website. Used by Website Management -> Find Commercial Caves.
// Matching runs on this server, so no cave's location is sent anywhere.
//
// A cave counts as at a business when it's inside the business's mapped
// property, within 60 m of its edge, or within 250 m of a business mapped
// only as a point. Caves on government conservation land are left out:
// the conservation lands tool sets those to G.

const { inRing, polygonsOf, edgeMetres } = require("./cave-geology");
const caveLand = require("./cave-land");

// Commercially owned caves the survey knows of (the webmaster's list,
// Dec 2026), matched by county and cave or entrance name whether or not
// OpenStreetMap has them. Florida Caverns State Park is state-owned, so it
// isn't here.
const KNOWN = [
  { place: "Devil's Den Prehistoric Spring", county: "LV", name: /devil'?s\s+den\b/i, website: "https://devilsden.com/" },
  { place: "Blue Grotto Dive Resort", county: "LV", name: /blue\s+grotto/i, website: "https://www.divebluegrotto.com/" },
  // the Devil's Eye and Ear system is on the Ginnie Springs property
  { place: "Ginnie Springs Outdoors", county: "GC", name: /ginnie|devil'?s?\s+(eye|ear)\b|little\s+devil/i, website: "https://ginniespringsoutdoors.com/" },
  { place: "Paradise Springs", county: "MR", name: /paradise\s+spring/i, website: null },
];
function caveCounty(cave) {
  const c = typeof cave.county === "string" ? cave.county.trim().toUpperCase() : "";
  return c || (/^[A-Z]{3}/.test(String(cave.id || "")) ? String(cave.id).slice(1, 3) : "");
}
function knownPlace(cave) {
  const county = caveCounty(cave);
  const names = [cave.name, ...(Array.isArray(cave.entrances) ? cave.entrances.map((e) => e && e.name) : [])].filter((n) => typeof n === "string" && n);
  return KNOWN.find((k) => k.county === county && names.some((n) => k.name.test(n))) || null;
}

const NEAR_POINT_M = 250;
const NEAR_EDGE_M = 60;

function metres(lat, lng, lat2, lng2) {
  const kx = 111320 * Math.cos((lat * Math.PI) / 180), ky = 110540;
  return Math.hypot((lng2 - lng) * kx, (lat2 - lat) * ky);
}

// The nearest business that counts, with how close: { place, metres, inside }
function placeAt(features, lat, lng) {
  let best = null;
  for (const f of features) {
    const g = f.geometry;
    if (!g) continue;
    let d, inside = false;
    if (g.type === "Point") {
      d = metres(lat, lng, g.coordinates[1], g.coordinates[0]);
      if (d > NEAR_POINT_M) continue;
    } else {
      const polys = polygonsOf(g);
      if (!polys.length) continue;
      inside = polys.some((p) => inRing(lng, lat, p[0]) && !p.slice(1).some((h) => inRing(lng, lat, h)));
      d = inside ? 0 : edgeMetres(lat, lng, polys);
      if (!inside && d > NEAR_EDGE_M) continue;
    }
    if (!best || d < best.metres) best = { place: f.properties || {}, metres: Math.round(d), inside };
  }
  return best;
}

// Entry status C replaces only an empty status or P (private property):
// a business at a cave is a kind of private owner. Any other code is asked
// about.
function checkCaves(caves, commercialCopy, landsCopy, caveCoords) {
  const features = (commercialCopy && commercialCopy.geojson && commercialCopy.geojson.features) || [];
  const lands = landsCopy && landsCopy.geojson ? landsCopy.geojson.features : null;
  const rows = [];
  let notNear = 0, noLocation = 0;
  for (const cave of caves) {
    if (!cave || !cave.id) continue;
    const entryNow = typeof cave.entryStatus === "string" ? cave.entryStatus.trim().toUpperCase() : "";
    const siteNow = typeof cave.website === "string" && cave.website.trim();
    // on the survey's own list: labelled commercial whatever is entered
    const known = knownPlace(cave);
    if (known) {
      const websiteTo = !siteNow && known.website ? known.website : null;
      const statusTo = entryNow === "C" ? null : "C";
      rows.push({ id: String(cave.id), name: String(cave.name || ""), entryStatus: entryNow, place: known.place, kind: "on the survey's list",
        placeWebsite: known.website, known: true, status: statusTo || websiteTo ? "known" : "same", statusTo, websiteTo });
      continue;
    }
    const at = caveCoords(cave);
    if (!at) { noLocation++; continue; }
    const hit = placeAt(features, at.lat, at.lng);
    if (!hit) { notNear++; continue; }
    const entryStatus = typeof cave.entryStatus === "string" ? cave.entryStatus.trim().toUpperCase() : "";
    const hasSite = typeof cave.website === "string" && cave.website.trim();
    const base = {
      id: String(cave.id), name: String(cave.name || ""), entryStatus,
      place: String(hit.place.name || ""), kind: hit.place.kind || "", placeWebsite: hit.place.website || null,
      metres: hit.metres, inside: hit.inside,
    };
    const land = lands ? caveLand.landAt(lands, at.lat, at.lng) : null;
    if (land && /^(federal|state|local)$/i.test(land.kind || "")) {
      rows.push({ ...base, status: "government", land: land.land });
      continue;
    }
    const statusTo = !entryStatus || entryStatus === "P" ? "C" : entryStatus === "C" ? null : "C";
    const websiteTo = !hasSite && hit.place.website ? hit.place.website : null;
    let status;
    if (entryStatus === "C") status = websiteTo ? "fill" : "same";
    else if (!entryStatus || entryStatus === "P") status = "fill";
    else status = "differs";
    rows.push({ ...base, status, statusTo, websiteTo });
  }
  return { rows, notNear, noLocation };
}

module.exports = { checkCaves, placeAt, knownPlace, KNOWN, NEAR_POINT_M, NEAR_EDGE_M };
