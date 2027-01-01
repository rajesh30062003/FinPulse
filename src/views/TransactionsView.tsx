import React, { useState, useMemo } from 'react';
import { History, Search, Download, Trash2, Edit2, BarChart3, Inbox } from 'lucide-react';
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
import { api, formatINR } from '../services/api';
import { ITransaction } from '../types';
import { extractMonthYear, formatDisplayDate, formatMonthYearLabel } from '../utils/dateUtils';

const NON_ORDINARY_EXPENSE_CATEGORIES = new Set([
  'Investment',
  'Transfer',
  'Liability Settlement',
  'Emergency Fund',
  'Savings'
]);

export const TransactionsView: React.FC = () => {
  const {
    transactions,
    selectedMonthYear,
    refreshAll,
    setEditingTransaction,
    setIsAddTxOpen
  } = useFinancial();

  const [scope, setScope] = useState<'month' | 'all'>('month');
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [methodFilter, setMethodFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [selectedTx, setSelectedTx] = useState<ITransaction | null>(null);

  const filtered = useMemo(() => {
    return transactions.filter(t => {
      if (t.isDeleted || t.status === 'Reversed') return false;
      if (scope === 'month' && extractMonthYear(t.date) !== selectedMonthYear) return false;
      if (search) {
        const q = search.toLowerCase();
        const match =
          (t.description || '').toLowerCase().includes(q) ||
          (t.subCategory || '').toLowerCase().includes(q);
        if (!match) return false;
      }
      if (categoryFilter && t.mainCategory !== categoryFilter) return false;
      if (methodFilter && t.paymentMethod !== methodFilter) return false;
      if (typeFilter && t.type !== typeFilter) return false;
      return true;
    });
  }, [transactions, scope, selectedMonthYear, search, categoryFilter, methodFilter, typeFilter]);

  const txAnalytics = useMemo(() => {
    let inflowPaise = 0;
    let outflowPaise = 0;
    let investmentPaise = 0;
    let transferAndSettlementPaise = 0;
    const byMethod: Record<string, number> = {};

    for (const t of filtered) {
      const amt = Number(t.amountInPaise) || 0;
      if (t.type === 'income') {
        inflowPaise += amt;
      } else if (
        (t.type === 'expense' || t.type === 'credit_card_expense') &&
        !NON_ORDINARY_EXPENSE_CATEGORIES.has(t.mainCategory)
      ) {
        outflowPaise += amt;
        const m = t.paymentMethod || 'Other';
        byMethod[m] = (byMethod[m] || 0) + amt / 100;
      } else if (t.type === 'investment_deposit' || t.mainCategory === 'Investment') {
        investmentPaise += amt;
      } else {
        transferAndSettlementPaise += amt;
      }
    }

    const methodChartData = Object.entries(byMethod)
      .map(([name, Amount]) => ({ name, Amount }))
      .sort((a, b) => b.Amount - a.Amount);

    return { inflowPaise, outflowPaise, investmentPaise, transferAndSettlementPaise, methodChartData };
  }, [filtered]);

  const handleDelete = async (id: string) => {
    if (confirm('Delete this transaction? The system will atomically reverse its balance and budget effects.')) {
      try {
        await api.deleteTransaction(id);
        await refreshAll();
        if (selectedTx?.id === id) setSelectedTx(null);
      } catch (err: any) {
        alert('Failed to delete: ' + err.message);
      }
    }
  };

  const handleEdit = (tx: ITransaction) => {
    setEditingTransaction(tx);
    setIsAddTxOpen(true);
  };

  const handleExportCSV = async () => {
    try {
      await api.exportTransactionsCsv();
    } catch (err: any) {
      alert(err?.message || 'Failed to export CSV');
    }
  };

  const scopeLabel = scope === 'month' ? formatMonthYearLabel(selectedMonthYear) : 'All Months';

  return (
    <div className="p-4 lg:p-8 space-y-6 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <History className="w-5 h-5 text-blue-600" />
            Financial Transaction History &amp; Audit Ledger
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Showing <strong>{scopeLabel}</strong> ({filtered.length} record{filtered.length !== 1 ? 's' : ''}). Editing or deleting atomically updates balances and charts.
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
              All Months
            </button>
          </div>

          <button
            onClick={handleExportCSV}
            className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <Download className="w-4 h-4" />
            <span>Export CSV</span>
          </button>
        </div>
      </div>

      {/* Transactions Analytics Summary + Payment Method Mini-Chart */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs">
            <span className="text-[11px] text-slate-500">Inflow ({scopeLabel})</span>
            <div className="text-lg font-bold font-mono text-emerald-600 dark:text-emerald-400 mt-1">
              {formatINR(txAnalytics.inflowPaise)}
            </div>
          </div>
          <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs">
            <span className="text-[11px] text-slate-500">Ordinary Expenses</span>
            <div className="text-lg font-bold font-mono text-red-600 dark:text-red-400 mt-1">
              {formatINR(txAnalytics.outflowPaise)}
            </div>
          </div>
          <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs">
            <span className="text-[11px] text-slate-500">Investments</span>
            <div className="text-lg font-bold font-mono text-indigo-600 dark:text-indigo-400 mt-1">
              {formatINR(txAnalytics.investmentPaise)}
            </div>
          </div>
          <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs">
            <span className="text-[11px] text-slate-500">Transfers &amp; Bills</span>
            <div className="text-lg font-bold font-mono text-slate-700 dark:text-slate-300 mt-1">
              {formatINR(txAnalytics.transferAndSettlementPaise)}
            </div>
          </div>
        </div>

        <div key={`tx-method-chart-${selectedMonthYear}-${scope}`} className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs min-w-0">
          <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 dark:text-slate-100 mb-2">
            <BarChart3 className="w-3.5 h-3.5 text-blue-600" />
            <span>Spend by Payment Method</span>
          </div>
          {txAnalytics.methodChartData.length === 0 ? (
            <div className="h-24 flex items-center justify-center text-[11px] text-slate-400">
              <Inbox className="w-4 h-4 mr-1.5 opacity-60" />
              <span>No expenses in {scopeLabel}</span>
            </div>
          ) : (
            <div className="h-24 min-w-0">
              <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={90}>
                <BarChart data={txAnalytics.methodChartData}>
                  <XAxis dataKey="name" tick={{ fontSize: 10 }} />
                  <Tooltip formatter={(value: any) => [`₹${Number(value).toLocaleString('en-IN')}`, 'Spend']} />
                  <Bar dataKey="Amount" fill="#2563eb" radius={[4, 4, 0, 0]} isAnimationActive={false} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>

      {/* Filter and Search Bar */}
      <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
          <input
            type="text"
            placeholder="Search description, subcategory..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={categoryFilter}
            onChange={e => setCategoryFilter(e.target.value)}
            className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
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
            value={methodFilter}
            onChange={e => setMethodFilter(e.target.value)}
            className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
          >
            <option value="">All Payment Methods</option>
            <option value="Cash">Cash</option>
            <option value="Bank Account">Bank Account</option>
            <option value="Credit Card">Credit Card</option>
            <option value="UPI">UPI</option>
          </select>

          <select
            value={typeFilter}
            onChange={e => setTypeFilter(e.target.value)}
            className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
          >
            <option value="">All Types</option>
            <option value="income">Income</option>
            <option value="expense">Expense</option>
            <option value="credit_card_expense">Credit Card Expense</option>
            <option value="credit_card_payment">CC Bill Payment</option>
            <option value="transfer">Bank Transfer</option>
            <option value="cash_deposit">Cash to Bank Transfer</option>
            <option value="cash_withdrawal">Cash Withdrawal</option>
            <option value="investment_deposit">Investment Deposit</option>
            <option value="fd_withdrawal">FD Withdrawal</option>
            <option value="emergency_deposit">Emergency Fund</option>
          </select>

          {(search || categoryFilter || methodFilter || typeFilter) && (
            <button
              onClick={() => { setSearch(''); setCategoryFilter(''); setMethodFilter(''); setTypeFilter(''); }}
              className="px-3 py-2 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
            >
              Reset Filters
            </button>
          )}
        </div>
      </div>

      {/* Transactions Table */}
      <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="bg-slate-50/80 dark:bg-slate-800/40 border-b border-slate-200 dark:border-slate-800 text-slate-500 text-left">
                <th className="py-3 px-4 font-semibold">Date</th>
                <th className="py-3 px-4 font-semibold">Type</th>
                <th className="py-3 px-4 font-semibold">Description</th>
                <th className="py-3 px-4 font-semibold">Category</th>
                <th className="py-3 px-4 font-semibold">Payment Method</th>
                <th className="py-3 px-4 font-semibold text-right">Amount</th>
                <th className="py-3 px-4 font-semibold text-center">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-slate-400">
                    No transactions found for {scopeLabel} matching the selected filters.
                  </td>
                </tr>
              ) : (
                filtered.map(t => {
                  const isIncome = t.type === 'income';
                  const isFdWithdrawal = t.type === 'fd_withdrawal';
                  const isSettlement = t.type === 'credit_card_payment';
                  const isTransfer = t.type === 'transfer' || t.type === 'cash_withdrawal' || t.type === 'cash_deposit';
                  const canEdit =
                    t.type === 'income' ||
                    t.type === 'expense' ||
                    t.type === 'credit_card_expense' ||
                    t.type === 'transfer' ||
                    t.type === 'investment_deposit';

                  return (
                    <tr
                      key={t.id}
                      className="hover:bg-slate-50/60 dark:hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="py-3 px-4 font-mono text-slate-400 whitespace-nowrap">
                        {formatDisplayDate(t.date)}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full capitalize ${
                          isIncome
                            ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300'
                            : isFdWithdrawal
                            ? 'bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300'
                            : isSettlement
                            ? 'bg-blue-100 dark:bg-blue-950 text-blue-700 dark:text-blue-300'
                            : isTransfer
                            ? 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                            : 'bg-red-50 dark:bg-red-950/60 text-red-600 dark:text-red-300'
                        }`}>
                          {t.type.replace(/_/g, ' ')}
                        </span>
                      </td>
                      <td className="py-3 px-4 font-medium text-slate-900 dark:text-slate-100">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span>{t.description}</span>
                          {(t as any).syncStatus === 'conflict' ? (
                            <span className="px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-600 dark:text-rose-300 text-[10px] font-semibold">
                              Conflict
                            </span>
                          ) : (t as any).syncStatus ? (
                            <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px] font-semibold">
                              Pending sync
                            </span>
                          ) : null}
                        </div>
                        {t.notes && <span className="block text-[10px] text-slate-400 font-normal truncate max-w-xs">{t.notes}</span>}
                      </td>
                      <td className="py-3 px-4 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                        {t.mainCategory} · {t.subCategory}
                      </td>
                      <td className="py-3 px-4 text-slate-500 whitespace-nowrap">
                        {t.paymentMethod}
                      </td>
                      <td className={`py-3 px-4 text-right font-mono font-bold whitespace-nowrap ${
                        isIncome
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : isFdWithdrawal
                          ? 'text-indigo-600 dark:text-indigo-400'
                          : isSettlement
                          ? 'text-blue-600 dark:text-blue-400'
                          : 'text-slate-900 dark:text-white'
                      }`}>
                        {isIncome || isFdWithdrawal ? '+' : isTransfer ? '' : '-'}{formatINR(t.amountInPaise)}
                      </td>
                      <td className="py-3 px-4 text-center whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          {canEdit && (
                            <button
                              onClick={() => handleEdit(t)}
                              title="Edit transaction"
                              className="p-1 rounded text-slate-400 hover:text-blue-600 transition-colors cursor-pointer"
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            onClick={() => handleDelete(t.id)}
                            title="Reverse and delete transaction"
                            className="p-1 rounded text-slate-400 hover:text-red-600 transition-colors cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
