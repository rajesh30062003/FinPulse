import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  BellOff,
  BellRing,
  Calendar,
  CheckCheck,
  ChevronRight,
  Clock,
  Info,
  PieChart,
  RefreshCw,
  TrendingUp,
} from 'lucide-react';
import type { INotification } from '../types';
import {
  mobileNotificationService,
  type NotificationPermissionState,
} from '../services/mobileNotificationService';
import { formatRelativeTimestamp } from '../utils/formatters';
import { MobileBottomSheet, MobileFeedbackBanner } from './MobileFormFields';
import { MobileEmptyState, MobileErrorBanner } from './MobileStateViews';

interface NotificationsSheetProps {
  isOpen: boolean;
  notifications: INotification[];
  unreadCount: number;
  error?: string;
  onRetry: () => void;
  onClose: () => void;
  onMarkRead: (id: string) => void;
  onMarkAllRead: () => void;
  onDismissNotification?: (id: string) => void;
  onRemindLaterNotification?: (id: string) => void;
  onCheckReminders?: () => Promise<void>;
  onNavigateNotification?: (notif: INotification) => void;
}

export const NotificationsSheet: React.FC<NotificationsSheetProps> = ({
  isOpen,
  notifications,
  unreadCount,
  error,
  onRetry,
  onClose,
  onMarkRead,
  onMarkAllRead,
  onDismissNotification,
  onRemindLaterNotification,
  onCheckReminders,
  onNavigateNotification,
}) => {
  const [checking, setChecking] = useState(false);
  const [permStatus, setPermStatus] = useState<NotificationPermissionState>('prompt');
  const [permBusy, setPermBusy] = useState(false);
  const [checkFeedback, setCheckFeedback] = useState<{
    type: 'error' | 'success';
    message: string;
  } | null>(null);

  const refreshPermissionStatus = useCallback(async () => {
    const status = await mobileNotificationService.getPermissionStatus();
    setPermStatus(status);
  }, []);

  useEffect(() => {
    if (!isOpen) {
      setCheckFeedback(null);
    } else {
      void refreshPermissionStatus();
    }
  }, [isOpen, refreshPermissionStatus]);

  const handleEnableNotifications = async () => {
    if (permBusy) return;
    setPermBusy(true);
    setCheckFeedback(null);
    try {
      const next = await mobileNotificationService.requestPermissionExplicit();
      setPermStatus(next);
      if (next === 'granted') {
        setCheckFeedback({
          type: 'success',
          message: 'Device notifications enabled. FinPulse can now deliver alerts.',
        });
      } else if (next === 'denied') {
        setCheckFeedback({
          type: 'error',
          message:
            'Notification permission was denied. Enable it in Android Settings -> Apps -> FinPulse -> Notifications.',
        });
      }
    } finally {
      setPermBusy(false);
    }
  };

  const handleSendTest = async () => {
    if (permBusy) return;
    setPermBusy(true);
    setCheckFeedback(null);
    try {
      const res = await mobileNotificationService.sendTestNotification();
      setPermStatus(res.status);
      if (res.sent) {
        setCheckFeedback({
          type: 'success',
          message: 'Test notification dispatched to your device notification shade.',
        });
      } else {
        setCheckFeedback({
          type: 'error',
          message: 'Enable notification permission first to receive device alerts.',
        });
      }
    } finally {
      setPermBusy(false);
    }
  };

  const handleCheck = async () => {
    if (!onCheckReminders || checking) return;
    setCheckFeedback(null);
    try {
      setChecking(true);
      await onCheckReminders();
    } catch (err) {
      setCheckFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Unable to check reminders right now.',
      });
    } finally {
      setChecking(false);
    }
  };

  return (
    <MobileBottomSheet
      isOpen={isOpen}
      title="Alerts & Reminders"
      subtitle={
        unreadCount > 0
          ? `${unreadCount} unread alert${unreadCount === 1 ? '' : 's'}`
          : 'All caught up'
      }
      icon={
        <div className="w-8 h-8 rounded-xl bg-indigo-500/15 text-indigo-400 flex items-center justify-center">
          <Bell className="w-4 h-4" />
        </div>
      }
      headerAction={
        <div className="flex items-center gap-1.5">
          {onCheckReminders && (
            <button
              type="button"
              onClick={() => void handleCheck()}
              disabled={checking}
              aria-label="Check reminders"
              className="w-8 h-8 rounded-xl bg-slate-800 text-slate-300 hover:text-white flex items-center justify-center cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} />
            </button>
          )}
          {unreadCount > 0 && (
            <button
              type="button"
              onClick={onMarkAllRead}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-800 text-[11px] font-medium text-indigo-300 hover:bg-slate-700 cursor-pointer"
            >
              <CheckCheck className="w-3.5 h-3.5" />
              Mark read
            </button>
          )}
        </div>
      }
      onClose={onClose}
    >
      {checkFeedback && (
        <MobileFeedbackBanner
          type={checkFeedback.type}
          message={checkFeedback.message}
          onDismiss={() => setCheckFeedback(null)}
        />
      )}

      {/* Device Notification Permission Status Card */}
      <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-3.5 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            {permStatus === 'granted' ? (
              <BellRing className="w-4 h-4 text-emerald-400 shrink-0" />
            ) : (
              <BellOff className="w-4 h-4 text-amber-400 shrink-0" />
            )}
            <div className="min-w-0">
              <p className="text-xs font-semibold text-white">Device Notification Permission</p>
              <p className="text-[10px] text-slate-400">
                {permStatus === 'granted'
                  ? 'Active · Local alerts & reminders enabled'
                  : permStatus === 'denied'
                  ? 'Blocked in Android Settings'
                  : permStatus === 'unsupported'
                  ? 'Browser preview mode (Android device required for native alerts)'
                  : 'Permission required for Android 13+ alerts'}
              </p>
            </div>
          </div>

          <span
            className={`px-2 py-0.5 rounded-full text-[10px] font-semibold shrink-0 ${
              permStatus === 'granted'
                ? 'bg-emerald-500/15 text-emerald-300'
                : permStatus === 'denied'
                ? 'bg-rose-500/15 text-rose-300'
                : 'bg-amber-500/15 text-amber-300'
            }`}
          >
            {permStatus === 'granted'
              ? 'Enabled'
              : permStatus === 'denied'
              ? 'Denied'
              : permStatus === 'unsupported'
              ? 'Web'
              : 'Required'}
          </span>
        </div>

        {permStatus === 'denied' && (
          <div className="rounded-xl bg-rose-950/35 border border-rose-500/30 p-2.5 text-[11px] text-rose-200 leading-relaxed space-y-2">
            <p>
              To receive transaction, budget, bill, and FD alerts, open{' '}
              <strong>Android Settings &gt; Apps &gt; FinPulse &gt; Notifications</strong> and turn on{' '}
              <strong>Allow notifications</strong>.
            </p>
            <button
              type="button"
              onClick={() => void refreshPermissionStatus()}
              className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-white cursor-pointer"
            >
              Recheck Permission Status
            </button>
          </div>
        )}

        {(permStatus === 'prompt' || permStatus === 'prompt-with-rationale') && (
          <button
            type="button"
            disabled={permBusy}
            onClick={() => void handleEnableNotifications()}
            className="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
          >
            {permBusy ? 'Requesting Permission...' : 'Allow Device Notifications'}
          </button>
        )}

        {permStatus === 'granted' && (
          <div className="flex items-center justify-end">
            <button
              type="button"
              disabled={permBusy}
              onClick={() => void handleSendTest()}
              className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-[11px] font-semibold text-indigo-300 cursor-pointer"
            >
              {permBusy ? 'Sending...' : 'Send Test Notification'}
            </button>
          </div>
        )}
      </div>

      {error && <MobileErrorBanner message={error} onRetry={onRetry} />}

      {notifications.length === 0 && !error ? (
        <MobileEmptyState
          icon={Bell}
          title="No active alerts"
          description="All financial commitments are clear. Reminders for card due dates, FD maturities, and low balances will appear here."
        />
      ) : (
        <div className="space-y-2.5">
          {notifications.map((item) => {
            const Icon =
              item.type === 'bill_reminder'
                ? Clock
                : item.type === 'fd_maturity'
                ? Calendar
                : item.type === 'investment_sip'
                ? TrendingUp
                : item.type === 'budget_exceeded'
                ? PieChart
                : item.type === 'low_balance'
                ? AlertTriangle
                : Info;

            const iconTone =
              item.type === 'bill_reminder' || item.type === 'budget_exceeded'
                ? 'bg-rose-500/15 text-rose-400'
                : item.type === 'fd_maturity'
                ? 'bg-sky-500/15 text-sky-400'
                : item.type === 'investment_sip'
                ? 'bg-indigo-500/15 text-indigo-400'
                : item.type === 'low_balance'
                ? 'bg-amber-500/15 text-amber-400'
                : 'bg-emerald-500/15 text-emerald-400';

            const unread = !item.isRead;

            return (
              <div
                key={item.id}
                onClick={() => {
                  if (unread) onMarkRead(item.id);
                  if (onNavigateNotification) {
                    onNavigateNotification(item);
                  }
                }}
                className={`p-3.5 rounded-2xl border transition-colors flex items-start gap-3 cursor-pointer ${
                  unread
                    ? 'bg-slate-900/90 border-indigo-500/30 hover:border-indigo-400/50'
                    : 'bg-slate-900/50 border-slate-800/80 opacity-85 hover:opacity-100'
                }`}
              >
                <div
                  className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${iconTone}`}
                >
                  <Icon className="w-4 h-4" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold text-white truncate">{item.title}</h3>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {unread && <span className="w-2 h-2 rounded-full bg-indigo-400" />}
                      <ChevronRight className="w-3.5 h-3.5 text-slate-500" />
                    </div>
                  </div>
                  <p className="text-xs text-slate-400 mt-1 leading-relaxed">{item.message}</p>
                  {item.type === 'investment_sip' && (
                    <div
                      className="flex items-center gap-2 mt-2"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {onNavigateNotification && (
                        <button
                          type="button"
                          onClick={() => onNavigateNotification(item)}
                          className="px-2.5 py-1 rounded-lg bg-indigo-600 text-white text-[10px] font-semibold cursor-pointer"
                        >
                          Pay Now
                        </button>
                      )}
                      {onRemindLaterNotification && (
                        <button
                          type="button"
                          onClick={() => onRemindLaterNotification(item.id)}
                          className="px-2.5 py-1 rounded-lg bg-slate-800 text-slate-300 text-[10px] font-semibold cursor-pointer"
                        >
                          Later
                        </button>
                      )}
                      {onDismissNotification && (
                        <button
                          type="button"
                          onClick={() => onDismissNotification(item.id)}
                          className="px-2.5 py-1 rounded-lg bg-slate-800 text-slate-400 text-[10px] font-semibold cursor-pointer"
                        >
                          Dismiss
                        </button>
                      )}
                    </div>
                  )}
                  <span className="text-[10px] font-mono text-slate-500 mt-1.5 block">
                    {formatRelativeTimestamp(item.createdAt)}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </MobileBottomSheet>
  );
};
