import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  RefreshCw,
  ShieldAlert,
  Trash2,
  WifiOff,
} from 'lucide-react';
import type { PendingSyncOperation, SyncStatusDescriptor } from '../services/offline/syncEngine';

interface SyncStatusBannerProps {
  status: SyncStatusDescriptor;
  pendingOperations: PendingSyncOperation[];
  onRetrySync: () => void;
  onResolveConflict?: (operationId: string, action: 'retry' | 'discard') => void;
  darkSurface?: boolean;
}

export const SyncStatusBanner: React.FC<SyncStatusBannerProps> = ({
  status,
  pendingOperations,
  onRetrySync,
  onResolveConflict,
  darkSurface = false,
}) => {
  const [showDetails, setShowDetails] = useState(false);

  const conflicts = pendingOperations.filter((op) => op.status === 'conflict');
  const activeOps = pendingOperations;

  // Hide completely when online and completely caught up
  if (
    status.code === 'online' &&
    status.pendingCount === 0 &&
    status.conflictCount === 0 &&
    !status.lastError
  ) {
    return null;
  }

  const isAuthAlert = status.code === 'auth_required' || status.code === 'session_expired';
  const isCompleted = status.code === 'sync_completed';
  const hasConflicts = status.conflictCount > 0 || conflicts.length > 0;

  let containerCls = darkSurface
    ? 'bg-slate-900/95 border-amber-500/35 text-amber-100'
    : 'bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-500/35 text-amber-950 dark:text-amber-100';
  let Icon = WifiOff;
  let iconCls = 'text-amber-500';

  if (isAuthAlert || hasConflicts) {
    containerCls = darkSurface
      ? 'bg-rose-950/60 border-rose-500/40 text-rose-100'
      : 'bg-rose-50 dark:bg-rose-950/40 border-rose-300 dark:border-rose-500/40 text-rose-950 dark:text-rose-100';
    Icon = isAuthAlert ? ShieldAlert : AlertTriangle;
    iconCls = 'text-rose-500';
  } else if (status.code === 'syncing') {
    containerCls = darkSurface
      ? 'bg-indigo-950/60 border-indigo-500/35 text-indigo-100'
      : 'bg-indigo-50 dark:bg-indigo-950/40 border-indigo-300 dark:border-indigo-500/35 text-indigo-950 dark:text-indigo-100';
    Icon = RefreshCw;
    iconCls = 'text-indigo-500 animate-spin';
  } else if (status.code === 'sync_pending') {
    containerCls = darkSurface
      ? 'bg-slate-900/95 border-sky-500/35 text-sky-100'
      : 'bg-sky-50 dark:bg-sky-950/40 border-sky-300 dark:border-sky-500/35 text-sky-950 dark:text-sky-100';
    Icon = Clock;
    iconCls = 'text-sky-500';
  } else if (isCompleted) {
    containerCls = darkSurface
      ? 'bg-emerald-950/50 border-emerald-500/35 text-emerald-100'
      : 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-500/35 text-emerald-950 dark:text-emerald-100';
    Icon = CheckCircle2;
    iconCls = 'text-emerald-500';
  }

  const subText =
    activeOps.length > 0
      ? `${activeOps.length} pending change${activeOps.length === 1 ? '' : 's'} stored safely${
          hasConflicts ? ` · ${conflicts.length} conflict` : ''
        }`
      : status.code === 'offline_session'
      ? 'Showing saved encrypted records. Changes will sync automatically once connected.'
      : isCompleted
      ? 'All offline financial records are synchronized.'
      : status.lastError || '';

  return (
    <section
      role={isAuthAlert || hasConflicts ? 'alert' : 'status'}
      aria-live={isAuthAlert || hasConflicts ? 'assertive' : 'polite'}
      data-testid="sync-status-banner"
      className={`rounded-2xl border px-3.5 py-2.5 text-xs transition-all ${containerCls}`}
    >
      <div className="flex items-center justify-between gap-2.5 flex-wrap">
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <Icon className={`w-4 h-4 shrink-0 ${iconCls}`} aria-hidden="true" />
          <div className="min-w-0">
            <p className="font-semibold leading-tight truncate">{status.label}</p>
            {subText && (
              <p className="text-[11px] opacity-80 leading-snug truncate mt-0.5">{subText}</p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {activeOps.length > 0 && (
            <button
              type="button"
              onClick={() => setShowDetails((v) => !v)}
              aria-expanded={showDetails}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-current/20 text-[11px] font-medium hover:bg-black/10 focus-visible:outline-2 focus-visible:outline-indigo-500 cursor-pointer"
            >
              <span>Queue ({activeOps.length})</span>
              {showDetails ? (
                <ChevronUp className="w-3 h-3" aria-hidden="true" />
              ) : (
                <ChevronDown className="w-3 h-3" aria-hidden="true" />
              )}
            </button>
          )}

          {!isCompleted && (
            <button
              type="button"
              onClick={onRetrySync}
              disabled={status.isSyncing}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white text-[11px] font-semibold focus-visible:outline-2 focus-visible:outline-indigo-400 cursor-pointer"
            >
              <RefreshCw
                className={`w-3 h-3 ${status.isSyncing ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>{status.isSyncing ? 'Synchronizing...' : 'Retry Synchronization'}</span>
            </button>
          )}
        </div>
      </div>

      {showDetails && activeOps.length > 0 && (
        <div className="mt-2.5 pt-2.5 border-t border-current/15 space-y-2 max-h-48 overflow-y-auto">
          {activeOps.map((op) => (
            <div
              key={op.operationId}
              className="rounded-xl bg-black/15 px-3 py-2 flex items-center justify-between gap-2 text-[11px]"
            >
              <div className="min-w-0">
                <p className="font-medium truncate capitalize">
                  {op.entityType.replace(/_/g, ' ')} · {op.action.replace(/_/g, ' ')}
                </p>
                <p className="text-[10px] opacity-75 truncate">
                  Status: <span className="font-semibold uppercase">{op.status}</span>
                  {op.lastError ? ` — ${op.lastError}` : ''}
                </p>
              </div>
              {op.status === 'conflict' && onResolveConflict && (
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => onResolveConflict(op.operationId, 'retry')}
                    className="px-2 py-1 rounded-lg bg-indigo-600 text-white text-[10px] font-semibold cursor-pointer"
                  >
                    Force Retry
                  </button>
                  <button
                    type="button"
                    onClick={() => onResolveConflict(op.operationId, 'discard')}
                    aria-label="Discard conflicting operation"
                    className="p-1 rounded-lg bg-rose-600/80 text-white cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" aria-hidden="true" />
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
};
