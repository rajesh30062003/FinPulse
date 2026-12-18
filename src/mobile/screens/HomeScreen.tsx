import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  ArrowLeftRight,
  CreditCard,
  Eye,
  EyeOff,
  ChevronLeft,
  ChevronRight,
  Landmark,
  Wallet,
  PiggyBank,
  ShieldAlert,
  Sparkles,
  Plus,
} from 'lucide-react';
import { useMobileAuth } from '../context/MobileAuthContext';
import { useMobileFinancial } from '../context/MobileFinancialContext';
import { useMobilePreferences } from '../context/MobilePreferencesContext';
import type { ITransaction, MobileTabId } from '../types';
import {
  formatCurrencyFromPaise,
  formatMaskedCurrency,
  formatMonthYearLabel,
} from '../utils/formatters';
import { computeLiquidityTotals } from '../utils/financialCalculations';
import { IncomeVsExpenseBarChart } from '../components/MobileFinancialCharts';
import {
  MobileEmptyState,
  MobileErrorBanner,
  MobileHomeSkeleton,
} from '../components/MobileStateViews';
import { TransactionCard } from '../components/TransactionCard';
import type { TransactionFormMode } from '../components/TransactionFormSheet';
import type { WealthModuleType } from '../components/WealthDetailSheet';
import type { MobileAiSection } from '../components/MobileAiAssistantSheet';

interface HomeScreenProps {
  onNavigateTab: (tab: MobileTabId) => void;
  onOpenTransactionForm: (mode: TransactionFormMode) => void;
  onSelectTransaction: (tx: ITransaction) => void;
  onOpenPayCard: () => void;
  onOpenBudgetManager: () => void;
  onOpenWealthModule: (mod: Exclude<WealthModuleType, null>) => void;
  onOpenAiAssistant: (section?: MobileAiSection) => void;
}

export const HomeScreen: React.FC<HomeScreenProps> = ({
  onNavigateTab,
  onOpenTransactionForm,
  onSelectTransaction,
  onOpenPayCard,
  onOpenBudgetManager,
  onOpenWealthModule,
  onOpenAiAssistant,
}) => {
  const { user } = useMobileAuth();
  const {
    profile,
    summary,
    accounts,
    cash,
    creditCards,
    budget,
    emergencyFund,
    savingsGoals,
    selectedMonthYear,
    goToPrevMonth,
    goToNextMonth,
    isLoading,
    isRefreshing,
    isMonthLoading,
    hasLoadedOnce,
    fetchError,
    sectionErrors,
    refreshAll,
  } = useMobileFinancial();
  const { hideBalancesByDefault, showDecimals } = useMobilePreferences();

  const [hideBalances, setHideBalances] = useState(hideBalancesByDefault);

  useEffect(() => {
    setHideBalances(hideBalancesByDefault);
  }, [hideBalancesByDefault]);

  const currency = profile?.currency || user?.currency || 'INR';
  const maskValue = (paise: number | null | undefined) => {
    if (paise === null || paise === undefined || !Number.isFinite(paise)) return '—';
    return hideBalances
      ? formatMaskedCurrency(currency)
      : formatCurrencyFromPaise(paise, currency, showDecimals);
  };

  const liquidity = useMemo(
    () => computeLiquidityTotals(accounts, cash),
    [accounts, cash]
  );

  const totalLiquidPaise = useMemo(() => {
    if (summary) return summary.totalAvailableMoneyPaise;
    if (!sectionErrors.accounts && !sectionErrors.cash && (accounts.length > 0 || cash !== null)) {
      return liquidity.totalLiquidPaise;
    }
    return null;
  }, [
    summary,
    sectionErrors.accounts,
    sectionErrors.cash,
    accounts.length,
    cash,
    liquidity.totalLiquidPaise,
  ]);

  const bankBalancePaise = summary
    ? summary.totalBankPaise
    : !sectionErrors.accounts && accounts.length > 0
    ? liquidity.totalBankPaise
    : null;

  const cashBalancePaise = summary
    ? summary.totalCashPaise
    : !sectionErrors.cash && cash !== null
    ? liquidity.totalCashPaise
    : null;

  const monthlyIncomePaise = summary ? summary.totalMonthlyIncomePaise : null;
  const monthlyExpensePaise = summary ? summary.totalMonthlyExpensesPaise : null;

  const monthlyBudgetPaise = budget?.totalBudgetPaise ?? summary?.monthlyBudgetPaise ?? null;
  const remainingBudgetPaise =
    budget?.remainingBudgetPaise !== undefined
      ? Math.max(0, budget.remainingBudgetPaise)
      : summary?.remainingBudgetPaise !== undefined
      ? Math.max(0, summary.remainingBudgetPaise)
      : null;

  const budgetPercent = useMemo(() => {
    if (budget?.budgetUtilizationPercent !== undefined) {
      return Math.min(100, Math.max(0, budget.budgetUtilizationPercent));
    }
    if (summary?.budgetUtilizationPercent !== undefined) {
      return Math.min(100, Math.max(0, summary.budgetUtilizationPercent));
    }
    if (monthlyBudgetPaise && monthlyBudgetPaise > 0 && monthlyExpensePaise !== null) {
      return Math.min(100, Math.round((monthlyExpensePaise / monthlyBudgetPaise) * 100));
    }
    return 0;
  }, [budget, summary, monthlyBudgetPaise, monthlyExpensePaise]);

  const budgetBuckets = useMemo(() => {
    if (!budget?.actuals) return [];
    return [
      {
        id: 'essential',
        label: 'Essential',
        pct: budget.actuals.Essential.utilizationPercent,
        accentClass: 'bg-indigo-500',
      },
      {
        id: 'fun',
        label: 'Fun & Lifestyle',
        pct: budget.actuals.Fun.utilizationPercent,
        accentClass: 'bg-sky-400',
      },
      {
        id: 'investment',
        label: 'Investments',
        pct: budget.actuals.Investment.utilizationPercent,
        accentClass: 'bg-emerald-400',
      },
    ];
  }, [budget]);

  const totalSavingsPaise = useMemo(() => {
    if (summary) return summary.totalSavingsPaise;
    return savingsGoals.reduce((sum, g) => sum + (Number(g.savedAmountInPaise) || 0), 0);
  }, [summary, savingsGoals]);

  const totalSavingsTargetPaise = useMemo(
    () => savingsGoals.reduce((sum, g) => sum + (Number(g.targetAmountInPaise) || 0), 0),
    [savingsGoals]
  );

  const efBalancePaise =
    emergencyFund?.currentBalanceInPaise ?? summary?.emergencyFundBalancePaise ?? null;
  const efTargetPaise =
    emergencyFund?.targetAmountInPaise ?? summary?.emergencyFundTargetPaise ?? null;
  const efPercent =
    efBalancePaise !== null && efTargetPaise && efTargetPaise > 0
      ? Math.min(100, Math.round((efBalancePaise / efTargetPaise) * 100))
      : 0;

  const recentTransactions = summary?.recentTransactions ?? [];
  const monthLabel = formatMonthYearLabel(selectedMonthYear);

  if (isLoading && !hasLoadedOnce) {
    return <MobileHomeSkeleton />;
  }

  return (
    <div className="space-y-5">
      {fetchError && (
        <MobileErrorBanner
          message={fetchError}
          onRetry={() => void refreshAll({ force: true })}
          isRetrying={isRefreshing}
        />
      )}

      {/* Total Balance Hero Card */}
      <section className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-[#162044] via-[#111936] to-[#0D1326] border border-indigo-400/20 p-5 shadow-xl shadow-black/40">
        <div className="absolute -top-12 -right-12 w-40 h-40 rounded-full bg-indigo-500/15 blur-2xl pointer-events-none" />
        <div className="absolute -bottom-12 -left-10 w-36 h-36 rounded-full bg-blue-500/10 blur-2xl pointer-events-none" />

        <div className="relative space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <span className="text-[11px] font-semibold uppercase tracking-wider text-indigo-300">
                Total Liquid Balance
              </span>
              <div className="flex items-center gap-1.5 mt-1">
                <button
                  type="button"
                  onClick={goToPrevMonth}
                  aria-label="Previous month"
                  className="w-6 h-6 rounded-lg bg-white/8 hover:bg-white/15 flex items-center justify-center text-slate-300 cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <span className="text-[11px] font-medium text-slate-300 min-w-[92px] text-center">
                  {monthLabel}
                  {isMonthLoading ? ' · …' : ''}
                </span>
                <button
                  type="button"
                  onClick={goToNextMonth}
                  aria-label="Next month"
                  className="w-6 h-6 rounded-lg bg-white/8 hover:bg-white/15 flex items-center justify-center text-slate-300 cursor-pointer"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setHideBalances((v) => !v)}
              aria-label={hideBalances ? 'Show balances' : 'Hide balances'}
              className="w-9 h-9 rounded-xl bg-white/8 hover:bg-white/12 border border-white/10 flex items-center justify-center text-slate-200 transition-colors cursor-pointer"
            >
              {hideBalances ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>

          <div className="font-mono font-bold text-3xl tracking-tight text-white">
            {maskValue(totalLiquidPaise)}
          </div>

          <div className="grid grid-cols-2 gap-2.5 pt-1">
            <div className="rounded-2xl bg-white/[0.05] border border-white/10 px-3 py-2.5">
              <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                <Landmark className="w-3.5 h-3.5 text-sky-400" />
                <span>Bank Accounts</span>
              </div>
              <div className="font-mono font-semibold text-sm text-white mt-1">
                {maskValue(bankBalancePaise)}
              </div>
            </div>
            <div className="rounded-2xl bg-white/[0.05] border border-white/10 px-3 py-2.5">
              <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                <Wallet className="w-3.5 h-3.5 text-emerald-400" />
                <span>Cash Wallet</span>
              </div>
              <div className="font-mono font-semibold text-sm text-white mt-1">
                {maskValue(cashBalancePaise)}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Income & Expense Summary */}
      <section className="grid grid-cols-2 gap-3">
        <div className="rounded-2xl bg-[#111827]/90 border border-slate-800/80 p-4 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-400">Income</span>
            <span className="w-7 h-7 rounded-xl bg-emerald-500/15 text-emerald-400 flex items-center justify-center">
              <ArrowDownLeft className="w-4 h-4" />
            </span>
          </div>
          <div className="font-mono font-bold text-lg text-emerald-400">
            {maskValue(monthlyIncomePaise)}
          </div>
          <p className="text-[11px] text-slate-500">{monthLabel} inflow</p>
        </div>

        <div className="rounded-2xl bg-[#111827]/90 border border-slate-800/80 p-4 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-400">Expenses</span>
            <span className="w-7 h-7 rounded-xl bg-rose-500/15 text-rose-400 flex items-center justify-center">
              <ArrowUpRight className="w-4 h-4" />
            </span>
          </div>
          <div className="font-mono font-bold text-lg text-white">
            {maskValue(monthlyExpensePaise)}
          </div>
          <p className="text-[11px] text-slate-500">Ordinary monthly spend</p>
        </div>
      </section>

      {/* Compact Income vs Expense Visual Pulse */}
      {!hideBalances && ((monthlyIncomePaise ?? 0) > 0 || (monthlyExpensePaise ?? 0) > 0) && (
        <section className="rounded-3xl bg-[#111827]/90 border border-slate-800/80 p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="font-display font-bold text-sm text-white">Monthly Cash Flow</h2>
              <p className="text-[11px] text-slate-400 mt-0.5">{monthLabel} income vs expenses</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigateTab('insights')}
              className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-400 hover:text-indigo-300 cursor-pointer"
            >
              <span>Full Charts</span>
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
          <IncomeVsExpenseBarChart
            incomePaise={monthlyIncomePaise ?? 0}
            expensePaise={monthlyExpensePaise ?? 0}
            investmentPaise={summary?.totalMonthlyInvestmentDepositsPaise ?? 0}
            currency={currency}
            showDecimals={showDecimals}
            height={160}
          />
        </section>
      )}

      {/* Quick Actions */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between px-0.5">
          <h2 className="font-display font-semibold text-xs uppercase tracking-wider text-slate-400">
            Quick Actions
          </h2>
          <button
            type="button"
            onClick={() => onOpenTransactionForm('expense')}
            className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-400 hover:text-indigo-300 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New Entry</span>
          </button>
        </div>

        <div className="grid grid-cols-4 gap-2.5">
          <button
            type="button"
            onClick={() => onOpenTransactionForm('expense')}
            className="rounded-2xl bg-[#111827]/90 border border-slate-800/80 p-3 flex flex-col items-center gap-2 hover:border-indigo-500/40 active:scale-95 transition-all cursor-pointer"
          >
            <div className="w-10 h-10 rounded-2xl bg-rose-500/15 text-rose-400 flex items-center justify-center">
              <ArrowUpRight className="w-5 h-5" />
            </div>
            <span className="text-[11px] font-medium text-slate-200">Expense</span>
          </button>

          <button
            type="button"
            onClick={() => onOpenTransactionForm('income')}
            className="rounded-2xl bg-[#111827]/90 border border-slate-800/80 p-3 flex flex-col items-center gap-2 hover:border-indigo-500/40 active:scale-95 transition-all cursor-pointer"
          >
            <div className="w-10 h-10 rounded-2xl bg-emerald-500/15 text-emerald-400 flex items-center justify-center">
              <ArrowDownLeft className="w-5 h-5" />
            </div>
            <span className="text-[11px] font-medium text-slate-200">Income</span>
          </button>

          <button
            type="button"
            onClick={() => onOpenTransactionForm('transfer')}
            className="rounded-2xl bg-[#111827]/90 border border-slate-800/80 p-3 flex flex-col items-center gap-2 hover:border-indigo-500/40 active:scale-95 transition-all cursor-pointer"
          >
            <div className="w-10 h-10 rounded-2xl bg-sky-500/15 text-sky-400 flex items-center justify-center">
              <ArrowLeftRight className="w-5 h-5" />
            </div>
            <span className="text-[11px] font-medium text-slate-200">Transfer</span>
          </button>

          <button
            type="button"
            onClick={onOpenPayCard}
            className="rounded-2xl bg-[#111827]/90 border border-slate-800/80 p-3 flex flex-col items-center gap-2 hover:border-indigo-500/40 active:scale-95 transition-all cursor-pointer"
          >
            <div className="w-10 h-10 rounded-2xl bg-amber-500/15 text-amber-400 flex items-center justify-center">
              <CreditCard className="w-5 h-5" />
            </div>
            <span className="text-[11px] font-medium text-slate-200">Pay Card</span>
          </button>
        </div>
      </section>

      {/* Account Balances Snapshot */}
      <section className="rounded-3xl bg-[#111827]/90 border border-slate-800/80 p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="font-display font-bold text-sm text-white">Account Balances</h2>
            <p className="text-[11px] text-slate-400 mt-0.5">
              {liquidity.activeAccounts.length} active bank account{liquidity.activeAccounts.length === 1 ? '' : 's'} + cash
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigateTab('accounts')}
            className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-400 hover:text-indigo-300 cursor-pointer"
          >
            <span>Manage</span>
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>

        {sectionErrors.accounts && accounts.length === 0 ? (
          <p className="text-xs text-rose-300">{sectionErrors.accounts}</p>
        ) : liquidity.activeAccounts.length === 0 && !cash ? (
          <p className="text-xs text-slate-400">No active bank or cash accounts found.</p>
        ) : (
          <div className="space-y-2">
            {liquidity.activeAccounts.slice(0, 3).map((acc) => (
              <div
                key={acc.id}
                onClick={() => onNavigateTab('accounts')}
                className="rounded-2xl bg-slate-950/60 border border-slate-800/70 px-3 py-2.5 flex items-center justify-between gap-2 cursor-pointer"
              >
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-white truncate">
                    {acc.accountNickname || acc.bankName}
                  </p>
                  <p className="text-[10px] text-slate-400 truncate">
                    {acc.bankName} · {acc.accountType} · {acc.accountNumberMasked}
                  </p>
                </div>
                <span className="font-mono text-xs font-bold text-white shrink-0">
                  {maskValue(acc.balanceInPaise)}
                </span>
              </div>
            ))}
            {cash && (
              <div
                onClick={() => onNavigateTab('accounts')}
                className="rounded-2xl bg-slate-950/60 border border-slate-800/70 px-3 py-2.5 flex items-center justify-between gap-2 cursor-pointer"
              >
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-white truncate">Cash Wallet</p>
                  <p className="text-[10px] text-slate-400 truncate">
                    {cash.notes || 'Physical cash on hand'}
                  </p>
                </div>
                <span className="font-mono text-xs font-bold text-emerald-400 shrink-0">
                  {maskValue(cash.balanceInPaise)}
                </span>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Budget Overview */}
      <section
        onClick={onOpenBudgetManager}
        className="rounded-3xl bg-[#111827]/90 border border-slate-800/80 hover:border-indigo-500/30 p-4 space-y-3.5 cursor-pointer transition-colors"
      >
        <div className="flex items-center justify-between">
          <div>
            <h2 className="font-display font-bold text-sm text-white">Monthly Budget Overview</h2>
            <p className="text-[11px] text-slate-400 mt-0.5">
              {monthlyBudgetPaise !== null && remainingBudgetPaise !== null
                ? `${maskValue(remainingBudgetPaise)} remaining of ${maskValue(monthlyBudgetPaise)}`
                : sectionErrors.budget || 'Tap to configure budget'}
            </p>
          </div>
          <span className="px-2.5 py-1 rounded-full bg-indigo-500/15 text-indigo-300 font-mono text-xs font-semibold">
            {budgetPercent}%
          </span>
        </div>

        <div className="h-2.5 w-full rounded-full bg-slate-800 overflow-hidden">
          <div
            className={`h-full rounded-full transition-all ${
              budgetPercent >= 100
                ? 'bg-rose-500'
                : 'bg-gradient-to-r from-indigo-500 via-blue-500 to-sky-400'
            }`}
            style={{ width: `${Math.min(100, budgetPercent)}%` }}
          />
        </div>

        {budgetBuckets.length > 0 && (
          <div className="grid grid-cols-3 gap-2 pt-1">
            {budgetBuckets.map((bucket) => {
              const pct = Math.min(100, Math.max(0, bucket.pct));
              return (
                <div
                  key={bucket.id}
                  className="rounded-2xl bg-slate-950/60 border border-slate-800/70 p-2.5 space-y-1.5"
                >
                  <div className="text-[10px] font-medium text-slate-400 truncate">{bucket.label}</div>
                  <div className="font-mono text-xs font-semibold text-white">{pct}%</div>
                  <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
                    <div className={`h-full rounded-full ${bucket.accentClass}`} style={{ width: `${pct}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Savings & Reserve Overview */}
      <section className="grid grid-cols-2 gap-3">
        <div
          onClick={() => onOpenWealthModule('savings-goals')}
          className="rounded-2xl bg-[#111827]/90 border border-slate-800/80 p-4 space-y-2 cursor-pointer hover:border-emerald-500/30 transition-colors"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-400">Savings Goals</span>
            <span className="w-7 h-7 rounded-xl bg-emerald-500/15 text-emerald-400 flex items-center justify-center">
              <PiggyBank className="w-4 h-4" />
            </span>
          </div>
          <div className="font-mono font-bold text-base text-white">
            {maskValue(totalSavingsPaise)}
          </div>
          <p className="text-[11px] text-slate-500 truncate">
            {savingsGoals.length} goal{savingsGoals.length === 1 ? '' : 's'}
            {totalSavingsTargetPaise > 0 ? ` · ${maskValue(totalSavingsTargetPaise)} target` : ''}
          </p>
        </div>

        <div
          onClick={() => onOpenWealthModule('emergency-fund')}
          className="rounded-2xl bg-[#111827]/90 border border-slate-800/80 p-4 space-y-2 cursor-pointer hover:border-amber-500/30 transition-colors"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-400">Emergency Fund</span>
            <span className="w-7 h-7 rounded-xl bg-amber-500/15 text-amber-400 flex items-center justify-center">
              <ShieldAlert className="w-4 h-4" />
            </span>
          </div>
          <div className="font-mono font-bold text-base text-white">
            {maskValue(efBalancePaise)}
          </div>
          <p className="text-[11px] text-slate-500">{efPercent}% of target</p>
        </div>
      </section>

      {/* FinPulse AI Advisor Quick Entry */}
      <button
        type="button"
        onClick={() => onOpenAiAssistant('chat')}
        className="w-full text-left rounded-3xl bg-gradient-to-r from-indigo-950/70 via-[#111827] to-blue-950/70 border border-indigo-500/30 hover:border-indigo-400/50 p-4 flex items-center justify-between gap-3 cursor-pointer transition-colors"
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-2xl bg-indigo-500/20 border border-indigo-400/30 text-indigo-300 flex items-center justify-center shrink-0">
            <Sparkles className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="font-display font-bold text-sm text-white">FinPulse AI Advisor</span>
              <span className="px-2 py-0.5 rounded-full bg-indigo-500/20 text-indigo-300 text-[10px] font-semibold">
                AI
              </span>
            </div>
            <p className="text-[11px] text-slate-400 truncate mt-0.5">
              Ask about spending, affordability in ₹, budget risks &amp; goals
            </p>
          </div>
        </div>
        <ChevronRight className="w-4 h-4 text-indigo-300 shrink-0" />
      </button>

      {/* Recent Transactions */}
      <section className="rounded-3xl bg-[#111827]/90 border border-slate-800/80 p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="font-display font-bold text-sm text-white">Recent Transactions</h2>
            <p className="text-[11px] text-slate-400 mt-0.5">{monthLabel}</p>
          </div>
          <button
            type="button"
            onClick={() => onNavigateTab('transactions')}
            className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-400 hover:text-indigo-300 cursor-pointer"
          >
            <span>See all</span>
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>

        {recentTransactions.length === 0 ? (
          <MobileEmptyState
            title={`No activity in ${monthLabel}`}
            description="Tap Add Expense or Income above to record your first transaction for this month."
          />
        ) : (
          <div className="space-y-2">
            {recentTransactions.slice(0, 5).map((tx) => (
              <TransactionCard
                key={tx.id}
                tx={tx}
                accounts={accounts}
                creditCards={creditCards}
                currency={currency}
                showDecimals={showDecimals}
                hideAmount={hideBalances}
                onSelect={onSelectTransaction}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
