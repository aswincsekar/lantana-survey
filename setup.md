# Development Setup & Usage Guide

This guide covers setting up your local environment, running the monitoring dashboard, building and testing the native Android app (on an emulator or physical phone), syncing visits locally, and reproducing model training.

---

## Quick Start (Daily Development)

Once you have completed the one-time toolchain setup in [Section 2](#2-prerequisites--toolchain-setup-macos) and created the `Vanarekha_API_35` virtual device in [Section 5](#5-installing--testing-on-emulator-or-device), open two terminal tabs in the repository root:

### Terminal 1 — Start the Web Dashboard & API

```sh
PORT=8081 .venv/bin/python backend/server.py
```

Open `http://localhost:8081` in your browser and click **Sign in with Google** (using your configured Firebase project).

### Terminal 2 — Start the Android Emulator & Open the App

```sh
export JAVA_HOME="/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home"
export ANDROID_HOME="$HOME/Library/Android/sdk"
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/emulator:$ANDROID_HOME/platform-tools:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"

# 1. Boot the Pixel 7 emulator in the background
emulator -avd Vanarekha_API_35 &

# 2. Wait for Android to finish booting, forward localhost:8081, build/install APK, and open AranyaScan
adb wait-for-device shell 'until getprop sys.boot_completed | grep -q 1; do sleep 1; done'
adb reverse tcp:8081 tcp:8081
python3 scripts/build_apk.py
adb install -r build/aranyascan-debug.apk
adb shell am start -n org.atree.survey/.FieldActivity
```

_(If those three `export` lines are already saved in `~/.zshrc`, you can omit them.)_

---

## 1. Project Overview

| Path                          | Purpose                                                                                                                   |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `mobile/`                     | Native Android app (Java, Camera2/ARCore sweep capture, offline ONNX Runtime inference, SQLite storage)                   |
| `mobile/app/src/main/assets/` | Bundled ONNX models (`lantana.onnx`, `photo-depth.onnx`) **and** shared web UI (`index.html`, `field.js`, `field.css`)    |
| `backend/`                    | WSGI API & monitoring dashboard (`server.py`) backed by Cloud Firestore (`aranyascan-db`) with SQLite fallback            |
| `firestore.rules`             | Cloud Firestore security rules for `/users`, `/patches`, `/visits`, and `/visit_media`                                    |
| `scripts/build_apk.py`        | Standalone CLI builder that compiles, aligns, and signs `build/aranyascan-debug.apk` without Gradle                       |
| `training/`                   | Segmentation model training (`train.py`), SAM 2 video helper (`draft_video.py`), and biomass calibration (`calibrate.py`) |
| `docs/`                       | Static landing/download site (`index.html`, `site.css`)                                                                   |
| `cloud/gcp/`                  | Production Dockerfile and Cloud Build config for Cloud Run                                                                |

> **Shared UI tip:** Both the Android app's `WebView` (`FieldActivity.java`) and the Python backend (`backend/server.py`) serve the same UI files from `mobile/app/src/main/assets/`. Editing `field.js`, `field.css`, or `index.html` immediately updates the local web dashboard on refresh, and updates the Android app once rebuilt.

---

## 2. Prerequisites & Toolchain Setup (macOS)

- **Backend & APK build script:** Python 3.10+ (uses standard library only).
- **Android build & emulator:** JDK 17+, Android SDK Platform 35, and Android SDK Build-Tools `35.0.0`.
- **Model training (optional):** Python 3.12 (for pinned wheels in `training/requirements.txt`).

### Install JDK 17 (Homebrew)

```sh
brew install openjdk@17
mkdir -p ~/Library/Java/JavaVirtualMachines
ln -sfn /opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk ~/Library/Java/JavaVirtualMachines/openjdk-17.jdk
```

### Install Android SDK & Emulator (`~/Library/Android/sdk`)

Download the official macOS command-line tools and install the required SDK packages:

```sh
curl -L --fail https://dl.google.com/android/repository/commandlinetools-mac-11076708_latest.zip -o /tmp/cmdline-tools.zip
unzip -q -o /tmp/cmdline-tools.zip -d /tmp/cmdline-extract
mkdir -p ~/Library/Android/sdk/cmdline-tools
mv /tmp/cmdline-extract/cmdline-tools ~/Library/Android/sdk/cmdline-tools/latest
rm -rf /tmp/cmdline-tools.zip /tmp/cmdline-extract

export JAVA_HOME="/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home"
export ANDROID_HOME="$HOME/Library/Android/sdk"
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/emulator:$ANDROID_HOME/platform-tools:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"

# Install build tools, adb, and (optionally) the Apple Silicon emulator + Android 35 image
sdkmanager --sdk_root="$ANDROID_HOME" \
  "platform-tools" \
  "platforms;android-35" \
  "build-tools;35.0.0" \
  "emulator" \
  "system-images;android-35;google_apis;arm64-v8a"
```

Add the environment variables permanently to `~/.zshrc`:

```sh
export JAVA_HOME="/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home"
export ANDROID_HOME="$HOME/Library/Android/sdk"
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/emulator:$ANDROID_HOME/platform-tools:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"
```

---

## 3. Running the Backend & Cloud Firestore Storage

`backend/server.py` verifies Firebase Authentication ID tokens via the Firebase Admin SDK (`firebase-admin` installed in `.venv`), reading project and database configuration from local `firebase-applet-config.json` and `.firebaserc` (both gitignored — copy `firebase-applet-config.example.json` → `firebase-applet-config.json` and `.firebaserc.example` → `.firebaserc` and fill in your Firebase project values, or supply `FIREBASE_*` environment variables).

### Cloud Firestore Collections (`aranyascan-db`)

- `/users/{userId}` — Private researcher profile (`uid`, `name`, `email`, `phone`, `provider`, `role`, `createdAt`, `lastLoginAt`).
- `/patches/{patchId}` — Monitored Lantana patch summary (`id`, `ownerId`, `latestPhase`, `latestIdentity`, `latestCover`, `latestHeight`, `lat`, `lon`, `visitCount`, `firstObservedAt`, `updatedAt`).
- `/visits/{visitId}` — Immutable scientific survey observation metadata (`id`, `patch`, `ownerId`, `researcherName`, `at`, `phase`, `source`, `frames`, `review`, `model`, `cover`, `height`, `lat`, `lon`, `accuracy`, `heading`).
- `/visit_media/{visitId}` — Immutable base64 overview JPEG, PNG segmentation mask, and optional close-up frame.

To deploy updated security rules from `firestore.rules`:

```sh
gcloud alpha firebase security-rules release "cloud.firestore/aranyascan-db" \
  --source=firestore.rules \
  --project="<YOUR_GCP_PROJECT_ID>" \
  --quiet
```

### One-Time Backend Virtual Environment

```sh
python3 -m venv .venv
.venv/bin/pip install firebase-admin
```

### Start the Server

```sh
PORT=8081 .venv/bin/python backend/server.py
```

Optional environment variables:

- `PORT` — port to bind (default: `8080`).
- `FIELD_DB` — SQLite file path (default: `fieldbook.sqlite`) when `FIELD_STORE=sqlite`.
- `ALLOWED_EMAILS` — comma-separated allowlist of verified Google emails permitted to read/upload visits (when unset, any authenticated user in the Firebase project is permitted).
- `GOOGLE_MAPS_CLIENT_KEY` & `GOOGLE_MAPS_MAP_ID` (in `.env`, see `.env.example`) — browser client key for the Google Maps JavaScript API (`Patch map` & live GPS positioning). Restrict by HTTP referrer (`http://localhost`, `http://127.0.0.1`, and your production HTTPS origin) and limit to **Maps JavaScript API**.
- `GOOGLE_MAPS_API_KEY` (optional, in `.env`, server-side only) — restricted server key for the `/api/geolocate` fallback proxy (**Geolocation API**). Never commit `.env`.

### Use the Dashboard

1. Open `http://localhost:8081` (note: opening `127.0.0.1` automatically redirects to `localhost`, which is pre-authorized in Firebase Auth).
2. Click **Sign in with Google**.
3. Uploaded visits appear in the journal, metric grid map, and patch comparison views.

### Run Backend Unit Tests

Exercises Firebase ID token verification, `ALLOWED_EMAILS` access control, idempotent upload retries, `409 Conflict` detection, payload validation, and visit listing:

```sh
.venv/bin/python -m unittest backend.test_server
```

---

## 4. Building & Running the Android App

Pre-trained ONNX models (`lantana.onnx` and `photo-depth.onnx`) are already committed in `mobile/app/src/main/assets/`, so you can build the APK immediately without running training first.

### Option A: Standalone CLI Build (Fastest, no Gradle required)

```sh
python3 scripts/build_apk.py
```

- Downloads and caches ONNX Runtime Android `1.20.0` and ARCore `1.48.0` AARs in `build/tools/`.
- Generates and reuses a local signing key at `build/tools/debug.keystore` (keep this file so `adb install -r` updates in place without uninstalling).
- Outputs a zipaligned, `apksigner`-verified APK at `build/aranyascan-debug.apk`.

### Option B: Android Studio

1. Open the `mobile/` directory in Android Studio (configured with JDK 17+ and Android SDK 35).
2. Let Gradle sync `com.android.application` `8.13.0` dependencies.
3. Run the `app` configuration or execute the instrumented tests under `mobile/app/src/androidTest/` (`SweepFusionTest`, `DepthOutlineTest`).

---

## 5. Installing & Testing on Emulator or Device

### Run on an Apple Silicon Android Emulator

Create a Pixel 7 virtual device (once):

```sh
avdmanager create avd \
  --force \
  --name Vanarekha_API_35 \
  --package "system-images;android-35;google_apis;arm64-v8a" \
  --device pixel_7

# Enable MacBook physical keyboard input in the emulator
sed -i '' 's/^hw.keyboard = no/hw.keyboard = yes/' ~/.android/avd/Vanarekha_API_35.avd/config.ini
```

Start the emulator, wait for boot, install the APK, and launch the app:

```sh
# Terminal 1: boot the emulator
emulator -avd Vanarekha_API_35

# Terminal 2: wait for boot, install, and launch AranyaScan
adb wait-for-device shell 'until getprop sys.boot_completed | grep -q 1; do sleep 1; done'
adb install -r build/aranyascan-debug.apk
adb shell am start -n org.atree.survey/.FieldActivity
```

### Run on a Physical Android Phone (Android 9 / API 28+)

1. On the phone, open **Settings → About phone** and tap **Build number** 7 times.
2. Open **Settings → System → Developer options** and enable **USB debugging** (connect via USB and tap **Allow**) — _or_ enable **Wireless debugging → Pair device with pairing code** and run:
   ```sh
   adb pair <ip>:<pairing-port>
   adb connect <ip>:<connect-port>
   ```
3. Verify the device appears in `adb devices`, then install and launch:
   ```sh
   adb install -r build/aranyascan-debug.apk
   adb shell am start -n org.atree.survey/.FieldActivity
   ```

### Features to Test in the App

- **Connection → Test model on sample photo:** Runs offline ONNX segmentation on the bundled sample photograph without saving a visit (fastest smoke test on an emulator).
- **Import photo:** Runs segmentation on a local gallery image and records a visit in the offline journal.
- **Scan a patch:** Performs a 10-second camera sweep, aligns adjacent frames for mask agreement, records GPS/compass metadata (and ARCore canopy height when supported), and saves the sharpest overview + mask.
- **Rescan this patch:** Opens an existing visit with a translucent framing overlay to record **After clearance** or **Regrowth** visits under the same patch UUID.

### Useful Debugging Commands

```sh
# Rebuild and reinstall in one step after Java or UI asset edits
python3 scripts/build_apk.py && adb install -r build/aranyascan-debug.apk

# Stream logs only for the AranyaScan process
adb logcat --pid=$(adb shell pidof -s org.atree.survey)
```

---

## 6. Authentication & Device-to-Dashboard Sync (Mobile OTP + Google)

Both the **Web Dashboard** and **Android App** require signing in via the full-screen **Sign in / Create account** gate before accessing field visits. Supported Firebase Authentication methods:

- **Mobile Number OTP (SMS):** Uses Firebase Phone Auth (`RecaptchaVerifier` + `signInWithPhoneNumber`). For local development without SMS charges, test phone **`+91 99999 99999`** with OTP **`123456`** is pre-configured.
- **Google Sign-In:** Uses Firebase Google OAuth (`signInWithPopup`).

### Option A: Emulator or USB Phone via `adb reverse` (No tunnel needed)

`mobile/app/src/main/res/xml/network_security_config.xml` enforces HTTPS for all external domains while permitting `http://localhost` for local development:

1. Start the local backend:
   ```sh
   PORT=8081 .venv/bin/python backend/server.py
   ```
2. Forward the device's `localhost:8081` to your Mac's `127.0.0.1:8081`:
   ```sh
   adb reverse tcp:8081 tcp:8081
   ```
3. Open **AranyaScan** on the emulator/phone — you'll see the **Log In / Sign Up** screen:
   - Enter your mobile number (e.g. `99999 99999` with `+91`) and tap **Send Login OTP**, **or** tap **Continue with Google**.
   - Complete verification in Chrome (`123456` for the test number) and tap **Open AranyaScan App**. The app stores your session, unlocks the Field Journal, and automatically refreshes expired ID tokens in the background via `securetoken.googleapis.com`.

### Option B: Over Wi-Fi / Remote HTTPS Tunnel

If testing over Wi-Fi without USB/`adb reverse`, expose your local port over HTTPS (for example `ngrok http 8081`), authorize that domain in Firebase Auth (`gcloud alpha firebase auth providers enable`), and expand **Server endpoint** on the Login screen to enter that `https://...` URL.

---

## 7. Model Training, Calibration & Static Site (Optional)

### Reproduce Segmentation Model Training

Requires **Python 3.12** from the repository root:

```sh
python3.12 -m venv .venv
.venv/bin/pip install -r training/requirements.txt
mkdir -p build/tools
curl -L --fail https://media.githubusercontent.com/media/onnx/models/main/validated/vision/classification/squeezenet/model/squeezenet1.1-7.onnx -o build/tools/squeezenet.onnx
.venv/bin/python training/train.py
```

This fits the 1×1 convolutional head on top of SqueezeNet 1.1 using `data/photos/`, `data/regions.json` (and optional `data/masks/*.png`), exports the combined ONNX graph, verifies numerical agreement, and updates `training/evaluation.json`.

### Calibrate Dry Biomass Estimates

Once paired field harvest data (`patch,model,split,cover,height_m,area_m2,dry_kg`) is collected:

```sh
.venv/bin/python training/calibrate.py \
  path/to/harvest.csv \
  mobile/app/src/main/assets/biomass.json \
  --max-mae <acceptable_mae> \
  --max-width <max_interval_width>
```

Rebuild the APK afterward so the device bundles `biomass.json`.

### Preview the Static Download Page

```sh
python3 -m http.server 8000 -d docs
```

Then open `http://127.0.0.1:8000`.
