import React, { useMemo, useState } from 'react';
import {
  BarChart3,
  CalendarRange,
  ChevronLeft,
  ChevronRight,
  Landmark,
  PiggyBank,
  Settings2,
  ShieldAlert,
  Sparkles,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import { useMobileAuth } from '../context/MobileAuthContext';
import { useMobileFinancial } from '../context/MobileFinancialContext';
import { useMobilePreferences } from '../context/MobilePreferencesContext';
import type { MobileAnalyticsPeriod } from '../types';
import {
  formatCurrencyFromPaise,
  formatMaskedCurrency,
  formatMonthYearLabel,
  getLocalDateString,
} from '../utils/formatters';
import {
  buildExpenseCategorySlices,
  buildLiveNetWorthBreakdown,
} from '../utils/analyticsCharts';
import { getEffectiveFdStatus } from '../utils/financialCalculations';
import {
  CashflowTimelineChart,
  ExpenseDonutChart,
  FixedDepositSummaryChart,
  IncomeVsExpenseBarChart,
  InvestmentAllocationChart,
  SavingsAndNetWorthChart,
} from '../components/MobileFinancialCharts';
import {
  MobileEmptyState,
  MobileErrorBanner,
  MobileHomeSkeleton,
} from '../components/MobileStateViews';
import type { WealthModuleType } from '../components/WealthDetailSheet';
import type { MobileAiSection } from '../components/MobileAiAssistantSheet';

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
  onOpenAiAssistant: (section?: MobileAiSection) => void;
}

export const InsightsScreen: React.FC<InsightsScreenProps> = ({
  onOpenBudgetManager,
  onOpenWealthModule,
  onOpenAiAssistant,
}) => {
  const { user } = useMobileAuth();
  const {
    profile,
    analytics,
    accounts,
    cash,
    creditCards,
    budget,
    investments,
    fixedDeposits,
    emergencyFund,
    savingsGoals,
    selectedMonthYear,
    selectedYear,
    analyticsPeriod,
    customStartDate,
    customEndDate,
    setAnalyticsPeriod,
    setCustomAnalyticsRange,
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
  const [cashflowChartMode, setCashflowChartMode] = useState<'timeline' | 'comparison'>('timeline');
  const [trendMode, setTrendMode] = useState<'networth' | 'savings'>('savings');
  const [draftStart, setDraftStart] = useState(
    () => customStartDate || `${selectedMonthYear}-01`
  );
  const [draftEnd, setDraftEnd] = useState(() => customEndDate || getLocalDateString());
  const [rangeError, setRangeError] = useState<string | null>(null);

  const currency = profile?.currency || user?.currency || 'INR';
  const fmt = (paise: number) =>
    hideBalancesByDefault
      ? formatMaskedCurrency(currency)
      : formatCurrencyFromPaise(paise, currency, showDecimals);

  const periodLabel =
    analyticsPeriod === 'custom' && customStartDate && customEndDate
      ? `${customStartDate} to ${customEndDate}`
      : analyticsPeriod === 'yearly'
      ? `Year ${selectedYear}`
      : analyticsPeriod === 'weekly'
      ? `${formatMonthYearLabel(selectedMonthYear)} · Weekly`
      : formatMonthYearLabel(selectedMonthYear);

  const summary = analytics?.summary;
  const budgetAnalytics = analytics?.budgetAnalytics;

  const liveNetWorth = useMemo(
    () =>
      buildLiveNetWorthBreakdown({
        accounts,
        cash,
        investments,
        fixedDeposits,
        emergencyFund,
        savingsGoals,
        creditCards,
      }),
    [accounts, cash, investments, fixedDeposits, emergencyFund, savingsGoals, creditCards]
  );

  const netWorthPaise = analytics?.netWorthSummary?.netWorthPaise ?? liveNetWorth.netWorthPaise;

  const cashflowSeries = useMemo(() => {
    const timeline = analytics?.spendingTimeline || [];
    return timeline.map((pt) => ({
      label: pt.label,
      incomeRupees: (Number(pt.incomePaise) || 0) / 100,
      expenseRupees: (Number(pt.expensePaise) || 0) / 100,
      netRupees:
        pt.netPaise !== undefined
          ? pt.netPaise / 100
          : ((Number(pt.incomePaise) || 0) - (Number(pt.expensePaise) || 0)) / 100,
    }));
  }, [analytics]);

  const yearlyTrendSeries = useMemo(() => {
    const list = analytics?.yearlyMonthlySeries || [];
    return list.map((m) => ({
      label: m.label,
      netRupees: (Number(m.netPaise) || 0) / 100,
      netWorthRupees:
        m.estimatedNetWorthPaise !== undefined
          ? m.estimatedNetWorthPaise / 100
          : netWorthPaise / 100,
      savingsRatePercent: Number(m.savingsRatePercent) || 0,
      hasActivity: m.txCount > 0 || m.incomePaise > 0 || m.expensePaise > 0,
    }));
  }, [analytics, netWorthPaise]);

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
    const totalExp = Number(analytics.summary?.totalExpensePaise) || 0;
    const raw =
      categoryMode === 'main'
        ? analytics.expenseByMainCategory.map((item) => ({
            name: item.category,
            amountInPaise: item.amountInPaise,
            count: item.count,
          }))
        : analytics.expenseBySubCategory.map((item) => ({
            name: item.subCategory || item.mainCategory,
            amountInPaise: item.amountInPaise,
            count: item.count,
          }));
    return buildExpenseCategorySlices(raw, totalExp, 6);
  }, [analytics, categoryMode]);

  const activeFDs = useMemo(
    () => fixedDeposits.filter((fd) => getEffectiveFdStatus(fd) !== 'Withdrawn'),
    [fixedDeposits]
  );
  const fdTotalPrincipalPaise = useMemo(
    () => activeFDs.reduce((sum, fd) => sum + (Number(fd.principalInPaise) || 0), 0),
    [activeFDs]
  );
  const fdTotalMaturityPaise = useMemo(
    () => activeFDs.reduce((sum, fd) => sum + (Number(fd.maturityAmountInPaise) || 0), 0),
    [activeFDs]
  );
  const fdTotalInterestPaise = Math.max(0, fdTotalMaturityPaise - fdTotalPrincipalPaise);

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

  const invByType = useMemo(() => {
    if (analytics?.investmentAnalytics?.byType?.length) {
      return analytics.investmentAnalytics.byType;
    }
    const map = new Map<string, { type: string; investedInPaise: number; currentValueInPaise: number }>();
    for (const inv of investments?.investments || []) {
      const e = map.get(inv.type) || { type: inv.type, investedInPaise: 0, currentValueInPaise: 0 };
      e.investedInPaise += Number(inv.investedAmountInPaise) || 0;
      e.currentValueInPaise += Number(inv.currentValueInPaise) || 0;
      map.set(inv.type, e);
    }
    return Array.from(map.values());
  }, [analytics, investments]);

  const efBalancePaise = emergencyFund?.currentBalanceInPaise ?? 0;
  const efTargetPaise = emergencyFund?.targetAmountInPaise ?? 0;
  const efPct =
    efTargetPaise > 0 ? Math.min(100, Math.round((efBalancePaise / efTargetPaise) * 100)) : 0;

  const insightsError = sectionErrors.analytics || sectionErrors.budget;

  const handleApplyCustomRange = (e: React.FormEvent) => {
    e.preventDefault();
    setRangeError(null);
    if (!draftStart || !draftEnd) {
      setRangeError('Please choose both start and end dates.');
      return;
    }
    if (draftStart > draftEnd) {
      setRangeError('Start date must be on or before end date.');
      return;
    }
    setCustomAnalyticsRange(draftStart, draftEnd);
  };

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

      {/* Period & Cash Flow Summary Header */}
      <div className="rounded-3xl bg-[#111827]/90 border border-slate-800/80 p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="font-display font-bold text-base text-white">Financial Insights</h1>
            <p className="text-[11px] text-slate-400">
              {periodLabel}
              {isMonthLoading ? ' · Updating...' : ''}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onOpenAiAssistant('health')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-semibold cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>AI Insights</span>
            </button>
            <div className="w-9 h-9 rounded-2xl bg-indigo-500/15 text-indigo-400 flex items-center justify-center">
              <BarChart3 className="w-4 h-4" />
            </div>
          </div>
        </div>

        {/* Period & Month Controls */}
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="inline-flex items-center rounded-xl bg-slate-950/90 border border-slate-800 p-0.5 text-[11px]">
            {(['weekly', 'monthly', 'yearly', 'custom'] as MobileAnalyticsPeriod[]).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => {
                  setRangeError(null);
                  setAnalyticsPeriod(p);
                }}
                className={`px-2.5 py-1.5 rounded-lg capitalize font-medium transition-colors cursor-pointer ${
                  analyticsPeriod === p
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {p}
              </button>
            ))}
          </div>

          {analyticsPeriod !== 'custom' && (
            <div className="inline-flex items-center gap-1 rounded-xl bg-slate-950/90 border border-slate-800 p-0.5">
              <button
                type="button"
                onClick={goToPrevMonth}
                aria-label="Previous period"
                className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-300 hover:bg-slate-800 cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={goToNextMonth}
                aria-label="Next period"
                className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-300 hover:bg-slate-800 cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>

        {/* Custom Date Range Picker */}
        {analyticsPeriod === 'custom' && (
          <form
            onSubmit={handleApplyCustomRange}
            className="rounded-2xl bg-slate-950/80 border border-slate-800 p-3 space-y-2.5"
          >
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-indigo-300">
              <CalendarRange className="w-3.5 h-3.5" />
              <span>Custom Date Range</span>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label htmlFor="insights-from-date" className="text-[10px] text-slate-400 block mb-1">
                  From
                </label>
                <input
                  id="insights-from-date"
                  type="date"
                  value={draftStart}
                  onChange={(e) => setDraftStart(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-xl bg-slate-900 border border-slate-800 text-xs font-mono text-white"
                />
              </div>
              <div>
                <label htmlFor="insights-to-date" className="text-[10px] text-slate-400 block mb-1">
                  To
                </label>
                <input
                  id="insights-to-date"
                  type="date"
                  value={draftEnd}
                  onChange={(e) => setDraftEnd(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-xl bg-slate-900 border border-slate-800 text-xs font-mono text-white"
                />
              </div>
            </div>
            {rangeError && <p className="text-[11px] text-rose-400">{rangeError}</p>}
            <button
              type="submit"
              className="w-full py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold cursor-pointer"
            >
              Apply Date Range
            </button>
          </form>
        )}

        {/* Income, Expense, Net Cashflow, Savings Rate */}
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
            <span className="text-[11px] text-slate-400">Net Cash Flow</span>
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

      {/* Net Worth Snapshot */}
      <section className="rounded-3xl bg-gradient-to-br from-[#141D3B] to-[#0E1529] border border-indigo-400/20 p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <span className="text-[10px] font-semibold uppercase tracking-wider text-indigo-300">
              Live Net Worth
            </span>
            <p className="font-mono font-bold text-2xl text-white mt-0.5">{fmt(netWorthPaise)}</p>
          </div>
          <div className="w-9 h-9 rounded-2xl bg-white/10 text-indigo-300 flex items-center justify-center">
            <Wallet className="w-4 h-4" />
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2 pt-2 border-t border-white/10 text-[10px]">
          <div>
            <span className="text-slate-400 block">Liquid</span>
            <span className="font-mono font-semibold text-white">
              {fmt(analytics?.netWorthSummary?.totalLiquidPaise ?? liveNetWorth.totalLiquidPaise)}
            </span>
          </div>
          <div>
            <span className="text-slate-400 block">Wealth &amp; FDs</span>
            <span className="font-mono font-semibold text-emerald-300">
              {fmt(invCurrentPaise + fdTotalPrincipalPaise + efBalancePaise + totalSavingsPaise)}
            </span>
          </div>
          <div className="text-right">
            <span className="text-slate-400 block">Card Debt</span>
            <span className="font-mono font-semibold text-rose-300">
              -{fmt(analytics?.netWorthSummary?.totalCreditCardDebtPaise ?? liveNetWorth.totalCreditCardDebtPaise)}
            </span>
          </div>
        </div>
      </section>

      {/* Cash Flow & Income vs Expense Graph */}
      <section className="rounded-3xl bg-[#111827]/90 border border-slate-800/80 p-4 space-y-3.5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="font-display font-bold text-sm text-white">Cash Flow &amp; Comparison</h2>
            <p className="text-[11px] text-slate-400 mt-0.5">
              {cashflowChartMode === 'timeline'
                ? 'Inflow vs ordinary outflow over selected period'
                : 'Period totals: income, expenses & investments'}
            </p>
          </div>
          <div className="inline-flex items-center rounded-xl bg-slate-950/90 border border-slate-800 p-0.5 text-[10px]">
            <button
              type="button"
              onClick={() => setCashflowChartMode('timeline')}
              className={`px-2 py-1 rounded-lg font-medium cursor-pointer ${
                cashflowChartMode === 'timeline' ? 'bg-indigo-600 text-white' : 'text-slate-400'
              }`}
            >
              Flow
            </button>
            <button
              type="button"
              onClick={() => setCashflowChartMode('comparison')}
              className={`px-2 py-1 rounded-lg font-medium cursor-pointer ${
                cashflowChartMode === 'comparison' ? 'bg-indigo-600 text-white' : 'text-slate-400'
              }`}
            >
              Compare
            </button>
          </div>
        </div>

        {cashflowChartMode === 'timeline' ? (
          <CashflowTimelineChart
            data={cashflowSeries}
            currency={currency}
            showDecimals={showDecimals}
          />
        ) : (
          <IncomeVsExpenseBarChart
            incomePaise={summary?.totalIncomePaise ?? 0}
            expensePaise={summary?.totalExpensePaise ?? 0}
            investmentPaise={summary?.investmentDepositPaise ?? 0}
            currency={currency}
            showDecimals={showDecimals}
          />
        )}
      </section>

      {/* Monthly Savings & Net Worth Trend */}
      <section className="rounded-3xl bg-[#111827]/90 border border-slate-800/80 p-4 space-y-3.5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="font-display font-bold text-sm text-white">
              {trendMode === 'savings' ? 'Monthly Savings Trend' : 'Net Worth Trend'}
            </h2>
            <p className="text-[11px] text-slate-400 mt-0.5">
              {selectedYear} month-by-month trajectory
            </p>
          </div>
          <div className="inline-flex items-center rounded-xl bg-slate-950/90 border border-slate-800 p-0.5 text-[10px]">
            <button
              type="button"
              onClick={() => setTrendMode('savings')}
              className={`px-2 py-1 rounded-lg font-medium cursor-pointer ${
                trendMode === 'savings' ? 'bg-indigo-600 text-white' : 'text-slate-400'
              }`}
            >
              Savings
            </button>
            <button
              type="button"
              onClick={() => setTrendMode('networth')}
              className={`px-2 py-1 rounded-lg font-medium cursor-pointer ${
                trendMode === 'networth' ? 'bg-indigo-600 text-white' : 'text-slate-400'
              }`}
            >
              Net Worth
            </button>
          </div>
        </div>

        <SavingsAndNetWorthChart
          data={yearlyTrendSeries}
          mode={trendMode}
          currency={currency}
          showDecimals={showDecimals}
        />
      </section>

      {/* Expense Breakdown Donut & Category List */}
      <section className="rounded-3xl bg-[#111827]/90 border border-slate-800/80 p-4 space-y-3.5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="font-display font-bold text-sm text-white">Expense Breakdown</h2>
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

        <ExpenseDonutChart
          slices={spendingCategories}
          currency={currency}
          showDecimals={showDecimals}
        />

        {spendingCategories.length > 0 && (
          <div className="space-y-2 pt-2 border-t border-slate-800/80">
            {spendingCategories.map((cat) => (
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
              <span
                className={`px-2.5 py-1 rounded-full font-mono text-xs font-semibold ${
                  budgetAnalytics.utilizationPercent > 100
                    ? 'bg-rose-500/20 text-rose-300'
                    : 'bg-indigo-500/15 text-indigo-300'
                }`}
              >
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

      {/* Investment Allocation & Returns Chart */}
      <section className="rounded-3xl bg-[#111827]/90 border border-slate-800/80 p-4 space-y-3.5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="font-display font-bold text-sm text-white">Investment Analytics</h2>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Invested {fmt(invInvestedPaise)} · Current {fmt(invCurrentPaise)}
            </p>
          </div>
          <span
            className={`px-2.5 py-1 rounded-full font-mono text-[11px] font-semibold ${
              invGainPaise >= 0
                ? 'bg-emerald-500/15 text-emerald-300'
                : 'bg-rose-500/15 text-rose-300'
            }`}
          >
            {invGainPaise >= 0 ? '+' : ''}
            {invReturnPct}%
          </span>
        </div>

        <InvestmentAllocationChart
          byType={invByType}
          currency={currency}
          showDecimals={showDecimals}
        />
      </section>

      {/* Fixed Deposit Principal, Interest & Maturity Chart */}
      <section className="rounded-3xl bg-[#111827]/90 border border-slate-800/80 p-4 space-y-3.5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="font-display font-bold text-sm text-white">Fixed Deposit Returns</h2>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Principal {fmt(fdTotalPrincipalPaise)} + Interest {fmt(fdTotalInterestPaise)}
            </p>
          </div>
          <span className="font-mono text-xs font-bold text-emerald-400">
            {fmt(fdTotalMaturityPaise)}
          </span>
        </div>

        <FixedDepositSummaryChart
          items={activeFDs}
          currency={currency}
          showDecimals={showDecimals}
        />
      </section>

      {/* Wealth Module Quick Cards */}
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
            +{fmt(fdTotalInterestPaise)} interest · {activeFDs.length} FD{activeFDs.length === 1 ? '' : 's'}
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
