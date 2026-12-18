import type {
  IBankAccount,
  ICashWallet,
  ICreditCard,
  IEmergencyFund,
  IFixedDeposit,
  IMobileInvestmentsResponse,
  ISavingsGoal,
  ITransaction,
} from '../types';
import {
  computeCreditCardSummary,
  computeLiquidityTotals,
  getEffectiveFdStatus,
  isActiveTransaction,
  isOrdinaryExpenseTransaction,
} from './financialCalculations';
import { extractCalendarDate } from './formatters';

export type TrendGranularity = 'daily' | 'weekly' | 'monthly';

export interface ChartTrendPoint {
  key: string;
  label: string;
  incomePaise: number;
  expensePaise: number;
  netPaise: number;
  incomeRupees: number;
  expenseRupees: number;
  netRupees: number;
}

export interface CategorySlicePoint {
  name: string;
  amountInPaise: number;
  valueRupees: number;
  count: number;
  percentage: number;
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatAxisINR(rupees: number): string {
  if (!Number.isFinite(rupees) || rupees === 0) return '₹0';
  const sign = rupees < 0 ? '-' : '';
  const abs = Math.abs(rupees);
  if (abs >= 10_000_000) return `${sign}₹${(abs / 10_000_000).toFixed(1)}Cr`;
  if (abs >= 100_000) return `${sign}₹${(abs / 100_000).toFixed(1)}L`;
  if (abs >= 1_000) return `${sign}₹${(abs / 1_000).toFixed(abs >= 10_000 ? 0 : 1)}k`;
  return `${sign}₹${Math.round(abs)}`;
}

export function buildFilteredTransactionTrend(
  transactions: ITransaction[],
  granularity: TrendGranularity
): {
  series: ChartTrendPoint[];
  totalIncomePaise: number;
  totalExpensePaise: number;
  netPaise: number;
  categoryBreakdown: CategorySlicePoint[];
} {
  const buckets = new Map<string, { label: string; incomePaise: number; expensePaise: number }>();
  const catMap = new Map<string, { name: string; amountInPaise: number; count: number }>();
  let totalIncomePaise = 0;
  let totalExpensePaise = 0;

  for (const tx of transactions) {
    if (!isActiveTransaction(tx)) continue;
    const cal = extractCalendarDate(tx.date);
    if (!cal) continue;

    const amt = Number(tx.amountInPaise) || 0;
    const isInc = tx.type === 'income';
    const isExp = isOrdinaryExpenseTransaction(tx);

    if (isInc) totalIncomePaise += amt;
    if (isExp) {
      totalExpensePaise += amt;
      const rawCat = (tx.subCategory || tx.mainCategory || 'Uncategorized').trim() || 'Uncategorized';
      const catKey = rawCat.toLowerCase();
      const existing = catMap.get(catKey) || { name: rawCat, amountInPaise: 0, count: 0 };
      existing.amountInPaise += amt;
      existing.count += 1;
      catMap.set(catKey, existing);
    }

    if (!isInc && !isExp) continue;

    let key = cal;
    let label = cal.slice(5); // MM-DD
    if (granularity === 'monthly') {
      key = cal.slice(0, 7); // YYYY-MM
      const m = parseInt(key.slice(5, 7), 10);
      label = `${SHORT_MONTHS[(m - 1 + 12) % 12] || 'Jan'} '${key.slice(2, 4)}`;
    } else if (granularity === 'weekly') {
      const day = parseInt(cal.slice(8, 10), 10) || 1;
      const weekNum = Math.min(5, Math.floor((day - 1) / 7) + 1);
      const ym = cal.slice(0, 7);
      const m = parseInt(ym.slice(5, 7), 10);
      key = `${ym}-W${weekNum}`;
      label = `${SHORT_MONTHS[(m - 1 + 12) % 12] || ''} W${weekNum}`;
    }

    const entry = buckets.get(key) || { label, incomePaise: 0, expensePaise: 0 };
    if (isInc) entry.incomePaise += amt;
    if (isExp) entry.expensePaise += amt;
    buckets.set(key, entry);
  }

  const series = Array.from(buckets.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([key, val]) => {
      const netPaise = val.incomePaise - val.expensePaise;
      return {
        key,
        label: val.label,
        incomePaise: val.incomePaise,
        expensePaise: val.expensePaise,
        netPaise,
        incomeRupees: val.incomePaise / 100,
        expenseRupees: val.expensePaise / 100,
        netRupees: netPaise / 100,
      };
    });

  const categoryBreakdown = buildExpenseCategorySlices(
    Array.from(catMap.values()),
    totalExpensePaise
  );

  return {
    series,
    totalIncomePaise,
    totalExpensePaise,
    netPaise: totalIncomePaise - totalExpensePaise,
    categoryBreakdown,
  };
}

export function buildExpenseCategorySlices(
  rawItems: Array<{ name: string; amountInPaise: number; count: number }>,
  totalExpensePaise: number,
  maxSlices: number = 6
): CategorySlicePoint[] {
  if (totalExpensePaise <= 0 || rawItems.length === 0) return [];

  const merged = new Map<string, { name: string; amountInPaise: number; count: number }>();
  for (const item of rawItems) {
    const amt = Number(item.amountInPaise) || 0;
    if (amt <= 0) continue;
    const cleanName = (item.name || '').trim() || 'Uncategorized';
    const key = cleanName.toLowerCase();
    const prev = merged.get(key);
    if (prev) {
      prev.amountInPaise += amt;
      prev.count += Number(item.count) || 0;
    } else {
      merged.set(key, { name: cleanName, amountInPaise: amt, count: Number(item.count) || 0 });
    }
  }

  const sorted = Array.from(merged.values())
    .sort((a, b) => b.amountInPaise - a.amountInPaise)
    .map((item) => ({
      name: item.name,
      amountInPaise: item.amountInPaise,
      valueRupees: item.amountInPaise / 100,
      count: item.count,
      percentage: Number(((item.amountInPaise / totalExpensePaise) * 100).toFixed(1)),
    }));

  if (sorted.length <= maxSlices) return sorted;

  const top = sorted.slice(0, maxSlices);
  const rest = sorted.slice(maxSlices);
  const otherPaise = rest.reduce((s, r) => s + r.amountInPaise, 0);
  const otherCount = rest.reduce((s, r) => s + r.count, 0);
  const hasOther = top.some((t) => t.name.toLowerCase() === 'other');

  return [
    ...top,
    {
      name: hasOther ? 'Other Categories' : 'Other',
      amountInPaise: otherPaise,
      valueRupees: otherPaise / 100,
      count: otherCount,
      percentage: Number(((otherPaise / totalExpensePaise) * 100).toFixed(1)),
    },
  ];
}

export function buildLiveNetWorthBreakdown(params: {
  accounts: IBankAccount[];
  cash: ICashWallet | null;
  investments: IMobileInvestmentsResponse | null;
  fixedDeposits: IFixedDeposit[];
  emergencyFund: IEmergencyFund | null;
  savingsGoals: ISavingsGoal[];
  creditCards: ICreditCard[];
}) {
  const liquidity = computeLiquidityTotals(params.accounts, params.cash);
  const cards = computeCreditCardSummary(params.creditCards);
  const investmentsCurrentPaise = params.investments?.totalCurrentValueInPaise ?? 0;
  const investmentsInvestedPaise = params.investments?.totalInvestedInPaise ?? 0;
  const activeFDs = params.fixedDeposits.filter((fd) => getEffectiveFdStatus(fd) !== 'Withdrawn');
  const activeFdPrincipalPaise = activeFDs.reduce(
    (s, f) => s + (Number(f.principalInPaise) || 0),
    0
  );
  const activeFdMaturityPaise = activeFDs.reduce(
    (s, f) => s + (Number(f.maturityAmountInPaise) || 0),
    0
  );
  const emergencyFundPaise = params.emergencyFund?.currentBalanceInPaise ?? 0;
  const savingsGoalsPaise = params.savingsGoals.reduce(
    (s, g) => s + (Number(g.savedAmountInPaise) || 0),
    0
  );

  const netWorthPaise =
    liquidity.totalLiquidPaise +
    investmentsCurrentPaise +
    activeFdPrincipalPaise +
    emergencyFundPaise +
    savingsGoalsPaise -
    cards.totalOutstandingPaise;

  return {
    netWorthPaise,
    totalLiquidPaise: liquidity.totalLiquidPaise,
    investmentsCurrentPaise,
    investmentsInvestedPaise,
    activeFdPrincipalPaise,
    activeFdMaturityPaise,
    activeFdInterestPaise: Math.max(0, activeFdMaturityPaise - activeFdPrincipalPaise),
    emergencyFundPaise,
    savingsGoalsPaise,
    totalCreditCardDebtPaise: cards.totalOutstandingPaise,
  };
}
