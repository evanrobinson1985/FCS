// Which conservation land (Florida Natural Areas Inventory: parks, forests,
// preserves, easements) each cave is on, from the website's copy of the
// layer (lib/map-layer-copies.js), and the owner text that would go in the
// cave database's owner field. Used by Website Management -> Fill In Owner
// From Conservation Lands. Matching runs on the website's server, so no
// cave's location is sent anywhere.

const { inRing, polygonsOf, edgeMetres } = require("./cave-geology");

// The copy's boundaries are within about 30 m, and many cave locations are
// rough, so a cave this close to a boundary is flagged
const NEAR_EDGE_M = 100;
const MAX_LEN = 300;

const clean = (v) => {
  const t = String(v == null ? "" : v).replace(/\s+/g, " ").trim();
  return t && !/^(zz|null|none|unknown)$/i.test(t) ? t : "";
};

// "Paynes Prairie Preserve State Park (State land, managed by ...; owner: ...)"
function ownerText(p) {
  const name = clean(p.MANAME);
  const kind = clean(p.MATYPE2);
  const manager = clean(p.MANAGING_A);
  const owner = clean(p.OWNER);
  const bits = [];
  if (kind) bits.push(`${kind} land`);
  if (manager) bits.push(`managed by ${manager}`);
  let text = name + (bits.length ? ` (${bits.join(", ")}` : "");
  if (owner && owner.toLowerCase() !== manager.toLowerCase()) text += `${bits.length ? "; " : " ("}owner: ${owner}`;
  if (bits.length || (owner && owner.toLowerCase() !== manager.toLowerCase())) text += ")";
  return text.slice(0, MAX_LEN);
}

// Rough area in square degrees, to prefer the smaller of two overlapping
// areas (an easement or tract inside a bigger forest)
function ringArea(ring) {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += (ring[j][0] + ring[i][0]) * (ring[j][1] - ring[i][1]);
  return Math.abs(a / 2);
}

function landAt(features, lat, lng) {
  let best = null;
  for (const f of features) {
    const polys = polygonsOf(f.geometry);
    const hit = polys.find((p) => inRing(lng, lat, p[0]) && !p.slice(1).some((h) => inRing(lng, lat, h)));
    if (!hit) continue;
    const area = ringArea(hit[0]);
    if (!best || area < best.area) best = { area, props: f.properties || {}, polys };
  }
  if (!best) return null;
  return {
    land: clean(best.props.MANAME) || "Unnamed conservation land",
    kind: clean(best.props.MATYPE2) || null,
    suggested: ownerText(best.props),
    website: clean(best.props.MA_WEBSITE) || null,
    nearEdge: edgeMetres(lat, lng, best.polys) < NEAR_EDGE_M,
  };
}

// Entry status: a cave on government conservation land is "G - Government
// owned". Only an empty status or "P - Private property" (which the map
// contradicts) is replaced: the other codes say more about access (K
// government park, L locked, W waiver, D destroyed...) and are kept.
const GOVERNMENT_KINDS = /^(federal|state|local)$/i;
function statusTo(cave, kind) {
  if (!GOVERNMENT_KINDS.test(String(kind || ""))) return null;
  const now = typeof cave.entryStatus === "string" ? cave.entryStatus.trim().toUpperCase() : "";
  return !now || now === "P" ? "G" : null;
}

// Owner entries that say only what kind of owner it is
const BARE = /^(private|privately owned|federal|state|government|local|county|city|public|unknown|n\/?a|\?)?$/i;
const KIND_MATCH = { state: ["state"], federal: ["federal"], local: ["local", "county", "city", "government", "public"], private: ["private", "privately owned"] };

// Every cave with coordinates, sorted:
//   fill    - no owner entered, or only "State"/"Private"... matching the land's kind
//   differs - something else entered (left for the webmaster to judge)
//   same    - the land's name is already in the owner field
//   outside - not on any mapped conservation land (likely private: not filled)
//   noLocation
function checkCaves(caves, copy, caveCoords) {
  const features = (copy && copy.geojson && copy.geojson.features) || [];
  const rows = [];
  for (const cave of caves) {
    if (!cave || !cave.id) continue;
    const current = typeof cave.ownerInfo === "string" ? cave.ownerInfo.trim() : "";
    const entryStatus = typeof cave.entryStatus === "string" ? cave.entryStatus.trim().toUpperCase() : "";
    const base = { id: String(cave.id), name: String(cave.name || ""), current, entryStatus };
    const at = caveCoords(cave);
    if (!at) { rows.push({ ...base, status: "noLocation" }); continue; }
    const hit = landAt(features, at.lat, at.lng);
    if (!hit) { rows.push({ ...base, status: "outside" }); continue; }
    let status;
    if (current && current.toLowerCase().includes(hit.land.toLowerCase())) status = "same";
    else if (!current || /^(unknown|n\/?a|\?)$/i.test(current)) status = "fill";
    else if (BARE.test(current)) {
      const kinds = KIND_MATCH[String(hit.kind || "").toLowerCase()] || [];
      status = kinds.includes(current.toLowerCase()) ? "fill" : "differs";
    } else status = "differs";
    const toStatus = statusTo(cave, hit.kind);
    // the managing agency's website, for a cave with none yet
    const websiteTo = hit.website && !(typeof cave.website === "string" && cave.website.trim()) ? hit.website : null;
    // owner already right, but the entry status or website still needs setting
    const ownerSame = status === "same";
    if (ownerSame && (toStatus || websiteTo)) status = "fill";
    rows.push({ ...base, status, ...hit, ownerSame, statusTo: toStatus, websiteTo });
  }
  return rows;
}

module.exports = { checkCaves, landAt, ownerText, statusTo, NEAR_EDGE_M };
