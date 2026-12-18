/*
 * Water Scan for the Interactive Map.
 *
 * Adds a "Water Scan" button beside Sink Scan. It finds the creeks, streams,
 * rivers, lakes and ponds in an area from the USGS 3DEP bare-earth LiDAR
 * elevation (the same download as the 3D view and Sink Scan), with the
 * standard GIS terrain-analysis steps:
 *
 *   1. Breach, then fill: LiDAR sees a road over a culvert as a dam, so
 *      first each such blockage gets a narrow channel cut through it - the
 *      cheapest cut to lower ground, within a set length and depth
 *      (least-cost breaching, Lindsay 2016). Real sinks are too long a cut to
 *      breach and are kept. Then each closed hollow left gets one more look
 *      for a short cut, under a road, to ground that drains lower than the
 *      hollow fills to (in karst a creek often runs under a road from one
 *      closed hollow into another, with no lower ground right across). What's
 *      left is filled to the level water would spill out of it
 *      (Priority-Flood, Barnes et al. 2014).
 *   2. Flow direction: each cell drains to the neighbour the flood reached it
 *      from (D8 - one of its 8 neighbours, downhill; inside a filled
 *      depression the flood follows its floor, so a creek through a chain of
 *      pools stays in its channel instead of cutting straight across).
 *   3. Flow accumulation: how many cells - how much land - drain through each
 *      cell.
 *   4. Streams: cells whose catchment is bigger than the chosen threshold, or
 *      a fifth of it where the ground is cut into a channel 1 m+ deep (karst
 *      creeks carve real channels from small catchments, since much of the
 *      rain soaks in). Once a stream starts it carries on downstream.
 *      A stream ends in a closed depression only if it's a real sink - deep
 *      enough and big enough to hold a big storm's runoff from everything
 *      draining into it (in Florida's karst, a stream that sinks underground).
 *      Pools and ponds along a creek fill and overflow, so it carries on.
 *      A real sink drains away at its lowest point, so streams inside it run
 *      down to there (a creek down a closed karst gorge to its swallet).
 *      Streams also end where they run into open water. Each stream is one
 *      line from its source to where it joins a bigger one, ranked by Strahler
 *      stream order and smoothed.
 *   5. Open water: USGS LiDAR DEMs are "hydro-flattened" - every lake, pond and
 *      wide river is a perfectly level surface - so the cells whose slope is
 *      zero (Horn's method), in level patches big enough to matter, are open
 *      water. Their outlines become polygons.
 *
 * The results are drawn on the map (lines and polygons) and can be downloaded
 * as Shapefiles (zipped: streams as PolyLine, water as Polygon, WGS 84) or as
 * GeoJSON. The analysis runs in a background worker. Elevation is fetched by
 * the browser straight from USGS for the scanned area only; nothing is sent
 * to this site's server.
 *
 * Usage: WaterScan.attachControl(map) (js/terrain3d.js must be loaded first).
 */
(function () {
  'use strict';

  const CELL_BUDGET = 4e6;        // elevation cells per scan (about 2 x 2 km at 1 m, 15 x 15 km at 7.5 m)
  const MAX_AREA_KM2 = 230;       // about 15 x 15 km
  const FT = 3.28084;
  const MAX_LINES = 40000;
  const MAX_AREAS = 5000;
  const MAX_LISTED = 200;
  // "Smallest stream to find": the catchment a cell needs before it counts as a stream
  const STREAM_SIZES = [
    { key: 'tiny', label: 'Every small creek (drains 5 acres / 2 ha)', m2: 2e4 },
    { key: 'creek', label: 'Creeks (drains 25 acres / 10 ha)', m2: 1e5 },
    { key: 'stream', label: 'Streams (drains 1/4 sq mi / 0.65 km²)', m2: 6.5e5 },
    { key: 'river', label: 'Big streams and rivers (drains 2 sq mi / 5 km²)', m2: 5e6 },
  ];
  const DEFAULT_SIZE = 'creek';

  // ---------- the analysis (runs in a worker; must not use anything outside itself) ----------
  function analyzeWater(dem, W, H, res, opts) {
    const N = W * H, ND = -100;
    const cellArea = res * res;
    const minCatchCells = Math.max(4, opts.minCatchM2 / cellArea);
    const minWaterCells = Math.max(6, (opts.minWaterM2 || 150) / cellArea);
    const FLAT_SLOPE = opts.flatSlope != null ? opts.flatSlope : 0.0005;   // rise/run: 0.05 %
    const SINK_DEPTH = opts.sinkDepthM != null ? opts.sinkDepthM : 1.0;     // a real sink: at least this deep (m)...
    const SINK_AREA = opts.sinkAreaM2 != null ? opts.sinkAreaM2 : 100;     // ...and this big (m2)
    const dx = [-1, 0, 1, -1, 1, -1, 0, 1], dy = [-1, -1, -1, 0, 0, 1, 1, 1];
    const valid = (i) => dem[i] >= ND;

    // ---- 5 first (it marks the open water the streams stop at): slope, then level patches ----
    // Horn's slope from the 3 x 3 window; a cell next to missing data or the edge isn't judged.
    const flat = new Uint8Array(N);
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      const a = dem[i - W - 1], b = dem[i - W], c = dem[i - W + 1], d = dem[i - 1], e = dem[i], f = dem[i + 1], g = dem[i + W - 1], h = dem[i + W], k = dem[i + W + 1];
      if (a < ND || b < ND || c < ND || d < ND || e < ND || f < ND || g < ND || h < ND || k < ND) continue;
      const gx = ((c + 2 * f + k) - (a + 2 * d + g)) / (8 * res);
      const gy = ((g + 2 * h + k) - (a + 2 * b + c)) / (8 * res);
      if (Math.sqrt(gx * gx + gy * gy) <= FLAT_SLOPE) flat[i] = 1;
    }
    // level patches: flat cells joined to neighbours at (almost) the same height
    const water = new Uint8Array(N);
    const label = new Int32Array(N);
    const stack = new Int32Array(N);
    const areas = [];
    let nLab = 0;
    for (let s = 0; s < N; s++) {
      if (!flat[s] || label[s]) continue;
      nLab++;
      let sp = 0; stack[sp++] = s; label[s] = nLab;
      const cells = [];
      let lo = dem[s], hi = dem[s];
      while (sp) {
        const cc = stack[--sp], cx = cc % W, cy = (cc / W) | 0;
        cells.push(cc);
        if (dem[cc] < lo) lo = dem[cc]; if (dem[cc] > hi) hi = dem[cc];
        for (let q = 0; q < 8; q++) {
          const nx = cx + dx[q], ny = cy + dy[q];
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const n = ny * W + nx;
          if (!flat[n] || label[n] || Math.abs(dem[n] - dem[cc]) > 0.02) continue;
          label[n] = nLab; stack[sp++] = n;
        }
      }
      // water is level: the whole patch within a few cm (a gently sloping field isn't)
      if (cells.length < minWaterCells || hi - lo > 0.06) continue;
      // the slope test can't judge the shoreline row itself: give it back (neighbours at water level)
      const level = lo;
      const grown = cells.slice();
      for (const cc of cells) {
        const cx = cc % W, cy = (cc / W) | 0;
        for (let q = 0; q < 8; q++) {
          const nx = cx + dx[q], ny = cy + dy[q];
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const n = ny * W + nx;
          if (label[n] === nLab || !valid(n) || flat[n] || dem[n] > level + 0.1) continue;
          label[n] = nLab; grown.push(n);
        }
      }
      for (const cc of grown) water[cc] = 1;
      if (areas.length < opts.maxAreas) areas.push({ id: nLab, cells: grown, level });
    }

    // ---- 1a: least-cost breaching (Lindsay 2016) ----
    // A pit (a cell with no lower neighbour) is joined to the nearest lower ground by the path
    // that needs the least cutting (the sum of how far each cell sits above the pit), lowered
    // to fall steadily from the pit. A road embankment over a culvert is a short cut; a real
    // sinkhole isn't (ground lower than its bottom is far away), so the cut length and depth
    // are capped and sinks stay sinks.
    const bdem = new Float32Array(dem);
    let breaches = 0;
    {
      const S = Math.max(2, Math.min(80, Math.ceil((opts.breachLenM != null ? opts.breachLenM : 60) / res)));
      const MAXD = opts.breachDepthM != null ? opts.breachDepthM : 6;
      const isEdge = (i) => {
        const x = i % W, y = (i / W) | 0;
        if (x === 0 || y === 0 || x === W - 1 || y === H - 1) return true;
        return !valid(i - 1) || !valid(i + 1) || !valid(i - W) || !valid(i + W) || !valid(i - W - 1) || !valid(i - W + 1) || !valid(i + W - 1) || !valid(i + W + 1);
      };
      const lowestNb = (i) => {
        const x = i % W, y = (i / W) | 0; let m = Infinity;
        for (let k = 0; k < 8; k++) { const n = (y + dy[k]) * W + x + dx[k]; if (bdem[n] < m) m = bdem[n]; }
        return m;
      };
      // 1-cell pits (LiDAR noise) whose lowest neighbour drains on: just raise them to it
      for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
        const i = y * W + x;
        if (!valid(i) || isEdge(i)) continue;
        let m = Infinity, mn = -1;
        for (let k = 0; k < 8; k++) { const n = i + dy[k] * W + dx[k]; if (bdem[n] < m) { m = bdem[n]; mn = n; } }
        if (m <= bdem[i] || isEdge(mn)) continue;
        if (lowestNb(mn) < m) bdem[i] = m;
      }
      // the depressions left: groups of level cells with nowhere lower to go
      const R = Math.ceil(1.5 * S), W2 = 2 * R + 1, M = W2 * W2;
      const seen = new Uint8Array(N), groups = [];
      for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
        const s0 = y * W + x;
        if (seen[s0] || !valid(s0) || water[s0] || isEdge(s0) || lowestNb(s0) < bdem[s0]) continue;
        const z = bdem[s0], cells = [s0];
        seen[s0] = 1;
        let ok = true;
        for (let q = 0; q < cells.length; q++) {
          const c = cells[q], cx = c % W, cy = (c / W) | 0;
          if (isEdge(c) || water[c]) { ok = false; }
          for (let k = 0; k < 8; k++) {
            const nx = cx + dx[k], ny = cy + dy[k];
            if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
            const n = ny * W + nx;
            if (bdem[n] < z && valid(n)) ok = false;
            if (seen[n] || bdem[n] !== z) continue;
            seen[n] = 1; cells.push(n);
          }
          if (cells.length > M) ok = false;
        }
        if (!ok) continue;
        // a wide level bottom (more than half the search reach across) is left to the fill
        const cx0 = s0 % W, cy0 = (s0 / W) | 0;
        if (cells.some((c) => Math.abs(c % W - cx0) > S / 2 || Math.abs(((c / W) | 0) - cy0) > S / 2)) continue;
        groups.push({ cells, z, c0: s0 });
      }
      // lowest first, so a higher depression can cut into one already drained
      groups.sort((a, b) => a.z - b.z);
      const gen = new Int32Array(M), cost = new Float32Array(M), prev = new Int32Array(M), steps = new Uint16Array(M), mine = new Int32Array(M);
      const hI = new Int32Array(M * 8), hK = new Float32Array(M * 8);
      let g = 0;
      for (const grp of groups) {
        if (grp.cells.some((c) => lowestNb(c) < bdem[c])) continue;   // an earlier cut drained it
        g++;
        const px = grp.c0 % W, py = (grp.c0 / W) | 0, zp = grp.z;
        const loc = (i) => ((((i / W) | 0) - py + R) * W2 + (i % W) - px + R);
        const inWin = (i) => Math.abs(i % W - px) <= R && Math.abs(((i / W) | 0) - py) <= R;
        let hs = 0;
        const push = (i, k) => { let q = hs++; while (q > 0) { const r = (q - 1) >> 1; if (hK[r] <= k) break; hI[q] = hI[r]; hK[q] = hK[r]; q = r; } hI[q] = i; hK[q] = k; };
        const pop = () => { const top = hI[0], li = hI[--hs], lk = hK[hs]; let q = 0; for (;;) { let c = 2 * q + 1; if (c >= hs) break; if (c + 1 < hs && hK[c + 1] < hK[c]) c++; if (hK[c] >= lk) break; hI[q] = hI[c]; hK[q] = hK[c]; q = c; } hI[q] = li; hK[q] = lk; return top; };
        for (const c of grp.cells) { const lc = loc(c); gen[lc] = g; mine[lc] = g; cost[lc] = 0; prev[lc] = -1; steps[lc] = 0; push(c, 0); }
        let found = -1;
        while (hs > 0) {
          const c = pop(), lc = loc(c);
          if (mine[lc] !== g && (bdem[c] < zp || isEdge(c))) { found = c; break; }
          if (steps[lc] >= S || hs > hI.length - 9) continue;
          const cx = c % W, cy = (c / W) | 0;
          for (let k = 0; k < 8; k++) {
            const nx = cx + dx[k], ny = cy + dy[k];
            if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
            const n = ny * W + nx;
            if (!valid(n) || !inWin(n)) continue;
            const above = bdem[n] - zp;
            if (above > MAXD) continue;
            const ln = loc(n);
            const nc = cost[lc] + Math.max(0, above) * (dx[k] && dy[k] ? 1.4142 : 1);
            if (gen[ln] === g && cost[ln] <= nc) continue;
            gen[ln] = g; cost[ln] = nc; prev[ln] = c; steps[ln] = steps[lc] + 1;
            push(n, nc);
          }
        }
        if (found < 0) continue;                      // too long or deep a cut: a real sink
        const path = [];
        for (let c = found; c !== -1; c = prev[loc(c)]) path.push(c);
        path.reverse();                               // the depression's floor ... lower ground
        const L = path.length - 1;
        const zEnd = bdem[found] < zp ? bdem[found] : zp - 0.001 * (L + 1);
        const step = Math.min(0.001, (zp - zEnd) / (L + 1));
        for (let i = 1; i <= L; i++) { const z = zp - step * i; if (bdem[path[i]] > z) bdem[path[i]] = z; }
        breaches++;
      }
    }

    // ---- 1b + 2: fill and flow direction (Priority-Flood, recording where each cell was reached from) ----
    const filled = new Float32Array(bdem);
    const closed = new Uint8Array(N);
    const parent = new Int32Array(N).fill(-2);    // -2: no data, -1: drains off the edge, -3: a real sink's bottom
    const order = new Int32Array(N); let nOrd = 0;
    let hsize = 0;
    // Ordered by filled level, then by the ground itself: inside a filled depression (where
    // the level is all the same) the flood follows its floor, so flow paths run down the
    // channel bottom instead of straight across the water's surface.
    const hidx = new Int32Array(N), hkey = new Float32Array(N), hgnd = new Float32Array(N);
    const before = (k1, g1, k2, g2) => k1 < k2 || (k1 === k2 && g1 < g2);
    function hpush(i, k) {
      const gk = bdem[i];
      let p = hsize++;
      while (p > 0) { const q = (p - 1) >> 1; if (!before(k, gk, hkey[q], hgnd[q])) break; hidx[p] = hidx[q]; hkey[p] = hkey[q]; hgnd[p] = hgnd[q]; p = q; }
      hidx[p] = i; hkey[p] = k; hgnd[p] = gk;
    }
    function hpop() {
      const top = hidx[0], li = hidx[--hsize], lk = hkey[hsize], lg = hgnd[hsize];
      let p = 0;
      for (;;) {
        let c = 2 * p + 1; if (c >= hsize) break;
        if (c + 1 < hsize && before(hkey[c + 1], hgnd[c + 1], hkey[c], hgnd[c])) c++;
        if (!before(hkey[c], hgnd[c], lk, lg)) break;
        hidx[p] = hidx[c]; hkey[p] = hkey[c]; hgnd[p] = hgnd[c]; p = c;
      }
      hidx[p] = li; hkey[p] = lk; hgnd[p] = lg;
      return top;
    }
    function flood(outlets) {
    filled.set(bdem); closed.fill(0); parent.fill(-2); nOrd = 0; hsize = 0;
    for (let i = 0; i < N; i++) if (!valid(i)) closed[i] = 1;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x; if (closed[i]) continue;
      let edge = x === 0 || y === 0 || x === W - 1 || y === H - 1;
      if (!edge) edge = !valid(i - 1) || !valid(i + 1) || !valid(i - W) || !valid(i + W);
      if (edge) { closed[i] = 1; parent[i] = -1; hpush(i, filled[i]); }
    }
    // real sinks: water drains away at their bottom, like at the edge
    if (outlets) for (const i of outlets) if (!closed[i]) { closed[i] = 1; parent[i] = -3; hpush(i, filled[i]); }
    while (hsize > 0) {
      const c = hpop();
      order[nOrd++] = c;
      const cx = c % W, cy = (c / W) | 0, cv = filled[c];
      for (let k = 0; k < 8; k++) {
        const nx = cx + dx[k], ny = cy + dy[k];
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const n = ny * W + nx; if (closed[n]) continue;
        closed[n] = 1; parent[n] = c;
        if (filled[n] < cv) filled[n] = cv;
        hpush(n, filled[n]);
      }
    }
    }
    flood();

    // ---- 3 + 4: depressions, then flow accumulation ----
    // A closed depression (the filled DEM sits above the ground) only ends a stream if it's a
    // real sink: deep and big enough (SINK_DEPTH, SINK_AREA), AND able to hold the runoff of
    // a big storm from everything draining into it (RUNOFF_M of water over its catchment).
    // A sinkhole in a field easily holds its own small catchment's runoff and swallows the
    // water. A pool, a cave-stream sink in a ravine or a pond behind a road along a creek
    // fills and overflows, so the creek carries on through it, as one line.
    // A real sink is then made an outlet: the flood is run again with its lowest point
    // draining away (water sinks there), so streams inside it run down to its bottom - a
    // creek down a closed karst gorge to where it goes underground - instead of vanishing.
    const RUNOFF_M = opts.runoffM != null ? opts.runoffM : 0.05;
    const depId = new Int32Array(N);      // 0: not in a depression
    let deps = [null];                    // [id] = { volume, deepest, cells, low }
    function findDepressions() {
      depId.fill(0); deps = [null];
      const q = stack;
      for (let s = 0; s < N; s++) {
        if (depId[s] || parent[s] === -2 || filled[s] - bdem[s] <= 0.02) continue;
        const id = deps.length;
        let qh = 0, qt = 0, deepest = 0, volume = 0, low = s;
        q[qt++] = s; depId[s] = id;
        while (qh < qt) {
          const c = q[qh++], cx = c % W, cy = (c / W) | 0;
          const dep = filled[c] - bdem[c]; volume += dep; if (dep > deepest) { deepest = dep; low = c; }
          for (let k = 0; k < 8; k++) {
            const nx = cx + dx[k], ny = cy + dy[k];
            if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
            const n = ny * W + nx;
            if (depId[n] || parent[n] === -2 || filled[n] - bdem[n] <= 0.02) continue;
            depId[n] = id; q[qt++] = n;
          }
        }
        deps.push({ volume: volume * cellArea, deepest, cells: qt, low });
      }
    }
    // every cell drains after the cells that drain into it (reverse flood order)
    const acc = new Float32Array(N);
    function accumulate() {
      acc.fill(0);
      for (let k = nOrd - 1; k >= 0; k--) {
        const c = order[k];
        acc[c] += 1;
        const p = parent[c];
        if (p >= 0) acc[p] += acc[c];
      }
    }
    const outlets = [];
    function settleSinks() {
    for (let round = 0; ; round++) {
      findDepressions();
      accumulate();
      if (round === 3) break;
      const inflowCells = new Float64Array(deps.length);
      for (let c = 0; c < N; c++) { const d = depId[c]; if (d && parent[c] >= 0 && depId[parent[c]] !== d) inflowCells[d] += acc[c]; }
      let added = 0;
      for (let d = 1; d < deps.length; d++) {
        const x = deps[d];
        if (x.deepest >= SINK_DEPTH && x.cells * cellArea >= SINK_AREA && x.volume >= inflowCells[d] * cellArea * RUNOFF_M) { outlets.push(x.low); added++; }
      }
      if (!added) break;
      flood(outlets);
    }
    }
    // ---- 1c: culverts into closed basins ----
    // The cuts above only run to ground lower than a pit's floor. Where a creek runs under a
    // road from one closed hollow into another (common in karst), there may be none: the
    // pool on one side can be scoured deeper than the bed on the other. So each hollow left
    // gets one more search from its floor for a short cut (same limits) to ground that
    // drains to a clearly lower level than the hollow fills to. If it finds one, the cut is
    // made down to that ground and the flood is run again: the hollow now overflows through
    // the culvert, not the long way round. Its floor stays a hollow, so a real sink is still
    // judged as one below.
    let culverts = 0;
    function culvertPass() {
      const S = Math.max(2, Math.min(80, Math.ceil((opts.breachLenM != null ? opts.breachLenM : 60) / res)));
      const MAXD = opts.breachDepthM != null ? opts.breachDepthM : 6;
      const LOWER = 0.3;
      const R = Math.ceil(1.5 * S), W2 = 2 * R + 1, M = W2 * W2;
      const gen = new Int32Array(M), cost = new Float32Array(M), prev = new Int32Array(M), steps = new Uint16Array(M), zref = new Float32Array(M);
      const MAX_VISITS = 2 * M;   // a big hollow's floor is wide: let the search cover its window
      const hI = new Int32Array(M * 8), hK = new Float32Array(M * 8);
      const hid = new Int32Array(N), q = stack, members = [];
      const cuts = [];
      let g = 0;
      for (let s0 = 0; s0 < N; s0++) {
        if (hid[s0] || parent[s0] === -2 || filled[s0] - bdem[s0] <= 0.02) continue;
        // one hollow: its cells, floor and level
        const id = ++g;
        let qh = 0, qt = 0, low = s0;
        q[qt++] = s0; hid[s0] = id; members.length = 0;
        while (qh < qt) {
          const c = q[qh++], cx = c % W, cy = (c / W) | 0;
          members.push(c);
          if (bdem[c] < bdem[low]) low = c;
          for (let k = 0; k < 8; k++) {
            const nx = cx + dx[k], ny = cy + dy[k];
            if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
            const n = ny * W + nx;
            if (hid[n] || parent[n] === -2 || filled[n] - bdem[n] <= 0.02) continue;
            hid[n] = id; q[qt++] = n;
          }
        }
        const level = filled[low], floor = bdem[low];
        if (level - floor < 0.5 || members.length * cellArea < 50) continue;
        // search from its floor (everything within 0.5 m of the lowest point, near it)
        const px = low % W, py = (low / W) | 0;
        const inWin = (i) => Math.abs(i % W - px) <= R && Math.abs(((i / W) | 0) - py) <= R;
        const loc = (i) => ((((i / W) | 0) - py + R) * W2 + (i % W) - px + R);
        let hs = 0;
        const push = (i, k) => { let r = hs++; while (r > 0) { const t = (r - 1) >> 1; if (hK[t] <= k) break; hI[r] = hI[t]; hK[r] = hK[t]; r = t; } hI[r] = i; hK[r] = k; };
        const pop = () => { const top = hI[0], li = hI[--hs], lk = hK[hs]; let r = 0; for (;;) { let c = 2 * r + 1; if (c >= hs) break; if (c + 1 < hs && hK[c + 1] < hK[c]) c++; if (hK[c] >= lk) break; hI[r] = hI[c]; hK[r] = hK[c]; r = c; } hI[r] = li; hK[r] = lk; return top; };
        for (const c of members) {
          if (bdem[c] > floor + 0.5 || !inWin(c)) continue;
          const lc = loc(c); gen[lc] = id; cost[lc] = 0; prev[lc] = -1; steps[lc] = 0; zref[lc] = bdem[c]; push(c, 0);
        }
        let found = -1, visits = 0;
        while (hs > 0 && visits++ < MAX_VISITS) {
          const c = pop(), lc = loc(c);
          if (hid[c] !== id && filled[c] < level - LOWER) { found = c; break; }
          if (steps[lc] >= S || hs > hI.length - 9) continue;
          const cx = c % W, cy = (c / W) | 0;
          for (let k = 0; k < 8; k++) {
            const nx = cx + dx[k], ny = cy + dy[k];
            if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
            const n = ny * W + nx;
            if (!valid(n) || !inWin(n)) continue;
            const above = bdem[n] - zref[lc];
            if (above > MAXD) continue;
            const ln = loc(n);
            const nc = cost[lc] + Math.max(0, above) * (dx[k] && dy[k] ? 1.4142 : 1);
            if (gen[ln] === id && cost[ln] <= nc) continue;
            gen[ln] = id; cost[ln] = nc; prev[ln] = c; steps[ln] = steps[lc] + 1; zref[ln] = zref[lc];
            push(n, nc);
          }
        }
        if (found < 0) continue;
        const path = [];
        for (let c = found; c !== -1; c = prev[loc(c)]) path.push(c);
        path.reverse();                               // floor ... lower-draining ground
        cuts.push({ path, z0: bdem[path[0]], zt: bdem[found] });
      }
      // make the cuts (after all the searches, so each saw the same ground)
      for (const { path, z0, zt } of cuts) {
        const L = path.length - 1;
        if (zt >= z0) { for (let i = 1; i < L; i++) if (bdem[path[i]] > zt) bdem[path[i]] = zt; }
        else {
          const step = (z0 - zt) / (L + 1);
          for (let i = 1; i < L; i++) { const z = z0 - step * i; if (bdem[path[i]] > z) bdem[path[i]] = z; }
        }
        culverts++;
      }
      return cuts.length;
    }

    // sinks first (so a creek's way into one is open), then culverts, then sinks again
    settleSinks();
    if (culvertPass()) { flood(outlets); settleSinks(); }


    // A stream starts only where there's a channel: where the ground is cut into one (at
    // least INCISED_M below the land about 12 m or 30 m around it, for at least 15 m along the
    // flow) and a fifth of the chosen catchment drains to it - in karst much of the rain soaks
    // in, so creeks carve real channels from small catchments. Flow across flat ground with no
    // channel isn't a creek, however much land drains that way, unless it's a lot (BIG times
    // the catchment: a wide, shallow valley). Once started, a stream carries on downstream
    // until it reaches open water or a sink, so it is never broken into pieces.
    const INCISED_M = opts.incisedM != null ? opts.incisedM : 1.0;
    const INCISED_SHARE = opts.incisedShare != null ? opts.incisedShare : 0.2;
    const BIG = opts.bigCatchFactor != null ? opts.bigCatchFactor : 20;
    const MIN_RUN = Math.max(3, Math.round(15 / res));
    const rings = [12, 30].map((m) => {
      const r = Math.max(2, Math.round(m / res)), pts = [];
      for (let a = 0; a < 16; a++) pts.push([Math.round(r * Math.cos(a * Math.PI / 8)), Math.round(r * Math.sin(a * Math.PI / 8))]);
      return pts;
    });
    function incised(i) {               // on the ground as surveyed (not the cuts made above)
      const x = i % W, y = (i / W) | 0, z = dem[i];
      for (const ring of rings) {
        let sum = 0, n = 0;
        for (const [ox, oy] of ring) {
          const nx = x + ox, ny = y + oy;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const v = dem[ny * W + nx]; if (v < ND) continue;
          sum += v; n++;
        }
        if (n >= 8 && sum / n - z >= INCISED_M) return true;
      }
      return false;
    }
    const chan = new Uint8Array(N), fed = new Uint8Array(N);
    const run = new Uint16Array(N), runIn = new Uint16Array(N);   // channel length (cells) flowing in
    for (let k = nOrd - 1; k >= 0; k--) {
      const c = order[k], p = parent[c];
      if (parent[c] === -2) continue;
      if (acc[c] >= minCatchCells * INCISED_SHARE && incised(c)) run[c] = Math.min(65535, runIn[c] + 1);
      if (p >= 0 && run[c] > runIn[p]) runIn[p] = run[c];
      if (water[c]) continue;
      if (fed[c] || acc[c] >= minCatchCells * BIG || run[c] >= MIN_RUN) {
        chan[c] = 1;
        if (p >= 0) fed[p] = 1;
      }
    }
    // how many stream cells flow into each, the Strahler order (upstream first), and each
    // cell's main upstream branch (the one draining the most land)
    const inflow = new Uint8Array(N);
    const strahler = new Uint8Array(N), maxIn = new Uint8Array(N), nMax = new Uint8Array(N);
    const mainUp = new Int32Array(N);
    let lines = [];
    function buildLines() {
    inflow.fill(0); strahler.fill(0); maxIn.fill(0); nMax.fill(0); mainUp.fill(-1);
    for (let k = nOrd - 1; k >= 0; k--) {
      const c = order[k];
      if (!chan[c]) continue;
      const s = maxIn[c] === 0 ? 1 : (nMax[c] >= 2 ? Math.min(255, maxIn[c] + 1) : maxIn[c]);
      strahler[c] = s;
      const p = parent[c];
      if (p >= 0 && chan[p]) {
        if (inflow[p] < 255) inflow[p]++;
        if (s > maxIn[p]) { maxIn[p] = s; nMax[p] = 1; } else if (s === maxIn[p] && nMax[p] < 255) nMax[p]++;
        if (mainUp[p] < 0 || acc[c] > acc[mainUp[p]]) mainUp[p] = c;
      }
    }
    // One line per stream, from its source down to where it joins a bigger stream (it is not
    // that stream's main branch), or ends in a lake, a sink, or at the scan's edge. Each
    // stream cell belongs to exactly one line, so a creek is one feature, not many pieces.
    lines = [];
    for (let k = 0; k < nOrd && lines.length < opts.maxLines; k++) {
      const s = order[k];
      if (!chan[s] || inflow[s] !== 0) continue;
      const pts = [s];
      let c = s, last = s, ends = 'edge';
      for (;;) {
        const p = parent[c];
        if (p < 0) { if (p === -3) ends = 'sink'; break; }
        if (!chan[p]) { pts.push(p); ends = water[p] ? 'water' : 'edge'; break; }
        pts.push(p);
        if (mainUp[p] !== c) { ends = 'joins'; break; }   // a tributary: it ends where it joins
        last = p; c = p;
      }
      if (pts.length < 2) continue;
      lines.push({ cells: pts, order: strahler[last], catchCells: acc[last], head: true, ends });
    }
    }
    buildLines();
    // A stream only a few metres long (a sinkhole's or a bank's wall draining into the creek,
    // or a lone dip) isn't a stream: drop it, and work the orders out again without it.
    const MIN_SIDE = Math.max(3, Math.round(30 / res));
    let stubs = 0;
    for (const l of lines) {
      if (l.order !== 1 || l.cells.length > MIN_SIDE) continue;
      // (a side stream's last point is on the stream it joins: that stays)
      for (let q = 0; q < l.cells.length - (l.ends === 'joins' ? 1 : 0); q++) chan[l.cells[q]] = 0;
      stubs++;
    }
    if (stubs) buildLines();

    // ---- outlines and shapes ----
    function traceOf(cells) {
      let x0 = W, y0 = H, x1 = -1, y1 = -1;
      for (const c of cells) { const x = c % W, y = (c / W) | 0; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      const w = x1 - x0 + 3, h = y1 - y0 + 3, m = new Uint8Array(w * h);
      for (const c of cells) m[(((c / W) | 0) - y0 + 1) * w + (c % W) - x0 + 1] = 1;
      let sx = -1, sy = -1;
      for (let i = 0; i < w * h && sx < 0; i++) if (m[i]) { sx = i % w; sy = (i / w) | 0; }
      const nb = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
      const pts = [[sx, sy]]; let px = sx, py = sy, bi = 4, guard = 0;
      while (guard++ < 4 * w * h + 8) {
        let f = -1;
        for (let k = 1; k <= 8; k++) { const di = (bi + k) % 8, nx = px + nb[di][0], ny = py + nb[di][1]; if (nx >= 0 && ny >= 0 && nx < w && ny < h && m[ny * w + nx]) { f = di; break; } }
        if (f < 0) break;
        px += nb[f][0]; py += nb[f][1]; bi = (f + 4) % 8;
        if (px === sx && py === sy) break;
        pts.push([px, py]);
      }
      return pts.map(([x, y]) => [x + x0 - 1, y + y0 - 1]);
    }
    function simplify(pts, tol, closedRing) {
      if (pts.length < 4) return pts.slice();
      const keep = new Uint8Array(pts.length); keep[0] = 1; keep[pts.length - 1] = 1;
      if (closedRing) {   // also keep the point farthest from the first, so the ring can't collapse
        let far = 0, fd = -1;
        for (let i = 1; i < pts.length; i++) { const d = Math.hypot(pts[i][0] - pts[0][0], pts[i][1] - pts[0][1]); if (d > fd) { fd = d; far = i; } }
        keep[far] = 1;
      }
      const st = [];
      let prev = 0;
      for (let i = 1; i < pts.length; i++) if (keep[i]) { st.push([prev, i]); prev = i; }
      while (st.length) {
        const [a, b] = st.pop(); if (b - a < 2) continue;
        const [ax, ay] = pts[a], [bx, by] = pts[b], len = Math.hypot(bx - ax, by - ay);
        let dm = 0, ix = -1;
        for (let i = a + 1; i < b; i++) {
          const d = len ? Math.abs((pts[i][0] - ax) * (by - ay) - (pts[i][1] - ay) * (bx - ax)) / len : Math.hypot(pts[i][0] - ax, pts[i][1] - ay);
          if (d > dm) { dm = d; ix = i; }
        }
        if (dm > tol) { keep[ix] = 1; st.push([a, ix], [ix, b]); }
      }
      return pts.filter((_, i) => keep[i]);
    }
    // D8 paths step in 45-degree zigzags: a short moving average takes the stairs out, ends kept
    function smooth(pts) {
      if (pts.length < 4) return pts;
      let cur = pts;
      for (let pass = 0; pass < 2; pass++) {
        const out = [cur[0]];
        for (let i = 1; i < cur.length - 1; i++) out.push([(cur[i - 1][0] + 2 * cur[i][0] + cur[i + 1][0]) / 4, (cur[i - 1][1] + 2 * cur[i][1] + cur[i + 1][1]) / 4]);
        out.push(cur[cur.length - 1]);
        cur = out;
      }
      return cur;
    }

    const outLines = [];
    for (const ln of lines) {
      const raw = ln.cells.map((c) => [c % W, (c / W) | 0]);
      let len = 0;
      for (let i = 1; i < raw.length; i++) len += Math.hypot(raw[i][0] - raw[i - 1][0], raw[i][1] - raw[i - 1][1]);
      const lengthM = len * res;
      if (ln.head && lengthM < 3 * res) continue;   // a stub where the threshold is only just reached
      outLines.push({ pts: simplify(smooth(raw), 0.45), order: ln.order, catchM2: ln.catchCells * cellArea, lengthM, ends: ln.ends });
    }

    const outAreas = [];
    for (const a of areas) {
      const ring = traceOf(a.cells);
      if (ring.length < 3) continue;
      let perim = 0, ringArea = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
      for (let i = 0; i < ring.length; i++) { const [x1, y1] = ring[i], [x2, y2] = ring[(i + 1) % ring.length]; perim += Math.hypot(x2 - x1, y2 - y1); ringArea += x1 * y2 - x2 * y1; }
      for (const c of a.cells) { const x = c % W, y = (c / W) | 0; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; }
      const n = a.cells.length, mx = sx / n, my = sy / n;
      const vxx = sxx / n - mx * mx, vyy = syy / n - my * my, vxy = sxy / n - mx * my;
      const tr = vxx + vyy, det = vxx * vyy - vxy * vxy, disc = Math.sqrt(Math.max(0, tr * tr / 4 - det));
      const elong = Math.sqrt((tr / 2 + disc) / Math.max(1e-6, tr / 2 - disc));
      ringArea = Math.abs(ringArea) / 2;
      const circularity = perim ? Math.min(1, 4 * Math.PI * ringArea / (perim * perim)) : 1;
      outAreas.push({
        ring: simplify(ring, 0.6, true), areaM2: n * cellArea, perimM: perim * res, levelM: a.level,
        elong, circularity, cx: mx, cy: my,
      });
    }
    return { lines: outLines, areas: outAreas, streamCells: chan.reduce((s, v) => s + v, 0), breaches: breaches + culverts };
  }

  let workerUrl = null;
  function runAnalysis(dem, W, H, res, opts) {
    return new Promise((resolve, reject) => {
      let worker = null;
      try {
        if (!workerUrl) {
          const src = `${analyzeWater.toString()}\nself.onmessage = (e) => { const d = e.data; try { self.postMessage(analyzeWater(d.dem, d.W, d.H, d.res, d.opts)); } catch (err) { self.postMessage({ error: String(err && err.message || err) }); } };`;
          workerUrl = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
        }
        worker = new Worker(workerUrl);
      } catch (_) { worker = null; }
      if (!worker) {
        setTimeout(() => { try { resolve(analyzeWater(dem, W, H, res, opts)); } catch (err) { reject(err); } }, 30);
        return;
      }
      worker.onmessage = (e) => { worker.terminate(); if (e.data && e.data.error) reject(new Error(e.data.error)); else resolve(e.data); };
      worker.onerror = (e) => { worker.terminate(); reject(new Error(e.message || 'scan failed')); };
      worker.postMessage({ dem, W, H, res, opts }, [dem.buffer]);
    });
  }

  // What to call each result
  function lineKind(catchM2) {
    return catchM2 < 2.5e6 ? 'creek' : catchM2 < 1e8 ? 'stream' : 'river';
  }
  function areaKind(a) {
    if (a.elong > 6 || a.circularity < 0.12) return 'river/canal';
    return a.areaM2 < 4047 ? 'pond' : 'lake';   // under an acre: a pond
  }

  // ---------- Shapefile writing (ESRI Shapefile Technical Description, 1998) ----------
  const PRJ_WGS84 = 'GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]';

  // shapeType 3 (PolyLine) or 5 (Polygon); each geometry: an array of parts, each [[lng, lat], ...]
  function writeShp(shapeType, geoms) {
    const recLens = geoms.map((parts) => 44 + 4 * parts.length + 16 * parts.reduce((s, p) => s + p.length, 0));
    const shpLen = 100 + recLens.reduce((s, l) => s + 8 + l, 0);
    const shp = new DataView(new ArrayBuffer(shpLen));
    const shx = new DataView(new ArrayBuffer(100 + 8 * geoms.length));
    let xmin = Infinity, ymin = Infinity, xmax = -Infinity, ymax = -Infinity;
    for (const parts of geoms) for (const p of parts) for (const [x, y] of p) { if (x < xmin) xmin = x; if (x > xmax) xmax = x; if (y < ymin) ymin = y; if (y > ymax) ymax = y; }
    if (!geoms.length) { xmin = ymin = xmax = ymax = 0; }
    const header = (dv, bytes) => {
      dv.setInt32(0, 9994, false); dv.setInt32(24, bytes / 2, false);
      dv.setInt32(28, 1000, true); dv.setInt32(32, shapeType, true);
      dv.setFloat64(36, xmin, true); dv.setFloat64(44, ymin, true); dv.setFloat64(52, xmax, true); dv.setFloat64(60, ymax, true);
    };
    header(shp, shpLen); header(shx, 100 + 8 * geoms.length);
    let o = 100;
    geoms.forEach((parts, r) => {
      shx.setInt32(100 + 8 * r, o / 2, false); shx.setInt32(104 + 8 * r, recLens[r] / 2, false);
      shp.setInt32(o, r + 1, false); shp.setInt32(o + 4, recLens[r] / 2, false);
      let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity, np = 0;
      for (const p of parts) for (const [x, y] of p) { np++; if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y; if (y > by1) by1 = y; }
      let c = o + 8;
      shp.setInt32(c, shapeType, true);
      shp.setFloat64(c + 4, bx0, true); shp.setFloat64(c + 12, by0, true); shp.setFloat64(c + 20, bx1, true); shp.setFloat64(c + 28, by1, true);
      shp.setInt32(c + 36, parts.length, true); shp.setInt32(c + 40, np, true);
      c += 44;
      let start = 0;
      for (const p of parts) { shp.setInt32(c, start, true); c += 4; start += p.length; }
      for (const p of parts) for (const [x, y] of p) { shp.setFloat64(c, x, true); shp.setFloat64(c + 8, y, true); c += 16; }
      o += 8 + recLens[r];
    });
    return { shp: new Uint8Array(shp.buffer), shx: new Uint8Array(shx.buffer) };
  }

  // shapeType 1 (Point); each geometry [lng, lat]
  function writePointShp(pts) {
    const shpLen = 100 + pts.length * 28;
    const shp = new DataView(new ArrayBuffer(shpLen)), shx = new DataView(new ArrayBuffer(100 + 8 * pts.length));
    let xmin = Infinity, ymin = Infinity, xmax = -Infinity, ymax = -Infinity;
    for (const [x, y] of pts) { if (x < xmin) xmin = x; if (x > xmax) xmax = x; if (y < ymin) ymin = y; if (y > ymax) ymax = y; }
    if (!pts.length) { xmin = ymin = xmax = ymax = 0; }
    for (const [dv, bytes] of [[shp, shpLen], [shx, 100 + 8 * pts.length]]) {
      dv.setInt32(0, 9994, false); dv.setInt32(24, bytes / 2, false); dv.setInt32(28, 1000, true); dv.setInt32(32, 1, true);
      dv.setFloat64(36, xmin, true); dv.setFloat64(44, ymin, true); dv.setFloat64(52, xmax, true); dv.setFloat64(60, ymax, true);
    }
    pts.forEach(([x, y], r) => {
      const o = 100 + r * 28;
      shx.setInt32(100 + 8 * r, o / 2, false); shx.setInt32(104 + 8 * r, 10, false);
      shp.setInt32(o, r + 1, false); shp.setInt32(o + 4, 10, false);
      shp.setInt32(o + 8, 1, true); shp.setFloat64(o + 12, x, true); shp.setFloat64(o + 20, y, true);
    });
    return { shp: new Uint8Array(shp.buffer), shx: new Uint8Array(shx.buffer) };
  }

  // dBase III table. fields: [{ name, type: 'C'|'N', len, dec }]; rows: arrays of values
  function writeDbf(fields, rows) {
    const recLen = 1 + fields.reduce((s, f) => s + f.len, 0);
    const headLen = 32 + 32 * fields.length + 1;
    const buf = new Uint8Array(headLen + recLen * rows.length + 1);
    const dv = new DataView(buf.buffer);
    const now = new Date();
    buf[0] = 0x03; buf[1] = now.getFullYear() - 1900; buf[2] = now.getMonth() + 1; buf[3] = now.getDate();
    dv.setUint32(4, rows.length, true); dv.setUint16(8, headLen, true); dv.setUint16(10, recLen, true);
    const ascii = (s) => String(s).replace(/[^\x20-\x7e]/g, '?');
    fields.forEach((f, i) => {
      const o = 32 + 32 * i, nm = ascii(f.name).slice(0, 10);
      for (let k = 0; k < nm.length; k++) buf[o + k] = nm.charCodeAt(k);
      buf[o + 11] = f.type.charCodeAt(0); buf[o + 16] = f.len; buf[o + 17] = f.dec || 0;
    });
    buf[headLen - 1] = 0x0d;
    rows.forEach((row, r) => {
      let o = headLen + r * recLen;
      buf[o++] = 0x20;
      fields.forEach((f, i) => {
        let s;
        if (f.type === 'N') {
          const v = Number(row[i]);
          s = Number.isFinite(v) ? v.toFixed(f.dec || 0) : '';
          if (s.length > f.len) s = s.slice(0, f.len);
          s = s.padStart(f.len, ' ');
        } else {
          s = ascii(row[i] == null ? '' : row[i]).slice(0, f.len).padEnd(f.len, ' ');
        }
        for (let k = 0; k < f.len; k++) buf[o + k] = s.charCodeAt(k);
        o += f.len;
      });
    });
    buf[buf.length - 1] = 0x1a;
    return buf;
  }

  // A .zip file (stored, not compressed - shapefiles are small at this scale)
  const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function crc32(bytes) { let c = 0xffffffff; for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
  function zip(files) {   // [{ name, data: Uint8Array }]
    const enc = new TextEncoder(), now = new Date();
    const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    const parts = [], central = [];
    let offset = 0;
    for (const f of files) {
      const name = enc.encode(f.name), crc = crc32(f.data), size = f.data.length;
      const lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(8, 0, true);
      lh.setUint16(10, dosTime, true); lh.setUint16(12, dosDate, true);
      lh.setUint32(14, crc, true); lh.setUint32(18, size, true); lh.setUint32(22, size, true); lh.setUint16(26, name.length, true);
      parts.push(new Uint8Array(lh.buffer), name, f.data);
      const ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true);
      ch.setUint16(12, dosTime, true); ch.setUint16(14, dosDate, true);
      ch.setUint32(16, crc, true); ch.setUint32(20, size, true); ch.setUint32(24, size, true); ch.setUint16(28, name.length, true);
      ch.setUint32(42, offset, true);
      central.push(new Uint8Array(ch.buffer), name);
      offset += 30 + name.length + size;
    }
    const cdSize = central.reduce((s, p) => s + p.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
    end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
    const all = parts.concat(central, [new Uint8Array(end.buffer)]);
    const out = new Uint8Array(all.reduce((s, p) => s + p.length, 0));
    let o = 0; for (const p of all) { out.set(p, o); o += p.length; }
    return out;
  }

  // Polygon rings for a shapefile: closed, and the outer ring clockwise
  function shapefileRing(ring) {
    const r = ring.slice();
    if (r.length && (r[0][0] !== r[r.length - 1][0] || r[0][1] !== r[r.length - 1][1])) r.push(r[0].slice());
    let a = 0; for (let i = 0; i < r.length - 1; i++) a += r[i][0] * r[i + 1][1] - r[i + 1][0] * r[i][1];
    return a > 0 ? r.reverse() : r;   // positive = anticlockwise (x east, y north)
  }

  const LINE_FIELDS = [
    { name: 'ID', type: 'N', len: 8 }, { name: 'KIND', type: 'C', len: 12 }, { name: 'ORDER', type: 'N', len: 3 },
    { name: 'CATCH_KM2', type: 'N', len: 12, dec: 3 }, { name: 'CATCH_AC', type: 'N', len: 12, dec: 1 },
    { name: 'LENGTH_M', type: 'N', len: 10, dec: 1 }, { name: 'LENGTH_FT', type: 'N', len: 10, dec: 0 },
    { name: 'ENDS', type: 'C', len: 16 },
    { name: 'SOURCE', type: 'C', len: 40 },
  ];
  const AREA_FIELDS = [
    { name: 'ID', type: 'N', len: 8 }, { name: 'KIND', type: 'C', len: 12 },
    { name: 'AREA_M2', type: 'N', len: 14, dec: 1 }, { name: 'AREA_AC', type: 'N', len: 12, dec: 3 },
    { name: 'PERIM_M', type: 'N', len: 12, dec: 1 }, { name: 'WATER_EL_M', type: 'N', len: 9, dec: 2 },
    { name: 'WATER_EL_F', type: 'N', len: 9, dec: 1 }, { name: 'SOURCE', type: 'C', len: 40 },
  ];
  const ENDS_TEXT = { joins: 'joins stream', water: 'enters water', sink: 'sinks', edge: 'leaves scan' };
  const SOURCE = 'USGS 3DEP LiDAR DEM - FCKS Water Scan';
  function lineRow(l) {
    return [l.id, l.kind, l.order, l.catchM2 / 1e6, l.catchM2 / 4046.86, l.lengthM, l.lengthM * FT, ENDS_TEXT[l.ends] || '', SOURCE];
  }
  function areaRow(a) {
    return [a.id, a.kind, a.areaM2, a.areaM2 / 4046.86, a.perimM, a.levelM, a.levelM * FT, SOURCE];
  }

  // Both layers as one .zip: water_streams.* (PolyLine) and water_bodies.* (Polygon)
  function shapefileZip(lines, areas, readme) {
    const files = [];
    const add = (base, shapeType, geoms, fields, rows) => {
      const { shp, shx } = writeShp(shapeType, geoms);
      files.push({ name: base + '.shp', data: shp }, { name: base + '.shx', data: shx },
        { name: base + '.dbf', data: writeDbf(fields, rows) }, { name: base + '.prj', data: new TextEncoder().encode(PRJ_WGS84) });
    };
    add('water_streams', 3, lines.map((l) => [l.latlngs.map(([la, ln]) => [ln, la])]), LINE_FIELDS, lines.map(lineRow));
    add('water_bodies', 5, areas.map((a) => [shapefileRing(a.latlngs.map(([la, ln]) => [ln, la]))]), AREA_FIELDS, areas.map(areaRow));
    if (readme) files.push({ name: 'README.txt', data: new TextEncoder().encode(readme) });
    return zip(files);
  }

  // ---------- helpers ----------
  function el(tag, css, text) {
    const e = document.createElement(tag);
    if (css) e.style.cssText = css;
    if (text != null) e.textContent = text;
    return e;
  }
  function download(name, data, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([data], { type }));
    a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }
  const fmtLen = (m) => (m * FT >= 5280 ? `${(m * FT / 5280).toFixed(2)} mi` : `${Math.round(m * FT)} ft`);
  const fmtArea = (m2) => (m2 >= 4046.86 ? `${(m2 / 4046.86).toFixed(m2 >= 40468.6 ? 0 : 1)} acres` : `${Math.round(m2 * 10.7639).toLocaleString()} sq ft`);
  const lineColor = '#1d4ed8';
  const lineWeight = (order) => Math.min(7, 1.2 + 0.9 * (order - 1));

  // ---------- the map control ----------
  // options (all optional): getMarkers() - pins for the 3D view (caves, Sink Scan results); getBasemaps()
  function attachControl(map, options) {
    if (typeof L === 'undefined' || !map || !window.Terrain3D || !Terrain3D.elevation) return null;
    const getMarkers = (options && options.getMarkers) || (() => []);
    const getBasemaps = (options && options.getBasemaps) || (() => []);
    const E = Terrain3D.elevation;
    let size = DEFAULT_SIZE;
    try { const s = localStorage.getItem('waterscan-size'); if (STREAM_SIZES.some((z) => z.key === s)) size = s; } catch (_) { /* ignore */ }
    // where the water comes from: traced from LiDAR, downloaded from the National Map (USGS NHD),
    // or a National Map download kept in this browser
    const NHD = window.NhdSinks || null;
    let source = NHD ? 'auto' : 'lidar', savedKey = '';
    try { const s = localStorage.getItem('waterscan-source'); if (s === 'auto' || s === 'lidar' || s === 'nhd' || s === 'osm' || s === 'saved') source = NHD ? s : 'lidar'; } catch (_) { /* ignore */ }
    const pointsLayer = L.layerGroup();
    let menu = null, panel = null, cancelDraw = null, abort = null, boxLayer = null, results = null;
    // shared with Sink Scan and the reported sinkholes layer (see sinkhole-scan.js)
    const renderer = (window.FCSMapCanvas || (window.FCSMapCanvas = L.canvas({ padding: 0.5 })));
    const linesLayer = L.layerGroup(), areasLayer = L.layerGroup();

    if (!document.getElementById('waterscan-style')) {
      const st = document.createElement('style');
      st.id = 'waterscan-style';
      st.textContent = `
        .waterscan-control .ws-opt { display:block; width:100%; margin:0 0 6px; padding:8px 10px; border:1px solid #94a3b8; border-radius:4px;
          background:#f1f5f9; color:#0f172a; font:600 13px system-ui,sans-serif; text-align:left; cursor:pointer; }
        .waterscan-control .ws-opt:hover, .waterscan-control .ws-opt:focus-visible { background:#0e4f7a; border-color:#0e4f7a; color:#fff; }
        .waterscan-control select { width:100%; margin:2px 0 8px; padding:4px; font:12px system-ui,sans-serif; }
        .waterscan-panel { position:absolute; right:10px; bottom:28px; z-index:1000; width:310px; max-width:calc(100% - 20px); max-height:55%;
          display:flex; flex-direction:column; background:#fff; color:#0f172a; border-radius:8px; box-shadow:0 2px 12px rgba(0,0,0,.35); font:13px system-ui,sans-serif; }
        .waterscan-panel .ws-head { display:flex; align-items:center; gap:6px; padding:8px 10px; border-bottom:1px solid #e2e8f0; font-weight:700; }
        .waterscan-panel .ws-body { overflow:auto; padding:6px 10px; }
        .waterscan-panel.ws-minimized .ws-body { display:none; }
        .waterscan-panel.ws-minimized .ws-head { border-bottom:0; }
        .waterscan-panel button.ws-btn { padding:3px 8px; font:600 12px system-ui,sans-serif; border:1px solid #0e4f7a; border-radius:4px; background:#fff; color:#0e4f7a; cursor:pointer; }
        .waterscan-panel button.ws-btn:hover { background:#0e4f7a; color:#fff; }
        .waterscan-panel .ws-row { padding:5px 0; border-bottom:1px solid #f1f5f9; cursor:pointer; }
        .waterscan-panel .ws-row:hover { background:#f8fafc; }
        .waterscan-panel .ws-sub { font-size:11px; color:#64748b; }
        .waterscan-panel label { display:flex; align-items:center; gap:6px; margin:3px 0; font-size:12px; }
        .waterscan-panel .ws-progress { height:6px; background:#e2e8f0; border-radius:3px; overflow:hidden; margin:4px 0 6px; }
        .waterscan-panel .ws-progress > div { height:100%; background:#0284c7; width:0; transition:width .3s; }`;
      document.head.appendChild(st);
    }

    const Control = L.Control.extend({
      options: { position: 'topleft' },
      onAdd: function () {
        const wrap = L.DomUtil.create('div', 'leaflet-bar leaflet-control waterscan-control');
        wrap.style.cssText = 'position:relative;background:#fff;';
        const btn = L.DomUtil.create('a', '', wrap);
        btn.href = '#'; btn.title = 'Find streams, rivers, lakes and ponds'; btn.textContent = 'Water Scan';
        btn.setAttribute('role', 'button');
        btn.style.cssText = 'font-weight:700;font-size:11px;width:auto;min-width:34px;padding:0 8px;white-space:nowrap;height:34px;line-height:34px;text-align:center;color:#0e4f7a;';
        menu = L.DomUtil.create('div', '', wrap);
        menu.style.cssText = 'display:none;position:absolute;left:calc(100% + 6px);top:0;background:#fff;border-radius:6px;box-shadow:0 2px 10px rgba(0,0,0,0.3);padding:8px;width:250px;font:13px system-ui,sans-serif;color:#0f172a;';
        menu.appendChild(el('div', 'font-weight:700;margin-bottom:6px;', 'Find streams, rivers, lakes and ponds'));
        const srcWrap = el('div');
        srcWrap.appendChild(el('div', 'font-size:12px;', 'Water data:'));
        const srcSel = el('select');
        [['auto', 'Automatic: best water data for the area'], ['lidar', 'Trace it from LiDAR elevation'], ['nhd', 'Download the National Map (USGS)'], ['osm', 'Download OpenStreetMap water'], ['saved', 'Water data already downloaded']].forEach(([k, t]) => {
          const o = el('option', null, t); o.value = k; if (k === source) o.selected = true; srcSel.appendChild(o);
        });
        srcWrap.appendChild(srcSel);
        const savedSel = el('select');
        if (NHD) menu.appendChild(srcWrap);
        menu.appendChild(savedSel);
        const sizeWrap = el('div');
        sizeWrap.appendChild(el('div', 'font-size:12px;', 'Smallest stream to find:'));
        const sel = el('select');
        STREAM_SIZES.forEach((z) => { const o = el('option', null, z.label); o.value = z.key; if (z.key === size) o.selected = true; sel.appendChild(o); });
        sel.addEventListener('change', () => { size = sel.value; try { localStorage.setItem('waterscan-size', size); } catch (_) { /* ignore */ } });
        sizeWrap.appendChild(sel);
        menu.appendChild(sizeWrap);
        const bView = el('button', null, 'Scan the entire map view'); bView.type = 'button'; bView.className = 'ws-opt';
        const bBox = el('button', null, 'Select an area to scan'); bBox.type = 'button'; bBox.className = 'ws-opt';
        menu.appendChild(bView); menu.appendChild(bBox);
        const nhdNote = el('div', 'font-size:11px;color:#64748b;line-height:1.35;margin-top:4px;',
          'Downloads mapped water - the USGS National Hydrography Dataset (The National Map), or OpenStreetMap, which often has small streams, ditches and mapped sinkholes the National Map leaves out - plus USFWS wetlands; finds every place a mapped stream ends without joining another stream or reaching open water, and checks the LiDAR there for a closed depression - where the water most likely goes into the ground. Downloads are kept in this browser, so you can check an area again without downloading it again.');
        menu.appendChild(nhdNote);
        const lidarNote = el('div', 'font-size:11px;color:#64748b;line-height:1.35;margin-top:4px;',
          'A GIS terrain analysis of USGS LiDAR elevation (US only): road fills over culverts are breached and the remaining depressions filled, flow direction and flow accumulation are worked out, and streams are traced down the channels cut into the ground that drain at least a fifth of the size above (or a lot more where there is no channel), to where they join, reach water or go underground. Lakes, ponds and wide rivers are the level (zero-slope) water surfaces in the LiDAR, outlined as polygons. Download both as Shapefiles. Areas up to about 15 × 15 km; a smaller area gives finer detail.');
        menu.appendChild(lidarNote);
        const autoNote = el('div', 'font-size:11px;color:#64748b;line-height:1.35;margin-top:4px;',
          'Tries the USGS National Map first, then OpenStreetMap, and uses the first that has streams mapped in the area: it then checks the LiDAR wherever a mapped stream ends, to find where the water likely goes into the ground. Where neither has any streams mapped, Water Scan traces them itself from the LiDAR elevation. Downloads are kept in this browser.');
        menu.appendChild(autoNote);
        const savedEmpty = el('div', 'font-size:12px;color:#b45309;margin:2px 0 6px;', 'Nothing downloaded yet: choose "Download the National Map" or "Download OpenStreetMap water" first.');
        menu.insertBefore(savedEmpty, sizeWrap);
        let savedList = [];
        const fmtDay = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); };
        async function refreshSaved() {
          savedList = NHD ? await NHD.cache.list() : [];
          savedSel.textContent = '';
          savedList.forEach((d, i) => {
            const km = kmOf(d.bounds);
            const o = el('option', null, `${d.source === 'osm' ? 'OpenStreetMap' : 'National Map'}, ${fmtDay(d.at)}: ${(km.w / 1000).toFixed(1)} × ${(km.h / 1000).toFixed(1)} km, ${d.counts.streams} stream lines${d.counts.sinkholes ? `, ${d.counts.sinkholes} sinkholes` : ''}`);
            o.value = d.key; if (d.key === savedKey || (!savedKey && i === 0)) o.selected = true; savedSel.appendChild(o);
          });
          if (savedList.length && !savedList.some((d) => d.key === savedKey)) savedKey = savedList[0].key;
          sync();
        }
        const bZoom = el('button', null, 'Scan the whole downloaded area'); bZoom.type = 'button'; bZoom.className = 'ws-opt';
        menu.insertBefore(bZoom, bView);
        function sync() {
          const saved = source === 'saved';
          sizeWrap.style.display = source === 'lidar' || source === 'auto' ? '' : 'none';
          lidarNote.style.display = source === 'lidar' ? '' : 'none';
          autoNote.style.display = source === 'auto' ? '' : 'none';
          nhdNote.style.display = source === 'lidar' || source === 'auto' ? 'none' : '';
          savedSel.style.display = saved && savedList.length ? '' : 'none';
          savedEmpty.style.display = saved && !savedList.length ? '' : 'none';
          bZoom.style.display = saved && savedList.length ? '' : 'none';
          bView.disabled = bBox.disabled = saved && !savedList.length;
          bView.style.opacity = bBox.style.opacity = bView.disabled ? '0.5' : '';
        }
        srcSel.addEventListener('change', () => { source = srcSel.value; try { localStorage.setItem('waterscan-source', source); } catch (_) { /* ignore */ } sync(); if (source === 'saved') refreshSaved(); });
        savedSel.addEventListener('change', () => { savedKey = savedSel.value; });
        bZoom.addEventListener('click', () => {
          const d = savedList.find((x) => x.key === savedKey); if (!d) return;
          hideMenu();
          const llb = L.latLngBounds([d.bounds.s, d.bounds.w], [d.bounds.n, d.bounds.e]);
          map.fitBounds(llb);
          scan(llb);
        });
        sync();
        if (source === 'saved') refreshSaved();
        menu._refresh = () => { if (source === 'saved') refreshSaved(); };
        L.DomEvent.disableClickPropagation(wrap);
        L.DomEvent.disableScrollPropagation(wrap);
        L.DomEvent.on(btn, 'click', (e) => {
          L.DomEvent.preventDefault(e);
          if (cancelDraw) { cancelDraw(); return; }
          menu.style.display = menu.style.display === 'none' ? 'block' : 'none';
          if (menu.style.display === 'block' && menu._refresh) menu._refresh();
        });
        bView.addEventListener('click', () => { hideMenu(); scan(map.getBounds()); });
        bBox.addEventListener('click', () => {
          hideMenu();
          cancelDraw = Terrain3D.drawBox(map, 'Drag on the map to draw the area to scan for water.', (llb, rect) => {
            cancelDraw = null;
            clearResults();
            boxLayer = rect;
            scan(llb);
          }, () => { cancelDraw = null; }, '#0284c7');
        });
        return wrap;
      }
    });
    function hideMenu() { if (menu) menu.style.display = 'none'; }

    function clearResults() {
      if (abort) { abort.abort(); abort = null; }
      linesLayer.clearLayers(); areasLayer.clearLayers(); pointsLayer.clearLayers(); wetlandsLayer.clearLayers();
      if (map.hasLayer(pointsLayer)) map.removeLayer(pointsLayer);
      if (map.hasLayer(wetlandsLayer)) map.removeLayer(wetlandsLayer);
      if (map.hasLayer(linesLayer)) map.removeLayer(linesLayer);
      if (map.hasLayer(areasLayer)) map.removeLayer(areasLayer);
      if (boxLayer) { map.removeLayer(boxLayer); boxLayer = null; }
      if (panel) { panel.remove(); panel = null; }
      results = null;
    }

    function showPanel() {
      if (panel) panel.remove();
      panel = el('div'); panel.className = 'waterscan-panel';
      L.DomEvent.disableClickPropagation(panel);
      L.DomEvent.disableScrollPropagation(panel);
      const head = el('div'); head.className = 'ws-head';
      const title = el('span', 'flex:1;cursor:pointer;', 'Water Scan');
      const min = el('button', null, '–'); min.type = 'button'; min.className = 'ws-btn';
      min.title = 'Minimize the results window';
      const close = el('button', null, 'Clear'); close.type = 'button'; close.className = 'ws-btn';
      close.title = 'Stop the scan (if running) and remove its results';
      close.addEventListener('click', clearResults);
      head.appendChild(title); head.appendChild(min); head.appendChild(close);
      const body = el('div'); body.className = 'ws-body';
      panel.appendChild(head); panel.appendChild(body);
      min.addEventListener('click', () => {
        const on = !panel.classList.contains('ws-minimized');
        panel.classList.toggle('ws-minimized', on);
        min.textContent = on ? '+' : '–';
        min.title = on ? 'Show the results window' : 'Minimize the results window';
      });
      title.addEventListener('click', () => { if (panel.classList.contains('ws-minimized')) min.click(); });
      map.getContainer().appendChild(panel);
      return { title, body };
    }

    const kmOf = (b) => {
      const midLat = (b.n + b.s) / 2 * Math.PI / 180;
      return { w: (b.e - b.w) * 111320 * Math.cos(midLat), h: (b.n - b.s) * 110574 };
    };

    async function scan(llb) {
      const keepBox = boxLayer; boxLayer = null;
      clearResults();
      boxLayer = keepBox;
      const b = { n: llb.getNorth(), s: llb.getSouth(), e: llb.getEast(), w: llb.getWest() };
      const dimsM = kmOf(b), km2 = dimsM.w * dimsM.h / 1e6;
      const ui = showPanel();
      const dims = `${(dimsM.w / 1000).toFixed(1)} × ${(dimsM.h / 1000).toFixed(1)} km`;
      if (km2 > MAX_AREA_KM2) {
        ui.body.appendChild(el('div', null, `This area is ${dims} - too big for one scan (the limit is about 15 × 15 km). Zoom in, or select a smaller area.`));
        return;
      }
      if (source !== 'lidar' && NHD) { await scanNhd(b, ui, dims); return; }
      await scanLidar(b, ui, dims, '');
    }

    async function scanLidar(b, ui, dims, why) {
      const sizeOpt = STREAM_SIZES.find((z) => z.key === size) || STREAM_SIZES[1];
      const plan = E.planGrid(b, CELL_BUDGET);
      ui.title.textContent = 'Water Scan: working…';
      const status = el('div', null, 'Downloading elevation…');
      const bar = el('div'); bar.className = 'ws-progress'; const fill = el('div'); bar.appendChild(fill);
      ui.body.appendChild(status); ui.body.appendChild(bar);
      ui.body.appendChild(el('div', 'font-size:11px;color:#64748b;', `${dims} at ${plan.res.toFixed(1)} m detail.`));
      abort = new AbortController();
      const signal = abort.signal;
      let grid;
      try {
        grid = await E.downloadDEM(plan, signal, (d, n) => { status.textContent = `Downloading elevation… ${d} of ${n}`; fill.style.width = `${Math.round(70 * d / Math.max(1, n))}%`; });
      } catch (err) {
        if (err.name === 'AbortError') return;
        ui.title.textContent = 'Water Scan';
        status.textContent = 'Could not download the elevation from USGS. Check the connection and try again.';
        console.error('Water scan download failed:', err);
        return;
      }
      if (signal.aborted) return;
      let anyData = false; for (let i = 0; i < grid.data.length; i += 7) if (grid.data[i] >= E.ND) { anyData = true; break; }
      if (!anyData) { ui.title.textContent = 'Water Scan'; status.textContent = 'There is no USGS LiDAR elevation for this area.'; bar.remove(); return; }
      status.textContent = 'Filling sinks, working out flow direction and flow accumulation…';
      fill.style.width = '80%';
      let r;
      try {
        r = await runAnalysis(grid.data, grid.w, grid.h, grid.res, { minCatchM2: sizeOpt.m2, minWaterM2: 150, maxLines: MAX_LINES, maxAreas: MAX_AREAS });
      } catch (err) {
        ui.title.textContent = 'Water Scan';
        status.textContent = 'The analysis failed: ' + err.message;
        return;
      }
      if (signal.aborted) return;
      abort = null;
      const gb = grid.bounds, W = grid.w, H = grid.h;
      const toLL = (x, y) => [gb.n - (y + 0.5) * (gb.n - gb.s) / H, gb.w + (x + 0.5) * (gb.e - gb.w) / W];
      const lines = r.lines.map((l, i) => ({ id: i + 1, kind: lineKind(l.catchM2), order: l.order, catchM2: l.catchM2, lengthM: l.lengthM, ends: l.ends, latlngs: l.pts.map(([x, y]) => toLL(x, y)) }));
      const areas = r.areas.map((a, i) => ({
        id: i + 1, kind: areaKind(a), areaM2: a.areaM2, perimM: a.perimM, levelM: a.levelM,
        latlngs: a.ring.map(([x, y]) => toLL(x, y)), center: toLL(a.cx, a.cy),
      }));
      results = { mode: 'lidar', lines, areas, bounds: b, res: grid.res, size: sizeOpt, at: new Date(), breaches: r.breaches || 0, why };
      draw();
      showResults(ui);
    }

    // ---------- mapped water (National Map / OpenStreetMap): where mapped streams sink ----------
    const srcName = (src) => (src === 'osm' ? 'OpenStreetMap' : 'National Map');
    const wetlandsLayer = L.layerGroup();
    const VERDICT = {
      underground: { color: '#4c1d95', label: 'Goes underground (mapped)', short: 'goes underground here (the map carries it on underground)' },
      sinks: { color: '#7c3aed', label: 'Sinks into a closed depression', short: 'likely sinks into the ground here' },
      shallow: { color: '#d97706', label: 'Ends in a shallow dip', short: 'ends in a shallow dip (under 2 ft)' },
      none: { color: '#64748b', label: 'Ends with no depression', short: 'ends with no closed depression in the LiDAR' },
      'no-lidar': { color: '#94a3b8', label: 'No LiDAR to check', short: 'no LiDAR here to check' },
    };
    const overlaps = (a, b) => a.w < b.e && a.e > b.w && a.s < b.n && a.n > b.s;
    async function scanNhd(b, ui, dims) {
      ui.title.textContent = 'Water Scan: working…';
      const status = el('div', null, '');
      const bar = el('div'); bar.className = 'ws-progress'; const fill = el('div'); bar.appendChild(fill);
      ui.body.appendChild(status); ui.body.appendChild(bar);
      abort = new AbortController();
      const signal = abort.signal;
      let nhd = null, area = b, fromSaved = false, autoWhy = '';
      if (source === 'saved') {
        nhd = savedKey ? await NHD.cache.get(savedKey) : null;
        if (!nhd) { ui.title.textContent = 'Water Scan'; status.textContent = 'That download is no longer kept in this browser. Choose "Download the National Map" instead.'; bar.remove(); return; }
        const d = nhd.bounds;
        if (!overlaps(b, d)) { ui.title.textContent = 'Water Scan'; status.textContent = 'This area is outside the downloaded water data you chose. Move the map there, or choose "Scan the whole downloaded area".'; bar.remove(); return; }
        area = { n: Math.min(b.n, d.n), s: Math.max(b.s, d.s), e: Math.min(b.e, d.e), w: Math.max(b.w, d.w) };
        fromSaved = true;
      } else if (source === 'auto') {
        // the first source with streams mapped here wins; with none, trace them from the LiDAR
        const tried = [];
        for (const [name, fetcher] of [['the National Map', NHD.download], ['OpenStreetMap', NHD.downloadOsm]]) {
          status.textContent = `Checking ${name} for mapped water here…`;
          fill.style.width = '10%';
          let got = null;
          try {
            got = await fetcher(b, signal, (t) => { status.textContent = t; });
          } catch (err) {
            if (err.name === 'AbortError' || signal.aborted) return;
            console.error(name + ' download failed:', err);
            tried.push(`${name} did not answer`);
            continue;
          }
          if (signal.aborted) return;
          // coverage = somewhere in the area where a mapped stream ends, or a mapped sinkhole
          const inB = ([x, y]) => y <= b.n && y >= b.s && x <= b.e && x >= b.w;
          const streams = got.flowlines.filter((l) => l.ftype !== 558 && l.paths.some((pp) => pp.some(inB))).length;
          const ends = streams ? NHD.findSinks(got, null, b).points.length : 0;
          if (ends) {
            await NHD.cache.put(got);
            nhd = got;
            autoWhy = got.source === 'osm' ? `Used OpenStreetMap: ${tried.join('; ')}.` : 'Used the USGS National Map, which has streams ending here.';
            break;
          }
          tried.push(streams ? `${name} has ${streams} stream${streams === 1 ? '' : 's'} here, but none ends in this area` : `${name} has no streams mapped here`);
        }
        if (!nhd) {
          bar.remove(); status.remove(); abort = null;
          await scanLidar(b, ui, dims, `Traced the streams from the LiDAR elevation: ${tried.join('; ')}.`);
          return;
        }
      } else {
        try {
          nhd = await (source === 'osm' ? NHD.downloadOsm : NHD.download)(b, signal, (t) => { status.textContent = t; fill.style.width = '15%'; });
        } catch (err) {
          if (err.name === 'AbortError') return;
          ui.title.textContent = 'Water Scan';
          status.textContent = source === 'osm'
            ? 'Could not download the OpenStreetMap water data: its server did not answer after three tries. It is sometimes busy; try again in a few minutes, or use another water source.'
            : 'Could not download the National Map water data: the USGS water server did not answer after four tries. It is sometimes overloaded; try again later, or use "Trace it from LiDAR elevation".';
          console.error('NHD download failed:', err);
          return;
        }
        if (signal.aborted) return;
        await NHD.cache.put(nhd);
      }
      const plan = E.planGrid(area, CELL_BUDGET);
      status.textContent = 'Downloading LiDAR elevation to check where the streams end…';
      fill.style.width = '30%';
      let grid = null;
      try {
        grid = await E.downloadDEM(plan, signal, (d, n) => { status.textContent = `Downloading LiDAR elevation… ${d} of ${n}`; fill.style.width = `${30 + Math.round(60 * d / Math.max(1, n))}%`; });
        let any = false; for (let i = 0; i < grid.data.length; i += 7) if (grid.data[i] >= E.ND) { any = true; break; }
        if (!any) grid = null;
      } catch (err) {
        if (err.name === 'AbortError') return;
        grid = null;   // still show the National Map water, just without the LiDAR check
      }
      if (signal.aborted) return;
      abort = null;
      status.textContent = 'Checking where each stream ends…';
      fill.style.width = '95%';
      await new Promise((r) => setTimeout(r, 20));
      const r = NHD.findSinks(nhd, grid ? { data: grid.data, w: grid.w, h: grid.h, res: grid.res, bounds: grid.bounds, nd: E.ND - 0.001 } : null, area);
      const boxOf = (latlngs) => { let n = -90, s2 = 90, e = -180, w = 180; for (const p of latlngs) for (const [la, ln] of p) { if (la > n) n = la; if (la < s2) s2 = la; if (ln > e) e = ln; if (ln < w) w = ln; } return { n, s: s2, e, w }; };
      results = {
        mode: 'nhd', source: nhd.source || 'nhd', why: autoWhy, auto: source === 'auto', area: b, bounds: area, res: grid ? grid.res : null, at: new Date(), nhdAt: nhd.at, fromSaved, hasLidar: !!grid,
        lines: r.lines.filter((l) => overlaps(boxOf(l.latlngs), area)),
        areas: r.waterbodies.filter((w) => overlaps(boxOf(w.latlngs), area)),
        points: r.points,
        wetlands: (r.wetlands || []).filter((w) => overlaps(boxOf(w.latlngs), area)),
      };
      draw();
      showNhdResults(ui, dims);
    }

    function drawNhd() {
      wetlandsLayer.clearLayers();
      for (const w of results.wetlands || []) {
        const riverine = /riverine/i.test(w.type);
        const poly = L.polygon(w.latlngs, { renderer, color: riverine ? '#0e7490' : '#15803d', weight: 1, dashArray: '3 3', fillColor: riverine ? '#67e8f9' : '#86efac', fillOpacity: 0.25 });
        poly.bindPopup(() => wetlandPopup(w));
        wetlandsLayer.addLayer(poly);
      }
      if (!map.hasLayer(wetlandsLayer)) wetlandsLayer.addTo(map);
      for (const a of results.areas) {
        const poly = L.polygon(a.latlngs, { renderer, color: '#0369a1', weight: 1.5, fillColor: '#38bdf8', fillOpacity: a.kind === 'swamp or marsh' ? 0.2 : 0.45 });
        poly.bindPopup(() => nhdAreaPopup(a));
        areasLayer.addLayer(poly);
      }
      for (const l of results.lines) {
        const ditch = l.ftype === 336, under = l.ftype === 420 || l.ftype === 428;
        const pl = L.polyline(l.latlngs, { renderer, color: under ? '#6d28d9' : ditch ? '#0891b2' : lineColor, weight: l.ftype === 558 ? 1.5 : 2.5, opacity: 0.9,
          dashArray: under ? '2 5' : l.flow === 'intermittent' || l.flow === 'ephemeral' ? '6 4' : null });
        pl.bindPopup(() => nhdLinePopup(l));
        linesLayer.addLayer(pl);
      }
      for (const p of results.points) {
        const v = VERDICT[p.verdict];
        const m = L.circleMarker([p.lat, p.lng], { renderer, radius: p.verdict === 'sinks' || p.verdict === 'underground' ? 8 : 6, color: '#fff', weight: 2, fillColor: v.color, fillOpacity: 1 });
        m.bindPopup(() => nhdPointPopup(p));
        pointsLayer.addLayer(m);
      }
      if (!map.hasLayer(areasLayer)) areasLayer.addTo(map);
      if (!map.hasLayer(linesLayer)) linesLayer.addTo(map);
      if (!map.hasLayer(pointsLayer)) pointsLayer.addTo(map);
    }
    const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
    const nhdCredit = () => {
      const box = el('div', 'font-size:11px;color:#64748b;margin-top:4px;');
      const day = new Date(results.nhdAt).toLocaleDateString();
      if (results.source === 'osm') {
        box.appendChild(document.createTextNode('Source: '));
        const a = el('a', null, '© OpenStreetMap contributors'); a.href = 'https://www.openstreetmap.org/copyright'; a.target = '_blank'; a.rel = 'noopener noreferrer';
        box.appendChild(a);
        box.appendChild(document.createTextNode(` (ODbL), downloaded ${day}`));
      } else box.appendChild(document.createTextNode(`Source: USGS National Hydrography Dataset (The National Map), downloaded ${day}`));
      if (results.wetlands && results.wetlands.length) box.appendChild(document.createTextNode('; wetlands: U.S. Fish and Wildlife Service, National Wetlands Inventory'));
      box.appendChild(document.createTextNode('.'));
      return box;
    };
    function wetlandPopup(w) {
      const box = el('div', 'font:13px system-ui,sans-serif;min-width:170px;');
      box.appendChild(el('div', 'font-weight:700;margin-bottom:3px;', w.type));
      if (/riverine/i.test(w.type)) box.appendChild(el('div', null, 'A stream or river channel (USFWS maps these as areas)'));
      box.appendChild(el('div', null, `Area: ${fmtArea(w.acres * 4046.86)}`));
      if (w.code) box.appendChild(el('div', null, `Wetland code: ${w.code}`));
      box.appendChild(nhdCredit());
      return box;
    }
    function nhdLinePopup(l) {
      const box = el('div', 'font:13px system-ui,sans-serif;min-width:170px;');
      box.appendChild(el('div', 'font-weight:700;margin-bottom:3px;', l.name || cap(l.kind)));
      if (l.name) box.appendChild(el('div', null, cap(l.kind)));
      if (l.flow) box.appendChild(el('div', null, `Flow: ${l.flow}`));
      box.appendChild(el('div', null, `Length: ${fmtLen(l.lengthM)}`));
      if (l.sinkPoint) { const p = results.points.find((x) => x.id === l.sinkPoint); if (p) box.appendChild(el('div', null, `Ends: ${VERDICT[p.verdict].short} (#${p.id})`)); }
      box.appendChild(nhdCredit());
      return box;
    }
    function nhdAreaPopup(a) {
      const box = el('div', 'font:13px system-ui,sans-serif;min-width:170px;');
      box.appendChild(el('div', 'font-weight:700;margin-bottom:3px;', a.name || cap(a.kind)));
      if (a.name) box.appendChild(el('div', null, cap(a.kind)));
      if (a.areaKm2) box.appendChild(el('div', null, `Area: ${fmtArea(a.areaKm2 * 1e6)}`));
      box.appendChild(nhdCredit());
      return box;
    }
    function nhdPointPopup(p) {
      const v = VERDICT[p.verdict], d = p.depression;
      const box = el('div', 'font:13px system-ui,sans-serif;min-width:200px;max-width:260px;');
      box.appendChild(el('div', `font-weight:700;margin-bottom:3px;color:${v.color};`, `#${p.id}: ${v.label}`));
      const what = p.how === 'osm' ? `${p.name ? p.name + ': a' : 'A'} ${p.osmSinkhole || 'sinkhole'} mapped in OpenStreetMap.` : p.conduit ? `${p.name ? p.name + ' goes' : 'The stream goes'} underground here: the National Map carries it on as an underground conduit (a river sink or swallet).` : p.lineId ? `${p.name ? p.name + ', a' : 'A'} mapped ${p.flow ? p.flow + ' ' : ''}${p.kind} ends here without joining another stream or reaching open water.` : 'The National Map\'s stream network marks a sink here (NHDPlus).';
      box.appendChild(el('div', 'margin-bottom:3px;', what));
      if (p.nhdPlusSink && p.lineId) box.appendChild(el('div', null, 'The National Map\'s stream network also marks a sink here (NHDPlus).'));
      if (p.osmSinkhole && p.lineId) box.appendChild(el('div', null, `OpenStreetMap also marks a ${p.osmSinkhole} here.`));
      if (p.wetland) box.appendChild(el('div', null, `In a ${p.wetland.type.toLowerCase()} (USFWS ${p.wetland.code}).`));
      if (d && d.depthM >= 0.15) box.appendChild(el('div', null, `LiDAR: a closed depression ${(d.depthM * FT).toFixed(1)} ft deep, about ${Math.round(d.diamM * FT)} ft across.`));
      else if (d) box.appendChild(el('div', null, 'LiDAR: no closed depression at the end (the stream may go into a pipe or culvert, or the mapped line may just stop).'));
      else box.appendChild(el('div', null, 'No LiDAR elevation here to check.'));
      if (p.how === 'drawn' && p.lineId) box.appendChild(el('div', 'font-size:11px;color:#64748b;', 'The ground is too flat to tell which way it flows; this is the end the line was drawn toward.'));
      const ll = `${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}`;
      box.appendChild(el('div', 'margin-top:3px;', ll));
      box.appendChild(nhdCredit());
      return box;
    }
    function showNhdResults(ui, dims) {
      const { lines, areas, points } = results;
      const n = (k) => points.filter((p) => p.verdict === k).length;
      const nSink = n('sinks') + n('underground');
      ui.title.textContent = `Water Scan: ${nSink} likely sink${nSink === 1 ? '' : 's'}`;
      ui.body.textContent = '';
      if (results.why) ui.body.appendChild(el('div', 'font-size:12px;color:#475569;margin-bottom:6px;', results.why));
      if (results.auto) {
        const area = results.area, bL = el('button', 'font-size:12px;margin-bottom:6px;', 'Trace from the LiDAR instead');
        bL.type = 'button';
        bL.addEventListener('click', async () => { clearResults(); const u = showPanel(); await scanLidar(area, u, dims, 'Traced the streams from the LiDAR elevation, as you asked.'); });
        ui.body.appendChild(bL);
      }
      ui.body.appendChild(el('div', 'margin-bottom:6px;',
        `${srcName(results.source)}${results.fromSaved ? ' (already downloaded)' : ''}: ${lines.length} stream line${lines.length === 1 ? '' : 's'}, ${areas.length} lake${areas.length === 1 ? '' : 's'}, pond${areas.length === 1 ? '' : 's'} and wetland${areas.length === 1 ? '' : 's'} in ${dims}. ` +
        `${points.length} place${points.length === 1 ? '' : 's'} where a stream ends: ${n('underground') ? `${n('underground')} where the map shows it going underground, ` : ''}${n('sinks')} in a closed depression 2 ft+ deep, ${n('shallow')} in a shallow dip, ${n('none')} with no depression${results.hasLidar ? '' : ' (no LiDAR here to check)'}.`));
      const tick = (text, layer, on) => {
        const lab = el('label'); const cb = el('input'); cb.type = 'checkbox'; cb.checked = on;
        cb.addEventListener('change', () => { if (cb.checked) layer.addTo(map); else map.removeLayer(layer); });
        lab.appendChild(cb); lab.appendChild(document.createTextNode(text)); ui.body.appendChild(lab);
      };
      tick('Show where streams end', pointsLayer, true);
      tick('Show streams, canals and ditches', linesLayer, true);
      tick('Show lakes and ponds', areasLayer, true);
      if ((results.wetlands || []).length) tick(`Show USFWS wetlands and stream channels (${results.wetlands.length})`, wetlandsLayer, true);
      const nOsm = points.filter((p) => p.how === 'osm').length;
      if (nOsm) ui.body.insertBefore(el('div', 'margin-bottom:6px;', `${nOsm} sinkhole${nOsm === 1 ? '' : 's'} mapped in OpenStreetMap, each checked in the LiDAR.`), ui.body.children[1]);
      const actions = el('div', 'display:flex;gap:6px;flex-wrap:wrap;margin:8px 0;');
      const bShp = el('button', null, 'Download Shapefiles (.zip)'); bShp.type = 'button'; bShp.className = 'ws-btn';
      const bGeo = el('button', null, 'GeoJSON'); bGeo.type = 'button'; bGeo.className = 'ws-btn';
      bShp.addEventListener('click', exportShapefiles);
      bGeo.addEventListener('click', exportGeoJson);
      actions.appendChild(bShp); actions.appendChild(bGeo);
      if (Terrain3D.open) {
        const b3d = el('button', null, 'View in 3D'); b3d.type = 'button'; b3d.className = 'ws-btn';
        b3d.addEventListener('click', view3D);
        actions.appendChild(b3d);
      }
      ui.body.appendChild(actions);
      const key = el('div', 'font-size:11px;color:#64748b;margin-bottom:6px;line-height:1.5;');
      for (const k of ['underground', 'sinks', 'shallow', 'none']) {
        const sw = el('span', `display:inline-block;width:9px;height:9px;border-radius:50%;background:${VERDICT[k].color};margin:0 4px 0 0;vertical-align:middle;`);
        key.appendChild(sw); key.appendChild(document.createTextNode(VERDICT[k].label + '   '));
      }
      key.appendChild(el('div', null, 'Dashed lines: intermittent streams. Dotted purple lines: where the map carries a stream on underground (its route underground is only approximate). Green dashed outlines: USFWS wetlands; blue-green ones are stream channels. The National Map is drawn at 1:24,000 scale, so a mapped stream end can be off by 10-40 m; the LiDAR check looks within 80 ft of it. Check on the ground or the imagery.'));
      ui.body.appendChild(key);
      const list = el('div');
      if (points.length) list.appendChild(el('div', 'font-weight:700;margin-top:4px;', 'Where streams end (likely sinks first)'));
      for (const p of points.slice(0, MAX_LISTED)) {
        const row = el('div'); row.className = 'ws-row';
        const v = VERDICT[p.verdict], d = p.depression;
        row.appendChild(el('div', `color:${v.color};font-weight:600;`, `#${p.id} · ${v.label}`));
        row.appendChild(el('div', 'font-size:11px;color:#64748b;', `${p.name ? p.name + ' · ' : ''}${p.lineId ? cap(p.kind) : p.how === 'osm' ? 'OpenStreetMap ' + (p.osmSinkhole || 'sinkhole') : 'NHDPlus sink'}${d && d.depthM >= 0.15 ? ` · ${(d.depthM * FT).toFixed(1)} ft deep, ${Math.round(d.diamM * FT)} ft across` : ''}`));
        row.addEventListener('click', () => { map.setView([p.lat, p.lng], Math.max(map.getZoom(), 17)); });
        list.appendChild(row);
      }
      ui.body.appendChild(list);
      ui.body.appendChild(nhdCredit());
    }

    function draw() {
      linesLayer.clearLayers(); areasLayer.clearLayers(); pointsLayer.clearLayers();
      if (!results) return;
      if (results.mode === 'nhd') { drawNhd(); return; }
      for (const a of results.areas) {
        const poly = L.polygon(a.latlngs, { renderer, color: '#0369a1', weight: 1.5, fillColor: '#38bdf8', fillOpacity: 0.45 });
        poly.bindPopup(() => popupFor(a, true));
        areasLayer.addLayer(poly);
      }
      for (const l of results.lines) {
        const pl = L.polyline(l.latlngs, { renderer, color: lineColor, weight: lineWeight(l.order), opacity: 0.9 });
        pl.bindPopup(() => popupFor(l, false));
        linesLayer.addLayer(pl);
      }
      if (!map.hasLayer(areasLayer)) areasLayer.addTo(map);
      if (!map.hasLayer(linesLayer)) linesLayer.addTo(map);
    }

    function popupFor(f, isArea) {
      const box = el('div', 'font:13px system-ui,sans-serif;min-width:170px;');
      const kind = f.kind.charAt(0).toUpperCase() + f.kind.slice(1);
      box.appendChild(el('div', 'font-weight:700;margin-bottom:3px;', `${kind} #${f.id}`));
      const rows = isArea
        ? [['Area', fmtArea(f.areaM2)], ['Shoreline', fmtLen(f.perimM)], ['Water level', `${(f.levelM * FT).toFixed(1)} ft (${f.levelM.toFixed(2)} m)`]]
        : [['Length', fmtLen(f.lengthM)], ['Stream order', `${f.order} (Strahler)`], ['Drains', fmtArea(f.catchM2) + ' upstream (in the scan)'], ['Ends', { joins: 'joins a bigger stream', water: 'flows into a lake, pond or river', sink: 'in a closed depression (a sink)', edge: 'at the edge of the scan' }[f.ends] || '-']];
      for (const [k, v] of rows) box.appendChild(el('div', null, `${k}: ${v}`));
      box.appendChild(el('div', 'font-size:11px;color:#64748b;margin-top:4px;', 'Found by Water Scan in USGS LiDAR. Check on the ground or the imagery.'));
      return box;
    }

    function showResults(ui) {
      const { lines, areas } = results;
      ui.title.textContent = `Water Scan: ${lines.length} stream line${lines.length === 1 ? '' : 's'}, ${areas.length} water bod${areas.length === 1 ? 'y' : 'ies'}`;
      ui.body.textContent = '';
      if (results.why) ui.body.appendChild(el('div', 'font-size:12px;color:#475569;margin-bottom:6px;', results.why));
      const totalLen = lines.reduce((s, l) => s + l.lengthM, 0);
      const count = (k) => areas.filter((a) => a.kind === k).length;
      ui.body.appendChild(el('div', 'margin-bottom:6px;',
        `${fmtLen(totalLen)} of streams (smallest: ${results.size.label.replace(/ \(.*/, '').toLowerCase()}). ` +
        `${results.breaches.toLocaleString()} blockage${results.breaches === 1 ? '' : 's'} (road fills, culverts, LiDAR pits) breached. ` +
        `${count('lake')} lake${count('lake') === 1 ? '' : 's'}, ${count('pond')} pond${count('pond') === 1 ? '' : 's'}, ${count('river/canal')} wide river or canal section${count('river/canal') === 1 ? '' : 's'}.`));
      if (lines.length >= MAX_LINES || areas.length >= MAX_AREAS) {
        ui.body.appendChild(el('div', 'color:#b45309;font-size:12px;margin-bottom:6px;', 'There were more than can be shown: choose a bigger "smallest stream", or scan a smaller area.'));
      }
      const tick = (text, layer, on) => {
        const lab = el('label'); const cb = el('input'); cb.type = 'checkbox'; cb.checked = on;
        cb.addEventListener('change', () => { if (cb.checked) layer.addTo(map); else map.removeLayer(layer); });
        lab.appendChild(cb); lab.appendChild(document.createTextNode(text)); ui.body.appendChild(lab);
      };
      tick('Show streams and rivers (lines)', linesLayer, true);
      tick('Show lakes, ponds and wide rivers (polygons)', areasLayer, true);
      const actions = el('div', 'display:flex;gap:6px;flex-wrap:wrap;margin:8px 0;');
      const bShp = el('button', null, 'Download Shapefiles (.zip)'); bShp.type = 'button'; bShp.className = 'ws-btn';
      const bGeo = el('button', null, 'GeoJSON'); bGeo.type = 'button'; bGeo.className = 'ws-btn';
      bShp.addEventListener('click', exportShapefiles);
      bGeo.addEventListener('click', exportGeoJson);
      actions.appendChild(bShp); actions.appendChild(bGeo);
      if (Terrain3D.open) {
        const b3d = el('button', null, 'View in 3D'); b3d.type = 'button'; b3d.className = 'ws-btn';
        b3d.title = 'Open the scanned area in the 3D view, with the streams and water drawn on the terrain';
        b3d.addEventListener('click', view3D);
        actions.appendChild(b3d);
      }
      ui.body.appendChild(actions);
      ui.body.appendChild(el('div', 'font-size:11px;color:#64748b;margin-bottom:6px;',
        'Streams follow the channels cut into the ground. Each stream is one line from its source to where it joins a bigger stream, enters open water, or ends in a sink (a closed depression at least 3 ft deep and big enough to swallow the runoff of a big storm - smaller pools along a creek overflow and it carries on). Lines near the edge of the scan only count the land inside it.'));
      // the biggest water bodies, then the biggest streams
      const list = el('div');
      const bigAreas = areas.slice().sort((a, b) => b.areaM2 - a.areaM2).slice(0, MAX_LISTED);
      const bigLines = lines.slice().sort((a, b) => b.catchM2 - a.catchM2 || b.lengthM - a.lengthM).slice(0, Math.min(50, MAX_LISTED));
      if (bigAreas.length) list.appendChild(el('div', 'font-weight:700;margin-top:4px;', 'Water bodies (largest first)'));
      for (const a of bigAreas) {
        const row = el('div'); row.className = 'ws-row';
        row.appendChild(el('div', null, `${a.kind.charAt(0).toUpperCase() + a.kind.slice(1)} #${a.id} · ${fmtArea(a.areaM2)}`));
        row.appendChild(el('div', 'font-size:11px;color:#64748b;', `Water level ${(a.levelM * FT).toFixed(1)} ft`));
        row.addEventListener('click', () => map.fitBounds(L.latLngBounds(a.latlngs), { maxZoom: 18, padding: [30, 30] }));
        list.appendChild(row);
      }
      if (bigLines.length) list.appendChild(el('div', 'font-weight:700;margin-top:6px;', 'Largest streams'));
      for (const l of bigLines) {
        const row = el('div'); row.className = 'ws-row';
        row.appendChild(el('div', null, `${l.kind.charAt(0).toUpperCase() + l.kind.slice(1)} #${l.id} · order ${l.order} · ${fmtLen(l.lengthM)}`));
        row.appendChild(el('div', 'font-size:11px;color:#64748b;', `Drains ${fmtArea(l.catchM2)}`));
        row.addEventListener('click', () => map.fitBounds(L.latLngBounds(l.latlngs), { maxZoom: 18, padding: [30, 30] }));
        list.appendChild(row);
      }
      ui.body.appendChild(list);
    }

    // The results for the 3D view (Terrain3D draws them on the terrain)
    function water3D() {
      if (!results) return null;
      if (results.mode === 'nhd') {
        return {
          lines: [].concat(...results.lines.map((l) => l.latlngs.map((p) => ({ latlngs: p, order: l.ftype === 558 ? 1 : 2 })))),
          areas: [].concat(...results.areas.map((a) => a.latlngs.map((r) => ({ latlngs: r })))),
        };
      }
      return {
        lines: results.lines.map((l) => ({ latlngs: l.latlngs, order: l.order })),
        areas: results.areas.map((a) => ({ latlngs: a.latlngs })),
      };
    }
    function view3D() {
      if (!results) return;
      const b = results.bounds;
      let markers = [];
      try { markers = getMarkers() || []; } catch (_) { markers = []; }
      markers = markers.filter((m) => m.lat <= b.n && m.lat >= b.s && m.lng <= b.e && m.lng >= b.w);
      if (results.mode === 'nhd') markers = markers.concat(results.points.filter((p) => p.verdict === 'sinks' || p.verdict === 'underground').map((p) => ({ lat: p.lat, lng: p.lng, label: `Stream sink #${p.id}`, color: VERDICT.sinks.color })));
      Terrain3D.open({ bounds: b, markers, basemaps: getBasemaps(), water: water3D() });
    }

    function stamp() { return new Date().toISOString().slice(0, 10); }
    function readme() {
      const b = results.bounds;
      return [
        'Florida Cave and Karst Survey - Water Scan',
        `Made ${results.at.toISOString()}`,
        `Area: N ${b.n.toFixed(5)}, S ${b.s.toFixed(5)}, E ${b.e.toFixed(5)}, W ${b.w.toFixed(5)} (WGS 84)`,
        `Elevation: USGS 3DEP bare-earth LiDAR DEM at ${results.res.toFixed(2)} m`,
        `Smallest stream: ${results.size.label}`,
        '',
        'water_streams (PolyLine): least-cost breaching (Lindsay 2016; cuts up to 60 m long, 6 m deep - road fills',
        `  over culverts), then fill (Priority-Flood), D8 flow direction, flow accumulation (${results.breaches} breaches),`,
        '  streams start in channels cut 1 m+ into the ground (a fifth of the threshold drains to them). One line per stream, from its source to where it',
        '  joins a bigger stream (ENDS), enters open water, or ends in a sink (a closed depression 1 m+ deep',
        '  that can hold 5 cm of runoff from all the land draining into it).',
        '  ORDER = Strahler stream order; CATCH = land draining to the line (inside the scan area only).',
        'water_bodies (Polygon): the level, zero-slope water surfaces of the hydro-flattened DEM.',
        '  WATER_EL = water surface elevation (NAVD 88).',
        'Coordinates: WGS 84 longitude/latitude (EPSG:4326).',
        'These are computed from elevation: check them against imagery or on the ground.',
      ].join('\r\n');
    }
    function nhdReadme() {
      const b = results.bounds;
      return [
        `Florida Cave and Karst Survey - Water Scan (${srcName(results.source)})`,
        `Made ${results.at.toISOString()}; ${srcName(results.source)} data downloaded ${results.nhdAt}`,
        `Area: N ${b.n.toFixed(5)}, S ${b.s.toFixed(5)}, E ${b.e.toFixed(5)}, W ${b.w.toFixed(5)} (WGS 84)`,
        ...(results.source === 'osm'
          ? ['Source: OpenStreetMap (c) OpenStreetMap contributors, ODbL 1.0 (openstreetmap.org/copyright):', '  waterways, natural=water and natural=sinkhole, via the Overpass API.']
          : ['Source: USGS National Hydrography Dataset, high resolution (The National Map, hydro.nationalmap.gov):', '  flowlines (large scale), waterbodies (large scale) and NHDPlus HR sinks.']),
        'Wetlands: U.S. Fish and Wildlife Service, National Wetlands Inventory (nwi_wetlands; WETLAND = its type and code).',
        results.hasLidar ? `Elevation: USGS 3DEP bare-earth LiDAR DEM at ${results.res.toFixed(2)} m` : 'Elevation: none available for this area',
        '',
        'nhd_streams (PolyLine): the mapped flowlines. NHD_ID = NHD permanent identifier.',
        'nhd_water (Polygon): the mapped waterbodies.',
        'stream_ends (Point): where a mapped stream ends without joining another stream or reaching open water',
        '  (within 5 m / 15 m), NHDPlus sinks and OpenStreetMap sinkholes. VERDICT: underground = the map carries it on as an underground',
        '  conduit (a river sink); sinks = a closed depression 2 ft+ deep in the LiDAR',
        '  within 25 m of the end (DEPTH_FT, WIDTH_FT); shallow = 0.5-2 ft; none = no closed depression.',
        'Coordinates: WGS 84 longitude/latitude (EPSG:4326). Check them against imagery or on the ground.',
      ].join('\r\n');
    }
    const NHD_LINE_FIELDS = [{ name: 'ID', type: 'N', len: 8 }, { name: 'NHD_ID', type: 'C', len: 40 }, { name: 'NAME', type: 'C', len: 60 }, { name: 'KIND', type: 'C', len: 34 }, { name: 'FLOW', type: 'C', len: 12 }, { name: 'LENGTH_M', type: 'N', len: 10, dec: 1 }, { name: 'ENDS_AT', type: 'N', len: 6 }];
    const NHD_AREA_FIELDS = [{ name: 'ID', type: 'N', len: 8 }, { name: 'NHD_ID', type: 'C', len: 40 }, { name: 'NAME', type: 'C', len: 60 }, { name: 'KIND', type: 'C', len: 20 }, { name: 'AREA_KM2', type: 'N', len: 12, dec: 4 }];
    const NHD_POINT_FIELDS = [{ name: 'ID', type: 'N', len: 6 }, { name: 'VERDICT', type: 'C', len: 10 }, { name: 'STREAM', type: 'C', len: 60 }, { name: 'KIND', type: 'C', len: 34 }, { name: 'DEPTH_FT', type: 'N', len: 7, dec: 1 }, { name: 'WIDTH_FT', type: 'N', len: 7, dec: 0 }, { name: 'NHDPLUS', type: 'C', len: 4 }, { name: 'OSM_SINK', type: 'C', len: 24 }, { name: 'WETLAND', type: 'C', len: 48 }, { name: 'LAT', type: 'N', len: 11, dec: 6 }, { name: 'LNG', type: 'N', len: 11, dec: 6 }];
    const nhdLineRow = (l) => [l.id, l.nhdId || '', l.name || '', l.kind, l.flow || '', l.lengthM, l.sinkPoint || 0];
    const nhdAreaRow = (a) => [a.id, a.nhdId || '', a.name || '', a.kind, a.areaKm2 || 0];
    const nhdPointRow = (p) => [p.id, p.verdict, p.name || '', p.lineId ? p.kind : p.how === 'osm' ? 'OpenStreetMap sinkhole' : 'NHDPlus sink', p.depression ? p.depression.depthM * FT : 0, p.depression ? p.depression.diamM * FT : 0, p.nhdPlusSink ? 'yes' : '', p.osmSinkhole || '', p.wetland ? `${p.wetland.type} ${p.wetland.code}` : '', p.lat, p.lng];
    function nhdShapefiles() {
      const files = [];
      const add = (base, shapeType, geoms, fields, rows) => {
        const { shp, shx } = shapeType === 1 ? writePointShp(geoms) : writeShp(shapeType, geoms);
        files.push({ name: base + '.shp', data: shp }, { name: base + '.shx', data: shx },
          { name: base + '.dbf', data: writeDbf(fields, rows) }, { name: base + '.prj', data: new TextEncoder().encode(PRJ_WGS84) });
      };
      const pre = results.source === 'osm' ? 'osm' : 'nhd';
      add(pre + '_streams', 3, results.lines.map((l) => l.latlngs.map((p) => p.map(([la, ln]) => [ln, la]))), NHD_LINE_FIELDS, results.lines.map(nhdLineRow));
      add(pre + '_water', 5, results.areas.map((a) => a.latlngs.map((r) => shapefileRing(r.map(([la, ln]) => [ln, la])))), NHD_AREA_FIELDS, results.areas.map(nhdAreaRow));
      const NWI_FIELDS = [{ name: 'ID', type: 'N', len: 8 }, { name: 'TYPE', type: 'C', len: 40 }, { name: 'CODE', type: 'C', len: 20 }, { name: 'ACRES', type: 'N', len: 12, dec: 2 }];
      if ((results.wetlands || []).length) add('nwi_wetlands', 5, results.wetlands.map((w) => w.latlngs.map((r) => shapefileRing(r.map(([la, ln]) => [ln, la])))), NWI_FIELDS, results.wetlands.map((w) => [w.id, w.type, w.code, w.acres]));
      add('stream_ends', 1, results.points.map((p) => [p.lng, p.lat]), NHD_POINT_FIELDS, results.points.map(nhdPointRow));
      files.push({ name: 'README.txt', data: new TextEncoder().encode(nhdReadme()) });
      return zip(files);
    }
    function exportShapefiles() {
      if (!results) return;
      if (results.mode === 'nhd') { download(`water-scan-${results.source === 'osm' ? 'openstreetmap' : 'national-map'}-${stamp()}.zip`, nhdShapefiles(), 'application/zip'); return; }
      download(`water-scan-${stamp()}.zip`, shapefileZip(results.lines, results.areas, readme()), 'application/zip');
    }
    function exportGeoJson() {
      if (!results) return;
      if (results.mode === 'nhd') {
        const props = (fields, row) => Object.fromEntries(fields.map((f, i) => [f.name.toLowerCase(), row[i]]));
        const features = results.lines.map((l) => ({ type: 'Feature', geometry: { type: 'MultiLineString', coordinates: l.latlngs.map((p) => p.map(([la, ln]) => [ln, la])) }, properties: Object.assign({ layer: 'stream' }, props(NHD_LINE_FIELDS, nhdLineRow(l))) }))
          .concat(results.areas.map((a) => ({ type: 'Feature', geometry: { type: 'Polygon', coordinates: a.latlngs.map((r) => shapefileRing(r.map(([la, ln]) => [ln, la])).reverse()) }, properties: Object.assign({ layer: 'water' }, props(NHD_AREA_FIELDS, nhdAreaRow(a))) })))
          .concat(results.points.map((p) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [p.lng, p.lat] }, properties: Object.assign({ layer: 'stream_end' }, props(NHD_POINT_FIELDS, nhdPointRow(p))) })))
          .concat((results.wetlands || []).map((w) => ({ type: 'Feature', geometry: { type: 'Polygon', coordinates: w.latlngs.map((r) => shapefileRing(r.map(([la, ln]) => [ln, la])).reverse()) }, properties: { layer: 'wetland', id: w.id, type: w.type, code: w.code, acres: w.acres } })));
        const src = results.source === 'osm' ? 'OpenStreetMap (c) OpenStreetMap contributors, ODbL' : 'USGS National Hydrography Dataset (The National Map)';
        download(`water-scan-${results.source === 'osm' ? 'openstreetmap' : 'national-map'}-${stamp()}.geojson`, JSON.stringify({ type: 'FeatureCollection', features, source: src + '; wetlands: USFWS National Wetlands Inventory' }), 'application/geo+json');
        return;
      }
      const props = (fields, row) => Object.fromEntries(fields.map((f, i) => [f.name.toLowerCase(), row[i]]));
      const features = results.lines.map((l) => ({ type: 'Feature', geometry: { type: 'LineString', coordinates: l.latlngs.map(([la, ln]) => [ln, la]) }, properties: props(LINE_FIELDS, lineRow(l)) }))
        .concat(results.areas.map((a) => {
          const ring = shapefileRing(a.latlngs.map(([la, ln]) => [ln, la])).reverse();   // GeoJSON: anticlockwise outer rings
          return { type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] }, properties: props(AREA_FIELDS, areaRow(a)) };
        }));
      download(`water-scan-${stamp()}.geojson`, JSON.stringify({ type: 'FeatureCollection', features }), 'application/geo+json');
    }

    const control = new Control();
    map.addControl(control);
    map.on('click', hideMenu);
    return { control, clear: clearResults, results: () => results, water3D };
  }

  window.WaterScan = { attachControl, analyze: analyzeWater, shapefileZip, writeShp, writeDbf, zip, crc32, shapefileRing, STREAM_SIZES };
})();
