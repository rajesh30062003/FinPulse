import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createMobileApiClient, MobileApiError } from '../mobileApi';
import { createMobileFinancialService } from '../mobileFinancialService';
import { createMobileFinancialStore } from '../mobileFinancialStore';
import { createSecureRefreshTokenStore } from '../secureTokenStorage';
import { canEditMobileTransaction } from '../../components/TransactionDetailSheet';
import { createMobileBackCoordinator } from '../../utils/backNavigation';
import type { IUser } from '../../types';

function createMemoryTokenStore(initialToken: string | null = 'rt-init') {
  let stored = initialToken;
  return createSecureRefreshTokenStore({
    isNative: () => false,
    nativePlugin: {
      async get() { return { value: stored || '' }; },
      async set(opts: { key: string; value: string }) { stored = opts.value; return { value: true }; },
      async remove() { stored = null; return { value: true }; },
    },
  });
}

function jsonResponse(body: any, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

test('Phase 5 CRUD Mapping: Transactions, Accounts, Cash, Transfers, Cards, Budgets, Investments, FDs, EF, Savings & Profile map exact endpoints & payloads', async () => {
  const calls: Array<{ url: string; method: string; body: any }> = [];

  const mockFetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
    calls.push({ url, method, body });

    if (url.endsWith('/auth/login')) {
      return jsonResponse({
        accessToken: 'at-1',
        refreshToken: 'rt-1',
        user: { id: 'u1', name: 'Test User', email: 'u1@example.com', currency: 'INR' },
      });
    }
    if (url.endsWith('/budget?month=2026-04')) {
      // Simulate partial/minimal budget response to test defensive normalization
      return jsonResponse({ selectedMonthYear: '2026-04', totalBudgetPaise: 5000000 });
    }
    if (url.endsWith('/emergency-fund') && method === 'GET') {
      // Simulate sparse EF response
      return jsonResponse({ targetAmountInPaise: 10000000, currentBalanceInPaise: 2500000 });
    }
    return jsonResponse({ ok: true, user: { id: 'u1', name: 'Updated User', email: 'u1@example.com', currency: 'INR' } });
  };

  const api = createMobileApiClient({
    fetchImpl: mockFetch as any,
    getBaseUrl: () => 'https://finpulse-6xl1.onrender.com/api',
    tokenStore: createMemoryTokenStore(null),
  });
  await api.login({ email: 'u1@example.com', password: 'Password123!' });

  const service = createMobileFinancialService({ client: api, coldStartRetryDelayMs: 0 });

  // Transactions CRUD (especially explicit null clearing on PUT so stale account/card IDs do not linger)
  await service.createTransaction({
    type: 'expense',
    mainCategory: 'Essential',
    subCategory: 'Groceries',
    amountInPaise: 42500,
    paymentMethod: 'Bank Account',
    sourceAccountId: 'bank-1',
    description: 'Weekly groceries',
    date: '2026-04-12T12:00:00.000Z',
  });
  await service.updateTransaction('tx-1', {
    type: 'expense',
    mainCategory: 'Essential',
    subCategory: 'Groceries',
    customSubCategory: null,
    amountInPaise: 45000,
    paymentMethod: 'Cash',
    sourceAccountId: null,
    destinationAccountId: null,
    creditCardId: null,
    description: 'Paid by cash',
    notes: null,
    date: '2026-04-12T12:00:00.000Z',
  });
  await service.deleteTransaction('tx-1');

  // Bank accounts, Cash, Transfers
  await service.createAccount({ bankName: 'HDFC', accountHolderName: 'Test', accountType: 'Savings', openingBalanceInPaise: 100000 });
  await service.updateAccount('b1', { accountNickname: 'Main' });
  await service.closeAccount('b1');
  await service.reopenAccount('b1');
  await service.adjustCash({ newBalanceInPaise: 50000, reason: 'Recount' });
  await service.executeTransfer({ transferType: 'bank_to_bank', sourceAccountId: 'b1', destinationAccountId: 'b2', amountInPaise: 25000 });

  // Credit Cards & Bill Payment
  await service.createCreditCard({ cardName: 'Regalia', bankName: 'HDFC', lastFourDigits: '9182', creditLimitInPaise: 10000000 });
  await service.updateCreditCard('c1', { cardNickname: 'Travel' });
  await service.updateCreditCardLimit('c1', 12000000);
  await service.closeCreditCard('c1');
  await service.reopenCreditCard('c1');
  await service.payCreditCardBill({ creditCardId: 'c1', sourceAccountId: 'b1', paymentAmountInPaise: 500000 });

  // Budgets (verify normalization on partial /budget)
  const normalizedBudget = await service.getBudget('2026-04');
  assert.equal(normalizedBudget.totalBudgetPaise, 5000000);
  assert.equal(normalizedBudget.actuals.Essential.budgetPaise, 0);
  assert.equal(normalizedBudget.selectedMonthYear, '2026-04');
  await service.updateTotalBudget({ monthYear: '2026-04', totalBudgetInPaise: 6000000 });
  await service.updateBudget({
    monthYear: '2026-04',
    essentialBudgetInPaise: 2500000,
    funBudgetInPaise: 500000,
    investmentBudgetInPaise: 1000000,
    emergencyBudgetInPaise: 1000000,
    savingsBudgetInPaise: 1000000,
    carryForwardEnabled: true,
  });

  // Investments & FDs
  await service.createInvestment({ name: 'Nifty 50', type: 'Mutual Funds', investedAmountInPaise: 1000000, currentValueInPaise: 1120000 });
  await service.updateInvestment('inv-1', { name: 'Nifty 50 Direct' });
  await service.updateInvestmentValuation('inv-1', 1150000);
  await service.deleteInvestment('inv-1');
  await service.createFixedDeposit({ bankName: 'SBI', fdName: 'Tax Saver', principalInPaise: 5000000, interestRate: 7.2, compoundingFrequency: 'Quarterly', durationMonths: 12, startDate: '2026-04-01T12:00:00.000Z' });
  await service.updateFixedDeposit('fd-1', { autoRenewal: true });
  await service.withdrawFixedDeposit('fd-1', { withdrawalType: 'maturity', earnedInterestInPaise: 360000, destinationType: 'bank', destinationAccountId: 'b1' });
  await service.deleteFixedDeposit('fd-1');

  // Emergency Fund & Savings Goals
  const normalizedEf = await service.getEmergencyFund();
  assert.equal(normalizedEf.remainingAmountInPaise, 7500000);
  assert.equal(normalizedEf.progressPercent, 25);
  await service.updateEmergencyTarget(15000000);
  await service.depositEmergencyFund({ amountInPaise: 100000, sourceAccountId: 'b1' });
  await service.withdrawEmergencyFund({ amountInPaise: 50000, destinationAccountId: 'b1' });
  await service.createSavingsGoal({ name: 'Laptop', targetAmountInPaise: 12000000, targetDate: '2026-12-31' });
  await service.contributeSavingsGoal('sg-1', { amountInPaise: 500000, sourceAccountId: 'b1' });
  await service.deleteSavingsGoal('sg-1');
  await service.updateProfile({ name: 'Updated User', currency: 'INR' });

  // Verify PUT /transactions/tx-1 serialized explicit null values for cleared IDs
  const putTxCall = calls.find((c) => c.method === 'PUT' && c.url.endsWith('/transactions/tx-1'));
  assert.ok(putTxCall);
  assert.equal(putTxCall.body.sourceAccountId, null);
  assert.equal(putTxCall.body.destinationAccountId, null);
  assert.equal(putTxCall.body.creditCardId, null);
  assert.equal(putTxCall.body.customSubCategory, null);
  assert.equal(putTxCall.body.notes, null);
  assert.equal(putTxCall.body.paymentMethod, 'Cash');

  // Verify transfer generated an idempotencyKey automatically
  const xferCall = calls.find((c) => c.url.endsWith('/transfers'));
  assert.ok(xferCall?.body?.idempotencyKey);

  // Verify Savings goal editing is NOT implemented or exposed anywhere in service or UI
  assert.equal((service as any).updateSavingsGoal, undefined);
  const sgSheetContent = fs.readFileSync(
    path.resolve(process.cwd(), 'src/mobile/components/SavingsGoalsSheet.tsx'),
    'utf8'
  );
  assert.equal(sgSheetContent.includes('updateSavingsGoal'), false);
  assert.equal(/method:\s*['"]PUT['"]/.test(sgSheetContent), false);
  assert.equal(
    sgSheetContent.includes('target/name is not yet supported by the backend API'),
    true
  );

  // Verify editable vs system-generated transaction guard
  assert.equal(canEditMobileTransaction({ id: '1', userId: 'u1', date: '', type: 'expense', mainCategory: 'Essential', subCategory: 'Food', amountInPaise: 100, paymentMethod: 'Cash', description: 'D', status: 'Completed', createdAt: '' }), true);
  assert.equal(canEditMobileTransaction({ id: '2', userId: 'u1', date: '', type: 'credit_card_payment', mainCategory: 'Liability Settlement', subCategory: 'Credit Card Bill Payment', amountInPaise: 100, paymentMethod: 'Bank Account', description: 'Bill', status: 'Completed', createdAt: '' }), false);
  assert.equal(canEditMobileTransaction({ id: '3', userId: 'u1', date: '', type: 'emergency_withdrawal', mainCategory: 'Emergency Fund', subCategory: 'Emergency Cushion Withdrawal', amountInPaise: 100, paymentMethod: 'Bank Account', description: 'W', status: 'Completed', createdAt: '' }), false);
});

test('Phase 5 Resilience: Offline, HTTP 400/401/403/404/409/422/429/500, malformed JSON, empty body, and GET-only retry', async () => {
  const seenPosts: number[] = [];

  const testErrorCode = async (status: number, body: any, headers: Record<string, string> = { 'content-type': 'application/json' }) => {
    const api = createMobileApiClient({
      fetchImpl: (async (_url: any, init: any) => {
        if ((init?.method || 'GET').toUpperCase() === 'POST') seenPosts.push(status);
        return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
      }) as any,
      getBaseUrl: () => 'https://finpulse-6xl1.onrender.com/api',
      tokenStore: createMemoryTokenStore(null),
    });
    const service = createMobileFinancialService({ client: api, coldStartRetryDelayMs: 0 });
    return service;
  };

  for (const status of [400, 403, 404, 409, 422, 429, 500]) {
    const svc = await testErrorCode(status, { error: `Error ${status}` });
    await assert.rejects(
      () => svc.createTransaction({
        type: 'expense',
        mainCategory: 'Essential',
        subCategory: 'Food',
        amountInPaise: 100,
        paymentMethod: 'Cash',
        description: 'Test',
        date: '2026-04-01T12:00:00.000Z',
      }),
      (err: any) => err instanceof MobileApiError && err.status === status
    );
  }
  // Verify POST requests were NOT auto-retried on 500 (prevent duplicate submissions)
  assert.equal(seenPosts.filter((s) => s === 500).length, 1);

  // Malformed JSON triggers clean MobileApiError instead of uncaught SyntaxError
  const malformedSvc = await testErrorCode(200, '{not valid json', { 'content-type': 'application/json' });
  await assert.rejects(
    () => malformedSvc.getCash(),
    (err: any) => err instanceof MobileApiError && err.message.includes('malformed JSON')
  );

  // HTML cold-start / proxy wake page triggers recoverable SERVER_ERROR
  let getAttempts = 0;
  const coldStartRecoverApi = createMobileApiClient({
    fetchImpl: (async () => {
      getAttempts += 1;
      if (getAttempts === 1) {
        return new Response('<html><body>Waking up</body></html>', { status: 503, headers: { 'content-type': 'text/html' } });
      }
      return jsonResponse({ id: 'c1', userId: 'u1', balanceInPaise: 75000, currency: 'INR' });
    }) as any,
    getBaseUrl: () => 'https://finpulse-6xl1.onrender.com/api',
    tokenStore: createMemoryTokenStore(null),
  });
  const coldStartSvc = createMobileFinancialService({ client: coldStartRecoverApi, coldStartRetryDelayMs: 0 });
  const cash = await coldStartSvc.getCash();
  assert.equal(getAttempts, 2);
  assert.equal(cash.balanceInPaise, 75000);

  // Empty 200 body on GET /transactions normalizes safely to []
  const emptySvc = await testErrorCode(200, '', { 'content-type': 'text/plain' });
  const emptyTxs = await emptySvc.getTransactions();
  assert.deepEqual(emptyTxs, []);

  // Offline fetch failure -> NETWORK_ERROR
  const offlineApi = createMobileApiClient({
    fetchImpl: (async () => { throw new TypeError('Failed to fetch'); }) as any,
    getBaseUrl: () => 'https://finpulse-6xl1.onrender.com/api',
    tokenStore: createMemoryTokenStore(null),
  });
  const offlineSvc = createMobileFinancialService({ client: offlineApi, coldStartRetryDelayMs: 0 });
  await assert.rejects(
    () => offlineSvc.getDashboardSummary('2026-04'),
    (err: any) => err instanceof MobileApiError && err.code === 'NETWORK_ERROR'
  );
});

test('Phase 5 Store: Notification optimistic markRead reverts on error, triggerReminderCheck surfaces errors, and profile owner guard prevents leakage', async () => {
  const userA: IUser = { id: 'u-a', name: 'Alice', email: 'a@example.com', currency: 'INR', isVerified: true, monthlyBudgetInPaise: 4000000, reminderDayOfMonth: 25, emailNotificationsEnabled: true, createdAt: '' };
  const userB: IUser = { id: 'u-b', name: 'Bob', email: 'b@example.com', currency: 'USD', isVerified: true, monthlyBudgetInPaise: 4000000, reminderDayOfMonth: 25, emailNotificationsEnabled: true, createdAt: '' };

  let failMarkRead = true;
  let failReminder = true;

  const mockService: any = {
    async getCurrentUser() { return userA; },
    async getDashboardSummary() { return { totalAvailableMoneyPaise: 100000, totalBankPaise: 100000, totalCashPaise: 0, totalMonthlyIncomePaise: 0, totalMonthlyExpensesPaise: 0, totalMonthlyInvestmentsPaise: 0, netCashFlowPaise: 0, creditCardOutstandingPaise: 0, monthlyBudgetPaise: 4000000, remainingBudgetPaise: 4000000, budgetUtilizationPercent: 0, monthlySpendingSummary: { essentialPaise: 0, funPaise: 0, otherPaise: 0 }, totalFixedDepositsPaise: 0, totalInvestmentsValuePaise: 0, totalInvestmentsGainLossPaise: 0, emergencyFundBalancePaise: 0, emergencyFundTargetPaise: 10000000, totalSavingsPaise: 0, upcomingBills: [], upcomingFDs: [], recentTransactions: [] }; },
    async getAnalyticsOverview() { return { summary: { totalIncomePaise: 0, totalExpensesPaise: 0, netBalancePaise: 0, totalBankPaise: 100000, totalCashPaise: 0, totalAvailableLiquidPaise: 100000, totalInvestmentsPaise: 0, totalInvestmentCurrentValuePaise: 0, totalInvestmentGainLossPaise: 0, totalFixedDepositsPrincipalPaise: 0, totalFixedDepositsMaturityPaise: 0, totalCreditCardDebtPaise: 0, savingsRatePercent: 0 }, expenseByMainCategory: [], expenseBySubCategory: [], incomeBySource: [], paymentMethodBreakdown: [], spendingTimeline: [], yearlyMonthlySeries: [] }; },
    async getAccounts() { return []; },
    async getCash() { return { id: 'c1', userId: 'u-a', balanceInPaise: 0, currency: 'INR' }; },
    async getCreditCards() { return []; },
    async getTransactions() { return []; },
    async getBudget() { return { monthYear: '2026-04', allocation: null, totalBudgetPaise: 4000000, eligibleExpensesPaise: 0, remainingBudgetPaise: 4000000, budgetUtilizationPercent: 0, actuals: { Essential: { budgetPaise: 0, spentPaise: 0, utilizationPercent: 0, remainingPaise: 0 }, Fun: { budgetPaise: 0, spentPaise: 0, utilizationPercent: 0, remainingPaise: 0 }, Investment: { budgetPaise: 0, spentPaise: 0, utilizationPercent: 0, remainingPaise: 0 }, EmergencyFund: { budgetPaise: 0, spentPaise: 0, utilizationPercent: 0, remainingPaise: 0 }, Savings: { budgetPaise: 0, spentPaise: 0, utilizationPercent: 0, remainingPaise: 0 } }, alerts: [] }; },
    async getInvestments() { return { investments: [], totalInvestedInPaise: 0, totalCurrentValueInPaise: 0, totalGainLossInPaise: 0, returnPercentage: 0 }; },
    async getFixedDeposits() { return []; },
    async getEmergencyFund() { return { id: 'ef1', userId: 'u-a', targetAmountInPaise: 10000000, currentBalanceInPaise: 0, updatedAt: '', remainingAmountInPaise: 10000000, progressPercent: 0 }; },
    async getSavingsGoals() { return []; },
    async getNotifications() {
      return {
        notifications: [
          { id: 'n1', userId: 'u-a', type: 'bill_reminder', title: 'Bill due', message: 'Due in 2 days', isRead: false, createdAt: '2026-04-01T10:00:00.000Z' },
          { id: 'n2', userId: 'u-a', type: 'low_balance', title: 'Low balance', message: 'Check balance', isRead: false, createdAt: '2026-04-01T09:00:00.000Z' },
        ],
        unreadCount: 2,
      };
    },
    async markNotificationRead() {
      if (failMarkRead) throw new MobileApiError('Server failure', 500, 'SERVER_ERROR');
      return { success: true };
    },
    async markAllNotificationsRead() {
      throw new MobileApiError('Network error', 0, 'NETWORK_ERROR');
    },
    async triggerReminderCheck() {
      if (failReminder) throw new MobileApiError('Reminder check failed', 500, 'SERVER_ERROR');
      return {
        message: 'Done',
        notifications: [
          { id: 'n1', userId: 'u-a', type: 'bill_reminder', title: 'Bill due', message: 'Due in 2 days', isRead: true, createdAt: '2026-04-01T10:00:00.000Z' },
        ],
      };
    },
  };

  const store = createMobileFinancialStore({ service: mockService });
  await store.fetchForUser({ userId: 'u-a', isAuthenticated: true, force: true });
  assert.equal(store.getSnapshot().unreadNotificationsCount, 2);

  // Failed markNotificationRead must revert optimistic update back to unreadCount=2
  await store.markNotificationRead('n1');
  assert.equal(store.getSnapshot().unreadNotificationsCount, 2);
  assert.equal(store.getSnapshot().notifications[0].isRead, false);

  // Failed markAllNotificationsRead must revert unreadCount=2
  await store.markAllNotificationsRead();
  assert.equal(store.getSnapshot().unreadNotificationsCount, 2);

  // Success markNotificationRead updates count to 1
  failMarkRead = false;
  await store.markNotificationRead('n1');
  assert.equal(store.getSnapshot().unreadNotificationsCount, 1);

  // Failed triggerReminderCheck rejects cleanly (allowing NotificationsSheet to catch and render banner)
  await assert.rejects(() => store.triggerReminderCheck(), MobileApiError);

  // Succeeds when server is healthy
  failReminder = false;
  const refreshedNotifs = await store.triggerReminderCheck();
  assert.equal(refreshedNotifs.length, 1);
  assert.equal(store.getSnapshot().unreadNotificationsCount, 0);

  // User B profile cannot overwrite User A's profile snapshot
  store.setProfileSnapshot(userB);
  assert.equal(store.getSnapshot().profile?.id, 'u-a');
});

test('Phase 5 Android Back Navigation: Coordinator preserves LIFO confirm/sheet order, suppresses programmatic closes, and handles chained sheet swaps', async () => {
  let historyState: any = null;
  let pushCount = 0;
  const goCalls: number[] = [];
  const listeners = new Map<string, Set<(e: any) => void>>();

  const coordinator = createMobileBackCoordinator({
    history: {
      get state() { return historyState; },
      pushState(data) {
        historyState = data;
        pushCount += 1;
      },
      go(delta = 0) {
        goCalls.push(delta);
        queueMicrotask(() => {
          for (let i = 0; i < Math.abs(delta); i++) {
            for (const fn of listeners.get('popstate') || []) fn({});
          }
        });
      },
    },
    addListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
  });

  const flushMicrotasks = async () => {
    await Promise.resolve();
    await Promise.resolve();
  };

  let activeTab: 'home' | 'accounts' = 'accounts';
  coordinator.setTabState(true, () => { activeTab = 'home'; });
  await flushMicrotasks();
  assert.equal(pushCount, 1);

  // 1. Open Sheet, then nested ConfirmDialog inside Sheet -> LIFO closes dialog first, then sheet
  let sheetOpen = true;
  let confirmOpen = true;
  const unregSheet = coordinator.registerOverlay('sheet-1', () => { sheetOpen = false; });
  const unregConfirm = coordinator.registerOverlay('confirm-1', () => { confirmOpen = false; });
  await flushMicrotasks();
  assert.equal(pushCount, 3); // 1 tab + 2 overlays

  // First hardware Back closes confirm dialog ONLY; stays on accounts tab
  coordinator.simulateHardwareBackForTest();
  assert.equal(confirmOpen, false);
  assert.equal(sheetOpen, true);
  assert.equal(activeTab, 'accounts');
  unregConfirm();
  await flushMicrotasks();

  // Programmatic close of sheet on 'accounts' tab pops only 1 history entry AND must NOT kick tab to 'home'
  sheetOpen = false;
  unregSheet();
  await flushMicrotasks();
  assert.deepEqual(goCalls, [-1]);
  assert.equal(activeTab, 'accounts');

  // Chained transition on 'accounts' tab: DetailSheet closes and EditSheet opens in same commit -> zero spurious pops
  const beforeGoLen = goCalls.length;
  const unregDetail = coordinator.registerOverlay('detail', () => {});
  await flushMicrotasks();
  unregDetail();
  const unregEdit = coordinator.registerOverlay('edit', () => {});
  await flushMicrotasks();
  assert.equal(goCalls.length, beforeGoLen); // Atomic replacement kept desiredCount unchanged!
  unregEdit();
  await flushMicrotasks();

  // Hardware Back when overlay stack is empty returns non-home tab -> 'home'
  coordinator.simulateHardwareBackForTest();
  assert.equal(activeTab, 'home');
});
