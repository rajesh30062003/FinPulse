import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import apiRouter from '../../../../backend/routes/api.js';
import { EmailService } from '../../../../backend/services/emailService.js';
import { getDb, deleteEmailVerification } from '../../../../backend/db.js';
import { getAnalyticsOverview } from '../../../../backend/services/analyticsService.js';
import {
  buildExpenseCategorySlices,
  buildFilteredTransactionTrend,
  buildLiveNetWorthBreakdown,
  formatAxisINR,
} from '../../utils/analyticsCharts';
import { createMobileApiClient } from '../mobileApi';
import { createSecureRefreshTokenStore } from '../secureTokenStorage';
import type { ITransaction } from '../../types';

function startTestApp() {
  const app = express();
  app.use(express.json());
  app.use('/api', apiRouter);
  return new Promise<{ server: http.Server; baseUrl: string }>((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}/api` });
    });
  });
}

test('Email OTP backend flow: register -> failure handling -> verify -> prevent reuse -> resend cooldown', async () => {
  const testEmail = `otp-test-${Date.now()}@example.com`;
  const origSend = EmailService.sendVerificationEmail;
  let capturedOtp = '';
  let sendShouldFail = false;

  (EmailService as any).sendVerificationEmail = async (u: { email: string; name: string; otp: string }) => {
    if (sendShouldFail) {
      const err: any = new Error('Simulated Brevo delivery failure');
      err.code = 'EAUTH';
      throw err;
    }
    capturedOtp = u.otp;
    return { messageId: 'test-msg-1' };
  };

  const { server, baseUrl } = await startTestApp();

  try {
    // 1. Failing email delivery must reject registration and NOT activate user
    sendShouldFail = true;
    const failRes = await fetch(`${baseUrl}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'OTP Tester',
        email: testEmail,
        password: 'Password123',
        confirmPassword: 'Password123',
      }),
    });
    assert.equal(failRes.status, 503);
    assert.equal(getDb().users.some((u) => u.email === testEmail), false);

    // 2. Successful registration sends OTP, hides OTP from response, issues no tokens yet
    sendShouldFail = false;
    const regRes = await fetch(`${baseUrl}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'OTP Tester',
        email: testEmail,
        password: 'Password123',
        confirmPassword: 'Password123',
      }),
    });
    const regBody: any = await regRes.json();
    assert.equal(regRes.status, 201);
    assert.equal(regBody.requiresVerification, true);
    assert.equal(regBody.accessToken, undefined);
    assert.equal(regBody.otp, undefined);
    assert.match(capturedOtp, /^\d{6}$/);

    // 3. Resend immediately triggers 60s cooldown (429)
    const cooldownRes = await fetch(`${baseUrl}/auth/resend-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: testEmail }),
    });
    const cooldownBody: any = await cooldownRes.json();
    assert.equal(cooldownRes.status, 429);
    assert.equal(cooldownBody.code, 'RESEND_COOLDOWN');

    // 4. Wrong OTP is rejected with remaining attempts
    const badOtp = capturedOtp === '000000' ? '111111' : '000000';
    const badVerifyRes = await fetch(`${baseUrl}/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: testEmail, otp: badOtp }),
    });
    const badVerifyBody: any = await badVerifyRes.json();
    assert.equal(badVerifyRes.status, 400);
    assert.equal(badVerifyBody.remainingAttempts, 4);

    // 5. Correct OTP verifies and issues tokens
    const okVerifyRes = await fetch(`${baseUrl}/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: testEmail, otp: capturedOtp }),
    });
    const okVerifyBody: any = await okVerifyRes.json();
    assert.equal(okVerifyRes.status, 200);
    assert.equal(okVerifyBody.success, true);
    assert.ok(okVerifyBody.accessToken);
    assert.ok(okVerifyBody.refreshToken);
    assert.equal(okVerifyBody.user.isVerified, true);

    // 6. Reusing the same OTP is rejected
    const reuseRes = await fetch(`${baseUrl}/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: testEmail, otp: capturedOtp }),
    });
    assert.equal(reuseRes.status, 409);

    // 7. Expired OTP is rejected
    const expiredEmail = `expired-${Date.now()}@example.com`;
    await fetch(`${baseUrl}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Expired Tester',
        email: expiredEmail,
        password: 'Password123',
        confirmPassword: 'Password123',
      }),
    });
    const verif = getDb().emailVerifications.find((v) => v.email === expiredEmail);
    assert.ok(verif);
    verif.expiresAt = Date.now() - 1000;
    const expRes = await fetch(`${baseUrl}/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: expiredEmail, otp: capturedOtp }),
    });
    const expBody: any = await expRes.json();
    assert.equal(expRes.status, 400);
    assert.equal(expBody.code, 'OTP_EXPIRED');

    // Cleanup test records from in-memory/local store
    await deleteEmailVerification(testEmail);
    await deleteEmailVerification(expiredEmail);
    const db = getDb();
    db.users = db.users.filter((u) => u.email !== testEmail && u.email !== expiredEmail);
    db.bankAccounts = db.bankAccounts.filter((b) => !b.accountHolderName?.includes('OTP Tester'));
  } finally {
    (EmailService as any).sendVerificationEmail = origSend;
    server.close();
  }
});

test('Mobile API client handles requiresVerification register and verifyEmail lifecycle', async () => {
  const backing = new Map<string, string>();
  const tokenStore = createSecureRefreshTokenStore({
    isNative: () => true,
    nativePlugin: {
      async get({ key }) {
        const v = backing.get(key);
        if (!v) throw new Error('Item with given key does not exist');
        return { value: v };
      },
      async set({ key, value }) {
        backing.set(key, value);
        return { value: true };
      },
      async remove({ key }) {
        backing.delete(key);
        return { value: true };
      },
    },
  });

  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith('/auth/register')) {
      return new Response(
        JSON.stringify({
          success: true,
          requiresVerification: true,
          email: 'new@example.com',
          expiresInSeconds: 300,
          cooldownSeconds: 60,
        }),
        { status: 201, headers: { 'content-type': 'application/json' } }
      );
    }
    if (url.endsWith('/auth/verify-email')) {
      return new Response(
        JSON.stringify({
          success: true,
          accessToken: 'acc-otp-1',
          refreshToken: 'ref-otp-1',
          user: { id: 'u-otp', name: 'New', email: 'new@example.com', isVerified: true },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } });
  };

  const client = createMobileApiClient({
    fetchImpl: mockFetch,
    tokenStore,
    getBaseUrl: () => 'https://finpulse-6xl1.onrender.com/api',
  });

  const reg = await client.register({
    name: 'New',
    email: 'new@example.com',
    password: 'Password123',
  });
  assert.equal(reg.requiresVerification, true);
  assert.equal(client.getAccessToken(), null);
  assert.equal(await tokenStore.getRefreshToken(), null);

  const ver = await client.verifyEmail({ email: 'new@example.com', otp: '123456' });
  assert.equal(ver.user.isVerified, true);
  assert.equal(client.getAccessToken(), 'acc-otp-1');
  assert.equal(await tokenStore.getRefreshToken(), 'ref-otp-1');
});

test('Financial chart calculations accurately group, exclude non-ordinary flows, and compute Net Worth', async () => {
  const txs: ITransaction[] = [
    {
      id: 't1',
      userId: 'u1',
      date: '2026-11-05T12:00:00.000Z',
      type: 'income',
      mainCategory: 'Essential',
      subCategory: 'Salary',
      amountInPaise: 5000000,
      paymentMethod: 'Bank Account',
      description: 'Salary',
      status: 'Completed',
      createdAt: '2026-11-05T12:00:00.000Z',
    },
    {
      id: 't2',
      userId: 'u1',
      date: '2026-11-06T12:00:00.000Z',
      type: 'expense',
      mainCategory: 'Essential',
      subCategory: 'Groceries',
      amountInPaise: 250000,
      paymentMethod: 'Bank Account',
      description: 'Groceries',
      status: 'Completed',
      createdAt: '2026-11-06T12:00:00.000Z',
    },
    {
      id: 't3',
      userId: 'u1',
      date: '2026-11-06T12:00:00.000Z',
      type: 'credit_card_payment',
      mainCategory: 'Liability Settlement',
      subCategory: 'Credit Card Bill Payment',
      amountInPaise: 1000000,
      paymentMethod: 'Bank Account',
      description: 'Card settlement (must not count as expense)',
      status: 'Completed',
      createdAt: '2026-11-06T12:00:00.000Z',
    },
    {
      id: 't4',
      userId: 'u1',
      date: '2026-11-07T12:00:00.000Z',
      type: 'expense',
      mainCategory: 'Essential',
      subCategory: 'Food',
      amountInPaise: 100000,
      paymentMethod: 'Cash',
      description: 'Reversed entry (must be excluded)',
      status: 'Reversed',
      createdAt: '2026-11-07T12:00:00.000Z',
    },
  ];

  const trend = buildFilteredTransactionTrend(txs, 'daily');
  assert.equal(trend.totalIncomePaise, 5000000);
  assert.equal(trend.totalExpensePaise, 250000);
  assert.equal(trend.netPaise, 4750000);
  assert.equal(trend.series.length, 2);
  assert.equal(trend.series[0].key, '2026-11-05');
  assert.equal(trend.series[1].key, '2026-11-06');
  assert.equal(trend.categoryBreakdown[0].name, 'Groceries');
  assert.equal(trend.categoryBreakdown[0].percentage, 100);

  const slices = buildExpenseCategorySlices(
    [
      { name: 'Food', amountInPaise: 30000, count: 1 },
      { name: 'food', amountInPaise: 20000, count: 1 },
      { name: 'Rent', amountInPaise: 50000, count: 1 },
    ],
    100000
  );
  assert.equal(slices.length, 2);
  assert.equal(slices[0].percentage, 50);
  assert.equal(slices[1].percentage, 50);

  assert.equal(formatAxisINR(0), '₹0');
  assert.equal(formatAxisINR(150000), '₹1.5L');
  assert.equal(formatAxisINR(-25000), '-₹25k');

  const nw = buildLiveNetWorthBreakdown({
    accounts: [
      {
        id: 'b1',
        userId: 'u1',
        bankName: 'HDFC',
        accountHolderName: 'A',
        accountType: 'Savings',
        accountNickname: 'Main',
        accountNumberMasked: '••1111',
        balanceInPaise: 1000000,
        openingBalanceInPaise: 0,
        isActive: true,
        createdAt: '',
      },
    ],
    cash: { id: 'c1', userId: 'u1', balanceInPaise: 200000, updatedAt: '' },
    investments: {
      investments: [],
      totalInvestedInPaise: 500000,
      totalCurrentValueInPaise: 600000,
      totalGainLossInPaise: 100000,
      returnPercentage: 20,
    },
    fixedDeposits: [
      {
        id: 'fd1',
        userId: 'u1',
        bankName: 'SBI',
        fdName: 'FD1',
        principalInPaise: 5000000,
        interestRate: 7.5,
        compoundingFrequency: 'Quarterly',
        startDate: '2026-01-01T12:00:00Z',
        maturityDate: '2027-12-01T12:00:00Z',
        durationMonths: 23,
        maturityAmountInPaise: 5750000,
        interestEarnedInPaise: 750000,
        autoRenewal: false,
        status: 'Active',
        remindersSent: [],
      },
    ],
    emergencyFund: {
      id: 'ef1',
      userId: 'u1',
      targetAmountInPaise: 1000000,
      currentBalanceInPaise: 300000,
      remainingAmountInPaise: 700000,
      progressPercent: 30,
      updatedAt: '',
    },
    savingsGoals: [
      {
        id: 'sg1',
        userId: 'u1',
        name: 'Trip',
        targetAmountInPaise: 500000,
        savedAmountInPaise: 150000,
        targetDate: '2027-01-01',
        monthlyContributionInPaise: 10000,
      },
    ],
    creditCards: [
      {
        id: 'cc1',
        userId: 'u1',
        cardName: 'Card',
        bankName: 'HDFC',
        cardNickname: 'Card',
        lastFourDigits: '1234',
        creditLimitInPaise: 1000000,
        outstandingBalanceInPaise: 250000,
        availableCreditInPaise: 750000,
        statementDay: 15,
        dueDay: 5,
        billingCycle: '16-15',
        isActive: true,
      },
    ],
  });

  // 10,000 + 2,000 + 6,000 + 50,000 + 3,000 + 1,500 - 2,500 = 70,000 (7,000,000 paise)
  assert.equal(nw.netWorthPaise, 7000000);
  assert.equal(nw.activeFdInterestPaise, 750000);

  // Verify backend analyticsService custom date range
  const db = getDb();
  const uid = `u-analytics-${Date.now()}`;
  db.transactions.push({ ...txs[0], id: `t1-${uid}`, userId: uid }, { ...txs[1], id: `t2-${uid}`, userId: uid });
  try {
    const custom = await getAnalyticsOverview(uid, undefined, undefined, undefined, 'custom', '2026-11-05', '2026-11-06');
    assert.equal(custom.period, 'custom');
    assert.equal(custom.summary.totalIncomePaise, 5000000);
    assert.equal(custom.summary.totalExpensePaise, 250000);
    assert.equal(custom.spendingTimeline.length, 2);
  } finally {
    db.transactions = db.transactions.filter((t) => t.userId !== uid);
  }
});
