import React from 'react';
import { Bell, RefreshCw, ShieldCheck, WifiOff } from 'lucide-react';

interface MobileHeaderProps {
  greeting: string;
  subtitle: string;
  unreadCount: number;
  isSyncing?: boolean;
  hasSyncIssue?: boolean;
  onRefresh: () => void;
  onOpenNotifications: () => void;
}

export const MobileHeader: React.FC<MobileHeaderProps> = ({
  greeting,
  subtitle,
  unreadCount,
  isSyncing = false,
  hasSyncIssue = false,
  onRefresh,
  onOpenNotifications,
}) => {
  return (
    <header className="sticky top-0 z-30 bg-[#090D16]/90 backdrop-blur-xl border-b border-slate-800/60 mobile-safe-top">
      <div className="max-w-md mx-auto px-4 pb-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-indigo-500 via-blue-600 to-indigo-700 flex items-center justify-center shadow-lg shadow-indigo-950/60 ring-1 ring-white/15 shrink-0">
            <span className="font-display font-extrabold text-sm tracking-tight text-white">FP</span>
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="font-display font-bold text-base text-white tracking-tight">FinPulse</span>
              {hasSyncIssue ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-400/25 text-[10px] font-semibold text-amber-300">
                  <WifiOff className="w-2.5 h-2.5" />
                  Partial Sync
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/25 text-[10px] font-semibold text-emerald-300">
                  <ShieldCheck className="w-2.5 h-2.5" />
                  {isSyncing ? 'Syncing' : 'Live'}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400 truncate mt-0.5">
              {greeting} · {subtitle}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onRefresh}
            disabled={isSyncing}
            aria-label="Refresh financial data"
            className="w-10 h-10 rounded-2xl bg-slate-900/90 border border-slate-800 flex items-center justify-center text-slate-200 hover:bg-slate-800 active:scale-95 disabled:opacity-60 transition-all cursor-pointer"
          >
            <RefreshCw className={`w-[17px] h-[17px] ${isSyncing ? 'animate-spin text-indigo-400' : ''}`} />
          </button>

          <button
            type="button"
            onClick={onOpenNotifications}
            aria-label="Open Notifications"
            className="relative w-10 h-10 rounded-2xl bg-slate-900/90 border border-slate-800 flex items-center justify-center text-slate-200 hover:bg-slate-800 active:scale-95 transition-all cursor-pointer"
          >
            <Bell className="w-[18px] h-[18px]" />
            {unreadCount > 0 && (
              <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-rose-500 text-white text-[10px] font-mono font-bold flex items-center justify-center ring-2 ring-[#090D16]">
                {unreadCount}
              </span>
            )}
          </button>
        </div>
      </div>
    </header>
  );
};
