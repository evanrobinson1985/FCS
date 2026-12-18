// Undoes write-htaccess.js. Run via: npm run remove-proxy
const path = require("path");
const fs = require("fs");
const { HTACCESS_PATH, withBlock, isApplied } = require("../lib/app-root-guard");

// The app root's .htaccess also carries the rules that stop Apache handing
// out the app's own files (.env, .git, server.js, ...). Those stay: only the
// proxy lines go.
if (fs.existsSync(HTACCESS_PATH)) {
  const hadProtection = isApplied();
  fs.writeFileSync(HTACCESS_PATH, withBlock(""));
  console.log(`Removed the proxy rules from ${HTACCESS_PATH}${hadProtection ? " (the private-file protection rules stay)" : " and wrote the private-file protection rules"}.`);
} else {
  console.log(`${HTACCESS_PATH} doesn't exist - nothing to remove there.`);
}

// Also clean up the wrong location an earlier version of write-htaccess.js
// used (the app's own httpdocs/ subfolder, not the app root) - harmless if
// it was never created.
const STALE_HTACCESS_PATH = path.join(__dirname, "..", "httpdocs", ".htaccess");
if (fs.existsSync(STALE_HTACCESS_PATH)) {
  fs.unlinkSync(STALE_HTACCESS_PATH);
  console.log(`Removed ${STALE_HTACCESS_PATH}.`);
}
