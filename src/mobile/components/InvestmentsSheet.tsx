import React, { useMemo, useState } from 'react';
import {
  Edit2,
  Plus,
  RefreshCw,
  Trash2,
  TrendingUp,
} from 'lucide-react';
import { useMobileAuth } from '../context/MobileAuthContext';
import { useMobileFinancial } from '../context/MobileFinancialContext';
import { useMobilePreferences } from '../context/MobilePreferencesContext';
import { mobileFinancialService } from '../services/mobileFinancialService';
import type { IInvestment, IMobileInvestmentItem } from '../types';
import {
  isBankAccountActive,
  isInvestmentDepositTransaction,
} from '../utils/financialCalculations';
import {
  extractCalendarDate,
  formatCurrencyFromPaise,
  formatMobileTransactionDate,
  getLocalDateString,
  toNoonUtcIso,
} from '../utils/formatters';
import {
  MobileAccountSelect,
  MobileBottomSheet,
  MobileConfirmDialog,
  MobileCurrencyInput,
  MobileDateField,
  MobileFeedbackBanner,
} from './MobileFormFields';
import { TransactionCard } from './TransactionCard';
import { MobileEmptyState } from './MobileStateViews';

const INVESTMENT_TYPES: IInvestment['type'][] = [
  'Mutual Funds',
  'Stocks',
  'Gold',
  'Bonds',
  'Fixed Deposit',
  'Recurring Deposit',
  'Other Investments',
];

const RISK_LEVELS: IInvestment['riskLevel'][] = [
  'Very Low Risk',
  'Low Risk',
  'Moderate Risk',
  'High Risk',
  'Very High Risk',
];

interface InvestmentsSheetProps {
  isOpen: boolean;
  onClose: () => void;
}

export const InvestmentsSheet: React.FC<InvestmentsSheetProps> = ({ isOpen, onClose }) => {
  const { user } = useMobileAuth();
  const {
    profile,
    investments,
    accounts,
    creditCards,
    transactions,
    refreshAll,
  } = useMobileFinancial();
  const { showDecimals } = useMobilePreferences();

  const currency = profile?.currency || user?.currency || 'INR';
  const fmt = (paise: number) => formatCurrencyFromPaise(paise, currency, showDecimals);
  const activeAccounts = useMemo(() => accounts.filter(isBankAccountActive), [accounts]);

  const [viewMode, setViewMode] = useState<'list' | 'form'>('list');
  const [editingItem, setEditingItem] = useState<IMobileInvestmentItem | null>(null);
  const [quickValId, setQuickValId] = useState<string | null>(null);
  const [quickValRupees, setQuickValRupees] = useState('');
  const [deletingItem, setDeletingItem] = useState<IMobileInvestmentItem | null>(null);

  const [name, setName] = useState('');
  const [type, setType] = useState<IInvestment['type']>('Mutual Funds');
  const [investedRupees, setInvestedRupees] = useState('');
  const [currentRupees, setCurrentRupees] = useState('');
  const [units, setUnits] = useState('');
  const [buyPriceRupees, setBuyPriceRupees] = useState('');
  const [currentPriceRupees, setCurrentPriceRupees] = useState('');
  const [investmentDate, setInvestmentDate] = useState(getLocalDateString());
  const [expectedReturn, setExpectedReturn] = useState('');
  const [riskLevel, setRiskLevel] = useState<IInvestment['riskLevel']>('Moderate Risk');
  const [sourceAccountId, setSourceAccountId] = useState('');
  const [notes, setNotes] = useState('');
  const [isDirty, setIsDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'error' | 'success'; message: string } | null>(
    null
  );

  const investmentTxs = useMemo(
    () => transactions.filter(isInvestmentDepositTransaction),
    [transactions]
  );

  const categoryTotals = useMemo(() => {
    const map = new Map<string, { type: string; invested: number; current: number }>();
    for (const inv of investments?.investments || []) {
      const curr = map.get(inv.type) || { type: inv.type, invested: 0, current: 0 };
      curr.invested += Number(inv.investedAmountInPaise) || 0;
      curr.current += Number(inv.currentValueInPaise) || 0;
      map.set(inv.type, curr);
    }
    return Array.from(map.values());
  }, [investments]);

  const openCreate = () => {
    setEditingItem(null);
    setName('');
    setType('Mutual Funds');
    setInvestedRupees('');
    setCurrentRupees('');
    setUnits('');
    setBuyPriceRupees('');
    setCurrentPriceRupees('');
    setInvestmentDate(getLocalDateString());
    setExpectedReturn('');
    setRiskLevel('Moderate Risk');
    setSourceAccountId('');
    setNotes('');
    setIsDirty(false);
    setFeedback(null);
    setViewMode('form');
  };

  const openEdit = (item: IMobileInvestmentItem) => {
    setEditingItem(item);
    setName(item.name);
    setType(item.type);
    setInvestedRupees((item.investedAmountInPaise / 100).toString());
    setCurrentRupees((item.currentValueInPaise / 100).toString());
    setUnits(item.units !== undefined ? String(item.units) : '');
    setBuyPriceRupees(item.buyPriceInPaise !== undefined ? (item.buyPriceInPaise / 100).toString() : '');
    setCurrentPriceRupees(
      item.currentPriceInPaise !== undefined ? (item.currentPriceInPaise / 100).toString() : ''
    );
    setInvestmentDate(extractCalendarDate(item.investmentDate) || getLocalDateString());
    setExpectedReturn(
      item.expectedReturnRate !== undefined ? String(item.expectedReturnRate) : ''
    );
    setRiskLevel(item.riskLevel || 'Moderate Risk');
    setSourceAccountId('');
    setNotes(item.notes || '');
    setIsDirty(false);
    setFeedback(null);
    setViewMode('form');
  };

  const handleSaveForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setFeedback(null);

    if (!name.trim()) {
      setFeedback({ type: 'error', message: 'Asset name is required.' });
      return;
    }

    const invPaise = Math.round((parseFloat(investedRupees) || 0) * 100);
    if (invPaise <= 0 && !editingItem) {
      setFeedback({ type: 'error', message: 'Invested principal must be greater than zero.' });
      return;
    }
    const currPaise =
      currentRupees !== '' ? Math.round((parseFloat(currentRupees) || 0) * 100) : invPaise;
    if (currPaise < 0 || invPaise < 0) {
      setFeedback({ type: 'error', message: 'Amounts cannot be negative.' });
      return;
    }

    try {
      setBusy(true);
      const parsedUnits = units ? parseFloat(units) : undefined;
      const parsedBuy = buyPriceRupees ? Math.round(parseFloat(buyPriceRupees) * 100) : undefined;
      const parsedCurr = currentPriceRupees
        ? Math.round(parseFloat(currentPriceRupees) * 100)
        : undefined;
      const parsedRet = expectedReturn ? parseFloat(expectedReturn) : undefined;

      if (editingItem) {
        await mobileFinancialService.updateInvestment(editingItem.id, {
          name: name.trim(),
          type,
          investedAmountInPaise: invPaise,
          currentValueInPaise: currPaise,
          units: parsedUnits,
          buyPriceInPaise: parsedBuy,
          currentPriceInPaise: parsedCurr,
          investmentDate: toNoonUtcIso(investmentDate),
          expectedReturnRate: parsedRet,
          riskLevel,
          notes: notes.trim(),
        });
      } else {
        await mobileFinancialService.createInvestment({
          name: name.trim(),
          type,
          investedAmountInPaise: invPaise,
          currentValueInPaise: currPaise,
          units: parsedUnits,
          buyPriceInPaise: parsedBuy,
          currentPriceInPaise: parsedCurr,
          investmentDate: toNoonUtcIso(investmentDate),
          expectedReturnRate: parsedRet,
          riskLevel,
          sourceAccountId: sourceAccountId || undefined,
          notes: notes.trim() || undefined,
        });
      }

      await refreshAll({ force: true });
      setIsDirty(false);
      setViewMode('list');
      setFeedback({
        type: 'success',
        message: editingItem ? 'Investment updated.' : 'Investment added to portfolio.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to save investment.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveQuickValuation = async (id: string) => {
    if (busy) return;
    const valPaise = Math.round((parseFloat(quickValRupees) || 0) * 100);
    if (isNaN(valPaise) || valPaise < 0) {
      setFeedback({ type: 'error', message: 'Valuation cannot be negative.' });
      return;
    }
    try {
      setBusy(true);
      await mobileFinancialService.updateInvestmentValuation(id, valPaise);
      await refreshAll({ force: true });
      setQuickValId(null);
      setFeedback({ type: 'success', message: 'Market valuation updated.' });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to update valuation.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingItem || busy) return;
    try {
      setBusy(true);
      await mobileFinancialService.deleteInvestment(deletingItem.id);
      await refreshAll({ force: true });
      setDeletingItem(null);
      setFeedback({ type: 'success', message: `"${deletingItem.name}" removed.` });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to delete investment.',
      });
      setDeletingItem(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <MobileBottomSheet
        isOpen={isOpen}
        title={
          viewMode === 'form'
            ? editingItem
              ? 'Edit Investment'
              : 'Add Investment'
            : 'Investment Portfolio'
        }
        subtitle="Asset allocations (never counted as expenses)"
        icon={
          <div className="w-9 h-9 rounded-xl bg-indigo-500/15 text-indigo-400 flex items-center justify-center">
            <TrendingUp className="w-4 h-4" />
          </div>
        }
        headerAction={
          viewMode === 'list' ? (
            <button
              type="button"
              onClick={openCreate}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-semibold cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                setViewMode('list');
                setIsDirty(false);
              }}
              className="px-2.5 py-1.5 rounded-xl bg-slate-800 text-slate-300 text-[11px] font-semibold cursor-pointer"
            >
              Back
            </button>
          )
        }
        isDirty={viewMode === 'form' && isDirty && !busy}
        onClose={() => {
          setViewMode('list');
          onClose();
        }}
      >
        {feedback && (
          <MobileFeedbackBanner
            type={feedback.type}
            message={feedback.message}
            onDismiss={() => setFeedback(null)}
          />
        )}

        {viewMode === 'form' ? (
          <form onSubmit={handleSaveForm} className="space-y-3.5">
            <div>
              <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
                Asset Name
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setIsDirty(true);
                }}
                placeholder="e.g. Nifty 50 Index Fund, Gold ETF"
                className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white placeholder-slate-500"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
                  Category
                </label>
                <select
                  value={type}
                  onChange={(e) => {
                    setType(e.target.value as IInvestment['type']);
                    setIsDirty(true);
                  }}
                  className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white"
                >
                  {INVESTMENT_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
                  Risk Level
                </label>
                <select
                  value={riskLevel}
                  onChange={(e) => {
                    setRiskLevel(e.target.value as IInvestment['riskLevel']);
                    setIsDirty(true);
                  }}
                  className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white"
                >
                  {RISK_LEVELS.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <MobileCurrencyInput
                label="Invested Principal"
                value={investedRupees}
                onChange={(v) => {
                  setInvestedRupees(v);
                  setIsDirty(true);
                }}
                required
              />
              <MobileCurrencyInput
                label="Current Value"
                value={currentRupees}
                onChange={(v) => {
                  setCurrentRupees(v);
                  setIsDirty(true);
                }}
                placeholder={investedRupees || '0.00'}
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <MobileDateField
                label="Investment Date"
                value={investmentDate}
                onChange={(v) => {
                  setInvestmentDate(v);
                  setIsDirty(true);
                }}
              />
              <div>
                <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
                  Units (Optional)
                </label>
                <input
                  type="number"
                  step="any"
                  value={units}
                  onChange={(e) => {
                    setUnits(e.target.value);
                    setIsDirty(true);
                  }}
                  placeholder="e.g. 25.5"
                  className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs font-mono text-white"
                />
              </div>
            </div>

            {!editingItem && (
              <MobileAccountSelect
                label="Fund From Bank Account (Optional)"
                accounts={activeAccounts}
                value={sourceAccountId}
                currency={currency}
                allowOptional
                onChange={(id) => {
                  setSourceAccountId(id);
                  setIsDirty(true);
                }}
              />
            )}

            <div>
              <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
                Notes (Optional)
              </label>
              <input
                type="text"
                value={notes}
                onChange={(e) => {
                  setNotes(e.target.value);
                  setIsDirty(true);
                }}
                placeholder="Folio number or broker note"
                className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white placeholder-slate-500"
              />
            </div>

            <button
              type="submit"
              disabled={busy}
              className="w-full py-3.5 rounded-2xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
            >
              {busy ? 'Saving...' : editingItem ? 'Update Investment' : 'Add Investment'}
            </button>
          </form>
        ) : (
          <>
            {investments && (
              <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-4 grid grid-cols-2 gap-3">
                <div>
                  <span className="text-[11px] text-slate-400">Current Value</span>
                  <p className="font-mono font-bold text-lg text-white mt-0.5">
                    {fmt(investments.totalCurrentValueInPaise)}
                  </p>
                </div>
                <div className="text-right">
                  <span className="text-[11px] text-slate-400">Invested</span>
                  <p className="font-mono font-semibold text-sm text-slate-200 mt-1">
                    {fmt(investments.totalInvestedInPaise)}
                  </p>
                  <p
                    className={`text-[11px] font-mono mt-0.5 ${
                      investments.totalGainLossInPaise >= 0 ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {investments.totalGainLossInPaise >= 0 ? '+' : '-'}
                    {fmt(Math.abs(investments.totalGainLossInPaise))} ({investments.returnPercentage}%)
                  </p>
                </div>
              </div>
            )}

            {categoryTotals.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {categoryTotals.map((cat) => (
                  <span
                    key={cat.type}
                    className="px-2.5 py-1 rounded-full bg-slate-900 border border-slate-800 text-[10px] text-slate-300"
                  >
                    {cat.type}: <strong className="font-mono">{fmt(cat.current)}</strong>
                  </span>
                ))}
              </div>
            )}

            {!investments || investments.investments.length === 0 ? (
              <MobileEmptyState
                icon={TrendingUp}
                title="No investment holdings yet"
                description="Tap Add to track mutual funds, stocks, gold, or bonds."
                actionLabel="Add Investment"
                onAction={openCreate}
              />
            ) : (
              <div className="space-y-2.5">
                {investments.investments.map((inv) => (
                  <div
                    key={inv.id}
                    className="rounded-2xl bg-slate-900/80 border border-slate-800 p-3.5 space-y-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-white truncate">{inv.name}</p>
                        <p className="text-[11px] text-slate-400 mt-0.5">
                          {inv.type} · {inv.riskLevel}
                        </p>
                      </div>
                      <div className="text-right shrink-0">
                        <p className="font-mono font-bold text-xs text-white">
                          {fmt(inv.currentValueInPaise)}
                        </p>
                        <p
                          className={`font-mono text-[10px] ${
                            inv.gainLossInPaise >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {inv.gainLossInPaise >= 0 ? '+' : '-'}
                          {fmt(Math.abs(inv.gainLossInPaise))} ({inv.returnPercentage}%)
                        </p>
                      </div>
                    </div>

                    {quickValId === inv.id && (
                      <div className="flex items-center gap-2 pt-1">
                        <input
                          type="number"
                          step="0.01"
                          value={quickValRupees}
                          onChange={(e) => setQuickValRupees(e.target.value)}
                          className="flex-1 px-3 py-1.5 rounded-xl bg-slate-950 border border-indigo-500/50 text-xs font-mono text-white"
                        />
                        <button
                          type="button"
                          onClick={() => void handleSaveQuickValuation(inv.id)}
                          className="px-3 py-1.5 rounded-xl bg-indigo-600 text-white text-[11px] font-semibold cursor-pointer"
                        >
                          Save
                        </button>
                      </div>
                    )}

                    <div className="flex items-center justify-between text-[10px] text-slate-500 border-t border-slate-800/80 pt-2">
                      <span>
                        Invested: {fmt(inv.investedAmountInPaise)} ·{' '}
                        {formatMobileTransactionDate(inv.investmentDate)}
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setQuickValId(quickValId === inv.id ? null : inv.id);
                            setQuickValRupees((inv.currentValueInPaise / 100).toString());
                          }}
                          className="text-sky-400 hover:text-sky-300 font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <RefreshCw className="w-3 h-3" />
                          Value
                        </button>
                        <button
                          type="button"
                          onClick={() => openEdit(inv)}
                          className="text-indigo-400 hover:text-indigo-300 font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Edit2 className="w-3 h-3" />
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeletingItem(inv)}
                          className="text-rose-400 hover:text-rose-300 font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {investmentTxs.length > 0 && (
              <div className="space-y-2 pt-2 border-t border-slate-800">
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Investment History ({investmentTxs.length})
                </h3>
                {investmentTxs.slice(0, 6).map((tx) => (
                  <TransactionCard
                    key={tx.id}
                    tx={tx}
                    accounts={accounts}
                    creditCards={creditCards}
                    currency={currency}
                    showDecimals={showDecimals}
                  />
                ))}
              </div>
            )}
          </>
        )}
      </MobileBottomSheet>

      <MobileConfirmDialog
        isOpen={Boolean(deletingItem)}
        title="Delete Investment?"
        message={
          deletingItem
            ? `Remove "${deletingItem.name}" from your investment portfolio? This cannot be undone.`
            : ''
        }
        confirmLabel="Delete"
        tone="danger"
        isBusy={busy}
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => setDeletingItem(null)}
      />
    </>
  );
};
