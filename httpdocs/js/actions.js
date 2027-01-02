// Button and menu actions, without code written inside the page.
//
// The site's security policy refuses event handlers written into pages
// (onclick="...", onchange="..."), so a script that ever slipped into a
// page can't run. Instead an element names what it does:
//
//   <button data-click="saveBannerSettings()">          a click
//   <select data-change="changeUserRole('ann', this.value)">  a change
//   <input data-enter="searchUserAccounts()">          Enter pressed
//
// This file reads that and calls the function. It never runs the text as
// code: it understands only calls to the functions in ALLOWED (or the two
// helpers below), separated by ";", with plain values as arguments:
// "text" or 'text', numbers, true, false, null, { key: value }, this (the
// element), this.value, and event. "return false" stops a link opening.
// Anything else is ignored with a warning in the console.
//
// It listens on the whole page in the capture phase, so it also sees
// clicks inside map pop-ups (Leaflet stops those clicks spreading).
(function () {
  'use strict';

  // Every function the page's buttons may call. A test (server.test.js,
  // "button actions") checks each data-click/-change/-enter in the site
  // names one of these, and that each exists.
  const ALLOWED = new Set([
    'FCSTips.ask',
    'FCSTips.switchHelper',
    'FCSTips.toggleFromMenu',
    'approveSignup',
    'backupHomeServer',
    'changeMemberNumber',
    'changeUserRole',
    'checkCaveGeology',
    'checkCaveOwners',
    'checkCommercialCaves',
    'checkEmailConfig',
    'checkHomeServer',
    'clearCaveMapsSearch',
    'clearDatabaseSearch',
    'clearEditCaveSearch',
    'clearScheduledMaintenance',
    'clearSecurityAlerts',
    'clearUserAccountSearch',
    'closeFullNarrativeLog',
    'closePopup',
    'closeSettingsMenu',
    'copyPortalUrl',
    'createBackupNow',
    'createUserAccount',
    'deleteUser',
    'downloadBackupById',
    'downloadBackupNow',
    'downloadCaveMapById',
    'downloadUpdatedCaveData',
    'editCaveFromMap',
    'exportSecurityAlerts',
    'exportSecurityLogs',
    'exportToCSV',
    'exportToExcel',
    'exportToGPX',
    'exportToKML',
    'filterDatabase',
    'goToNarrative',
    'goToNarrativeAndClose',
    'goToNarrativeCaveOnMap',
    'handleChangePassword',
    'handleChangeUsername',
    'handleCreateAccount',
    'handleForgotPassword',
    'handleResendTwoFactorCode',
    'handleResetPassword',
    'handleToggleTwoFactor',
    'handleVerifyTwoFactor',
    'initiateMove',
    'liftRestriction',
    'loadCaveHistory',
    'loadDownloadLog',
    'loadHomeStorage',
    'loadSecurityAlerts',
    'loadStaffActivity',
    'loadStoragePathDiagnostics',
    'makeHomeServerSetupCode',
    'markSecurityAlertsReviewed',
    'openCaveProfile',
    'openFullNarrativeLog',
    'pickCaveLocationFromMap',
    'previewCaveImport',
    'previewNarrativeImport',
    'previewPhotoImport',
    'rejectSignup',
    'removeCaveMapById',
    'resetCaveJumpScoreboard',
    'resetStatsLayout',
    'restoreBackupFromFile',
    'runCaveImport',
    'runNarrativeImport',
    'runPhotoImport',
    'saveBannerSettings',
    'saveDonateSettings',
    'saveLargeFilesSettings',
    'saveLoginLockoutSettings',
    'saveMaintenanceSettings',
    'saveMapToolVisibility',
    'saveNarrativeToServer',
    'saveReadOnlySettings',
    'saveScheduledMaintenance',
    'saveStatsLayout',
    'saveTabVisibility',
    'searchCaveMaps',
    'searchDatabase',
    'searchEditCave',
    'searchUserAccounts',
    'sendPasswordResetLink',
    'sendTestEmail',
    'showCreateAccount',
    'showForgotPassword',
    'showLogin',
    'showRestorePanel',
    'showUsageSnapshotGroup',
    'toggleChangePasswordForm',
    'toggleChangeUsernameForm',
    'toggleSettingsMenu',
    'toggleStatsCustomizeMode',
    'toggleUserStatus',
    'updateCaveMapOpacity',
    'updateHomeServer',
    'uploadCaveMaps',
    'viewCaveNarrative',
    'zoomToCaveMapById'
  ]);

  const HELPERS = {
    clearValue(id) { const el = document.getElementById(id); if (el) el.value = ''; },
    hideElement(id) { const el = document.getElementById(id); if (el) el.hidden = true; },
  };

  // ---- reading the text --------------------------------------------------
  function tokenize(src) {
    const out = [];
    let i = 0;
    while (i < src.length) {
      const c = src[i];
      if (/\s/.test(c)) { i++; continue; }
      if (c === '"' || c === "'") {
        let j = i + 1, s = '';
        while (j < src.length && src[j] !== c) {
          if (src[j] === '\\' && j + 1 < src.length) { s += src.slice(j, j + 2); j += 2; } else { s += src[j]; j++; }
        }
        if (j >= src.length) throw new Error('unclosed string');
        // decode escapes the JSON way (a single-quoted string can hold ")
        const body = c === '"' ? s : s.replace(/\\'/g, "'").replace(/"/g, '\\"');
        out.push({ t: 'str', v: JSON.parse('"' + body + '"') });
        i = j + 1; continue;
      }
      const num = /^-?\d+(\.\d+)?/.exec(src.slice(i));
      if (num) { out.push({ t: 'num', v: Number(num[0]) }); i += num[0].length; continue; }
      const word = /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*/.exec(src.slice(i));
      if (word) { out.push({ t: 'word', v: word[0] }); i += word[0].length; continue; }
      if ('(),;{}:'.includes(c)) { out.push({ t: c }); i++; continue; }
      throw new Error('unexpected "' + c + '"');
    }
    return out;
  }

  function parse(src) {
    const tk = tokenize(src);
    let p = 0;
    const peek = () => tk[p] || { t: 'end' };
    const take = (t) => { const x = peek(); if (x.t !== t) throw new Error('expected ' + t); p++; return x; };
    function value() {
      const x = peek();
      if (x.t === 'str' || x.t === 'num') { p++; return { k: 'v', v: x.v }; }
      if (x.t === '{') {
        p++;
        const obj = [];
        while (peek().t !== '}') {
          const key = peek();
          if (key.t !== 'word' && key.t !== 'str') throw new Error('bad key');
          p++; take(':');
          obj.push([key.v, value()]);
          if (peek().t === ',') p++; else break;
        }
        take('}');
        return { k: 'obj', v: obj };
      }
      if (x.t === 'word') {
        p++;
        if (x.v === 'true') return { k: 'v', v: true };
        if (x.v === 'false') return { k: 'v', v: false };
        if (x.v === 'null') return { k: 'v', v: null };
        if (x.v === 'this') return { k: 'this' };
        if (x.v === 'this.value') return { k: 'thisValue' };
        if (x.v === 'event') return { k: 'event' };
      }
      throw new Error('unsupported value');
    }
    const steps = [];
    while (peek().t !== 'end') {
      if (peek().t === ';') { p++; continue; }
      const name = take('word').v;
      if (name === 'return') { const v = value(); if (v.v === false) steps.push({ stop: true }); continue; }
      take('(');
      const args = [];
      while (peek().t !== ')') { args.push(value()); if (peek().t === ',') p++; else break; }
      take(')');
      steps.push({ name, args });
    }
    return steps;
  }

  const cache = new Map();
  function stepsFor(src) {
    if (!cache.has(src)) {
      let steps;
      try { steps = parse(src); } catch (e) { console.warn('Ignored a button action (' + e.message + '):', src); steps = []; }
      if (cache.size > 2000) cache.clear();
      cache.set(src, steps);
    }
    return cache.get(src);
  }

  function resolve(name) {
    if (Object.prototype.hasOwnProperty.call(HELPERS, name)) return { fn: HELPERS[name], self: null };
    if (!ALLOWED.has(name)) { console.warn('Ignored a button action that is not on the list:', name); return null; }
    const parts = name.split('.');
    let self = window, fn = window;
    for (const part of parts) { self = fn; fn = fn == null ? undefined : fn[part]; }
    return typeof fn === 'function' ? { fn, self: parts.length > 1 ? self : window } : null;
  }

  function argValue(a, el, event) {
    if (a.k === 'v') return a.v;
    if (a.k === 'this') return el;
    if (a.k === 'thisValue') return el.value;
    if (a.k === 'event') return event;
    const o = {};
    for (const [k, v] of a.v) o[k] = argValue(v, el, event);
    return o;
  }

  function run(el, attr, event) {
    for (const step of stepsFor(el.getAttribute(attr) || '')) {
      if (step.stop) { event.preventDefault(); continue; }
      const target = resolve(step.name);
      if (!target) continue; // e.g. the tips helper isn't loaded
      try {
        target.fn.apply(target.self, step.args.map((a) => argValue(a, el, event)));
      } catch (err) {
        if (typeof window.reportError === 'function') window.reportError(err); else setTimeout(() => { throw err; });
      }
    }
  }

  function handle(attr, event) {
    let el = event.target && event.target.nodeType === 1 ? event.target : event.target && event.target.parentElement;
    // innermost first, then outer ones, as handlers in the page used to
    for (; el; el = el.parentElement) {
      if (el.hasAttribute && el.hasAttribute(attr)) {
        run(el, attr, event);
        if (event.cancelBubble) break;
      }
    }
  }

  document.addEventListener('click', (e) => handle('data-click', e), true);
  document.addEventListener('change', (e) => handle('data-change', e), true);
  document.addEventListener('keypress', (e) => { if (e.key === 'Enter') handle('data-enter', e); }, true);

  window.FCSActions = { parse, ALLOWED };
})();
