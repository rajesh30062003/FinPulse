import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowDownLeft,
  ArrowUpRight,
  Bell,
  BellOff,
  Calendar,
  CheckCircle2,
  Clock,
  Edit3,
  History,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Wallet,
} from 'lucide-react';
import { api, formatINR } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { useFinancial } from '../context/FinancialContext';
import { webOfflineManager } from '../services/webOfflineManager';
import type {
  IMoneyObligation,
  IMoneyObligationSummary,
  MoneyObligationType,
} from '../types';

const STATUS_BADGE: Record<string, string> = {
  Pending: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
  'Partially settled': 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30',
  'Fully settled': 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
  Overdue: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30',
};

const TYPE_LABEL: Record<MoneyObligationType, string> = {
  borrow: 'Money Borrowed',
  lend: 'Money Lent',
  refundable_deposit: 'Refundable Deposit',
};

export const MoneyOwedDepositsView: React.FC = () => {
  const { user } = useAuth();
  const { accounts, refreshAll } = useFinancial();
  const [items, setItems] = useState<IMoneyObligation[]>([]);
  const [summary, setSummary] = useState<IMoneyObligationSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [filterType, setFilterType] = useState<'all' | MoneyObligationType>('all');

  // Create / Edit modal state
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<IMoneyObligation | null>(null);
  const [formType, setFormType] = useState<MoneyObligationType>('borrow');
  const [counterpartyName, setCounterpartyName] = useState('');
  const [amountRupees, setAmountRupees] = useState('');
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [dueDate, setDueDate] = useState('');
  const [description, setDescription] = useState('');
  const [notes, setNotes] = useState('');
  const [reminderEnabled, setReminderEnabled] = useState(true);
  const [paymentMethod, setPaymentMethod] = useState<'None' | 'Cash' | 'Bank Account'>('None');
  const [accountId, setAccountId] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Settle modal state
  const [settlingItem, setSettlingItem] = useState<IMoneyObligation | null>(null);
  const [settleAmountRupees, setSettleAmountRupees] = useState('');
  const [settleDate, setSettleDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [settleNotes, setSettleNotes] = useState('');
  const [settleMethod, setSettleMethod] = useState<'None' | 'Cash' | 'Bank Account'>('None');
  const [settleAccountId, setSettleAccountId] = useState('');
  const [allowOverpayment, setAllowOverpayment] = useState(false);

  // History modal
  const [historyItem, setHistoryItem] = useState<IMoneyObligation | null>(null);

  const activeAccounts = useMemo(
    () => accounts.filter((a) => a.isActive !== false && a.status !== 'Closed'),
    [accounts]
  );

  const computeLocalSummary = (list: IMoneyObligation[]): IMoneyObligationSummary => {
    const out: IMoneyObligationSummary = {
      totalBorrowedInPaise: 0,
      totalLentInPaise: 0,
      totalDepositsPaidInPaise: 0,
      totalDepositsReturnedInPaise: 0,
      outstandingBorrowedInPaise: 0,
      outstandingLentInPaise: 0,
      outstandingDepositsInPaise: 0,
      counts: { pending: 0, partiallySettled: 0, fullySettled: 0, overdue: 0 },
    };
    for (const o of list) {
      if (o.type === 'borrow') {
        out.totalBorrowedInPaise += o.amountInPaise;
        out.outstandingBorrowedInPaise += o.outstandingAmountInPaise;
      } else if (o.type === 'lend') {
        out.totalLentInPaise += o.amountInPaise;
        out.outstandingLentInPaise += o.outstandingAmountInPaise;
      } else {
        out.totalDepositsPaidInPaise += o.amountInPaise;
        out.totalDepositsReturnedInPaise += o.settledAmountInPaise;
        out.outstandingDepositsInPaise += o.outstandingAmountInPaise;
      }
      if (o.status === 'Pending') out.counts.pending += 1;
      else if (o.status === 'Partially settled') out.counts.partiallySettled += 1;
      else if (o.status === 'Fully settled') out.counts.fullySettled += 1;
      else out.counts.overdue += 1;
    }
    return out;
  };

  const loadData = useCallback(async () => {
    if (!user?.id) return;
    setLoading(true);
    setError(null);
    try {
      const res = await api.getObligations();
      const loaded = res.items || [];
      setItems(loaded);
      setSummary(res.summary || computeLocalSummary(loaded));
      await webOfflineManager.vault.setItem('financial', user.id, 'obligations_v1', loaded).catch(() => {});
    } catch (err: any) {
      const cached = await webOfflineManager.vault
        .getItem<IMoneyObligation[]>('financial', user.id, 'obligations_v1')
        .catch(() => null);
      if (cached) {
        setItems(cached);
        setSummary(computeLocalSummary(cached));
      } else {
        setError(err?.message || 'Unable to load Money Owed & Deposits records.');
      }
    } finally {
      setLoading(false);
    }
  }, [user?.id]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const openCreateModal = (type: MoneyObligationType = 'borrow') => {
    setEditingItem(null);
    setFormType(type);
    setCounterpartyName('');
    setAmountRupees('');
    setDate(new Date().toISOString().slice(0, 10));
    setDueDate('');
    setDescription('');
    setNotes('');
    setReminderEnabled(true);
    setPaymentMethod('None');
    setAccountId(activeAccounts[0]?.id || '');
    setIsFormOpen(true);
    setError(null);
  };

  const openEditModal = (item: IMoneyObligation) => {
    setEditingItem(item);
    setFormType(item.type);
    setCounterpartyName(item.counterpartyName);
    setAmountRupees((item.amountInPaise / 100).toString());
    setDate(item.date.slice(0, 10));
    setDueDate(item.dueDate ? item.dueDate.slice(0, 10) : '');
    setDescription(item.description);
    setNotes(item.notes || '');
    setReminderEnabled(item.reminderEnabled);
    setPaymentMethod(item.paymentMethod || 'None');
    setAccountId(item.accountId || activeAccounts[0]?.id || '');
    setIsFormOpen(true);
    setError(null);
  };

  const handleSaveObligation = async (e: React.FormEvent) => {
    e.preventDefault();
    const paise = Math.round(Number(amountRupees) * 100);
    if (!counterpartyName.trim() || !Number.isFinite(paise) || paise <= 0) {
      setError('Enter a valid counterparty name and positive amount.');
      return;
    }
    try {
      setSubmitting(true);
      setError(null);
      if (editingItem) {
        await api.updateObligation(editingItem.id, {
          counterpartyName: counterpartyName.trim(),
          amountInPaise: paise,
          dueDate: dueDate || '',
          description: description.trim() || counterpartyName.trim(),
          notes: notes.trim(),
          reminderEnabled,
          expectedUpdatedAt: editingItem.updatedAt,
        });
        setNotice('Record updated cleanly.');
      } else {
        const res = await api.createObligation({
          type: formType,
          counterpartyName: counterpartyName.trim(),
          amountInPaise: paise,
          date: new Date(`${date}T10:00:00.000Z`).toISOString(),
          dueDate: dueDate || undefined,
          description: description.trim() || counterpartyName.trim(),
          notes: notes.trim() || undefined,
          reminderEnabled,
          paymentMethod,
          accountId: paymentMethod === 'Bank Account' ? accountId : undefined,
        });
        setNotice(
          res?.queuedOffline
            ? 'Saved locally (Offline — will synchronize automatically).'
            : 'Entry recorded without affecting regular income or expenses.'
        );
      }
      setIsFormOpen(false);
      await Promise.all([loadData(), refreshAll()]);
    } catch (err: any) {
      setError(err?.message || 'Failed to save entry.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenSettle = (item: IMoneyObligation) => {
    setSettlingItem(item);
    setSettleAmountRupees((item.outstandingAmountInPaise / 100).toString());
    setSettleDate(new Date().toISOString().slice(0, 10));
    setSettleNotes('');
    setSettleMethod(item.paymentMethod || 'None');
    setSettleAccountId(item.accountId || activeAccounts[0]?.id || '');
    setAllowOverpayment(false);
    setError(null);
  };

  const handleSubmitSettlement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settlingItem) return;
    const paise = Math.round(Number(settleAmountRupees) * 100);
    if (!Number.isFinite(paise) || paise <= 0) {
      setError('Enter a valid positive settlement amount.');
      return;
    }
    try {
      setSubmitting(true);
      setError(null);
      const res = await api.settleObligation(settlingItem.id, {
        amountInPaise: paise,
        date: new Date(`${settleDate}T10:00:00.000Z`).toISOString(),
        notes: settleNotes.trim() || undefined,
        paymentMethod: settleMethod,
        accountId: settleMethod === 'Bank Account' ? settleAccountId : undefined,
        allowOverpayment,
        expectedUpdatedAt: settlingItem.updatedAt,
      });
      setNotice(
        res?.queuedOffline
          ? 'Repayment/refund saved offline (pending sync).'
          : 'Repayment/refund recorded cleanly.'
      );
      setSettlingItem(null);
      await Promise.all([loadData(), refreshAll()]);
    } catch (err: any) {
      setError(err?.message || 'Failed to record settlement.');
    } finally {
      setSubmitting(false);
    }
  };

  const toggleReminder = async (item: IMoneyObligation) => {
    try {
      await api.updateObligation(item.id, {
        reminderEnabled: !item.reminderEnabled,
        expectedUpdatedAt: item.updatedAt,
      });
      await loadData();
    } catch (err: any) {
      setError(err?.message || 'Failed to update reminder preference.');
    }
  };

  const handleArchive = async (item: IMoneyObligation) => {
    try {
      await api.deleteObligation(item.id);
      setNotice('Record archived while keeping audit history intact.');
      await loadData();
    } catch (err: any) {
      setError(err?.message || 'Failed to archive record.');
    }
  };

  const visibleItems = useMemo(
    () => (filterType === 'all' ? items : items.filter((i) => i.type === filterType)),
    [items, filterType]
  );

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
      {/* Header & Accounting Notice */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display font-bold text-2xl text-slate-900 dark:text-white">
            Money Owed &amp; Refundable Deposits
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
            <span>
              Tracked separately from ordinary income &amp; expenses so budget and P&amp;L reports stay distortion-free.
            </span>
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadData()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => openCreateModal('borrow')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold shadow-xs cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Add Record</span>
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-300 dark:border-rose-700 text-xs text-rose-700 dark:text-rose-200 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div role="status" className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-300 dark:border-emerald-700 text-xs text-emerald-700 dark:text-emerald-200 flex items-center justify-between gap-2">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            {notice}
          </span>
          <button type="button" onClick={() => setNotice(null)} className="text-[11px] underline cursor-pointer">
            Dismiss
          </button>
        </div>
      )}

      {/* 5 Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs">
          <span className="text-[11px] text-slate-500 font-medium">Total Borrowed</span>
          <p className="text-lg font-mono font-bold text-rose-600 dark:text-rose-400 mt-1">
            {formatINR(summary?.totalBorrowedInPaise ?? 0)}
          </p>
          <span className="text-[11px] text-slate-400">
            Outstanding: {formatINR(summary?.outstandingBorrowedInPaise ?? 0)}
          </span>
        </div>

        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs">
          <span className="text-[11px] text-slate-500 font-medium">Total Lent</span>
          <p className="text-lg font-mono font-bold text-indigo-600 dark:text-indigo-400 mt-1">
            {formatINR(summary?.totalLentInPaise ?? 0)}
          </p>
          <span className="text-[11px] text-slate-400">
            To recover: {formatINR(summary?.outstandingLentInPaise ?? 0)}
          </span>
        </div>

        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs">
          <span className="text-[11px] text-slate-500 font-medium">Refundable Deposits Paid</span>
          <p className="text-lg font-mono font-bold text-amber-600 dark:text-amber-400 mt-1">
            {formatINR(summary?.totalDepositsPaidInPaise ?? 0)}
          </p>
          <span className="text-[11px] text-slate-400">
            Active locked: {formatINR(summary?.outstandingDepositsInPaise ?? 0)}
          </span>
        </div>

        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs">
          <span className="text-[11px] text-slate-500 font-medium">Deposits Returned</span>
          <p className="text-lg font-mono font-bold text-emerald-600 dark:text-emerald-400 mt-1">
            {formatINR(summary?.totalDepositsReturnedInPaise ?? 0)}
          </p>
          <span className="text-[11px] text-slate-400">Refunded safely</span>
        </div>

        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs">
          <span className="text-[11px] text-slate-500 font-medium">Total Outstanding Balances</span>
          <p className="text-lg font-mono font-bold text-slate-900 dark:text-white mt-1">
            {formatINR(
              (summary?.outstandingBorrowedInPaise ?? 0) +
                (summary?.outstandingLentInPaise ?? 0) +
                (summary?.outstandingDepositsInPaise ?? 0)
            )}
          </p>
          <span className="text-[11px] text-slate-400">
            {summary?.counts.overdue ?? 0} overdue · {summary?.counts.pending ?? 0} pending
          </span>
        </div>
      </div>

      {/* Category Filter Tabs */}
      <div className="flex flex-wrap items-center gap-2">
        {(
          [
            { id: 'all', label: 'All Records' },
            { id: 'borrow', label: 'Borrowed Money' },
            { id: 'lend', label: 'Lent Money' },
            { id: 'refundable_deposit', label: 'Refundable Deposits' },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setFilterType(t.id)}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
              filterType === t.id
                ? 'bg-blue-600 text-white'
                : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Records List */}
      {loading && items.length === 0 ? (
        <div className="p-8 text-center text-xs text-slate-400">Loading obligations &amp; deposits...</div>
      ) : visibleItems.length === 0 ? (
        <div className="p-10 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-center space-y-3">
          <Wallet className="w-8 h-8 text-slate-400 mx-auto" />
          <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">No entries yet</p>
          <p className="text-xs text-slate-500">
            Track loans borrowed, money lent to others, or security/rental refundable deposits here.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {visibleItems.map((item) => {
            const pct =
              item.amountInPaise > 0
                ? Math.min(100, Math.round((item.settledAmountInPaise / item.amountInPaise) * 100))
                : 0;
            return (
              <div
                key={item.id}
                className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs space-y-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-600 dark:text-blue-400">
                        {item.type === 'borrow' ? (
                          <ArrowDownLeft className="w-3.5 h-3.5" />
                        ) : (
                          <ArrowUpRight className="w-3.5 h-3.5" />
                        )}
                        {TYPE_LABEL[item.type]}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                          STATUS_BADGE[item.status] || STATUS_BADGE.Pending
                        }`}
                      >
                        {item.status}
                      </span>
                      {(item as any).syncStatus && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/20 text-amber-600 dark:text-amber-300">
                          Pending sync
                        </span>
                      )}
                    </div>
                    <h3 className="font-bold text-base text-slate-900 dark:text-white mt-1 truncate">
                      {item.counterpartyName}
                    </h3>
                    <p className="text-xs text-slate-500 truncate">{item.description}</p>
                  </div>

                  <div className="text-right shrink-0">
                    <div className="text-sm font-mono font-bold text-slate-900 dark:text-white">
                      {formatINR(item.outstandingAmountInPaise)}
                    </div>
                    <div className="text-[11px] text-slate-400 font-mono">
                      of {formatINR(item.amountInPaise)}
                    </div>
                  </div>
                </div>

                {/* Settlement Progress */}
                <div>
                  <div className="w-full h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div
                      className={`h-full transition-all ${
                        item.status === 'Fully settled' ? 'bg-emerald-500' : 'bg-blue-500'
                      }`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-slate-500 mt-1">
                    <span>Settled: {formatINR(item.settledAmountInPaise)} ({pct}%)</span>
                    <span className="flex items-center gap-1">
                      <Calendar className="w-3 h-3" />
                      {item.dueDate ? `Due ${item.dueDate.slice(0, 10)}` : `Date ${item.date.slice(0, 10)}`}
                    </span>
                  </div>
                </div>

                {/* Actions */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                  <div className="flex items-center gap-1.5">
                    {item.outstandingAmountInPaise > 0 && (
                      <button
                        type="button"
                        onClick={() => handleOpenSettle(item)}
                        className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer"
                      >
                        {item.type === 'refundable_deposit' ? 'Record Refund' : 'Record Repayment'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setHistoryItem(item)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      <History className="w-3.5 h-3.5" />
                      <span>History ({item.settlements.length})</span>
                    </button>
                  </div>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void toggleReminder(item)}
                      title={item.reminderEnabled ? 'Reminders Enabled' : 'Reminders Muted'}
                      className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      {item.reminderEnabled ? <Bell className="w-4 h-4 text-blue-500" /> : <BellOff className="w-4 h-4" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditModal(item)}
                      title="Edit entry"
                      className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      <Edit3 className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleArchive(item)}
                      title="Archive entry"
                      className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/50 cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Add/Edit Modal */}
      {isFormOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 shadow-2xl space-y-4">
            <h2 className="font-bold text-base text-slate-900 dark:text-white">
              {editingItem ? 'Edit Entry' : 'New Money Owed / Deposit Entry'}
            </h2>
            <form onSubmit={handleSaveObligation} className="space-y-3 text-xs">
              {!editingItem && (
                <div>
                  <label className="block font-semibold text-slate-600 dark:text-slate-300 mb-1">Type</label>
                  <select
                    value={formType}
                    onChange={(e) => setFormType(e.target.value as MoneyObligationType)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  >
                    <option value="borrow">Borrow Money (Received)</option>
                    <option value="lend">Lend Money (Given)</option>
                    <option value="refundable_deposit">Refundable Deposit Paid</option>
                  </select>
                </div>
              )}
              <div>
                <label className="block font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  Person / Organization Name
                </label>
                <input
                  type="text"
                  required
                  value={counterpartyName}
                  onChange={(e) => setCounterpartyName(e.target.value)}
                  placeholder="e.g. Amit Sharma or Landlord Rental Deposit"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-600 dark:text-slate-300 mb-1">Amount (INR)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="1"
                    required
                    value={amountRupees}
                    onChange={(e) => setAmountRupees(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 dark:text-slate-300 mb-1">Due Date (optional)</label>
                  <input
                    type="date"
                    value={dueDate}
                    onChange={(e) => setDueDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  />
                </div>
              </div>
              {!editingItem && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block font-semibold text-slate-600 dark:text-slate-300 mb-1">Date</label>
                    <input
                      type="date"
                      value={date}
                      onChange={(e) => setDate(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-600 dark:text-slate-300 mb-1">Account Link</label>
                    <select
                      value={paymentMethod}
                      onChange={(e) => setPaymentMethod(e.target.value as any)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                    >
                      <option value="None">Track Only (No balance change)</option>
                      <option value="Bank Account">Bank Account</option>
                      <option value="Cash">Cash Wallet</option>
                    </select>
                  </div>
                </div>
              )}
              {!editingItem && paymentMethod === 'Bank Account' && (
                <div>
                  <label className="block font-semibold text-slate-600 dark:text-slate-300 mb-1">Select Bank Account</label>
                  <select
                    value={accountId}
                    onChange={(e) => setAccountId(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  >
                    {activeAccounts.map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        {acc.bankName} ({formatINR(acc.balanceInPaise)})
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div>
                <label className="block font-semibold text-slate-600 dark:text-slate-300 mb-1">Description</label>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Purpose / agreement summary"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-600 dark:text-slate-300 mb-1">Notes</label>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                />
              </div>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={reminderEnabled}
                  onChange={(e) => setReminderEnabled(e.target.checked)}
                />
                <span>Enable payment / refund due-date reminders</span>
              </label>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsFormOpen(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-semibold cursor-pointer"
                >
                  {submitting ? 'Saving...' : 'Save'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Settlement Modal */}
      {settlingItem && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 shadow-2xl space-y-4">
            <h2 className="font-bold text-base text-slate-900 dark:text-white">
              {settlingItem.type === 'refundable_deposit' ? 'Record Deposit Refund' : 'Record Partial / Full Repayment'}
            </h2>
            <p className="text-xs text-slate-500">
              {settlingItem.counterpartyName} · Outstanding:{' '}
              <strong className="text-slate-900 dark:text-white">
                {formatINR(settlingItem.outstandingAmountInPaise)}
              </strong>
            </p>
            <form onSubmit={handleSubmitSettlement} className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold mb-1">Amount (INR)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="1"
                    required
                    value={settleAmountRupees}
                    onChange={(e) => setSettleAmountRupees(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Date</label>
                  <input
                    type="date"
                    value={settleDate}
                    onChange={(e) => setSettleDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold mb-1">Account Settlement Link</label>
                <select
                  value={settleMethod}
                  onChange={(e) => setSettleMethod(e.target.value as any)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                >
                  <option value="None">Track Only (No balance change)</option>
                  <option value="Bank Account">Bank Account</option>
                  <option value="Cash">Cash Wallet</option>
                </select>
              </div>
              {settleMethod === 'Bank Account' && (
                <select
                  value={settleAccountId}
                  onChange={(e) => setSettleAccountId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                >
                  {activeAccounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.bankName} ({formatINR(acc.balanceInPaise)})
                    </option>
                  ))}
                </select>
              )}
              <input
                type="text"
                value={settleNotes}
                onChange={(e) => setSettleNotes(e.target.value)}
                placeholder="Notes / UTR / receipt reference"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
              />
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={allowOverpayment}
                  onChange={(e) => setAllowOverpayment(e.target.checked)}
                />
                <span>Explicitly allow overpayment beyond remaining balance</span>
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setSettlingItem(null)}
                  className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold cursor-pointer"
                >
                  {submitting ? 'Recording...' : 'Confirm Settlement'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Settlement History Modal */}
      {historyItem && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-bold text-base text-slate-900 dark:text-white">
                Settlement History · {historyItem.counterpartyName}
              </h2>
              <button type="button" onClick={() => setHistoryItem(null)} className="text-xs underline cursor-pointer">
                Close
              </button>
            </div>
            {historyItem.settlements.length === 0 ? (
              <p className="text-xs text-slate-500">No repayments or refunds recorded yet.</p>
            ) : (
              <div className="space-y-2 max-h-64 overflow-y-auto text-xs">
                {historyItem.settlements.map((s) => (
                  <div
                    key={s.id}
                    className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 flex items-center justify-between"
                  >
                    <div>
                      <p className="font-semibold text-slate-900 dark:text-white">
                        {formatINR(s.amountInPaise)}
                        {s.isOverpayment ? ' (Overpayment)' : ''}
                      </p>
                      <p className="text-[11px] text-slate-500">
                        <Clock className="w-3 h-3 inline mr-1" />
                        {s.date.slice(0, 10)} · {s.paymentMethod || 'Tracked'}
                      </p>
                      {s.notes && <p className="text-[11px] text-slate-400">{s.notes}</p>}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
