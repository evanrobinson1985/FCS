#!/usr/bin/env node
// Checks the home server's health and writes what it finds to
// /var/lib/fcs-health/status.json. The file server passes that on to the
// website (GET /api/health), and the website emails the webmaster about
// anything new - this machine needs no email setup of its own.
//
// Run as root by fcs-health.timer: 3 minutes after every start, then every
// 30 minutes. Looks for:
//   - disk errors found (or repaired) since this start
//   - a drive whose own self-check (SMART) says it's failing or wearing out
//   - the storage drive not being there
//   - disks nearly full
//   - services that have failed
//   - a start after a power cut (the last run didn't shut down properly)
//
// Each problem has an id that stays the same while it's the same problem,
// so the website emails about it once, not every half hour.

const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const OUT = process.env.HEALTH_FILE || "/var/lib/fcs-health/status.json";
const DATA_DIR = process.env.DATA_ROOT || "/srv/fcs-files";

function run(cmd, args, timeout = 60000) {
  try {
    return execFileSync(cmd, args, { encoding: "utf8", timeout, stdio: ["ignore", "pipe", "pipe"] });
  } catch (err) {
    // smartctl uses its exit code as a bit mask even when it worked
    return (err && typeof err.stdout === "string") ? err.stdout : "";
  }
}
const clip = (s, n = 300) => String(s).replace(/\s+/g, " ").trim().slice(0, n);
const problems = [];
function problem(id, severity, text) { problems.push({ id: clip(id, 120), severity, text: clip(text, 600) }); }

const bootId = clip(fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8"), 40);
const uptime = Number(fs.readFileSync("/proc/uptime", "utf8").split(" ")[0]) || 0;
const bootedAt = new Date(Date.now() - uptime * 1000).toISOString();

// ---- disk errors since this start ----
// (not "recovering journal": that's the normal tidy-up after a power cut,
// which is reported on its own below)
const DISK_ERROR = /(EXT4-fs (error|warning)|I\/O error|Buffer I\/O error|UNEXPECTED INCONSISTENCY|FILE SYSTEM WAS MODIFIED|ata\d+(\.\d+)?: (failed|error|exception)|Medium Error|Unrecovered read error|blk_update_request: (I\/O|critical))/i;
const journal = run("journalctl", ["-b", "-k", "-o", "cat", "--no-pager"]) + "\n" +
  run("journalctl", ["-b", "-o", "cat", "--no-pager", "-u", "systemd-fsck*", "-u", "systemd-fsck-root"]);
const diskLines = journal.split("\n").filter((l) => DISK_ERROR.test(l));
if (diskLines.length) {
  const repairedOnly = diskLines.every((l) => /FILE SYSTEM WAS MODIFIED/i.test(l));
  problem(`disk-errors:${bootId}`, repairedOnly ? "warning" : "critical",
    `${repairedOnly ? "The disk check repaired a file system at start-up" : "Disk errors since the last start"} (${diskLines.length} message${diskLines.length === 1 ? "" : "s"}), e.g.: ${diskLines.slice(0, 3).map((l) => clip(l, 160)).join(" | ")}`);
}

// ---- each drive's own self-check (SMART) ----
const scan = run("smartctl", ["--scan"]);
for (const line of scan.split("\n")) {
  const dev = line.split(/\s+/)[0];
  if (!/^\/dev\/[\w/-]+$/.test(dev)) continue;
  const out = run("smartctl", ["-H", "-A", dev]);
  if (!out) continue;
  const model = (/(?:Device Model|Model Number):\s*(.+)/.exec(run("smartctl", ["-i", dev])) || [])[1] || "";
  const name = `${dev}${model ? ` (${clip(model, 60)})` : ""}`;
  if (/overall-health self-assessment test result:\s*FAILED|SMART Health Status:\s*(?!OK)\S+/i.test(out)) {
    problem(`smart-failed:${dev}`, "critical", `The drive ${name} says it is failing. Copy the photos and maps off it and replace it soon.`);
  }
  const counts = [];
  for (const attr of ["Reallocated_Sector_Ct", "Current_Pending_Sector", "Offline_Uncorrectable", "Reported_Uncorrect"]) {
    const m = new RegExp(`^\\s*\\d+\\s+${attr}\\s.*?(\\d+)\\s*$`, "m").exec(out);
    if (m && Number(m[1]) > 0) counts.push(`${attr.replace(/_/g, " ")}: ${m[1]}`);
  }
  // (the id includes the numbers, so it's emailed again only if they grow)
  if (counts.length) problem(`smart-sectors:${dev}:${counts.join(",")}`, "warning", `The drive ${name} has bad spots (${counts.join(", ")}). It may be starting to fail: keep a backup and watch it.`);
}

// ---- the storage drive ----
const fstab = (() => { try { return fs.readFileSync("/etc/fstab", "utf8"); } catch { return ""; } })();
const storageLine = fstab.split("\n").find((l) => !/^\s*#/.test(l) && l.split(/\s+/)[1] === DATA_DIR);
if (storageLine && !run("findmnt", ["-rn", DATA_DIR]).trim()) {
  problem(`storage-missing:${bootId}`, "critical", `The storage drive for the photos and maps isn't connected (${DATA_DIR} isn't mounted). The website can't show or store them until it is.`);
}

// ---- free space ----
// the storage, any drive mounted inside it (e.g. a second drive for the maps) and the system disk
const mountedInside = (() => {
  try {
    return fs.readFileSync("/proc/self/mounts", "utf8").split("\n").map((l) => l.split(" ")[1])
      .filter((m) => m && m.startsWith(DATA_DIR + "/")).map((m) => m.replace(/\\040/g, " "));
  } catch { return []; }
})();
for (const dir of [...new Set([DATA_DIR, ...mountedInside, "/"])]) {
  try {
    const s = fs.statfsSync(dir);
    const total = s.blocks * s.bsize;
    const free = s.bavail * s.bsize;
    if (!total) continue;
    const used = 100 - (free / total) * 100;
    // 80%, 90% and 97% full: each step is emailed once (the id names the step, not the exact %)
    const step = used >= 97 ? 97 : used >= 90 ? 90 : used >= 80 ? 80 : 0;
    if (step) {
      const what = dir === "/" ? "The system disk" : dir === DATA_DIR ? "The storage for photos and maps" : `The storage at ${dir}`;
      problem(`space:${dir}:${step}`, step === 97 ? "critical" : "warning",
        `${what} is ${Math.floor(used)}% full (${(free / 1e9).toFixed(1)} GB free of ${(total / 1e9).toFixed(0)} GB).` +
        (step === 80 ? " It's past 80%: time to plan more space." : ""));
    }
  } catch { /* not there */ }
}

// ---- services that have failed ----
const failed = run("systemctl", ["--failed", "--plain", "--no-legend"]).split("\n").map((l) => l.trim().split(/\s+/)[0]).filter(Boolean);
if (failed.length) problem(`failed-services:${failed.sort().join(",")}`, "warning", `These services have stopped with an error: ${failed.join(", ")}. See: journalctl -u ${failed[0]}`);
if (run("systemctl", ["is-active", "clamav-daemon"]).trim() !== "active" && fs.existsSync("/lib/systemd/system/clamav-daemon.service")) {
  problem(`clamd-down:${bootId}`, "warning", "The virus scanner (clamav-daemon) isn't running, so uploads are refused until it is.");
}

// ---- a power cut ----
// The previous run ends with the shutdown messages when it was turned off
// properly; after a power cut it just stops.
const lastRun = run("journalctl", ["-b", "-1", "-n", "80", "-o", "cat", "--no-pager"]);
if (lastRun.trim() && !/(Reached target .*(Power-Off|Reboot|Shutdown|System Halt|Final Step)|System is (powering down|rebooting|halting)|Shutting down|Journal stopped)/i.test(lastRun)) {
  problem(`power-cut:${bootId}`, "info", `The server started again at ${bootedAt} after shutting down without warning (a power cut or a crash).`);
}

// ---- backups to the USB stick (backup.js, run when a webmaster presses the button) ----
// A failed backup is emailed once; so is a reminder when the last good one
// is more than a month old (once a month), or when there's never been one.
const BACKUP_STATUS = process.env.BACKUP_STATUS_FILE || "/var/lib/fcs-backup/status.json";
const backup = (() => { try { return JSON.parse(fs.readFileSync(BACKUP_STATUS, "utf8")); } catch { return null; } })();
if (backup && backup.lastFailure && backup.lastFailure.at && (!backup.lastSuccess || backup.lastSuccess.at < backup.lastFailure.at)) {
  problem(`backup-failed:${backup.lastFailure.at}`, "warning", `The last backup to the USB stick didn't work: ${backup.lastFailure.message || "no reason given"}`);
}
const lastGood = backup && backup.lastSuccess && Date.parse(backup.lastSuccess.at);
if (lastGood) {
  const days = Math.floor((Date.now() - lastGood) / 86400000);
  if (days > 31) problem(`backup-old:${new Date().toISOString().slice(0, 7)}`, "info", `It's been ${days} days since the photos and maps were last backed up to a USB stick. Plug the stick into the server and press Back Up to USB in Website Management.`);
} else if (fs.existsSync("/etc/fcs-backup.pass") || fs.existsSync("/opt/fcs-file-server/backup.js")) {
  problem("backup-never", "info", "The photos and maps have never been backed up to a USB stick. Website Management > Home Server > Back Up to USB shows how.");
}

const status = { checkedAt: new Date().toISOString(), bootId, bootedAt, problems };
fs.mkdirSync(path.dirname(OUT), { recursive: true, mode: 0o755 });
fs.writeFileSync(OUT + ".tmp", JSON.stringify(status, null, 2), { mode: 0o644 });
fs.renameSync(OUT + ".tmp", OUT);
console.log(problems.length ? `${problems.length} problem(s): ${problems.map((p) => p.id).join(", ")}` : "all good");
