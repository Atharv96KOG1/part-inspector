# Setup, run and change Part Inspector

Everyone using the app on a Quest only needs the website or the APK (see [README](README.md)).
This page is for anyone who wants to **run their own copy** (for example on a factory PC without
internet) or **change the code**.

There are two ways. Docker is the one that works the same on every computer.

| | Needs | Good for |
|---|---|---|
| **A. Docker** (recommended) | Docker Desktop (Windows / Mac) or Docker Engine (Linux) | running it anywhere, no setup |
| **B. Plain Python** | Python 3.8+ (and Node 18+ only to run the tests) | quick edits on a Mac or Linux |

---

## A. Run with Docker

### A1. Just run it (no download of the code)

The image is stored at **`ghcr.io/atharv96kog1/part-inspector`** for Intel/AMD and ARM (Apple Silicon) computers.

```bash
docker run -d --name part-inspector -p 8080:8080 -p 8443:8443 -e PUBLIC_HOST=192.168.1.20 -v pi-reports:/data/reports -v pi-cert:/data/cert --restart unless-stopped ghcr.io/atharv96kog1/part-inspector:latest
```

Replace `192.168.1.20` with **this computer's Wi-Fi IP**:

| System | Command to find it |
|---|---|
| macOS | `ipconfig getifaddr en0` |
| Windows | `ipconfig` (IPv4 Address) |
| Linux | `hostname -I` |

Then open:

- On this computer: **http://localhost:8080**
- On the Quest (same Wi-Fi): **https://192.168.1.20:8443**. The first time, choose **Advanced → Proceed**: the certificate is self-signed. It's kept in the `pi-cert` volume, so you only accept it once.

Reports saved from the headset are kept in the `pi-reports` volume. To copy them out:

```bash
docker cp part-inspector:/data/reports ./reports
```

Update to the newest version:

```bash
docker pull ghcr.io/atharv96kog1/part-inspector:latest
```

```bash
docker rm -f part-inspector
```

Then run the `docker run` command above again. Reports and the certificate stay, because they live in volumes.

### A2. Run from the code (Docker Compose)

```bash
git clone https://github.com/Atharv96KOG1/part-inspector.git
```

```bash
cd part-inspector
```

```bash
cp .env.example .env
```

Edit `.env` and set `PUBLIC_HOST` to this computer's Wi-Fi IP. Then:

```bash
docker compose up -d --build
```

- The same addresses as above apply.
- Put your own IGES / STEP / STL files in the `models/` folder. They show in the app under **From PC "models" folder**; reload the page after adding one.
- Stop it with `docker compose down`. Reports and the certificate are kept.

### A3. Change the code with live reload

```bash
docker compose --profile dev up dev
```

This serves your working copy directly. Edit any file, then reload the page: the change is there,
with no rebuild. Stop it with Ctrl+C. (Stop the `app` service first if it is running: both use ports 8080 and 8443.)

---

## B. Run without Docker

```bash
python3 serve.py --both
```

The addresses are the same: http://localhost:8080 on this computer and https://<Wi-Fi IP>:8443 on the Quest.
`python3 serve.py --usb` serves plain HTTP for a Quest on a USB cable (`adb reverse tcp:8080 tcp:8080`).

---

## Making a change: the checklist

1. **Edit** the code. See the file list in [README](README.md#files).
2. **Test in the browser** at `http://localhost:8080/index.html?emulate`. `?emulate` adds a virtual Quest (headset, controllers, hands), so VR and AR work on a laptop without a headset.
3. **Bump the version.** This is required, or headsets keep the old offline copy:
   ```bash
   sh scripts/bump-version.sh 1.3.1
   ```
   It sets `APP_VERSION` in `app.js` (shown next to the title) and the offline cache name in `sw.js`.
4. **Run all tests:**
   ```bash
   docker build --target test .
   ```
   Or, without Docker (needs Node 18+ and Python 3): `sh tests/run.sh`. Either way it checks the syntax of every file, the 3-2-1 alignment maths, the IGES import (a 10 mm cube must measure 10.000 mm) and the version.
5. **Commit and push to `main`.** Then automatically:
   - **GitHub Pages** serves the new app at https://atharv96kog1.github.io/part-inspector/ within about a minute. Installed apps and the APK pick it up the next time they open with Wi-Fi.
   - **GitHub Actions** ([workflow](.github/workflows/docker.yml)) runs the tests again, smoke-tests the container, and stores the new image as `ghcr.io/atharv96kog1/part-inspector:latest`, `:<version>` and `:sha-<commit>`. A failing test stops it, so a broken image is never stored.
6. **Check:** the title on the Quest shows the new version after closing and reopening the app.

The APK doesn't need rebuilding for code changes: it opens the website. Rebuild it only when the
app's name, icon or web address changes (see [INSTALL-QUEST.md](INSTALL-QUEST.md)). The signing key
is not in this repository and must never be added.

---

## Troubleshooting

| Problem | Fix |
|---|---|
| `port is already allocated` | Something else uses 8080/8443. Stop it, or map other ports: `-p 9080:8080 -p 9443:8443`. |
| Quest says "can't reach" | The Quest and the computer must be on the same Wi-Fi. `PUBLIC_HOST` must be the computer's IP (check `docker logs part-inspector`). Allow ports 8443/8080 in the firewall. |
| "Enter VR" button greyed out on the Quest | The page must be opened over **https** (port 8443), or on `localhost`. WebXR is blocked on plain http over Wi-Fi. |
| Quest shows an old version | Close the app fully and open it again with Wi-Fi on. If it persists, the version wasn't bumped (step 3). |
| Certificate warning again after changing Wi-Fi | Normal: a new IP gets a new certificate. Accept it once. |
| Build stops with `FAILED` | A test failed. The lines above it say which one. Fix it and build again. |
| `docker pull` says denied | The image hasn't been published as public yet (one-time setting on GitHub: package → Package settings → Change visibility → Public). |

## What is in the image

- `python:3.12-slim` plus `openssl`, running as a non-root user (uid 10001).
- About 240 MB.
- Ports **8080** (http) and **8443** (https).
- Volumes `/data/reports` and `/data/cert`.
- A health check on `/index.html`.
- `.git`, local certificates, saved reports, docs, APKs and signing keys are never copied in (`.dockerignore`), and the server refuses to serve its own source and config files.
