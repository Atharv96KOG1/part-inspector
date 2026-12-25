// Offline cache: every app file is stored on the device on first load.
const CACHE = 'part-inspector-v10';
const FILES = [
  './models/P24R5W1008880037.IGS', './models/sample-plate-120x80.stl', './models/sample-cube-10mm.igs',
  './', './index.html', './app.js', './align.js', './features.js', './occt-worker.js', './report.js', './vendor/jspdf.umd.min.js',
  './vendor/hands/left.glb', './vendor/hands/right.glb', './manifest.webmanifest', './icon.svg', './icon-512.png',
  './vendor/three.module.js', './vendor/three-mesh-bvh.module.js',
  './vendor/occt-import-js.js', './vendor/occt-import-js.wasm',
  './vendor/addons/controls/OrbitControls.js', './vendor/addons/loaders/STLLoader.js',
  './vendor/addons/utils/BufferGeometryUtils.js', './vendor/addons/loaders/GLTFLoader.js',
  './vendor/addons/webxr/XRHandModelFactory.js', './vendor/addons/webxr/XRHandPrimitiveModel.js',
  './vendor/addons/webxr/XRHandMeshModel.js',
  './vendor/addons/loaders/OBJLoader.js', './vendor/addons/loaders/PLYLoader.js', './vendor/addons/loaders/3MFLoader.js',
  './vendor/addons/loaders/FBXLoader.js', './vendor/addons/loaders/ColladaLoader.js', './vendor/addons/loaders/AMFLoader.js',
  './vendor/addons/loaders/VRMLLoader.js', './vendor/addons/loaders/TDSLoader.js', './vendor/addons/loaders/TGALoader.js',
  './vendor/addons/curves/NURBSCurve.js', './vendor/addons/curves/NURBSUtils.js', './vendor/addons/libs/fflate.module.js',
  './vendor/addons/libs/chevrotain.module.min.js', './vendor/addons/exporters/GLTFExporter.js', './vendor/addons/exporters/STLExporter.js',
  './vendor/addons/exporters/OBJExporter.js', './vendor/addons/exporters/PLYExporter.js', './vendor/addons/utils/TextureUtils.js',
  './vendor/iwer/iwer.module.min.js', './vendor/iwer/iwer-devui.module.min.js',
];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.includes('/api/')) return;
  // big libraries and models: from the device first (they change only with a new cache version)
  if (/\/(vendor|models)\//.test(url.pathname)) {
    e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || fetch(e.request).then((r) => {
      if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
      return r;
    })));
    return;
  }
  // app code (html, js, manifest): always the newest from the network, the stored copy only when offline
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then((r) => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
