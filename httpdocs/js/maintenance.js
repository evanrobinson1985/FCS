// maintenance.html: shows the webmaster's maintenance message and the
// Donate link (moved out of the page for the security policy).
// Swaps in the webmaster's custom maintenance message (set from the
// Website Management tab) if one is configured, replacing the default
// "We're working hard..." text above. Uses textContent, never
// innerHTML - this is plain text by design, so there's nothing to
// sanitize and nothing to worry about escaping.
fetch('/api/site-status')
  .then(function (res) { return res.json(); })
  .then(function (status) {
    // The Donate section shows unless a webmaster has hidden the button
    // (with the PayPal link set in Website Management)
    if (status && !status.donateHidden && /^https:\/\/(www\.)?paypal\.(com|me)\//.test(status.donateUrl || '')) {
      document.getElementById('donate-link').href = status.donateUrl;
      document.getElementById('donate-section').style.display = '';
    }
    if (status && status.maintenanceMessage) {
      var el = document.getElementById('maintenance-message');
      el.innerHTML = '';
      var p = document.createElement('p');
      p.textContent = status.maintenanceMessage;
      el.appendChild(p);
    }
  })
  .catch(function () { /* keep the default message if this fails */ });
