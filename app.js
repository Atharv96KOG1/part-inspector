// Part Inspector 3-2-1 — WebXR app for Meta Quest 3 / 3S.
// Runs fully offline: every library is in ./vendor.
//
// Modes
//   Desktop / flat browser page : load CAD, pick the 6 datum points on the model.
//   VR  : virtual room. Grab the job with hands or controllers, rotate with axis
//         locks (X/Y/Z), move locks, snap, quick 90° turns, scale, measure,
//         section cut, display modes.
//   AR  : passthrough. Align the CAD onto the real part with 3-2-1, then probe.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { XRHandModelFactory } from 'three/addons/webxr/XRHandModelFactory.js';
import { MeshBVH, acceleratedRaycast } from 'three-mesh-bvh';
import { solve321, pivotCalibrate } from './align.js';
import { detectFeatures, featureLabel, circleFrom3 } from './features.js';
import { STATUS, MARK, DECISION, summary, toCSV, toJSON, toIGES, toPDF, export3D, featureNominal, featureMeasured } from './report.js';

// ---------- optional desktop XR emulator (Meta IWER), for demos without a headset ----------
const urlParams = new URLSearchParams(location.search);
const EMULATE = urlParams.has('emulate');
if (EMULATE) {
  // the emulator sizes its framebuffer with devicePixelRatio; keep 1:1 so the whole view shows
  Object.defineProperty(window, 'devicePixelRatio', { get: () => 1 });
  const { XRDevice, metaQuest3 } = await import('iwer');
  const device = new XRDevice(metaQuest3);
  device.installRuntime({ forceInstall: true });
  const { DevUI } = await import('./vendor/iwer/iwer-devui.module.min.js');
  new DevUI(device);
  window.__xrDevice = device;
}

THREE.Mesh.prototype.raycast = acceleratedRaycast;

const $ = (id) => document.getElementById(id);
const MM = 0.001; // model units (mm) -> world units (m)
const AXES = ['x', 'y', 'z'];
const AXIS_V = { x: new THREE.Vector3(1, 0, 0), y: new THREE.Vector3(0, 1, 0), z: new THREE.Vector3(0, 0, 1) };
const AXIS_COL = { x: '#ff453a', y: '#30d158', z: '#0a84ff' };

const STEPS = [
  { key: 'A1', d: 'A', label: 'Primary surface A, point 1' },
  { key: 'A2', d: 'A', label: 'Primary surface A, point 2' },
  { key: 'A3', d: 'A', label: 'Primary surface A, point 3' },
  { key: 'B1', d: 'B', label: 'Secondary surface B, point 1' },
  { key: 'B2', d: 'B', label: 'Secondary surface B, point 2' },
  { key: 'C1', d: 'C', label: 'Tertiary surface C, point 1' },
];
const DCOL = { A: 0xff3b30, B: 0x34c759, C: 0x0a84ff };
const QUALITY = {
  normal: { lin: 0.05, ang: 0.2 },
  fine: { lin: 0.01, ang: 0.1 },
  draft: { lin: 0.2, ang: 0.5 },
};
const TABLE_TOP = 0.85; // m
const TABLE_POS = new THREE.Vector3(0, TABLE_TOP, -0.75);

// ---------- renderer / scene ----------
const canvas = $('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
renderer.localClippingEnabled = true;

const scene = new THREE.Scene();
const BG_DESK = new THREE.Color(0x15181d);
const BG_VR = new THREE.Color(0x1d222a);
scene.background = BG_DESK;
const camera = new THREE.PerspectiveCamera(50, 1, 0.0005, 100);
camera.position.set(0.3, 0.3, 0.3);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 1.3));
const sun = new THREE.DirectionalLight(0xffffff, 1.6);
sun.position.set(1, 3, 1.5);
scene.add(sun);
const fill = new THREE.DirectionalLight(0xffffff, 0.6);
fill.position.set(-2, 1, -1);
scene.add(fill);

// VR room: floor grid, inspection table
const env = new THREE.Group();
env.visible = false;
scene.add(env);
{
  // sky dome (vertical gradient), so the room is never black
  const skyGeo = new THREE.SphereGeometry(6, 32, 16);
  const skyCol = [];
  const top = new THREE.Color(0x2b3442), bottom = new THREE.Color(0x14181e);
  for (let i = 0; i < skyGeo.attributes.position.count; i++) {
    const t = THREE.MathUtils.clamp(skyGeo.attributes.position.getY(i) / 6 * 0.5 + 0.5, 0, 1);
    const c = bottom.clone().lerp(top, t);
    skyCol.push(c.r, c.g, c.b);
  }
  skyGeo.setAttribute('color', new THREE.Float32BufferAttribute(skyCol, 3));
  env.add(new THREE.Mesh(skyGeo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, depthWrite: false })));
  const floor = new THREE.Mesh(new THREE.CircleGeometry(5.8, 64), new THREE.MeshStandardMaterial({ color: 0x2a3039, roughness: 0.95 }));
  floor.rotation.x = -Math.PI / 2;
  env.add(floor);
  const grid = new THREE.GridHelper(11, 22, 0x4a5563, 0x353c47);
  grid.position.y = 0.001;
  env.add(grid);
  const tableTop = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.04, 0.9), new THREE.MeshStandardMaterial({ color: 0x5b6573, roughness: 0.6, metalness: 0.2 }));
  tableTop.position.set(TABLE_POS.x, TABLE_TOP - 0.02, TABLE_POS.z);
  env.add(tableTop);
  const legGeo = new THREE.BoxGeometry(0.05, TABLE_TOP - 0.04, 0.05);
  const legMat = new THREE.MeshStandardMaterial({ color: 0x3a414c });
  for (const [dx, dz] of [[-0.65, -0.4], [0.65, -0.4], [-0.65, 0.4], [0.65, 0.4]]) {
    const leg = new THREE.Mesh(legGeo, legMat);
    leg.position.set(TABLE_POS.x + dx, (TABLE_TOP - 0.04) / 2, TABLE_POS.z + dz);
    env.add(leg);
  }
  // 10 mm reference grid on the table top
  const tg = new THREE.GridHelper(1.4, 140, 0x78828f, 0x6a7380);
  tg.material.transparent = true;
  tg.material.opacity = 0.35;
  tg.scale.z = 0.9 / 1.4;
  tg.position.set(TABLE_POS.x, TABLE_TOP + 0.0005, TABLE_POS.z);
  env.add(tg);
}

const modelRoot = new THREE.Group();
scene.add(modelRoot);
const pickMarkers = new THREE.Group();
modelRoot.add(pickMarkers);
const measureGroup = new THREE.Group();
modelRoot.add(measureGroup);
const featGroup = new THREE.Group(); // coloured feature faces (inspection status)
modelRoot.add(featGroup);
const markGroup = new THREE.Group(); // inspector marks (missing / extra / damage)
modelRoot.add(markGroup);
const realMarkers = new THREE.Group();
scene.add(realMarkers);
const probeMarkers = new THREE.Group();
scene.add(probeMarkers);

const S = {
  xrMode: null, // null | 'vr' | 'ar'
  model: null, // { mesh, edges, geom, name, diag, size, center, gizmo }
  modelPicks: [],
  realPicks: [],
  aligned: false,
  display: 'ghost', // ghost | solid | edges | hidden
  showAxes: true,
  rotLock: 'free', // free | x | y | z  (model axes)
  moveLock: 'free', // free | x | y | z | pin
  snap: false,
  trueScale: true, // lock scale at 1:1
  userScale: 1,
  tool: 'grab', // grab | measure
  section: { axis: null, offset: 0 },
  measurePts: [], // local mm
  measures: [], // { a, b, dist }
  hover: null, // { local mm, from }
  zUp: true,
  arState: 'place', // place | capture | inspect
  tab: 'move', // menu tab: move | view | inspect | finish
  nudge: 1, // mm
  showFeatures: true,
  insp: { features: [], marks: [], decision: null, decidedAt: null, cur: 0, alignment: null, info: {} },
  probe: [],
  serverModels: [],
  recent: [],
  modelPage: 0,
  loading: null,
  lastStatus: null,
  kb: null,
  reportPage: 0, // in-VR keyboard: { label, value, done(text) }
};
window.S = S;

const APP_VERSION = '1.3.0';
if ($('ver')) $('ver').textContent = 'v' + APP_VERSION;
window.addEventListener('error', (e) => status('Error: ' + (e.message || e.error), 'err'));
window.addEventListener('unhandledrejection', (e) => status('Error: ' + (e.reason?.message || e.reason), 'err'));
function status(msg, cls = '') {
  const s = $('status');
  s.textContent = msg;
  s.className = cls;
  S.lastStatus = [msg, cls];
  if (typeof panel !== 'undefined') panel.dirty = true;
}

// ---------- files opened on this device, kept for reuse (IndexedDB, works offline) ----------
const RECENT_MAX = 10, RECENT_BYTES = 400 * 1024 * 1024;
function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('part-inspector', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('files', { keyPath: 'name' });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function idbDo(mode, fn) {
  const db = await idb();
  return new Promise((res, rej) => {
    const tx = db.transaction('files', mode);
    const out = fn(tx.objectStore('files'));
    tx.oncomplete = () => res(out?.result ?? out);
    tx.onerror = () => rej(tx.error);
  });
}
async function refreshRecent() {
  try {
    const all = await idbDo('readonly', (st) => st.getAll());
    S.recent = all.map(({ name, size, at }) => ({ name, size, at })).sort((a, b) => b.at - a.at);
  } catch { S.recent = []; }
  if (typeof panel !== 'undefined') panel.dirty = true;
}
async function storeRecent(name, buf) {
  if (buf.byteLength > RECENT_BYTES) return;
  try {
    await idbDo('readwrite', (st) => st.put({ name, buf, size: buf.byteLength, at: Date.now() }));
    await refreshRecent();
    let total = 0;
    const drop = S.recent.filter((f, i) => (total += f.size) > RECENT_BYTES || i >= RECENT_MAX);
    if (drop.length) { await idbDo('readwrite', (st) => drop.forEach((f) => st.delete(f.name))); await refreshRecent(); }
  } catch (e) { console.warn('could not keep file on device', e); }
}
async function readRecent(name) {
  const rec = await idbDo('readonly', (st) => st.get(name));
  if (!rec) throw new Error(name + ' is no longer stored on this device.');
  return rec.buf;
}

function onResize() {
  if (renderer.xr.isPresenting) return;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / Math.max(h, 1);
  camera.updateProjectionMatrix();
}
addEventListener('resize', onResize);
onResize();

// ---------- model loading ----------
let occtPromise = null;
function getOcct() {
  occtPromise ??= window.occtimportjs({ locateFile: (f) => 'vendor/' + f });
  return occtPromise;
}

function indexed(g) {
  for (const name of Object.keys(g.attributes)) if (name !== 'position') g.deleteAttribute(name);
  if (!g.index) {
    const n = g.attributes.position.count;
    const idx = new Uint32Array(n);
    for (let i = 0; i < n; i++) idx[i] = i;
    g.setIndex(new THREE.BufferAttribute(idx, 1));
  } else if (!(g.index.array instanceof Uint32Array)) {
    g.setIndex(new THREE.BufferAttribute(Uint32Array.from(g.index.array), 1));
  }
  return g;
}

const CAD_EXT = ['igs', 'iges', 'stp', 'step', 'brep', 'brp'];
const MESH_EXT = ['stl', 'obj', 'ply', 'glb', 'gltf', '3mf', 'fbx', 'dae', 'amf', 'wrl', 'vrml', '3ds'];
export const ALL_EXT = [...CAD_EXT, ...MESH_EXT];
const UNIT_MM = { mm: 1, cm: 10, m: 1000, in: 25.4 };
const autoUnit = (ext) => (['glb', 'gltf', 'dae'].includes(ext) ? 'm' : ext === 'fbx' ? 'cm' : 'mm');

async function parseScene(ext, buf) {
  const L = (f) => import('three/addons/loaders/' + f);
  const txt = () => new TextDecoder().decode(buf);
  switch (ext) {
    case 'stl': { const { STLLoader: X } = await L('STLLoader.js'); return new THREE.Mesh(new X().parse(buf)); }
    case 'obj': { const { OBJLoader } = await L('OBJLoader.js'); return new OBJLoader().parse(txt()); }
    case 'ply': { const { PLYLoader } = await L('PLYLoader.js'); return new THREE.Mesh(new PLYLoader().parse(buf)); }
    case 'glb': case 'gltf': { const { GLTFLoader } = await L('GLTFLoader.js'); return (await new GLTFLoader().parseAsync(ext === 'gltf' ? txt() : buf, '')).scene; }
    case '3mf': { const { ThreeMFLoader } = await L('3MFLoader.js'); return new ThreeMFLoader().parse(buf); }
    case 'fbx': { const { FBXLoader } = await L('FBXLoader.js'); return new FBXLoader().parse(buf, ''); }
    case 'dae': { const { ColladaLoader } = await L('ColladaLoader.js'); return new ColladaLoader().parse(txt(), '').scene; }
    case 'amf': { const { AMFLoader } = await L('AMFLoader.js'); return new AMFLoader().parse(buf); }
    case 'wrl': case 'vrml': { const { VRMLLoader } = await L('VRMLLoader.js'); return new VRMLLoader().parse(txt(), ''); }
    case '3ds': { const { TDSLoader } = await L('TDSLoader.js'); return new TDSLoader().parse(buf, ''); }
  }
  throw new Error('Unsupported file type .' + ext);
}

// File type from the content when the name has no usable extension (the Quest file picker can
// hand over Downloads files under a generic name).
function sniffType(buf) {
  const u = new Uint8Array(buf, 0, Math.min(buf.byteLength, 4096));
  const head = new TextDecoder('latin1').decode(u);
  const line1 = head.split(/\r?\n/)[0] || '';
  if (/^ISO-10303-21/.test(head.trimStart())) return 'step';
  if (line1.length >= 73 && /^[SG]$/.test(line1[72]) && /^\s*\d+\s*$/.test(line1.slice(73, 80))) return 'igs';
  if (/^\s*DBRep_DrawableShape|^\s*CASCADE Topology/.test(head)) return 'brep';
  if (u[0] === 0x67 && u[1] === 0x6c && u[2] === 0x54 && u[3] === 0x46) return 'glb'; // glTF
  if (u[0] === 0x50 && u[1] === 0x4b) return '3mf'; // zip container
  if (/^ply\r?\n/.test(head)) return 'ply';
  if (/^\s*\{[\s\S]*"asset"/.test(head)) return 'gltf';
  if (/^Kaydara FBX Binary/.test(head) || /; FBX \d/.test(head)) return 'fbx';
  if (/<COLLADA/i.test(head)) return 'dae';
  if (/<amf/i.test(head)) return 'amf';
  if (/^#VRML/.test(head)) return 'wrl';
  if (u[0] === 0x4d && u[1] === 0x4d) return '3ds';
  if (/^\s*solid\s/.test(head) && /facet\s+normal/.test(head)) return 'stl';
  if (/^\s*(v|vn|vt|f|o|g|mtllib)\s/m.test(head)) return 'obj';
  // binary STL: 80-byte header + triangle count that matches the file size
  if (buf.byteLength >= 84) {
    const n = new DataView(buf).getUint32(80, true);
    if (84 + n * 50 === buf.byteLength) return 'stl';
  }
  return null;
}

let occtWorker = null, occtJob = 0;
function occtInWorker(kind, data, params) {
  return new Promise((resolve, reject) => {
    try { occtWorker ??= new Worker('occt-worker.js'); } catch (e) { reject(e); return; }
    const id = ++occtJob;
    const done = (e) => {
      if (e.data?.id !== id) return;
      occtWorker.removeEventListener('message', done);
      occtWorker.removeEventListener('error', fail);
      if (e.data.error) reject(new Error(e.data.error)); else resolve(e.data.meshes);
    };
    const fail = (e) => { occtWorker.removeEventListener('message', done); occtWorker = null; reject(new Error(e.message || 'worker failed')); };
    occtWorker.addEventListener('message', done);
    occtWorker.addEventListener('error', fail);
    occtWorker.postMessage({ id, kind, data, params }, [data.buffer]);
  });
}
async function occtOnPage(kind, data, params) {
  const occt = await getOcct();
  const res = kind === 'iges' ? occt.ReadIgesFile(data, params) : kind === 'step' ? occt.ReadStepFile(data, params) : occt.ReadBrepFile(data, params);
  if (!res || !res.success) throw new Error('read-failed');
  return res.meshes.map((m) => ({ pos: m.attributes.position.array, idx: m.index ? Uint32Array.from(m.index.array) : null, faces: (m.brep_faces || []).map((f) => [f.first, f.last]) }));
}

async function loadBuffer(name, buf) {
  let ext = name.includes('.') ? name.split('.').pop().toLowerCase() : '';
  if (!ALL_EXT.includes(ext)) {
    const t = sniffType(buf);
    if (!t) throw new Error(`Cannot tell what kind of file "${name}" is. Supported: ${ALL_EXT.join(' ')}`);
    ext = t;
  }
  const t0 = performance.now();
  const tick = setInterval(() => status(`Reading ${name} … ${((performance.now() - t0) / 1000).toFixed(0)} s (big CAD files take up to a minute on the headset)`), 1000);
  status(`Reading ${name} …`);
  await new Promise((r) => setTimeout(r, 30));
  try {
    return await loadBufferInner(name, buf, ext);
  } finally {
    clearInterval(tick);
  }
}

async function loadBufferInner(name, buf, ext) {
  const geoms = [];
  let faceGroups = null;
  if (CAD_EXT.includes(ext)) {
    const q = QUALITY[$('quality').value] || QUALITY.normal;
    const params = { linearUnit: 'millimeter', linearDeflectionType: 'absolute_value', linearDeflection: q.lin, angularDeflection: q.ang };
    const kind = ext.startsWith('i') ? 'iges' : ext.startsWith('s') ? 'step' : 'brep';
    let meshes;
    try {
      meshes = await occtInWorker(kind, new Uint8Array(buf.slice(0)), params);
    } catch (err) {
      if (err.message === 'read-failed') throw new Error('Could not read this file. Is it a valid IGES/STEP/BREP?');
      console.warn('worker conversion failed, converting on the page', err);
      try { meshes = await occtOnPage(kind, new Uint8Array(buf.slice(0)), params); } catch (e2) {
        throw new Error(e2.message === 'read-failed' ? 'Could not read this file. Is it a valid IGES/STEP/BREP?' : 'CAD conversion failed: ' + e2.message);
      }
    }
    faceGroups = [];
    let triOffset = 0;
    for (const m of meshes) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(m.pos, 3));
      if (m.idx) g.setIndex(new THREE.BufferAttribute(m.idx, 1));
      geoms.push(g);
      const nTri = m.idx ? m.idx.length / 3 : m.pos.length / 9;
      for (const [first, last] of m.faces) {
        const arr = [];
        for (let t = first; t <= last; t++) arr.push(triOffset + t);
        faceGroups.push(arr);
      }
      triOffset += nTri;
    }
    if (!geoms.length) throw new Error('No surfaces or solids in this file. A wireframe-only IGES (lines/curves) cannot be shown as a part: export surfaces or a solid.');
  } else if (MESH_EXT.includes(ext)) {
    const obj = await parseScene(ext, buf);
    obj.updateMatrixWorld(true);
    obj.traverse((o) => {
      if (o.isMesh && o.geometry?.attributes?.position) {
        const g = o.geometry.clone();
        g.applyMatrix4(o.matrixWorld);
        geoms.push(g);
      }
    });
    if (!geoms.length) throw new Error('No mesh surfaces found in this file.');
    const unitSel = $('units').value;
    const unit = unitSel === 'auto' ? autoUnit(ext) : unitSel;
    const k = UNIT_MM[unit];
    if (k !== 1) for (const g of geoms) g.scale(k, k, k);
  } else {
    throw new Error('Unsupported file type .' + ext + '. Supported: ' + ALL_EXT.join(' '));
  }
  const geom = geoms.length > 1 ? mergeGeometries(geoms.map(indexed)) : indexed(geoms[0]);
  geom.computeVertexNormals();
  geom.computeBoundingBox();
  // MeshBVH reorders the triangles in place: remap the CAD face lists to the new order
  const pre = faceGroups ? geom.index.array.slice() : null;
  geom.boundsTree = new MeshBVH(geom);
  if (faceGroups) {
    const post = geom.index.array, key = (a, t) => a[t * 3] + ',' + a[t * 3 + 1] + ',' + a[t * 3 + 2];
    const where = new Map();
    for (let t = 0; t < post.length / 3; t++) where.set(key(post, t), t);
    faceGroups = faceGroups.map((g) => g.map((t) => where.get(key(pre, t))).filter((t) => t !== undefined));
  }
  setModel(geom, name, faceGroups);
  if (!renderer.xr.isPresenting && !name.startsWith('roundtrip.')) showGoBar('loaded');
  if (!name.startsWith('roundtrip.')) storeRecent(name, buf.slice(0));
}

const sectionPlane = new THREE.Plane(new THREE.Vector3(1, 0, 0), 0);

function setModel(geom, name, faceGroups = null) {
  if (S.model) {
    modelRoot.remove(S.model.mesh, S.model.edges, S.model.gizmo, S.model.sectionViz);
    featGroup.clear();
    markGroup.clear();
    S.model.geom.dispose();
    S.model.edges.geometry.dispose();
  }
  const mat = new THREE.MeshStandardMaterial({
    color: 0x8fc8ff, metalness: 0.1, roughness: 0.5, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
  });
  const mesh = new THREE.Mesh(geom, mat);
  const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geom, 20), new THREE.LineBasicMaterial({ color: 0xffd60a }));
  const size = geom.boundingBox.getSize(new THREE.Vector3());
  const center = geom.boundingBox.getCenter(new THREE.Vector3());
  const diag = size.length();
  const gizmo = makeGizmo(diag, center);
  const sectionViz = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.MeshBasicMaterial({ color: 0xff9f0a, transparent: true, opacity: 0.18, side: THREE.DoubleSide, depthWrite: false }),
  );
  sectionViz.visible = false;
  modelRoot.add(mesh, edges, gizmo, sectionViz);
  S.model = { mesh, edges, geom, name, size, center, diag, gizmo, sectionViz };
  S.aligned = false;
  S.realPicks = [];
  S.measurePts = [];
  S.measures = [];
  measureGroup.clear();
  realMarkers.clear();
  probeMarkers.clear();
  S.section = { axis: null, offset: 0 };
  try { S.modelPicks = JSON.parse(localStorage.getItem('picks:' + name)) || []; } catch { S.modelPicks = []; }
  if (S.modelPicks.length > 6) S.modelPicks = [];
  // features + inspection record (restored if this model was inspected before)
  let feats = [];
  try { feats = detectFeatures(geom, faceGroups); } catch (e) { console.warn('feature detection failed', e); }
  S.insp = loadInsp(name, feats);
  buildFeatureMeshes();
  buildMarkMeshes();
  applyDisplay();
  placeForDesktop();
  refreshPicks();
  renderReportUI();
  const tris = geom.index.count / 3;
  status(`Loaded ${name} — ${tris.toLocaleString()} triangles — ${size.x.toFixed(2)} × ${size.y.toFixed(2)} × ${size.z.toFixed(2)} mm — ${feats.length} features found`, 'ok');
}

// ---------- inspection record (HITL) ----------
function loadInsp(name, feats) {
  const fresh = { features: feats, marks: [], decision: null, decidedAt: null, cur: 0, alignment: null, info: {} };
  try {
    const saved = JSON.parse(localStorage.getItem('insp:' + name));
    if (saved && saved.features?.length === feats.length) {
      feats.forEach((f, i) => {
        const o = saved.features[i];
        if (o && o.id === f.id) { f.status = o.status; f.note = o.note || ''; f.measured = o.measured || null; }
      });
      return { ...fresh, marks: saved.marks || [], decision: saved.decision ?? null, decidedAt: saved.decidedAt ?? null, alignment: saved.alignment ?? null, info: saved.info || {} };
    }
  } catch { /* fresh */ }
  return fresh;
}
function saveInsp() {
  if (!S.model) return;
  const strip = S.insp.features.map(({ tris, _mesh, ...f }) => f);
  try { localStorage.setItem('insp:' + S.model.name, JSON.stringify({ ...S.insp, features: strip })); } catch { /* quota */ }
  panel.dirty = true;
  renderReportUI();
}
let triToFeature = new Int32Array(0);
function buildFeatureMeshes() {
  featGroup.clear();
  const g0 = S.model.geom, src = g0.index.array;
  triToFeature = new Int32Array(src.length / 3).fill(-1);
  S.insp.features.forEach((f, fi) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', g0.attributes.position);
    g.setAttribute('normal', g0.attributes.normal);
    const idx = new Uint32Array(f.tris.length * 3);
    f.tris.forEach((t, i) => { idx[i * 3] = src[t * 3]; idx[i * 3 + 1] = src[t * 3 + 1]; idx[i * 3 + 2] = src[t * 3 + 2]; triToFeature[t] = fi; });
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({
      color: STATUS[f.status].color, transparent: true, opacity: 0.7, side: THREE.DoubleSide, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    }));
    m.renderOrder = 3;
    m.raycast = () => {}; // picking goes through the main mesh
    f._mesh = m;
    featGroup.add(m);
  });
}
function refreshFeatureColors() {
  for (const f of S.insp.features) f._mesh?.material.color.set(STATUS[f.status].color);
}
function buildMarkMeshes() {
  markGroup.clear();
  if (!S.model) return;
  const r = Math.max(S.model.diag * 0.012, 0.8);
  S.insp.marks.forEach((k, i) => {
    const mk = marker(new THREE.Color(MARK[k.kind].color), r);
    mk.position.fromArray(k.pos);
    const label = textSprite('M' + (i + 1), MARK[k.kind].color, 44);
    label.scale.multiplyScalar(S.model.diag * 0.09 / 0.04);
    label.position.fromArray(k.pos).add(new THREE.Vector3(0, 0, r * 3));
    markGroup.add(mk, label);
  });
}
const curFeature = () => S.insp.features[S.insp.cur] || null;
function gotoFeature(i) {
  const n = S.insp.features.length;
  if (!n) return;
  S.insp.cur = ((i % n) + n) % n;
  S.probe = [];
  panel.dirty = true;
  renderReportUI();
}
function nextUnchecked() {
  const n = S.insp.features.length;
  for (let k = 1; k <= n; k++) {
    const i = (S.insp.cur + k) % n;
    if (S.insp.features[i].status === 'unchecked') return gotoFeature(i);
  }
}
function setStatus(st) {
  const f = curFeature();
  if (!f) return;
  f.status = st;
  refreshFeatureColors();
  saveInsp();
  if (st !== 'unchecked') nextUnchecked();
}
function selectFeatureAt(faceIndex) {
  const fi = triToFeature[faceIndex] ?? -1;
  if (fi >= 0) gotoFeature(fi);
  return fi >= 0;
}
function addMark(kind, local) {
  S.insp.marks.push({ kind, pos: local.toArray().map((v) => +v.toFixed(4)), note: '', at: Date.now() });
  buildMarkMeshes();
  saveInsp();
}
function setDecision(d) {
  S.insp.decision = d;
  S.insp.decidedAt = Date.now();
  saveInsp();
}

function makeGizmo(diag, center) {
  const g = new THREE.Group();
  g.position.copy(center);
  const len = diag * 0.45, r = diag * 0.006;
  for (const a of AXES) {
    const col = new THREE.Color(AXIS_COL[a]);
    const arm = new THREE.Group();
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 10), new THREE.MeshBasicMaterial({ color: col, depthTest: false, transparent: true }));
    shaft.position.y = len / 2;
    const cone = new THREE.Mesh(new THREE.ConeGeometry(r * 3, r * 8, 12), new THREE.MeshBasicMaterial({ color: col, depthTest: false, transparent: true }));
    cone.position.y = len + r * 4;
    const label = textSprite(a.toUpperCase(), AXIS_COL[a], 48);
    label.scale.multiplyScalar(diag * 0.12 / 0.04);
    label.position.y = len + r * 14;
    arm.add(shaft, cone, label);
    if (a === 'x') arm.rotation.z = -Math.PI / 2;
    if (a === 'z') arm.rotation.x = Math.PI / 2;
    arm.userData.axis = a;
    arm.traverse((o) => { o.renderOrder = 12; });
    g.add(arm);
  }
  return g;
}

function updateGizmoHighlight() {
  if (!S.model) return;
  S.model.gizmo.visible = S.showAxes && S.display !== 'hidden';
  for (const arm of S.model.gizmo.children) {
    const on = S.rotLock === 'free' || S.rotLock === arm.userData.axis || S.moveLock === arm.userData.axis;
    arm.traverse((o) => { if (o.material) o.material.opacity = on ? 1 : 0.25; });
    arm.scale.setScalar(S.rotLock === arm.userData.axis ? 1.25 : 1);
  }
}

function applyDisplay() {
  const m = S.model;
  if (!m) return;
  const mat = m.mesh.material;
  m.mesh.visible = S.display === 'ghost' || S.display === 'solid';
  m.edges.visible = S.display !== 'hidden';
  mat.transparent = S.display === 'ghost';
  mat.opacity = S.display === 'ghost' ? 0.4 : 1;
  mat.depthWrite = S.display !== 'ghost';
  mat.needsUpdate = true;
  updateGizmoHighlight();
}

function setPoseMatrix(m4) {
  m4.decompose(modelRoot.position, modelRoot.quaternion, modelRoot.scale);
  modelRoot.updateMatrixWorld(true);
}

function baseQuat() {
  // CAD files are usually Z-up; WebGL world is Y-up.
  return S.zUp ? new THREE.Quaternion().setFromAxisAngle(AXIS_V.x, -Math.PI / 2) : new THREE.Quaternion();
}

function centerWorld() {
  return modelRoot.localToWorld(S.model.center.clone());
}

// place the model so its bounding-box centre sits at `c` (world), with quaternion q and user scale s
function setPose(q, c, s = S.userScale) {
  S.userScale = s;
  modelRoot.quaternion.copy(q);
  modelRoot.scale.setScalar(s * MM);
  const off = S.model.center.clone().multiplyScalar(s * MM).applyQuaternion(q);
  modelRoot.position.copy(c).sub(off);
  modelRoot.updateMatrixWorld(true);
}

function placeForDesktop() {
  S.userScale = 1;
  setPose(baseQuat(), new THREE.Vector3(0, 0, 0), 1);
  const r = S.model.diag * MM;
  controls.target.set(0, 0, 0);
  camera.position.set(0.8 * r, 0.6 * r, 1.0 * r);
  camera.near = r / 2000;
  camera.far = r * 50;
  camera.updateProjectionMatrix();
}

let vrStartQuat = new THREE.Quaternion();
function placeOnTable() {
  if (!S.model) return;
  const q = baseQuat();
  // height of the lowest point after rotation, so the part rests on the table
  const box = S.model.geom.boundingBox.clone();
  const pts = [];
  for (let i = 0; i < 8; i++) pts.push(new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z));
  const rel = pts.map((p) => p.sub(S.model.center).multiplyScalar(S.userScale * MM).applyQuaternion(q));
  const minY = Math.min(...rel.map((p) => p.y));
  setPose(q, new THREE.Vector3(TABLE_POS.x, TABLE_TOP - minY + 0.0005, TABLE_POS.z + 0.15));
  vrStartQuat = q.clone();
}

function placeInFront() {
  if (!S.model) return;
  setPose(baseQuat(), new THREE.Vector3(0, 1.1, -0.6), 1);
}

// ---------- picking datum points on the model (flat page) ----------
const raycaster = new THREE.Raycaster();
raycaster.firstHitOnly = true;
let downAt = null;
canvas.addEventListener('pointerdown', (e) => { downAt = [e.clientX, e.clientY]; });
canvas.addEventListener('pointerup', (e) => {
  if (!downAt || !S.model || renderer.xr.isPresenting) return;
  const moved = Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]);
  downAt = null;
  if (moved > 6) return;
  if (S.modelPicks.length >= 6) { status('All 6 datum points picked. Undo to change one.', 'warn'); return; }
  const rect = canvas.getBoundingClientRect();
  const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  modelRoot.updateMatrixWorld(true);
  const hit = raycaster.intersectObject(S.model.mesh, false)[0];
  if (!hit) return;
  S.modelPicks.push(modelRoot.worldToLocal(hit.point.clone()).toArray());
  refreshPicks();
});

function marker(color, radius) {
  const m = new THREE.Mesh(new THREE.SphereGeometry(radius, 16, 12), new THREE.MeshBasicMaterial({ color, depthTest: false, transparent: true }));
  m.renderOrder = 10;
  return m;
}

function refreshPicks() {
  if (S.model) localStorage.setItem('picks:' + S.model.name, JSON.stringify(S.modelPicks));
  pickMarkers.clear();
  const r = S.model ? Math.max(S.model.diag * 0.006, 0.3) : 1;
  S.modelPicks.forEach((p, i) => {
    const m = marker(DCOL[STEPS[i].d], r);
    m.position.fromArray(p);
    pickMarkers.add(m);
  });
  const ul = $('steps');
  ul.innerHTML = '';
  STEPS.forEach((s, i) => {
    const li = document.createElement('li');
    li.className = 'd' + s.d + (i < S.modelPicks.length ? ' done' : i === S.modelPicks.length ? ' cur' : '');
    const p = S.modelPicks[i];
    li.innerHTML = `<b>${s.key}</b> ${s.label}` + (p ? `<span>${p.map((v) => v.toFixed(3)).join(', ')}</span>` : '');
    ul.appendChild(li);
  });
  const ready = S.model && S.modelPicks.length === 6;
  $('enterAR').disabled = !xr.ar;
  $('enterVR').disabled = !xr.vr;
  $('pickHint').textContent = !S.model ? 'Load a model first.'
    : ready ? 'All 6 points picked. 3-2-1 alignment is available in AR.'
    : `Click on the model: ${STEPS[S.modelPicks.length].label}. Drag to rotate, scroll/pinch to zoom. (Only for precise 3-2-1 alignment in AR; grab-and-place works without it.)`;
}

$('undo').onclick = () => { S.modelPicks.pop(); refreshPicks(); };
$('clear').onclick = () => { S.modelPicks = []; refreshPicks(); };
$('zup').onchange = (e) => { S.zUp = e.target.checked; if (S.model) placeForDesktop(); };

$('file').onchange = async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  status(`Opening ${f.name} (${(f.size / 1048576).toFixed(1)} MB) …`);
  try { await loadBuffer(f.name, await f.arrayBuffer()); } catch (err) { status(err.message, 'err'); console.error(err); }
  e.target.value = ''; // allow picking the same file again
};

// Works fully on the headset. A server list appears only when a developer serves the page with serve.py.
const pcUrl = (path) => path;
const SAMPLES = ['P24R5W1008880037.IGS', 'sample-plate-120x80.stl', 'sample-cube-10mm.igs']; // bundled with the app (offline)
// Big bar at the bottom of the page: one tap from "model loaded" to seeing it in the headset
// (the browser needs a tap to enter VR, so it cannot start by itself after a file loads).
function showGoBar(mode) {
  const bar = $('goBar');
  if (!bar) return;
  const back = S.returnTo;
  if (mode === 'pick') {
    $('goMsg').textContent = 'Choose the model file to view in the headset';
    $('goPick').hidden = false; $('goVR').hidden = true; $('goAR').hidden = true;
  } else {
    $('goMsg').textContent = `✓ ${S.model.name} loaded — ${S.insp.features.length} features`;
    $('goPick').hidden = true; $('goVR').hidden = !xr.vr; $('goAR').hidden = !xr.ar;
    $('goVR').textContent = back === 'vr' ? 'Back to VR ▶' : 'View in VR ▶';
    $('goAR').textContent = back === 'ar' ? 'Back to AR ▶' : 'Check on real part (AR) ▶';
    $('goVR').classList.toggle('primary', back !== 'ar');
    $('goAR').classList.toggle('primary', back === 'ar');
  }
  bar.hidden = false;
}
function hideGoBar() { if ($('goBar')) $('goBar').hidden = true; }
if ($('goBar')) {
  $('goVR').onclick = () => { hideGoBar(); S.returnTo = null; startXR('vr'); };
  $('goAR').onclick = () => { hideGoBar(); S.returnTo = null; startXR('ar'); };
  $('goPick').onclick = () => $('file').click();
  $('goClose').onclick = () => { hideGoBar(); S.returnTo = null; };
}
if ($('zoomIn')) {
  const dolly = (k) => { camera.position.sub(controls.target).multiplyScalar(k).add(controls.target); controls.update(); };
  $('zoomIn').onclick = () => dolly(1 / 1.3);
  $('zoomOut').onclick = () => dolly(1.3);
  $('zoomFit').onclick = () => { if (S.model) placeForDesktop(); };
}
function fillBuiltIn() {
  const sel = $('builtIn');
  if (!sel) return;
  sel.innerHTML = SAMPLES.map((n) => `<option>${n}</option>`).join('');
  $('loadBuiltIn').onclick = () => loadServerModel(sel.value).catch((err) => { status(err.message, 'err'); console.error(err); });
}
fillBuiltIn();
async function listServerModels() {
  try {
    const r = await fetch(pcUrl('api/models'), { cache: 'no-store' });
    if (!r.ok) throw 0;
    const list = await r.json();
    S.serverModels = list.map((m) => m.name);
    const sel = $('serverModels');
    sel.innerHTML = '<option value="">— choose —</option>' + list.map((m) => `<option>${m.name.replace(/</g, '&lt;')}</option>`).join('');
    $('serverRow').hidden = list.length === 0;
  } catch {
    S.serverModels = [];
    $('serverRow').hidden = true;
  }
  if (typeof panel !== 'undefined') panel.dirty = true;
}
async function loadServerModel(name) {
  status(`Downloading ${name} from the PC …`);
  const r = await fetch(pcUrl('models/' + encodeURIComponent(name)), { cache: 'no-store' });
  if (!r.ok) throw new Error('Download failed: ' + r.status);
  await loadBuffer(name, await r.arrayBuffer());
}
$('loadServer').onclick = async () => {
  const name = $('serverModels').value;
  if (!name) return;
  try { await loadServerModel(name); } catch (err) { status(err.message, 'err'); console.error(err); }
};
listServerModels();
refreshRecent();

// load a model while inside VR / AR (from the Models tab of the 3D menu)
async function loadInXR(src, name) {
  S.loading = name;
  panel.dirty = true;
  await new Promise((r) => setTimeout(r, 120)); // let the menu show "Loading" before the work blocks
  try {
    if (src === 'pc') await loadServerModel(name);
    else await loadBuffer(name, await readRecent(name));
    if (S.xrMode === 'vr') { S.userScale = 1; placeOnTable(); }
    else if (S.xrMode === 'ar') startPlace();
    S.tab = 'move';
  } catch (err) {
    status(err.message, 'err');
    console.error(err);
  } finally {
    S.loading = null;
    panel.dirty = true;
  }
}

// ---------- deviation (point to CAD surface) ----------
const _tri = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
function deviationAt(world) {
  modelRoot.updateMatrixWorld(true);
  const local = modelRoot.worldToLocal(world.clone());
  const hit = S.model.geom.boundsTree.closestPointToPoint(local, {});
  if (!hit) return null;
  const idx = S.model.geom.index.array, pos = S.model.geom.attributes.position;
  for (let k = 0; k < 3; k++) _tri[k].fromBufferAttribute(pos, idx[hit.faceIndex * 3 + k]);
  const n = new THREE.Vector3().subVectors(_tri[1], _tri[0]).cross(new THREE.Vector3().subVectors(_tri[2], _tri[0])).normalize();
  const d = local.clone().sub(hit.point);
  const sign = d.dot(n) >= 0 ? 1 : -1;
  return { dist: hit.distance, signed: sign * hit.distance, d, local };
}

// ---------- XR support / sessions ----------
const xr = { vr: false, ar: false };
async function checkXR() {
  if (!navigator.xr) {
    $('xrNote').textContent = window.isSecureContext
      ? 'WebXR not available. Open this page in the Meta Quest Browser (or add ?emulate to the address for a desktop demo).'
      : 'WebXR needs a secure page: open via https:// or http://localhost (see README).';
    return;
  }
  [xr.vr, xr.ar] = await Promise.all([
    navigator.xr.isSessionSupported('immersive-vr').catch(() => false),
    navigator.xr.isSessionSupported('immersive-ar').catch(() => false),
  ]);
  $('xrNote').textContent = `VR: ${xr.vr ? 'available' : 'not available'} · AR passthrough: ${xr.ar ? 'available' : 'not available'}` +
    (EMULATE ? ' · desktop emulator ON (use the emulator panel to move headset, controllers, hands)' : '');
  refreshPicks();
}
checkXR();

async function startXR(mode) {
  try {
    const opts = mode === 'ar'
      ? { requiredFeatures: ['local-floor'], optionalFeatures: ['hand-tracking'] }
      : { requiredFeatures: ['local-floor'], optionalFeatures: ['hand-tracking', 'bounded-floor'] };
    if (EMULATE) { // emulator draws into the page canvas: make it full-window first
      document.body.classList.add('xr');
      renderer.setSize(innerWidth, innerHeight, false);
    }
    const session = await navigator.xr.requestSession(mode === 'ar' ? 'immersive-ar' : 'immersive-vr', opts);
    await renderer.xr.setSession(session);
    session.addEventListener('end', onXREnd);
    S.xrMode = mode;
    controls.enabled = false;
    document.body.classList.add('xr');
    panelPlaced = false;
    probeMarkers.clear();
    if (mode === 'ar') {
      scene.background = null;
      renderer.setClearColor(0x000000, 0);
      env.visible = false;
      S.trueScale = true;
      startPlace();
    } else {
      scene.background = BG_VR;
      env.visible = true;
      if (S.display === 'ghost') { S.display = 'solid'; applyDisplay(); } // easier to see in the headset
      hud.visible = false;
      realMarkers.clear();
      S.userScale = 1;
      placeOnTable();
    }
    if (!S.model) S.tab = 'models'; // no model yet: open the model list first
    hideGoBar();
    panel.mesh.visible = true;
    panel.dirty = true;
  } catch (err) {
    status(`Could not start ${mode.toUpperCase()}: ${err.message}`, 'err');
  }
}
$('enterVR').onclick = () => startXR('vr');
$('enterAR').onclick = () => startXR('ar');

function onXREnd() {
  setTimeout(() => { renderReportUI(); $('reportSec')?.scrollIntoView({ behavior: 'smooth' }); }, 100);
  S.xrMode = null;
  scene.background = BG_DESK;
  env.visible = false;
  controls.enabled = true;
  document.body.classList.remove('xr');
  hud.visible = false;
  panel.mesh.visible = false;
  grabbers.length = 0;
  onResize();
  placeForDesktop();
  S.aligned = false;
}

function startPlace() {
  arHome = null;
  S.arState = 'place';
  S.aligned = false;
  S.userScale = 1;
  S.realPicks = [];
  realMarkers.clear();
  placeInFront();
  hud.visible = true;
  S.tab = 'move';
  arMsg = '';
}
function lockPlacement() {
  S.arState = 'inspect';
  if (!S.aligned) S.insp.alignment = { method: 'Manual placement in AR (grab + axis locks + nudge)' };
  S.tool = 'grab';
  saveInsp();
}
function nudge(axis, mm) {
  if (S.userScale !== 1) { arMsg = 'Press 1:1 first: nudge steps are exact mm only at true size.'; panel.dirty = true; return; }
  const a = lockAxisWorld(axis, modelRoot.quaternion);
  modelRoot.position.addScaledVector(a, mm * MM);
  modelRoot.updateMatrixWorld(true);
  if (S.insp.alignment && !/nudge/.test(S.insp.alignment.method)) S.insp.alignment.method += ' + manual nudge';
}
function startCapture() {
  if (S.modelPicks.length !== 6) { arMsg = 'For 3-2-1: first click the 6 datum points on the model on the flat page (section 3).'; return; }
  S.arState = 'capture';
  S.aligned = false;
  S.realPicks = [];
  realMarkers.clear();
  probeMarkers.clear();
  placeInFront();
  hud.visible = true;
}

// ---------- controllers + hands ----------
const handFactory = new XRHandModelFactory();
handFactory.setPath('vendor/hands/'); // WebXR generic hand models, stored in the app
const rayGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -1)]);
const ctrls = [0, 1].map((i) => {
  const c = renderer.xr.getController(i);
  scene.add(c);
  // ray
  const ray = new THREE.Line(rayGeo, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.6 }));
  ray.scale.z = 2;
  c.add(ray);
  // AR measuring tip
  const tip = new THREE.Group();
  const dot = new THREE.Mesh(new THREE.SphereGeometry(0.0015, 12, 8), new THREE.MeshBasicMaterial({ color: 0xff2d55, depthTest: false }));
  dot.renderOrder = 20;
  const cross = new THREE.LineSegments(
    new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-0.008, 0, 0), new THREE.Vector3(0.008, 0, 0),
      new THREE.Vector3(0, -0.008, 0), new THREE.Vector3(0, 0.008, 0),
      new THREE.Vector3(0, 0, -0.008), new THREE.Vector3(0, 0, 0.008),
    ]),
    new THREE.LineBasicMaterial({ color: 0xff2d55, depthTest: false }),
  );
  cross.renderOrder = 20;
  tip.add(dot, cross);
  tip.visible = false;
  c.add(tip);
  // cursor where the ray hits
  const cursor = new THREE.Mesh(new THREE.RingGeometry(0.004, 0.006, 24), new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false, side: THREE.DoubleSide }));
  cursor.renderOrder = 21;
  cursor.visible = false;
  scene.add(cursor);
  c.userData = { i, tip, ray, cursor, prev: [], hand: 'none', calibrated: false, rms: null, isHand: false, hit: null };
  c.addEventListener('connected', (e) => {
    const src = e.data;
    c.userData.source = src;
    c.userData.hand = src.handedness;
    c.userData.isHand = !!src.hand;
    try {
      const saved = JSON.parse(localStorage.getItem('tip:' + src.handedness));
      if (saved) { tip.position.fromArray(saved.tip); c.userData.calibrated = true; c.userData.rms = saved.rms; }
    } catch { /* none */ }
  });
  c.addEventListener('disconnected', () => { c.userData.source = null; releaseGrab(c); cursor.visible = false; });
  c.addEventListener('selectstart', () => onSelectStart(c));
  c.addEventListener('selectend', () => onSelectEnd(c));
  c.addEventListener('squeezestart', () => onSqueezeStart(c));
  c.addEventListener('squeezeend', () => onSqueezeEnd(c));
  return c;
});
const hands = [0, 1].map((i) => {
  const h = renderer.xr.getHand(i);
  h.add(handFactory.createHandModel(h, 'mesh'));
  scene.add(h);
  h.userData = { poked: false };
  return h;
});

function tipWorld(c) { return c.userData.tip.getWorldPosition(new THREE.Vector3()); }
function haptic(c, v = 0.6, ms = 60) {
  try { c.userData.source?.gamepad?.hapticActuators?.[0]?.pulse(v, ms); } catch { /* optional */ }
}

const _m = new THREE.Matrix4();
function setRay(c) {
  _m.identity().extractRotation(c.matrixWorld);
  raycaster.ray.origin.setFromMatrixPosition(c.matrixWorld);
  raycaster.ray.direction.set(0, 0, -1).applyMatrix4(_m);
  raycaster.near = 0;
  raycaster.far = 10;
}

function clippedAway(p) {
  return S.section.axis && sectionPlane.distanceToPoint(p) < 0;
}

// what does this controller's ray hit? panel first, then model
function rayHit(c) {
  setRay(c);
  if (panel.mesh.visible) {
    raycaster.firstHitOnly = true;
    const h = raycaster.intersectObject(panel.mesh, false)[0];
    if (h) return { kind: 'panel', point: h.point, uv: h.uv, distance: h.distance };
  }
  if (S.model && S.model.mesh.parent && S.display !== 'hidden') {
    raycaster.firstHitOnly = !S.section.axis;
    const hits = raycaster.intersectObject(S.model.mesh, false);
    const h = hits.find((x) => !clippedAway(x.point));
    if (h) return { kind: 'model', point: h.point, distance: h.distance, face: h.face, faceIndex: h.faceIndex };
  }
  return null;
}

// ---------- grabbing with locks ----------
const grabbers = []; // controllers currently holding the model
let grabStart = null;

function ctrlPose(c) {
  const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
  c.matrixWorld.decompose(p, q, s);
  return { p, q };
}

function snapshotGrab() {
  grabStart = {
    quat: modelRoot.quaternion.clone(),
    center: centerWorld(),
    scale: S.userScale,
    ctrl: grabbers.map((c) => ctrlPose(c)),
  };
  if (grabbers.length === 2) {
    grabStart.mid = grabStart.ctrl[0].p.clone().add(grabStart.ctrl[1].p).multiplyScalar(0.5);
    grabStart.dist = grabStart.ctrl[0].p.distanceTo(grabStart.ctrl[1].p);
  }
}

function startGrab(c) {
  if (!S.model || grabbers.includes(c)) return;
  if (!(S.xrMode === 'vr' || (S.xrMode === 'ar' && S.arState === 'place'))) return;
  if (S.xrMode === 'ar') arHome = null; // moved by hand: 1:1 keeps the new spot
  grabbers.push(c);
  if (grabbers.length > 2) grabbers.shift();
  snapshotGrab();
  haptic(c, 0.4, 40);
}
function releaseGrab(c) {
  const i = grabbers.indexOf(c);
  if (i < 0) return;
  grabbers.splice(i, 1);
  if (grabbers.length) snapshotGrab(); else grabStart = null;
  panel.dirty = true;
}

// keep only the part of rotation q that turns about unit axis a (swing-twist)
function twist(q, a) {
  const d = q.x * a.x + q.y * a.y + q.z * a.z;
  const t = new THREE.Quaternion(a.x * d, a.y * d, a.z * d, q.w);
  const l = t.length();
  return l < 1e-9 ? new THREE.Quaternion() : t.normalize();
}

function lockAxisWorld(axis, quat) {
  return AXIS_V[axis].clone().applyQuaternion(quat).normalize();
}

function constrainMove(delta, startQuat) {
  if (S.moveLock === 'pin') return delta.set(0, 0, 0);
  if (S.moveLock === 'free') return delta;
  const a = lockAxisWorld(S.moveLock, startQuat);
  return a.multiplyScalar(delta.dot(a));
}

function updateGrab() {
  if (!grabbers.length || !grabStart) return;
  const now = grabbers.map((c) => ctrlPose(c));
  let q = grabStart.quat.clone();
  let center = grabStart.center.clone();
  let scale = grabStart.scale;
  if (grabbers.length === 1) {
    let dq = now[0].q.clone().multiply(grabStart.ctrl[0].q.clone().invert());
    if (S.rotLock !== 'free') {
      const a = lockAxisWorld(S.rotLock, grabStart.quat);
      dq = twist(dq, a);
      if (S.snap) {
        const ang = 2 * Math.atan2(dq.x * a.x + dq.y * a.y + dq.z * a.z, dq.w);
        const step = THREE.MathUtils.degToRad(15);
        dq.setFromAxisAngle(a, Math.round(ang / step) * step);
      }
    }
    q = dq.multiply(grabStart.quat);
    center.add(constrainMove(now[0].p.clone().sub(grabStart.ctrl[0].p), grabStart.quat));
  } else {
    const mid = now[0].p.clone().add(now[1].p).multiplyScalar(0.5);
    center.add(constrainMove(mid.sub(grabStart.mid), grabStart.quat));
    if (!S.trueScale) {
      const d = now[0].p.distanceTo(now[1].p);
      scale = THREE.MathUtils.clamp(grabStart.scale * d / Math.max(grabStart.dist, 1e-3), 0.05, 200);
    }
  }
  setPose(q, center, scale);
}

function rotateAboutCenter(axis, deg) {
  if (!S.model) return;
  const a = axis === 'world-y' ? AXIS_V.y.clone() : lockAxisWorld(axis, modelRoot.quaternion);
  const dq = new THREE.Quaternion().setFromAxisAngle(a, THREE.MathUtils.degToRad(deg));
  const c = centerWorld();
  setPose(dq.multiply(modelRoot.quaternion.clone()), c);
  keepAboveTable();
}

let arHome = null; // AR: exact pose on the real part, saved before zooming away from 1:1
function zoomTo(k) {
  if (!S.model) return;
  if (S.xrMode === 'ar' && S.userScale === 1 && Math.abs(k - 1) > 1e-6) {
    arHome = { p: modelRoot.position.clone(), q: modelRoot.quaternion.clone() };
  }
  if (Math.abs(k - 1) < 0.02) {
    S.trueScale = true;
    if (S.xrMode === 'ar' && arHome) {
      S.userScale = 1;
      modelRoot.position.copy(arHome.p);
      modelRoot.quaternion.copy(arHome.q);
      modelRoot.scale.setScalar(MM);
      modelRoot.updateMatrixWorld(true);
      arHome = null;
      panel.dirty = true;
      return;
    }
    setScale(1);
    S.userScale = 1;
  } else {
    S.trueScale = false;
    setScale(k);
  }
  panel.dirty = true;
}
const zoomBy = (f) => zoomTo(S.userScale * f);
function setScale(s) {
  const c = centerWorld();
  setPose(modelRoot.quaternion.clone(), c, THREE.MathUtils.clamp(s, 0.05, 200));
  keepAboveTable();
}

// in VR, never let the part sink into the table top
function keepAboveTable() {
  if (S.xrMode !== 'vr' || !S.model) return;
  const box = new THREE.Box3().setFromObject(S.model.mesh);
  if (box.min.y < TABLE_TOP) {
    modelRoot.position.y += TABLE_TOP - box.min.y + 0.0005;
    modelRoot.updateMatrixWorld(true);
  }
}

// ---------- measure ----------
function addMeasurePoint(local) {
  const r = S.model.diag * 0.007;
  const mk = marker(0xff9f0a, r);
  mk.position.copy(local);
  measureGroup.add(mk);
  S.measurePts.push(local.clone());
  if (S.measurePts.length === 2) {
    const [a, b] = S.measurePts;
    const dist = a.distanceTo(b);
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([a, b]), new THREE.LineBasicMaterial({ color: 0xff9f0a, depthTest: false }));
    line.renderOrder = 11;
    const label = textSprite(`${dist.toFixed(2)} mm`, '#ff9f0a', 40);
    label.scale.multiplyScalar(S.model.diag * 0.18 / 0.04);
    label.position.copy(a).add(b).multiplyScalar(0.5);
    measureGroup.add(line, label);
    const d = b.clone().sub(a);
    S.measures.push({ dist, d });
    S.measurePts = [];
  }
  panel.dirty = true;
}

// ---------- section cut ----------
function updateSection() {
  const m = S.model;
  if (!m) return;
  const mats = [m.mesh.material, m.edges.material, ...featGroup.children.map((c) => c.material)];
  if (!S.section.axis) {
    for (const mt of mats) mt.clippingPlanes = null;
    m.sectionViz.visible = false;
    return;
  }
  const a = S.section.axis;
  const localPt = m.center.clone();
  localPt[a] += S.section.offset;
  const nWorld = lockAxisWorld(a, modelRoot.quaternion).negate(); // keep the "minus" side
  sectionPlane.setFromNormalAndCoplanarPoint(nWorld, modelRoot.localToWorld(localPt.clone()));
  for (const mt of mats) mt.clippingPlanes = [sectionPlane];
  const v = m.sectionViz;
  v.visible = true;
  v.position.copy(localPt);
  v.rotation.set(0, 0, 0);
  const sz = m.size.clone().multiplyScalar(1.15);
  if (a === 'x') { v.rotation.y = Math.PI / 2; v.scale.set(sz.z, sz.y, 1); }
  if (a === 'y') { v.rotation.x = Math.PI / 2; v.scale.set(sz.x, sz.z, 1); }
  if (a === 'z') { v.scale.set(sz.x, sz.y, 1); }
}

function setSection(axis) {
  S.section.axis = axis;
  S.section.offset = 0;
}
function moveSection(mm) {
  if (!S.section.axis || !S.model) return;
  const half = S.model.size[S.section.axis] / 2 + 1;
  S.section.offset = THREE.MathUtils.clamp(S.section.offset + mm, -half, half);
}

// ---------- 3D menu panel (ray click, pinch, or finger poke) ----------
const PW = 1024, PH = 1480;
const panel = (() => {
  const cv = document.createElement('canvas');
  cv.width = PW; cv.height = PH;
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  const w = 0.42;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, w * PH / PW), new THREE.MeshBasicMaterial({ map: tex, transparent: true }));
  mesh.visible = false;
  mesh.renderOrder = 5;
  scene.add(mesh);
  return { cv, ctx: cv.getContext('2d'), tex, mesh, w, buttons: [], hover: new Set(), dirty: true, key: '' };
})();
let panelPlaced = false;
const REPORT_LINES = 5;
const reportPreview = (() => {
  const w = 0.42, h = w * 760 / 1200;
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true }));
  m.position.set(panel.w / 2 + 0.015 + w / 2, panel.w * PH / PW / 2 - h / 2, 0);
  m.raycast = () => {};
  m.visible = false;
  panel.mesh.add(m);
  return m;
})();
let previewFor = '';
function updateReportPreview() {
  if (!S.model) return;
  const v = renderViews();
  new THREE.TextureLoader().load(v.iso, (t) => {
    t.colorSpace = THREE.SRGBColorSpace;
    reportPreview.material.map?.dispose();
    reportPreview.material.map = t;
    reportPreview.material.needsUpdate = true;
  });
  previewFor = JSON.stringify(S.insp.features.map((f) => f.status)) + S.model.name + S.insp.marks.length;
}

function B(text, active, onClick, opts = {}) { return { text, active, onClick, ...opts }; }

function panelRows() {
  const rows = [];
  const rl = (a) => () => { S.rotLock = a; updateGizmoHighlight(); };
  const ml = (a) => () => { S.moveLock = a; updateGizmoHighlight(); };
  const tab = (id, text) => B(text, S.tab === id, () => { S.tab = id; });
  if (S.kb) return keyboardRows();
  rows.push({ label: '', items: [tab('models', 'Models'), tab('points', 'Points'), tab('move', 'Move'), tab('view', 'View'), tab('inspect', 'Inspect'), tab('finish', 'Report'),
    B('Exit', false, () => renderer.xr.getSession()?.end(), { color: '#ff6961' })] });
  const lockRows = () => {
    rows.push({ label: 'ROTATE LOCK — turn only about this model axis   (B / Y cycles)', items: [
      B('Free', S.rotLock === 'free', rl('free')),
      B('X', S.rotLock === 'x', rl('x'), { color: AXIS_COL.x }),
      B('Y', S.rotLock === 'y', rl('y'), { color: AXIS_COL.y }),
      B('Z', S.rotLock === 'z', rl('z'), { color: AXIS_COL.z }),
      B('Snap 15°', S.snap, () => { S.snap = !S.snap; }),
    ] });
    rows.push({ label: 'MOVE LOCK — slide only along this model axis', items: [
      B('Free', S.moveLock === 'free', ml('free')),
      B('X', S.moveLock === 'x', ml('x'), { color: AXIS_COL.x }),
      B('Y', S.moveLock === 'y', ml('y'), { color: AXIS_COL.y }),
      B('Z', S.moveLock === 'z', ml('z'), { color: AXIS_COL.z }),
      B('Pin', S.moveLock === 'pin', ml('pin')),
    ] });
  };
  const ax = S.rotLock === 'free' ? 'world-y' : S.rotLock;
  if (S.tab === 'models') {
    const cut = (t) => (t.length > 26 ? t.slice(0, 25) + '…' : t);
    const all = [...S.recent.map((f) => ({ src: 'dev', name: f.name })),
      ...SAMPLES.filter((n) => !S.recent.some((f) => f.name === n)).map((n) => ({ src: 'pc', name: n, sample: true }))];
    const per = 8, pages = Math.max(1, Math.ceil(all.length / per));
    S.modelPage = Math.min(S.modelPage, pages - 1);
    const show = all.slice(S.modelPage * per, S.modelPage * per + per);
    for (let i = 0; i < show.length; i += 2) {
      const pair = show.slice(i, i + 2);
      const lbl = i === 0 ? `MODELS ON THIS HEADSET   (page ${S.modelPage + 1}/${pages})` : `models${i}`;
      rows.push({ label: lbl, hideLabel: i > 0, items: pair.map((m) => B((m.sample ? 'Sample · ' : '') + cut(m.name), S.model?.name === m.name, () => loadInXR(m.src, m.name))) });
    }
    rows.push({ label: 'LIST', items: [
      B('◀ Page', false, () => { S.modelPage = Math.max(0, S.modelPage - 1); }),
      B('Page ▶', false, () => { S.modelPage = Math.min(pages - 1, S.modelPage + 1); }),
      B('Refresh', false, () => refreshRecent()),
    ] });
    const q = $('quality'), u = $('units');
    const cycle = (sel) => { sel.selectedIndex = (sel.selectedIndex + 1) % sel.options.length; };
    rows.push({ label: 'LOAD SETTINGS (used for the next model you open)', items: [
      B('Quality: ' + q.value, false, () => cycle(q)),
      B('Units: ' + u.value, false, () => cycle(u)),
      B('CAD Z-up', S.zUp, () => { S.zUp = !S.zUp; $('zup').checked = S.zUp; if (S.model && S.xrMode === 'vr') placeOnTable(); }),
    ] });
    rows.push({ label: 'FILE FROM HEADSET STORAGE (the browser opens its file picker only outside VR)', items: [
      B('Open new file from headset', false, () => { S.returnTo = S.xrMode; renderer.xr.getSession()?.end(); setTimeout(() => showGoBar('pick'), 300); }),
    ] });
  } else if (S.tab === 'points') {
    const n = S.modelPicks.length;
    rows.push({ label: n < 6 ? `3-2-1 DATUM POINTS ON THE MODEL — next: ${STEPS[n].label}` : '3-2-1 DATUM POINTS — all 6 picked', items: [
      B('Pick with ray', S.tool === 'datum', () => { S.tool = S.tool === 'datum' ? 'grab' : 'datum'; }, { color: '#ffd60a' }),
      B('Undo', false, () => { S.modelPicks.pop(); refreshPicks(); }),
      B('Clear all', false, () => { S.modelPicks = []; refreshPicks(); }),
    ] });
    rows.push({ label: 'PROGRESS', items: STEPS.map((st, i) => B(st.key + (i < n ? ' ✓' : ''), i < n, () => {}, { color: '#' + DCOL[st.d].toString(16).padStart(6, '0') })) });
    if (S.xrMode === 'ar' && n === 6) rows.push({ label: 'USE THEM ON THE REAL PART', items: [B('Start 3-2-1 on real part', false, () => { S.tab = 'move'; startCapture(); }, { color: '#30d158' })] });
  } else if (S.tab === 'move') {
    if (S.xrMode === 'ar') {
      rows.push({ label: 'PUT THE MODEL ON THE REAL JOB', items: [
        B('Grab & place', S.arState === 'place', () => startPlace()),
        B('3-2-1 points', S.arState === 'capture', () => startCapture()),
        B('Lock ✓', S.arState === 'inspect', () => lockPlacement(), { color: S.arState === 'inspect' ? undefined : '#30d158' }),
      ] });
      lockRows();
      const n = S.nudge;
      rows.push({ label: `NUDGE along model axes — ${n} mm per press`, items: [
        B('X−', false, () => nudge('x', -n), { color: AXIS_COL.x }), B('X+', false, () => nudge('x', n), { color: AXIS_COL.x }),
        B('Y−', false, () => nudge('y', -n), { color: AXIS_COL.y }), B('Y+', false, () => nudge('y', n), { color: AXIS_COL.y }),
        B('Z−', false, () => nudge('z', -n), { color: AXIS_COL.z }), B('Z+', false, () => nudge('z', n), { color: AXIS_COL.z }),
      ] });
      rows.push({ label: 'NUDGE STEP / FINE TURN', items: [
        B('0.5 mm', n === 0.5, () => { S.nudge = 0.5; }), B('1 mm', n === 1, () => { S.nudge = 1; }), B('5 mm', n === 5, () => { S.nudge = 5; }),
        B('Turn −0.5°', false, () => rotateAboutCenter(ax, -0.5)), B('Turn +0.5°', false, () => rotateAboutCenter(ax, 0.5)),
      ] });
    } else {
      lockRows();
      rows.push({ label: `QUICK TURN — about ${S.rotLock === 'free' ? 'vertical' : 'model ' + S.rotLock.toUpperCase()} axis`, items: [
        B('−90°', false, () => rotateAboutCenter(ax, -90)),
        B('+90°', false, () => rotateAboutCenter(ax, 90)),
        B('180°', false, () => rotateAboutCenter(ax, 180)),
        B('Reset pose', false, () => { S.userScale = 1; placeOnTable(); }),
      ] });
    }
  } else if (S.tab === 'view') {
    rows.push({ label: 'DISPLAY   (stick click cycles)', items: [
      B('Ghost', S.display === 'ghost', () => { S.display = 'ghost'; applyDisplay(); }),
      B('Solid', S.display === 'solid', () => { S.display = 'solid'; applyDisplay(); }),
      B('Edges', S.display === 'edges', () => { S.display = 'edges'; applyDisplay(); }),
      B('Hidden', S.display === 'hidden', () => { S.display = 'hidden'; applyDisplay(); }),
    ] });
    rows.push({ label: 'OVERLAYS', items: [
      B('Features', S.showFeatures, () => { S.showFeatures = !S.showFeatures; }),
      B('Marks', markGroup.visible, () => { markGroup.visible = !markGroup.visible; }),
      B('Axes', S.showAxes, () => { S.showAxes = !S.showAxes; updateGizmoHighlight(); }),
    ] });
    rows.push({ label: 'SECTION CUT' + (S.section.axis ? `   offset ${S.section.offset >= 0 ? '+' : ''}${S.section.offset.toFixed(1)} mm` : ''), items: [
      B('Off', !S.section.axis, () => setSection(null)),
      B('X', S.section.axis === 'x', () => setSection('x'), { color: AXIS_COL.x }),
      B('Y', S.section.axis === 'y', () => setSection('y'), { color: AXIS_COL.y }),
      B('Z', S.section.axis === 'z', () => setSection('z'), { color: AXIS_COL.z }),
      B('−10', false, () => moveSection(-10)), B('−1', false, () => moveSection(-1)),
      B('+1', false, () => moveSection(1)), B('+10', false, () => moveSection(10)),
    ] });
    rows.push({ label: 'TOOLS', items: [
      B(S.xrMode === 'vr' ? 'Grab' : 'Probe', S.tool === 'grab', () => { S.tool = 'grab'; }),
      B('Measure', S.tool === 'measure', () => { S.tool = 'measure'; S.measurePts = []; }),
      B('Clear measures', false, () => { measureGroup.clear(); S.measures = []; S.measurePts = []; probeMarkers.clear(); }),
      B('Menu here', false, () => placePanel(true)),
    ] });
  } else if (S.tab === 'inspect') {
    const f = curFeature();
    const n = S.insp.features.length;
    rows.push({ label: f ? `FEATURE ${S.insp.cur + 1} / ${n}  ·  ${featureLabel(f)}` : 'FEATURES — none detected (use marks)', items: [
      B('◀ Prev', false, () => gotoFeature(S.insp.cur - 1)),
      B('Next ▶', false, () => gotoFeature(S.insp.cur + 1)),
      B('Next unchecked', false, () => nextUnchecked()),
      B('Pick on model', S.tool === 'pick', () => { S.tool = S.tool === 'pick' ? 'grab' : 'pick'; }),
      B('Note…', false, () => { if (f) openKeyboard(`Note for ${f.id}`, f.note, (t) => { f.note = t; saveInsp(); }); }),
    ] });
    rows.push({ label: 'IS THIS FEATURE ON THE REAL JOB?   (A / X = OK)', items: [
      B('OK', f?.status === 'ok', () => setStatus('ok'), { color: STATUS.ok.color }),
      B('Missing', f?.status === 'missing', () => setStatus('missing'), { color: STATUS.missing.color }),
      B('Shifted', f?.status === 'shifted', () => setStatus('shifted'), { color: STATUS.shifted.color }),
      B('Wrong size', f?.status === 'wrongsize', () => setStatus('wrongsize'), { color: STATUS.wrongsize.color }),
      B('Reset', false, () => setStatus('unchecked')),
      B('All rest OK', false, () => {
        S.insp.features.forEach((x) => { if (x.status === 'unchecked') x.status = 'ok'; });
        refreshFeatureColors(); saveInsp();
      }),
    ] });
    rows.push({ label: 'MARK A SPOT  (point ray at model, or controller tip on the job in AR)', items: [
      B('Missing on job', S.tool === 'mark:missing-on-job', () => { S.tool = S.tool === 'mark:missing-on-job' ? 'grab' : 'mark:missing-on-job'; }, { color: MARK['missing-on-job'].color }),
      B('Extra on job', S.tool === 'mark:extra-on-job', () => { S.tool = S.tool === 'mark:extra-on-job' ? 'grab' : 'mark:extra-on-job'; }, { color: MARK['extra-on-job'].color }),
      B('Damage', S.tool === 'mark:damage', () => { S.tool = S.tool === 'mark:damage' ? 'grab' : 'mark:damage'; }, { color: MARK.damage.color }),
      B('Undo mark', false, () => { S.insp.marks.pop(); buildMarkMeshes(); saveInsp(); }),
      B('Note last mark…', false, () => { const k = S.insp.marks[S.insp.marks.length - 1]; if (k) openKeyboard(`Note for M${S.insp.marks.length}`, k.note, (t) => { k.note = t; saveInsp(); }); }),
    ] });
    if (S.xrMode === 'ar') {
      rows.push({ label: 'MEASURE THE REAL HOLE (3 tip points on its wall)', items: [
        B('Probe hole', S.tool === 'probe-hole', () => { S.tool = 'probe-hole'; S.probe = []; }, { color: '#64d2ff' }),
        B('Cancel', false, () => { S.tool = 'grab'; S.probe = []; }),
      ] });
    }
  } else {
    const sm = summary(S.insp);
    rows.push({ label: `FINAL DECISION (HITL) — system suggests ${DECISION[sm.suggestion].label}`, items: [
      B('ACCEPT', S.insp.decision === 'accept', () => setDecision('accept'), { color: '#30d158' }),
      B('REJECT', S.insp.decision === 'reject', () => setDecision('reject'), { color: '#ff453a' }),
      B('HOLD', S.insp.decision === 'hold', () => setDecision('hold'), { color: '#ffd60a' }),
    ] });
    const info = S.insp.info || (S.insp.info = {});
    const fld = (key, name) => B(`${name}: ${info[key] ? (info[key].length > 12 ? info[key].slice(0, 11) + '…' : info[key]) : '—'}`, false,
      () => openKeyboard(name, info[key] || '', (t) => { info[key] = t; saveInsp(); }));
    rows.push({ label: 'REPORT DETAILS (point and click to type)', items: [fld('partNo', 'Part no.'), fld('jobNo', 'Job no.')] });
    rows.push({ label: 'REPORT DETAILS 2', hideLabel: true, items: [fld('inspector', 'Inspector'), fld('remarks', 'Remarks')] });
    const pages = Math.max(1, Math.ceil((S.insp.features.length + S.insp.marks.length) / REPORT_LINES));
    rows.push({ label: `REPORT TABLE   page ${S.reportPage + 1}/${pages}`, items: [
      B('◀ Page', false, () => { S.reportPage = Math.max(0, S.reportPage - 1); }),
      B('Page ▶', false, () => { S.reportPage = Math.min(pages - 1, S.reportPage + 1); }),
      B('Refresh picture', false, () => updateReportPreview()),
    ] });
    const toTxt = info.emailTo ? (info.emailTo.length > 22 ? info.emailTo.slice(0, 21) + '…' : info.emailTo) : '—';
    rows.push({ label: `EMAIL PDF + ZIP${mailCfg().url ? '' : '   (not set up yet: flat page → Email setup)'}`, items: [
      B('To: ' + toTxt, false, () => openKeyboard('Email to (comma for several)', info.emailTo || '', (t) => { info.emailTo = t.replace(/\s+/g, ''); saveInsp(); }, { lower: true })),
      B('Send email', false, () => sendEmail().catch((err) => status(err.message, 'err')), { color: '#30d158' }),
    ] });
    const rec = recentEmails().filter((e) => e !== info.emailTo).slice(0, 3);
    if (rec.length) rows.push({ label: 'RECENT', hideLabel: true, items: rec.map((e) => B(e.length > 24 ? e.slice(0, 23) + '…' : e, false, () => { info.emailTo = e; saveInsp(); })) });
    rows.push({ label: 'SAVE ON THIS HEADSET → Downloads (ZIP = PDF, IGES, GLB, STL, OBJ, PLY, CSV, JSON)', items: [
      B('Save all (ZIP)', false, () => saveAllOnHeadset().catch((err) => status(err.message, 'err')), { color: '#64d2ff' }),
      B('Save PDF', false, () => doExport('pdf').catch((err) => status(err.message, 'err'))),
      B('Save GLB', false, () => doExport('glb').catch((err) => status(err.message, 'err'))),
    ] });
  }
  if (S.model && (S.xrMode === 'vr' || S.xrMode === 'ar')) {
    const ar = S.xrMode === 'ar';
    const note = ar ? (S.userScale === 1 ? 'on the real part (1:1)' : 'OFF the real part: 1:1 puts it back exactly')
      : 'view only, measurements stay true mm   (left stick also zooms)';
    rows.push({ label: `ZOOM  ×${S.userScale.toFixed(2)}   — ${note}`, big: true, items: [
      B('−', false, () => zoomBy(1 / 1.25), { color: '#64d2ff' }),
      B('+', false, () => zoomBy(1.25), { color: '#64d2ff' }),
      B('×10', S.userScale > 9.99 && S.userScale < 10.01, () => zoomTo(10)),
      B('Fit', false, () => zoomTo(0.5 / (S.model.diag * MM))),
      B('1:1', S.userScale === 1, () => zoomTo(1), { color: ar && S.userScale !== 1 ? '#30d158' : undefined }),
    ] });
  }
  return rows;
}

// ---------- in-VR keyboard (point and click, or poke with a finger) ----------
function openKeyboard(label, value, done, opts = {}) {
  S.kb = { label, value: value || '', done, caps: !opts.lower && !value, sym: false };
  panel.dirty = true;
}
function keyboardRows() {
  const k = S.kb;
  const type = (ch) => () => { k.value = (k.value + ch).slice(0, 200); if (k.caps && /[A-Za-z]/.test(ch) && k.value.length === 1) k.caps = false; };
  const keys = (str, id) => ({ label: id, hideLabel: true, items: [...str].map((ch) => {
    const c = k.sym ? ch : k.caps ? ch.toUpperCase() : ch;
    return B(c, false, type(c));
  }) });
  const rows = [];
  rows.push({ label: `${k.label.toUpperCase()}:   ${k.value}_`, items: [
    B('Done ✓', false, () => { const t = k.value.trim(); S.kb = null; k.done(t); }, { color: '#30d158' }),
    B('Cancel', false, () => { S.kb = null; }, { color: '#ff6961' }),
    B('Clear', false, () => { k.value = ''; }),
  ] });
  rows.push(keys('1234567890', 'K0'));
  if (k.sym) {
    rows.push(keys('-_/\\.,:;#&', 'K1'));
    rows.push(keys('()[]+=*@%Ø', 'K2'));
    rows.push(keys('°±<>!?\'"~|', 'K3'));
  } else {
    rows.push(keys('qwertyuiop', 'K1'));
    rows.push(keys('asdfghjkl-', 'K2'));
    rows.push(keys('zxcvbnm./,', 'K3'));
  }
  rows.push({ label: 'K4', hideLabel: true, items: [
    B('Shift', k.caps, () => { k.caps = !k.caps; }),
    B(k.sym ? 'ABC' : '#+=', k.sym, () => { k.sym = !k.sym; }),
    B('@', false, type('@')),
    B('.com', false, type('.com')),
    B('Space', false, type(' ')),
    B('⌫', false, () => { k.value = k.value.slice(0, -1); }),
  ] });
  return rows;
}

function panelReadout() {
  if (S.kb) return [['Point the ray at a key and pull TRIGGER, or poke keys with a finger.', '#9aa0a6']];
  const L = [];
  if (S.loading) L.push([`Loading ${S.loading} …`, '#ffd60a']);
  const st = S.lastStatus;
  const stLine = st && [st[0].slice(0, 66), st[1] === 'err' ? '#ff6961' : st[1] === 'ok' ? '#30d158' : '#9aa0a6'];
  if (S.tab === 'models') {
    if (stLine) L.push(stLine);
    L.push(['Every file you open once stays on this headset (offline).', '#9aa0a6']);
    L.push(['New file: "Open new file from headset" (Quest file picker).', '#9aa0a6']);
    return L;
  }
  if (!S.model) return L;
  if (S.tab === 'finish' && stLine) L.push(stLine);
  if (S.tab === 'inspect' || S.tab === 'finish') {
    const sm = summary(S.insp);
    L.push([`OK ${sm.c.ok}  Missing ${sm.c.missing}  Shifted ${sm.c.shifted}  Wrong size ${sm.c.wrongsize}  Not checked ${sm.c.unchecked}`, '#e8eaed']);
    L.push([`Marks: missing ${sm.m['missing-on-job']}  extra ${sm.m['extra-on-job']}  damage ${sm.m.damage}`, '#e8eaed']);
    const f = curFeature();
    if (S.tab === 'inspect' && f) {
      L.push([`${f.id}: ${STATUS[f.status].label}`, STATUS[f.status].color]);
      if (f.measured) L.push([`Measured ${featureMeasured(f)}`, '#64d2ff']);
      if (S.tool === 'probe-hole') L.push([`Probe hole: touch wall point ${S.probe.length + 1} of 3, TRIGGER`, '#64d2ff']);
      if (S.tool.startsWith('mark:')) L.push([`Marking "${MARK[S.tool.slice(5)].label}": TRIGGER on the spot`, MARK[S.tool.slice(5)].color]);
      if (S.tool === 'pick') L.push(['Pick: point at a hole/boss on the model, TRIGGER', '#64d2ff']);
    }
    if (S.tab === 'finish') {
      const items = [...S.insp.features.map((f) => ({ f })), ...S.insp.marks.map((k, i) => ({ k, i }))];
      S.reportPage = Math.min(S.reportPage, Math.max(0, Math.ceil(items.length / REPORT_LINES) - 1));
      for (const it of items.slice(S.reportPage * REPORT_LINES, (S.reportPage + 1) * REPORT_LINES)) {
        if (it.f) {
          const f = it.f;
          const nom = (f.type === 'arc' ? 'R' + f.r.toFixed(2) : 'Ø' + f.dia.toFixed(2)).padEnd(8);
          const meas = f.measured ? ` meas Ø${f.measured.dia.toFixed(2)} Δ${f.measured.shift.toFixed(2)}` : '';
          L.push([`${f.id.padEnd(4)} ${nom} ${STATUS[f.status].label.padEnd(14)}${meas} ${f.note || ''}`.slice(0, 70), STATUS[f.status].color]);
        } else {
          L.push([`M${it.i + 1}   ${MARK[it.k.kind].label} ${it.k.note || ''}`.slice(0, 70), MARK[it.k.kind].color]);
        }
      }
      const d = S.insp.decision;
      L.push([`Decision: ${DECISION[d ?? 'null'].label}${S.insp.decidedAt ? '  at ' + new Date(S.insp.decidedAt).toLocaleTimeString() : ''}`, d === 'accept' ? '#30d158' : d === 'reject' ? '#ff453a' : '#ffd60a']);
    }
    if (S.xrMode === 'ar' && arMsg) L.push([arMsg.slice(0, 70), '#64d2ff']);
    return L;
  }
  if (S.xrMode === 'vr') {
    const rel = vrStartQuat.clone().invert().multiply(modelRoot.quaternion);
    const e = new THREE.Euler().setFromQuaternion(rel, 'XYZ');
    const deg = (r) => (THREE.MathUtils.radToDeg(r)).toFixed(1).padStart(6);
    L.push([`Rotation from start:  X${deg(e.x)}°  Y${deg(e.y)}°  Z${deg(e.z)}°`, '#e8eaed']);
    L.push([S.userScale === 1 ? 'View 1 : 1 (true size)' : `View zoom ×${S.userScale.toFixed(2)} — measurements still true mm`, S.userScale === 1 ? '#30d158' : '#ffd60a']);
  } else {
    L.push([{ place: 'Grab the model and put it on the real job, then Lock ✓', capture: '3-2-1: touch the 6 points with the controller tip', inspect: 'Placement locked — go to Inspect' }[S.arState], '#e8eaed']);
  }
  if (S.hover) {
    const p = S.hover;
    L.push([`Pointer on CAD:  X ${p.x.toFixed(2)}   Y ${p.y.toFixed(2)}   Z ${p.z.toFixed(2)}  mm`, '#64d2ff']);
  }
  if (S.tool === 'measure') L.push([S.measurePts.length ? 'Measure: pick 2nd point' : 'Measure: pick 1st point on the model', '#ff9f0a']);
  const m = S.measures[S.measures.length - 1];
  if (m) L.push([`Last measure: ${m.dist.toFixed(2)} mm   (dX ${m.d.x.toFixed(2)}  dY ${m.d.y.toFixed(2)}  dZ ${m.d.z.toFixed(2)})`, '#ff9f0a']);
  return L;
}

function drawPanel() {
  const rows = panelRows();
  const read = panelReadout();
  const key = JSON.stringify([rows.map((r) => [r.label, r.items.map((b) => [b.text, b.active])]), read, [...panel.hover], S.model?.name]);
  if (key === panel.key && !panel.dirty) return;
  panel.key = key;
  panel.dirty = false;
  const g = panel.ctx;
  g.clearRect(0, 0, PW, PH);
  g.fillStyle = 'rgba(18,21,26,0.94)';
  g.beginPath(); g.roundRect(0, 0, PW, PH, 30); g.fill();
  g.strokeStyle = '#2e333b'; g.lineWidth = 3; g.stroke();
  g.fillStyle = '#e8eaed';
  g.font = '700 38px system-ui, sans-serif';
  g.fillText(`Part Inspector · ${S.xrMode === 'ar' ? 'AR align' : 'VR'}`, 34, 58);
  g.font = '400 24px system-ui, sans-serif';
  g.fillStyle = '#9aa0a6';
  g.fillText(S.model ? S.model.name : '', 34, 92);
  panel.buttons = [];
  let y = 120;
  for (const row of rows) {
    g.font = '600 22px system-ui, sans-serif';
    g.fillStyle = '#8b939c';
    if (!row.hideLabel) { g.fillText(row.label, 34, y + 20); y += 32; }
    const n = row.items.length, gap = 10, x0 = 30, wAll = PW - 60;
    const bw = (wAll - gap * (n - 1)) / Math.max(n, 1), bh = row.big ? 92 : 62;
    row.items.forEach((b, i) => {
      const x = x0 + i * (bw + gap);
      const id = row.label.split(' ')[0] + ':' + b.text;
      const hov = panel.hover.has(id);
      g.fillStyle = b.active ? (b.color || '#0a84ff') : hov ? '#3a424d' : '#272c34';
      g.beginPath(); g.roundRect(x, y, bw, bh, 12); g.fill();
      if (hov) { g.strokeStyle = '#64d2ff'; g.lineWidth = 3; g.stroke(); }
      g.fillStyle = b.active ? '#ffffff' : (b.color || '#e8eaed');
      g.font = `${b.active ? 700 : 600} ${row.big ? (b.text.length <= 1 ? 64 : 34) : bw < 110 ? 24 : 28}px system-ui, sans-serif`;
      g.textAlign = 'center';
      g.fillText(b.text, x + bw / 2, y + bh / 2 + (row.big && b.text.length <= 1 ? 20 : 10));
      g.textAlign = 'left';
      panel.buttons.push({ id, x, y, w: bw, h: bh, onClick: b.onClick });
    });
    y += n ? bh + (row.hideLabel ? 10 : 14) : 6;
  }
  y += 8;
  g.strokeStyle = '#2e333b'; g.beginPath(); g.moveTo(30, y); g.lineTo(PW - 30, y); g.stroke();
  y += 38;
  g.font = '500 25px ui-monospace, Menlo, monospace';
  for (const [t, c] of read) { g.fillStyle = c; g.fillText(t, 34, y); y += 36; }
  panel.lastY = y; // for layout checks
  panel.tex.needsUpdate = true;
}

function panelButtonAt(uv) {
  const x = uv.x * PW, y = (1 - uv.y) * PH;
  return panel.buttons.find((b) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) || null;
}
function clickPanel(btn, c) {
  if (!btn) return;
  btn.onClick();
  panel.dirty = true;
  if (c) haptic(c, 0.3, 30);
}

const _cp = new THREE.Vector3(), _cq = new THREE.Quaternion(), _fwd = new THREE.Vector3();
function cameraFrame() {
  const xrCam = renderer.xr.getCamera();
  xrCam.getWorldPosition(_cp);
  xrCam.getWorldQuaternion(_cq);
  _fwd.set(0, 0, -1).applyQuaternion(_cq);
  _fwd.y = 0;
  if (_fwd.lengthSq() < 1e-6) _fwd.set(0, 0, -1);
  _fwd.normalize();
  return { pos: _cp.clone(), fwd: _fwd.clone() };
}
function placePanel(force = false) {
  if (S.xrMode === 'vr' && !force) {
    // fixed spot at the left of the inspection table, tilted towards the user
    panel.mesh.position.set(TABLE_POS.x - 0.62, TABLE_TOP + 0.42, TABLE_POS.z + 0.3);
    panel.mesh.lookAt(0, TABLE_TOP + 0.45, 0);
    panelPlaced = true;
    return;
  }
  const { pos, fwd } = cameraFrame();
  const left = new THREE.Vector3().crossVectors(AXIS_V.y, fwd).normalize(); // points to user's left
  const p = pos.clone().addScaledVector(fwd, 0.55).addScaledVector(left, 0.38);
  p.y = pos.y - 0.12;
  panel.mesh.position.copy(p);
  panel.mesh.lookAt(pos.x, p.y, pos.z);
  panel.mesh.rotateX(-0.25);
  panelPlaced = true;
}

// finger poke on the panel (hand tracking)
const _lp = new THREE.Vector3();
function updatePoke() {
  if (!panel.mesh.visible) return;
  const halfW = panel.w / 2, halfH = panel.w * PH / PW / 2;
  for (const h of hands) {
    const j = h.joints?.['index-finger-tip'];
    if (!j || !h.visible) continue;
    j.getWorldPosition(_lp);
    panel.mesh.worldToLocal(_lp);
    const inside = Math.abs(_lp.x) <= halfW && Math.abs(_lp.y) <= halfH;
    if (inside && _lp.z < 0.008 && _lp.z > -0.03 && !h.userData.poked) {
      h.userData.poked = true;
      clickPanel(panelButtonAt({ x: _lp.x / panel.w + 0.5, y: _lp.y / (2 * halfH) + 0.5 }));
    } else if (!inside || _lp.z > 0.025) {
      h.userData.poked = false;
    }
  }
}

// ---------- select / squeeze (controllers: trigger/grip, hands: pinch) ----------
function onSelectStart(c) {
  const hit = rayHit(c);
  if (hit?.kind === 'panel') { clickPanel(panelButtonAt(hit.uv), c); return; }
  const toLocal = (w) => modelRoot.worldToLocal(w.clone());
  const tool = S.tool;
  if (tool === 'measure') {
    if (hit?.kind === 'model') { addMeasurePoint(toLocal(hit.point)); haptic(c); }
    return;
  }
  if (tool === 'datum') {
    if (hit?.kind === 'model' && S.modelPicks.length < 6) {
      S.modelPicks.push(toLocal(hit.point).toArray());
      refreshPicks();
      haptic(c);
      if (S.modelPicks.length === 6) S.tool = 'grab';
    }
    return;
  }
  if (tool === 'pick') {
    if (hit?.kind === 'model' && selectFeatureAt(hit.faceIndex)) haptic(c);
    return;
  }
  if (tool.startsWith('mark:')) {
    const kind = tool.slice(5);
    if (hit?.kind === 'model') { addMark(kind, toLocal(hit.point)); haptic(c); }
    else if (S.xrMode === 'ar' && !c.userData.isHand) {
      if (S.userScale !== 1) { arMsg = 'Zoomed: press 1:1 first, then mark with the tip on the real part.'; return; }
      addMark(kind, toLocal(tipWorld(c))); haptic(c);
    }
    return;
  }
  if (S.xrMode === 'ar') {
    if (S.arState === 'place') {
      const near = S.model && tipWorld(c).distanceTo(centerWorld()) < S.model.diag * MM * 0.6 + 0.08;
      if (hit?.kind === 'model' || near) startGrab(c);
      return;
    }
    if (c.userData.isHand) { arMsg = 'Use a controller tip (not a hand) to capture or probe points.'; return; }
    if (S.userScale !== 1) { arMsg = 'Zoomed: press 1:1 first to put the model back on the real part, then probe.'; return; }
    if (sampling || calib) return;
    if (tool === 'probe-hole') { sampling = { ctrl: c, pts: [], t0: performance.now(), kind: 'hole' }; return; }
    if (S.arState === 'capture' && S.realPicks.length >= 6) return;
    sampling = { ctrl: c, pts: [], t0: performance.now(), kind: S.arState };
    return;
  }
  if (S.xrMode === 'vr' && tool === 'grab') {
    const near = S.model && tipWorld(c).distanceTo(centerWorld()) < S.model.diag * MM * S.userScale * 0.6 + 0.05;
    if (hit?.kind === 'model' || near) startGrab(c);
  }
}
function onSelectEnd(c) { releaseGrab(c); }
function onSqueezeStart(c) {
  if (S.xrMode === 'ar' && S.arState !== 'place') {
    if (sampling) return;
    calib = { ctrl: c, samples: [] };
    arMsg = '';
    return;
  }
  startGrab(c); // grip grabs from anywhere (VR, or AR while placing)
}
function onSqueezeEnd(c) {
  if (calib && calib.ctrl === c) { finishCalibration(); return; }
  releaseGrab(c);
}

// gamepad buttons + thumbsticks
const ROT_ORDER = ['free', 'x', 'y', 'z'];
function pollGamepads(dt) {
  for (const c of ctrls) {
    const gp = c.userData.source?.gamepad;
    if (!gp || c.userData.isHand) continue;
    const prev = c.userData.prev;
    gp.buttons.forEach((btn, i) => {
      if (btn.pressed && !prev[i]) onButton(c, i);
      prev[i] = btn.pressed;
    });
    if ((S.xrMode === 'vr' || S.arState === 'place') && S.model && gp.axes.length >= 4 && !grabbers.length) {
      const sx = gp.axes[2], sy = gp.axes[3];
      if (c.userData.hand === 'right') {
        if (Math.abs(sx) > 0.2) rotateAboutCenter(S.rotLock === 'free' ? 'world-y' : S.rotLock, -sx * 90 * dt);
        if (Math.abs(sy) > 0.2 && S.rotLock === 'free') {
          const { fwd } = cameraFrame();
          const side = new THREE.Vector3().crossVectors(fwd, AXIS_V.y).normalize();
          const dq = new THREE.Quaternion().setFromAxisAngle(side, -sy * THREE.MathUtils.degToRad(90) * dt);
          setPose(dq.multiply(modelRoot.quaternion.clone()), centerWorld());
        }
      } else if (c.userData.hand === 'left' && S.section.axis && Math.abs(sy) > 0.2) {
        moveSection(-sy * 20 * dt); // left stick slides the section plane (20 mm/s)
        panel.dirty = true;
      } else if (c.userData.hand === 'left' && S.xrMode === 'vr' && Math.abs(sy) > 0.2) {
        S.trueScale = false; // left stick zooms the view (measurements are in model mm, unaffected)
        setScale(S.userScale * Math.exp(-sy * 1.2 * dt));
        panel.dirty = true;
      }
    }
  }
}

function onButton(c, b) {
  if (S.xrMode === 'vr') {
    if (b === 5) { S.rotLock = ROT_ORDER[(ROT_ORDER.indexOf(S.rotLock) + 1) % 4]; updateGizmoHighlight(); haptic(c, 0.3, 30); }
    else if (b === 4) { S.tool = S.tool === 'grab' ? 'measure' : 'grab'; S.measurePts = []; }
    else if (b === 3) { cycleDisplay(); }
    panel.dirty = true;
    return;
  }
  // AR
  panel.dirty = true;
  if (b === 4) {
    if (S.arState === 'place') lockPlacement();
    else if (S.arState === 'capture') { if (S.realPicks.length === 6) runAlignment(); }
    else setStatus('ok'); // quick OK for the current feature
  } else if (b === 5) {
    if (S.arState === 'place') { S.rotLock = ROT_ORDER[(ROT_ORDER.indexOf(S.rotLock) + 1) % 4]; updateGizmoHighlight(); }
    else if (S.arState === 'capture') {
      S.realPicks.pop();
      realMarkers.remove(realMarkers.children[realMarkers.children.length - 1]);
      arMsg = 'Removed last point.';
    } else {
      probeMarkers.clear();
      lastProbe = null;
      arMsg = 'Probe marks cleared.';
    }
  } else if (b === 3) cycleDisplay();
}
function cycleDisplay() {
  const order = ['ghost', 'solid', 'edges', 'hidden'];
  S.display = order[(order.indexOf(S.display) + 1) % 4];
  applyDisplay();
}

// ---------- AR: capture, calibration, alignment, probing ----------
let sampling = null;
const SAMPLE_MS = 700;
let calib = null;
let arMsg = '';
let lastProbe = null;
let residuals = null;
let warnings = [];
let alignT = new THREE.Matrix4();

function finishCalibration() {
  const { ctrl, samples } = calib;
  calib = null;
  if (samples.length < 60) { arMsg = 'Calibration cancelled: hold GRIP longer (3-5 s) while rotating.'; return; }
  try {
    const r = pivotCalibrate(samples);
    if (r.spreadDeg < 30) { arMsg = `Calibration rejected: rotate more (only ${r.spreadDeg.toFixed(0)}°, need 30°+).`; return; }
    if (r.rms > 0.003) { arMsg = `Calibration rejected: tip slipped (RMS ${(r.rms * 1000).toFixed(2)} mm). Keep the tip in a small dimple.`; return; }
    ctrl.userData.tip.position.fromArray(r.tip);
    ctrl.userData.calibrated = true;
    ctrl.userData.rms = r.rms;
    localStorage.setItem('tip:' + ctrl.userData.hand, JSON.stringify({ tip: r.tip, rms: r.rms }));
    arMsg = `Tip calibrated. RMS ${(r.rms * 1000).toFixed(2)} mm over ${samples.length} poses.`;
    haptic(ctrl, 1, 150);
  } catch (err) { arMsg = 'Calibration failed: ' + err.message; }
}

function finishSample() {
  const { ctrl, pts, kind } = sampling;
  sampling = null;
  const mean = pts.reduce((a, p) => a.add(p), new THREE.Vector3()).divideScalar(pts.length);
  const spread = Math.max(...pts.map((p) => p.distanceTo(mean)));
  if (spread > 0.0015) {
    arMsg = `Hand moved ${(spread * 1000).toFixed(1)} mm during capture. Hold still and try again.`;
    haptic(ctrl, 1, 300);
    return;
  }
  haptic(ctrl);
  if (kind === 'hole') {
    const f = curFeature();
    if (!f) return;
    S.probe.push(modelRoot.worldToLocal(mean.clone()));
    arMsg = `${f.id}: wall point ${S.probe.length}/3 captured.`;
    const m = marker(new THREE.Color('#64d2ff'), 0.0015);
    m.position.copy(mean);
    probeMarkers.add(m);
    if (S.probe.length === 3) {
      const c3 = circleFrom3(S.probe, f.axis, f.u);
      S.probe = [];
      S.tool = 'grab';
      if (!c3) { arMsg = 'The 3 points are in a line. Spread them around the hole wall.'; return; }
      const A = new THREE.Vector3(...f.axis);
      const d = c3.center.clone().sub(new THREE.Vector3(...f.center));
      d.sub(A.clone().multiplyScalar(d.dot(A)));
      f.measured = { center: c3.center.toArray(), dia: c3.dia, shift: d.length(), d: d.toArray() };
      const thr = Number($('flagMm')?.value) || 3;
      const sug = d.length() > thr ? 'Shifted' : Math.abs(c3.dia - f.dia) > thr ? 'Wrong size' : 'OK';
      arMsg = `${f.id}: measured Ø${c3.dia.toFixed(2)} (nominal ${f.dia.toFixed(2)}), shift ${d.length().toFixed(2)} mm → suggests ${sug}. Confirm with a status button.`;
      saveInsp();
    }
    return;
  }
  if (kind === 'capture') {
    const i = S.realPicks.length;
    S.realPicks.push(mean);
    const m = marker(DCOL[STEPS[i].d], 0.003);
    m.position.copy(mean);
    realMarkers.add(m);
    arMsg = `${STEPS[i].key} captured (jitter ${(spread * 1000).toFixed(2)} mm).`;
    if (S.realPicks.length === 6) runAlignment();
  } else {
    const dev = deviationAt(mean);
    if (!dev) return;
    lastProbe = dev;
    const col = dev.dist <= 1 ? '#30d158' : dev.dist <= 3 ? '#ffd60a' : '#ff453a';
    const m = marker(new THREE.Color(col), 0.002);
    m.position.copy(mean);
    probeMarkers.add(m);
    const label = textSprite(`${dev.signed >= 0 ? '+' : ''}${dev.signed.toFixed(2)} mm`, col, 40);
    label.position.copy(mean).add(new THREE.Vector3(0, 0.012, 0));
    probeMarkers.add(label);
  }
}

function runAlignment() {
  try {
    const m = S.modelPicks.map((p) => p.map((v) => v * MM));
    const r = S.realPicks.map((v) => v.toArray());
    const res = solve321(m, r, 0.002);
    alignT = new THREE.Matrix4().set(...res.T);
    warnings = res.warnings;
    setPoseMatrix(alignT.clone().multiply(new THREE.Matrix4().makeScale(MM, MM, MM)));
    S.userScale = 1;
    residuals = S.realPicks.map((p) => deviationAt(p).dist);
    S.arState = 'inspect';
    S.aligned = true;
    const tipC = ctrls.find((k) => k.userData.calibrated);
    S.insp.alignment = { method: '3-2-1 datum alignment (calibrated controller tip)', residuals, tipRms: tipC ? tipC.userData.rms * 1000 : null };
    saveInsp();
    S.tab = 'inspect';
    arMsg = 'Aligned.';
  } catch (err) {
    arMsg = 'Alignment failed: ' + err.message + ' Press B to redo points.';
  }
}

// ---------- AR HUD ----------
const hudCanvas = document.createElement('canvas');
hudCanvas.width = 1024; hudCanvas.height = 600;
const hudCtx = hudCanvas.getContext('2d');
const hudTex = new THREE.CanvasTexture(hudCanvas);
hudTex.colorSpace = THREE.SRGBColorSpace;
const hud = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.42 * 600 / 1024), new THREE.MeshBasicMaterial({ map: hudTex, transparent: true, depthTest: false }));
hud.renderOrder = 30;
hud.visible = false;
scene.add(hud);
let hudKey = '';

function drawHUD(lines) {
  const key = JSON.stringify(lines);
  if (key === hudKey) return;
  hudKey = key;
  const g = hudCtx;
  g.clearRect(0, 0, 1024, 600);
  g.fillStyle = 'rgba(12,14,18,0.82)';
  g.beginPath(); g.roundRect(0, 0, 1024, 600, 28); g.fill();
  let y = 62;
  for (const l of lines) {
    const [text, color = '#e8eaed', size = 34, bold = false] = Array.isArray(l) ? l : [l];
    g.font = `${bold ? '700' : '400'} ${size}px system-ui, sans-serif`;
    g.fillStyle = color;
    g.fillText(text, 36, y);
    y += size * 1.38;
  }
  hudTex.needsUpdate = true;
}

function textSprite(text, color, px = 40) {
  const cv = document.createElement('canvas');
  cv.width = 256; cv.height = 72;
  const g = cv.getContext('2d');
  g.fillStyle = 'rgba(0,0,0,0.75)';
  g.beginPath(); g.roundRect(0, 0, 256, 72, 14); g.fill();
  g.font = `700 ${px}px system-ui, sans-serif`;
  g.fillStyle = color;
  g.textAlign = 'center';
  g.fillText(text, 128, 50);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false }));
  s.scale.set(0.04, 0.04 * 72 / 256, 1);
  s.renderOrder = 25;
  return s;
}

const fmt = (v) => (v >= 0 ? '+' : '') + v.toFixed(2);
function hudLines() {
  if (S.xrMode === 'ar' && S.model && S.userScale !== 1) {
    return [['ZOOM ×' + S.userScale.toFixed(2) + ' — model is OFF the real part', '#ffd60a', 40, true],
      'Look closely at the model. Tip probing and marks are paused.',
      ['Press 1:1 in the menu to put it back exactly where it was.', '#30d158', 30, true]];
  }
  const c = ctrls.find((k) => k.userData.source && !k.userData.isHand) || ctrls[0];
  const tipInfo = ctrls.filter((k) => k.userData.source && !k.userData.isHand).map((k) =>
    `${k.userData.hand}: ${k.userData.calibrated ? 'calibrated ' + (k.userData.rms * 1000).toFixed(2) + ' mm' : 'NOT calibrated'}`).join('   ');
  const L = [];
  if (calib) {
    L.push(['TIP CALIBRATION', '#64d2ff', 40, true]);
    L.push('Keep tip still in a dimple, rotate controller in all directions.');
    L.push(`Poses: ${calib.samples.length}  — release GRIP to finish.`);
    return L;
  }
  if (S.arState === 'place') {
    L.push(['PUT THE MODEL ON THE REAL JOB', '#64d2ff', 40, true]);
    L.push('Pinch / trigger on the model (or hold GRIP) and move it onto the part.');
    L.push('Use rotate / move locks and Nudge in the menu to fine-tune.');
    L.push('Then press Lock ✓ (or A/X). For a precise fit use 3-2-1 points.');
    L.push(['B/Y cycle rotate lock · right stick turns about the locked axis', '#9aa0a6', 28]);
    if (arMsg) L.push([arMsg, '#64d2ff', 28]);
    return L;
  }
  if (S.arState === 'capture') {
    const i = S.realPicks.length;
    if (i < 6) {
      const s = STEPS[i];
      L.push([`STEP ${i + 1} / 6 — ${s.key}`, '#' + DCOL[s.d].toString(16).padStart(6, '0'), 40, true]);
      L.push(s.label + ' (same surface as on model)');
      L.push('Touch the red tip to the real part, hold still, pull TRIGGER.');
      if (sampling) L.push([`Capturing… ${Math.min(100, Math.round((performance.now() - sampling.t0) / SAMPLE_MS * 100))}%`, '#ffd60a', 34, true]);
    } else {
      L.push(['All 6 captured', '#30d158', 40, true]);
      L.push('Press A/X to align.');
    }
    L.push(['B/Y undo · GRIP hold = calibrate tip · stick click = display', '#9aa0a6', 28]);
  } else {
    const f = curFeature();
    L.push([S.aligned ? 'ALIGNED (3-2-1)' : 'PLACED MANUALLY', '#30d158', 40, true]);
    if (f) L.push([`Now: ${featureLabel(f)}  —  ${STATUS[f.status].label}`, STATUS[f.status].color, 28, true]);
    if (residuals) {
      L.push(['Datum points → CAD surface (mm):', '#9aa0a6', 28]);
      L.push(['  ' + residuals.map((r, i) => `${STEPS[i].key} ${r.toFixed(2)}`).join('  '), '#e8eaed', 28]);
    }
    if (sampling) L.push(['Probing…', '#ffd60a', 34, true]);
    const live = c.userData.source ? deviationAt(tipWorld(c)) : null;
    if (live) {
      L.push([`Tip to CAD: ${live.dist.toFixed(2)} mm`, live.dist <= 1 ? '#30d158' : live.dist <= 3 ? '#ffd60a' : '#ff453a', 40, true]);
      L.push(`  dX ${fmt(live.d.x)}  dY ${fmt(live.d.y)}  dZ ${fmt(live.d.z)}  (model axes)`);
    }
    if (lastProbe) L.push(['Last probe: ' + fmt(lastProbe.signed) + ' mm', '#e8eaed', 30]);
    L.push(['TRIGGER probe · A/X = feature OK · B/Y clear probes · menu: Inspect tab', '#9aa0a6', 28]);
  }
  L.push(['Tip — ' + (tipInfo || 'no controller'), '#9aa0a6', 26]);
  if (warnings.length) L.push(['⚠ ' + warnings[0], '#ffd60a', 24]);
  if (arMsg) L.push([arMsg, '#64d2ff', 28]);
  return L;
}

function placeHUD() {
  const { pos, fwd } = cameraFrame();
  const target = pos.clone().addScaledVector(fwd, 0.75);
  target.y += 0.18;
  if (hud.position.lengthSq() === 0) hud.position.copy(target);
  hud.position.lerp(target, 0.04);
  hud.lookAt(pos);
}

// ---------- report (flat page): HITL review, PDF, IGES, 3D exports ----------
function reportInfo() {
  const i = S.insp.info || {};
  return {
    partNo: i.partNo || '', jobNo: i.jobNo || '', inspector: i.inspector || '', remarks: i.remarks || '',
    model: S.model?.name || '', date: new Date().toLocaleString(),
  };
}
const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function renderReportUI() {
  const sec = $('reportSec');
  if (!sec) return;
  sec.hidden = !S.model;
  if (!S.model) return;
  const info = S.insp.info || (S.insp.info = {});
  for (const [id, k] of [['rPart', 'partNo'], ['rJob', 'jobNo'], ['rInsp', 'inspector'], ['rRemarks', 'remarks'], ['rTo', 'emailTo']]) {
    const el = $(id);
    if (document.activeElement !== el) el.value = info[k] || '';
  }
  const sm = summary(S.insp);
  const dec = S.insp.decision;
  $('rSummary').innerHTML =
    `<div class="chips">${Object.entries(STATUS).map(([k, v]) => `<span style="--c:${v.color}">${v.label} <b>${sm.c[k]}</b></span>`).join('')}` +
    `${Object.entries(MARK).map(([k, v]) => `<span class="mk" style="--c:${v.color}">Mark: ${v.label.split(' (')[0]} <b>${sm.m[k]}</b></span>`).join('')}</div>` +
    `<p>System suggestion: <b>${DECISION[sm.suggestion].label}</b> · Decision: <b class="dec-${dec ?? 'none'}">${DECISION[dec ?? 'null'].label}</b>` +
    `${S.insp.decidedAt ? ' · ' + new Date(S.insp.decidedAt).toLocaleString() : ''}</p>` +
    `<p class="mute">Alignment: ${esc(S.insp.alignment?.method || 'none (VR / desktop review)')}</p>`;
  const opts = (cur) => Object.entries(STATUS).map(([k, v]) => `<option value="${k}"${k === cur ? ' selected' : ''}>${v.label}</option>`).join('');
  $('rTable').innerHTML =
    (S.insp.features.length ? '' : '<p class="mute">No holes/bosses detected automatically. Use marks in AR/VR.</p>') +
    S.insp.features.map((f, i) => `<div class="frow${i === S.insp.cur ? ' cur' : ''}" data-i="${i}">
      <span class="dot" style="background:${STATUS[f.status].color}"></span>
      <b>${f.id}</b> <span class="fl">${esc(featureNominal(f))} @ ${f.center.map((v) => v.toFixed(1)).join(', ')}</span>
      ${f.measured ? `<span class="meas">${esc(featureMeasured(f))}</span>` : ''}
      <select data-k="status">${opts(f.status)}</select>
      <input data-k="note" placeholder="note" value="${esc(f.note)}">
    </div>`).join('') +
    (S.insp.marks.length ? '<h3>Marks</h3>' : '') +
    S.insp.marks.map((k, i) => `<div class="frow mark" data-m="${i}">
      <span class="dot sq" style="background:${MARK[k.kind].color}"></span><b>M${i + 1}</b>
      <span class="fl">${esc(MARK[k.kind].label)} @ ${k.pos.map((v) => v.toFixed(1)).join(', ')}</span>
      <input data-k="note" placeholder="note" value="${esc(k.note)}"><button data-k="del" title="Delete">✕</button>
    </div>`).join('');
  document.querySelectorAll('#reportSec [data-dec]').forEach((b) => b.classList.toggle('on', b.dataset.dec === dec));
}

function wireReportUI() {
  const sec = $('reportSec');
  if (!sec) return;
  for (const [id, k] of [['rPart', 'partNo'], ['rJob', 'jobNo'], ['rInsp', 'inspector'], ['rRemarks', 'remarks']]) {
    $(id).addEventListener('input', (e) => { (S.insp.info ||= {})[k] = e.target.value; saveInsp(); });
  }
  $('rTable').addEventListener('change', (e) => {
    const row = e.target.closest('.frow');
    if (!row) return;
    if (row.dataset.i != null) {
      const f = S.insp.features[+row.dataset.i];
      if (e.target.dataset.k === 'status') { f.status = e.target.value; refreshFeatureColors(); }
      if (e.target.dataset.k === 'note') f.note = e.target.value;
    } else if (row.dataset.m != null && e.target.dataset.k === 'note') {
      S.insp.marks[+row.dataset.m].note = e.target.value;
    }
    saveInsp();
  });
  $('rTable').addEventListener('click', (e) => {
    const row = e.target.closest('.frow');
    if (!row) return;
    if (e.target.dataset.k === 'del' && row.dataset.m != null) { S.insp.marks.splice(+row.dataset.m, 1); buildMarkMeshes(); saveInsp(); return; }
    if (row.dataset.i != null && !['SELECT', 'INPUT', 'OPTION'].includes(e.target.tagName)) gotoFeature(+row.dataset.i);
  });
  sec.querySelectorAll('[data-dec]').forEach((b) => b.addEventListener('click', () => setDecision(b.dataset.dec)));
  sec.querySelectorAll('[data-x]').forEach((b) => b.addEventListener('click', () => doExport(b.dataset.x).catch((err) => status(err.message, 'err'))));
  for (const [id, key] of [['mailUrl', 'mailUrl'], ['mailSecret', 'mailSecret']]) {
    $(id).value = localStorage.getItem(key) || '';
    $(id).addEventListener('change', (e) => { localStorage.setItem(key, e.target.value.trim()); panel.dirty = true; });
  }
  $('rTo').addEventListener('input', (e) => { (S.insp.info ||= {}).emailTo = e.target.value.replace(/\s+/g, ''); saveInsp(); });
  $('xMail').addEventListener('click', () => sendEmail().catch((err) => status(err.message, 'err')));
  $('xSave').addEventListener('click', () => saveAllOnHeadset().catch((err) => status(err.message, 'err')));
}
wireReportUI();

function baseName() {
  const i = S.insp.info || {};
  const raw = [i.partNo || S.model.name.replace(/\.[^.]+$/, ''), i.jobNo, 'inspection'].filter(Boolean).join('_');
  return raw.replace(/[^A-Za-z0-9._-]+/g, '-');
}
function download(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 3000);
}

// model + coloured features + marks, in model mm (GLB is written in metres, as glTF requires)
function annotatedObject(format) {
  const root = new THREE.Group();
  root.name = 'inspection';
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', S.model.geom.attributes.position.clone());
  g.setAttribute('normal', S.model.geom.attributes.normal.clone());
  g.setIndex(S.model.geom.index.clone());
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3).fill(0.78);
  const idx = g.index.array;
  for (const f of S.insp.features) {
    const c = new THREE.Color(STATUS[f.status].color);
    for (const t of f.tris) for (let k = 0; k < 3; k++) { const v = idx[t * 3 + k]; col[v * 3] = c.r; col[v * 3 + 1] = c.g; col[v * 3 + 2] = c.b; }
  }
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.1, roughness: 0.6 }));
  mesh.name = S.model.name;
  root.add(mesh);
  const r = Math.max(S.model.diag * 0.012, 0.8);
  S.insp.marks.forEach((k, i) => {
    const sg = new THREE.SphereGeometry(r, 16, 12);
    const c = new THREE.Color(MARK[k.kind].color);
    const sc = new Float32Array(sg.attributes.position.count * 3);
    for (let j = 0; j < sc.length; j += 3) { sc[j] = c.r; sc[j + 1] = c.g; sc[j + 2] = c.b; }
    sg.setAttribute('color', new THREE.Float32BufferAttribute(sc, 3));
    const s = new THREE.Mesh(sg, new THREE.MeshStandardMaterial({ vertexColors: true }));
    s.position.fromArray(k.pos);
    s.name = `M${i + 1} ${MARK[k.kind].label}`;
    root.add(s);
  });
  if (format === 'glb') {
    for (const f of S.insp.features) {
      const o = new THREE.Object3D();
      o.name = `${f.id} ${STATUS[f.status].label}`;
      o.position.fromArray(f.center);
      root.add(o);
    }
    root.scale.setScalar(0.001);
  }
  root.updateMatrixWorld(true);
  return root;
}

// three report pictures rendered off-screen on a white background
function renderViews() {
  const w = 1200, h = 760;
  const r = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  r.setSize(w, h, false);
  r.localClippingEnabled = true;
  const keep = {
    bg: scene.background, env: env.visible, real: realMarkers.visible, probe: probeMarkers.visible, picks: pickMarkers.visible,
    gizmo: S.model.gizmo.visible, panel: panel.mesh.visible, hud: hud.visible, display: S.display, sec: S.section.axis,
    pos: modelRoot.position.clone(), quat: modelRoot.quaternion.clone(), scale: modelRoot.scale.clone(), userScale: S.userScale,
    edge: S.model.edges.material.color.getHex(), meshCol: S.model.mesh.material.color.getHex(), cur: S.insp.cur,
  };
  scene.background = new THREE.Color(0xffffff);
  env.visible = realMarkers.visible = probeMarkers.visible = pickMarkers.visible = panel.mesh.visible = hud.visible = false;
  for (const c of ctrls) { c.visible = false; c.userData.cursor.visible = false; }
  for (const hd of hands) hd.visible = false;
  S.display = 'solid'; applyDisplay();
  S.model.gizmo.visible = false;
  S.model.edges.material.color.setHex(0x333840);
  S.model.mesh.material.color.setHex(0xc9ced6);
  S.section.axis = null; updateSection();
  featGroup.visible = true;
  for (const f of S.insp.features) if (f._mesh) f._mesh.material.opacity = 0.9;
  setPose(baseQuat(), new THREE.Vector3(), 1);
  const labels = new THREE.Group();
  const many = S.insp.features.length > 25; // big parts: label only the problems, colours show the rest
  for (const f of S.insp.features) {
    if (many && !['missing', 'shifted', 'wrongsize'].includes(f.status)) continue;
    const sp = textSprite(f.id, STATUS[f.status].color, 44);
    sp.scale.multiplyScalar(S.model.diag * (many ? 0.07 : 0.15) / 0.04);
    sp.position.fromArray(f.center).addScaledVector(new THREE.Vector3(...f.axis), f.length / 2 + S.model.diag * 0.03);
    labels.add(sp);
  }
  modelRoot.add(labels);
  modelRoot.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(S.model.mesh);
  const c = box.getCenter(new THREE.Vector3());
  const rad = box.getSize(new THREE.Vector3()).length() / 2;
  const size = box.getSize(new THREE.Vector3());
  const out = { w, h };
  // isometric: perspective, framed on the bounding sphere
  const cam = new THREE.PerspectiveCamera(28, w / h, rad / 100, rad * 100);
  cam.position.copy(c).addScaledVector(new THREE.Vector3(1, 0.85, 1.25).normalize(), rad / Math.tan(THREE.MathUtils.degToRad(14)) * 0.82);
  cam.lookAt(c);
  r.render(scene, cam);
  out.iso = r.domElement.toDataURL('image/jpeg', 0.9);
  // top and front: true orthographic views fitted to the part
  const ortho = (name, dir, up, ww, hh) => {
    const k = 1.12, half = Math.max(ww / 2 * k, hh / 2 * k * (w / h));
    const oc = new THREE.OrthographicCamera(-half, half, half * h / w, -half * h / w, rad / 100, rad * 10);
    oc.up.set(...up);
    oc.position.copy(c).addScaledVector(new THREE.Vector3(...dir), rad * 3);
    oc.lookAt(c);
    r.render(scene, oc);
    out[name] = r.domElement.toDataURL('image/jpeg', 0.9);
  };
  ortho('top', [0, 1, 0], [0, 0, -1], size.x, size.z);
  ortho('front', [0, 0, 1], [0, 1, 0], size.x, size.y);
  modelRoot.remove(labels);
  scene.background = keep.bg; env.visible = keep.env; realMarkers.visible = keep.real; probeMarkers.visible = keep.probe; pickMarkers.visible = keep.picks;
  panel.mesh.visible = keep.panel; hud.visible = keep.hud;
  for (const cc of ctrls) cc.visible = true;
  for (const hd of hands) hd.visible = true;
  S.display = keep.display; applyDisplay();
  S.model.edges.material.color.setHex(keep.edge);
  S.model.mesh.material.color.setHex(keep.meshCol);
  S.section.axis = keep.sec;
  modelRoot.position.copy(keep.pos); modelRoot.quaternion.copy(keep.quat); modelRoot.scale.copy(keep.scale); S.userScale = keep.userScale;
  modelRoot.updateMatrixWorld(true);
  r.dispose();
  r.forceContextLoss();
  return out;
}

async function buildOutput(kind) {
  const info = reportInfo();
  const base = baseName();
  switch (kind) {
    case 'pdf': return { blob: toPDF(S.insp, info, renderViews()), name: base + '.pdf' };
    case 'iges': return { blob: new Blob([toIGES(S.insp, info)], { type: 'model/iges' }), name: base + '_marks.igs' };
    case 'csv': return { blob: new Blob(['\ufeff' + toCSV(S.insp, info)], { type: 'text/csv' }), name: base + '.csv' };
    case 'json': return { blob: new Blob([toJSON(S.insp, info)], { type: 'application/json' }), name: base + '.json' };
    default: return { blob: await export3D(annotatedObject(kind), kind), name: `${base}_model.${kind}` };
  }
}
async function doExport(kind) {
  if (!S.model) throw new Error('Load a model first.');
  status(`Preparing ${kind.toUpperCase()} …`);
  const { blob, name } = await buildOutput(kind);
  download(blob, name);
  status(`Saved ${name} (${(blob.size / 1024).toFixed(0)} KB) to Downloads.`, 'ok');
}
// every report file in one ZIP, saved to this headset's Downloads folder
async function buildZip() {
  if (!S.model) throw new Error('Load a model first.');
  const { zipSync } = await import('three/addons/libs/fflate.module.js');
  const files = {};
  let pdf = null;
  for (const k of ['pdf', 'iges', 'csv', 'json', 'glb', 'stl', 'obj', 'ply']) {
    status(`Preparing ${k.toUpperCase()} …`);
    const out = await buildOutput(k);
    if (k === 'pdf') pdf = out;
    files[out.name] = new Uint8Array(await out.blob.arrayBuffer());
  }
  const name = baseName() + '_' + new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16) + '.zip';
  return { zip: new Blob([zipSync(files, { level: 6 })], { type: 'application/zip' }), name, pdf };
}
async function saveAllOnHeadset() {
  const { zip, name } = await buildZip();
  download(zip, name);
  status(`Saved ${name} (${(zip.size / 1024 / 1024).toFixed(1)} MB) to Downloads on this headset.`, 'ok');
}

// ---------- email the PDF + ZIP (via the inspector's own Google Apps Script, see email/Code.gs) ----------
const mailCfg = () => ({ url: localStorage.getItem('mailUrl') || '', secret: localStorage.getItem('mailSecret') || '' });
const recentEmails = () => { try { return JSON.parse(localStorage.getItem('mailRecent')) || []; } catch { return []; } };
const validEmails = (t) => /^[^@\s,]+@[^@\s,]+\.[^@\s,]+(\s*,\s*[^@\s,]+@[^@\s,]+\.[^@\s,]+)*$/.test((t || '').trim());
const b64 = async (blob) => {
  const u = new Uint8Array(await blob.arrayBuffer());
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return btoa(s);
};
function emailBody() {
  const info = reportInfo(), sm = summary(S.insp);
  const L = [
    `Inspection report — ${DECISION[S.insp.decision ?? 'null'].label}`, '',
    `Part no.: ${info.partNo || '-'}`, `Job / serial no.: ${info.jobNo || '-'}`, `Inspector: ${info.inspector || '-'}`,
    `CAD model: ${info.model}`, `Date: ${info.date}`, '',
    `Features: ${sm.total}  OK ${sm.c.ok}  Missing ${sm.c.missing}  Shifted ${sm.c.shifted}  Wrong size ${sm.c.wrongsize}  Not checked ${sm.c.unchecked}`,
    `Marks: missing on job ${sm.m['missing-on-job']}  extra on job ${sm.m['extra-on-job']}  damage ${sm.m.damage}`,
  ];
  const bad = S.insp.features.filter((f) => ['missing', 'shifted', 'wrongsize'].includes(f.status));
  if (bad.length) { L.push('', 'Problems:'); for (const f of bad) L.push(`  ${f.id} ${featureNominal(f)} — ${STATUS[f.status].label}${f.measured ? ' (' + featureMeasured(f) + ')' : ''}${f.note ? ' — ' + f.note : ''}`); }
  if (info.remarks) L.push('', 'Remarks: ' + info.remarks);
  L.push('', 'Attached: PDF report and ZIP (PDF, IGES marks, GLB/STL/OBJ/PLY, CSV, JSON).', 'Sent from Part Inspector on Meta Quest.');
  return L.join('\n');
}
async function sendEmail() {
  const to = (S.insp.info?.emailTo || '').trim();
  if (!validEmails(to)) throw new Error('Enter the email address first (Report tab → To).');
  const { zip, name, pdf } = await buildZip();
  const subject = `Inspection ${DECISION[S.insp.decision ?? 'null'].label}: ${reportInfo().partNo || S.model.name} ${reportInfo().jobNo || ''}`.trim();
  const cfg = mailCfg();
  if (cfg.url) {
    status(`Sending email to ${to} …`);
    const payload = {
      secret: cfg.secret, to, subject, body: emailBody(),
      attachments: [
        { name: pdf.name, mimeType: 'application/pdf', data: await b64(pdf.blob) },
        { name, mimeType: 'application/zip', data: await b64(zip) },
      ],
    };
    // text/plain keeps it a "simple" request (Apps Script does not answer CORS preflights)
    const r = await fetch(cfg.url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(payload) });
    let res = null;
    try { res = await r.json(); } catch { /* opaque */ }
    if (!r.ok || !res?.ok) throw new Error('Email not sent: ' + (res?.error || 'HTTP ' + r.status));
  } else {
    const files = [new File([pdf.blob], pdf.name, { type: 'application/pdf' }), new File([zip], name, { type: 'application/zip' })];
    if (!navigator.canShare?.({ files })) throw new Error('Email is not set up yet: on the Report page (flat window) open "Email setup" and paste the Google Apps Script URL.');
    await navigator.share({ files, title: subject, text: emailBody() });
  }
  const rec = [to, ...recentEmails().filter((e) => e !== to)].slice(0, 5);
  localStorage.setItem('mailRecent', JSON.stringify(rec));
  S.insp.sentTo = [...(S.insp.sentTo || []), { to, at: Date.now() }];
  saveInsp();
  status(`Email sent to ${to} with ${pdf.name} and ${name}.`, 'ok');
}

// ---------- frame loop ----------
let lastT = performance.now();
renderer.setAnimationLoop(() => {
  const now = performance.now();
  const dt = Math.min((now - lastT) / 1000, 0.1);
  lastT = now;
  if (S.model) {
    featGroup.visible = S.showFeatures && S.display !== 'hidden';
    const cur = curFeature();
    for (const f of S.insp.features) {
      if (!f._mesh) continue;
      f._mesh.material.opacity = f === cur ? 0.55 + 0.45 * Math.sin(now / 160) : 0.7;
    }
  }
  if (renderer.xr.isPresenting) {
    reportPreview.visible = S.tab === 'finish' && !S.kb && !!S.model;
    if (reportPreview.visible && previewFor !== JSON.stringify(S.insp.features.map((f) => f.status)) + S.model.name + S.insp.marks.length) updateReportPreview();
    if (!panelPlaced) placePanel();
    pollGamepads(dt);
    updateGrab();
    // rays, cursors, hover
    panel.hover.clear();
    S.hover = null;
    for (const c of ctrls) {
      const u = c.userData;
      if (!u.source) continue;
      u.tip.visible = S.xrMode === 'ar' && !u.isHand;
      const hit = grabbers.includes(c) ? null : rayHit(c);
      u.ray.scale.z = hit ? hit.distance : (u.isHand ? 0.3 : 1.5);
      u.cursor.visible = !!hit;
      if (hit) {
        u.cursor.position.copy(hit.point);
        u.cursor.lookAt(raycaster.ray.origin);
        if (hit.kind === 'panel') {
          const b = panelButtonAt(hit.uv);
          if (b) panel.hover.add(b.id);
        } else if (hit.kind === 'model') {
          S.hover = modelRoot.worldToLocal(hit.point.clone());
        }
      }
    }
    updatePoke();
    updateSection();
    if (S.xrMode === 'ar') {
      if (sampling) {
        sampling.pts.push(tipWorld(sampling.ctrl));
        if (performance.now() - sampling.t0 >= SAMPLE_MS) finishSample();
      }
      if (calib) {
        const m = calib.ctrl.matrixWorld.elements;
        calib.samples.push({ R: [m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]], p: [m[12], m[13], m[14]] });
      }
      pickMarkers.children.forEach((mk, i) => {
        mk.scale.setScalar(S.arState === 'capture' && i === S.realPicks.length ? 1 + 0.5 * Math.sin(now / 150) : 1);
      });
      placeHUD();
      drawHUD(hudLines());
    }
    pickMarkers.visible = S.xrMode === 'ar';
    drawPanel();
  } else {
    pickMarkers.visible = true;
    updateSection();
    controls.update();
  }
  renderer.render(scene, camera);
});

// auto-load a model from the PC folder: index.html?model=name.igs
if (urlParams.get('model')) loadServerModel(urlParams.get('model')).catch((e) => status(e.message, 'err'));

// debugging / tests
window.__qi = { sendEmail, buildZip, saveAllOnHeadset, buildOutput, renderViews, setStatus, setDecision, addMark, gotoFeature, curFeature, loadBuffer, solve321, S, deviationAt, modelRoot, camera, renderer, THREE, startXR, panel, ctrls, hands, setPose, placeOnTable };
