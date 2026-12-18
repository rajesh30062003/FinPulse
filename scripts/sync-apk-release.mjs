import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execSync } from 'node:child_process';

const root = process.cwd();
const args = process.argv.slice(2);

function getArg(name) {
  const idx = args.indexOf(name);
  if (idx !== -1 && idx + 1 < args.length) return args[idx + 1];
  const eq = args.find((a) => a.startsWith(`${name}=`));
  return eq ? eq.slice(name.length + 1) : undefined;
}

const hasFlag = (flag) => args.includes(flag);

function readGradleConfig() {
  const buildGradle = fs.readFileSync(path.join(root, 'android/app/build.gradle'), 'utf8');
  const varsGradle = fs.readFileSync(path.join(root, 'android/variables.gradle'), 'utf8');

  const appIdMatch = buildGradle.match(/applicationId\s+["']([^"']+)["']/);
  const verCodeMatch = buildGradle.match(/versionCode\s+(\d+)/);
  const verNameMatch = buildGradle.match(/versionName\s+["']([^"']+)["']/);
  const minSdkMatch = varsGradle.match(/minSdkVersion\s*=\s*(\d+)/);
  const targetSdkMatch = varsGradle.match(/targetSdkVersion\s*=\s*(\d+)/);

  if (!verCodeMatch || !verNameMatch) {
    throw new Error('Could not parse versionCode / versionName from android/app/build.gradle');
  }

  return {
    packageId: appIdMatch?.[1] || 'com.finpulse.app',
    buildNumber: parseInt(verCodeMatch[1], 10),
    versionName: verNameMatch[1],
    minSdk: minSdkMatch ? parseInt(minSdkMatch[1], 10) : 26,
    targetSdk: targetSdkMatch ? parseInt(targetSdkMatch[1], 10) : 37,
  };
}

function minSdkLabel(minSdk) {
  const map = {
    24: 'Android 7.0 (API 24)',
    26: 'Android 8.0 (API 26)',
    28: 'Android 9.0 (API 28)',
    29: 'Android 10 (API 29)',
    30: 'Android 11 (API 30)',
  };
  return map[minSdk] || `Android API ${minSdk}+`;
}

function formatSize(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function getGitShortHead() {
  try {
    return execSync('git rev-parse HEAD', { cwd: root, encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}

function main() {
  const gradle = readGradleConfig();
  const apkSource = path.resolve(
    root,
    getArg('--apk') || 'android/app/build/outputs/apk/release/app-release.apk'
  );

  if (!fs.existsSync(apkSource)) {
    throw new Error(`Release APK not found at: ${apkSource}`);
  }
  if (/debug/i.test(path.basename(apkSource))) {
    throw new Error(`Refusing to publish debug APK (${apkSource}) as production release.`);
  }

  const version = (getArg('--version') || gradle.versionName).replace(/^v/i, '');
  const releaseDate = getArg('--date') || new Date().toISOString().slice(0, 10);
  const channel = getArg('--channel') || 'stable';
  const notesRaw = getArg('--notes');
  const notes = notesRaw
    ? notesRaw.split(';;').map((s) => s.trim()).filter(Boolean)
    : [
        'Official FinPulse logo applied consistently to launcher icons, adaptive foreground, splash screens, and notification silhouette',
        'Verified Brevo OTP email authentication, Android 13+ notification channels, financial analytics, and encrypted session persistence',
        'Signed release APK built with R8/ProGuard optimization (minSdk 26 / targetSdk 37)',
      ];

  const apksDir = path.join(root, 'public/releases/apks');
  fs.mkdirSync(apksDir, { recursive: true });

  const fileName = `FinPulse-v${version}.apk`;
  const destApk = path.join(apksDir, fileName);

  const manifestPath = path.join(root, 'public/releases/app-releases.json');
  let manifest = {
    schemaVersion: 1,
    appName: 'FinPulse',
    packageId: gradle.packageId,
    minAndroidVersion: minSdkLabel(gradle.minSdk),
    minSdk: gradle.minSdk,
    targetSdk: gradle.targetSdk,
    latestVersion: version,
    updatedAt: new Date().toISOString(),
    releases: [],
  };

  if (fs.existsSync(manifestPath)) {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  }

  const existingHistorical = manifest.releases.find(
    (r) => r.version === version && !r.isLatest && r.apkAvailable
  );
  if (existingHistorical && !hasFlag('--force')) {
    throw new Error(
      `Refusing to overwrite immutable previous release APK ${fileName}. Bump version instead.`
    );
  }

  fs.copyFileSync(apkSource, destApk);
  const stat = fs.statSync(destApk);
  const sha256 = sha256File(destApk);

  const newEntry = {
    version,
    buildNumber: gradle.buildNumber,
    channel,
    isLatest: channel === 'stable',
    releaseDate,
    fileName,
    downloadUrl: `/releases/apks/${fileName}`,
    githubReleaseUrl: `https://github.com/rajesh30062003/FinPulse/releases/tag/v${version}`,
    apkSizeBytes: stat.size,
    fileSizeBytes: stat.size,
    apkSizeFormatted: formatSize(stat.size),
    sha256,
    minAndroidVersion: minSdkLabel(gradle.minSdk),
    minSdk: gradle.minSdk,
    targetSdk: gradle.targetSdk,
    signed: true,
    apkAvailable: true,
    mandatory: hasFlag('--mandatory'),
    importance: hasFlag('--mandatory') ? 'critical' : hasFlag('--important') ? 'important' : 'normal',
    minimumSupportedBuild: getArg('--min-supported-build')
      ? parseInt(getArg('--min-supported-build'), 10)
      : 3,
    releaseNotes: notes,
    gitCommit: getGitShortHead(),
  };

  const preservedOthers = (manifest.releases || [])
    .filter((r) => r.version !== version)
    .map((r) => ({ ...r, isLatest: false }));

  const updatedManifest = {
    schemaVersion: 1,
    appName: 'FinPulse',
    packageId: gradle.packageId,
    minAndroidVersion: minSdkLabel(gradle.minSdk),
    minSdk: gradle.minSdk,
    targetSdk: gradle.targetSdk,
    latestVersion: channel === 'stable' ? version : manifest.latestVersion || version,
    updatedAt: new Date().toISOString(),
    releases: [newEntry, ...preservedOthers],
  };

  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  fs.writeFileSync(manifestPath, JSON.stringify(updatedManifest, null, 2) + '\n', 'utf8');

  console.log(`Synced release ${fileName} (${stat.size} bytes, SHA-256 ${sha256})`);
}

main();
