import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const root = process.cwd();
const SEMVER_REGEX = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const SHA256_REGEX = /^[a-f0-9]{64}$/i;

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function validate() {
  const errors = [];

  const appManifestPath = path.join(root, 'public/releases/app-releases.json');
  const webManifestPath = path.join(root, 'public/releases/website-releases.json');

  if (!fs.existsSync(appManifestPath)) {
    errors.push('Missing public/releases/app-releases.json');
  } else {
    const appManifest = JSON.parse(fs.readFileSync(appManifestPath, 'utf8'));
    if (appManifest.schemaVersion !== 1) errors.push('app-releases.json schemaVersion must be 1');
    if (!SEMVER_REGEX.test(appManifest.latestVersion || '')) {
      errors.push('app-releases.json latestVersion invalid');
    }
    if (!Array.isArray(appManifest.releases) || appManifest.releases.length === 0) {
      errors.push('app-releases.json releases empty');
    } else {
      let latestCount = 0;
      const seenVersions = new Set();
      const seenFiles = new Set();

      for (const rel of appManifest.releases) {
        if (!SEMVER_REGEX.test(rel.version || '')) errors.push(`Invalid app version: ${rel.version}`);
        if (seenVersions.has(rel.version)) errors.push(`Duplicate app version: ${rel.version}`);
        seenVersions.add(rel.version);

        if (!ISO_DATE_REGEX.test(rel.releaseDate || '')) {
          errors.push(`Invalid releaseDate for ${rel.version}`);
        }
        if (rel.isLatest) latestCount += 1;

        if (rel.apkAvailable) {
          const expectedName = `FinPulse-v${rel.version}.apk`;
          if (rel.fileName !== expectedName) {
            errors.push(`Expected APK filename ${expectedName}, got ${rel.fileName}`);
          }
          if (seenFiles.has(rel.fileName)) errors.push(`Duplicate APK filename ${rel.fileName}`);
          seenFiles.add(rel.fileName);

          if (!rel.signed) errors.push(`APK ${rel.fileName} must be marked signed`);
          if (!SHA256_REGEX.test(rel.sha256 || '')) errors.push(`Invalid SHA-256 for ${rel.fileName}`);

          const expectedSize = rel.fileSizeBytes ?? rel.apkSizeBytes;
          if (!Number.isFinite(expectedSize) || expectedSize <= 0) {
            errors.push(`Missing fileSizeBytes / apkSizeBytes for ${rel.fileName}`);
          }
          if (!rel.downloadUrl || (!rel.downloadUrl.startsWith('/releases/apks/') && !rel.downloadUrl.startsWith('https://'))) {
            errors.push(`Untrusted downloadUrl for ${rel.fileName}: ${rel.downloadUrl}`);
          }
          const apkDiskPath = path.join(root, 'public', rel.downloadUrl.replace(/^\/+/, ''));
          if (!fs.existsSync(apkDiskPath)) {
            errors.push(`Referenced APK does not exist on disk: ${apkDiskPath}`);
          } else {
            const actualSize = fs.statSync(apkDiskPath).size;
            const actualSha = sha256File(apkDiskPath);
            if (actualSize !== expectedSize) {
              errors.push(`APK size mismatch for ${rel.fileName}: manifest=${expectedSize}, disk=${actualSize}`);
            }
            if (actualSha !== rel.sha256) {
              errors.push(`APK SHA-256 mismatch for ${rel.fileName}`);
            }
          }
        }
      }

      if (latestCount !== 1) errors.push(`Expected exactly 1 latest app release, found ${latestCount}`);
    }
  }

  if (!fs.existsSync(webManifestPath)) {
    errors.push('Missing public/releases/website-releases.json');
  } else {
    const webManifest = JSON.parse(fs.readFileSync(webManifestPath, 'utf8'));
    if (webManifest.schemaVersion !== 1) errors.push('website-releases.json schemaVersion must be 1');
    if (!SEMVER_REGEX.test(webManifest.currentVersion || '')) {
      errors.push('website-releases.json currentVersion invalid');
    }
    if (!Array.isArray(webManifest.releases) || webManifest.releases.length === 0) {
      errors.push('website-releases.json releases empty');
    } else {
      let currentCount = 0;
      const seenVersions = new Set();

      for (const rel of webManifest.releases) {
        if (!SEMVER_REGEX.test(rel.version || '')) errors.push(`Invalid web version: ${rel.version}`);
        if (seenVersions.has(rel.version)) errors.push(`Duplicate web version: ${rel.version}`);
        seenVersions.add(rel.version);

        if (rel.status === 'current') {
          currentCount += 1;
          if (rel.url !== '/' || rel.archivePath !== null) {
            errors.push(`Current website version ${rel.version} must use url='/' and archivePath=null`);
          }
        } else if (rel.status === 'archived') {
          const expectedPath = `/archive/v${rel.version}/`;
          if (rel.archivePath !== expectedPath || rel.url !== expectedPath || !rel.readonly) {
            errors.push(`Archived website version ${rel.version} metadata invalid`);
          }
          const archiveIndex = path.join(root, 'public/archive', `v${rel.version}`, 'index.html');
          if (!fs.existsSync(archiveIndex)) {
            errors.push(`Missing archived snapshot index.html: ${archiveIndex}`);
          } else {
            const html = fs.readFileSync(archiveIndex, 'utf8');
            if (!html.includes('noindex') || !html.includes('Historical Archive')) {
              errors.push(`Archived snapshot ${archiveIndex} is missing historical/noindex safeguards`);
            }
          }
        }
      }

      if (currentCount !== 1) errors.push(`Expected exactly 1 current website release, found ${currentCount}`);
    }
  }

  // Verify official branding assets exist
  const requiredBranding = [
    'public/pwa-512x512.png',
    'public/pwa-maskable-512x512.png',
    'public/favicon.ico',
    'public/favicon-32x32.png',
    'public/apple-touch-icon.png',
    'public/og-finpulse.png',
    'public/icons/finpulse-logo-128.png',
    'public/icons/finpulse-logo-192.png',
    'src/assets/finpulse-logo.png',
    'android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png',
    'android/app/src/main/res/mipmap-xxxhdpi/ic_launcher_round.png',
    'android/app/src/main/res/drawable-port-xxxhdpi/splash.png',
  ];

  for (const relPath of requiredBranding) {
    if (!fs.existsSync(path.join(root, relPath))) {
      errors.push(`Missing required branding asset: ${relPath}`);
    }
  }

  if (errors.length > 0) {
    console.error('Release validation FAILED:\n' + errors.map((e) => `  - ${e}`).join('\n'));
    process.exit(1);
  }

  console.log('Release validation PASSED: Android APK, Website snapshots, manifests, and branding verified.');
}

validate();
