import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  RefreshCw,
  Settings,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import { BrandMark } from '../../components/BrandMark';
import { getReleaseFileSizeBytes, formatApkSize } from '../../releases/releaseTypes';
import { isNativeAndroidPlatform } from '../services/appUpdateChecker';
import { useMobileAppUpdate } from '../context/MobileAppUpdateContext';
import { MobileBottomSheet, MobileFeedbackBanner } from './MobileFormFields';

function formatRelativeTime(iso: string | null): string {
  if (!iso) return 'Never checked yet';
  const dt = new Date(iso);
  if (isNaN(dt.getTime())) return 'Unknown';
  return dt.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const UpdateCenterSheet: React.FC = () => {
  const {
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
    checkForUpdates,
    openInstallPermissionSettings,
    startDownloadAndInstall,
    cancelDownload,
    launchInstaller,
  } = useMobileAppUpdate();

  const isChecking = phase === 'checking';
  const isDownloading = phase === 'downloading' || phase === 'verifying';
  const isInstalling = phase === 'installing';
  const nativeAndroid = isNativeAndroidPlatform();

  const latestSizeBytes = latestRelease ? getReleaseFileSizeBytes(latestRelease) : 0;

  return (
    <MobileBottomSheet
      isOpen={isUpdateCenterOpen}
      title="FinPulse Update Center"
      subtitle={`Package ${installedApp.packageId}`}
      icon={<BrandMark size="sm" decorative />}
      isDirty={isDownloading || isInstalling}
      zIndexClass="z-[66]"
      onClose={() => {
        if (!isDownloading) setIsUpdateCenterOpen(false);
      }}
    >
      <div className="space-y-4">
        {errorMessage && (
          <MobileFeedbackBanner type="error" message={errorMessage} />
        )}
        {!errorMessage && statusMessage && (
          phase === 'installed' ? (
            <MobileFeedbackBanner type="success" message={statusMessage} />
          ) : (
            <div className="p-3 rounded-2xl bg-indigo-950/40 border border-indigo-500/30 text-xs text-indigo-200 leading-relaxed">
              {statusMessage}
            </div>
          )
        )}

        {/* Installed vs Latest Card */}
        <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <p className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
                Installed Version
              </p>
              <p className="font-mono text-base font-bold text-white mt-0.5">
                v{installedApp.versionName}{' '}
                <span className="text-xs text-slate-400 font-normal">
                  (Build {installedApp.versionCode})
                </span>
              </p>
            </div>

            <span
              className={`px-2.5 py-1 rounded-full text-[11px] font-semibold ${
                phase === 'installed'
                  ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                  : updateAvailable
                  ? updateType === 'critical'
                    ? 'bg-rose-500/15 text-rose-300 border border-rose-500/30'
                    : 'bg-indigo-500/15 text-indigo-300 border border-indigo-500/30'
                  : 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
              }`}
            >
              {phase === 'installed'
                ? 'Installed'
                : updateAvailable
                ? updateType === 'critical'
                  ? 'Critical Update'
                  : updateType === 'important'
                  ? 'Important Update'
                  : 'Update Available'
                : 'Up to Date'}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-800/80 text-xs">
            <div>
              <span className="text-[11px] text-slate-500 block">Latest Stable</span>
              <span className="font-mono font-semibold text-white">
                {latestRelease ? `v${latestRelease.version} (Build ${latestRelease.buildNumber})` : '—'}
              </span>
            </div>
            <div>
              <span className="text-[11px] text-slate-500 block">Release Date</span>
              <span className="font-mono font-semibold text-white">
                {latestRelease?.releaseDate || '—'}
              </span>
            </div>
            <div>
              <span className="text-[11px] text-slate-500 block">APK Size</span>
              <span className="font-mono font-semibold text-white">
                {latestSizeBytes > 0 ? formatApkSize(latestSizeBytes) : '—'}
              </span>
            </div>
            <div>
              <span className="text-[11px] text-slate-500 block">Last Check</span>
              <span className="text-[11px] text-slate-300">{formatRelativeTime(lastCheckedAt)}</span>
            </div>
          </div>

          <button
            type="button"
            disabled={isChecking || isDownloading || isInstalling}
            onClick={() => void checkForUpdates(true)}
            className="w-full py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700/80 disabled:opacity-60 text-xs font-semibold text-slate-100 flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isChecking ? 'animate-spin text-indigo-400' : ''}`} />
            <span>{isChecking ? 'Checking for Updates...' : 'Check Again'}</span>
          </button>
        </div>

        {/* Download Progress UI */}
        {isDownloading && (
          <div className="rounded-2xl bg-indigo-950/35 border border-indigo-500/30 p-4 space-y-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-indigo-200">
                {phase === 'verifying'
                  ? 'Verifying SHA-256 & Signing Certificate...'
                  : 'Downloading Verified Release APK...'}
              </span>
              <span className="font-mono font-bold text-indigo-300">
                {progress.percent >= 0 ? `${progress.percent}%` : '...'}
              </span>
            </div>
            <div className="w-full h-2 rounded-full bg-slate-900 overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-indigo-500 to-emerald-400 transition-all duration-150"
                style={{ width: `${Math.max(4, Math.min(100, progress.percent || 0))}%` }}
              />
            </div>
            <div className="flex items-center justify-between text-[11px] text-slate-400 font-mono">
              <span>
                {formatApkSize(progress.bytesDownloaded)}
                {progress.totalBytes > 0 ? ` / ${formatApkSize(progress.totalBytes)}` : ''}
              </span>
              {phase === 'downloading' && (
                <button
                  type="button"
                  onClick={() => void cancelDownload()}
                  className="inline-flex items-center gap-1 text-rose-400 font-sans font-semibold cursor-pointer"
                >
                  <X className="w-3 h-3" />
                  <span>Cancel</span>
                </button>
              )}
            </div>
          </div>
        )}

        {/* Missing Android Unknown App Install Permission Guidance */}
        {nativeAndroid && (!installPermissionGranted || phase === 'permission_required') && (
          <div className="rounded-2xl bg-amber-950/35 border border-amber-500/35 p-4 space-y-2.5">
            <div className="flex items-start gap-2.5">
              <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="text-xs font-bold text-amber-200">
                  Android Install Permission Needed
                </p>
                <p className="text-[11px] text-amber-100/80 leading-relaxed">
                  Android requires permission for FinPulse to install verified updates: open{' '}
                  <strong>Settings &gt; Apps &gt; FinPulse &gt; Install unknown apps</strong> and enable{' '}
                  <strong>Allow from this source</strong>.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void openInstallPermissionSettings()}
              className="w-full py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs flex items-center justify-center gap-2 cursor-pointer"
            >
              <Settings className="w-3.5 h-3.5" />
              <span>Open Android Install Settings</span>
            </button>
          </div>
        )}

        {/* Primary Action CTA when Update Available or Ready */}
        {updateAvailable && latestRelease && !isDownloading && (
          <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-4 space-y-3">
            {updateType === 'critical' && (
              <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 flex items-start gap-2 text-[11px] text-rose-200">
                <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                <span>
                  This release includes critical security or schema updates required for optimal compatibility.
                </span>
              </div>
            )}

            <div className="space-y-1.5">
              <h3 className="text-xs font-bold text-white">
                What&apos;s New in v{latestRelease.version}
              </h3>
              <ul className="space-y-1 text-[11px] text-slate-300">
                {latestRelease.releaseNotes.map((note, idx) => (
                  <li key={idx} className="flex items-start gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                    <span>{note}</span>
                  </li>
                ))}
              </ul>
            </div>

            {latestRelease.sha256 && (
              <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800/80 text-[10px] font-mono text-slate-400 break-all">
                <div className="flex items-center gap-1 text-emerald-400 font-semibold mb-0.5">
                  <ShieldCheck className="w-3 h-3" />
                  <span>Verified HTTPS + SHA-256 + Cert Match</span>
                </div>
                {latestRelease.sha256}
              </div>
            )}

            {phase === 'ready_to_install' || phase === 'cancelled' || phase === 'permission_required' ? (
              <div className="grid grid-cols-1 gap-2">
                {phase === 'permission_required' ? null : (
                  <button
                    type="button"
                    disabled={isInstalling}
                    onClick={() => void launchInstaller()}
                    className="w-full py-3 rounded-2xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white font-bold text-xs flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <Download className="w-4 h-4" />
                    <span>
                      {isInstalling
                        ? 'Opening Android Installer...'
                        : phase === 'cancelled'
                        ? 'Resume / Install Verified APK'
                        : 'Install Verified APK Now'}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={isInstalling}
                  onClick={() => void startDownloadAndInstall()}
                  className="w-full py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold text-xs flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Re-download APK</span>
                </button>
              </div>
            ) : (
              <div className="space-y-2">
                {nativeAndroid ? (
                  <button
                    type="button"
                    disabled={isInstalling}
                    onClick={() => void startDownloadAndInstall()}
                    className="w-full py-3 rounded-2xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white font-bold text-xs flex items-center justify-center gap-2 shadow-lg shadow-indigo-950/60 cursor-pointer"
                  >
                    <Download className="w-4 h-4" />
                    <span>
                      Download &amp; Install Update ({formatApkSize(latestSizeBytes)})
                    </span>
                  </button>
                ) : (
                  resolvedDownloadUrl && (
                    <a
                      href={resolvedDownloadUrl}
                      download={latestRelease.fileName || undefined}
                      className="w-full py-3 rounded-2xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs flex items-center justify-center gap-2"
                    >
                      <ExternalLink className="w-4 h-4" />
                      <span>Download Android APK ({formatApkSize(latestSizeBytes)})</span>
                    </a>
                  )
                )}
              </div>
            )}
          </div>
        )}

        {/* Release History Preview */}
        {manifest && manifest.releases.length > 0 && (
          <div className="rounded-2xl bg-slate-900/60 border border-slate-800/80 p-3.5 space-y-2.5">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Release History ({manifest.releases.length})
            </h3>
            <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
              {manifest.releases.map((rel) => (
                <div
                  key={rel.version}
                  className="p-2.5 rounded-xl bg-slate-950/80 border border-slate-800/70 space-y-1 text-[11px]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-bold text-white">
                      v{rel.version} · Build {rel.buildNumber}
                    </span>
                    <span className="font-mono text-slate-400">{rel.releaseDate}</span>
                  </div>
                  <p className="text-slate-400 leading-relaxed">{rel.releaseNotes[0]}</p>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </MobileBottomSheet>
  );
};
