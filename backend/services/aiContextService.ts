import crypto from 'crypto';
import {
  findUserById,
  queryBankAccounts,
  queryEmergencyFund,
  queryFixedDeposits,
  queryInvestments,
  querySavingsGoals,
  queryTransactions,
} from '../db.js';
import type {
  IFixedDeposit,
  IInvestment,
  ISavingsGoal,
  ITransaction,
} from '../types.js';
import type { AiFinancialSnapshotSummary } from '../../src/types/ai.js';
import {
  extractCalendarDate,
  getCurrentMonthYear,
  isDateInRange,
  parseMonthYear,
  shiftMonthYear,
} from '../utils/dateUtils.js';
import {
  deduplicateTransactions,
  getAnalyticsOverview,
  getDashboardSummaryReport,
  isOrdinaryExpenseTransaction,
} from './analyticsService.js';

export function paiseToInr(paise: number): number {
  const num = Number(paise);
  if (!Number.isFinite(num)) return 0;
  return Number((num / 100).toFixed(2));
}

export function sanitizeLabel(text: unknown, maxLen = 28): string {
  const cleaned = String(text || '')
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[redacted]')
    .replace(/\b[a-zA-Z0-9._-]{2,}@(?:ok\w+|ybl|ibl|axl|paytm|upi|sbi|hdfcbank|icici|kotak|axisbank)\b/gi, '[redacted]')
    .replace(/(?:\+91[\s-]?)?\b[6-9]\d{4}[\s-]?\d{5}\b/g, '[redacted]')
    .replace(/\b[A-Z]{5}\d{4}[A-Z]\b/g, '[redacted]')
    .replace(/\b[A-Z]{4}0[A-Z0-9]{6}\b/g, '[redacted]')
    .replace(/\b\d{6,}\b/g, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, maxLen) || 'General';
}

export interface SanitizedAiFinancialContext {
  monthYear: string;
  previousMonthYear: string;
  currency: string;
  dataFingerprint: string;
  verifiedSnapshot: AiFinancialSnapshotSummary;
  previousMonthComparison: {
    prevIncomeInr: number;
    prevExpenseInr: number;
    incomeDeltaInr: number;
    expenseDeltaInr: number;
    expenseDeltaPercent: number | null;
    categoryDeltas: Array<{
      category: string;
      currentInr: number;
      previousInr: number;
      deltaInr: number;
    }>;
  };
  topExpenseCategories: Array<{
    mainCategory: string;
    subCategory: string;
    amountInr: number;
    sharePercent: number;
    count: number;
  }>;
  budgetBuckets: Array<{
    category: string;
    budgetInr: number;
    actualInr: number;
    remainingInr: number;
    utilizationPercent: number;
  }>;
  creditCards: Array<{
    cardName: string;
    bankName: string;
    limitInr: number;
    outstandingInr: number;
    availableCreditInr: number;
    utilizationPercent: number;
  }>;
  loanAndEmiOutflows: {
    note: string;
    recordedLoanEmiThisMonthInr: number;
  };
  recurringExpensePatterns: Array<{
    label: string;
    category: string;
    occurrencesIn90Days: number;
    averageAmountInr: number;
    lastDate: string;
  }>;
  unusualSpendOutliers: Array<{
    category: string;
    label: string;
    amountInr: number;
    date: string;
  }>;
  savingsGoals: Array<{
    name: string;
    savedInr: number;
    targetInr: number;
    progressPercent: number;
    configuredMonthlyInr: number;
    targetDate?: string;
    estimatedMonthsAtHistoricalSavings: number | null;
  }>;
  investments: {
    totalInvestedInr: number;
    totalCurrentInr: number;
    totalGainLossInr: number;
    returnPercent: number;
    allocationByType: Array<{
      type: string;
      investedInr: number;
      currentInr: number;
      allocationPercent: number;
      returnPercent: number;
    }>;
    holdings: Array<{
      name: string;
      type: string;
      investedInr: number;
      currentInr: number;
      returnPercent: number;
      riskLevel: string;
    }>;
  };
  fixedDeposits: {
    count: number;
    totalPrincipalInr: number;
    totalMaturityInr: number;
    totalInterestInr: number;
    items: Array<{
      fdName: string;
      bankName: string;
      principalInr: number;
      interestRatePercent: number;
      compoundingFrequency: string;
      interestEarnedInr: number;
      maturityAmountInr: number;
      maturityDate: string;
      status: string;
    }>;
  };
  netWorthTrend: Array<{
    monthYear: string;
    label: string;
    incomeInr: number;
    expenseInr: number;
    netSurplusInr: number;
    savingsRatePercent: number;
    estimatedNetWorthInr: number;
  }>;
  historicalAverageMonthlySurplusInr: number;
}

async function fetchUserRecentTransactions90d(userId: string, anchorMonthYear: string): Promise<ITransaction[]> {
  const startMonth = shiftMonthYear(anchorMonthYear, -3);
  const startDate = `${startMonth}-01`;
  const endDate = `${anchorMonthYear}-31`;

  const docs = await queryTransactions(userId, { activeOnly: true, limit: 400 });
  return deduplicateTransactions(docs).filter((t) =>
    isDateInRange(t.date, startDate, endDate)
  );
}

/**
 * Aggregates authenticated user's verified financial metrics exclusively via existing
 * FinPulse backend calculation services (`getDashboardSummaryReport` + `getAnalyticsOverview`).
 * Strips account numbers, emails, card digits, tokens, and internal identifiers before sending to Gemini.
 */
export async function buildSanitizedAiFinancialContext(
  userId: string,
  monthParam?: unknown
): Promise<SanitizedAiFinancialContext> {
  const targetMonthYear = parseMonthYear(monthParam || getCurrentMonthYear()).monthYear;
  const previousMonthYear = shiftMonthYear(targetMonthYear, -1);

  const [summary, currentOverview, prevOverview, recentTxs90d] = await Promise.all([
    getDashboardSummaryReport(userId, targetMonthYear),
    getAnalyticsOverview(userId, targetMonthYear, undefined, undefined, 'monthly'),
    getAnalyticsOverview(userId, previousMonthYear, undefined, undefined, 'monthly'),
    fetchUserRecentTransactions90d(userId, targetMonthYear),
  ]);

  const [foundUser, savingsGoalsRaw, investmentsRaw, fdsRaw, efRaw, activeBanks] = await Promise.all([
    findUserById(userId),
    querySavingsGoals(userId),
    queryInvestments(userId),
    queryFixedDeposits(userId),
    queryEmergencyFund(userId),
    queryBankAccounts(userId, { activeOnly: true }),
  ]);
  const userCurrency = foundUser?.currency || 'INR';
  const hasAnyBanks = activeBanks.length > 0;

  const nw = currentOverview.netWorthSummary;
  const invAnalytics = currentOverview.investmentAnalytics;
  const budgetAnalytics = currentOverview.budgetAnalytics;

  const monthlyIncomePaise = summary.totalMonthlyIncomePaise;
  const monthlyExpensePaise = summary.totalMonthlyExpensesPaise;
  const monthlySurplusPaise = monthlyIncomePaise - monthlyExpensePaise;
  const savingsRatePercent =
    monthlyIncomePaise > 0 ? Math.round((monthlySurplusPaise / monthlyIncomePaise) * 100) : 0;

  const savingsSavedPaise = savingsGoalsRaw.reduce((s, g) => s + (Number(g.savedAmountInPaise) || 0), 0);
  const savingsTargetPaise = savingsGoalsRaw.reduce((s, g) => s + (Number(g.targetAmountInPaise) || 0), 0);

  const hasAnyFinancialData = Boolean(
    summary.monthTransactionCount > 0 ||
      recentTxs90d.length > 0 ||
      summary.totalAvailableMoneyPaise !== 0 ||
      summary.totalCCOutstandingPaise > 0 ||
      investmentsRaw.length > 0 ||
      fdsRaw.length > 0 ||
      savingsGoalsRaw.length > 0 ||
      (efRaw?.currentBalanceInPaise || 0) > 0 ||
      (hasAnyBanks && summary.totalBankPaise > 0)
  );

  const verifiedSnapshot: AiFinancialSnapshotSummary = {
    monthYear: targetMonthYear,
    currency: userCurrency,
    hasAnyFinancialData,
    monthlyIncomeInr: paiseToInr(monthlyIncomePaise),
    monthlyExpenseInr: paiseToInr(monthlyExpensePaise),
    monthlyNetSurplusInr: paiseToInr(monthlySurplusPaise),
    savingsRatePercent,
    bankBalanceInr: paiseToInr(summary.totalBankPaise),
    cashInHandInr: paiseToInr(summary.totalCashPaise),
    totalLiquidInr: paiseToInr(summary.totalAvailableMoneyPaise),
    creditCardOutstandingInr: paiseToInr(summary.totalCCOutstandingPaise),
    creditCardAvailableCreditInr: paiseToInr(summary.totalAvailableCreditPaise),
    investmentsInvestedInr: paiseToInr(invAnalytics.totalInvestedInPaise),
    investmentsCurrentInr: paiseToInr(invAnalytics.totalCurrentValueInPaise),
    investmentsGainLossInr: paiseToInr(invAnalytics.totalGainLossInPaise),
    investmentsReturnPercent: invAnalytics.returnPercentage,
    activeFdPrincipalInr: paiseToInr(invAnalytics.fixedDeposits.totalPrincipalPaise),
    activeFdMaturityInr: paiseToInr(invAnalytics.fixedDeposits.totalMaturityPaise),
    activeFdInterestInr: paiseToInr(invAnalytics.fixedDeposits.totalInterestPaise),
    emergencyFundBalanceInr: paiseToInr(nw.emergencyFundPaise),
    emergencyFundTargetInr: paiseToInr(summary.emergencyFundTargetPaise),
    savingsGoalsSavedInr: paiseToInr(savingsSavedPaise),
    savingsGoalsTargetInr: paiseToInr(savingsTargetPaise),
    netWorthInr: paiseToInr(nw.netWorthPaise),
    budgetTotalInr: paiseToInr(budgetAnalytics.totalBudgetPaise),
    budgetUtilizationPercent: budgetAnalytics.utilizationPercent,
  };

  // Previous month comparison
  const prevCatMap = new Map<string, number>();
  for (const c of prevOverview.expenseBySubCategory) {
    prevCatMap.set(c.subCategory.toLowerCase(), c.amountInPaise);
  }
  const curCatMap = new Map<string, { name: string; paise: number }>();
  for (const c of currentOverview.expenseBySubCategory) {
    curCatMap.set(c.subCategory.toLowerCase(), { name: c.subCategory, paise: c.amountInPaise });
  }
  const allCatKeys = new Set([...prevCatMap.keys(), ...curCatMap.keys()]);
  const categoryDeltas = Array.from(allCatKeys)
    .map((key) => {
      const cur = curCatMap.get(key)?.paise || 0;
      const prev = prevCatMap.get(key) || 0;
      const displayName =
        curCatMap.get(key)?.name ||
        prevOverview.expenseBySubCategory.find((x) => x.subCategory.toLowerCase() === key)?.subCategory ||
        key;
      return {
        category: displayName,
        currentInr: paiseToInr(cur),
        previousInr: paiseToInr(prev),
        deltaInr: paiseToInr(cur - prev),
      };
    })
    .sort((a, b) => Math.abs(b.deltaInr) - Math.abs(a.deltaInr))
    .slice(0, 8);

  const prevIncomePaise = prevOverview.summary.totalIncomePaise;
  const prevExpensePaise = prevOverview.summary.totalExpensePaise;
  const expenseDeltaPaise = monthlyExpensePaise - prevExpensePaise;

  // Deterministic recurring & unusual spend detection over recent 90 days (no full raw dump to Gemini)
  const ordinary90d = recentTxs90d.filter((t) => isOrdinaryExpenseTransaction(t));
  const recurringGroups = new Map<
    string,
    { label: string; category: string; amounts: number[]; dates: string[] }
  >();
  for (const t of ordinary90d) {
    // Only send short redacted category/merchant tag, never full transaction descriptions
    const label = sanitizeLabel(t.subCategory || t.mainCategory || t.description, 24);
    const cat = String(t.subCategory || t.mainCategory || 'Other').trim();
    const key = `${cat.toLowerCase()}::${label.toLowerCase()}`;
    const g = recurringGroups.get(key) || { label, category: cat, amounts: [], dates: [] };
    g.amounts.push(Number(t.amountInPaise) || 0);
    g.dates.push(extractCalendarDate(t.date));
    recurringGroups.set(key, g);
  }

  const recurringExpensePatterns = Array.from(recurringGroups.values())
    .filter((g) => g.amounts.length >= 2)
    .map((g) => ({
      label: g.label,
      category: g.category,
      occurrencesIn90Days: g.amounts.length,
      averageAmountInr: paiseToInr(g.amounts.reduce((a, b) => a + b, 0) / g.amounts.length),
      lastDate: g.dates.sort().slice(-1)[0] || '',
    }))
    .sort((a, b) => b.occurrencesIn90Days * b.averageAmountInr - a.occurrencesIn90Days * a.averageAmountInr)
    .slice(0, 8);

  const currentMonthOrdinary = ordinary90d.filter((t) =>
    isDateInRange(t.date, `${targetMonthYear}-01`, `${targetMonthYear}-31`)
  );
  const subCatAmounts = new Map<string, number[]>();
  for (const t of currentMonthOrdinary) {
    const key = String(t.subCategory || t.mainCategory || 'Other').toLowerCase();
    const arr = subCatAmounts.get(key) || [];
    arr.push(Number(t.amountInPaise) || 0);
    subCatAmounts.set(key, arr);
  }
  const unusualSpendOutliers = currentMonthOrdinary
    .filter((t) => {
      const key = String(t.subCategory || t.mainCategory || 'Other').toLowerCase();
      const arr = subCatAmounts.get(key) || [];
      const avg = arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;
      const amt = Number(t.amountInPaise) || 0;
      return amt >= 150000 && (arr.length >= 2 ? amt > avg * 1.9 : amt > monthlyExpensePaise * 0.3);
    })
    .sort((a, b) => (Number(b.amountInPaise) || 0) - (Number(a.amountInPaise) || 0))
    .slice(0, 5)
    .map((t) => ({
      category: String(t.subCategory || t.mainCategory || 'Other'),
      label: sanitizeLabel(t.subCategory || t.mainCategory, 24),
      amountInr: paiseToInr(Number(t.amountInPaise) || 0),
      date: extractCalendarDate(t.date),
    }));

  // Loan / EMI detection from recorded expense subcategories (FinPulse natively models credit cards as debt + expense EMI tags)
  const recordedLoanEmiPaise = currentMonthOrdinary
    .filter((t) => /\b(emi|loan|mortgage)\b/i.test(`${t.subCategory} ${t.description || ''}`))
    .reduce((sum, t) => sum + (Number(t.amountInPaise) || 0), 0);

  // Historical average monthly net surplus across active months in yearly series
  const activeSeriesMonths = currentOverview.yearlyMonthlySeries.filter(
    (m) => m.incomePaise > 0 || m.expensePaise > 0
  );
  const historicalAverageMonthlySurplusPaise =
    activeSeriesMonths.length > 0
      ? Math.round(
          activeSeriesMonths.reduce((s, m) => s + m.netPaise, 0) / activeSeriesMonths.length
        )
      : monthlySurplusPaise;

  const monthlySavingsBasePaise =
    historicalAverageMonthlySurplusPaise > 0 ? historicalAverageMonthlySurplusPaise : monthlySurplusPaise;

  const savingsGoals = savingsGoalsRaw.slice(0, 10).map((g) => {
    const saved = Number(g.savedAmountInPaise) || 0;
    const target = Number(g.targetAmountInPaise) || 0;
    const remaining = Math.max(0, target - saved);
    const configuredMonthly = Number(g.monthlyContributionInPaise) || 0;
    const effectiveRate = configuredMonthly > 0 ? configuredMonthly : monthlySavingsBasePaise;
    const estMonths =
      remaining === 0
        ? 0
        : effectiveRate > 0
        ? Number((remaining / effectiveRate).toFixed(1))
        : null;

    return {
      name: sanitizeLabel(g.name, 48),
      savedInr: paiseToInr(saved),
      targetInr: paiseToInr(target),
      progressPercent: target > 0 ? Math.min(100, Math.round((saved / target) * 100)) : 0,
      configuredMonthlyInr: paiseToInr(configuredMonthly),
      targetDate: g.targetDate ? extractCalendarDate(g.targetDate) : undefined,
      estimatedMonthsAtHistoricalSavings: estMonths,
    };
  });

  const activeFds = fdsRaw.filter((f) => f.status === 'Active' || f.status === 'Matured');

  const fingerprintPayload = JSON.stringify({
    targetMonthYear,
    netWorthPaise: nw.netWorthPaise,
    monthlyIncomePaise,
    monthlyExpensePaise,
    txCount: summary.monthTransactionCount,
    budgetUtil: budgetAnalytics.utilizationPercent,
    invVal: invAnalytics.totalCurrentValueInPaise,
    fdPrincipal: invAnalytics.fixedDeposits.totalPrincipalPaise,
    goalsCount: savingsGoalsRaw.length,
    efBal: nw.emergencyFundPaise,
  });
  const dataFingerprint = crypto.createHash('sha256').update(fingerprintPayload).digest('hex').slice(0, 16);

  return {
    monthYear: targetMonthYear,
    previousMonthYear,
    currency: userCurrency,
    dataFingerprint,
    verifiedSnapshot,
    previousMonthComparison: {
      prevIncomeInr: paiseToInr(prevIncomePaise),
      prevExpenseInr: paiseToInr(prevExpensePaise),
      incomeDeltaInr: paiseToInr(monthlyIncomePaise - prevIncomePaise),
      expenseDeltaInr: paiseToInr(expenseDeltaPaise),
      expenseDeltaPercent:
        prevExpensePaise > 0
          ? Number(((expenseDeltaPaise / prevExpensePaise) * 100).toFixed(1))
          : null,
      categoryDeltas,
    },
    topExpenseCategories: currentOverview.expenseBySubCategory.slice(0, 10).map((c) => ({
      mainCategory: c.mainCategory,
      subCategory: c.subCategory,
      amountInr: paiseToInr(c.amountInPaise),
      sharePercent: c.percentage,
      count: c.count,
    })),
    budgetBuckets: budgetAnalytics.buckets.map((b) => ({
      category: b.category,
      budgetInr: paiseToInr(b.budgetPaise),
      actualInr: paiseToInr(b.actualPaise),
      remainingInr: paiseToInr(b.remainingPaise),
      utilizationPercent: b.utilizationPercent,
    })),
    creditCards: currentOverview.creditCardAnalytics.cards
      .filter((c) => c.isActive || c.outstandingBalanceInPaise > 0)
      .slice(0, 6)
      .map((c) => ({
        cardName: sanitizeLabel(c.cardName, 36),
        bankName: sanitizeLabel(c.bankName, 32),
        limitInr: paiseToInr(c.creditLimitInPaise),
        outstandingInr: paiseToInr(c.outstandingBalanceInPaise),
        availableCreditInr: paiseToInr(c.availableCreditInPaise),
        utilizationPercent: c.utilizationPercent,
      })),
    loanAndEmiOutflows: {
      note:
        'FinPulse natively tracks Credit Card liabilities and any Loan/EMI categorized expense outflows; standalone loan principal schedules are not separately stored.',
      recordedLoanEmiThisMonthInr: paiseToInr(recordedLoanEmiPaise),
    },
    recurringExpensePatterns,
    unusualSpendOutliers,
    savingsGoals,
    investments: {
      totalInvestedInr: paiseToInr(invAnalytics.totalInvestedInPaise),
      totalCurrentInr: paiseToInr(invAnalytics.totalCurrentValueInPaise),
      totalGainLossInr: paiseToInr(invAnalytics.totalGainLossInPaise),
      returnPercent: invAnalytics.returnPercentage,
      allocationByType: invAnalytics.byType.map((t) => ({
        type: t.type,
        investedInr: paiseToInr(t.investedInPaise),
        currentInr: paiseToInr(t.currentValueInPaise),
        allocationPercent: t.allocationPercent,
        returnPercent: t.returnPercentage,
      })),
      holdings: investmentsRaw.slice(0, 12).map((i) => {
        const inv = Number(i.investedAmountInPaise) || 0;
        const cur = Number(i.currentValueInPaise) || 0;
        return {
          name: sanitizeLabel(i.name, 40),
          type: i.type,
          investedInr: paiseToInr(inv),
          currentInr: paiseToInr(cur),
          returnPercent: inv > 0 ? Number((((cur - inv) / inv) * 100).toFixed(2)) : 0,
          riskLevel: i.riskLevel,
        };
      }),
    },
    fixedDeposits: {
      count: activeFds.length,
      totalPrincipalInr: paiseToInr(invAnalytics.fixedDeposits.totalPrincipalPaise),
      totalMaturityInr: paiseToInr(invAnalytics.fixedDeposits.totalMaturityPaise),
      totalInterestInr: paiseToInr(invAnalytics.fixedDeposits.totalInterestPaise),
      items: activeFds.slice(0, 10).map((f) => ({
        fdName: sanitizeLabel(f.fdName, 40),
        bankName: sanitizeLabel(f.bankName, 32),
        principalInr: paiseToInr(Number(f.principalInPaise) || 0),
        interestRatePercent: Number(f.interestRate) || 0,
        compoundingFrequency: f.compoundingFrequency,
        interestEarnedInr: paiseToInr(Number(f.interestEarnedInPaise) || 0),
        maturityAmountInr: paiseToInr(Number(f.maturityAmountInPaise) || 0),
        maturityDate: extractCalendarDate(f.maturityDate),
        status: f.status,
      })),
    },
    netWorthTrend: currentOverview.yearlyMonthlySeries.map((m) => ({
      monthYear: m.monthYear,
      label: m.label,
      incomeInr: paiseToInr(m.incomePaise),
      expenseInr: paiseToInr(m.expensePaise),
      netSurplusInr: paiseToInr(m.netPaise),
      savingsRatePercent: m.savingsRatePercent,
      estimatedNetWorthInr: paiseToInr(m.estimatedNetWorthPaise),
    })),
    historicalAverageMonthlySurplusInr: paiseToInr(historicalAverageMonthlySurplusPaise),
  };
}
