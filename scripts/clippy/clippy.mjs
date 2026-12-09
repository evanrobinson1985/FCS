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
 * Sallie, the salamander in a climbing helmet, is the other helper a member
 * can choose. Her model (assets/sallie/sallie.glb, built by
 * build-sallie-model.mjs here) is a photo scan with no bones, so she is
 * moved by bending the mesh in its vertex shader: her head and shoulders
 * turn and rise, her tail swishes, and her body sways side to side as she
 * walks, the way salamanders do. The helmet rides on her head. Both models
 * are CC BY 4.0, credited in the tip card (see assets/sallie/CREDITS.txt).
 *
 * window.FCSClippy = { mount(container, who) -> Promise<boolean>, play(name, arg),
 *   lookToward(dx, dy), stand(on), leave() -> Promise, unmount() }. tips.js moves the
 * canvas around the page; play('travel', dir) makes the trip look like a hop
 * (dir -1 left, 1 right) and lookToward() turns the eyes and a lean toward
 * the feature a tip is about (dx, dy: -1..1, screen directions; 0, 0 = ahead). mount() resolves false if WebGL or the model isn't available;
 * tips.js then shows a still picture instead. who: 'clippy' (the default)
 * or 'sallie'.
 */
import {
  WebGLRenderer, Scene, PerspectiveCamera, HemisphereLight, DirectionalLight,
  Box3, Vector3, SRGBColorSpace, Group,
} from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

const MODEL_URL = '/assets/clippy/clippy.glb';
const SALLIE_URL = '/assets/sallie/sallie.glb?v=1';
const BONES = {
  lidR: 'eyelid_upperR_18', lidL: 'eyelid_upperL_31',
  eyeR: 'eyeR_20', eyeL: 'eyeL_33',
  browR: 'eyebrowR_21', browL: 'eyebrowL_34',
};
const LID_CLOSED = 1.9;   // eyelid turn (radians) that shuts the eye
const BROW_UP = -0.5;     // eyebrow turn that raises it
// How far the eyes turn and the body leans for lookToward(1, 1)
const LOOK_EYE_YAW = 0.55, LOOK_EYE_PITCH = 0.3, LOOK_LEAN = -0.14, LOOK_NOD = 0.08;

const modelPromises = {};
function loadModel(url) {
  if (!modelPromises[url]) modelPromises[url] = new GLTFLoader().loadAsync(url);
  return modelPromises[url];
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
    p.tilt += 0.06 * bump(t); p.tail += 0.35 * Math.sin(t * Math.PI * 4) * bump(t);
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
    p.walk += bump(t);
  } },
  // "Look here!": eyebrows up and a bob toward the feature
  point: { ms: 1100, fn: (t, p) => {
    p.brow += bump(t); p.hop += 0.06 * bump(t * 2); p.squash += 0.04 * bump(t * 3);
  } },
  // Clicked: a quick shake, like being poked
  wiggle: { ms: 800, fn: (t, p) => { p.tilt += 0.18 * Math.sin(t * Math.PI * 6) * (1 - t); p.brow += bump(t); p.lid = Math.max(p.lid, bump(t * 3) * (t < 0.34 ? 1 : 0)); p.tail += 0.5 * Math.sin(t * Math.PI * 6) * (1 - t); } },
  // Sallie: a swish of the tail
  tailWag: { ms: 1400, fn: (t, p) => { p.tail += 0.45 * Math.sin(t * Math.PI * 4) * bump(t); } },
  // Sallie: a few steps on the spot, swaying as salamanders do
  shuffle: { ms: 1600, fn: (t, p) => { p.walk += 0.7 * bump(t); } },
  // Goodbye: a lean and a shrink back into the paper
  exit: { ms: 650, fn: (t, p) => { p.scale *= 1 - easeInOut(t); p.spin += easeInOut(t) * 0.9; p.lid = Math.max(p.lid, clamp01(t * 2) * 0.6); } },
};
const IDLE = {
  clippy: ['blink', 'blink', 'blink', 'doubleBlink', 'lookAround', 'lookUp', 'browWiggle', 'lean', 'bounce'],
  sallie: ['tailWag', 'tailWag', 'lookAround', 'lookUp', 'shuffle', 'lean', 'blink', 'bounce'],
};

function startMove(name, arg) {
  if (!state || !MOVES[name]) return;
  state.moves.push({ name, arg, start: performance.now() });
}

function frame(now) {
  if (!state) return;
  state.raf = requestAnimationFrame(frame);
  if (document.hidden) return;
  const p = { lid: 0, brow: 0, eyeYaw: 0, eyePitch: 0, tilt: 0, nod: 0, hop: 0, spin: 0, squash: 0, scale: 1, tail: 0, walk: 0 };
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
    const idle = IDLE[state.who] || IDLE.clippy;
    startMove(idle[Math.floor(Math.random() * idle.length)]);
    state.nextIdle = now + rand(2500, 6000);
  }
  if (state.who === 'sallie') applySallie(p, s); else apply(p);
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


// ---- Sallie ----
// Points on her model, in the model's own frame (she faces +z, the helmet
// sits on her head): the neck her head and shoulders turn about, and the
// hips her tail swings from.
const SAL = {
  neck: [-0.42, 0.24, 0.42],
  hip: [-0.34, 0.18, -0.3],
  // where she pivots to stand up: just in front of her back legs, at her belly
  standAt: [-0.38, 0.1, -0.12],
  helmet: [-0.406,0.5,0.598],
};
// How far each move turns her: head and shoulders (radians), tail swing, and
// her side-to-side sway as she walks (in model units)
const SAL_LOOK_YAW = 0.5, SAL_LOOK_PITCH = 0.25, SAL_RAISE = 0.28, SAL_TAIL = 0.55, SAL_WAVE = 0.05;
// Standing: how far her front swings up (radians), and how far her head tips back down to face you
const SAL_STAND = 1.25, SAL_STAND_HEAD = 0.75;
const SALLIE_GLSL = `
uniform mat4 uNode; uniform mat4 uNodeInv;
uniform float uYaw; uniform float uPitch; uniform float uTail; uniform float uWave; uniform float uPhase; uniform float uRigid;
uniform float uStand;
uniform vec3 uNeck; uniform vec3 uHip; uniform vec3 uAnchor; uniform vec3 uStandAt;
mat2 salRot(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }
// how much of a head turn a point takes: all of it in front of the neck
float salFront(vec3 q) { return uRigid > 0.5 ? 1.0 : smoothstep(uNeck.z - 0.14, uNeck.z + 0.1, q.z); }
// how much of a tail swing: none at the hips, all of it at the tip (the
// tail runs back from her hips and curls round to her right side)
float salUp(vec3 q) { return uRigid > 0.5 ? 1.0 : smoothstep(uStandAt.z - 0.02, uStandAt.z + 0.22, q.z); }
float salTail(vec3 q) {
  if (uRigid > 0.5) return 0.0;
  float back = smoothstep(uHip.z - 0.12, uHip.z - 0.45, q.z);
  float side = smoothstep(-0.25, 0.1, q.x) * smoothstep(0.3, 0.05, q.z);
  return clamp(max(back, side), 0.0, 1.0) * clamp(length(q.xz - uHip.xz) / 1.1, 0.0, 1.0);
}
vec3 salBend(vec3 q, vec3 w) {
  float wf = salFront(w);
  // walking: a sideways wave down her body, bigger toward the tail
  q.x += uWave * sin(w.z * 6.0 - uPhase) * (0.35 + 0.65 * smoothstep(uNeck.z, uHip.z - 0.6, w.z)) * (1.0 - 0.7 * wf);
  vec2 h = salRot(uTail * salTail(w)) * (q.xz - uHip.xz); q.xz = uHip.xz + h;
  vec2 yz = salRot(-uPitch * wf) * vec2(q.y - uNeck.y, q.z - uNeck.z); q.y = uNeck.y + yz.x; q.z = uNeck.z + yz.y;
  vec2 xz = salRot(uYaw * wf) * (q.xz - uNeck.xz); q.xz = uNeck.xz + xz;
  // standing up: everything in front of her back legs swings up about them,
  // her back legs and tail stay on the ground to stand on
  vec2 up = salRot(uStand * salUp(w)) * vec2(q.y - uStandAt.y, q.z - uStandAt.z); q.y = uStandAt.y + up.x; q.z = uStandAt.z + up.y;
  return q;
}
vec3 salTurn(vec3 n, float wf, float wu) {
  vec2 yz = salRot(-uPitch * wf) * n.yz; n.yz = yz;
  vec2 xz = salRot(uYaw * wf) * n.xz; n.xz = xz;
  vec2 up = salRot(uStand * wu) * n.yz; n.yz = up;
  return n;
}
`;

function sallieMaterial(mesh, toModel, uniforms, rigid) {
  // Each mesh gets its own copy of the material, sharing the moving values
  const mat = mesh.material.clone();
  const own = { uNode: { value: toModel.clone() }, uNodeInv: { value: toModel.clone().invert() }, uRigid: { value: rigid ? 1 : 0 } };
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms, own);
    sh.vertexShader = SALLIE_GLSL + sh.vertexShader
      .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
        {
          vec3 qn = (uNode * vec4(position, 1.0)).xyz;
          vec3 wn = uRigid > 0.5 ? uAnchor : qn;
          objectNormal = normalize(mat3(uNodeInv) * salTurn(normalize(mat3(uNode) * objectNormal), salFront(wn), salUp(wn)));
        }`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        {
          vec3 q = (uNode * vec4(position, 1.0)).xyz;
          vec3 w = uRigid > 0.5 ? uAnchor : q;
          transformed = (uNodeInv * vec4(salBend(q, w), 1.0)).xyz;
        }`);
  };
  mat.customProgramCacheKey = () => 'sallie-bend';
  mesh.material = mat;
}

function setupSallie(model) {
  const v3 = (a) => new Vector3(a[0], a[1], a[2]);
  const uniforms = {
    uYaw: { value: 0 }, uPitch: { value: 0 }, uTail: { value: 0 }, uWave: { value: 0 }, uPhase: { value: 0 }, uStand: { value: 0 },
    uStandAt: { value: v3(SAL.standAt) },
    uNeck: { value: v3(SAL.neck) }, uHip: { value: v3(SAL.hip) }, uAnchor: { value: v3(SAL.helmet) },
  };
  model.updateMatrixWorld(true);
  const rootInv = model.matrixWorld.clone().invert();
  model.traverse((o) => {
    if (!o.isMesh) return;
    // the shader works in the model's own frame: from the mesh's (packed) frame to it and back
    sallieMaterial(o, rootInv.clone().multiply(o.matrixWorld), uniforms, /helmet/i.test(o.name));
    o.frustumCulled = false;
  });
  return uniforms;
}

function applySallie(p, secs) {
  const { holder, base, uniforms: u } = state;
  // a blink is a little dip of the head; raised eyebrows lift her head and shoulders
  // standing up or dropping back down on all fours, eased so it's a smooth move
  state.stand += (state.standGoal - state.stand) * 0.06;
  const up = easeInOut(clamp01(state.stand));
  u.uStand.value = SAL_STAND * up;
  // while standing, her head tips forward again to face you
  u.uYaw.value = SAL_LOOK_YAW * p.eyeYaw;
  u.uPitch.value = SAL_RAISE * Math.min(1.2, p.brow) + SAL_LOOK_PITCH * -p.eyePitch - 0.12 * clamp01(p.lid) + SAL_STAND_HEAD * up;
  // and the view eases back to fit her in, standing taller
  const c = state.cams;
  state.camera.position.lerpVectors(c.down.pos, c.up.pos, up);
  state.lookAt.lerpVectors(c.down.look, c.up.look, up);
  state.camera.lookAt(state.lookAt);
  u.uTail.value = SAL_TAIL * p.tail + 0.06 * Math.sin(secs * 0.9);
  u.uWave.value = SAL_WAVE * Math.min(1, p.walk);
  u.uPhase.value = secs * 9;
  holder.rotation.set(p.nod * 0.6, p.spin, p.tilt * 0.6);
  holder.position.set(0, base.lift * p.hop * 4, 0);
  const sc = Math.max(0.0001, p.scale);
  holder.scale.set(sc * (1 + p.squash), sc * (1 - p.squash), sc * (1 + p.squash));
}

async function mount(container, who) {
  unmount();
  let gltf;
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return false;
    who = who === 'sallie' ? 'sallie' : 'clippy';
    gltf = await loadModel(who === 'sallie' ? SALLIE_URL : MODEL_URL);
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
  let uniforms = null;
  if (who === 'sallie' && !model.userData.sallie) model.userData.sallie = setupSallie(model);
  if (who === 'sallie') uniforms = model.userData.sallie;
  else for (const [k, name] of Object.entries(BONES)) {
    const b = model.getObjectByName(name);
    if (b) { if (!b.userData.rest) b.userData.rest = b.rotation.clone(); bones[k] = b; }
  }

  const camera = new PerspectiveCamera(30, 1, 0.01, 100);
  // Clippy stands up; Sallie is long and low, so she's seen more from above
  const view = who === 'sallie' ? { dist: 2.15, yaw: 38, pitch: 34, lookY: 0.75, lookZ: 0.1 } : { dist: 2.0, yaw: -30, pitch: 10, lookY: 0.5, lookZ: 0 };
  const r = Math.max(sz.x, sz.y, sz.z) * view.dist;
  const yaw = view.yaw * Math.PI / 180, pit = view.pitch * Math.PI / 180;
  const look = new Vector3(0, sz.y * view.lookY, sz.z * view.lookZ);
  const camAt = (rr, yw, pt, lk) => new Vector3(lk.x + rr * Math.sin(yw) * Math.cos(pt), lk.y + rr * Math.sin(pt), lk.z + rr * Math.cos(yw) * Math.cos(pt));
  camera.position.copy(camAt(r, yaw, pit, look));
  camera.lookAt(look);
  // Sallie standing up is taller: a lower, further view that fits her in
  const standLook = new Vector3(0, sz.y * view.lookY + sz.z * 0.06, sz.z * 0.02);
  const cams = { down: { pos: camera.position.clone(), look: look.clone() }, up: { pos: camAt(r * 0.92, yaw + 38 * Math.PI / 180, 14 * Math.PI / 180, standLook), look: standLook } };

  renderer.domElement.style.cursor = 'pointer';
  renderer.domElement.addEventListener('click', () => startMove('wiggle'));

  state = { who, uniforms, renderer, scene, camera, cams, lookAt: look.clone(), stand: 0, standGoal: 0, holder, bones, moves: [], look: { x: 0, y: 0 }, lookGoal: { x: 0, y: 0 }, nextIdle: performance.now() + 2500, base: { lift: who === 'sallie' ? sz.y * 0.12 : sz.y * 0.25 }, model, gone: false };
  startMove('enter');
  setTimeout(() => startMove('blink'), 1200);
  state.raf = requestAnimationFrame(frame);
  return true;
}

function play(name, arg) { if (state) { state.gone = false; startMove(name, arg); } }

// Sallie stands up on her back legs (true) or drops back on all fours (false)
function stand(on) { if (state) state.standGoal = on ? 1 : 0; }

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

window.FCSClippy = { mount, play, lookToward, stand, leave, unmount };
