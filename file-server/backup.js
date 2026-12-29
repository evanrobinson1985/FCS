#!/usr/bin/env node
// Backs up the home server's photos and maps to a USB stick plugged into it,
// when a webmaster presses "Back Up to USB" on the website (never on a
// schedule). Run as root:
//   - by fcs-backup.service, which fcs-backup.path starts when the file
//     server leaves a request in /var/lib/fcs-files-backup (the website asked
//     it to: check for sticks, prepare a stick, or back up);
//   - by hand through the fcs-backup command (password, list, restore).
//
// The backup is restic's: encrypted with the password in /etc/fcs-backup.pass
// (only root can read it; keep a copy in a password manager), and each
// backup adds only what changed. Only the photos and maps are backed up:
// Ubuntu and the file server come back from the setup script, and the
// secret keys are left off the stick on purpose.
//
// Safety:
//   - it only ever writes to a USB disk, never the system disk;
//   - it only erases a stick when asked to prepare that very stick (its
//     device, serial number and size must all match what the webmaster saw),
//     and only backs up to a stick it prepared (labelled FCKSBACKUP);
//   - the stick is mounted only while it's in use, and let go of (synced and
//     unmounted) before the website says it's safe to unplug;
//   - a request is only ever read, never trusted: the file server that
//     leaves it isn't root, so it can only ask for these few things.
//   - what it writes (status.json) goes in a folder only root can write.
"use strict";

const { spawn, execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const T = process.env.FCS_BACKUP_TEST_DRIVE || ""; // tests: a folder standing in for the mounted stick
const REQ_DIR = process.env.FCS_BACKUP_REQUESTS || "/var/lib/fcs-files-backup"; // the file server writes here
const STATUS_DIR = process.env.FCS_BACKUP_STATUS || "/var/lib/fcs-backup"; // only root writes here
const STATUS_FILE = path.join(STATUS_DIR, "status.json");
const PASS_FILE = process.env.FCS_BACKUP_PASS || "/etc/fcs-backup.pass";
const ENV_FILE = process.env.FCS_BACKUP_ENV || "/etc/fcs-files.env";
const MNT = T || process.env.FCS_BACKUP_MNT || "/mnt/fcks-backup";
const REPO = path.join(MNT, "fcks-restic");
const CACHE = process.env.FCS_BACKUP_CACHE || "/var/cache/fcs-backup-restic";
const LABEL = "FCKSBACKUP";
// Kept on the stick: the last 10 backups, and one a month for a year
const KEEP = ["--keep-last", "10", "--keep-monthly", "12"];

// ---------------------------------------------------------------- helpers
const clip = (s, n = 300) => String(s == null ? "" : s).replace(/\s+/g, " ").trim().slice(0, n);
function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 120000, ...opts });
}
function tryRun(cmd, args, opts) {
  try { return { ok: true, out: run(cmd, args, opts) }; } catch (err) { return { ok: false, out: String(err.stdout || ""), err: clip(err.stderr || err.message, 600) }; }
}
function envValue(key) {
  if (process.env[key]) return process.env[key];
  try {
    const m = fs.readFileSync(ENV_FILE, "utf8").match(new RegExp(`^${key}=(.*)$`, "m"));
    return m ? m[1].trim() : "";
  } catch { return ""; }
}
// What's backed up: the photos and the maps
function sources() {
  const pics = envValue("PICTURES_DIR") || "/srv/fcs-files/cave-pictures";
  const maps = envValue("MAPS_DIR") || "/srv/fcs-files/cave-maps";
  return [pics, maps].filter((d) => { try { return fs.statSync(d).isDirectory(); } catch { return false; } });
}
function resticEnv() {
  return { ...process.env, RESTIC_REPOSITORY: REPO, RESTIC_PASSWORD_FILE: PASS_FILE, RESTIC_CACHE_DIR: CACHE, HOME: process.env.HOME || "/root" };
}
const passwordSet = () => { try { return fs.statSync(PASS_FILE).size > 0; } catch { return false; } };
const restic = (args, opts) => run("restic", args, { env: resticEnv(), timeout: 6 * 3600 * 1000, maxBuffer: 64 * 1024 * 1024, ...opts });
// restic's own words for a wrong password, made plain
function explain(err) {
  const text = clip(err, 600);
  if (/wrong password|no key found/i.test(text)) return "The stick was set up with a different backup password than this server has. Use the password the stick was made with (sudo fcs-backup password), or prepare the stick again (that erases it).";
  if (/no space left/i.test(text)) return "The stick is full. Use a bigger stick, or prepare this one again (that erases the old backups on it).";
  if (/input\/output error|read-only file system/i.test(text)) return `The stick had a read or write error; it may be failing or was unplugged. (${text})`;
  return text;
}

// ---------------------------------------------------------------- status
function readStatus() {
  try { return JSON.parse(fs.readFileSync(STATUS_FILE, "utf8")); } catch { return {}; }
}
function writeStatus(patch) {
  const next = { ...readStatus(), ...patch, at: new Date().toISOString(), passwordSet: passwordSet() };
  fs.mkdirSync(STATUS_DIR, { recursive: true, mode: 0o755 });
  const tmp = STATUS_FILE + ".tmp";
  try { fs.unlinkSync(tmp); } catch { /* none */ }
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o644, flag: "wx" });
  fs.renameSync(tmp, STATUS_FILE);
  return next;
}

// ---------------------------------------------------------------- the USB disks
// Every USB disk plugged in: { device, model, serial, size, prepared,
// partitions }. The system disk (anything mounted as /, /boot, swap or the
// storage) is never listed, even if it's on USB.
function usbDisks() {
  if (T) return [{ device: "/dev/sdz", model: "Test stick", serial: "TEST123", size: 64e9, prepared: true, part: "/dev/sdz1" }];
  const tree = JSON.parse(run("lsblk", ["-J", "-b", "-o", "NAME,PATH,SIZE,MODEL,SERIAL,TRAN,TYPE,LABEL,FSTYPE,MOUNTPOINT"]));
  const flat = (n) => [n, ...(n.children || []).flatMap(flat)];
  const SYSTEM = /^(\/|\/boot(\/.*)?|\[SWAP\]|\/srv(\/.*)?|\/var(\/.*)?|\/home|\/usr)$/;
  const out = [];
  for (const d of tree.blockdevices || []) {
    if (d.type !== "disk" || d.tran !== "usb") continue;
    const all = flat(d);
    if (all.some((n) => n.mountpoint && SYSTEM.test(n.mountpoint))) continue;
    const prepared = all.find((n) => n.label === LABEL && n.fstype === "ext4");
    out.push({
      device: d.path,
      model: clip(d.model || "USB drive", 60),
      serial: clip(d.serial || "", 60),
      size: Number(d.size) || 0,
      prepared: !!prepared,
      part: prepared ? prepared.path : "",
      installer: all.some((n) => n.fstype === "iso9660"),
      mounted: all.filter((n) => n.mountpoint).map((n) => n.mountpoint),
    });
  }
  return out;
}
const publicDisk = ({ device, model, serial, size, prepared, installer }) => ({ device, model, serial, size, prepared, installer: !!installer });

// ---------------------------------------------------------------- mount / let go
function mountStick(part) {
  if (T) { fs.mkdirSync(MNT, { recursive: true }); return; }
  fs.mkdirSync(MNT, { recursive: true, mode: 0o700 });
  if (tryRun("findmnt", ["-rn", MNT]).out.trim()) tryRun("umount", [MNT]);
  run("mount", ["-o", "noatime,nodev,nosuid,noexec", part, MNT]);
}
// Synced and unmounted: true when the stick is safe to pull out
function letGo() {
  if (T) return true;
  tryRun("sync", []);
  if (!tryRun("findmnt", ["-rn", MNT]).out.trim()) return true;
  for (let i = 0; i < 5; i++) {
    if (tryRun("umount", [MNT]).ok) return true;
    tryRun("sleep", ["2"]);
  }
  return false;
}
function driveSpace() {
  try { const s = fs.statfsSync(MNT); return { driveSize: s.blocks * s.bsize, driveFree: s.bavail * s.bsize }; } catch { return {}; }
}

// ---------------------------------------------------------------- locking
const LOCK = path.join(STATUS_DIR, "lock");
function lock() {
  fs.mkdirSync(STATUS_DIR, { recursive: true, mode: 0o755 });
  for (let i = 0; i < 2; i++) {
    try { fs.writeFileSync(LOCK, String(process.pid), { flag: "wx", mode: 0o600 }); return true; } catch { /* taken */ }
    let pid = 0;
    try { pid = Number(fs.readFileSync(LOCK, "utf8")) || 0; } catch { /* gone */ }
    let alive = false;
    if (pid) { try { process.kill(pid, 0); alive = true; } catch { alive = false; } }
    if (alive) return false;
    try { fs.unlinkSync(LOCK); } catch { /* gone */ }
  }
  return false;
}
const unlock = () => { try { fs.unlinkSync(LOCK); } catch { /* gone */ } };

// ---------------------------------------------------------------- the jobs
function scan() {
  const disks = usbDisks();
  writeStatus({ usb: disks.map(publicDisk), scannedAt: new Date().toISOString() });
  return disks;
}

function prepare(req) {
  if (!passwordSet()) return fail("prepare", "Set the backup password on the server first: sudo fcs-backup password");
  const disk = usbDisks().find((d) => d.device === req.device);
  if (!disk) return fail("prepare", "That USB stick isn't plugged in any more. Check for sticks again.");
  if (String(disk.serial) !== String(req.serial || "") || Number(disk.size) !== Number(req.size)) {
    return fail("prepare", "A different stick is in that slot now. Check for sticks again, then pick it.");
  }
  if (disk.mounted.length) return fail("prepare", `That stick is in use on the server (${disk.mounted.join(", ")}). Unplug it, plug it back in and try again.`);
  writeStatus({ state: "preparing", job: "prepare", message: `Erasing and setting up ${disk.model}…`, progress: null });
  try {
    if (!T) {
      run("wipefs", ["-a", disk.device]);
      let part = disk.device;
      if (tryRun("which", ["sfdisk"]).ok) {
        run("sfdisk", ["-q", disk.device], { input: "label: gpt\n,,L\n", stdio: ["pipe", "pipe", "pipe"] });
        tryRun("udevadm", ["settle"]);
        part = /\d$/.test(disk.device) ? `${disk.device}p1` : `${disk.device}1`;
      }
      run("mkfs.ext4", ["-F", "-q", "-m", "0", "-L", LABEL, part], { timeout: 30 * 60 * 1000 });
      tryRun("udevadm", ["settle"]);
      mountStick(part);
    }
    fs.rmSync(REPO, { recursive: true, force: true });
    restic(["init"]);
    const space = driveSpace();
    if (!letGo()) return fail("prepare", "The stick is set up, but the server couldn't let go of it. Don't unplug it yet: restart the server first.", { safeToUnplug: false });
    writeStatus({ state: "done", job: "prepare", message: `${disk.model} is ready for backups. It's safe to unplug.`, safeToUnplug: true, progress: null, ...space });
    scan();
  } catch (err) {
    letGo();
    fail("prepare", `Couldn't set up the stick: ${explain(err.stderr || err.message)}`);
  }
}

function fail(job, message, extra = {}) {
  const at = new Date().toISOString();
  writeStatus({ state: "failed", job, message: clip(message, 600), progress: null, safeToUnplug: true, ...extra, ...(job === "backup" ? { lastFailure: { at, message: clip(message, 600) } } : {}) });
  return false;
}

// One backup. Resolves when it's over, however it ended.
function backup() {
  if (!passwordSet()) return Promise.resolve(fail("backup", "There's no backup password on the server yet. On the server type: sudo fcs-backup password"));
  const ready = usbDisks().filter((d) => d.prepared);
  if (!ready.length) return Promise.resolve(fail("backup", "No backup stick is plugged into the server. Plug in a stick you prepared for backups (or prepare a new one), then try again."));
  if (ready.length > 1) return Promise.resolve(fail("backup", "Two backup sticks are plugged in. Unplug one, then try again."));
  const disk = ready[0];
  const from = sources();
  if (!from.length) return Promise.resolve(fail("backup", "The photos and maps folders weren't found on this server."));
  try { fs.unlinkSync(path.join(REQ_DIR, "stop")); } catch { /* none */ }
  const startedAt = new Date().toISOString();
  writeStatus({ state: "running", job: "backup", message: `Backing up to ${disk.model}…`, startedAt, safeToUnplug: false, progress: { percent: 0 } });
  try {
    mountStick(disk.part);
    if (!fs.existsSync(path.join(REPO, "config"))) restic(["init"]);
    // a lock left behind by a backup cut short (the stick pulled out, a power cut)
    else restic(["unlock"]);
  } catch (err) {
    letGo();
    return Promise.resolve(fail("backup", `Couldn't open the backup stick: ${explain(err.stderr || err.message)}`));
  }

  return new Promise((resolve) => {
    const child = spawn("restic", ["backup", "--json", "--exclude", ".partial", "--exclude", "*.tmp", "--tag", "fcks", ...from],
      { env: resticEnv(), stdio: ["ignore", "pipe", "pipe"] });
    let summary = null, errText = "", buf = "", lastWrite = 0, stopped = false;
    const progress = (p) => {
      if (Date.now() - lastWrite < 1500) return;
      lastWrite = Date.now();
      writeStatus({ progress: {
        percent: Math.round((p.percent_done || 0) * 1000) / 10,
        filesDone: p.files_done || 0, totalFiles: p.total_files || 0,
        bytesDone: p.bytes_done || 0, totalBytes: p.total_bytes || 0,
        current: clip(path.basename((p.current_files || [])[0] || ""), 120),
      } });
    };
    child.stdout.on("data", (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let m; try { m = JSON.parse(line); } catch { continue; }
        if (m.message_type === "status") progress(m);
        else if (m.message_type === "summary") summary = m;
        else if (m.message_type === "error") errText = clip(`${(m.error && m.error.message) || ""} ${m.item || ""}`, 400);
      }
    });
    child.stderr.on("data", (c) => { errText = clip(errText + " " + c, 1200); });
    // "Stop backup" on the website: the file server leaves a "stop" file
    const watch = setInterval(() => {
      let asked = false;
      try { asked = fs.lstatSync(path.join(REQ_DIR, "stop")).isFile(); } catch { asked = false; }
      if (asked && !stopped) {
        stopped = true;
        try { fs.unlinkSync(path.join(REQ_DIR, "stop")); } catch { /* gone */ }
        writeStatus({ state: "stopping", message: "Stopping the backup…" });
        child.kill("SIGINT");
      }
    }, 1000);
    child.on("close", (code) => {
      clearInterval(watch);
      if (stopped) {
        const free = letGo();
        writeStatus({ state: "stopped", job: "backup", progress: null, safeToUnplug: free,
          message: free ? "Backup stopped. Nothing from this run was kept; earlier backups on the stick are fine. It's safe to unplug." : "Backup stopped, but the server couldn't let go of the stick. Don't unplug it yet: restart the server first." });
        return resolve(false);
      }
      // 3: some files couldn't be read, but the backup was made
      if ((code !== 0 && code !== 3) || !summary) {
        letGo();
        return resolve(fail("backup", `The backup didn't finish: ${explain(errText || `restic stopped (${code})`)}`));
      }
      writeStatus({ message: "Tidying up older backups on the stick…", progress: { percent: 100 } });
      let snapshots = null;
      try {
        restic(["forget", "--prune", "--tag", "fcks", ...KEEP]);
        snapshots = JSON.parse(restic(["snapshots", "--json"])).length;
      } catch (err) { errText = explain(err.stderr || err.message); }
      const space = driveSpace();
      const free = letGo();
      const result = {
        at: new Date().toISOString(), startedAt, files: summary.total_files_processed || 0, bytes: summary.total_bytes_processed || 0,
        added: summary.data_added || 0, newFiles: (summary.files_new || 0) + (summary.files_changed || 0),
        snapshot: clip(summary.snapshot_id || "", 16), snapshots, drive: disk.model, ...space,
      };
      writeStatus({
        state: "done", job: "backup", progress: null, safeToUnplug: free, lastSuccess: result,
        message: (free ? "Backup finished. It's safe to unplug the stick." : "Backup finished, but the server couldn't let go of the stick. Don't unplug it yet: restart the server first.") +
          (code === 3 ? " (A few files couldn't be read and were left out.)" : ""),
      });
      resolve(true);
    });
  });
}

// ---------------------------------------------------------------- a request from the website
// The file server leaves request.json; it's read (never followed if it's a
// link, and small), removed, and checked before anything is done.
function readRequest() {
  const file = path.join(REQ_DIR, "request.json");
  let fd;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); } catch {
    // not there, or a link: whatever it is goes (removing a link never
    // touches what it points at), or it would be asked again and again
    try { fs.unlinkSync(file); } catch { /* none */ }
    return null;
  }
  let text = "";
  try {
    const buf = Buffer.alloc(2048);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    text = buf.subarray(0, n).toString("utf8");
  } finally { fs.closeSync(fd); }
  try { fs.unlinkSync(file); } catch { /* gone */ }
  let r; try { r = JSON.parse(text); } catch { return null; }
  if (!r || typeof r !== "object" || !["scan", "prepare", "backup"].includes(r.action)) return null;
  if (r.action === "prepare") {
    if (!/^\/dev\/(sd[a-z]{1,2}|nvme\d{1,2}n\d{1,2})$/.test(String(r.device || ""))) return null;
    if (!/^[A-Za-z0-9 ._:-]{0,60}$/.test(String(r.serial || ""))) return null;
    if (!/^\d{1,16}$/.test(String(r.size || ""))) return null;
  }
  return { action: r.action, device: r.device, serial: r.serial || "", size: Number(r.size) };
}

async function runRequest() {
  const req = readRequest();
  if (!req) return;
  if (!lock()) { writeStatus({ message: "The server is already busy with a backup; try again when it's done." }); return; }
  try {
    if (req.action === "scan") scan();
    else if (req.action === "prepare") prepare(req);
    else if (req.action === "backup") { await backup(); scan(); }
  } finally { unlock(); }
}

// ---------------------------------------------------------------- by hand
async function cli(cmd) {
  if (cmd === "run-request") return runRequest();
  if (cmd === "status") { console.log(JSON.stringify(readStatus(), null, 2)); return; }
  if (cmd === "backup") {
    if (!lock()) { console.error("A backup is already running."); process.exitCode = 1; return; }
    try { const ok = await backup(); scan(); console.log(readStatus().message); process.exitCode = ok ? 0 : 1; } finally { unlock(); }
    return;
  }
  if (cmd === "list" || cmd === "restore") {
    if (!passwordSet()) { console.error("No backup password is set: sudo fcs-backup password"); process.exitCode = 1; return; }
    const ready = usbDisks().filter((d) => d.prepared);
    if (ready.length !== 1) { console.error(ready.length ? "Two backup sticks are plugged in; unplug one." : "No backup stick is plugged in."); process.exitCode = 1; return; }
    if (!lock()) { console.error("A backup is running; wait for it to finish."); process.exitCode = 1; return; }
    try {
      mountStick(ready[0].part);
      if (cmd === "list") {
        process.stdout.write(restic(["snapshots"]));
      } else {
        // the newest backup, back where it came from; the file server's own
        // user owns the files again afterwards
        const which = process.argv[3] && /^[a-f0-9]{8,64}$/.test(process.argv[3]) ? process.argv[3] : "latest";
        console.log(`Restoring backup ${which}… (this can take a while)`);
        restic(["restore", which, "--target", "/"], { stdio: ["ignore", "inherit", "inherit"] });
        const owner = (() => { try { const s = fs.statSync(path.dirname(sources()[0] || "/srv/fcs-files/x")); return `${s.uid}:${s.gid}`; } catch { return ""; } })();
        for (const d of sources()) if (owner) tryRun("chown", ["-R", owner, d], { timeout: 3600 * 1000 });
        console.log("Restored. The photos and maps are back.");
      }
    } catch (err) {
      console.error(explain(err.stderr || err.message)); process.exitCode = 1;
    } finally {
      const free = letGo();
      console.log(free ? "The stick is safe to unplug." : "Couldn't let go of the stick: don't unplug it until the server restarts.");
      unlock();
    }
    return;
  }
  console.error("Usage: fcs-backup password | backup | list | restore [backup id] | status");
  process.exitCode = 2;
}

if (require.main === module) {
  cli(process.argv[2]).catch((err) => { console.error(err.message); process.exitCode = 1; });
}
module.exports = { readRequest, usbDisks, backup, scan, explain };
