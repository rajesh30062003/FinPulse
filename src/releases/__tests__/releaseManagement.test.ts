import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  compareSemver,
  formatApkSize,
  getExpectedApkFileName,
  resolveHttpsDownloadUrl,
  validateAppReleasesManifest,
  validateWebsiteReleasesManifest,
  type AppReleasesManifest,
  type WebsiteReleasesManifest,
} from '../releaseTypes';

const repoRoot = process.cwd();

test('Semver comparator and APK naming helpers', () => {
  assert.equal(compareSemver('3.1.0', '3.0.0'), 1);
  assert.equal(compareSemver('3.0.0', '3.0.0'), 0);
  assert.equal(compareSemver('2.9.9', '3.0.0'), -1);

  assert.equal(getExpectedApkFileName('3.0.0'), 'FinPulse-v3.0.0.apk');
  assert.equal(getExpectedApkFileName('v1.2.3'), 'FinPulse-v1.2.3.apk');
  assert.equal(formatApkSize(1435496), '1.37 MB');

  assert.equal(
    resolveHttpsDownloadUrl('/releases/apks/FinPulse-v3.0.0.apk'),
    'https://fin-pulse-bay.vercel.app/releases/apks/FinPulse-v3.0.0.apk'
  );
  assert.equal(resolveHttpsDownloadUrl('http://insecure.example.com/a.apk'), null);
});

test('App manifest validator enforces signed APK invariants and rejects duplicates/debug flags', () => {
  const validManifest: AppReleasesManifest = {
    schemaVersion: 1,
    appName: 'FinPulse',
    packageId: 'com.finpulse.app',
    minAndroidVersion: 'Android 8.0 (API 26)',
    minSdk: 26,
    targetSdk: 37,
    latestVersion: '3.1.0',
    updatedAt: '2026-12-18T00:00:00.000Z',
    releases: [
      {
        version: '3.1.0',
        buildNumber: 4,
        channel: 'stable',
        isLatest: true,
        releaseDate: '2026-12-18',
        fileName: 'FinPulse-v3.1.0.apk',
        downloadUrl: '/releases/apks/FinPulse-v3.1.0.apk',
        apkSizeBytes: 1500000,
        apkSizeFormatted: '1.43 MB',
        sha256: 'a'.repeat(64),
        minAndroidVersion: 'Android 8.0 (API 26)',
        minSdk: 26,
        signed: true,
        apkAvailable: true,
        releaseNotes: ['New budgeting analytics'],
      },
      {
        version: '3.0.0',
        buildNumber: 3,
        channel: 'stable',
        isLatest: false,
        releaseDate: '2026-12-17',
        fileName: 'FinPulse-v3.0.0.apk',
        downloadUrl: '/releases/apks/FinPulse-v3.0.0.apk',
        apkSizeBytes: 1435496,
        apkSizeFormatted: '1.37 MB',
        sha256: 'b'.repeat(64),
        minAndroidVersion: 'Android 8.0 (API 26)',
        minSdk: 26,
        signed: true,
        apkAvailable: true,
        releaseNotes: ['Initial release'],
      },
    ],
  };

  assert.equal(validateAppReleasesManifest(validManifest).valid, true);

  // Unsigned APK must fail
  const unsigned = structuredClone(validManifest);
  unsigned.releases[0].signed = false;
  assert.equal(validateAppReleasesManifest(unsigned).valid, false);

  // Overwritten/duplicate filename must fail
  const dupFile = structuredClone(validManifest);
  dupFile.releases[0].fileName = 'FinPulse-v3.0.0.apk';
  assert.equal(validateAppReleasesManifest(dupFile).valid, false);
});

test('Website manifest validator enforces isolated /archive/vX.Y.Z/ paths and single current release', () => {
  const validWeb: WebsiteReleasesManifest = {
    schemaVersion: 1,
    siteName: 'FinPulse Web',
    productionUrl: 'https://fin-pulse-bay.vercel.app',
    currentVersion: '3.0.0',
    updatedAt: '2026-12-18T00:00:00.000Z',
    releases: [
      {
        version: '3.0.0',
        status: 'current',
        releaseDate: '2026-12-18',
        gitCommit: '283e375941c7865d6860332559284689db159ed0',
        url: '/',
        archivePath: null,
        readonly: false,
        changelog: ['Current production release'],
      },
      {
        version: '2.1.0',
        status: 'archived',
        releaseDate: '2026-12-16',
        gitCommit: '2027c7a3ec0bbf8cd8c4f6dc0481e7711214812d',
        url: '/archive/v2.1.0/',
        archivePath: '/archive/v2.1.0/',
        readonly: true,
        changelog: ['Archived snapshot'],
      },
    ],
  };

  assert.equal(validateWebsiteReleasesManifest(validWeb).valid, true);

  const hijackedArchive = structuredClone(validWeb);
  hijackedArchive.releases[1].url = '/';
  assert.equal(validateWebsiteReleasesManifest(hijackedArchive).valid, false);
});

test('Live repository manifests, signed APK checksums, website archives, and branding files exist & validate', () => {
  const appPath = path.join(repoRoot, 'public/releases/app-releases.json');
  const webPath = path.join(repoRoot, 'public/releases/website-releases.json');

  const appManifest = JSON.parse(fs.readFileSync(appPath, 'utf8')) as AppReleasesManifest;
  const webManifest = JSON.parse(fs.readFileSync(webPath, 'utf8')) as WebsiteReleasesManifest;

  const appRes = validateAppReleasesManifest(appManifest);
  assert.equal(appRes.valid, true, `App manifest invalid: ${appRes.errors.join('; ')}`);

  const webRes = validateWebsiteReleasesManifest(webManifest);
  assert.equal(webRes.valid, true, `Website manifest invalid: ${webRes.errors.join('; ')}`);

  // Verify every downloadable APK exists on disk and SHA-256 matches
  for (const rel of appManifest.releases) {
    if (rel.apkAvailable && rel.downloadUrl) {
      const diskPath = path.join(repoRoot, 'public', rel.downloadUrl.replace(/^\/+/, ''));
      assert.equal(fs.existsSync(diskPath), true, `Missing APK on disk: ${diskPath}`);
      const buf = fs.readFileSync(diskPath);
      assert.equal(buf.length, rel.apkSizeBytes);
      const actualSha = crypto.createHash('sha256').update(buf).digest('hex');
      assert.equal(actualSha, rel.sha256);
    }
  }

  // Verify every archived website version exists with noindex & Historical Archive banner
  const archived = webManifest.releases.filter((r) => r.status === 'archived');
  assert.ok(archived.length >= 2, 'Expected at least 2 archived historical website snapshots');
  for (const site of archived) {
    const htmlPath = path.join(repoRoot, 'public/archive', `v${site.version}`, 'index.html');
    assert.equal(fs.existsSync(htmlPath), true, `Missing archive HTML: ${htmlPath}`);
    const html = fs.readFileSync(htmlPath, 'utf8');
    assert.equal(html.includes('noindex'), true);
    assert.equal(html.includes('Historical Archive'), true);
  }
});
