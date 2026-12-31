// portal.html: adds the member's login to the site's own requests (runs first, in <head>).
// Moved out of the page so the security policy can refuse scripts
// written inside pages (script-src without 'unsafe-inline').
// Loaded without ?v= on purpose: browsers check it for changes on each
// visit, so an edit never needs a version bump.
  // Every fetch() call in this app that hits our own API needs to carry the
  // logged-in member's session token, or the server now rejects it (see
  // server.js's authenticateToken middleware). Rather than editing every
  // fetch() call individually across this file, this wraps fetch once, here,
  // before any other script runs, and adds the header automatically for any
  // same-origin request whenever a token is present. Requests to other
  // origins (the CDN libraries this page loads) are left untouched.
  (function () {
    var originalFetch = window.fetch.bind(window);
    window.fetch = function (input, init) {
      var url = typeof input === "string" ? input : (input && input.url) || "";
      var isSameOrigin;
      try {
        // Handles both relative paths ("/api/...") and the handful of
        // places in this app that fetch an absolute "https://fcs.caves.org/..."
        // URL instead - both need the token when they point back at us.
        isSameOrigin = new URL(url, window.location.href).origin === window.location.origin;
      } catch (e) {
        isSameOrigin = false;
      }

      if (isSameOrigin) {
        var token;
        try {
          token = sessionStorage.getItem("sessionToken");
        } catch (e) {
          token = null;
        }

        if (token) {
          init = init || {};
          var headers = new Headers(init.headers || {});
          if (!headers.has("Authorization")) {
            headers.set("Authorization", "Bearer " + token);
          }
          init = Object.assign({}, init, { headers: headers });
        }
      }

      var result = originalFetch(input, init);
      if (!isSameOrigin) return result;
      // The most sensitive staff actions need the password again (see
      // requireRecentAuth in server.js): ask for it, confirm it, and repeat the
      // request - once. Cancelling just returns the server's refusal.
      result = result.then(function (response) {
        if (response.status !== 401 || (init && init.__reauthRetry)) return response;
        return response.clone().json().then(function (body) {
          if (!body || !body.reauthRequired) return response;
          return askForPassword().then(function (password) {
            if (password === null) return response;
            return originalFetch("/api/reauth", {
              method: "POST",
              headers: { "Content-Type": "application/json", Authorization: "Bearer " + (sessionStorage.getItem("sessionToken") || "") },
              body: JSON.stringify({ password: password }),
            }).then(function (confirm) {
              if (!confirm.ok) {
                return confirm.json().catch(function () { return {}; }).then(function (b) {
                  if (b && b.signedOut) { endedForWrongPasswords(); return response; }
                  alert((b && b.error) || "That password isn't right.");
                  return response;
                });
              }
              return window.fetch(input, Object.assign({}, init || {}, { __reauthRetry: true }));
            });
          });
        }, function () { return response; });
      });
      // An account the server has just restricted for suspicious activity
      // (see server.js): say so once and go back to the login screen.
      return result.then(function (response) {
        if (response.status === 403 && !window.__fcsRestrictedShown) {
          response.clone().json().then(function (body) {
            // (or a request the server recognised as an attack: "lockout")
            if (!body || !(body.restricted || body.lockout === "attack") || window.__fcsRestrictedShown) return;
            window.__fcsRestrictedShown = true;
            try {
              ["sessionToken", "assetToken", "role"].forEach(function (k) { sessionStorage.removeItem(k); });
              localStorage.removeItem("role");
            } catch (e) { /* storage blocked */ }
            window.location.href = "/security-lockout?mode=attack";
          }).catch(function () {});
        }
        if (response.status === 401 && !window.__fcsRestrictedShown) {
          response.clone().json().then(function (body) {
            if (body && body.signedOut) endedForWrongPasswords(body);
          }).catch(function () {});
        }
        return response;
      });
    };
    // The server ended this session after too many wrong passwords in a row
    // (see passwordConfirmFailed in server.js): the wagging-finger screen
    function endedForWrongPasswords(body) {
      if (window.__fcsRestrictedShown) return;
      window.__fcsRestrictedShown = true;
      try {
        ["sessionToken", "assetToken", "role"].forEach(function (k) { sessionStorage.removeItem(k); });
        localStorage.removeItem("role");
      } catch (e) { /* storage blocked */ }
      // A webmaster is just signed out, back to the login page
      if (body && body.quiet) {
        alert(body.error || "You've been signed out - please log in again.");
        window.location.href = "/";
        return;
      }
      window.location.href = "/security-lockout?mode=password";
    }
  })();

  // A small "confirm your password" box (a masked field, unlike prompt()).
  // Resolves with the password, or null if cancelled.
  function askForPassword() {
    return new Promise(function (resolve) {
      var dlg = document.createElement("dialog");
      dlg.setAttribute("aria-labelledby", "reauth-title");
      dlg.style.cssText = "margin: auto; max-width: 360px; width: calc(100% - 32px); border: 1px solid #ccd5dd; border-radius: 8px; padding: 18px; box-shadow: 0 8px 30px rgba(0,0,0,.25);";
      dlg.innerHTML =
        '<form method="dialog" style="display: grid; gap: 10px; margin: 0;">' +
        '<strong id="reauth-title">Confirm your password</strong>' +
        '<span style="font-size: 0.9em; color: #555;">This action needs your password again. You won\'t be asked again for 10 minutes.</span>' +
        '<input type="password" id="reauth-password" autocomplete="current-password" required style="padding: 8px;">' +
        '<div style="display: flex; gap: 8px; justify-content: flex-end;">' +
        '<button type="button" id="reauth-cancel">Cancel</button>' +
        '<button type="submit" class="btn-success" id="reauth-ok">Confirm</button></div></form>';
      document.body.appendChild(dlg);
      var input = dlg.querySelector("#reauth-password");
      var done = function (value) { if (dlg.open) dlg.close(); dlg.remove(); resolve(value); };
      dlg.querySelector("#reauth-cancel").addEventListener("click", function () { done(null); });
      dlg.addEventListener("cancel", function (e) { e.preventDefault(); done(null); });
      dlg.querySelector("form").addEventListener("submit", function (e) { e.preventDefault(); if (input.value) done(input.value); });
      dlg.showModal();
      input.focus();
    });
  }

  // Companion to the fetch wrapper above, for the requests fetch() can't
  // cover: <img src>, <iframe src>, direct download links, and map-tile
  // libraries all load resources with plain GETs that carry no Authorization
  // header no matter what. For the protected asset routes (/cave-pictures,
  // /cave-maps, /cave-maps-collection, /tiles/sqlite-hillshades), the server
  // also accepts the session token as a ?token= query parameter (see
  // authenticateToken in server.js) - this appends it. Only use this for
  // those same-origin asset URLs, never for API calls (use fetch for those,
  // which already sends the token in a header instead of the URL).
  // pdf.js (the same copy the georeferencer uses), loaded the first time
  // a PDF is to be drawn on a page
  let pdfJsLoading = null;
  window.loadPdfJs = function () {
    if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
    if (!pdfJsLoading) {
      pdfJsLoading = new Promise((resolve, reject) => {
        const sc = document.createElement('script');
        sc.src = '/js/vendor/pdfjs-3.11.174/pdf.min.js';
        sc.onload = () => {
          window.pdfjsLib.GlobalWorkerOptions.workerSrc = '/js/vendor/pdfjs-3.11.174/pdf.worker.min.js';
          resolve(window.pdfjsLib);
        };
        sc.onerror = () => { pdfJsLoading = null; reject(new Error('the PDF reader could not be loaded')); };
        document.head.appendChild(sc);
      });
    }
    return pdfJsLoading;
  };
  // The bytes of a map file (/cave-maps/...). With the file server, the
  // site gives a short-lived link to it (?link=1), as fetch() can't follow
  // the redirect there and still read the file.
  window.fetchMapBytes = async function (path) {
    const token = sessionStorage.getItem('sessionToken');
    const res = await fetch(path + (path.includes('?') ? '&' : '?') + 'link=1', { headers: { Authorization: 'Bearer ' + token } });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    if (/json/i.test(res.headers.get('Content-Type') || '')) {
      const { url } = await res.json();
      const r2 = await fetch(url, { cache: 'no-store' });
      if (!r2.ok) throw new Error('HTTP ' + r2.status);
      return new Uint8Array(await r2.arrayBuffer());
    }
    return new Uint8Array(await res.arrayBuffer());
  };
  // One PDF page drawn as an image about `width` pixels wide
  window.renderPdfPage = async function (page, width) {
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: Math.max(0.1, width / base.width) });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width); canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport }).promise;
    const img = document.createElement('img');
    img.src = await new Promise((r) => canvas.toBlob((b) => r(URL.createObjectURL(b)), 'image/jpeg', 0.85));
    return img;
  };

  window.withAuthToken = function (url) {
    if (!url) return url;
    // A separate view-only token (see "View-only tokens" in server.js) is
    // what goes in the URL, so the real session token never lands in a
    // server log. A session that began before that token existed falls
    // back to the session token, which the server still accepts for these
    // photo/map URLs.
    var token;
    try {
      token = sessionStorage.getItem("assetToken") || sessionStorage.getItem("sessionToken");
    } catch (e) {
      token = null;
    }
    if (!token) return url;
    var separator = url.indexOf("?") === -1 ? "?" : "&";
    return url + separator + "token=" + encodeURIComponent(token);
  };

  // Reverses withAuthToken(). Session tokens expire in a few hours and must
  // never end up saved into stored content (a narrative's HTML, an
  // "images" field, etc.) - only ever attached at the moment something is
  // actually displayed in the browser. Called before anything derived from
  // an editor's live DOM (which may contain withAuthToken()'d <img> src
  // values used just to preview them) is sent back to the server.
  window.stripAuthToken = function (url) {
    if (!url) return url;
    try {
      var parsed = new URL(url, window.location.href);
      parsed.searchParams.delete("token");
      var qs = parsed.searchParams.toString();
      return parsed.origin === window.location.origin
        ? parsed.pathname + (qs ? "?" + qs : "")
        : parsed.origin + parsed.pathname + (qs ? "?" + qs : "");
    } catch (e) {
      return url;
    }
  };

  // Every API call expects a JSON response, but a proxy/hosting-level
  // failure in front of this app (the app not running, a gateway timeout,
  // a misconfigured reverse proxy) answers with an HTML error page instead
  // - response.json() then throws a cryptic "Unexpected token '<' ... is
  // not valid JSON" that names a syntax error instead of what actually
  // happened. This wraps that parse attempt and turns a failure into a
  // clear, human-readable message instead, using the HTTP status (always
  // available even when the body isn't parseable) to say what kind of
  // failure this was. Every fetch() call against this app's own API should
  // read its response through this rather than calling response.json()
  // directly.
  window.parseJsonResponse = async function (response) {
    let text;
    try {
      text = await response.text();
    } catch (e) {
      throw new Error(`Could not read the server's response (HTTP ${response.status}).`);
    }

    try {
      return JSON.parse(text);
    } catch (e) {
      if (response.status >= 500 || response.status === 0) {
        throw new Error(
          `The server is temporarily unavailable (HTTP ${response.status}). ` +
            `Please try again in a moment - if this keeps happening, the site may be down for maintenance.`
        );
      }
      throw new Error(`Unexpected response from the server (HTTP ${response.status}).`);
    }
  };
