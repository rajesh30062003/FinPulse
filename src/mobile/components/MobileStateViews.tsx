import React, { useRef, useState } from 'react';
import { AlertTriangle, Inbox, RefreshCw } from 'lucide-react';

interface MobileErrorBannerProps {
  message: string;
  onRetry: () => void;
  isRetrying?: boolean;
}

export const MobileErrorBanner: React.FC<MobileErrorBannerProps> = ({
  message,
  onRetry,
  isRetrying = false,
}) => (
  <div
    role="alert"
    className="rounded-2xl bg-rose-950/40 border border-rose-500/30 p-3.5 flex items-start justify-between gap-3"
  >
    <div className="flex items-start gap-2.5 min-w-0">
      <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
      <p className="text-xs text-rose-200 leading-relaxed">{message}</p>
    </div>
    <button
      type="button"
      onClick={onRetry}
      disabled={isRetrying}
      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 disabled:opacity-60 border border-rose-400/30 text-rose-100 text-xs font-semibold shrink-0 cursor-pointer"
    >
      <RefreshCw className={`w-3.5 h-3.5 ${isRetrying ? 'animate-spin' : ''}`} />
      <span>{isRetrying ? 'Retrying' : 'Retry'}</span>
    </button>
  </div>
);

interface MobileEmptyStateProps {
  title: string;
  description: string;
  icon?: React.ComponentType<{ className?: string }>;
  actionLabel?: string;
  onAction?: () => void;
}

export const MobileEmptyState: React.FC<MobileEmptyStateProps> = ({
  title,
  description,
  icon: Icon = Inbox,
  actionLabel,
  onAction,
}) => (
  <div className="rounded-3xl bg-[#111827]/75 border border-slate-800/80 p-7 text-center space-y-2.5">
    <div className="w-11 h-11 rounded-2xl bg-slate-800/90 text-slate-400 flex items-center justify-center mx-auto">
      <Icon className="w-5 h-5" />
    </div>
    <h3 className="font-display font-semibold text-sm text-white">{title}</h3>
    <p className="text-xs text-slate-400 max-w-xs mx-auto leading-relaxed">{description}</p>
    {actionLabel && onAction && (
      <button
        type="button"
        onClick={onAction}
        className="mt-1 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold cursor-pointer"
      >
        {actionLabel}
      </button>
    )}
  </div>
);

export const MobileCardSkeleton: React.FC<{ heightClass?: string }> = ({
  heightClass = 'h-28',
}) => (
  <div
    className={`rounded-3xl bg-[#111827]/90 border border-slate-800/80 animate-pulse ${heightClass}`}
  />
);

export const MobileHomeSkeleton: React.FC = () => (
  <div className="space-y-5 animate-pulse" aria-label="Loading dashboard">
    <div className="h-48 rounded-3xl bg-[#111827]/90 border border-slate-800/80" />
    <div className="grid grid-cols-2 gap-3">
      <div className="h-24 rounded-2xl bg-[#111827]/90 border border-slate-800/80" />
      <div className="h-24 rounded-2xl bg-[#111827]/90 border border-slate-800/80" />
    </div>
    <div className="h-40 rounded-3xl bg-[#111827]/90 border border-slate-800/80" />
    <div className="h-56 rounded-3xl bg-[#111827]/90 border border-slate-800/80" />
  </div>
);

export const MobileListSkeleton: React.FC<{ count?: number }> = ({ count = 5 }) => (
  <div className="space-y-3 animate-pulse" aria-label="Loading items">
    {Array.from({ length: count }, (_, idx) => (
      <div
        key={idx}
        className="h-20 rounded-2xl bg-[#111827]/90 border border-slate-800/80"
      />
    ))}
  </div>
);

interface PullToRefreshShellProps {
  onRefresh: () => Promise<void>;
  isRefreshing: boolean;
  children: React.ReactNode;
}

export const PullToRefreshShell: React.FC<PullToRefreshShellProps> = ({
  onRefresh,
  isRefreshing,
  children,
}) => {
  const startYRef = useRef<number | null>(null);
  const [pullDistance, setPullDistance] = useState(0);

  const THRESHOLD = 68;

  const handleTouchStart = (e: React.TouchEvent) => {
    if (typeof window !== 'undefined' && window.scrollY <= 2 && !isRefreshing) {
      startYRef.current = e.touches[0]?.clientY ?? null;
    } else {
      startYRef.current = null;
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (startYRef.current === null || isRefreshing) return;
    if (typeof window !== 'undefined' && window.scrollY > 2) {
      startYRef.current = null;
      setPullDistance(0);
      return;
    }
    const currentY = e.touches[0]?.clientY ?? startYRef.current;
    const delta = currentY - startYRef.current;
    if (delta > 0) {
      setPullDistance(Math.min(90, delta * 0.45));
    } else {
      setPullDistance(0);
    }
  };

  const handleTouchEnd = () => {
    if (pullDistance >= THRESHOLD && !isRefreshing) {
      void onRefresh();
    }
    startYRef.current = null;
    setPullDistance(0);
  };

  return (
    <div
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchEnd}
    >
      {(pullDistance > 12 || isRefreshing) && (
        <div className="flex items-center justify-center gap-2 pb-3 text-[11px] font-medium text-indigo-300">
          <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
          <span>
            {isRefreshing
              ? 'Syncing latest financial data...'
              : pullDistance >= THRESHOLD
              ? 'Release to refresh'
              : 'Pull down to refresh'}
          </span>
        </div>
      )}
      {children}
    </div>
  );
};
