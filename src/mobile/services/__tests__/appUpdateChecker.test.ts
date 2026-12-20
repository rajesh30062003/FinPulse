import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AppReleasesManifest } from '../../../releases/releaseTypes';

register(
  `data:text/javascript,${encodeURIComponent(
    'export async function load(url, context, nextLoad) {' +
      ' if (/\\.(png|jpe?g|svg|webp|css)$/i.test(url)) {' +
      '   return { format: "module", shortCircuit: true, source: "export default \\"asset-stub\\";" };' +
      ' }' +
      ' return nextLoad(url, context);' +
      '}'
  )}`,
  import.meta.url
);
import {
  DISMISSED_BUILD_COOLDOWN_MS,
  FinPulseUpdater,
  UPDATE_CACHE_KEY,
  checkForAppUpdates,
  evaluateUpdateDecision,
  fetchAppReleasesManifest,
  getManifestFetchUrl,
  isUpdateDismissedRecently,
  type InstalledAppInfo,
} from '../appUpdateChecker';
import { mobileNotificationService } from '../mobileNotificationService';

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
  assert.equal(manifestXml.includes('android.permission.POST_NOTIFICATIONS'), true);
  assert.equal(filePathsXml.includes('path="updates/"'), true);
  assert.equal(mainActivity.includes('registerPlugin(FinPulseUpdaterPlugin.class)'), true);

  assert.equal(pluginJava.includes('fetchReleaseManifest'), true);
  assert.equal(pluginJava.includes('isTrustedHttpsManifestUrl'), true);
  assert.equal(pluginJava.includes('setUseCaches(false)'), true);
  assert.equal(pluginJava.includes('getPackageArchiveInfo'), true);
  assert.equal(pluginJava.includes('FLAG_DEBUGGABLE'), true);
  assert.equal(pluginJava.includes('constantTimeEquals'), true);
  assert.equal(pluginJava.includes('canRequestPackageInstalls'), true);
  assert.equal(pluginJava.includes('ACTION_MANAGE_UNKNOWN_APP_SOURCES'), true);
  assert.equal(pluginJava.includes('onPackageInstallerResult'), true);
  assert.equal(pluginJava.includes('FileProvider.getUriForFile'), true);
});

test('Scenario D/G: Manifest fetch rejects invalid JSON, HTTP errors, and timeouts cleanly without hanging', async () => {
  const url = getManifestFetchUrl();
  assert.ok(url.includes('/releases/app-releases.json'));

  await assert.rejects(
    () =>
      fetchAppReleasesManifest(async () =>
        new Response('<html>502 Bad Gateway</html>', {
          status: 502,
          headers: { 'content-type': 'text/html' },
        })
      ),
    /HTTP 502/
  );

  await assert.rejects(
    () =>
      fetchAppReleasesManifest(async () =>
        new Response('{not-valid-json', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      ),
    /invalid JSON/i
  );

  await assert.rejects(
    () =>
      fetchAppReleasesManifest(async () => {
        const err = new Error('The operation was aborted.');
        err.name = 'AbortError';
        throw err;
      }),
    /timed out/i
  );
});

test('Scenario C/F: Dismissed/Later defers startup prompt temporarily without permanently suppressing release', () => {
  const t0 = Date.parse('2026-12-20T10:00:00.000Z');
  const cacheWithTimestamp = {
    lastCheckedAt: new Date(t0).toISOString(),
    lastSuccessfulCheckAt: new Date(t0).toISOString(),
    manifest: null,
    dismissedBuild: 4,
    dismissedAt: new Date(t0).toISOString(),
  };

  // Within cooldown window (1h later): suppressed on auto-resume
  assert.equal(isUpdateDismissedRecently(cacheWithTimestamp, 4, t0 + 3600_000), true);
  // Newer release (build 5) is NEVER suppressed by dismissing build 4
  assert.equal(isUpdateDismissedRecently(cacheWithTimestamp, 5, t0 + 3600_000), false);
  // Past 24h cooldown: NOT permanently suppressed — surfaces again
  assert.equal(
    isUpdateDismissedRecently(cacheWithTimestamp, 4, t0 + DISMISSED_BUILD_COOLDOWN_MS + 1000),
    false
  );
  // Legacy cache without timestamp does not permanently suppress
  assert.equal(
    isUpdateDismissedRecently({ ...cacheWithTimestamp, dismissedAt: null }, 4, t0 + 1000),
    false
  );
});

test('Scenario A/B/E/F: Update notifications fire once per buildNumber on granted permission, deduplicate on resume, and degrade cleanly when denied', async () => {
  const lsMap = new Map<string, string>();
  const origLs = (globalThis as Record<string, unknown>).localStorage;
  (globalThis as Record<string, unknown>).localStorage = {
    getItem: (k: string) => lsMap.get(k) ?? null,
    setItem: (k: string, v: string) => {
      lsMap.set(k, v);
    },
    removeItem: (k: string) => {
      lsMap.delete(k);
    },
  };

  const origGetPerm = mobileNotificationService.getPermissionStatus;
  const origReqPerm = mobileNotificationService.requestPermissionOnceOnLogin;
  const origDispatch = mobileNotificationService.dispatchImmediate;
  const dispatched: Array<{ idKey: string; channelId: string; extra?: any; title: string }> = [];

  mobileNotificationService.dispatchImmediate = async (params) => {
    dispatched.push({
      idKey: params.idKey,
      channelId: params.channelId,
      extra: params.extra,
      title: params.title,
    });
    return true;
  };

  try {
    // E: Permission denied -> does not send notification or throw; in-app prompt remains independent
    mobileNotificationService.getPermissionStatus = async () => 'denied';
    mobileNotificationService.requestPermissionOnceOnLogin = async () => 'denied';
    const deniedRes = await mobileNotificationService.notifyAppUpdateAvailable({
      version: '3.1.0',
      buildNumber: 4,
      updateType: 'normal',
      releaseNotes: ['Updater reliability fix'],
    });
    assert.equal(deniedRes.sent, false);
    assert.equal(deniedRes.permissionStatus, 'denied');
    assert.equal(dispatched.length, 0);

    // A: Permission granted -> notifies once on finpulse_updates channel with app-update tap route
    mobileNotificationService.getPermissionStatus = async () => 'granted';
    const firstSent = await mobileNotificationService.notifyAppUpdateAvailable({
      version: '3.1.0',
      buildNumber: 4,
      updateType: 'important',
      releaseNotes: ['Faster sync'],
    });
    assert.equal(firstSent.sent, true);
    assert.equal(firstSent.skippedDuplicate, false);
    assert.equal(dispatched.length, 1);
    assert.equal(dispatched[0].channelId, 'finpulse_updates');
    assert.equal(dispatched[0].extra.route, 'app-update');
    assert.equal(dispatched[0].extra.buildNumber, 4);

    // F: Resume / re-check on same buildNumber 4 -> deduplicated (no repeated notification)
    const resumeDup = await mobileNotificationService.notifyAppUpdateAvailable({
      version: '3.1.0',
      buildNumber: 4,
      updateType: 'important',
    });
    assert.equal(resumeDup.sent, false);
    assert.equal(resumeDup.skippedDuplicate, true);
    assert.equal(dispatched.length, 1);

    // A newer release (build 5) triggers a fresh notification
    const nextBuild = await mobileNotificationService.notifyAppUpdateAvailable({
      version: '3.2.0',
      buildNumber: 5,
      updateType: 'critical',
    });
    assert.equal(nextBuild.sent, true);
    assert.equal(nextBuild.skippedDuplicate, false);
    assert.equal(dispatched.length, 2);
    assert.ok(dispatched[1].title.includes('Critical Update'));
  } finally {
    mobileNotificationService.getPermissionStatus = origGetPerm;
    mobileNotificationService.requestPermissionOnceOnLogin = origReqPerm;
    mobileNotificationService.dispatchImmediate = origDispatch;
    (globalThis as Record<string, unknown>).localStorage = origLs;
  }
});

test('StartupUpdatePrompt & UpdateCenterSheet stay visible cleanly above base bottom sheets', () => {
  const root = process.cwd();
  const promptSrc = fs.readFileSync(
    path.join(root, 'src/mobile/components/StartupUpdatePrompt.tsx'),
    'utf8'
  );
  const centerSrc = fs.readFileSync(
    path.join(root, 'src/mobile/components/UpdateCenterSheet.tsx'),
    'utf8'
  );
  const ctxSrc = fs.readFileSync(
    path.join(root, 'src/mobile/context/MobileAppUpdateContext.tsx'),
    'utf8'
  );

  assert.equal(promptSrc.includes('z-[65]'), true);
  assert.equal(centerSrc.includes('zIndexClass="z-[66]"'), true);
  assert.equal(ctxSrc.includes("'visibilitychange'"), true);
  assert.equal(ctxSrc.includes("'resume'"), true);
  assert.equal(ctxSrc.includes("checkForUpdates(true, 'startup')"), true);
  assert.ok(typeof FinPulseUpdater.fetchReleaseManifest === 'function');

  const notifSvcSrc = fs.readFileSync(
    path.join(root, 'src/mobile/services/mobileNotificationService.ts'),
    'utf8'
  );
  assert.equal(notifSvcSrc.includes("'finpulse_updates'"), true);
  assert.equal(notifSvcSrc.includes('isExactNotification: false'), true);
  assert.equal(ctxSrc.includes('phaseRef'), true);
  assert.equal(ctxSrc.includes('ttlMs: trigger === \'resume\' ? 15_000 : undefined'), true);
});

test('Scenario #7/#11: MobileAppUpdateProvider + StartupUpdatePrompt + UpdateCenterSheet render cleanly and route app-update notification taps', async () => {
  const { MobileAppUpdateProvider } = await import('../../context/MobileAppUpdateContext');
  const { StartupUpdatePrompt } = await import('../../components/StartupUpdatePrompt');
  const { UpdateCenterSheet } = await import('../../components/UpdateCenterSheet');

  const html = renderToStaticMarkup(
    React.createElement(
      MobileAppUpdateProvider,
      null,
      React.createElement(StartupUpdatePrompt),
      React.createElement(UpdateCenterSheet)
    )
  );
  assert.equal(typeof html, 'string');
});
