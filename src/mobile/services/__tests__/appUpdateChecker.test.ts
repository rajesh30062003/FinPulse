import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AppReleasesManifest } from '../../../releases/releaseTypes';
import {
  UPDATE_CACHE_KEY,
  checkForAppUpdates,
  evaluateUpdateDecision,
  type InstalledAppInfo,
} from '../appUpdateChecker';

function makeInstalled(overrides?: Partial<InstalledAppInfo>): InstalledAppInfo {
  return {
    packageId: 'com.finpulse.app',
    versionName: '3.0.0',
    versionCode: 3,
    sdkInt: 34,
    isNativeAndroid: true,
    ...overrides,
  };
}

function makeManifest(overrides?: Partial<AppReleasesManifest>): AppReleasesManifest {
  return {
    schemaVersion: 1,
    appName: 'FinPulse',
    packageId: 'com.finpulse.app',
    minAndroidVersion: 'Android 8.0 (API 26)',
    minSdk: 26,
    targetSdk: 37,
    latestVersion: '3.1.0',
    updatedAt: '2026-12-18T10:00:00.000Z',
    releases: [
      {
        version: '3.1.0',
        buildNumber: 4,
        channel: 'stable',
        isLatest: true,
        releaseDate: '2026-12-18',
        fileName: 'FinPulse-v3.1.0.apk',
        downloadUrl: '/releases/apks/FinPulse-v3.1.0.apk',
        apkSizeBytes: 2600000,
        fileSizeBytes: 2600000,
        apkSizeFormatted: '2.48 MB',
        sha256: 'a'.repeat(64),
        minAndroidVersion: 'Android 8.0 (API 26)',
        minSdk: 26,
        targetSdk: 37,
        signed: true,
        apkAvailable: true,
        mandatory: false,
        importance: 'normal',
        minimumSupportedBuild: 3,
        releaseNotes: ['Improved offline sync and update reliability'],
      },
    ],
    ...overrides,
  };
}

test('Same build number returns up_to_date with no update prompt', () => {
  const manifest = makeManifest({ latestVersion: '3.0.0' });
  manifest.releases[0] = {
    ...manifest.releases[0],
    version: '3.0.0',
    buildNumber: 3,
    fileName: 'FinPulse-v3.0.0.apk',
    downloadUrl: '/releases/apks/FinPulse-v3.0.0.apk',
  };

  const res = evaluateUpdateDecision(makeInstalled({ versionCode: 3 }), manifest);
  assert.equal(res.decision, 'up_to_date');
  assert.equal(res.updateAvailable, false);
});

test('Higher build number triggers update regardless of lexicographic version string ordering', () => {
  const manifest = makeManifest({ latestVersion: '3.10.0' });
  manifest.releases[0] = {
    ...manifest.releases[0],
    version: '3.10.0',
    buildNumber: 12,
    fileName: 'FinPulse-v3.10.0.apk',
    downloadUrl: '/releases/apks/FinPulse-v3.10.0.apk',
  };

  // String "3.10.0" < "3.2.0" lexicographically, but build 12 > 5 MUST trigger update
  const res = evaluateUpdateDecision(makeInstalled({ versionName: '3.2.0', versionCode: 5 }), manifest);
  assert.equal(res.decision, 'update_available');
  assert.equal(res.updateAvailable, true);
  assert.equal(res.updateType, 'normal');
  assert.equal(
    res.resolvedDownloadUrl,
    'https://fin-pulse-bay.vercel.app/releases/apks/FinPulse-v3.10.0.apk'
  );
});

test('Older server build is rejected cleanly as older_on_server (no downgrade)', () => {
  const manifest = makeManifest();
  const res = evaluateUpdateDecision(makeInstalled({ versionName: '4.0.0', versionCode: 10 }), manifest);
  assert.equal(res.decision, 'older_on_server');
  assert.equal(res.updateAvailable, false);
});

test('Update classification distinguishes normal, important, and critical (mandatory/minSupportedBuild)', () => {
  const importantManifest = makeManifest();
  importantManifest.releases[0].importance = 'important';
  const importantRes = evaluateUpdateDecision(makeInstalled({ versionCode: 3 }), importantManifest);
  assert.equal(importantRes.updateType, 'important');

  const mandatoryManifest = makeManifest();
  mandatoryManifest.releases[0].mandatory = true;
  const mandatoryRes = evaluateUpdateDecision(makeInstalled({ versionCode: 3 }), mandatoryManifest);
  assert.equal(mandatoryRes.updateType, 'critical');

  const minBuildManifest = makeManifest();
  minBuildManifest.releases[0].mandatory = false;
  minBuildManifest.releases[0].minimumSupportedBuild = 4;
  const minBuildRes = evaluateUpdateDecision(makeInstalled({ versionCode: 3 }), minBuildManifest);
  assert.equal(minBuildRes.updateType, 'critical');
});

test('Rejects invalid manifest, unsigned APK, untrusted URL, package mismatch, and low Android SDK', () => {
  const badManifest = evaluateUpdateDecision(makeInstalled(), { invalid: true });
  assert.equal(badManifest.decision, 'invalid_manifest');
  assert.equal(badManifest.updateAvailable, false);

  const wrongPkg = evaluateUpdateDecision(
    makeInstalled(),
    makeManifest({ packageId: 'com.untrusted.clone' })
  );
  assert.equal(wrongPkg.decision, 'untrusted_release');
  assert.equal(wrongPkg.updateAvailable, false);

  const badUrlManifest = makeManifest();
  badUrlManifest.releases[0].downloadUrl = 'https://evil-cdn.example.com/FinPulse-v3.1.0.apk';
  const badUrl = evaluateUpdateDecision(makeInstalled(), badUrlManifest);
  assert.equal(badUrl.updateAvailable, false);

  const badShaManifest = makeManifest();
  badShaManifest.releases[0].sha256 = 'not-a-sha';
  const badSha = evaluateUpdateDecision(makeInstalled(), badShaManifest);
  assert.equal(badSha.updateAvailable, false);

  const oldOsRes = evaluateUpdateDecision(makeInstalled({ sdkInt: 24 }), makeManifest());
  assert.equal(oldOsRes.decision, 'incompatible_os');
  assert.equal(oldOsRes.updateAvailable, false);
});

test('Update check caching prevents excessive calls while force=true bypasses cache and offline handles failures gracefully', async () => {
  const store = new Map<string, string>();
  const origLs = (globalThis as Record<string, unknown>).localStorage;
  (globalThis as Record<string, unknown>).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
  };

  try {
    let fetchCount = 0;
    const manifest = makeManifest();
    const okFetcher: typeof fetch = async () => {
      fetchCount += 1;
      return new Response(JSON.stringify(manifest), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const first = await checkForAppUpdates({
      nowMs: 1_000_000,
      installedOverride: makeInstalled(),
      fetcher: okFetcher,
    });
    assert.equal(first.fromCache, false);
    assert.equal(first.evaluation.updateAvailable, true);
    assert.equal(fetchCount, 1);

    // Second call within TTL uses cache cleanly without hitting network
    const second = await checkForAppUpdates({
      nowMs: 1_060_000,
      installedOverride: makeInstalled(),
      fetcher: okFetcher,
    });
    assert.equal(second.fromCache, true);
    assert.equal(second.evaluation.updateAvailable, true);
    assert.equal(fetchCount, 1);

    // Manual Check Again (force=true) bypasses cache
    const forced = await checkForAppUpdates({
      force: true,
      nowMs: 1_060_000,
      installedOverride: makeInstalled(),
      fetcher: okFetcher,
    });
    assert.equal(forced.fromCache, false);
    assert.equal(fetchCount, 2);

    // Offline error with cached manifest degrades gracefully without crashing
    const offlineFetcher: typeof fetch = async () => {
      throw new Error('Network unreachable');
    };
    const offlineWithCache = await checkForAppUpdates({
      force: true,
      nowMs: 1_120_000,
      installedOverride: makeInstalled(),
      fetcher: offlineFetcher,
    });
    assert.equal(offlineWithCache.fromCache, true);
    assert.equal(offlineWithCache.error, 'Network unreachable');
    assert.equal(offlineWithCache.evaluation.updateAvailable, true);

    // Offline with empty cache returns clean non-crashing outcome
    store.delete(UPDATE_CACHE_KEY);
    const offlineCold = await checkForAppUpdates({
      nowMs: 1_120_000,
      installedOverride: makeInstalled(),
      fetcher: offlineFetcher,
    });
    assert.equal(offlineCold.evaluation.updateAvailable, false);
    assert.equal(offlineCold.error, 'Network unreachable');
  } finally {
    (globalThis as Record<string, unknown>).localStorage = origLs;
  }
});

test('Native Android FinPulseUpdaterPlugin & manifest/FileProvider enforce security and permission invariants', () => {
  const root = process.cwd();
  const pluginJava = fs.readFileSync(
    path.join(root, 'android/app/src/main/java/com/finpulse/app/FinPulseUpdaterPlugin.java'),
    'utf8'
  );
  const manifestXml = fs.readFileSync(
    path.join(root, 'android/app/src/main/AndroidManifest.xml'),
    'utf8'
  );
  const filePathsXml = fs.readFileSync(
    path.join(root, 'android/app/src/main/res/xml/file_paths.xml'),
    'utf8'
  );
  const mainActivity = fs.readFileSync(
    path.join(root, 'android/app/src/main/java/com/finpulse/app/MainActivity.java'),
    'utf8'
  );

  assert.equal(manifestXml.includes('android.permission.REQUEST_INSTALL_PACKAGES'), true);
  assert.equal(filePathsXml.includes('path="updates/"'), true);
  assert.equal(mainActivity.includes('registerPlugin(FinPulseUpdaterPlugin.class)'), true);

  assert.equal(pluginJava.includes('getPackageArchiveInfo'), true);
  assert.equal(pluginJava.includes('FLAG_DEBUGGABLE'), true);
  assert.equal(pluginJava.includes('constantTimeEquals'), true);
  assert.equal(pluginJava.includes('canRequestPackageInstalls'), true);
  assert.equal(pluginJava.includes('ACTION_MANAGE_UNKNOWN_APP_SOURCES'), true);
  assert.equal(pluginJava.includes('onPackageInstallerResult'), true);
  assert.equal(pluginJava.includes('FileProvider.getUriForFile'), true);
});
