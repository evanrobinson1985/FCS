/*
 * The Interactive Map's "Measure" button, for every member:
 *   - Distance: tap points along a route; the total in feet and miles.
 *   - Area: tap the corners of a shape; its area in acres (and square feet).
 *   - Elevation profile: tap points along a line; a chart of the ground's
 *     height along it, from USGS 3DEP elevation (the same data as the Slope
 *     layer and 3D view), with the lowest and highest points and the total
 *     climb and drop. Tapping the chart shows that spot on the map.
 * Points are tapped on the map; Undo takes the last one back, Done finishes,
 * and Clear (or the button again) ends it.
 */
(function () {
  'use strict';
  const SAMPLES_URL = 'https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/getSamples';
  const SAMPLE_COUNT = 200;
  const FT_PER_M = 3.28084;
  const COLOR = { distance: '#f59e0b', area: '#22c55e', profile: '#ec4899' };

  function el(tag, css, text) {
    const e = document.createElement(tag);
    if (css) e.style.cssText = css;
    if (text != null) e.textContent = text;
    return e;
  }
  const fmtNum = (n, d = 0) => n.toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d });
  function fmtDistance(m) {
    const ft = m * FT_PER_M;
    const us = ft < 5280 ? `${fmtNum(ft)} ft` : `${fmtNum(ft / 5280, ft < 52800 ? 2 : 1)} mi`;
    const metric = m < 1000 ? `${fmtNum(m)} m` : `${fmtNum(m / 1000, 2)} km`;
    return `${us} (${metric})`;
  }
  function fmtArea(m2) {
    const acres = m2 / 4046.8564224;
    const sqft = m2 * FT_PER_M * FT_PER_M;
    const big = acres >= 640 ? `${fmtNum(acres / 640, 2)} sq mi · ${fmtNum(acres)} acres` : `${fmtNum(acres, acres < 10 ? 2 : 1)} acres`;
    return `${big} · ${fmtNum(sqft)} sq ft (${m2 >= 1e6 ? fmtNum(m2 / 1e6, 2) + ' km²' : fmtNum(m2 / 10000, 2) + ' ha'})`;
  }

  // The area of a shape on the round earth (the same formula Leaflet.draw uses)
  function geodesicArea(latlngs) {
    const R = 6378137, rad = Math.PI / 180;
    let area = 0;
    const n = latlngs.length;
    if (n < 3) return 0;
    for (let i = 0; i < n; i++) {
      const p1 = latlngs[i], p2 = latlngs[(i + 1) % n];
      area += (p2.lng - p1.lng) * rad * (2 + Math.sin(p1.lat * rad) + Math.sin(p2.lat * rad));
    }
    return Math.abs(area * R * R / 2);
  }
  function pathLength(map, pts) {
    let d = 0;
    for (let i = 1; i < pts.length; i++) d += map.distance(pts[i - 1], pts[i]);
    return d;
  }
  // Points spaced evenly along the path, each with its distance from the start
  function samplePath(map, pts, count) {
    const total = pathLength(map, pts);
    const out = [];
    if (!total) return out;
    let seg = 0, segStart = 0;
    for (let k = 0; k < count; k++) {
      const want = (total * k) / (count - 1);
      while (seg < pts.length - 2 && segStart + map.distance(pts[seg], pts[seg + 1]) < want) {
        segStart += map.distance(pts[seg], pts[seg + 1]);
        seg++;
      }
      const len = map.distance(pts[seg], pts[seg + 1]) || 1;
      const t = Math.max(0, Math.min(1, (want - segStart) / len));
      out.push({ lat: pts[seg].lat + (pts[seg + 1].lat - pts[seg].lat) * t, lng: pts[seg].lng + (pts[seg + 1].lng - pts[seg].lng) * t, dist: want });
    }
    return out;
  }

  async function fetchElevations(points, signal) {
    const body = new URLSearchParams({
      geometry: JSON.stringify({ points: points.map((p) => [p.lng, p.lat]), spatialReference: { wkid: 4326 } }),
      geometryType: 'esriGeometryMultipoint',
      returnFirstValueOnly: 'true',
      interpolation: 'RSP_BilinearInterpolation',
      f: 'json',
    });
    const res = await fetch(SAMPLES_URL, { method: 'POST', body, signal });
    if (!res.ok) throw new Error(`The USGS elevation service answered ${res.status}.`);
    const data = await res.json();
    if (data.error) throw new Error(data.error.message || 'The USGS elevation service refused the request.');
    const byId = new Map();
    for (const s of data.samples || []) {
      const v = parseFloat(s.value);
      if (isFinite(v) && v > -1000) byId.set(s.locationId, v);
    }
    return points.map((p, i) => (byId.has(i) ? byId.get(i) : null));
  }

  function attachControl(map) {
    let mode = null;          // 'distance' | 'area' | 'profile' | null
    let points = [];
    let line = null, shape = null, dots = null, hoverDot = null;
    let finished = false;
    let abort = null;
    let panel, menu, btn;

    if (!document.getElementById('map-tools-css')) {
      const st = document.createElement('style');
      st.id = 'map-tools-css';
      st.textContent = `
        .maptools-panel { position:absolute; left:50%; bottom:28px; transform:translateX(-50%); z-index:1000; width:min(460px, calc(100% - 24px));
          background:#fff; border-radius:8px; box-shadow:0 2px 12px rgba(0,0,0,.35); padding:8px 10px; font:13px system-ui,sans-serif; color:#0f172a; }
        .maptools-panel .mt-row { display:flex; gap:6px; flex-wrap:wrap; margin-top:6px; }
        .maptools-panel button { font:600 12px system-ui,sans-serif; padding:6px 10px; border-radius:5px; border:1px solid #cbd5e1; background:#f8fafc; cursor:pointer; color:#0f172a; }
        .maptools-panel button.mt-primary { background:#1e3a5f; color:#fff; border-color:#1e3a5f; }
        .maptools-panel button:disabled { opacity:.45; cursor:default; }
        .maptools-panel .mt-big { font-size:15px; font-weight:700; margin:2px 0; }
        .maptools-panel .mt-hint { color:#475569; font-size:12px; }
        .maptools-panel svg { width:100%; height:150px; display:block; touch-action:none; cursor:crosshair; }
        .maptools-menu button { display:block; width:100%; text-align:left; margin:3px 0; padding:7px 8px; font:13px system-ui,sans-serif;
          border:1px solid #e2e8f0; border-radius:5px; background:#f8fafc; cursor:pointer; color:#0f172a; }
        .maptools-menu button:hover { background:#eef2ff; }`;
      document.head.appendChild(st);
    }

    const Control = L.Control.extend({
      options: { position: 'topleft' },
      onAdd: function () {
        const wrap = L.DomUtil.create('div', 'leaflet-bar leaflet-control maptools-control');
        wrap.style.cssText = 'position:relative;background:#fff;';
        btn = L.DomUtil.create('a', '', wrap);
        btn.href = '#'; btn.title = 'Measure distance or area, or see an elevation profile'; btn.textContent = 'Measure';
        btn.setAttribute('role', 'button');
        btn.style.cssText = 'font-weight:700;font-size:11px;width:auto;min-width:34px;padding:0 8px;white-space:nowrap;height:34px;line-height:34px;text-align:center;color:#1e3a5f;';
        menu = L.DomUtil.create('div', 'maptools-menu', wrap);
        menu.style.cssText = 'display:none;position:absolute;left:calc(100% + 6px);top:0;background:#fff;border-radius:6px;box-shadow:0 2px 10px rgba(0,0,0,0.3);padding:8px;width:220px;font:13px system-ui,sans-serif;color:#0f172a;';
        menu.appendChild(el('div', 'font-weight:700;margin-bottom:4px;', 'Measure'));
        for (const [m, label] of [['distance', '📏 Distance'], ['area', '⬠ Area'], ['profile', '⛰ Elevation profile']]) {
          const b = el('button', null, label); b.type = 'button';
          b.addEventListener('click', () => { menu.style.display = 'none'; start(m); });
          menu.appendChild(b);
        }
        menu.appendChild(el('div', 'font-size:11px;color:#64748b;line-height:1.35;margin-top:4px;', 'Then tap points on the map. The elevation profile uses USGS 3DEP elevation (US only).'));
        L.DomEvent.disableClickPropagation(wrap);
        L.DomEvent.disableScrollPropagation(wrap);
        L.DomEvent.on(btn, 'click', (e) => {
          L.DomEvent.preventDefault(e);
          if (mode) { stop(); return; }
          menu.style.display = menu.style.display === 'none' ? 'block' : 'none';
        });
        return wrap;
      },
    });
    map.addControl(new Control());

    function makePanel() {
      panel = el('div');
      panel.className = 'maptools-panel';
      L.DomEvent.disableClickPropagation(panel);
      L.DomEvent.disableScrollPropagation(panel);
      map.getContainer().appendChild(panel);
    }

    function start(m) {
      stop();
      mode = m; points = []; finished = false;
      dots = L.layerGroup().addTo(map);
      btn.textContent = 'Stop measuring';
      btn.style.background = '#fde68a';
      map.doubleClickZoom.disable();
      map.getContainer().style.cursor = 'crosshair';
      // Taps are caught before the map's own layers see them, so a cave
      // marker, a popup or a map overlay under the finger doesn't swallow
      // the point (or open a popup instead). Dragging still moves the map.
      map.closePopup();
      const c = map.getContainer();
      c.addEventListener('pointerdown', onDown, true);
      c.addEventListener('click', onTap, true);
      makePanel();
      render();
    }
    function stop() {
      if (abort) { abort.abort(); abort = null; }
      const c = map.getContainer();
      c.removeEventListener('pointerdown', onDown, true);
      c.removeEventListener('click', onTap, true);
      for (const layer of [line, shape, dots, hoverDot]) if (layer) map.removeLayer(layer);
      line = shape = dots = hoverDot = null;
      if (panel) { panel.remove(); panel = null; }
      if (mode) { map.doubleClickZoom.enable(); map.getContainer().style.cursor = ''; }
      mode = null; points = []; finished = false;
      if (btn) { btn.textContent = 'Measure'; btn.style.background = ''; }
    }

    let down = null;
    function onDown(e) { down = { x: e.clientX, y: e.clientY }; }
    function onTap(e) {
      if (!mode || finished) return;
      // the map's buttons and this panel work as usual
      if (e.target.closest && e.target.closest('.leaflet-control, .maptools-panel')) return;
      e.stopPropagation();
      e.preventDefault();
      // the end of a drag isn't a tap
      if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 8) return;
      points.push(map.mouseEventToLatLng(e));
      redraw();
      render();
    }
    function redraw() {
      const color = COLOR[mode];
      dots.clearLayers();
      for (const p of points) L.circleMarker(p, { radius: 5, color: '#fff', weight: 2, fillColor: color, fillOpacity: 1, interactive: false }).addTo(dots);
      if (mode === 'area') {
        if (line) { map.removeLayer(line); line = null; }
        if (!shape) shape = L.polygon([], { color, weight: 3, fillOpacity: 0.2, interactive: false }).addTo(map);
        shape.setLatLngs(points);
      } else {
        if (!line) line = L.polyline([], { color, weight: 4, interactive: false }).addTo(map);
        line.setLatLngs(points);
      }
    }

    function buttons(row) {
      const undo = el('button', null, 'Undo'); undo.type = 'button';
      undo.disabled = !points.length || finished;
      undo.onclick = () => { points.pop(); redraw(); render(); };
      const need = mode === 'area' ? 3 : 2;
      const done = el('button', null, mode === 'profile' ? 'Show profile' : 'Done'); done.type = 'button';
      done.className = 'mt-primary';
      done.disabled = points.length < need || finished;
      done.onclick = () => { finished = true; map.getContainer().style.cursor = ''; render(); if (mode === 'profile') loadProfile(); };
      const clear = el('button', null, finished ? 'New' : 'Clear'); clear.type = 'button';
      clear.onclick = () => { const m = mode; start(m); };
      const close = el('button', null, 'Close'); close.type = 'button';
      close.onclick = stop;
      for (const b of [undo, done, clear, close]) row.appendChild(b);
    }

    function render() {
      if (!panel) return;
      panel.textContent = '';
      const title = { distance: 'Distance', area: 'Area', profile: 'Elevation profile' }[mode];
      panel.appendChild(el('div', 'font-weight:700;', title));
      const need = mode === 'area' ? 3 : 2;
      if (points.length < need && !finished) {
        panel.appendChild(el('div', null, mode === 'area'
          ? `Tap the corners of the area on the map (${points.length} of at least 3).`
          : `Tap ${points.length ? 'the next point' : 'the starting point'} on the map${mode === 'profile' ? ' (a line of 2 or more points)' : ''}.`));
        panel.lastChild.className = 'mt-hint';
      }
      if (mode === 'distance' && points.length >= 2) {
        panel.appendChild(el('div', null, fmtDistance(pathLength(map, points)))).className = 'mt-big';
        if (points.length > 2) panel.appendChild(el('div', null, `Last leg: ${fmtDistance(map.distance(points[points.length - 2], points[points.length - 1]))}`)).className = 'mt-hint';
      }
      if (mode === 'area' && points.length >= 3) {
        panel.appendChild(el('div', null, fmtArea(geodesicArea(points)))).className = 'mt-big';
        panel.appendChild(el('div', null, `Around the edge: ${fmtDistance(pathLength(map, points.concat([points[0]])))}`)).className = 'mt-hint';
      }
      if (mode === 'profile' && points.length >= 2 && !finished) {
        panel.appendChild(el('div', null, `Line: ${fmtDistance(pathLength(map, points))}. Add more points, or press Show profile.`)).className = 'mt-hint';
      }
      if (mode === 'profile' && finished) {
        const box = el('div'); box.id = 'maptools-profile';
        box.appendChild(el('div', null, 'Getting the elevation from USGS…')).className = 'mt-hint';
        panel.appendChild(box);
      }
      const row = el('div'); row.className = 'mt-row';
      buttons(row);
      panel.appendChild(row);
    }

    async function loadProfile() {
      const pts = samplePath(map, points, SAMPLE_COUNT);
      abort = new AbortController();
      let elev;
      try {
        elev = await fetchElevations(pts, abort.signal);
      } catch (e) {
        if (e.name === 'AbortError') return;
        const box = document.getElementById('maptools-profile');
        if (box) box.textContent = `Couldn't get the elevation: ${e.message}`;
        return;
      } finally { abort = null; }
      const box = document.getElementById('maptools-profile');
      if (!box) return;
      const rows = pts.map((p, i) => ({ ...p, ft: elev[i] == null ? null : elev[i] * FT_PER_M })).filter((r) => r.ft != null);
      box.textContent = '';
      if (rows.length < 2) { box.appendChild(el('div', 'color:#b3261e;', 'There is no USGS elevation along this line (it only covers the US).')); return; }
      drawChart(box, rows);
    }

    function drawChart(box, rows) {
      const totalFt = rows[rows.length - 1].dist * FT_PER_M;
      const useMiles = totalFt >= 5280;
      const xVal = (r) => (useMiles ? (r.dist * FT_PER_M) / 5280 : r.dist * FT_PER_M);
      let lo = rows[0], hi = rows[0], gain = 0, loss = 0;
      for (let i = 1; i < rows.length; i++) {
        const r = rows[i];
        if (r.ft < lo.ft) lo = r;
        if (r.ft > hi.ft) hi = r;
        const d = r.ft - rows[i - 1].ft;
        if (d > 0) gain += d; else loss -= d;
      }
      const span = Math.max(hi.ft - lo.ft, 4);
      const yMin = lo.ft - span * 0.08, yMax = hi.ft + span * 0.08;
      const W = 440, H = 150, L0 = 42, R0 = 8, T0 = 8, B0 = 22;
      const xMax = xVal(rows[rows.length - 1]) || 1;
      const sx = (v) => L0 + (v / xMax) * (W - L0 - R0);
      const sy = (v) => T0 + (1 - (v - yMin) / (yMax - yMin)) * (H - T0 - B0);
      const NS = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(NS, 'svg');
      svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
      svg.setAttribute('preserveAspectRatio', 'none');
      svg.setAttribute('role', 'img');
      svg.setAttribute('aria-label', `Elevation profile, from ${Math.round(lo.ft)} to ${Math.round(hi.ft)} feet`);
      const mk = (tag, attrs) => { const n = document.createElementNS(NS, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); svg.appendChild(n); return n; };
      // gridlines and labels
      for (let i = 0; i <= 3; i++) {
        const v = yMin + ((yMax - yMin) * i) / 3;
        mk('line', { x1: L0, x2: W - R0, y1: sy(v), y2: sy(v), stroke: '#e2e8f0', 'stroke-width': 1 });
        mk('text', { x: L0 - 4, y: sy(v) + 3, 'text-anchor': 'end', 'font-size': 10, fill: '#64748b' }).textContent = `${Math.round(v)}`;
      }
      mk('text', { x: 2, y: T0 + 8, 'font-size': 10, fill: '#64748b' }).textContent = 'ft';
      for (let i = 0; i <= 4; i++) {
        const v = (xMax * i) / 4;
        mk('text', { x: sx(v), y: H - 6, 'text-anchor': i === 0 ? 'start' : i === 4 ? 'end' : 'middle', 'font-size': 10, fill: '#64748b' })
          .textContent = `${fmtNum(v, useMiles && xMax < 10 ? 1 : 0)}${i === 4 ? (useMiles ? ' mi' : ' ft') : ''}`;
      }
      const pts = rows.map((r) => `${sx(xVal(r)).toFixed(1)},${sy(r.ft).toFixed(1)}`);
      mk('polygon', { points: `${sx(0)},${H - B0} ${pts.join(' ')} ${sx(xMax)},${H - B0}`, fill: 'rgba(236,72,153,0.15)' });
      mk('polyline', { points: pts.join(' '), fill: 'none', stroke: COLOR.profile, 'stroke-width': 2, 'vector-effect': 'non-scaling-stroke' });
      const cursor = mk('line', { x1: 0, x2: 0, y1: T0, y2: H - B0, stroke: '#0f172a', 'stroke-width': 1, visibility: 'hidden' });
      box.appendChild(svg);
      const readout = el('div', 'font-size:12px;color:#334155;min-height:16px;');
      box.appendChild(el('div', 'font-size:12px;margin-top:2px;',
        `Low ${fmtNum(lo.ft)} ft · High ${fmtNum(hi.ft)} ft · Climb ${fmtNum(gain)} ft · Drop ${fmtNum(loss)} ft · Length ${fmtDistance(rows[rows.length - 1].dist)}`));
      box.appendChild(readout);
      readout.textContent = 'Tap or drag along the chart to see the spot on the map.';

      const show = (ev) => {
        const rect = svg.getBoundingClientRect();
        const cx = (ev.touches ? ev.touches[0].clientX : ev.clientX) - rect.left;
        const xv = ((cx / rect.width) * W - L0) / (W - L0 - R0) * xMax;
        let best = rows[0];
        for (const r of rows) if (Math.abs(xVal(r) - xv) < Math.abs(xVal(best) - xv)) best = r;
        const x = sx(xVal(best));
        cursor.setAttribute('x1', x); cursor.setAttribute('x2', x); cursor.setAttribute('visibility', 'visible');
        if (!hoverDot) hoverDot = L.circleMarker(best, { radius: 7, color: '#0f172a', weight: 2, fillColor: '#fff', fillOpacity: 1, interactive: false }).addTo(map);
        hoverDot.setLatLng(best);
        readout.textContent = `${fmtNum(best.ft)} ft at ${fmtDistance(best.dist)} along the line`;
      };
      svg.addEventListener('pointerdown', (ev) => { show(ev); svg.setPointerCapture && svg.setPointerCapture(ev.pointerId); });
      svg.addEventListener('pointermove', (ev) => { if (ev.pointerType === 'mouse' || ev.buttons) show(ev); });
    }

    return { stop };
  }

  window.MapTools = { attachControl, geodesicArea, fmtDistance, fmtArea };
})();
