// Virus scanning with ClamAV, shared by the file server and the website.
//
// Every uploaded file is scanned before it's put where members can reach
// it. With the ClamAV daemon running (the clamav-daemon package), scanning
// uses "clamdscan", which keeps the virus signatures loaded and is quick;
// "clamscan" works without the daemon but loads the signatures each time
// (slow, and a lot of memory). "off" turns scanning off, which is only meant
// for tests and development.
//
// A scan that can't run (ClamAV not installed, the daemon stopped, a
// timeout) counts as a failure, never as clean: uploads are refused until
// it's fixed, rather than quietly let through unscanned.
"use strict";
const { execFile } = require("child_process");
const path = require("path");

function createScanner({ command = "clamdscan", timeoutMs = 30 * 60 * 1000, stream = false } = {}) {
  const cmd = String(command || "clamdscan").trim();
  if (cmd === "off") {
    return { enabled: false, name: "off", scan: async () => ({ clean: true, skipped: true }) };
  }
  const name = path.basename(cmd);
  // --fdpass hands the open file to the daemon, so the daemon doesn't need
  // permission to read the storage folder itself. --stream sends the file's
  // contents over the daemon's socket instead: the home file server uses it,
  // because Ubuntu's AppArmor rules for the daemon refuse a file handed over
  // from /srv ("Not a regular file"). The daemon's StreamMaxLength must allow
  // the largest upload (the setup sets 4000M).
  const how = stream ? "--stream" : "--fdpass";
  const args = name.startsWith("clamdscan") ? ["--no-summary", "--stdout", how] : ["--no-summary", "--stdout"];
  return {
    enabled: true,
    name,
    scan(file) {
      return new Promise((resolve) => {
        execFile(cmd, [...args, file], { timeout: timeoutMs, maxBuffer: 1024 * 1024 }, (err, stdout) => {
          const out = String(stdout || "");
          if (!err) return resolve({ clean: true });
          // ClamAV's own exit codes: 1 = a virus was found, 2 = an error
          if (err.code === 1 && /FOUND/.test(out)) {
            const m = /:\s*(.+?)\s+FOUND/.exec(out);
            return resolve({ clean: false, virus: m ? m[1] : "malware" });
          }
          let why;
          if (err.code === "ENOENT") why = `${name} isn't installed`;
          else if (err.killed) why = "the scan took too long";
          else why = (out.split("\n").find((l) => /ERROR|WARNING/.test(l)) || err.message || "unknown error").trim();
          return resolve({ clean: false, error: `The virus scan couldn't run: ${why}.` });
        });
      });
    },
  };
}

module.exports = { createScanner };
