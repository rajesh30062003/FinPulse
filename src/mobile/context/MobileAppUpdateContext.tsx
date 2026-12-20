import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import type { PluginListenerHandle } from '@capacitor/core';
import type { AppReleaseEntry, AppReleasesManifest, UpdateUrgency } from '../../releases/releaseTypes';
import {
  type DownloadProgressEvent,
  type InstalledAppInfo,
  FALLBACK_INSTALLED_APP,
  FinPulseUpdater,
  checkForAppUpdates,
  isNativeAndroidPlatform,
  isUpdateDismissedRecently,
  readUpdateCache,
  writeUpdateCache,
} from '../services/appUpdateChecker';
import { mobileNotificationService } from '../services/mobileNotificationService';

export type UpdateWorkflowPhase =
  | 'idle'
  | 'checking'
  | 'up_to_date'
  | 'update_available'
  | 'downloading'
  | 'verifying'
  | 'ready_to_install'
  | 'permission_required'
  | 'installing'
  | 'installed'
  | 'cancelled'
  | 'error';

interface MobileAppUpdateContextType {
  phase: UpdateWorkflowPhase;
  installedApp: InstalledAppInfo;
  latestRelease: AppReleaseEntry | null;
  manifest: AppReleasesManifest | null;
  updateAvailable: boolean;
  updateType: UpdateUrgency | null;
  resolvedDownloadUrl: string | null;
  installPermissionGranted: boolean;
  progress: DownloadProgressEvent;
  lastCheckedAt: string | null;
  errorMessage: string | null;
  statusMessage: string | null;
  isUpdateCenterOpen: boolean;
  setIsUpdateCenterOpen: (open: boolean) => void;
  showStartupPrompt: boolean;
  dismissStartupPrompt: () => void;
  checkForUpdates: (force?: boolean, trigger?: 'startup' | 'resume' | 'manual') => Promise<void>;
  refreshInstallPermission: () => Promise<boolean>;
  openInstallPermissionSettings: () => Promise<boolean>;
  startDownloadAndInstall: () => Promise<void>;
  cancelDownload: () => Promise<void>;
  launchInstaller: () => Promise<void>;
}

const MobileAppUpdateContext = createContext<MobileAppUpdateContextType | undefined>(undefined);

export const MobileAppUpdateProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [phase, setPhase] = useState<UpdateWorkflowPhase>('idle');
  const [installedApp, setInstalledApp] = useState<InstalledAppInfo>(FALLBACK_INSTALLED_APP);
  const [latestRelease, setLatestRelease] = useState<AppReleaseEntry | null>(null);
  const [manifest, setManifest] = useState<AppReleasesManifest | null>(null);
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [updateType, setUpdateType] = useState<UpdateUrgency | null>(null);
  const [resolvedDownloadUrl, setResolvedDownloadUrl] = useState<string | null>(null);
  const [installPermissionGranted, setInstallPermissionGranted] = useState<boolean>(true);
  const [progress, setProgress] = useState<DownloadProgressEvent>({
    bytesDownloaded: 0,
    totalBytes: 0,
    percent: 0,
  });
  const [lastCheckedAt, setLastCheckedAt] = useState<string | null>(
    () => readUpdateCache().lastSuccessfulCheckAt
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [isUpdateCenterOpen, setIsUpdateCenterOpen] = useState(false);
  const [showStartupPrompt, setShowStartupPrompt] = useState(false);

  const startupCheckDoneRef = useRef(false);
  const lastAttemptFailedRef = useRef(false);
  const lastResumeCheckMsRef = useRef(0);
  const phaseRef = useRef<UpdateWorkflowPhase>('idle');
  phaseRef.current = phase;
  const downloadedFileRef = useRef<{ fileName: string; sha256: string; buildNumber: number } | null>(
    null
  );

  const refreshInstallPermission = useCallback(async (): Promise<boolean> => {
    if (!isNativeAndroidPlatform()) {
      setInstallPermissionGranted(true);
      return true;
    }
    try {
      const res = await FinPulseUpdater.canRequestPackageInstalls();
      setInstallPermissionGranted(Boolean(res.granted));
      return Boolean(res.granted);
    } catch {
      setInstallPermissionGranted(false);
      return false;
    }
  }, []);

  const checkForUpdates = useCallback(
    async (
      force = false,
      trigger: 'startup' | 'resume' | 'manual' = force ? 'manual' : 'startup'
    ) => {
      setPhase('checking');
      setErrorMessage(null);
      setStatusMessage(null);

      // Cold startup and manual checks always bypass TTL cache so new releases are never hidden.
      // Resume checks force immediately if the previous attempt failed or after 15s background/foreground cycles.
      const shouldForce =
        force || trigger === 'startup' || (trigger === 'resume' && lastAttemptFailedRef.current);

      const outcome = await checkForAppUpdates({
        force: shouldForce,
        ttlMs: trigger === 'resume' ? 15_000 : undefined,
      });
      lastAttemptFailedRef.current = Boolean(outcome.error);
      const ev = outcome.evaluation;
      setInstalledApp(ev.installed);
      setManifest(ev.manifest);
      setLatestRelease(ev.candidate);
      setResolvedDownloadUrl(ev.resolvedDownloadUrl);
      setLastCheckedAt(outcome.lastSuccessfulCheckAt);

      if (outcome.error && !ev.manifest) {
        setUpdateAvailable(false);
        setUpdateType(null);
        setPhase('error');
        setErrorMessage(outcome.error);
        return;
      }

      if (ev.decision === 'invalid_manifest' || ev.decision === 'untrusted_release') {
        setUpdateAvailable(false);
        setUpdateType(null);
        setPhase('error');
        setErrorMessage(ev.reason || 'Release metadata verification failed.');
        return;
      }

      if (ev.decision === 'incompatible_os') {
        setUpdateAvailable(false);
        setUpdateType(null);
        setPhase('error');
        setErrorMessage(ev.reason || 'Device Android version is below minimum requirement.');
        return;
      }

      if (ev.updateAvailable && ev.candidate) {
        setUpdateAvailable(true);
        setUpdateType(ev.updateType || 'normal');
        setPhase('update_available');
        if (outcome.error) {
          setStatusMessage(`Using cached release info (${outcome.error})`);
        }

        // Send a local Android update notification at most once per buildNumber
        void mobileNotificationService.notifyAppUpdateAvailable({
          version: ev.candidate.version,
          buildNumber: ev.candidate.buildNumber,
          updateType: ev.updateType || 'normal',
          releaseNotes: ev.candidate.releaseNotes,
        });

        const cache = readUpdateCache();
        const wasDismissed =
          ev.updateType !== 'critical' &&
          isUpdateDismissedRecently(cache, ev.candidate.buildNumber);
        if (trigger !== 'manual' && !wasDismissed) {
          setShowStartupPrompt(true);
        }
        await refreshInstallPermission();
      } else {
        setUpdateAvailable(false);
        setUpdateType(null);
        setShowStartupPrompt(false);
        setPhase('up_to_date');
        if (outcome.error) {
          setErrorMessage(outcome.error);
        } else if (trigger === 'manual') {
          setStatusMessage(
            ev.decision === 'older_on_server'
              ? `Installed build ${ev.installed.versionCode} is ahead of server build ${ev.candidate?.buildNumber ?? '—'}.`
              : `You are on the latest verified FinPulse release (v${ev.installed.versionName} · Build ${ev.installed.versionCode}).`
          );
        }
      }
    },
    [refreshInstallPermission]
  );

  // Automatic cold-startup check + clean up obsolete downloaded APKs
  useEffect(() => {
    if (startupCheckDoneRef.current) return;
    startupCheckDoneRef.current = true;

    if (isNativeAndroidPlatform()) {
      void FinPulseUpdater.clearDownloadedUpdates().catch(() => null);
    }
    void checkForUpdates(true, 'startup');
  }, [checkForUpdates]);

  // Foreground / resume update check + install permission refresh
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const handleForeground = () => {
      if (document.visibilityState && document.visibilityState !== 'visible') return;
      void refreshInstallPermission();
      if (['checking', 'downloading', 'verifying', 'installing'].includes(phaseRef.current)) {
        return;
      }
      const now = Date.now();
      if (now - lastResumeCheckMsRef.current < 15_000) {
        return;
      }
      lastResumeCheckMsRef.current = now;
      void checkForUpdates(false, 'resume');
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        handleForeground();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    document.addEventListener('resume', handleForeground);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      document.removeEventListener('resume', handleForeground);
    };
  }, [checkForUpdates, refreshInstallPermission]);

  // Ensure app update notification channel and handle tapping an app update notification
  useEffect(() => {
    let cleanup: (() => void) | undefined;
    let active = true;
    void (async () => {
      await mobileNotificationService.ensureChannels();
      const unlisten = await mobileNotificationService.registerListeners((tap) => {
        if (!active) return;
        if (tap.route === 'app-update') {
          setShowStartupPrompt(false);
          setIsUpdateCenterOpen(true);
        }
      });
      if (active) cleanup = unlisten;
      else unlisten();
    })();
    return () => {
      active = false;
      cleanup?.();
    };
  }, []);

  // Listen to native download progress notifications
  useEffect(() => {
    if (!isNativeAndroidPlatform()) return;
    let handle: PluginListenerHandle | null = null;
    void FinPulseUpdater.addListener('updateDownloadProgress', (ev) => {
      setProgress(ev);
    })
      .then((h) => {
        handle = h;
      })
      .catch(() => null);

    return () => {
      void handle?.remove();
    };
  }, []);

  const dismissStartupPrompt = useCallback(() => {
    setShowStartupPrompt(false);
    if (latestRelease && updateType !== 'critical') {
      writeUpdateCache({
        dismissedBuild: latestRelease.buildNumber,
        dismissedAt: new Date().toISOString(),
      });
    }
  }, [latestRelease, updateType]);

  const openInstallPermissionSettings = useCallback(async (): Promise<boolean> => {
    if (!isNativeAndroidPlatform()) return true;
    try {
      const res = await FinPulseUpdater.openInstallPermissionSettings();
      const granted = Boolean(res.granted);
      setInstallPermissionGranted(granted);
      if (granted && downloadedFileRef.current) {
        setPhase('ready_to_install');
        setErrorMessage(null);
        setStatusMessage('Permission granted. Ready to launch Android package installer.');
      }
      return granted;
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to open Android install permission settings.'
      );
      return false;
    }
  }, []);

  const launchInstaller = useCallback(async () => {
    if (!latestRelease || !latestRelease.fileName || !latestRelease.sha256) {
      setPhase('error');
      setErrorMessage('Release metadata missing for installer.');
      return;
    }
    if (!isNativeAndroidPlatform()) {
      setPhase('error');
      setErrorMessage('In-app APK installation is only available in the FinPulse Android app.');
      return;
    }

    const granted = await refreshInstallPermission();
    if (!granted) {
      setPhase('permission_required');
      setStatusMessage(
        'Allow FinPulse to install app updates in Android Settings > Install unknown apps.'
      );
      return;
    }

    try {
      setPhase('installing');
      setErrorMessage(null);
      setStatusMessage('Waiting for confirmation in Android Package Installer...');

      const res = await FinPulseUpdater.installVerifiedApk({
        fileName: latestRelease.fileName,
        expectedSha256: latestRelease.sha256,
        expectedBuildNumber: latestRelease.buildNumber,
      });

      if (res.status === 'installed') {
        setPhase('installed');
        setStatusMessage('Android confirmed the update installation.');
      } else if (res.status === 'cancelled') {
        setPhase('cancelled');
        setStatusMessage(
          'Installation cancelled. Your existing FinPulse app and financial data remain untouched.'
        );
      } else {
        setPhase('error');
        setErrorMessage('Android package installer reported an installation failure.');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to start package installer.';
      if (msg.includes('unknown apps') || msg.includes('INSTALL_PERMISSION_REQUIRED')) {
        setInstallPermissionGranted(false);
        setPhase('permission_required');
        setStatusMessage(msg);
      } else {
        setPhase('error');
        setErrorMessage(msg);
      }
    }
  }, [latestRelease, refreshInstallPermission]);

  const startDownloadAndInstall = useCallback(async () => {
    if (!latestRelease || !resolvedDownloadUrl || !latestRelease.fileName || !latestRelease.sha256) {
      setPhase('error');
      setErrorMessage('No verified HTTPS release APK is available to download.');
      return;
    }

    if (!isNativeAndroidPlatform()) {
      // Browser/PWA safety: trigger standard browser APK download without attempting Android intent install
      window.open(resolvedDownloadUrl, '_blank', 'noopener,noreferrer');
      setStatusMessage('Started APK download in browser.');
      return;
    }

    try {
      setShowStartupPrompt(false);
      setIsUpdateCenterOpen(true);
      setErrorMessage(null);
      setStatusMessage('Downloading signed APK over HTTPS...');
      setProgress({
        bytesDownloaded: 0,
        totalBytes: latestRelease.fileSizeBytes ?? latestRelease.apkSizeBytes ?? 0,
        percent: 0,
      });
      setPhase('downloading');

      const verifyResult = await FinPulseUpdater.downloadAndVerifyApk({
        url: resolvedDownloadUrl,
        expectedSha256: latestRelease.sha256,
        fileName: latestRelease.fileName,
        expectedPackageId: installedApp.packageId,
        expectedBuildNumber: latestRelease.buildNumber,
      });

      setPhase('verifying');
      if (!verifyResult.verified) {
        throw new Error('APK integrity and signature verification did not complete.');
      }

      downloadedFileRef.current = {
        fileName: verifyResult.fileName,
        sha256: verifyResult.sha256,
        buildNumber: verifyResult.versionCode,
      };

      setProgress({
        bytesDownloaded: verifyResult.bytesDownloaded,
        totalBytes: verifyResult.bytesDownloaded,
        percent: 100,
      });

      const hasPerm = await refreshInstallPermission();
      if (!hasPerm) {
        setPhase('permission_required');
        setStatusMessage(
          'APK downloaded and SHA-256 + signature verified. Enable "Install unknown apps" in Android Settings to continue.'
        );
        return;
      }

      setPhase('ready_to_install');
      setStatusMessage('Verified APK signature and SHA-256. Launching Android installer...');
      await launchInstaller();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Download or verification failed.';
      if (/cancel/i.test(msg)) {
        setPhase('cancelled');
        setErrorMessage(null);
        setStatusMessage('Download cancelled. You can resume or retry anytime.');
      } else {
        setPhase('error');
        setErrorMessage(msg);
        setStatusMessage(null);
      }
    }
  }, [
    installedApp.packageId,
    latestRelease,
    launchInstaller,
    refreshInstallPermission,
    resolvedDownloadUrl,
  ]);

  const cancelDownload = useCallback(async () => {
    if (!isNativeAndroidPlatform()) return;
    try {
      await FinPulseUpdater.cancelDownload();
    } catch {
      // Ignore cancel errors
    }
  }, []);

  return (
    <MobileAppUpdateContext.Provider
      value={{
        phase,
        installedApp,
        latestRelease,
        manifest,
        updateAvailable,
        updateType,
        resolvedDownloadUrl,
        installPermissionGranted,
        progress,
        lastCheckedAt,
        errorMessage,
        statusMessage,
        isUpdateCenterOpen,
        setIsUpdateCenterOpen,
        showStartupPrompt,
        dismissStartupPrompt,
        checkForUpdates,
        refreshInstallPermission,
        openInstallPermissionSettings,
        startDownloadAndInstall,
        cancelDownload,
        launchInstaller,
      }}
    >
      {children}
    </MobileAppUpdateContext.Provider>
  );
};

export function useMobileAppUpdate(): MobileAppUpdateContextType {
  const ctx = useContext(MobileAppUpdateContext);
  if (!ctx) {
    throw new Error('useMobileAppUpdate must be used inside MobileAppUpdateProvider');
  }
  return ctx;
}
