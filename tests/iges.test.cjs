// IGES import check: the 10 mm sample cube must load and measure 10 x 10 x 10 mm.
const fs = require('fs');
const occt = require('../vendor/occt-import-js.js');
occt().then((o) => {
  const r = o.ReadIgesFile(new Uint8Array(fs.readFileSync(__dirname + '/../models/sample-cube-10mm.igs')),
    { linearUnit: 'millimeter', linearDeflectionType: 'absolute_value', linearDeflection: 0.05, angularDeflection: 0.2 });
  const p = r.meshes.flatMap((m) => Array.from(m.attributes.position.array));
  const mn = [0, 1, 2].map((k) => Math.min(...p.filter((_, i) => i % 3 == k)));
  const mx = [0, 1, 2].map((k) => Math.max(...p.filter((_, i) => i % 3 == k)));
  const size = mx.map((v, i) => v - mn[i]);
  console.log('IGES success', r.success, 'meshes', r.meshes.length, 'size mm', size.map((v) => v.toFixed(3)).join(' x '));
  if (!r.success || size.some((v) => Math.abs(v - 10) > 0.01)) { console.error('IGES test FAILED'); process.exit(1); }
  console.log('IGES PASS');
}).catch((e) => { console.error('IGES test FAILED', e); process.exit(1); });
