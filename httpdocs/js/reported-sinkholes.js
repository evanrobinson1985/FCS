// "Reported sinkholes" map layer: Florida's Subsidence Incident Reports
// (FDEP / Florida Geological Survey), from /api/subsidence-reports.
//
// Red: a geologist confirmed it was a sinkhole. Grey: confirmed it was
// not. Amber: never checked, which is most of them. Reports located only
// roughly (to a section or township) are drawn faint with a dashed edge.
(function () {
  'use strict';

  const COLORS = { Y: '#c0262d', N: '#7a7f87', U: '#e08a1e' };
  const LABELS = {
    Y: 'Confirmed sinkhole',
    N: 'Checked: not a sinkhole',
    U: 'Reported, not verified',
  };

  // Where the reports come from, cited on every popup, on the map and in exports
  const SOURCE = {
    name: 'Florida Department of Environmental Protection, Florida Geological Survey: Subsidence Incident Reports',
    short: 'FDEP Florida Geological Survey, Subsidence Incident Reports',
    about: 'https://floridadep.gov/fgs/sinkholes/content/subsidence-incident-reports',
    limits: 'https://floridadep.gov/fgs/sinkholes/content/sirs-disclaimer',
  };
  const ATTRIBUTION = 'Sinkhole reports: <a href="' + SOURCE.about + '" target="_blank" rel="noopener noreferrer">FDEP Florida Geological Survey</a>';
  let fetchedAt = null;   // when this site last downloaded them from FDEP

  let getMap = () => null;
  let layer = null;       // L.layerGroup of the markers
  let reports = null;     // the downloaded list
  let loading = null;
  let on = false;
  let confirmedOnly = false;
  let renderer = null;

  function statusEl() { return document.getElementById('reported-sinkholes-status'); }
  function setStatus(text) { const el = statusEl(); if (el) el.textContent = text || ''; }

  function load() {
    if (reports) return Promise.resolve(reports);
    if (!loading) {
      setStatus('Loading reports…');
      loading = fetch('/api/subsidence-reports', {
        headers: { 'Authorization': 'Bearer ' + sessionStorage.getItem('sessionToken') },
      })
        .then((r) => r.json().then((body) => {
          if (!r.ok) throw new Error(body && body.error || 'Could not load the reports.');
          reports = Array.isArray(body.reports) ? body.reports : [];
          fetchedAt = body.fetchedAt || null;
          return reports;
        }))
        .finally(() => { loading = null; });
    }
    return loading;
  }

  function size(r) {
    const parts = [];
    if (r.lengthFt || r.widthFt) parts.push((r.lengthFt || '?') + ' × ' + (r.widthFt || '?') + ' ft across');
    if (r.depthFt) parts.push(r.depthFt + ' ft deep');
    return parts.join(', ');
  }

  // The field notes from the report, fetched when its popup first opens
  const notesCache = new Map();
  function fieldNotes(r) {
    const wrap = document.createElement('div');
    wrap.className = 'reported-sinkhole-notes';
    const h = document.createElement('strong');
    h.textContent = 'Field notes:';
    wrap.appendChild(h);
    const body = document.createElement('div');
    body.textContent = 'Loading…';
    wrap.appendChild(body);
    if (!notesCache.has(r.ref)) {
      notesCache.set(r.ref, fetch('/api/subsidence-reports/notes?ref=' + encodeURIComponent(r.ref), {
        headers: { 'Authorization': 'Bearer ' + sessionStorage.getItem('sessionToken') },
      }).then((res) => (res.ok ? res.json() : Promise.reject(new Error('HTTP ' + res.status))))
        .catch((err) => { notesCache.delete(r.ref); throw err; }));
    }
    notesCache.get(r.ref).then((d) => {
      const list = d.reports || [];
      const near = (x) => Math.abs(x.lat - r.lat) < 1e-4 && Math.abs(x.lng - r.lng) < 1e-4;
      const mine = list.find(near) || list[0];
      const notes = mine ? mine.notes : [];
      body.textContent = '';
      if (!notes.length) { body.textContent = 'None.'; return; }
      notes.forEach((t) => { const p = document.createElement('p'); p.textContent = t; body.appendChild(p); });
    }).catch(() => { body.textContent = 'Couldn’t load the notes. Close and reopen this to try again.'; });
    return wrap;
  }

  // "Source: ..." with links to FDEP's page about the reports and its notes on their limits
  function citation(r) {
    const p = document.createElement('p');
    p.className = 'reported-sinkhole-source';
    const when = fetchedAt ? new Date(fetchedAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '';
    p.appendChild(document.createTextNode('Source: ' + SOURCE.name + (r && r.ref ? ', report ' + r.ref : '') + (when ? ' (retrieved ' + when + ')' : '') + '. '));
    const link = (text, href) => { const a = document.createElement('a'); a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = text; return a; };
    p.appendChild(link('About the reports', SOURCE.about));
    p.appendChild(document.createTextNode(' · '));
    p.appendChild(link('Limitations', SOURCE.limits));
    return p;
  }

  // Built from DOM nodes, never HTML strings: the text comes from a public
  // service, not from us.
  function popupFor(r) {
    const box = document.createElement('div');
    box.className = 'cave-popup reported-sinkhole-popup';
    const h = document.createElement('h3');
    h.textContent = LABELS[r.verified] || LABELS.U;
    h.style.color = COLORS[r.verified] || COLORS.U;
    box.appendChild(h);
    // the details scroll inside the popup (like a cave's), with the source pinned below
    const body = document.createElement('div');
    body.className = 'cave-popup-content';
    box.appendChild(body);
    const line = (label, value) => {
      if (!value) return;
      const p = document.createElement('p');
      const b = document.createElement('strong');
      b.textContent = label + ': ';
      p.appendChild(b);
      p.appendChild(document.createTextNode(value));
      body.appendChild(p);
    };
    line('Reported', r.date || 'date unknown');
    line('County', r.county ? r.county.charAt(0) + r.county.slice(1).toLowerCase() : '');
    line('Size', size(r));
    line('Repaired', r.repaired && r.repaired !== 'Unknown' ? r.repaired : '');
    line('Shape', r.shape);
    line('Side slope', r.slopeDeg ? r.slopeDeg + '°' + (r.slopeDeg >= 80 ? ' (near-vertical)' : '') : '');
    line('How fast', r.rate);
    line('Water in it', r.water ? r.water + (r.waterDepthFt != null ? ', ' + r.waterDepthFt + ' ft below the ground' : '') : '');
    line('Limestone visible', r.limestone);
    line('Cave visible', r.cave);
    line('Property damage', r.damage);
    line('Soil', r.soil ? r.soil.charAt(0) + r.soil.slice(1).toLowerCase() : '');
    line('Drainage nearby', r.drainage);
    line('Location', r.accuracy);
    line('FDEP report', r.ref);
    if (r.hasNotes) body.appendChild(fieldNotes(r));
    if (r.verified === 'U') {
      const note = document.createElement('p');
      note.className = 'reported-sinkhole-note';
      note.textContent = 'Most reports were never checked by a geologist. Many turn out to be other things, such as settling, leaks or erosion.';
      body.appendChild(note);
    }
    box.appendChild(citation(r));
    return box;
  }

  function draw() {
    const map = getMap();
    if (!map || !reports || typeof L === 'undefined') return;
    // shared with Sink Scan and Water Scan, so their results can't cover these and swallow the clicks
    if (!renderer) renderer = (window.FCSMapCanvas || (window.FCSMapCanvas = L.canvas({ padding: 0.5 })));
    if (!layer) layer = L.layerGroup();
    layer.clearLayers();
    let shown = 0;
    // Unverified first so confirmed reports sit on top.
    const order = { U: 0, N: 1, Y: 2 };
    const list = reports
      .filter((r) => !confirmedOnly || r.verified === 'Y')
      .sort((a, b) => (order[a.verified] || 0) - (order[b.verified] || 0));
    for (const r of list) {
      const color = COLORS[r.verified] || COLORS.U;
      const m = L.circleMarker([r.lat, r.lng], {
        renderer,
        radius: radiusFor(r),
        color: r.verified === 'Y' ? '#ffffff' : color,
        weight: r.verified === 'Y' ? 1.5 : 1,
        dashArray: r.precise ? null : '2 3',
        fillColor: color,
        fillOpacity: r.precise ? 0.85 : 0.35,
        opacity: r.precise ? 1 : 0.6,
      });
      m.bindPopup(() => popupFor(r), { maxWidth: 280 });
      m._report = r;
      layer.addLayer(m);
      shown++;
    }
    if (on && !map.hasLayer(layer)) layer.addTo(map);
    const confirmed = reports.filter((r) => r.verified === 'Y').length;
    if (on) setStatus(confirmedOnly
      ? shown + ' confirmed sinkholes'
      : shown.toLocaleString() + ' reports, ' + confirmed + ' confirmed');
  }

  // dot size, from the cave markers' "Marker Size" slider: three quarters of a cave marker
  // (confirmed sinkholes a little bigger)
  let dotSize = 5;
  const radiusFor = (r) => (r.verified === 'Y' ? dotSize + 1.5 : dotSize);
  function setSize(value) {
    const v = Number(value);
    if (!isFinite(v)) return;
    dotSize = Math.max(2, v * 0.75);
    if (layer) layer.eachLayer((m) => { if (m._report && m.setRadius) m.setRadius(radiusFor(m._report)); });
  }

  function setOn(value) {
    on = !!value;
    const map = getMap();
    if (map && map.attributionControl) {
      if (on) map.attributionControl.addAttribution(ATTRIBUTION); else map.attributionControl.removeAttribution(ATTRIBUTION);
    }
    if (!on) {
      if (layer && map && map.hasLayer(layer)) map.removeLayer(layer);
      setStatus('');
      return;
    }
    load().then(() => { if (on) draw(); }).catch((err) => {
      setStatus(err.message);
      const box = document.getElementById('reported-sinkholes');
      if (box) box.checked = false;
      on = false;
    });
  }

  function init(options) {
    if (options && typeof options.getMap === 'function') getMap = options.getMap;
    const box = document.getElementById('reported-sinkholes');
    const only = document.getElementById('reported-sinkholes-confirmed');
    if (box) {
      box.addEventListener('change', () => setOn(box.checked));
      if (box.checked) setOn(true);
    }
    const slider = document.getElementById('waypoint-size');   // shared with the cave markers
    if (slider) {
      setSize(slider.value);
      slider.addEventListener('input', () => setSize(slider.value));
    }
    if (only) {
      confirmedOnly = only.checked;
      only.addEventListener('change', () => { confirmedOnly = only.checked; if (reports) draw(); });
    }
  }

  window.ReportedSinkholes = { init, setOn, setSize, load, popupFor, size, COLORS, LABELS, SOURCE };
})();
