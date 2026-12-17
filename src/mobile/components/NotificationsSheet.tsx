import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Calendar,
  CheckCheck,
  ChevronRight,
  Clock,
  Info,
  PieChart,
  RefreshCw,
} from 'lucide-react';
import type { INotification } from '../types';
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
  onCheckReminders,
  onNavigateNotification,
}) => {
  const [checking, setChecking] = useState(false);
  const [checkFeedback, setCheckFeedback] = useState<{
    type: 'error' | 'success';
    message: string;
  } | null>(null);

  useEffect(() => {
    if (!isOpen) {
      setCheckFeedback(null);
    }
  }, [isOpen]);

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
