// portal.html: Edit Cave Data's coordinate boxes.
// Moved out of the page so the security policy can refuse scripts
// written inside pages (script-src without 'unsafe-inline').
// Loaded without ?v= on purpose: browsers check it for changes on each
// visit, so an edit never needs a version bump.
    document.addEventListener('DOMContentLoaded', function () {
      const latInput = document.getElementById('edit-latitude');
      const lngInput = document.getElementById('edit-longitude');
    
      function roundToSixDecimals(input) {
        let value = parseFloat(input.value);
        if (!isNaN(value)) {
          input.value = value.toFixed(6);
        }
      }
    
      // Round on blur (when user leaves the field)
      latInput.addEventListener('blur', function () {
        roundToSixDecimals(latInput);
      });
    
      lngInput.addEventListener('blur', function () {
        roundToSixDecimals(lngInput);
      });
    
      // Optionally round on paste
      latInput.addEventListener('paste', function (e) {
        setTimeout(() => roundToSixDecimals(latInput), 10);
      });
    
      lngInput.addEventListener('paste', function (e) {
        setTimeout(() => roundToSixDecimals(lngInput), 10);
      });
    });
