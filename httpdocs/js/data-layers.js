/*
 * The Interactive Map's "Land & water" layers, for every member: Florida
 * geology, conservation lands (who owns and manages the land), springsheds,
 * and the Upper Floridan aquifer's water level. They're drawn by the state's
 * own map servers (Florida Geological Survey and FDEP, and FWC for the
 * Florida Natural Areas Inventory's conservation lands), as see-through
 * images over the base map. With one on, tapping the map (not a cave) shows
 * what that layer has there: the rock unit, the land's name and manager, the
 * springshed. Each checkbox is in the map's settings panel (portal.html).
 *
 * FDEP is always tried first. When neither of its servers answers, the
 * geology, springshed and aquifer layers are drawn from the website's own
 * copy instead (/api/map-layer-copy, lib/map-layer-copies.js), and the
 * settings panel says so.
 */
(function () {
  'use strict';
  // FDEP publishes the same services on two servers; if one fails, the other is tried
  const FDEP = ['https://ca.dep.state.fl.us', 'https://ags.dep.state.fl.us'];
  const FWC = ['https://gis.myfwc.com'];
  const LAYERS = {
    geology: {
      hosts: FDEP, path: '/arcgis/rest/services/OpenData/FGS_PUBLIC/MapServer', ids: [9], opacity: 0.55,
      title: 'Geology', source: 'Florida Geological Survey (FDEP)', copy: true,
    },
    lands: {
      hosts: FWC, path: '/mapping/rest/services/Projects_Other/Florida_Managed_Areas_FNAI/MapServer', ids: [0], opacity: 0.45,
      title: 'Conservation land', source: 'Florida Natural Areas Inventory (via FWC)',
      // the fields worth showing, in order (the server names them like this)
      fields: [['Managed Area Category', 'Type'], ['Lead Managing Agency', 'Managed by'], ['Owner', 'Owner'], ['Co-owners', 'Co-owners'],
        ['Total Acres', 'Acres'], ['Manager Institution', 'Manager\'s office'], ['Manager Phone', 'Phone'], ['Managing Agency Website', 'Website']],
    },
    springsheds: {
      hosts: FDEP, path: '/arcgis/rest/services/OpenData/OFW/MapServer', ids: [2], opacity: 0.5,
      title: 'Springshed', source: 'FDEP (Outstanding Florida Springs)', copy: true,
    },
    aquifer: {
      hosts: FDEP, path: '/arcgis/rest/services/OpenData/FGS_PUBLIC/MapServer', ids: [8], opacity: 0.9,
      title: 'Upper Floridan aquifer water level', source: 'Florida Geological Survey (FDEP)', copy: true,
    },
  };

  // Plain names for the state's (often cut-short) field names, and the
  // ones that mean nothing to a caver
  const FIELD_NAMES = {
    descriptio: 'Description', descript: 'Notes', lithology: 'Rock', geologichi: 'Age', geologicun: 'Unit type',
    springshed: 'Springshed', springsheds_name: 'Springshed', contour: 'Water level (ft above sea level)',
  };
  const SKIP_FIELDS = /^(identifier|rank|genericSym|observatio|positional|source|geologic_1|represen.*|specificat|metadata_u|Project|QuadName|Quad|Comment\d|POP_Des|ID|Area|Contours)$/i;

  function el(tag, css, text) {
    const e = document.createElement(tag);
    if (css) e.style.cssText = css;
    if (text != null) e.textContent = text;
    return e;
  }

  // An ArcGIS map service drawn tile by tile: each 256 px tile asks the
  // server for that patch of map as a see-through PNG
  const ArcGISTiles = L.TileLayer.extend({
    initialize: function (def, options) {
      this._def = def;
      L.TileLayer.prototype.initialize.call(this, '', options);
    },
    getTileUrl: function (coords) {
      return this._urlFor(coords, this._def.hostIndex || 0);
    },
    _urlFor: function (coords, hostIndex) {
      const size = this.getTileSize();
      const nw = coords.scaleBy(size);
      const se = nw.add(size);
      const crs = this._map.options.crs;
      const a = crs.project(this._map.unproject(nw, coords.z));
      const b = crs.project(this._map.unproject(se, coords.z));
      const def = this._def;
      return `${def.hosts[hostIndex]}${def.path}/export?bbox=${Math.min(a.x, b.x)},${Math.min(a.y, b.y)},${Math.max(a.x, b.x)},${Math.max(a.y, b.y)}` +
        `&bboxSR=3857&imageSR=3857&size=${size.x},${size.y}&format=png32&transparent=true&layers=show:${def.ids.join(',')}&f=image`;
    },
    createTile: function (coords, done) {
      const tile = L.TileLayer.prototype.createTile.call(this, coords, done);
      const def = this._def;
      tile.addEventListener('error', () => {
        // the other server, once, for this tile
        const next = (def.hostIndex || 0) + 1;
        if (!tile.dataset.retried && next < def.hosts.length) {
          tile.dataset.retried = '1';
          tile.src = this._urlFor(coords, next);
        }
      });
      tile.addEventListener('load', () => {
        // remember the server that answered, for the next tiles
        if (tile.dataset.retried) def.hostIndex = Math.min(def.hosts.length - 1, (def.hostIndex || 0) + 1);
      });
      return tile;
    },
  });

  function init(opts) {
    const getMap = opts.getMap;
    const active = {}; // key -> leaflet layer
    const wanted = {}; // key -> count of ticks and unticks, so a slow check can't undo a later one
    let lastCavePopup = 0;
    let identifyAbort = null;
    let watching = false;

    function status(key, text, color) {
      const s = document.getElementById(`data-layer-${key}-status`);
      if (s) { s.textContent = text || ''; s.style.color = color || '#64748b'; }
    }

    async function fetchJson(def, suffix, signal) {
      let lastErr;
      const order = [def.hostIndex || 0, ...def.hosts.map((_, i) => i).filter((i) => i !== (def.hostIndex || 0))];
      for (const i of order) {
        try {
          const res = await fetch(`${def.hosts[i]}${def.path}${suffix}`, { signal });
          if (!res.ok) throw new Error(`answered ${res.status}`);
          const data = await res.json();
          if (data.error) throw new Error(data.error.message || 'refused the request');
          def.hostIndex = i;
          return data;
        } catch (e) {
          if (e.name === 'AbortError') throw e;
          lastErr = e;
        }
      }
      throw lastErr || new Error('no answer');
    }

    // Whether one of the layer's servers is drawing maps: a tiny map image
    // (needs no permission from the server, unlike fetch). The index of the
    // first server that answers, or -1.
    function probe(def) {
      const order = [def.hostIndex || 0, ...def.hosts.map((_, i) => i).filter((i) => i !== (def.hostIndex || 0))];
      const tryOne = (i) => new Promise((resolve) => {
        const img = new Image();
        const t = setTimeout(() => { img.src = ''; resolve(false); }, 8000);
        img.onload = () => { clearTimeout(t); resolve(img.naturalWidth > 0); };
        img.onerror = () => { clearTimeout(t); resolve(false); };
        img.src = `${def.hosts[i]}${def.path}/export?bbox=-9300000,2900000,-8900000,3600000&bboxSR=3857&imageSR=3857&size=8,8&format=png32&transparent=true&layers=show:${def.ids.join(',')}&f=image`;
      });
      return (async () => {
        for (const i of order) if (await tryOne(i)) return i;
        return -1;
      })();
    }

    const rgbaCss = (c) => (Array.isArray(c) ? `rgb(${c[0]},${c[1]},${c[2]})` : null);
    const SWATCH = 'width:14px;height:14px;display:inline-block;border:1px solid #94a3b8;box-sizing:border-box;';

    // The website's copy, drawn in the browser (FDEP is down)
    async function drawCopy(key, map, want) {
      const def = LAYERS[key];
      status(key, 'The state\'s map server isn\'t answering. Loading the website\'s copy…', '#92400e');
      let copy;
      try {
        const res = await fetch(`/api/map-layer-copy/${key}`, { cache: 'no-cache', headers: { Authorization: 'Bearer ' + sessionStorage.getItem('sessionToken') } });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `answered ${res.status}`);
        copy = data;
        const failed = res.headers.get('X-Map-Copy-Update-Failed');
        if (failed) copy.updateFailed = failed;
      } catch (e) {
        if (want === wanted[key]) status(key, `${def.source}'s map server isn't answering, and the website's copy couldn't be loaded. Try again later.`, '#b3261e');
        return;
      }
      if (want !== wanted[key]) return; // turned off meanwhile
      const st = copy.style || {};
      const items = new Map((st.items || []).map((it) => [it.value, it]));
      const symbolFor = (props) => (st.field && items.get(String(props[st.field]))) || st;
      const isLine = /Polyline/.test(st.geometry || '');
      const layer = L.geoJSON(copy.geojson, {
        pane: 'dataLayerPane',
        interactive: false,
        style: (f) => {
          const sym = symbolFor(f.properties || {});
          if (isLine) return { color: rgbaCss(sym.line) || '#433fa8', weight: 1.6, opacity: 0.9 };
          return { color: rgbaCss(sym.line) || '#475569', weight: 0.8, opacity: 0.8,
            fillColor: rgbaCss(sym.fill) || '#94a3b8', fillOpacity: sym.fill ? def.opacity : 0.15 };
        },
        pointToLayer: (f, ll) => L.circleMarker(ll, { radius: 4, pane: 'dataLayerPane' }),
      });
      layer.copy = copy;
      active[key] = layer.addTo(map);
      // the aquifer's contour values, on the lines once zoomed in
      if (isLine) labelContours(key, map);
      const when = new Date(copy.fetchedAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
      status(key, `FDEP's own map server is down right now, so this is the website's saved copy of the same map (${copy.source}, saved ${when}). It works the same way.` +
        (copy.partial ? ' It covers only part of Florida.' : '') +
        (copy.updateFailed ? ` (Getting a newer copy failed: ${copy.updateFailed})` : ''), '#64748b');
      const box = document.getElementById(`data-layer-${key}-legend`);
      if (box && st.items && st.items.length) {
        box.textContent = '';
        box.style.flexWrap = 'wrap';
        if (st.items.length > 12) box.appendChild(el('span', null, `${st.items.length} kinds. Tap the map to see which one is there.`));
        else for (const it of st.items) {
          const row = el('span', 'display:inline-flex;align-items:center;gap:3px;margin:0 8px 2px 0;');
          const sw = el('span', SWATCH);
          sw.style.background = rgbaCss(it.fill) || 'transparent';
          if (it.line) sw.style.borderColor = rgbaCss(it.line);
          row.appendChild(sw);
          row.appendChild(el('span', null, it.label || it.value));
          box.appendChild(row);
        }
      }
    }

    // The contour's value (feet above sea level) on each line, from zoom 9 in
    function contourValue(props) {
      for (const [k, v] of Object.entries(props || {})) if (/^(contour|contours|elev|elevation|contour_ft)$/i.test(k) && isFinite(Number(v))) return Number(v);
      return null;
    }
    function labelContours(key, map) {
      const layer = active[key];
      const update = () => {
        if (active[key] !== layer) { map.off('zoomend', update); return; }
        const show = map.getZoom() >= 9;
        layer.eachLayer((l) => {
          const v = contourValue(l.feature && l.feature.properties);
          if (v == null) return;
          if (show && !l.getTooltip()) l.bindTooltip(`${v} ft`, { permanent: true, direction: 'center', className: 'data-layer-contour-label', pane: 'tooltipPane' });
          else if (!show && l.getTooltip()) l.unbindTooltip();
        });
      };
      map.on('zoomend', update);
      update();
    }

    // What the copy has at a point: the polygons around it, or the
    // contour lines within a finger's width
    function inRing(pt, ring) {
      let inside = false;
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i], [xj, yj] = ring[j];
        if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) inside = !inside;
      }
      return inside;
    }
    function inPolygon(pt, rings) { return inRing(pt, rings[0]) && !rings.slice(1).some((h) => inRing(pt, h)); }
    function segDist(p, a, b) {
      const dx = b.x - a.x, dy = b.y - a.y;
      const t = dx || dy ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy))) : 0;
      return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
    }
    function identifyCopy(key, map, latlng) {
      const copy = active[key].copy;
      const pt = [latlng.lng, latlng.lat];
      const tap = map.latLngToContainerPoint(latlng);
      const hits = [];
      for (const f of copy.geojson.features) {
        const g = f.geometry;
        let hit = false;
        if (g.type === 'Polygon') hit = inPolygon(pt, g.coordinates);
        else if (g.type === 'MultiPolygon') hit = g.coordinates.some((poly) => inPolygon(pt, poly));
        else if (/LineString$/.test(g.type)) {
          const lines = g.type === 'LineString' ? [g.coordinates] : g.coordinates;
          hit = lines.some((line) => line.some((c, i) => i > 0 &&
            segDist(tap, map.latLngToContainerPoint([line[i - 1][1], line[i - 1][0]]), map.latLngToContainerPoint([c[1], c[0]])) < 14));
        }
        if (hit) hits.push(f.properties || {});
        if (hits.length >= 3) break;
      }
      const st = copy.style || {};
      const label = (p) => {
        const v = contourValue(p);
        if (v != null) return `${v} ft above sea level`;
        const nameKey = Object.keys(p).find((k) => /name|^springshed$/i.test(k));
        if (nameKey) return p[nameKey];
        const it = st.field && (st.items || []).find((x) => x.value === String(p[st.field]));
        return it ? it.label : '';
      };
      return { results: hits.map((p) => ({ value: label(p), attributes: p })), fromCopy: copy };
    }

    // The layer's key (colours and their meaning), if it's short enough to show
    async function showLegend(key) {
      const def = LAYERS[key];
      const box = document.getElementById(`data-layer-${key}-legend`);
      if (!box) return;
      box.textContent = '';
      box.style.flexWrap = 'wrap';
      let data;
      try { data = await fetchJson(def, '/legend?f=json'); } catch { return; }
      if (!active[key]) return;
      const items = [];
      for (const l of data.layers || []) if (def.ids.includes(l.layerId)) items.push(...(l.legend || []));
      if (!items.length) return;
      if (items.length > 12) {
        box.appendChild(el('span', null, `${items.length} kinds. Tap the map to see which one is there.`));
        return;
      }
      for (const it of items) {
        const row = el('span', 'display:inline-flex;align-items:center;gap:3px;margin:0 8px 2px 0;');
        if (/^[A-Za-z0-9+/=]+$/.test(it.imageData || '') && /^image\/(png|jpeg|gif)$/.test(it.contentType || '')) {
          const img = el('img', 'width:14px;height:14px;');
          img.alt = '';
          img.src = `data:${it.contentType};base64,${it.imageData}`;
          row.appendChild(img);
        }
        row.appendChild(el('span', null, it.label || ''));
        box.appendChild(row);
      }
    }

    async function setOn(key, on) {
      const map = getMap();
      if (!map || !LAYERS[key]) return;
      const def = LAYERS[key];
      const want = (wanted[key] = (wanted[key] || 0) + 1); // the latest tick or untick wins
      if (on && !active[key]) {
        // their own level: over the base map and hillshade, under the contour
        // lines, heatmap and waypoints
        if (!map.getPane('dataLayerPane')) { map.createPane('dataLayerPane'); map.getPane('dataLayerPane').style.zIndex = 300; }
        watch(map);
        if (def.copy) {
          status(key, 'Loading…');
          const host = await probe(def);
          if (want !== wanted[key] || active[key]) return;
          if (host < 0) { await drawCopy(key, map, want); return; }
          def.hostIndex = host;
        }
        const layer = new ArcGISTiles(def, { opacity: def.opacity, maxZoom: 22, attribution: def.source, pane: 'dataLayerPane' });
        let loaded = 0, failed = 0;
        layer.on('tileload', () => { loaded++; status(key, ''); });
        layer.on('tileerror', () => {
          failed++;
          // every tile failing on both servers: the state's server is down
          setTimeout(() => {
            if (active[key] === layer && !loaded && failed) status(key, `${def.source}'s map server isn't answering right now. Try again later.`, '#b3261e');
          }, 4000);
        });
        status(key, 'Loading…');
        active[key] = layer.addTo(map);
        showLegend(key);
        watch(map);
      } else if (!on && active[key]) {
        map.removeLayer(active[key]);
        delete active[key];
        status(key, '');
        const box = document.getElementById(`data-layer-${key}-legend`);
        if (box) box.textContent = '';
      } else if (!on) {
        status(key, '');
      }
    }

    // Tapping the map (not a cave) with a layer on: what's there
    function watch(map) {
      if (watching) return;
      watching = true;
      map.on('popupopen', (e) => { if (!(e.popup && e.popup.options && e.popup.options.className === 'data-layer-popup')) lastCavePopup = Date.now(); });
      map.on('click', async (e) => {
        const keys = Object.keys(active);
        if (!keys.length) return;
        // a tap on a cave opens its own popup first
        await new Promise((r) => setTimeout(r, 30));
        if (Date.now() - lastCavePopup < 400) return;
        if (identifyAbort) identifyAbort.abort();
        identifyAbort = new AbortController();
        const signal = identifyAbort.signal;
        const b = map.getBounds(), size = map.getSize();
        const query = (def) => `/identify?geometry=${e.latlng.lng},${e.latlng.lat}&geometryType=esriGeometryPoint&sr=4326` +
          `&layers=all:${def.ids.join(',')}&tolerance=2&mapExtent=${b.getWest()},${b.getSouth()},${b.getEast()},${b.getNorth()}` +
          `&imageDisplay=${size.x},${size.y},96&returnGeometry=false&f=json`;
        // narrow enough for a phone-sized map, and clear of the map's buttons
        const popup = L.popup({ className: 'data-layer-popup', maxWidth: Math.max(150, Math.min(300, size.x - 135)), minWidth: Math.max(150, Math.min(200, size.x - 135)),
          autoPanPaddingTopLeft: [70, 20], autoPanPaddingBottomRight: [20, 20] }).setLatLng(e.latlng);
        const box = el('div', 'font:13px system-ui,sans-serif;max-height:260px;overflow:auto;');
        box.appendChild(el('div', 'color:#64748b;', 'Looking up what\'s here…'));
        popup.setContent(box).openOn(map);
        const results = await Promise.all(keys.map(async (key) => {
          if (active[key] && active[key].copy) return { key, data: identifyCopy(key, map, e.latlng) };
          try { return { key, data: await fetchJson(LAYERS[key], query(LAYERS[key]), signal) }; } catch (err) { return { key, err }; }
        }));
        if (signal.aborted) return;
        box.textContent = '';
        let any = false;
        for (const { key, data, err } of results) {
          const def = LAYERS[key];
          const sec = el('div', 'margin-bottom:8px;');
          sec.appendChild(el('div', 'font-weight:700;color:#1e3a5f;', def.title));
          if (err) { sec.appendChild(el('div', 'color:#b3261e;', 'The map server didn\'t answer.')); box.appendChild(sec); continue; }
          const hits = (data.results || []).slice(0, 3);
          if (data.fromCopy) sec.appendChild(el('div', 'color:#92400e;font-size:11px;', `From the website's copy (${data.fromCopy.source}).`));
          if (!hits.length) { sec.appendChild(el('div', 'color:#64748b;', 'Nothing here.')); box.appendChild(sec); continue; }
          any = true;
          for (const h of hits) {
            sec.appendChild(el('div', 'font-weight:600;', String(h.value || h.layerName || '')));
            const a = h.attributes || {};
            if (def.fields) {
              for (const [field, label] of def.fields) {
                const v = a[field];
                if (v == null || v === '' || v === 'ZZ' || v === 'Null') continue;
                const row = el('div', null, `${label}: `);
                if (/^https?:\/\//i.test(String(v))) {
                  const link = el('a', null, String(v)); link.href = String(v); link.target = '_blank'; link.rel = 'noopener noreferrer';
                  row.appendChild(link);
                } else if (field === 'Total Acres' && isFinite(Number(v))) row.appendChild(document.createTextNode(Number(v).toLocaleString(undefined, { maximumFractionDigits: 0 })));
                else row.appendChild(document.createTextNode(String(v).slice(0, 200)));
                sec.appendChild(row);
              }
            } else {
              // other layers: their own short fields, minus the bookkeeping ones
              let shown = 0;
              for (const [k, v] of Object.entries(a)) {
                if (shown >= 6 || v == null || v === '' || v === 'Null' || /^not specified$/i.test(String(v)) || /^(OBJECTID|FID|Shape|SHAPE|GlobalID|last_edited|created_)/i.test(k) || /STArea|STLength|Shape_/i.test(k)) continue;
                if (String(v) === String(h.value) || SKIP_FIELDS.test(k)) continue;
                sec.appendChild(el('div', null, `${FIELD_NAMES[k.toLowerCase()] || k}: ${String(v).slice(0, 160)}`));
                shown++;
              }
            }
          }
          box.appendChild(sec);
        }
        box.appendChild(el('div', 'color:#94a3b8;font-size:11px;', any ? 'From the state\'s map servers. For reference only, not a survey.' : 'Tap somewhere inside a shaded area.'));
        popup.update();
        // the map moves to fit the popup now its details are in (Leaflet only
        // does that when it opens, while it was still one short line)
        const pr = popup.getElement() && popup.getElement().getBoundingClientRect();
        const mr = map.getContainer().getBoundingClientRect();
        if (pr) {
          let dx = 0, dy = 0;
          if (pr.right > mr.right - 12) dx = pr.right - (mr.right - 12);
          if (pr.left - dx < mr.left + 70) dx = pr.left - (mr.left + 70);
          if (pr.top < mr.top + 12) dy = pr.top - (mr.top + 12);
          if (dx || dy) map.panBy([Math.round(dx), Math.round(dy)], { animate: true });
        }
      });
    }

    for (const key of Object.keys(LAYERS)) {
      const box = document.getElementById(`data-layer-${key}`);
      if (box) box.addEventListener('change', () => setOn(key, box.checked));
    }
    return { setOn };
  }

  window.DataLayers = { init, LAYERS };
})();
