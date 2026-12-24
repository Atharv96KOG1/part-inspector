// Automatic feature detection on the CAD mesh: holes, bosses and arcs (slot ends).
// Faces come from the CAD file (IGES/STEP B-rep faces) when available, otherwise
// from region growing on the mesh. Each face group is tested for a cylinder.
import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3();
const _e1 = new THREE.Vector3(), _e2 = new THREE.Vector3();

function triNormalArea(pos, idx, t, out) {
  _a.fromBufferAttribute(pos, idx[t * 3]);
  _b.fromBufferAttribute(pos, idx[t * 3 + 1]);
  _c.fromBufferAttribute(pos, idx[t * 3 + 2]);
  _e1.subVectors(_b, _a); _e2.subVectors(_c, _a);
  out.crossVectors(_e1, _e2);
  const l = out.length();
  if (l > 0) out.divideScalar(l);
  return l / 2;
}

// Group triangles into smooth regions (used for STL/OBJ/... that have no CAD faces).
export function regionGroups(geom, maxAngleDeg = 25) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', geom.attributes.position);
  g.setIndex(geom.index);
  const w = mergeVertices(g, 1e-4);
  const idx = w.index.array, pos = w.attributes.position;
  const nT = idx.length / 3, nV = pos.count;
  const normals = new Float32Array(nT * 3);
  const n = new THREE.Vector3();
  for (let t = 0; t < nT; t++) { triNormalArea(pos, idx, t, n); normals.set([n.x, n.y, n.z], t * 3); }
  const edges = new Map();
  for (let t = 0; t < nT; t++) {
    for (let k = 0; k < 3; k++) {
      const a = idx[t * 3 + k], b = idx[t * 3 + (k + 1) % 3];
      const key = a < b ? a * nV + b : b * nV + a;
      const l = edges.get(key);
      if (l) l.push(t); else edges.set(key, [t]);
    }
  }
  const cosT = Math.cos(THREE.MathUtils.degToRad(maxAngleDeg));
  const region = new Int32Array(nT).fill(-1);
  const groups = [];
  for (let s = 0; s < nT; s++) {
    if (region[s] >= 0) continue;
    const gi = groups.length, list = [s];
    region[s] = gi;
    for (let q = 0; q < list.length; q++) {
      const t = list[q];
      for (let k = 0; k < 3; k++) {
        const a = idx[t * 3 + k], b = idx[t * 3 + (k + 1) % 3];
        const key = a < b ? a * nV + b : b * nV + a;
        for (const u of edges.get(key)) {
          if (region[u] >= 0) continue;
          const d = normals[t * 3] * normals[u * 3] + normals[t * 3 + 1] * normals[u * 3 + 1] + normals[t * 3 + 2] * normals[u * 3 + 2];
          if (d >= cosT) { region[u] = gi; list.push(u); }
        }
      }
    }
    groups.push(list);
  }
  w.dispose();
  return groups;
}

function splitFlat(geom, tris) {
  const pos = geom.attributes.position, idx = geom.index.array;
  const n = new THREE.Vector3();
  const planes = new Map();
  let total = 0;
  const info = [];
  for (const t of tris) {
    const ar = triNormalArea(pos, idx, t, n);
    total += ar;
    _a.fromBufferAttribute(pos, idx[t * 3]);
    const key = [n.x, n.y, n.z].map((x) => Math.round(x * 500)).join(',') + ':' + Math.round(n.dot(_a) * 50);
    info.push([t, key]);
    planes.set(key, (planes.get(key) || 0) + ar);
  }
  const rest = new Set(info.filter(([, k]) => planes.get(k) < total * 0.08).map(([t]) => t));
  if (rest.size === tris.length || rest.size < 4) return [];
  // connected pieces of what is left (shared vertex positions)
  const vkey = (i) => { _b.fromBufferAttribute(pos, i); return `${Math.round(_b.x * 1e3)},${Math.round(_b.y * 1e3)},${Math.round(_b.z * 1e3)}`; };
  const byV = new Map();
  for (const t of rest) for (let k = 0; k < 3; k++) {
    const key = vkey(idx[t * 3 + k]);
    const l = byV.get(key); if (l) l.push(t); else byV.set(key, [t]);
  }
  const seen = new Set(), out = [];
  for (const s of rest) {
    if (seen.has(s)) continue;
    const list = [s]; seen.add(s);
    for (let q = 0; q < list.length; q++) {
      const t = list[q];
      for (let k = 0; k < 3; k++) for (const u of byV.get(vkey(idx[t * 3 + k]))) if (!seen.has(u)) { seen.add(u); list.push(u); }
    }
    out.push(list);
  }
  return out;
}

// symmetric 3x3 eigen decomposition (Jacobi). Returns values ascending with vectors.
function eigSym3(m) {
  const a = [[m[0], m[1], m[2]], [m[1], m[3], m[4]], [m[2], m[4], m[5]]];
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 50; sweep++) {
    let off = Math.abs(a[0][1]) + Math.abs(a[0][2]) + Math.abs(a[1][2]);
    if (off < 1e-15) break;
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
      if (Math.abs(a[p][q]) < 1e-18) continue;
      const th = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < 3; k++) {
        const akp = a[k][p], akq = a[k][q];
        a[k][p] = c * akp - s * akq; a[k][q] = s * akp + c * akq;
      }
      for (let k = 0; k < 3; k++) {
        const apk = a[p][k], aqk = a[q][k];
        a[p][k] = c * apk - s * aqk; a[q][k] = s * apk + c * aqk;
      }
      for (let k = 0; k < 3; k++) {
        const vkp = v[k][p], vkq = v[k][q];
        v[k][p] = c * vkp - s * vkq; v[k][q] = s * vkp + c * vkq;
      }
    }
  }
  const out = [0, 1, 2].map((i) => ({ val: a[i][i], vec: new THREE.Vector3(v[0][i], v[1][i], v[2][i]) }));
  return out.sort((x, y) => x.val - y.val);
}

// try to fit a cylinder to a triangle group
function fitCylinder(geom, tris) {
  const pos = geom.attributes.position, idx = geom.index.array;
  const n = new THREE.Vector3();
  const C = [0, 0, 0, 0, 0, 0];
  let area = 0;
  const vset = new Set();
  for (const t of tris) {
    const ar = triNormalArea(pos, idx, t, n);
    if (ar <= 0) continue;
    area += ar;
    C[0] += ar * n.x * n.x; C[1] += ar * n.x * n.y; C[2] += ar * n.x * n.z;
    C[3] += ar * n.y * n.y; C[4] += ar * n.y * n.z; C[5] += ar * n.z * n.z;
    vset.add(idx[t * 3]); vset.add(idx[t * 3 + 1]); vset.add(idx[t * 3 + 2]);
  }
  if (area <= 0 || vset.size < 6) return null;
  const e = eigSym3(C.map((x) => x / area));
  // planar: normals all the same; cylinder: normals perpendicular to one axis and spread
  if (e[1].val < 0.01) return null;
  if (e[0].val > 0.004) return null;
  const axis = e[0].vec.normalize();
  const u = new THREE.Vector3(1, 0, 0);
  if (Math.abs(axis.dot(u)) > 0.9) u.set(0, 1, 0);
  u.sub(axis.clone().multiplyScalar(axis.dot(u))).normalize();
  const v = new THREE.Vector3().crossVectors(axis, u);
  // Kasa circle fit in (u, v)
  const P = [];
  let tMin = Infinity, tMax = -Infinity;
  const p = new THREE.Vector3();
  for (const i of vset) {
    p.fromBufferAttribute(pos, i);
    P.push([p.dot(u), p.dot(v)]);
    const t = p.dot(axis);
    if (t < tMin) tMin = t; if (t > tMax) tMax = t;
  }
  let sxx = 0, sxy = 0, syy = 0, sx = 0, sy = 0, sxz = 0, syz = 0, sz = 0;
  for (const [x, y] of P) {
    const z = x * x + y * y;
    sxx += x * x; sxy += x * y; syy += y * y; sx += x; sy += y; sxz += x * z; syz += y * z; sz += z;
  }
  const N = P.length;
  // solve [sxx sxy sx; sxy syy sy; sx sy N] [D E F]^T = -[sxz syz sz]
  const M = [[sxx, sxy, sx, -sxz], [sxy, syy, sy, -syz], [sx, sy, N, -sz]];
  for (let c = 0; c < 3; c++) {
    let pv = c;
    for (let r = c + 1; r < 3; r++) if (Math.abs(M[r][c]) > Math.abs(M[pv][c])) pv = r;
    if (Math.abs(M[pv][c]) < 1e-12) return null;
    [M[c], M[pv]] = [M[pv], M[c]];
    for (let r = 0; r < 3; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k < 4; k++) M[r][k] -= f * M[c][k];
    }
  }
  const D = M[0][3] / M[0][0], E = M[1][3] / M[1][1], F = M[2][3] / M[2][2];
  const cx = -D / 2, cy = -E / 2;
  const r2 = cx * cx + cy * cy - F;
  if (!(r2 > 0)) return null;
  const r = Math.sqrt(r2);
  let se = 0;
  const angs = [];
  for (const [x, y] of P) {
    const d = Math.hypot(x - cx, y - cy) - r;
    se += d * d;
    angs.push(Math.atan2(y - cy, x - cx));
  }
  const rms = Math.sqrt(se / N);
  if (rms > Math.max(0.02 * r, 0.05)) return null;
  angs.sort((a1, a2) => a1 - a2);
  let gap = angs[0] + 2 * Math.PI - angs[angs.length - 1];
  for (let i = 1; i < angs.length; i++) gap = Math.max(gap, angs[i] - angs[i - 1]);
  const span = 360 - THREE.MathUtils.radToDeg(gap);
  // concave (hole) when face normals point towards the axis
  let concave = 0;
  const cen = new THREE.Vector3();
  for (const t of tris) {
    const ar = triNormalArea(pos, idx, t, n);
    cen.set(0, 0, 0);
    for (let k = 0; k < 3; k++) cen.add(p.fromBufferAttribute(pos, idx[t * 3 + k]));
    cen.divideScalar(3);
    const rx = cen.dot(u) - cx, ry = cen.dot(v) - cy;
    concave += ar * (n.dot(u) * rx + n.dot(v) * ry);
  }
  const tMid = (tMin + tMax) / 2;
  const center = u.clone().multiplyScalar(cx).add(v.clone().multiplyScalar(cy)).add(axis.clone().multiplyScalar(tMid));
  return { axis, u, v, r, rms, span, concave: concave < 0, length: tMax - tMin, center, tMin, tMax, cx, cy };
}

/**
 * geom: indexed BufferGeometry in mm. faceGroups: optional CAD faces (arrays of triangle indices).
 * Returns features sorted: holes, bosses, arcs.
 */
export function detectFeatures(geom, faceGroups) {
  const fromCad = !!(faceGroups && faceGroups.length);
  const groups = fromCad ? faceGroups : regionGroups(geom);
  const cyl = [];
  for (const tris of groups) {
    if (tris.length < 4) continue;
    const f = fitCylinder(geom, tris);
    if (f) { cyl.push({ ...f, tris: [...tris] }); continue; }
    if (fromCad) continue;
    // a smooth region can be flat walls blended into arcs (slots): drop the big
    // flat patches and try again on what is left
    for (const sub of splitFlat(geom, tris)) {
      if (sub.length < 4) continue;
      const g2 = fitCylinder(geom, sub);
      if (g2) cyl.push({ ...g2, tris: sub });
    }
  }
  // merge faces of the same cylinder (CAD often splits a hole into 2 half faces)
  const used = new Array(cyl.length).fill(false);
  const merged = [];
  for (let i = 0; i < cyl.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    let tris = [...cyl[i].tris];
    for (let j = i + 1; j < cyl.length; j++) {
      if (used[j]) continue;
      const a = cyl[i], b = cyl[j];
      const par = Math.abs(a.axis.dot(b.axis)) > 0.9995;
      const dr = Math.abs(a.r - b.r) < Math.max(0.05, a.r * 0.002);
      const off = b.center.clone().sub(a.center);
      const lineDist = off.sub(a.axis.clone().multiplyScalar(off.dot(a.axis))).length();
      if (par && dr && lineDist < Math.max(0.05, a.r * 0.005) && a.concave === b.concave) {
        used[j] = true;
        tris = tris.concat(b.tris);
      }
    }
    const f = tris.length === cyl[i].tris.length ? cyl[i] : fitCylinder(geom, tris);
    if (f) merged.push({ ...f, tris });
  }
  const feats = [];
  for (const f of merged) {
    const full = f.span >= 300;
    if (!full && f.span < 150) continue; // small fillets are not inspection features
    if (!full && f.r < 0.3) continue; // edge breaks / tiny blends
    const type = full ? (f.concave ? 'hole' : 'boss') : 'arc';
    feats.push({
      type,
      dia: 2 * f.r,
      r: f.r,
      center: f.center.toArray(),
      axis: f.axis.toArray(),
      u: f.u.toArray(),
      length: f.length,
      span: f.span,
      tris: f.tris,
    });
  }
  const order = { hole: 0, boss: 1, arc: 2 };
  const q = (x) => Math.round(x * 100);
  feats.sort((a, b) => order[a.type] - order[b.type] || q(b.dia) - q(a.dia) || q(a.center[0]) - q(b.center[0]) || q(a.center[1]) - q(b.center[1]) || q(a.center[2]) - q(b.center[2]));
  const pre = { hole: 'H', boss: 'B', arc: 'R' };
  const count = { hole: 0, boss: 0, arc: 0 };
  for (const f of feats) {
    f.id = pre[f.type] + (++count[f.type]);
    f.status = 'unchecked';
    f.note = '';
    f.measured = null;
  }
  return feats;
}

export function featureLabel(f) {
  const c = f.center.map((x) => x.toFixed(2)).join(', ');
  if (f.type === 'hole') return `${f.id} Hole Ø${f.dia.toFixed(2)} depth ${f.length.toFixed(1)} @ (${c})`;
  if (f.type === 'boss') return `${f.id} Boss Ø${f.dia.toFixed(2)} height ${f.length.toFixed(1)} @ (${c})`;
  return `${f.id} Arc R${f.r.toFixed(2)} ${f.span.toFixed(0)}° @ (${c})`;
}

// circle through 3 points (model mm), projected on the plane normal to `axis`
export function circleFrom3(pts, axis, u) {
  const A = new THREE.Vector3(...axis), U = new THREE.Vector3(...u);
  const V = new THREE.Vector3().crossVectors(A, U);
  const P = pts.map((p) => [p.dot(U), p.dot(V), p.dot(A)]);
  const [x1, y1] = P[0], [x2, y2] = P[1], [x3, y3] = P[2];
  const d = 2 * (x1 * (y2 - y3) + x2 * (y3 - y1) + x3 * (y1 - y2));
  if (Math.abs(d) < 1e-9) return null;
  const s1 = x1 * x1 + y1 * y1, s2 = x2 * x2 + y2 * y2, s3 = x3 * x3 + y3 * y3;
  const ux = (s1 * (y2 - y3) + s2 * (y3 - y1) + s3 * (y1 - y2)) / d;
  const uy = (s1 * (x3 - x2) + s2 * (x1 - x3) + s3 * (x2 - x1)) / d;
  const r = Math.hypot(x1 - ux, y1 - uy);
  const t = (P[0][2] + P[1][2] + P[2][2]) / 3;
  const center = U.clone().multiplyScalar(ux).add(V.clone().multiplyScalar(uy)).add(A.clone().multiplyScalar(t));
  return { center, r, dia: 2 * r };
}
