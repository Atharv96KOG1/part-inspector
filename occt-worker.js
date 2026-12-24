// Converts IGES / STEP / BREP to triangles off the main thread, so the page (and the
// headset view) stays responsive while a big CAD file is read.
/* global occtimportjs */
importScripts('vendor/occt-import-js.js');
let occt = null;

self.onmessage = async (e) => {
  const { id, kind, data, params } = e.data;
  try {
    occt ??= await occtimportjs({ locateFile: (f) => 'vendor/' + f });
    const t0 = performance.now();
    const res = kind === 'iges' ? occt.ReadIgesFile(data, params)
      : kind === 'step' ? occt.ReadStepFile(data, params) : occt.ReadBrepFile(data, params);
    if (!res || !res.success) { self.postMessage({ id, error: 'read-failed' }); return; }
    const meshes = [];
    const transfer = [];
    for (const m of res.meshes) {
      const pos = Float32Array.from(m.attributes.position.array);
      const idx = m.index ? Uint32Array.from(m.index.array) : null;
      transfer.push(pos.buffer);
      if (idx) transfer.push(idx.buffer);
      meshes.push({ pos, idx, faces: (m.brep_faces || []).map((f) => [f.first, f.last]) });
    }
    self.postMessage({ id, meshes, ms: performance.now() - t0 }, transfer);
  } catch (err) {
    self.postMessage({ id, error: String(err && err.message || err) });
  }
};
