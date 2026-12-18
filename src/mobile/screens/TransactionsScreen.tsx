import React, { useMemo, useState } from 'react';
import {
  ArrowUpDown,
  BarChart2,
  Filter,
  Plus,
  Search,
} from 'lucide-react';
import { useMobileAuth } from '../context/MobileAuthContext';
import { useMobileFinancial } from '../context/MobileFinancialContext';
import { useMobilePreferences } from '../context/MobilePreferencesContext';
import type { ITransaction } from '../types';
import {
  buildFilteredTransactionTrend,
  type TrendGranularity,
} from '../utils/analyticsCharts';
import {
  CashflowTimelineChart,
  ExpenseDonutChart,
} from '../components/MobileFinancialCharts';
import {
  extractCalendarDate,
  extractMonthYear,
  formatCurrencyFromPaise,
  formatMaskedCurrency,
  formatMonthYearLabel,
} from '../utils/formatters';
import {
  isActiveTransaction,
  isInvestmentDepositTransaction,
  isOrdinaryExpenseTransaction,
  isTransferTransaction,
  resolveTransactionAccountLabel,
} from '../utils/financialCalculations';
import {
  MobileEmptyState,
  MobileErrorBanner,
  MobileListSkeleton,
} from '../components/MobileStateViews';
import { TransactionCard } from '../components/TransactionCard';

type FilterKind = 'all' | 'income' | 'expense' | 'investment' | 'transfer' | 'settlement';
type ScopeKind = 'month' | 'all';
type SortOption = 'date_desc' | 'date_asc' | 'amount_desc' | 'amount_asc';

interface TransactionsScreenProps {
  onOpenAddTransaction: () => void;
  onSelectTransaction: (tx: ITransaction) => void;
}

function classifyTransactionFilter(tx: ITransaction): Exclude<FilterKind, 'all'> {
  if (tx.type === 'income') return 'income';
  if (isInvestmentDepositTransaction(tx)) return 'investment';
  if (isTransferTransaction(tx)) return 'transfer';
  if (isOrdinaryExpenseTransaction(tx)) return 'expense';
  return 'settlement';
}

export const TransactionsScreen: React.FC<TransactionsScreenProps> = ({
  onOpenAddTransaction,
  onSelectTransaction,
}) => {
  const { user } = useMobileAuth();
  const {
    profile,
    transactions,
    accounts,
    creditCards,
    selectedMonthYear,
    isLoading,
    isRefreshing,
    hasLoadedOnce,
    sectionErrors,
    refreshAll,
  } = useMobileFinancial();
  const { hideBalancesByDefault, showDecimals } = useMobilePreferences();

  const [scope, setScope] = useState<ScopeKind>('month');
  const [filter, setFilter] = useState<FilterKind>('all');
  const [query, setQuery] = useState('');
  const [showAdvancedFilters, setShowAdvancedFilters] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState('');
  const [accountFilter, setAccountFilter] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [sortBy, setSortBy] = useState<SortOption>('date_desc');
  const [showCharts, setShowCharts] = useState(false);
  const [chartGranularity, setChartGranularity] = useState<TrendGranularity>('daily');

  const currency = profile?.currency || user?.currency || 'INR';
  const fmt = (paise: number) =>
    hideBalancesByDefault
      ? formatMaskedCurrency(currency)
      : formatCurrencyFromPaise(paise, currency, showDecimals);

  const filtered = useMemo(() => {
    const active = transactions.filter((tx) => isActiveTransaction(tx));
    const list = active.filter((tx) => {
      if (
        scope === 'month' &&
        !startDate &&
        !endDate &&
        extractMonthYear(tx.date) !== selectedMonthYear
      ) {
        return false;
      }
      if (filter !== 'all' && classifyTransactionFilter(tx) !== filter) {
        return false;
      }
      if (categoryFilter && tx.mainCategory !== categoryFilter) {
        return false;
      }
      if (accountFilter) {
        if (accountFilter === 'CASH') {
          if (
            tx.paymentMethod !== 'Cash' &&
            tx.type !== 'cash_deposit' &&
            tx.type !== 'cash_withdrawal'
          ) {
            return false;
          }
        } else if (
          tx.sourceAccountId !== accountFilter &&
          tx.destinationAccountId !== accountFilter &&
          tx.creditCardId !== accountFilter
        ) {
          return false;
        }
      }
      if (startDate || endDate) {
        const cal = extractCalendarDate(tx.date);
        if (!cal) return false;
        if (startDate && cal < startDate) return false;
        if (endDate && cal > endDate) return false;
      }
      if (query.trim()) {
        const q = query.trim().toLowerCase();
        const accountLabel = resolveTransactionAccountLabel(
          tx,
          accounts,
          creditCards
        ).toLowerCase();
        return (
          (tx.description || '').toLowerCase().includes(q) ||
          (tx.mainCategory || '').toLowerCase().includes(q) ||
          (tx.subCategory || '').toLowerCase().includes(q) ||
          (tx.paymentMethod || '').toLowerCase().includes(q) ||
          (tx.notes || '').toLowerCase().includes(q) ||
          accountLabel.includes(q)
        );
      }
      return true;
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'date_asc') {
        return new Date(a.date).getTime() - new Date(b.date).getTime();
      }
      if (sortBy === 'amount_desc') {
        return (Number(b.amountInPaise) || 0) - (Number(a.amountInPaise) || 0);
      }
      if (sortBy === 'amount_asc') {
        return (Number(a.amountInPaise) || 0) - (Number(b.amountInPaise) || 0);
      }
      return new Date(b.date).getTime() - new Date(a.date).getTime();
    });
  }, [
    transactions,
    scope,
    selectedMonthYear,
    filter,
    categoryFilter,
    accountFilter,
    startDate,
    endDate,
    query,
    sortBy,
    accounts,
    creditCards,
  ]);

  const totals = useMemo(() => {
    let inflowPaise = 0;
    let expensePaise = 0;
    for (const tx of filtered) {
      const amt = Number(tx.amountInPaise) || 0;
      if (tx.type === 'income') {
        inflowPaise += amt;
      } else if (isOrdinaryExpenseTransaction(tx)) {
        expensePaise += amt;
      }
    }
    return { inflowPaise, expensePaise };
  }, [filtered]);

  const filteredAnalytics = useMemo(
    () => buildFilteredTransactionTrend(filtered, chartGranularity),
    [filtered, chartGranularity]
  );

  const filters: Array<{ id: FilterKind; label: string }> = [
    { id: 'all', label: 'All' },
    { id: 'income', label: 'Income' },
    { id: 'expense', label: 'Expenses' },
    { id: 'investment', label: 'Invest' },
    { id: 'transfer', label: 'Transfers' },
    { id: 'settlement', label: 'Bills & Goals' },
  ];

  const hasAdvancedActive = Boolean(
    categoryFilter || accountFilter || startDate || endDate || sortBy !== 'date_desc'
  );
  const scopeLabel =
    startDate || endDate
      ? 'Custom Range'
      : scope === 'month'
      ? formatMonthYearLabel(selectedMonthYear)
      : 'All Months';

  return (
    <div className="space-y-4">
      {sectionErrors.transactions && (
        <MobileErrorBanner
          message={sectionErrors.transactions}
          onRetry={() => void refreshAll({ force: true })}
          isRetrying={isRefreshing}
        />
      )}

      <div className="rounded-3xl bg-[#111827]/90 border border-slate-800/80 p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h1 className="font-display font-bold text-base text-white">Transactions</h1>
            <p className="text-[11px] text-slate-400">
              {scopeLabel} · {filtered.length} record{filtered.length === 1 ? '' : 's'}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <div className="inline-flex items-center rounded-xl bg-slate-950/90 border border-slate-800 p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setScope('month')}
                className={`px-2.5 py-1 rounded-lg font-medium transition-colors cursor-pointer ${
                  scope === 'month' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Month
              </button>
              <button
                type="button"
                onClick={() => setScope('all')}
                className={`px-2.5 py-1 rounded-lg font-medium transition-colors cursor-pointer ${
                  scope === 'all' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                All
              </button>
            </div>

            <button
              type="button"
              onClick={onOpenAddTransaction}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-2xl bg-slate-950/70 border border-slate-800/70 px-3 py-2">
            <span className="text-[10px] text-slate-400">Inflow</span>
            <p className="font-mono text-xs font-bold text-emerald-400 mt-0.5">
              +{fmt(totals.inflowPaise)}
            </p>
          </div>
          <div className="rounded-2xl bg-slate-950/70 border border-slate-800/70 px-3 py-2">
            <span className="text-[10px] text-slate-400">Ordinary Expenses</span>
            <p className="font-mono text-xs font-bold text-white mt-0.5">
              -{fmt(totals.expensePaise)}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search description, category, account..."
              className="w-full pl-10 pr-4 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white placeholder-slate-500 focus:outline-hidden focus:border-indigo-500"
            />
          </div>
          <button
            type="button"
            onClick={() => setShowCharts((v) => !v)}
            aria-label="Toggle transaction trend charts"
            className={`px-3 py-2.5 rounded-2xl border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
              showCharts
                ? 'bg-indigo-600/20 border-indigo-500 text-indigo-200'
                : 'bg-slate-950/90 border-slate-800 text-slate-300'
            }`}
          >
            <BarChart2 className="w-3.5 h-3.5" />
            <span>Trends</span>
          </button>
          <button
            type="button"
            onClick={() => setShowAdvancedFilters((v) => !v)}
            aria-label="Toggle advanced filters and sort"
            className={`px-3 py-2.5 rounded-2xl border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
              showAdvancedFilters || hasAdvancedActive
                ? 'bg-indigo-600/20 border-indigo-500 text-indigo-200'
                : 'bg-slate-950/90 border-slate-800 text-slate-300'
            }`}
          >
            <Filter className="w-3.5 h-3.5" />
            <span>Filter</span>
          </button>
        </div>

        {showCharts && (
          <div className="rounded-2xl bg-slate-950/80 border border-slate-800 p-3.5 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-white">
                Filtered Cash Flow &amp; Categories
              </span>
              <div className="inline-flex items-center rounded-xl bg-slate-900 border border-slate-800 p-0.5 text-[10px]">
                {(['daily', 'weekly', 'monthly'] as TrendGranularity[]).map((g) => (
                  <button
                    key={g}
                    type="button"
                    onClick={() => setChartGranularity(g)}
                    className={`px-2 py-1 rounded-lg capitalize font-medium cursor-pointer ${
                      chartGranularity === g ? 'bg-indigo-600 text-white' : 'text-slate-400'
                    }`}
                  >
                    {g}
                  </button>
                ))}
              </div>
            </div>

            <CashflowTimelineChart
              data={filteredAnalytics.series}
              currency={currency}
              showDecimals={showDecimals}
              height={180}
            />

            {filteredAnalytics.categoryBreakdown.length > 0 && (
              <div className="pt-2 border-t border-slate-800/80 space-y-2">
                <p className="text-[11px] font-semibold text-slate-300">Category Spending</p>
                <ExpenseDonutChart
                  slices={filteredAnalytics.categoryBreakdown}
                  currency={currency}
                  showDecimals={showDecimals}
                />
              </div>
            )}
          </div>
        )}

        {showAdvancedFilters && (
          <div className="rounded-2xl bg-slate-950/80 border border-slate-800 p-3 space-y-2.5 text-xs">
            <div className="grid grid-cols-2 gap-2">
              <select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                aria-label="Filter by category"
                className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-[11px] text-white"
              >
                <option value="">All Categories</option>
                <option value="Essential">Essential</option>
                <option value="Fun">Fun</option>
                <option value="Investment">Investment</option>
                <option value="Emergency Fund">Emergency Fund</option>
                <option value="Savings">Savings</option>
                <option value="Transfer">Transfer</option>
                <option value="Liability Settlement">Liability Settlement</option>
              </select>

              <select
                value={accountFilter}
                onChange={(e) => setAccountFilter(e.target.value)}
                aria-label="Filter by account"
                className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-[11px] text-white"
              >
                <option value="">All Accounts &amp; Cards</option>
                <option value="CASH">Cash Wallet</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.bankName} ({a.accountNickname})
                  </option>
                ))}
                {creditCards.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.cardName} (•••• {c.lastFourDigits})
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <span className="text-[10px] text-slate-500 block mb-1">From Date</span>
                <input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-800 text-[11px] font-mono text-white"
                />
              </div>
              <div>
                <span className="text-[10px] text-slate-500 block mb-1">To Date</span>
                <input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-800 text-[11px] font-mono text-white"
                />
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 pt-1">
              <div className="flex items-center gap-1.5 flex-1">
                <ArrowUpDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as SortOption)}
                  aria-label="Sort transactions"
                  className="flex-1 px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-800 text-[11px] text-white"
                >
                  <option value="date_desc">Date: Newest First</option>
                  <option value="date_asc">Date: Oldest First</option>
                  <option value="amount_desc">Amount: High to Low</option>
                  <option value="amount_asc">Amount: Low to High</option>
                </select>
              </div>
              {hasAdvancedActive && (
                <button
                  type="button"
                  onClick={() => {
                    setCategoryFilter('');
                    setAccountFilter('');
                    setStartDate('');
                    setEndDate('');
                    setSortBy('date_desc');
                  }}
                  className="px-2.5 py-1.5 rounded-xl bg-slate-800 text-[11px] text-slate-300 cursor-pointer"
                >
                  Reset
                </button>
              )}
            </div>
          </div>
        )}

        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pt-0.5">
          {filters.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setFilter(item.id)}
              className={`px-3 py-1.5 rounded-full text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                filter === item.id
                  ? 'bg-indigo-600 text-white'
                  : 'bg-slate-900 border border-slate-800 text-slate-400 hover:text-slate-200'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {isLoading && !hasLoadedOnce ? (
        <MobileListSkeleton count={5} />
      ) : filtered.length === 0 ? (
        <MobileEmptyState
          title="No matching transactions"
          description={
            query || filter !== 'all' || hasAdvancedActive
              ? 'Try clearing your search/filters or switching to All Months.'
              : `No transactions recorded for ${scopeLabel}.`
          }
          actionLabel={scope === 'month' ? 'Show All Months' : 'Record Transaction'}
          onAction={scope === 'month' ? () => setScope('all') : onOpenAddTransaction}
        />
      ) : (
        <div className="space-y-2.5">
          {filtered.map((tx) => (
            <TransactionCard
              key={tx.id}
              tx={tx}
              accounts={accounts}
              creditCards={creditCards}
              currency={currency}
              showDecimals={showDecimals}
              hideAmount={hideBalancesByDefault}
              onSelect={onSelectTransaction}
            />
          ))}
        </div>
      )}
    </div>
  );
};
