// Website Management > Fill In Geology From the Map, and Fill In Owner From
// Conservation Lands.
//
// Each asks the server which rock unit (lib/cave-geology.js) or which
// conservation land (lib/cave-land.js) every cave sits on, and what that
// means for the cave's geology code or owner field. Caves with nothing
// entered are ticked; caves the map disagrees with are listed unticked.
// Nothing changes until "Apply", which backs up the cave database first and
// can be undone.
(function () {
  function el(tag, text, style) {
    const e = document.createElement(tag);
    if (text != null) e.textContent = text;
    if (style) e.style.cssText = style;
    return e;
  }
  const caveLabel = (x) => `${x.id}${x.name ? ' - ' + x.name : ''}`;
  const dateOf = (iso) => new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

  function tool(cfg) {
    const out = () => document.getElementById(cfg.resultId);
    const picks = () => [...out().querySelectorAll('.fill-pick:checked')];

    function updateButton() {
      const n = picks().length;
      const b = out().querySelector('.fill-apply');
      if (b) { b.textContent = `Apply to ${n} cave${n === 1 ? '' : 's'}`; b.disabled = !n; }
    }

    function group(box, g) {
      if (!g.rows.length) return;
      const d = document.createElement('details');
      if (g.open) d.open = true;
      d.appendChild(el('summary', `${g.title} (${g.rows.length})`, 'cursor:pointer;font-weight:600;margin-top:8px;'));
      if (g.note) d.appendChild(el('p', g.note, 'margin:4px 0;font-size:0.9em;color:#555;'));
      const ul = el('ul', null, 'max-height:300px;overflow:auto;margin:6px 0;font-size:0.9em;list-style:none;padding-left:4px;');
      if (g.tickable) {
        const bar = el('div', null, 'display:flex;gap:6px;margin:6px 0;');
        const all = el('button', 'Tick all'); all.type = 'button';
        const none = el('button', 'Untick all'); none.type = 'button';
        const setAll = (v) => { ul.querySelectorAll('input').forEach((cb) => { cb.checked = v; }); updateButton(); };
        all.onclick = () => setAll(true);
        none.onclick = () => setAll(false);
        bar.append(all, none);
        d.appendChild(bar);
      }
      for (const r of g.rows) {
        const li = el('li', null, 'margin:3px 0;');
        const text = g.describe(r);
        if (g.tickable) {
          const label = document.createElement('label');
          const cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.className = 'fill-pick';
          cb.checked = !!g.ticked;
          cb.dataset.id = r.id;
          cb.dataset.value = r.suggested || '';
          if (g.asks) cb.dataset.ask = g.asks(r);
          cb.addEventListener('change', updateButton);
          label.append(cb, document.createTextNode(' ' + text));
          li.appendChild(label);
        } else li.textContent = text;
        if (r.nearEdge) li.appendChild(el('span', ' (near a boundary: check it)', 'color:#92400e;'));
        ul.appendChild(li);
      }
      d.appendChild(ul);
      box.appendChild(d);
    }

    function show(r) {
      const box = out();
      box.textContent = '';
      box.appendChild(el('p', `Checked ${cfg.total ? cfg.total(r) : r.rows.length} caves against ${cfg.mapName} (${r.source}, saved ${dateOf(r.savedAt)}). Nothing has been changed yet.`, 'font-weight:600;margin:6px 0;'));
      if (cfg.intro) box.appendChild(el('p', cfg.intro(r), 'margin:4px 0;font-size:0.9em;color:#555;'));
      const groups = cfg.groups(r, (s) => r.rows.filter((x) => x.status === s));
      groups.forEach((g) => group(box, g));
      if (groups.some((g) => g.tickable && g.rows.length)) {
        const b = el('button', ''); b.type = 'button'; b.className = 'btn-primary fill-apply';
        b.style.marginTop = '10px';
        b.onclick = apply;
        box.appendChild(b);
        updateButton();
      }
    }

    async function check() {
      const box = out();
      box.textContent = `Checking every cave against ${cfg.mapName}…`;
      try {
        const res = await fetch(cfg.checkUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        const r = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(r.error || `The server answered ${res.status}.`);
        show(r);
      } catch (e) {
        box.textContent = e.message || 'The check failed.';
      }
    }

    async function apply() {
      const chosen = picks().map((cb) => ({ id: cb.dataset.id, value: cb.dataset.value, ask: cb.dataset.ask }));
      if (!chosen.length) return;
      // caves that already have something different entered: asked about by name
      const replacing = chosen.filter((c) => c.ask);
      if (replacing.length) {
        const shown = replacing.slice(0, 15).map((c) => '• ' + c.ask).join('\n') + (replacing.length > 15 ? `\n…and ${replacing.length - 15} more` : '');
        if (!confirm(`${replacing.length} of these caves ${replacing.length === 1 ? 'already has' : 'already have'} a different ${cfg.askWhat || cfg.field} entered than the map shows. Change ${replacing.length === 1 ? 'it' : 'them'}?\n\n${shown}\n\nPress Cancel to go back and untick any you want to keep.`)) return;
      }
      if (!confirm(`Set the ${cfg.field} of ${chosen.length} cave${chosen.length === 1 ? '' : 's'} from ${cfg.mapName}? A backup is made first, and it can be undone.`)) return;
      const b = out().querySelector('.fill-apply');
      b.disabled = true;
      try {
        const res = await fetch(cfg.applyUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cfg.body(chosen)) });
        const r = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(r.error || `The server answered ${res.status}.`);
        const box = out();
        box.textContent = '';
        box.appendChild(el('p', `Done: ${cfg.field} set for ${r.changed} cave${r.changed === 1 ? '' : 's'} from ${cfg.mapName}.`, 'font-weight:600;color:#1f5d27;margin:6px 0;'));
        if (r.undoTo && typeof window.undoCaveDatabaseChange === 'function') {
          const u = el('button', 'Undo this'); u.type = 'button'; u.className = 'btn-danger';
          u.onclick = async () => {
            u.disabled = true;
            const at = r.undoTo.replace(/^cave-database\.|\.json$/g, '').replace(/T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/, 'T$1:$2:$3.$4Z');
            const done = await window.undoCaveDatabaseChange(r.undoTo, at, () => {
              u.replaceWith(el('p', `Undone: the ${cfg.field} entries were put back as they were.`, 'font-weight:600;color:#1f5d27;'));
              if (typeof window.loadCaveHistory === 'function') window.loadCaveHistory();
            });
            if (!done) u.disabled = false;
          };
          box.appendChild(u);
        }
        if (typeof window.loadCaveHistory === 'function') window.loadCaveHistory();
      } catch (e) {
        b.disabled = false;
        alert(e.message || 'Saving failed.');
      }
    }
    return check;
  }

  window.checkCaveGeology = tool({
    resultId: 'geology-fill-result', field: 'geology', mapName: 'the geology map',
    checkUrl: '/api/caves/geology-check', applyUrl: '/api/caves/geology-apply',
    body: (chosen) => ({ changes: chosen.map((c) => ({ id: c.id, geology: c.value })) }),
    groups: (r, by) => {
      const codes = r.codes || {};
      const codeName = (c) => (c ? `${c} (${codes[c] || 'unknown code'})` : 'none');
      return [
        { title: 'No geology entered: the map suggests a code', rows: by('fill'), open: true, tickable: true, ticked: true,
          describe: (x) => `${caveLabel(x)}: ${x.unit} → ${codeName(x.suggested)}` },
        { title: 'Different geology entered than the map shows: change these?', rows: by('differs'), open: true, tickable: true, ticked: false,
          note: 'Tick each cave you want changed to the map\'s code. The entered code may come from a visit, and the map shows only the rock near the surface, so none are changed unless ticked.',
          asks: (x) => `${x.id}${x.name ? ' - ' + x.name : ''}: ${x.current} → ${x.suggested}`,
          describe: (x) => `${caveLabel(x)}: change ${codeName(x.current)} to ${codeName(x.suggested)}? (map shows ${x.unit})` },
        { title: 'The map agrees', rows: by('same'), describe: (x) => `${caveLabel(x)}: ${codeName(x.current)}` },
        { title: 'The map\'s rock unit has no code', rows: by('noCode'),
          note: 'These sit on sands, residuum or a unit the database has no code for (such as the Avon Park or St. Marks Formation, or the mixed Suwannee-Marianna unit), so nothing is suggested.',
          describe: (x) => `${caveLabel(x)}: ${x.unit}${x.age ? ' (' + x.age.toLowerCase() + ')' : ''}${x.current ? ', entered ' + codeName(x.current) : ''}` },
        { title: 'Outside the geology map', rows: by('unmapped'), describe: caveLabel },
        { title: 'No coordinates', rows: by('noLocation'), describe: caveLabel },
      ];
    },
  });

  // "→ entry status G (Government owned)", where it changes
  const statusNote = (x) => (x.statusTo ? `; entry status ${x.entryStatus || 'none'} → ${x.statusTo} (Government owned)` : '')
    + (x.websiteTo ? `; website ${x.websiteTo}` : '');
  window.checkCaveOwners = tool({
    resultId: 'owner-fill-result', field: 'owner, entry status and website', mapName: 'the conservation lands map',
    checkUrl: '/api/caves/owner-check', applyUrl: '/api/caves/owner-apply',
    body: (chosen) => ({ ids: chosen.map((c) => c.id) }),
    groups: (r, by) => [
      { title: 'On conservation land: owner missing or only "State", "Federal"..., or entry status to set', rows: by('fill'), open: true, tickable: true, ticked: true,
        note: 'A cave on federal, state or local conservation land gets entry status G (Government owned) when it has none or has P (Private property). Other codes, like K (government park), L (locked) or W (waiver), are kept.',
        describe: (x) => `${caveLabel(x)}: ${x.ownerSame ? 'owner already right' : (x.current ? '"' + x.current + '" → ' : '') + x.suggested}${statusNote(x)}` },
      { title: 'Different owner entered than the map shows: change these?', rows: by('differs'), open: true, tickable: true, ticked: false,
        note: 'Tick each cave you want changed. The entered owner may be more exact (a private inholding, or a lease), so none are changed unless ticked.',
        asks: (x) => `${x.id}${x.name ? ' - ' + x.name : ''}: "${x.current}" → ${x.suggested}`,
        describe: (x) => `${caveLabel(x)}: entered "${x.current}", map shows ${x.suggested}${statusNote(x)}` },
      { title: 'Already names the land', rows: by('same'), describe: (x) => `${caveLabel(x)}: ${x.current}` },
      { title: 'Not on any mapped conservation land', rows: by('outside'),
        note: 'Probably private land, but the map can\'t say who owns it, so nothing is filled in.',
        describe: (x) => `${caveLabel(x)}${x.current ? ': ' + x.current : ': no owner entered'}` },
      { title: 'No coordinates', rows: by('noLocation'), describe: caveLabel },
    ],
  });

  // Find Commercial Caves (OpenStreetMap businesses: lib/cave-commercial.js)
  const where = (x) => (x.inside ? 'on its property' : `${x.metres} m away`);
  const commercialNote = (x) => (x.statusTo ? `; entry status ${x.entryStatus || 'none'} → C (Commercial)` : '')
    + (x.websiteTo ? `; website ${x.websiteTo}` : '');
  window.checkCommercialCaves = tool({
    resultId: 'commercial-fill-result', field: 'entry status and website', mapName: 'OpenStreetMap\'s businesses',
    checkUrl: '/api/caves/commercial-check', applyUrl: '/api/caves/commercial-apply',
    body: (chosen) => ({ ids: chosen.map((c) => c.id) }),
    total: (r) => r.rows.length + r.notNear + r.noLocation,
    intro: (r) => `${r.places} businesses found in Florida. ${r.notNear} caves aren't at any of them${r.noLocation ? `, and ${r.noLocation} have no coordinates` : ''}.` +
      (r.checkedLands ? '' : ' (The conservation lands map couldn\'t be loaded, so caves on government land weren\'t left out: check those.)'),
    askWhat: 'entry status',
    groups: (r, by) => [
      { title: 'On the survey\'s list of commercially owned caves: set C (Commercial)', rows: by('known'), open: true, tickable: true, ticked: true,
        note: 'Devil\'s Den, Blue Grotto, Ginnie Springs (with the Devil\'s Eye and Ear system) and Paradise Springs, matched by county and cave name. These become C whatever entry status is entered.',
        describe: (x) => `${caveLabel(x)}: ${x.place}${x.statusTo ? `; entry status ${x.entryStatus || 'none'} → C (Commercial)` : ''}${x.websiteTo ? '; website ' + x.websiteTo : ''}` },
      { title: 'At a business: set entry status C (Commercial)', rows: by('fill'), open: true, tickable: true, ticked: true,
        note: 'Their entry status is empty or P (Private property), or already C with no website yet. OpenStreetMap is mapped by volunteers, so check the business is really the cave\'s owner before applying.',
        describe: (x) => `${caveLabel(x)}: ${x.place} (${x.kind}, ${where(x)})${commercialNote(x)}` },
      { title: 'At a business, but another entry status is entered: change to C?', rows: by('differs'), open: true, tickable: true, ticked: false,
        note: 'Tick each cave you want changed to C (Commercial). None are changed unless ticked.',
        asks: (x) => `${x.id}${x.name ? ' - ' + x.name : ''}: ${x.entryStatus} → C (at ${x.place})`,
        describe: (x) => `${caveLabel(x)}: change ${x.entryStatus} to C? At ${x.place} (${x.kind}, ${where(x)})${x.websiteTo ? '; website ' + x.websiteTo : ''}` },
      { title: 'Already C (Commercial)', rows: by('same'), describe: (x) => `${caveLabel(x)}: ${x.place}` },
      { title: 'At a business, but on government conservation land: left alone', rows: by('government'),
        note: 'For example a concession in a state park. The conservation lands tool handles these.',
        describe: (x) => `${caveLabel(x)}: ${x.place}, on ${x.land}` },
    ],
  });
})();
