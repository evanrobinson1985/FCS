/*
 * Builds httpdocs/assets/sallie/sallie.glb (Sallie, the salamander tip
 * helper) from the two Sketchfab downloads:
 *   node build-sallie-model.mjs <ensatina_salamander.glb> <industrial_helmet__climbing_helmet.glb> [out.glb]
 *
 * The salamander is a 30 MB photo scan; this keeps its look at a size a web
 * page can load: about 5% of the triangles, 1024 px textures, and only the
 * attributes three.js draws. The climbing helmet loses its chin straps (they
 * would hang far below a salamander's chin) and is set on her head.
 *
 * Both models are CC BY 4.0; see httpdocs/assets/sallie/CREDITS.txt.
 */
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { clearNodeTransform, flatten, join, weld, simplify, prune, dedup, textureCompress, mergeDocuments, quantize } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';

const [salPath, helmPath, out = '../../httpdocs/assets/sallie/sallie.glb'] = process.argv.slice(2);
if (!salPath || !helmPath) { console.error('usage: node build-sallie-model.mjs <salamander.glb> <helmet.glb> [out.glb]'); process.exit(1); }

// How the helmet sits: its width across her head (times the head's width),
// how far back from the snout its centre is (1 = the back of her head; a
// bit more is just short of her shoulder blades), and how far down it sits
const HELMET = { widthOfHead: 0.8, backFromSnout: 0.62, sink: 0.25, tiltDeg: -4 };
const TRIANGLE_RATIO = 0.05;

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
await MeshoptSimplifier.ready;

// Bakes every node's transform into its mesh, so all positions are in one frame
async function baked(doc) {
  await doc.transform(flatten());
  for (const n of doc.getRoot().listNodes()) if (n.getMesh()) clearNodeTransform(n);
  for (const n of doc.getRoot().listNodes()) if (!n.getMesh() && !n.listChildren().length) n.dispose();
  return doc;
}
const positions = (doc) => {
  const pts = [];
  for (const m of doc.getRoot().listMeshes()) for (const p of m.listPrimitives()) {
    const a = p.getAttribute('POSITION'), v = [0, 0, 0];
    for (let i = 0; i < a.getCount(); i++) { a.getElement(i, v); pts.push([v[0], v[1], v[2]]); }
  }
  return pts;
};
const bbox = (pts) => pts.reduce((b, [x, y, z]) => ({ min: [Math.min(b.min[0], x), Math.min(b.min[1], y), Math.min(b.min[2], z)], max: [Math.max(b.max[0], x), Math.max(b.max[1], y), Math.max(b.max[2], z)] }),
  { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] });

// ---- the salamander ----
const sal = await baked(await io.read(salPath));
for (const m of sal.getRoot().listMeshes()) for (const p of m.listPrimitives()) {
  for (const s of p.listSemantics()) if (!['POSITION', 'NORMAL', 'TEXCOORD_0'].includes(s)) p.setAttribute(s, null);
}
await sal.transform(join({ keepNamed: false }), weld(), simplify({ simplifier: MeshoptSimplifier, ratio: TRIANGLE_RATIO, error: 0.0005 }));
for (const mat of sal.getRoot().listMaterials()) {
  // the roughness map is dropped: a single value looks the same at this size
  mat.setMetallicRoughnessTexture(null).setMetallicFactor(0).setRoughnessFactor(0.5).setDoubleSided(false);
}
const body = sal.getRoot().listNodes().find((n) => n.getMesh());
body.setName('sallie_body');
body.getMesh().setName('sallie_body');

// Her head: the part of her body above her feet, from her snout back to her
// neck (the front 15% of her length; she faces +z). Its widest point, top
// and middle are where the helmet goes.
const sp = positions(sal), sb = bbox(sp);
const len = sb.max[2] - sb.min[2];
const footH = (sb.max[1] - sb.min[1]) * 0.13;
const head = sp.filter((p) => p[2] > sb.max[2] - len * 0.15 && p[1] > footH);
const hb = bbox(head);
const headW = hb.max[0] - hb.min[0];
const headCx = (hb.min[0] + hb.max[0]) / 2;
const headZ = sb.max[2] - len * 0.15 * HELMET.backFromSnout * 2;

// ---- the helmet ----
const helm = await io.read(helmPath);
for (const n of helm.getRoot().listNodes()) {
  const m = n.getMesh();
  if (!m) continue;
  const mats = m.listPrimitives().map((p) => p.getMaterial() && p.getMaterial().getName());
  // Material.003: the chin straps; Material: a stray little square
  if (mats.includes('Material.003') || mats.includes('Material')) { n.setMesh(null); n.dispose(); }
}
await baked(helm);
await helm.transform(prune(), weld(), simplify({ simplifier: MeshoptSimplifier, ratio: 0.35, error: 0.002 }));
const hp = positions(helm), hbb = bbox(hp);
// it's longest front to back along x; across its width is z
const helmW = hbb.max[2] - hbb.min[2];
const s = (headW * HELMET.widthOfHead) / helmW;
const hc = [(hbb.min[0] + hbb.max[0]) / 2, hbb.min[1], (hbb.min[2] + hbb.max[2]) / 2];
const helmH = (hbb.max[1] - hbb.min[1]) * s;
const yaw = -Math.PI / 2, tilt = HELMET.tiltDeg * Math.PI / 180;
const cy = Math.cos(yaw), sy = Math.sin(yaw), ct = Math.cos(tilt), st = Math.sin(tilt);
// seated on her back right where it goes (lower than the top of her head)
const under = sp.filter((p) => Math.abs(p[2] - headZ) < 0.05 && Math.abs(p[0] - headCx) < headW * 0.3);
const topThere = under.length ? Math.max(...under.map((p) => p[1])) : hb.max[1];
const at = [headCx, topThere - helmH * HELMET.sink, headZ];
for (const m of helm.getRoot().listMeshes()) for (const p of m.listPrimitives()) {
  for (const sem of ['POSITION', 'NORMAL']) {
    const a = p.getAttribute(sem); if (!a) continue;
    const arr = a.getArray().slice();
    for (let i = 0; i < arr.length; i += 3) {
      let x = arr[i], y = arr[i + 1], z = arr[i + 2];
      if (sem === 'POSITION') { x = (x - hc[0]) * s; y = (y - hc[1]) * s; z = (z - hc[2]) * s; }
      // turn to face her way, then tip the brim down a little
      let x1 = x * cy + z * sy, z1 = -x * sy + z * cy;
      let y2 = y * ct - z1 * st, z2 = y * st + z1 * ct;
      if (sem === 'POSITION') { x1 += at[0]; y2 += at[1]; z2 += at[2]; }
      arr[i] = x1; arr[i + 1] = y2; arr[i + 2] = z2;
    }
    a.setArray(arr);
  }
  for (const sem of p.listSemantics()) if (!['POSITION', 'NORMAL', 'TEXCOORD_0'].includes(sem)) p.setAttribute(sem, null);
}
for (const n of helm.getRoot().listNodes()) if (n.getMesh()) { n.setName('sallie_helmet_' + n.getName()); }

// ---- together ----
const map = mergeDocuments(sal, helm);
const salScene = sal.getRoot().listScenes()[0];
for (const sc of sal.getRoot().listScenes()) if (sc !== salScene) { for (const n of sc.listChildren()) { sc.removeChild(n); salScene.addChild(n); } sc.dispose(); }
sal.getRoot().setDefaultScene(salScene);
// one asset credit for the pair (the full credits are in CREDITS.txt)
sal.getRoot().getAsset().extras = { title: 'Sallie (Ensatina salamander by Fayer Wildlife 3D, helmet by Mayday Academy), CC BY 4.0' };
await sal.transform(
  textureCompress({ encoder: sharp, targetFormat: 'jpeg', resize: [1024, 1024], quality: 82 }),
  dedup(), prune(),
  // 16-bit positions and texture coordinates, 8-bit normals (KHR_mesh_quantization, which three.js reads as is)
  quantize({ quantizePosition: 14, quantizeNormal: 8, quantizeTexcoord: 12 }),
);
// a .glb holds a single buffer
const [buf, ...extra] = sal.getRoot().listBuffers();
for (const a of sal.getRoot().listAccessors()) a.setBuffer(buf);
extra.forEach((b) => b.dispose());
await io.write(out, sal);
const meta = { headTip: sb.max[2], headTop: hb.max[1], headCx, neckZ: sb.max[2] - len * 0.2, length: len, bounds: sb };
// where the helmet sits: clippy.mjs's SAL.helmet
console.log(JSON.stringify(meta), 'helmet centre', JSON.stringify([at[0], at[1] + helmH * 0.5, at[2]].map((v) => +v.toFixed(3))));
