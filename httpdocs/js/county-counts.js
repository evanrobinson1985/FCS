/*
 * The Interactive Map's "Caves per county" layer: Florida's county
 * boundaries, with the number of cave waypoints inside each county shown
 * in its middle.
 *
 * The count comes from where each waypoint is on the map, not from the
 * county written in the cave's record: a point is counted in the county
 * whose boundary it falls inside. It counts the waypoints the map is
 * showing, so the map's filters (type, status...) apply, and it updates
 * when they change. The counting is done here in the browser; no cave's
 * location is sent anywhere.
 *
 * The boundaries are the US Census Bureau's, from the website's own copy
 * (/api/map-layer-copy/counties, lib/map-layer-copies.js).
 */
(function () {
  'use strict';
  let getMap = () => null, getCaves = () => null;
  let counties = null;      // [{ name, rings: [[ [lng,lat], ... ], ...] as polygons, box, at }]
  let group = null, loading = null, on = false, timer = null, hooked = null;

  const $ = (id) => document.getElementById(id);
  function status(text, color) {
    const s = $('county-counts-status');
    if (s) { s.textContent = text || ''; s.style.color = color || ''; }
  }

  function inRing(x, y, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  // polygons: [[outer, hole, hole...], ...]
  function inCounty(c, lng, lat) {
    if (lng < c.box[0] || lng > c.box[2] || lat < c.box[1] || lat > c.box[3]) return false;
    return c.polygons.some((p) => inRing(lng, lat, p[0]) && !p.slice(1).some((h) => inRing(lng, lat, h)));
  }

  async function load() {
    if (counties) return counties;
    if (!loading) {
      loading = (async () => {
        const res = await fetch('/api/map-layer-copy/counties', { headers: { Authorization: 'Bearer ' + sessionStorage.getItem('sessionToken') } });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `answered ${res.status}`);
        counties = (data.geojson.features || []).map((f) => {
          const g = f.geometry;
          const polygons = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
          const box = [Infinity, Infinity, -Infinity, -Infinity];
          for (const p of polygons) for (const [x, y] of p[0]) {
            if (x < box[0]) box[0] = x; if (y < box[1]) box[1] = y; if (x > box[2]) box[2] = x; if (y > box[3]) box[3] = y;
          }
          const pr = f.properties || {};
          const lat = parseFloat(pr.INTPTLAT), lng = parseFloat(pr.INTPTLON);
          return {
            name: String(pr.NAME || '').replace(/ County$/, ''),
            feature: f, polygons, box,
            at: Number.isFinite(lat) && Number.isFinite(lng) ? [lat, lng] : [(box[1] + box[3]) / 2, (box[0] + box[2]) / 2],
          };
        });
        return counties;
      })();
      loading.catch(() => { loading = null; });
    }
    return loading;
  }

  function waypoints() {
    const pts = [];
    const layer = getCaves();
    if (layer) layer.eachLayer((m) => { if (typeof m.getLatLng === 'function') pts.push(m.getLatLng()); });
    return pts;
  }

  function count() {
    const n = new Array(counties.length).fill(0);
    let outside = 0;
    const pts = waypoints();
    for (const p of pts) {
      const i = counties.findIndex((c) => inCounty(c, p.lng, p.lat));
      if (i >= 0) n[i]++; else outside++;
    }
    return { n, outside, total: pts.length };
  }

  function draw() {
    const map = getMap();
    if (!map || !counties || !on) return;
    if (!map.getPane('countyLinePane')) { map.createPane('countyLinePane'); map.getPane('countyLinePane').style.zIndex = 390; map.getPane('countyLinePane').style.pointerEvents = 'none'; }
    if (!map.getPane('countyLabelPane')) { map.createPane('countyLabelPane'); map.getPane('countyLabelPane').style.zIndex = 660; map.getPane('countyLabelPane').style.pointerEvents = 'none'; } // over the cave dots (600) and their names (650), under pop-ups (700)
    if (group) group.remove();
    const { n, outside, total } = count();
    group = L.layerGroup();
    // a white edge under a dark line, so it shows on imagery and street maps alike
    const shapes = { type: 'FeatureCollection', features: counties.map((c) => c.feature) };
    L.geoJSON(shapes, { pane: 'countyLinePane', interactive: false, style: { color: '#ffffff', weight: 4, opacity: 0.55, fill: false } }).addTo(group);
    L.geoJSON(shapes, { pane: 'countyLinePane', interactive: false, style: { color: '#1e293b', weight: 1.6, opacity: 0.9, fill: false } }).addTo(group);
    counties.forEach((c, i) => {
      const label = document.createElement('div');
      label.className = 'county-count-label' + (n[i] ? '' : ' county-count-zero');
      const num = document.createElement('b'); num.textContent = String(n[i]);
      const name = document.createElement('span'); name.textContent = c.name;
      label.append(num, name);
      L.marker(c.at, {
        pane: 'countyLabelPane', interactive: false, keyboard: false,
        icon: L.divIcon({ className: 'county-count-icon', html: label.outerHTML, iconSize: null }),
      }).addTo(group);
    });
    group.addTo(map);
    const inside = total - outside;
    status(`${inside} of ${total} waypoints on the map are inside a Florida county` +
      (outside ? `; ${outside} fall outside every county boundary (offshore, or in another state)` : '') +
      '. Counts follow the map\'s filters.');
    setZoomClass();
  }

  function setZoomClass() {
    const map = getMap();
    if (!map) return;
    map.getContainer().classList.toggle('county-counts-far', map.getZoom() < 8);
  }

  // recount when the map's filters change which waypoints are shown
  function hook() {
    const layer = getCaves();
    if (!layer || hooked === layer) return;
    hooked = layer;
    const later = () => { if (!on) return; clearTimeout(timer); timer = setTimeout(draw, 250); };
    // a plain layer group doesn't announce changes, so watch its own
    // add/remove/clear (the map's filters use these)
    for (const name of ['addLayer', 'removeLayer', 'clearLayers']) {
      const orig = layer[name];
      layer[name] = function () { const r = orig.apply(this, arguments); later(); return r; };
    }
  }

  async function setOn(want) {
    on = want;
    const map = getMap();
    if (!on) {
      if (group) { group.remove(); group = null; }
      if (map) map.getContainer().classList.remove('county-counts-far');
      status('');
      return;
    }
    status('Loading the county boundaries…');
    try { await load(); } catch (e) {
      if (on) status(`The county boundaries couldn't be loaded (${e.message}). Try again later.`, '#b3261e');
      return;
    }
    if (!on) return;
    hook();
    draw();
  }

  function init(opts) {
    getMap = opts.getMap; getCaves = opts.getCaves;
    const box = $('county-counts-toggle');
    if (!box || box.dataset.ready) return;
    box.dataset.ready = '1';
    box.addEventListener('change', () => setOn(box.checked));
    const map = getMap();
    if (map) map.on('zoomend', () => { if (on) setZoomClass(); });
    if (box.checked) setOn(true);
  }

  window.CountyCounts = { init, count: () => (counties ? count() : null), inCounty };
})();
