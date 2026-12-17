import React, { useEffect, useMemo, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import { useMobileAuth } from '../context/MobileAuthContext';
import { useMobileFinancial } from '../context/MobileFinancialContext';
import { useMobilePreferences } from '../context/MobilePreferencesContext';
import { mobileFinancialService } from '../services/mobileFinancialService';
import {
  isActiveTransaction,
  isBankAccountActive,
} from '../utils/financialCalculations';
import { formatCurrencyFromPaise } from '../utils/formatters';
import {
  MobileAccountSelect,
  MobileBottomSheet,
  MobileCurrencyInput,
  MobileFeedbackBanner,
} from './MobileFormFields';
import { TransactionCard } from './TransactionCard';

interface EmergencyFundSheetProps {
  isOpen: boolean;
  onClose: () => void;
}

export const EmergencyFundSheet: React.FC<EmergencyFundSheetProps> = ({ isOpen, onClose }) => {
  const { user } = useMobileAuth();
  const {
    profile,
    emergencyFund,
    accounts,
    creditCards,
    transactions,
    refreshAll,
  } = useMobileFinancial();
  const { showDecimals } = useMobilePreferences();

  const currency = profile?.currency || user?.currency || 'INR';
  const fmt = (paise: number) => formatCurrencyFromPaise(paise, currency, showDecimals);
  const activeAccounts = useMemo(() => accounts.filter(isBankAccountActive), [accounts]);

  const [action, setAction] = useState<'deposit' | 'withdraw' | 'target'>('deposit');
  const [bankId, setBankId] = useState('');
  const [amountRupees, setAmountRupees] = useState('');
  const [notes, setNotes] = useState('');
  const [isDirty, setIsDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'error' | 'success'; message: string } | null>(
    null
  );

  useEffect(() => {
    if (!isOpen) return;
    setFeedback(null);
    setIsDirty(false);
    setBankId(activeAccounts[0]?.id || '');
    setAmountRupees(
      action === 'target' && emergencyFund
        ? (emergencyFund.targetAmountInPaise / 100).toString()
        : ''
    );
    setNotes('');
  }, [isOpen, activeAccounts]);

  const efTxs = useMemo(
    () =>
      transactions.filter(
        (t) =>
          isActiveTransaction(t) &&
          (t.type === 'emergency_deposit' || t.type === 'emergency_withdrawal')
      ),
    [transactions]
  );

  const currentBalance = emergencyFund?.currentBalanceInPaise || 0;
  const targetBalance = emergencyFund?.targetAmountInPaise || 10000000;
  const remaining = Math.max(0, targetBalance - currentBalance);
  const pct =
    targetBalance > 0 ? Math.min(100, Math.round((currentBalance / targetBalance) * 100)) : 0;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setFeedback(null);

    const parsed = parseFloat(amountRupees);
    if (isNaN(parsed) || parsed <= 0) {
      setFeedback({ type: 'error', message: 'Please enter a valid positive amount.' });
      return;
    }
    const amtPaise = Math.round(parsed * 100);

    try {
      setBusy(true);
      if (action === 'target') {
        await mobileFinancialService.updateEmergencyTarget(amtPaise);
        setFeedback({ type: 'success', message: 'Emergency fund target updated.' });
      } else if (action === 'deposit') {
        if (!bankId) {
          setFeedback({ type: 'error', message: 'Please select a source bank account.' });
          setBusy(false);
          return;
        }
        await mobileFinancialService.depositEmergencyFund({
          amountInPaise: amtPaise,
          sourceAccountId: bankId,
          notes: notes.trim() || 'Reserve cushion deposit',
        });
        setFeedback({ type: 'success', message: 'Added to emergency reserve.' });
      } else {
        if (!bankId) {
          setFeedback({ type: 'error', message: 'Please select a receiving bank account.' });
          setBusy(false);
          return;
        }
        if (amtPaise > currentBalance) {
          setFeedback({
            type: 'error',
            message: `Cannot withdraw more than current reserve (${fmt(currentBalance)}).`,
          });
          setBusy(false);
          return;
        }
        await mobileFinancialService.withdrawEmergencyFund({
          amountInPaise: amtPaise,
          destinationAccountId: bankId,
          notes: notes.trim() || 'Emergency cushion withdrawal',
        });
        setFeedback({ type: 'success', message: 'Withdrew funds to bank account.' });
      }

      await refreshAll({ force: true });
      setIsDirty(false);
      if (action !== 'target') setAmountRupees('');
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Emergency fund operation failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <MobileBottomSheet
      isOpen={isOpen}
      title="Emergency Fund Reserve"
      subtitle="Internal reserve transfers (zero expense impact)"
      icon={
        <div className="w-9 h-9 rounded-xl bg-amber-500/15 text-amber-400 flex items-center justify-center">
          <ShieldAlert className="w-4 h-4" />
        </div>
      }
      isDirty={isDirty && !busy}
      onClose={onClose}
    >
      <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-4 space-y-3">
        <div className="grid grid-cols-3 gap-2 text-xs">
          <div>
            <span className="text-[10px] text-slate-400">Reserve</span>
            <p className="font-mono font-bold text-sm text-amber-400 mt-0.5">
              {fmt(currentBalance)}
            </p>
          </div>
          <div>
            <span className="text-[10px] text-slate-400">Target</span>
            <p className="font-mono font-bold text-sm text-white mt-0.5">
              {fmt(targetBalance)}
            </p>
          </div>
          <div className="text-right">
            <span className="text-[10px] text-slate-400">Remaining</span>
            <p className="font-mono font-bold text-sm text-sky-400 mt-0.5">
              {fmt(remaining)}
            </p>
          </div>
        </div>

        <div className="space-y-1">
          <div className="flex justify-between text-[11px] text-slate-400">
            <span>Readiness</span>
            <span className="font-mono text-white">{pct}%</span>
          </div>
          <div className="h-2.5 rounded-full bg-slate-800 overflow-hidden">
            <div
              className="h-full rounded-full bg-gradient-to-r from-amber-500 to-emerald-400"
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-1.5 p-1 rounded-2xl bg-slate-950/90 border border-slate-800">
        {(
          [
            { id: 'deposit', label: 'Add Money' },
            { id: 'withdraw', label: 'Withdraw' },
            { id: 'target', label: 'Edit Target' },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => {
              setAction(item.id);
              setFeedback(null);
              setAmountRupees(item.id === 'target' ? (targetBalance / 100).toString() : '');
            }}
            className={`py-2 rounded-xl text-[11px] font-semibold cursor-pointer ${
              action === item.id ? 'bg-indigo-600 text-white' : 'text-slate-400'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {feedback && (
        <MobileFeedbackBanner
          type={feedback.type}
          message={feedback.message}
          onDismiss={() => setFeedback(null)}
        />
      )}

      <form onSubmit={handleSubmit} className="space-y-3">
        {action !== 'target' && (
          <MobileAccountSelect
            label={action === 'deposit' ? 'From Bank Account' : 'To Bank Account'}
            accounts={activeAccounts}
            value={bankId}
            currency={currency}
            onChange={(id) => {
              setBankId(id);
              setIsDirty(true);
            }}
          />
        )}

        <MobileCurrencyInput
          label={action === 'target' ? 'Target Reserve Amount' : 'Amount'}
          value={amountRupees}
          onChange={(v) => {
            setAmountRupees(v);
            setIsDirty(true);
          }}
          required
        />

        {action !== 'target' && (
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
              placeholder="Reason or note"
              className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white placeholder-slate-500"
            />
          </div>
        )}

        <button
          type="submit"
          disabled={busy || (action !== 'target' && activeAccounts.length === 0)}
          className="w-full py-3 rounded-2xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
        >
          {busy
            ? 'Updating...'
            : action === 'deposit'
            ? 'Deposit to Reserve'
            : action === 'withdraw'
            ? 'Withdraw to Bank'
            : 'Update Target'}
        </button>
      </form>

      {efTxs.length > 0 && (
        <div className="space-y-2 pt-2 border-t border-slate-800">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Contribution History ({efTxs.length})
          </h3>
          {efTxs.slice(0, 8).map((tx) => (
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
    </MobileBottomSheet>
  );
};
