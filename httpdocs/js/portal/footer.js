// portal.html: moves the footer to the end of the page.
// Moved out of the page so the security policy can refuse scripts
// written inside pages (script-src without 'unsafe-inline').
// Loaded without ?v= on purpose: browsers check it for changes on each
// visit, so an edit never needs a version bump.
    // An unclosed <div> earlier in this page leaves the footer nested inside
    // the Edit Cave Data tab, so it only showed on that tab. Move it to the
    // end of <body> so it shows on every page, including the login page.
    (function () {
      var f = document.getElementById('site-footer');
      if (f) document.body.appendChild(f);
    })();

    // Magic Word: shows the lockout screen in a full-page layer over the
    // portal (leaving the page would mean logging in again), with a switch
    // between the wrong-password and hacking-attempt versions and Replay.
    // The screen sends "fcs-lockout-close" when its Exit button is pressed.
    (function () {
      var link = document.getElementById('magic-word-link');
      if (!link) return;
      var frame = null;
      function closeMagicWord() {
        if (!frame) return;
        frame.remove(); frame = null;
        document.documentElement.style.overflow = '';
        link.focus();
      }
      link.addEventListener('click', function (e) {
        e.preventDefault();
        if (frame) return;
        frame = document.createElement('iframe');
        frame.src = '/security-lockout?play=1';
        frame.title = 'You didn\'t say the magic word';
        frame.setAttribute('allow', 'autoplay');
        frame.setAttribute('data-theme-keep', '');
        frame.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;border:0;z-index:2147483000;background:#020802;';
        frame.addEventListener('load', function () { try { frame.focus(); } catch (err) { /* ignore */ } });
        document.documentElement.style.overflow = 'hidden';
        document.body.appendChild(frame);
      });
      window.addEventListener('message', function (e) {
        if (frame && e.source === frame.contentWindow && e.origin === location.origin && e.data === 'fcs-lockout-close') closeMagicWord();
      });
    })();
  
