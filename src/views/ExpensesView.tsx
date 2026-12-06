import React, { useState, useMemo } from 'react';
import { Receipt, Plus, Inbox } from 'lucide-react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer
} from 'recharts';
import { useFinancial } from '../context/FinancialContext';
import { formatINR } from '../services/api';
import { extractMonthYear, formatDisplayDate, formatMonthYearLabel } from '../utils/dateUtils';

const EXCLUDED_MAIN_CATEGORIES = new Set([
  'Investment',
  'Transfer',
  'Liability Settlement',
  'Emergency Fund',
  'Savings'
]);

export const ExpensesView: React.FC = () => {
  const { transactions, setIsAddTxOpen, setAddTxDefaultType, selectedMonthYear } = useFinancial();

  const [scope, setScope] = useState<'month' | 'all'>('month');
  const [activeFilter, setActiveFilter] = useState<'all' | 'Essential' | 'Fun'>('all');

  const allExpenseTxs = useMemo(
    () =>
      transactions.filter(
        t =>
          t.status !== 'Reversed' &&
          !t.isDeleted &&
          (t.type === 'expense' || t.type === 'credit_card_expense') &&
          !EXCLUDED_MAIN_CATEGORIES.has(t.mainCategory)
      ),
    [transactions]
  );

  const scopedExpenseTxs = useMemo(
    () =>
      scope === 'month'
        ? allExpenseTxs.filter(t => extractMonthYear(t.date) === selectedMonthYear)
        : allExpenseTxs,
    [allExpenseTxs, scope, selectedMonthYear]
  );

  const filteredTxs = useMemo(
    () =>
      activeFilter === 'all'
        ? scopedExpenseTxs
        : scopedExpenseTxs.filter(t => t.mainCategory === activeFilter),
    [scopedExpenseTxs, activeFilter]
  );

  const totalExpensePaise = scopedExpenseTxs.reduce((sum, t) => sum + t.amountInPaise, 0);
  const essentialPaise = scopedExpenseTxs
    .filter(t => t.mainCategory === 'Essential')
    .reduce((sum, t) => sum + t.amountInPaise, 0);
  const funPaise = scopedExpenseTxs
    .filter(t => t.mainCategory === 'Fun')
    .reduce((sum, t) => sum + t.amountInPaise, 0);
  const ccPaise = scopedExpenseTxs
    .filter(t => t.type === 'credit_card_expense' || t.paymentMethod === 'Credit Card')
    .reduce((sum, t) => sum + t.amountInPaise, 0);

  const subcategoryChartData = useMemo(() => {
    const map: Record<string, number> = {};
    filteredTxs.forEach(t => {
      const k = t.subCategory || t.mainCategory;
      map[k] = (map[k] || 0) + t.amountInPaise / 100;
    });
    return Object.entries(map)
      .map(([name, Amount]) => ({ name, Amount }))
      .sort((a, b) => b.Amount - a.Amount)
      .slice(0, 10);
  }, [filteredTxs]);

  const scopeLabel = scope === 'month' ? formatMonthYearLabel(selectedMonthYear) : 'All Time';

  return (
    <div className="p-4 lg:p-8 space-y-6 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Receipt className="w-5 h-5 text-red-500" />
            Daily Expense Management
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Showing ordinary consumption expenses for <strong>{scopeLabel}</strong> (excludes investments, transfers, and CC bill payments).
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center p-1 bg-slate-100 dark:bg-slate-800 rounded-lg text-xs font-medium">
            <button
              type="button"
              onClick={() => setScope('month')}
              className={`px-3 py-1.5 rounded-md transition-colors cursor-pointer ${
                scope === 'month'
                  ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs font-semibold'
                  : 'text-slate-500'
              }`}
            >
              Selected Month
            </button>
            <button
              type="button"
              onClick={() => setScope('all')}
              className={`px-3 py-1.5 rounded-md transition-colors cursor-pointer ${
                scope === 'all'
                  ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs font-semibold'
                  : 'text-slate-500'
              }`}
            >
              All Time
            </button>
          </div>

          <button
            onClick={() => {
              setAddTxDefaultType('expense');
              setIsAddTxOpen(true);
            }}
            className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-500 text-white transition-colors self-start sm:self-auto cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Add Expense</span>
          </button>
        </div>
      </div>

      {/* Aggregate Expense Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs">
          <span className="text-xs text-slate-500">
            {scope === 'month' ? 'Total Monthly Expenses' : 'Total All-Time Expenses'}
          </span>
          <div className="text-2xl font-bold font-mono text-slate-900 dark:text-white mt-1">
            {formatINR(totalExpensePaise)}
          </div>
          <span className="text-[11px] text-slate-400">{scopeLabel}</span>
        </div>

        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs">
          <span className="text-xs text-slate-500">Essential Expenses</span>
          <div className="text-2xl font-bold font-mono text-blue-600 dark:text-blue-400 mt-1">
            {formatINR(essentialPaise)}
          </div>
          <span className="text-[11px] text-slate-400">Rent, groceries, utilities, health</span>
        </div>

        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs">
          <span className="text-xs text-slate-500">Fun &amp; Entertainment</span>
          <div className="text-2xl font-bold font-mono text-purple-600 dark:text-purple-400 mt-1">
            {formatINR(funPaise)}
          </div>
          <span className="text-[11px] text-slate-400">Dining, movies, hobbies, trips</span>
        </div>

        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs">
          <span className="text-xs text-slate-500">Credit Card Purchases</span>
          <div className="text-2xl font-bold font-mono text-red-600 dark:text-red-400 mt-1">
            {formatINR(ccPaise)}
          </div>
          <span className="text-[11px] text-slate-400">Recorded as expense, bank untouched</span>
        </div>
      </div>

      {/* Category Breakdown Chart */}
      <div key={`exp-chart-${selectedMonthYear}-${scope}-${activeFilter}`} className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs space-y-3 min-w-0">
        <h3 className="text-sm font-bold text-slate-900 dark:text-white">
          Expense Breakdown by Subcategory ({scopeLabel})
        </h3>
        {subcategoryChartData.length === 0 ? (
          <div className="h-52 flex flex-col items-center justify-center text-xs text-slate-400 bg-slate-50/70 dark:bg-slate-800/30 rounded-xl border border-dashed border-slate-200 dark:border-slate-700">
            <Inbox className="w-6 h-6 mb-1.5 opacity-60" />
            <span>No expenses found for {scopeLabel}.</span>
          </div>
        ) : (
          <div className="h-56 min-w-0">
            <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={210}>
              <BarChart data={subcategoryChartData}>
                <CartesianGrid strokeDasharray="3 3" opacity={0.2} />
                <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                <YAxis tickFormatter={v => (v >= 1000 ? `₹${Math.round(v / 1000)}k` : `₹${v}`)} tick={{ fontSize: 11 }} />
                <Tooltip formatter={(value: any) => [`₹${Number(value).toLocaleString('en-IN')}`, 'Spent']} />
                <Bar dataKey="Amount" fill="#dc2626" radius={[6, 6, 0, 0]} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>

      {/* Filter Tabs */}
      <div className="flex items-center gap-2 border-b border-slate-200 dark:border-slate-800 pb-2">
        {(['all', 'Essential', 'Fun'] as const).map(tab => (
          <button
            key={tab}
            onClick={() => setActiveFilter(tab)}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
              activeFilter === tab
                ? 'bg-blue-600 text-white'
                : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            {tab === 'all' ? 'All Expenses' : tab}
          </button>
        ))}
      </div>

      {/* Expenses Table */}
      <div className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs space-y-4">
        {filteredTxs.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-400">
            No expenses found in this category for {scopeLabel}.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-100 dark:border-slate-800 text-slate-400 text-left">
                  <th className="pb-2 font-medium">Date</th>
                  <th className="pb-2 font-medium">Category</th>
                  <th className="pb-2 font-medium">Subcategory</th>
                  <th className="pb-2 font-medium">Description</th>
                  <th className="pb-2 font-medium">Paid Via</th>
                  <th className="pb-2 font-medium text-right">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
                {filteredTxs.map(t => (
                  <tr key={t.id} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/30">
                    <td className="py-2.5 font-mono text-slate-400">
                      {formatDisplayDate(t.date)}
                    </td>
                    <td className="py-2.5 font-semibold text-slate-800 dark:text-slate-200">
                      {t.mainCategory}
                    </td>
                    <td className="py-2.5 text-slate-600 dark:text-slate-400">
                      {t.subCategory}
                    </td>
                    <td className="py-2.5 text-slate-700 dark:text-slate-300">
                      {t.description}
                    </td>
                    <td className="py-2.5 text-slate-500">
                      {t.paymentMethod}
                    </td>
                    <td className="py-2.5 text-right font-mono font-bold text-slate-900 dark:text-white">
                      -{formatINR(t.amountInPaise)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
