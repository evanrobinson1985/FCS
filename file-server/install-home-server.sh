#!/usr/bin/env bash
# Sets up the survey's home file server on a fresh Ubuntu Server (22.04,
# 24.04 or newer): everything in file-server/README.md, in one go.
#
# Normally run with the one-line command from the website
# (Website Management -> Home File Server Setup):
#     curl -sLo setup.sh <website>/hs/<CODE> && sudo bash setup.sh
# The website fills in the shared key, its own address, the Cloudflare
# tunnel token and the file server's code before sending this script.
#
# It can also be run from a copy of the repository's file-server folder:
#     sudo bash install-home-server.sh
# (then it asks for nothing it can't work out, and the tunnel is left to do
# by hand).
#
# Safe to run again: it updates the file server's code, keeps its settings
# and files, and skips what's already done. Nothing is ever deleted, and a
# drive is only formatted if you type FORMAT for it.

set -uo pipefail
# The whole script is one block, so bash reads all of it before running any
# of it: a download cut short (or a slow update step) can't run half a script.
{

SITE_ORIGIN='@@SITE_ORIGIN@@'
SHARED_SECRET='@@SECRET@@'
TUNNEL_TOKEN='@@TUNNEL_TOKEN@@'
TAILSCALE_KEY='@@TAILSCALE_KEY@@'

APP_DIR=/opt/fcs-file-server
DATA_DIR=/srv/fcs-files
ENV_FILE=/etc/fcs-files.env
SERVICE_USER=fcsfiles

# ---- helpers ----------------------------------------------------------------
bold() { printf '\n\033[1m%s\033[0m\n' "$*"; }
ok() { printf '  \033[32mOK\033[0m  %s\n' "$*"; }
warn() { printf '  \033[33m!!\033[0m  %s\n' "$*"; }
fail() { printf '\n\033[31mStopped: %s\033[0m\n' "$*"; exit 1; }
# Questions are read from the keyboard even though the script itself comes
# through a pipe
# FCS_UNATTENDED=1: run by the updater (fcs-update.sh, the website's Update
# button) - no keyboard, so no questions: anything that would need an answer
# is left as it is.
UNATTENDED=${FCS_UNATTENDED:-0}
ask() { local reply; [ "$UNATTENDED" = 1 ] && return 0; printf '%s ' "$1" > /dev/tty; read -r reply < /dev/tty || reply=""; printf '%s' "$reply"; }
yes_no() { # yes_no "Question?" default(y/n); unattended: always no (change nothing)
  [ "$UNATTENDED" = 1 ] && return 1
  local d="$2" r
  r=$(ask "$1 $([ "$d" = y ] && echo '[Y/n]' || echo '[y/N]')")
  r=${r:-$d}
  [[ "$r" =~ ^[Yy] ]]
}
placeholder() { [[ "$1" == @@*@@ ]] || [ -z "$1" ]; }
export DEBIAN_FRONTEND=noninteractive

[ "$(id -u)" -eq 0 ] || fail "run it with sudo (sudo bash setup.sh)."
# A copy made by the website holds the shared key and the tunnel token: it
# deletes itself now (bash has already read all of it - see the { above).
if [ -f "$0" ] && [ "${0##*/}" = setup.sh ] && grep -q "^SHARED_SECRET='[0-9a-f]\{64\}'" "$0" 2>/dev/null; then
  rm -f -- "$0"
fi
# Through a pipe (curl ... | sudo bash), sudo on newer Ubuntu doesn't pass
# the keyboard on, so the questions below could never be answered.
if [ "$UNATTENDED" != 1 ] && [ ! -t 0 ]; then
  fail "the setup can't read the keyboard when it comes through a pipe ( | sudo bash ). Make a new code on the website and type the command it shows (curl -sLo setup.sh ... && sudo bash setup.sh)."
fi
grep -qi ubuntu /etc/os-release 2>/dev/null || warn "This doesn't look like Ubuntu; carrying on anyway."
if [ "$UNATTENDED" != 1 ] && [ ! -r /dev/tty ]; then fail "it needs a keyboard to answer a few questions (run it on the server's own screen or over SSH)."; fi

bold "Florida Cave and Karst Survey - home file server setup"
echo "This takes about 10-20 minutes, mostly downloading updates."
echo "You'll be asked a few yes/no questions. Nothing needs to be typed in or pasted."

# ---- 0. The clock -----------------------------------------------------------
# A new machine's clock can be months out (a flat BIOS battery). Signed requests
# between the website and this machine are refused if the clocks differ by more
# than 5 minutes, and updates can fail, so it's set first: from the internet
# time servers if they answer, otherwise from the time the website reports.
bold "0. The clock"
timedatectl set-ntp true 2>/dev/null || true
clock_from_web() {
  local url d
  for url in "${SITE_ORIGIN:-}" https://www.google.com https://cloudflare.com; do
    placeholder "$url" && continue
    d=$(curl -sI -m 15 "$url" 2>/dev/null | tr -d '\r' | awk -F': ' 'tolower($1)=="date"{print $2; exit}')
    [ -n "$d" ] && date -d "$d" +%s >/dev/null 2>&1 && { echo "$d"; return 0; }
  done
  return 1
}
if web_date=$(clock_from_web); then
  diff=$(( $(date -d "$web_date" +%s) - $(date +%s) )); diff=${diff#-}
  if [ "$diff" -gt 120 ]; then
    date -s "$web_date" >/dev/null && hwclock --systohc 2>/dev/null
    ok "the clock was off by $((diff / 86400)) days $(((diff % 86400) / 60)) minutes; set to $(date '+%b %d %Y %H:%M %Z')"
  else ok "the clock is right: $(date '+%b %d %Y %H:%M %Z')"; fi
else warn "couldn't check the clock (no answer from the internet)"; fi

# Ubuntu's own automatic updates often run on a new machine's first minutes
# online and hold the package system: wait for them instead of stopping.
apt-get() { command apt-get -o DPkg::Lock::Timeout=1800 "$@"; }
if fuser /var/lib/dpkg/lock-frontend /var/lib/dpkg/lock /var/lib/apt/lists/lock >/dev/null 2>&1 || pgrep -f unattended-upgr >/dev/null 2>&1; then
  echo "  Ubuntu is installing its own updates right now. Waiting for it to finish"
  echo "  (this can take 10-20 minutes on a new machine; leave it running)..."
  for i in $(seq 1 180); do
    fuser /var/lib/dpkg/lock-frontend /var/lib/dpkg/lock /var/lib/apt/lists/lock >/dev/null 2>&1 || break
    # every 30 seconds, what Ubuntu is doing (its own log), so it doesn't look stuck
    if [ $((i % 3)) -eq 1 ]; then
      now=$(tail -n 1 /var/log/unattended-upgrades/unattended-upgrades-dpkg.log 2>/dev/null | tr -cd '[:print:]' | cut -c1-70)
      echo "    $(date +%H:%M)  ${now:-still working...}"
    fi
    sleep 10
  done
fi

# ---- 1. Updates, automatic security updates, firewall ----------------------
bold "1. Updates and firewall"
apt-get update -q || fail "couldn't download the list of updates. Is the network cable in? (check: ip a)"
apt-get -y -q -o Dpkg::Options::=--force-confold full-upgrade || warn "some updates failed; carrying on"
apt-get install -y -q unattended-upgrades ufw curl ca-certificates gnupg >/dev/null || fail "couldn't install the basic tools"
cat > /etc/apt/apt.conf.d/20auto-upgrades <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
EOF
ok "automatic security updates are on"
ufw default deny incoming >/dev/null
ufw default allow outgoing >/dev/null
ufw allow OpenSSH >/dev/null
ufw --force enable >/dev/null
ok "firewall is on (only SSH comes in; the website reaches this machine through Cloudflare)"

timedatectl set-ntp true 2>/dev/null || true
for _ in 1 2 3 4 5 6; do
  timedatectl show -p NTPSynchronized --value 2>/dev/null | grep -q yes && break
  sleep 5
done
if timedatectl show -p NTPSynchronized --value 2>/dev/null | grep -q yes; then ok "the clock is synchronised"
else warn "the internet time servers haven't answered yet; the clock was set from the website above, and the timer keeps trying."; fi

# ---- 2. Node.js -------------------------------------------------------------
bold "2. Node.js"
node_major() { node -v 2>/dev/null | sed -E 's/^v([0-9]+).*/\1/'; }
if [ "$(node_major || echo 0)" -ge 20 ] 2>/dev/null; then
  ok "Node.js $(node -v) is already installed"
else
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null || fail "couldn't add the Node.js download source"
  apt-get install -y -q nodejs >/dev/null || fail "couldn't install Node.js"
  ok "installed Node.js $(node -v)"
fi

# ---- 3. ClamAV virus scanner -------------------------------------------------
bold "3. Virus scanner (ClamAV)"
apt-get install -y -q clamav clamav-daemon >/dev/null || fail "couldn't install ClamAV"
systemctl stop clamav-freshclam 2>/dev/null || true
echo "  Downloading the virus list (a few minutes the first time)..."
freshclam --quiet || warn "the virus list didn't download now; it retries by itself every hour"
CLAMD_CONF=/etc/clamav/clamd.conf
for setting in "MaxFileSize 4000M" "MaxScanSize 4000M" "StreamMaxLength 4000M" "MaxScanTime 1800000"; do
  key=${setting%% *}
  if grep -qE "^${key}\b" "$CLAMD_CONF" 2>/dev/null; then sed -i -E "s/^${key}\b.*/${setting}/" "$CLAMD_CONF"
  else echo "$setting" >> "$CLAMD_CONF"; fi
done
systemctl enable --now clamav-freshclam >/dev/null 2>&1
systemctl enable clamav-daemon >/dev/null 2>&1
systemctl restart clamav-daemon
ok "ClamAV is installed, scans files up to 4 GB, and updates itself"

# ---- 4. Where the files are stored -------------------------------------------
bold "4. Storage for the photos and maps"
mkdir -p "$DATA_DIR"
DATA_SRC=$(findmnt -rn -T "$DATA_DIR" -o SOURCE 2>/dev/null)
if findmnt -rn "$DATA_DIR" >/dev/null 2>&1; then
  ok "$DATA_DIR is already on its own storage: $(df -h --output=size "$DATA_DIR" | tail -1 | tr -d ' ') ($(findmnt -rn -o SOURCE "$DATA_DIR"))"
elif [ -n "$DATA_SRC" ] && [ "${DATA_SRC%%\[*}" != "$(findmnt -rn -o SOURCE / | sed 's/\[.*//')" ]; then
  # e.g. /srv is its own partition: /srv/fcs-files is already off the system partition
  ok "$DATA_DIR is already on its own partition: $(findmnt -rn -T "$DATA_DIR" -o TARGET) ($DATA_SRC, $(df -h --output=avail "$DATA_DIR" | tail -1 | tr -d ' ') free)"
  while read -r target source; do
    ok "  and $target is on $source ($(df -h --output=avail "$target" | tail -1 | tr -d ' ') free)"
  done < <(findmnt -rn -o TARGET,SOURCE | awk -v d="$DATA_DIR/" 'index($1, d) == 1')
else
  echo "  Drives and partitions on this machine:"
  lsblk -o NAME,SIZE,TYPE,FSTYPE,MOUNTPOINTS 2>/dev/null | sed 's/^/    /' || lsblk | sed 's/^/    /'
  ROOT_SRC=$(findmnt -rn -o SOURCE /)
  ROOT_DISK=$(lsblk -no PKNAME "$ROOT_SRC" 2>/dev/null | head -1)
  choices=() labels=()
  # (a) a big filesystem that's already mounted somewhere other than the system's own folders
  while read -r target size source; do
    case "$target" in /|/boot|/boot/*|/snap/*|/run/*|/proc*|/sys*|/dev*|"$DATA_DIR"|"$DATA_DIR"/*) continue ;; esac
    case "$DATA_DIR/" in "$target"/*) continue ;; esac # holds the folder itself
    [ "${source%%\[*}" = "${ROOT_SRC%%\[*}" ] && continue # part of the system partition itself
    [ "${size:-0}" -ge $((50 * 1024 * 1024 * 1024)) ] || continue
    choices+=("mounted:$target"); labels+=("Use $target ($(df -h --output=size "$target" | tail -1 | tr -d ' '), already set up)")
  done < <(findmnt -rn -b -o TARGET,SIZE,SOURCE -t ext4,xfs,btrfs 2>/dev/null)
  # (b) a partition or a whole drive with nothing on it (no filesystem, not in use)
  while read -r name size type fstype; do
    [ -n "$fstype" ] && continue
    [ "$type" = part ] || [ "$type" = disk ] || continue
    [ "/dev/$name" = "$ROOT_SRC" ] && continue                                   # the system itself
    [ -n "$(lsblk -rno MOUNTPOINT "/dev/$name" 2>/dev/null | tr -d '[:space:]')" ] && continue # in use
    [ "${size:-0}" -ge $((50 * 1024 * 1024 * 1024)) ] || continue
    if [ "$type" = disk ]; then
      [ "$name" = "$ROOT_DISK" ] && continue
      [ "$(lsblk -rno NAME "/dev/$name" | wc -l)" -eq 1 ] || continue # it has partitions
    fi
    choices+=("blank:$name:$type"); labels+=("Format /dev/$name ($(lsblk -dno SIZE "/dev/$name" | tr -d ' '), empty) and use it")
  done < <(lsblk -rnb -o NAME,SIZE,TYPE,FSTYPE 2>/dev/null)
  choices+=("system"); labels+=("Keep them on the system partition ($(df -h --output=avail / | tail -1 | tr -d ' ') free) - not recommended")

  echo
  for i in "${!labels[@]}"; do echo "    $((i + 1))) ${labels[$i]}"; done
  pick=${FCS_STORAGE_PICK:-} # (only for testing this script)
  [ "$UNATTENDED" = 1 ] && [ -z "$pick" ] && fail "the storage for the photos and maps isn't chosen yet. Run the setup on the server's own screen (a new code from the website) to choose it."
  while ! [[ "$pick" =~ ^[0-9]+$ ]] || [ "$pick" -lt 1 ] || [ "$pick" -gt "${#choices[@]}" ]; do
    pick=$(ask "  Which one? Type its number and press Enter:")
  done
  choice=${choices[$((pick - 1))]}
  STORAGE_MOUNT=""
  case "$choice" in
    mounted:*) STORAGE_MOUNT=${choice#mounted:} ;;
    blank:*)
      IFS=: read -r _ name type <<< "$choice"
      echo
      warn "This erases /dev/$name. Anything on it is lost (lsblk shows nothing on it now)."
      confirm=$(ask "  Type FORMAT (capital letters) to format /dev/$name, or press Enter to skip:")
      [ "$confirm" = FORMAT ] || fail "nothing was formatted. Run the command again to choose."
      dev=/dev/$name
      if [ "$type" = disk ]; then
        apt-get install -y -q parted >/dev/null
        parted -s "$dev" mklabel gpt mkpart fcs-storage ext4 0% 100% || fail "couldn't partition $dev"
        partprobe "$dev" 2>/dev/null; udevadm settle; sleep 2
        dev=/dev/$(lsblk -rno NAME,TYPE "$dev" | awk '$2=="part"{print $1; exit}')
      fi
      mkfs.ext4 -F -L fcs-storage "$dev" >/dev/null || fail "couldn't format $dev"
      STORAGE_MOUNT=/mnt/fcs-storage
      mkdir -p "$STORAGE_MOUNT"
      uuid=$(blkid -s UUID -o value "$dev")
      grep -q "$uuid" /etc/fstab || echo "UUID=$uuid $STORAGE_MOUNT ext4 defaults,nofail 0 2" >> /etc/fstab
      systemctl daemon-reload
      mount "$STORAGE_MOUNT" || fail "couldn't mount $dev"
      ok "formatted $dev and mounted it at $STORAGE_MOUNT (it mounts by itself at every start)"
      ;;
    system) warn "the files go on the system partition" ;;
  esac
  if [ -n "$STORAGE_MOUNT" ]; then
    # The file server always uses /srv/fcs-files; that folder is linked to the storage
    mkdir -p "$STORAGE_MOUNT/fcs-files"
    if [ -n "$(ls -A "$DATA_DIR" 2>/dev/null)" ]; then
      echo "  Moving what's already in $DATA_DIR onto the storage..."
      cp -a "$DATA_DIR/." "$STORAGE_MOUNT/fcs-files/" || fail "couldn't copy $DATA_DIR"
      mv "$DATA_DIR" "$DATA_DIR.before-storage-$(date +%Y%m%d%H%M%S)" && mkdir -p "$DATA_DIR"
    fi
    line="$STORAGE_MOUNT/fcs-files $DATA_DIR none bind,nofail,x-systemd.requires-mounts-for=$STORAGE_MOUNT 0 0"
    grep -qF "$STORAGE_MOUNT/fcs-files $DATA_DIR " /etc/fstab || echo "$line" >> /etc/fstab
    systemctl daemon-reload
    mount "$DATA_DIR" 2>/dev/null || mount --bind "$STORAGE_MOUNT/fcs-files" "$DATA_DIR" || fail "couldn't link $DATA_DIR to the storage"
    ok "photos and maps are stored on $STORAGE_MOUNT ($(df -h --output=avail "$DATA_DIR" | tail -1 | tr -d ' ') free)"
  fi
fi

# ---- 5. The file server --------------------------------------------------------
bold "5. The file server"
id "$SERVICE_USER" >/dev/null 2>&1 || useradd --system --home /nonexistent --shell /usr/sbin/nologin "$SERVICE_USER"
mkdir -p "$APP_DIR" "$DATA_DIR/cave-pictures" "$DATA_DIR/cave-maps/geotiff" "$DATA_DIR/cave-maps/shapefiles" "$DATA_DIR/cave-maps/cavemaps"

write_file() { base64 -d > "$APP_DIR/$1" || fail "couldn't write $1"; }
FILES_FROM_WEBSITE=0
#@@FILES@@
if [ "$FILES_FROM_WEBSITE" != 1 ]; then
  HERE=$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" 2>/dev/null && pwd)
  [ -f "$HERE/server.js" ] && [ -f "$HERE/signing.js" ] || fail "the file server's code isn't here. Use the command from the website, or run this from the file-server folder."
  for f in server.js signing.js virus-scan.js video-check.js map-files.js zip-unpack.js usage.js health-check.js backup.js fcs-backup fcs-backup.service fcs-backup.path fcs-update.sh package.json fcs-files.service fcs-health.service fcs-health.timer fcs-update.service fcs-update.path fcs-files.env.example README.md; do
    [ -f "$HERE/$f" ] && cp "$HERE/$f" "$APP_DIR/$f"
  done
  [ -f "$HERE/../lib/attack-detect.js" ] && cp "$HERE/../lib/attack-detect.js" "$APP_DIR/attack-detect.js"
fi
chown -R root:root "$APP_DIR"
chmod 755 "$APP_DIR"; chmod 644 "$APP_DIR"/*
chown -R "$SERVICE_USER:$SERVICE_USER" "$DATA_DIR"
chmod 750 "$DATA_DIR"
ok "the file server's code is in $APP_DIR"

# Settings: kept if they're already there, so running this again never
# changes the shared key
env_get() { grep -E "^$1=" "$ENV_FILE" 2>/dev/null | tail -1 | cut -d= -f2-; }
env_set() {
  if grep -qE "^$1=" "$ENV_FILE"; then sed -i -E "s|^$1=.*|$1=$2|" "$ENV_FILE"; else echo "$1=$2" >> "$ENV_FILE"; fi
}
[ -f "$ENV_FILE" ] || cp "$APP_DIR/fcs-files.env.example" "$ENV_FILE"
chmod 600 "$ENV_FILE"; chown root:root "$ENV_FILE"
current_secret=$(env_get FILE_SERVER_SECRET)
if ! placeholder "$SHARED_SECRET"; then
  if [ -n "$current_secret" ] && [ "$current_secret" != "$SHARED_SECRET" ]; then
    warn "this server already had a different shared key; it now uses the website's"
  fi
  env_set FILE_SERVER_SECRET "$SHARED_SECRET"
elif [ -z "$current_secret" ]; then
  env_set FILE_SERVER_SECRET "$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")"
  warn "made a new shared key. The website's .env needs the same one: sudo grep SECRET $ENV_FILE"
fi
if ! placeholder "$SITE_ORIGIN"; then env_set SITE_ORIGIN "$SITE_ORIGIN"
elif [ "$(env_get SITE_ORIGIN)" = "https://YOURDOMAIN.org" ] || [ -z "$(env_get SITE_ORIGIN)" ]; then
  env_set SITE_ORIGIN "https://www.floridacaveandkarst.org"
fi
ok "settings are in $ENV_FILE (readable only by root)"

# The updater's folder: the file server may only write "requested" there
install -d -m 0750 -o "$SERVICE_USER" -g "$SERVICE_USER" /var/lib/fcs-files-update
cp "$APP_DIR/fcs-files.service" /etc/systemd/system/fcs-files.service
systemctl daemon-reload
systemctl enable fcs-files >/dev/null 2>&1
systemctl restart fcs-files
healthy=0
for _ in $(seq 1 15); do
  if [ "$(curl -s --max-time 3 http://127.0.0.1:8787/healthz)" = ok ]; then healthy=1; break; fi
  sleep 2
done
[ "$healthy" = 1 ] && ok "the file server is running, and starts by itself at every boot" \
  || warn "the file server didn't answer. See what it says: journalctl -u fcs-files -n 30"

# Check the virus scan really works, the way the file server runs it: as its
# own user, on a file in the storage (EICAR is a harmless test file that
# every scanner reports)
eicar=$(mktemp -p "$DATA_DIR" .setup-test.XXXXXX)
printf '%s' 'X5O!P%@AP[4\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*' > "$eicar"
chown "$SERVICE_USER:$SERVICE_USER" "$eicar"
echo "  Waiting for the virus scanner to load its list (up to 5 minutes)..."
scan_result=""
for _ in $(seq 1 30); do
  if [ -S /run/clamav/clamd.ctl ]; then
    scan_result=$(runuser -u "$SERVICE_USER" -- clamdscan --stream --no-summary "$eicar" 2>&1)
    echo "$scan_result" | grep -q FOUND && break
  fi
  sleep 10
done
if echo "$scan_result" | grep -q FOUND; then ok "the virus scan works (a test virus was caught)"
elif [ -n "$scan_result" ]; then warn "the virus scan didn't work: $(echo "$scan_result" | head -1 | cut -c1-150). Uploads are refused until it does."
else warn "the virus scanner isn't ready yet (it can take a few minutes after starting). Uploads are refused until it is - nothing is stored unscanned."; fi
rm -f "$eicar"

# ---- 6. Cloudflare Tunnel ----------------------------------------------------------
bold "6. Cloudflare Tunnel (how the website and members reach this machine)"
if ! command -v cloudflared >/dev/null 2>&1; then
  install -d -m 0755 /usr/share/keyrings
  curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg -o /usr/share/keyrings/cloudflare-main.gpg \
    && echo "deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main" > /etc/apt/sources.list.d/cloudflared.list \
    && apt-get update -q >/dev/null && apt-get install -y -q cloudflared >/dev/null \
    && ok "installed cloudflared" || warn "couldn't install cloudflared"
fi
if systemctl is-active --quiet cloudflared 2>/dev/null; then
  ok "the tunnel is already connected"
elif ! placeholder "$TUNNEL_TOKEN" && command -v cloudflared >/dev/null 2>&1; then
  cloudflared service install "$TUNNEL_TOKEN" >/dev/null 2>&1 && ok "the tunnel is connected and starts by itself at every boot" \
    || warn "the tunnel didn't connect. Check the token in Cloudflare (Zero Trust -> Networks -> Tunnels) and make a new setup code."
else
  warn "no tunnel token yet. Make the tunnel in Cloudflare, put its token in the website's setup form, and run the new command."
fi
# The tunnel's address (files.<domain>) needs the domain's DNS to be on Cloudflare
if ! placeholder "$SITE_ORIGIN"; then
  domain=$(printf '%s' "$SITE_ORIGIN" | sed -E 's#^https?://##; s#^www\.##; s#[:/].*$##')
  ns=$(resolvectl query --type=NS "$domain" 2>/dev/null | grep -oiE '[a-z0-9.-]+\.(com|net|org|io)\b' | grep -vi "^$domain$" | sort -u | tr '\n' ' ')
  if printf '%s' "$ns" | grep -qi 'ns\.cloudflare\.com'; then ok "$domain's DNS is on Cloudflare ($ns)"
  elif [ -n "$ns" ]; then warn "$domain's DNS is NOT on Cloudflare yet (its nameservers: $ns). The tunnel's files.$domain address needs it - see the website's setup page."
  else warn "couldn't look up $domain's nameservers"; fi
fi

# ---- 7. Remote access: SSH, Tailscale and the Cockpit dashboard -------------------------
bold "7. Remote access (so it never needs a keyboard or screen again)"
# SSH: a terminal (and file copying with WinSCP/SFTP) from another computer
apt-get install -y -q openssh-server >/dev/null 2>&1
systemctl enable --now ssh >/dev/null 2>&1 || systemctl enable --now ssh.socket >/dev/null 2>&1
ok "SSH is on"
# Tailscale: a private network between this machine and your own devices, from anywhere
if ! command -v tailscale >/dev/null 2>&1; then
  curl -fsSL https://tailscale.com/install.sh | sh >/dev/null 2>&1 && ok "installed Tailscale" || warn "couldn't install Tailscale"
fi
if command -v tailscale >/dev/null 2>&1; then
  systemctl enable --now tailscaled >/dev/null 2>&1
  if tailscale status >/dev/null 2>&1; then ok "Tailscale is signed in"
  elif ! placeholder "$TAILSCALE_KEY"; then
    tailscale up --authkey="$TAILSCALE_KEY" --hostname=fcks-files >/dev/null 2>&1 && ok "Tailscale is signed in as fcks-files" || warn "the Tailscale key didn't work; run: sudo tailscale up"
  elif [ "$UNATTENDED" = 1 ]; then
    warn "Tailscale isn't signed in (sign in on the server: sudo tailscale up)"
  else
    echo "  Sign in to Tailscale: open the address it shows below on your phone or PC and log in"
    echo "  (waits up to 10 minutes; you can also do it later with: sudo tailscale up)."
    tailscale up --hostname=fcks-files --timeout=10m || warn "Tailscale isn't signed in yet; run later: sudo tailscale up"
  fi
  ufw allow in on tailscale0 >/dev/null 2>&1 && ok "your Tailscale devices can reach this machine (SSH and Cockpit)"
fi
# Cockpit: a web dashboard - terminal, logs, services, updates, storage, and files
if apt-get install -y -q --no-install-recommends cockpit >/dev/null 2>&1; then
  apt-get install -y -q cockpit-files >/dev/null 2>&1 && ok "Cockpit's file manager is installed (add or move files from the browser)"
  systemctl enable --now cockpit.socket >/dev/null 2>&1
  ok "Cockpit is on: from a device on your Tailscale, open https://fcks-files:9090 and log in with this machine's username and password"
else
  warn "couldn't install Cockpit"
fi
lan_ip=$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if ($i=="src") print $(i+1)}')
[ -n "$lan_ip" ] && echo "  At home you can also use this machine's local address: ssh $(logname 2>/dev/null || echo you)@$lan_ip"

# ---- 8. Starting by itself after a power cut ------------------------------------------------
bold "8. Starting by itself after a power cut (no keyboard or screen needed)"
# Ubuntu's boot menu waits forever after an unclean shutdown (a power cut),
# and a disk check that finds a problem can stop and ask; neither may wait
# for a keyboard here.
grub_changed=0
if [ -f /etc/default/grub ]; then
  if grep -qE '^GRUB_RECORDFAIL_TIMEOUT=' /etc/default/grub; then
    grep -qE '^GRUB_RECORDFAIL_TIMEOUT=5$' /etc/default/grub || { sed -i -E 's/^GRUB_RECORDFAIL_TIMEOUT=.*/GRUB_RECORDFAIL_TIMEOUT=5/' /etc/default/grub; grub_changed=1; }
  else echo 'GRUB_RECORDFAIL_TIMEOUT=5' >> /etc/default/grub; grub_changed=1; fi
  if ! grep -qE '^GRUB_CMDLINE_LINUX_DEFAULT=.*fsck\.repair=yes' /etc/default/grub; then
    if grep -qE '^GRUB_CMDLINE_LINUX_DEFAULT=' /etc/default/grub; then
      sed -i -E 's/^GRUB_CMDLINE_LINUX_DEFAULT="([^"]*)"/GRUB_CMDLINE_LINUX_DEFAULT="\1 fsck.repair=yes"/' /etc/default/grub
    else echo 'GRUB_CMDLINE_LINUX_DEFAULT="fsck.repair=yes"' >> /etc/default/grub; fi
    grub_changed=1
  fi
  if [ "$grub_changed" = 1 ]; then
    update-grub >/dev/null 2>&1 && ok "after a power cut it boots straight on (no waiting at the boot menu) and repairs its disks by itself" \
      || warn "couldn't update the boot menu settings (update-grub)"
  else ok "it boots straight on after a power cut and repairs its disks by itself"; fi
fi

# The encryption password: with full-disk encryption Ubuntu asks for it on
# the screen before anything starts, so after a power cut the machine would
# sit there until someone types it. It can unlock by itself instead.
CRYPT_NAME="" CRYPT_DEV=""
while read -r name type; do
  [ "$type" = crypt ] || continue
  dev=$(cryptsetup status "$name" 2>/dev/null | awk '$1 == "device:" {print $2}')
  if [ -n "$dev" ] && grep -qE "^${name}[[:space:]]" /etc/crypttab 2>/dev/null; then CRYPT_NAME=$name; CRYPT_DEV=$dev; break; fi
done < <(lsblk -rno NAME,TYPE 2>/dev/null)
if [ -z "$CRYPT_NAME" ]; then
  ok "the system disk isn't encrypted, so nothing is asked for at power-on"
else
  current_key=$(awk -v n="$CRYPT_NAME" '$1 == n {print $3}' /etc/crypttab)
  if [ -n "$current_key" ] && [ "$current_key" != none ] && [ -f "$current_key" ]; then
    ok "the encrypted disk already unlocks by itself at power-on"
  elif command -v clevis >/dev/null 2>&1 && clevis luks list -d "$CRYPT_DEV" 2>/dev/null | grep -q tpm2; then
    ok "the encrypted disk already unlocks by itself at power-on (with this machine's security chip)"
  else
    echo "  The system disk is encrypted, so at every power-on Ubuntu waits for its password"
    echo "  on the screen. With no keyboard or screen, it would never start after a power cut."
    tpm2=0
    [ "$(cat /sys/class/tpm/tpm0/tpm_version_major 2>/dev/null)" = 2 ] && tpm2=1
    if [ "$tpm2" = 1 ]; then
      echo "  This machine has a TPM 2 security chip: the disk can unlock only inside this machine,"
      echo "  so the drive on its own is still useless to a thief."
    else
      echo "  This machine has no TPM 2 security chip, so the unlocking key is kept inside the machine:"
      echo "  after this, the encryption no longer protects the files if the whole machine is stolen."
    fi
    if yes_no "  Make it unlock by itself at power-on?" y; then
      echo "  Type the disk's current encryption password when asked (the one you type at power-on)."
      if [ "$tpm2" = 1 ]; then
        apt-get install -y -q clevis clevis-tpm2 clevis-luks clevis-initramfs >/dev/null 2>&1
        if clevis luks bind -d "$CRYPT_DEV" tpm2 '{"pcr_ids":"7"}' < /dev/tty && update-initramfs -u -k all >/dev/null 2>&1; then
          ok "the disk now unlocks with the security chip (the password still works too)"
        else warn "it didn't work; the disk still asks for its password at power-on"; fi
      else
        KEY=/etc/luks/fcks-boot.key
        install -d -m 0700 /etc/luks
        [ -f "$KEY" ] || { dd if=/dev/urandom of="$KEY" bs=512 count=8 status=none; chmod 0400 "$KEY"; }
        if cryptsetup luksAddKey "$CRYPT_DEV" "$KEY" < /dev/tty; then
          cp /etc/crypttab /etc/crypttab.before-auto-unlock
          awk -v n="$CRYPT_NAME" -v k="$KEY" 'BEGIN{OFS=" "} $1 == n {$3 = k} {print}' /etc/crypttab.before-auto-unlock > /etc/crypttab
          install -d /etc/cryptsetup-initramfs
          grep -qs '^KEYFILE_PATTERN=' /etc/cryptsetup-initramfs/conf-hook && sed -i -E 's#^KEYFILE_PATTERN=.*#KEYFILE_PATTERN="/etc/luks/*.key"#' /etc/cryptsetup-initramfs/conf-hook \
            || echo 'KEYFILE_PATTERN="/etc/luks/*.key"' >> /etc/cryptsetup-initramfs/conf-hook
          grep -qs '^UMASK=0077' /etc/initramfs-tools/initramfs.conf || echo 'UMASK=0077' >> /etc/initramfs-tools/initramfs.conf
          update-initramfs -u -k all >/dev/null 2>&1
          # Only keep it if the key really is in the start-up image; otherwise put everything back
          if lsinitramfs "/boot/initrd.img-$(uname -r)" 2>/dev/null | grep -q 'cryptroot/keyfiles/'; then
            ok "the disk now unlocks by itself at power-on (the password still works too)"
          else
            cp /etc/crypttab.before-auto-unlock /etc/crypttab
            update-initramfs -u -k all >/dev/null 2>&1
            warn "it couldn't be set up safely, so nothing was changed: the disk still asks for its password"
          fi
        else warn "that password wasn't accepted; nothing was changed"; fi
      fi
    else
      warn "left as it is: after a power cut someone has to type the disk password on a keyboard"
    fi
  fi
fi
echo "  (The 'login:' prompt on the screen after it starts is normal: the file server and the"
echo "   tunnel are already running behind it, and nobody needs to log in.)"

# ---- 9. Health check and emails -------------------------------------------------------------
bold "9. Health check (the website emails you about problems)"
apt-get install -y -q smartmontools >/dev/null 2>&1 || warn "couldn't install smartmontools (drive self-checks)"
if [ -f "$APP_DIR/health-check.js" ]; then
  cp "$APP_DIR/fcs-health.service" "$APP_DIR/fcs-health.timer" /etc/systemd/system/
  systemctl daemon-reload
  systemctl enable --now fcs-health.timer >/dev/null 2>&1
  if node "$APP_DIR/health-check.js" >/tmp/fcs-health-first.txt 2>&1; then
    ok "health check: $(cat /tmp/fcs-health-first.txt)"
  else warn "the health check didn't run: $(tail -1 /tmp/fcs-health-first.txt)"; fi
  rm -f /tmp/fcs-health-first.txt
  echo "  It runs 3 minutes after every start and every 30 minutes: disk errors, failing drives,"
  echo "  the storage drive missing, storage 80%/90%/97% full, failed services and power cuts. The website asks"
  echo "  for the result every 10 minutes and emails the webmaster about anything new - and if"
  echo "  this machine stops answering for 30 minutes."
fi

# The Update button on the website: the file server writes "requested", and
# this (as root) fetches the latest setup from the website and runs it
if [ -f "$APP_DIR/fcs-update.sh" ]; then
  chmod 755 "$APP_DIR/fcs-update.sh"
  cp "$APP_DIR/fcs-update.service" "$APP_DIR/fcs-update.path" /etc/systemd/system/
  systemctl daemon-reload
  systemctl enable --now fcs-update.path >/dev/null 2>&1 \
    && ok "the website's Update Home Server button can update this machine from now on" \
    || warn "couldn't turn on updating from the website"
fi

# The Back Up to USB button on the website: the file server leaves a request,
# and backup.js (as root) checks for sticks, prepares one or backs up to it
apt-get install -y -q restic >/dev/null 2>&1 || warn "couldn't install restic (backups to a USB stick)"
if [ -f "$APP_DIR/backup.js" ] && command -v restic >/dev/null 2>&1; then
  install -d -m 0750 -o "$SERVICE_USER" -g "$SERVICE_USER" /var/lib/fcs-files-backup
  install -d -m 0755 -o root -g root /var/lib/fcs-backup
  install -m 0755 -o root -g root "$APP_DIR/fcs-backup" /usr/local/sbin/fcs-backup
  cp "$APP_DIR/fcs-backup.service" "$APP_DIR/fcs-backup.path" /etc/systemd/system/
  systemctl daemon-reload
  systemctl enable --now fcs-backup.path >/dev/null 2>&1 \
    && ok "the website's Back Up to USB button works$( [ -s /etc/fcs-backup.pass ] || echo ' once the backup password is set: sudo fcs-backup password')" \
    || warn "couldn't turn on backing up from the website"
fi

# ---- Done -----------------------------------------------------------------------------
bold "Finished"
echo "  File server:   $( [ "$healthy" = 1 ] && echo running || echo 'NOT running - journalctl -u fcs-files -n 30')"
echo "  Storage:       $(df -h --output=avail "$DATA_DIR" | tail -1 | tr -d ' ') free for photos and maps"
echo "  Tunnel:        $(systemctl is-active --quiet cloudflared 2>/dev/null && echo connected || echo 'not connected yet')"
echo
echo "  Still to do by hand:"
echo "   - In this machine's BIOS: set 'After Power Loss' to 'Power On' (and no power-on password)."
echo "   - In Cloudflare: give the tunnel the public hostname 'files', HTTP, localhost:8787."
echo "   - Then follow the last steps shown on the website's Home File Server Setup page."
echo
exit 0
}
