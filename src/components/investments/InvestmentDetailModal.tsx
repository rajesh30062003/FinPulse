import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  BellOff,
  Calendar,
  CheckCircle2,
  Clock,
  CreditCard,
  History,
  Layers,
  Play,
  SkipForward,
  Sliders,
  X,
} from 'lucide-react';
import type { IBankAccount, ICreditCard, IInvestment, InvestmentScheduleItem } from '../../types';
import { api, formatINR } from '../../services/api';
import { formatDisplayDate, formatMonthYearLabel, getCurrentMonthYear, getLocalDateString } from '../../utils/dateUtils';
import {
  buildClientInvestmentSchedule,
  formatCalendarDate,
  formatDurationLabel,
  getDaysInCalendarMonth,
} from '../../utils/investmentSip';
import { InvestmentStatusBadge } from './InvestmentStatusBadge';

type DetailTab = 'overview' | 'schedule' | 'calendar' | 'history' | 'settings';

interface InvestmentDetailModalProps {
  investment: IInvestment | null;
  accounts: IBankAccount[];
  creditCards: ICreditCard[];
  onClose: () => void;
  onOpenPayNow: (inv: IInvestment, periodKey?: string, dueDate?: string) => void;
  onRefresh: () => Promise<void>;
  onFeedback: (msg: { type: 'success' | 'error'; message: string }) => void;
}

export const InvestmentDetailModal: React.FC<InvestmentDetailModalProps> = ({
  investment,
  accounts,
  creditCards,
  onClose,
  onOpenPayNow,
  onRefresh,
  onFeedback,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [activeTab, setActiveTab] = useState<DetailTab>('overview');
  const [scheduleFilter, setScheduleFilter] = useState<'all' | 'actionable' | 'paid' | 'skipped'>('all');
  const [calendarMonthYear, setCalendarMonthYear] = useState(getCurrentMonthYear());
  const [deferTarget, setDeferTarget] = useState<{ periodKey: string; dueDate: string } | null>(null);
  const [deferDate, setDeferDate] = useState('');
  const [deferNote, setDeferNote] = useState('');
  const [busy, setBusy] = useState(false);

  // Settings tab state (default payment method + independent notifications)
  const activeAccounts = useMemo(
    () => accounts.filter((a) => a.isActive !== false && a.status !== 'Closed'),
    [accounts]
  );
  const activeCards = useMemo(
    () => creditCards.filter((c) => c.isActive !== false && c.status !== 'Closed'),
    [creditCards]
  );
  const [defMethod, setDefMethod] = useState<'Bank Account' | 'Cash' | 'Credit Card'>('Bank Account');
  const [defSourceId, setDefSourceId] = useState('');
  const [defCardId, setDefCardId] = useState('');
  const [notifEnabled, setNotifEnabled] = useState(true);
  const [reminderDaysBefore, setReminderDaysBefore] = useState('0');
  const [payDay, setPayDay] = useState('5');

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (investment) {
      if (!dlg.open) dlg.showModal();
    } else if (dlg.open) {
      dlg.close();
    }
  }, [investment]);

  useEffect(() => {
    if (!investment) return;
    setActiveTab('overview');
    setScheduleFilter('all');
    setDeferTarget(null);
    const { summary } = buildClientInvestmentSchedule(investment);
    setCalendarMonthYear(summary.nextPeriodKey || getCurrentMonthYear());
    setDefMethod(investment.defaultPaymentMethod || 'Bank Account');
    setDefSourceId(investment.defaultSourceAccountId || activeAccounts[0]?.id || '');
    setDefCardId(investment.defaultCreditCardId || activeCards[0]?.id || '');
    setNotifEnabled(investment.notificationsEnabled !== false);
    setReminderDaysBefore(String(investment.reminderDaysBefore ?? 0));
    setPayDay(String(summary.paymentDayOfMonth || 5));
  }, [investment, activeAccounts, activeCards]);

  const computed = useMemo(() => {
    if (!investment) return null;
    return buildClientInvestmentSchedule(investment);
  }, [investment]);

  if (!investment || !computed) {
    return <dialog ref={dialogRef} className="hidden" />;
  }

  const { schedule, summary } = computed;
  const invested = Number(investment.investedAmountInPaise) || 0;
  const current = Number(investment.currentValueInPaise) || 0;
  const gain = current - invested;
  const retPct = invested > 0 ? ((gain / invested) * 100).toFixed(2) : '0.00';

  const filteredSchedule = schedule.filter((item) => {
    if (scheduleFilter === 'actionable') {
      return item.status === 'Overdue' || item.status === 'Due' || item.status === 'Deferred' || item.status === 'Upcoming';
    }
    if (scheduleFilter === 'paid') return item.status === 'Paid';
    if (scheduleFilter === 'skipped') return item.status === 'Skipped' || item.status === 'Deferred';
    return true;
  });

  const historyItems = schedule
    .filter((s) => s.status === 'Paid')
    .slice()
    .sort((a, b) => (b.paidDate || b.dueDate).localeCompare(a.paidDate || a.dueDate));

  const resolveAccountOrCardLabel = (item: InvestmentScheduleItem) => {
    if (item.paymentMethod === 'Credit Card' && item.creditCardId) {
      const card = creditCards.find((c) => c.id === item.creditCardId);
      return card ? `${card.cardName} (•••• ${card.lastFourDigits})` : 'Credit Card';
    }
    if (item.paymentMethod === 'Bank Account' && item.sourceAccountId) {
      const bank = accounts.find((a) => a.id === item.sourceAccountId);
      return bank ? `${bank.bankName} (${bank.accountNickname})` : 'Bank Account';
    }
    return item.paymentMethod || '—';
  };

  const handleSkip = async (item: InvestmentScheduleItem) => {
    try {
      setBusy(true);
      await api.skipOrDeferInvestment(investment.id, {
        periodKey: item.periodKey,
        dueDate: item.dueDate,
        action: 'skip',
      });
      await onRefresh();
      onFeedback({ type: 'success', message: `Skipped ${item.periodKey} contribution for "${investment.name}".` });
    } catch (err: any) {
      onFeedback({ type: 'error', message: err?.message || 'Failed to skip contribution.' });
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmDefer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deferTarget || !deferDate) return;
    try {
      setBusy(true);
      await api.skipOrDeferInvestment(investment.id, {
        periodKey: deferTarget.periodKey,
        dueDate: deferTarget.dueDate,
        action: 'defer',
        deferredToDate: deferDate,
        notes: deferNote.trim() || undefined,
      });
      setDeferTarget(null);
      setDeferDate('');
      setDeferNote('');
      await onRefresh();
      onFeedback({ type: 'success', message: `Deferred ${deferTarget.periodKey} contribution to ${deferDate}.` });
    } catch (err: any) {
      onFeedback({ type: 'error', message: err?.message || 'Failed to defer contribution.' });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setBusy(true);
      await api.updateInvestment(investment.id, {
        defaultPaymentMethod: defMethod,
        defaultSourceAccountId: defMethod === 'Bank Account' ? defSourceId || null : null,
        defaultCreditCardId: defMethod === 'Credit Card' ? defCardId || null : null,
        notificationsEnabled: notifEnabled,
        reminderDaysBefore: Math.max(0, Math.min(15, parseInt(reminderDaysBefore, 10) || 0)),
        paymentDayOfMonth: investment.isRecurring
          ? Math.min(31, Math.max(1, parseInt(payDay, 10) || summary.paymentDayOfMonth))
          : undefined,
      });
      await onRefresh();
      onFeedback({
        type: 'success',
        message: 'Future payment defaults and notification settings saved (historical records preserved).',
      });
    } catch (err: any) {
      onFeedback({ type: 'error', message: err?.message || 'Failed to update settings.' });
    } finally {
      setBusy(false);
    }
  };

  const handleReminderAction = async (action: 'dismiss' | 'remind_later') => {
    if (!summary.reminderPeriodKey && action === 'dismiss') return;
    try {
      setBusy(true);
      await api.updateInvestmentNotifications(investment.id, {
        action,
        periodKey: summary.reminderPeriodKey || undefined,
        snoozeHours: 24,
      });
      await onRefresh();
      onFeedback({
        type: 'success',
        message:
          action === 'dismiss'
            ? `Dismissed reminder for ${summary.reminderPeriodKey} (contribution remains unpaid until recorded).`
            : 'Reminder snoozed for 24 hours.',
      });
    } catch (err: any) {
      onFeedback({ type: 'error', message: err?.message || 'Failed to update reminder.' });
    } finally {
      setBusy(false);
    }
  };

  // Calendar Grid Builder for selected month
  const [calYear, calMonth] = calendarMonthYear.split('-').map(Number);
  const daysInCalMonth = getDaysInCalendarMonth(calYear, calMonth);
  const firstWeekday = new Date(Date.UTC(calYear, calMonth - 1, 1)).getUTCDay(); // 0=Sun
  const monthScheduleItems = schedule.filter((s) => (s.deferredToDate || s.dueDate).startsWith(calendarMonthYear));

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="inv-detail-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
      className="m-auto w-full max-w-4xl rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl p-0 text-slate-900 dark:text-slate-100 max-h-[92vh] overflow-hidden flex flex-col"
    >
      {/* Header */}
      <div className="p-5 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-50/70 dark:bg-slate-950/40">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 id="inv-detail-title" className="text-base font-bold text-slate-900 dark:text-white">
              {investment.name}
            </h1>
            <InvestmentStatusBadge status={summary.lifecycleStatus} />
            {summary.isContributionCompleted && summary.lifecycleStatus !== 'Contribution Completed' && (
              <InvestmentStatusBadge status="Contribution Completed" />
            )}
            {summary.nextPaymentStatus && summary.lifecycleStatus === 'Active' && (
              <InvestmentStatusBadge status={summary.nextPaymentStatus} />
            )}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            {investment.type} · {investment.riskLevel}
            {summary.isRecurring && ` · ${summary.frequency} SIP on day ${summary.paymentDayOfMonth}`}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onOpenPayNow(investment, summary.nextPeriodKey || undefined, summary.nextDueDate || undefined)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" />
            <span>Pay Now</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close investment details"
            className="p-2 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/60 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Navigation Tabs */}
      <div className="px-5 pt-3 border-b border-slate-200 dark:border-slate-800 flex items-center gap-1 overflow-x-auto">
        {(
          [
            { id: 'overview', label: 'Overview & Lifecycle', Icon: Layers },
            { id: 'schedule', label: `SIP Schedule (${schedule.length})`, Icon: Clock },
            { id: 'calendar', label: 'Payment Calendar', Icon: Calendar },
            { id: 'history', label: `History (${historyItems.length})`, Icon: History },
            { id: 'settings', label: 'Payment & Alerts', Icon: Sliders },
          ] as const
        ).map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => setActiveTab(id)}
            className={`px-3 py-2 text-xs font-semibold border-b-2 flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
              activeTab === id
                ? 'border-blue-600 text-blue-600 dark:text-blue-400'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <Icon className="w-3.5 h-3.5" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {/* Body */}
      <div className="p-5 overflow-y-auto space-y-5 flex-1 text-xs">
        {activeTab === 'overview' && (
          <div className="space-y-5">
            {summary.isReminderDueNow && summary.reminderPeriodKey && (
              <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <Bell className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold text-amber-900 dark:text-amber-200">
                      Reminder: {summary.frequency} contribution for {summary.reminderPeriodKey} is {summary.nextPaymentStatus?.toLowerCase()}
                    </p>
                    <p className="text-[11px] text-amber-700 dark:text-amber-300">
                      Due date: {summary.nextDueDate ? formatDisplayDate(summary.nextDueDate) : '—'} · Amount: {formatINR(investment.contributionAmountInPaise || invested)}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => onOpenPayNow(investment, summary.reminderPeriodKey!, summary.nextDueDate || undefined)}
                    className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-semibold cursor-pointer"
                  >
                    Pay Now
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleReminderAction('remind_later')}
                    className="px-2.5 py-1.5 rounded-lg border border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-200 hover:bg-amber-100/60 cursor-pointer"
                  >
                    Remind Later
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleReminderAction('dismiss')}
                    className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            )}

            {/* Financial Metrics */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800">
                <span className="text-[11px] text-slate-500">Invested Principal</span>
                <div className="text-base font-bold font-mono mt-0.5">{formatINR(invested)}</div>
              </div>
              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800">
                <span className="text-[11px] text-slate-500">Current Value</span>
                <div className="text-base font-bold font-mono text-blue-600 dark:text-blue-400 mt-0.5">{formatINR(current)}</div>
              </div>
              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800">
                <span className="text-[11px] text-slate-500">Net Gain / Loss</span>
                <div className={`text-base font-bold font-mono mt-0.5 ${gain >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-500'}`}>
                  {gain >= 0 ? '+' : ''}{formatINR(gain)} ({retPct}%)
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800">
                <span className="text-[11px] text-slate-500">Installment Amount</span>
                <div className="text-base font-bold font-mono mt-0.5">
                  {summary.isRecurring ? formatINR(investment.contributionAmountInPaise || 0) : 'One-Time'}
                </div>
              </div>
            </div>

            {/* Lifecycle & Maturity Tracking */}
            <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                  Investment Lifecycle &amp; Maturity Tracking
                </h2>
                <span className="text-[11px] font-mono text-slate-500">
                  Total Lifecycle: {formatDurationLabel(summary.totalLifecycleMonths)}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700/60">
                  <span className="text-[11px] text-slate-500 block">Start Date</span>
                  <span className="font-mono font-bold text-slate-900 dark:text-white">
                    {formatDisplayDate(summary.startDate)}
                  </span>
                </div>
                <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700/60">
                  <span className="text-[11px] text-slate-500 block">
                    Contribution End ({formatDurationLabel(summary.contributionDurationMonths)})
                  </span>
                  <span className="font-mono font-bold text-slate-900 dark:text-white">
                    {summary.contributionEndDate ? formatDisplayDate(summary.contributionEndDate) : 'Ongoing / Not Set'}
                  </span>
                </div>
                <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700/60">
                  <span className="text-[11px] text-slate-500 block">
                    Maturity Date (+{formatDurationLabel(summary.holdingDurationMonths)} Holding)
                  </span>
                  <span className="font-mono font-bold text-indigo-600 dark:text-indigo-400">
                    {summary.maturityDate ? formatDisplayDate(summary.maturityDate) : 'Not Configured'}
                  </span>
                </div>
              </div>

              {/* Progress Bars */}
              {summary.isRecurring && (
                <div className="space-y-3">
                  <div>
                    <div className="flex justify-between text-[11px] mb-1">
                      <span className="text-slate-600 dark:text-slate-300 font-medium">
                        Contribution Progress ({summary.paidCount} paid, {summary.skippedCount} skipped, {summary.overdueCount} overdue / {summary.totalScheduledInstallments} total)
                      </span>
                      <span className="font-mono font-bold">{summary.progressPercent}%</span>
                    </div>
                    <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                      <div
                        className="h-full bg-emerald-500 rounded-full transition-all"
                        style={{ width: `${summary.progressPercent}%` }}
                      />
                    </div>
                  </div>

                  {summary.maturityDate && (
                    <div>
                      <div className="flex justify-between text-[11px] mb-1">
                        <span className="text-slate-600 dark:text-slate-300 font-medium">
                          Total Lifecycle Elapsed (Contribution + Holding)
                        </span>
                        <span className="font-mono font-bold">{summary.lifecycleProgressPercent}%</span>
                      </div>
                      <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                        <div
                          className="h-full bg-indigo-500 rounded-full transition-all"
                          style={{ width: `${summary.lifecycleProgressPercent}%` }}
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {activeTab === 'schedule' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    { id: 'all', label: `All (${schedule.length})` },
                    { id: 'actionable', label: `Due / Upcoming (${summary.overdueCount + summary.dueCount + summary.upcomingCount + summary.deferredCount})` },
                    { id: 'paid', label: `Paid (${summary.paidCount})` },
                    { id: 'skipped', label: `Skipped / Deferred (${summary.skippedCount + summary.deferredCount})` },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setScheduleFilter(f.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                      scheduleFilter === f.id
                        ? 'bg-blue-600 text-white'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            {deferTarget && (
              <form
                onSubmit={handleConfirmDefer}
                className="p-3.5 rounded-xl bg-purple-50 dark:bg-purple-950/40 border border-purple-200 dark:border-purple-800 flex flex-col sm:flex-row sm:items-end gap-3"
              >
                <div className="flex-1">
                  <label className="block font-semibold text-purple-900 dark:text-purple-200 mb-1">
                    Defer {deferTarget.periodKey} payment to date
                  </label>
                  <input
                    type="date"
                    required
                    min={getLocalDateString()}
                    value={deferDate}
                    onChange={(e) => setDeferDate(e.target.value)}
                    className="w-full px-3 py-1.5 rounded-lg border border-purple-300 dark:border-purple-700 bg-white dark:bg-slate-800"
                  />
                </div>
                <div className="flex-1">
                  <label className="block font-semibold text-purple-900 dark:text-purple-200 mb-1">
                    Note (Optional)
                  </label>
                  <input
                    type="text"
                    placeholder="Reason for deferral"
                    value={deferNote}
                    onChange={(e) => setDeferNote(e.target.value)}
                    className="w-full px-3 py-1.5 rounded-lg border border-purple-300 dark:border-purple-700 bg-white dark:bg-slate-800"
                  />
                </div>
                <div className="flex gap-2">
                  <button
                    type="submit"
                    disabled={busy}
                    className="px-3 py-1.5 rounded-lg bg-purple-600 hover:bg-purple-500 text-white font-semibold cursor-pointer"
                  >
                    Save Deferral
                  </button>
                  <button
                    type="button"
                    onClick={() => setDeferTarget(null)}
                    className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}

            {filteredSchedule.length === 0 ? (
              <div className="py-8 text-center text-slate-400">
                No installments match this filter.
              </div>
            ) : (
              <div
                tabIndex={0}
                role="region"
                aria-labelledby="sip-schedule-caption"
                className="overflow-x-auto max-h-96 border border-slate-200 dark:border-slate-800 rounded-xl"
              >
                <table className="w-full text-xs border-separate border-spacing-0">
                  <caption id="sip-schedule-caption" className="sr-only">
                    SIP installment schedule for {investment.name}
                  </caption>
                  <thead className="sticky top-0 z-10 bg-slate-50 dark:bg-slate-800 text-slate-500 text-left">
                    <tr>
                      <th scope="col" className="py-2.5 px-3 font-semibold border-b border-slate-200 dark:border-slate-700">Period</th>
                      <th scope="col" className="py-2.5 px-3 font-semibold border-b border-slate-200 dark:border-slate-700">Due Date</th>
                      <th scope="col" className="py-2.5 px-3 font-semibold border-b border-slate-200 dark:border-slate-700 text-right">Amount</th>
                      <th scope="col" className="py-2.5 px-3 font-semibold border-b border-slate-200 dark:border-slate-700">Status</th>
                      <th scope="col" className="py-2.5 px-3 font-semibold border-b border-slate-200 dark:border-slate-700">Method / Reference</th>
                      <th scope="col" className="py-2.5 px-3 font-semibold border-b border-slate-200 dark:border-slate-700 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {filteredSchedule.slice(0, 120).map((item, idx) => (
                      <tr key={`${item.periodKey}-${item.contributionId || idx}`} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                        <td className="py-2.5 px-3 font-mono font-semibold whitespace-nowrap">
                          {item.periodKey}
                          {item.isHistoricalExtra && (
                            <span className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500">Extra</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {formatDisplayDate(item.dueDate)}
                          {item.deferredToDate && (
                            <span className="block text-[10px] text-purple-600 dark:text-purple-400">
                              Deferred to {formatDisplayDate(item.deferredToDate)}
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-bold whitespace-nowrap">
                          {formatINR(item.paidAmountInPaise ?? item.scheduledAmountInPaise)}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <InvestmentStatusBadge status={item.status} />
                        </td>
                        <td className="py-2.5 px-3 text-slate-500 dark:text-slate-400">
                          {item.status === 'Paid' ? (
                            <span>
                              {resolveAccountOrCardLabel(item)}
                              {item.reference ? ` · Ref: ${item.reference}` : ''}
                            </span>
                          ) : (
                            <span>{item.notes || '—'}</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap">
                          {item.status !== 'Paid' ? (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => onOpenPayNow(investment, item.periodKey, item.dueDate)}
                                className="px-2 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-semibold cursor-pointer"
                              >
                                Pay
                              </button>
                              {item.status !== 'Skipped' && (
                                <>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => void handleSkip(item)}
                                    title="Skip this contribution"
                                    className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 text-[11px] hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                                  >
                                    Skip
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => {
                                      setDeferTarget({ periodKey: item.periodKey, dueDate: item.dueDate });
                                      setDeferDate(item.deferredToDate || getLocalDateString());
                                    }}
                                    title="Defer to another date"
                                    className="px-2 py-1 rounded border border-purple-300 dark:border-purple-700 text-purple-600 dark:text-purple-300 text-[11px] hover:bg-purple-50 dark:hover:bg-purple-950/40 cursor-pointer"
                                  >
                                    Defer
                                  </button>
                                </>
                              )}
                            </div>
                          ) : (
                            <span className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">
                              {item.paidDate ? formatDisplayDate(item.paidDate) : 'Settled'}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {activeTab === 'calendar' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <label htmlFor="sip-cal-month" className="font-semibold text-slate-600 dark:text-slate-300">
                  Calendar Month:
                </label>
                <input
                  id="sip-cal-month"
                  type="month"
                  value={calendarMonthYear}
                  onChange={(e) => e.target.value && setCalendarMonthYear(e.target.value)}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                />
              </div>
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                {formatMonthYearLabel(calendarMonthYear)}
              </span>
            </div>

            <div className="grid grid-cols-7 gap-1.5 text-center">
              {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
                <div key={d} className="text-[11px] font-semibold text-slate-400 py-1">
                  {d}
                </div>
              ))}
              {Array.from({ length: firstWeekday }).map((_, i) => (
                <div key={`empty-${i}`} className="h-16 rounded-lg bg-slate-50/40 dark:bg-slate-800/20" />
              ))}
              {Array.from({ length: daysInCalMonth }, (_, idx) => {
                const day = idx + 1;
                const cellCal = formatCalendarDate(calYear, calMonth, day);
                const cellItems = monthScheduleItems.filter(
                  (s) => (s.deferredToDate || s.dueDate) === cellCal
                );
                const isToday = cellCal === getLocalDateString();

                return (
                  <div
                    key={cellCal}
                    className={`min-h-16 p-1.5 rounded-lg border text-left flex flex-col justify-between ${
                      isToday
                        ? 'border-blue-500 bg-blue-50/40 dark:bg-blue-950/30'
                        : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
                    }`}
                  >
                    <span className={`text-[11px] font-mono ${isToday ? 'font-bold text-blue-600' : 'text-slate-500'}`}>
                      {day}
                    </span>
                    <div className="space-y-1">
                      {cellItems.map((it, i) => (
                        <button
                          key={i}
                          type="button"
                          onClick={() => {
                            if (it.status !== 'Paid') {
                              onOpenPayNow(investment, it.periodKey, it.dueDate);
                            }
                          }}
                          className="w-full text-left cursor-pointer"
                          title={`${it.periodKey}: ${it.status} (${formatINR(it.paidAmountInPaise ?? it.scheduledAmountInPaise)})`}
                        >
                          <InvestmentStatusBadge status={it.status} className="w-full justify-center" />
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {activeTab === 'history' && (
          <div className="space-y-3">
            {historyItems.length === 0 ? (
              <div className="py-10 text-center text-slate-400">
                No contributions recorded yet. Click "Pay Now" to record your first payment.
              </div>
            ) : (
              <div
                tabIndex={0}
                role="region"
                aria-labelledby="sip-history-caption"
                className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl"
              >
                <table className="w-full text-xs">
                  <caption id="sip-history-caption" className="sr-only">
                    Recorded contribution history for {investment.name}
                  </caption>
                  <thead className="bg-slate-50 dark:bg-slate-800 text-slate-500 text-left">
                    <tr>
                      <th scope="col" className="py-2.5 px-3 font-semibold">Paid Date</th>
                      <th scope="col" className="py-2.5 px-3 font-semibold">Period</th>
                      <th scope="col" className="py-2.5 px-3 font-semibold">Method</th>
                      <th scope="col" className="py-2.5 px-3 font-semibold">Account / Card</th>
                      <th scope="col" className="py-2.5 px-3 font-semibold">Reference</th>
                      <th scope="col" className="py-2.5 px-3 font-semibold text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {historyItems.map((h, i) => (
                      <tr key={`${h.contributionId || h.periodKey}-${i}`}>
                        <td className="py-2.5 px-3 font-mono">{formatDisplayDate(h.paidDate || h.dueDate)}</td>
                        <td className="py-2.5 px-3 font-mono">{h.periodKey}</td>
                        <td className="py-2.5 px-3">
                          <span className="inline-flex items-center gap-1 font-medium">
                            {h.paymentMethod === 'Credit Card' && <CreditCard className="w-3 h-3 text-indigo-500" />}
                            {h.paymentMethod || '—'}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300">
                          {resolveAccountOrCardLabel(h)}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-slate-500">{h.reference || '—'}</td>
                        <td className="py-2.5 px-3 text-right font-mono font-bold text-emerald-600 dark:text-emerald-400">
                          {formatINR(h.paidAmountInPaise ?? h.scheduledAmountInPaise)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {activeTab === 'settings' && (
          <form onSubmit={handleSaveSettings} className="space-y-4 max-w-xl">
            <div className="p-3.5 rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 text-blue-800 dark:text-blue-200 text-[11px]">
              Changes here apply strictly to future schedules and reminders. Past recorded payment methods, dates, and amounts are never overwritten.
            </div>

            {investment.isRecurring && (
              <div>
                <label htmlFor="detail-pay-day" className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">
                  Recurring Payment Day of Month (1–31)
                </label>
                <input
                  id="detail-pay-day"
                  type="number"
                  min={1}
                  max={31}
                  value={payDay}
                  onChange={(e) => setPayDay(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                />
                <span className="text-[11px] text-slate-400 mt-1 block">
                  Days 29–31 automatically clamp to month-end in shorter months and leap years (e.g. Feb 28/29).
                </span>
              </div>
            )}

            <div>
              <label htmlFor="detail-def-method" className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">
                Default Future Payment Method
              </label>
              <select
                id="detail-def-method"
                value={defMethod}
                onChange={(e) => setDefMethod(e.target.value as 'Bank Account' | 'Cash' | 'Credit Card')}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
              >
                <option value="Bank Account">Bank Account</option>
                <option value="Credit Card">Credit Card</option>
                <option value="Cash">Cash</option>
              </select>
            </div>

            {defMethod === 'Bank Account' && (
              <div>
                <label htmlFor="detail-def-bank" className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">
                  Default Bank Account
                </label>
                <select
                  id="detail-def-bank"
                  value={defSourceId}
                  onChange={(e) => setDefSourceId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                >
                  <option value="">Select at payment time</option>
                  {activeAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.bankName} - {a.accountNickname} ({formatINR(a.balanceInPaise)})
                    </option>
                  ))}
                </select>
              </div>
            )}

            {defMethod === 'Credit Card' && (
              <div>
                <label htmlFor="detail-def-card" className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">
                  Default Credit Card
                </label>
                <select
                  id="detail-def-card"
                  value={defCardId}
                  onChange={(e) => setDefCardId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                >
                  <option value="">Select at payment time</option>
                  {activeCards.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.cardName} (•••• {c.lastFourDigits})
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  {notifEnabled ? (
                    <Bell className="w-4 h-4 text-blue-600" />
                  ) : (
                    <BellOff className="w-4 h-4 text-slate-400" />
                  )}
                  <div>
                    <span className="font-semibold block">SIP Monthly Reminder Notifications</span>
                    <span className="text-[11px] text-slate-400">
                      Independent reminder control for this investment
                    </span>
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={notifEnabled}
                  onChange={(e) => setNotifEnabled(e.target.checked)}
                  aria-label="Enable SIP monthly reminder notifications"
                  className="w-4 h-4"
                />
              </div>

              {notifEnabled && (
                <div>
                  <label htmlFor="detail-remind-days" className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">
                    Remind Days Before Due Date (0 = on due date)
                  </label>
                  <input
                    id="detail-remind-days"
                    type="number"
                    min={0}
                    max={15}
                    value={reminderDaysBefore}
                    onChange={(e) => setReminderDaysBefore(e.target.value)}
                    className="w-32 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                  />
                </div>
              )}
            </div>

            <button
              type="submit"
              disabled={busy}
              className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white font-semibold cursor-pointer"
            >
              {busy ? 'Saving...' : 'Save Future Preferences'}
            </button>
          </form>
        )}
      </div>
    </dialog>
  );
};
