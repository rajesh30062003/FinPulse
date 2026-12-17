import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  PieChart,
  Save,
} from 'lucide-react';
import { useMobileAuth } from '../context/MobileAuthContext';
import { useMobileFinancial } from '../context/MobileFinancialContext';
import { useMobilePreferences } from '../context/MobilePreferencesContext';
import { mobileFinancialService } from '../services/mobileFinancialService';
import {
  formatCurrencyFromPaise,
  formatMonthYearLabel,
} from '../utils/formatters';
import {
  MobileBottomSheet,
  MobileCurrencyInput,
  MobileFeedbackBanner,
} from './MobileFormFields';

interface BudgetManagerSheetProps {
  isOpen: boolean;
  onClose: () => void;
  onSaved?: (msg: string) => void;
}

export const BudgetManagerSheet: React.FC<BudgetManagerSheetProps> = ({
  isOpen,
  onClose,
  onSaved,
}) => {
  const { user } = useMobileAuth();
  const {
    profile,
    budget,
    summary,
    selectedMonthYear,
    goToPrevMonth,
    goToNextMonth,
    isMonthLoading,
    refreshAll,
  } = useMobileFinancial();
  const { showDecimals } = useMobilePreferences();

  const currency = profile?.currency || user?.currency || 'INR';
  const fmt = (paise: number) => formatCurrencyFromPaise(paise, currency, showDecimals);

  const [totalBudgetRupees, setTotalBudgetRupees] = useState('');
  const [essentialRupees, setEssentialRupees] = useState('');
  const [funRupees, setFunRupees] = useState('');
  const [investmentRupees, setInvestmentRupees] = useState('');
  const [emergencyRupees, setEmergencyRupees] = useState('');
  const [savingsRupees, setSavingsRupees] = useState('');
  const [carryForward, setCarryForward] = useState(false);
  const [isDirty, setIsDirty] = useState(false);
  const [savingTotal, setSavingTotal] = useState(false);
  const [savingBuckets, setSavingBuckets] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'error' | 'success'; message: string } | null>(
    null
  );

  useEffect(() => {
    if (!isOpen) return;
    setFeedback(null);
    setIsDirty(false);
    const totalPaise =
      budget?.totalBudgetPaise ??
      budget?.allocation?.totalBudgetInPaise ??
      summary?.monthlyBudgetPaise ??
      4000000;
    setTotalBudgetRupees((totalPaise / 100).toString());

    if (budget?.allocation) {
      const a = budget.allocation;
      setEssentialRupees((a.essentialBudgetInPaise / 100).toString());
      setFunRupees((a.funBudgetInPaise / 100).toString());
      setInvestmentRupees((a.investmentBudgetInPaise / 100).toString());
      setEmergencyRupees((a.emergencyBudgetInPaise / 100).toString());
      setSavingsRupees((a.savingsBudgetInPaise / 100).toString());
      setCarryForward(Boolean(a.carryForwardEnabled));
    } else if (budget?.actuals) {
      setEssentialRupees((budget.actuals.Essential.budgetPaise / 100).toString());
      setFunRupees((budget.actuals.Fun.budgetPaise / 100).toString());
      setInvestmentRupees((budget.actuals.Investment.budgetPaise / 100).toString());
      setEmergencyRupees((budget.actuals.EmergencyFund.budgetPaise / 100).toString());
      setSavingsRupees((budget.actuals.Savings.budgetPaise / 100).toString());
      setCarryForward(false);
    } else {
      setEssentialRupees('0');
      setFunRupees('0');
      setInvestmentRupees('0');
      setEmergencyRupees('0');
      setSavingsRupees('0');
      setCarryForward(false);
    }
  }, [isOpen, budget, summary, selectedMonthYear]);

  const totalBudgetNum = parseFloat(totalBudgetRupees) || 0;
  const totalPlannedNum =
    (parseFloat(essentialRupees) || 0) +
    (parseFloat(funRupees) || 0) +
    (parseFloat(investmentRupees) || 0) +
    (parseFloat(emergencyRupees) || 0) +
    (parseFloat(savingsRupees) || 0);
  const unallocatedRupees = totalBudgetNum - totalPlannedNum;
  const isOverAllocated = unallocatedRupees < 0;

  const eligibleExpensesPaise =
    budget?.eligibleExpensesPaise ?? summary?.totalMonthlyExpensesPaise ?? 0;
  const remainingPaise = Math.round(totalBudgetNum * 100) - eligibleExpensesPaise;
  const utilizationPct =
    totalBudgetNum > 0
      ? Math.round((eligibleExpensesPaise / Math.round(totalBudgetNum * 100)) * 100)
      : 0;
  const isOverBudget = remainingPaise < 0;

  const handleSaveTotal = async () => {
    if (savingTotal) return;
    setFeedback(null);
    const num = parseFloat(totalBudgetRupees);
    if (isNaN(num) || num <= 0) {
      setFeedback({
        type: 'error',
        message: 'Total monthly budget must be greater than zero.',
      });
      return;
    }
    try {
      setSavingTotal(true);
      await mobileFinancialService.updateTotalBudget({
        monthYear: selectedMonthYear,
        totalBudgetInPaise: Math.round(num * 100),
      });
      await refreshAll({ force: true });
      setIsDirty(false);
      setFeedback({
        type: 'success',
        message: `Total monthly budget updated for ${formatMonthYearLabel(selectedMonthYear)}.`,
      });
      onSaved?.('Monthly budget ceiling updated.');
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to update total budget.',
      });
    } finally {
      setSavingTotal(false);
    }
  };

  const handleSaveAllocations = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingBuckets) return;
    setFeedback(null);

    const values = [
      essentialRupees,
      funRupees,
      investmentRupees,
      emergencyRupees,
      savingsRupees,
    ].map((v) => parseFloat(v) || 0);

    if (values.some((v) => v < 0)) {
      setFeedback({ type: 'error', message: 'Bucket allocations cannot be negative.' });
      return;
    }

    try {
      setSavingBuckets(true);
      await mobileFinancialService.updateBudget({
        monthYear: selectedMonthYear,
        essentialBudgetInPaise: Math.round((parseFloat(essentialRupees) || 0) * 100),
        funBudgetInPaise: Math.round((parseFloat(funRupees) || 0) * 100),
        investmentBudgetInPaise: Math.round((parseFloat(investmentRupees) || 0) * 100),
        emergencyBudgetInPaise: Math.round((parseFloat(emergencyRupees) || 0) * 100),
        savingsBudgetInPaise: Math.round((parseFloat(savingsRupees) || 0) * 100),
        carryForwardEnabled: carryForward,
      });
      await refreshAll({ force: true });
      setIsDirty(false);
      setFeedback({
        type: 'success',
        message: `5-bucket allocations saved for ${formatMonthYearLabel(selectedMonthYear)}.`,
      });
      onSaved?.('Budget allocations updated.');
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to save allocations.',
      });
    } finally {
      setSavingBuckets(false);
    }
  };

  const actuals = budget?.actuals;

  return (
    <MobileBottomSheet
      isOpen={isOpen}
      title="Monthly Budget Manager"
      subtitle="5-bucket allocations & spending ceiling"
      icon={
        <div className="w-9 h-9 rounded-xl bg-indigo-500/15 text-indigo-400 flex items-center justify-center">
          <PieChart className="w-4 h-4" />
        </div>
      }
      isDirty={isDirty && !savingTotal && !savingBuckets}
      onClose={onClose}
    >
      {/* Month selector */}
      <div className="flex items-center justify-between rounded-2xl bg-slate-900/90 border border-slate-800 px-3 py-2">
        <button
          type="button"
          onClick={goToPrevMonth}
          aria-label="Previous month"
          className="w-8 h-8 rounded-xl bg-slate-800 text-slate-300 flex items-center justify-center cursor-pointer"
        >
          <ChevronLeft className="w-4 h-4" />
        </button>
        <span className="text-xs font-semibold text-white">
          {formatMonthYearLabel(selectedMonthYear)}
          {isMonthLoading ? ' · …' : ''}
        </span>
        <button
          type="button"
          onClick={goToNextMonth}
          aria-label="Next month"
          className="w-8 h-8 rounded-xl bg-slate-800 text-slate-300 flex items-center justify-center cursor-pointer"
        >
          <ChevronRight className="w-4 h-4" />
        </button>
      </div>

      {feedback && (
        <MobileFeedbackBanner
          type={feedback.type}
          message={feedback.message}
          onDismiss={() => setFeedback(null)}
        />
      )}

      {(isOverBudget || isOverAllocated) && (
        <div className="rounded-2xl bg-amber-950/40 border border-amber-500/40 p-3 flex items-start gap-2.5 text-xs text-amber-200">
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <div className="space-y-1">
            {isOverBudget && (
              <p>
                Over monthly spending budget by{' '}
                <strong className="font-mono">{fmt(Math.abs(remainingPaise))}</strong>.
              </p>
            )}
            {isOverAllocated && (
              <p>
                Planned bucket allocations exceed total budget ceiling by{' '}
                <strong className="font-mono">
                  {fmt(Math.abs(Math.round(unallocatedRupees * 100)))}
                </strong>
                .
              </p>
            )}
          </div>
        </div>
      )}

      {/* Utilization summary */}
      <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-3.5 space-y-2.5">
        <div className="grid grid-cols-2 gap-3 text-xs">
          <div>
            <span className="text-[10px] text-slate-400">Spent ({utilizationPct}%)</span>
            <p className="font-mono font-bold text-sm text-white mt-0.5">
              {fmt(eligibleExpensesPaise)}
            </p>
          </div>
          <div className="text-right">
            <span className="text-[10px] text-slate-400">
              {remainingPaise < 0 ? 'Exceeded By' : 'Remaining'}
            </span>
            <p
              className={`font-mono font-bold text-sm mt-0.5 ${
                remainingPaise < 0 ? 'text-rose-400' : 'text-emerald-400'
              }`}
            >
              {fmt(Math.abs(remainingPaise))}
            </p>
          </div>
        </div>
        <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
          <div
            className={`h-full rounded-full ${
              isOverBudget ? 'bg-rose-500' : 'bg-indigo-500'
            }`}
            style={{ width: `${Math.min(100, Math.max(0, utilizationPct))}%` }}
          />
        </div>
      </div>

      {/* Total monthly budget ceiling */}
      <div className="rounded-2xl bg-slate-900/80 border border-slate-800 p-3.5 space-y-3">
        <MobileCurrencyInput
          label="Total Monthly Spending Ceiling"
          value={totalBudgetRupees}
          onChange={(val) => {
            setTotalBudgetRupees(val);
            setIsDirty(true);
          }}
          required
        />
        <button
          type="button"
          onClick={() => void handleSaveTotal()}
          disabled={savingTotal}
          className="w-full py-2.5 rounded-2xl bg-slate-800 hover:bg-slate-700 disabled:opacity-60 text-indigo-200 text-xs font-semibold cursor-pointer"
        >
          {savingTotal ? 'Updating Ceiling...' : 'Update Total Budget Ceiling'}
        </button>
      </div>

      {/* 5-bucket form */}
      <form onSubmit={handleSaveAllocations} className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold text-white">5-Bucket Allocations</h3>
          <span className="text-[11px] font-mono text-slate-400">
            Planned: {fmt(Math.round(totalPlannedNum * 100))}
          </span>
        </div>

        {(
          [
            {
              label: '1. Essential',
              val: essentialRupees,
              set: setEssentialRupees,
              actual: actuals?.Essential,
            },
            {
              label: '2. Fun & Lifestyle',
              val: funRupees,
              set: setFunRupees,
              actual: actuals?.Fun,
            },
            {
              label: '3. Investment',
              val: investmentRupees,
              set: setInvestmentRupees,
              actual: actuals?.Investment,
            },
            {
              label: '4. Emergency Fund',
              val: emergencyRupees,
              set: setEmergencyRupees,
              actual: actuals?.EmergencyFund,
            },
            {
              label: '5. Savings Goals',
              val: savingsRupees,
              set: setSavingsRupees,
              actual: actuals?.Savings,
            },
          ] as const
        ).map((bucket) => (
          <div
            key={bucket.label}
            className="rounded-2xl bg-slate-900/70 border border-slate-800/80 p-3 space-y-2"
          >
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-semibold text-slate-200">{bucket.label}</span>
              {bucket.actual && (
                <span className="font-mono text-slate-400">
                  Actual: {fmt(bucket.actual.spentPaise)} ({bucket.actual.utilizationPercent}%)
                </span>
              )}
            </div>
            <MobileCurrencyInput
              label=""
              value={bucket.val}
              onChange={(val) => {
                bucket.set(val);
                setIsDirty(true);
              }}
            />
          </div>
        ))}

        <label className="flex items-center gap-2.5 text-xs text-slate-300 cursor-pointer px-1">
          <input
            type="checkbox"
            checked={carryForward}
            onChange={(e) => {
              setCarryForward(e.target.checked);
              setIsDirty(true);
            }}
            className="rounded border-slate-700 bg-slate-950 text-indigo-600"
          />
          <span>Carry forward unused allocations</span>
        </label>

        <button
          type="submit"
          disabled={savingBuckets}
          className="w-full py-3.5 rounded-2xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
        >
          <Save className="w-4 h-4" />
          <span>{savingBuckets ? 'Saving Allocations...' : 'Save Bucket Allocations'}</span>
        </button>
      </form>
    </MobileBottomSheet>
  );
};
