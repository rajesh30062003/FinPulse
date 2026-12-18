import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  FileArchive,
  Globe,
  HardDrive,
  History,
  Layers,
  ShieldCheck,
  Smartphone,
  Sparkles,
} from 'lucide-react';
import { BrandMark } from './BrandMark';
import { loadReleaseCatalog, type ReleaseBundle } from '../releases/releaseService';
import {
  type AppReleaseEntry,
  type WebsiteReleaseEntry,
  resolveHttpsDownloadUrl,
} from '../releases/releaseTypes';

interface ReleaseCenterSectionProps {
  variant?: 'dark' | 'adaptive';
}

export const ReleaseCenterSection: React.FC<ReleaseCenterSectionProps> = ({
  variant = 'adaptive',
}) => {
  const [bundle, setBundle] = useState<ReleaseBundle | null>(null);
  const [loading, setLoading] = useState(true);
  const [showAllAppVersions, setShowAllAppVersions] = useState(false);
  const [copiedSha, setCopiedSha] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    loadReleaseCatalog()
      .then((res) => {
        if (active) setBundle(res);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleCopySha = async (sha: string) => {
    try {
      await navigator.clipboard.writeText(sha);
      setCopiedSha(sha);
      setTimeout(() => setCopiedSha((prev) => (prev === sha ? null : prev)), 2000);
    } catch {
      // Clipboard API unavailable in non-secure context
    }
  };

  const isDarkSurface = variant === 'dark';
  const cardSurface = isDarkSurface
    ? 'bg-slate-900/80 border-slate-800 text-slate-100'
    : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100';
  const innerSurface = isDarkSurface
    ? 'bg-slate-950/75 border-slate-800/90'
    : 'bg-slate-50 dark:bg-slate-950/75 border-slate-200 dark:border-slate-800';
  const mutedText = isDarkSurface ? 'text-slate-400' : 'text-slate-600 dark:text-slate-400';
  const headingText = isDarkSurface ? 'text-white' : 'text-slate-900 dark:text-white';

  if (loading) {
    return (
      <section id="release-center" className="space-y-6 animate-pulse">
        <div className={`h-48 rounded-2xl border ${cardSurface}`} />
        <div className={`h-40 rounded-2xl border ${cardSurface}`} />
      </section>
    );
  }

  const appManifest = bundle?.appManifest || null;
  const websiteManifest = bundle?.websiteManifest || null;

  const latestApp: AppReleaseEntry | undefined =
    appManifest?.releases.find((r) => r.isLatest) || appManifest?.releases[0];
  const previousApps: AppReleaseEntry[] = appManifest
    ? appManifest.releases.filter((r) => r.version !== latestApp?.version)
    : [];
  const visiblePreviousApps = showAllAppVersions ? previousApps : previousApps.slice(0, 3);

  const websiteReleases: WebsiteReleaseEntry[] = websiteManifest?.releases || [];
  const latestDownloadHref = latestApp
    ? resolveHttpsDownloadUrl(
        latestApp.downloadUrl,
        websiteManifest?.productionUrl || 'https://fin-pulse-bay.vercel.app'
      ) || latestApp.downloadUrl
    : null;

  return (
    <section
      id="release-center"
      aria-labelledby="finpulse-release-center-heading"
      className="space-y-8"
    >
      {/* Section Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="space-y-1.5">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-blue-500/10 border border-blue-500/25 text-xs font-semibold text-blue-400">
            <Sparkles className="w-3.5 h-3.5" />
            <span>Official App Distribution &amp; Version Archive</span>
          </div>
          <h2
            id="finpulse-release-center-heading"
            className={`font-display text-2xl font-bold tracking-tight ${headingText}`}
          >
            FinPulse Releases &amp; Version History
          </h2>
          <p className={`text-sm max-w-2xl ${mutedText}`}>
            Download signed production Android releases over HTTPS, verify APK checksums, or inspect preserved historical snapshots of the FinPulse web platform.
          </p>
        </div>

        {appManifest && (
          <div className="flex items-center gap-2 text-xs font-mono shrink-0">
            <span className="px-2.5 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-emerald-400 font-semibold">
              Android v{appManifest.latestVersion}
            </span>
            {websiteManifest && (
              <span className="px-2.5 py-1 rounded-lg bg-indigo-500/10 border border-indigo-500/25 text-indigo-400 font-semibold">
                Web v{websiteManifest.currentVersion}
              </span>
            )}
          </div>
        )}
      </div>

      {/* Manifest validation or load warning */}
      {bundle && bundle.validationErrors.length > 0 && (
        <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs flex items-start gap-3">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
          <div className="space-y-1">
            <p className="font-semibold">Release Manifest Verification Notice</p>
            <ul className="list-disc list-inside space-y-0.5 text-amber-200/80">
              {bundle.validationErrors.map((err, i) => (
                <li key={i}>{err}</li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {/* 1. LATEST ANDROID APP DOWNLOAD CARD */}
      {latestApp && appManifest ? (
        <article
          id="app-download"
          className={`rounded-2xl border p-6 shadow-xl transition-colors ${cardSurface}`}
        >
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6 pb-6 border-b border-slate-800/40 dark:border-slate-800">
            <div className="flex items-start gap-4">
              <BrandMark size="lg" />
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className={`font-display text-lg font-bold ${headingText}`}>
                    {appManifest.appName} for Android
                  </h3>
                  <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-[11px] font-bold text-emerald-400">
                    Latest Stable · v{latestApp.version}
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-blue-500/15 border border-blue-500/30 text-[11px] font-mono font-semibold text-blue-400">
                    Build {latestApp.buildNumber}
                  </span>
                </div>
                <p className={`text-xs ${mutedText}`}>
                  Package ID <code className="font-mono text-blue-400">{appManifest.packageId}</code> · Signed release APK verified via HTTPS
                </p>
              </div>
            </div>

            {/* Primary Download CTA */}
            <div className="flex flex-wrap items-center gap-3 shrink-0">
              {latestApp.apkAvailable && latestDownloadHref ? (
                <a
                  href={latestApp.downloadUrl || latestDownloadHref}
                  download={latestApp.fileName || undefined}
                  className="inline-flex items-center justify-center gap-2.5 min-h-[44px] px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-semibold text-sm shadow-lg shadow-blue-600/25 transition-all"
                >
                  <Download className="w-4 h-4" />
                  <span>Download APK (v{latestApp.version})</span>
                </a>
              ) : (
                <span className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-800 text-slate-300 text-xs font-medium">
                  APK Unavailable
                </span>
              )}

              {latestApp.githubReleaseUrl && (
                <a
                  href={latestApp.githubReleaseUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={`inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 py-2.5 rounded-xl border text-xs font-semibold transition-colors ${innerSurface} hover:border-blue-500/40`}
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>Release Notes</span>
                </a>
              )}
            </div>
          </div>

          {/* Release Specs Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 py-5">
            <div className={`p-3.5 rounded-xl border ${innerSurface}`}>
              <div className={`flex items-center gap-1.5 text-[11px] font-medium ${mutedText}`}>
                <Calendar className="w-3.5 h-3.5 text-blue-400" />
                <span>Release Date</span>
              </div>
              <p className={`mt-1 text-sm font-mono font-bold ${headingText}`}>
                {latestApp.releaseDate}
              </p>
            </div>

            <div className={`p-3.5 rounded-xl border ${innerSurface}`}>
              <div className={`flex items-center gap-1.5 text-[11px] font-medium ${mutedText}`}>
                <HardDrive className="w-3.5 h-3.5 text-emerald-400" />
                <span>APK File Size</span>
              </div>
              <p className={`mt-1 text-sm font-mono font-bold ${headingText}`}>
                {latestApp.apkSizeFormatted}
              </p>
            </div>

            <div className={`p-3.5 rounded-xl border ${innerSurface}`}>
              <div className={`flex items-center gap-1.5 text-[11px] font-medium ${mutedText}`}>
                <Smartphone className="w-3.5 h-3.5 text-indigo-400" />
                <span>Min Android</span>
              </div>
              <p className={`mt-1 text-sm font-mono font-bold ${headingText}`}>
                {latestApp.minAndroidVersion}
              </p>
            </div>

            <div className={`p-3.5 rounded-xl border ${innerSurface}`}>
              <div className={`flex items-center gap-1.5 text-[11px] font-medium ${mutedText}`}>
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                <span>Signature</span>
              </div>
              <p className="mt-1 text-sm font-semibold text-emerald-400 flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>{latestApp.signed ? 'Release Signed' : 'Unsigned'}</span>
              </p>
            </div>
          </div>

          {/* Web/PWA Download Compatibility Note */}
          <div className={`mb-4 p-3 rounded-xl border text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${innerSurface}`}>
            <span className={mutedText}>
              <strong className={headingText}>Android Auto-Update Ready:</strong> FinPulse Android v{latestApp.version} (Build {latestApp.buildNumber}) supports verified in-app updates. From a desktop or mobile web browser, click Download APK to save the signed installer safely over HTTPS without automatic browser installation.
            </span>
          </div>

          {/* Release Notes & SHA-256 Checksum */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 pt-2">
            <div className="lg:col-span-8 space-y-2.5">
              <h4 className={`text-xs font-bold uppercase tracking-wider ${mutedText}`}>
                What&apos;s New in v{latestApp.version}
              </h4>
              <ul className="space-y-1.5">
                {latestApp.releaseNotes.map((note, idx) => (
                  <li key={idx} className="flex items-start gap-2 text-xs leading-relaxed">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                    <span>{note}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className={`lg:col-span-4 p-4 rounded-xl border space-y-2 ${innerSurface}`}>
              <div className="flex items-center justify-between gap-2">
                <span className={`text-[11px] font-semibold uppercase tracking-wider ${mutedText}`}>
                  APK Integrity (SHA-256)
                </span>
                {latestApp.sha256 && (
                  <button
                    type="button"
                    onClick={() => handleCopySha(latestApp.sha256!)}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-400 hover:text-blue-300 cursor-pointer"
                  >
                    {copiedSha === latestApp.sha256 ? (
                      <>
                        <Check className="w-3 h-3 text-emerald-400" />
                        <span className="text-emerald-400">Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" />
                        <span>Copy</span>
                      </>
                    )}
                  </button>
                )}
              </div>
              <p className="font-mono text-[11px] break-all text-slate-400 leading-relaxed">
                {latestApp.sha256 || 'Checksum pending build verification'}
              </p>
              {latestApp.fileName && (
                <p className="text-[11px] font-mono text-slate-500 pt-1">
                  File: {latestApp.fileName}
                </p>
              )}
            </div>
          </div>
        </article>
      ) : null}

      {/* 2. TWO-COLUMN HISTORY: PREVIOUS APP RELEASES + WEBSITE VERSION HISTORY */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Previous App Versions */}
        <article
          id="release-history"
          className={`rounded-2xl border p-6 space-y-4 ${cardSurface}`}
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-blue-500/15 border border-blue-500/25 flex items-center justify-center text-blue-400">
                <History className="w-4 h-4" />
              </div>
              <div>
                <h3 className={`font-display text-base font-bold ${headingText}`}>
                  Previous Android Releases
                </h3>
                <p className={`text-xs ${mutedText}`}>
                  Immutable versioned APK archive · Zero overwrites
                </p>
              </div>
            </div>
            <span className={`text-xs font-mono ${mutedText}`}>
              {appManifest?.releases.length ?? 0} total
            </span>
          </div>

          {previousApps.length === 0 ? (
            <div className={`p-4 rounded-xl border text-xs ${innerSurface} ${mutedText}`}>
              No earlier APK versions archived yet. Future releases preserve v{latestApp?.version} as a permanent downloadable entry automatically.
            </div>
          ) : (
            <div className="space-y-3">
              {visiblePreviousApps.map((rel) => (
                <div
                  key={rel.version}
                  className={`p-4 rounded-xl border space-y-2.5 ${innerSurface}`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className={`font-mono font-bold text-sm ${headingText}`}>
                        v{rel.version}
                      </span>
                      <span className="px-2 py-0.5 rounded-full bg-slate-800 border border-slate-700 text-[10px] font-mono text-slate-300">
                        Build {rel.buildNumber}
                      </span>
                      <span className="px-2 py-0.5 rounded-full bg-slate-800/80 text-[10px] font-semibold uppercase text-slate-400">
                        {rel.channel}
                      </span>
                    </div>
                    <span className={`text-xs font-mono ${mutedText}`}>
                      {rel.releaseDate}
                    </span>
                  </div>

                  <ul className={`space-y-1 text-xs ${mutedText}`}>
                    {rel.releaseNotes.map((note, idx) => (
                      <li key={idx} className="flex items-start gap-1.5">
                        <span className="text-blue-400 mt-0.5">•</span>
                        <span>{note}</span>
                      </li>
                    ))}
                  </ul>

                  <div className="flex items-center justify-between gap-2 pt-1">
                    {rel.apkAvailable && rel.downloadUrl ? (
                      <a
                        href={rel.downloadUrl}
                        download={rel.fileName || undefined}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600/15 hover:bg-blue-600/25 border border-blue-500/30 text-blue-400 text-xs font-semibold transition-colors"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Download {rel.fileName} ({rel.apkSizeFormatted})</span>
                      </a>
                    ) : (
                      <span className={`text-[11px] italic ${mutedText}`}>
                        Pre-APK web/TWA release milestone (no standalone APK binary)
                      </span>
                    )}
                  </div>
                </div>
              ))}

              {previousApps.length > 3 && (
                <button
                  type="button"
                  onClick={() => setShowAllAppVersions((prev) => !prev)}
                  className="w-full py-2.5 rounded-xl border border-slate-800 text-xs font-semibold text-blue-400 hover:bg-slate-800/40 flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  {showAllAppVersions ? (
                    <>
                      <ChevronUp className="w-4 h-4" />
                      <span>Show Fewer Releases</span>
                    </>
                  ) : (
                    <>
                      <ChevronDown className="w-4 h-4" />
                      <span>View All {previousApps.length} Previous Releases</span>
                    </>
                  )}
                </button>
              )}
            </div>
          )}
        </article>

        {/* Website Version History */}
        <article
          id="website-history"
          className={`rounded-2xl border p-6 space-y-4 ${cardSurface}`}
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-indigo-500/15 border border-indigo-500/25 flex items-center justify-center text-indigo-400">
                <Layers className="w-4 h-4" />
              </div>
              <div>
                <h3 className={`font-display text-base font-bold ${headingText}`}>
                  Website Version History
                </h3>
                <p className={`text-xs ${mutedText}`}>
                  Live production vs. read-only historical archive snapshots
                </p>
              </div>
            </div>
            <span className={`text-xs font-mono ${mutedText}`}>
              {websiteReleases.length} version{websiteReleases.length === 1 ? '' : 's'}
            </span>
          </div>

          <div className="space-y-3">
            {websiteReleases.map((site) => {
              const isCurrent = site.status === 'current';
              return (
                <div
                  key={site.version}
                  className={`p-4 rounded-xl border space-y-2.5 ${innerSurface}`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`font-mono font-bold text-sm ${headingText}`}>
                        v{site.version}
                      </span>
                      {isCurrent ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-[10px] font-bold uppercase text-emerald-400">
                          <Globe className="w-2.5 h-2.5" />
                          Current Production
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-[10px] font-bold uppercase text-amber-400">
                          <Archive className="w-2.5 h-2.5" />
                          Historical Archive
                        </span>
                      )}
                    </div>
                    <span className={`text-xs font-mono ${mutedText}`}>
                      {site.releaseDate}
                    </span>
                  </div>

                  <ul className={`space-y-1 text-xs ${mutedText}`}>
                    {site.changelog.map((line, idx) => (
                      <li key={idx} className="flex items-start gap-1.5">
                        <span className="text-indigo-400 mt-0.5">•</span>
                        <span>{line}</span>
                      </li>
                    ))}
                  </ul>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <span className="text-[11px] font-mono text-slate-500">
                      Commit {site.gitCommit.slice(0, 7)}
                      {site.archivePath ? ` · ${site.archivePath}` : ' · /'}
                    </span>

                    {isCurrent ? (
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-400">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Active Deployment</span>
                      </span>
                    ) : (
                      <a
                        href={site.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-300 text-xs font-semibold transition-colors"
                      >
                        <FileArchive className="w-3.5 h-3.5" />
                        <span>Open Archived Snapshot</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </article>
      </div>
    </section>
  );
};
