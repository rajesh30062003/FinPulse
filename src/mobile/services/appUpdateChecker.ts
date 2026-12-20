import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import {
  type AppReleaseEntry,
  type AppReleasesManifest,
  type UpdateUrgency,
  PRODUCTION_WEB_ORIGIN,
  SHA256_REGEX,
  getReleaseFileSizeBytes,
  resolveHttpsDownloadUrl,
  validateAppReleasesManifest,
} from '../../releases/releaseTypes';

export interface InstalledAppInfo {
  packageId: string;
  versionName: string;
  versionCode: number;
  sdkInt?: number;
  signingCertSha256?: string;
  isNativeAndroid: boolean;
}

export interface DownloadProgressEvent {
  bytesDownloaded: number;
  totalBytes: number;
  percent: number;
}

export interface ApkVerificationOutput {
  verified: boolean;
  fileName: string;
  filePath: string;
  sha256: string;
  bytesDownloaded: number;
  packageId: string;
  versionCode: number;
  versionName: string;
}

export interface InstallResultOutput {
  status: 'installed' | 'cancelled' | 'failed';
  resultCode?: number;
}

export interface FinPulseUpdaterPlugin {
  getInstalledAppInfo(): Promise<Omit<InstalledAppInfo, 'isNativeAndroid'>>;
  canRequestPackageInstalls(): Promise<{ granted: boolean }>;
  openInstallPermissionSettings(): Promise<{ granted: boolean }>;
  downloadAndVerifyApk(options: {
    url: string;
    expectedSha256: string;
    fileName: string;
    expectedPackageId: string;
    expectedBuildNumber: number;
  }): Promise<ApkVerificationOutput>;
  cancelDownload(): Promise<{ cancelled: boolean }>;
  fetchReleaseManifest(options: { url: string }): Promise<{ json: string; httpStatus: number }>;
  installVerifiedApk(options: {
    fileName: string;
    expectedSha256: string;
    expectedBuildNumber: number;
  }): Promise<InstallResultOutput>;
  clearDownloadedUpdates(): Promise<{ removedFiles: number }>;
  addListener(
    eventName: 'updateDownloadProgress',
    listenerFunc: (event: DownloadProgressEvent) => void
  ): Promise<PluginListenerHandle>;
}

export const FinPulseUpdater = registerPlugin<FinPulseUpdaterPlugin>('FinPulseUpdater');

export const UPDATE_CACHE_KEY = 'finpulse_app_update_cache_v1';
export const DEFAULT_CHECK_TTL_MS = 5 * 60 * 1000; // 5 minutes for passive resume checks
export const DISMISSED_BUILD_COOLDOWN_MS = 24 * 60 * 60 * 1000; // 24 hours temporary "Later" snooze
export const EXPECTED_ANDROID_PACKAGE_ID = 'com.finpulse.app';
export const FALLBACK_INSTALLED_APP: InstalledAppInfo = {
  packageId: EXPECTED_ANDROID_PACKAGE_ID,
  versionName: '3.1.0',
  versionCode: 4,
  isNativeAndroid: false,
};

export type UpdateDecisionKind =
  | 'up_to_date'
  | 'older_on_server'
  | 'update_available'
  | 'invalid_manifest'
  | 'untrusted_release'
  | 'incompatible_os';

export interface UpdateEvaluationResult {
  decision: UpdateDecisionKind;
  updateAvailable: boolean;
  updateType: UpdateUrgency | null;
  installed: InstalledAppInfo;
  candidate: AppReleaseEntry | null;
  resolvedDownloadUrl: string | null;
  manifest: AppReleasesManifest | null;
  reason?: string;
}

export interface StoredUpdateCache {
  lastCheckedAt: string;
  lastSuccessfulCheckAt: string | null;
  manifest: AppReleasesManifest | null;
  dismissedBuild?: number | null;
  dismissedAt?: string | null;
}

export function isUpdateDismissedRecently(
  cache: StoredUpdateCache,
  candidateBuildNumber: number,
  nowMs: number = Date.now()
): boolean {
  if (cache.dismissedBuild !== candidateBuildNumber) return false;
  if (!cache.dismissedAt) {
    // Legacy entries without timestamp do not permanently suppress forever
    return false;
  }
  const dismissedMs = Date.parse(cache.dismissedAt);
  if (!Number.isFinite(dismissedMs)) return false;
  return nowMs - dismissedMs >= 0 && nowMs - dismissedMs < DISMISSED_BUILD_COOLDOWN_MS;
}

export function isNativeAndroidPlatform(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
  } catch {
    return false;
  }
}

export async function readInstalledAppInfo(): Promise<InstalledAppInfo> {
  if (!isNativeAndroidPlatform()) {
    return { ...FALLBACK_INSTALLED_APP, isNativeAndroid: false };
  }
  try {
    const native = await FinPulseUpdater.getInstalledAppInfo();
    return {
      packageId: native.packageId || EXPECTED_ANDROID_PACKAGE_ID,
      versionName: native.versionName || FALLBACK_INSTALLED_APP.versionName,
      versionCode: Number(native.versionCode) || FALLBACK_INSTALLED_APP.versionCode,
      sdkInt: native.sdkInt,
      signingCertSha256: native.signingCertSha256 || '',
      isNativeAndroid: true,
    };
  } catch {
    return { ...FALLBACK_INSTALLED_APP, isNativeAndroid: true };
  }
}

export function readUpdateCache(): StoredUpdateCache {
  try {
    if (typeof localStorage === 'undefined') {
      return { lastCheckedAt: '', lastSuccessfulCheckAt: null, manifest: null };
    }
    const raw = localStorage.getItem(UPDATE_CACHE_KEY);
    if (!raw) return { lastCheckedAt: '', lastSuccessfulCheckAt: null, manifest: null };
    const parsed = JSON.parse(raw) as Partial<StoredUpdateCache>;
    return {
      lastCheckedAt: typeof parsed.lastCheckedAt === 'string' ? parsed.lastCheckedAt : '',
      lastSuccessfulCheckAt:
        typeof parsed.lastSuccessfulCheckAt === 'string' ? parsed.lastSuccessfulCheckAt : null,
      manifest: parsed.manifest || null,
      dismissedBuild: typeof parsed.dismissedBuild === 'number' ? parsed.dismissedBuild : null,
      dismissedAt: typeof parsed.dismissedAt === 'string' ? parsed.dismissedAt : null,
    };
  } catch {
    return { lastCheckedAt: '', lastSuccessfulCheckAt: null, manifest: null };
  }
}

export function writeUpdateCache(patch: Partial<StoredUpdateCache>): StoredUpdateCache {
  const current = readUpdateCache();
  const next: StoredUpdateCache = {
    ...current,
    ...patch,
  };
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(UPDATE_CACHE_KEY, JSON.stringify(next));
    }
  } catch {
    // Ignore storage quota issues
  }
  return next;
}

export function resolveUpdateUrgency(
  installedCode: number,
  candidate: AppReleaseEntry
): UpdateUrgency {
  if (candidate.mandatory === true || candidate.importance === 'critical') {
    return 'critical';
  }
  if (
    typeof candidate.minimumSupportedBuild === 'number' &&
    installedCode < candidate.minimumSupportedBuild
  ) {
    return 'critical';
  }
  if (candidate.importance === 'important') {
    return 'important';
  }
  return 'normal';
}

/**
 * Pure update decision evaluator.
 * Strictly compares Android integer `buildNumber` vs installed `versionCode` (never lexicographic strings),
 * blocks downgrades, blocks debug/unsigned/untrusted APKs, and classifies update urgency cleanly.
 */
export function evaluateUpdateDecision(
  installed: InstalledAppInfo,
  manifest: unknown,
  options?: { allowBeta?: boolean }
): UpdateEvaluationResult {
  const validation = validateAppReleasesManifest(manifest);
  if (!validation.valid) {
    return {
      decision: 'invalid_manifest',
      updateAvailable: false,
      updateType: null,
      installed,
      candidate: null,
      resolvedDownloadUrl: null,
      manifest: null,
      reason: `Invalid release manifest: ${validation.errors[0] || 'schema mismatch'}`,
    };
  }

  const typed = manifest as AppReleasesManifest;
  if (typed.packageId !== installed.packageId) {
    return {
      decision: 'untrusted_release',
      updateAvailable: false,
      updateType: null,
      installed,
      candidate: null,
      resolvedDownloadUrl: null,
      manifest: typed,
      reason: `Package ID mismatch (${typed.packageId} !== ${installed.packageId}).`,
    };
  }

  const allowedChannels = options?.allowBeta ? new Set(['stable', 'beta']) : new Set(['stable']);
  const candidates = typed.releases
    .filter((r) => allowedChannels.has(r.channel) && r.apkAvailable)
    .sort((a, b) => b.buildNumber - a.buildNumber);

  const candidate = candidates[0] || null;
  if (!candidate) {
    return {
      decision: 'up_to_date',
      updateAvailable: false,
      updateType: null,
      installed,
      candidate: null,
      resolvedDownloadUrl: null,
      manifest: typed,
      reason: 'No newer installable Android release found in manifest.',
    };
  }

  if (candidate.buildNumber < installed.versionCode) {
    return {
      decision: 'older_on_server',
      updateAvailable: false,
      updateType: null,
      installed,
      candidate,
      resolvedDownloadUrl: null,
      manifest: typed,
      reason: 'Server build is older than installed build; downgrade blocked.',
    };
  }

  if (candidate.buildNumber === installed.versionCode) {
    return {
      decision: 'up_to_date',
      updateAvailable: false,
      updateType: null,
      installed,
      candidate,
      resolvedDownloadUrl: null,
      manifest: typed,
    };
  }

  // Candidate has strictly higher buildNumber -> verify security & compatibility metadata
  const fileSize = getReleaseFileSizeBytes(candidate);
  const resolvedUrl = resolveHttpsDownloadUrl(candidate.downloadUrl, PRODUCTION_WEB_ORIGIN);

  if (
    !candidate.signed ||
    !candidate.fileName ||
    /debug/i.test(candidate.fileName) ||
    !candidate.sha256 ||
    !SHA256_REGEX.test(candidate.sha256) ||
    fileSize <= 0 ||
    !resolvedUrl
  ) {
    return {
      decision: 'untrusted_release',
      updateAvailable: false,
      updateType: null,
      installed,
      candidate,
      resolvedDownloadUrl: null,
      manifest: typed,
      reason: 'Release metadata failed security validation (signature, SHA-256, or trusted HTTPS URL).',
    };
  }

  if (
    typeof installed.sdkInt === 'number' &&
    installed.sdkInt > 0 &&
    installed.sdkInt < candidate.minSdk
  ) {
    return {
      decision: 'incompatible_os',
      updateAvailable: false,
      updateType: null,
      installed,
      candidate,
      resolvedDownloadUrl: resolvedUrl,
      manifest: typed,
      reason: `Requires ${candidate.minAndroidVersion} (API ${candidate.minSdk}+).`,
    };
  }

  return {
    decision: 'update_available',
    updateAvailable: true,
    updateType: resolveUpdateUrgency(installed.versionCode, candidate),
    installed,
    candidate,
    resolvedDownloadUrl: resolvedUrl,
    manifest: typed,
  };
}

let inFlightCheck: Promise<UpdateCheckOutcome> | null = null;

export interface UpdateCheckOutcome {
  evaluation: UpdateEvaluationResult;
  fromCache: boolean;
  checkedAt: string;
  lastSuccessfulCheckAt: string | null;
  error: string | null;
}

export function getManifestFetchUrl(): string {
  if (isNativeAndroidPlatform()) {
    return `${PRODUCTION_WEB_ORIGIN}/releases/app-releases.json`;
  }
  return '/releases/app-releases.json';
}

export async function fetchAppReleasesManifest(
  fetcher?: typeof fetch
): Promise<AppReleasesManifest> {
  const baseUrl = getManifestFetchUrl();
  const url = `${baseUrl}?t=${Date.now()}`;

  // Prefer native Android HTTPS fetch to bypass WebView HTTP disk caching & CORS issues
  if (!fetcher && isNativeAndroidPlatform()) {
    try {
      const nativeRes = await FinPulseUpdater.fetchReleaseManifest({ url });
      try {
        return JSON.parse(nativeRes.json) as AppReleasesManifest;
      } catch {
        throw new Error('Release manifest returned invalid JSON.');
      }
    } catch (nativeErr) {
      const msg = nativeErr instanceof Error ? nativeErr.message : String(nativeErr || '');
      // Fall back to fetch only if native plugin method is unavailable on an older native shell
      if (!/unimplemented|not implemented/i.test(msg)) {
        throw nativeErr instanceof Error ? nativeErr : new Error(msg || 'Unable to fetch release manifest.');
      }
    }
  }

  const activeFetch = fetcher ?? fetch;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 12000) : null;

  try {
    const res = await activeFetch(url, {
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        'Cache-Control': 'no-cache, no-store',
        Pragma: 'no-cache',
      },
      signal: controller?.signal,
    });
    if (!res.ok) {
      throw new Error(`Update server returned HTTP ${res.status}.`);
    }
    const text = await res.text();
    try {
      return JSON.parse(text) as AppReleasesManifest;
    } catch {
      throw new Error('Release manifest returned invalid JSON.');
    }
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('Update check timed out.');
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function checkForAppUpdates(options?: {
  force?: boolean;
  ttlMs?: number;
  nowMs?: number;
  installedOverride?: InstalledAppInfo;
  fetcher?: typeof fetch;
}): Promise<UpdateCheckOutcome> {
  const force = options?.force ?? false;
  const ttlMs = options?.ttlMs ?? DEFAULT_CHECK_TTL_MS;
  const nowMs = options?.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  if (!force && inFlightCheck && !options?.installedOverride && !options?.fetcher) {
    return inFlightCheck;
  }

  const run = async (): Promise<UpdateCheckOutcome> => {
    const installed = options?.installedOverride ?? (await readInstalledAppInfo());
    const cache = readUpdateCache();

    if (!force && cache.manifest && cache.lastSuccessfulCheckAt) {
      const ageMs = nowMs - Date.parse(cache.lastSuccessfulCheckAt);
      if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs < ttlMs) {
        const cachedEval = evaluateUpdateDecision(installed, cache.manifest);
        return {
          evaluation: cachedEval,
          fromCache: true,
          checkedAt: nowIso,
          lastSuccessfulCheckAt: cache.lastSuccessfulCheckAt,
          error: null,
        };
      }
    }

    try {
      const manifest = await fetchAppReleasesManifest(options?.fetcher);
      const evaluation = evaluateUpdateDecision(installed, manifest);
      if (evaluation.decision === 'invalid_manifest') {
        writeUpdateCache({ lastCheckedAt: nowIso });
        return {
          evaluation,
          fromCache: false,
          checkedAt: nowIso,
          lastSuccessfulCheckAt: cache.lastSuccessfulCheckAt,
          error: evaluation.reason || 'Release manifest validation failed.',
        };
      }

      const updatedCache = writeUpdateCache({
        lastCheckedAt: nowIso,
        lastSuccessfulCheckAt: nowIso,
        manifest,
      });

      return {
        evaluation,
        fromCache: false,
        checkedAt: nowIso,
        lastSuccessfulCheckAt: updatedCache.lastSuccessfulCheckAt,
        error: null,
      };
    } catch (err) {
      writeUpdateCache({ lastCheckedAt: nowIso });
      const message =
        err instanceof Error ? err.message : 'Unable to reach FinPulse update service.';

      // Offline graceful fallback using cached manifest when present
      if (cache.manifest) {
        const cachedEval = evaluateUpdateDecision(installed, cache.manifest);
        return {
          evaluation: cachedEval,
          fromCache: true,
          checkedAt: nowIso,
          lastSuccessfulCheckAt: cache.lastSuccessfulCheckAt,
          error: message,
        };
      }

      return {
        evaluation: {
          decision: 'up_to_date',
          updateAvailable: false,
          updateType: null,
          installed,
          candidate: null,
          resolvedDownloadUrl: null,
          manifest: null,
        },
        fromCache: false,
        checkedAt: nowIso,
        lastSuccessfulCheckAt: cache.lastSuccessfulCheckAt,
        error: message,
      };
    }
  };

  if (!options?.installedOverride && !options?.fetcher) {
    const promise = run().finally(() => {
      if (inFlightCheck === promise) inFlightCheck = null;
    });
    inFlightCheck = promise;
    return promise;
  }

  return run();
}
