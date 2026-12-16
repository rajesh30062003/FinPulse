# FinPulse Android APK Packaging Guide (Trusted Web Activity / Bubblewrap on Windows)

This guide explains how to package the deployed FinPulse PWA (`https://fin-pulse-bay.vercel.app`) into a **signed Android APK** (`com.finpulse.app`) using **Bubblewrap CLI** on Windows.

---

## Prerequisites

1. **Deploy this PWA branch to Vercel first** so that these production URLs are live and return HTTP 200:
   - `https://fin-pulse-bay.vercel.app/manifest.webmanifest`
   - `https://fin-pulse-bay.vercel.app/sw.js`
   - `https://fin-pulse-bay.vercel.app/pwa-192x192.png`
   - `https://fin-pulse-bay.vercel.app/pwa-512x512.png`
   - `https://fin-pulse-bay.vercel.app/pwa-maskable-512x512.png`
   - `https://fin-pulse-bay.vercel.app/.well-known/assetlinks.json`
2. **Ensure `VITE_API_URL` is configured in Vercel** to point to `https://finpulse-6xl1.onrender.com`.
3. **Java Development Kit (JDK 17+ or 21)** — already detected at `C:\Program Files\Eclipse Adoptium\jdk-21.0.11.10-hotspot`.
4. **Node.js & npm** — already installed (`v24.x` / `npm 11.x`).
5. **Android SDK / Command-line Tools** — Bubblewrap can install this automatically during `bubblewrap init` / `bubblewrap doctor` if not already installed.

---

## Step 1: Verify the Deployed Production Manifest

Before initializing Bubblewrap, verify the manifest is reachable and valid JSON:

```powershell
Invoke-WebRequest -Uri "https://fin-pulse-bay.vercel.app/manifest.webmanifest" -UseBasicParsing | Select-Object StatusCode, Headers, Content
```

Confirm:
- `StatusCode` is `200`
- `Content-Type` is `application/manifest+json`
- `name` is `"FinPulse"`, `display` is `"standalone"`, `orientation` is `"portrait"`, `start_url` is `"/"`.

---

## Step 2: Install Bubblewrap CLI Globally

```powershell
npm install -g @bubblewrap/cli
bubblewrap --version
```

---

## Step 3: Initialize the Android TWA Project (Outside or Ignored Folder)

Create an `android-twa` directory (already listed in `.gitignore` so signing keys and APKs are never committed to Git):

```powershell
mkdir android-twa
cd android-twa
bubblewrap init --manifest=https://fin-pulse-bay.vercel.app/manifest.webmanifest
```

When prompted by Bubblewrap, enter:
- **Domain**: `fin-pulse-bay.vercel.app`
- **URL path / Start URL**: `/`
- **Application name**: `FinPulse`
- **Short name**: `FinPulse`
- **Application ID (Package ID)**: `com.finpulse.app`
- **Display mode**: `standalone`
- **Orientation**: `portrait`
- **Status bar / Theme color**: `#0f172a`
- **Splash screen color**: `#0f172a`
- **Fallback behavior**: `customtabs`
- **Keystore path**: `.\finpulse-release.keystore` (create a new keystore when prompted and store your keystore password & key alias safely — **NEVER commit `.keystore` or `.jks` files to Git**)
- **Key alias**: `finpulse`

---

## Step 4: Build the Signed Release APK

Inside `android-twa\`:

```powershell
bubblewrap build
```

When prompted, enter the keystore and key passwords you created during `init`.

Expected output artifacts in `android-twa\`:
- Signed APK: `android-twa\app-release-signed.apk`
- Android App Bundle (for Play Store if needed later): `android-twa\app-release-bundle.aab`

---

## Step 5: Extract the Actual Signing Certificate SHA-256 Fingerprint

Never invent or hardcode a fingerprint. Extract the exact SHA-256 fingerprint from your actual keystore (or signed APK):

Option A — From the keystore:
```powershell
keytool -list -v -keystore .\android-twa\finpulse-release.keystore -alias finpulse
```
Copy the **SHA256** line (format: `AA:BB:CC:...`, 32 colon-separated uppercase hex bytes).

Option B — Directly from the signed APK using `apksigner` (from Android Build Tools) or `keytool`:
```powershell
keytool -printcert -jarfile .\android-twa\app-release-signed.apk
```

---

## Step 6: Configure and Deploy Digital Asset Links

1. Open `public/.well-known/assetlinks.json` in the repository.
2. Replace `REPLACE_WITH_ACTUAL_SIGNING_CERT_SHA256_FINGERPRINT` with the exact SHA-256 fingerprint from Step 5 (uppercase hex with colons).
3. Commit `public/.well-known/assetlinks.json` (NO keystores or passwords) and deploy to Vercel.
4. Verify the live Digital Asset Links endpoint:

```powershell
Invoke-WebRequest -Uri "https://fin-pulse-bay.vercel.app/.well-known/assetlinks.json" -UseBasicParsing | Select-Object StatusCode, @{N='ContentType';E={$_.Headers['Content-Type']}}, Content
```

Confirm:
- `StatusCode` is `200`
- `Content-Type` contains `application/json`
- `package_name` is `"com.finpulse.app"`
- `sha256_cert_fingerprints` matches your signed APK's SHA-256 certificate.

You can also validate with Google's Digital Asset Links API:
```powershell
Invoke-RestMethod "https://digitalassetlinks.googleapis.com/v1/assetlinks:check?source.web.site=https://fin-pulse-bay.vercel.app&relation=delegate_permission/common.handle_all_urls&target.android_app.package_name=com.finpulse.app&target.android_app.certificate.sha256_fingerprint=YOUR_SHA256_FINGERPRINT"
```
Expected response: `"linked": true`.

> **Important:** Without a matching `assetlinks.json` live on `https://fin-pulse-bay.vercel.app/.well-known/assetlinks.json`, Android Chrome TWA will display the browser URL bar at the top of the app. Once `assetlinks.json` matches your signing key, the URL bar disappears and the app launches in full standalone TWA mode.

---

## Step 7: Install the Signed APK on Your Android Phone

### Method A: USB Installation via ADB
1. Enable **Developer Options** and **USB Debugging** on your Android phone.
2. Connect the phone via USB and accept the debugging prompt.
3. Run:
   ```powershell
   adb devices
   adb install -r .\android-twa\app-release-signed.apk
   ```

### Method B: Direct APK Sideload (No USB Debugging Needed)
1. Copy `android-twa\app-release-signed.apk` to your Android phone (USB file transfer, Google Drive, or local transfer).
2. Tap `app-release-signed.apk` on your phone.
3. Allow **Install unknown apps** for your file manager when prompted, then tap **Install**.

---

## Troubleshooting

- **Browser address bar still visible in TWA**:
  1. Confirm `https://fin-pulse-bay.vercel.app/.well-known/assetlinks.json` returns HTTP 200 with `application/json` and exact SHA-256 fingerprint.
  2. Clear Chrome app data/cache or uninstall and reinstall the APK so Chrome re-fetches Digital Asset Links.
- **API calls failing on phone**:
  1. Ensure `VITE_API_URL` is `https://finpulse-6xl1.onrender.com` in Vercel environment variables.
  2. Allow 30–50s on first launch if the Render free-tier backend is waking from sleep.
