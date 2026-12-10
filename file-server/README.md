# FCS file server

Keeps the cave photos and map files (GeoTIFFs, shapefiles, scanned cave maps)
on the survey's own Ubuntu machine instead of the website's hosting.

How it fits together:

- **Members only ever log in to the website.** The website checks the login,
  writes the download log, and then sends the browser on to a link like
  `https://files.YOURDOMAIN.org/f/maps/geotiff/x.tif?e=…&s=…`. That link is
  signed for one file and stops working after 5 to 10 minutes.
- **The website uploads, lists and deletes** files here with requests signed
  with a shared secret. Nothing else is accepted.
- **Cloudflare Tunnel** carries the traffic. The machine makes an outgoing
  connection to Cloudflare, so no ports are opened on the home router and
  the home internet address stays hidden.
- If this machine is off, the website keeps working. Only photos and maps
  are missing until it's back.

No extra libraries: plain Node.js 20 or newer.

## 1. Prepare the machine

Ubuntu Server 22.04 or 24.04. Turn on full-disk encryption when installing
(the maps show cave locations).

```bash
sudo apt update && sudo apt full-upgrade -y
sudo apt install -y unattended-upgrades ufw
sudo dpkg-reconfigure -plow unattended-upgrades
sudo ufw default deny incoming
sudo ufw allow OpenSSH
sudo ufw enable
timedatectl status
```

`timedatectl` must say `System clock synchronized: yes`: the website's
requests are refused if the two clocks differ by more than 5 minutes.

Install Node.js 22 from NodeSource:

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
node -v
```

## 2. Install the file server

```bash
sudo useradd --system --home /nonexistent --shell /usr/sbin/nologin fcsfiles
sudo mkdir -p /opt/fcs-file-server /srv/fcs-files/cave-pictures /srv/fcs-files/cave-maps/geotiff /srv/fcs-files/cave-maps/shapefiles /srv/fcs-files/cave-maps/cavemaps
```

Copy the files from this folder of the repository (`server.js`,
`signing.js`, `package.json`, `fcs-files.service`, `fcs-files.env.example`)
into `/opt/fcs-file-server`
(for example with `scp`, or by cloning the repository and copying the folder).

```bash
sudo chown -R root:root /opt/fcs-file-server
sudo chown -R fcsfiles:fcsfiles /srv/fcs-files
sudo chmod 750 /srv/fcs-files
```

## 3. Settings

```bash
sudo cp /opt/fcs-file-server/fcs-files.env.example /etc/fcs-files.env
sudo nano /etc/fcs-files.env
sudo chmod 600 /etc/fcs-files.env
```

- `FILE_SERVER_SECRET`: 64 random hex characters, **the same value** as
  `FILE_SERVER_SECRET` in the website's `.env`. Make it once with
  `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
  and keep it in your password manager.
- `SITE_ORIGIN`: the website's address, e.g. `https://YOURDOMAIN.org`.

## 4. Start it

```bash
sudo cp /opt/fcs-file-server/fcs-files.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now fcs-files
systemctl status fcs-files
curl http://127.0.0.1:8787/healthz
```

The last line should print `ok`. Logs: `journalctl -u fcs-files -f`.

## 5. Put the files in place

- Cave photos go straight into `/srv/fcs-files/cave-pictures/` (the file
  names the narratives refer to, like `1712345678901-abc….jpg`).
- Map files go into `/srv/fcs-files/cave-maps/`, in the same three folders
  the old site had: `geotiff/`, `shapefiles/` and `cavemaps/` (scanned maps).

After copying, run `sudo chown -R fcsfiles:fcsfiles /srv/fcs-files`. Files
copied in by hand show up on the website within a minute; there's no import
step. This is also the way to add a map over 95 MB, which is too big to
upload through the website on Cloudflare's free plan.

## 6. Cloudflare Tunnel

The domain's DNS needs to be on Cloudflare (free plan). If it isn't, add the
domain in the Cloudflare dashboard and change the nameservers at your
registrar to the two Cloudflare gives you. Keep the website's own records as
they are, set to "DNS only" (grey cloud).

1. In the Cloudflare dashboard open **Zero Trust → Networks → Tunnels** and
   create a tunnel of type **Cloudflared** named `fcs-files`.
2. Choose Debian/Ubuntu. Cloudflare shows the commands to install
   `cloudflared` and connect it as a service (`sudo cloudflared service
   install <token>`). Run them on this machine.
3. Add a **public hostname**: subdomain `files`, your domain, service type
   **HTTP**, URL `localhost:8787`.
4. Check from any computer: `https://files.YOURDOMAIN.org/healthz` shows `ok`,
   and `https://files.YOURDOMAIN.org/f/maps/x` says the link isn't valid.

Optional but good: in Cloudflare **Security → WAF**, add a custom rule
"URI Path starts with `/api/` and IP Source Address is not `<the Plesk
server's IP>`" → **Block**. Then only the website can even try to sign in to
the upload/list/delete part. The download links keep working for everyone
who has one.

## 7. Point the website at it

In the website's `.env` (on the Plesk server):

```
FILE_SERVER_URL=https://files.YOURDOMAIN.org
FILE_SERVER_SECRET=<the same 64 characters>
```

Restart the app in Plesk. Then, logged in as webmaster:
**Website Management → Storage Path Diagnostics → Check Storage Paths**
shows `mode: remote`, `reachable: true` and the number of files.

## 8. Backups

This machine holds the only copy of the photos and maps, so back it up
somewhere else as well. Some options:

- An external USB drive you plug in now and then and keep away from the
  house: `sudo rsync -a --delete /srv/fcs-files/ /media/backup/fcs-files/`.
- Cloud storage with `restic` or `rclone` (encrypted, e.g. to Backblaze B2).

A small UPS (battery backup) and "power on after power loss" in the BIOS keep
it running through short outages.

## Updating

Copy the new `server.js` and `signing.js` over the old ones, then
`sudo systemctl restart fcs-files`. Update the website and this server
together: they share the signing rules in `signing.js`.
