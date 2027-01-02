// A cave picker: a search box and a dropdown of the caves in the database.
// Typing an ID, a name or a county narrows the dropdown; one match is picked
// for you. Used where a map upload must say which cave it goes with (Cave
// Maps tab and the map georeferencer).
//
//   const picker = FCSCavePicker.mount(boxElement, { onChange(id) {}, autoPick, placeholder, prompt });
//   (autoPick: false = never pick for the person, even with one match)
//   picker.value()  -> the picked cave's ID, or ''
//   picker.set(id)  /  picker.flag(message)  (shows a problem under it)
(function () {
  let caves = null, loading = null;
  const squash = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim();
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function load() {
    if (caves) return Promise.resolve(caves);
    if (!loading) {
      const token = sessionStorage.getItem('sessionToken');
      loading = fetch('/api/caves/names', token ? { headers: { Authorization: 'Bearer ' + token } } : {})
        .then((r) => (r.ok ? r.json() : []))
        .catch(() => [])
        .then((list) => {
          caves = (Array.isArray(list) ? list : []).map((c) => ({ ...c, key: squash(`${c.id} ${c.name} ${c.county}`) }));
          loading = null;
          return caves;
        });
    }
    return loading;
  }
  const label = (c) => `${c.id} — ${c.name || '(no name)'}${c.county ? ` (${c.county})` : ''}`;

  function addStyles() {
    if (document.getElementById('cave-picker-css')) return;
    const st = document.createElement('style');
    st.id = 'cave-picker-css';
    st.textContent = `
      .cave-picker { display: flex; flex-direction: column; gap: 6px; max-width: 520px; padding: 6px; border: 2px solid transparent; border-radius: 6px; }
      .cave-picker input, .cave-picker select { width: 100%; box-sizing: border-box; padding: 8px; font-size: 15px; border: 1px solid #94a3b8; border-radius: 4px; background: #fff; color: #111; }
      .cave-picker.needs-cave { border-color: #dc2626; background: rgba(220, 38, 38, .06); }
      .cave-picker-note { font-size: 13px; min-height: 1em; color: #64748b; }
      .cave-picker-note.ok { color: #15803d; font-weight: 600; }
      .cave-picker-note.bad { color: #dc2626; font-weight: 600; }`;
    document.head.appendChild(st);
  }

  function mount(box, opts) {
    opts = opts || {};
    if (!box) return null;
    addStyles();
    if (box._cavePicker) return box._cavePicker;
    box.classList.add('cave-picker');
    box.innerHTML = `
      <input type="search" class="cave-picker-search" placeholder="${esc(opts.placeholder || 'Search caves by ID, name or county')}" autocomplete="off" maxlength="120" aria-label="Search caves">
      <select class="cave-picker-select" aria-label="Cave this map goes with"><option value="">Loading caves…</option></select>
      <div class="cave-picker-note" aria-live="polite"></div>`;
    const search = box.querySelector('.cave-picker-search');
    const sel = box.querySelector('.cave-picker-select');
    const note = box.querySelector('.cave-picker-note');
    const MAX = 400; // options shown at once (the rest by searching)

    function showNote() {
      const c = caves && caves.find((x) => x.id === sel.value);
      note.className = 'cave-picker-note' + (c ? ' ok' : '');
      note.textContent = c ? `✓ Pairs with ${label(c)}` : '';
    }
    function fill() {
      if (!caves) return;
      const keep = sel.value;
      const words = squash(search.value).split(' ').filter(Boolean);
      const hits = words.length ? caves.filter((c) => words.every((w) => c.key.includes(w))) : caves;
      if (!caves.length) {
        sel.innerHTML = '<option value="">No caves could be loaded — reload the page</option>';
      } else {
        const head = hits.length
          ? `— ${opts.prompt || 'Pick the cave'} (${hits.length === caves.length ? `${caves.length} caves` : `${hits.length} of ${caves.length}`}) —`
          : '— No cave matches that search —';
        const shown = hits.slice(0, MAX);
        if (keep && !shown.some((c) => c.id === keep)) { const k = caves.find((c) => c.id === keep); if (k) shown.unshift(k); }
        sel.innerHTML = `<option value="">${esc(head)}</option>`
          + shown.map((c) => `<option value="${esc(c.id)}">${esc(label(c))}</option>`).join('')
          + (hits.length > MAX ? `<option value="" disabled>…${hits.length - MAX} more: type more of the name</option>` : '');
        if (keep && shown.some((c) => c.id === keep)) sel.value = keep;
        else if (hits.length === 1 && opts.autoPick !== false) sel.value = hits[0].id;
      }
      showNote();
      changed();
    }
    let last = null;
    function changed() {
      if (sel.value !== last) { last = sel.value; box.classList.remove('needs-cave'); if (opts.onChange) opts.onChange(sel.value); }
    }
    search.addEventListener('input', fill);
    sel.addEventListener('change', () => { showNote(); changed(); });
    load().then(fill);

    const api = {
      value: () => sel.value,
      ready: () => load(),
      cave: () => (caves && caves.find((c) => c.id === sel.value)) || null,
      set(id) {
        const want = String(id || '').trim().toUpperCase();
        load().then(() => {
          const c = caves.find((x) => x.id.toUpperCase() === want);
          if (!c) return;
          search.value = '';
          fill();
          if (![...sel.options].some((o) => o.value === c.id)) sel.insertAdjacentHTML('beforeend', `<option value="${esc(c.id)}">${esc(label(c))}</option>`);
          sel.value = c.id;
          showNote(); changed();
        });
      },
      // a problem shown under the picker, which is also outlined and focused
      flag(msg) {
        box.classList.add('needs-cave');
        note.className = 'cave-picker-note bad';
        note.textContent = msg || 'Pick the cave this map goes with first.';
        search.focus();
        box.scrollIntoView({ behavior: 'smooth', block: 'center' });
      },
    };
    box._cavePicker = api;
    return api;
  }

  window.FCSCavePicker = { mount, load };
})();
