// portal.html: the Narratives tab.
// Moved out of the page so the security policy can refuse scripts
// written inside pages (script-src without 'unsafe-inline').
// Loaded without ?v= on purpose: browsers check it for changes on each
// visit, so an edit never needs a version bump.
// Populate dropdown
let cavesWithNarratives = new Set(); // Store cave IDs that have narratives
let showOnlyNarrativeCaves = true;   // on by default - matches the checkbox's initial "checked" state

// Populate dropdown with proper event listener handling
function populateNarrativeDropdown(filter = "") {
  const select = document.getElementById('narrative-cave-select');
  select.innerHTML = '<option value="">-- Select a cave --</option>';
  
  const normalizedFilter = filter.toLowerCase();
  const previous = select.dataset.selected || '';

  caveDataStore.forEach(cave => {
    // If "show only narratives" is enabled, skip caves without narratives
    if (showOnlyNarrativeCaves && !cavesWithNarratives.has(cave.id)) {
      return;
    }
    
    const label = `${cave.id} – ${cave.name}`;
    if (!filter || label.toLowerCase().includes(normalizedFilter)) {
      const opt = document.createElement('option');
      opt.value = cave.id;
      opt.textContent = label;
      select.appendChild(opt);
    }
  });
  // keep the cave that was picked - even if the list is narrowed so it
  // wouldn't be in it (no narratives yet, or a search for something else)
  if (previous && !select.querySelector(`option[value="${CSS.escape(previous)}"]`)) {
    const cave = caveDataStore.find((c) => c.id === previous);
    if (cave) {
      const opt = document.createElement('option');
      opt.value = cave.id;
      opt.textContent = `${cave.id} – ${cave.name}`;
      select.insertBefore(opt, select.options[1] || null);
    }
  }
  if (previous && select.querySelector(`option[value="${CSS.escape(previous)}"]`)) select.value = previous;
}

// The cave picked on the Narrative tab, remembered for this browser tab so
// it's still there after visiting the map (or reloading the page)
const NARRATIVE_CAVE_KEY = 'fcs-narrative-cave';
function rememberedNarrativeCave() {
  try { return sessionStorage.getItem(NARRATIVE_CAVE_KEY) || ''; } catch { return ''; }
}
// Shows the picked cave again when the Narrative tab is opened, if it isn't
// already showing
function restoreNarrativeCave() {
  const select = document.getElementById('narrative-cave-select');
  if (!select) return;
  if (!select.dataset.selected) {
    const saved = rememberedNarrativeCave();
    if (!saved || !caveDataStore.some((c) => c.id === saved)) return;
    select.dataset.selected = saved;
    const search = document.getElementById('narrative-search');
    populateNarrativeDropdown(search ? search.value.trim() : '');
  }
  const shown = document.getElementById('narrative-editor-section').style.display !== 'none' &&
    document.getElementById('narrative-cave-id-name').dataset.caveId === select.dataset.selected;
  if (select.value && !shown) loadNarrativeEditor();
  else document.getElementById('narrative-goto-map').hidden = !select.value;
}

function goToNarrativeCaveOnMap() {
  const caveId = document.getElementById('narrative-cave-select').value;
  const cave = caveDataStore.find((c) => c.id === caveId);
  if (!cave) return;
  const lat = parseFloat(cave.lat ?? cave.latitude);
  const lng = parseFloat(cave.lng ?? cave.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) { alert('This cave has no coordinates, so it can\'t be shown on the map.'); return; }
  document.querySelector('[data-tab="map-tab"]').click();
  focusOnCave(caveId, lat, lng);
}

async function loadCavesWithNarratives() {
  try {
    const response = await fetch('/get-caves-with-narratives');
    if (response.ok) {
      const caveIds = await parseJsonResponse(response);
      cavesWithNarratives = new Set(caveIds);
      console.log(`Found ${cavesWithNarratives.size} caves with narratives`);
    } else {
      console.log(`Caves-with-narratives not available yet (HTTP ${response.status})`);
    }
  } catch (error) {
    console.error('Error loading caves with narratives:', error.message);
  }
}

async function loadNarrativeEditor() {
  const caveId = document.getElementById('narrative-cave-select').value;
  document.getElementById('narrative-cave-select').dataset.selected = caveId;
  try { if (caveId) sessionStorage.setItem(NARRATIVE_CAVE_KEY, caveId); else sessionStorage.removeItem(NARRATIVE_CAVE_KEY); } catch { /* private mode */ }
  document.getElementById('narrative-goto-map').hidden = !caveId;
  if (!caveId) { document.getElementById('narrative-editor-section').style.display = 'none'; return; }

  // "ID – Name", as the dropdown shows it
  const heading = document.getElementById('narrative-cave-id-name');
  const headCave = caveDataStore.find((c) => c.id === caveId);
  heading.dataset.caveId = caveId;
  heading.innerText = headCave && headCave.name ? `${caveId} – ${headCave.name}` : caveId;
  document.getElementById('narrative-editor-section').style.display = 'block';

  const viewer = document.getElementById('narrative-view-all');
  viewer.innerHTML = '<em>Loading narratives...</em>';

  try {
    console.log("Loading narratives for cave:", caveId);
    
    const response = await fetch(`/get-narrative?id=${caveId}`);
    console.log("Response status:", response.status);
    
    let narratives = [];
    if (response.ok) {
      narratives = await response.json();
      console.log("Loaded narratives:", narratives);
      console.log("Number of narratives:", narratives.length);
    }

    viewer.innerHTML = ''; // Clear existing content
    
    const currentUser = localStorage.getItem('username') || 'Anonymous';

    // 1. YOUR NARRATIVE SECTION (always shown first)
    const yourNarrativeSection = document.createElement('div');
    yourNarrativeSection.innerHTML = `
      <h4 style="margin-bottom: 15px; color: #2a4d69;">Your Narrative</h4>
      <div style="background: white; padding: 20px; border: 1px solid #ddd; border-radius: 8px; margin-bottom: 30px;">
        <div id="quill-toolbar-dynamic" style="margin-bottom: 10px;">
          <span class="ql-formats">
            <select class="ql-header">
              <option value="1">Heading 1</option>
              <option value="2">Heading 2</option>
              <option value="3">Heading 3</option>
              <option selected>Normal</option>
            </select>
          </span>
          <span class="ql-formats">
            <button class="ql-bold"></button>
            <button class="ql-italic"></button>
            <button class="ql-underline"></button>
            <button class="ql-strike"></button>
          </span>
          <span class="ql-formats">
            <select class="ql-color"></select>
            <select class="ql-background"></select>
          </span>
          <span class="ql-formats">
            <button class="ql-list" value="ordered"></button>
            <button class="ql-list" value="bullet"></button>
            <button class="ql-indent" value="-1"></button>
            <button class="ql-indent" value="+1"></button>
          </span>
          <span class="ql-formats">
            <button class="ql-link"></button>
          </span>
          <span class="ql-formats">
            <button class="ql-clean"></button>
          </span>
        </div>
        <div id="quill-editor-dynamic" style="height: 300px; background: white; border: 1px solid #ccc; border-radius: 4px;"></div>
        <input type="file" id="narrative-image-upload-dynamic" accept="image/*" multiple style="margin-top: 15px;">
        <small style="display: block; color: #555; margin-top: 4px;">Photos only. Have a video? Upload it to YouTube, then paste its link into your narrative.</small>
        <div id="narrative-image-container-dynamic" style="margin-top: 10px;"></div>
        <button class="btn-success" style="margin-top: 15px; padding: 10px 20px;" data-click="saveNarrativeToServer()">Save Your Narrative</button>
      </div>
    `;
    viewer.appendChild(yourNarrativeSection);

    // Initialize the enhanced Quill editor
    setTimeout(() => {
      // Properly cleanup existing Quill instance
      if (window.dynamicQuill) {
        try {
          window.dynamicQuill.disable();
          window.dynamicQuill = null;
        } catch (e) {
          console.log("Error cleaning up Quill instance:", e);
        }
      }
      
      // Clear the container before creating new instance
      const editorContainer = document.getElementById('quill-editor-dynamic');
      if (editorContainer) {
        editorContainer.innerHTML = '';
      }
      
      window.dynamicQuill = new Quill('#quill-editor-dynamic', {
        modules: {
          toolbar: '#quill-toolbar-dynamic',
          imageResize: window.ImageResize ? {
            modules: [ 'Resize', 'DisplaySize', 'Toolbar' ]
          } : false
        },
        theme: 'snow',
        placeholder: 'Enter your cave narrative, trip reports, notes, etc...'
      });

      // Always start with blank editor
      window.dynamicQuill.setContents([]);
      isEditingExistingNarrative = false;
      
      // Set up image upload handling
      setupImageUploadForDynamicEditor();
      
    }, 100);

    // The cave's paired maps go first in the photos (of the newest narrative)
    let pairedMaps = [];
    try {
      const pm = await fetch(`/api/caves/${encodeURIComponent(caveId)}/paired-maps`, { cache: 'no-store' });
      if (pm.ok) pairedMaps = (await pm.json()).maps || [];
    } catch { pairedMaps = []; }
    if (document.getElementById('narrative-cave-select').value !== caveId) return; // another cave was picked meanwhile
    // Runs fn once el is on screen (so a long strip of maps doesn't load
    // every PDF at once)
    const whenVisible = (el, fn) => {
      if (!('IntersectionObserver' in window)) { setTimeout(fn, 0); return; }
      const io = new IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting)) { io.disconnect(); fn(); }
      }, { rootMargin: '200px' });
      io.observe(el);
    };
    // A paired PDF map: one page is drawn in its tile (and tapped, shown
    // big); more pages say how many and open in a new tab, as before.
    const showPdfMapPreview = async (open, m) => {
      try {
        const pdfjs = await loadPdfJs();
        const doc = await pdfjs.getDocument({ data: await fetchMapBytes(m.url) }).promise;
        if (doc.numPages !== 1) {
          const label = open.querySelector('span:last-child');
          if (label) label.textContent = `Open map (PDF, ${doc.numPages} pages)`;
          doc.destroy();
          return;
        }
        const page = await doc.getPage(1);
        const thumb = await renderPdfPage(page, 500);
        thumb.style.cssText = 'width: 100%; height: 150px; object-fit: contain; display: block; border-radius: 2px; background: #fff;';
        open.innerHTML = '';
        open.style.padding = '0';
        open.style.overflow = 'hidden';
        open.style.background = '#fff';
        open.appendChild(thumb);
        open.title = 'Tap to see the map full size';
        open.addEventListener('click', async (ev) => {
          ev.preventDefault();
          const modal = document.createElement('div');
          modal.style.cssText = 'position: fixed; inset: 0; background: rgba(0,0,0,0.85); display: flex; flex-direction: column; justify-content: center; align-items: center; z-index: 1000; cursor: pointer; gap: 10px;';
          modal.innerHTML = '<div style="color: #fff;">Loading the map…</div>';
          modal.onclick = (e) => { if (e.target.tagName !== 'A') modal.remove(); };
          document.body.appendChild(modal);
          try {
            const big = await renderPdfPage(page, Math.min(2400, Math.round(window.innerWidth * (window.devicePixelRatio || 1) * 1.5)));
            big.style.cssText = 'max-width: 95%; max-height: 88%; border-radius: 8px; background: #fff; object-fit: contain;';
            const link = document.createElement('a');
            link.href = open.href; link.target = '_blank'; link.rel = 'noopener';
            link.textContent = 'Open the PDF (zoom in on it there)';
            link.style.cssText = 'color: #fff; font-weight: 600;';
            modal.innerHTML = '';
            modal.append(big, link);
          } catch (err) {
            modal.innerHTML = '<div style="color: #fff;">The map couldn\'t be shown. Tap to close.</div>';
          }
        });
      } catch (err) {
        console.warn('No preview for map', m.filename, err);
      }
    };
    const pairedMapTile = (m) => {
      const url = withAuthToken(m.url);
      const tile = document.createElement('div');
      tile.style.cssText = 'flex: 0 0 auto; width: 250px; max-width: 100%; position: relative;';
      const badge = document.createElement('span');
      badge.textContent = '🗺 Cave map';
      badge.style.cssText = 'position: absolute; top: 5px; left: 5px; z-index: 10; background: rgba(42,77,105,0.92); color: #fff; font-size: 12px; padding: 2px 8px; border-radius: 10px;';
      tile.appendChild(badge);
      const caption = document.createElement('div');
      caption.textContent = m.name;
      caption.title = m.filename;
      caption.style.cssText = 'font-size: 12px; color: #555; margin-top: 4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;';
      if (/\.(gif|jpe?g|jfif|png|bmp|webp)$/i.test(m.filename)) {
        const im = document.createElement('img');
        im.src = url; im.alt = m.name;
        im.style.cssText = 'width: 100%; height: 150px; object-fit: cover; border: 2px solid #2a4d69; border-radius: 4px; cursor: pointer; background: #fff;';
        im.onclick = () => {
          const modal = document.createElement('div');
          modal.style.cssText = 'position: fixed; inset: 0; background: rgba(0,0,0,0.8); display: flex; justify-content: center; align-items: center; z-index: 1000; cursor: pointer;';
          const big = document.createElement('img');
          big.src = url; big.style.cssText = 'max-width: 95%; max-height: 95%; border-radius: 8px; background: #fff;';
          modal.appendChild(big);
          modal.onclick = () => modal.remove();
          document.body.appendChild(modal);
        };
        tile.appendChild(im);
      } else {
        // a PDF or TIFF map: opened in its own tab (PDFs show there)
        const open = document.createElement('a');
        open.href = url; open.target = '_blank'; open.rel = 'noopener';
        open.style.cssText = 'display: flex; flex-direction: column; align-items: center; justify-content: center; height: 150px; border: 2px solid #2a4d69; border-radius: 4px; background: #eef4f8; color: #2a4d69; text-decoration: none; font-weight: 600; gap: 6px;';
        open.innerHTML = `<span style="font-size: 36px;">🗺</span><span>Open map (${escapeStatsHtml((m.filename.split('.').pop() || '').toUpperCase())})</span>`;
        tile.appendChild(open);        // a one-page PDF shows the map itself (drawn once it scrolls into view)
        if (/\.pdf$/i.test(m.filename)) whenVisible(open, () => showPdfMapPreview(open, m));
      }
      tile.appendChild(caption);
      // Webmasters: rename or delete the map file itself, right here
      if (window.FCSRole && FCSRole.get() === 'webmaster') {
        const key = `scan:${m.filename}`;
        const row = document.createElement('div');
        row.style.cssText = 'display: flex; gap: 6px; margin-top: 4px;';
        const btn = (text, color, title) => {
          const b = document.createElement('button');
          b.type = 'button'; b.textContent = text; b.title = title;
          b.style.cssText = `flex: 1; padding: 4px 6px; font-size: 12px; border: none; border-radius: 4px; color: #fff; background: ${color}; cursor: pointer;`;
          return b;
        };
        const afterChange = () => {
          loadNarrativeEditor();
          if (typeof loadCaveMapsCollection === 'function') loadCaveMapsCollection();
        };
        const ren = btn('✏ Rename', '#2a4d69', 'Change this map file\'s name');
        ren.onclick = async () => { if (await renameMapFile(key, m.name, 'cave map')) afterChange(); };
        const del = btn('🗑 Delete', '#dc3545', 'Delete this map file from the server');
        del.onclick = async () => { if (await deleteMapFile(key, m.filename, 'cave map')) afterChange(); };
        // wrong cave: keep the file, take it off this cave (and don't suggest
        // it for this cave again); it waits in Pair Maps with Caves
        const caveId = document.getElementById('narrative-cave-select').value;
        const unp = btn('↩ Unpair', '#b45309', 'Not this cave\'s map: take it off this cave, keep the file');
        unp.onclick = async () => {
          if (!confirm(`Take ${m.filename} off this cave?\n\nThe file stays on the server. Pair it with the right cave in Cave Maps → Pair Maps with Caves.`)) return;
          try {
            for (const action of ['unlink', 'dismiss']) {
              const res = await fetch('/api/map-links', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key, caveId, action }) });
              const data = await res.json().catch(() => ({}));
              if (!res.ok) throw new Error(data.error || `The server said ${res.status}`);
            }
            afterChange();
          } catch (err) { alert(`Couldn't unpair it: ${err.message}`); }
        };
        row.style.flexWrap = 'wrap';
        row.append(ren, unp, del);
        // folded away until wanted, so they aren't pressed by mistake
        const fold = document.createElement('details');
        fold.style.cssText = 'margin-top: 4px; font-size: 12px;';
        const sum = document.createElement('summary');
        sum.textContent = '⚙ Manage map';
        sum.style.cssText = 'cursor: pointer; color: #2a4d69; font-weight: 600; padding: 2px 0;';
        fold.append(sum, row);
        tile.appendChild(fold);
      }
      return tile;
    };

    // 2. ALL NARRATIVES SECTION (including current user's published version)
    if (narratives && narratives.length > 0) {
      const allNarrativesSection = document.createElement('div');
      allNarrativesSection.innerHTML = '<h4 style="margin-bottom: 20px; color: #2a4d69;">All Cave Narratives & Trip Reports</h4>';
      
      // Sort narratives by date (most recent first) if timestamps exist
      narratives.sort((a, b) => {
        const dateA = new Date(a.timestamp || a.lastModified || 0);
        const dateB = new Date(b.timestamp || b.lastModified || 0);
        return dateB - dateA;
      });
      
      narratives.forEach((narrative, narrativeIndex) => {
        const mapsHere = narrativeIndex === 0 ? pairedMaps : [];
        const wrapper = document.createElement('div');
        wrapper.className = 'narrative-entry';
        wrapper.style.cssText = `
          background: white;
          padding: 20px;
          border: 1px solid #ddd;
          border-radius: 8px;
          margin-bottom: 20px;
          box-shadow: 0 2px 4px rgba(0,0,0,0.1);
        `;
        
        // Format the date
        let dateStr = 'Date unknown';
        if (narrative.timestamp || narrative.lastModified) {
          const date = new Date(narrative.timestamp || narrative.lastModified);
          dateStr = date.toLocaleDateString() + ' at ' + date.toLocaleTimeString();
        }
        
        // Header with user info and date
        const headerDiv = document.createElement('div');
        headerDiv.style.cssText = `
          display: flex;
          justify-content: space-between;
          align-items: center;
          margin-bottom: 15px;
          padding-bottom: 10px;
          border-bottom: 1px solid #eee;
        `;
        
        const userInfo = document.createElement('div');
        userInfo.innerHTML = `
          <h5 style="color: #4b86b4; margin: 0; font-size: 16px;">${escapeStatsHtml(narrative.user || 'Anonymous')}</h5>
          <small style="color: #666; font-size: 12px;">${escapeStatsHtml(dateStr)}</small>
        `;
        
        headerDiv.appendChild(userInfo);
        
        // Edit for the author; Delete for the author, and for webmasters and
        // admins on anyone's narrative
        const isAuthor = narrative.user === currentUser;
        const canModerate = ['webmaster', 'admin'].includes(FCSRole.get());
        if (isAuthor || canModerate) {
          const buttonContainer = document.createElement('div');
          buttonContainer.style.cssText = 'display: flex; gap: 5px;';
          
          const editBtn = document.createElement('button');
          editBtn.textContent = 'Edit';
          editBtn.className = 'btn-warning';
          editBtn.style.cssText = 'padding: 5px 10px; font-size: 12px;';
          editBtn.onclick = () => {
            // Load this narrative into the editor
            if (window.dynamicQuill) {
              window.dynamicQuill.root.innerHTML = narrative.html || '';
              // Saved narrative HTML can contain <img src="/cave-pictures/...">
              // from when it was written; that route now requires login, and
              // an <img> tag has no way to carry the Authorization header
              // fetch() uses, so without this the photos would show as
              // broken images inside the editor.
              window.dynamicQuill.root.querySelectorAll('img[src^="/cave-pictures/"]').forEach(img => {
                img.src = withAuthToken(img.src);
              });
              isEditingExistingNarrative = true;
              window.editingNarrativeTimestamp = narrative.timestamp; // Store timestamp for editing
            }
            // Scroll to editor
            document.getElementById('quill-editor-dynamic').scrollIntoView({ behavior: 'smooth' });
          };
          
          const deleteBtn = document.createElement('button');
          deleteBtn.textContent = 'Delete';
          deleteBtn.className = 'btn-danger';
          deleteBtn.style.cssText = 'padding: 5px 10px; font-size: 12px; background-color: #dc3545; color: white;';
          deleteBtn.onclick = () => {
            deleteNarrative(caveId, narrative.timestamp, narrative.user);
          };
          
          if (isAuthor) buttonContainer.appendChild(editBtn);
          buttonContainer.appendChild(deleteBtn);
          headerDiv.appendChild(buttonContainer);
        }
        
        wrapper.appendChild(headerDiv);
        
        // Photos section (above the narrative text)
        if ((narrative.images && narrative.images.length > 0) || mapsHere.length) {
          const photosDiv = document.createElement('div');
          photosDiv.style.cssText = `
            margin-bottom: 20px;
            padding: 15px;
            background: #f9f9f9;
            border-radius: 8px;
          `;
          
          const photosTitle = document.createElement('h6');
          photosTitle.textContent = 'Photos:';
          photosTitle.style.cssText = 'margin: 0 0 10px 0; color: #2a4d69; font-size: 14px;';
          photosDiv.appendChild(photosTitle);
          
          const photosContainer = document.createElement('div');
          photosContainer.style.cssText = `
            display: flex;
            flex-direction: row;
            gap: 10px;
            max-width: 100%;
            overflow-x: auto;
            overflow-y: hidden;
            padding-bottom: 10px;
            white-space: nowrap;
          `;
          
          mapsHere.forEach((m) => photosContainer.appendChild(pairedMapTile(m)));
          (narrative.images || []).forEach((img, imageIndex) => {
            const imgWrapper = document.createElement('div');
            imgWrapper.style.cssText = 'flex: 0 0 auto; width: 250px; max-width: 250px; position: relative;';

            // Add buttons container for delete and download
            const buttonsContainer = document.createElement('div');
            buttonsContainer.style.cssText = `
              position: absolute;
              top: 5px;
              right: 5px;
              display: flex;
              gap: 5px;
              z-index: 10;
            `;

            // Add download button (available to all users)
            const downloadBtn = document.createElement('button');
            downloadBtn.innerHTML = '⬇️';
            downloadBtn.title = 'Download this image';
            downloadBtn.style.cssText = `
              background: rgba(40, 167, 69, 0.9);
              color: white;
              border: none;
              border-radius: 50%;
              width: 25px;
              height: 25px;
              cursor: pointer;
              font-size: 12px;
              display: flex;
              align-items: center;
              justify-content: center;
              transition: all 0.2s ease;
            `;
            
            downloadBtn.onmouseover = () => {
              downloadBtn.style.background = 'rgba(40, 167, 69, 1)';
              downloadBtn.style.transform = 'scale(1.1)';
            };
            downloadBtn.onmouseout = () => {
              downloadBtn.style.background = 'rgba(40, 167, 69, 0.9)';
              downloadBtn.style.transform = 'scale(1)';
            };
            
            downloadBtn.onclick = (e) => {
              e.stopPropagation(); // Prevent triggering image enlargement
              downloadNarrativeImage(img.url, img.alt || `${caveId}_image_${imageIndex}`);
            };

            buttonsContainer.appendChild(downloadBtn);

            // Webmasters: rename the photo's file
            if (FCSRole.isWebmaster() && /\/cave-pictures\//.test(img.url)) {
              const renameBtn = document.createElement('button');
              renameBtn.innerHTML = '✏️';
              renameBtn.title = 'Rename this photo';
              renameBtn.style.cssText = downloadBtn.style.cssText;
              renameBtn.style.background = 'rgba(37, 99, 235, 0.9)';
              renameBtn.onclick = async (e) => {
                e.stopPropagation();
                const file = decodeURIComponent(img.url.split('?')[0].replace(/^.*\/cave-pictures\//, ''));
                const current = file.replace(/\.[^.]+$/, '');
                const typed = prompt(`New name for ${file}:\nLetters, numbers, - and _ (spaces become _). The file type stays the same.`, current);
                if (typed === null || !typed.trim() || typed.trim() === current) return;
                try {
                  const res = await fetch('/api/cave-pictures/rename', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ file, name: typed.trim() }) });
                  const data = await res.json().catch(() => ({}));
                  if (!res.ok) throw new Error(data.error || `The server said ${res.status}`);
                  loadNarrativeEditor();
                } catch (err) {
                  alert(`Couldn't rename it: ${err.message}`);
                }
              };
              buttonsContainer.appendChild(renameBtn);
            }

            // Delete button for the author, and for webmasters and admins
            const currentUser = localStorage.getItem('username') || 'Anonymous';
            if (narrative.user === currentUser || ['webmaster', 'admin'].includes(FCSRole.get())) {
              const deleteBtn = document.createElement('button');
              deleteBtn.innerHTML = '🗑️';
              deleteBtn.title = 'Delete this image';
              deleteBtn.style.cssText = `
                background: rgba(220, 53, 69, 0.9);
                color: white;
                border: none;
                border-radius: 50%;
                width: 25px;
                height: 25px;
                cursor: pointer;
                font-size: 12px;
                display: flex;
                align-items: center;
                justify-content: center;
                transition: all 0.2s ease;
              `;
              
              deleteBtn.onmouseover = () => {
                deleteBtn.style.background = 'rgba(220, 53, 69, 1)';
                deleteBtn.style.transform = 'scale(1.1)';
              };
              deleteBtn.onmouseout = () => {
                deleteBtn.style.background = 'rgba(220, 53, 69, 0.9)';
                deleteBtn.style.transform = 'scale(1)';
              };
              
              deleteBtn.onclick = (e) => {
                e.stopPropagation(); // Prevent triggering image enlargement
                deleteNarrativeImage(caveId, narrative.timestamp, narrative.user, imageIndex, img.url);
              };
              
              buttonsContainer.appendChild(deleteBtn);
            }

            imgWrapper.appendChild(buttonsContainer);

            const imgEl = document.createElement('img');
            
            // Fix image URL
            let correctedUrl = img.url;
            if (correctedUrl.includes('localhost:3000')) {
              correctedUrl = correctedUrl.replace('http://localhost:3000', window.location.origin);
            } else if (!correctedUrl.startsWith('http')) {
              correctedUrl = `${window.location.origin}/${correctedUrl.replace(/^\/+/, '')}`;
            }
            // /cave-pictures requires login (see server.js); img tags can't
            // send the Authorization header fetch() uses, so the token has
            // to travel as a query param instead.
            correctedUrl = withAuthToken(correctedUrl);

            imgEl.src = correctedUrl;
            imgEl.alt = img.alt || '';
            imgEl.style.cssText = `
              width: 100%;
              height: 150px;
              object-fit: cover;
              border: 1px solid #ccc;
              border-radius: 4px;
              cursor: pointer;
              transition: transform 0.2s;
            `;

            // Click to enlarge
            imgEl.onclick = () => {
              const modal = document.createElement('div');
              modal.style.cssText = `
                position: fixed; top: 0; left: 0; width: 100%; height: 100%;
                background: rgba(0,0,0,0.8); display: flex; justify-content: center;
                align-items: center; z-index: 1000; cursor: pointer;
              `;

              const largeImg = document.createElement('img');
              largeImg.src = correctedUrl;
              largeImg.style.cssText = 'max-width: 90%; max-height: 90%; border-radius: 8px;';

              modal.appendChild(largeImg);
              modal.onclick = () => document.body.removeChild(modal);
              document.body.appendChild(modal);
            };

            imgEl.onmouseover = () => imgEl.style.transform = 'scale(1.05)';
            imgEl.onmouseout = () => imgEl.style.transform = 'scale(1)';

            imgWrapper.appendChild(imgEl);
            photosContainer.appendChild(imgWrapper);
          });
                  
          photosDiv.appendChild(photosContainer);
          wrapper.appendChild(photosDiv);
        }
        
        // Narrative content
        const contentDiv = document.createElement('div');
        contentDiv.className = 'narrative-content';
        contentDiv.style.cssText = 'line-height: 1.6; color: #333;';
        // Strip images from the narrative HTML content since they're shown in the Photos section
        let cleanHtml = narrative.html || '<em>No narrative text provided.</em>';
        if (narrative.html) {
          // Remove all img tags from the HTML content
          cleanHtml = narrative.html.replace(/<img[^>]*>/g, '');
          // Also remove any empty paragraphs that might be left
          cleanHtml = cleanHtml.replace(/<p>\s*<\/p>/g, '');
          // Remove any empty divs
          cleanHtml = cleanHtml.replace(/<div>\s*<\/div>/g, '');
        }
        contentDiv.innerHTML = cleanHtml;

        // Add link previews
        setTimeout(() => {
          addLinkPreviews(contentDiv);
        }, 100);

        wrapper.appendChild(contentDiv);
        
        allNarrativesSection.appendChild(wrapper);
      });
      
      viewer.appendChild(allNarrativesSection);
    } else {
      // No narratives yet (a paired map is still shown)
      if (pairedMaps.length) {
        const strip = document.createElement('div');
        strip.style.cssText = 'display: flex; gap: 10px; overflow-x: auto; padding: 15px; margin-bottom: 15px; background: #f9f9f9; border-radius: 8px;';
        pairedMaps.forEach((m) => strip.appendChild(pairedMapTile(m)));
        viewer.appendChild(strip);
      }
      const noNarrativesDiv = document.createElement('div');
      noNarrativesDiv.innerHTML = `
        <h4 style="color: #2a4d69; margin-bottom: 15px;">Community Narratives & Trip Reports</h4>
        <p style="color: #666; font-style: italic; padding: 20px; background: #f9f9f9; border-radius: 8px;">
          No narratives have been submitted for this cave yet. Be the first to share your experience!
        </p>
      `;
      viewer.appendChild(noNarrativesDiv);
    }

  } catch (err) {
    console.error("Failed to load narratives:", err);
    viewer.innerHTML = "<p>Error loading narratives.</p>";
  }
}

// Delete a specific image from a narrative
async function deleteNarrativeImage(caveId, narrativeTimestamp, narrativeUser, imageIndex, imageUrl) {
  const currentUser = localStorage.getItem('username') || 'Anonymous';
  
  const moderating = narrativeUser !== currentUser;
  // Verify user permission (the server checks again)
  if (moderating && !['webmaster', 'admin'].includes(FCSRole.get())) {
    alert('You can only delete images from your own narratives.');
    return;
  }
  
  // Ask for confirmation
  const confirmDelete = confirm(`Are you sure you want to delete this image${moderating ? ` from ${narrativeUser}'s narrative` : ''}?\n\nThis action cannot be undone.`);
  
  if (!confirmDelete) {
    return;
  }
  
  try {
    console.log(`Deleting image ${imageIndex} from narrative for cave ${caveId}`);
    
    const response = await fetch('/delete-narrative-image', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ 
        caveId: caveId,
        narrativeTimestamp: narrativeTimestamp,
        narrativeUser: narrativeUser,
        imageIndex: imageIndex,
        imageUrl: imageUrl,
        currentUser: currentUser
      })
    });
    
    const result = await response.json();
    
    if (response.ok) {
      console.log('Image deleted successfully');
      
      // Reload the narrative editor to reflect changes
      loadNarrativeEditor();
      
      // Show success message
      alert('Image deleted successfully!');
    } else {
      throw new Error(result.error || 'Delete failed');
    }
  } catch (error) {
    console.error('Image deletion failed:', error);
    alert('Failed to delete image: ' + error.message);
  }
}

// Download a specific image from a narrative
function downloadNarrativeImage(imageUrl, filename) {
  try {
    console.log(`Downloading image: ${imageUrl}`);
    
    // Fix image URL if needed
    let correctedUrl = imageUrl;
    if (correctedUrl.includes('localhost:3000')) {
      correctedUrl = correctedUrl.replace('http://localhost:3000', window.location.origin);
    } else if (!correctedUrl.startsWith('http')) {
      correctedUrl = `${window.location.origin}/${correctedUrl.replace(/^\/+/, '')}`;
    }
    
    // Extract original filename from URL if no filename provided
    if (!filename || filename === '') {
      const urlParts = correctedUrl.split('/');
      filename = urlParts[urlParts.length - 1];
      
      // Remove any query parameters
      if (filename.includes('?')) {
        filename = filename.split('?')[0];
      }
    }
    
    // Ensure filename has an extension
    if (!filename.includes('.')) {
      // Try to determine extension from URL
      const urlParts = correctedUrl.split('/');
      const originalFilename = urlParts[urlParts.length - 1];
      if (originalFilename.includes('.')) {
        const ext = originalFilename.split('.').pop();
        filename += '.' + ext;
      } else {
        filename += '.jpg'; // Default extension
      }
    }
    
    // Create a temporary link element for download
    const link = document.createElement('a');
    link.href = correctedUrl;
    link.download = filename;
    link.style.display = 'none';
    
    // Add to DOM, click, and remove
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    
    console.log(`Download initiated for: ${filename}`);
    
  } catch (error) {
    console.error('Error downloading image:', error);
    alert('Failed to download image. Please try again.');
  }
}

// Delete a specific narrative
async function deleteNarrative(caveId, timestamp, narrativeUser) {
  const currentUser = localStorage.getItem('username') || 'Anonymous';
  
  const moderating = narrativeUser !== currentUser;
  // Double-check user authorization (the server checks again)
  if (moderating && !['webmaster', 'admin'].includes(FCSRole.get())) {
    alert('You can only delete your own narratives.');
    return;
  }
  
  // Ask for confirmation
  const confirmDelete = confirm(`Are you sure you want to delete ${moderating ? `${narrativeUser}'s` : 'your'} narrative for cave ${caveId}?\n\nThis action cannot be undone.`);
  
  if (!confirmDelete) {
    return;
  }
  
  try {
    console.log(`Deleting narrative for cave ${caveId}, timestamp: ${timestamp}, user: ${narrativeUser}`);
    
    const response = await fetch('/delete-narrative', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ 
        caveId: caveId,
        timestamp: timestamp,
        user: currentUser,
        logDeletion: true  // ADD THIS LINE
      })
    });
    
    const result = await response.json();
    
    if (response.ok) {
      alert('Narrative deleted successfully!');
      
      // Refresh the caves with narratives list
      await loadCavesWithNarratives();
      
      // Repopulate dropdown if the toggle is active
      if (showOnlyNarrativeCaves) {
        const searchTerm = document.getElementById('narrative-search').value.trim();
        populateNarrativeDropdown(searchTerm);
      }
      
      // Reload the narrative editor to reflect changes
      loadNarrativeEditor();
      // Refresh activity log
      loadNarrativeLog();
    } else {
      throw new Error(result.error || 'Delete failed');
    }
  } catch (error) {
    console.error('Delete failed:', error);
    alert('Failed to delete narrative: ' + error.message);
  }
}

// Add this function to handle image uploads properly
function setupImageUploadForDynamicEditor() {
  const imageInput = document.getElementById('narrative-image-upload-dynamic');
  const imageContainer = document.getElementById('narrative-image-container-dynamic');
  
  if (!imageInput || !imageContainer) {
    console.log('Image upload elements not found yet');
    return;
  }
  
  // Remove any existing event listeners to prevent duplicates
  imageInput.replaceWith(imageInput.cloneNode(true));
  const newImageInput = document.getElementById('narrative-image-upload-dynamic');
  
  newImageInput.addEventListener('change', async function(e) {
    const files = Array.from(e.target.files);
    
    if (files.length === 0) return;
    
    console.log(`Uploading ${files.length} image(s)...`);
    imageContainer.innerHTML = '';
    const bars = new Map(files.map((file) => [file, FCSUpload.progress(imageContainer, file.name)]));

    try {
      // Straight to the data server when there is one (with a progress bar
      // and a virus scan); otherwise through this website as before
      const uploadPromises = files.map(async (file) => {
        const bar = bars.get(file);
        try {
          let result = await FCSUpload.send(file, { kind: 'photo', onProgress: (f, phase) => bar.update(f, phase) });
          if (!result) {
            const formData = new FormData();
            formData.append('image', file);
            bar.update(0.5, 'saving');
            const response = await fetch('/upload-narrative-image', { method: 'POST', body: formData });
            result = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(result.error || `Failed to upload ${file.name}`);
          }
          const scanned = result.pendingReview !== undefined && FCSUpload.lastWasDirect ? 'Uploaded and virus-scanned ✓' : 'Uploaded ✓';
          bar.done(result.pendingReview ? `${scanned} Other members will see it once a webmaster approves it.` : scanned);
          return { url: result.imageUrl, alt: file.name, originalName: file.name };
        } catch (err) {
          bar.fail(`${file.name}: ${err.message}`);
          throw err;
        }
      });

      const uploadedImages = await Promise.all(uploadPromises);
      
      // Insert images into the Quill editor. Displayed with a token
      // appended (/cave-pictures requires login - see server.js); the
      // token is stripped back out before this ever gets saved, in
      // saveNarrativeToServer().
      uploadedImages.forEach(image => {
        if (window.dynamicQuill) {
          const range = window.dynamicQuill.getLength();
          window.dynamicQuill.insertEmbed(range - 1, 'image', withAuthToken(image.url));
          window.dynamicQuill.insertText(range, '\n'); // Add a line break after the image
        }

        // Also show in the container for reference
        const imgDiv = document.createElement('div');
        imgDiv.style.marginBottom = '10px';
        imgDiv.innerHTML = `
          <img src="${escapeStatsHtml(withAuthToken(image.url))}" alt="${escapeStatsHtml(image.alt)}" style="max-width: 200px; max-height: 150px; border: 1px solid #ccc;">
          <p style="font-size: 12px; margin: 5px 0;">Uploaded: ${escapeStatsHtml(image.originalName)}</p>
        `;
        imageContainer.appendChild(imgDiv);
      });
      
      console.log(`Successfully uploaded ${uploadedImages.length} image(s)`);
      
      // Clear the file input
      newImageInput.value = '';
      
    } catch (error) {
      console.error('Upload error:', error);
      const p = document.createElement('p');
      p.style.color = 'red';
      p.textContent = `Upload failed: ${error.message}`;
      imageContainer.appendChild(p);
    }
  });
}


async function saveNarrativeToServer() {
  const caveId = document.getElementById('narrative-cave-select').value;
  const user = localStorage.getItem('username') || 'Anonymous';

  // Build the HTML to save from a detached clone of the editor content, with
  // any withAuthToken() query params stripped back out of image src values
  // first. Those tokens only exist so the editor could preview /cave-pictures
  // images (see the "Edit" button handler above) - they expire in hours and
  // must never be written into stored narrative content.
  let html = '';
  if (window.dynamicQuill) {
    const clone = window.dynamicQuill.root.cloneNode(true);
    clone.querySelectorAll('img').forEach(img => {
      img.src = stripAuthToken(img.src);
    });
    html = clone.innerHTML;
  }

  if (!caveId || !html.trim()) {
    alert('Please select a cave and enter some narrative content.');
    return;
  }



  // look up the cave name from your in-memory store
  const caveObj = caveDataStore.find(c => c.id === caveId);
  const caveName = caveObj ? caveObj.name : '';

  // Collect any images that are currently in the editor
  const images = [];
  if (window.dynamicQuill) {
    const imgElements = window.dynamicQuill.root.querySelectorAll('img');
    imgElements.forEach(img => {
      // Origin-agnostic (was hardcoded to https://fcs.caves.org, which never
      // matched on any other host - localhost during development included -
      // so this silently produced an empty images[] everywhere but prod).
      if (img.src && img.src.includes('/cave-pictures/')) {
        images.push({
          url: stripAuthToken(img.src),
          alt: img.alt || '',
          caption: img.title || ''
        });
      }
    });
  }
  
  try {
    const requestBody = { 
      id: caveId, 
      name: caveName,       // ← add the cave’s name here
      user, 
      html,
      images,
      isEditing: isEditingExistingNarrative
    };

    // If editing, include the original timestamp to identify which narrative to update
    if (isEditingExistingNarrative && window.editingNarrativeTimestamp) {
      requestBody.originalTimestamp = window.editingNarrativeTimestamp;
    }

    // Log what we're doing
    if (!isEditingExistingNarrative) {
      console.log('Creating new narrative entry');
    } else {
      console.log('Updating existing narrative');
    }

    const response = await fetch('/save-narrative', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(requestBody)
    });
    
    const result = await response.json();
    
    if (response.ok) {
      alert(isEditingExistingNarrative ? 'Narrative updated successfully!' : 'New narrative saved successfully!');
      
      // Reset editing state
      isEditingExistingNarrative = false;
      window.editingNarrativeTimestamp = null;
      
      // Clear the editor after successful save
      if (window.dynamicQuill) {
        window.dynamicQuill.setContents([]);
      }
      
      // After successful save, refresh the caves with narratives list
      loadCavesWithNarratives().then(() => {
        // Repopulate dropdown if the toggle is active
        if (showOnlyNarrativeCaves) {
          const searchTerm = document.getElementById('narrative-search').value.trim();
          populateNarrativeDropdown(searchTerm);
        }
      });
      
      loadNarrativeEditor(); // Reload to show updated content
      loadNarrativeLog(); // Refresh activity log
    } else {
      throw new Error(result.error || 'Save failed');
    }
  } catch (error) {
    console.error('Save failed:', error);
    alert('Failed to save narrative: ' + error.message);
  }
}

// Waits for the (now-authenticated) cave database to finish loading, then
// populates the narrative dropdown, and separately kicks off loading which
// caves already have narratives. Called once from completeLogin() rather
// than on page load: both need an authenticated session, so there's
// nothing to wait for (or load) until login actually succeeds - calling
// this before that just meant failed requests and a "Cave data not ready
// yet, retrying..." loop spamming the console for as long as the login
// screen was showing.
function initializeNarrativeDataAfterLogin() {
  const waitForCaveData = () => {
    if (typeof caveDataStore !== 'undefined' && caveDataStore.length > 0) {
      console.log("Cave data available, populating narrative dropdown");
      populateNarrativeDropdown();
      // (shown again if the Narrative tab is the one open after a reload)
      const tab = document.getElementById('narrative-tab');
      if (tab && tab.classList.contains('active')) restoreNarrativeCave();

      // Add event listener for dropdown changes
      const select = document.getElementById('narrative-cave-select');
      if (select) {
        // Remove any existing listeners to prevent duplicates
        select.removeEventListener('change', loadNarrativeEditor);
        // Add the event listener
        select.addEventListener('change', loadNarrativeEditor);
        console.log("Narrative dropdown event listener added");
      } else {
        console.error("narrative-cave-select element not found");
      }

    } else {
      console.log("Cave data not ready yet, retrying...");
      // Retry after a short delay if cave data isn't ready yet
      setTimeout(waitForCaveData, 500);
    }
  };

  waitForCaveData();
  // With "Show only caves with narratives" on (the default), the list can't be filled properly until it's
  // known which caves have narratives - so fill it again once that arrives, in case the caves loaded first.
  loadCavesWithNarratives().then(() => {
    if (showOnlyNarrativeCaves && typeof caveDataStore !== 'undefined' && caveDataStore.length > 0) {
      const search = document.getElementById('narrative-search');
      populateNarrativeDropdown(search ? search.value.trim() : '');
    }
  });
}

// Enhanced DOM ready handler with proper event listeners
document.addEventListener('DOMContentLoaded', () => {
  console.log("Initializing narrative section...");

  // Add search functionality
  const searchInput = document.getElementById('narrative-search');
  if (searchInput) {
    searchInput.addEventListener('input', function () {
      const searchTerm = this.value.trim();
      populateNarrativeDropdown(searchTerm);
      
      const select = document.getElementById('narrative-cave-select');
      if (select) {
        const options = select.querySelectorAll('option[value]:not([value=""])');
        
        // If only one result, auto-select it
        if (options.length === 1) {
          select.value = options[0].value;
          loadNarrativeEditor();
        }
      }
    });
    console.log("Narrative search event listener added");
  }

  // Add Enter key support for search
  if (searchInput) {
    searchInput.addEventListener('keypress', function(e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        // If there's only one result, select it automatically
        const select = document.getElementById('narrative-cave-select');
        const options = select.querySelectorAll('option[value]:not([value=""])');
        if (options.length === 1) {
          select.value = options[0].value;
          loadNarrativeEditor();
        }
      }
    });
  }

  // Add toggle functionality for showing only caves with narratives
  const narrativesToggle = document.getElementById('narratives-only-toggle');
  if (narrativesToggle) {
    narrativesToggle.addEventListener('change', function() {
      showOnlyNarrativeCaves = this.checked;
      const searchTerm = document.getElementById('narrative-search').value.trim();
      populateNarrativeDropdown(searchTerm);
      
      // Show count in console for debugging
      if (showOnlyNarrativeCaves) {
        console.log(`Filtering to show only ${cavesWithNarratives.size} caves with narratives`);
      } else {
        console.log('Showing all caves');
      }
    });
    console.log("Narratives toggle event listener added");
  }
});
