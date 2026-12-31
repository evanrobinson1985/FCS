// The lockout screen (views/security-lockout.html), moved out of the page
// for the security policy.
// ---- Swap-in points --------------------------------------------------------
// Your own animated character (a GIF or any image URL). Leave empty to keep
// the built-in caver drawing.
const CHARACTER_GIF_URL = "";
// The voice line that repeats while the window is open (mp3/ogg/wav URL):
// "Uh uh uh, you didn't say the magic word", recorded for the FCS and made to
// sound like a 1990s computer (11 kHz, 8-bit, telephone-band). Leave empty
// to use the built-in synthesized alarm chirp instead.
const ALARM_SOUND_URL = "/assets/sounds/magic-word.wav";
// Pause between repeats of the voice line, in milliseconds
const ALARM_SOUND_GAP_MS = 1200;
// ---------------------------------------------------------------------------

const MAGIC_LINE = "YOU DIDN'T SAY THE MAGIC WORD!";
// Which lockout to show: "password" (a wrong password: wagging pointer
// finger) or "attack" (hacking or misuse: middle finger, IP logged notice).
// On the website the server decides; this preview has a switch.
// Filled in by the server (see GET /security-lockout)
// the server puts the mode and the visitor's address on <body>
let mode = document.body.dataset.mode === "attack" ? "attack" : "password";
const VISITOR_IP = document.body.dataset.ip || "unknown";
const RETURN_TO = "/portal";
// Opened just for fun from the portal's "Magic Word" link, it sits in a layer
// over the portal; Close then removes the layer instead of leaving the page
const EMBEDDED = (() => { try { return window.parent !== window && window.parent.location.origin === location.origin; } catch (_) { return false; } })();
// Play mode (from the "Magic Word" link): a switch between the two versions,
// Replay, and Exit back to the portal; Close just closes the window
const PLAY = EMBEDDED && new URLSearchParams(location.search).get("play") === "1";
let runId = 0;
const out = document.getElementById("out");
const typed = document.getElementById("typed");
const keys = document.getElementById("keys");
const crt = document.getElementById("crt");
const promptLine = document.getElementById("promptLine");
const backdrop = document.getElementById("backdrop");
let busy = false, floodTimer = null, muted = false;

function print(text, cls) {
  const div = document.createElement("div");
  div.className = "line" + (cls ? " " + cls : "");
  div.textContent = text;
  out.appendChild(div);
  crt.scrollTop = crt.scrollHeight;
  return div;
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// keep the hidden input focused so typing always lands in the terminal
crt.addEventListener("pointerdown", () => setTimeout(() => keys.focus(), 0));
keys.focus();
keys.addEventListener("input", () => { if (!busy) typed.textContent = keys.value; });
keys.addEventListener("keydown", async (e) => {
  if (e.key !== "Enter" || busy) return;
  e.preventDefault();
  const command = keys.value.trim();
  keys.value = ""; typed.textContent = "";
  print("> " + command);
  if (!command) return;
  busy = true;
  promptLine.hidden = true;
  const verb = command.split(/\s+/)[0].toLowerCase();
  await wait(350);
  print(verb + ": PERMISSION DENIED....", "deny");
  await wait(1000);
  print("and....", "deny");
  await wait(700);
  openLockout();
});

// ---- sound -----------------------------------------------------------------
let audioEl = null, ctx = null, chirpTimer = null, repeatTimer = null;
function chirp() {
  // three quick descending beeps, like an old workstation alarm
  if (!ctx || muted) return;
  const t0 = ctx.currentTime;
  [880, 740, 880].forEach((f, i) => {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = "square"; o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, t0 + i * 0.22);
    g.gain.exponentialRampToValueAtTime(0.08, t0 + i * 0.22 + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + i * 0.22 + 0.18);
    o.connect(g).connect(ctx.destination);
    o.start(t0 + i * 0.22); o.stop(t0 + i * 0.22 + 0.2);
  });
}
function startSound() {
  try {
    if (ALARM_SOUND_URL) {
      audioEl = new Audio(ALARM_SOUND_URL);
      audioEl.muted = muted;
      // says the line, pauses, says it again - for as long as the window is open
      audioEl.addEventListener("ended", () => {
        repeatTimer = setTimeout(() => { repeatTimer = null; if (audioEl) { audioEl.currentTime = 0; audioEl.play().catch(() => {}); } }, ALARM_SOUND_GAP_MS);
      });
      audioEl.play().catch(() => {});
    } else {
      ctx = ctx || new (window.AudioContext || window.webkitAudioContext)();
      if (ctx.state === "suspended") ctx.resume();
      chirp();
      chirpTimer = setInterval(chirp, 1400);
    }
  } catch (_) { /* no sound available - the window still works */ }
}
function stopSound() {
  if (audioEl) { audioEl.pause(); audioEl = null; }
  clearTimeout(repeatTimer); repeatTimer = null;
  clearInterval(chirpTimer); chirpTimer = null;
}
function setMuted(m) {
  muted = m;
  if (audioEl) audioEl.muted = m;
  document.getElementById("muteBtn").textContent = m ? "Unmute" : "Mute";
  document.getElementById("tbMute").setAttribute("aria-label", m ? "Unmute sound" : "Mute sound");
}

// ---- the lockout window ----------------------------------------------------
function openLockout() {
  const attack = mode === "attack";
  document.getElementById("caver").classList.toggle("mode-attack", attack);
  document.getElementById("caver").setAttribute("aria-label", attack ? "A scowling caver giving the middle finger" : "A caver wagging a finger");
  document.getElementById("winTitle").textContent = attack ? "security.violation" : "security.magic";
  const ipLine = document.getElementById("ipLine");
  ipLine.hidden = !attack;
  ipLine.textContent = "UNAUTHORIZED ACCESS ATTEMPT. YOUR IP ADDRESS " + VISITOR_IP + " HAS BEEN LOGGED.";
  if (CHARACTER_GIF_URL) {
    const stage = document.getElementById("stage");
    stage.innerHTML = "";
    const img = document.createElement("img");
    img.src = CHARACTER_GIF_URL; img.alt = "Character wagging a finger";
    stage.appendChild(img);
  }
  const ticker = document.getElementById("ticker");
  ticker.innerHTML = "";
  for (let i = 0; i < 12; i++) { const d = document.createElement("div"); d.textContent = MAGIC_LINE; ticker.appendChild(d); }
  backdrop.hidden = false;
  document.getElementById("closeBtn").focus();
  startSound();
  // A wrong password: back to the login page by itself after a while
  if (!PLAY && !EMBEDDED && mode === "password") startCountdown(AUTO_RETURN_SECONDS);
  // the terminal behind fills up with the same line, over and over
  floodTimer = setInterval(() => {
    print(MAGIC_LINE);
    if (out.children.length > 400) out.removeChild(out.firstChild);
  }, 140);
}
// ---- going back to the login page by itself (wrong-password version) --------
const AUTO_RETURN_SECONDS = 20;
let countdownTimer = null;
function startCountdown(seconds) {
  const el = document.getElementById("countdown");
  document.getElementById("closeBtn").textContent = "Back to Login";
  let left = seconds;
  const show = () => { el.textContent = "Back to the login page in " + left + "s"; };
  el.hidden = false;
  show();
  clearInterval(countdownTimer);
  countdownTimer = setInterval(() => {
    left -= 1;
    if (left <= 0) { clearInterval(countdownTimer); countdownTimer = null; closeLockout(); return; }
    show();
  }, 1000);
}

function closeLockout() {
  clearInterval(countdownTimer); countdownTimer = null;
  document.getElementById("countdown").hidden = true;
  backdrop.hidden = true;
  stopSound();
  clearInterval(floodTimer); floodTimer = null;
  print("");
  if (PLAY) { print("(Press Replay to run it again, or Exit to go back.)", "dim"); return; }
  if (EMBEDDED) { exitToPortal(); return; }
  print("Returning to the login page...", "dim");
  setTimeout(() => { window.location.href = RETURN_TO; }, 400);
}
function exitToPortal() {
  if (EMBEDDED) { window.parent.postMessage("fcs-lockout-close", location.origin); return; }
  window.location.href = RETURN_TO;
}
document.getElementById("closeBtn").addEventListener("click", closeLockout);
document.getElementById("tbClose").addEventListener("click", closeLockout);
document.getElementById("muteBtn").addEventListener("click", () => setMuted(!muted));
document.getElementById("tbMute").addEventListener("click", () => setMuted(!muted));
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (!backdrop.hidden) closeLockout();
  else if (PLAY) exitToPortal();
});

// Plays by itself: types a command, which is denied, then the window opens.
// (Replay or a switch of version starts a new run; an older one stops.)
async function autoplay() {
  const myRun = ++runId;
  const stale = () => myRun !== runId;
  busy = true;
  const command = mode === "attack" ? "access main security grid" : "access main program";
  await wait(600);
  for (const ch of command) { if (stale()) return; typed.textContent += ch; await wait(55 + Math.random() * 60); }
  await wait(350);
  if (stale()) return;
  typed.textContent = "";
  print("> " + command);
  promptLine.hidden = true;
  await wait(350);
  if (stale()) return;
  print("access: PERMISSION DENIED....", "deny");
  await wait(1000);
  if (stale()) return;
  print("and....", "deny");
  await wait(700);
  if (stale()) return;
  openLockout();
}
function restart() {
  backdrop.hidden = true;
  stopSound();
  clearInterval(floodTimer); floodTimer = null;
  out.innerHTML = "";
  typed.textContent = "";
  promptLine.hidden = false;
  autoplay();
}
function setMode(m) {
  mode = m;
  document.getElementById("modePassword").setAttribute("aria-pressed", String(m === "password"));
  document.getElementById("modeAttack").setAttribute("aria-pressed", String(m === "attack"));
  restart();
}
if (PLAY) {
  document.getElementById("modes").hidden = false;
  document.getElementById("modePassword").addEventListener("click", () => setMode("password"));
  document.getElementById("modeAttack").addEventListener("click", () => setMode("attack"));
  document.getElementById("replay").addEventListener("click", restart);
  document.getElementById("exitPlay").addEventListener("click", exitToPortal);
}
autoplay();

// Browsers only allow sound after a click or key press on the page
function wakeSound() {
  if (ctx && ctx.state === "suspended") ctx.resume();
  // (not during the pause between repeats - that would cut the pause short)
  if (audioEl && audioEl.paused && !audioEl.ended && !repeatTimer) audioEl.play().catch(() => {});
}
document.addEventListener("pointerdown", wakeSound);
document.addEventListener("keydown", wakeSound);
