# Part Inspector 3-2-1 — Meta Quest 3 / 3S

An XR app for checking machined parts against CAD. No Unity, Blender or app store needed: it is a
WebXR app that runs in the **Meta Quest Browser**, and you can install it on the headset like an app.

- **VR mode**: a virtual inspection room with a table. Pick up the job with your **hands** (pinch) or
  **controllers** (trigger or grip). Rotate it with **X / Y / Z axis lock**, move it with axis lock or pin it,
  snap to 15°, quick turns of ±90° and 180°, scale with 1:1 lock, **measure** point to point in mm,
  **section cut** along X / Y / Z, ghost / solid / edges display.
- **AR mode (passthrough)**: see the real job through the cameras. **Grab the CAD model and put it on the
  real part** (hands or controllers, with axis locks and 0.5 / 1 / 5 mm nudge), or use **3-2-1 alignment**
  for a precise fit. Then check every hole, boss and slot end.
- **HITL inspection (human in the loop)**: the app finds holes, bosses and slot ends in the CAD. You mark each
  one **OK / Missing / Shifted / Wrong size**, and mark spots that are **missing on the job**, **extra on the
  job (not in the model)** or **damaged**. In AR you can probe a real hole with 3 tip points to measure
  its diameter and shift. Finally you choose **ACCEPT / REJECT / HOLD**; the app only suggests.
- **Report**: a PDF report with pictures, plus the marked-up model as **GLB, STL, OBJ, PLY**, the marks as
  **IGES**, and **CSV / JSON**. "Save all to PC" writes every file into `reports/` on the PC.
- **Real 3D hands**: proper hand models (not spheres), stored in the app so they work offline.
- **Offline**: every library is in `vendor/`. Nothing is loaded from the internet. Your CAD file is read
  on the headset (or the PC) and is never uploaded anywhere.
- **Files you can open**: CAD `.igs .iges .stp .step .brep`; mesh `.stl .obj .ply .glb .gltf .3mf .fbx .dae .amf .wrl .3ds`.
  CAD is read in mm. For mesh files, pick the units (Auto = mm, except glTF/DAE in metres and FBX in cm).
  Native SolidWorks, CATIA, NX or Creo files must be exported to STEP or IGES first.

**Download the Quest app (APK):** [PartInspector-1.0.0.apk](https://github.com/Atharv96KOG1/part-inspector/releases/latest/download/PartInspector-1.0.0.apk)
· [all releases](https://github.com/Atharv96KOG1/part-inspector/releases) · install steps: [INSTALL-QUEST.md](INSTALL-QUEST.md)

![VR view with hand tracking](docs/demo-vr-hands.png)

---

## Accuracy: read this first

The **maths is exact**. The tests check the 3-2-1 solve to 0.00000000001 mm. With perfect tracking, the
emulator test gave an overlay error of 0.00006 mm and a probe reading of exactly 0.800 mm.

**The headset is not exact.** The Quest 3S cameras track the controller to within a few millimetres,
and that limit comes from the hardware. No software can remove it. Realistic numbers in AR:

| Item | Typical error |
|---|---|
| Controller tip after pivot calibration | 0.3 – 1 mm RMS |
| Captured point (tip held still, 0.7 s average) | 1 – 2 mm |
| Overlay of the CAD on the real part | **2 – 5 mm**, and it can drift if you walk around a lot |

So **use AR to find gross errors**: a missing hole, a missing machined face, a feature shifted by about
5 mm or more, a wrong side or a mirrored part. **Do not use it to accept or reject tolerances.** For that,
use a CMM, height gauge, bore gauge or similar. The app shows datum residuals and the tip RMS so you
can see how good each alignment is.

VR mode has no tracking error for measuring, because it measures on the CAD itself. The numbers there
are CAD values. The mesh chord error is set by the "Surface accuracy" option (default 0.05 mm).

---

## Run your own copy or change the code

One command with Docker, on any computer (Windows, Mac, Linux):

```bash
docker run -d --name part-inspector -p 8080:8080 -p 8443:8443 -e PUBLIC_HOST=<this computer's Wi-Fi IP> -v pi-reports:/data/reports -v pi-cert:/data/cert ghcr.io/atharv96kog1/part-inspector:latest
```

Then open http://localhost:8080 on the computer, or https://&lt;IP&gt;:8443 on the Quest.
For full setup, live-reload development, the change checklist and troubleshooting, see **[DEVELOPING.md](DEVELOPING.md)**.

## 1. Start the app (on your Mac)

Requires Python 3 (already on your Mac). In Terminal:

```bash
cd ~/Clinware/quest-inspect
```

```bash
python3 serve.py
```

It prints an address such as `https://192.168.1.23:8443`. The Mac and the Quest only need to be on the
same Wi-Fi or router. **No internet is needed.**

On the Quest, open **Meta Quest Browser**, type that address, then choose **Advanced → Proceed**
(the certificate is self-signed, which is normal for a local server).

Put your IGES/STEP/STL files in the `models/` folder on the Mac. They appear in the app's
"From PC models folder" list. You can also pick a file stored on the Quest with **Choose file**.

### Install it as an app on the Quest, fully offline (recommended once)

The Quest Browser will only save the app for offline use on a fully secure connection. The USB route
gives you one:

1. Turn on Developer Mode for the headset (Meta Horizon phone app → Devices → Developer Mode).
2. On the Mac, install adb once: `brew install android-platform-tools`
3. Connect the Quest with a USB-C cable and allow USB debugging in the headset.
4. Run these on the Mac:

```bash
python3 serve.py --usb
```

```bash
adb reverse tcp:8080 tcp:8080
```

5. On the Quest, open `http://localhost:8080`. The page says **"Offline ready"**.
6. In the browser menu choose **Install app** (or Add to library). It then opens from your app library,
   with no PC, cable or internet needed. Load CAD files with **Choose file** (copy them to the Quest's
   Downloads folder over USB first).

---

## 2. Inspect in VR

Load the model, then press **Start VR**. The part sits on the table at true size (1:1). A menu panel is at
your left. Click it with the controller ray, pinch at it, or **poke it with your finger**.

| Action | Hands | Controllers |
|---|---|---|
| Pick up / rotate / move the job | Pinch on it (or near it) and move your hand | Trigger on it, or **grip** from anywhere |
| Scale (1:1 lock off) | Pinch with both hands, pull apart | Grip with both, pull apart |
| Press a menu button | Pinch-ray or finger poke | Trigger on the button |
| Cycle rotate lock Free → X → Y → Z | menu | **B / Y** |
| Switch Grab / Measure | menu | **A / X** |
| Cycle display Ghost / Solid / Edges / Hidden | menu | **thumbstick click** |
| Turn the part about the locked axis | menu ±90° / 180° | **right stick left/right** |
| Tilt the part (when rotate lock is Free) | – | **right stick up/down** |
| Slide the section plane | menu −10 / −1 / +1 / +10 mm | **left stick up/down** |

**Rotate lock X / Y / Z**: while you hold the job, it only turns about that **model** axis. The red, green
and blue arrows on the part show the axes, and the locked one is drawn bigger. **Move lock X / Y / Z**
slides the part only along that axis. **Pin** keeps it in place, so it only rotates. **Snap 15°** rounds
the locked rotation to 15° steps. The panel shows the rotation from the start pose, the scale (with a
warning when it is not 1:1), the CAD coordinates under your pointer, and the last measurement with its
dX / dY / dZ.

## 3. Check on the real part (AR passthrough)

**On the PC (or the flat Quest browser page)**, click 6 points on the model:

- **A1, A2, A3**: three points on the primary datum surface. Spread them out as a wide triangle.
- **B1, B2**: two points on the secondary surface, far apart.
- **C1**: one point on the tertiary surface.

The real-part points must be on the **same surfaces**, but not at the same spots. Pick order does not
matter, except when a point is within 2 mm of another datum surface: then the app warns you, and you
must pick in the same order and direction on the model and on the part.

**In the headset**, press **Start AR**. The model appears in front of you in **Grab & place** mode:

- Pinch it (hands), or point and pull TRIGGER, or hold GRIP from anywhere, and put it on the real part.
  Rotate / move locks work as in VR; the right stick turns it about the locked axis.
- Fine-tune in the menu with **Nudge X± Y± Z±** (0.5 / 1 / 5 mm steps) and **Turn ±0.5°**.
- Press **Lock ✓** (or A / X). This is enough for finding missing or extra features.

For a precise fit, press **3-2-1 points** in the menu instead (you need the 6 model points first):

1. **Calibrate the tip once** (it is saved): put the controller tip in a small dimple (centre punch mark
   or drilled countersink), **hold GRIP**, and rotate the controller in all directions for 3–5 s. Then
   release. The app accepts RMS up to 3 mm (aim for under 1 mm).
2. Touch the real part with the red tip at each step shown (A1 … C1). Hold still and pull **TRIGGER**.
   The app averages for 0.7 s and rejects the point if your hand moved more than 1.5 mm. **B / Y** undoes
   the last point.
3. After the 6th point it aligns automatically. The HUD shows the distance from each datum point to the
   CAD surface (small numbers mean a good alignment).
4. **Inspect**: the CAD overlays the part. The HUD shows the live tip-to-CAD distance with dX, dY, dZ in
   model axes. **TRIGGER** leaves a probe mark with its value (green ≤ 1 mm, yellow ≤ 3 mm,
   red > 3 mm). Section cut and display modes work here too.

## Everything inside the headset

The 3D menu (point and pull TRIGGER, or poke with a finger) has these tabs, so you never need the laptop.
At the bottom of every tab in VR is a large **ZOOM** bar: **− / + / ×10 / Fit / 1:1** (the left stick and a two-hand pull also zoom). Zoom only changes the view: measurements stay in true mm. The same bar works in AR: zooming lifts the model off the real part for a close look (tip probing and marks pause), and **1:1** puts it back exactly where it was placed or aligned. On the flat page, the **+ / − / Fit** buttons sit top right of the 3D view.


| Tab | What it does |
|---|---|
| **Models** | every model you opened once stays on the headset (offline), plus 2 samples. "Open new file from headset" opens the Quest file picker. Quality, units and Z-up settings |
| **Points** | pick the 6 3-2-1 datum points on the model with the ray, undo, clear |
| **Move** | rotate / move locks, quick turns |
| **View** | display mode, overlays, section cut, measure tool |
| **Inspect** | step through features, OK / Missing / Shifted / Wrong size, marks, notes, hole probing (AR), "All rest OK" |
| **Report** | Accept / Reject / Hold, part no., job no., inspector, remarks (typed on a VR keyboard), the full table, a live picture of the report. **Save all (ZIP)** puts PDF, IGES, GLB, STL, OBJ, PLY, CSV and JSON in one ZIP in the headset's Downloads folder |

### Email the report from the headset

Report tab → **To:** (type on the VR keyboard, or pick a recent address) → **Send email**. The person gets
the PDF and the ZIP (PDF, IGES, GLB, STL, OBJ, PLY, CSV, JSON) with a short summary in the email text.

A browser cannot send email by itself, so this uses a small **Google Apps Script running under your own
Google account** (free; nothing else to host). One-time setup, about 3 minutes, all in the headset browser:

1. Open https://script.google.com → **New project**, paste [`email/Code.gs`](email/Code.gs), change `SECRET`
   to your own words, save.
2. **Deploy → New deployment → Web app**, Execute as **Me**, access **Anyone** → Deploy → allow.
3. Copy the Web app URL. In Part Inspector, section 5 → **Email setup**: paste the URL and the same secret.

Gmail allows about 25 MB of attachments per email and ~100 emails a day on a free account.

If a model does not appear: check the status line at the top of the page (it shows the version and any error), try **Built-in models → Load**, or start VR and pick it in the **Models** tab. Big IGES files take up to a minute on the headset.

Opening a *new* file from the headset's own storage uses the Quest file picker, which the browser shows
only outside VR: Models → "Exit and open a file". After that the file is listed inside VR.

## 4. Inspect and decide (VR or AR)

Open the **Inspect** tab of the menu. The current feature blinks on the model.

- **◀ Prev / Next ▶ / Next unchecked**, or **Pick on model** and point at a hole.
- Press **OK / Missing / Shifted / Wrong size**: the colour changes and it moves to the next one
  (A / X = OK quickly in AR).
- **Mark a spot**: *Missing on job*, *Extra on job* (machining on the part that is not in the model) or
  *Damage*. Point the ray at the model, or in AR touch the real part with the controller tip.
- **Probe hole** (AR): touch 3 points on the real hole wall. The app shows the measured diameter and shift
  and suggests a status; you confirm it.
- **Finish** tab: **ACCEPT / REJECT / HOLD**. Then exit.

Back on the flat page, section **5 · Inspection report** shows everything. Enter the part no., job no.,
inspector and remarks, edit any status or note, and download:

| Button | File |
|---|---|
| PDF report | 2 pages: decision, summary, 3 pictures (iso / top / front) with feature labels, feature and marks tables, signatures ([sample](docs/sample-inspection-report.pdf)) |
| IGES marks | nominal circles and axes of every feature, measured circles, mark crosses, coloured and on levels by status. Open it in your CAD on top of the original model |
| GLB / STL / OBJ / PLY | the model coloured by status (GLB, PLY, OBJ keep colours; STL is geometry only) with mark spheres |
| CSV / JSON | the data for Excel or other systems |

**Save all to PC** writes all 8 files to `reports/<part>_<job>_<date>/` on the PC running `serve.py`.
Progress is saved on the headset, so you can exit and come back to the same model.

> The browser cannot rebuild the full IGES/STEP solid with your changes. The IGES export holds the
> inspection marks (circles, axes, points) to overlay on the original CAD; the full part is exported as mesh.

---

## Desktop demo, no headset

Open `https://<mac-ip>:8443/?emulate` (or `http://localhost:8080/?emulate`) in Chrome on the Mac. Meta's
Immersive Web Emulator (bundled in `vendor/iwer`) emulates a Quest 3 with controllers and hands. Add
`&model=sample-plate-120x80.stl` to load a sample automatically.

## Files

| File | What it is |
|---|---|
| `index.html` | page, flat UI |
| `app.js` | the app: loading, VR/AR, hands, grab and locks, menu, measure, section, AR placement and alignment, inspection, report UI |
| `features.js` | finds holes, bosses and slot ends in the CAD (cylinder fitting), 3-point circle for hole probing |
| `report.js` | PDF report, IGES marks writer, CSV / JSON, 3D export |
| `align.js` | 3-2-1 solve and controller pivot calibration (pure maths, tested) |
| `serve.py` | local server: HTTPS for the Quest, `--usb` HTTP for adb, `--both` for both; model list, report saving |
| `Dockerfile`, `compose.yaml`, `.env.example` | container: tests, then a small runtime image (see DEVELOPING.md) |
| `.github/workflows/docker.yml` | on every push: tests, then stores the image at ghcr.io/atharv96kog1/part-inspector |
| `scripts/bump-version.sh` | sets the app version and offline cache name before publishing a change |
| `sw.js`, `manifest.webmanifest` | offline cache and installable app |
| `vendor/` | three.js and its loaders/exporters, three-mesh-bvh, occt-import-js (IGES/STEP reader, WebAssembly), jsPDF, hand models, IWER emulator |
| `reports/` | created by "Save all to PC" |
| `models/` | put your CAD files here; two samples are included |
| `tests/` | `sh tests/run.sh` runs all checks (syntax, 3-2-1 maths, IGES import, version) |

## Known limits

- IGES files that contain only wireframe (lines and curves, no surfaces) cannot be shown as a part.
  Export surfaces or a solid.
- Very large assemblies (millions of triangles) may be slow on the Quest. Use "Draft" surface accuracy.
- Hands are fine for VR and for placing the model, but use a **controller** to capture AR points and probe
  holes (a fingertip is not precise enough).
- Quest web apps cannot read the camera image, so the app cannot detect a missing hole by itself. The
  inspector decides by looking (that is the human-in-the-loop step); the app records and reports it.
- Automatic feature finding covers round features (holes, bosses, slot ends, arcs of 150° or more).
  Pockets, chamfers and flat faces are checked with marks.
