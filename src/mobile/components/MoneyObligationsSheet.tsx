import React, { useCallback, useEffect, useState } from 'react';
import {
  Bell,
  BellOff,
  CheckCircle2,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { useMobileAuth } from '../context/MobileAuthContext';
import { useMobileFinancial } from '../context/MobileFinancialContext';
import { useMobilePreferences } from '../context/MobilePreferencesContext';
import { mobileFinancialService } from '../services/mobileFinancialService';
import { mobileEncryptedVault } from '../services/mobileOfflineSession';
import { formatCurrencyFromPaise } from '../utils/formatters';
import type {
  IMoneyObligation,
  IMoneyObligationSummary,
  MoneyObligationType,
} from '../../types';

interface MoneyObligationsSheetProps {
  isOpen: boolean;
  onClose: () => void;
}

export const MoneyObligationsSheet: React.FC<MoneyObligationsSheetProps> = ({
  isOpen,
  onClose,
}) => {
  const { user } = useMobileAuth();
  const { accounts, refreshAll } = useMobileFinancial();
  const { showDecimals } = useMobilePreferences();

  const [items, setItems] = useState<IMoneyObligation[]>([]);
  const [summary, setSummary] = useState<IMoneyObligationSummary | null>(null);
  const [filterType, setFilterType] = useState<'all' | MoneyObligationType>('all');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [showAdd, setShowAdd] = useState(false);
  const [formType, setFormType] = useState<MoneyObligationType>('borrow');
  const [counterpartyName, setCounterpartyName] = useState('');
  const [amountRupees, setAmountRupees] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [description, setDescription] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<'None' | 'Cash' | 'Bank Account'>('None');
  const [accountId, setAccountId] = useState('');

  const [settling, setSettling] = useState<IMoneyObligation | null>(null);
  const [settleRupees, setSettleRupees] = useState('');
  const [settleNotes, setSettleNotes] = useState('');

  const activeBanks = accounts.filter((a) => a.isActive !== false && a.status !== 'Closed');
  const fmt = (paise: number) => formatCurrencyFromPaise(paise, user?.currency || 'INR', showDecimals);

  const loadData = useCallback(async () => {
    if (!user?.id || !isOpen) return;
    setLoading(true);
    setError(null);
    try {
      const res = await mobileFinancialService.getObligations();
      const loaded = res.items || [];
      setItems(loaded);
      setSummary(res.summary || null);
      await mobileEncryptedVault.setItem('financial', user.id, 'obligations_v1', loaded).catch(() => {});
    } catch (err: any) {
      const cached = await mobileEncryptedVault
        .getItem<IMoneyObligation[]>('financial', user.id, 'obligations_v1')
        .catch(() => null);
      if (cached) setItems(cached);
      else setError(err?.message || 'Unable to load records.');
    } finally {
      setLoading(false);
    }
  }, [isOpen, user?.id]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  if (!isOpen) return null;

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const paise = Math.round(Number(amountRupees) * 100);
    if (!counterpartyName.trim() || !Number.isFinite(paise) || paise <= 0) {
      setError('Valid name and positive amount required.');
      return;
    }
    try {
      setLoading(true);
      setError(null);
      const res = await mobileFinancialService.createObligation({
        type: formType,
        counterpartyName: counterpartyName.trim(),
        amountInPaise: paise,
        dueDate: dueDate || undefined,
        description: description.trim() || counterpartyName.trim(),
        paymentMethod,
        accountId: paymentMethod === 'Bank Account' ? accountId || activeBanks[0]?.id : undefined,
      });
      setShowAdd(false);
      setCounterpartyName('');
      setAmountRupees('');
      setDescription('');
      setNotice(res?.queuedOffline ? 'Saved offline (pending sync).' : 'Record saved.');
      await Promise.all([loadData(), refreshAll({ force: true })]);
    } catch (err: any) {
      setError(err?.message || 'Failed to save.');
    } finally {
      setLoading(false);
    }
  };

  const handleSettle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settling) return;
    const paise = Math.round(Number(settleRupees) * 100);
    if (!Number.isFinite(paise) || paise <= 0) {
      setError('Valid positive amount required.');
      return;
    }
    try {
      setLoading(true);
      setError(null);
      const res = await mobileFinancialService.settleObligation(settling.id, {
        amountInPaise: paise,
        notes: settleNotes.trim() || undefined,
        paymentMethod: settling.paymentMethod || 'None',
        accountId: settling.accountId,
        expectedUpdatedAt: settling.updatedAt,
      });
      setSettling(null);
      setNotice(res?.queuedOffline ? 'Saved offline (pending sync).' : 'Settlement recorded.');
      await Promise.all([loadData(), refreshAll({ force: true })]);
    } catch (err: any) {
      setError(err?.message || 'Settlement failed.');
    } finally {
      setLoading(false);
    }
  };

  const visible = filterType === 'all' ? items : items.filter((i) => i.type === filterType);

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-end justify-center">
      <div className="w-full max-w-lg max-h-[92vh] rounded-t-3xl bg-[#0F172A] border-t border-slate-800 flex flex-col overflow-hidden text-slate-100">
        <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
          <div>
            <h2 className="font-display font-bold text-base text-white">Money Owed &amp; Deposits</h2>
            <p className="text-[11px] text-slate-400 flex items-center gap-1">
              <ShieldCheck className="w-3 h-3 text-emerald-400" />
              Excluded from ordinary income &amp; expenses
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowAdd((v) => !v)}
              className="px-3 py-1.5 rounded-xl bg-indigo-600 text-white text-xs font-semibold flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add</span>
            </button>
            <button type="button" onClick={onClose} aria-label="Close" className="p-2 rounded-xl bg-slate-800 cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-4 space-y-3 overflow-y-auto">
          {error && <div role="alert" className="p-3 rounded-xl bg-rose-950/60 border border-rose-500/35 text-xs text-rose-200">{error}</div>}
          {notice && (
            <div className="p-3 rounded-xl bg-emerald-950/60 border border-emerald-500/35 text-xs text-emerald-200 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{notice}</span>
            </div>
          )}

          {/* Summary Grid */}
          <div className="grid grid-cols-2 gap-2.5 text-xs">
            <div className="p-3 rounded-2xl bg-slate-900 border border-slate-800">
              <span className="text-[10px] text-slate-400">Borrowed Outstanding</span>
              <p className="font-mono font-bold text-rose-400 mt-0.5">{fmt(summary?.outstandingBorrowedInPaise ?? 0)}</p>
            </div>
            <div className="p-3 rounded-2xl bg-slate-900 border border-slate-800">
              <span className="text-[10px] text-slate-400">Lent To Recover</span>
              <p className="font-mono font-bold text-indigo-400 mt-0.5">{fmt(summary?.outstandingLentInPaise ?? 0)}</p>
            </div>
            <div className="p-3 rounded-2xl bg-slate-900 border border-slate-800">
              <span className="text-[10px] text-slate-400">Deposits Locked</span>
              <p className="font-mono font-bold text-amber-400 mt-0.5">{fmt(summary?.outstandingDepositsInPaise ?? 0)}</p>
            </div>
            <div className="p-3 rounded-2xl bg-slate-900 border border-slate-800">
              <span className="text-[10px] text-slate-400">Deposits Returned</span>
              <p className="font-mono font-bold text-emerald-400 mt-0.5">{fmt(summary?.totalDepositsReturnedInPaise ?? 0)}</p>
            </div>
          </div>

          {showAdd && (
            <form onSubmit={handleAdd} className="p-3.5 rounded-2xl bg-slate-900 border border-slate-700 space-y-2.5 text-xs">
              <select
                value={formType}
                onChange={(e) => setFormType(e.target.value as MoneyObligationType)}
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800"
              >
                <option value="borrow">Borrow Money</option>
                <option value="lend">Lend Money</option>
                <option value="refundable_deposit">Refundable Deposit</option>
              </select>
              <input
                type="text"
                required
                placeholder="Person / organization name"
                value={counterpartyName}
                onChange={(e) => setCounterpartyName(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800"
              />
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="number"
                  min="1"
                  required
                  placeholder="Amount (INR)"
                  value={amountRupees}
                  onChange={(e) => setAmountRupees(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800"
                />
                <input
                  type="date"
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800"
                />
              </div>
              <input
                type="text"
                placeholder="Description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800"
              />
              <select
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value as any)}
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800"
              >
                <option value="None">Track Only</option>
                <option value="Bank Account">Bank Account</option>
                <option value="Cash">Cash Wallet</option>
              </select>
              {paymentMethod === 'Bank Account' && activeBanks.length > 0 && (
                <select
                  value={accountId || activeBanks[0].id}
                  onChange={(e) => setAccountId(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800"
                >
                  {activeBanks.map((b) => (
                    <option key={b.id} value={b.id}>{b.bankName}</option>
                  ))}
                </select>
              )}
              <button type="submit" className="w-full py-2.5 rounded-xl bg-indigo-600 text-white font-semibold cursor-pointer">
                Save Record
              </button>
            </form>
          )}

          {settling && (
            <form onSubmit={handleSettle} className="p-3.5 rounded-2xl bg-slate-900 border border-emerald-500/40 space-y-2.5 text-xs">
              <p className="font-semibold text-white">
                Settle {settling.counterpartyName} (Max: {fmt(settling.outstandingAmountInPaise)})
              </p>
              <input
                type="number"
                min="1"
                required
                value={settleRupees}
                onChange={(e) => setSettleRupees(e.target.value)}
                placeholder="Repayment / Refund Amount (INR)"
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800"
              />
              <input
                type="text"
                value={settleNotes}
                onChange={(e) => setSettleNotes(e.target.value)}
                placeholder="Notes"
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800"
              />
              <div className="flex gap-2">
                <button type="submit" className="flex-1 py-2 rounded-xl bg-emerald-600 text-white font-semibold cursor-pointer">
                  Confirm
                </button>
                <button type="button" onClick={() => setSettling(null)} className="px-4 py-2 rounded-xl bg-slate-800 cursor-pointer">
                  Cancel
                </button>
              </div>
            </form>
          )}

          <div className="flex gap-1.5 overflow-x-auto pb-1">
            {(['all', 'borrow', 'lend', 'refundable_deposit'] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setFilterType(t)}
                className={`px-3 py-1 rounded-full text-[11px] font-semibold shrink-0 cursor-pointer ${
                  filterType === t ? 'bg-indigo-600 text-white' : 'bg-slate-900 border border-slate-800 text-slate-400'
                }`}
              >
                {t === 'all' ? 'All' : t === 'borrow' ? 'Borrowed' : t === 'lend' ? 'Lent' : 'Deposits'}
              </button>
            ))}
            <button type="button" onClick={() => void loadData()} aria-label="Refresh" className="ml-auto p-1.5 text-slate-400 cursor-pointer">
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>

          <div className="space-y-2.5">
            {visible.map((item) => (
              <div key={item.id} className="p-3.5 rounded-2xl bg-slate-900 border border-slate-800 space-y-2 text-xs">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <span className="text-[10px] font-semibold text-indigo-400 uppercase">{item.type.replace('_', ' ')}</span>
                    <span className="ml-2 text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">{item.status}</span>
                    <p className="font-bold text-white text-sm mt-0.5">{item.counterpartyName}</p>
                    <p className="text-[11px] text-slate-400">{item.description}</p>
                  </div>
                  <div className="text-right">
                    <p className="font-mono font-bold text-white">{fmt(item.outstandingAmountInPaise)}</p>
                    <p className="text-[10px] text-slate-500">of {fmt(item.amountInPaise)}</p>
                  </div>
                </div>
                <div className="flex items-center justify-between pt-2 border-t border-slate-800">
                  {item.outstandingAmountInPaise > 0 ? (
                    <button
                      type="button"
                      onClick={() => {
                        setSettling(item);
                        setSettleRupees((item.outstandingAmountInPaise / 100).toString());
                      }}
                      className="px-3 py-1 rounded-lg bg-emerald-600 text-white text-[11px] font-semibold cursor-pointer"
                    >
                      {item.type === 'refundable_deposit' ? 'Record Refund' : 'Record Repayment'}
                    </button>
                  ) : (
                    <span className="text-[11px] text-emerald-400 font-semibold">Settled ({item.settlements.length} entries)</span>
                  )}
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void mobileFinancialService.updateObligation(item.id, { reminderEnabled: !item.reminderEnabled }).then(() => loadData())}
                      aria-label="Toggle reminder"
                      className="p-1 text-slate-400 cursor-pointer"
                    >
                      {item.reminderEnabled ? <Bell className="w-3.5 h-3.5 text-indigo-400" /> : <BellOff className="w-3.5 h-3.5" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => void mobileFinancialService.deleteObligation(item.id).then(() => loadData())}
                      aria-label="Archive"
                      className="p-1 text-rose-400 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
