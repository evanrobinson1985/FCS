/*
 * The animated paperclip that presents the tip pop-ups (js/tips.js).
 *
 * Built into httpdocs/js/clippy.bundle.js together with the parts of three.js
 * it needs (see package.json here: npm install && npm run build). tips.js
 * loads the bundle only when the first tip is about to show.
 *
 * The 3D model is "Clippy" by Fog (https://sketchfab.com/fog_), from
 * https://sketchfab.com/3d-models/clippy-fe8e85c14ecd4f6fa5e02ea6ac296eef,
 * licensed under Creative Commons Attribution 4.0
 * (https://creativecommons.org/licenses/by/4.0/). Changes: it is posed and
 * animated here by moving its eye, eyelid and eyebrow bones and the whole
 * model. The tip card credits it, as the licence asks.
 *
 * The model has no animations of its own, so every move is made here, the
 * way the original Office assistant moved: it pops up, blinks, looks around
 * and at the tip, raises its eyebrows, leans and bobs, and waves goodbye.
 *
 * window.FCSClippy = { mount(container) -> Promise<boolean>, play(name, arg),
 *   lookToward(dx, dy), leave() -> Promise, unmount() }. tips.js moves the
 * canvas around the page; play('travel', dir) makes the trip look like a hop
 * (dir -1 left, 1 right) and lookToward() turns the eyes and a lean toward
 * the feature a tip is about (dx, dy: -1..1, screen directions; 0, 0 = ahead). mount() resolves false if WebGL or the model isn't available;
 * tips.js then shows a still picture instead.
 */
import {
  WebGLRenderer, Scene, PerspectiveCamera, HemisphereLight, DirectionalLight,
  Box3, Vector3, SRGBColorSpace, Group,
} from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

const MODEL_URL = '/assets/clippy/clippy.glb';
const BONES = {
  lidR: 'eyelid_upperR_18', lidL: 'eyelid_upperL_31',
  eyeR: 'eyeR_20', eyeL: 'eyeL_33',
  browR: 'eyebrowR_21', browL: 'eyebrowL_34',
};
const LID_CLOSED = 1.9;   // eyelid turn (radians) that shuts the eye
const BROW_UP = -0.5;     // eyebrow turn that raises it
// How far the eyes turn and the body leans for lookToward(1, 1)
const LOOK_EYE_YAW = 0.55, LOOK_EYE_PITCH = 0.3, LOOK_LEAN = -0.14, LOOK_NOD = 0.08;

let modelPromise = null;
function loadModel() {
  if (!modelPromise) modelPromise = new GLTFLoader().loadAsync(MODEL_URL);
  return modelPromise;
}

const easeOut = (t) => 1 - Math.pow(1 - t, 3);
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
// 0 -> 1 -> 0 over the move (a there-and-back move)
const bump = (t) => Math.sin(Math.PI * Math.min(1, Math.max(0, t)));
const clamp01 = (t) => Math.min(1, Math.max(0, t));
const rand = (a, b) => a + Math.random() * (b - a);

let state = null;

// Each move is a function of its progress (0..1) that adds to the pose
const MOVES = {
  // Pops up out of the paper with a little bounce, eyebrows up
  enter: { ms: 1100, fn: (t, p) => {
    const s = t < 0.55 ? easeOut(t / 0.55) * 1.12 : 1.12 - 0.12 * easeInOut((t - 0.55) / 0.45);
    p.scale *= s; p.hop += 0.18 * bump(t / 0.7); p.brow += bump(t); p.spin += (1 - easeOut(t)) * -0.9;
  } },
  // "It looks like you're..." - eyebrows up, a hop, a look at the tip
  attention: { ms: 1300, fn: (t, p) => {
    p.brow += bump(t); p.hop += 0.08 * bump(t * 2); p.eyeYaw += 0.45 * bump(t); p.eyePitch += -0.15 * bump(t);
    p.tilt += 0.06 * bump(t);
  } },
  blink: { ms: 260, fn: (t, p) => { p.lid = Math.max(p.lid, bump(t)); } },
  doubleBlink: { ms: 620, fn: (t, p) => { p.lid = Math.max(p.lid, bump((t * 2) % 1)); } },
  lookAround: { ms: 2200, fn: (t, p) => {
    const k = t < 0.33 ? easeInOut(t / 0.33) : t < 0.66 ? 1 - 2 * easeInOut((t - 0.33) / 0.33) : -1 + easeInOut((t - 0.66) / 0.34);
    p.eyeYaw += 0.5 * k; p.tilt += -0.04 * k;
  } },
  lookUp: { ms: 1600, fn: (t, p) => { p.eyePitch += -0.35 * bump(t); p.brow += 0.6 * bump(t); p.nod += -0.06 * bump(t); } },
  browWiggle: { ms: 900, fn: (t, p) => { p.brow += 0.8 * Math.max(0, Math.sin(t * Math.PI * 4)) * bump(t); } },
  lean: { ms: 2400, fn: (t, p) => { p.tilt += 0.16 * bump(t); p.nod += 0.08 * bump(t); p.eyePitch += 0.2 * bump(t); } },
  bounce: { ms: 700, fn: (t, p) => { p.hop += 0.12 * bump(t); p.squash += 0.08 * bump(t * 2); } },
  // Off to another part of the page: crouch, a hop or two leaning the way
  // it's going, and a little settle on landing
  travel: { ms: 900, fn: (t, p, dir) => {
    const d = dir || 0;
    const crouch = t < 0.12 ? bump(t / 0.24) : 0;
    const air = t >= 0.12 && t < 0.88 ? (t - 0.12) / 0.76 : -1;
    p.squash += 0.1 * crouch;
    if (air >= 0) { p.hop += 0.14 * Math.abs(Math.sin(air * Math.PI * 2)); p.squash -= 0.05 * bump(air); }
    p.tilt += -0.22 * d * bump(t); p.spin += 0.35 * d * bump(t);
    if (t >= 0.88) p.squash += 0.08 * bump((t - 0.88) / 0.12);
    p.brow += 0.5 * bump(t);
  } },
  // "Look here!": eyebrows up and a bob toward the feature
  point: { ms: 1100, fn: (t, p) => {
    p.brow += bump(t); p.hop += 0.06 * bump(t * 2); p.squash += 0.04 * bump(t * 3);
  } },
  // Clicked: a quick shake, like being poked
  wiggle: { ms: 800, fn: (t, p) => { p.tilt += 0.18 * Math.sin(t * Math.PI * 6) * (1 - t); p.brow += bump(t); p.lid = Math.max(p.lid, bump(t * 3) * (t < 0.34 ? 1 : 0)); } },
  // Goodbye: a lean and a shrink back into the paper
  exit: { ms: 650, fn: (t, p) => { p.scale *= 1 - easeInOut(t); p.spin += easeInOut(t) * 0.9; p.lid = Math.max(p.lid, clamp01(t * 2) * 0.6); } },
};
const IDLE = ['blink', 'blink', 'blink', 'doubleBlink', 'lookAround', 'lookUp', 'browWiggle', 'lean', 'bounce'];

function startMove(name, arg) {
  if (!state || !MOVES[name]) return;
  state.moves.push({ name, arg, start: performance.now() });
}

function frame(now) {
  if (!state) return;
  state.raf = requestAnimationFrame(frame);
  if (document.hidden) return;
  const p = { lid: 0, brow: 0, eyeYaw: 0, eyePitch: 0, tilt: 0, nod: 0, hop: 0, spin: 0, squash: 0, scale: 1 };
  // Always: gentle breathing, so it never stands perfectly still
  const s = now / 1000;
  p.nod += 0.025 * Math.sin(s * 1.7);
  p.tilt += 0.02 * Math.sin(s * 1.1);
  state.moves = state.moves.filter((m) => {
    const t = (now - m.start) / MOVES[m.name].ms;
    if (t >= 1) { if (m.name === 'exit') p.scale = 0; return false; }
    MOVES[m.name].fn(t, p, m.arg);
    return true;
  });
  if (state.gone) p.scale = 0;
  // Turned toward the feature being talked about (eased, so it glides)
  const L = state.look, G = state.lookGoal;
  L.x += (G.x - L.x) * 0.08; L.y += (G.y - L.y) * 0.08;
  p.eyeYaw += LOOK_EYE_YAW * L.x; p.eyePitch += LOOK_EYE_PITCH * L.y;
  p.tilt += LOOK_LEAN * L.x; p.nod += LOOK_NOD * L.y;
  // Idle moves every few seconds while nothing else is playing
  if (!state.moves.length && !state.gone && now > state.nextIdle) {
    startMove(IDLE[Math.floor(Math.random() * IDLE.length)]);
    state.nextIdle = now + rand(2500, 6000);
  }
  apply(p);
  state.renderer.render(state.scene, state.camera);
}

function apply(p) {
  const { bones, holder, base } = state;
  const set = (bone, dx, dy, dz) => {
    if (!bone) return;
    const r = bone.userData.rest;
    bone.rotation.set(r.x + dx, r.y + dy, r.z + dz);
  };
  const lid = clamp01(p.lid) * LID_CLOSED;
  set(bones.lidR, 0, 0, lid); set(bones.lidL, 0, 0, lid);
  const brow = Math.min(1.2, p.brow) * BROW_UP;
  set(bones.browR, brow, 0, 0); set(bones.browL, brow, 0, 0);
  set(bones.eyeR, p.eyePitch, p.eyeYaw, 0); set(bones.eyeL, p.eyePitch, p.eyeYaw, 0);
  holder.rotation.set(p.nod, p.spin, p.tilt);
  holder.position.set(0, base.lift * p.hop * 4, 0);
  const sc = Math.max(0.0001, p.scale);
  holder.scale.set(sc * (1 + p.squash), sc * (1 - p.squash), sc * (1 + p.squash));
}

async function mount(container) {
  unmount();
  let gltf;
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return false;
    gltf = await loadModel();
  } catch (err) {
    console.warn('Clippy could not load:', err);
    return false;
  }
  if (!container.isConnected) return false;

  const size = container.clientWidth || 130;
  const renderer = new WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.setSize(size, size);
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = SRGBColorSpace;
  container.appendChild(renderer.domElement);

  const scene = new Scene();
  scene.add(new HemisphereLight(0xffffff, 0x8899aa, 2.2));
  const sun = new DirectionalLight(0xffffff, 2.2);
  sun.position.set(2, 4, 5);
  scene.add(sun);

  // The model is shared between mounts, so it's cloned each time
  const model = gltf.scene;
  model.position.set(0, 0, 0);
  model.updateMatrixWorld(true);
  const box = new Box3().setFromObject(model);
  const c = box.getCenter(new Vector3());
  const sz = box.getSize(new Vector3());
  // A holder pivoting at the bottom of the paper, so tilts and hops look natural
  const holder = new Group();
  model.position.set(-c.x, -box.min.y, -c.z);
  holder.add(model);
  scene.add(holder);

  const bones = {};
  for (const [k, name] of Object.entries(BONES)) {
    const b = model.getObjectByName(name);
    if (b) { if (!b.userData.rest) b.userData.rest = b.rotation.clone(); bones[k] = b; }
  }

  const camera = new PerspectiveCamera(30, 1, 0.01, 100);
  const r = Math.max(sz.x, sz.y, sz.z) * 2.0;
  const yaw = -30 * Math.PI / 180, pit = 10 * Math.PI / 180;
  const look = new Vector3(0, sz.y * 0.5, 0);
  camera.position.set(r * Math.sin(yaw) * Math.cos(pit), look.y + r * Math.sin(pit), r * Math.cos(yaw) * Math.cos(pit));
  camera.lookAt(look);

  renderer.domElement.style.cursor = 'pointer';
  renderer.domElement.addEventListener('click', () => startMove('wiggle'));

  state = { renderer, scene, camera, holder, bones, moves: [], look: { x: 0, y: 0 }, lookGoal: { x: 0, y: 0 }, nextIdle: performance.now() + 2500, base: { lift: sz.y * 0.25 }, model, gone: false };
  startMove('enter');
  setTimeout(() => startMove('blink'), 1200);
  state.raf = requestAnimationFrame(frame);
  return true;
}

function play(name, arg) { if (state) { state.gone = false; startMove(name, arg); } }

function lookToward(dx, dy) {
  if (!state) return;
  const c = (v) => Math.max(-1, Math.min(1, Number(v) || 0));
  state.lookGoal = { x: c(dx), y: c(dy) };
}

// Leaves with the exit move, then stops drawing
function leave() {
  return new Promise((resolve) => {
    if (!state) return resolve();
    startMove('exit');
    setTimeout(() => { if (state) state.gone = true; resolve(); }, MOVES.exit.ms);
  });
}

function unmount() {
  if (!state) return;
  cancelAnimationFrame(state.raf);
  state.holder.remove(state.model);
  state.renderer.dispose();
  state.renderer.domElement.remove();
  state = null;
}

window.FCSClippy = { mount, play, lookToward, leave, unmount };
