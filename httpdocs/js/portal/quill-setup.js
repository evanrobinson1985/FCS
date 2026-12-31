// portal.html: registers the image-resize module for the narrative editor.
// Moved out of the page so the security policy can refuse scripts
// written inside pages (script-src without 'unsafe-inline').
// Loaded without ?v= on purpose: browsers check it for changes on each
// visit, so an edit never needs a version bump.
  // Only register imageResize module if not already registered
  if (window.ImageResize && !Quill.imports['modules/imageResize']) {
    if (typeof window.ImageResize === 'function') {
      Quill.register('modules/imageResize', window.ImageResize);
    } else if (window.ImageResize.default) {
      Quill.register('modules/imageResize', window.ImageResize.default);
    }
    console.log("✅ Quill ImageResize module registered");
  } else if (!window.ImageResize) {
    console.warn("🛑 Quill ImageResize module not found or incompatible");
  }
