import React, { useMemo, useState } from 'react';
import {
  BarChart3,
  PieChart as PieIcon,
  TrendingUp,
  FileSpreadsheet,
  Printer,
  CreditCard,
  Landmark,
  Receipt,
  RefreshCw,
  AlertCircle,
  Inbox,
  ChevronLeft,
  ChevronRight,
  RotateCcw,
  Calendar,
  Sparkles
} from 'lucide-react';
import {
  PieChart,
  Pie,
  Cell,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
  LineChart,
  Line
} from 'recharts';
import { useFinancial } from '../context/FinancialContext';
import { api, formatINR } from '../services/api';
import {
  extractMonthYear,
  formatMonthYearLabel,
  getCurrentMonthYear,
  getMonthNames
} from '../utils/dateUtils';

const COLORS = ['#2563eb', '#9333ea', '#059669', '#d97706', '#dc2626', '#0284c7', '#4f46e5', '#64748b'];

const EmptyChartState: React.FC<{ message: string }> = ({ message }) => (
  <div className="h-64 flex flex-col items-center justify-center text-center px-4 rounded-xl bg-slate-50/70 dark:bg-slate-800/30 border border-dashed border-slate-200 dark:border-slate-700/70">
    <Inbox className="w-7 h-7 text-slate-400 mb-2" />
    <p className="text-xs font-medium text-slate-500 dark:text-slate-400">{message}</p>
  </div>
);

const formatAxisINR = (rupees: number) => {
  const abs = Math.abs(rupees);
  const sign = rupees < 0 ? '-' : '';
  if (abs >= 100000) return `${sign}₹${(abs / 100000).toFixed(1)}L`;
  if (abs >= 1000) return `${sign}₹${(abs / 1000).toFixed(0)}k`;
  return `${sign}₹${Math.round(abs)}`;
};

export const AnalyticsView: React.FC = () => {
  const {
    analyticsData,
    selectedMonthYear,
    selectedYear,
    selectedMonth,
    setMonthAndYear,
    goToPrevMonth,
    goToNextMonth,
    goToCurrentMonth,
    analyticsPeriod,
    setAnalyticsPeriod,
    isMonthLoading,
    fetchError,
    refreshAll,
    transactions,
    setActiveTab
  } = useFinancial();

  const [categoryViewMode, setCategoryViewMode] = useState<'sub' | 'main'>('sub');
  const monthNames = useMemo(() => getMonthNames(), []);
  const currentMonthYear = getCurrentMonthYear();
  const currentYear = new Date().getFullYear();
  const isCurrentMonth = selectedMonthYear === currentMonthYear;
  const isCurrentYear = selectedYear === currentYear;

  const yearOptions = useMemo(() => {
    const minYear = Math.min(2020, currentYear - 10);
    const maxYear = currentYear + 5;
    const years = new Set<number>();
    for (let y = minYear; y <= maxYear; y++) {
      years.add(y);
    }
    years.add(selectedYear);
    for (const tx of transactions) {
      const my = extractMonthYear(tx.date);
      if (my) {
        const y = parseInt(my.slice(0, 4), 10);
        if (!isNaN(y) && y >= 1900 && y <= 2100) years.add(y);
      }
    }
    return Array.from(years).sort((a, b) => a - b);
  }, [transactions, selectedYear, currentYear]);

  const periodLabel =
    analyticsPeriod === 'yearly'
      ? `Year ${selectedYear}`
      : analyticsPeriod === 'weekly'
      ? `${formatMonthYearLabel(selectedMonthYear)} (Weekly)`
      : formatMonthYearLabel(selectedMonthYear);

  const isDataSynced = Boolean(
    analyticsData &&
      analyticsData.period === analyticsPeriod &&
      (analyticsPeriod === 'yearly'
        ? analyticsData.year === selectedYear
        : analyticsData.selectedMonthYear === selectedMonthYear)
  );

  const isStaleMonth = !isDataSynced && !(fetchError && !isMonthLoading);

  // 1. Category-wise Expense Breakdown (mathematically aligned with summary.totalExpensePaise)
  const { expensePieData, allCategoryRows, categorySumPaise } = useMemo(() => {
    if (!analyticsData || !isDataSynced) {
      return { expensePieData: [], allCategoryRows: [], categorySumPaise: 0 };
    }
    const totalExpPaise = Number(analyticsData.summary?.totalExpensePaise) || 0;
    if (totalExpPaise <= 0) {
      return { expensePieData: [], allCategoryRows: [], categorySumPaise: 0 };
    }

    const rawItems =
      categoryViewMode === 'main'
        ? (analyticsData.expenseByMainCategory || []).map(item => ({
            name: (item.category || '').trim() || 'Uncategorized',
            amountInPaise: Number(item.amountInPaise) || 0,
            count: Number(item.count) || 0
          }))
        : (analyticsData.expenseBySubCategory || []).map(item => ({
            name: (item.subCategory || item.mainCategory || '').trim() || 'Uncategorized',
            amountInPaise: Number(item.amountInPaise) || 0,
            count: Number(item.count) || 0
          }));

    // Merge defensively by normalized lowercase name to guarantee zero duplicate slices
    const mergedMap = new Map<string, { name: string; amountInPaise: number; count: number }>();
    for (const item of rawItems) {
      if (item.amountInPaise <= 0) continue;
      const key = item.name.toLowerCase();
      const existing = mergedMap.get(key);
      if (existing) {
        existing.amountInPaise += item.amountInPaise;
        existing.count += item.count;
      } else {
        mergedMap.set(key, { ...item });
      }
    }

    const sorted = Array.from(mergedMap.values())
      .sort((a, b) => b.amountInPaise - a.amountInPaise)
      .map(item => ({
        name: item.name,
        value: item.amountInPaise / 100,
        amountInPaise: item.amountInPaise,
        count: item.count,
        percentage: Number(((item.amountInPaise / totalExpPaise) * 100).toFixed(1))
      }));

    if (sorted.length === 0) {
      return { expensePieData: [], allCategoryRows: [], categorySumPaise: 0 };
    }

    const sumPaise = sorted.reduce((s, r) => s + r.amountInPaise, 0);

    if (sorted.length <= 7) {
      return { expensePieData: sorted, allCategoryRows: sorted, categorySumPaise: sumPaise };
    }

    const top = sorted.slice(0, 7);
    const rest = sorted.slice(7);
    const otherPaise = rest.reduce((s, r) => s + r.amountInPaise, 0);
    const otherCount = rest.reduce((s, r) => s + r.count, 0);
    const hasOtherAlready = top.some(t => t.name.toLowerCase() === 'other');
    const bucketName = hasOtherAlready ? 'Other Categories' : 'Other';

    const pieSlices = [
      ...top,
      {
        name: bucketName,
        value: otherPaise / 100,
        amountInPaise: otherPaise,
        count: otherCount,
        percentage: Number(((otherPaise / totalExpPaise) * 100).toFixed(1))
      }
    ];

    return { expensePieData: pieSlices, allCategoryRows: sorted, categorySumPaise: sumPaise };
  }, [analyticsData, isDataSynced, categoryViewMode]);

  // 2. Income vs Expense vs Investments for selected period
  const incomeVsExpenseData = useMemo(() => {
    if (!analyticsData) return [];
    const s = analyticsData.summary;
    if (s.totalIncomePaise === 0 && s.totalExpensePaise === 0 && s.investmentDepositPaise === 0) {
      return [];
    }
    return [
      {
        name: periodLabel,
        Income: s.totalIncomePaise / 100,
        Expenses: s.totalExpensePaise / 100,
        Investments: s.investmentDepositPaise / 100
      }
    ];
  }, [analyticsData, periodLabel]);

  // 3. Monthly Financial Overview across 12 months of selectedYear
  const yearlyOverviewData = useMemo(() => {
    const series = analyticsData?.yearlyMonthlySeries || [];
    return series.map(m => ({
      name: m.label,
      monthYear: m.monthYear,
      Income: m.incomePaise / 100,
      Expenses: m.expensePaise / 100,
      Investments: m.investmentPaise / 100,
      isSelectedMonth: m.isSelectedMonth
    }));
  }, [analyticsData]);

  const hasYearlyActivity = useMemo(
    () => yearlyOverviewData.some(m => m.Income > 0 || m.Expenses > 0 || m.Investments > 0),
    [yearlyOverviewData]
  );

  // 4. Spending & Income Timeline
  const timelineData = useMemo(() => {
    const raw = analyticsData?.spendingTimeline || [];
    return raw.map(pt => ({
      label: pt.label,
      date: pt.date,
      Expenses: pt.expensePaise / 100,
      Income: pt.incomePaise / 100
    }));
  }, [analyticsData]);

  const hasTimelineActivity = useMemo(
    () => timelineData.some(pt => pt.Expenses > 0 || pt.Income > 0),
    [timelineData]
  );

  // 5. Budget Utilization Donut & 5-Bucket Comparison
  const budgetDonutData = useMemo(() => {
    const b = analyticsData?.budgetAnalytics;
    if (!b || b.totalBudgetPaise <= 0) return [];
    if (b.eligibleExpensesPaise > b.totalBudgetPaise) {
      return [
        { name: 'Budget Ceiling', value: b.totalBudgetPaise / 100, color: '#f59e0b' },
        { name: 'Exceeded Overrun', value: b.exceededPaise / 100, color: '#dc2626' }
      ];
    }
    return [
      { name: 'Spent Amount', value: b.eligibleExpensesPaise / 100, color: '#dc2626' },
      { name: 'Remaining Headroom', value: b.remainingBudgetPaise / 100, color: '#16a34a' }
    ].filter(d => d.value > 0);
  }, [analyticsData]);

  const budgetBucketBarData = useMemo(() => {
    const buckets = analyticsData?.budgetAnalytics?.buckets || [];
    return buckets.map(b => ({
      name: b.category,
      Budget: b.budgetPaise / 100,
      Actual: b.actualPaise / 100
    }));
  }, [analyticsData]);

  // 6. Payment Method Breakdown (Transactions Analytics)
  const paymentMethodData = useMemo(() => {
    const list = analyticsData?.paymentMethodBreakdown || [];
    return list
      .filter(p => p.amountInPaise > 0)
      .map(p => ({
        name: p.method,
        Amount: p.amountInPaise / 100,
        Count: p.count,
        percentage: p.percentage
      }));
  }, [analyticsData]);

  // 7. Credit Card Analytics
  const creditCardBarData = useMemo(() => {
    const cards = analyticsData?.creditCardAnalytics?.cards || [];
    return cards.map(c => ({
      name: `${c.cardName} (••${c.lastFourDigits})`,
      Outstanding: c.outstandingBalanceInPaise / 100,
      Available: c.availableCreditInPaise / 100,
      MonthSpend: c.periodSpendPaise / 100
    }));
  }, [analyticsData]);

  // 8. Investment Asset Diversification
  const invPieData = useMemo(() => {
    const byType = analyticsData?.investmentAnalytics?.byType || [];
    return byType
      .filter(i => i.currentValueInPaise > 0)
      .map(i => ({
        name: i.type,
        value: i.currentValueInPaise / 100
      }));
  }, [analyticsData]);

  // 9. Account Balance Holdings Distribution
  const balanceBarData = useMemo(() => {
    const holdings = analyticsData?.accountBalanceAnalytics?.holdings || [];
    return holdings.map(h => ({
      name: h.name,
      Balance: h.balanceInPaise / 100,
      Inflow: h.periodInflowPaise / 100,
      Outflow: h.periodOutflowPaise / 100
    }));
  }, [analyticsData]);

  const handleExportCSV = async () => {
    try {
      await api.exportTransactionsCsv();
    } catch (err: any) {
      alert(err?.message || 'Failed to export CSV');
    }
  };

  const handlePrintReport = () => {
    window.print();
  };

  const summary = analyticsData?.summary;
  const chartKey = `${selectedMonthYear}-${selectedYear}-${analyticsPeriod}`;
  const budgetPeriodLabel = analyticsPeriod === 'yearly' ? String(selectedYear) : formatMonthYearLabel(selectedMonthYear);

  return (
    <div className="p-4 lg:p-8 space-y-6 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <BarChart3 className="w-5 h-5 text-blue-600" />
            Financial Analytics &amp; Reports
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Live database analytics for <strong className="text-slate-700 dark:text-slate-200">{periodLabel}</strong>. Excludes deleted/reversed records, inter-bank transfers, and credit card bill settlements from expenses.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Period selector */}
          <div className="flex items-center p-1 bg-slate-100 dark:bg-slate-800 rounded-lg text-xs font-medium">
            {(['weekly', 'monthly', 'yearly'] as const).map(p => (
              <button
                key={p}
                type="button"
                data-testid={`period-${p}-btn`}
                onClick={() => setAnalyticsPeriod(p)}
                className={`px-3 py-1.5 rounded-md capitalize transition-colors cursor-pointer ${
                  analyticsPeriod === p
                    ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs font-semibold'
                    : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
              >
                {p}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setActiveTab('ai-assistant')}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold cursor-pointer transition-colors"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Ask FinPulse AI</span>
          </button>

          <button
            type="button"
            onClick={handleExportCSV}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
            <span className="hidden sm:inline">Export CSV</span>
          </button>

          <button
            type="button"
            onClick={handlePrintReport}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <Printer className="w-4 h-4" />
            <span className="hidden sm:inline">Print PDF</span>
          </button>
        </div>
      </div>

      {/* Period-Aware Date Selection Controls */}
      <div className="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
          <Calendar className="w-4 h-4 text-blue-600 shrink-0" />
          <span className="font-medium">
            {analyticsPeriod === 'yearly'
              ? 'Selected Analytics Year:'
              : analyticsPeriod === 'weekly'
              ? 'Selected Weekly Period:'
              : 'Selected Analytics Month:'}
          </span>
          <strong className="text-slate-900 dark:text-white" data-testid="analytics-active-period">
            {periodLabel}
          </strong>
          {isMonthLoading && (
            <span className="inline-flex items-center gap-1 text-[11px] text-blue-600 dark:text-blue-400 font-medium">
              <RefreshCw className="w-3 h-3 animate-spin" />
              <span>Refreshing...</span>
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {analyticsPeriod === 'yearly' ? (
            <>
              <div className="inline-flex items-center rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 p-0.5">
                <button
                  type="button"
                  onClick={() => setMonthAndYear(selectedYear - 1, selectedMonth)}
                  aria-label="Previous Year"
                  title="Previous Year"
                  data-testid="analytics-prev-year-btn"
                  className="p-1.5 rounded-md text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-700 hover:text-slate-900 dark:hover:text-white transition-colors cursor-pointer"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <select
                  aria-label="Analytics Select Year"
                  data-testid="analytics-yearly-year-select"
                  value={selectedYear}
                  onChange={e => setMonthAndYear(parseInt(e.target.value, 10), selectedMonth)}
                  className="px-2.5 py-1 text-xs font-mono font-semibold text-slate-800 dark:text-slate-100 bg-transparent focus:outline-hidden cursor-pointer"
                >
                  {yearOptions.map(y => (
                    <option key={y} value={y} className="bg-white dark:bg-slate-900 text-slate-900 dark:text-white">
                      {y}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => setMonthAndYear(selectedYear + 1, selectedMonth)}
                  aria-label="Next Year"
                  title="Next Year"
                  data-testid="analytics-next-year-btn"
                  className="p-1.5 rounded-md text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-700 hover:text-slate-900 dark:hover:text-white transition-colors cursor-pointer"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
              {!isCurrentYear && (
                <button
                  type="button"
                  onClick={goToCurrentMonth}
                  data-testid="analytics-current-year-btn"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300 text-[11px] font-semibold hover:bg-blue-100 dark:hover:bg-blue-900/50 transition-colors cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Current Year</span>
                </button>
              )}
            </>
          ) : (
            <>
              <div className="inline-flex items-center rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 p-0.5">
                <button
                  type="button"
                  onClick={goToPrevMonth}
                  aria-label="Previous Month"
                  title="Previous Month"
                  data-testid="analytics-prev-month-btn"
                  className="p-1.5 rounded-md text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-700 hover:text-slate-900 dark:hover:text-white transition-colors cursor-pointer"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <select
                  aria-label="Analytics Select Month"
                  data-testid="analytics-month-select"
                  value={selectedMonth}
                  onChange={e => setMonthAndYear(selectedYear, parseInt(e.target.value, 10))}
                  className="px-2.5 py-1 text-xs font-semibold text-slate-800 dark:text-slate-100 bg-transparent focus:outline-hidden cursor-pointer"
                >
                  {monthNames.map(m => (
                    <option key={m.value} value={m.value} className="bg-white dark:bg-slate-900 text-slate-900 dark:text-white">
                      {m.label}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Analytics Select Year"
                  data-testid="analytics-year-select"
                  value={selectedYear}
                  onChange={e => setMonthAndYear(parseInt(e.target.value, 10), selectedMonth)}
                  className="px-2.5 py-1 text-xs font-mono font-semibold text-slate-800 dark:text-slate-100 bg-transparent border-l border-slate-200 dark:border-slate-700 focus:outline-hidden cursor-pointer"
                >
                  {yearOptions.map(y => (
                    <option key={y} value={y} className="bg-white dark:bg-slate-900 text-slate-900 dark:text-white">
                      {y}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={goToNextMonth}
                  aria-label="Next Month"
                  title="Next Month"
                  data-testid="analytics-next-month-btn"
                  className="p-1.5 rounded-md text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-700 hover:text-slate-900 dark:hover:text-white transition-colors cursor-pointer"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
              {!isCurrentMonth && (
                <button
                  type="button"
                  onClick={goToCurrentMonth}
                  data-testid="analytics-current-month-btn"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300 text-[11px] font-semibold hover:bg-blue-100 dark:hover:bg-blue-900/50 transition-colors cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Current Month</span>
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Error State */}
      {fetchError && (
        <div className="p-4 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 flex items-center justify-between gap-3 text-xs text-red-700 dark:text-red-300">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{fetchError}</span>
          </div>
          <button
            type="button"
            onClick={() => refreshAll()}
            className="px-3 py-1 rounded-lg bg-red-600 hover:bg-red-500 text-white font-semibold shrink-0 cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {/* Loading Skeleton when switching months or prevent stale rendering */}
      {isStaleMonth ? (
        <div className="space-y-6 animate-pulse" data-testid="analytics-loading">
          <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
            {[1, 2, 3, 4, 5].map(n => (
              <div key={n} className="h-20 rounded-xl bg-slate-200 dark:bg-slate-800" />
            ))}
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {[1, 2, 3, 4].map(n => (
              <div key={n} className="h-80 rounded-2xl bg-slate-200 dark:bg-slate-800" />
            ))}
          </div>
        </div>
      ) : !isDataSynced ? (
        <EmptyChartState message={`Unable to load analytics for ${periodLabel}. Click Retry above.`} />
      ) : (
        <>
          {/* Period KPI Summary Strip */}
          <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
            <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs">
              <span className="text-[11px] text-slate-500">Period Income</span>
              <div className="text-lg font-bold font-mono text-emerald-600 dark:text-emerald-400 mt-1">
                {formatINR(summary?.totalIncomePaise || 0)}
              </div>
              <span className="text-[10px] text-slate-400">{summary?.incomeCount || 0} inflow record(s)</span>
            </div>

            <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs">
              <span className="text-[11px] text-slate-500">Ordinary Expenses</span>
              <div className="text-lg font-bold font-mono text-red-600 dark:text-red-400 mt-1">
                {formatINR(summary?.totalExpensePaise || 0)}
              </div>
              <span className="text-[10px] text-slate-400">{summary?.expenseCount || 0} expense record(s)</span>
            </div>

            <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs">
              <span className="text-[11px] text-slate-500">Net Cashflow</span>
              <div
                className={`text-lg font-bold font-mono mt-1 ${
                  (summary?.netSurplusPaise || 0) >= 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-red-600 dark:text-red-400'
                }`}
              >
                {(summary?.netSurplusPaise || 0) < 0 ? '-' : ''}
                {formatINR(Math.abs(summary?.netSurplusPaise || 0))}
              </div>
              <span className="text-[10px] text-slate-400">
                Savings rate: {summary?.savingsRatePercent || 0}%
              </span>
            </div>

            <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs">
              <span className="text-[11px] text-slate-500">Investment Allocations</span>
              <div className="text-lg font-bold font-mono text-indigo-600 dark:text-indigo-400 mt-1">
                {formatINR(summary?.investmentDepositPaise || 0)}
              </div>
              <span className="text-[10px] text-slate-400">Excluded from expenses</span>
            </div>

            <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs col-span-2 md:col-span-1">
              <span className="text-[11px] text-slate-500">Credit Card Spend</span>
              <div className="text-lg font-bold font-mono text-amber-600 dark:text-amber-400 mt-1">
                {formatINR(summary?.ccSpendPaise || 0)}
              </div>
              <span className="text-[10px] text-slate-400">
                Bill settled: {formatINR(summary?.ccPaymentPaise || 0)}
              </span>
            </div>
          </div>

          {/* Grid: Chart Suite */}
          <div key={chartKey} className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Chart 1: Monthly Financial Overview (12-Month Trend for Selected Year) */}
            <div className="lg:col-span-2 p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs space-y-3 min-w-0">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                    <BarChart3 className="w-4 h-4 text-blue-600" />
                    Monthly Financial Overview ({selectedYear})
                  </h3>
                  <p className="text-[11px] text-slate-400">
                    Month-by-month Income, Ordinary Expenses, and Investment Allocations across {selectedYear} (active: {formatMonthYearLabel(selectedMonthYear)}).
                  </p>
                </div>
                {isMonthLoading && (
                  <RefreshCw className="w-4 h-4 text-blue-500 animate-spin" />
                )}
              </div>

              {!hasYearlyActivity ? (
                <EmptyChartState message={`No transactions recorded for ${selectedYear}.`} />
              ) : (
                <div className="h-72 min-w-0">
                  <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={260}>
                    <BarChart data={yearlyOverviewData}>
                      <CartesianGrid strokeDasharray="3 3" opacity={0.2} />
                      <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                      <YAxis tickFormatter={formatAxisINR} tick={{ fontSize: 11 }} />
                      <Tooltip formatter={(value: any) => [`₹${Number(value).toLocaleString('en-IN')}`, '']} />
                      <Legend />
                      <Bar dataKey="Income" fill="#16a34a" radius={[4, 4, 0, 0]} isAnimationActive={false} />
                      <Bar dataKey="Expenses" fill="#dc2626" radius={[4, 4, 0, 0]} isAnimationActive={false} />
                      <Bar dataKey="Investments" fill="#4f46e5" radius={[4, 4, 0, 0]} isAnimationActive={false} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>

            {/* Chart 2: Category-wise Expense Breakdown (Pie Chart) */}
            <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs space-y-3 min-w-0" data-testid="category-expense-breakdown-card">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                    <PieIcon className="w-4 h-4 text-purple-600" />
                    Category-wise Expense Breakdown
                  </h3>
                  <p className="text-[11px] text-slate-400">
                    {periodLabel} · {summary?.expenseCount || 0} eligible expense{summary?.expenseCount === 1 ? '' : 's'}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <div className="flex items-center p-0.5 bg-slate-100 dark:bg-slate-800 rounded-md text-[11px] font-medium">
                    <button
                      type="button"
                      onClick={() => setCategoryViewMode('sub')}
                      className={`px-2 py-0.5 rounded transition-colors cursor-pointer ${
                        categoryViewMode === 'sub'
                          ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-2xs font-semibold'
                          : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                      }`}
                    >
                      Categories
                    </button>
                    <button
                      type="button"
                      onClick={() => setCategoryViewMode('main')}
                      className={`px-2 py-0.5 rounded transition-colors cursor-pointer ${
                        categoryViewMode === 'main'
                          ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-2xs font-semibold'
                          : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                      }`}
                    >
                      Buckets
                    </button>
                  </div>
                  <span className="text-xs text-slate-600 dark:text-slate-300 font-mono font-semibold" data-testid="category-expense-total">
                    Total: {formatINR(summary?.totalExpensePaise || 0)}
                  </span>
                </div>
              </div>

              {expensePieData.length === 0 ? (
                <EmptyChartState message={`No ordinary expenses recorded for ${periodLabel}.`} />
              ) : (
                <>
                  <div className="h-56 min-w-0">
                    <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={215}>
                      <PieChart>
                        <Pie
                          data={expensePieData}
                          cx="50%"
                          cy="50%"
                          outerRadius={76}
                          innerRadius={38}
                          dataKey="value"
                          nameKey="name"
                          isAnimationActive={false}
                          label={false}
                        >
                          {expensePieData.map((entry, index) => (
                            <Cell key={`exp-cell-${entry.name}-${index}`} fill={COLORS[index % COLORS.length]} />
                          ))}
                        </Pie>
                        <Tooltip
                          content={({ active, payload }) => {
                            if (!active || !payload || !payload.length) return null;
                            const d = payload[0].payload as {
                              name: string;
                              amountInPaise: number;
                              percentage: number;
                              count: number;
                            };
                            return (
                              <div className="rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-3 py-2 shadow-md text-xs">
                                <div className="font-bold text-slate-900 dark:text-white">{d.name}</div>
                                <div className="font-mono text-slate-700 dark:text-slate-200 mt-0.5">
                                  {formatINR(d.amountInPaise, true)} ({d.percentage}%)
                                </div>
                                <div className="text-[10px] text-slate-400">
                                  {d.count} transaction{d.count === 1 ? '' : 's'}
                                </div>
                              </div>
                            );
                          }}
                        />
                        <Legend
                          wrapperStyle={{ fontSize: '11px' }}
                          formatter={(value: string, entry: any) => {
                            const p = entry?.payload;
                            return p ? `${value} (${p.percentage}%)` : value;
                          }}
                        />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>

                  {/* Detailed Category Legend & Percentage Breakdown */}
                  <div className="space-y-1.5 pt-2 border-t border-slate-100 dark:border-slate-800 max-h-40 overflow-y-auto" data-testid="category-expense-legend">
                    {allCategoryRows.map((cat, idx) => (
                      <div key={cat.name} className="flex items-center justify-between text-xs py-0.5">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: COLORS[(idx < 7 ? idx : 7) % COLORS.length] }}
                          />
                          <span className="font-medium text-slate-800 dark:text-slate-200 truncate">{cat.name}</span>
                          <span className="text-[10px] text-slate-400 shrink-0">({cat.count})</span>
                        </div>
                        <div className="flex items-center gap-2.5 font-mono shrink-0">
                          <span className="font-semibold text-slate-900 dark:text-white">
                            {formatINR(cat.amountInPaise, cat.amountInPaise % 100 !== 0)}
                          </span>
                          <span className="text-[11px] text-slate-500 w-12 text-right">{cat.percentage}%</span>
                        </div>
                      </div>
                    ))}
                    <div className="flex items-center justify-between text-[11px] pt-1.5 border-t border-slate-100 dark:border-slate-800 text-slate-500 font-mono">
                      <span>Sum of Categories</span>
                      <span>
                        {formatINR(categorySumPaise, categorySumPaise % 100 !== 0)} (100%)
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-2 pt-1">
                    {(analyticsData?.expenseByMainCategory || []).map(mc => (
                      <span
                        key={mc.category}
                        className="text-[11px] px-2.5 py-1 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-medium"
                      >
                        {mc.category}: <strong className="font-mono">{formatINR(mc.amountInPaise)}</strong> ({mc.percentage}%)
                      </span>
                    ))}
                  </div>
                </>
              )}
            </div>

            {/* Chart 3: Income vs Expense & Investments (Bar Chart) */}
            <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs space-y-3 min-w-0">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <TrendingUp className="w-4 h-4 text-emerald-600" />
                  Income vs Expenses ({periodLabel})
                </h3>
                <span
                  className={`text-xs font-mono font-semibold ${
                    (summary?.netSurplusPaise || 0) >= 0
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-red-600 dark:text-red-400'
                  }`}
                >
                  Net: {(summary?.netSurplusPaise || 0) < 0 ? '-' : '+'}
                  {formatINR(Math.abs(summary?.netSurplusPaise || 0))}
                </span>
              </div>

              {incomeVsExpenseData.length === 0 ? (
                <EmptyChartState message={`No income or expense flows recorded for ${periodLabel}.`} />
              ) : (
                <div className="h-64 min-w-0">
                  <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={240}>
                    <BarChart data={incomeVsExpenseData}>
                      <CartesianGrid strokeDasharray="3 3" opacity={0.2} />
                      <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                      <YAxis tickFormatter={formatAxisINR} tick={{ fontSize: 11 }} />
                      <Tooltip formatter={(value: any) => [`₹${Number(value).toLocaleString('en-IN')}`, '']} />
                      <Legend />
                      <Bar dataKey="Income" fill="#16a34a" radius={[6, 6, 0, 0]} isAnimationActive={false} />
                      <Bar dataKey="Expenses" fill="#dc2626" radius={[6, 6, 0, 0]} isAnimationActive={false} />
                      <Bar dataKey="Investments" fill="#4f46e5" radius={[6, 6, 0, 0]} isAnimationActive={false} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>

            {/* Chart 4: Spending & Income Timeline */}
            <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs space-y-3 min-w-0">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  {analyticsPeriod === 'yearly'
                    ? `Monthly Spending Timeline (${selectedYear})`
                    : analyticsPeriod === 'weekly'
                    ? `Weekly Spending Timeline (${formatMonthYearLabel(selectedMonthYear)})`
                    : `Daily Spending Timeline (${formatMonthYearLabel(selectedMonthYear)})`}
                </h3>
                <span className="text-[11px] text-slate-400 font-mono">
                  {timelineData.length} buckets
                </span>
              </div>

              {!hasTimelineActivity ? (
                <EmptyChartState message={`No spending or income activity in ${periodLabel}.`} />
              ) : (
                <div className="h-64 min-w-0">
                  <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={240}>
                    <LineChart data={timelineData}>
                      <CartesianGrid strokeDasharray="3 3" opacity={0.2} />
                      <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                      <YAxis tickFormatter={formatAxisINR} tick={{ fontSize: 11 }} />
                      <Tooltip formatter={(value: any) => [`₹${Number(value).toLocaleString('en-IN')}`, '']} />
                      <Legend />
                      <Line
                        type="monotone"
                        dataKey="Expenses"
                        stroke="#dc2626"
                        strokeWidth={2.5}
                        dot={{ r: 3 }}
                        isAnimationActive={false}
                      />
                      <Line
                        type="monotone"
                        dataKey="Income"
                        stroke="#16a34a"
                        strokeWidth={2}
                        dot={{ r: 2.5 }}
                        isAnimationActive={false}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>

            {/* Chart 5: Transactions Analytics (Payment Method Breakdown) */}
            <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs space-y-3 min-w-0">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <Receipt className="w-4 h-4 text-cyan-600" />
                  Transactions Analytics by Payment Method
                </h3>
                <span className="text-xs text-slate-400 font-mono">
                  {summary?.transactionCount || 0} total txns
                </span>
              </div>

              {paymentMethodData.length === 0 ? (
                <EmptyChartState message={`No expense transactions by payment method in ${periodLabel}.`} />
              ) : (
                <div className="h-64 min-w-0">
                  <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={240}>
                    <BarChart data={paymentMethodData}>
                      <CartesianGrid strokeDasharray="3 3" opacity={0.2} />
                      <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                      <YAxis tickFormatter={formatAxisINR} tick={{ fontSize: 11 }} />
                      <Tooltip
                        formatter={(value: any, name: any) => [
                          name === 'Amount' ? `₹${Number(value).toLocaleString('en-IN')}` : value,
                          name
                        ]}
                      />
                      <Bar dataKey="Amount" fill="#0891b2" radius={[6, 6, 0, 0]} isAnimationActive={false} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>

            {/* Chart 6: Budget Ceiling Utilization Donut */}
            <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs space-y-3 min-w-0">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  Budget Ceiling Utilization ({budgetPeriodLabel})
                </h3>
                <span className="text-xs font-mono text-slate-500">
                  {analyticsData?.budgetAnalytics?.utilizationPercent || 0}% used
                </span>
              </div>

              {budgetDonutData.length === 0 ? (
                <EmptyChartState message={`No budget configured for ${budgetPeriodLabel}.`} />
              ) : (
                <div className="h-64 min-w-0">
                  <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={240}>
                    <PieChart>
                      <Pie
                        data={budgetDonutData}
                        cx="50%"
                        cy="46%"
                        innerRadius={46}
                        outerRadius={74}
                        dataKey="value"
                        isAnimationActive={false}
                        label={false}
                      >
                        {budgetDonutData.map((entry, idx) => (
                          <Cell key={`budget-donut-${entry.name}-${idx}`} fill={entry.color} />
                        ))}
                      </Pie>
                      <Tooltip formatter={(value: any) => [`₹${Number(value).toLocaleString('en-IN')}`, '']} />
                      <Legend wrapperStyle={{ fontSize: '11px' }} />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>

            {/* Chart 7: Budget Analytics (5-Bucket Planned vs Actual) */}
            <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs space-y-3 min-w-0">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  Budget vs Actual Allocation ({budgetPeriodLabel})
                </h3>
                <span className="text-xs font-mono text-slate-500">
                  Ceiling: {formatINR(analyticsData?.budgetAnalytics?.totalBudgetPaise || 0)}
                </span>
              </div>

              {budgetBucketBarData.length === 0 ? (
                <EmptyChartState message={`No budget bucket data for ${budgetPeriodLabel}.`} />
              ) : (
                <div className="h-64 min-w-0">
                  <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={240}>
                    <BarChart data={budgetBucketBarData}>
                      <CartesianGrid strokeDasharray="3 3" opacity={0.2} />
                      <XAxis dataKey="name" tick={{ fontSize: 10 }} />
                      <YAxis tickFormatter={formatAxisINR} tick={{ fontSize: 11 }} />
                      <Tooltip formatter={(value: any) => [`₹${Number(value).toLocaleString('en-IN')}`, '']} />
                      <Legend />
                      <Bar dataKey="Budget" fill="#6366f1" radius={[4, 4, 0, 0]} isAnimationActive={false} />
                      <Bar dataKey="Actual" fill="#059669" radius={[4, 4, 0, 0]} isAnimationActive={false} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>

            {/* Chart 8: Credit Card Analytics */}
            <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs space-y-3 min-w-0">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <CreditCard className="w-4 h-4 text-red-500" />
                  Credit Card Analytics &amp; Utilization
                </h3>
                <span className="text-xs font-mono text-red-600 dark:text-red-400">
                  Debt: {formatINR(analyticsData?.creditCardAnalytics?.totalOutstandingPaise || 0)}
                </span>
              </div>

              {creditCardBarData.length === 0 ? (
                <EmptyChartState message="No active credit cards or card transactions found." />
              ) : (
                <div className="h-64 min-w-0">
                  <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={240}>
                    <BarChart data={creditCardBarData}>
                      <CartesianGrid strokeDasharray="3 3" opacity={0.2} />
                      <XAxis dataKey="name" tick={{ fontSize: 10 }} />
                      <YAxis tickFormatter={formatAxisINR} tick={{ fontSize: 11 }} />
                      <Tooltip formatter={(value: any) => [`₹${Number(value).toLocaleString('en-IN')}`, '']} />
                      <Legend />
                      <Bar dataKey="Outstanding" fill="#dc2626" radius={[4, 4, 0, 0]} isAnimationActive={false} />
                      <Bar dataKey="Available" fill="#16a34a" radius={[4, 4, 0, 0]} isAnimationActive={false} />
                      <Bar dataKey="MonthSpend" name="Period Spend" fill="#f59e0b" radius={[4, 4, 0, 0]} isAnimationActive={false} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>

            {/* Chart 9: Investment Portfolio Breakdown */}
            <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs space-y-3 min-w-0">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  Investment Portfolio Diversification
                </h3>
                <div className="text-right font-mono">
                  <span className="text-xs text-blue-600 dark:text-blue-400 block">
                    Value: {formatINR(analyticsData?.investmentAnalytics?.totalCurrentValueInPaise || 0)}
                  </span>
                  <span className="text-[10px] text-slate-400">
                    {periodLabel} deposits: {formatINR(analyticsData?.investmentAnalytics?.periodInvestmentDepositPaise || 0)}
                  </span>
                </div>
              </div>

              {invPieData.length === 0 ? (
                <EmptyChartState message="No investment holdings recorded in your portfolio." />
              ) : (
                <div className="h-64 min-w-0">
                  <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={240}>
                    <PieChart>
                      <Pie
                        data={invPieData}
                        cx="50%"
                        cy="46%"
                        outerRadius={74}
                        innerRadius={34}
                        dataKey="value"
                        isAnimationActive={false}
                        label={false}
                      >
                        {invPieData.map((entry, index) => (
                          <Cell key={`inv-cell-${entry.name}-${index}`} fill={COLORS[(index + 2) % COLORS.length]} />
                        ))}
                      </Pie>
                      <Tooltip formatter={(value: any) => [`₹${Number(value).toLocaleString('en-IN')}`, 'Valuation']} />
                      <Legend wrapperStyle={{ fontSize: '11px' }} />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>

            {/* Chart 10: Account & Balance Analytics */}
            <div className="lg:col-span-2 p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs space-y-3 min-w-0">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <Landmark className="w-4 h-4 text-sky-600" />
                  Account &amp; Balance Analytics (Active Balances + {periodLabel} Flows)
                </h3>
                <div className="flex items-center gap-3 text-xs font-mono text-slate-500">
                  <span>Banks: <strong className="text-slate-800 dark:text-slate-200">{formatINR(analyticsData?.accountBalanceAnalytics?.totalBankPaise || 0)}</strong></span>
                  <span>Cash: <strong className="text-emerald-600 dark:text-emerald-400">{formatINR(analyticsData?.accountBalanceAnalytics?.totalCashPaise || 0)}</strong></span>
                </div>
              </div>

              {balanceBarData.length === 0 ? (
                <EmptyChartState message="No active bank accounts or cash wallet holdings found." />
              ) : (
                <div className="h-64 min-w-0">
                  <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={240}>
                    <BarChart data={balanceBarData}>
                      <CartesianGrid strokeDasharray="3 3" opacity={0.2} />
                      <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                      <YAxis tickFormatter={formatAxisINR} tick={{ fontSize: 11 }} />
                      <Tooltip formatter={(value: any) => [`₹${Number(value).toLocaleString('en-IN')}`, '']} />
                      <Legend />
                      <Bar dataKey="Balance" fill="#0284c7" radius={[6, 6, 0, 0]} isAnimationActive={false} />
                      <Bar dataKey="Inflow" name="Period Inflow" fill="#16a34a" radius={[6, 6, 0, 0]} isAnimationActive={false} />
                      <Bar dataKey="Outflow" name="Period Outflow" fill="#f97316" radius={[6, 6, 0, 0]} isAnimationActive={false} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
};
