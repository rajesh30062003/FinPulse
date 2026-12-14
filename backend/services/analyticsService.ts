import mongoose from 'mongoose';
import {
  getDb,
  getMongoStatus,
  getOwnerFilter,
  isOwner,
  UserModel,
  BankAccountModel,
  CashWalletModel,
  CreditCardModel,
  TransactionModel,
  BudgetAllocationModel,
  InvestmentModel,
  FixedDepositModel,
  EmergencyFundModel,
  SavingsGoalModel
} from '../db.js';
import { ITransaction, IBudgetAllocation } from '../types.js';
import {
  parseMonthYear,
  getMonthBounds,
  getYearBounds,
  getMonthShortLabel,
  extractCalendarDate,
  isDateInRange
} from '../utils/dateUtils.js';

export type AnalyticsPeriod = 'monthly' | 'weekly' | 'yearly';

const NON_ORDINARY_EXPENSE_CATEGORIES = new Set([
  'investment',
  'transfer',
  'liability settlement',
  'emergency fund',
  'savings'
]);

const NON_ORDINARY_EXPENSE_SUBCATEGORIES = new Set([
  'credit card bill payment',
  'bank to bank transfer',
  'emergency fund deposit',
  'emergency cushion deposit',
  'emergency cushion withdrawal',
  'savings contribution'
]);

export function isActiveTransaction(tx: Partial<ITransaction> & { isDeleted?: boolean }): boolean {
  const statusNorm = String(tx.status || '').trim().toLowerCase();
  return statusNorm !== 'reversed' && tx.isDeleted !== true;
}

export function isOrdinaryExpenseTransaction(tx: Partial<ITransaction> & { isDeleted?: boolean }): boolean {
  if (!isActiveTransaction(tx)) return false;
  if (tx.type !== 'expense' && tx.type !== 'credit_card_expense') return false;
  const amount = Number(tx.amountInPaise);
  if (!Number.isFinite(amount) || amount <= 0) return false;
  const mainNorm = String(tx.mainCategory || '').trim().toLowerCase();
  if (mainNorm && NON_ORDINARY_EXPENSE_CATEGORIES.has(mainNorm)) return false;
  const subNorm = String(tx.subCategory || '').trim().toLowerCase();
  if (subNorm && NON_ORDINARY_EXPENSE_SUBCATEGORIES.has(subNorm)) return false;
  return true;
}

export function isInvestmentDepositTransaction(tx: Partial<ITransaction> & { isDeleted?: boolean }): boolean {
  if (!isActiveTransaction(tx)) return false;
  const mainNorm = String(tx.mainCategory || '').trim().toLowerCase();
  return tx.type === 'investment_deposit' || (tx.type === 'expense' && mainNorm === 'investment');
}

export function deduplicateTransactions<T extends { id?: string }>(txs: T[]): T[] {
  const seen = new Set<string>();
  const result: T[] = [];
  for (const t of txs) {
    if (t.id) {
      if (seen.has(t.id)) continue;
      seen.add(t.id);
    }
    result.push(t);
  }
  return result;
}

function resolveExpenseCategoryLabels(tx: Partial<ITransaction>): { mainCategory: string; subCategory: string } {
  const rawMain = String(tx.mainCategory || '').trim();
  const mainCategory = rawMain || 'Uncategorized';
  const rawCustom = String(tx.customSubCategory || '').trim();
  const rawSub = String(tx.subCategory || '').trim();
  const subCategory =
    rawSub && rawSub.toLowerCase() !== 'other'
      ? rawSub
      : rawCustom || rawSub || (rawMain ? rawMain : 'Uncategorized');
  return { mainCategory, subCategory };
}

function isMongoReady(): boolean {
  return getMongoStatus().connected && mongoose.connection.readyState === 1;
}

function stripMongoDoc<T>(doc: any): T {
  if (!doc) return doc;
  const { _id, __v, ...rest } = doc;
  return rest as T;
}

async function fetchUserTransactionsInRange(
  userId: string,
  startDate: string,
  endDate: string
): Promise<ITransaction[]> {
  if (isMongoReady()) {
    try {
      const ownerFilter = getOwnerFilter(userId);
      const docs = await TransactionModel.aggregate([
        {
          $match: {
            userId: ownerFilter,
            isDeleted: { $ne: true },
            status: { $not: /^reversed$/i }
          }
        },
        {
          $addFields: {
            _calDate: { $substrCP: [{ $toString: '$date' }, 0, 10] }
          }
        },
        {
          $match: {
            _calDate: { $gte: startDate, $lte: endDate }
          }
        },
        { $sort: { date: -1 } },
        {
          $group: {
            _id: '$id',
            doc: { $first: '$$ROOT' }
          }
        },
        { $replaceRoot: { newRoot: '$doc' } },
        { $sort: { date: -1 } }
      ]);

      return deduplicateTransactions(docs.map(d => stripMongoDoc<ITransaction>(d)));
    } catch (err) {
      console.warn('[AnalyticsService] MongoDB range query fallback to memoryDb:', err);
    }
  }

  const db = getDb();
  const filtered = db.transactions
    .filter(
      t =>
        isOwner(t.userId, userId) &&
        isActiveTransaction(t) &&
        isDateInRange(t.date, startDate, endDate)
    )
    .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

  return deduplicateTransactions(filtered);
}

/**
 * Runs a MongoDB aggregation pipeline (or equivalent in-memory aggregation)
 * for monthly summary + category breakdown.
 */
async function aggregatePeriodMetrics(
  userId: string,
  startDate: string,
  endDate: string
): Promise<{
  totalIncomePaise: number;
  totalExpensePaise: number;
  essentialExpensePaise: number;
  funExpensePaise: number;
  investmentDepositPaise: number;
  emergencyDepositPaise: number;
  savingsDepositPaise: number;
  ccSpendPaise: number;
  ccPaymentPaise: number;
  transferPaise: number;
  incomeCount: number;
  expenseCount: number;
  transactionCount: number;
  transactions: ITransaction[];
}> {
  if (isMongoReady()) {
    try {
      const ownerFilter = getOwnerFilter(userId);
      const excludedCategories = Array.from(NON_ORDINARY_EXPENSE_CATEGORIES);
      const excludedSubcategories = Array.from(NON_ORDINARY_EXPENSE_SUBCATEGORIES);

      const basePipeline: mongoose.PipelineStage[] = [
        {
          $match: {
            userId: ownerFilter,
            isDeleted: { $ne: true },
            status: { $not: /^reversed$/i }
          }
        },
        {
          $addFields: {
            _calDate: { $substrCP: [{ $toString: '$date' }, 0, 10] }
          }
        },
        {
          $match: {
            _calDate: { $gte: startDate, $lte: endDate }
          }
        },
        { $sort: { date: -1 as const } },
        {
          $group: {
            _id: '$id',
            doc: { $first: '$$ROOT' }
          }
        },
        { $replaceRoot: { newRoot: '$doc' } },
        {
          $addFields: {
            _mainNorm: { $toLower: { $trim: { input: { $ifNull: ['$mainCategory', ''] } } } },
            _subNorm: { $toLower: { $trim: { input: { $ifNull: ['$subCategory', ''] } } } },
            _amt: { $cond: [{ $isNumber: '$amountInPaise' }, '$amountInPaise', 0] }
          }
        }
      ];

      const isOrdinaryExpenseExpr = {
        $and: [
          { $in: ['$type', ['expense', 'credit_card_expense']] },
          { $gt: ['$_amt', 0] },
          { $not: [{ $in: ['$_mainNorm', excludedCategories] }] },
          { $not: [{ $in: ['$_subNorm', excludedSubcategories] }] }
        ]
      };

      const [aggResult, docs] = await Promise.all([
        TransactionModel.aggregate([
          ...basePipeline,
          {
            $group: {
              _id: null,
              transactionCount: { $sum: 1 },
              totalIncomePaise: {
                $sum: { $cond: [{ $eq: ['$type', 'income'] }, '$_amt', 0] }
              },
              incomeCount: {
                $sum: { $cond: [{ $eq: ['$type', 'income'] }, 1, 0] }
              },
              totalExpensePaise: {
                $sum: { $cond: [isOrdinaryExpenseExpr, '$_amt', 0] }
              },
              expenseCount: {
                $sum: { $cond: [isOrdinaryExpenseExpr, 1, 0] }
              },
              essentialExpensePaise: {
                $sum: {
                  $cond: [
                    { $and: [isOrdinaryExpenseExpr, { $eq: ['$_mainNorm', 'essential'] }] },
                    '$_amt',
                    0
                  ]
                }
              },
              funExpensePaise: {
                $sum: {
                  $cond: [
                    { $and: [isOrdinaryExpenseExpr, { $eq: ['$_mainNorm', 'fun'] }] },
                    '$_amt',
                    0
                  ]
                }
              },
              investmentDepositPaise: {
                $sum: {
                  $cond: [
                    {
                      $or: [
                        { $eq: ['$type', 'investment_deposit'] },
                        {
                          $and: [
                            { $eq: ['$type', 'expense'] },
                            { $eq: ['$_mainNorm', 'investment'] }
                          ]
                        }
                      ]
                    },
                    '$_amt',
                    0
                  ]
                }
              },
              emergencyDepositPaise: {
                $sum: { $cond: [{ $eq: ['$type', 'emergency_deposit'] }, '$_amt', 0] }
              },
              savingsDepositPaise: {
                $sum: { $cond: [{ $eq: ['$type', 'savings_deposit'] }, '$_amt', 0] }
              },
              ccSpendPaise: {
                $sum: {
                  $cond: [
                    { $and: [isOrdinaryExpenseExpr, { $eq: ['$type', 'credit_card_expense'] }] },
                    '$_amt',
                    0
                  ]
                }
              },
              ccPaymentPaise: {
                $sum: { $cond: [{ $eq: ['$type', 'credit_card_payment'] }, '$_amt', 0] }
              },
              transferPaise: {
                $sum: {
                  $cond: [
                    { $in: ['$type', ['transfer', 'cash_withdrawal', 'cash_deposit']] },
                    '$_amt',
                    0
                  ]
                }
              }
            }
          }
        ]),
        TransactionModel.aggregate([...basePipeline, { $sort: { date: -1 } }])
      ]);

      const row = aggResult[0] || {};
      return {
        totalIncomePaise: row.totalIncomePaise || 0,
        totalExpensePaise: row.totalExpensePaise || 0,
        essentialExpensePaise: row.essentialExpensePaise || 0,
        funExpensePaise: row.funExpensePaise || 0,
        investmentDepositPaise: row.investmentDepositPaise || 0,
        emergencyDepositPaise: row.emergencyDepositPaise || 0,
        savingsDepositPaise: row.savingsDepositPaise || 0,
        ccSpendPaise: row.ccSpendPaise || 0,
        ccPaymentPaise: row.ccPaymentPaise || 0,
        transferPaise: row.transferPaise || 0,
        incomeCount: row.incomeCount || 0,
        expenseCount: row.expenseCount || 0,
        transactionCount: row.transactionCount || 0,
        transactions: deduplicateTransactions(docs.map(d => stripMongoDoc<ITransaction>(d)))
      };
    } catch (err) {
      console.warn('[AnalyticsService] MongoDB aggregate fallback to memoryDb:', err);
    }
  }

  const txs = await fetchUserTransactionsInRange(userId, startDate, endDate);
  let totalIncomePaise = 0;
  let totalExpensePaise = 0;
  let essentialExpensePaise = 0;
  let funExpensePaise = 0;
  let investmentDepositPaise = 0;
  let emergencyDepositPaise = 0;
  let savingsDepositPaise = 0;
  let ccSpendPaise = 0;
  let ccPaymentPaise = 0;
  let transferPaise = 0;
  let incomeCount = 0;
  let expenseCount = 0;

  for (const t of txs) {
    const amt = Number(t.amountInPaise) || 0;
    if (t.type === 'income') {
      totalIncomePaise += amt;
      incomeCount++;
    } else if (isOrdinaryExpenseTransaction(t)) {
      totalExpensePaise += amt;
      expenseCount++;
      if (t.mainCategory === 'Essential') essentialExpensePaise += amt;
      else if (t.mainCategory === 'Fun') funExpensePaise += amt;
      if (t.type === 'credit_card_expense') ccSpendPaise += amt;
    } else if (isInvestmentDepositTransaction(t)) {
      investmentDepositPaise += amt;
    } else if (t.type === 'emergency_deposit') {
      emergencyDepositPaise += amt;
    } else if (t.type === 'savings_deposit') {
      savingsDepositPaise += amt;
    } else if (t.type === 'credit_card_payment') {
      ccPaymentPaise += amt;
    } else if (t.type === 'transfer' || t.type === 'cash_withdrawal' || t.type === 'cash_deposit') {
      transferPaise += amt;
    }
  }

  return {
    totalIncomePaise,
    totalExpensePaise,
    essentialExpensePaise,
    funExpensePaise,
    investmentDepositPaise,
    emergencyDepositPaise,
    savingsDepositPaise,
    ccSpendPaise,
    ccPaymentPaise,
    transferPaise,
    incomeCount,
    expenseCount,
    transactionCount: txs.length,
    transactions: txs
  };
}

async function resolveBudgetForMonth(
  userId: string,
  monthYear: string,
  userDefaultBudget: number
): Promise<{ allocation: IBudgetAllocation; isDefault: boolean }> {
  if (isMongoReady()) {
    try {
      const ownerFilter = getOwnerFilter(userId);
      const doc = await BudgetAllocationModel.findOne({ userId: ownerFilter, monthYear }).lean();
      if (doc) {
        const clean = stripMongoDoc<IBudgetAllocation>(doc);
        if (!clean.totalBudgetInPaise) clean.totalBudgetInPaise = userDefaultBudget;
        return { allocation: clean, isDefault: false };
      }
    } catch (err) {
      console.warn('[AnalyticsService] MongoDB budget lookup fallback:', err);
    }
  }

  const db = getDb();
  const existing = db.budgetAllocations.find(
    b => isOwner(b.userId, userId) && b.monthYear === monthYear
  );
  if (existing) {
    const copy = { ...existing };
    if (!copy.totalBudgetInPaise) copy.totalBudgetInPaise = userDefaultBudget;
    return { allocation: copy, isDefault: false };
  }

  // Non-mutating virtual default for unconfigured months
  return {
    isDefault: true,
    allocation: {
      id: `budget-${userId}-${monthYear}`,
      userId,
      monthYear,
      totalBudgetInPaise: userDefaultBudget,
      essentialBudgetInPaise: 1800000,
      funBudgetInPaise: 400000,
      investmentBudgetInPaise: 800000,
      emergencyBudgetInPaise: 500000,
      savingsBudgetInPaise: 500000,
      carryForwardEnabled: false
    }
  };
}

async function resolveUserDefaultBudget(userId: string): Promise<number> {
  if (isMongoReady()) {
    try {
      const uDoc = await UserModel.findOne({ id: getOwnerFilter(userId) }).lean();
      if (uDoc && typeof (uDoc as any).monthlyBudgetInPaise === 'number') {
        return (uDoc as any).monthlyBudgetInPaise;
      }
    } catch (err) {
      console.warn('[AnalyticsService] MongoDB user budget lookup fallback:', err);
    }
  }
  const db = getDb();
  const user = db.users.find(u => isOwner(u.id, userId));
  return user?.monthlyBudgetInPaise || 4000000;
}

function buildBudgetReportResponse(
  allocation: IBudgetAllocation,
  isDefault: boolean,
  selectedMonthYear: string,
  year: number,
  month: number,
  totalBudgetPaise: number,
  metrics: {
    totalIncomePaise: number;
    totalExpensePaise: number;
    essentialExpensePaise: number;
    funExpensePaise: number;
    investmentDepositPaise: number;
    emergencyDepositPaise: number;
    savingsDepositPaise: number;
  }
) {
  const totalPlannedAllocationPaise =
    allocation.essentialBudgetInPaise +
    allocation.funBudgetInPaise +
    allocation.investmentBudgetInPaise +
    allocation.emergencyBudgetInPaise +
    allocation.savingsBudgetInPaise;

  const unallocatedBudgetPaise = totalBudgetPaise - totalPlannedAllocationPaise;
  const eligibleExpensesPaise = metrics.totalExpensePaise;
  const remainingBudgetPaise = totalBudgetPaise - eligibleExpensesPaise;
  const budgetUtilizationPercent =
    totalBudgetPaise > 0 ? Math.round((eligibleExpensesPaise / totalBudgetPaise) * 100) : 0;

  const monthlyInflowPaise = metrics.totalIncomePaise;
  const unallocatedCushionPaise = monthlyInflowPaise - totalPlannedAllocationPaise;

  return {
    allocation,
    isDefaultAllocation: isDefault,
    selectedMonthYear,
    year,
    month,
    totalBudgetPaise,
    totalPlannedAllocationPaise,
    unallocatedBudgetPaise,
    isOverAllocated: totalPlannedAllocationPaise > totalBudgetPaise,
    shortfallPaise: Math.max(0, totalPlannedAllocationPaise - totalBudgetPaise),
    eligibleExpensesPaise,
    remainingBudgetPaise,
    budgetUtilizationPercent,
    monthlyInflowPaise,
    unallocatedCushionPaise,
    actuals: {
      Essential: {
        budgetPaise: allocation.essentialBudgetInPaise,
        spentPaise: metrics.essentialExpensePaise,
        remainingPaise: Math.max(0, allocation.essentialBudgetInPaise - metrics.essentialExpensePaise),
        utilizationPercent:
          allocation.essentialBudgetInPaise > 0
            ? Math.round((metrics.essentialExpensePaise / allocation.essentialBudgetInPaise) * 100)
            : 0,
        exceededPaise: Math.max(0, metrics.essentialExpensePaise - allocation.essentialBudgetInPaise)
      },
      Fun: {
        budgetPaise: allocation.funBudgetInPaise,
        spentPaise: metrics.funExpensePaise,
        remainingPaise: Math.max(0, allocation.funBudgetInPaise - metrics.funExpensePaise),
        utilizationPercent:
          allocation.funBudgetInPaise > 0
            ? Math.round((metrics.funExpensePaise / allocation.funBudgetInPaise) * 100)
            : 0,
        exceededPaise: Math.max(0, metrics.funExpensePaise - allocation.funBudgetInPaise)
      },
      Investment: {
        budgetPaise: allocation.investmentBudgetInPaise,
        spentPaise: metrics.investmentDepositPaise,
        remainingPaise: Math.max(0, allocation.investmentBudgetInPaise - metrics.investmentDepositPaise),
        utilizationPercent:
          allocation.investmentBudgetInPaise > 0
            ? Math.round((metrics.investmentDepositPaise / allocation.investmentBudgetInPaise) * 100)
            : 0
      },
      EmergencyFund: {
        budgetPaise: allocation.emergencyBudgetInPaise,
        spentPaise: metrics.emergencyDepositPaise,
        remainingPaise: Math.max(0, allocation.emergencyBudgetInPaise - metrics.emergencyDepositPaise),
        utilizationPercent:
          allocation.emergencyBudgetInPaise > 0
            ? Math.round((metrics.emergencyDepositPaise / allocation.emergencyBudgetInPaise) * 100)
            : 0
      },
      Savings: {
        budgetPaise: allocation.savingsBudgetInPaise,
        spentPaise: metrics.savingsDepositPaise,
        remainingPaise: Math.max(0, allocation.savingsBudgetInPaise - metrics.savingsDepositPaise),
        utilizationPercent:
          allocation.savingsBudgetInPaise > 0
            ? Math.round((metrics.savingsDepositPaise / allocation.savingsBudgetInPaise) * 100)
            : 0
      }
    }
  };
}

export async function getBudgetReport(userId: string, monthParam?: unknown, yearParam?: unknown, monthNumParam?: unknown) {
  const parsed = parseMonthYear(monthParam, yearParam, monthNumParam);
  const bounds = getMonthBounds(parsed.year, parsed.month);
  const userDefaultBudget = await resolveUserDefaultBudget(userId);

  const [{ allocation, isDefault }, metrics] = await Promise.all([
    resolveBudgetForMonth(userId, bounds.monthYear, userDefaultBudget),
    aggregatePeriodMetrics(userId, bounds.startDate, bounds.endDate)
  ]);

  const totalBudgetPaise = allocation.totalBudgetInPaise || userDefaultBudget;
  return buildBudgetReportResponse(allocation, isDefault, bounds.monthYear, bounds.year, bounds.month, totalBudgetPaise, metrics);
}

async function getYearlyBudgetReport(userId: string, year: number, yearBounds: { startDate: string; endDate: string }) {
  const userDefaultBudget = await resolveUserDefaultBudget(userId);
  const monthKeys = Array.from({ length: 12 }, (_, idx) => `${year}-${String(idx + 1).padStart(2, '0')}`);

  const [monthBudgets, metrics] = await Promise.all([
    Promise.all(monthKeys.map(my => resolveBudgetForMonth(userId, my, userDefaultBudget))),
    aggregatePeriodMetrics(userId, yearBounds.startDate, yearBounds.endDate)
  ]);

  let totalBudgetPaise = 0;
  let essentialBudgetInPaise = 0;
  let funBudgetInPaise = 0;
  let investmentBudgetInPaise = 0;
  let emergencyBudgetInPaise = 0;
  let savingsBudgetInPaise = 0;

  for (const { allocation } of monthBudgets) {
    totalBudgetPaise += allocation.totalBudgetInPaise || userDefaultBudget;
    essentialBudgetInPaise += allocation.essentialBudgetInPaise || 0;
    funBudgetInPaise += allocation.funBudgetInPaise || 0;
    investmentBudgetInPaise += allocation.investmentBudgetInPaise || 0;
    emergencyBudgetInPaise += allocation.emergencyBudgetInPaise || 0;
    savingsBudgetInPaise += allocation.savingsBudgetInPaise || 0;
  }

  const annualAllocation: IBudgetAllocation = {
    id: `budget-${userId}-${year}`,
    userId,
    monthYear: String(year),
    totalBudgetInPaise: totalBudgetPaise,
    essentialBudgetInPaise,
    funBudgetInPaise,
    investmentBudgetInPaise,
    emergencyBudgetInPaise,
    savingsBudgetInPaise,
    carryForwardEnabled: false
  };

  return buildBudgetReportResponse(annualAllocation, false, String(year), year, 1, totalBudgetPaise, metrics);
}

export async function getDashboardSummaryReport(
  userId: string,
  monthParam?: unknown,
  yearParam?: unknown,
  monthNumParam?: unknown
) {
  const parsed = parseMonthYear(monthParam, yearParam, monthNumParam);
  const bounds = getMonthBounds(parsed.year, parsed.month);
  const db = getDb();

  let userBanks = db.bankAccounts.filter(b => isOwner(b.userId, userId) && b.isActive !== false && b.status !== 'Closed');
  let cashWallet = db.cashWallets.find(w => isOwner(w.userId, userId));
  let allCards = db.creditCards.filter(c => isOwner(c.userId, userId));
  let userInvestments = db.investments.filter(i => isOwner(i.userId, userId));
  let ef = db.emergencyFunds.find(e => isOwner(e.userId, userId));
  let userSavings = db.savingsGoals.filter(s => isOwner(s.userId, userId));
  let userFDs = db.fixedDeposits.filter(f => isOwner(f.userId, userId) && f.status === 'Active');
  let user = db.users.find(u => isOwner(u.id, userId));

  if (isMongoReady()) {
    try {
      const ownerFilter = getOwnerFilter(userId);
      const [banks, wallet, cards, invs, fund, savings, fds, uDoc] = await Promise.all([
        BankAccountModel.find({ userId: ownerFilter, isActive: { $ne: false }, status: { $ne: 'Closed' } }).lean(),
        CashWalletModel.findOne({ userId: ownerFilter }).lean(),
        CreditCardModel.find({ userId: ownerFilter }).lean(),
        InvestmentModel.find({ userId: ownerFilter }).lean(),
        EmergencyFundModel.findOne({ userId: ownerFilter }).lean(),
        SavingsGoalModel.find({ userId: ownerFilter }).lean(),
        FixedDepositModel.find({ userId: ownerFilter, status: 'Active' }).lean(),
        UserModel.findOne({ id: ownerFilter }).lean()
      ]);
      userBanks = banks.map(b => stripMongoDoc(b));
      if (wallet) cashWallet = stripMongoDoc(wallet);
      allCards = cards.map(c => stripMongoDoc(c));
      userInvestments = invs.map(i => stripMongoDoc(i));
      if (fund) ef = stripMongoDoc(fund);
      userSavings = savings.map(s => stripMongoDoc(s));
      userFDs = fds.map(f => stripMongoDoc(f));
      if (uDoc) user = stripMongoDoc(uDoc);
    } catch (err) {
      console.warn('[AnalyticsService] MongoDB summary lookup fallback:', err);
    }
  }

  const totalBankPaise = userBanks.reduce((sum, b) => sum + (Number(b.balanceInPaise) || 0), 0);
  const totalCashPaise = cashWallet ? Number(cashWallet.balanceInPaise) || 0 : 0;
  const totalAvailableMoneyPaise = totalBankPaise + totalCashPaise;

  const userCardsWithDebt = allCards.filter(c => c.outstandingBalanceInPaise > 0);
  const totalCCOutstandingPaise = userCardsWithDebt.reduce((sum, c) => sum + c.outstandingBalanceInPaise, 0);
  const activeCards = allCards.filter(c => c.isActive !== false && c.status !== 'Closed');
  const totalAvailableCreditPaise = activeCards.reduce((sum, c) => sum + Math.max(0, c.availableCreditInPaise), 0);
  const totalCreditLimitPaise = activeCards.reduce((sum, c) => sum + c.creditLimitInPaise, 0);

  const totalInvestedPaise = userInvestments.reduce((sum, i) => sum + (Number(i.investedAmountInPaise) || 0), 0);
  const totalCurrentInvestmentsPaise = userInvestments.reduce((sum, i) => sum + (Number(i.currentValueInPaise) || 0), 0);
  const emergencyFundBalancePaise = ef ? ef.currentBalanceInPaise : 0;
  const emergencyFundTargetPaise = ef ? ef.targetAmountInPaise : 10000000;
  const totalSavingsPaise = userSavings.reduce((sum, s) => sum + s.savedAmountInPaise, 0);

  const userDefaultBudget = user?.monthlyBudgetInPaise || 4000000;
  const [{ allocation }, metrics] = await Promise.all([
    resolveBudgetForMonth(userId, bounds.monthYear, userDefaultBudget),
    aggregatePeriodMetrics(userId, bounds.startDate, bounds.endDate)
  ]);

  const monthlyBudgetPaise = allocation.totalBudgetInPaise || userDefaultBudget;
  const totalMonthlyIncomePaise = metrics.totalIncomePaise;
  const totalMonthlyExpensesPaise = metrics.totalExpensePaise;
  const remainingBudgetPaise = Math.max(0, monthlyBudgetPaise - totalMonthlyExpensesPaise);
  const budgetUtilizationPercent =
    monthlyBudgetPaise > 0 ? Math.round((totalMonthlyExpensesPaise / monthlyBudgetPaise) * 100) : 0;

  const totalPlannedAllocationPaise =
    allocation.essentialBudgetInPaise +
    allocation.funBudgetInPaise +
    allocation.investmentBudgetInPaise +
    allocation.emergencyBudgetInPaise +
    allocation.savingsBudgetInPaise;

  const unallocatedBudgetPaise = monthlyBudgetPaise - totalPlannedAllocationPaise;
  const unallocatedCushionPaise = totalMonthlyIncomePaise - totalPlannedAllocationPaise;

  const upcomingBills = userCardsWithDebt.map(c => ({
    cardId: c.id,
    cardName: c.cardName,
    lastFourDigits: c.lastFourDigits,
    outstandingPaise: c.outstandingBalanceInPaise,
    dueDay: c.dueDay
  }));

  const upcomingFDs = userFDs.map(f => {
    const diffDays = Math.ceil((new Date(f.maturityDate).getTime() - Date.now()) / (1000 * 60 * 60 * 24));
    return {
      fdId: f.id,
      fdName: f.fdName,
      bankName: f.bankName,
      principalPaise: f.principalInPaise,
      maturityAmountPaise: f.maturityAmountInPaise,
      maturityDate: f.maturityDate,
      daysRemaining: diffDays
    };
  });

  const recentTransactions = metrics.transactions.slice(0, 8);
  const essentialExpensePaise = metrics.essentialExpensePaise;
  const funExpensePaise = metrics.funExpensePaise;

  return {
    selectedMonthYear: bounds.monthYear,
    year: bounds.year,
    month: bounds.month,
    monthTransactionCount: metrics.transactionCount,
    totalAvailableMoneyPaise,
    totalBankPaise,
    totalCashPaise,
    totalCCOutstandingPaise,
    totalAvailableCreditPaise,
    totalCreditLimitPaise,
    activeBankCount: userBanks.length,
    activeCardCount: activeCards.length,
    totalMonthlyIncomePaise,
    totalMonthlyExpensesPaise,
    totalMonthlyInvestmentDepositsPaise: metrics.investmentDepositPaise,
    totalInvestedPaise,
    totalCurrentInvestmentsPaise,
    emergencyFundBalancePaise,
    emergencyFundTargetPaise,
    totalSavingsPaise,
    monthlyBudgetPaise,
    totalPlannedAllocationPaise,
    unallocatedBudgetPaise,
    remainingBudgetPaise,
    budgetUtilizationPercent,
    unallocatedCushionPaise,
    upcomingBills,
    upcomingFDs,
    recentTransactions,
    monthlySpendingSummary: {
      essentialPaise: essentialExpensePaise,
      funPaise: funExpensePaise,
      otherPaise: Math.max(0, totalMonthlyExpensesPaise - (essentialExpensePaise + funExpensePaise))
    }
  };
}

export async function getAnalyticsOverview(
  userId: string,
  monthParam?: unknown,
  yearParam?: unknown,
  monthNumParam?: unknown,
  periodParam?: unknown
) {
  const parsed = parseMonthYear(monthParam, yearParam, monthNumParam);
  const monthBounds = getMonthBounds(parsed.year, parsed.month);
  const yearBounds = getYearBounds(parsed.year);
  const period: AnalyticsPeriod =
    periodParam === 'weekly' || periodParam === 'yearly' ? periodParam : 'monthly';

  const activeStartDate = period === 'yearly' ? yearBounds.startDate : monthBounds.startDate;
  const activeEndDate = period === 'yearly' ? yearBounds.endDate : monthBounds.endDate;

  const db = getDb();
  let allBanks = db.bankAccounts.filter(b => isOwner(b.userId, userId));
  let cashWallet = db.cashWallets.find(w => isOwner(w.userId, userId));
  let allCards = db.creditCards.filter(c => isOwner(c.userId, userId));
  let userInvestments = db.investments.filter(i => isOwner(i.userId, userId));
  let userFDs = db.fixedDeposits.filter(f => isOwner(f.userId, userId));
  let user = db.users.find(u => isOwner(u.id, userId));

  if (isMongoReady()) {
    try {
      const ownerFilter = getOwnerFilter(userId);
      const [banks, wallet, cards, invs, fds, uDoc] = await Promise.all([
        BankAccountModel.find({ userId: ownerFilter }).lean(),
        CashWalletModel.findOne({ userId: ownerFilter }).lean(),
        CreditCardModel.find({ userId: ownerFilter }).lean(),
        InvestmentModel.find({ userId: ownerFilter }).lean(),
        FixedDepositModel.find({ userId: ownerFilter }).lean(),
        UserModel.findOne({ id: ownerFilter }).lean()
      ]);
      allBanks = banks.map(b => stripMongoDoc(b));
      if (wallet) cashWallet = stripMongoDoc(wallet);
      allCards = cards.map(c => stripMongoDoc(c));
      userInvestments = invs.map(i => stripMongoDoc(i));
      userFDs = fds.map(f => stripMongoDoc(f));
      if (uDoc) user = stripMongoDoc(uDoc);
    } catch (err) {
      console.warn('[AnalyticsService] MongoDB portfolio lookup fallback:', err);
    }
  }

  // Fetch year transactions (covers both selected month and full year 12-month overview in 1 query)
  const [yearTxs, budgetReport] = await Promise.all([
    fetchUserTransactionsInRange(userId, yearBounds.startDate, yearBounds.endDate),
    period === 'yearly'
      ? getYearlyBudgetReport(userId, parsed.year, yearBounds)
      : getBudgetReport(userId, monthBounds.monthYear)
  ]);

  const activeTxs =
    period === 'yearly'
      ? yearTxs
      : yearTxs.filter(t => isDateInRange(t.date, activeStartDate, activeEndDate));

  // Period summary & breakdowns
  let totalIncomePaise = 0;
  let totalExpensePaise = 0;
  let investmentDepositPaise = 0;
  let ccSpendPaise = 0;
  let ccPaymentPaise = 0;
  let transferPaise = 0;
  let incomeCount = 0;
  let expenseCount = 0;

  const mainCatMap = new Map<string, { category: string; amountInPaise: number; count: number }>();
  const subCatMap = new Map<string, { mainCategory: string; subCategory: string; amountInPaise: number; count: number }>();
  const incomeSourceMap = new Map<string, { source: string; amountInPaise: number; count: number }>();
  const paymentMethodMap = new Map<string, { method: string; amountInPaise: number; count: number }>();
  const cardSpendMap = new Map<string, { spendPaise: number; paymentPaise: number }>();
  const accountFlowMap = new Map<string, { inflowPaise: number; outflowPaise: number }>();

  for (const t of activeTxs) {
    const amt = Number(t.amountInPaise) || 0;

    if (t.destinationAccountId) {
      const entry = accountFlowMap.get(t.destinationAccountId) || { inflowPaise: 0, outflowPaise: 0 };
      entry.inflowPaise += amt;
      accountFlowMap.set(t.destinationAccountId, entry);
    }
    if (t.sourceAccountId) {
      const entry = accountFlowMap.get(t.sourceAccountId) || { inflowPaise: 0, outflowPaise: 0 };
      entry.outflowPaise += amt;
      accountFlowMap.set(t.sourceAccountId, entry);
    }

    if (t.type === 'income') {
      totalIncomePaise += amt;
      incomeCount++;
      const src = String(t.subCategory || '').trim() || 'Other';
      const srcKey = src.toLowerCase();
      const existing = incomeSourceMap.get(srcKey) || { source: src, amountInPaise: 0, count: 0 };
      existing.amountInPaise += amt;
      existing.count++;
      incomeSourceMap.set(srcKey, existing);
    } else if (isOrdinaryExpenseTransaction(t)) {
      totalExpensePaise += amt;
      expenseCount++;

      const { mainCategory, subCategory } = resolveExpenseCategoryLabels(t);
      const mainKey = mainCategory.toLowerCase();
      const mcEntry = mainCatMap.get(mainKey) || { category: mainCategory, amountInPaise: 0, count: 0 };
      mcEntry.amountInPaise += amt;
      mcEntry.count++;
      mainCatMap.set(mainKey, mcEntry);

      // Group subcategories by normalized subcategory label so identical category names never duplicate in pie slices
      const scKey = subCategory.toLowerCase();
      const scEntry = subCatMap.get(scKey) || { mainCategory, subCategory, amountInPaise: 0, count: 0 };
      scEntry.amountInPaise += amt;
      scEntry.count++;
      subCatMap.set(scKey, scEntry);

      const method = String(t.paymentMethod || '').trim() || 'Other';
      const pmKey = method.toLowerCase();
      const pmEntry = paymentMethodMap.get(pmKey) || { method, amountInPaise: 0, count: 0 };
      pmEntry.amountInPaise += amt;
      pmEntry.count++;
      paymentMethodMap.set(pmKey, pmEntry);

      if (t.type === 'credit_card_expense') {
        ccSpendPaise += amt;
        if (t.creditCardId) {
          const ce = cardSpendMap.get(t.creditCardId) || { spendPaise: 0, paymentPaise: 0 };
          ce.spendPaise += amt;
          cardSpendMap.set(t.creditCardId, ce);
        }
      }
    } else if (isInvestmentDepositTransaction(t)) {
      investmentDepositPaise += amt;
    } else if (t.type === 'credit_card_payment') {
      ccPaymentPaise += amt;
      if (t.creditCardId) {
        const ce = cardSpendMap.get(t.creditCardId) || { spendPaise: 0, paymentPaise: 0 };
        ce.paymentPaise += amt;
        cardSpendMap.set(t.creditCardId, ce);
      }
    } else if (t.type === 'transfer' || t.type === 'cash_withdrawal' || t.type === 'cash_deposit') {
      transferPaise += amt;
    }
  }

  const netSurplusPaise = totalIncomePaise - totalExpensePaise;
  const savingsRatePercent =
    totalIncomePaise > 0 ? Math.round((netSurplusPaise / totalIncomePaise) * 100) : 0;

  const expenseByMainCategory = Array.from(mainCatMap.values())
    .map(v => ({
      category: v.category,
      amountInPaise: v.amountInPaise,
      count: v.count,
      percentage: totalExpensePaise > 0 ? Number(((v.amountInPaise / totalExpensePaise) * 100).toFixed(1)) : 0
    }))
    .sort((a, b) => b.amountInPaise - a.amountInPaise);

  const expenseBySubCategory = Array.from(subCatMap.values())
    .map(v => ({
      ...v,
      percentage: totalExpensePaise > 0 ? Number(((v.amountInPaise / totalExpensePaise) * 100).toFixed(1)) : 0
    }))
    .sort((a, b) => b.amountInPaise - a.amountInPaise);

  const incomeBySource = Array.from(incomeSourceMap.values())
    .map(v => ({
      ...v,
      percentage: totalIncomePaise > 0 ? Number(((v.amountInPaise / totalIncomePaise) * 100).toFixed(1)) : 0
    }))
    .sort((a, b) => b.amountInPaise - a.amountInPaise);

  const paymentMethodBreakdown = Array.from(paymentMethodMap.values())
    .map(v => ({
      ...v,
      percentage: totalExpensePaise > 0 ? Number(((v.amountInPaise / totalExpensePaise) * 100).toFixed(1)) : 0
    }))
    .sort((a, b) => b.amountInPaise - a.amountInPaise);

  // Build 12-month series for the selected year
  const yearlyMonthlySeries = Array.from({ length: 12 }, (_, idx) => {
    const m = idx + 1;
    const my = `${parsed.year}-${String(m).padStart(2, '0')}`;
    return {
      month: m,
      monthYear: my,
      label: getMonthShortLabel(m),
      incomePaise: 0,
      expensePaise: 0,
      investmentPaise: 0,
      netPaise: 0,
      txCount: 0,
      isSelectedMonth: my === monthBounds.monthYear
    };
  });

  for (const t of yearTxs) {
    const calDate = extractCalendarDate(t.date);
    if (!calDate) continue;
    const mNum = parseInt(calDate.slice(5, 7), 10);
    const bucket = yearlyMonthlySeries[mNum - 1];
    if (!bucket) continue;
    const amt = Number(t.amountInPaise) || 0;
    bucket.txCount++;
    if (t.type === 'income') {
      bucket.incomePaise += amt;
    } else if (isOrdinaryExpenseTransaction(t)) {
      bucket.expensePaise += amt;
    } else if (isInvestmentDepositTransaction(t)) {
      bucket.investmentPaise += amt;
    }
  }
  for (const b of yearlyMonthlySeries) {
    b.netPaise = b.incomePaise - b.expensePaise;
  }

  // Build spending timeline according to period
  let spendingTimeline: Array<{ label: string; date: string; expensePaise: number; incomePaise: number }> = [];
  if (period === 'yearly') {
    spendingTimeline = yearlyMonthlySeries.map(m => ({
      label: m.label,
      date: m.monthYear,
      expensePaise: m.expensePaise,
      incomePaise: m.incomePaise
    }));
  } else if (period === 'weekly') {
    const weekDefs = [
      { label: 'Wk 1 (1–7)', startDay: 1, endDay: 7 },
      { label: 'Wk 2 (8–14)', startDay: 8, endDay: 14 },
      { label: 'Wk 3 (15–21)', startDay: 15, endDay: 21 },
      { label: 'Wk 4 (22–28)', startDay: 22, endDay: 28 },
      ...(monthBounds.daysInMonth > 28
        ? [{ label: `Wk 5 (29–${monthBounds.daysInMonth})`, startDay: 29, endDay: monthBounds.daysInMonth }]
        : [])
    ];
    const monthOnlyTxs = yearTxs.filter(t => isDateInRange(t.date, monthBounds.startDate, monthBounds.endDate));
    spendingTimeline = weekDefs.map(w => {
      let expensePaise = 0;
      let incomePaise = 0;
      for (const t of monthOnlyTxs) {
        const calDate = extractCalendarDate(t.date);
        const day = parseInt(calDate.slice(8, 10), 10);
        if (day >= w.startDay && day <= w.endDay) {
          const amt = Number(t.amountInPaise) || 0;
          if (t.type === 'income') incomePaise += amt;
          else if (isOrdinaryExpenseTransaction(t)) expensePaise += amt;
        }
      }
      return {
        label: w.label,
        date: `${monthBounds.monthYear}-W${w.startDay}`,
        expensePaise,
        incomePaise
      };
    });
  } else {
    // Monthly daily timeline (1..daysInMonth)
    const dailyMap = new Map<string, { expensePaise: number; incomePaise: number }>();
    for (let d = 1; d <= monthBounds.daysInMonth; d++) {
      const dateStr = `${monthBounds.monthYear}-${String(d).padStart(2, '0')}`;
      dailyMap.set(dateStr, { expensePaise: 0, incomePaise: 0 });
    }
    for (const t of activeTxs) {
      const calDate = extractCalendarDate(t.date);
      const entry = dailyMap.get(calDate);
      if (!entry) continue;
      const amt = Number(t.amountInPaise) || 0;
      if (t.type === 'income') entry.incomePaise += amt;
      else if (isOrdinaryExpenseTransaction(t)) entry.expensePaise += amt;
    }
    spendingTimeline = Array.from(dailyMap.entries()).map(([dateStr, vals]) => ({
      label: dateStr.slice(8, 10),
      date: dateStr,
      expensePaise: vals.expensePaise,
      incomePaise: vals.incomePaise
    }));
  }

  // Budget analytics for selected month
  const bAlloc = budgetReport.allocation;
  const budgetBuckets = [
    {
      category: 'Essential',
      budgetPaise: bAlloc.essentialBudgetInPaise,
      actualPaise: budgetReport.actuals.Essential.spentPaise,
      remainingPaise: budgetReport.actuals.Essential.remainingPaise,
      utilizationPercent: budgetReport.actuals.Essential.utilizationPercent
    },
    {
      category: 'Fun',
      budgetPaise: bAlloc.funBudgetInPaise,
      actualPaise: budgetReport.actuals.Fun.spentPaise,
      remainingPaise: budgetReport.actuals.Fun.remainingPaise,
      utilizationPercent: budgetReport.actuals.Fun.utilizationPercent
    },
    {
      category: 'Investment',
      budgetPaise: bAlloc.investmentBudgetInPaise,
      actualPaise: budgetReport.actuals.Investment.spentPaise,
      remainingPaise: budgetReport.actuals.Investment.remainingPaise,
      utilizationPercent: budgetReport.actuals.Investment.utilizationPercent
    },
    {
      category: 'Emergency Fund',
      budgetPaise: bAlloc.emergencyBudgetInPaise,
      actualPaise: budgetReport.actuals.EmergencyFund.spentPaise,
      remainingPaise: budgetReport.actuals.EmergencyFund.remainingPaise,
      utilizationPercent: budgetReport.actuals.EmergencyFund.utilizationPercent
    },
    {
      category: 'Savings',
      budgetPaise: bAlloc.savingsBudgetInPaise,
      actualPaise: budgetReport.actuals.Savings.spentPaise,
      remainingPaise: budgetReport.actuals.Savings.remainingPaise,
      utilizationPercent: budgetReport.actuals.Savings.utilizationPercent
    }
  ];

  // Credit Card Analytics
  const activeCards = allCards.filter(c => c.isActive !== false && c.status !== 'Closed');
  const cardItems = allCards
    .filter(c => c.isActive !== false && c.status !== 'Closed' || c.outstandingBalanceInPaise > 0 || cardSpendMap.has(c.id))
    .map(c => {
      const flow = cardSpendMap.get(c.id) || { spendPaise: 0, paymentPaise: 0 };
      const limit = Number(c.creditLimitInPaise) || 0;
      const outstanding = Number(c.outstandingBalanceInPaise) || 0;
      return {
        cardId: c.id,
        cardName: c.cardName,
        bankName: c.bankName,
        lastFourDigits: c.lastFourDigits,
        isActive: c.isActive !== false && c.status !== 'Closed',
        creditLimitInPaise: limit,
        outstandingBalanceInPaise: outstanding,
        availableCreditInPaise: Math.max(0, Number(c.availableCreditInPaise) || 0),
        utilizationPercent: limit > 0 ? Math.round((outstanding / limit) * 100) : 0,
        periodSpendPaise: flow.spendPaise,
        periodPaymentPaise: flow.paymentPaise
      };
    });

  // Investment Analytics
  const invTypeMap = new Map<string, { type: string; investedInPaise: number; currentValueInPaise: number; count: number }>();
  let totalInvestedInPaise = 0;
  let totalCurrentValueInPaise = 0;
  for (const inv of userInvestments) {
    const invested = Number(inv.investedAmountInPaise) || 0;
    const current = Number(inv.currentValueInPaise) || 0;
    totalInvestedInPaise += invested;
    totalCurrentValueInPaise += current;
    const entry = invTypeMap.get(inv.type) || { type: inv.type, investedInPaise: 0, currentValueInPaise: 0, count: 0 };
    entry.investedInPaise += invested;
    entry.currentValueInPaise += current;
    entry.count++;
    invTypeMap.set(inv.type, entry);
  }
  const activeFDs = userFDs.filter(f => f.status === 'Active' || f.status === 'Matured');
  const fdTotalPrincipalPaise = activeFDs.reduce((s, f) => s + (Number(f.principalInPaise) || 0), 0);
  const fdTotalMaturityPaise = activeFDs.reduce((s, f) => s + (Number(f.maturityAmountInPaise) || 0), 0);

  // Account & Balance Analytics (active bank accounts + cash wallet)
  const activeBanks = allBanks.filter(b => b.isActive !== false && b.status !== 'Closed');
  const totalBankPaise = activeBanks.reduce((s, b) => s + (Number(b.balanceInPaise) || 0), 0);
  const totalCashPaise = cashWallet ? Number(cashWallet.balanceInPaise) || 0 : 0;

  let cashInflowPaise = 0;
  let cashOutflowPaise = 0;
  for (const t of activeTxs) {
    const amt = Number(t.amountInPaise) || 0;
    if (t.type === 'cash_withdrawal' || ((t.type === 'income' || t.type === 'fd_withdrawal') && t.paymentMethod === 'Cash')) {
      cashInflowPaise += amt;
    } else if (t.type === 'cash_deposit' || (t.paymentMethod === 'Cash' && (isOrdinaryExpenseTransaction(t) || t.type === 'investment_deposit' || t.type === 'emergency_deposit'))) {
      cashOutflowPaise += amt;
    }
  }

  const accountHoldings = [
    ...activeBanks.map(b => {
      const flow = accountFlowMap.get(b.id) || { inflowPaise: 0, outflowPaise: 0 };
      return {
        id: b.id,
        name: b.bankName.replace(/\s+Bank$/i, ''),
        fullName: `${b.bankName} (${b.accountNickname})`,
        accountType: b.accountType,
        balanceInPaise: Number(b.balanceInPaise) || 0,
        periodInflowPaise: flow.inflowPaise,
        periodOutflowPaise: flow.outflowPaise
      };
    }),
    {
      id: cashWallet?.id || 'cash-wallet',
      name: 'Physical Cash',
      fullName: 'Physical Cash Wallet',
      accountType: 'Cash',
      balanceInPaise: totalCashPaise,
      periodInflowPaise: cashInflowPaise,
      periodOutflowPaise: cashOutflowPaise
    }
  ];

  return {
    selectedMonthYear: monthBounds.monthYear,
    year: monthBounds.year,
    month: monthBounds.month,
    period,
    dateRange: {
      startDate: activeStartDate,
      endDate: activeEndDate,
      daysInMonth: monthBounds.daysInMonth
    },
    summary: {
      totalIncomePaise,
      totalExpensePaise,
      netSurplusPaise,
      savingsRatePercent,
      transactionCount: activeTxs.length,
      incomeCount,
      expenseCount,
      investmentDepositPaise,
      ccSpendPaise,
      ccPaymentPaise,
      transferPaise
    },
    expenseByMainCategory,
    expenseBySubCategory,
    incomeBySource,
    paymentMethodBreakdown,
    spendingTimeline,
    yearlyMonthlySeries,
    budgetAnalytics: {
      selectedMonthYear: budgetReport.selectedMonthYear,
      totalBudgetPaise: budgetReport.totalBudgetPaise,
      totalPlannedAllocationPaise: budgetReport.totalPlannedAllocationPaise,
      eligibleExpensesPaise: budgetReport.eligibleExpensesPaise,
      remainingBudgetPaise: Math.max(0, budgetReport.remainingBudgetPaise),
      exceededPaise: Math.max(0, budgetReport.eligibleExpensesPaise - budgetReport.totalBudgetPaise),
      utilizationPercent: budgetReport.budgetUtilizationPercent,
      buckets: budgetBuckets
    },
    creditCardAnalytics: {
      cards: cardItems,
      activeCount: activeCards.length,
      totalLimitPaise: activeCards.reduce((s, c) => s + (Number(c.creditLimitInPaise) || 0), 0),
      totalOutstandingPaise: allCards.reduce((s, c) => s + (Number(c.outstandingBalanceInPaise) || 0), 0),
      totalAvailablePaise: activeCards.reduce((s, c) => s + Math.max(0, Number(c.availableCreditInPaise) || 0), 0),
      periodSpendPaise: ccSpendPaise,
      periodPaymentPaise: ccPaymentPaise
    },
    investmentAnalytics: {
      byType: Array.from(invTypeMap.values()).map(v => ({
        ...v,
        gainLossInPaise: v.currentValueInPaise - v.investedInPaise,
        returnPercentage:
          v.investedInPaise > 0
            ? Number((((v.currentValueInPaise - v.investedInPaise) / v.investedInPaise) * 100).toFixed(2))
            : 0
      })),
      holdingsCount: userInvestments.length,
      totalInvestedInPaise,
      totalCurrentValueInPaise,
      totalGainLossInPaise: totalCurrentValueInPaise - totalInvestedInPaise,
      returnPercentage:
        totalInvestedInPaise > 0
          ? Number((((totalCurrentValueInPaise - totalInvestedInPaise) / totalInvestedInPaise) * 100).toFixed(2))
          : 0,
      periodInvestmentDepositPaise: investmentDepositPaise,
      fixedDeposits: {
        count: activeFDs.length,
        totalPrincipalPaise: fdTotalPrincipalPaise,
        totalMaturityPaise: fdTotalMaturityPaise
      }
    },
    accountBalanceAnalytics: {
      holdings: accountHoldings,
      activeBankCount: activeBanks.length,
      totalBankPaise,
      totalCashPaise,
      totalLiquidPaise: totalBankPaise + totalCashPaise
    }
  };
}
