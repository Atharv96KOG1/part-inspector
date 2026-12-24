// Inspection report outputs: PDF, IGES (inspection marks), CSV, JSON, and 3D exports.
import * as THREE from 'three';

export const STATUS = {
  unchecked: { label: 'Not checked', color: '#8e8e93', rgb: [142, 142, 147], iges: 8, level: 5 },
  ok: { label: 'OK', color: '#30d158', rgb: [48, 209, 88], iges: 3, level: 1 },
  missing: { label: 'Missing on job', color: '#ff453a', rgb: [255, 69, 58], iges: 2, level: 2 },
  shifted: { label: 'Shifted', color: '#ffd60a', rgb: [255, 214, 10], iges: 5, level: 3 },
  wrongsize: { label: 'Wrong size', color: '#bf5af2', rgb: [191, 90, 242], iges: 6, level: 4 },
};
export const MARK = {
  'missing-on-job': { label: 'Missing on job (not machined)', color: '#ff453a', rgb: [255, 69, 58], iges: 2 },
  'extra-on-job': { label: 'Extra on job (not in model)', color: '#0a84ff', rgb: [10, 132, 255], iges: 4 },
  damage: { label: 'Damage / burr / other', color: '#ff9f0a', rgb: [255, 159, 10], iges: 6 },
};
export const DECISION = {
  accept: { label: 'ACCEPTED', rgb: [36, 160, 70] },
  reject: { label: 'REJECTED', rgb: [215, 50, 40] },
  hold: { label: 'ON HOLD', rgb: [230, 160, 0] },
  null: { label: 'NOT DECIDED', rgb: [120, 120, 125] },
};

export function summary(insp) {
  const c = { unchecked: 0, ok: 0, missing: 0, shifted: 0, wrongsize: 0 };
  for (const f of insp.features) c[f.status]++;
  const m = { 'missing-on-job': 0, 'extra-on-job': 0, damage: 0 };
  for (const k of insp.marks) m[k.kind]++;
  const bad = c.missing + c.shifted + c.wrongsize + m['missing-on-job'] + m['extra-on-job'] + m.damage;
  const suggestion = bad > 0 ? 'reject' : c.unchecked > 0 ? 'hold' : 'accept';
  return { c, m, bad, suggestion, total: insp.features.length };
}

const f2 = (x) => (x == null || Number.isNaN(x) ? '' : Number(x).toFixed(2));
const xyz = (p) => (p ? p.map((v) => Number(v).toFixed(2)).join(', ') : '');

export function featureNominal(f) {
  if (f.type === 'hole') return `Hole Ø${f2(f.dia)} x ${f2(f.length)}`;
  if (f.type === 'boss') return `Boss Ø${f2(f.dia)} x ${f2(f.length)}`;
  return `Arc R${f2(f.r)} (${Math.round(f.span)}°)`;
}
export function featureMeasured(f) {
  if (!f.measured) return '';
  const m = f.measured;
  return `Ø${f2(m.dia)}  shift ${f2(m.shift)} (dX ${f2(m.d[0])} dY ${f2(m.d[1])} dZ ${f2(m.d[2])})`;
}

// ---------- CSV / JSON ----------
export function toCSV(insp, info) {
  const q = (s) => `"${String(s ?? '').replace(/"/g, '""')}"`;
  const rows = [['Part', info.partNo], ['Job', info.jobNo], ['Inspector', info.inspector], ['Model', info.model], ['Date', info.date], ['Decision', DECISION[insp.decision ?? 'null'].label], []];
  rows.push(['ID', 'Type', 'Nominal', 'X', 'Y', 'Z', 'Axis', 'Status', 'Measured dia', 'Shift', 'dX', 'dY', 'dZ', 'Note']);
  for (const f of insp.features) {
    const m = f.measured;
    rows.push([f.id, f.type, featureNominal(f), ...f.center.map(f2), f.axis.map((v) => v.toFixed(4)).join(' '), STATUS[f.status].label,
      m ? f2(m.dia) : '', m ? f2(m.shift) : '', m ? f2(m.d[0]) : '', m ? f2(m.d[1]) : '', m ? f2(m.d[2]) : '', f.note]);
  }
  rows.push([]);
  rows.push(['Mark', 'Kind', '', 'X', 'Y', 'Z', '', '', '', '', '', '', '', 'Note']);
  insp.marks.forEach((k, i) => rows.push([`M${i + 1}`, MARK[k.kind].label, '', ...k.pos.map(f2), '', '', '', '', '', '', '', k.note]));
  return rows.map((r) => r.map(q).join(',')).join('\r\n');
}

export function toJSON(insp, info) {
  return JSON.stringify({
    info,
    decision: insp.decision, decidedAt: insp.decidedAt,
    alignment: insp.alignment || null,
    summary: summary(insp),
    features: insp.features.map(({ tris, _mesh, ...f }) => f),
    marks: insp.marks,
  }, null, 2);
}

// ---------- IGES (inspection marks in model coordinates, mm) ----------
function hol(s) { s = String(s).replace(/[,;]/g, ' '); return `${s.length}H${s}`; }
function num(x) {
  if (typeof x === 'string') return x; // integers / pointers passed as strings
  let s = Number(x).toFixed(6).replace(/0+$/, '');
  if (s.endsWith('.')) s += '0';
  return s === '-0.0' ? '0.0' : s;
}
function igesDate(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}.${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
function packTokens(tokens, width) {
  const lines = [];
  let cur = '';
  for (const t of tokens) {
    if (cur.length + t.length > width) { lines.push(cur); cur = ''; }
    cur += t;
  }
  if (cur) lines.push(cur);
  return lines;
}

/**
 * Writes an IGES 5.3 file holding the inspection marks: a circle + axis line for every
 * feature (colour and level by status), measured hole circles, and point crosses for
 * free marks. Units mm, same coordinates as the CAD model, so it overlays the original.
 */
export function toIGES(insp, info) {
  const ents = [];
  const add = (e) => { ents.push(e); return ents.length - 1; };
  const V = (a) => new THREE.Vector3(...a);
  const circle = (center, axis, u, r, color, level, label, font = 1) => {
    const A = V(axis).normalize(), U = V(u).normalize(), W = new THREE.Vector3().crossVectors(A, U);
    const c = V(center);
    const xf = add({ type: 124, params: [U.x, W.x, A.x, c.x, U.y, W.y, A.y, c.y, U.z, W.z, A.z, c.z], color: 0, level, label: '', status: '00010000' });
    add({ type: 100, params: [0, 0, 0, r, 0, r, 0], color, level, label, xform: xf, font });
  };
  const line = (a, b, color, level, label) => add({ type: 110, params: [...a, ...b], color, level, label });
  for (const f of insp.features) {
    const st = STATUS[f.status];
    circle(f.center, f.axis, f.u, f.r, st.iges, st.level, f.id);
    const A = V(f.axis), c = V(f.center), h = Math.max(f.length / 2, 1);
    line(c.clone().addScaledVector(A, -h).toArray(), c.clone().addScaledVector(A, h).toArray(), st.iges, st.level, f.id);
    if (f.measured) circle(f.measured.center, f.axis, f.u, f.measured.dia / 2, 7, 6, f.id + 'M', 2);
  }
  insp.marks.forEach((k, i) => {
    const mk = MARK[k.kind];
    const p = k.pos, s = 2;
    add({ type: 116, params: [p[0], p[1], p[2], '0'], color: mk.iges, level: 10, label: 'M' + (i + 1) });
    for (const d of [[s, 0, 0], [0, s, 0], [0, 0, s]]) {
      line([p[0] - d[0], p[1] - d[1], p[2] - d[2]], [p[0] + d[0], p[1] + d[1], p[2] + d[2]], mk.iges, 10, 'M' + (i + 1));
    }
  });

  const date = igesDate();
  const S = [`Part Inspector 3-2-1 inspection marks for ${info.model || 'model'}`.slice(0, 72), `Decision: ${DECISION[insp.decision ?? 'null'].label}  Part ${info.partNo || '-'}  Job ${info.jobNo || '-'}`.slice(0, 72)];
  const gTokens = [
    '1H,', '1H;', hol(info.partNo || 'PART'), hol('inspection.igs'), hol('Part Inspector 3-2-1'), hol('1.0'),
    '32', '38', '6', '308', '15', hol(info.partNo || 'PART'), '1.0', '2', hol('MM'), '1', '1.0', hol(date),
    '0.001', '10000.0', hol(info.inspector || 'inspector'), hol('QA'), '11', '0', hol(date),
  ].map((t, i, a) => t + (i === a.length - 1 ? ';' : ','));
  const G = packTokens(gTokens, 72);

  // parameter data
  const P = [];
  const deSeq = (i) => 2 * i + 1;
  ents.forEach((e, i) => {
    const toks = [String(e.type), ...e.params.map(num)].map((t, k, a) => t + (k === a.length - 1 ? ';' : ','));
    const lines = packTokens(toks, 64);
    e.pStart = P.length + 1;
    e.pCount = lines.length;
    for (const l of lines) P.push(l.padEnd(64) + ' ' + String(deSeq(i)).padStart(7));
  });
  const fld = (v) => String(v).padStart(8);
  const D = [];
  ents.forEach((e) => {
    D.push([e.type, e.pStart, 0, e.font || 1, e.level || 0, 0, e.xform != null ? deSeq(e.xform) : 0, 0, e.status || '00000000'].map(fld).join(''));
    D.push([e.type, 0, e.color || 0, e.pCount, 0, '', '', (e.label || '').slice(0, 8), 0].map(fld).join(''));
  });
  const sec = (lines, ch) => lines.map((l, i) => l.padEnd(72).slice(0, 72) + ch + String(i + 1).padStart(7));
  const T = `S${String(S.length).padStart(7)}G${String(G.length).padStart(7)}D${String(D.length).padStart(7)}P${String(P.length).padStart(7)}`;
  return [...sec(S, 'S'), ...sec(G, 'G'), ...sec(D, 'D'), ...sec(P, 'P'), ...sec([T], 'T')].join('\r\n') + '\r\n';
}

// ---------- PDF ----------
export function toPDF(insp, info, images) {
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const W = 210, M = 14;
  let y = M;
  const sum = summary(insp);
  const dec = DECISION[insp.decision ?? 'null'];
  const need = (h) => { if (y + h > 297 - M) { footer(); doc.addPage(); y = M; } };
  let page = 1;
  const footer = () => {
    doc.setFontSize(8); doc.setTextColor(130);
    doc.text(`Part Inspector 3-2-1 · ${info.model || ''} · ${info.date}`, M, 297 - 7);
    doc.text(`Page ${page++}`, W - M, 297 - 7, { align: 'right' });
    doc.setTextColor(0);
  };

  doc.setFont('helvetica', 'bold'); doc.setFontSize(20);
  doc.text('Inspection Report', M, y + 7);
  doc.setFillColor(...dec.rgb);
  doc.roundedRect(W - M - 52, y, 52, 13, 2, 2, 'F');
  doc.setTextColor(255); doc.setFontSize(14);
  doc.text(dec.label, W - M - 26, y + 8.7, { align: 'center' });
  doc.setTextColor(0);
  y += 20;

  doc.setFontSize(9.5);
  const kv = [
    ['Part no.', info.partNo || '-'], ['Job / serial no.', info.jobNo || '-'],
    ['Inspector', info.inspector || '-'], ['Date / time', info.date],
    ['CAD model', info.model || '-'], ['Alignment', insp.alignment?.method || 'VR review (no real part alignment)'],
  ];
  if (insp.alignment?.residuals) kv.push(['Datum residuals (mm)', insp.alignment.residuals.map((r) => r.toFixed(2)).join('  ')]);
  if (insp.alignment?.tipRms != null) kv.push(['Controller tip RMS (mm)', insp.alignment.tipRms.toFixed(2)]);
  if (insp.decidedAt) kv.push(['Decision recorded', `${new Date(insp.decidedAt).toLocaleString()} by ${info.inspector || 'inspector'} (human-in-the-loop)`]);
  for (const [k, v] of kv) {
    doc.setFont('helvetica', 'bold'); doc.text(k, M, y);
    doc.setFont('helvetica', 'normal'); doc.text(String(v), M + 46, y, { maxWidth: W - 2 * M - 46 });
    y += 5.6;
  }
  y += 2;
  // summary boxes
  const boxes = [
    ['Features', sum.total, [60, 60, 65]], ['OK', sum.c.ok, STATUS.ok.rgb], ['Missing', sum.c.missing, STATUS.missing.rgb],
    ['Shifted', sum.c.shifted, [200, 160, 0]], ['Wrong size', sum.c.wrongsize, STATUS.wrongsize.rgb],
    ['Not checked', sum.c.unchecked, STATUS.unchecked.rgb], ['Extra on job', sum.m['extra-on-job'], MARK['extra-on-job'].rgb],
  ];
  const bw = (W - 2 * M - 6 * 2) / 7;
  boxes.forEach(([l, v, c], i) => {
    const x = M + i * (bw + 2);
    doc.setDrawColor(...c); doc.setLineWidth(0.6); doc.roundedRect(x, y, bw, 15, 1.5, 1.5, 'S');
    doc.setTextColor(...c); doc.setFont('helvetica', 'bold'); doc.setFontSize(14);
    doc.text(String(v), x + bw / 2, y + 7, { align: 'center' });
    doc.setFontSize(7); doc.setFont('helvetica', 'normal');
    doc.text(l, x + bw / 2, y + 12, { align: 'center' });
  });
  doc.setTextColor(0);
  y += 21;
  doc.setFontSize(9);
  doc.text(`System suggestion: ${DECISION[sum.suggestion].label} (${sum.bad} issue${sum.bad === 1 ? '' : 's'} found). Final decision is the inspector's.`, M, y);
  y += 6;

  // images
  if (images?.iso) {
    const iw = W - 2 * M, ih = iw * images.h / images.w;
    need(ih + 4);
    doc.addImage(images.iso, 'JPEG', M, y, iw, ih);
    y += ih + 3;
  }
  // legend
  need(8);
  let lx = M;
  doc.setFontSize(7.5);
  for (const s of Object.values(STATUS)) {
    doc.setFillColor(...s.rgb); doc.circle(lx + 1.5, y - 1, 1.5, 'F');
    doc.text(s.label, lx + 4, y); lx += doc.getTextWidth(s.label) + 10;
  }
  for (const k of Object.values(MARK)) {
    doc.setFillColor(...k.rgb); doc.rect(lx, y - 2.5, 3, 3, 'F');
    const t = 'Mark: ' + k.label.split(' (')[0].replace(' / burr / other', '');
    doc.text(t, lx + 4, y); lx += doc.getTextWidth(t) + 8;
  }
  y += 6;
  if (images?.top && images?.front) {
    const iw = (W - 2 * M - 4) / 2, ih = iw * images.h / images.w;
    need(ih + 8);
    doc.setFontSize(8);
    doc.text('Top view', M, y); doc.text('Front view', M + iw + 4, y);
    y += 1.5;
    doc.addImage(images.top, 'JPEG', M, y, iw, ih);
    doc.addImage(images.front, 'JPEG', M + iw + 4, y, iw, ih);
    y += ih + 5;
  }

  // findings table
  const table = (title, cols, rows) => {
    need(14);
    doc.setFont('helvetica', 'bold'); doc.setFontSize(11);
    doc.text(title, M, y); y += 5;
    doc.setFontSize(7.8);
    const head = () => {
      doc.setFillColor(235, 237, 240); doc.rect(M, y - 3.6, W - 2 * M, 5.2, 'F');
      let x = M + 1;
      doc.setFont('helvetica', 'bold');
      for (const c of cols) { doc.text(c.h, x, y); x += c.w; }
      doc.setFont('helvetica', 'normal');
      y += 5;
    };
    head();
    for (const r of rows) {
      const cells = r.cells.map((t, i) => doc.splitTextToSize(String(t ?? ''), cols[i].w - 2));
      const h = Math.max(...cells.map((c) => c.length)) * 3.4 + 1.2;
      if (y + h > 297 - M - 6) { footer(); doc.addPage(); y = M + 4; head(); }
      let x = M + 1;
      cells.forEach((c, i) => {
        if (r.color && i === r.colorCol) { doc.setTextColor(...r.color); doc.setFont('helvetica', 'bold'); }
        doc.text(c, x, y);
        doc.setTextColor(0); doc.setFont('helvetica', 'normal');
        x += cols[i].w;
      });
      y += h;
      doc.setDrawColor(225); doc.setLineWidth(0.2); doc.line(M, y - 3, W - M, y - 3);
    }
    y += 3;
  };
  table('Features', [
    { h: 'ID', w: 10 }, { h: 'Nominal (mm)', w: 32 }, { h: 'Position X, Y, Z (mm)', w: 38 },
    { h: 'Measured', w: 40 }, { h: 'Status', w: 24 }, { h: 'Note', w: W - 2 * M - 144 },
  ], insp.features.map((f) => ({
    cells: [f.id, featureNominal(f), xyz(f.center), featureMeasured(f), STATUS[f.status].label, f.note],
    color: STATUS[f.status].rgb.map((c) => Math.round(c * 0.8)), colorCol: 4,
  })));
  if (insp.marks.length) {
    table('Marks placed by inspector', [
      { h: '#', w: 10 }, { h: 'Type', w: 52 }, { h: 'Position X, Y, Z (mm)', w: 44 }, { h: 'Note', w: W - 2 * M - 106 },
    ], insp.marks.map((k, i) => ({ cells: [`M${i + 1}`, MARK[k.kind].label, xyz(k.pos), k.note], color: MARK[k.kind].rgb, colorCol: 1 })));
  }
  if (info.remarks) {
    need(16);
    doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.text('Remarks', M, y); y += 5;
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9);
    const t = doc.splitTextToSize(info.remarks, W - 2 * M);
    need(t.length * 4.2); doc.text(t, M, y); y += t.length * 4.2 + 3;
  }
  need(26);
  doc.setFontSize(7.5); doc.setTextColor(90);
  const disc = doc.splitTextToSize('Method note: features were checked visually by the inspector against the CAD overlay (human-in-the-loop). ' +
    'AR overlay accuracy on Meta Quest 3/3S is typically 2-5 mm, so this report identifies missing, extra or grossly shifted features; ' +
    'it is not a dimensional tolerance certificate. Measured values from AR probing carry the same uncertainty.', W - 2 * M);
  doc.text(disc, M, y); y += disc.length * 3.4 + 8;
  doc.setTextColor(0); doc.setFontSize(9);
  doc.line(M, y, M + 70, y); doc.line(W - M - 70, y, W - M, y);
  doc.text('Inspector signature', M, y + 4); doc.text('Approved by', W - M - 70, y + 4);
  footer();
  return doc.output('blob');
}

// ---------- 3D exports ----------
export async function export3D(obj, format) {
  if (format === 'stl') {
    const { STLExporter } = await import('three/addons/exporters/STLExporter.js');
    return new Blob([new STLExporter().parse(obj, { binary: true })], { type: 'model/stl' });
  }
  if (format === 'obj') {
    const { OBJExporter } = await import('three/addons/exporters/OBJExporter.js');
    return new Blob([new OBJExporter().parse(obj)], { type: 'text/plain' });
  }
  if (format === 'ply') {
    const { PLYExporter } = await import('three/addons/exporters/PLYExporter.js');
    const data = await new Promise((res) => new PLYExporter().parse(obj, res, { binary: true }));
    return new Blob([data], { type: 'application/octet-stream' });
  }
  if (format === 'glb') {
    const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js');
    const data = await new GLTFExporter().parseAsync(obj, { binary: true });
    return new Blob([data], { type: 'model/gltf-binary' });
  }
  throw new Error('Unknown format ' + format);
}
