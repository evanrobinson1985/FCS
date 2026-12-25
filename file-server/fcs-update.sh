#!/usr/bin/env bash
# The home file server's updater. Run as root by fcs-update.service, which
# fcs-update.path starts when the file server writes "requested" into
# /var/lib/fcs-files-update (the webmaster pressed "Update Home Server" on
# the website).
#
# It takes nothing from the file server but that nudge: the update itself is
# the latest setup script, fetched straight from the website (HTTPS, signed
# with the shared key so the website knows it's this machine, and only given
# out shortly after a webmaster pressed the button), then run with no
# questions (FCS_UNATTENDED=1). How it went goes into status.json, which the
# website shows.
set -uo pipefail
STATE=/var/lib/fcs-files-update
APP=/opt/fcs-file-server
ENV_FILE=/etc/fcs-files.env
WORK=/root/fcs-update
LOG=$STATE/last-update.log

# All of it is one function, read whole before it runs: the setup it runs
# replaces this very file.
main() {
[ -f "$STATE/requested" ] || exit 0
rm -f "$STATE/requested"
mkdir -p "$WORK"; chmod 700 "$WORK"

status() { # status <state> <message>
  STATE_NAME="$1" MESSAGE="$2" LOG_FILE="$LOG" OUT="$STATE/status.json" node -e '
    const fs = require("fs");
    let log = "";
    try { log = fs.readFileSync(process.env.LOG_FILE, "utf8").replace(/\x1b\[[0-9;]*m/g, "").split("\n").slice(-60).join("\n"); } catch {}
    fs.writeFileSync(process.env.OUT + ".tmp", JSON.stringify({ state: process.env.STATE_NAME, message: process.env.MESSAGE, at: new Date().toISOString(), log }));
    fs.renameSync(process.env.OUT + ".tmp", process.env.OUT);
  ' 2>/dev/null
  chmod 644 "$STATE/status.json" 2>/dev/null || true
}

: > "$LOG"
secret=$(sed -n 's/^FILE_SERVER_SECRET=//p' "$ENV_FILE" | tail -n 1)
site=$(sed -n 's/^SITE_ORIGIN=//p' "$ENV_FILE" | tail -n 1)
if [ -z "$secret" ] || [ -z "$site" ]; then
  status failed "This server's settings ($ENV_FILE) have no shared key or website address."
  exit 1
fi

status running "Downloading the update from the website"
# shellcheck disable=SC2016
# (the key goes to node in its environment, never on a command line)
if ! FCS_SECRET="$secret" FCS_SITE="$site" OUT="$WORK/setup.sh" node -e '
  const signing = require(process.argv[1]);
  const p = "/api/home-server/update-script";
  fetch(process.env.FCS_SITE.replace(/\/+$/, "") + p, { headers: signing.apiHeaders(process.env.FCS_SECRET, "GET", p), redirect: "error", signal: AbortSignal.timeout(60000) })
    .then(async (r) => {
      const t = await r.text();
      if (!r.ok) { console.error(`the website answered ${r.status}: ${t.slice(0, 300)}`); process.exit(1); }
      if (!t.startsWith("#!/usr/bin/env bash")) { console.error("the website sent something that is not the setup script"); process.exit(1); }
      require("fs").writeFileSync(process.env.OUT, t, { mode: 0o600 });
    })
    .catch((e) => { console.error(e.message); process.exit(1); });
' "$APP/signing.js" >> "$LOG" 2>&1; then
  status failed "Couldn't download the update from the website: $(tail -n 1 "$LOG")"
  exit 1
fi

status running "Installing the update (Ubuntu's updates first, so it can take 10-20 minutes)"
cd "$WORK" || exit 1
if FCS_UNATTENDED=1 bash setup.sh < /dev/null >> "$LOG" 2>&1; then
  rm -f "$WORK/setup.sh"
  status "done" "Updated"
else
  rm -f "$WORK/setup.sh"
  status failed "The update stopped: $(grep -a 'Stopped:' "$LOG" | tail -n 1 | sed 's/\x1b\[[0-9;]*m//g' | cut -c1-300)"
  exit 1
fi
}
main "$@"
exit $?
