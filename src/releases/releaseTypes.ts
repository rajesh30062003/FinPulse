export type ReleaseChannel = 'stable' | 'beta' | 'legacy';
export type UpdateUrgency = 'normal' | 'important' | 'critical';

export interface AppReleaseEntry {
  version: string;
  buildNumber: number;
  channel: ReleaseChannel;
  isLatest: boolean;
  releaseDate: string;
  fileName: string | null;
  downloadUrl: string | null;
  githubReleaseUrl?: string | null;
  apkSizeBytes: number;
  fileSizeBytes?: number;
  apkSizeFormatted: string;
  sha256: string | null;
  minAndroidVersion: string;
  minSdk: number;
  targetSdk?: number;
  signed: boolean;
  apkAvailable: boolean;
  mandatory?: boolean;
  importance?: UpdateUrgency;
  minimumSupportedBuild?: number;
  releaseNotes: string[];
  gitCommit?: string;
}

export interface AppReleasesManifest {
  schemaVersion: number;
  appName: string;
  packageId: string;
  minAndroidVersion: string;
  minSdk: number;
  targetSdk: number;
  latestVersion: string;
  updatedAt: string;
  releases: AppReleaseEntry[];
}

export interface WebsiteReleaseEntry {
  version: string;
  status: 'current' | 'archived';
  releaseDate: string;
  gitCommit: string;
  url: string;
  archivePath: string | null;
  readonly: boolean;
  changelog: string[];
}

export interface WebsiteReleasesManifest {
  schemaVersion: number;
  siteName: string;
  productionUrl: string;
  currentVersion: string;
  updatedAt: string;
  releases: WebsiteReleaseEntry[];
}

export const SEMVER_REGEX = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
export const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
export const SHA256_REGEX = /^[a-f0-9]{64}$/i;

export const PRODUCTION_WEB_ORIGIN = 'https://fin-pulse-bay.vercel.app';
export const TRUSTED_DOWNLOAD_PREFIXES = [
  `${PRODUCTION_WEB_ORIGIN}/releases/apks/`,
  'https://github.com/rajesh30062003/FinPulse/releases/download/',
] as const;

export function parseSemver(version: string): [number, number, number] {
  const clean = version.trim().replace(/^v/i, '').split('-')[0];
  const parts = clean.split('.').map((n) => parseInt(n, 10));
  return [parts[0] || 0, parts[1] || 0, parts[2] || 0];
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  }
  return 0;
}

export function formatApkSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return 'N/A';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function getExpectedApkFileName(version: string): string {
  return `FinPulse-v${version.trim().replace(/^v/i, '')}.apk`;
}

export function getReleaseFileSizeBytes(entry: AppReleaseEntry): number {
  if (typeof entry.fileSizeBytes === 'number' && entry.fileSizeBytes > 0) {
    return entry.fileSizeBytes;
  }
  return entry.apkSizeBytes || 0;
}

export function isTrustedApkDownloadUrl(url: string | null | undefined): boolean {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed.startsWith('https://')) return false;
  return TRUSTED_DOWNLOAD_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
}

export function resolveHttpsDownloadUrl(
  downloadUrl: string | null,
  origin: string = PRODUCTION_WEB_ORIGIN
): string | null {
  if (!downloadUrl) return null;
  const trimmed = downloadUrl.trim();
  if (trimmed.startsWith('https://')) {
    return isTrustedApkDownloadUrl(trimmed) ? trimmed : null;
  }
  if (trimmed.startsWith('/releases/apks/')) {
    const cleanOrigin = origin.startsWith('https://')
      ? origin.replace(/\/+$/, '')
      : PRODUCTION_WEB_ORIGIN;
    const resolved = `${cleanOrigin}${trimmed}`;
    return isTrustedApkDownloadUrl(resolved) ? resolved : null;
  }
  return null;
}

export function validateAppReleasesManifest(manifest: unknown): {
  valid: boolean;
  errors: string[];
} {
  const errors: string[] = [];
  if (!manifest || typeof manifest !== 'object') {
    return { valid: false, errors: ['Manifest must be a JSON object'] };
  }
  const m = manifest as Partial<AppReleasesManifest>;
  if (m.schemaVersion !== 1) errors.push('schemaVersion must be 1');
  if (!m.appName || typeof m.appName !== 'string') errors.push('appName is required');
  if (!m.packageId || typeof m.packageId !== 'string') errors.push('packageId is required');
  if (!m.latestVersion || !SEMVER_REGEX.test(m.latestVersion)) {
    errors.push('latestVersion must follow X.Y.Z semver');
  }
  if (!Array.isArray(m.releases) || m.releases.length === 0) {
    errors.push('releases array must contain at least one release');
    return { valid: false, errors };
  }

  const seenVersions = new Set<string>();
  const seenFileNames = new Set<string>();
  let latestCount = 0;

  for (const rel of m.releases) {
    if (!rel.version || !SEMVER_REGEX.test(rel.version)) {
      errors.push(`Invalid release version: ${String(rel.version)}`);
    } else if (seenVersions.has(rel.version)) {
      errors.push(`Duplicate release version detected: ${rel.version}`);
    } else {
      seenVersions.add(rel.version);
    }

    if (!Number.isInteger(rel.buildNumber) || rel.buildNumber < 1) {
      errors.push(`Invalid buildNumber for ${rel.version}`);
    }
    if (!rel.releaseDate || !ISO_DATE_REGEX.test(rel.releaseDate)) {
      errors.push(`releaseDate must be YYYY-MM-DD for ${rel.version}`);
    }
    if (rel.isLatest) latestCount += 1;

    if (rel.mandatory !== undefined && typeof rel.mandatory !== 'boolean') {
      errors.push(`mandatory must be a boolean for ${rel.version}`);
    }
    if (
      rel.minimumSupportedBuild !== undefined &&
      (!Number.isInteger(rel.minimumSupportedBuild) || rel.minimumSupportedBuild < 1)
    ) {
      errors.push(`minimumSupportedBuild must be a positive integer for ${rel.version}`);
    }

    if (rel.apkAvailable) {
      if (!rel.fileName || rel.fileName !== getExpectedApkFileName(rel.version)) {
        errors.push(`APK filename must match FinPulse-v${rel.version}.apk for ${rel.version}`);
      } else if (/debug/i.test(rel.fileName)) {
        errors.push(`Debug APK filename prohibited: ${rel.fileName}`);
      } else if (seenFileNames.has(rel.fileName)) {
        errors.push(`Duplicate APK filename detected: ${rel.fileName}`);
      } else {
        seenFileNames.add(rel.fileName);
      }

      if (!resolveHttpsDownloadUrl(rel.downloadUrl)) {
        errors.push(`Untrusted or non-HTTPS downloadUrl for ${rel.version}`);
      }
      const bytes = getReleaseFileSizeBytes(rel);
      if (!Number.isFinite(bytes) || bytes <= 0) {
        errors.push(`apkSizeBytes / fileSizeBytes must be > 0 for ${rel.version}`);
      }
      if (!rel.sha256 || !SHA256_REGEX.test(rel.sha256)) {
        errors.push(`sha256 checksum missing/invalid for ${rel.version}`);
      }
      if (!rel.signed) {
        errors.push(`Release APK ${rel.version} must be signed`);
      }
    }

    if (!Array.isArray(rel.releaseNotes) || rel.releaseNotes.length === 0) {
      errors.push(`releaseNotes cannot be empty for ${rel.version}`);
    }
  }

  if (latestCount !== 1) {
    errors.push(`Exactly one release must have isLatest=true (found ${latestCount})`);
  }

  const latestRelease = m.releases.find((r) => r.isLatest);
  if (latestRelease && m.latestVersion && latestRelease.version !== m.latestVersion) {
    errors.push(`latestVersion (${m.latestVersion}) does not match isLatest release (${latestRelease.version})`);
  }

  return { valid: errors.length === 0, errors };
}

export function validateWebsiteReleasesManifest(manifest: unknown): {
  valid: boolean;
  errors: string[];
} {
  const errors: string[] = [];
  if (!manifest || typeof manifest !== 'object') {
    return { valid: false, errors: ['Website manifest must be a JSON object'] };
  }
  const m = manifest as Partial<WebsiteReleasesManifest>;
  if (m.schemaVersion !== 1) errors.push('schemaVersion must be 1');
  if (!m.currentVersion || !SEMVER_REGEX.test(m.currentVersion)) {
    errors.push('currentVersion must follow X.Y.Z semver');
  }
  if (!Array.isArray(m.releases) || m.releases.length === 0) {
    errors.push('Website releases array cannot be empty');
    return { valid: false, errors };
  }

  const seenVersions = new Set<string>();
  const seenArchivePaths = new Set<string>();
  let currentCount = 0;

  for (const rel of m.releases) {
    if (!rel.version || !SEMVER_REGEX.test(rel.version)) {
      errors.push(`Invalid website version: ${String(rel.version)}`);
    } else if (seenVersions.has(rel.version)) {
      errors.push(`Duplicate website version: ${rel.version}`);
    } else {
      seenVersions.add(rel.version);
    }

    if (!rel.releaseDate || !ISO_DATE_REGEX.test(rel.releaseDate)) {
      errors.push(`Invalid website releaseDate for ${rel.version}`);
    }

    if (rel.status === 'current') {
      currentCount += 1;
      if (rel.url !== '/') {
        errors.push(`Current production website release (${rel.version}) must point to '/'`);
      }
      if (rel.archivePath !== null) {
        errors.push(`Current production website release (${rel.version}) must not use an archivePath`);
      }
    } else if (rel.status === 'archived') {
      const expectedPrefix = `/archive/v${rel.version}/`;
      if (!rel.archivePath || rel.archivePath !== expectedPrefix) {
        errors.push(`Archived release ${rel.version} archivePath must be '${expectedPrefix}'`);
      } else if (seenArchivePaths.has(rel.archivePath)) {
        errors.push(`Duplicate archivePath detected: ${rel.archivePath}`);
      } else {
        seenArchivePaths.add(rel.archivePath);
      }
      if (rel.url === '/' || !rel.readonly) {
        errors.push(`Archived release ${rel.version} must be readonly and cannot point to '/'`);
      }
    } else {
      errors.push(`Unknown website release status for ${rel.version}: ${String(rel.status)}`);
    }

    if (!Array.isArray(rel.changelog) || rel.changelog.length === 0) {
      errors.push(`changelog cannot be empty for website release ${rel.version}`);
    }
  }

  if (currentCount !== 1) {
    errors.push(`Exactly one website release must have status='current' (found ${currentCount})`);
  }

  const currentRel = m.releases.find((r) => r.status === 'current');
  if (currentRel && currentRel.version !== m.currentVersion) {
    errors.push(`currentVersion (${m.currentVersion}) mismatch with current release (${currentRel.version})`);
  }

  return { valid: errors.length === 0, errors };
}
