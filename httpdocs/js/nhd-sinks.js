/*
 * National Map water data for Water Scan: where mapped streams sink.
 *
 * Downloads the USGS National Hydrography Dataset (NHD, "The National Map")
 * for an area: flowlines (streams, rivers, canals, ditches), waterbodies (lakes,
 * ponds, swamps) and the NHDPlus HR network sinks (where the national stream
 * network itself says flow ends). Then it finds each place where a mapped
 * stream ends without joining another stream or reaching open water, and looks
 * at the LiDAR elevation there: a closed depression at the end of a stream is
 * where its water most likely goes into the ground (a swallet).
 *
 * Downloads are kept in this browser (IndexedDB), so an area can be checked
 * again later without downloading it again.
 *
 * Exposes window.NhdSinks = { download, findSinks, cache, FTYPES, WB_TYPES }.
 * findSinks is a pure function (no DOM), so the test suite can run it.
 */
(function (root) {
  'use strict';

  const NHD = 'https://hydro.nationalmap.gov/arcgis/rest/services';
  const FLOWLINES = `${NHD}/nhd/MapServer/6`;          // Flowline - Large Scale (high resolution, 1:24,000)
  const WATERBODIES = `${NHD}/nhd/MapServer/12`;       // Waterbody - Large Scale
  const SINKS = `${NHD}/NHDPlus_HR/MapServer/1`;       // NHDPlusSink
  const PAGE = 2000;
  const MAX_FEATURES = 30000;

  const FTYPES = { 460: 'stream or river', 558: 'path through a lake or wide river', 336: 'canal or ditch', 334: 'connector', 420: 'underground conduit', 428: 'pipeline', 566: 'coastline' };
  const FCODE_FLOW = { 46003: 'intermittent', 46006: 'perennial', 46007: 'ephemeral' };
  const WB_TYPES = { 390: 'lake or pond', 436: 'reservoir', 466: 'swamp or marsh', 493: 'estuary', 361: 'playa', 378: 'ice mass' };

  // ---------- download ----------
  async function queryAll(url, b, fields, signal, onPage, onRetry) {
    const out = [];
    for (let offset = 0; offset < MAX_FEATURES; offset += PAGE) {
      const q = new URLSearchParams({
        where: '1=1', geometry: `${b.w},${b.s},${b.e},${b.n}`, geometryType: 'esriGeometryEnvelope', inSR: '4326',
        spatialRel: 'esriSpatialRelIntersects', outFields: fields, returnGeometry: 'true', outSR: '4326',
        resultOffset: String(offset), resultRecordCount: String(PAGE), f: 'json',
      });
      let data = null, lastErr = null;
      // USGS's water server can be slow (30-70 s an answer) and sometimes times out (504), so
      // give each try two minutes and try up to four times
      for (let attempt = 0; attempt < 4 && !data; attempt++) {
        if (attempt && onRetry) onRetry(attempt + 1);
        const ctl = new AbortController();
        const stop = () => ctl.abort();
        if (signal) signal.addEventListener('abort', stop, { once: true });
        const timer = setTimeout(stop, 120000);
        try {
          const res = await fetch(`${url}/query?${q}`, { signal: ctl.signal });
          if (!res.ok) throw new Error(`USGS answered ${res.status}`);
          const d = await res.json();
          if (d.error) throw new Error(d.error.message || 'USGS query failed');
          data = d;
        } catch (err) {
          if (signal && signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
          lastErr = err;
          await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
        } finally {
          clearTimeout(timer);
          if (signal) signal.removeEventListener('abort', stop);
        }
      }
      if (!data) throw lastErr || new Error('USGS query failed');
      const feats = data.features || [];
      out.push(...feats);
      if (onPage) onPage(out.length);
      if (feats.length < PAGE && !data.exceededTransferLimit) break;
    }
    return out;
  }

  const r6 = (v) => Math.round(v * 1e6) / 1e6;
  async function download(b, signal, onProgress) {
    const say = onProgress || (() => {});
    const slow = ' (USGS can take a minute to answer)';
    const retry = (what) => (n) => say(`Downloading National Map ${what}… USGS is slow to answer; trying again (${n} of 4)`);
    say(`Downloading National Map streams…${slow}`);
    const fl = await queryAll(FLOWLINES, b, 'permanent_identifier,gnis_name,ftype,fcode,flowdir,lengthkm', signal, (n) => say(`Downloading National Map streams… ${n}`), retry('streams'));
    say(`Downloading National Map lakes and ponds…${slow}`);
    const wb = await queryAll(WATERBODIES, b, 'permanent_identifier,gnis_name,ftype,fcode,areasqkm', signal, (n) => say(`Downloading National Map lakes and ponds… ${n}`), retry('lakes and ponds'));
    say(`Downloading National Map sinks…${slow}`);
    let sk = [];
    try { sk = await queryAll(SINKS, b, 'purpcode,sourcefc', signal, null, retry('sinks')); } catch (err) { if (err.name === 'AbortError') throw err; sk = []; }
    const wetlands = await downloadWetlands(b, signal, say);
    const a = (f) => f.attributes || {};
    return {
      source: 'nhd', wetlands,
      bounds: { n: b.n, s: b.s, e: b.e, w: b.w },
      at: new Date().toISOString(),
      flowlines: fl.filter((f) => f.geometry && f.geometry.paths).map((f) => ({
        id: String(a(f).permanent_identifier || ''), name: a(f).gnis_name || '', ftype: a(f).ftype, fcode: a(f).fcode, flowdir: a(f).flowdir,
        paths: f.geometry.paths.map((p) => p.map(([x, y]) => [r6(x), r6(y)])),
      })),
      waterbodies: wb.filter((f) => f.geometry && f.geometry.rings).map((f) => ({
        id: String(a(f).permanent_identifier || ''), name: a(f).gnis_name || '', ftype: a(f).ftype, areaKm2: a(f).areasqkm,
        rings: f.geometry.rings.map((p) => p.map(([x, y]) => [r6(x), r6(y)])),
      })),
      sinks: sk.filter((f) => f.geometry && isFinite(f.geometry.x)).map((f) => ({ x: r6(f.geometry.x), y: r6(f.geometry.y), purpose: a(f).purpcode || '' })),
    };
  }

  // ---------- USFWS National Wetlands Inventory ----------
  // Ponds, marshes, swamps and "riverine" stream channels, often more detailed than the National
  // Map's. Not used to rule a stream end out (in karst a sink is often a wetland pond); a stream
  // end that lies in one says which kind. Optional: a failure just leaves them out.
  const NWI = 'https://fwspublicservices.wim.usgs.gov/wetlandsmapservice/rest/services/Wetlands/MapServer/0';
  async function downloadWetlands(b, signal, say) {
    say('Downloading USFWS wetlands…');
    try {
      const out = [];
      for (let offset = 0; offset < 10000; offset += 500) {
        const q = new URLSearchParams({
          where: '1=1', geometry: `${b.w},${b.s},${b.e},${b.n}`, geometryType: 'esriGeometryEnvelope', inSR: '4326',
          spatialRel: 'esriSpatialRelIntersects', outFields: 'ATTRIBUTE,WETLAND_TYPE,ACRES', returnGeometry: 'true', outSR: '4326',
          resultOffset: String(offset), resultRecordCount: '500', f: 'json',
        });
        const ctl = new AbortController(); const stop = () => ctl.abort();
        if (signal) signal.addEventListener('abort', stop, { once: true });
        const timer = setTimeout(stop, 60000);
        let d;
        try { const res = await fetch(`${NWI}/query?${q}`, { signal: ctl.signal }); if (!res.ok) throw new Error('HTTP ' + res.status); d = await res.json(); }
        finally { clearTimeout(timer); if (signal) signal.removeEventListener('abort', stop); }
        if (d.error) throw new Error(d.error.message || 'wetlands query failed');
        const feats = (d.features || []).filter((f) => f.geometry && f.geometry.rings);
        for (const f of feats) out.push({ code: f.attributes.ATTRIBUTE || '', type: f.attributes.WETLAND_TYPE || 'Wetland', acres: f.attributes.ACRES || 0, rings: f.geometry.rings.map((r) => r.map(([x, y]) => [r6(x), r6(y)])) });
        say(`Downloading USFWS wetlands… ${out.length}`);
        if ((d.features || []).length < 500 && !d.exceededTransferLimit) break;
      }
      return out;
    } catch (err) {
      if (signal && signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      return [];
    }
  }

  // ---------- OpenStreetMap ----------
  // Streams, ditches and drains that local mappers added (often small ones the National Map
  // leaves out), lakes and ponds, and the sinkholes mapped in it. OpenStreetMap waterways are
  // drawn in the direction the water flows. Data (c) OpenStreetMap contributors, ODbL.
  const OVERPASS = 'https://overpass-api.de/api/interpreter';
  const OSM_SINKHOLE = { ponor: 'swallet (ponor)', collapse: 'collapse sinkhole', dissolution: 'dissolution sinkhole', 'estavelle': 'estavelle', doline: 'sinkhole (doline)', pit: 'pit' };
  function osmToWater(osm, b) {
    const flowlines = [], waterbodies = [], sinks = [];
    const ring = (geom) => (geom || []).map((g) => [r6(g.lon), r6(g.lat)]);
    // join the outer ways of a multipolygon into closed rings
    const joinRings = (parts) => {
      const left = parts.filter((p) => p.length > 1).map((p) => p.slice()), out = [];
      const same = (p, q) => p[0] === q[0] && p[1] === q[1];
      while (left.length) {
        let cur = left.shift();
        for (let guard = 0; !same(cur[0], cur[cur.length - 1]) && guard < 500; guard++) {
          const k = left.findIndex((p) => same(p[0], cur[cur.length - 1]) || same(p[p.length - 1], cur[cur.length - 1]));
          if (k < 0) break;
          const nx = left.splice(k, 1)[0];
          cur = cur.concat(same(nx[0], cur[cur.length - 1]) ? nx.slice(1) : nx.slice().reverse().slice(1));
        }
        if (cur.length >= 4) out.push(cur);
      }
      return out;
    };
    for (const e of osm.elements || []) {
      const t = e.tags || {};
      if (e.type === 'way' && t.waterway) {
        const pts = ring(e.geometry); if (pts.length < 2) continue;
        const kind = t.waterway;
        const under = (t.tunnel && t.tunnel !== 'culvert' && t.tunnel !== 'no') || t.location === 'underground';
        const ftype = under ? 420 : t.tunnel === 'culvert' ? 334 : (kind === 'ditch' || kind === 'drain' || kind === 'canal') ? 336 : 460;
        const fcode = ftype === 460 ? (t.intermittent === 'yes' || t.seasonal === 'yes' ? 46003 : t.intermittent === 'ephemeral' ? 46007 : 46006) : ftype * 100;
        flowlines.push({ id: 'osm/way/' + e.id, name: t.name || '', ftype, fcode, flowdir: 1, paths: [pts] });
      } else if (t.natural === 'water' && e.type === 'way') {
        const r = ring(e.geometry); if (r.length >= 4) waterbodies.push({ id: 'osm/way/' + e.id, name: t.name || '', ftype: t.water === 'reservoir' ? 436 : 390, rings: [r] });
      } else if (t.natural === 'water' && e.type === 'relation') {
        const rings = joinRings((e.members || []).filter((m) => m.role === 'outer' && m.geometry).map((m) => ring(m.geometry)));
        if (rings.length) waterbodies.push({ id: 'osm/relation/' + e.id, name: t.name || '', ftype: t.water === 'reservoir' ? 436 : 390, rings });
      }
      if (t.natural === 'sinkhole') {
        let x, y;
        if (e.type === 'node') { x = e.lon; y = e.lat; }
        else if (e.center) { x = e.center.lon; y = e.center.lat; }
        else if (e.geometry && e.geometry.length) { x = e.geometry.reduce((s2, g) => s2 + g.lon, 0) / e.geometry.length; y = e.geometry.reduce((s2, g) => s2 + g.lat, 0) / e.geometry.length; }
        if (isFinite(x) && isFinite(y)) sinks.push({ x: r6(x), y: r6(y), purpose: 'osm', osmType: OSM_SINKHOLE[t.sinkhole] || 'sinkhole', name: t.name || '', osmId: e.type + '/' + e.id });
      }
    }
    return { source: 'osm', bounds: { n: b.n, s: b.s, e: b.e, w: b.w }, at: new Date().toISOString(), flowlines, waterbodies, sinks };
  }
  async function downloadOsm(b, signal, onProgress) {
    const say = onProgress || (() => {});
    const bb = `${b.s},${b.w},${b.n},${b.e}`;
    const query = `[out:json][timeout:120];(way["waterway"~"^(river|stream|brook|canal|ditch|drain|tidal_channel)$"](${bb});` +
      `way["natural"="water"](${bb});relation["natural"="water"](${bb});nwr["natural"="sinkhole"](${bb}););out geom;`;
    say('Downloading OpenStreetMap water…');
    let osm = null, lastErr = null;
    for (let attempt = 0; attempt < 3 && !osm; attempt++) {
      if (attempt) say(`Downloading OpenStreetMap water… the server is busy; trying again (${attempt + 1} of 3)`);
      const ctl = new AbortController(); const stop = () => ctl.abort();
      if (signal) signal.addEventListener('abort', stop, { once: true });
      const timer = setTimeout(stop, 150000);
      try {
        const res = await fetch(OVERPASS, { method: 'POST', body: new URLSearchParams({ data: query }), signal: ctl.signal });
        if (!res.ok) throw new Error('OpenStreetMap answered ' + res.status);
        osm = await res.json();
      } catch (err) {
        if (signal && signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
        lastErr = err;
        await new Promise((r) => setTimeout(r, 4000 * (attempt + 1)));
      } finally { clearTimeout(timer); if (signal) signal.removeEventListener('abort', stop); }
    }
    if (!osm) throw lastErr || new Error('OpenStreetMap download failed');
    const data = osmToWater(osm, b);
    data.wetlands = await downloadWetlands(b, signal, say);
    return data;
  }

  // ---------- the analysis ----------
  // nhd: as download() returns. grid (optional): { data: Float32Array, w, h, res, bounds: {n,s,e,w}, nd } -
  // the LiDAR elevation of the area, row 0 at the north. Returns { lines, waterbodies, points }.
  function findSinks(nhd, grid, area) {
    const b = area || nhd.bounds;
    const lat0 = (b.n + b.s) / 2 * Math.PI / 180;
    const mx = 111320 * Math.cos(lat0), my = 110574;
    const P = ([x, y]) => [x * mx, y * my];                    // lng/lat -> metres (local)
    const inArea = ([x, y], m) => x >= b.w + m / mx && x <= b.e - m / mx && y >= b.s + m / my && y <= b.n - m / my;

    // every flowline vertex in a 10 m hash, to tell whether a line's end touches another line
    const CELL = 10, hash = new Map();
    const key = (gx, gy) => gx * 1e6 + gy;
    nhd.flowlines.forEach((f, li) => f.paths.forEach((p) => p.forEach((v) => {
      const [px, py] = P(v); const k = key(Math.floor(px / CELL), Math.floor(py / CELL));
      let s = hash.get(k); if (!s) hash.set(k, (s = [])); s.push(li, px, py);
    })));
    const touchesOther = (v, li, reach, only) => {
      const [px, py] = P(v), gx = Math.floor(px / CELL), gy = Math.floor(py / CELL), n = Math.ceil(reach / CELL);
      for (let dx = -n; dx <= n; dx++) for (let dy = -n; dy <= n; dy++) {
        const s = hash.get(key(gx + dx, gy + dy)); if (!s) continue;
        for (let i = 0; i < s.length; i += 3) if (s[i] !== li && (!only || only(nhd.flowlines[s[i]])) && Math.hypot(s[i + 1] - px, s[i + 2] - py) <= reach) return true;
      }
      return false;
    };
    // open water: inside a waterbody, or within 15 m of its shore
    const wbBoxes = nhd.waterbodies.map((w) => {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const r of w.rings) for (const [x, y] of r) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      return [x0, y0, x1, y1];
    });
    const inWater = (v, reach) => {
      const [x, y] = v, rx = reach / mx, ry = reach / my, [px, py] = P(v);
      for (let k = 0; k < nhd.waterbodies.length; k++) {
        const bb = wbBoxes[k]; if (x < bb[0] - rx || x > bb[2] + rx || y < bb[1] - ry || y > bb[3] + ry) continue;
        let inside = false;
        for (const r of nhd.waterbodies[k].rings) {
          for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
            const [xi, yi] = r[i], [xj, yj] = r[j];
            if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
            const [ax, ay] = P(r[j]), [bx, by] = P(r[i]), L2 = (bx - ax) ** 2 + (by - ay) ** 2;
            const t = L2 ? Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / L2)) : 0;
            if (Math.hypot(px - (ax + t * (bx - ax)), py - (ay + t * (by - ay))) <= reach) return true;
          }
        }
        if (inside) return true;
      }
      return false;
    };

    const elevAt = (v) => {
      if (!grid) return null;
      const g = grid.bounds, x = Math.floor((v[0] - g.w) / (g.e - g.w) * grid.w), y = Math.floor((g.n - v[1]) / (g.n - g.s) * grid.h);
      if (x < 0 || y < 0 || x >= grid.w || y >= grid.h) return null;
      const z = grid.data[y * grid.w + x];
      return z > grid.nd ? z : null;
    };

    // The low ground at a point: within 60 m, fill the land to where water would spill out
    // (Priority-Flood from the edge of the window), then take the deepest fill within 25 m of
    // the point - the closed depression the stream ends in, if any.
    function depressionAt(v) {
      if (!grid) return null;
      const g = grid.bounds;
      const cx = (v[0] - g.w) / (g.e - g.w) * grid.w, cy = (g.n - v[1]) / (g.n - g.s) * grid.h;
      const R = Math.ceil(60 / grid.res), near = 25 / grid.res;
      const x0 = Math.max(0, Math.floor(cx) - R), y0 = Math.max(0, Math.floor(cy) - R);
      const x1 = Math.min(grid.w - 1, Math.floor(cx) + R), y1 = Math.min(grid.h - 1, Math.floor(cy) + R);
      const W = x1 - x0 + 1, H = y1 - y0 + 1;
      if (W < 5 || H < 5) return null;
      const z = new Float32Array(W * H), fill = new Float32Array(W * H), done = new Uint8Array(W * H);
      let have = 0;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const e = grid.data[(y0 + y) * grid.w + x0 + x]; z[y * W + x] = e; if (e > grid.nd) have++; }
      if (have < W * H * 0.5) return null;
      const heap = [];
      const push = (i, k) => { heap.push([k, i]); let c = heap.length - 1; while (c > 0) { const p = (c - 1) >> 1; if (heap[p][0] <= heap[c][0]) break; [heap[p], heap[c]] = [heap[c], heap[p]]; c = p; } };
      const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let c = 0; for (;;) { const l = 2 * c + 1, r = l + 1; let m = c; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === c) break; [heap[m], heap[c]] = [heap[c], heap[m]]; c = m; } } return top; };
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const i = y * W + x;
        if (z[i] <= grid.nd) { done[i] = 1; fill[i] = -Infinity; continue; }
        if (x === 0 || y === 0 || x === W - 1 || y === H - 1) { done[i] = 1; fill[i] = z[i]; push(i, z[i]); }
      }
      while (heap.length) {
        const [lev, i] = pop(); const x = i % W, y = (i / W) | 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue; const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const j = ny * W + nx; if (done[j]) continue;
          done[j] = 1;
          if (z[j] <= grid.nd) { fill[j] = lev; push(j, lev); continue; }   // a gap in the LiDAR: treat as level
          fill[j] = Math.max(z[j], lev); push(j, fill[j]);
        }
      }
      let best = -1, depth = 0;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        if (Math.hypot(x0 + x + 0.5 - cx, y0 + y + 0.5 - cy) > near) continue;
        const i = y * W + x; if (z[i] <= grid.nd) continue;
        const d = fill[i] - z[i]; if (d > depth) { depth = d; best = i; }
      }
      if (best < 0 || depth < 0.15) return { depthM: Math.max(0, depth), diamM: 0 };
      // its size: the filled ground (5 cm+) joined to that deepest point
      const seen = new Uint8Array(W * H), st = [best]; seen[best] = 1; let cells = 0;
      while (st.length) {
        const i = st.pop(); cells++; const x = i % W, y = (i / W) | 0;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const j = ny * W + nx; if (seen[j] || z[j] <= grid.nd || fill[j] - z[j] < 0.05) continue;
          seen[j] = 1; st.push(j);
        }
      }
      const bx = x0 + (best % W) + 0.5, by = y0 + ((best / W) | 0) + 0.5;
      return {
        depthM: depth, diamM: 2 * Math.sqrt(cells * grid.res * grid.res / Math.PI),
        lat: g.n - by / grid.h * (g.n - g.s), lng: g.w + bx / grid.w * (g.e - g.w),
      };
    }

    const lines = [], points = [];
    nhd.flowlines.forEach((f, li) => {
      if (f.ftype === 566) return;   // coastline
      const lens = f.paths.map((p) => { let L = 0; for (let i = 1; i < p.length; i++) { const [ax, ay] = P(p[i - 1]), [bx, by] = P(p[i]); L += Math.hypot(bx - ax, by - ay); } return L; });
      const line = {
        id: lines.length + 1, nhdId: f.id, name: f.name, ftype: f.ftype, fcode: f.fcode,
        kind: FTYPES[f.ftype] || 'stream', flow: FCODE_FLOW[f.fcode] || '',
        lengthM: lens.reduce((s, l) => s + l, 0), latlngs: f.paths.map((p) => p.map(([x, y]) => [y, x])), sinkPoint: null,
      };
      lines.push(line);
      if (f.ftype === 420 || f.ftype === 428) return;   // underground conduits and pipes themselves
      // the downstream end: the last vertex where the line was drawn with the flow (FlowDir 1),
      // otherwise whichever end lies lower in the LiDAR
      const first = f.paths[0][0], lastPath = f.paths[f.paths.length - 1], last = lastPath[lastPath.length - 1];
      // (USGS's service leaves FlowDir unset for most lines; NHD lines are normally drawn
      // downstream, so that's the fallback where the ground is too flat to tell)
      let end = last, other = first, how = 'drawn';
      if (f.flowdir !== 1) {
        const za = elevAt(first), zb = elevAt(last);
        if (za != null && zb != null && Math.abs(za - zb) >= 0.3) {
          how = 'lidar';
          if (za < zb) { end = first; other = last; }
        }
      } else how = 'flow';
      if (!inArea(end, 20)) return;                       // runs on out of the area
      const base = { lineId: line.id, nhdId: f.id, name: f.name, kind: f.ftype === 558 ? 'stream or river' : line.kind, flow: line.flow, lat: end[1], lng: end[0], how, other };
      // the National Map itself carries it on underground (an "underground conduit": a river sink)
      if (touchesOther(end, li, 5, (o) => o.ftype === 420)) { points.push(Object.assign(base, { conduit: true })); return; }
      if (f.ftype === 558) return;   // a path through a lake or wide river: ends in water
      if (touchesOther(end, li, 5, (o) => o.ftype !== 420) || inWater(end, 15)) return;   // joins another stream, or reaches open water
      points.push(base);
    });
    // NHDPlus network sinks the stream ends above don't already cover
    for (const s of nhd.sinks || []) {
      if (!inArea([s.x, s.y], 0)) continue;
      const near = points.find((p) => Math.hypot((p.lng - s.x) * mx, (p.lat - s.y) * my) < 40);
      if (s.purpose === 'osm') {
        if (near) { near.osmSinkhole = s.osmType; continue; }
        points.push({ lineId: null, name: s.name, kind: 'OpenStreetMap sinkhole', flow: '', lat: s.y, lng: s.x, how: 'osm', osmSinkhole: s.osmType, osmId: s.osmId });
        continue;
      }
      if (near) { near.nhdPlusSink = s.purpose || true; continue; }
      if (s.purpose === 'SC') continue;   // a sink made for a closed lake: the lake itself, not a stream end
      points.push({ lineId: null, name: '', kind: 'NHDPlus sink', flow: '', lat: s.y, lng: s.x, how: 'nhdplus', nhdPlusSink: s.purpose || true });
    }
    // the wetland (USFWS) each end lies in, if any
    const wl = (nhd.wetlands || []).map((w) => {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const r of w.rings) for (const [x, y] of r) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      return { w, bb: [x0, y0, x1, y1] };
    });
    const wetlandAt = (x, y) => {
      let best = null;
      for (const { w, bb } of wl) {
        if (x < bb[0] || x > bb[2] || y < bb[1] || y > bb[3]) continue;
        let inside = false;
        for (const r of w.rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
          const [xi, yi] = r[i], [xj, yj] = r[j];
          if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
        }
        if (inside && (!best || w.acres < best.acres)) best = w;
      }
      return best ? { type: best.type, code: best.code } : null;
    };
    // what the LiDAR shows at each end
    points.forEach((p) => {
      p.wetland = wetlandAt(p.lng, p.lat);
      const d = depressionAt([p.lng, p.lat]);
      p.depression = d;
      p.verdict = p.conduit ? 'underground' : !d ? 'no-lidar' : d.depthM >= 0.6 ? 'sinks' : d.depthM >= 0.15 ? 'shallow' : 'none';
      delete p.other;
    });
    const order = { underground: 0, sinks: 1, shallow: 2, none: 3, 'no-lidar': 4 };
    points.sort((a, c) => order[a.verdict] - order[c.verdict] || ((c.depression && c.depression.depthM) || 0) - ((a.depression && a.depression.depthM) || 0));
    points.forEach((p, i) => { p.id = i + 1; if (p.lineId) lines[p.lineId - 1].sinkPoint = p.id; });
    const waterbodies = nhd.waterbodies.map((w, i) => ({ id: i + 1, nhdId: w.id, name: w.name, kind: WB_TYPES[w.ftype] || 'water', areaKm2: w.areaKm2, latlngs: w.rings.map((r) => r.map(([x, y]) => [y, x])) }));
    const wetlands = (nhd.wetlands || []).map((w, i) => ({ id: i + 1, type: w.type, code: w.code, acres: w.acres, latlngs: w.rings.map((r) => r.map(([x, y]) => [y, x])) }));
    return { lines, waterbodies, points, wetlands };
  }

  // ---------- keeping downloads in this browser ----------
  const DB = 'fcs-water', STORE = 'nhd', KEEP = 8;
  function openDb() {
    return new Promise((resolve, reject) => {
      if (!root.indexedDB) { reject(new Error('no IndexedDB')); return; }
      const rq = root.indexedDB.open(DB, 1);
      rq.onupgradeneeded = () => { rq.result.createObjectStore(STORE, { keyPath: 'key' }); };
      rq.onsuccess = () => resolve(rq.result);
      rq.onerror = () => reject(rq.error);
    });
  }
  const tx = (db, mode, fn) => new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode), s = t.objectStore(STORE); let out;
    const r = fn(s); if (r) r.onsuccess = () => { out = r.result; };
    t.oncomplete = () => resolve(out); t.onerror = () => reject(t.error);
  });
  const cache = {
    // every saved download: [{ key, bounds, at, counts }] (newest first), without the data itself
    async list() {
      try {
        const db = await openDb(); const all = await tx(db, 'readonly', (s) => s.getAll()); db.close();
        return (all || []).map((d) => ({ key: d.key, source: d.source || 'nhd', bounds: d.bounds, at: d.at, counts: { streams: d.flowlines.length, water: d.waterbodies.length, sinkholes: (d.sinks || []).filter((s2) => s2.purpose === 'osm').length } }))
          .sort((a, b) => String(b.at).localeCompare(String(a.at)));
      } catch (_) { return []; }
    },
    async get(key) { try { const db = await openDb(); const d = await tx(db, 'readonly', (s) => s.get(key)); db.close(); return d || null; } catch (_) { return null; } },
    async put(nhd) {
      try {
        const db = await openDb();
        const key = `${nhd.at}|${nhd.source || 'nhd'}|${nhd.bounds.n.toFixed(5)},${nhd.bounds.w.toFixed(5)}`;
        await tx(db, 'readwrite', (s) => s.put(Object.assign({ key }, nhd)));
        const all = (await tx(db, 'readonly', (s) => s.getAll())) || [];
        all.sort((a, b) => String(b.at).localeCompare(String(a.at)));
        for (const old of all.slice(KEEP)) await tx(db, 'readwrite', (s) => s.delete(old.key));
        db.close();
        return key;
      } catch (_) { return null; }
    },
    async remove(key) { try { const db = await openDb(); await tx(db, 'readwrite', (s) => s.delete(key)); db.close(); } catch (_) { /* ignore */ } },
  };

  root.NhdSinks = { download, downloadOsm, osmToWater, findSinks, cache, FTYPES, WB_TYPES, SOURCE_URL: 'https://www.usgs.gov/national-hydrography' };
})(typeof window !== 'undefined' ? window : globalThis);
