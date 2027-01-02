// portal.html: adding a new cave.
// Moved out of the page so the security policy can refuse scripts
// written inside pages (script-src without 'unsafe-inline').
// Loaded without ?v= on purpose: browsers check it for changes on each
// visit, so an edit never needs a version bump.
  // New Cave functionality
  document.addEventListener('DOMContentLoaded', function() {
    // Add event listener for the new cave button
    const newCaveBtn = document.getElementById('new-cave-btn');
    if (newCaveBtn) {
      newCaveBtn.addEventListener('click', initNewCaveForm);
    }
    
    // Add event listener to the county dropdown to generate a temp ID once
    // a county is selected. State is always Florida (this site only ever
    // hosts Florida data), so the county alone is enough to generate one.
    const countySelect = document.getElementById('edit-county');
    if (countySelect) {
      countySelect.addEventListener('change', function() {
        // Only generate ID if we're in "new cave" mode
        if (document.getElementById('edit-cave-form').classList.contains('new-cave-mode')) {
          const countyCode = this.value;
          if (countyCode) suggestNewCaveId(countyCode);
        }
      });
    }
  });

  // ---- New cave IDs -------------------------------------------------------
  // Picking a county fills in the next free ID for it (e.g. FCI003). A
  // webmaster can type a different number after the county's prefix; it's
  // checked against every existing cave as they type, and again by the
  // server when saved. Admins get the next number; members' proposals get
  // theirs when a webmaster approves them.
  let newCaveIdPrefix = '';
  let newCaveIdCheckTimer = null;
  function currentRoleName() {
    return FCSRole.get();
  }
  function setIdStatus(text, color) {
    const el = document.getElementById('edit-cave-id-status');
    if (el) { el.textContent = text; el.style.color = color || '#555'; }
  }
  async function suggestNewCaveId(countyCode) {
    const idInput = document.getElementById('edit-cave-id');
    const role = currentRoleName();
    if (role !== 'admin' && role !== 'webmaster') {
      idInput.value = generateNewCaveId('FL', countyCode).replace(/TEMP$/, '');
      setIdStatus('The cave number is assigned when a webmaster approves your proposal.');
      return;
    }
    try {
      const response = await fetch(`/api/caves/id-check?county=${encodeURIComponent(countyCode)}`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not get the next ID');
      newCaveIdPrefix = data.prefix;
      idInput.value = data.nextId;
      if (role === 'webmaster') {
        idInput.readOnly = false;
        setIdStatus(`Next free ID for this county. To use a different one, type a new number after ${data.prefix}.`, '#2e7d32');
      } else {
        setIdStatus('Next free ID for this county.', '#2e7d32');
      }
    } catch (err) {
      idInput.value = generateNewCaveId('FL', countyCode);
      setIdStatus('The ID will be assigned when the cave is saved.');
    }
  }
  // Keeps the county prefix in place while a webmaster types the number
  function onNewCaveIdInput() {
    const form = document.getElementById('edit-cave-form');
    const idInput = document.getElementById('edit-cave-id');
    if (!form.classList.contains('new-cave-mode') || !newCaveIdPrefix || idInput.readOnly) return;
    const digits = idInput.value.toUpperCase().replace(newCaveIdPrefix, '').replace(/\D/g, '').slice(0, 6);
    idInput.value = newCaveIdPrefix + digits;
    clearTimeout(newCaveIdCheckTimer);
    if (!digits) { setIdStatus(`Type the cave number after ${newCaveIdPrefix}.`, '#b45309'); return; }
    setIdStatus('Checking...');
    newCaveIdCheckTimer = setTimeout(async () => {
      const county = document.getElementById('edit-county').value;
      try {
        const response = await fetch(`/api/caves/id-check?county=${encodeURIComponent(county)}&id=${encodeURIComponent(idInput.value)}`);
        const data = await response.json();
        if (data.available) setIdStatus(`✓ ${data.id} is available.`, '#2e7d32');
        else setIdStatus(`✗ ${data.error}`, '#b3261e');
      } catch (err) {
        setIdStatus('Could not check the ID right now; it will be checked again when you save.', '#b45309');
      }
    }, 350);
  }
  document.addEventListener('DOMContentLoaded', () => {
    const idInput = document.getElementById('edit-cave-id');
    if (idInput) idInput.addEventListener('input', onNewCaveIdInput);
  });
  function leaveNewCaveIdMode() {
    const idInput = document.getElementById('edit-cave-id');
    if (idInput) idInput.readOnly = true;
    newCaveIdPrefix = '';
    setIdStatus('');
  }

  // Initialize the form for a new cave
  function initNewCaveForm() {
    stopEditingSubmission(false);
    window.__editReturnToMap = null;
    // Reset the form
    document.getElementById('edit-cave-form').reset();
    
    // Add special class to indicate we're in "new cave" mode
    document.getElementById('edit-cave-form').classList.add('new-cave-mode');
    
    // Clear all field values
    leaveNewCaveIdMode();
    document.getElementById('edit-cave-id').value = '';
    setIdStatus('Pick a county to get this cave\'s ID.');
    document.getElementById('edit-cave-name').value = '';
    populateCountySelect(document.getElementById('edit-county'), 'FL');
    document.getElementById('edit-type').value = 'land';
    document.getElementById('edit-latitude').value = '';
    document.getElementById('edit-longitude').value = '';
    
    // Show the form
    const form = document.getElementById('edit-cave-form');
    form.style.display = 'block';
    form.classList.add('active');
    
    // Modify the save button text
    const saveBtn = document.querySelector('#edit-actions-container button[type="submit"]');
    if (saveBtn) {
      saveBtn.textContent = "Create New Cave";
    }
    
    // Scroll to the form and focus on first field
    form.scrollIntoView({ behavior: 'smooth' });
    document.getElementById('edit-cave-name').focus();
  }

  // Generate a temporary new cave ID (server will provide the real one,
  // including the correct per-state prefix - see getCaveIdPrefix in
  // server.js). This is just a placeholder so the form has something to
  // display before that happens.
  function generateNewCaveId(stateCode, countyCode) {
    const state = (window.statesConfigCache || []).find(s => s.code === stateCode);
    const prefix = state ? state.caveIdPrefix : (stateCode || 'F');
    return `${prefix}${countyCode}TEMP`;
  }

  // Members' proposed new caves and edits go here instead of straight to the
  // database - a webmaster reviews and applies (or rejects) them from the
  // Pending Submissions tab. See PATCH /api/pending-submissions/:id, which
  // is what actually writes the change into the cave database on approval.
  function submitCaveProposalForReview(updatedCave, isNewCave, caveId, stateCode, countyCode) {
    const saveBtn = document.querySelector('#edit-actions-container button[type="submit"]');
    if (saveBtn) {
      saveBtn.textContent = "Submitting...";
      saveBtn.disabled = true;
    }

    const payload = {
      type: isNewCave ? 'new_cave' : 'edit_cave',
      caveId: isNewCave ? generateNewCaveId(stateCode, countyCode) : caveId,
      caveName: updatedCave.name,
      state: stateCode,
      county: countyCode,
      proposedData: updatedCave,
    };

    fetch('/api/pending-submissions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    })
      .then(response => {
        if (!response.ok) {
          throw new Error('Submission failed');
        }
        return response.json();
      })
      .then(() => {
        alert(isNewCave
          ? "✅ Your new cave proposal has been submitted for webmaster review."
          : "✅ Your proposed changes have been submitted for webmaster review.");
        if (!isNewCave) setTimeout(returnToMapAfterEdit, 0);
        document.getElementById('edit-cave-form').classList.remove('new-cave-mode');
        loadMySubmissions();
      })
      .catch(error => {
        console.error("❌ Error submitting proposal:", error);
        alert("⚠️ Could not submit your proposal. Please try again.");
      })
      .finally(() => {
        if (saveBtn) {
          saveBtn.textContent = "Save Changes";
          saveBtn.disabled = false;
        }
      });
  }

  // ---- My Submissions: a member's own submissions waiting for review ----
  // Listed at the top of Edit Cave Data. While one is pending its sender
  // can correct it (it reopens in this same form, and Save updates the
  // submission instead of sending a new one) or delete it. The server only
  // ever lets the person who sent it do either (/api/my-submissions).
  let editingSubmission = null;   // the submission open in the form, if any

  function mySubTitle(sub) {
    const name = sub.caveName || (sub.proposedData && sub.proposedData.name) || sub.caveId;
    if (sub.type === 'new_cave') return 'New cave: ' + name;
    return (sub.isMove ? 'Move: ' : 'Changes to ') + name + ' (' + sub.caveId + ')';
  }

  async function loadMySubmissions() {
    const section = document.getElementById('my-submissions-section');
    const list = document.getElementById('my-submissions-list');
    if (!section || !list) return;
    let subs = [];
    try {
      const r = await fetch('/api/my-submissions');
      if (!r.ok) return;
      subs = await r.json();
    } catch (_) { return; }
    list.textContent = '';
    if (!Array.isArray(subs) || !subs.length) { section.hidden = true; return; }
    section.hidden = false;
    const pending = subs.filter(s => s.status === 'pending').length;
    document.getElementById('my-submissions-title').textContent =
      pending ? `Your submissions (${pending} waiting for review)` : 'Your recent submissions';
    for (const sub of subs) list.appendChild(mySubmissionCard(sub));
  }
  window.loadMySubmissions = loadMySubmissions;

  function mySubmissionCard(sub) {
    const card = document.createElement('div');
    card.className = 'my-sub-card';
    card.dataset.submissionId = sub.submissionId;
    const head = document.createElement('div'); head.className = 'my-sub-head';
    const title = document.createElement('span'); title.className = 'my-sub-title'; title.textContent = mySubTitle(sub);
    const badge = document.createElement('span');
    badge.className = 'my-sub-badge' + (sub.status === 'approved' ? ' approved' : sub.status === 'rejected' ? ' rejected' : '');
    badge.textContent = sub.status === 'approved' ? 'Approved' : sub.status === 'rejected' ? 'Not approved' : 'Waiting for review';
    head.appendChild(title); head.appendChild(badge);
    card.appendChild(head);
    const meta = document.createElement('div'); meta.className = 'my-sub-meta';
    let m = 'Sent ' + formatDate(sub.submittedAt);
    if (sub.editedAt) m += ' · last corrected ' + formatDate(sub.editedAt);
    if (sub.status === 'approved') m += ' · approved ' + formatDate(sub.approvedDate) + (sub.assignedCaveId ? ' as ' + sub.assignedCaveId : '');
    if (sub.status === 'rejected') m += ' · reviewed ' + formatDate(sub.rejectedDate);
    meta.textContent = m;
    card.appendChild(meta);
    if (sub.status === 'rejected' && sub.rejectionReason) {
      const why = document.createElement('div'); why.className = 'my-sub-meta';
      why.textContent = 'Reviewer\'s note: ' + sub.rejectionReason;
      card.appendChild(why);
    }
    // what it would change (the same summary the reviewers see)
    const details = document.createElement('details');
    const sum = document.createElement('summary'); sum.textContent = 'What you sent';
    details.appendChild(sum);
    const body = document.createElement('div');
    const current = sub.type === 'edit_cave' ? (caveDataStore || []).find(c => c.id === sub.caveId) : null;
    body.innerHTML = summarizeProposedSubmissionChanges({ ...sub, currentCaveData: current || {} });
    details.appendChild(body);
    card.appendChild(details);
    if (sub.status === 'pending') {
      const actions = document.createElement('div'); actions.className = 'my-sub-actions';
      const edit = document.createElement('button'); edit.type = 'button'; edit.className = 'btn-success'; edit.textContent = 'Edit';
      edit.title = 'Open it in the form below to correct it';
      edit.addEventListener('click', () => startEditingSubmission(sub));
      const del = document.createElement('button'); del.type = 'button'; del.className = 'btn-danger'; del.textContent = 'Delete';
      del.title = 'Take this submission back before it is reviewed';
      del.addEventListener('click', () => deleteMySubmission(sub));
      actions.appendChild(edit); actions.appendChild(del);
      card.appendChild(actions);
    }
    return card;
  }

  async function deleteMySubmission(sub) {
    if (!confirm(`Delete your submission "${mySubTitle(sub)}"?\n\nIt will be taken out of the review queue. This can't be undone, but you can always send it again.`)) return;
    try {
      const r = await fetch(`/api/my-submissions/${encodeURIComponent(sub.submissionId)}`, { method: 'DELETE' });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || 'Could not delete it');
      if (editingSubmission && editingSubmission.submissionId === sub.submissionId) stopEditingSubmission(true);
      alert('Your submission has been deleted.');
    } catch (err) {
      alert('⚠️ ' + err.message);
    }
    loadMySubmissions();
  }

  function startEditingSubmission(sub) {
    const form = document.getElementById('edit-cave-form');
    form.classList.remove('new-cave-mode');
    if (typeof leaveNewCaveIdMode === 'function') leaveNewCaveIdMode();
    let record;
    if (sub.type === 'edit_cave') {
      const cave = (caveDataStore || []).find(c => c.id === sub.caveId);
      if (!cave) { alert('That cave is not in the database you have loaded. Reload the page and try again.'); return; }
      // the cave as it is, with your proposed changes on top
      record = { ...cave, ...sub.proposedData, id: cave.id };
      if (sub.proposedData && sub.proposedData.latitude !== undefined) record.lat = sub.proposedData.latitude;
      if (sub.proposedData && sub.proposedData.longitude !== undefined) record.lng = sub.proposedData.longitude;
    } else {
      record = { ...sub.proposedData, id: sub.caveId, county: sub.county, state: sub.state };
    }
    editingSubmission = sub;
    window.fillEditCaveForm(record);
    const select = document.getElementById('edit-cave-select');
    if (select) select.value = sub.type === 'edit_cave' ? sub.caveId : '';
    const banner = document.getElementById('editing-submission-banner');
    banner.textContent = '';
    const strong = document.createElement('strong'); strong.textContent = 'Editing your submission: ' + mySubTitle(sub) + '. ';
    banner.appendChild(strong);
    banner.appendChild(document.createTextNode('Make your corrections below, then tap Update Submission. It still goes to a webmaster or admin for review.'));
    const cancel = document.createElement('button'); cancel.type = 'button'; cancel.className = 'btn-warning'; cancel.textContent = 'Cancel editing';
    cancel.addEventListener('click', () => stopEditingSubmission(true));
    banner.appendChild(cancel);
    banner.hidden = false;
    const saveBtn = document.querySelector('#edit-actions-container button[type="submit"]');
    if (saveBtn) saveBtn.textContent = 'Update Submission';
    const editActions = document.getElementById('edit-actions-container');
    if (editActions) editActions.style.display = 'block';
    banner.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function stopEditingSubmission(clearForm) {
    if (!editingSubmission) return;
    editingSubmission = null;
    const banner = document.getElementById('editing-submission-banner');
    if (banner) { banner.hidden = true; banner.textContent = ''; }
    const saveBtn = document.querySelector('#edit-actions-container button[type="submit"]');
    if (saveBtn) saveBtn.textContent = 'Save Changes';
    if (clearForm) {
      const form = document.getElementById('edit-cave-form');
      if (form) form.reset();
      const select = document.getElementById('edit-cave-select');
      if (select) select.value = '';
    }
  }
  window.stopEditingSubmission = stopEditingSubmission;
  window.isEditingSubmission = () => !!editingSubmission;

  // Save Changes while one of your submissions is open: update it
  function updateMySubmission(updatedCave, countyCode) {
    const sub = editingSubmission;
    const saveBtn = document.querySelector('#edit-actions-container button[type="submit"]');
    if (saveBtn) { saveBtn.textContent = 'Updating...'; saveBtn.disabled = true; }
    fetch(`/api/my-submissions/${encodeURIComponent(sub.submissionId)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ caveName: updatedCave.name, state: sub.state || 'FL', county: countyCode, proposedData: updatedCave })
    })
      .then(async (r) => {
        const data = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(data.error || 'Could not update your submission.');
        alert('✅ Your submission has been updated. It is still waiting for review.');
        stopEditingSubmission(true);
        loadMySubmissions();
      })
      .catch((err) => { alert('⚠️ ' + err.message); })
      .finally(() => {
        if (saveBtn) { saveBtn.disabled = false; if (!editingSubmission) saveBtn.textContent = 'Save Changes'; else saveBtn.textContent = 'Update Submission'; }
      });
  }

  // Retries a save a couple of times on a transient network failure (a
  // brief mobile-connection blip, a dropped packet) before giving up -
  // the same kind of one-off hiccup that made the 3D terrain view's
  // elevation downloads fail outright until a retry loop was added there
  // too. Only retries a genuine network failure or a 5xx; a 4xx means the
  // request itself is wrong (bad data, not logged in, etc.) and retrying
  // it would just fail the exact same way again, so that's returned
  // immediately for the caller's own .then()/.catch() to handle as usual.
  async function fetchWithRetry(url, options, maxAttempts = 3) {
    let lastErr;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const response = await fetch(url, options);
        if (response.ok || (response.status >= 400 && response.status < 500)) return response;
        lastErr = new Error(`Server returned ${response.status}`);
      } catch (err) {
        lastErr = err;
      }
      if (attempt < maxAttempts) await new Promise(r => setTimeout(r, 600 * attempt));
    }
    throw lastErr;
  }

  // Implementation of saveEditedCave function that should be called by the form submit handler
  function saveEditedCave() {
    console.log('=== SINGLE COMBINED FUNCTION CALLED ===');
    
    const caveId = document.getElementById('edit-cave-id').value;
    const isNewCave = document.getElementById('edit-cave-form').classList.contains('new-cave-mode');

    // Validate required fields. State is always Florida - this site only
    // ever hosts Florida data, so there's no field to read it from.
    const caveName = document.getElementById('edit-cave-name').value;
    const stateCode = 'FL';
    const countyCode = document.getElementById('edit-county').value;
    const latitude = document.getElementById('edit-latitude').value;
    const longitude = document.getElementById('edit-longitude').value;

    if (!caveName) {
      alert("Please enter a cave name.");
      document.getElementById('edit-cave-name').focus();
      return;
    }

    if (!countyCode) {
      alert("Please select a county.");
      document.getElementById('edit-county').focus();
      return;
    }

    if (!caveId && isNewCave) {
      alert("Please select a county to generate a Cave ID.");
      document.getElementById('edit-county').focus();
      return;
    }
    
    if (!latitude || !longitude) {
      alert("Please enter both latitude and longitude coordinates.");
      document.getElementById('edit-latitude').focus();
      return;
    }

    // Create cave object
    const updatedCave = {
      id: caveId,
      name: caveName,
      state: stateCode,
      county: countyCode,
      type: document.getElementById('edit-type').value === 'underwater' ? 'Underwater Cave' : 'Land Cave',
      
      // Coordinates - handle both coordinate formats for consistency
      latitude: parseFloat(latitude) || 0,
      longitude: parseFloat(longitude) || 0,
      lat: parseFloat(latitude) || 0,
      lng: parseFloat(longitude) || 0,
      
      entranceType: document.getElementById('edit-entrance-type').value,
      fieldIndication: document.getElementById('edit-field-indication').value,
      entryStatus: document.getElementById('edit-entry-status').value,
      mapType: document.getElementById('edit-map-type').value,
      mapStatus: document.getElementById('edit-map-status').value,
      geology: document.getElementById('edit-geology').value,
      topoProvince: document.getElementById('edit-topo-province').value,

      // Dimensions - save to multiple property formats for compatibility
      overallLength: document.getElementById('edit-overall-length').value || '',
      length: document.getElementById('edit-length').value || '',
      caveLength: document.getElementById('edit-length').value || '',

      vertical: document.getElementById('edit-vertical').value || '',
      verticalExtent: document.getElementById('edit-vertical').value || '',

      waterDepth: document.getElementById('edit-water').value || '',
      water: document.getElementById('edit-water').value || '',
      maxWaterDepth: document.getElementById('edit-water').value || '',

      pitch: document.getElementById('edit-pitch').value || '',
      deepestPitch: document.getElementById('edit-pitch').value || '',

      notes: document.getElementById('edit-notes')?.value || '',
      equipment: ['B','D','H','K','L','N','R','S','W','X'].filter(code => 
        document.getElementById(`edit-equipment-${code}`)?.checked
      ),
      exploration: ['B','C','D','E','N','S','T','W'].filter(code => 
        document.getElementById(`edit-exploration-${code}`)?.checked
      ),
      ownerInfo: document.getElementById('edit-owner-info')?.value || '',
      website: (document.getElementById('edit-website')?.value || '').trim(),
      locationAccuracy: document.getElementById('edit-location-accuracy').value,
      elevation: document.getElementById('entrance-elevation-1')?.value || '',
      reporterName: document.getElementById('edit-reporter-name')?.value || '',
      reporterNSS: document.getElementById('edit-reporter-nss')?.value || '',
      
      // Handle hazards
      hazards: {
        badAir: document.getElementById('hazard-bad-air').checked,
        unstable: document.getElementById('hazard-unstable').checked,
        casualties: document.getElementById('hazard-casualties').checked,
        histoplasmosis: document.getElementById('hazard-histoplasmosis').checked,
        notes: document.getElementById('hazard-notes')?.value || ''
      },
      
      // Metadata
      lastUpdated: new Date().toISOString(),
      updatedBy: document.getElementById('logged-in-user')?.textContent.replace('Logged in as: ', '')
    };
    
    // Add created date for new caves
    if (isNewCave) {
      updatedCave.createdDate = new Date().toISOString();
      updatedCave.createdBy = document.getElementById('logged-in-user')?.textContent.replace('Logged in as: ', '');
    }
    
    // Process entrances
    updatedCave.entrances = [];
    
    // First, add the main entrance
    updatedCave.entrances.push({
      name: "Main Entrance",
      entranceType: document.getElementById('edit-entrance-type').value || '',
      fieldIndication: document.getElementById('edit-field-indication').value || '',
      entryStatus: document.getElementById('edit-entry-status').value || '',
      locationAccuracy: document.getElementById('edit-location-accuracy').value || '',
      latitude: updatedCave.latitude,
      longitude: updatedCave.longitude,
      elevation: document.getElementById('entrance-elevation-1')?.value || ''
    });
    
    // Then process additional entrances if any
    const entranceCount = parseInt(document.getElementById('edit-num-entrances').value, 10) || 0;
    if (entranceCount > 0) {
      for (let i = 2; i <= entranceCount + 1; i++) {
        const entrance = {
          name: document.getElementById(`entrance-name-${i}`)?.value || '',
          entranceType: document.getElementById(`entrance-type-${i}`)?.value || '',
          fieldIndication: document.getElementById(`entrance-field-indication-${i}`)?.value || '',
          entryStatus: document.getElementById(`entrance-entry-status-${i}`)?.value || '',
          locationAccuracy: document.getElementById(`entrance-location-accuracy-${i}`)?.value || '',
          latitude: parseFloat(document.getElementById(`entrance-latitude-${i}`)?.value) || null,
          longitude: parseFloat(document.getElementById(`entrance-longitude-${i}`)?.value) || null,
          elevation: document.getElementById(`entrance-elevation-${i}`)?.value || ''
        };
        updatedCave.entrances.push(entrance);
      }
    }
    
    // Members can't write directly to the cave database (POST
    // /api/save-cave-database is admin/webmaster-only on the server) - their
    // edits and new-cave proposals go into the review queue instead, for a
    // webmaster to approve or reject on the Pending Submissions tab. Admins
    // and webmasters keep the existing direct-save behavior below.
    if (editingSubmission) {
      updateMySubmission(updatedCave, countyCode);
      return;
    }
    const currentRole = FCSRole.get();
    if (currentRole === 'member') {
      submitCaveProposalForReview(updatedCave, isNewCave, caveId, stateCode, countyCode);
      return;
    }

    // Show saving indicator
    const saveBtn = document.querySelector('#edit-actions-container button[type="submit"]');
    if (saveBtn) {
      const originalText = saveBtn.textContent;
      saveBtn.textContent = "Saving...";
      saveBtn.disabled = true;
    }

    // Undoes the local update below if the server doesn't save it
    let undoLocalUpdate = () => {};

    // Handle existing cave updates BEFORE server call
    if (!isNewCave) {
      // Update existing cave
      const caveIndex = caveDataStore.findIndex(c => c.id === caveId);
      if (caveIndex !== -1) {
        // Preserve any properties from the original object that we haven't explicitly changed
        const originalCave = caveDataStore[caveIndex];
        for (const key in originalCave) {
          if (!updatedCave.hasOwnProperty(key)) {
            updatedCave[key] = originalCave[key];
          }
        }
        caveDataStore[caveIndex] = updatedCave;
        undoLocalUpdate = () => {
          const i = caveDataStore.findIndex(c => c === updatedCave);
          if (i !== -1) caveDataStore[i] = originalCave;
          if (window.caveDatabase) {
            const j = window.caveDatabase.findIndex(c => c === updatedCave);
            if (j !== -1) window.caveDatabase[j] = originalCave;
          }
        };
      } else {
        alert("Cave not found in database.");
        return;
      }
      
      // Also update in window.caveDatabase if it exists
      if (window.caveDatabase) {
        const dbIndex = window.caveDatabase.findIndex(c => c.id === caveId);
        if (dbIndex !== -1) {
          window.caveDatabase[dbIndex] = updatedCave;
        }
      }
    }
    
    // Save to server
    fetchWithRetry('/api/save-cave-database', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        cave: updatedCave,
        action: isNewCave ? 'createNew' : 'updateSingle',
        // A webmaster's chosen ID (the server checks it's free)
        ...(isNewCave && currentRoleName() === 'webmaster' && newCaveIdPrefix ? { requestedId: caveId } : {})
      })
    })
    .then(async response => {
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        const err = new Error(body.error || 'Server save failed');
        err.userMessage = body.error;
        throw err;
      }
      return response.json();
    })
    .then(data => {
      console.log("✅ Server response:", data);
      
      // Handle NEW CAVE after successful server response
      if (isNewCave && data.caveId) {
        // Set the server-generated ID
        updatedCave.id = data.caveId;
        
        // Update the form display with the real ID
        document.getElementById('edit-cave-id').value = data.caveId;
        
        // NOW add to local data stores with the correct ID
        caveDataStore.push(updatedCave);
        
        // Also add to window.caveDatabase if it exists
        if (window.caveDatabase) {
          window.caveDatabase.push(updatedCave);
        }
        
        console.log(`✅ Added new cave to local stores with ID: ${data.caveId}`);
      }
      
      // Reset button state
      if (saveBtn) {
        saveBtn.textContent = "Save Changes";
        saveBtn.disabled = false;
      }
      
      // Remove new cave mode class
      document.getElementById('edit-cave-form').classList.remove('new-cave-mode');
      leaveNewCaveIdMode();

      // The save to the server already fully succeeded at this point -
      // say so unconditionally. Everything below (refreshing the dropdown/
      // map/stats/table, offering a backup download) is best-effort
      // post-save housekeeping; a bug in any of it is a separate problem
      // from whether the save worked, and must never be reported through
      // the same "could not save" message below, which would be actively
      // false and only make someone re-save (or worse, assume they lost
      // an edit) that already went through.
      alert(isNewCave ? `✅ New cave created successfully with ID: ${data.caveId || updatedCave.id}` : "✅ Cave updated successfully.");
      setTimeout(returnToMapAfterEdit, 0);

      try {
        // Update dropdowns and views
        populateEditCaveDropdown();
        if (map && cavesLayer) loadCavesToMap();
        if (document.getElementById('statistics').classList.contains('active')) updateStatistics();
        if (document.getElementById('cave-database').classList.contains('active')) loadFcsDatabaseTable();
        // (No "download the database?" prompt after saving: the site backs
        // itself up, and the form's Download Updated Database button is
        // still there for anyone who wants a copy.)
      } catch (refreshErr) {
        console.error("Cave saved successfully, but refreshing the page afterward failed:", refreshErr);
      }
    })
    .catch(error => {
      console.error("❌ Error saving to server:", error);
      
      // Reset button state
      if (saveBtn) {
        saveBtn.textContent = "Save Changes";
        saveBtn.disabled = false;
      }
      
      // Nothing was saved: say why, keep everything on the form so it can be
      // fixed and saved again, and don't show changes the server doesn't have
      undoLocalUpdate();
      alert(error.userMessage
        ? `⚠️ Not saved: ${error.userMessage}`
        : "⚠️ Could not save to the server. Nothing was changed - your entries are still on the form, so please try again.");
      if (isNewCave && /already used|must be|can't be zero/i.test(error.userMessage || '')) {
        document.getElementById('edit-cave-id').focus();
      }
    });
  }

  // Enhance the existing select change handler
  const originalDropdownHandler = document.getElementById('edit-cave-select').onchange;
  document.getElementById('edit-cave-select').addEventListener('change', function() {
    stopEditingSubmission(false);
    if (!window.__editOpeningFromMap) window.__editReturnToMap = null;
    // Remove new cave mode if active
    document.getElementById('edit-cave-form').classList.remove('new-cave-mode');
    leaveNewCaveIdMode();
    
    // Reset the save button text
    const saveBtn = document.querySelector('#edit-actions-container button[type="submit"]');
    if (saveBtn) {
      saveBtn.textContent = "Save Changes";
    }
  });

  // Initialize cave maps functionality
  // Cave maps management - support multiple overlays
  let activeCaveMaps = new Map(); // Map of mapId -> {layer, mapData, opacity}
  let caveMapCounter = 0; // For unique IDs

  // Initialize cave maps functionality
  function initializeCaveMaps() {
    console.log("Initializing cave maps with multi-overlay support...");
    
    if (typeof GeoRasterLayer === 'undefined') {
      console.warn("GeoRasterLayer not available - GeoTIFF support disabled");
    }
    if (typeof shp === 'undefined') {
      console.warn("shp.js not available - Shapefile support disabled");
    }
    
    loadAvailableCaveMaps();
    
    // Set up event listeners
    const addMapBtn = document.getElementById('add-cave-map-btn');
    const clearAllBtn = document.getElementById('clear-all-cave-maps');
    const downloadAllBtn = document.getElementById('download-all-active-maps');
    
    // Overlay search (as you type) and type filter
    const overlaySearch = document.getElementById('cave-maps-overlay-search');
    if (overlaySearch) overlaySearch.addEventListener('input', populateCaveMapDropdown);
    const overlayType = document.getElementById('cave-maps-overlay-type');
    if (overlayType) overlayType.addEventListener('change', populateCaveMapDropdown);

    const overlayManage = document.getElementById('cave-map-overlay-manage');
    if (overlayManage) overlayManage.hidden = !FCSRole.isWebmaster();
    const renameMapBtn = document.getElementById('rename-cave-map-btn');
    if (renameMapBtn) {
      renameMapBtn.hidden = !FCSRole.isWebmaster();
      renameMapBtn.addEventListener('click', async () => {
        const id = document.getElementById('cave-maps-select').value;
        const m = availableCaveMaps.find((x) => x.id === id);
        if (!m) { alert('Pick a map in the list first.'); return; }
        if (activeCaveMaps.has(id)) { alert('Take it off the map first (the × beside it under Active Cave Map Overlays), then rename it.'); return; }
        const key = id.replace('_', ':');
        const done = await renameMapFile(key, m.name, m.type === 'shapefile' ? 'every part of the shapefile is renamed' : 'GeoTIFF');
        if (!done) return;
        await loadAvailableCaveMaps();
        const sel = document.getElementById('cave-maps-select');
        const newId = done.key.replace(':', '_');
        if ([...sel.options].some((o) => o.value === newId)) sel.value = newId;
        if (window.MapPairing) window.MapPairing.load();
      });
    }
    const deleteMapBtn = document.getElementById('delete-cave-map-btn');
    if (deleteMapBtn) {
      deleteMapBtn.hidden = !FCSRole.isWebmaster();
      deleteMapBtn.addEventListener('click', async () => {
        const id = document.getElementById('cave-maps-select').value;
        const m = availableCaveMaps.find((x) => x.id === id);
        if (!m) { alert('Pick a map in the list first.'); return; }
        if (activeCaveMaps.has(id)) { alert('Take it off the map first (the × beside it under Active Cave Map Overlays), then delete it.'); return; }
        const done = await deleteMapFile(id.replace('_', ':'), m.name, m.type === 'shapefile' ? 'shapefile — every part of it' : 'GeoTIFF');
        if (!done) return;
        await loadAvailableCaveMaps();
        if (window.MapPairing) window.MapPairing.load();
      });
    }
    if (addMapBtn) {
      addMapBtn.addEventListener('click', addSelectedCaveMap);
    }
    
    if (clearAllBtn) {
      clearAllBtn.addEventListener('click', clearAllCaveMaps);
    }
    
    if (downloadAllBtn) {
      downloadAllBtn.addEventListener('click', downloadAllActiveMaps);
    }
  }

  // Add selected cave map as new overlay
  // Zooms the Interactive Map to a cave map overlay, centred, and scrolls
  // the map into view (the overlay list sits below it)
  function zoomToCaveMap(layer) {
    let b = null;
    try { b = layer && typeof layer.getBounds === 'function' ? layer.getBounds() : null; } catch (_) { b = null; }
    if (!b || !b.isValid || !b.isValid()) return false;
    map.invalidateSize();
    map.fitBounds(b, { padding: [30, 30], maxZoom: 20 });
    const box = document.getElementById('map-container');
    if (box && box.scrollIntoView) {
      const r = box.getBoundingClientRect();
      if (r.top < 0 || r.bottom > window.innerHeight) box.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    return true;
  }

  // Webmasters: rename a map file (POST /api/cave-maps/rename). Asks for the
  // new name; resolves the server's reply, or null if cancelled or refused.
  async function renameMapFile(key, current, kindNote) {
    const typed = prompt(`New name for ${current}${kindNote ? ` (${kindNote})` : ''}:\nLetters, numbers, - and _ (spaces become _). The file type stays the same.`, current);
    if (typed === null || !typed.trim() || typed.trim() === current) return null;
    try {
      const res = await fetch('/api/cave-maps/rename', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key, name: typed.trim() }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `The server said ${res.status}`);
      return data;
    } catch (err) {
      alert(`Couldn't rename it: ${err.message}`);
      return null;
    }
  }

  // Webmasters: delete a map file for good (POST /api/cave-maps/delete),
  // after a confirm. Resolves the server's reply, or null.
  async function deleteMapFile(key, label, kindNote) {
    if (!confirm(`Delete ${label}${kindNote ? ` (${kindNote})` : ''} from the server?\n\nThis can't be undone. Its pairing with a cave is removed too.`)) return null;
    try {
      const res = await fetch('/api/cave-maps/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `The server said ${res.status}`);
      return data;
    } catch (err) {
      alert(`Couldn't delete it: ${err.message}`);
      return null;
    }
  }

  async function addSelectedCaveMap() {
    const select = document.getElementById('cave-maps-select');
    const selectedMapId = select.value;
    
    if (!selectedMapId) {
      alert("Please select a cave map first");
      return;
    }
    
    // Already on the map: just go to it
    if (activeCaveMaps.has(selectedMapId)) {
      zoomToCaveMap(activeCaveMaps.get(selectedMapId).layer);
      select.value = '';
      return;
    }
    
    const selectedMap = availableCaveMaps.find(m => m.id === selectedMapId);
    if (!selectedMap) return;
    
    console.log("Adding cave map overlay:", selectedMap.name);
    
    // Show loading indicator
    showLoadingIndicator(true, `Loading ${selectedMap.name}...`);
    
    try {
      let layer = null;
      
      // Create the layer based on type
      if (selectedMap.type === 'geotiff') {
        layer = await createGeoTIFFLayer(selectedMap);
      } else if (selectedMap.type === 'shapefile') {
        layer = await createShapefileLayer(selectedMap);
      }
      
      if (layer) {
        // Add to map
        layer.addTo(map);
        
        // Store in active maps
        const mapEntry = {
          layer: layer,
          mapData: selectedMap,
          opacity: 0.7,
          id: selectedMapId + '_' + (++caveMapCounter)
        };
        
        activeCaveMaps.set(selectedMapId, mapEntry);
        
        // Update UI
        updateActiveCaveMapsDisplay();

        // Take the member to it: zoomed in, the cave map in the middle
        zoomToCaveMap(layer);
        
        console.log(`Successfully added cave map: ${selectedMap.name}`);
      }
      
    } catch (error) {
      console.error("Error adding cave map:", error);
      alert(`Error loading ${selectedMap.name}: ${error.message}`);
    } finally {
      showLoadingIndicator(false);
      // Reset selection
      select.value = '';
    }
  }

  // Create GeoTIFF layer (extracted from existing code)
  async function createGeoTIFFLayer(selectedMap) {
    if (typeof parseGeoraster === 'undefined' || typeof GeoRasterLayer === 'undefined') {
      throw new Error("GeoTIFF libraries not available");
    }
    
    if (typeof proj4 !== 'undefined' && proj4 && !proj4.defs["EPSG:4269"]) {
      proj4.defs("EPSG:4269", "+proj=longlat +datum=NAD83 +no_defs");
    }

    // Big GeoTIFFs are read in pieces: only the part of the map in view, at
    // the detail the zoom needs, using range requests (the file server and
    // this server both support them). That only works well for a
    // Cloud-Optimized GeoTIFF (tiled, with overviews); any other big file
    // would mean reading all of it, so small files are simply downloaded
    // whole, and big non-optimized ones only after asking.
    const MB = 1024 * 1024;
    const WHOLE_FILE_MB = 40, MAX_WHOLE_FILE_MB = 300;
    const sizeMb = (selectedMap.size || 0) / MB;
    const url = selectedMap.url + '?t=' + Date.now();
    let georaster = null, inPieces = false;
    if (sizeMb > WHOLE_FILE_MB) {
      const absolute = new URL(withAuthToken(url), window.location.href).href;
      const streamed = await parseGeoraster(absolute);
      const tiff = streamed && streamed._geotiff;
      let optimized = false;
      if (tiff) {
        try {
          const first = await tiff.getImage(0);
          optimized = first.isTiled && (await tiff.getImageCount()) > 1;
        } catch (_) { optimized = false; }
      }
      if (optimized) {
        georaster = streamed;
        inPieces = true;
      } else if (sizeMb > MAX_WHOLE_FILE_MB) {
        throw new Error(`this GeoTIFF is ${Math.round(sizeMb)} MB and isn't cloud-optimized, so it would have to be loaded whole - too big for a browser. ` +
          'A webmaster can convert it to a Cloud-Optimized GeoTIFF (see the file server setup guide) and it will then load in pieces.');
      } else if (!confirm(`${selectedMap.name} is ${Math.round(sizeMb)} MB and isn't cloud-optimized, so the whole file has to load first. That can be slow, especially on a phone. Load it anyway?`)) {
        return null;
      }
    }
    if (!georaster) {
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }
      const arrayBuffer = await response.arrayBuffer();
      if (arrayBuffer.byteLength === 0) {
        throw new Error("Empty file received");
      }
      georaster = await parseGeoraster(arrayBuffer);
    }
    
    if (!map.getPane('caveMapsPane')) {
      map.createPane('caveMapsPane');
      map.getPane('caveMapsPane').style.zIndex = 450;
    }
    
    return new GeoRasterLayer({
      georaster,
      pane: 'caveMapsPane',
      opacity: 0.7,
      // in pieces: fewer, smaller reads per map tile
      resolution: inPieces ? 256 : 1000,
      pixelValuesToColorFn: function(pixelValues) {
        if (!pixelValues || pixelValues.length < 3) return null;
        const r = pixelValues[0], g = pixelValues[1], b = pixelValues[2];
        if ([r, g, b].every(v => v === 256)) return null;
        return `rgba(${r}, ${g}, ${b}, 0.7)`;
      },
      debugLevel: 0
    });
  }

  // Create Shapefile layer (extracted from existing code)
  async function createShapefileLayer(selectedMap) {
    if (typeof shp === 'undefined') {
      throw new Error("shp.js library not available");
    }
    
    const baseName = selectedMap.name;
    const validationResponse = await fetch(`/api/cave-maps/validate/shapefile/${baseName}`);
    const validation = await validationResponse.json();
    
    if (!validation.isValid) {
      const missingFiles = Object.entries(validation.files)
        .filter(([ext, info]) => ext !== 'prj' && !info.exists)
        .map(([ext]) => ext);
      throw new Error(`Shapefile incomplete. Missing: ${missingFiles.join(', ')}`);
    }
    
    let shapefileUrl;
    if (selectedMap.url.endsWith('.zip')) {
      shapefileUrl = new URL(selectedMap.url, window.location.origin).href;
    } else if (selectedMap.url.endsWith('.shp')) {
      const basePath = selectedMap.url.replace(/\.shp$/, '');
      shapefileUrl = new URL(basePath, window.location.origin).href;
    } else {
      shapefileUrl = new URL(selectedMap.url, window.location.origin).href;
    }
    
    const urlWithCache = shapefileUrl + '?t=' + Date.now();
    const geojson = await shp(urlWithCache);
    
    if (!geojson || (!geojson.features && !Array.isArray(geojson))) {
      throw new Error("Invalid GeoJSON received from shapefile");
    }
    
    if (!map.getPane('caveMapsPane')) {
      map.createPane('caveMapsPane');
      map.getPane('caveMapsPane').style.zIndex = 450;
    }
    
    return L.geoJSON(geojson, {
      pane: 'caveMapsPane',
      style: function(feature) {
        const geometryType = feature.geometry.type;
        return {
          color: '#FF6B35',
          weight: geometryType.includes('Point') ? 1 : 3,
          opacity: 0.7,
          fillColor: '#FF6B35',
          fillOpacity: 0.3
        };
      },
      pointToLayer: function(feature, latlng) {
        return L.circleMarker(latlng, {
          radius: 8,
          fillColor: '#FF6B35',
          color: '#000',
          weight: 2,
          opacity: 0.7,
          fillOpacity: 0.5
        });
      },
      onEachFeature: function(feature, layer) {
        let popupContent = '<div><h4>Cave Map Feature</h4>';
        if (feature.properties && Object.keys(feature.properties).length > 0) {
          Object.entries(feature.properties).forEach(([key, value]) => {
            if (value !== null && value !== undefined && value !== '') {
              // Shapefile attributes are whatever the uploaded file contains: escape them
              popupContent += `<p><strong>${escapeStatsHtml(key)}:</strong> ${escapeStatsHtml(value)}</p>`;
            }
          });
        }
        popupContent += '</div>';
        layer.bindPopup(popupContent);
      }
    });
  }

  // Update the display of active cave maps
  function updateActiveCaveMapsDisplay() {
    const container = document.getElementById('active-cave-maps-list');
    const downloadAllBtn = document.getElementById('download-all-active-maps');
    
    if (activeCaveMaps.size === 0) {
      container.innerHTML = '<em style="color: #888;">No cave maps active</em>';
      if (downloadAllBtn) downloadAllBtn.disabled = true;
      return;
    }
    
    if (downloadAllBtn) downloadAllBtn.disabled = false;
    
    let html = '';
    activeCaveMaps.forEach((mapEntry, mapId) => {
      const map = mapEntry.mapData;
      const opacity = Math.round((1 - mapEntry.opacity) * 100); // Convert to transparency percentage
      
      html += `
        <div class="active-map-item" style="margin-bottom: 8px; padding: 8px; border: 1px solid #ddd; border-radius: 4px; background: #f9f9f9;">
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 5px;">
            <strong style="font-size: 12px;">${escapeStatsHtml(map.name)}</strong>
            <div>
              <button type="button" data-click="zoomToCaveMapById(${escapeStatsHtml(JSON.stringify(String(mapId)))})" title="Zoom the map to this cave map" style="padding: 2px 6px; font-size: 10px; margin-right: 3px;">⌖ Go to</button>
              <button data-click="downloadCaveMapById(${escapeStatsHtml(JSON.stringify(String(mapId)))})" style="padding: 2px 6px; font-size: 10px; margin-right: 3px;" class="btn-success">↓</button>
              <button data-click="removeCaveMapById(${escapeStatsHtml(JSON.stringify(String(mapId)))})" style="padding: 2px 6px; font-size: 10px;" class="btn-danger">×</button>
            </div>
          </div>
          <div style="display: flex; align-items: center; gap: 8px;">
            <label style="font-size: 10px; margin: 0;">Transparency:</label>
            <input type="range" min="0" max="100" value="${opacity}" 
                  data-change="updateCaveMapOpacity(${escapeStatsHtml(JSON.stringify(String(mapId)))}, this.value)"
                  style="flex: 1; height: 4px;">
            <span style="font-size: 10px; min-width: 30px;">${opacity}%</span>
          </div>
        </div>
      `;
    });
    
    container.innerHTML = html;
  }

  function zoomToCaveMapById(mapId) {
    const e = activeCaveMaps.get(mapId);
    if (e) zoomToCaveMap(e.layer);
  }
  window.zoomToCaveMapById = zoomToCaveMapById;

  // Remove specific cave map
  function removeCaveMapById(mapId) {
    const mapEntry = activeCaveMaps.get(mapId);
    if (mapEntry && map.hasLayer(mapEntry.layer)) {
      map.removeLayer(mapEntry.layer);
      activeCaveMaps.delete(mapId);
      updateActiveCaveMapsDisplay();
      console.log("Removed cave map:", mapEntry.mapData.name);
    }
  }

  // Download specific cave map
  function downloadCaveMapById(mapId) {
    const mapEntry = activeCaveMaps.get(mapId);
    if (mapEntry) {
      const link = document.createElement('a');
      link.href = mapEntry.mapData.url;
      link.download = mapEntry.mapData.name;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    }
  }

  // Update opacity for specific cave map
  function updateCaveMapOpacity(mapId, transparencyValue) {
    const mapEntry = activeCaveMaps.get(mapId);
    if (mapEntry) {
      const opacity = (100 - parseInt(transparencyValue, 10)) / 100;
      mapEntry.opacity = opacity;
      
      try {
        if (typeof mapEntry.layer.setOpacity === 'function') {
          mapEntry.layer.setOpacity(opacity);
        } else if (mapEntry.layer.setStyle) {
          mapEntry.layer.setStyle({
            opacity: opacity,
            fillOpacity: opacity * 0.3
          });
        }
      } catch (error) {
        console.error("Error updating opacity:", error);
      }
    }
  }

  // Clear all cave maps
  function clearAllCaveMaps() {
    if (activeCaveMaps.size === 0) {
      alert("No active cave maps to clear");
      return;
    }
    
    if (confirm(`Remove all ${activeCaveMaps.size} active cave map(s)?`)) {
      activeCaveMaps.forEach((mapEntry) => {
        if (map.hasLayer(mapEntry.layer)) {
          map.removeLayer(mapEntry.layer);
        }
      });
      
      activeCaveMaps.clear();
      updateActiveCaveMapsDisplay();
      console.log("Cleared all cave maps");
    }
  }

  // Download all active maps
  function downloadAllActiveMaps() {
    if (activeCaveMaps.size === 0) {
      alert("No active cave maps to download");
      return;
    }
    
    activeCaveMaps.forEach((mapEntry) => {
      setTimeout(() => {
        const link = document.createElement('a');
        link.href = mapEntry.mapData.url;
        link.download = mapEntry.mapData.name;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
      }, 100); // Small delay between downloads
    });
  }

  // Remove the old single-layer functions and update the initialization
  // Remove these old functions: toggleCaveMapLayer, removeCaveMapLayer, loadSelectedCaveMap, updateCaveMapOpacity, getCaveMapOpacity

  // Wired to the "Upload Maps" button in the Cave Maps admin panel, which
  // had no matching function defined at all (a ReferenceError on click, and
  // the file input beside it did nothing). Sends the selected GeoTIFF/
  // shapefile files to the server, which now actually stores them (see
  // POST /api/cave-maps/upload in server.js).
  // The Upload Cave Maps box's cave picker (js/cave-picker.js): a map can't
  // be uploaded until the cave it goes with is picked
  let mapUploadCavePicker = null;
  function mountMapUploadCavePicker() {
    const box = document.getElementById('cave-map-upload-cave-picker');
    const go = document.getElementById('cave-map-upload-go');
    if (!box || !window.FCSCavePicker) return;
    const bulk = document.getElementById('cave-map-upload-bulk');
    const bulkRow = document.getElementById('cave-map-upload-bulk-row');
    const isWebmaster = window.FCSRole && FCSRole.get() === 'webmaster';
    if (bulkRow) bulkRow.style.display = isWebmaster ? 'block' : 'none';
    const refresh = () => {
      const bulkOn = !!(isWebmaster && bulk && bulk.checked);
      box.style.display = bulkOn ? 'none' : '';
      const ok = bulkOn || !!(mapUploadCavePicker && mapUploadCavePicker.value());
      if (go) { go.disabled = !ok; go.title = ok ? '' : 'Pick the cave first'; }
    };
    mapUploadCavePicker = FCSCavePicker.mount(box, { onChange: refresh });
    if (bulk) bulk.addEventListener('change', refresh);
    refresh();
  }
  function mapUploadIsBulk() {
    const bulk = document.getElementById('cave-map-upload-bulk');
    return !!(bulk && bulk.checked && window.FCSRole && FCSRole.get() === 'webmaster');
  }

  async function uploadCaveMaps() {
    const input = document.getElementById('cave-map-upload');
    if (!input || !input.files || input.files.length === 0) {
      alert('Please choose one or more files to upload first.');
      return;
    }

    if (!mapUploadCavePicker) mountMapUploadCavePicker();
    const bulkUpload = mapUploadIsBulk();
    const linkCave = bulkUpload ? '' : (mapUploadCavePicker ? mapUploadCavePicker.value() : '');
    if (!linkCave && !bulkUpload) {
      if (mapUploadCavePicker) mapUploadCavePicker.flag('Pick the cave these maps go with first: search for it or choose it from the list.');
      else alert('Pick the cave these maps go with first.');
      return;
    }
    const files = Array.from(input.files);

    // Straight to the data server, one file at a time, each with a progress
    // bar and a virus scan. Without a data server: through this website.
    let holder = document.getElementById('cave-map-upload-progress');
    if (!holder) {
      holder = document.createElement('div');
      holder.id = 'cave-map-upload-progress';
      input.parentNode.appendChild(holder);
    }
    holder.innerHTML = '';
    let direct = true;
    const stored = [];
    for (const file of files) {
      const bar = FCSUpload.progress(holder, file.name);
      try {
        const result = await FCSUpload.send(file, { kind: 'map', caveId: (linkCave || '').trim(), bulk: bulkUpload, onProgress: (f, phase) => bar.update(f, phase) });
        if (!result) { holder.removeChild(bar.element); direct = false; break; }
        bar.done(`${result.message || 'Uploaded'} ✓${result.pendingReview ? ' Until then only you can see it.' : ''}`);
        showSkippedMapFiles(bar.element, result.skipped);
        stored.push(file.name);
      } catch (err) {
        bar.fail(`Not uploaded: ${err.message}`);
      }
    }
    if (direct) {
      if (stored.length) {
        input.value = '';
        if (typeof loadAvailableCaveMaps === 'function') loadAvailableCaveMaps();
        if (typeof loadCaveMapsCollection === 'function') loadCaveMapsCollection();
      }
      return;
    }

    const formData = new FormData();
    if (linkCave && linkCave.trim()) formData.append('caveId', linkCave.trim());
    if (bulkUpload) formData.append('bulk', '1');
    files.forEach(file => formData.append('mapFiles', file));

    try {
      const response = await fetch('/api/cave-maps/upload', {
        method: 'POST',
        body: formData
      });
      const result = await response.json();
      if (!response.ok) {
        throw new Error(result.error || 'Upload failed');
      }
      alert(result.message || 'Upload complete.');
      if (result.skipped && result.skipped.length) {
        const note = document.createElement('div');
        holder.appendChild(note);
        showSkippedMapFiles(note, result.skipped);
      }
      input.value = '';
      if (typeof loadAvailableCaveMaps === 'function') loadAvailableCaveMaps();
        if (typeof loadCaveMapsCollection === 'function') loadCaveMapsCollection();
    } catch (error) {
      console.error('Cave map upload failed:', error);
      alert('Upload failed: ' + error.message);
    }
  }

  // The files from an upload (most often a zip) that weren't stored, and why
  function showSkippedMapFiles(container, skipped) {
    if (!container || !Array.isArray(skipped) || !skipped.length) return;
    const box = document.createElement('details');
    box.style.cssText = 'margin: 4px 0 8px; font-size: 13px; color: #92400e;';
    const sum = document.createElement('summary');
    sum.textContent = `${skipped.length} file${skipped.length === 1 ? ' was' : 's were'} skipped — tap to see why`;
    const ul = document.createElement('ul');
    ul.style.cssText = 'margin: 4px 0 0 18px; max-height: 240px; overflow-y: auto;';
    skipped.forEach((s) => {
      const li = document.createElement('li');
      li.textContent = `${s.name}: ${s.reason}`;
      ul.appendChild(li);
    });
    box.append(sum, ul);
    container.appendChild(box);
  }

  // Load available cave maps from server
  async function loadAvailableCaveMaps() {
    console.log("Loading available cave maps from server...");
    
    try {
      const response = await fetch('/api/cave-maps/list');
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }
      const maps = await response.json();
      availableCaveMaps = maps;
      populateCaveMapDropdown();
      console.log(`Loaded ${maps.length} available cave maps:`, maps);
    } catch (error) {
      console.error("Error loading cave maps:", error);
      availableCaveMaps = [];
      
      // Show user-friendly message in dropdown
      const select = document.getElementById('cave-maps-select');
      if (select) {
        select.innerHTML = '<option value="">No cave maps found - check server connection</option>';
      }
    }
  }

  // The overlay type filter: the kinds in the list (GeoTIFF, Shapefile),
  // with how many of each; the one picked stays picked if still there
  const OVERLAY_TYPE_NAMES = { geotiff: 'GeoTIFF', shapefile: 'Shapefile' };
  function fillOverlayTypes() {
    const sel = document.getElementById('cave-maps-overlay-type');
    if (!sel) return;
    const was = sel.value;
    const counts = {};
    availableCaveMaps.forEach((m) => { counts[m.type] = (counts[m.type] || 0) + 1; });
    sel.innerHTML = `<option value="">All types (${availableCaveMaps.length})</option>`;
    Object.keys(counts).sort().forEach((t) => {
      const o = document.createElement('option');
      o.value = t; o.textContent = `${OVERLAY_TYPE_NAMES[t] || t.toUpperCase()} (${counts[t]})`;
      sel.appendChild(o);
    });
    sel.value = counts[was] ? was : '';
  }

  // Populate the cave map dropdown (keeping the overlay search and type)
  function populateCaveMapDropdown() {
    const select = document.getElementById('cave-maps-select');
    if (!select) return;
    fillOverlayTypes();
    const was = select.value;
    const term = ((document.getElementById('cave-maps-overlay-search') || {}).value || '').toLowerCase().trim();
    const type = (document.getElementById('cave-maps-overlay-type') || {}).value || '';
    
    select.innerHTML = '<option value="">-- Select a cave map --</option>';
    
    if (availableCaveMaps.length === 0) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = 'No cave maps found - add files to cave-maps folder';
      option.disabled = true;
      select.appendChild(option);
      return;
    }

    const shown = availableCaveMaps.filter((m) =>
      (!type || m.type === type) &&
      (!term || String(m.name || '').toLowerCase().includes(term) || String(m.filename || '').toLowerCase().includes(term)));
    if (!shown.length) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = 'No overlays match';
      option.disabled = true;
      select.appendChild(option);
      return;
    }
    
    shown.forEach(map => {
      const option = document.createElement('option');
      option.value = map.id;
      const sizeStr = formatFileSize(map.size || 0);
      option.textContent = `${map.name} (${map.type.toUpperCase()}) - ${sizeStr}${map.pendingReview ? ' - waiting for approval' : ''}`;
      select.appendChild(option);
    });
    if (was && shown.some((m) => m.id === was)) select.value = was;
  }

  // Format file size
  function formatFileSize(bytes) {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  }

  // Show/hide loading indicator
  function showLoadingIndicator(show, message = 'Loading...') {
    let indicator = document.getElementById('map-loading-indicator');
    
    if (show && !indicator) {
      indicator = document.createElement('div');
      indicator.id = 'map-loading-indicator';
      indicator.style.cssText = `
        position: absolute;
        top: 50%;
        left: 50%;
        transform: translate(-50%, -50%);
        background: rgba(42, 77, 105, 0.95);
        color: white;
        padding: 20px 30px;
        border-radius: 8px;
        z-index: 1000;
        font-weight: bold;
        box-shadow: 0 4px 8px rgba(0,0,0,0.3);
        text-align: center;
      `;
      indicator.innerHTML = `
        <div style="margin-bottom: 10px;">📊</div>
        <div>${escapeStatsHtml(message)}</div>
        <div style="margin-top: 10px; font-size: 12px; opacity: 0.8;">Please wait...</div>
      `;
      document.getElementById('map-container').appendChild(indicator);
    } else if (!show && indicator) {
      indicator.remove();
    } else if (show && indicator) {
      indicator.querySelector('div:nth-child(2)').textContent = message;
    }
  }

  // Add this function to debug cave map issues
  function debugCaveMaps() {
    console.log("=== Cave Maps Debug ===");
    console.log("Libraries loaded:");
    console.log("- shp:", typeof shp !== 'undefined');
    console.log("- parseGeoraster:", typeof parseGeoraster !== 'undefined');
    console.log("- GeoRasterLayer:", typeof GeoRasterLayer !== 'undefined');
    console.log("Available cave maps:", availableCaveMaps);
    console.log("Current layer:", caveMapLayer);
    console.log("Map exists:", !!map);
    
    if (caveMapLayer && map) {
      console.log("Layer on map:", map.hasLayer(caveMapLayer));
    }
    
    // Test server connectivity
    fetch('/api/cave-maps/list')
      .then(response => {
        console.log("API test successful:", response.status);
        return response.json();
      })
      .then(data => console.log("API data:", data))
      .catch(err => console.error("API test failed:", err));
  }

  // Call this in browser console to debug: debugCaveMaps()

  // Update the existing cave maps select event listener to enable download
  document.addEventListener('DOMContentLoaded', function() {
    // ... existing code ...
    
    // Update the cave maps select handler
    const caveMapsSelect = document.getElementById('cave-maps-select');
    if (caveMapsSelect) {
      caveMapsSelect.addEventListener('change', function() {
        const mapId = this.value;
        const downloadBtn = document.getElementById('download-selected-cave-map');
        
        if (mapId) {
          // Find the selected map data
          selectedInteractiveCaveMap = availableCaveMaps.find(m => m.id === mapId);
          
          // Enable download button
          if (downloadBtn) {
            downloadBtn.disabled = false;
            downloadBtn.textContent = `Download ${selectedInteractiveCaveMap ? selectedInteractiveCaveMap.name : 'Map'}`;
          }
          
          // Load the map if overlay is enabled
          const overlayToggle = document.getElementById('cave-maps-toggle');
          if (overlayToggle && overlayToggle.checked) {
            loadSelectedCaveMap(mapId);
          }
        } else {
          // Disable download button when no map selected
          selectedInteractiveCaveMap = null;
          if (downloadBtn) {
            downloadBtn.disabled = true;
            downloadBtn.textContent = 'Download Selected Map';
          }
        }
      });
    }
    
    // Add download button event listener
    const downloadBtn = document.getElementById('download-selected-cave-map');
    if (downloadBtn) {
      downloadBtn.addEventListener('click', downloadSelectedInteractiveCaveMap);
    }
  });

  // Function to download the selected cave map from interactive map
  function downloadSelectedInteractiveCaveMap() {
    if (!selectedInteractiveCaveMap) {
      alert('Please select a cave map first');
      return;
    }
    
    try {
      // Create download link
      const link = document.createElement('a');
      link.href = selectedInteractiveCaveMap.url;
      link.download = selectedInteractiveCaveMap.name;
      
      // Add to DOM, click, and remove
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      
      console.log(`Downloaded cave map: ${selectedInteractiveCaveMap.name}`);
    } catch (error) {
      console.error('Error downloading cave map:', error);
      alert('Error downloading cave map. Please try again.');
    }
  }
  // Cave Maps Collection Variables
  let availableCaveMapsCollection = [];
  let selectedCaveMap = null;

  // Load available cave maps collection
  async function loadCaveMapsCollection() {
    console.log("Loading cave maps collection...");
    
    try {
      const response = await fetch('/api/cave-maps-collection/list'); // Correct endpoint
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }
      const maps = await response.json();
      availableCaveMapsCollection = maps;
      populateCaveMapsDropdown();
      console.log(`Loaded ${maps.length} cave maps in collection`);
      if (window.MapPairing) window.MapPairing.load();
    } catch (error) {
      console.error("Error loading cave maps collection:", error);
      availableCaveMapsCollection = [];
      
      const dropdown = document.getElementById('cave-maps-dropdown');
      if (dropdown) {
        dropdown.innerHTML = '<option value="">Error loading cave maps - check server</option>';
      }
    }
  }

  // A map's file type, as shown in the type filter: "PDF", "GIF", "JPG"…
  // (.jpeg/.jfif count as JPG, .tif as TIFF)
  function caveMapFileType(map) {
    const ext = (String(map.filename || '').match(/\.([A-Za-z0-9]+)$/) || [])[1] || '';
    const e = ext.toLowerCase();
    return e === 'jpeg' || e === 'jfif' ? 'JPG' : e === 'tif' ? 'TIFF' : (e ? e.toUpperCase() : 'Other');
  }

  // The type filter lists the types in the collection, with how many of
  // each; the one picked stays picked if it's still there
  function fillCaveMapTypes() {
    const sel = document.getElementById('cave-maps-type');
    if (!sel) return;
    const was = sel.value;
    const counts = {};
    availableCaveMapsCollection.forEach((m) => { const t = caveMapFileType(m); counts[t] = (counts[t] || 0) + 1; });
    sel.innerHTML = `<option value="">All file types (${availableCaveMapsCollection.length})</option>`;
    Object.keys(counts).sort().forEach((t) => {
      const o = document.createElement('option');
      o.value = t; o.textContent = `${t} (${counts[t]})`;
      sel.appendChild(o);
    });
    sel.value = counts[was] ? was : '';
  }

  // Populate cave maps dropdown (keeping the search and type filter)
  function populateCaveMapsDropdown() {
    fillCaveMapTypes();
    searchCaveMaps();
  }

  // Search cave maps: by name and file type
  function searchCaveMaps() {
    const dropdown = document.getElementById('cave-maps-dropdown');
    if (!dropdown) return;
    const searchTerm = (document.getElementById('cave-maps-search').value || '').toLowerCase().trim();
    const type = (document.getElementById('cave-maps-type') || {}).value || '';
    const was = dropdown.value;

    dropdown.innerHTML = '<option value="">-- Select a cave map --</option>';

    if (availableCaveMapsCollection.length === 0) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = 'No cave maps found - add files to cave-maps/cavemaps folder';
      option.disabled = true;
      dropdown.appendChild(option);
      return;
    }

    const filteredMaps = availableCaveMapsCollection.filter((map) =>
      (!searchTerm || map.name.toLowerCase().includes(searchTerm) || String(map.filename || '').toLowerCase().includes(searchTerm)) &&
      (!type || caveMapFileType(map) === type)
    );

    if (filteredMaps.length === 0) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = type && !searchTerm ? `No ${type} maps` : 'No maps found matching search term';
      option.disabled = true;
      dropdown.appendChild(option);
      return;
    }

    filteredMaps.forEach(map => {
      const option = document.createElement('option');
      option.value = map.filename;
      option.textContent = `${map.name} (${formatFileSize(map.size)})${map.pendingReview ? ' - waiting for approval' : ''}`;
      dropdown.appendChild(option);
    });
    if (was && filteredMaps.some((m) => m.filename === was)) dropdown.value = was;
  }

  // Clear cave maps search
  function clearCaveMapsSearch() {
    document.getElementById('cave-maps-search').value = '';
    const type = document.getElementById('cave-maps-type');
    if (type) type.value = '';
    searchCaveMaps();
  }

  // Show cave map preview
  function showCaveMapPreview(filename) {
    const previewContainer = document.getElementById('cave-map-preview');
    const loadingIndicator = document.getElementById('cave-map-loading');
    const noMapMessage = document.getElementById('no-map-selected');

    if (!filename) {
      if (previewContainer) previewContainer.style.display = 'none';
      if (noMapMessage) noMapMessage.style.display = 'block';
      if (loadingIndicator) loadingIndicator.style.display = 'none';
      return;
    }

    const map = availableCaveMapsCollection.find(m => m.filename === filename);
    if (!map) return;

    selectedCaveMap = map;

    // Safe URL (encodeURIComponent handles special characters like #)
    const safeUrl = withAuthToken(map.url || `/cave-maps/cavemaps/${encodeURIComponent(map.filename)}`);

    // Show loading spinner
    if (loadingIndicator) loadingIndicator.style.display = 'block';
    if (previewContainer) {
      previewContainer.innerHTML = ''; // Clear old preview content
      previewContainer.style.display = 'none';
    }
    if (noMapMessage) noMapMessage.style.display = 'none';

    // --- Create media preview (image or PDF) ---
    let mediaElement;
    // Files a browser can't show (CAD drawings, plain TIFF scans, HEIC
    // photos): no preview, just the download button
    const previewable = /\.(pdf|gif|jpe?g|jfif|png|bmp|webp)$/i.test(map.filename);

    if (!previewable) {
      mediaElement = document.createElement('p');
      mediaElement.style.cssText = 'padding: 30px; color: #555;';
      mediaElement.textContent = 'This kind of file can\'t be shown in the browser. Download it to open it.';
      setTimeout(() => { if (loadingIndicator) loadingIndicator.style.display = 'none'; if (previewContainer) previewContainer.style.display = 'block'; }, 0);
    } else if (map.filename.toLowerCase().endsWith(".pdf")) {
      // Drawn page by page with pdf.js: phone browsers (Chrome on Android)
      // can't show a PDF inside a page, so a frame stayed blank there
      mediaElement = document.createElement('div');
      mediaElement.className = 'cave-map-pdf-pages';
      mediaElement.style.cssText = 'display: flex; flex-direction: column; align-items: center; gap: 10px;';
      const status = document.createElement('div');
      status.style.cssText = 'color: #555; font-size: 14px;';
      status.textContent = 'Loading the PDF…';
      mediaElement.appendChild(status);
      const pagesEl = mediaElement;
      const stillShowing = () => selectedCaveMap === map;
      (async () => {
        try {
          const pdfjs = await loadPdfJs();
          const doc = await pdfjs.getDocument({ data: await fetchMapBytes(map.url || `/cave-maps/cavemaps/${encodeURIComponent(map.filename)}`) }).promise;
          if (!stillShowing()) { doc.destroy(); return; }
          if (loadingIndicator) loadingIndicator.style.display = 'none';
          if (previewContainer) previewContainer.style.display = 'block';
          const width = Math.min(2000, Math.round((previewContainer ? previewContainer.clientWidth || 800 : 800) * (window.devicePixelRatio || 1)));
          const PER = 10;
          let next = 1;
          const more = document.createElement('button');
          more.type = 'button';
          more.style.cssText = 'padding: 8px 16px;';
          const openLink = document.createElement('a');
          openLink.href = safeUrl; openLink.target = '_blank'; openLink.rel = 'noopener';
          openLink.textContent = 'Open the PDF itself (to zoom in on it)';
          openLink.style.cssText = 'font-size: 14px;';
          const drawSome = async () => {
            more.remove();
            const last = Math.min(doc.numPages, next + PER - 1);
            for (; next <= last; next++) {
              status.textContent = `Drawing page ${next} of ${doc.numPages}…`;
              const img = await renderPdfPage(await doc.getPage(next), width);
              if (!stillShowing()) { doc.destroy(); return; }
              img.alt = `${map.name}, page ${next}`;
              img.style.cssText = 'max-width: 100%; height: auto; border: 1px solid #ddd; box-shadow: var(--shadow); background: #fff;';
              pagesEl.insertBefore(img, status);
            }
            status.textContent = doc.numPages > 1 ? `${last} of ${doc.numPages} pages shown` : '';
            if (next <= doc.numPages) {
              more.textContent = `Show the next ${Math.min(PER, doc.numPages - next + 1)} pages`;
              pagesEl.appendChild(more);
            }
            pagesEl.appendChild(openLink);
          };
          more.addEventListener('click', drawSome);
          await drawSome();
        } catch (err) {
          console.error('PDF preview failed:', err);
          if (!stillShowing()) return;
          if (loadingIndicator) loadingIndicator.style.display = 'none';
          if (previewContainer) previewContainer.style.display = 'block';
          status.innerHTML = '';
          status.append('This PDF couldn\'t be shown here. ');
          const a = document.createElement('a');
          a.href = safeUrl; a.target = '_blank'; a.rel = 'noopener'; a.textContent = 'Open it in a new tab';
          status.appendChild(a);
        }
      })();
    } else {
      mediaElement = document.createElement('img');
      mediaElement.src = safeUrl;
      mediaElement.alt = "Cave Map Preview";
      mediaElement.style.maxWidth = "100%";
      mediaElement.style.maxHeight = "600px";
      mediaElement.style.border = "1px solid #ddd";
      mediaElement.style.boxShadow = "var(--shadow)";
    }

    // When media is ready
    mediaElement.onload = () => {
      if (loadingIndicator) loadingIndicator.style.display = 'none';
      if (previewContainer) previewContainer.style.display = 'block';
    };
    mediaElement.onerror = () => {
      if (loadingIndicator) loadingIndicator.style.display = 'none';
      if (noMapMessage) noMapMessage.style.display = 'block';
      alert('Error loading cave map preview.');
    };

    if (window.MapPairing) window.MapPairing.selectFile(map.filename);

    // --- Webmasters: rename the file ---
    let renameBtn = null;
    if (FCSRole.isWebmaster()) {
      renameBtn = document.createElement('button');
      renameBtn.type = 'button';
      renameBtn.style.cssText = 'padding: 10px 20px; font-size: 16px; margin-left: 8px;';
      renameBtn.textContent = '✏ Rename';
      renameBtn.title = 'Rename this map file (its cave pairing comes with it)';
      renameBtn.addEventListener('click', async () => {
        const done = await renameMapFile(`scan:${map.filename}`, map.filename.replace(/\.[^.]+$/, ''));
        if (!done) return;
        await loadCaveMapsCollection();
        const dd = document.getElementById('cave-maps-dropdown');
        if (dd && [...dd.options].some((o) => o.value === done.filename)) { dd.value = done.filename; showCaveMapPreview(done.filename); }
      });
    }

    let deleteBtn = null;
    if (FCSRole.isWebmaster()) {
      deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'btn-danger';
      deleteBtn.style.cssText = 'padding: 10px 20px; font-size: 16px; margin-left: 8px;';
      deleteBtn.textContent = '🗑 Delete';
      deleteBtn.title = 'Delete this map file from the server';
      deleteBtn.addEventListener('click', async () => {
        const done = await deleteMapFile(`scan:${map.filename}`, map.filename);
        if (!done) return;
        await loadCaveMapsCollection();
        const dd = document.getElementById('cave-maps-dropdown');
        if (dd) dd.value = '';
        const pv = document.getElementById('cave-map-preview');
        if (pv) pv.style.display = 'none';
        const nm = document.getElementById('no-map-selected');
        if (nm) nm.style.display = 'block';
        if (window.MapPairing) window.MapPairing.load();
      });
    }

    // --- Open in the Map Georeferencer (unless a webmaster has hidden it) ---
    let georefBtn = null;
    const georefTool = document.querySelector('[data-map-tool="georeferencer"]');
    const georefHidden = georefTool && georefTool.style.display === 'none';
    if (!georefHidden && /\.(pdf|gif|jpe?g|jfif|png|bmp|webp|tiff?)$/i.test(map.filename)) {
      georefBtn = document.createElement('button');
      georefBtn.style.cssText = 'padding: 10px 20px; font-size: 16px; margin-left: 8px;';
      georefBtn.textContent = '🗺 Open in Georeferencer';
      georefBtn.title = 'Place this map on the real ground, then save it as a GeoTIFF or shapefile for the Interactive Map';
      // Its own tab, opened from here so it shares this login (and can be
      // closed to come straight back to this page as it was)
      georefBtn.addEventListener('click', () => {
        const w = window.open('/map-georeferencer?map=' + encodeURIComponent(map.filename) + (map.caveId ? '&cave=' + encodeURIComponent(map.caveId) : ''), '_blank');
        if (!w) alert('Your browser blocked the new tab. Allow pop-ups for this site, then try again.');
      });
    }

    // --- Create download button ---
    const downloadBtn = document.createElement('button');
    downloadBtn.id = 'download-cave-map';
    downloadBtn.className = 'btn-success';
    downloadBtn.style.padding = '10px 20px';
    downloadBtn.style.fontSize = '16px';
    downloadBtn.textContent = `Download ${map.filename}`;
    downloadBtn.addEventListener('click', () => {
      const a = document.createElement('a');
      a.href = safeUrl;
      a.download = map.filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    });

    const buttonContainer = document.createElement('div');
    buttonContainer.style.marginTop = '15px';
    buttonContainer.appendChild(downloadBtn);
    if (georefBtn) buttonContainer.appendChild(georefBtn);
    if (renameBtn) buttonContainer.appendChild(renameBtn);
    if (deleteBtn) buttonContainer.appendChild(deleteBtn);

    // --- Create info block ---
    const infoDiv = document.createElement('div');
    infoDiv.id = 'cave-map-info';
    infoDiv.style.marginTop = '10px';
    infoDiv.style.fontSize = '14px';
    infoDiv.style.color = '#666';

    if (map.filename.toLowerCase().endsWith(".pdf")) {
      infoDiv.innerHTML = `
        <strong>${escapeStatsHtml(map.name)}</strong><br>
        File: ${escapeStatsHtml(map.filename)}<br>
        Size: ${formatFileSize(map.size)}<br>
        Type: PDF Document
      `;
    } else {
      // For images, info is updated on image load
      mediaElement.onload = () => {
        if (loadingIndicator) loadingIndicator.style.display = 'none';
        if (previewContainer) previewContainer.style.display = 'block';
        infoDiv.innerHTML = `
          <strong>${escapeStatsHtml(map.name)}</strong><br>
          File: ${escapeStatsHtml(map.filename)}<br>
          Size: ${formatFileSize(map.size)}<br>
          Dimensions: ${mediaElement.naturalWidth} × ${mediaElement.naturalHeight} pixels
        `;
      };
    }

    // --- Assemble preview ---
    previewContainer.appendChild(mediaElement);
    previewContainer.appendChild(buttonContainer);
    previewContainer.appendChild(infoDiv);
  }

  // Download cave map
  function downloadCaveMap() {
    if (!selectedCaveMap) {
      alert('Please select a cave map first');
      return;
    }
    
    // Create download link
    const link = document.createElement('a');
    link.href = withAuthToken(`/api/cave-maps-collection/download/${selectedCaveMap.filename}`);
    link.download = selectedCaveMap.filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }
  
