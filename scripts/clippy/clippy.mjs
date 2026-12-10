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
 *   lookToward(dx, dy), stand(on), walk(dx, dy, ms, turnMs), leave() -> Promise,
 *   unmount() }. tips.js moves the canvas around the page; play('travel', dir)
 * makes Clippy's trip look like a hop (dir -1 left, 1 right), walk() has
 * Sallie turn and walk the way she's going, and lookToward() turns the eyes and a lean toward
 * the feature a tip is about (dx, dy: -1..1, screen directions; 0, 0 = ahead). mount() resolves false if WebGL or the model isn't available;
 * tips.js then shows a still picture instead. who: 'sallie' (the default)
 * or 'clippy'.
 */
import {
  Vector4, Matrix4, Quaternion, WebGLRenderer, Scene, PerspectiveCamera, HemisphereLight, DirectionalLight,
  Box3, Vector3, SRGBColorSpace, Group, BufferAttribute,
} from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

const MODEL_URL = '/assets/clippy/clippy.glb';
const SALLIE_URL = '/assets/sallie/sallie.glb?v=3';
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
  // Sallie walking to another spot: she turns to face the way she's going
  // (arg.face, radians), walks there the way salamanders do - legs stepping
  // in diagonal pairs, each foot lifting as it swings forward, her body
  // swaying side to side in time - then turns back to face you. arg.turn is
  // how long each turn takes (ms), arg.ms the whole move.
  walk: { ms: 1800, fn: (t, p, arg) => {
    const ms = (arg && arg.ms) || 1800, turn = Math.min(0.3, ((arg && arg.turn) || 300) / ms);
    const face = (arg && arg.face) || 0;
    const k = t < turn ? easeInOut(t / turn) : t > 1 - turn ? easeInOut((1 - t) / turn) : 1;
    p.spin += face * k;
    // a touch smaller while she walks, so her whole length, tail out
    // behind, fits
    p.scale *= 1 - 0.2 * k;
    // steps: a little while turning, full strides on the way
    const going = t < turn ? 0.35 * k : t > 1 - turn ? 0.35 * k : 1;
    p.gait += Math.PI * 2 * (t * ms) / SAL_STEP_MS;
    p.stride += going;
    p.walk += going;
    // her tail loosens from its curl to trail out behind her
    p.uncurl += k;
    p.centre += k;
  } },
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
  const ms = (arg && arg.ms) || MOVES[name].ms;
  state.moves.push({ name, arg, ms, start: performance.now() });
}

function frame(now) {
  if (!state) return;
  state.raf = requestAnimationFrame(frame);
  if (document.hidden) return;
  const p = { lid: 0, brow: 0, eyeYaw: 0, eyePitch: 0, tilt: 0, nod: 0, hop: 0, spin: 0, squash: 0, scale: 1, tail: 0, walk: 0, stride: 0, gait: 0, uncurl: 0, centre: 0 };
  // Always: gentle breathing, so it never stands perfectly still
  const s = now / 1000;
  p.nod += 0.025 * Math.sin(s * 1.7);
  p.tilt += 0.02 * Math.sin(s * 1.1);
  state.moves = state.moves.filter((m) => {
    const t = (now - m.start) / m.ms;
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
  neck: [-0.42, 0.24, 0.55],
  hip: [-0.34, 0.18, -0.3],
  // where she turns up when she stands: her hips, where her back legs join
  standAt: [-0.3, 0.2, -0.6],
  // each front leg (left, right): where its shoulder, elbow and foot are in
  // the scan, and which way its upper arm and forearm should point when she
  // stands (lying flat: -z is down her body once she is up, -y toward her belly)
  arms: [
    { shoulder: [-0.56, 0.2, 0.42], elbow: [-0.7, 0.15, 0.4], foot: [-0.65, 0.016, 0.66], upper: [-0.25, 1, -1], fore: [-0.1, -1, -0.6] },
    { shoulder: [-0.27, 0.22, 0.36], elbow: [-0.1, 0.1, 0.32], foot: [-0.1, 0.017, 0.45], upper: [0.25, 1, -1], fore: [0.1, -1, -0.6] },
  ],
  // the middle of her whole length when she walks, tail out behind (x, z)
  walkMiddle: [-0.3, -0.2],
  // where each back leg (left, right) joins her hips
  hips: [[-0.47, 0.15, -0.6], [-0.12, 0.15, -0.38]],
  // where her head tips forward to look ahead when she stands
  standNeck: [-0.42, 0.3, 0.64],
  helmet: [-0.406,0.5,0.598],
};
// How far each move turns her: head (radians), tail swing, and her
// side-to-side sway as she walks (in model units)
const SAL_LOOK_YAW = 0.5, SAL_LOOK_PITCH = 0.25, SAL_RAISE = 0.28, SAL_TAIL = 0.55, SAL_WAVE = 0.05;
// Walking: how long one full step of all four legs takes (ms), how far each
// leg swings forward and back (radians), and how high a foot lifts (model units)
const SAL_STEP_MS = 520, SAL_STRIDE = 0.42, SAL_LIFT = 0.07;
// Standing up like a person: her body swings up straight from her hips
// (turning over just BEND model units there), on her back legs with her
// tail on the ground behind for balance; her head tips forward again to
// look ahead, and her front legs swing back to hang at her sides like arms
const SAL_STAND = 1.4, SAL_STAND_HEAD = 1.25, SAL_STAND_BEND = 0.2;
const SALLIE_GLSL = `
uniform mat4 uNode; uniform mat4 uNodeInv;
uniform float uYaw; uniform float uPitch; uniform float uTail; uniform float uWave; uniform float uPhase; uniform float uRigid;
uniform float uStride; uniform float uGait; uniform vec3 uHipL; uniform vec3 uHipR; uniform float uUncurl;
attribute vec4 aTail;
uniform float uStand; uniform float uArms; uniform float uHeadUp; uniform vec3 uStandNeck;
uniform vec3 uShL; uniform vec3 uShR; uniform vec4 uArmL; uniform vec4 uArmR;
uniform vec3 uNeck; uniform vec3 uHip; uniform vec3 uAnchor; uniform vec3 uStandAt;
const float BEND = ${SAL_STAND_BEND.toFixed(3)};
const float SAL_LIFT_GL = ${SAL_LIFT.toFixed(3)}; const float SAL_STRIDE_GL = ${SAL_STRIDE.toFixed(3)};
mat2 salRot(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }
// the middle of her body, side to side, at z (she curves a little: her
// hips are further to her right than her shoulders)
float salMid(float z) { return -0.41 + 0.23 * max(0.0, 0.1 - z); }
// her back legs: well out to either side of her body, low down, behind her middle
float salLeg(vec3 q) {
  if (uRigid > 0.5) return 0.0;
  return smoothstep(0.18, 0.24, abs(q.x - salMid(q.z))) * smoothstep(-0.05, -0.15, q.z) * smoothstep(0.24, 0.16, q.y);
}
// her front legs: out to either side of her shoulders, low down (not the
// end of her tail, curled round on her right)
float salArm(vec3 q) {
  if (uRigid > 0.5) return 0.0;
  // (anything this far forward that is down near the ground is a front
  // foot, however close in to her body: her belly is higher than that)
  float beside = max(smoothstep(0.15, 0.2, abs(q.x - salMid(q.z))), smoothstep(0.14, 0.1, q.y) * smoothstep(0.26, 0.32, q.z));
  return beside * smoothstep(0.1, 0.18, q.z) * smoothstep(0.92, 0.85, q.z) * smoothstep(0.32, 0.26, q.y) * smoothstep(0.08, 0.02, q.x);
}
// turn v about a unit axis by angle a
vec3 salSpin(vec3 v, vec3 ax, float a) { float c = cos(a), s = sin(a); return v * c + cross(ax, v) * s + ax * dot(ax, v) * (1.0 - c); }
// her head, in front of her neck (not her front legs), tipping forward as she stands
float salHead(vec3 q) { return uRigid > 0.5 ? 1.0 : smoothstep(uStandNeck.z - 0.06, uStandNeck.z + 0.08, q.z) * (1.0 - salArm(q)); }
// how much of a head turn a point takes: all of it in front of the neck (not the arms)
float salFront(vec3 q) { return uRigid > 0.5 ? 1.0 : smoothstep(uNeck.z - 0.1, uNeck.z + 0.08, q.z) * (1.0 - salArm(q)); }
// how much of a tail swing: none at the hips, all of it at the tip (the
// tail runs back from her hips and curls round to her right side)
float salTail(vec3 q) {
  if (uRigid > 0.5) return 0.0;
  float back = smoothstep(uHip.z - 0.12, uHip.z - 0.45, q.z);
  float side = smoothstep(-0.25, 0.1, q.x) * smoothstep(0.3, 0.05, q.z);
  return clamp(max(back, side), 0.0, 1.0) * clamp(length(q.xz - uHip.xz) / 1.1, 0.0, 1.0);
}
// Standing up: her whole body, hips to helmet, turns up as one straight
// piece through uStand radians about uStandAt (where her back legs join her
// hips). Her back legs stay planted, so they are what pivots; her tail bends
// just behind her hips so it stays on the ground for balance.
// ang: how far this point turned.
vec3 salStandUp(vec3 q, out float ang) {
  ang = 0.0;
  if (uStand < 0.001) return q;
  // her back legs, and the end of her tail curled round beside her, stay
  // where they are on the ground
  float keep = max(salLeg(q), smoothstep(0.02, 0.08, q.x) * smoothstep(0.24, 0.16, q.y));
  float a = uStand * smoothstep(uStandAt.z - BEND, uStandAt.z - 0.02, q.z) * (1.0 - keep);
  if (a <= 0.0) return q;
  float dz = q.z - uStandAt.z, dy = q.y - uStandAt.y, c = cos(a), sn = sin(a);
  float y = uStandAt.y + dz * sn + dy * c;
  // the bit of tail behind her hips bends down onto the ground, not into it
  y = max(y, min(q.y, 0.02));
  ang = a;
  return vec3(q.x, y, uStandAt.z + dz * c - dy * sn);
}
// Walking: how far a leg turns about its shoulder or hip (front left with
// back right, then front right with back left), and how high its foot lifts
// as it swings forward. Returns the turn; lift gets the rise.
float salStep(vec3 w, out vec3 pivot, out float lift) {
  lift = 0.0; pivot = vec3(0.0);
  if (uStride < 0.001 || uRigid > 0.5) return 0.0;
  bool left = w.x < salMid(w.z);
  float wa = salArm(w), wl = salLeg(w);
  // just the back legs themselves, not her tail curled round low beside them
  // (left leg out past her left side; right leg between her body and her tail)
  wl *= left ? smoothstep(-0.38, -0.44, w.x)
             : smoothstep(-0.1, -0.03, w.x) * smoothstep(0.4, 0.33, w.x) * smoothstep(-0.6, -0.52, w.z) * smoothstep(0.0, -0.08, w.z);
  if (wa + wl < 0.001) return 0.0;
  bool front = wa >= wl;
  pivot = front ? (left ? uShL : uShR) : (left ? uHipL : uHipR);
  float ph = uGait + ((front == left) ? 0.0 : 3.14159265);
  float wt = max(wa, wl);
  float reach = clamp(length(w.xz - pivot.xz) / 0.25, 0.0, 1.0);
  lift = SAL_LIFT_GL * max(0.0, cos(ph)) * wt * reach * (uStride / SAL_STRIDE_GL);
  // forward is +z for both sides, so the turn is the other way on the right
  return uStride * sin(ph) * wt * (left ? 1.0 : -1.0);
}
vec3 salBend(vec3 q, vec3 w, out float ang) {
  float wf = salFront(w), wa = salArm(w);
  // walking: a sideways wave down her body, bigger toward the tail
  q.x += uWave * sin(w.z * 6.0 - uPhase) * (0.35 + 0.65 * smoothstep(uNeck.z, uHip.z - 0.6, w.z)) * (1.0 - 0.7 * wf);
  vec3 piv; float lift;
  float stp = salStep(w, piv, lift);
  if (stp != 0.0 || lift > 0.0) { vec2 g = salRot(stp) * (q.xz - piv.xz); q.xz = piv.xz + g; q.y += lift; }
  vec2 h = salRot(uTail * salTail(w)) * (q.xz - uHip.xz); q.xz = uHip.xz + h;
  // front legs swing back along her sides (each its own way: in the scan
  // her left one reaches forward and her right one is already back a bit)
  bool left = w.x < salMid(w.z);
  vec3 sh = left ? uShL : uShR; vec4 turn = left ? uArmL : uArmR;
  q = sh + salSpin(q - sh, turn.xyz, turn.w * uArms * wa);
  float wh = salHead(w) * uHeadUp;
  vec2 hz = salRot(-wh) * vec2(q.y - uStandNeck.y, q.z - uStandNeck.z); q.y = uStandNeck.y + hz.x; q.z = uStandNeck.z + hz.y;
  vec2 yz = salRot(-uPitch * wf) * vec2(q.y - uNeck.y, q.z - uNeck.z); q.y = uNeck.y + yz.x; q.z = uNeck.z + yz.y;
  vec2 xz = salRot(uYaw * wf) * (q.xz - uNeck.xz); q.xz = uNeck.xz + xz;
  return salStandUp(q, ang);
}
vec3 salTurn(vec3 n, vec3 w, float ang) {
  float wf = salFront(w);
  vec3 piv; float lift;
  n.xz = salRot(salStep(w, piv, lift)) * n.xz;
  vec4 turn = w.x < salMid(w.z) ? uArmL : uArmR;
  n = salSpin(n, turn.xyz, turn.w * uArms * salArm(w));
  n.yz = salRot(-salHead(w) * uHeadUp) * n.yz;
  n.yz = salRot(-uPitch * wf) * n.yz;
  n.xz = salRot(uYaw * wf) * n.xz;
  n.yz = salRot(ang) * n.yz;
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
          vec3 qn = (uNode * vec4(position, 1.0)).xyz + aTail.xyz * uUncurl;
          vec3 wn = uRigid > 0.5 ? uAnchor : qn;
          float angN;
          salBend(qn, wn, angN);
          vec3 nm = normalize(mat3(uNode) * objectNormal);
          nm.xz = salRot(aTail.w * uUncurl) * nm.xz;
          objectNormal = normalize(mat3(uNodeInv) * salTurn(nm, wn, angN));
        }`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        {
          vec3 q = (uNode * vec4(position, 1.0)).xyz + aTail.xyz * uUncurl;
          vec3 w = uRigid > 0.5 ? uAnchor : q;
          float ang;
          transformed = (uNodeInv * vec4(salBend(q, w, ang), 1.0)).xyz;
        }`);
  };
  mat.customProgramCacheKey = () => 'sallie-bend';
  mesh.material = mat;
}

// The turn (unit axis, angle) that swings a front leg, as one piece, from
// where it is in the scan so that its upper arm hangs down her side and
// its forearm (still bent at the elbow) reaches forward and down
function armTurn(a) {
  const v = (p) => new Vector3().fromArray(p);
  const frame = (up, fore) => {
    const u = up.clone().normalize();
    const f = fore.clone().sub(u.clone().multiplyScalar(fore.dot(u))).normalize();
    return new Matrix4().makeBasis(u, f, new Vector3().crossVectors(u, f));
  };
  const from = frame(v(a.elbow).sub(v(a.shoulder)), v(a.foot).sub(v(a.elbow)));
  const to = frame(v(a.upper), v(a.fore));
  const q = new Quaternion().setFromRotationMatrix(to.multiply(from.transpose()));
  const ang = 2 * Math.acos(Math.min(1, Math.abs(q.w))), sgn = q.w < 0 ? -1 : 1;
  const sn = Math.sqrt(Math.max(1e-9, 1 - q.w * q.w));
  return new Vector4(sgn * q.x / sn, sgn * q.y / sn, sgn * q.z / sn, ang);
}

// Her tail lies curled round beside her. For walking, each point of it gets
// where it would be with the curl loosened (SAL_TAIL_LOOSE of it left), so it
// trails out behind her: aTail = (that move, model units; how far its
// direction turns, radians). The tail's middle line is found from the model
// itself: its points, in slices around the middle of the curl.
const SAL_TAIL_LOOSE = 0.68;
function tailUncurl(geo, toModel, helmet) {
  const pos = geo.attributes.position, n = pos.count;
  const out = new Float32Array(n * 4);
  geo.setAttribute('aTail', new BufferAttribute(out, 4));
  if (helmet) return;
  const P = [], v = new Vector3();
  for (let i = 0; i < n; i++) { v.fromBufferAttribute(pos, i).applyMatrix4(toModel); P.push([v.x, v.y, v.z]); }
  // the tail: behind her hips, out past her right side, and its tip curled
  // round toward her right front foot (not her back legs)
  const C = [0.33, -0.15];
  const isTail = ([x, , z]) => x > -0.4 && (z < -0.7 || x > 0.42 || (z > 0.3 && x > 0.05));
  const BIN = 4 * Math.PI / 180, start = -2.36, bins = new Map();
  for (const q of P) {
    if (!isTail(q)) continue;
    const a = Math.atan2(q[2] - C[1], q[0] - C[0]);
    if (a < start) continue;   // her hips, before the tail starts
    const b = Math.floor((a - start) / BIN);
    const e = bins.get(b) || [0, 0, 0, 0]; e[0] += q[0]; e[1] += q[1]; e[2] += q[2]; e[3]++; bins.set(b, e);
  }
  const line = [...bins.keys()].sort((a, b) => a - b).map((b) => { const e = bins.get(b); return [e[0] / e[3], e[1] / e[3], e[2] / e[3]]; })
    .filter((p, i, a) => i === 0 || Math.hypot(p[0] - a[i - 1][0], p[2] - a[i - 1][2]) > 0.01);
  if (line.length < 4) return;
  // its length so far and its heading (radians, as atan2(x, z)) at each point
  const S = [0], H = [];
  for (let i = 1; i < line.length; i++) S.push(S[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][2] - line[i - 1][2]));
  for (let i = 0; i < line.length; i++) {
    const a = line[Math.max(0, i - 1)], b = line[Math.min(line.length - 1, i + 1)];
    let h = Math.atan2(b[0] - a[0], b[2] - a[2]);
    if (i) while (h - H[i - 1] > Math.PI) h -= Math.PI * 2;
    if (i) while (h - H[i - 1] < -Math.PI) h += Math.PI * 2;
    H.push(h);
  }
  // the loosened line: the same length, turning only part as much, and
  // swinging round near its start to come straight out behind her hips
  // (the way her body runs there)
  const BACK = 2.88;
  const H2 = H.map((h, i) => H[0] + (BACK - H[0]) * Math.min(1, S[i] / 0.25) + (h - H[0]) * SAL_TAIL_LOOSE);
  const L2 = [[line[0][0], line[0][2]]];
  for (let i = 1; i < line.length; i++) {
    const ds = S[i] - S[i - 1], h = (H2[i] + H2[i - 1]) / 2;
    L2.push([L2[i - 1][0] + Math.sin(h) * ds, L2[i - 1][1] + Math.cos(h) * ds]);
  }
  // each point of the tail: where along the line it is and how far to one side
  for (let i = 0; i < n; i++) {
    const [x, , z] = P[i];
    let best = 1e9, bi = -1, bt = 0;
    for (let j = 0; j < line.length - 1; j++) {
      const ax = line[j][0], az = line[j][2], dx = line[j + 1][0] - ax, dz = line[j + 1][2] - az;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)));
      const d = Math.hypot(x - ax - dx * t, z - az - dz * t);
      if (d < best) { best = d; bi = j; bt = t; }
    }
    if (best > 0.16) continue;
    const s = S[bi] + (S[bi + 1] - S[bi]) * bt;
    const k = Math.min(1, s / 0.12);
    if (k <= 0) continue;
    const h = H[bi] + (H[bi + 1] - H[bi]) * bt, h2 = H2[bi] + (H2[bi + 1] - H2[bi]) * bt;
    const cx = line[bi][0] + (line[bi + 1][0] - line[bi][0]) * bt, cz = line[bi][2] + (line[bi + 1][2] - line[bi][2]) * bt;
    const nx = L2[bi][0] + (L2[bi + 1][0] - L2[bi][0]) * bt, nz = L2[bi][1] + (L2[bi + 1][1] - L2[bi][1]) * bt;
    // its offset from the line, turned with the line
    const ox = x - cx, oz = z - cz, d = h2 - h, c = Math.cos(d), sn = Math.sin(d);
    const tx = nx + ox * c + oz * sn, tz = nz - ox * sn + oz * c;
    out[i * 4] = (tx - x) * k; out[i * 4 + 2] = (tz - z) * k; out[i * 4 + 3] = d * k;
  }
}

function setupSallie(model) {
  const v3 = (a) => new Vector3(a[0], a[1], a[2]);
  const uniforms = {
    uYaw: { value: 0 }, uPitch: { value: 0 }, uTail: { value: 0 }, uWave: { value: 0 }, uPhase: { value: 0 }, uStand: { value: 0 },
    uStride: { value: 0 }, uGait: { value: 0 }, uUncurl: { value: 0 }, uHipL: { value: v3(SAL.hips[0]) }, uHipR: { value: v3(SAL.hips[1]) },
    uStandAt: { value: v3(SAL.standAt) }, uArms: { value: 0 },
    uHeadUp: { value: 0 }, uStandNeck: { value: v3(SAL.standNeck) },
    uShL: { value: v3(SAL.arms[0].shoulder) }, uShR: { value: v3(SAL.arms[1].shoulder) },
    uArmL: { value: armTurn(SAL.arms[0]) }, uArmR: { value: armTurn(SAL.arms[1]) },
    uNeck: { value: v3(SAL.neck) }, uHip: { value: v3(SAL.hip) }, uAnchor: { value: v3(SAL.helmet) },
  };
  model.updateMatrixWorld(true);
  const rootInv = model.matrixWorld.clone().invert();
  model.traverse((o) => {
    if (!o.isMesh) return;
    // the shader works in the model's own frame: from the mesh's (packed) frame to it and back
    const toModel = rootInv.clone().multiply(o.matrixWorld), helmet = /helmet/i.test(o.name);
    tailUncurl(o.geometry, toModel, helmet);
    sallieMaterial(o, toModel, uniforms, helmet);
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
  u.uArms.value = up;
  // while standing, her head tips forward again to face you
  u.uYaw.value = SAL_LOOK_YAW * p.eyeYaw;
  u.uPitch.value = SAL_RAISE * Math.min(1.2, p.brow) + SAL_LOOK_PITCH * -p.eyePitch - 0.12 * clamp01(p.lid);
  u.uHeadUp.value = SAL_STAND_HEAD * up;
  // and the view eases back to fit her in, standing taller
  const c = state.cams;
  state.camera.position.lerpVectors(c.down.pos, c.up.pos, up);
  state.lookAt.lerpVectors(c.down.look, c.up.look, up);
  state.camera.lookAt(state.lookAt);
  u.uTail.value = SAL_TAIL * p.tail + 0.06 * Math.sin(secs * 0.9);
  u.uWave.value = SAL_WAVE * Math.min(1, p.walk);
  // walking: her body sways in time with her steps
  u.uStride.value = SAL_STRIDE * Math.min(1, p.stride);
  u.uGait.value = p.gait;
  u.uUncurl.value = clamp01(p.uncurl);
  u.uPhase.value = p.stride > 0 ? p.gait : secs * 9;
  holder.rotation.set(p.nod * 0.6, p.spin, p.tilt * 0.6);
  holder.position.set(0, base.lift * p.hop * 4, 0);
  // walking, with her tail out behind her: she turns about the middle of her
  // whole length (her hips), which stays where it is in the picture
  const kc = clamp01(p.centre);
  if (kc > 0) {
    const m = state.model.position, hx = (SAL.walkMiddle[0] + m.x) * kc, hz = (SAL.walkMiddle[1] + m.z) * kc;
    const c = Math.cos(p.spin), sn = Math.sin(p.spin), sc0 = Math.max(0.0001, p.scale);
    holder.position.x += hx - (c * hx + sn * hz) * sc0;
    holder.position.z += hz - (-sn * hx + c * hz) * sc0;
  }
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
  const standLook = new Vector3(0, sz.y * view.lookY + sz.z * 0.2, sz.z * -0.1);
  const cams = { down: { pos: camera.position.clone(), look: look.clone() }, up: { pos: camAt(r * 1.12, yaw + 38 * Math.PI / 180, 14 * Math.PI / 180, standLook), look: standLook } };

  renderer.domElement.style.cursor = 'pointer';
  renderer.domElement.addEventListener('click', () => startMove('wiggle'));

  state = { who, uniforms, renderer, scene, camera, cams, viewYaw: yaw, viewPitch: pit, lookAt: look.clone(), stand: 0, standGoal: 0, holder, bones, moves: [], look: { x: 0, y: 0 }, lookGoal: { x: 0, y: 0 }, nextIdle: performance.now() + 2500, base: { lift: who === 'sallie' ? sz.y * 0.12 : sz.y * 0.25 }, model, gone: false };
  startMove('enter');
  setTimeout(() => startMove('blink'), 1200);
  state.raf = requestAnimationFrame(frame);
  return true;
}

function play(name, arg) { if (state) { state.gone = false; startMove(name, arg); } }

// Sallie walks to another spot on the page: (dx, dy) is the way she's going
// on screen (pixels), ms how long the whole walk takes, turnMs each of her
// turns to face that way and back. She faces the way she goes as seen from
// the camera, which looks down on her from one side.
function walk(dx, dy, ms, turnMs = 300) {
  if (!state) return;
  const y = state.viewYaw, pitch = state.viewPitch;
  // a step down the screen is further across the ground, seen from above at a slant
  const down = 1 / Math.max(0.3, Math.sin(pitch));
  const gx = dx * Math.cos(y) + dy * down * Math.sin(y), gz = -dx * Math.sin(y) + dy * down * Math.cos(y);
  const face = Math.atan2(gx, gz);
  state.gone = false;
  startMove('walk', { face, ms, turn: turnMs });
}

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

window.FCSClippy = { mount, play, lookToward, stand, walk, leave, unmount };
