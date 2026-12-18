import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import jwt from 'jsonwebtoken';
import { getDb } from '../../db.js';
import { registerAiRoutes } from '../../routes/api.js';
import { buildSanitizedAiFinancialContext } from '../aiContextService.js';
import {
  AI_RATE_LIMIT_MAX_REQUESTS,
  DEFAULT_GEMINI_MODEL,
  FinPulseGeminiService,
  GeminiServiceError,
  resolveGeminiModel,
  resolveGeminiThinkingLevel,
} from '../geminiService.js';

const TEST_JWT_SECRET = process.env.JWT_SECRET || 'finpulse_jwt_secret_dev_2026';

function signToken(id: string, email: string): string {
  return jwt.sign({ id, email }, TEST_JWT_SECRET, { expiresIn: '15m' });
}

function makeValidInsightsJson() {
  return JSON.stringify({
    health: {
      scoreOutOf100: 78,
      statusLabel: 'Moderate',
      summary: 'Healthy monthly surplus of ₹45,000 against ₹15,000 expenses.',
      strengths: ['Positive cash surplus and 75% monthly savings rate'],
      weaknesses: ['Credit card utilization should remain under 30%'],
      spendingRisks: ['Track recurring entertainment subscriptions'],
      savingsOpportunities: ['Automate ₹15,000/month toward savings goal'],
      practicalSuggestions: ['Keep emergency fund at 6 months of essentials'],
    },
    spending: {
      summary: 'Essential groceries lead spending in 2026-12.',
      highestCategories: [
        {
          category: 'Groceries',
          amountInr: 15000,
          sharePercent: 100,
          momChangeNote: 'Primary expense recorded this month',
        },
      ],
      unusualOrRecurringNotes: ['No duplicate subscription spikes detected'],
      majorChangeExplanation: 'Spending reflects recorded Groceries outflow.',
      recommendedCategoryBudgets: [
        {
          category: 'Groceries',
          suggestedMonthlyBudgetInr: 18000,
          rationale: 'Includes small buffer above current ₹15,000 spend',
        },
      ],
    },
    budget: {
      summary: 'Spending is within the configured monthly budget ceiling.',
      overrunRiskLevel: 'Low',
      categoriesAtRisk: [],
      earlyWarnings: [],
      suggestedAdjustments: ['Maintain current allocation'],
    },
    savings: {
      summary: 'Savings rate supports goal completion estimate.',
      historicalMonthlySavingsRatePercent: 75,
      estimatedMonthlySavingsCapacityInr: 45000,
      goalForecasts: [
        {
          goalName: 'Home Fund',
          progressPercent: 25,
          estimatedCompletionNote: 'Estimate: ~4 months at ₹15,000/month surplus',
          suggestedMonthlyContributionInr: 15000,
        },
      ],
      scenarioComparisons: ['Adding ₹5,000/month shortens timeline estimate'],
    },
    investments: {
      summary: 'Portfolio holds Mutual Funds plus an active Fixed Deposit.',
      portfolioAllocationSummary: '100% Mutual Funds among tracked market holdings.',
      fdSummary: 'Active FD ₹50,000 maturing at ₹53,850.',
      historicalVsProjectionNote: 'Recorded gains are historical values, not future guarantees.',
      observations: ['Recorded gain of ₹4,000 (+20%) on mutual fund'],
    },
  });
}

function seedIsolatedMemoryUsers() {
  const db = getDb();
  const snapshot = JSON.stringify(db);

  const userA = 'ai-test-user-a';
  const userB = 'ai-test-user-b';
  const userEmpty = 'ai-test-user-empty';

  db.users.push(
    {
      id: userA,
      name: 'Alice Finance',
      email: 'alice-secret@example.com',
      passwordHash: '$2b$10$supersecrethashalice',
      isVerified: true,
      currency: 'INR',
      monthlyBudgetInPaise: 4000000,
      reminderDayOfMonth: 25,
      emailNotificationsEnabled: true,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: userB,
      name: 'Bob Isolated',
      email: 'bob-private@example.com',
      passwordHash: '$2b$10$supersecrethashbob',
      isVerified: true,
      currency: 'INR',
      monthlyBudgetInPaise: 3000000,
      reminderDayOfMonth: 15,
      emailNotificationsEnabled: true,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: userEmpty,
      name: 'Empty User',
      email: 'empty-user@example.com',
      passwordHash: '$2b$10$supersecrethashempty',
      isVerified: true,
      currency: 'INR',
      monthlyBudgetInPaise: 0,
      reminderDayOfMonth: 25,
      emailNotificationsEnabled: true,
      createdAt: '2026-01-01T00:00:00.000Z',
    }
  );

  db.bankAccounts.push(
    {
      id: 'bank-a-1',
      userId: userA,
      bankName: 'HDFC Bank',
      accountHolderName: 'Alice Finance',
      accountType: 'Savings',
      accountNickname: 'Salary',
      accountNumberMasked: 'XXXX-9876-5432',
      balanceInPaise: 12000000, // ₹1,20,000
      openingBalanceInPaise: 10000000,
      isActive: true,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'bank-b-1',
      userId: userB,
      bankName: 'ICICI Bank',
      accountHolderName: 'Bob Isolated',
      accountType: 'Savings',
      accountNickname: 'OtherUserSecret',
      accountNumberMasked: 'XXXX-1111-2222',
      balanceInPaise: 99999900, // ₹9,99,999 — must NEVER leak to Alice
      openingBalanceInPaise: 99999900,
      isActive: true,
      createdAt: '2026-01-01T00:00:00.000Z',
    }
  );

  db.cashWallets.push({
    id: 'cash-a-1',
    userId: userA,
    balanceInPaise: 500000, // ₹5,000
    updatedAt: '2026-12-01T00:00:00.000Z',
  });

  db.creditCards.push({
    id: 'cc-a-1',
    userId: userA,
    cardName: 'Regalia Gold',
    bankName: 'HDFC Bank',
    cardNickname: 'Primary',
    lastFourDigits: '4321',
    creditLimitInPaise: 10000000,
    outstandingBalanceInPaise: 1000000, // ₹10,000 debt
    availableCreditInPaise: 9000000,
    statementDay: 12,
    dueDay: 28,
    billingCycle: 'Monthly',
    isActive: true,
  });

  db.transactions.push(
    {
      id: 'tx-a-inc',
      userId: userA,
      date: '2026-12-02',
      type: 'income',
      mainCategory: 'Other',
      subCategory: 'Salary',
      amountInPaise: 6000000, // ₹60,000 income
      paymentMethod: 'Bank Account',
      destinationAccountId: 'bank-a-1',
      description: 'Monthly Salary',
      status: 'Completed',
      createdAt: '2026-12-02T10:00:00.000Z',
    },
    {
      id: 'tx-a-exp',
      userId: userA,
      date: '2026-12-05',
      type: 'expense',
      mainCategory: 'Essential',
      subCategory: 'Groceries',
      amountInPaise: 1500000, // ₹15,000 expense
      paymentMethod: 'UPI',
      sourceAccountId: 'bank-a-1',
      description: 'Supermarket Account 1234567890',
      status: 'Completed',
      createdAt: '2026-12-05T10:00:00.000Z',
    },
    {
      id: 'tx-b-exp',
      userId: userB,
      date: '2026-12-05',
      type: 'expense',
      mainCategory: 'Fun',
      subCategory: 'LuxuryWatchSecret',
      amountInPaise: 50000000,
      paymentMethod: 'Bank Account',
      sourceAccountId: 'bank-b-1',
      description: 'Bob private expense',
      status: 'Completed',
      createdAt: '2026-12-05T10:00:00.000Z',
    }
  );

  db.investments.push({
    id: 'inv-a-1',
    userId: userA,
    name: 'Nifty 50 Index',
    type: 'Mutual Funds',
    investedAmountInPaise: 2000000, // ₹20,000
    currentValueInPaise: 2400000, // ₹24,000
    investmentDate: '2026-01-15',
    riskLevel: 'Moderate Risk',
  });

  db.fixedDeposits.push({
    id: 'fd-a-1',
    userId: userA,
    bankName: 'SBI',
    fdName: 'Tax Saver FD',
    principalInPaise: 5000000, // ₹50,000
    interestRate: 7.5,
    compoundingFrequency: 'Quarterly',
    startDate: '2026-01-01',
    maturityDate: '2027-01-01',
    durationMonths: 12,
    maturityAmountInPaise: 5385000,
    interestEarnedInPaise: 385000,
    autoRenewal: false,
    status: 'Active',
    remindersSent: [],
  });

  db.savingsGoals.push({
    id: 'goal-a-1',
    userId: userA,
    name: 'Home Fund',
    targetAmountInPaise: 10000000,
    savedAmountInPaise: 2500000,
    monthlyContributionInPaise: 1500000,
    targetDate: '2027-06-01',
  });

  return () => {
    const original = JSON.parse(snapshot);
    Object.assign(db, original);
  };
}

test('Default model is gemini-4-hydrogen, GEMINI_MODEL override works without silent fallback, and thinkingLevel adapts per model', () => {
  const prevModel = process.env.GEMINI_MODEL;
  const prevThinking = process.env.GEMINI_THINKING_LEVEL;
  try {
    delete process.env.GEMINI_MODEL;
    delete process.env.GEMINI_THINKING_LEVEL;
    assert.equal(DEFAULT_GEMINI_MODEL, 'gemini-4-hydrogen');
    assert.equal(resolveGeminiModel(), 'gemini-4-hydrogen');
    assert.equal(resolveGeminiThinkingLevel('gemini-4-hydrogen'), 'LOW');

    process.env.GEMINI_MODEL = 'gemini-2.5-flash';
    assert.equal(resolveGeminiModel(), 'gemini-2.5-flash');
    assert.equal(resolveGeminiThinkingLevel('gemini-2.5-flash'), undefined);

    process.env.GEMINI_THINKING_LEVEL = 'MEDIUM';
    assert.equal(resolveGeminiThinkingLevel('gemini-4-hydrogen'), 'MEDIUM');

    process.env.GEMINI_THINKING_LEVEL = 'MINIMAL';
    assert.equal(resolveGeminiThinkingLevel('gemini-4-hydrogen'), 'LOW');
  } finally {
    if (prevModel !== undefined) process.env.GEMINI_MODEL = prevModel;
    else delete process.env.GEMINI_MODEL;
    if (prevThinking !== undefined) process.env.GEMINI_THINKING_LEVEL = prevThinking;
    else delete process.env.GEMINI_THINKING_LEVEL;
  }
});

test('Sanitized context matches verified FinPulse totals, isolates users, and redacts PII/secrets', async () => {
  const restore = seedIsolatedMemoryUsers();
  try {
    const ctxA = await buildSanitizedAiFinancialContext('ai-test-user-a', '2026-12');
    const serializedA = JSON.stringify(ctxA);

    assert.equal(ctxA.verifiedSnapshot.hasAnyFinancialData, true);
    assert.equal(ctxA.verifiedSnapshot.monthlyIncomeInr, 60000);
    assert.equal(ctxA.verifiedSnapshot.monthlyExpenseInr, 15000);
    assert.equal(ctxA.verifiedSnapshot.monthlyNetSurplusInr, 45000);
    assert.equal(ctxA.verifiedSnapshot.bankBalanceInr, 120000);
    assert.equal(ctxA.verifiedSnapshot.cashInHandInr, 5000);
    assert.equal(ctxA.verifiedSnapshot.totalLiquidInr, 125000);
    assert.equal(ctxA.verifiedSnapshot.creditCardOutstandingInr, 10000);
    assert.equal(ctxA.verifiedSnapshot.investmentsCurrentInr, 24000);
    assert.equal(ctxA.verifiedSnapshot.activeFdPrincipalInr, 50000);
    // Net worth = 125000 + 24000 + 50000 + 0 + 25000 - 10000 = 214000
    assert.equal(ctxA.verifiedSnapshot.netWorthInr, 214000);

    // Cross-user isolation & redaction assertions
    assert.equal(serializedA.includes('LuxuryWatchSecret'), false);
    assert.equal(serializedA.includes('999999'), false);
    assert.equal(serializedA.includes('alice-secret@example.com'), false);
    assert.equal(serializedA.includes('supersecrethash'), false);
    assert.equal(serializedA.includes('XXXX-9876-5432'), false);
    assert.equal(serializedA.includes('4321'), false);
    assert.equal(serializedA.includes('1234567890'), false);
  } finally {
    restore();
  }
});

test('Empty financial data returns honest baseline without errors or invented numbers', async () => {
  const restore = seedIsolatedMemoryUsers();
  try {
    let runnerCalls = 0;
    const service = new FinPulseGeminiService({
      runner: async () => {
        runnerCalls++;
        return { text: makeValidInsightsJson() };
      },
    });

    const res = await service.generateComprehensiveInsights('ai-test-user-empty', {
      monthYear: '2026-12',
    });

    assert.equal(res.verifiedSnapshot.hasAnyFinancialData, false);
    assert.equal(res.insights.health.statusLabel, 'Insufficient Data');
    assert.equal(res.insights.health.scoreOutOf100, 0);
    assert.equal(res.verifiedSnapshot.netWorthInr, 0);
    assert.equal(runnerCalls, 0);
  } finally {
    restore();
  }
});

test('Gemini service caches per user+fingerprint, supports forceRefresh, and isolates user caches', async () => {
  const restore = seedIsolatedMemoryUsers();
  try {
    let runnerCalls = 0;
    const service = new FinPulseGeminiService({
      runner: async () => {
        runnerCalls++;
        return { text: makeValidInsightsJson(), promptTokens: 400, outputTokens: 200 };
      },
    });

    const first = await service.generateComprehensiveInsights('ai-test-user-a', {
      monthYear: '2026-12',
    });
    assert.equal(first.cached, false);
    assert.equal(runnerCalls, 1);

    const second = await service.generateComprehensiveInsights('ai-test-user-a', {
      monthYear: '2026-12',
    });
    assert.equal(second.cached, true);
    assert.equal(runnerCalls, 1);

    // Force refresh bypasses cache
    const refreshed = await service.generateComprehensiveInsights('ai-test-user-a', {
      monthYear: '2026-12',
      forceRefresh: true,
    });
    assert.equal(refreshed.cached, false);
    assert.equal(runnerCalls, 2);

    // Different user never hits User A's cache
    const userBRes = await service.generateComprehensiveInsights('ai-test-user-b', {
      monthYear: '2026-12',
    });
    assert.equal(userBRes.cached, false);
    assert.equal(runnerCalls, 3);
  } finally {
    restore();
  }
});

test('Gemini service handles missing/invalid API key, malformed JSON, timeouts, and bounded retries', async () => {
  const restore = seedIsolatedMemoryUsers();
  const prevKey = process.env.GEMINI_API_KEY;
  try {
    // 1. Missing API key returns 503 AI_NOT_CONFIGURED
    delete process.env.GEMINI_API_KEY;
    const unconfigured = new FinPulseGeminiService();
    assert.equal(unconfigured.getStatus().configured, false);
    await assert.rejects(
      () => unconfigured.generateComprehensiveInsights('ai-test-user-a', { monthYear: '2026-12' }),
      (err: GeminiServiceError) => err.status === 503 && err.code === 'AI_NOT_CONFIGURED'
    );

    // 2. Malformed AI JSON returns 502 AI_MALFORMED_RESPONSE
    const malformedService = new FinPulseGeminiService({
      runner: async () => ({ text: '{ invalid json' }),
    });
    await assert.rejects(
      () => malformedService.generateComprehensiveInsights('ai-test-user-a', { monthYear: '2026-12' }),
      (err: GeminiServiceError) => err.status === 502 && err.code === 'AI_MALFORMED_RESPONSE'
    );

    // 3. Transient 503 retries twice and succeeds on 3rd attempt
    let attempts = 0;
    const retryService = new FinPulseGeminiService({
      sleepFn: async () => {},
      runner: async () => {
        attempts++;
        if (attempts < 3) {
          const e: any = new Error('Upstream 503');
          e.status = 503;
          throw e;
        }
        return { text: makeValidInsightsJson() };
      },
    });
    const okAfterRetry = await retryService.generateComprehensiveInsights('ai-test-user-a', {
      monthYear: '2026-12',
    });
    assert.equal(okAfterRetry.success, true);
    assert.equal(attempts, 3);

    // 4. Auth 401 does NOT retry and returns 503 AI_AUTH_FAILED; Billing 402/403 returns AI_BILLING_REQUIRED / AI_PERMISSION_DENIED without silent fallback
    let authAttempts = 0;
    const badKeyService = new FinPulseGeminiService({
      sleepFn: async () => {},
      runner: async () => {
        authAttempts++;
        const e: any = new Error('API key not valid');
        e.status = 401;
        throw e;
      },
    });
    await assert.rejects(
      () => badKeyService.answerAssistantQuestion('ai-test-user-a', { message: 'Net worth?', monthYear: '2026-12' }),
      (err: GeminiServiceError) => err.status === 503 && err.code === 'AI_AUTH_FAILED'
    );
    assert.equal(authAttempts, 1);

    const billingService = new FinPulseGeminiService({
      sleepFn: async () => {},
      runner: async () => {
        const e: any = new Error('Billing account must be enabled before using gemini-4-hydrogen');
        e.status = 403;
        throw e;
      },
    });
    await assert.rejects(
      () => billingService.answerAssistantQuestion('ai-test-user-a', { message: 'Net worth?', monthYear: '2026-12' }),
      (err: GeminiServiceError) => err.status === 402 && err.code === 'AI_BILLING_REQUIRED'
    );

    const unsupportedModelService = new FinPulseGeminiService({
      sleepFn: async () => {},
      runner: async () => {
        const e: any = new Error('models/gemini-4-hydrogen is not found for API version v1beta');
        e.status = 404;
        throw e;
      },
    });
    await assert.rejects(
      () => unsupportedModelService.answerAssistantQuestion('ai-test-user-a', { message: 'Net worth?', monthYear: '2026-12' }),
      (err: GeminiServiceError) => err.status === 503 && err.code === 'AI_MODEL_UNAVAILABLE'
    );

    // 5. Timeout / AbortError stops after retries with 504 AI_TIMEOUT
    let timeoutAttempts = 0;
    const timeoutService = new FinPulseGeminiService({
      sleepFn: async () => {},
      runner: async () => {
        timeoutAttempts++;
        const e: any = new Error('The operation was aborted due to timeout');
        e.name = 'AbortError';
        throw e;
      },
    });
    await assert.rejects(
      () => timeoutService.answerAssistantQuestion('ai-test-user-a', { message: 'Can I afford ₹10,000?', monthYear: '2026-12' }),
      (err: GeminiServiceError) => err.status === 504 && err.code === 'AI_TIMEOUT'
    );
    assert.equal(timeoutAttempts, 3);
  } finally {
    if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
    else delete process.env.GEMINI_API_KEY;
    restore();
  }
});

test('Rate limiting enforces per-user sliding window independently', async () => {
  const restore = seedIsolatedMemoryUsers();
  try {
    const service = new FinPulseGeminiService({
      runner: async () => ({
        text: JSON.stringify({
          reply: 'Your net worth is ₹2,14,000.',
          highlights: ['Net worth ₹2,14,000'],
          estimatedFigures: [],
        }),
      }),
    });

    for (let i = 0; i < AI_RATE_LIMIT_MAX_REQUESTS; i++) {
      await service.answerAssistantQuestion('ai-test-user-a', {
        message: `Question ${i + 1}`,
        monthYear: '2026-12',
      });
    }

    await assert.rejects(
      () =>
        service.answerAssistantQuestion('ai-test-user-a', {
          message: 'One request too many',
          monthYear: '2026-12',
        }),
      (err: GeminiServiceError) => err.status === 429 && err.code === 'AI_USER_RATE_LIMITED'
    );

    // User B still allowed
    const userBReply = await service.answerAssistantQuestion('ai-test-user-b', {
      message: 'Where did my money go?',
      monthYear: '2026-12',
    });
    assert.equal(userBReply.success, true);
  } finally {
    restore();
  }
});

test('AI HTTP routes enforce authentication, prevent cross-user spoofing, and never mutate financial data', async () => {
  const restore = seedIsolatedMemoryUsers();
  const db = getDb();
  const beforeDbSnapshot = JSON.stringify({
    bankBalances: db.bankAccounts.map((b) => [b.id, b.balanceInPaise]),
    txCount: db.transactions.length,
    invCount: db.investments.length,
    fdCount: db.fixedDeposits.length,
  });

  const app = express();
  app.use(express.json());
  const testRouter = express.Router();

  let capturedPromptText = '';
  const mockService = new FinPulseGeminiService({
    runner: async (params) => {
      capturedPromptText = JSON.stringify(params.contents);
      if (capturedPromptText.includes('User Question:')) {
        return {
          text: JSON.stringify({
            reply: 'You saved ₹45,000 in 2026-12.',
            highlights: ['Income ₹60,000', 'Expenses ₹15,000'],
            estimatedFigures: ['Estimated 6-month savings: ₹2,70,000'],
          }),
        };
      }
      return { text: makeValidInsightsJson() };
    },
  });

  registerAiRoutes(testRouter, mockService);
  app.use('/api', testRouter);

  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const addr = server.address() as { port: number };
    const base = `http://127.0.0.1:${addr.port}/api`;
    const tokenA = signToken('ai-test-user-a', 'alice-secret@example.com');

    // Unauthenticated rejected
    const unauthRes = await fetch(`${base}/ai/insights`, { method: 'POST' });
    assert.equal(unauthRes.status, 401);

    // Spoofed userId in body MUST still evaluate strictly as authenticated User A
    const spoofAttempt = await fetch(`${base}/ai/chat?userId=ai-test-user-b`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${tokenA}`,
      },
      body: JSON.stringify({
        userId: 'ai-test-user-b',
        monthYear: '2026-12',
        message: 'How much did I save this month?',
      }),
    });
    assert.equal(spoofAttempt.status, 200);
    const json = (await spoofAttempt.json()) as any;
    assert.equal(json.verifiedSnapshot.netWorthInr, 214000);
    assert.equal(capturedPromptText.includes('LuxuryWatchSecret'), false);

    // Verify zero record mutation across entire database store
    const afterDbSnapshot = JSON.stringify({
      bankBalances: db.bankAccounts.map((b) => [b.id, b.balanceInPaise]),
      txCount: db.transactions.length,
      invCount: db.investments.length,
      fdCount: db.fixedDeposits.length,
    });
    assert.equal(afterDbSnapshot, beforeDbSnapshot);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    restore();
  }
});
