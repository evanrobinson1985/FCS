// On the live host, Apache's document root is this app's own root folder, so
// Apache will hand out any real file that sits here (.env, .git/, server.js,
// data/, ...) as a plain download without the request ever reaching Node -
// and so without any sign-in check. This module keeps a block of rules in
// the app root's .htaccess that makes Apache answer "404 Not Found" for
// those paths instead.
//
// None of the paths below is a route of the site itself, so the rules can't
// change what a visitor sees. /cave-maps/ can't be covered here (it IS a
// route of the site): that folder has to be moved out of the app root with
// `npm run relocate-private-data`, which stays the real fix for all the
// private data. These rules are a second layer under it.
//
// Run via: npm run protect-files
const fs = require("fs");
const path = require("path");

const HTACCESS_PATH = path.join(__dirname, "..", ".htaccess");
const BEGIN = "# BEGIN FCS private-file protection (written by npm run protect-files)";
const END = "# END FCS private-file protection";

const BLOCK = `${BEGIN}
# Keeps the web server from handing out the app's own files. Don't edit
# between these markers: the block is rewritten whenever the script runs.
<IfModule mod_alias.c>
  # Hidden files and folders: .env, .git/, .htaccess, ... (but not /.well-known/)
  RedirectMatch 404 "(^|/)\\.(?!well-known/)"
  # The app's code, settings and private data folders
  RedirectMatch 404 "^/(data|lib|scripts|test|node_modules|views|config|file-server|narratives|tmp|logs|private|backups)(/|$)"
  RedirectMatch 404 "^/(server\\.js|package(-lock)?\\.json|pending-submissions\\.json|README\\.md|SECURITY\\.md)$"
  # Cave photos are only ever served by the app, at /cave-pictures/, after a sign-in check
  RedirectMatch 404 "^/httpdocs/"
</IfModule>
<IfModule mod_autoindex.c>
  Options -Indexes
</IfModule>
${END}
`;

// Removes any earlier copy of the block from the text of an .htaccess
function withoutBlock(text) {
  const start = text.indexOf(BEGIN);
  if (start === -1) return text;
  const end = text.indexOf(END, start);
  if (end === -1) return text.slice(0, start);
  return text.slice(0, start) + text.slice(end + END.length).replace(/^\r?\n/, "");
}

// The protection block followed by whatever else belongs in the file
function withBlock(rest = "") {
  const other = withoutBlock(rest).trim();
  return BLOCK + (other ? "\n" + other + "\n" : "");
}

// Writes the block into the app root's .htaccess, keeping any other rules
// already there. Returns true if the file changed.
function apply(htaccessPath = HTACCESS_PATH) {
  const current = fs.existsSync(htaccessPath) ? fs.readFileSync(htaccessPath, "utf8") : "";
  const next = withBlock(current);
  if (next === current) return false;
  fs.writeFileSync(htaccessPath, next);
  return true;
}

function isApplied(htaccessPath = HTACCESS_PATH) {
  try {
    return fs.readFileSync(htaccessPath, "utf8").includes(BLOCK);
  } catch {
    return false;
  }
}

module.exports = { HTACCESS_PATH, BLOCK, withBlock, withoutBlock, apply, isApplied };

if (require.main === module) {
  const changed = apply();
  console.log(changed ? `Wrote the private-file protection rules to ${HTACCESS_PATH}.` : `${HTACCESS_PATH} already has the private-file protection rules.`);
  console.log(
    "\nNow check it from a browser (use your real address):\n" +
      "  https://your-site/.env        should say Not Found (404)\n" +
      "  https://your-site/server.js   should say Not Found (404)\n" +
      "  https://your-site/            should still show the site\n" +
      "If every page shows a 500 error instead, this host doesn't allow these rules in .htaccess:\n" +
      "delete the block between the BEGIN/END markers in that file and the site comes straight back.\n" +
      "\nThis is a second layer only. Private data (the member list, cave database, maps, photos)\n" +
      "should still be moved out of the app root: npm run check-exposure, then npm run relocate-private-data."
  );
}
