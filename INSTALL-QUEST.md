# Install Part Inspector on Meta Quest 3 / 3S

The APK puts **Part Inspector** in the headset's app library like any other app. It opens
`https://atharv96kog1.github.io/part-inspector/` in the Quest browser engine (the only engine on Quest
that runs WebXR: VR, passthrough AR and hand tracking). After the first launch the app works **offline**.

## Download

APK: https://github.com/Atharv96KOG1/part-inspector/releases/latest/download/PartInspector-1.0.0.apk
(all versions: https://github.com/Atharv96KOG1/part-inspector/releases)

The Quest cannot install an APK from its own browser or Files app: download it on a computer and install
it over USB as below. Without a computer, open https://atharv96kog1.github.io/part-inspector/ in the Quest
browser and use **Install app** from the browser menu (same app, installed as a web app).

## One-time: turn on developer mode

1. Phone: install the **Meta Horizon** app, sign in with the account the headset uses.
2. Create a free developer organization at https://developers.meta.com/horizon/manage/ (any name).
3. Meta Horizon app → **Devices** → your headset → **Headset settings** → **Developer mode** → On.
4. Restart the headset.

## Install the APK (USB cable, from this Mac)

1. Connect the headset to the Mac with a USB-C cable that carries data.
2. Put the headset on: accept **Allow USB debugging** (tick *Always allow from this computer*).
3. On the Mac, run:

   ```bash
   ~/Library/Android/sdk/platform-tools/adb devices
   ```

   The headset should be listed as `device` (not `unauthorized`).
4. Install:

   ```bash
   ~/Library/Android/sdk/platform-tools/adb install -r ~/Downloads/PartInspector-1.0.0.apk
   ```

   It prints `Success`.
5. Headset: **App library** → filter **Unknown sources** (top right drop-down) → **Part Inspector**.
   Pin it to the dock if you like.

Alternative without the terminal: install **Meta Quest Developer Hub** on the Mac, connect the headset,
and drag `PartInspector-1.0.0.apk` onto the device panel.

## First launch

- Launch it once **with Wi-Fi on**, so it downloads and stores the app (about 20 MB). After that it opens
  offline.
- Open your IGES/STEP/STL from the headset storage (copy files to the headset's `Download` folder over USB,
  or download them in the Quest browser). Every file you open once is kept and listed inside VR
  (Models tab).
- Reports: **Save all (ZIP)** goes to the headset's `Download` folder. **Send email** sends the PDF and ZIP
  (needs Wi-Fi and the one-time email setup in the README).

## Updating

Changes pushed to the `part-inspector` GitHub repo reach the headset automatically on the next launch
with Wi-Fi. A new APK is needed only to change the app's name, icon or package settings.

## Keep safe

The signing key is at `~/.local/part-inspector-signing/` (`android.keystore` + `password.txt`). Back it up:
every future APK update must be signed with the same key, and the key's fingerprint is published in
`https://atharv96kog1.github.io/.well-known/assetlinks.json` so the app opens full-screen without an
address bar.
