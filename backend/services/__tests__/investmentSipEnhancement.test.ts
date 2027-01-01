import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import jwt from 'jsonwebtoken';
import type { FinancialMongoTestStore } from '../../db.js';
import type { BackupCollectionsDump } from '../backupService.js';

const ISOLATED_TEST_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'finpulse-sip-test-'));
const BACKUP_DIR_CANDIDATE = 'e:\\TestFolder\\FinPulse-backups';

const PREV_ENV = {
  NODE_ENV: process.env.NODE_ENV,
  FINPULSE_DATA_DIR: process.env.FINPULSE_DATA_DIR,
  FINPULSE_SKIP_AUTOSTART: process.env.FINPULSE_SKIP_AUTOSTART,
  FINPULSE_DISABLE_SCHEDULER: process.env.FINPULSE_DISABLE_SCHEDULER,
  JWT_SECRET: process.env.JWT_SECRET,
  JWT_REFRESH_SECRET: process.env.JWT_REFRESH_SECRET,
};

process.env.NODE_ENV = 'test';
process.env.FINPULSE_DATA_DIR = ISOLATED_TEST_DIR;
process.env.FINPULSE_SKIP_AUTOSTART = 'true';
process.env.FINPULSE_DISABLE_SCHEDULER = 'true';
process.env.JWT_SECRET = 'finpulse-sip-test-jwt-secret-0123456789abcdef';
process.env.JWT_REFRESH_SECRET = 'finpulse-sip-test-refresh-secret-0123456789abcdef';

const dbMod = await import('../../db.js');
const serverMod = await import('../../server.standalone.js');
const secMod = await import('../../services/securityConfig.js');
const sipUtils = await import('../../utils/investmentSipUtils.js');
const schedulerMod = await import('../scheduler.js');
const backupMod = await import('../backupService.js');

function createSeededStore(): FinancialMongoTestStore {
  const now = '2026-06-01T10:00:00.000Z';
  return {
    users: [
      {
        id: 'user-sip-a',
        name: 'Investor Alpha',
        email: 'alpha@finpulse.test',
        passwordHash: 'hash-a',
        role: 'user',
        isVerified: true,
        currency: 'INR',
        monthlyBudgetInPaise: 5000000,
        reminderDayOfMonth: 5,
        emailNotificationsEnabled: true,
        createdAt: now,
      },
      {
        id: 'user-sip-b',
        name: 'Investor Beta',
        email: 'beta@finpulse.test',
        passwordHash: 'hash-b',
        role: 'user',
        isVerified: true,
        currency: 'INR',
        monthlyBudgetInPaise: 4000000,
        reminderDayOfMonth: 10,
        emailNotificationsEnabled: true,
        createdAt: now,
      },
    ],
    bankAccounts: [
      {
        id: 'bank-a-1',
        userId: 'user-sip-a',
        bankName: 'HDFC Bank',
        accountHolderName: 'Investor Alpha',
        accountType: 'Salary',
        accountNickname: 'Primary Salary',
        accountNumberMasked: '**** 1234',
        balanceInPaise: 10000000,
        openingBalanceInPaise: 10000000,
        isActive: true,
        status: 'Active',
        createdAt: now,
      },
      {
        id: 'bank-b-1',
        userId: 'user-sip-b',
        bankName: 'ICICI Bank',
        accountHolderName: 'Investor Beta',
        accountType: 'Savings',
        accountNickname: 'Beta Savings',
        accountNumberMasked: '**** 5678',
        balanceInPaise: 5000000,
        openingBalanceInPaise: 5000000,
        isActive: true,
        status: 'Active',
        createdAt: now,
      },
    ],
    cashWallets: [
      {
        id: 'cash-a-1',
        userId: 'user-sip-a',
        balanceInPaise: 2500000,
        updatedAt: now,
      },
      {
        id: 'cash-b-1',
        userId: 'user-sip-b',
        balanceInPaise: 500000,
        updatedAt: now,
      },
    ],
    creditCards: [
      {
        id: 'card-a-1',
        userId: 'user-sip-a',
        cardName: 'Regalia Gold',
        bankName: 'HDFC',
        cardNickname: 'Regalia Gold',
        lastFourDigits: '4321',
        creditLimitInPaise: 20000000,
        availableCreditInPaise: 19000000,
        outstandingBalanceInPaise: 1000000,
        statementDay: 15,
        dueDay: 5,
        billingCycle: '15th to 14th',
        isActive: true,
        status: 'Active',
      },
      {
        id: 'card-a-2',
        userId: 'user-sip-a',
        cardName: 'Amazon Pay',
        bankName: 'ICICI',
        cardNickname: 'Amazon Pay',
        lastFourDigits: '8765',
        creditLimitInPaise: 10000000,
        availableCreditInPaise: 10000000,
        outstandingBalanceInPaise: 0,
        statementDay: 20,
        dueDay: 8,
        billingCycle: '20th to 19th',
        isActive: true,
        status: 'Active',
      },
      {
        id: 'card-a-inactive',
        userId: 'user-sip-a',
        cardName: 'Closed Card',
        bankName: 'Axis',
        cardNickname: 'Closed Card',
        lastFourDigits: '0000',
        creditLimitInPaise: 5000000,
        availableCreditInPaise: 5000000,
        outstandingBalanceInPaise: 0,
        statementDay: 10,
        dueDay: 1,
        billingCycle: '10th to 9th',
        isActive: false,
        status: 'Closed',
      },
    ],
    transactions: [],
    budgetAllocations: [],
    investments: [
      {
        id: 'inv-legacy-a',
        userId: 'user-sip-a',
        name: 'Legacy Equity Fund',
        type: 'Mutual Funds',
        investedAmountInPaise: 5000000,
        currentValueInPaise: 5600000,
        investmentDate: '2025-01-15T00:00:00.000Z',
        riskLevel: 'Moderate Risk',
        notes: 'Pre-SIP legacy record without extended metadata',
      },
    ],
    fixedDeposits: [],
    emergencyFunds: [
      { id: 'ef-a-1', userId: 'user-sip-a', targetAmountInPaise: 10000000, currentBalanceInPaise: 0, updatedAt: now },
      { id: 'ef-b-1', userId: 'user-sip-b', targetAmountInPaise: 5000000, currentBalanceInPaise: 0, updatedAt: now },
    ],
    savingsGoals: [],
    notifications: [],
  };
}

let store: FinancialMongoTestStore = createSeededStore();
dbMod.setMongoConnectionStateForTest(true);
dbMod.setMongoTestHarnessForTest({ authoritativeReady: true, financialStore: store });

const app = await serverMod.createStandaloneApp();
let server: Server;
let baseUrl = '';

await new Promise<void>((resolve) => {
  server = app.listen(0, '127.0.0.1', () => {
    const addr = server.address();
    if (addr && typeof addr === 'object') {
      baseUrl = `http://127.0.0.1:${addr.port}`;
    }
    resolve();
  });
});

function signToken(userId: string, email: string): string {
  const { jwtSecret } = secMod.resolveJwtSecrets(process.env);
  return jwt.sign({ id: userId, email, role: 'user' }, jwtSecret, { expiresIn: '1h' });
}

const TOKEN_A = signToken('user-sip-a', 'alpha@finpulse.test');
const TOKEN_B = signToken('user-sip-b', 'beta@finpulse.test');

async function apiFetch(pathname: string, options: { method?: string; token?: string | null; body?: unknown } = {}) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (options.token !== null) {
    headers.authorization = `Bearer ${options.token || TOKEN_A}`;
  }
  const res = await fetch(`${baseUrl}${pathname}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

beforeEach(() => {
  store = createSeededStore();
  dbMod.setMongoConnectionStateForTest(true);
  dbMod.setMongoTestHarnessForTest({ authoritativeReady: true, financialStore: store });
});

after(async () => {
  await new Promise<void>((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  });
  dbMod.setMongoTestHarnessForTest(null);
  process.env.NODE_ENV = PREV_ENV.NODE_ENV;
  process.env.FINPULSE_DATA_DIR = PREV_ENV.FINPULSE_DATA_DIR;
  process.env.FINPULSE_SKIP_AUTOSTART = PREV_ENV.FINPULSE_SKIP_AUTOSTART;
  process.env.FINPULSE_DISABLE_SCHEDULER = PREV_ENV.FINPULSE_DISABLE_SCHEDULER;
  process.env.JWT_SECRET = PREV_ENV.JWT_SECRET;
  process.env.JWT_REFRESH_SECRET = PREV_ENV.JWT_REFRESH_SECRET;
  fs.rmSync(ISOLATED_TEST_DIR, { recursive: true, force: true });
});

// 1 & 3. Credit-card investment contribution + accurate liability + not classified as monthly expense
test('Credit-card investment contribution records card metadata, updates card liability accurately, and is excluded from monthly expenses', async () => {
  const txRes = await apiFetch('/api/transactions', {
    method: 'POST',
    body: {
      type: 'investment_deposit',
      mainCategory: 'Investment',
      subCategory: 'Nifty 50 Index Fund',
      amountInPaise: 500000, // ₹5,000
      paymentMethod: 'Credit Card',
      creditCardId: 'card-a-1',
      date: new Date().toISOString().slice(0, 10),
      description: 'Monthly SIP via credit card',
      notes: 'CC-SIP-001',
    },
  });
  assert.equal(txRes.status, 201);
  assert.equal(txRes.json.type, 'investment_deposit');
  assert.equal(txRes.json.paymentMethod, 'Credit Card');
  assert.equal(txRes.json.creditCardId, 'card-a-1');
  assert.equal(txRes.json.notes, 'CC-SIP-001');

  const cardAfter = store.creditCards!.find((c) => c.id === 'card-a-1')!;
  assert.equal(cardAfter.outstandingBalanceInPaise, 1500000);
  assert.equal(cardAfter.availableCreditInPaise, 18500000);

  // Inactive credit card must be rejected safely
  const badCardRes = await apiFetch('/api/transactions', {
    method: 'POST',
    body: {
      type: 'investment_deposit',
      mainCategory: 'Investment',
      subCategory: 'Blocked Test',
      amountInPaise: 100000,
      paymentMethod: 'Credit Card',
      creditCardId: 'card-a-inactive',
      date: new Date().toISOString().slice(0, 10),
      description: 'Should fail on inactive card',
    },
  });
  assert.equal(badCardRes.status, 400);

  // Dashboard & Analytics must NOT count investment contribution as ordinary monthly expense
  const dashRes = await apiFetch('/api/dashboard/summary');
  assert.equal(dashRes.status, 200);
  assert.equal(dashRes.json.totalMonthlyExpensesPaise, 0);
  assert.equal(dashRes.json.totalCCOutstandingPaise, 1500000);
  assert.equal(dashRes.json.totalMonthlyInvestmentDepositsPaise, 500000);

  const analyticsRes = await apiFetch('/api/analytics/overview?period=monthly');
  assert.equal(analyticsRes.status, 200);
  assert.equal(analyticsRes.json.summary.totalExpensePaise, 0);
  assert.equal(analyticsRes.json.summary.investmentDepositPaise, 500000);
  assert.equal(analyticsRes.json.creditCardAnalytics.totalOutstandingPaise, 1500000);

  // Deleting the credit-card investment transaction must cleanly reverse card liability
  const delRes = await apiFetch(`/api/transactions/${txRes.json.id}`, {
    method: 'DELETE',
  });
  assert.equal(delRes.status, 200);
  const cardReverted = store.creditCards!.find((c) => c.id === 'card-a-1')!;
  assert.equal(cardReverted.outstandingBalanceInPaise, 1000000);
  assert.equal(cardReverted.availableCreditInPaise, 19000000);
});

// 2 & 3. Bank Account and Cash investment contributions
test('Bank Account and Cash investment contributions update balances and card liability correctly across Pay Now', async () => {
  const createRes = await apiFetch('/api/investments', {
    method: 'POST',
    body: {
      name: 'Parag Parikh Flexi Cap',
      type: 'Mutual Funds',
      riskLevel: 'Moderate Risk',
      isRecurring: true,
      frequency: 'Monthly',
      startDate: '2026-06-01',
      contributionAmountInPaise: 1000000,
      contributionDurationMonths: 24,
      holdingDurationMonths: 12,
      paymentDayOfMonth: 5,
      defaultPaymentMethod: 'Bank Account',
      defaultSourceAccountId: 'bank-a-1',
      notificationsEnabled: false,
      recordInitialPayment: false,
    },
  });
  assert.equal(createRes.status, 201);
  const invId = createRes.json.id;

  // Pay 2026-06 via Bank Account
  const payBank = await apiFetch(`/api/investments/${invId}/pay`, {
    method: 'POST',
    body: {
      periodKey: '2026-06',
      amountInPaise: 1000000,
      paymentMethod: 'Bank Account',
      sourceAccountId: 'bank-a-1',
      paymentDate: '2026-06-05',
      reference: 'NEFT-JUN',
    },
  });
  assert.equal(payBank.status, 201);
  assert.equal(store.bankAccounts!.find((b) => b.id === 'bank-a-1')!.balanceInPaise, 9000000);

  // Pay 2026-07 via Cash
  const payCash = await apiFetch(`/api/investments/${invId}/pay`, {
    method: 'POST',
    body: {
      periodKey: '2026-07',
      amountInPaise: 1000000,
      paymentMethod: 'Cash',
      paymentDate: '2026-07-05',
      reference: 'CASH-JUL',
    },
  });
  assert.equal(payCash.status, 201);
  assert.equal(store.cashWallets!.find((w) => w.userId === 'user-sip-a')!.balanceInPaise, 1500000);

  // Pay 2026-08 via Credit Card
  const payCard = await apiFetch(`/api/investments/${invId}/pay`, {
    method: 'POST',
    body: {
      periodKey: '2026-08',
      amountInPaise: 1000000,
      paymentMethod: 'Credit Card',
      creditCardId: 'card-a-1',
      paymentDate: '2026-08-05',
      reference: 'CARD-AUG',
    },
  });
  assert.equal(payCard.status, 201);
  const card = store.creditCards!.find((c) => c.id === 'card-a-1')!;
  assert.equal(card.outstandingBalanceInPaise, 2000000);
  assert.equal(card.availableCreditInPaise, 18000000);
  assert.equal(payCard.json.investment.investedAmountInPaise, 4000000);
});

// 4 & 5. Recurring SIP date calculations, 10+20=30yr lifecycle, month-end & leap-year clamping
test('SIP engine computes 10+20=30 year lifecycle, quarterly/half-yearly/yearly intervals, month-end clamping, and leap-year dates', () => {
  const lifecycle = sipUtils.computeInvestmentDates({
    startDate: '2026-01-15',
    contributionDurationMonths: 120,
    holdingDurationMonths: 240,
  });
  assert.equal(lifecycle.totalLifecycleMonths, 360);
  assert.equal(lifecycle.contributionEndDate, '2036-01-15');
  assert.equal(lifecycle.maturityDate, '2056-01-15');

  assert.equal(sipUtils.addMonthsClamped('2025-01-31', 1, 31), '2025-02-28');
  assert.equal(sipUtils.addMonthsClamped('2024-01-31', 1, 31), '2024-02-29');
  assert.equal(sipUtils.addMonthsClamped('2025-01-31', 2, 31), '2025-03-31');
  assert.equal(sipUtils.addMonthsClamped('2025-01-31', 3, 31), '2025-04-30');

  assert.equal(sipUtils.addMonthsClamped('2024-02-29', 12), '2025-02-28');
  assert.equal(sipUtils.addMonthsClamped('2024-02-29', 48), '2028-02-29');

  const quarterly = sipUtils.buildInvestmentSchedule(
    {
      id: 'q1',
      userId: 'user-sip-a',
      name: 'Quarterly Bond',
      type: 'Bonds',
      riskLevel: 'Low Risk',
      investedAmountInPaise: 0,
      currentValueInPaise: 0,
      investmentDate: '2026-01-31',
      startDate: '2026-01-31',
      isRecurring: true,
      frequency: 'Quarterly',
      paymentDayOfMonth: 31,
      contributionAmountInPaise: 100000,
      contributionDurationMonths: 12,
      holdingDurationMonths: 0,
    },
    '2026-05-01'
  );
  assert.deepEqual(
    quarterly.schedule.map((s) => s.dueDate),
    ['2026-01-31', '2026-04-30', '2026-07-31', '2026-10-31']
  );

  const halfYearly = sipUtils.buildInvestmentSchedule(
    {
      id: 'h1',
      userId: 'user-sip-a',
      name: 'Half-Yearly Gold',
      type: 'Gold',
      riskLevel: 'Moderate Risk',
      investedAmountInPaise: 0,
      currentValueInPaise: 0,
      investmentDate: '2024-02-29',
      startDate: '2024-02-29',
      isRecurring: true,
      frequency: 'Half-Yearly',
      paymentDayOfMonth: 29,
      contributionAmountInPaise: 100000,
      contributionDurationMonths: 24,
      holdingDurationMonths: 12,
    },
    '2024-03-01'
  );
  assert.deepEqual(
    halfYearly.schedule.map((s) => s.dueDate),
    ['2024-02-29', '2024-08-29', '2025-02-28', '2025-08-29']
  );
});

// 6 & 7. Payment date and default payment method updates NEVER overwrite historical payment records
test('Changing payment date or future default payment method preserves historical contribution records verbatim', async () => {
  const createRes = await apiFetch('/api/investments', {
    method: 'POST',
    body: {
      name: 'Midcap Opportunities',
      type: 'Mutual Funds',
      riskLevel: 'High Risk',
      isRecurring: true,
      frequency: 'Monthly',
      startDate: '2026-04-01',
      contributionAmountInPaise: 250000,
      contributionDurationMonths: 12,
      paymentDayOfMonth: 5,
      paymentMethod: 'Bank Account',
      sourceAccountId: 'bank-a-1',
      defaultPaymentMethod: 'Bank Account',
      defaultSourceAccountId: 'bank-a-1',
      reference: 'INIT-APR',
      recordInitialPayment: true,
    },
  });
  assert.equal(createRes.status, 201);
  const invId = createRes.json.id;
  const originalContribSnapshot = structuredClone(createRes.json.contributions[0]);

  // Pay May using Credit Card 2 and also set Credit Card 2 as the new future default payment method
  const payMay = await apiFetch(`/api/investments/${invId}/pay`, {
    method: 'POST',
    body: {
      periodKey: '2026-05',
      amountInPaise: 250000,
      paymentMethod: 'Credit Card',
      creditCardId: 'card-a-2',
      paymentDate: '2026-05-05',
      reference: 'MAY-CC2',
      updateDefaultPaymentMethod: true,
    },
  });
  assert.equal(payMay.status, 201);

  // Change recurring payment day from 5 -> 20 via PUT
  const updRes = await apiFetch(`/api/investments/${invId}`, {
    method: 'PUT',
    body: {
      paymentDayOfMonth: 20,
      contributionAmountInPaise: 300000,
    },
  });
  assert.equal(updRes.status, 200);
  const updatedInv = updRes.json;
  assert.equal(updatedInv.paymentDayOfMonth, 20);
  assert.equal(updatedInv.defaultPaymentMethod, 'Credit Card');
  assert.equal(updatedInv.defaultCreditCardId, 'card-a-2');

  // Historical April & May contributions remain completely untouched
  assert.deepEqual(updatedInv.contributions[0], originalContribSnapshot);
  assert.equal(updatedInv.contributions[1].creditCardId, 'card-a-2');
  assert.equal(updatedInv.contributions[1].paidAmountInPaise, 250000);
  assert.equal(updatedInv.contributions[1].paidDate?.slice(0, 10), '2026-05-05');
});

// 8. Duplicate contribution prevention + idempotency + explicit allowDuplicatePeriod
test('Prevents duplicate contribution for same period, honors idempotencyKey, and allows explicit separate extra payment', async () => {
  const createRes = await apiFetch('/api/investments', {
    method: 'POST',
    body: {
      name: 'ELSS Tax Saver',
      type: 'Mutual Funds',
      riskLevel: 'High Risk',
      isRecurring: true,
      frequency: 'Monthly',
      startDate: '2026-06-01',
      investedAmountInPaise: 400000,
      contributionAmountInPaise: 400000,
      contributionDurationMonths: 12,
      paymentDayOfMonth: 10,
      defaultPaymentMethod: 'Cash',
      recordInitialPayment: false,
    },
  });
  assert.equal(createRes.status, 201);
  const invId = createRes.json.id;

  const first = await apiFetch(`/api/investments/${invId}/pay`, {
    method: 'POST',
    body: {
      periodKey: '2026-06',
      paymentMethod: 'Cash',
      idempotencyKey: 'idem-elss-2026-06',
    },
  });
  assert.equal(first.status, 201);
  assert.equal(store.cashWallets!.find((w) => w.userId === 'user-sip-a')!.balanceInPaise, 2100000);

  // Same idempotencyKey rejects duplicate execution cleanly without double deducting Cash
  const retryIdem = await apiFetch(`/api/investments/${invId}/pay`, {
    method: 'POST',
    body: {
      periodKey: '2026-06',
      paymentMethod: 'Cash',
      idempotencyKey: 'idem-elss-2026-06',
    },
  });
  assert.equal(retryIdem.status, 409);
  assert.equal(retryIdem.json.code, 'DUPLICATE_IDEMPOTENCY_KEY');
  assert.equal(store.cashWallets!.find((w) => w.userId === 'user-sip-a')!.balanceInPaise, 2100000);

  // Different request without allowDuplicatePeriod rejects with 409 Conflict
  const dupReject = await apiFetch(`/api/investments/${invId}/pay`, {
    method: 'POST',
    body: {
      periodKey: '2026-06',
      paymentMethod: 'Cash',
    },
  });
  assert.equal(dupReject.status, 409);

  // Explicit allowDuplicatePeriod records separate top-up transaction cleanly
  const topUp = await apiFetch(`/api/investments/${invId}/pay`, {
    method: 'POST',
    body: {
      periodKey: '2026-06',
      amountInPaise: 100000,
      paymentMethod: 'Cash',
      allowDuplicatePeriod: true,
      reference: 'TOPUP-JUN',
    },
  });
  assert.equal(topUp.status, 201);
  assert.equal(store.cashWallets!.find((w) => w.userId === 'user-sip-a')!.balanceInPaise, 2000000);
});

// 9 & 10. Manual payments without notifications + skip/defer + notification scheduling/dismiss/remind-later
test('Supports skip/defer, manual payments with notifications disabled, and SIP notifications without auto-paying on dismiss/snooze', async () => {
  const todayCal = new Date().toISOString().slice(0, 10);
  const currentPeriod = todayCal.slice(0, 7);
  const todayDay = Number(todayCal.slice(8, 10));

  const sipEnabled = await apiFetch('/api/investments', {
    method: 'POST',
    body: {
      name: 'Alerted SIP',
      type: 'Mutual Funds',
      riskLevel: 'Moderate Risk',
      isRecurring: true,
      frequency: 'Monthly',
      startDate: todayCal,
      contributionAmountInPaise: 200000,
      contributionDurationMonths: 6,
      paymentDayOfMonth: todayDay,
      defaultPaymentMethod: 'Bank Account',
      defaultSourceAccountId: 'bank-a-1',
      notificationsEnabled: true,
      reminderDaysBefore: 3,
      recordInitialPayment: false,
    },
  });
  assert.equal(sipEnabled.status, 201);
  const sipAId = sipEnabled.json.id;

  const sipMuted = await apiFetch('/api/investments', {
    method: 'POST',
    body: {
      name: 'Silent SIP',
      type: 'Stocks',
      riskLevel: 'High Risk',
      isRecurring: true,
      frequency: 'Monthly',
      startDate: todayCal,
      contributionAmountInPaise: 150000,
      contributionDurationMonths: 6,
      paymentDayOfMonth: todayDay,
      defaultPaymentMethod: 'Cash',
      notificationsEnabled: false,
      recordInitialPayment: false,
    },
  });
  assert.equal(sipMuted.status, 201);
  const sipBId = sipMuted.json.id;

  // Run scheduler checks -> generates 1 notification for sipA only, and prevents duplicates on second run
  await schedulerMod.SchedulerService.runChecks();
  await schedulerMod.SchedulerService.runChecks();
  const sipAlerts = store.notifications!.filter((n) => n.userId === 'user-sip-a' && n.type === 'investment_sip');
  assert.equal(sipAlerts.length, 1);
  assert.equal(sipAlerts[0].metadata?.investmentId, sipAId);

  // Remind-later on notification must snooze without marking contribution paid
  const remindRes = await apiFetch(`/api/notifications/${sipAlerts[0].id}/remind-later`, {
    method: 'POST',
    body: { hours: 24 },
  });
  assert.equal(remindRes.status, 200);
  const invAAfterRemind = store.investments!.find((i) => i.id === sipAId)!;
  assert.equal((invAAfterRemind.contributions || []).length, 0);
  assert.ok(invAAfterRemind.snoozedUntil);

  // Dismiss notification must also NEVER mark paid
  const dismissRes = await apiFetch(`/api/notifications/${sipAlerts[0].id}/dismiss`, {
    method: 'POST',
    body: { periodKey: currentPeriod },
  });
  assert.equal(dismissRes.status, 200);
  const invAAfterDismiss = store.investments!.find((i) => i.id === sipAId)!;
  assert.equal((invAAfterDismiss.contributions || []).length, 0);
  assert.ok(invAAfterDismiss.dismissedPeriods!.includes(currentPeriod));

  const toggleRes = await apiFetch(`/api/investments/${sipBId}/notifications`, {
    method: 'PUT',
    body: { notificationsEnabled: false, reminderDaysBefore: 2 },
  });
  assert.equal(toggleRes.status, 200);
  assert.equal(toggleRes.json.investment.notificationsEnabled, false);

  const nextMonth = sipUtils.addMonthsClamped(todayCal, 1).slice(0, 7);
  const monthAfter = sipUtils.addMonthsClamped(todayCal, 2).slice(0, 7);
  const deferRes = await apiFetch(`/api/investments/${sipBId}/skip`, {
    method: 'POST',
    body: { periodKey: currentPeriod, action: 'defer', deferredToDate: sipUtils.addMonthsClamped(todayCal, 1) },
  });
  assert.equal(deferRes.status, 200);

  const skipRes = await apiFetch(`/api/investments/${sipBId}/skip`, {
    method: 'POST',
    body: { periodKey: nextMonth, action: 'skip', notes: 'Festival month skip' },
  });
  assert.equal(skipRes.status, 200);

  const manualPay = await apiFetch(`/api/investments/${sipBId}/pay`, {
    method: 'POST',
    body: { periodKey: monthAfter, paymentMethod: 'Cash', paymentDate: todayCal },
  });
  assert.equal(manualPay.status, 201);
  assert.equal(manualPay.json.investment.sipSummary.deferredCount, 1);
  assert.equal(manualPay.json.investment.sipSummary.skippedCount, 1);
  assert.equal(manualPay.json.investment.sipSummary.paidCount, 1);
});

// 11 & 12. Contribution period completion, Holding transition, and Maturity transition
test('Transitions accurately through Contribution Completed, Holding, and Matured lifecycle phases', () => {
  const baseInv = {
    id: 'life-1',
    userId: 'user-sip-a',
    name: '30-Year Retirement SIP',
    type: 'Mutual Funds' as const,
    riskLevel: 'Moderate Risk' as const,
    investedAmountInPaise: 300000,
    currentValueInPaise: 450000,
    investmentDate: '2024-01-10',
    startDate: '2024-01-10',
    isRecurring: true,
    frequency: 'Yearly' as const,
    paymentDayOfMonth: 10,
    contributionAmountInPaise: 100000,
    contributionDurationMonths: 24,
    holdingDurationMonths: 24,
    contributions: [
      {
        id: 'c1',
        periodKey: '2024-01',
        dueDate: '2024-01-10',
        scheduledAmountInPaise: 100000,
        paidAmountInPaise: 100000,
        status: 'Paid' as const,
        paidDate: '2024-01-10',
        paymentMethod: 'Bank Account' as const,
        createdAt: '2024-01-10T00:00:00Z',
      },
      {
        id: 'c2',
        periodKey: '2025-01',
        dueDate: '2025-01-10',
        scheduledAmountInPaise: 100000,
        paidAmountInPaise: 100000,
        status: 'Paid' as const,
        paidDate: '2025-01-10',
        paymentMethod: 'Bank Account' as const,
        createdAt: '2025-01-10T00:00:00Z',
      },
    ],
  };

  const holdingView = sipUtils.buildInvestmentSchedule(baseInv, '2026-06-15');
  assert.equal(holdingView.summary.isContributionCompleted, true);
  assert.equal(holdingView.summary.lifecycleStatus, 'Holding');

  const completedNoHold = sipUtils.buildInvestmentSchedule(
    { ...baseInv, holdingDurationMonths: 0 },
    '2025-06-01'
  );
  assert.equal(completedNoHold.summary.isContributionCompleted, true);
  assert.equal(completedNoHold.summary.lifecycleStatus, 'Contribution Completed');

  const maturedView = sipUtils.buildInvestmentSchedule(baseInv, '2028-01-10');
  assert.equal(maturedView.summary.isContributionCompleted, true);
  assert.equal(maturedView.summary.lifecycleStatus, 'Matured');
});

// 13a. Existing legacy investment compatibility
test('Legacy investment records work seamlessly with SIP schedule and Pay Now without data migration loss', async () => {
  const listRes = await apiFetch('/api/investments');
  assert.equal(listRes.status, 200);
  const legacy = listRes.json.investments.find((i: any) => i.id === 'inv-legacy-a');
  assert.ok(legacy);
  assert.equal(legacy.investedAmountInPaise, 5000000);
  assert.ok(legacy.sipSummary);

  const schedRes = await apiFetch('/api/investments/inv-legacy-a/schedule');
  assert.equal(schedRes.status, 200);
  assert.ok(Array.isArray(schedRes.json.schedule));

  const payLegacy = await apiFetch('/api/investments/inv-legacy-a/pay', {
    method: 'POST',
    body: {
      periodKey: '2026-06',
      amountInPaise: 500000,
      paymentMethod: 'Credit Card',
      creditCardId: 'card-a-2',
      paymentDate: '2026-06-15',
      reference: 'LEGACY-TOPUP',
    },
  });
  assert.equal(payLegacy.status, 201);
  assert.equal(payLegacy.json.investment.investedAmountInPaise, 5500000);
  assert.equal(store.creditCards!.find((c) => c.id === 'card-a-2')!.outstandingBalanceInPaise, 500000);
});

// 13b. Encrypted backup verification and isolated restore test
test('Restores encrypted backup into isolated target cleanly and verifies pre-SIP records preserve 100% compatibility', async () => {
  const testKeyHex = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  const prevKey = process.env.BACKUP_ENCRYPTION_KEY;
  process.env.BACKUP_ENCRYPTION_KEY = testKeyHex;
  try {
    // Write isolated test ledger snapshot without touching production store
    dbMod.setMongoConnectionStateForTest(false);
    const isolatedSnapDir = path.join(ISOLATED_TEST_DIR, 'bkp-roundtrip');
    const created = await backupMod.createEncryptedBackup({
      backupDir: isolatedSnapDir,
      label: 'test-isolated',
    });
    const verified = backupMod.verifyBackupIntegrity(created.filePath, { includeCollections: true });
    assert.equal(verified.valid, true);

    let capturedCols: BackupCollectionsDump | null = null;
    await backupMod.restoreBackupToIsolatedTarget(created.filePath, {
      databaseName: 'isolated_verify_target',
      applyCollections: (cols) => {
        capturedCols = cols;
      },
    });
    assert.ok(capturedCols);

    // If the real pre-SIP encrypted backup exists outside Git, verify decrypt + SIP compatibility in isolation
    const keyFile = path.join(BACKUP_DIR_CANDIDATE, '.backup-key.hex');
    if (fs.existsSync(BACKUP_DIR_CANDIDATE) && fs.existsSync(keyFile)) {
      const files = fs
        .readdirSync(BACKUP_DIR_CANDIDATE)
        .filter((f) => f.endsWith('.bak.enc.json') && f.includes('pre-sip-enhancement'))
        .sort();
      if (files.length > 0) {
        process.env.BACKUP_ENCRYPTION_KEY = fs.readFileSync(keyFile, 'utf8').trim();
        const latestBackupPath = path.join(BACKUP_DIR_CANDIDATE, files[files.length - 1]);
        const realVerified = backupMod.verifyBackupIntegrity(latestBackupPath, {
          includeCollections: true,
          expectedCollectionKeys: backupMod.LEGACY_PRE_V32_BACKUP_COLLECTION_KEYS,
        });
        assert.equal(realVerified.valid, true);

        let restoredReal: BackupCollectionsDump | null = null;
        await backupMod.restoreBackupToIsolatedTarget(latestBackupPath, {
          databaseName: 'isolated_real_backup_verify',
          expectedCollectionKeys: backupMod.LEGACY_PRE_V32_BACKUP_COLLECTION_KEYS,
          applyCollections: (cols) => {
            restoredReal = cols;
          },
        });
        assert.ok(restoredReal);
        const cols = restoredReal as BackupCollectionsDump;
        assert.ok(cols.users.length >= 1);
        for (const inv of cols.investments) {
          const built = sipUtils.buildInvestmentSchedule(inv);
          assert.ok(built.summary);
          assert.ok(typeof built.summary.lifecycleStatus === 'string');
        }
      }
    }
  } finally {
    dbMod.setMongoConnectionStateForTest(true);
    if (prevKey === undefined) delete process.env.BACKUP_ENCRYPTION_KEY;
    else process.env.BACKUP_ENCRYPTION_KEY = prevKey;
  }
});

// 14. Authentication and cross-user data isolation
test('Enforces authentication and strict cross-user ownership isolation across all SIP & notification endpoints', async () => {
  const createRes = await apiFetch('/api/investments', {
    method: 'POST',
    body: {
      name: 'Alpha Private SIP',
      type: 'Mutual Funds',
      riskLevel: 'Moderate Risk',
      isRecurring: true,
      frequency: 'Monthly',
      startDate: '2026-06-01',
      contributionAmountInPaise: 100000,
      contributionDurationMonths: 12,
      paymentDayOfMonth: 5,
      defaultPaymentMethod: 'Bank Account',
      defaultSourceAccountId: 'bank-a-1',
      recordInitialPayment: false,
    },
  });
  const alphaInvId = createRes.json.id;

  const unauthSched = await apiFetch(`/api/investments/${alphaInvId}/schedule`, { token: null });
  assert.equal(unauthSched.status, 401);

  const bSched = await apiFetch(`/api/investments/${alphaInvId}/schedule`, { token: TOKEN_B });
  assert.equal(bSched.status, 404);

  const bPay = await apiFetch(`/api/investments/${alphaInvId}/pay`, {
    method: 'POST',
    token: TOKEN_B,
    body: { periodKey: '2026-06', paymentMethod: 'Bank Account', sourceAccountId: 'bank-b-1' },
  });
  assert.equal(bPay.status, 404);

  const bSkip = await apiFetch(`/api/investments/${alphaInvId}/skip`, {
    method: 'POST',
    token: TOKEN_B,
    body: { periodKey: '2026-06', action: 'skip' },
  });
  assert.equal(bSkip.status, 404);

  const bNotif = await apiFetch(`/api/investments/${alphaInvId}/notifications`, {
    method: 'PUT',
    token: TOKEN_B,
    body: { notificationsEnabled: false },
  });
  assert.equal(bNotif.status, 404);

  // User A cannot use User B's bank account to fund User A's investment
  const aStealBank = await apiFetch(`/api/investments/${alphaInvId}/pay`, {
    method: 'POST',
    token: TOKEN_A,
    body: { periodKey: '2026-06', paymentMethod: 'Bank Account', sourceAccountId: 'bank-b-1' },
  });
  assert.equal(aStealBank.status, 404);
});
