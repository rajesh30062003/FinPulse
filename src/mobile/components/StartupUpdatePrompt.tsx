import React from 'react';
import { AlertTriangle, CheckCircle2, Download, ShieldAlert, X } from 'lucide-react';
import { BrandMark } from '../../components/BrandMark';
import { formatApkSize, getReleaseFileSizeBytes } from '../../releases/releaseTypes';
import { useMobileAppUpdate } from '../context/MobileAppUpdateContext';
import { useBackCloseHandler } from './MobileFormFields';

export const StartupUpdatePrompt: React.FC = () => {
  const {
    showStartupPrompt,
    updateAvailable,
    updateType,
    installedApp,
    latestRelease,
    dismissStartupPrompt,
    startDownloadAndInstall,
    setIsUpdateCenterOpen,
  } = useMobileAppUpdate();

  const isVisible = Boolean(showStartupPrompt && updateAvailable && latestRelease);
  const isCritical = updateType === 'critical';

  useBackCloseHandler(isVisible, () => {
    if (!isCritical) dismissStartupPrompt();
  });

  if (!isVisible || !latestRelease) {
    return null;
  }

  const isImportant = updateType === 'important';
  const sizeText = formatApkSize(getReleaseFileSizeBytes(latestRelease));

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="finpulse-startup-update-title"
      className="fixed inset-0 z-[65] flex items-end sm:items-center justify-center p-4 bg-slate-950/75 backdrop-blur-xs"
    >
      <div className="w-full max-w-md rounded-3xl bg-[#111827] border border-slate-800 shadow-2xl p-5 space-y-4 text-slate-100">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <BrandMark size="md" />
            <div>
              <div className="flex items-center gap-2">
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider ${
                    isCritical
                      ? 'bg-rose-500/20 text-rose-300 border border-rose-500/35'
                      : isImportant
                      ? 'bg-amber-500/20 text-amber-300 border border-amber-500/35'
                      : 'bg-indigo-500/20 text-indigo-300 border border-indigo-500/35'
                  }`}
                >
                  {isCritical
                    ? 'Critical Update Required'
                    : isImportant
                    ? 'Important Update'
                    : 'Update Available'}
                </span>
              </div>
              <h2
                id="finpulse-startup-update-title"
                className="font-display font-bold text-base text-white mt-1"
              >
                FinPulse v{latestRelease.version} Ready
              </h2>
              <p className="text-[11px] font-mono text-slate-400">
                Installed v{installedApp.versionName} (Build {installedApp.versionCode}) → v
                {latestRelease.version} (Build {latestRelease.buildNumber}) · {sizeText}
              </p>
            </div>
          </div>

          {!isCritical && (
            <button
              type="button"
              onClick={dismissStartupPrompt}
              aria-label="Dismiss update prompt"
              className="p-1.5 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {isCritical ? (
          <div className="p-3 rounded-2xl bg-rose-950/40 border border-rose-500/30 flex items-start gap-2.5 text-xs text-rose-200">
            <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              This release is marked mandatory by FinPulse Security &amp; Compatibility checks. Installing now keeps sync, notifications, and ledger protections current.
            </p>
          </div>
        ) : isImportant ? (
          <div className="p-3 rounded-2xl bg-amber-950/35 border border-amber-500/30 flex items-start gap-2.5 text-xs text-amber-200">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              Important reliability and security improvements are included in this release. We strongly recommend updating soon.
            </p>
          </div>
        ) : null}

        <ul className="space-y-1.5 text-xs text-slate-300 bg-slate-950/70 border border-slate-800/80 rounded-2xl p-3.5 max-h-36 overflow-y-auto">
          {latestRelease.releaseNotes.map((note, idx) => (
            <li key={idx} className="flex items-start gap-2">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
              <span>{note}</span>
            </li>
          ))}
        </ul>

        <div className="flex flex-col sm:flex-row gap-2 pt-1">
          <button
            type="button"
            onClick={() => void startDownloadAndInstall()}
            className="flex-1 py-3 rounded-2xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs flex items-center justify-center gap-2 shadow-lg shadow-indigo-950/60 cursor-pointer"
          >
            <Download className="w-4 h-4" />
            <span>{isCritical ? 'Install Required Update' : 'Download & Install Now'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              dismissStartupPrompt();
              if (isImportant) {
                setIsUpdateCenterOpen(false);
              }
            }}
            className="py-3 px-4 rounded-2xl bg-slate-900 border border-slate-700 hover:bg-slate-800 text-slate-200 font-semibold text-xs cursor-pointer"
          >
            {isCritical ? 'Continue to Financial Data' : 'Later'}
          </button>
        </div>
      </div>
    </div>
  );
};
