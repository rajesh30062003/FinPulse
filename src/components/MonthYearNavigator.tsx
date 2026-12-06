import React, { useMemo } from 'react';
import { Calendar, ChevronLeft, ChevronRight, RefreshCw, AlertCircle, RotateCcw } from 'lucide-react';
import { useFinancial } from '../context/FinancialContext';
import {
  extractMonthYear,
  formatMonthYearLabel,
  getCurrentMonthYear,
  getMonthNames
} from '../utils/dateUtils';

export const MonthYearNavigator: React.FC = () => {
  const {
    activeTab,
    analyticsPeriod,
    selectedMonthYear,
    selectedYear,
    selectedMonth,
    setMonthAndYear,
    goToPrevMonth,
    goToNextMonth,
    goToCurrentMonth,
    isMonthLoading,
    fetchError,
    refreshAll,
    transactions
  } = useFinancial();

  const hiddenTabs = new Set(['settings', 'notifications']);
  const currentMonthYear = getCurrentMonthYear();
  const currentYear = new Date().getFullYear();
  const isCurrentMonth = selectedMonthYear === currentMonthYear;
  const isCurrentYear = selectedYear === currentYear;
  const isYearlyAnalytics = activeTab === 'analytics' && analyticsPeriod === 'yearly';
  const monthNames = useMemo(() => getMonthNames(), []);

  const yearOptions = useMemo(() => {
    const nowYear = new Date().getFullYear();
    const minYear = Math.min(2020, nowYear - 10);
    const maxYear = nowYear + 5;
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
  }, [transactions, selectedYear]);

  if (hiddenTabs.has(activeTab)) {
    return null;
  }

  return (
    <div className="bg-white/80 dark:bg-slate-900/80 backdrop-blur-sm border-b border-slate-200 dark:border-slate-800 px-4 lg:px-8 py-2.5">
      <div className="max-w-7xl mx-auto flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
          <Calendar className="w-4 h-4 text-blue-600 shrink-0" />
          <span className="font-medium">{isYearlyAnalytics ? 'Reporting Year:' : 'Reporting Period:'}</span>
          <span className="font-bold text-slate-900 dark:text-white" data-testid="active-reporting-period">
            {isYearlyAnalytics ? String(selectedYear) : formatMonthYearLabel(selectedMonthYear)}
          </span>
          {isMonthLoading && (
            <span className="inline-flex items-center gap-1 text-[11px] text-blue-600 dark:text-blue-400 font-medium ml-1">
              <RefreshCw className="w-3 h-3 animate-spin" />
              <span>Syncing...</span>
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {fetchError && (
            <button
              type="button"
              onClick={() => refreshAll()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-300 text-[11px] font-medium hover:bg-red-100 transition-colors cursor-pointer"
              title={fetchError}
            >
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>Sync Error · Retry</span>
            </button>
          )}

          {isYearlyAnalytics ? (
            <>
              <div className="inline-flex items-center rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 p-0.5 shadow-2xs">
                <button
                  type="button"
                  onClick={() => setMonthAndYear(selectedYear - 1, selectedMonth)}
                  aria-label="Previous Year"
                  title="Previous Year"
                  data-testid="prev-year-btn"
                  className="p-1.5 rounded-md text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-700 hover:text-slate-900 dark:hover:text-white transition-colors cursor-pointer"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>

                <select
                  aria-label="Select Year"
                  data-testid="year-select"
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
                  data-testid="next-year-btn"
                  className="p-1.5 rounded-md text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-700 hover:text-slate-900 dark:hover:text-white transition-colors cursor-pointer"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>

              {!isCurrentYear && (
                <button
                  type="button"
                  onClick={goToCurrentMonth}
                  data-testid="current-year-btn"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300 text-[11px] font-semibold hover:bg-blue-100 dark:hover:bg-blue-900/50 transition-colors cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Current Year</span>
                </button>
              )}
            </>
          ) : (
            <>
              <div className="inline-flex items-center rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 p-0.5 shadow-2xs">
                <button
                  type="button"
                  onClick={goToPrevMonth}
                  aria-label="Previous Month"
                  title="Previous Month"
                  data-testid="prev-month-btn"
                  className="p-1.5 rounded-md text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-700 hover:text-slate-900 dark:hover:text-white transition-colors cursor-pointer"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>

                <select
                  aria-label="Select Month"
                  data-testid="month-select"
                  value={selectedMonth}
                  onChange={e => setMonthAndYear(selectedYear, parseInt(e.target.value, 10))}
                  className="px-2 py-1 text-xs font-semibold text-slate-800 dark:text-slate-100 bg-transparent focus:outline-hidden cursor-pointer"
                >
                  {monthNames.map(m => (
                    <option key={m.value} value={m.value} className="bg-white dark:bg-slate-900 text-slate-900 dark:text-white">
                      {m.label}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="Select Year"
                  data-testid="year-select"
                  value={selectedYear}
                  onChange={e => setMonthAndYear(parseInt(e.target.value, 10), selectedMonth)}
                  className="px-2 py-1 text-xs font-mono font-semibold text-slate-800 dark:text-slate-100 bg-transparent border-l border-slate-200 dark:border-slate-700 focus:outline-hidden cursor-pointer"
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
                  data-testid="next-month-btn"
                  className="p-1.5 rounded-md text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-700 hover:text-slate-900 dark:hover:text-white transition-colors cursor-pointer"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>

              {!isCurrentMonth && (
                <button
                  type="button"
                  onClick={goToCurrentMonth}
                  data-testid="current-month-btn"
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
    </div>
  );
};
