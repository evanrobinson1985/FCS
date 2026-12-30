/*
 * The Interactive Map's "Land & water" layers, for every member: Florida
 * geology, conservation lands (who owns and manages the land), springsheds,
 * and the Upper Floridan aquifer's water level. They're drawn by the state's
 * own map servers (Florida Geological Survey and FDEP, and FWC for the
 * Florida Natural Areas Inventory's conservation lands), as see-through
 * images over the base map. With one on, tapping the map (not a cave) shows
 * what that layer has there: the rock unit, the land's name and manager, the
 * springshed. Each checkbox is in the map's settings panel (portal.html).
 */
(function () {
  'use strict';
  // FDEP publishes the same services on two servers; if one fails, the other is tried
  const FDEP = ['https://ca.dep.state.fl.us', 'https://ags.dep.state.fl.us'];
  const FWC = ['https://gis.myfwc.com'];
  const LAYERS = {
    geology: {
      hosts: FDEP, path: '/arcgis/rest/services/OpenData/FGS_PUBLIC/MapServer', ids: [9], opacity: 0.55,
      title: 'Geology', source: 'Florida Geological Survey (FDEP)',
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
      title: 'Springshed', source: 'FDEP (Outstanding Florida Springs)',
    },
    aquifer: {
      hosts: FDEP, path: '/arcgis/rest/services/OpenData/FGS_PUBLIC/MapServer', ids: [8], opacity: 0.9,
      title: 'Upper Floridan aquifer water level', source: 'Florida Geological Survey (FDEP)',
    },
  };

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

    function setOn(key, on) {
      const map = getMap();
      if (!map || !LAYERS[key]) return;
      const def = LAYERS[key];
      if (on && !active[key]) {
        // their own level: over the base map and hillshade, under the contour
        // lines, heatmap and waypoints
        if (!map.getPane('dataLayerPane')) { map.createPane('dataLayerPane'); map.getPane('dataLayerPane').style.zIndex = 300; }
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
                if (shown >= 6 || v == null || v === '' || v === 'Null' || /^(OBJECTID|FID|Shape|SHAPE|GlobalID|last_edited|created_)/i.test(k) || /STArea|STLength|Shape_/i.test(k)) continue;
                if (String(v) === String(h.value)) continue;
                sec.appendChild(el('div', null, `${k}: ${String(v).slice(0, 120)}`));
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
