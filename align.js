// Pure math for 3-2-1 alignment and controller tip (pivot) calibration.
// No dependencies, so it can be unit-tested in Node.

export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const norm = (a) => Math.sqrt(dot(a, a));

/**
 * Build the datum reference frame from 3-2-1 points.
 *   A: 3 points on the primary surface   -> plane A (Z axis = its normal)
 *   B: 2 points on the secondary surface -> line direction inside plane A (X axis)
 *   C: 1 point on the tertiary surface   -> stops the last translation
 * Origin = intersection of plane A, plane B (through B, perpendicular to A) and
 * plane C (through C, perpendicular to A and B).
 *
 * The points only have to lie on the SAME SURFACES as on the model, not at the
 * same spots. Axis signs are fixed by geometry (secondary points lie on the
 * material side of plane A, tertiary point on the material side of plane B), so
 * pick order does not matter unless a point lies almost on the other plane.
 */
export function frame321(A, B, C, minSide, geoN = true, geoX = true) {
  const warnings = [];
  let n = cross(sub(A[1], A[0]), sub(A[2], A[0]));
  const len = norm(n);
  const longest = Math.max(norm(sub(A[1], A[0])), norm(sub(A[2], A[0])), norm(sub(A[2], A[1])));
  // smallest height of the triangle must be at least minSide (2 mm)
  if (len < 1e-12 || len / longest < minSide) {
    throw new Error('Primary points A1-A3 are (almost) on one line. Spread them out as a wide triangle.');
  }
  n = scale(n, 1 / len);

  const bMid = scale(add(B[0], B[1]), 0.5);
  const hB = dot(sub(bMid, A[0]), n);
  if (geoN && hB < 0) n = scale(n, -1);

  let d = sub(B[1], B[0]);
  d = sub(d, scale(n, dot(d, n)));
  const dl = norm(d);
  if (dl < minSide) throw new Error('Secondary points B1, B2 are too close together. Spread them along the surface.');
  let x = scale(d, 1 / dl);
  let y = cross(n, x);

  const hC = dot(sub(C, B[0]), y);
  if (geoX && hC < 0) { x = scale(x, -1); y = scale(y, -1); }

  const o = add(add(scale(x, dot(x, C)), scale(y, dot(y, B[0]))), scale(n, dot(n, A[0])));
  return { x, y, z: n, o, warnings, hB: Math.abs(hB), hC: Math.abs(hC) };
}

// Row-major 4x4 from a frame (columns x, y, z, origin).
function frameMat(f) {
  return [
    f.x[0], f.y[0], f.z[0], f.o[0],
    f.x[1], f.y[1], f.z[1], f.o[1],
    f.x[2], f.y[2], f.z[2], f.o[2],
    0, 0, 0, 1,
  ];
}

function rigidInverse(m) {
  // R^T, -R^T t
  const r = [m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]];
  const t = [m[3], m[7], m[11]];
  return [
    r[0], r[1], r[2], -(r[0] * t[0] + r[1] * t[1] + r[2] * t[2]),
    r[3], r[4], r[5], -(r[3] * t[0] + r[4] * t[1] + r[5] * t[2]),
    r[6], r[7], r[8], -(r[6] * t[0] + r[7] * t[1] + r[8] * t[2]),
    0, 0, 0, 1,
  ];
}

export function mul4(a, b) {
  const o = new Array(16).fill(0);
  for (let i = 0; i < 4; i++)
    for (let j = 0; j < 4; j++)
      for (let k = 0; k < 4; k++) o[i * 4 + j] += a[i * 4 + k] * b[k * 4 + j];
  return o;
}

export function apply4(m, p) {
  return [
    m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3],
    m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7],
    m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11],
  ];
}

/**
 * model, real: arrays of 6 points [A1,A2,A3,B1,B2,C1], same units (meters).
 * Returns row-major 4x4 T that maps model coordinates onto the real part.
 */
export function solve321(model, real, minSide = 0.002) {
  const split = (P) => [P.slice(0, 3), P.slice(3, 5), P[5]];
  // Pass 1: measure how far B is from plane A and C from plane B on BOTH sides.
  const m1 = frame321(...split(model), minSide), r1 = frame321(...split(real), minSide);
  // The same orientation rule must be used for model and part, otherwise one
  // frame could be flipped 180 degrees. Geometry rule only when clear on both.
  const geoN = m1.hB >= minSide && r1.hB >= minSide;
  const geoX = m1.hC >= minSide && r1.hC >= minSide;
  const fm = frame321(...split(model), minSide, geoN, geoX);
  const fr = frame321(...split(real), minSide, geoN, geoX);
  const warn = [];
  if (!geoN) warn.push('Secondary points are within 2 mm of the primary surface: pick A1-A3 and B1-B2 in the SAME order/direction on model and part.');
  if (!geoX) warn.push('Tertiary point is within 2 mm of the secondary surface: pick B1 -> B2 in the SAME direction on model and part.');
  const T = mul4(frameMat(fr), rigidInverse(frameMat(fm)));
  const warnings = warn;
  return { T, warnings };
}

/**
 * Pivot calibration: the tool tip is held in one fixed spot while the
 * controller is rotated. For every sample  R_i * t + p_i = c.
 * Unknowns: t (tip in controller space), c (pivot in world). Least squares.
 * samples: [{ R: row-major 3x3, p: [x,y,z] }]
 */
export function pivotCalibrate(samples) {
  const N = 6;
  const AtA = Array.from({ length: N }, () => new Array(N).fill(0));
  const Atb = new Array(N).fill(0);
  for (const { R, p } of samples) {
    for (let r = 0; r < 3; r++) {
      const row = [R[r * 3], R[r * 3 + 1], R[r * 3 + 2], 0, 0, 0];
      row[3 + r] = -1;
      const b = -p[r];
      for (let i = 0; i < N; i++) {
        Atb[i] += row[i] * b;
        for (let j = 0; j < N; j++) AtA[i][j] += row[i] * row[j];
      }
    }
  }
  const u = solveLinear(AtA, Atb);
  const t = u.slice(0, 3);
  const c = u.slice(3, 6);
  let se = 0;
  for (const { R, p } of samples) {
    const w = [
      R[0] * t[0] + R[1] * t[1] + R[2] * t[2] + p[0],
      R[3] * t[0] + R[4] * t[1] + R[5] * t[2] + p[1],
      R[6] * t[0] + R[7] * t[1] + R[8] * t[2] + p[2],
    ];
    const e = sub(w, c);
    se += dot(e, e);
  }
  // rotation spread: biggest angle between the first sample and any other
  let spreadDeg = 0;
  const R0 = samples[0].R;
  for (const { R } of samples) {
    // trace(R0^T R) = 1 + 2 cos(theta)
    let tr = 0;
    for (let k = 0; k < 3; k++) for (let r = 0; r < 3; r++) tr += R0[r * 3 + k] * R[r * 3 + k];
    const ang = Math.acos(Math.max(-1, Math.min(1, (tr - 1) / 2))) * 180 / Math.PI;
    if (ang > spreadDeg) spreadDeg = ang;
  }
  return { tip: t, pivot: c, rms: Math.sqrt(se / samples.length), spreadDeg };
}

function solveLinear(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    if (Math.abs(M[piv][col]) < 1e-14) throw new Error('Not enough rotation during calibration.');
    [M[col], M[piv]] = [M[piv], M[col]];
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r][col] / M[col][col];
      for (let k = col; k <= n; k++) M[r][k] -= f * M[col][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}
