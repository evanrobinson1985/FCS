// portal.html: Edit Cave Data's buttons.
// Moved out of the page so the security policy can refuse scripts
// written inside pages (script-src without 'unsafe-inline').
// Loaded without ?v= on purpose: browsers check it for changes on each
// visit, so an edit never needs a version bump.
  document.addEventListener('DOMContentLoaded', function () {
    const editActions = document.getElementById('edit-actions-container');
    const downloadDbBtn = document.getElementById('download-database-button-container');

    const tabs = document.querySelectorAll('.tab');
    tabs.forEach(tab => {
      tab.addEventListener('click', function () {
        const activeTab = this.getAttribute('data-tab');
        if (editActions) editActions.style.display = (activeTab === 'edit-cave-tab') ? 'block' : 'none';
        if (downloadDbBtn) downloadDbBtn.style.display = (activeTab === 'cave-database') ? 'block' : 'none';
      });
    });

    // Set initial visibility on page load
    const defaultTab = document.querySelector('.tab.active')?.getAttribute('data-tab') || '';
    if (editActions) editActions.style.display = (defaultTab === 'edit-cave-tab') ? 'block' : 'none';
    if (downloadDbBtn) downloadDbBtn.style.display = (defaultTab === 'cave-database') ? 'block' : 'none';
  });

  // Update the initiateMove function to use the server API
  // ---- "Select location on Interactive Map" (Edit Cave Data tab) ----------
  // Opens the map zoomed to the county picked on the form, lets the user
  // click the cave's spot, then returns to the form with the latitude and
  // longitude filled in. The form keeps everything else already typed.
  let countyBoundsCache = null;
  async function loadCountyBounds() {
    if (countyBoundsCache) return countyBoundsCache;
    try {
      const response = await fetch('/api/county-bounds');
      countyBoundsCache = response.ok ? (await response.json()).counties || {} : {};
    } catch (e) {
      countyBoundsCache = {};
    }
    return countyBoundsCache;
  }

  async function pickCaveLocationFromMap() {
    const countySelect = document.getElementById('edit-county');
    const countyCode = countySelect ? countySelect.value : '';
    const countyName = countySelect && countySelect.selectedIndex > 0 ? countySelect.options[countySelect.selectedIndex].text : '';
    const bounds = (await loadCountyBounds())[countyCode];

    document.querySelector('.tab[data-tab="map-tab"]').click();
    // wait for the map to be ready (it's created the first time the tab opens)
    for (let i = 0; i < 100 && !(typeof map !== 'undefined' && map && map.getContainer); i++) await new Promise(r => setTimeout(r, 100));
    if (!(typeof map !== 'undefined' && map)) { alert('The map could not be opened. Please type the coordinates instead.'); return; }
    await new Promise(r => setTimeout(r, 300));
    map.invalidateSize();
    if (bounds) map.fitBounds([[bounds.south, bounds.west], [bounds.north, bounds.east]], { padding: [20, 20] });
    else map.fitBounds([[24.4, -87.7], [31.1, -79.9]]); // all of Florida

    // instructions bar over the map
    const container = map.getContainer();
    let bar = document.getElementById('pick-location-bar');
    if (bar) bar.remove();
    bar = document.createElement('div');
    bar.id = 'pick-location-bar';
    bar.setAttribute('role', 'status');
    bar.style.cssText = 'position: absolute; z-index: 1000; top: 10px; left: 50%; transform: translateX(-50%); max-width: calc(100% - 20px); ' +
      'background: #1f4f7a; color: #fff; padding: 8px 12px; border-radius: 6px; box-shadow: 0 2px 8px rgba(0,0,0,.35); display: flex; gap: 10px; align-items: center; flex-wrap: wrap; font-size: 14px;';
    const text = document.createElement('span');
    text.textContent = bounds ? `Click the new cave's location in ${countyName} County.` : 'Click the new cave\'s location on the map. (Pick a county on the form to zoom straight to it.)';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = 'Cancel';
    cancel.style.cssText = 'background: #fff; color: #1f4f7a; border: none; border-radius: 4px; padding: 4px 10px; cursor: pointer;';
    bar.append(text, cancel);
    container.appendChild(bar);
    L.DomEvent.disableClickPropagation(bar);
    container.style.cursor = 'crosshair';
    // the map sits below the tab's controls: bring it into view
    container.scrollIntoView({ behavior: 'smooth', block: 'center' });

    const goBack = () => document.querySelector('.tab[data-tab="edit-cave-tab"]').click();
    const finish = () => {
      map.off('click', onPick);
      document.removeEventListener('keydown', onKey);
      container.style.cursor = '';
      bar.remove();
    };
    const onKey = (e) => { if (e.key === 'Escape') { finish(); goBack(); } };
    const onPick = (e) => {
      const lat = Number(e.latlng.lat.toFixed(6));
      const lng = Number(e.latlng.lng.toFixed(6));
      finish();
      goBack();
      setTimeout(() => {
        const latInput = document.getElementById('edit-latitude');
        const lngInput = document.getElementById('edit-longitude');
        latInput.value = lat;
        lngInput.value = lng;
        [latInput, lngInput].forEach(el => {
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          el.style.transition = 'background-color 1.5s';
          el.style.backgroundColor = '#d6f5d6';
          setTimeout(() => { el.style.backgroundColor = ''; }, 1500);
        });
        latInput.closest('.coordinates-selector').scrollIntoView({ behavior: 'smooth', block: 'center' });
        if (bounds && (lat < bounds.south || lat > bounds.north || lng < bounds.west || lng > bounds.east)) {
          alert(`Note: that spot looks like it's outside ${countyName} County. Check the county or the location.`);
        }
      }, 250);
    };
    cancel.addEventListener('click', () => { finish(); goBack(); });
    document.addEventListener('keydown', onKey);
    map.on('click', onPick);
  }

  function initiateMove(caveId) {
    moveTargetCaveId = caveId;

    // Close any open popups so the map is clear
    map.closePopup();

    alert("Click on the map to set the new location for this cave.");

    // One-time map click handler to set new position
    const onMapClick = async function(e) {
      const lat = parseFloat(e.latlng.lat.toFixed(6));
      const lng = parseFloat(e.latlng.lng.toFixed(6));

      // Find and update the cave in memory
      const cave = caveDataStore.find(c => c.id === moveTargetCaveId);
      if (!cave) {
        alert("Cave not found.");
        map.off('click', onMapClick);
        moveTargetCaveId = null;
        return;
      }

      // Members don't move caves directly: the new spot goes to a webmaster
      // as a move request (a cave edit proposal with just the coordinates)
      const role = FCSRole.get();
      if (role !== 'admin' && role !== 'webmaster') {
        map.off('click', onMapClick);
        moveTargetCaveId = null;
        if (!confirm(`Ask a webmaster to move ${cave.id}${cave.name ? ' (' + cave.name + ')' : ''} to:\nLatitude: ${lat}\nLongitude: ${lng}?`)) return;
        try {
          const response = await fetch('/api/pending-submissions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ type: 'edit_cave', caveId: cave.id, caveName: cave.name || '', isMove: true, proposedData: { latitude: lat, longitude: lng } })
          });
          const result = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(result.error || 'The request could not be sent');
          alert(`Your request to move ${cave.id} has been sent to a webmaster for approval. The cave stays where it is until then.`);
        } catch (err) {
          alert('Could not send the move request: ' + err.message);
        }
        return;
      }

      // Where it was, in case the server can't save the move
      const before = { latitude: cave.latitude, longitude: cave.longitude, lat: cave.lat, lng: cave.lng };

      // Update both coordinate properties
      cave.latitude = lat;
      cave.longitude = lng;
      
      // Also update lat/lng properties for backward compatibility
      cave.lat = lat;
      cave.lng = lng;
      
      // Also update in the original database object
      const originalCave = window.caveDatabase?.find(c => c.id === moveTargetCaveId);
      if (originalCave) {
        originalCave.latitude = lat;
        originalCave.longitude = lng;
        originalCave.lat = lat;
        originalCave.lng = lng;
        originalCave.lastUpdated = new Date().toISOString();
      }

      // Re-render markers with new coordinates. loadCavesToMap() ->
      // applyMapFilters() always re-fits the view to every visible cave
      // (or zooms to a single remaining one) once it's done rendering,
      // which would throw away the exact spot just picked here - so
      // re-center on the new location, at the zoom level already in use,
      // right after.
      const zoomBeforeRefresh = map.getZoom();
      loadCavesToMap();
      map.setView([lat, lng], zoomBeforeRefresh);

      // Save just this cave's new coordinates - a tiny, purpose-built
      // request (POST /api/update-cave-location), rather than re-uploading
      // the entire cave database for what's really a one-field change. The
      // old approach (saveUpdatedCaveData(), since removed) sent the whole
      // multi-hundred-record caveDataStore array for every single move,
      // which is both needless load on the server and far more likely to
      // fail outright on a slow or unstable connection (a mobile network,
      // for instance) than this one small, fast request is.
      try {
        const response = await fetchWithRetry('/api/update-cave-location', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: cave.id, latitude: lat, longitude: lng })
        });
        if (!response.ok) throw new Error('Server response was not OK');
        alert(`Moved ${cave.id} to new location:\nLatitude: ${lat}\nLongitude: ${lng}`);
      } catch (err) {
        console.error("Error saving cave location:", err);
        // Put it back where it was (the server still has the old spot)
        Object.assign(cave, before);
        if (originalCave) Object.assign(originalCave, before);
        loadCavesToMap();
        map.setView([before.latitude || before.lat, before.longitude || before.lng], zoomBeforeRefresh);
        alert(`The new location for ${cave.id} couldn't be saved, so the cave hasn't moved. Please try again.`);
      }

      // Clean up the click handler
      map.off('click', onMapClick);
      moveTargetCaveId = null;
    };

    map.on('click', onMapClick);
  }
