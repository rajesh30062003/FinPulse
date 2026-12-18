import React, { useMemo, useState } from 'react';
import {
  ArrowDownToLine,
  Edit2,
  Landmark,
  Plus,
  Trash2,
} from 'lucide-react';
import { useMobileAuth } from '../context/MobileAuthContext';
import { useMobileFinancial } from '../context/MobileFinancialContext';
import { useMobilePreferences } from '../context/MobilePreferencesContext';
import { mobileFinancialService } from '../services/mobileFinancialService';
import { mobileNotificationService } from '../services/mobileNotificationService';
import type { IFixedDeposit } from '../types';
import {
  computeFdCompoundInterestPaise,
  estimateAccruedPrematureFdInterestPaise,
  getEffectiveFdStatus,
  isBankAccountActive,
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
import { MobileEmptyState } from './MobileStateViews';

type FdFilter = 'All' | 'Active' | 'Matured' | 'Withdrawn';

interface FixedDepositsSheetProps {
  isOpen: boolean;
  onClose: () => void;
}

export const FixedDepositsSheet: React.FC<FixedDepositsSheetProps> = ({ isOpen, onClose }) => {
  const { user } = useMobileAuth();
  const { profile, fixedDeposits, accounts, refreshAll } = useMobileFinancial();
  const { showDecimals } = useMobilePreferences();

  const currency = profile?.currency || user?.currency || 'INR';
  const fmt = (paise: number) => formatCurrencyFromPaise(paise, currency, showDecimals);
  const activeAccounts = useMemo(() => accounts.filter(isBankAccountActive), [accounts]);

  const [mode, setMode] = useState<'list' | 'form' | 'withdraw'>('list');
  const [filter, setFilter] = useState<FdFilter>('All');
  const [editingFd, setEditingFd] = useState<IFixedDeposit | null>(null);
  const [withdrawingFd, setWithdrawingFd] = useState<IFixedDeposit | null>(null);
  const [deletingFd, setDeletingFd] = useState<IFixedDeposit | null>(null);

  // Create / Edit state
  const [bankName, setBankName] = useState('HDFC Bank');
  const [fdName, setFdName] = useState('');
  const [principalRupees, setPrincipalRupees] = useState('');
  const [interestRate, setInterestRate] = useState('7.5');
  const [compounding, setCompounding] =
    useState<IFixedDeposit['compoundingFrequency']>('Quarterly');
  const [durationMonths, setDurationMonths] = useState('12');
  const [startDate, setStartDate] = useState(getLocalDateString());
  const [customProfitRupees, setCustomProfitRupees] = useState('');
  const [isCustomProfit, setIsCustomProfit] = useState(false);
  const [sourceAccountId, setSourceAccountId] = useState('');
  const [autoRenewal, setAutoRenewal] = useState(false);
  const [notes, setNotes] = useState('');

  // Withdraw state
  const [withdrawalType, setWithdrawalType] = useState<'premature' | 'maturity'>('maturity');
  const [earnedInterestRupees, setEarnedInterestRupees] = useState('0');
  const [penaltyRupees, setPenaltyRupees] = useState('0');
  const [otherChargesRupees, setOtherChargesRupees] = useState('0');
  const [destType, setDestType] = useState<'bank' | 'cash'>('bank');
  const [destAccountId, setDestAccountId] = useState('');
  const [withdrawDate, setWithdrawDate] = useState(getLocalDateString());
  const [withdrawNotes, setWithdrawNotes] = useState('');
  const [prematureConfirmed, setPrematureConfirmed] = useState(false);

  const [isDirty, setIsDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'error' | 'success'; message: string } | null>(
    null
  );

  const principalPaise = Math.round((parseFloat(principalRupees) || 0) * 100);
  const formulaInterestPaise = computeFdCompoundInterestPaise(
    principalPaise,
    parseFloat(interestRate) || 0,
    compounding,
    parseInt(durationMonths, 10) || 0
  );
  const effectiveInterestPaise =
    isCustomProfit && customProfitRupees !== ''
      ? Math.round((parseFloat(customProfitRupees) || 0) * 100)
      : formulaInterestPaise;
  const previewMaturityPaise = principalPaise + Math.max(0, effectiveInterestPaise);

  const withdrawNetPaise = withdrawingFd
    ? withdrawingFd.principalInPaise +
      Math.round((parseFloat(earnedInterestRupees) || 0) * 100) -
      Math.round((parseFloat(penaltyRupees) || 0) * 100) -
      Math.round((parseFloat(otherChargesRupees) || 0) * 100)
    : 0;

  const filteredFds = useMemo(() => {
    if (filter === 'All') return fixedDeposits;
    return fixedDeposits.filter((fd) => getEffectiveFdStatus(fd) === filter);
  }, [fixedDeposits, filter]);

  const activeFds = useMemo(
    () => fixedDeposits.filter((fd) => getEffectiveFdStatus(fd) !== 'Withdrawn'),
    [fixedDeposits]
  );
  const totalPrincipalPaise = activeFds.reduce((s, f) => s + f.principalInPaise, 0);
  const totalMaturityPaise = activeFds.reduce((s, f) => s + f.maturityAmountInPaise, 0);

  const openCreate = () => {
    setEditingFd(null);
    setBankName('HDFC Bank');
    setFdName('');
    setPrincipalRupees('');
    setInterestRate('7.5');
    setCompounding('Quarterly');
    setDurationMonths('12');
    setStartDate(getLocalDateString());
    setCustomProfitRupees('');
    setIsCustomProfit(false);
    setSourceAccountId('');
    setAutoRenewal(false);
    setNotes('');
    setIsDirty(false);
    setFeedback(null);
    setMode('form');
  };

  const openEdit = (fd: IFixedDeposit) => {
    setEditingFd(fd);
    setBankName(fd.bankName);
    setFdName(fd.fdName);
    setPrincipalRupees((fd.principalInPaise / 100).toString());
    setInterestRate(String(fd.interestRate));
    setCompounding(fd.compoundingFrequency);
    setDurationMonths(String(fd.durationMonths));
    setStartDate(extractCalendarDate(fd.startDate) || getLocalDateString());
    setCustomProfitRupees((fd.interestEarnedInPaise / 100).toFixed(2));
    setIsCustomProfit(Boolean(fd.isProfitCustomized));
    setAutoRenewal(Boolean(fd.autoRenewal));
    setNotes(fd.notes || '');
    setIsDirty(false);
    setFeedback(null);
    setMode('form');
  };

  const openWithdraw = (fd: IFixedDeposit) => {
    const eff = getEffectiveFdStatus(fd);
    const wType: 'premature' | 'maturity' = eff === 'Matured' ? 'maturity' : 'premature';
    const today = getLocalDateString();
    setWithdrawingFd(fd);
    setWithdrawalType(wType);
    setWithdrawDate(today);
    setEarnedInterestRupees(
      wType === 'maturity'
        ? (fd.interestEarnedInPaise / 100).toFixed(2)
        : (estimateAccruedPrematureFdInterestPaise(fd, today) / 100).toFixed(2)
    );
    setPenaltyRupees('0');
    setOtherChargesRupees('0');
    setDestType(activeAccounts.length > 0 ? 'bank' : 'cash');
    setDestAccountId(activeAccounts[0]?.id || '');
    setWithdrawNotes('');
    setPrematureConfirmed(false);
    setIsDirty(false);
    setFeedback(null);
    setMode('withdraw');
  };

  const handleSaveFd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setFeedback(null);

    const pNum = parseFloat(principalRupees);
    const rNum = parseFloat(interestRate);
    const dNum = parseInt(durationMonths, 10);
    if (isNaN(pNum) || pNum <= 0 || isNaN(rNum) || rNum < 0 || isNaN(dNum) || dNum <= 0) {
      setFeedback({
        type: 'error',
        message: 'Enter valid positive principal, non-negative interest rate, and tenure.',
      });
      return;
    }

    try {
      setBusy(true);
      if (editingFd) {
        await mobileFinancialService.updateFixedDeposit(editingFd.id, {
          bankName: bankName.trim(),
          fdName: fdName.trim(),
          principalInPaise: Math.round(pNum * 100),
          interestRate: rNum,
          compoundingFrequency: compounding,
          durationMonths: dNum,
          startDate: toNoonUtcIso(startDate),
          customProfitInPaise: isCustomProfit
            ? Math.round((parseFloat(customProfitRupees) || 0) * 100)
            : undefined,
          resetProfitToFormula: !isCustomProfit,
          autoRenewal,
          notes: notes.trim(),
        });
      } else {
        await mobileFinancialService.createFixedDeposit({
          bankName: bankName.trim(),
          fdName: (fdName || `${bankName} Fixed Deposit`).trim(),
          principalInPaise: Math.round(pNum * 100),
          interestRate: rNum,
          compoundingFrequency: compounding,
          durationMonths: dNum,
          startDate: toNoonUtcIso(startDate),
          autoRenewal,
          sourceAccountId: sourceAccountId || undefined,
          customProfitInPaise: isCustomProfit
            ? Math.round((parseFloat(customProfitRupees) || 0) * 100)
            : undefined,
          notes: notes.trim() || undefined,
        });
      }
      await refreshAll({ force: true });
      setIsDirty(false);
      setMode('list');
      setFeedback({
        type: 'success',
        message: editingFd ? 'Fixed Deposit updated.' : 'Fixed Deposit created.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to save Fixed Deposit.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleWithdrawFd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!withdrawingFd || busy) return;
    setFeedback(null);

    if (withdrawalType === 'premature' && !prematureConfirmed) {
      setFeedback({
        type: 'error',
        message: 'Confirm premature withdrawal acknowledgement before proceeding.',
      });
      return;
    }
    if (withdrawNetPaise <= 0) {
      setFeedback({ type: 'error', message: 'Net withdrawal amount must be greater than zero.' });
      return;
    }
    if (destType === 'bank' && !destAccountId) {
      setFeedback({ type: 'error', message: 'Please select a destination bank account.' });
      return;
    }

    try {
      setBusy(true);
      await mobileFinancialService.withdrawFixedDeposit(withdrawingFd.id, {
        withdrawalType,
        earnedInterestInPaise: Math.round((parseFloat(earnedInterestRupees) || 0) * 100),
        penaltyInPaise: Math.round((parseFloat(penaltyRupees) || 0) * 100),
        otherChargesInPaise: Math.round((parseFloat(otherChargesRupees) || 0) * 100),
        destinationType: destType,
        destinationAccountId: destType === 'bank' ? destAccountId : undefined,
        withdrawalDate: toNoonUtcIso(withdrawDate),
        notes: withdrawNotes.trim() || undefined,
      });
      await refreshAll({ force: true });
      void mobileNotificationService.notifyAccountActivity({
        title: `FD Withdrawn: ${withdrawingFd.fdName}`,
        body: `Credited ${fmt(Math.max(0, withdrawNetPaise))} to your ${destType === 'bank' ? 'bank account' : 'cash wallet'}.`,
        route: 'fixed-deposits',
      });
      setIsDirty(false);
      setMode('list');
      setFeedback({ type: 'success', message: 'Fixed Deposit proceeds credited.' });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'FD withdrawal failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingFd || busy) return;
    try {
      setBusy(true);
      await mobileFinancialService.deleteFixedDeposit(deletingFd.id);
      await refreshAll({ force: true });
      setDeletingFd(null);
      setFeedback({ type: 'success', message: `"${deletingFd.fdName}" removed.` });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to delete Fixed Deposit.',
      });
      setDeletingFd(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <MobileBottomSheet
        isOpen={isOpen}
        title={
          mode === 'form'
            ? editingFd
              ? 'Edit Fixed Deposit'
              : 'New Fixed Deposit'
            : mode === 'withdraw'
            ? 'Withdraw Fixed Deposit'
            : 'Fixed Deposits'
        }
        subtitle="Backend compound interest & maturity tracking"
        icon={
          <div className="w-9 h-9 rounded-xl bg-sky-500/15 text-sky-400 flex items-center justify-center">
            <Landmark className="w-4 h-4" />
          </div>
        }
        headerAction={
          mode === 'list' ? (
            <button
              type="button"
              onClick={openCreate}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-semibold cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add FD</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                setMode('list');
                setIsDirty(false);
              }}
              className="px-2.5 py-1.5 rounded-xl bg-slate-800 text-slate-300 text-[11px] font-semibold cursor-pointer"
            >
              Back
            </button>
          )
        }
        isDirty={mode !== 'list' && isDirty && !busy}
        onClose={() => {
          setMode('list');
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

        {mode === 'form' && (
          <form onSubmit={handleSaveFd} className="space-y-3.5">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
                  Bank Name
                </label>
                <input
                  type="text"
                  required
                  value={bankName}
                  onChange={(e) => {
                    setBankName(e.target.value);
                    setIsDirty(true);
                  }}
                  className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
                  FD Name
                </label>
                <input
                  type="text"
                  required
                  value={fdName}
                  onChange={(e) => {
                    setFdName(e.target.value);
                    setIsDirty(true);
                  }}
                  placeholder="e.g. Tax Saver FD"
                  className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white placeholder-slate-500"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <MobileCurrencyInput
                label="Principal"
                value={principalRupees}
                onChange={(v) => {
                  setPrincipalRupees(v);
                  setIsDirty(true);
                }}
                required
              />
              <div>
                <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
                  Interest Rate (% p.a.)
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  required
                  value={interestRate}
                  onChange={(e) => {
                    setInterestRate(e.target.value);
                    setIsDirty(true);
                  }}
                  className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs font-mono text-white"
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              <div>
                <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
                  Months
                </label>
                <input
                  type="number"
                  min="1"
                  required
                  value={durationMonths}
                  onChange={(e) => {
                    setDurationMonths(e.target.value);
                    setIsDirty(true);
                  }}
                  className="w-full px-3 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs font-mono text-white"
                />
              </div>
              <div className="col-span-2">
                <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
                  Compounding
                </label>
                <select
                  value={compounding}
                  onChange={(e) => {
                    setCompounding(e.target.value as any);
                    setIsDirty(true);
                  }}
                  className="w-full px-3 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white"
                >
                  <option value="Monthly">Monthly</option>
                  <option value="Quarterly">Quarterly</option>
                  <option value="Half-Yearly">Half-Yearly</option>
                  <option value="Annually">Annually</option>
                </select>
              </div>
            </div>

            <MobileDateField
              label="Start Date"
              value={startDate}
              onChange={(v) => {
                setStartDate(v);
                setIsDirty(true);
              }}
              required
            />

            <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-3 flex items-center justify-between text-xs">
              <div>
                <span className="text-[10px] text-slate-400 block">Estimated Maturity</span>
                <span className="font-mono font-bold text-emerald-400">
                  {fmt(previewMaturityPaise)}
                </span>
              </div>
              <div className="text-right">
                <span className="text-[10px] text-slate-400 block">Formula Interest</span>
                <span className="font-mono font-semibold text-slate-200">
                  +{fmt(formulaInterestPaise)}
                </span>
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={isCustomProfit}
                onChange={(e) => {
                  setIsCustomProfit(e.target.checked);
                  if (e.target.checked && !customProfitRupees) {
                    setCustomProfitRupees((formulaInterestPaise / 100).toFixed(2));
                  }
                  setIsDirty(true);
                }}
                className="rounded border-slate-700 bg-slate-950 text-indigo-600"
              />
              <span>Override bank-confirmed expected interest</span>
            </label>

            {isCustomProfit && (
              <MobileCurrencyInput
                label="Custom Expected Interest"
                value={customProfitRupees}
                onChange={(v) => {
                  setCustomProfitRupees(v);
                  setIsDirty(true);
                }}
              />
            )}

            {!editingFd && (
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

            <button
              type="submit"
              disabled={busy}
              className="w-full py-3.5 rounded-2xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
            >
              {busy ? 'Saving...' : editingFd ? 'Update Fixed Deposit' : 'Create Fixed Deposit'}
            </button>
          </form>
        )}

        {mode === 'withdraw' && withdrawingFd && (
          <form onSubmit={handleWithdrawFd} className="space-y-3.5">
            <div className="grid grid-cols-2 gap-1.5 p-1 rounded-2xl bg-slate-950/90 border border-slate-800">
              {(['maturity', 'premature'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => {
                    setWithdrawalType(t);
                    setEarnedInterestRupees(
                      t === 'maturity'
                        ? (withdrawingFd.interestEarnedInPaise / 100).toFixed(2)
                        : (
                            estimateAccruedPrematureFdInterestPaise(
                              withdrawingFd,
                              withdrawDate
                            ) / 100
                          ).toFixed(2)
                    );
                  }}
                  className={`py-2 rounded-xl text-xs font-semibold capitalize cursor-pointer ${
                    withdrawalType === t ? 'bg-indigo-600 text-white' : 'text-slate-400'
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <MobileCurrencyInput
                label="Earned Interest"
                value={earnedInterestRupees}
                onChange={(v) => {
                  setEarnedInterestRupees(v);
                  setIsDirty(true);
                }}
              />
              <MobileCurrencyInput
                label="Penalty"
                value={penaltyRupees}
                onChange={(v) => {
                  setPenaltyRupees(v);
                  setIsDirty(true);
                }}
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <MobileCurrencyInput
                label="Other Charges"
                value={otherChargesRupees}
                onChange={(v) => {
                  setOtherChargesRupees(v);
                  setIsDirty(true);
                }}
              />
              <MobileDateField
                label="Withdrawal Date"
                value={withdrawDate}
                onChange={(v) => {
                  setWithdrawDate(v);
                  setIsDirty(true);
                }}
              />
            </div>

            <div className="grid grid-cols-2 gap-1.5 p-1 rounded-2xl bg-slate-950/90 border border-slate-800">
              {(['bank', 'cash'] as const).map((dt) => (
                <button
                  key={dt}
                  type="button"
                  onClick={() => setDestType(dt)}
                  className={`py-2 rounded-xl text-xs font-semibold capitalize cursor-pointer ${
                    destType === dt ? 'bg-emerald-600 text-white' : 'text-slate-400'
                  }`}
                >
                  Credit to {dt}
                </button>
              ))}
            </div>

            {destType === 'bank' && (
              <MobileAccountSelect
                label="Destination Bank Account"
                accounts={activeAccounts}
                value={destAccountId}
                currency={currency}
                onChange={(id) => {
                  setDestAccountId(id);
                  setIsDirty(true);
                }}
              />
            )}

            <div className="rounded-2xl bg-emerald-950/30 border border-emerald-500/30 p-3 flex items-center justify-between text-xs">
              <span className="text-emerald-200 font-medium">Net Payout</span>
              <span className="font-mono font-bold text-sm text-emerald-300">
                {fmt(Math.max(0, withdrawNetPaise))}
              </span>
            </div>

            {withdrawalType === 'premature' && (
              <label className="flex items-start gap-2 text-xs text-amber-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={prematureConfirmed}
                  onChange={(e) => setPrematureConfirmed(e.target.checked)}
                  className="mt-0.5 rounded border-amber-500 bg-slate-950"
                />
                <span>
                  I confirm premature FD closure and the entered interest/penalty amounts.
                </span>
              </label>
            )}

            <button
              type="submit"
              disabled={busy}
              className="w-full py-3.5 rounded-2xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
            >
              {busy ? 'Processing...' : 'Confirm FD Withdrawal'}
            </button>
          </form>
        )}

        {mode === 'list' && (
          <>
            <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-4 grid grid-cols-2 gap-3">
              <div>
                <span className="text-[11px] text-slate-400">Active Principal</span>
                <p className="font-mono font-bold text-base text-white mt-0.5">
                  {fmt(totalPrincipalPaise)}
                </p>
              </div>
              <div className="text-right">
                <span className="text-[11px] text-slate-400">Projected Maturity</span>
                <p className="font-mono font-bold text-base text-emerald-400 mt-0.5">
                  {fmt(totalMaturityPaise)}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
              {(['All', 'Active', 'Matured', 'Withdrawn'] as FdFilter[]).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setFilter(f)}
                  className={`px-3 py-1 rounded-full text-[11px] font-semibold cursor-pointer ${
                    filter === f
                      ? 'bg-indigo-600 text-white'
                      : 'bg-slate-900 border border-slate-800 text-slate-400'
                  }`}
                >
                  {f}
                </button>
              ))}
            </div>

            {filteredFds.length === 0 ? (
              <MobileEmptyState
                icon={Landmark}
                title="No fixed deposits"
                description="Tap Add FD to track principal, interest rate, and maturity dates."
                actionLabel="Add Fixed Deposit"
                onAction={openCreate}
              />
            ) : (
              <div className="space-y-2.5">
                {filteredFds.map((fd) => {
                  const effStatus = getEffectiveFdStatus(fd);
                  const daysLeft = Math.ceil(
                    (new Date(fd.maturityDate).getTime() - Date.now()) / 86_400_000
                  );
                  return (
                    <div
                      key={fd.id}
                      className="rounded-2xl bg-slate-900/80 border border-slate-800 p-3.5 space-y-2.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <p className="text-xs font-semibold text-white truncate">{fd.fdName}</p>
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                                effStatus === 'Active'
                                  ? 'bg-emerald-500/15 text-emerald-300'
                                  : effStatus === 'Matured'
                                  ? 'bg-amber-500/15 text-amber-300'
                                  : 'bg-slate-800 text-slate-400'
                              }`}
                            >
                              {effStatus}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-400 mt-0.5">
                            {fd.bankName} · {fd.interestRate}% ({fd.compoundingFrequency})
                          </p>
                        </div>
                        <div className="text-right shrink-0">
                          <p className="font-mono font-bold text-xs text-emerald-400">
                            {fmt(fd.maturityAmountInPaise)}
                          </p>
                          <p className="text-[10px] text-slate-500">Maturity</p>
                        </div>
                      </div>

                      <div className="flex items-center justify-between text-[10px] text-slate-400">
                        <span>Principal: {fmt(fd.principalInPaise)}</span>
                        <span>
                          Matures: {formatMobileTransactionDate(fd.maturityDate)}
                          {effStatus === 'Active' && daysLeft >= 0 ? ` (${daysLeft}d)` : ''}
                        </span>
                      </div>

                      <div className="flex items-center justify-end gap-3 border-t border-slate-800/80 pt-2 text-[11px]">
                        {effStatus !== 'Withdrawn' && (
                          <>
                            <button
                              type="button"
                              onClick={() => openWithdraw(fd)}
                              className="text-emerald-400 font-semibold inline-flex items-center gap-1 cursor-pointer"
                            >
                              <ArrowDownToLine className="w-3 h-3" />
                              Withdraw
                            </button>
                            <button
                              type="button"
                              onClick={() => openEdit(fd)}
                              className="text-indigo-400 font-semibold inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Edit2 className="w-3 h-3" />
                              Edit
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={() => setDeletingFd(fd)}
                          className="text-rose-400 font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </MobileBottomSheet>

      <MobileConfirmDialog
        isOpen={Boolean(deletingFd)}
        title="Delete Fixed Deposit?"
        message={
          deletingFd
            ? `Remove "${deletingFd.fdName}" from your Fixed Deposit records?`
            : ''
        }
        confirmLabel="Delete"
        tone="danger"
        isBusy={busy}
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => setDeletingFd(null)}
      />
    </>
  );
};
