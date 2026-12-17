import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createMobileApiClient, MobileApiError } from '../mobileApi';
import {
  createSecureRefreshTokenStore,
  type NativeSecureStorageAdapter,
} from '../secureTokenStorage';
import { createMobileFinancialService } from '../mobileFinancialService';
import { createMobileFinancialStore } from '../mobileFinancialStore';
import {
  computeCreditCardSummary,
  computeLiquidityTotals,
  isInvestmentDepositTransaction,
  isOrdinaryExpenseTransaction,
  resolveTransactionAccountLabel,
} from '../../utils/financialCalculations';
import type {
  IAnalyticsOverview,
  IBankAccount,
  ICashWallet,
  ICreditCard,
  IDashboardSummary,
  IEmergencyFund,
  IFixedDeposit,
  IMobileBudgetReport,
  IMobileInvestmentsResponse,
  IMobileNotificationsResponse,
  ISavingsGoal,
  ITransaction,
  IUser,
} from '../../types';

function makeJsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function createMockNativePlugin(): NativeSecureStorageAdapter {
  const map = new Map<string, string>();
  return {
    async get({ key }) {
      const val = map.get(key);
      if (val === undefined) throw new Error('Missing key');
      return { value: val };
    },
    async set({ key, value }) {
      map.set(key, value);
      return { value: true };
    },
    async remove({ key }) {
      map.delete(key);
      return { value: true };
    },
  };
}

function createFixtures(userId: string, monthYear = '2026-12') {
  const user: IUser = {
    id: userId,
    name: userId === 'user-a' ? 'User Alpha' : 'User Beta',
    email: `${userId}@example.com`,
    isVerified: true,
    currency: 'INR',
    monthlyBudgetInPaise: 5000000,
    reminderDayOfMonth: 25,
    emailNotificationsEnabled: true,
    createdAt: '2026-01-10T10:00:00.000Z',
  };

  const accounts: IBankAccount[] = [
    {
      id: `${userId}-bank-1`,
      userId,
      bankName: 'HDFC Bank',
      accountHolderName: user.name,
      accountType: 'Salary',
      accountNickname: 'Salary',
      accountNumberMasked: '•••• 4411',
      balanceInPaise: userId === 'user-a' ? 12000000 : 3000000,
      openingBalanceInPaise: 10000000,
      isActive: true,
      status: 'Active',
      createdAt: '2026-01-10T10:00:00.000Z',
    },
    {
      id: `${userId}-bank-closed`,
      userId,
      bankName: 'Old Bank',
      accountHolderName: user.name,
      accountType: 'Savings',
      accountNickname: 'Closed Savings',
      accountNumberMasked: '•••• 0009',
      balanceInPaise: 999900,
      openingBalanceInPaise: 999900,
      isActive: false,
      status: 'Closed',
      createdAt: '2025-01-10T10:00:00.000Z',
    },
  ];

  const cash: ICashWallet = {
    id: `${userId}-cash`,
    userId,
    balanceInPaise: userId === 'user-a' ? 500000 : 150000,
    notes: 'Wallet',
    updatedAt: '2026-12-10T10:00:00.000Z',
  };

  const creditCards: ICreditCard[] = [
    {
      id: `${userId}-cc-1`,
      userId,
      cardName: 'Regalia Gold',
      bankName: 'HDFC Bank',
      cardNickname: 'Regalia',
      lastFourDigits: '9012',
      creditLimitInPaise: 20000000,
      outstandingBalanceInPaise: 1850000,
      availableCreditInPaise: 18150000,
      statementDay: 15,
      dueDay: 5,
      billingCycle: '16th to 15th',
      isActive: true,
      status: 'Active',
    },
  ];

  const transactions: ITransaction[] = [
    {
      id: `${userId}-tx-1`,
      userId,
      date: `${monthYear}-01T12:00:00.000Z`,
      type: 'income',
      mainCategory: 'Other',
      subCategory: 'Salary',
      amountInPaise: 8500000,
      paymentMethod: 'Bank Account',
      destinationAccountId: `${userId}-bank-1`,
      description: `${user.name} Salary`,
      status: 'Completed',
      createdAt: `${monthYear}-01T12:00:00.000Z`,
    },
    {
      id: `${userId}-tx-2`,
      userId,
      date: `${monthYear}-05T12:00:00.000Z`,
      type: 'expense',
      mainCategory: 'Essential',
      subCategory: 'Groceries',
      amountInPaise: 420000,
      paymentMethod: 'Bank Account',
      sourceAccountId: `${userId}-bank-1`,
      description: 'Supermarket',
      status: 'Completed',
      createdAt: `${monthYear}-05T12:00:00.000Z`,
    },
    {
      id: `${userId}-tx-3`,
      userId,
      date: `${monthYear}-06T12:00:00.000Z`,
      type: 'investment_deposit',
      mainCategory: 'Investment',
      subCategory: 'Mutual Funds',
      amountInPaise: 1000000,
      paymentMethod: 'Bank Account',
      sourceAccountId: `${userId}-bank-1`,
      description: 'Nifty 50 SIP',
      status: 'Completed',
      createdAt: `${monthYear}-06T12:00:00.000Z`,
    },
    {
      id: `${userId}-tx-4`,
      userId,
      date: `${monthYear}-07T12:00:00.000Z`,
      type: 'credit_card_payment',
      mainCategory: 'Liability Settlement',
      subCategory: 'Credit Card Bill Payment',
      amountInPaise: 500000,
      paymentMethod: 'Bank Account',
      sourceAccountId: `${userId}-bank-1`,
      creditCardId: `${userId}-cc-1`,
      description: 'Card Bill Settlement',
      status: 'Completed',
      createdAt: `${monthYear}-07T12:00:00.000Z`,
    },
  ];

  const summary: IDashboardSummary = {
    selectedMonthYear: monthYear,
    year: Number(monthYear.slice(0, 4)),
    month: Number(monthYear.slice(5, 7)),
    monthTransactionCount: transactions.length,
    totalAvailableMoneyPaise: accounts[0].balanceInPaise + cash.balanceInPaise,
    totalBankPaise: accounts[0].balanceInPaise,
    totalCashPaise: cash.balanceInPaise,
    totalCCOutstandingPaise: 1850000,
    totalAvailableCreditPaise: 18150000,
    totalCreditLimitPaise: 20000000,
    activeBankCount: 1,
    activeCardCount: 1,
    totalMonthlyIncomePaise: 8500000,
    totalMonthlyExpensesPaise: 420000,
    totalMonthlyInvestmentDepositsPaise: 1000000,
    totalInvestedPaise: 10000000,
    totalCurrentInvestmentsPaise: 11250000,
    emergencyFundBalancePaise: 7500000,
    emergencyFundTargetPaise: 10000000,
    totalSavingsPaise: 2500000,
    monthlyBudgetPaise: 5000000,
    remainingBudgetPaise: 4580000,
    budgetUtilizationPercent: 8,
    upcomingBills: [],
    upcomingFDs: [],
    recentTransactions: transactions,
    monthlySpendingSummary: {
      essentialPaise: 420000,
      funPaise: 0,
      otherPaise: 0,
    },
  };

  const budget: IMobileBudgetReport = {
    allocation: {
      id: `budget-${userId}-${monthYear}`,
      userId,
      monthYear,
      totalBudgetInPaise: 5000000,
      essentialBudgetInPaise: 2500000,
      funBudgetInPaise: 1000000,
      investmentBudgetInPaise: 1000000,
      emergencyBudgetInPaise: 250000,
      savingsBudgetInPaise: 250000,
      carryForwardEnabled: false,
    },
    isDefaultAllocation: false,
    selectedMonthYear: monthYear,
    year: 2026,
    month: 12,
    totalBudgetPaise: 5000000,
    totalPlannedAllocationPaise: 5000000,
    unallocatedBudgetPaise: 0,
    isOverAllocated: false,
    shortfallPaise: 0,
    eligibleExpensesPaise: 420000,
    remainingBudgetPaise: 4580000,
    budgetUtilizationPercent: 8,
    monthlyInflowPaise: 8500000,
    unallocatedCushionPaise: 3500000,
    actuals: {
      Essential: { budgetPaise: 2500000, spentPaise: 420000, remainingPaise: 2080000, utilizationPercent: 17 },
      Fun: { budgetPaise: 1000000, spentPaise: 0, remainingPaise: 1000000, utilizationPercent: 0 },
      Investment: { budgetPaise: 1000000, spentPaise: 1000000, remainingPaise: 0, utilizationPercent: 100 },
      EmergencyFund: { budgetPaise: 250000, spentPaise: 0, remainingPaise: 250000, utilizationPercent: 0 },
      Savings: { budgetPaise: 250000, spentPaise: 0, remainingPaise: 250000, utilizationPercent: 0 },
    },
  };

  const analytics: IAnalyticsOverview = {
    selectedMonthYear: monthYear,
    year: 2026,
    month: 12,
    period: 'monthly',
    dateRange: { startDate: `${monthYear}-01`, endDate: `${monthYear}-31`, daysInMonth: 31 },
    summary: {
      totalIncomePaise: 8500000,
      totalExpensePaise: 420000,
      netSurplusPaise: 8080000,
      savingsRatePercent: 95,
      transactionCount: transactions.length,
      incomeCount: 1,
      expenseCount: 1,
      investmentDepositPaise: 1000000,
      ccSpendPaise: 0,
      ccPaymentPaise: 500000,
      transferPaise: 0,
    },
    expenseByMainCategory: [{ category: 'Essential', amountInPaise: 420000, count: 1, percentage: 100 }],
    expenseBySubCategory: [{ mainCategory: 'Essential', subCategory: 'Groceries', amountInPaise: 420000, count: 1, percentage: 100 }],
    incomeBySource: [{ source: 'Salary', amountInPaise: 8500000, count: 1, percentage: 100 }],
    paymentMethodBreakdown: [{ method: 'Bank Account', amountInPaise: 420000, count: 1, percentage: 100 }],
    spendingTimeline: [],
    yearlyMonthlySeries: [],
    budgetAnalytics: {
      selectedMonthYear: monthYear,
      totalBudgetPaise: 5000000,
      totalPlannedAllocationPaise: 5000000,
      eligibleExpensesPaise: 420000,
      remainingBudgetPaise: 4580000,
      exceededPaise: 0,
      utilizationPercent: 8,
      buckets: [
        { category: 'Essential', budgetPaise: 2500000, actualPaise: 420000, remainingPaise: 2080000, utilizationPercent: 17 },
      ],
    },
    creditCardAnalytics: {
      cards: [],
      activeCount: 1,
      totalLimitPaise: 20000000,
      totalOutstandingPaise: 1850000,
      totalAvailablePaise: 18150000,
      periodSpendPaise: 0,
      periodPaymentPaise: 500000,
    },
    investmentAnalytics: {
      byType: [],
      holdingsCount: 1,
      totalInvestedInPaise: 10000000,
      totalCurrentValueInPaise: 11250000,
      totalGainLossInPaise: 1250000,
      returnPercentage: 12.5,
      periodInvestmentDepositPaise: 1000000,
      fixedDeposits: { count: 1, totalPrincipalPaise: 5000000, totalMaturityPaise: 5380000 },
    },
    accountBalanceAnalytics: {
      holdings: [],
      activeBankCount: 1,
      totalBankPaise: accounts[0].balanceInPaise,
      totalCashPaise: cash.balanceInPaise,
      totalLiquidPaise: accounts[0].balanceInPaise + cash.balanceInPaise,
    },
  };

  const investments: IMobileInvestmentsResponse = {
    investments: [
      {
        id: `${userId}-inv-1`,
        userId,
        name: 'Nifty 50 Index',
        type: 'Mutual Funds',
        investedAmountInPaise: 10000000,
        currentValueInPaise: 11250000,
        investmentDate: '2026-01-15T12:00:00.000Z',
        riskLevel: 'Moderate Risk',
        gainLossInPaise: 1250000,
        returnPercentage: 12.5,
      },
    ],
    totalInvestedInPaise: 10000000,
    totalCurrentValueInPaise: 11250000,
    totalGainLossInPaise: 1250000,
    returnPercentage: 12.5,
  };

  const fixedDeposits: IFixedDeposit[] = [
    {
      id: `${userId}-fd-1`,
      userId,
      bankName: 'HDFC Bank',
      fdName: '1-Year FD',
      principalInPaise: 5000000,
      interestRate: 7.5,
      compoundingFrequency: 'Quarterly',
      startDate: '2026-02-01T12:00:00.000Z',
      maturityDate: '2027-02-01T12:00:00.000Z',
      durationMonths: 12,
      maturityAmountInPaise: 5385000,
      interestEarnedInPaise: 385000,
      autoRenewal: false,
      status: 'Active',
      remindersSent: [],
    },
  ];

  const emergencyFund: IEmergencyFund = {
    id: `${userId}-ef`,
    userId,
    targetAmountInPaise: 10000000,
    currentBalanceInPaise: 7500000,
    remainingAmountInPaise: 2500000,
    progressPercent: 75,
    updatedAt: '2026-12-01T12:00:00.000Z',
  };

  const savingsGoals: ISavingsGoal[] = [
    {
      id: `${userId}-goal-1`,
      userId,
      name: 'Travel Fund',
      targetAmountInPaise: 5000000,
      savedAmountInPaise: 2500000,
      targetDate: '2027-06-01',
      monthlyContributionInPaise: 250000,
    },
  ];

  const notifications: IMobileNotificationsResponse = {
    notifications: [
      {
        id: `${userId}-notif-1`,
        userId,
        title: 'Card Due Reminder',
        message: 'Regalia Gold statement due on the 5th.',
        type: 'bill_reminder',
        isRead: false,
        createdAt: '2026-12-17T08:00:00.000Z',
      },
    ],
    unreadCount: 1,
  };

  return {
    user,
    accounts,
    cash,
    creditCards,
    transactions,
    summary,
    budget,
    analytics,
    investments,
    fixedDeposits,
    emergencyFund,
    savingsGoals,
    notifications,
  };
}

function createMockFetchForUser(
  fixturesByUser: Record<string, ReturnType<typeof createFixtures>>,
  options?: {
    tokenToUser?: Record<string, string>;
    onRequest?: (url: string, headers: Record<string, string>) => Response | Promise<Response> | null;
  }
): typeof fetch {
  const tokenToUser = options?.tokenToUser ?? { 'access-user-a': 'user-a', 'access-user-b': 'user-b' };

  return async (input, init) => {
    const url = String(input);
    const headers = (init?.headers as Record<string, string>) || {};

    if (options?.onRequest) {
      const custom = await options.onRequest(url, headers);
      if (custom) return custom;
    }

    const authHeader = headers.Authorization || '';
    const token = authHeader.replace(/^Bearer\s+/i, '');
    const userId = tokenToUser[token];
    const data = userId ? fixturesByUser[userId] : undefined;

    if (!data) {
      return makeJsonResponse(401, { error: 'Unauthorized', code: 'TOKEN_EXPIRED' });
    }

    if (url.includes('/api/auth/me')) return makeJsonResponse(200, data.user);
    if (url.includes('/api/dashboard/summary')) return makeJsonResponse(200, data.summary);
    if (url.includes('/api/analytics/overview')) return makeJsonResponse(200, data.analytics);
    if (url.includes('/api/accounts')) return makeJsonResponse(200, data.accounts);
    if (url.includes('/api/cash')) return makeJsonResponse(200, data.cash);
    if (url.includes('/api/credit-cards')) return makeJsonResponse(200, data.creditCards);
    if (url.includes('/api/transactions')) return makeJsonResponse(200, data.transactions);
    if (url.includes('/api/budget')) return makeJsonResponse(200, data.budget);
    if (url.includes('/api/investments')) return makeJsonResponse(200, data.investments);
    if (url.includes('/api/fixed-deposits')) return makeJsonResponse(200, data.fixedDeposits);
    if (url.includes('/api/emergency-fund')) return makeJsonResponse(200, data.emergencyFund);
    if (url.includes('/api/savings-goals')) return makeJsonResponse(200, data.savingsGoals);
    if (url.includes('/api/notifications')) return makeJsonResponse(200, data.notifications);

    return makeJsonResponse(404, { error: 'Not found' });
  };
}

test('1-4. Loads dashboard, accounts, transactions, credit cards, and budgets with accurate financial rules', async () => {
  const userA = createFixtures('user-a');
  const tokenStore = createSecureRefreshTokenStore({
    isNative: () => true,
    nativePlugin: createMockNativePlugin(),
  });

  const apiClient = createMobileApiClient({
    tokenStore,
    getBaseUrl: () => 'https://finpulse-6xl1.onrender.com/api',
    fetchImpl: createMockFetchForUser(
      { 'user-a': userA },
      {
        onRequest: (url) => {
          if (url.endsWith('/api/auth/login')) {
            return makeJsonResponse(200, {
              success: true,
              accessToken: 'access-user-a',
              refreshToken: 'refresh-user-a',
              user: userA.user,
            });
          }
          return null;
        },
      }
    ),
  });

  await apiClient.login({ email: userA.user.email, password: 'Password123' });
  const service = createMobileFinancialService({ client: apiClient, coldStartRetryDelayMs: 0 });
  const store = createMobileFinancialStore({ service });

  await store.fetchForUser({
    userId: 'user-a',
    isAuthenticated: true,
    monthYear: '2026-12',
    period: 'monthly',
  });

  const snap = store.getSnapshot();
  assert.equal(snap.hasLoadedOnce, true);
  assert.equal(snap.fetchError, null);
  assert.equal(snap.summary?.totalAvailableMoneyPaise, 12500000); // Active bank (12000000) + cash (500000), excludes closed bank & CC debt
  assert.equal(snap.accounts.length, 2);
  assert.equal(snap.transactions.length, 4);
  assert.equal(snap.creditCards[0].outstandingBalanceInPaise, 1850000);
  assert.equal(snap.creditCards[0].creditLimitInPaise, 20000000);
  assert.equal(snap.budget?.totalBudgetPaise, 5000000);
  assert.equal(snap.investments?.totalCurrentValueInPaise, 11250000);
  assert.equal(snap.fixedDeposits.length, 1);
  assert.equal(snap.emergencyFund?.progressPercent, 75);
  assert.equal(snap.savingsGoals.length, 1);
  assert.equal(snap.unreadNotificationsCount, 1);

  // Verify calculation helpers exclude closed accounts, credit card liabilities, investments, and settlements
  const liquidity = computeLiquidityTotals(snap.accounts, snap.cash);
  assert.equal(liquidity.activeAccounts.length, 1);
  assert.equal(liquidity.closedAccounts.length, 1);
  assert.equal(liquidity.totalLiquidPaise, 12500000);

  const ccSummary = computeCreditCardSummary(snap.creditCards);
  assert.equal(ccSummary.totalOutstandingPaise, 1850000);
  assert.equal(ccSummary.totalLimitPaise, 20000000);
  assert.equal(ccSummary.totalAvailablePaise, 18150000);

  const ordinaryExpenses = snap.transactions.filter(isOrdinaryExpenseTransaction);
  assert.equal(ordinaryExpenses.length, 1);
  assert.equal(ordinaryExpenses[0].id, 'user-a-tx-2');
  assert.equal(isInvestmentDepositTransaction(snap.transactions[2]), true);
  assert.equal(
    resolveTransactionAccountLabel(snap.transactions[1], snap.accounts, snap.creditCards),
    'HDFC Bank (Salary)'
  );
});

test('5-6. Handles API errors (403/404/429/5xx) and network failures without blocking partial data or crashing', async () => {
  const userA = createFixtures('user-a');
  const tokenStore = createSecureRefreshTokenStore({
    isNative: () => true,
    nativePlugin: createMockNativePlugin(),
  });

  let networkOffline = false;

  const baseFetch = createMockFetchForUser(
    { 'user-a': userA },
    {
      onRequest: (url) => {
        if (url.endsWith('/api/auth/login')) {
          return makeJsonResponse(200, {
            success: true,
            accessToken: 'access-user-a',
            refreshToken: 'refresh-user-a',
            user: userA.user,
          });
        }
        if (networkOffline) {
          throw new TypeError('Failed to fetch');
        }
        if (url.includes('/api/fixed-deposits')) {
          return makeJsonResponse(429, { error: 'Rate limit exceeded' });
        }
        if (url.includes('/api/savings-goals')) {
          return makeJsonResponse(403, { error: 'Forbidden' });
        }
        if (url.includes('/api/emergency-fund')) {
          return makeJsonResponse(503, { error: 'Service waking up' });
        }
        return null;
      },
    }
  );

  const apiClient = createMobileApiClient({
    tokenStore,
    getBaseUrl: () => 'https://finpulse-6xl1.onrender.com/api',
    fetchImpl: baseFetch,
  });

  await apiClient.login({ email: userA.user.email, password: 'Password123' });
  const service = createMobileFinancialService({ client: apiClient, coldStartRetryDelayMs: 0 });
  const store = createMobileFinancialStore({ service });

  // Partial API errors: core sections load while failed optional sections record errors
  await store.fetchForUser({ userId: 'user-a', isAuthenticated: true, monthYear: '2026-12' });
  let snap = store.getSnapshot();
  assert.equal(snap.hasLoadedOnce, true);
  assert.equal(snap.summary?.totalAvailableMoneyPaise, 12500000);
  assert.ok(snap.sectionErrors.fixedDeposits?.includes('Too many requests'));
  assert.ok(snap.sectionErrors.savingsGoals?.includes('Forbidden'));
  assert.ok(snap.sectionErrors.emergencyFund);
  assert.ok(snap.fetchError);

  // Full network failure keeps previous loaded state and reports error cleanly for retry
  networkOffline = true;
  await store.fetchForUser({ userId: 'user-a', isAuthenticated: true, monthYear: '2026-12', force: true });
  snap = store.getSnapshot();
  assert.ok(snap.fetchError?.includes('Unable to reach FinPulse backend'));
});

test('7 & 10. Session restoration and expired access-token refresh rotate tokens and fetch real user data', async () => {
  const userA = createFixtures('user-a');
  const tokenStore = createSecureRefreshTokenStore({
    isNative: () => true,
    nativePlugin: createMockNativePlugin(),
  });
  await tokenStore.setRefreshToken('refresh-initial');

  let currentValidAccess = 'access-restored-1';
  let refreshCount = 0;
  let revokeOnNextRefresh = false;
  let sessionExpiredTriggered = false;

  const mockFetch = createMockFetchForUser(
    { 'user-a': userA },
    {
      tokenToUser: {
        'access-restored-2': 'user-a',
      },
      onRequest: (url, headers) => {
        if (url.endsWith('/api/auth/refresh')) {
          if (revokeOnNextRefresh) {
            return makeJsonResponse(401, { error: 'Refresh token revoked' });
          }
          refreshCount += 1;
          currentValidAccess = `access-restored-${refreshCount + 1}`;
          return makeJsonResponse(200, {
            success: true,
            accessToken: currentValidAccess,
            refreshToken: `refresh-rotated-${refreshCount}`,
            user: userA.user,
          });
        }
        // First access token expires mid-session, triggering automatic refresh + retry
        if (headers.Authorization === 'Bearer access-restored-2' && refreshCount === 1) {
          return makeJsonResponse(401, { error: 'Access token expired', code: 'TOKEN_EXPIRED' });
        }
        if (headers.Authorization === `Bearer ${currentValidAccess}`) {
          return createMockFetchForUser(
            { 'user-a': userA },
            { tokenToUser: { [currentValidAccess]: 'user-a' } }
          )(url, { headers });
        }
        return makeJsonResponse(401, { error: 'Unauthorized' });
      },
    }
  );

  const apiClient = createMobileApiClient({
    tokenStore,
    getBaseUrl: () => 'https://finpulse-6xl1.onrender.com/api',
    fetchImpl: mockFetch,
  });

  // Session restoration on app launch
  const restored = await apiClient.restoreSession();
  assert.equal(restored.user.id, 'user-a');
  assert.equal(refreshCount, 1);

  const service = createMobileFinancialService({ client: apiClient, coldStartRetryDelayMs: 0 });
  const store = createMobileFinancialStore({
    service,
    onSessionExpired: () => {
      sessionExpiredTriggered = true;
    },
  });

  // Access token expires on protected calls -> single refresh rotation -> retry succeeds
  await store.fetchForUser({ userId: 'user-a', isAuthenticated: true, monthYear: '2026-12' });
  assert.equal(refreshCount, 2);
  assert.equal(await tokenStore.getRefreshToken(), 'refresh-rotated-2');
  assert.equal(store.getSnapshot().summary?.totalAvailableMoneyPaise, 12500000);

  // If refresh token is later revoked, store clears financial data and triggers session expiration
  revokeOnNextRefresh = true;
  currentValidAccess = 'forced-expired';
  await store.fetchForUser({ userId: 'user-a', isAuthenticated: true, monthYear: '2026-12', force: true });
  assert.equal(sessionExpiredTriggered, true);
  assert.equal(store.getSnapshot().summary, null);
  assert.equal(store.getSnapshot().accounts.length, 0);
});

test('8. Deduplicates concurrent identical requests and prevents stale month responses from overwriting newer ones', async () => {
  const userA = createFixtures('user-a', '2026-12');
  const userAFeb = createFixtures('user-a', '2026-02');
  userAFeb.summary.totalMonthlyIncomePaise = 4200000;

  let summaryCalls = 0;

  const service = createMobileFinancialService({
    coldStartRetryDelayMs: 0,
    client: {
      async request<T>(endpoint: string): Promise<T> {
        if (endpoint.startsWith('/dashboard/summary')) {
          summaryCalls += 1;
          if (endpoint.includes('2026-12')) {
            await new Promise((r) => setTimeout(r, 40));
            return userA.summary as T;
          }
          await new Promise((r) => setTimeout(r, 5));
          return userAFeb.summary as T;
        }
        if (endpoint.startsWith('/auth/me')) return userA.user as T;
        if (endpoint.startsWith('/analytics/overview')) return userA.analytics as T;
        if (endpoint.startsWith('/accounts')) return userA.accounts as T;
        if (endpoint.startsWith('/cash')) return userA.cash as T;
        if (endpoint.startsWith('/credit-cards')) return userA.creditCards as T;
        if (endpoint.startsWith('/transactions')) return userA.transactions as T;
        if (endpoint.startsWith('/budget')) return userA.budget as T;
        if (endpoint.startsWith('/investments')) return userA.investments as T;
        if (endpoint.startsWith('/fixed-deposits')) return userA.fixedDeposits as T;
        if (endpoint.startsWith('/emergency-fund')) return userA.emergencyFund as T;
        if (endpoint.startsWith('/savings-goals')) return userA.savingsGoals as T;
        if (endpoint.startsWith('/notifications')) return userA.notifications as T;
        throw new MobileApiError('Not found', 404, 'NOT_FOUND');
      },
    },
  });

  const store = createMobileFinancialStore({ service });

  // Concurrent identical fetches share one round-trip
  await Promise.all([
    store.fetchForUser({ userId: 'user-a', isAuthenticated: true, monthYear: '2026-12', force: false }),
    store.fetchForUser({ userId: 'user-a', isAuthenticated: true, monthYear: '2026-12', force: false }),
  ]);
  assert.equal(summaryCalls, 1);

  // Start slow 2026-12 fetch, then immediately switch to fast 2026-02 fetch
  const slowDec = store.fetchForUser({ userId: 'user-a', isAuthenticated: true, monthYear: '2026-12', force: true });
  const fastFeb = store.fetchForUser({ userId: 'user-a', isAuthenticated: true, monthYear: '2026-02', force: true });
  await Promise.all([slowDec, fastFeb]);

  assert.equal(store.getSnapshot().selectedMonthYear, '2026-02');
  assert.equal(store.getSnapshot().summary?.totalMonthlyIncomePaise, 4200000);
});

test('9 & 11. Clears financial data immediately on logout and prevents stale data across account switching', async () => {
  const userA = createFixtures('user-a');
  const userB = createFixtures('user-b');
  let activeFetchUser = 'user-a';

  const service = createMobileFinancialService({
    coldStartRetryDelayMs: 0,
    client: {
      async request<T>(endpoint: string): Promise<T> {
        const currentUser = activeFetchUser;
        const fixtures = currentUser === 'user-a' ? userA : userB;
        if (currentUser === 'user-a' && endpoint.startsWith('/dashboard/summary')) {
          await new Promise((r) => setTimeout(r, 40));
        }
        if (endpoint.startsWith('/auth/me')) return fixtures.user as T;
        if (endpoint.startsWith('/dashboard/summary')) return fixtures.summary as T;
        if (endpoint.startsWith('/analytics/overview')) return fixtures.analytics as T;
        if (endpoint.startsWith('/accounts')) return fixtures.accounts as T;
        if (endpoint.startsWith('/cash')) return fixtures.cash as T;
        if (endpoint.startsWith('/credit-cards')) return fixtures.creditCards as T;
        if (endpoint.startsWith('/transactions')) return fixtures.transactions as T;
        if (endpoint.startsWith('/budget')) return fixtures.budget as T;
        if (endpoint.startsWith('/investments')) return fixtures.investments as T;
        if (endpoint.startsWith('/fixed-deposits')) return fixtures.fixedDeposits as T;
        if (endpoint.startsWith('/emergency-fund')) return fixtures.emergencyFund as T;
        if (endpoint.startsWith('/savings-goals')) return fixtures.savingsGoals as T;
        if (endpoint.startsWith('/notifications')) return fixtures.notifications as T;
        throw new MobileApiError('Not found', 404, 'NOT_FOUND');
      },
    },
  });

  const store = createMobileFinancialStore({ service });

  // Load User A
  await store.fetchForUser({ userId: 'user-a', isAuthenticated: true, monthYear: '2026-12' });
  assert.equal(store.getSnapshot().summary?.totalAvailableMoneyPaise, 12500000);

  // Logout clears all financial state immediately
  store.clearFinancialData();
  const afterLogout = store.getSnapshot();
  assert.equal(afterLogout.activeUserId, null);
  assert.equal(afterLogout.summary, null);
  assert.equal(afterLogout.accounts.length, 0);
  assert.equal(afterLogout.transactions.length, 0);
  assert.equal(afterLogout.creditCards.length, 0);
  assert.equal(afterLogout.notifications.length, 0);

  // Start slow User A request then switch immediately to User B
  const reqA = store.fetchForUser({ userId: 'user-a', isAuthenticated: true, monthYear: '2026-12', force: true });
  activeFetchUser = 'user-b';
  const reqB = store.fetchForUser({ userId: 'user-b', isAuthenticated: true, monthYear: '2026-12', force: true });
  await Promise.all([reqA, reqB]);

  const snap = store.getSnapshot();
  assert.equal(snap.activeUserId, 'user-b');
  assert.equal(snap.profile?.id, 'user-b');
  assert.equal(snap.summary?.totalAvailableMoneyPaise, 3150000);
  assert.equal(snap.accounts[0].userId, 'user-b');
});

test('12. Production mobile files contain zero imports or references to previewData', () => {
  const mobileRoot = path.resolve(process.cwd(), 'src', 'mobile');
  const productionDirs = ['screens', 'components', 'context', 'utils'];
  const filesToCheck: string[] = [
    path.join(mobileRoot, 'App.tsx'),
    path.join(mobileRoot, 'services', 'mobileApi.ts'),
    path.join(mobileRoot, 'services', 'mobileFinancialService.ts'),
    path.join(mobileRoot, 'services', 'mobileFinancialStore.ts'),
  ];

  for (const dir of productionDirs) {
    const fullDir = path.join(mobileRoot, dir);
    for (const entry of fs.readdirSync(fullDir)) {
      if (entry.endsWith('.ts') || entry.endsWith('.tsx')) {
        filesToCheck.push(path.join(fullDir, entry));
      }
    }
  }

  for (const filePath of filesToCheck) {
    const content = fs.readFileSync(filePath, 'utf-8');
    assert.equal(
      content.includes('previewData'),
      false,
      `Production file ${filePath} must not reference previewData`
    );
    assert.equal(
      /PREVIEW_/i.test(content),
      false,
      `Production file ${filePath} must not reference PREVIEW_* constants`
    );
  }
});
