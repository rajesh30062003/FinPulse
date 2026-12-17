import React, { useMemo, useState } from 'react';
import {
  BarChart3,
  ChevronLeft,
  ChevronRight,
  Landmark,
  PiggyBank,
  Settings2,
  ShieldAlert,
  TrendingUp,
} from 'lucide-react';
import { useMobileAuth } from '../context/MobileAuthContext';
import { useMobileFinancial } from '../context/MobileFinancialContext';
import { useMobilePreferences } from '../context/MobilePreferencesContext';
import type { MobileAnalyticsPeriod } from '../types';
import {
  formatCurrencyFromPaise,
  formatMaskedCurrency,
  formatMonthYearLabel,
} from '../utils/formatters';
import {
  MobileEmptyState,
  MobileErrorBanner,
  MobileHomeSkeleton,
} from '../components/MobileStateViews';
import type { WealthModuleType } from '../components/WealthDetailSheet';

const BUCKET_COLORS: Record<string, string> = {
  Essential: 'bg-indigo-500',
  Fun: 'bg-sky-400',
  Investment: 'bg-emerald-400',
  'Emergency Fund': 'bg-amber-400',
  Savings: 'bg-purple-400',
};

interface InsightsScreenProps {
  onOpenBudgetManager: () => void;
  onOpenWealthModule: (mod: Exclude<WealthModuleType, null>) => void;
}

export const InsightsScreen: React.FC<InsightsScreenProps> = ({
  onOpenBudgetManager,
  onOpenWealthModule,
}) => {
  const { user } = useMobileAuth();
  const {
    profile,
    analytics,
    budget,
    investments,
    fixedDeposits,
    emergencyFund,
    savingsGoals,
    selectedMonthYear,
    selectedYear,
    analyticsPeriod,
    setAnalyticsPeriod,
    goToPrevMonth,
    goToNextMonth,
    isLoading,
    isRefreshing,
    isMonthLoading,
    hasLoadedOnce,
    sectionErrors,
    refreshAll,
  } = useMobileFinancial();
  const { hideBalancesByDefault, showDecimals } = useMobilePreferences();

  const [categoryMode, setCategoryMode] = useState<'sub' | 'main'>('sub');

  const currency = profile?.currency || user?.currency || 'INR';
  const fmt = (paise: number) =>
    hideBalancesByDefault
      ? formatMaskedCurrency(currency)
      : formatCurrencyFromPaise(paise, currency, showDecimals);

  const periodLabel =
    analyticsPeriod === 'yearly'
      ? `Year ${selectedYear}`
      : analyticsPeriod === 'weekly'
      ? `${formatMonthYearLabel(selectedMonthYear)} · Weekly`
      : formatMonthYearLabel(selectedMonthYear);

  const summary = analytics?.summary;
  const budgetAnalytics = analytics?.budgetAnalytics;

  const budgetBuckets = useMemo(() => {
    if (budgetAnalytics?.buckets?.length) {
      return budgetAnalytics.buckets;
    }
    if (!budget?.actuals) return [];
    return [
      {
        category: 'Essential',
        budgetPaise: budget.actuals.Essential.budgetPaise,
        actualPaise: budget.actuals.Essential.spentPaise,
        utilizationPercent: budget.actuals.Essential.utilizationPercent,
      },
      {
        category: 'Fun',
        budgetPaise: budget.actuals.Fun.budgetPaise,
        actualPaise: budget.actuals.Fun.spentPaise,
        utilizationPercent: budget.actuals.Fun.utilizationPercent,
      },
      {
        category: 'Investment',
        budgetPaise: budget.actuals.Investment.budgetPaise,
        actualPaise: budget.actuals.Investment.spentPaise,
        utilizationPercent: budget.actuals.Investment.utilizationPercent,
      },
      {
        category: 'Emergency Fund',
        budgetPaise: budget.actuals.EmergencyFund.budgetPaise,
        actualPaise: budget.actuals.EmergencyFund.spentPaise,
        utilizationPercent: budget.actuals.EmergencyFund.utilizationPercent,
      },
      {
        category: 'Savings',
        budgetPaise: budget.actuals.Savings.budgetPaise,
        actualPaise: budget.actuals.Savings.spentPaise,
        utilizationPercent: budget.actuals.Savings.utilizationPercent,
      },
    ];
  }, [budgetAnalytics, budget]);

  const spendingCategories = useMemo(() => {
    if (!analytics) return [];
    if (categoryMode === 'main') {
      return analytics.expenseByMainCategory.map((item) => ({
        name: item.category,
        amountInPaise: item.amountInPaise,
        count: item.count,
        percentage: item.percentage,
      }));
    }
    return analytics.expenseBySubCategory.map((item) => ({
      name: item.subCategory || item.mainCategory,
      amountInPaise: item.amountInPaise,
      count: item.count,
      percentage: item.percentage,
    }));
  }, [analytics, categoryMode]);

  const activeFDs = useMemo(
    () => fixedDeposits.filter((fd) => fd.status === 'Active' || fd.status === 'Matured'),
    [fixedDeposits]
  );
  const fdTotalPrincipalPaise = useMemo(
    () => activeFDs.reduce((sum, fd) => sum + (Number(fd.principalInPaise) || 0), 0),
    [activeFDs]
  );

  const totalSavingsPaise = useMemo(
    () => savingsGoals.reduce((sum, g) => sum + (Number(g.savedAmountInPaise) || 0), 0),
    [savingsGoals]
  );
  const totalSavingsTargetPaise = useMemo(
    () => savingsGoals.reduce((sum, g) => sum + (Number(g.targetAmountInPaise) || 0), 0),
    [savingsGoals]
  );

  const invCurrentPaise =
    investments?.totalCurrentValueInPaise ??
    analytics?.investmentAnalytics?.totalCurrentValueInPaise ??
    0;
  const invInvestedPaise =
    investments?.totalInvestedInPaise ??
    analytics?.investmentAnalytics?.totalInvestedInPaise ??
    0;
  const invGainPaise = invCurrentPaise - invInvestedPaise;
  const invReturnPct =
    investments?.returnPercentage ?? analytics?.investmentAnalytics?.returnPercentage ?? 0;

  const efBalancePaise = emergencyFund?.currentBalanceInPaise ?? 0;
  const efTargetPaise = emergencyFund?.targetAmountInPaise ?? 0;
  const efPct =
    efTargetPaise > 0 ? Math.min(100, Math.round((efBalancePaise / efTargetPaise) * 100)) : 0;

  const insightsError = sectionErrors.analytics || sectionErrors.budget;

  if (isLoading && !hasLoadedOnce) {
    return <MobileHomeSkeleton />;
  }

  return (
    <div className="space-y-5">
      {insightsError && (
        <MobileErrorBanner
          message={insightsError}
          onRetry={() => void refreshAll({ force: true })}
          isRetrying={isRefreshing}
        />
      )}

      {/* Period & Net Surplus Header */}
      <div className="rounded-3xl bg-[#111827]/90 border border-slate-800/80 p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="font-display font-bold text-base text-white">Financial Insights</h1>
            <p className="text-[11px] text-slate-400">
              {periodLabel}
              {isMonthLoading ? ' · Updating...' : ''}
            </p>
          </div>
          <div className="w-9 h-9 rounded-2xl bg-indigo-500/15 text-indigo-400 flex items-center justify-center">
            <BarChart3 className="w-4 h-4" />
          </div>
        </div>

        {/* Period & Month Controls */}
        <div className="flex items-center justify-between gap-2">
          <div className="inline-flex items-center rounded-xl bg-slate-950/90 border border-slate-800 p-0.5 text-[11px]">
            {(['weekly', 'monthly', 'yearly'] as MobileAnalyticsPeriod[]).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setAnalyticsPeriod(p)}
                className={`px-2.5 py-1 rounded-lg capitalize font-medium transition-colors cursor-pointer ${
                  analyticsPeriod === p
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {p}
              </button>
            ))}
          </div>

          <div className="inline-flex items-center gap-1 rounded-xl bg-slate-950/90 border border-slate-800 p-0.5">
            <button
              type="button"
              onClick={goToPrevMonth}
              aria-label="Previous period"
              className="w-7 h-7 rounded-lg flex items-center justify-center text-slate-300 hover:bg-slate-800 cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={goToNextMonth}
              aria-label="Next period"
              className="w-7 h-7 rounded-lg flex items-center justify-center text-slate-300 hover:bg-slate-800 cursor-pointer"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Income, Expense, Net Surplus, Savings Rate */}
        <div className="grid grid-cols-2 gap-3">
          <div className="rounded-2xl bg-slate-950/70 border border-slate-800/70 p-3.5">
            <span className="text-[11px] text-slate-400">Period Income</span>
            <p className="font-mono font-bold text-base text-emerald-400 mt-1">
              {summary ? fmt(summary.totalIncomePaise) : '—'}
            </p>
            <span className="text-[10px] text-slate-500">
              {summary?.incomeCount ?? 0} inflow record(s)
            </span>
          </div>

          <div className="rounded-2xl bg-slate-950/70 border border-slate-800/70 p-3.5">
            <span className="text-[11px] text-slate-400">Ordinary Expenses</span>
            <p className="font-mono font-bold text-base text-white mt-1">
              {summary ? fmt(summary.totalExpensePaise) : '—'}
            </p>
            <span className="text-[10px] text-slate-500">
              {summary?.expenseCount ?? 0} expense record(s)
            </span>
          </div>

          <div className="rounded-2xl bg-slate-950/70 border border-slate-800/70 p-3.5">
            <span className="text-[11px] text-slate-400">Net Cashflow</span>
            <p
              className={`font-mono font-bold text-base mt-1 ${
                (summary?.netSurplusPaise ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              {summary ? fmt(summary.netSurplusPaise) : '—'}
            </p>
          </div>

          <div className="rounded-2xl bg-slate-950/70 border border-slate-800/70 p-3.5">
            <span className="text-[11px] text-slate-400">Savings Rate</span>
            <p className="font-mono font-bold text-base text-indigo-300 mt-1">
              {summary ? `${summary.savingsRatePercent}%` : '—'}
            </p>
            {summary && summary.investmentDepositPaise > 0 && (
              <span className="text-[10px] text-slate-500 block">
                +{fmt(summary.investmentDepositPaise)} invested
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Budget Progress */}
      <section className="rounded-3xl bg-[#111827]/90 border border-slate-800/80 p-4 space-y-3.5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="font-display font-bold text-sm text-white">Budget Allocation Progress</h2>
            {budgetAnalytics && (
              <p className="text-[11px] text-slate-400 mt-0.5">
                {fmt(budgetAnalytics.eligibleExpensesPaise)} spent of {fmt(budgetAnalytics.totalBudgetPaise)}
              </p>
            )}
          </div>
          <div className="flex items-center gap-2">
            {budgetAnalytics && (
              <span className="px-2.5 py-1 rounded-full bg-indigo-500/15 text-indigo-300 font-mono text-xs font-semibold">
                {budgetAnalytics.utilizationPercent}%
              </span>
            )}
            <button
              type="button"
              onClick={onOpenBudgetManager}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-semibold cursor-pointer"
            >
              <Settings2 className="w-3 h-3" />
              <span>Edit</span>
            </button>
          </div>
        </div>

        {budgetBuckets.length === 0 ? (
          <p className="text-xs text-slate-400">No budget allocation data available.</p>
        ) : (
          <div className="space-y-3">
            {budgetBuckets.map((bucket) => {
              const pct = Math.min(100, Math.max(0, bucket.utilizationPercent));
              const barColor = BUCKET_COLORS[bucket.category] || 'bg-indigo-500';
              return (
                <div key={bucket.category} className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-slate-200">{bucket.category}</span>
                    <span className="font-mono text-slate-400">
                      {fmt(bucket.actualPaise)} / {fmt(bucket.budgetPaise)}
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
                    <div
                      className={`h-full rounded-full ${
                        bucket.utilizationPercent > 100 ? 'bg-rose-500' : barColor
                      }`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Spending Categories */}
      <section className="rounded-3xl bg-[#111827]/90 border border-slate-800/80 p-4 space-y-3.5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="font-display font-bold text-sm text-white">Spending Categories</h2>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Excludes transfers, investments, and card bill settlements
            </p>
          </div>
          <div className="inline-flex items-center rounded-xl bg-slate-950/90 border border-slate-800 p-0.5 text-[10px]">
            <button
              type="button"
              onClick={() => setCategoryMode('sub')}
              className={`px-2 py-1 rounded-lg font-medium cursor-pointer ${
                categoryMode === 'sub' ? 'bg-indigo-600 text-white' : 'text-slate-400'
              }`}
            >
              Category
            </button>
            <button
              type="button"
              onClick={() => setCategoryMode('main')}
              className={`px-2 py-1 rounded-lg font-medium cursor-pointer ${
                categoryMode === 'main' ? 'bg-indigo-600 text-white' : 'text-slate-400'
              }`}
            >
              Bucket
            </button>
          </div>
        </div>

        {spendingCategories.length === 0 ? (
          <MobileEmptyState
            title="No ordinary expenses"
            description={`No eligible expense categories recorded for ${periodLabel}.`}
          />
        ) : (
          <div className="space-y-2.5">
            {spendingCategories.slice(0, 6).map((cat) => (
              <div key={cat.name} className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-slate-200 truncate">
                    {cat.name}{' '}
                    <span className="text-[10px] text-slate-500">({cat.count})</span>
                  </span>
                  <span className="font-mono text-slate-300 shrink-0">
                    {fmt(cat.amountInPaise)}{' '}
                    <span className="text-[10px] text-slate-500">({cat.percentage}%)</span>
                  </span>
                </div>
                <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-indigo-500"
                    style={{ width: `${Math.min(100, Math.max(2, cat.percentage))}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Savings & Investment Summaries */}
      <section className="grid grid-cols-2 gap-3">
        <button
          type="button"
          onClick={() => onOpenWealthModule('investments')}
          className="text-left rounded-2xl bg-[#111827]/90 border border-slate-800/80 hover:border-indigo-500/40 p-4 space-y-2 cursor-pointer transition-colors"
        >
          <div className="w-8 h-8 rounded-xl bg-indigo-500/15 text-indigo-400 flex items-center justify-center">
            <TrendingUp className="w-4 h-4" />
          </div>
          <p className="text-xs font-medium text-slate-400">Investments</p>
          <p className="font-mono font-bold text-base text-white">{fmt(invCurrentPaise)}</p>
          <p className={`text-[11px] font-mono ${invGainPaise >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
            {invGainPaise >= 0 ? '+' : '-'}
            {fmt(Math.abs(invGainPaise))} ({invReturnPct}%)
          </p>
        </button>

        <button
          type="button"
          onClick={() => onOpenWealthModule('fixed-deposits')}
          className="text-left rounded-2xl bg-[#111827]/90 border border-slate-800/80 hover:border-sky-500/40 p-4 space-y-2 cursor-pointer transition-colors"
        >
          <div className="w-8 h-8 rounded-xl bg-sky-500/15 text-sky-400 flex items-center justify-center">
            <Landmark className="w-4 h-4" />
          </div>
          <p className="text-xs font-medium text-slate-400">Fixed Deposits</p>
          <p className="font-mono font-bold text-base text-white">{fmt(fdTotalPrincipalPaise)}</p>
          <p className="text-[11px] text-slate-400">
            {activeFDs.length} active/matured FD{activeFDs.length === 1 ? '' : 's'}
          </p>
        </button>

        <button
          type="button"
          onClick={() => onOpenWealthModule('emergency-fund')}
          className="text-left rounded-2xl bg-[#111827]/90 border border-slate-800/80 hover:border-amber-500/40 p-4 space-y-2 cursor-pointer transition-colors"
        >
          <div className="w-8 h-8 rounded-xl bg-amber-500/15 text-amber-400 flex items-center justify-center">
            <ShieldAlert className="w-4 h-4" />
          </div>
          <p className="text-xs font-medium text-slate-400">Emergency Reserve</p>
          <p className="font-mono font-bold text-base text-white">{fmt(efBalancePaise)}</p>
          <p className="text-[11px] text-slate-400">
            {efTargetPaise > 0 ? `${efPct}% of ${fmt(efTargetPaise)}` : 'Target not set'}
          </p>
        </button>

        <button
          type="button"
          onClick={() => onOpenWealthModule('savings-goals')}
          className="text-left rounded-2xl bg-[#111827]/90 border border-slate-800/80 hover:border-emerald-500/40 p-4 space-y-2 cursor-pointer transition-colors"
        >
          <div className="w-8 h-8 rounded-xl bg-emerald-500/15 text-emerald-400 flex items-center justify-center">
            <PiggyBank className="w-4 h-4" />
          </div>
          <p className="text-xs font-medium text-slate-400">Savings Goals</p>
          <p className="font-mono font-bold text-base text-white">{fmt(totalSavingsPaise)}</p>
          <p className="text-[11px] text-slate-400">
            {savingsGoals.length} goal{savingsGoals.length === 1 ? '' : 's'}
            {totalSavingsTargetPaise > 0 ? ` · ${fmt(totalSavingsTargetPaise)}` : ''}
          </p>
        </button>
      </section>
    </div>
  );
};
