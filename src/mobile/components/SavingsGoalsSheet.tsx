import React, { useMemo, useState } from 'react';
import { ArrowUpRight, Info, PiggyBank, Plus, Trash2 } from 'lucide-react';
import { useMobileAuth } from '../context/MobileAuthContext';
import { useMobileFinancial } from '../context/MobileFinancialContext';
import { useMobilePreferences } from '../context/MobilePreferencesContext';
import { mobileFinancialService } from '../services/mobileFinancialService';
import type { ISavingsGoal } from '../types';
import {
  isActiveTransaction,
  isBankAccountActive,
} from '../utils/financialCalculations';
import {
  formatCurrencyFromPaise,
  formatMobileTransactionDate,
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

interface SavingsGoalsSheetProps {
  isOpen: boolean;
  onClose: () => void;
}

export const SavingsGoalsSheet: React.FC<SavingsGoalsSheetProps> = ({ isOpen, onClose }) => {
  const { user } = useMobileAuth();
  const {
    profile,
    savingsGoals,
    accounts,
    creditCards,
    transactions,
    refreshAll,
  } = useMobileFinancial();
  const { showDecimals } = useMobilePreferences();

  const currency = profile?.currency || user?.currency || 'INR';
  const fmt = (paise: number) => formatCurrencyFromPaise(paise, currency, showDecimals);
  const activeAccounts = useMemo(() => accounts.filter(isBankAccountActive), [accounts]);

  const [mode, setMode] = useState<'list' | 'create' | 'contribute'>('list');
  const [selectedGoal, setSelectedGoal] = useState<ISavingsGoal | null>(null);
  const [deletingGoal, setDeletingGoal] = useState<ISavingsGoal | null>(null);

  // Create form
  const [name, setName] = useState('');
  const [targetRupees, setTargetRupees] = useState('');
  const [savedRupees, setSavedRupees] = useState('0');
  const [targetDate, setTargetDate] = useState('2027-12-31');
  const [monthlyRupees, setMonthlyRupees] = useState('');
  const [notes, setNotes] = useState('');

  // Contribute form
  const [sourceAccountId, setSourceAccountId] = useState('');
  const [contributeRupees, setContributeRupees] = useState('');

  const [isDirty, setIsDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'error' | 'success'; message: string } | null>(
    null
  );

  const contributionTxs = useMemo(
    () =>
      transactions.filter(
        (t) => isActiveTransaction(t) && t.type === 'savings_deposit'
      ),
    [transactions]
  );

  const totalSavedPaise = savingsGoals.reduce((s, g) => s + (Number(g.savedAmountInPaise) || 0), 0);
  const totalTargetPaise = savingsGoals.reduce(
    (s, g) => s + (Number(g.targetAmountInPaise) || 0),
    0
  );

  const openCreate = () => {
    setName('');
    setTargetRupees('');
    setSavedRupees('0');
    setTargetDate('2027-12-31');
    setMonthlyRupees('');
    setNotes('');
    setIsDirty(false);
    setFeedback(null);
    setMode('create');
  };

  const openContribute = (goal: ISavingsGoal) => {
    setSelectedGoal(goal);
    setSourceAccountId(activeAccounts[0]?.id || '');
    setContributeRupees('');
    setIsDirty(false);
    setFeedback(null);
    setMode('contribute');
  };

  const handleCreateGoal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setFeedback(null);

    const targetPaise = Math.round((parseFloat(targetRupees) || 0) * 100);
    const savedPaise = Math.round((parseFloat(savedRupees) || 0) * 100);
    const monthlyPaise = Math.round((parseFloat(monthlyRupees) || 0) * 100);

    if (!name.trim() || targetPaise <= 0) {
      setFeedback({ type: 'error', message: 'Goal name and positive target amount are required.' });
      return;
    }

    try {
      setBusy(true);
      await mobileFinancialService.createSavingsGoal({
        name: name.trim(),
        targetAmountInPaise: targetPaise,
        savedAmountInPaise: Math.max(0, savedPaise),
        targetDate,
        monthlyContributionInPaise: Math.max(0, monthlyPaise),
        notes: notes.trim() || undefined,
      });
      await refreshAll({ force: true });
      setIsDirty(false);
      setMode('list');
      setFeedback({ type: 'success', message: 'Savings goal created.' });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to create goal.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleContribute = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedGoal || busy) return;
    setFeedback(null);

    const amtPaise = Math.round((parseFloat(contributeRupees) || 0) * 100);
    if (amtPaise <= 0) {
      setFeedback({ type: 'error', message: 'Contribution must be greater than zero.' });
      return;
    }
    if (!sourceAccountId) {
      setFeedback({ type: 'error', message: 'Please select a source bank account.' });
      return;
    }

    try {
      setBusy(true);
      await mobileFinancialService.contributeSavingsGoal(selectedGoal.id, {
        amountInPaise: amtPaise,
        sourceAccountId,
      });
      await refreshAll({ force: true });
      setIsDirty(false);
      setMode('list');
      setFeedback({
        type: 'success',
        message: `Contributed ${fmt(amtPaise)} to "${selectedGoal.name}".`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Contribution failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingGoal || busy) return;
    try {
      setBusy(true);
      await mobileFinancialService.deleteSavingsGoal(deletingGoal.id);
      await refreshAll({ force: true });
      setDeletingGoal(null);
      setFeedback({ type: 'success', message: `"${deletingGoal.name}" deleted.` });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to delete goal.',
      });
      setDeletingGoal(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <MobileBottomSheet
        isOpen={isOpen}
        title={
          mode === 'create'
            ? 'New Savings Goal'
            : mode === 'contribute'
            ? `Contribute · ${selectedGoal?.name || ''}`
            : 'Savings Goals'
        }
        subtitle="Milestones & contributions"
        icon={
          <div className="w-9 h-9 rounded-xl bg-emerald-500/15 text-emerald-400 flex items-center justify-center">
            <PiggyBank className="w-4 h-4" />
          </div>
        }
        headerAction={
          mode === 'list' ? (
            <button
              type="button"
              onClick={openCreate}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New</span>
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

        {mode === 'create' && (
          <form onSubmit={handleCreateGoal} className="space-y-3.5">
            <div>
              <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
                Goal Name
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setIsDirty(true);
                }}
                placeholder="e.g. Travel Fund, Laptop Upgrade"
                className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white placeholder-slate-500"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <MobileCurrencyInput
                label="Target Amount"
                value={targetRupees}
                onChange={(v) => {
                  setTargetRupees(v);
                  setIsDirty(true);
                }}
                required
              />
              <MobileCurrencyInput
                label="Initial Saved"
                value={savedRupees}
                onChange={(v) => {
                  setSavedRupees(v);
                  setIsDirty(true);
                }}
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <MobileDateField
                label="Target Date"
                value={targetDate}
                onChange={(v) => {
                  setTargetDate(v);
                  setIsDirty(true);
                }}
                required
              />
              <MobileCurrencyInput
                label="Monthly Planned"
                value={monthlyRupees}
                onChange={(v) => {
                  setMonthlyRupees(v);
                  setIsDirty(true);
                }}
              />
            </div>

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
                placeholder="Milestone details"
                className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white placeholder-slate-500"
              />
            </div>

            <button
              type="submit"
              disabled={busy}
              className="w-full py-3.5 rounded-2xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
            >
              {busy ? 'Creating...' : 'Create Savings Goal'}
            </button>
          </form>
        )}

        {mode === 'contribute' && selectedGoal && (
          <form onSubmit={handleContribute} className="space-y-3.5">
            <MobileAccountSelect
              label="Pay From Bank Account"
              accounts={activeAccounts}
              value={sourceAccountId}
              currency={currency}
              onChange={(id) => {
                setSourceAccountId(id);
                setIsDirty(true);
              }}
            />

            <MobileCurrencyInput
              label="Contribution Amount"
              value={contributeRupees}
              onChange={(v) => {
                setContributeRupees(v);
                setIsDirty(true);
              }}
              required
            />

            <button
              type="submit"
              disabled={busy || activeAccounts.length === 0}
              className="w-full py-3.5 rounded-2xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
            >
              {busy ? 'Contributing...' : 'Confirm Contribution'}
            </button>
          </form>
        )}

        {mode === 'list' && (
          <>
            <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-4 grid grid-cols-2 gap-3">
              <div>
                <span className="text-[11px] text-slate-400">Saved Across Goals</span>
                <p className="font-mono font-bold text-base text-emerald-400 mt-0.5">
                  {fmt(totalSavedPaise)}
                </p>
              </div>
              <div className="text-right">
                <span className="text-[11px] text-slate-400">Total Target</span>
                <p className="font-mono font-bold text-base text-white mt-0.5">
                  {fmt(totalTargetPaise)}
                </p>
              </div>
            </div>

            {savingsGoals.length === 0 ? (
              <MobileEmptyState
                icon={PiggyBank}
                title="No savings goals"
                description="Create a target savings goal and contribute directly from your bank accounts."
                actionLabel="Create Goal"
                onAction={openCreate}
              />
            ) : (
              <div className="space-y-2.5">
                {savingsGoals.map((goal) => {
                  const pct =
                    goal.targetAmountInPaise > 0
                      ? Math.min(
                          100,
                          Math.round((goal.savedAmountInPaise / goal.targetAmountInPaise) * 100)
                        )
                      : 0;
                  const remaining = Math.max(0, goal.targetAmountInPaise - goal.savedAmountInPaise);

                  return (
                    <div
                      key={goal.id}
                      className="rounded-2xl bg-slate-900/80 border border-slate-800 p-3.5 space-y-2.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-white truncate">{goal.name}</p>
                          <p className="text-[11px] text-slate-400 mt-0.5">
                            Target: {formatMobileTransactionDate(goal.targetDate)}
                          </p>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="font-mono text-xs font-bold text-emerald-400">
                            {pct}%
                          </span>
                          <button
                            type="button"
                            onClick={() => setDeletingGoal(goal)}
                            aria-label={`Delete ${goal.name}`}
                            className="text-rose-400 hover:text-rose-300 p-1 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
                        <div
                          className="h-full rounded-full bg-emerald-400"
                          style={{ width: `${pct}%` }}
                        />
                      </div>

                      <div className="flex items-center justify-between text-[11px] text-slate-400">
                        <span className="font-mono text-slate-200">
                          {fmt(goal.savedAmountInPaise)} / {fmt(goal.targetAmountInPaise)}
                        </span>
                        <span>Rem: {fmt(remaining)}</span>
                      </div>

                      <div className="flex items-center justify-between pt-1 border-t border-slate-800/80">
                        <span className="text-[10px] text-slate-500 font-mono">
                          {goal.monthlyContributionInPaise > 0
                            ? `${fmt(goal.monthlyContributionInPaise)}/mo planned`
                            : 'Flexible schedule'}
                        </span>
                        <button
                          type="button"
                          onClick={() => openContribute(goal)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold cursor-pointer"
                        >
                          <ArrowUpRight className="w-3 h-3" />
                          <span>Contribute</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="rounded-2xl bg-slate-900/60 border border-slate-800 px-3 py-2.5 flex items-start gap-2 text-[11px] text-slate-400">
              <Info className="w-3.5 h-3.5 text-slate-500 shrink-0 mt-0.5" />
              <span>
                Editing an existing goal&apos;s target/name is not yet supported by the backend API; you can create, contribute to, or delete goals.
              </span>
            </div>

            {contributionTxs.length > 0 && (
              <div className="space-y-2 pt-2 border-t border-slate-800">
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Contribution History ({contributionTxs.length})
                </h3>
                {contributionTxs.slice(0, 6).map((tx) => (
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
        isOpen={Boolean(deletingGoal)}
        title="Delete Savings Goal?"
        message={
          deletingGoal
            ? `Delete "${deletingGoal.name}"? Existing bank balances are preserved.`
            : ''
        }
        confirmLabel="Delete"
        tone="danger"
        isBusy={busy}
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => setDeletingGoal(null)}
      />
    </>
  );
};
