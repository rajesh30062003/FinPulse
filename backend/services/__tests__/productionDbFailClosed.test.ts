import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import type { IUser } from '../../types.js';
import type { FinancialMongoTestStore } from '../../db.js';

// Establish completely isolated test environment BEFORE dynamically importing backend modules.
const ISOLATED_TEST_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'finpulse-db-failclosed-'));
const PREV_ENV = {
  NODE_ENV: process.env.NODE_ENV,
  FINPULSE_DATA_DIR: process.env.FINPULSE_DATA_DIR,
  FINPULSE_SKIP_AUTOSTART: process.env.FINPULSE_SKIP_AUTOSTART,
  FINPULSE_DISABLE_SCHEDULER: process.env.FINPULSE_DISABLE_SCHEDULER,
};

process.env.NODE_ENV = 'test';
process.env.FINPULSE_DATA_DIR = ISOLATED_TEST_DIR;
process.env.FINPULSE_SKIP_AUTOSTART = 'true';
process.env.FINPULSE_DISABLE_SCHEDULER = 'true';

type DbModule = typeof import('../../db.js');
type ServerModule = typeof import('../../server.standalone.js');
type SecurityConfigModule = typeof import('../securityConfig.js');
type RateLimiterModule = typeof import('../rateLimiter.js');
type SchedulerModule = typeof import('../scheduler.js');
type AiContextModule = typeof import('../aiContextService.js');

let dbMod: DbModule;
let serverMod: ServerModule;
let secMod: SecurityConfigModule;
let limiterMod: RateLimiterModule;
let schedulerMod: SchedulerModule;
let aiContextMod: AiContextModule;

let saveCallCount = 0;

before(async () => {
  [dbMod, serverMod, secMod, limiterMod, schedulerMod, aiContextMod] = await Promise.all([
    import('../../db.js'),
    import('../../server.standalone.js'),
    import('../securityConfig.js'),
    import('../rateLimiter.js'),
    import('../scheduler.js'),
    import('../aiContextService.js'),
  ]);

  dbMod.setDatabasePersistenceForTest({
    enabled: false,
    dataDirOverride: ISOLATED_TEST_DIR,
    onSave: () => {
      saveCallCount += 1;
    },
  });
  dbMod.resetMemoryDbForTest();
});

after(() => {
  schedulerMod?.SchedulerService.stopAllJobs();
  dbMod?.setMongoTestHarnessForTest(null);
  dbMod?.setMongoConnectionStateForTest(false);
  dbMod?.setAuthoritativeMongoOverrideForTest(null);
  dbMod?.setDatabasePersistenceForTest({ enabled: true, onSave: null, dataDirOverride: null });
  for (const [k, v] of Object.entries(PREV_ENV)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(ISOLATED_TEST_DIR, { recursive: true, force: true });
});

function createUserFixture(id: string, email: string, name: string): IUser {
  return {
    id,
    name,
    email,
    passwordHash: 'not-used',
    isVerified: true,
    role: 'user',
    accountStatus: 'active',
    lockUntil: null,
    currency: 'INR',
    monthlyBudgetInPaise: 5000000,
    reminderDayOfMonth: 5,
    emailNotificationsEnabled: false,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

function createEmptyFinancialStore(users: IUser[] = []): FinancialMongoTestStore {
  return {
    users: users.map((u) => ({ ...u })),
    bankAccounts: [],
    cashWallets: [],
    creditCards: [],
    transactions: [],
    budgetAllocations: [],
    investments: [],
    fixedDeposits: [],
    emergencyFunds: [],
    savingsGoals: [],
    notifications: [],
  };
}

function seedAtlasStoreWithTwoUsers(): {
  userA: IUser;
  userB: IUser;
  store: FinancialMongoTestStore;
} {
  const userA = createUserFixture('fc-user-a', 'usera@example.com', 'User A');
  const userB = createUserFixture('fc-user-b', 'userb@example.com', 'User B');
  const store = createEmptyFinancialStore([userA, userB]);

  store.bankAccounts.push(
    {
      id: 'atlas-bank-a1',
      userId: userA.id,
      bankName: 'Atlas HDFC',
      accountHolderName: userA.name,
      accountType: 'Savings',
      accountNickname: 'A Primary',
      accountNumberMasked: '•••• 1111',
      openingBalanceInPaise: 500000,
      balanceInPaise: 500000,
      isActive: true,
      status: 'Active',
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'atlas-bank-a2',
      userId: userA.id,
      bankName: 'Atlas SBI',
      accountHolderName: userA.name,
      accountType: 'Savings',
      accountNickname: 'A Secondary',
      accountNumberMasked: '•••• 2222',
      openingBalanceInPaise: 200000,
      balanceInPaise: 200000,
      isActive: true,
      status: 'Active',
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'atlas-bank-b1',
      userId: userB.id,
      bankName: 'Atlas ICICI',
      accountHolderName: userB.name,
      accountType: 'Savings',
      accountNickname: 'B Primary',
      accountNumberMasked: '•••• 9999',
      openingBalanceInPaise: 900000,
      balanceInPaise: 900000,
      isActive: true,
      status: 'Active',
      createdAt: '2026-01-01T00:00:00.000Z',
    }
  );

  store.cashWallets.push(
    { id: 'atlas-cash-a', userId: userA.id, balanceInPaise: 100000, updatedAt: '2026-01-01T00:00:00.000Z' },
    { id: 'atlas-cash-b', userId: userB.id, balanceInPaise: 750000, updatedAt: '2026-01-01T00:00:00.000Z' }
  );

  store.creditCards.push(
    {
      id: 'atlas-card-a',
      userId: userA.id,
      cardName: 'A Gold Card',
      bankName: 'Atlas HDFC',
      cardNickname: 'A Card',
      lastFourDigits: '1234',
      creditLimitInPaise: 1000000,
      outstandingBalanceInPaise: 50000,
      availableCreditInPaise: 950000,
      statementDay: 15,
      dueDay: 5,
      billingCycle: 'Monthly',
      isActive: true,
      status: 'Active',
    },
    {
      id: 'atlas-card-b',
      userId: userB.id,
      cardName: 'B Secret Card',
      bankName: 'Atlas ICICI',
      cardNickname: 'B Card',
      lastFourDigits: '5678',
      creditLimitInPaise: 2000000,
      outstandingBalanceInPaise: 300000,
      availableCreditInPaise: 1700000,
      statementDay: 15,
      dueDay: 5,
      billingCycle: 'Monthly',
      isActive: true,
      status: 'Active',
    }
  );

  const nowIso = new Date().toISOString();
  store.transactions.push(
    {
      id: 'atlas-tx-a1',
      userId: userA.id,
      date: nowIso,
      type: 'expense',
      mainCategory: 'Essential',
      subCategory: 'Groceries',
      amountInPaise: 25000,
      paymentMethod: 'Bank Account',
      sourceAccountId: 'atlas-bank-a1',
      description: 'Atlas User A Expense',
      status: 'Completed',
      createdAt: nowIso,
    },
    {
      id: 'atlas-tx-b1',
      userId: userB.id,
      date: nowIso,
      type: 'expense',
      mainCategory: 'Fun',
      subCategory: 'Travel',
      amountInPaise: 450000,
      paymentMethod: 'Bank Account',
      sourceAccountId: 'atlas-bank-b1',
      description: 'Atlas User B Private Expense',
      status: 'Completed',
      createdAt: nowIso,
    }
  );

  store.fixedDeposits.push(
    {
      id: 'atlas-fd-a1',
      userId: userA.id,
      bankName: 'Atlas HDFC',
      fdName: 'A Fixed Deposit',
      principalInPaise: 100000,
      interestRate: 7,
      compoundingFrequency: 'Quarterly',
      startDate: '2026-01-01T00:00:00.000Z',
      maturityDate: '2027-01-01T00:00:00.000Z',
      durationMonths: 12,
      maturityAmountInPaise: 107186,
      interestEarnedInPaise: 7186,
      autoRenewal: false,
      status: 'Active',
      remindersSent: [],
    },
    {
      id: 'atlas-fd-b1',
      userId: userB.id,
      bankName: 'Atlas ICICI',
      fdName: 'B Fixed Deposit',
      principalInPaise: 500000,
      interestRate: 7.5,
      compoundingFrequency: 'Quarterly',
      startDate: '2026-01-01T00:00:00.000Z',
      maturityDate: '2027-01-01T00:00:00.000Z',
      durationMonths: 12,
      maturityAmountInPaise: 538500,
      interestEarnedInPaise: 38500,
      autoRenewal: false,
      status: 'Active',
      remindersSent: [],
    }
  );

  store.investments.push(
    {
      id: 'atlas-inv-b1',
      userId: userB.id,
      name: 'User B Confidential Stock',
      type: 'Stocks',
      investedAmountInPaise: 300000,
      currentValueInPaise: 350000,
      investmentDate: nowIso,
      riskLevel: 'High Risk',
    }
  );

  store.savingsGoals.push(
    {
      id: 'atlas-goal-b1',
      userId: userB.id,
      name: 'User B Goal',
      targetAmountInPaise: 500000,
      savedAmountInPaise: 100000,
      targetDate: '2027-12-31',
      monthlyContributionInPaise: 10000,
    }
  );

  return { userA, userB, store };
}

function signAccessToken(user: IUser): string {
  const { jwtSecret } = secMod.resolveJwtSecrets(process.env);
  return jwt.sign({ id: user.id, email: user.email, role: user.role || 'user' }, jwtSecret, { expiresIn: '10m' });
}

function listenApp() {
  const app = serverMod.createStandaloneApp();
  return new Promise<{ server: http.Server; baseUrl: string }>((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

test('Test isolation invariant: database path cannot point to default .data/db.json', () => {
  const realLocalDbPath = path.resolve(process.cwd(), '.data', 'db.json');
  assert.notEqual(path.resolve(dbMod.resolveDataFile()), path.resolve(realLocalDbPath));
  assert.equal(path.resolve(dbMod.resolveDataDir()), path.resolve(ISOLATED_TEST_DIR));
  assert.equal(dbMod.getBlockedRealDbWriteCountForTest(), 0);
});

test('Atlas available vs unavailable (503 fail-closed), zero memory/JSON mutation, reconnect recovery, and User A/B isolation', async () => {
  limiterMod.resetAllRateLimitersForTest();
  dbMod.resetMemoryDbForTest();
  saveCallCount = 0;

  const { userA, userB, store } = seedAtlasStoreWithTwoUsers();
  const tokenA = signAccessToken(userA);
  const tokenB = signAccessToken(userB);

  // Put DELIBERATELY DIFFERENT decoy data in memoryDb so any silent fallback to memoryDb is immediately exposed!
  const memDb = dbMod.getDb();
  memDb.users.push(
    createUserFixture(userA.id, userA.email, 'Stale Memory User A'),
    createUserFixture(userB.id, userB.email, 'Stale Memory User B')
  );
  memDb.bankAccounts.push({
    id: 'stale-mem-bank-a',
    userId: userA.id,
    bankName: 'STALE MEMORY DECOY BANK',
    accountHolderName: 'Decoy',
    accountType: 'Savings',
    accountNickname: 'Decoy',
    accountNumberMasked: '•••• 0000',
    openingBalanceInPaise: 99999900,
    balanceInPaise: 99999900,
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  });
  memDb.transactions.push({
    id: 'stale-mem-tx-a',
    userId: userA.id,
    date: new Date().toISOString(),
    type: 'expense',
    mainCategory: 'Essential',
    subCategory: 'Stale Decoy',
    amountInPaise: 9876500,
    paymentMethod: 'Bank Account',
    sourceAccountId: 'stale-mem-bank-a',
    description: 'SHOULD NEVER BE READ',
    status: 'Completed',
    createdAt: new Date().toISOString(),
  });

  const memBankCountBefore = memDb.bankAccounts.length;
  const memTxCountBefore = memDb.transactions.length;
  const memBalanceBefore = memDb.bankAccounts[0].balanceInPaise;

  let atlasReady = true;
  dbMod.setMongoConnectionStateForTest(true);
  dbMod.setMongoTestHarnessForTest({
    get authoritativeReady() {
      return atlasReady;
    },
    financialStore: store,
  });

  const { server, baseUrl } = await listenApp();
  const headersA = { Authorization: `Bearer ${tokenA}`, 'Content-Type': 'application/json' };
  const headersB = { Authorization: `Bearer ${tokenB}`, 'Content-Type': 'application/json' };

  try {
    // 1. ATLAS AVAILABLE: Financial reads & writes use MongoDB store exclusively (never memoryDb / saveDatabase)
    const accRes = await fetch(`${baseUrl}/api/accounts`, { headers: headersA });
    assert.equal(accRes.status, 200);
    const accsA: any[] = await accRes.json();
    assert.equal(accsA.length, 2);
    assert.equal(accsA.some((a) => a.bankName === 'STALE MEMORY DECOY BANK'), false);
    assert.equal(accsA[0].bankName, 'Atlas HDFC');

    const summaryOk = await fetch(`${baseUrl}/api/dashboard/summary`, { headers: headersA });
    assert.equal(summaryOk.status, 200);
    const summaryJson: any = await summaryOk.json();
    assert.equal(summaryJson.totalBankPaise, 700000); // 500000 + 200000 from Atlas, NOT 99999900 decoy
    assert.equal(summaryJson.totalMonthlyExpensesPaise, 25000); // From Atlas, NOT 9876500 decoy

    const createTxOk = await fetch(`${baseUrl}/api/transactions`, {
      method: 'POST',
      headers: headersA,
      body: JSON.stringify({
        type: 'expense',
        mainCategory: 'Fun',
        subCategory: 'Movies',
        amountInPaise: 15000,
        paymentMethod: 'Bank Account',
        sourceAccountId: 'atlas-bank-a1',
        description: 'Atlas Movie Ticket',
      }),
    });
    assert.equal(createTxOk.status, 201);
    assert.equal(store.bankAccounts.find((b) => b.id === 'atlas-bank-a1')?.balanceInPaise, 485000);
    // Memory & JSON disk untouched during authoritative Mongo operations
    assert.equal(saveCallCount, 0);
    assert.equal(memDb.transactions.length, memTxCountBefore);

    // 2. USER A vs USER B ISOLATION: User A cannot read or modify User B's financial records
    const txListA: any[] = await (await fetch(`${baseUrl}/api/transactions`, { headers: headersA })).json();
    assert.equal(txListA.some((t) => t.userId === userB.id || t.id === 'atlas-tx-b1'), false);

    const invListA: any = await (await fetch(`${baseUrl}/api/investments`, { headers: headersA })).json();
    assert.equal(invListA.investments.length, 0);

    const crossTxAttempt = await fetch(`${baseUrl}/api/transactions`, {
      method: 'POST',
      headers: headersA,
      body: JSON.stringify({
        type: 'expense',
        mainCategory: 'Essential',
        subCategory: 'Hack',
        amountInPaise: 50000,
        paymentMethod: 'Bank Account',
        sourceAccountId: 'atlas-bank-b1',
        description: 'Cross tenant attack',
      }),
    });
    assert.equal(crossTxAttempt.status, 404);
    assert.equal(store.bankAccounts.find((b) => b.id === 'atlas-bank-b1')?.balanceInPaise, 900000);

    const crossCardAttempt = await fetch(`${baseUrl}/api/credit-cards/atlas-card-b/limit`, {
      method: 'PUT',
      headers: headersA,
      body: JSON.stringify({ creditLimitInPaise: 5000000 }),
    });
    assert.equal(crossCardAttempt.status, 404);
    assert.equal(store.creditCards.find((c) => c.id === 'atlas-card-b')?.creditLimitInPaise, 2000000);

    const crossDeleteTx = await fetch(`${baseUrl}/api/transactions/atlas-tx-b1`, {
      method: 'DELETE',
      headers: headersA,
    });
    assert.equal(crossDeleteTx.status, 404);
    assert.equal(store.transactions.some((t) => t.id === 'atlas-tx-b1'), true);

    const crossFdWithdraw = await fetch(`${baseUrl}/api/fixed-deposits/atlas-fd-b1/withdraw`, {
      method: 'POST',
      headers: headersA,
      body: JSON.stringify({
        withdrawalType: 'premature',
        earnedInterestInPaise: 0,
        destinationType: 'bank',
        destinationAccountId: 'atlas-bank-a1',
      }),
    });
    assert.equal(crossFdWithdraw.status, 404);
    assert.equal(store.fixedDeposits.find((f) => f.id === 'atlas-fd-b1')?.status, 'Active');

    const summaryB: any = await (await fetch(`${baseUrl}/api/dashboard/summary`, { headers: headersB })).json();
    assert.equal(summaryB.totalBankPaise, 900000);

    // 3. ATLAS UNAVAILABLE: Reads, writes, and analytics return HTTP 503 with zero memory/JSON mutations
    atlasReady = false;
    const atlasTxCountBeforeOutage = store.transactions.length;
    const atlasBankBalBeforeOutage = store.bankAccounts.find((b) => b.id === 'atlas-bank-a1')!.balanceInPaise;

    const readRoutes = [
      '/api/accounts',
      '/api/cash',
      '/api/credit-cards',
      '/api/transfers',
      '/api/transactions',
      '/api/transactions/export/csv',
      '/api/budget',
      '/api/investments',
      '/api/fixed-deposits',
      '/api/emergency-fund',
      '/api/savings-goals',
      '/api/notifications',
      '/api/dashboard/summary',
      '/api/analytics/overview',
      '/api/analytics',
      '/api/scenarios/verify-all',
    ];
    for (const route of readRoutes) {
      const r = await fetch(`${baseUrl}${route}`, { headers: headersA });
      assert.equal(r.status, 503, `Expected 503 on GET ${route} during outage`);
      const bodyText = await r.text();
      assert.equal(bodyText.includes('mongodb'), false, `Response leaked internal connection detail on ${route}`);
      const parsed = JSON.parse(bodyText);
      assert.equal(parsed.code, 'AUTH_DB_UNAVAILABLE');
    }

    const writeAttempts: Array<{ method: string; path: string; body?: any }> = [
      { method: 'POST', path: '/api/accounts', body: { bankName: 'Fail Bank', accountHolderName: 'A', openingBalanceInPaise: 1000 } },
      { method: 'PUT', path: '/api/accounts/atlas-bank-a1', body: { bankName: 'Mutated' } },
      { method: 'POST', path: '/api/accounts/reset-financial-setup', body: { confirmation: 'RESET' } },
      { method: 'POST', path: '/api/cash/adjust', body: { newBalanceInPaise: 99999, reason: 'Outage' } },
      { method: 'POST', path: '/api/credit-cards', body: { cardName: 'X', bankName: 'Y', creditLimitInPaise: 50000 } },
      { method: 'POST', path: '/api/credit-cards/pay-bill', body: { creditCardId: 'atlas-card-a', sourceAccountId: 'atlas-bank-a1', paymentAmountInPaise: 1000 } },
      { method: 'POST', path: '/api/transfers', body: { transferType: 'bank_to_bank', sourceAccountId: 'atlas-bank-a1', destinationAccountId: 'atlas-bank-a2', amountInPaise: 5000 } },
      { method: 'POST', path: '/api/transactions', body: { type: 'expense', amountInPaise: 5000, paymentMethod: 'Bank Account', sourceAccountId: 'atlas-bank-a1' } },
      { method: 'DELETE', path: '/api/transactions/atlas-tx-a1' },
      { method: 'POST', path: '/api/budget', body: { totalBudgetInPaise: 6000000 } },
      { method: 'POST', path: '/api/budget/total', body: { totalBudgetInPaise: 6000000 } },
      { method: 'POST', path: '/api/investments', body: { name: 'Nifty', type: 'Mutual Funds', investedAmountInPaise: 10000 } },
      { method: 'POST', path: '/api/fixed-deposits/atlas-fd-a1/withdraw', body: { withdrawalType: 'maturity', earnedInterestInPaise: 7000, destinationType: 'bank', destinationAccountId: 'atlas-bank-a1' } },
      { method: 'POST', path: '/api/emergency-fund/deposit', body: { amountInPaise: 1000, sourceAccountId: 'atlas-bank-a1' } },
      { method: 'POST', path: '/api/savings-goals', body: { name: 'Car', targetAmountInPaise: 1000000 } },
      { method: 'POST', path: '/api/notifications/mark-all-read' },
      { method: 'POST', path: '/api/notifications/trigger-check' },
    ];
    for (const reqSpec of writeAttempts) {
      const r = await fetch(`${baseUrl}${reqSpec.path}`, {
        method: reqSpec.method,
        headers: headersA,
        body: reqSpec.body ? JSON.stringify(reqSpec.body) : undefined,
      });
      assert.equal(r.status, 503, `Expected 503 on ${reqSpec.method} ${reqSpec.path} during outage`);
    }

    // Verify ZERO memoryDb mutations, ZERO JSON writes, and ZERO partial Atlas store mutations
    assert.equal(saveCallCount, 0);
    assert.equal(memDb.bankAccounts.length, memBankCountBefore);
    assert.equal(memDb.bankAccounts[0].balanceInPaise, memBalanceBefore);
    assert.equal(memDb.transactions.length, memTxCountBefore);
    assert.equal(store.transactions.length, atlasTxCountBeforeOutage);
    assert.equal(store.bankAccounts.find((b) => b.id === 'atlas-bank-a1')?.balanceInPaise, atlasBankBalBeforeOutage);

    // Also verify fail-closed when authoritative mode is configured via startup override while mongoConnected is false
    dbMod.setMongoConnectionStateForTest(false);
    dbMod.setAuthoritativeMongoOverrideForTest(true);
    const bootOutageRes = await fetch(`${baseUrl}/api/accounts`, { headers: headersA });
    assert.equal(bootOutageRes.status, 503);
    assert.equal(saveCallCount, 0);

    // 4. MID-TRANSACTION WRITE FAILURE: rolls back multi-entity transfer atomically with 503
    dbMod.setAuthoritativeMongoOverrideForTest(null);
    dbMod.setMongoConnectionStateForTest(true);
    atlasReady = true;
    store.onWrite = (collection) => {
      if (collection === 'transactions') {
        throw new Error('mongodb+srv://secret:pass@cluster.mongodb.net connection dropped mid-transaction');
      }
    };
    const midFailTransfer = await fetch(`${baseUrl}/api/transfers`, {
      method: 'POST',
      headers: headersA,
      body: JSON.stringify({
        transferType: 'bank_to_bank',
        sourceAccountId: 'atlas-bank-a1',
        destinationAccountId: 'atlas-bank-a2',
        amountInPaise: 50000,
      }),
    });
    assert.equal(midFailTransfer.status, 503);
    const midFailText = await midFailTransfer.text();
    assert.equal(midFailText.includes('secret:pass'), false);
    assert.equal(midFailText.includes('mongodb+srv'), false);
    // Source & destination bank balances rolled back intact!
    assert.equal(store.bankAccounts.find((b) => b.id === 'atlas-bank-a1')?.balanceInPaise, atlasBankBalBeforeOutage);
    assert.equal(store.bankAccounts.find((b) => b.id === 'atlas-bank-a2')?.balanceInPaise, 200000);
    assert.equal(saveCallCount, 0);

    // 5. RECONNECT RECOVERY: Atlas comes back online -> operations immediately recover using Atlas
    store.onWrite = undefined;
    const transferRecovery = await fetch(`${baseUrl}/api/transfers`, {
      method: 'POST',
      headers: headersA,
      body: JSON.stringify({
        transferType: 'bank_to_bank',
        sourceAccountId: 'atlas-bank-a1',
        destinationAccountId: 'atlas-bank-a2',
        amountInPaise: 50000,
      }),
    });
    assert.equal(transferRecovery.status, 201);
    assert.equal(store.bankAccounts.find((b) => b.id === 'atlas-bank-a1')?.balanceInPaise, 435000);
    assert.equal(store.bankAccounts.find((b) => b.id === 'atlas-bank-a2')?.balanceInPaise, 250000);
    assert.equal(saveCallCount, 0);

    // Verify AI context builder also uses Atlas & fails closed when disconnected with AUTH_DB_UNAVAILABLE
    const aiResOk = await fetch(`${baseUrl}/api/ai/status`, { headers: headersA });
    assert.equal(aiResOk.status, 200);
    atlasReady = false;
    const aiInsightsDown = await fetch(`${baseUrl}/api/ai/insights`, { headers: headersA });
    assert.equal(aiInsightsDown.status, 503);
    const aiInsightsBody: any = await aiInsightsDown.json();
    assert.equal(aiInsightsBody.code, 'AUTH_DB_UNAVAILABLE');
  } finally {
    dbMod.setMongoTestHarnessForTest(null);
    dbMod.setMongoConnectionStateForTest(false);
    dbMod.setAuthoritativeMongoOverrideForTest(null);
    server.closeAllConnections?.();
    server.close();
    dbMod.resetMemoryDbForTest();
  }
});

test('Full entity ownership isolation (accounts, cards, budgets, investments, FDs, goals, transactions) & mid-read driver failure 503', async () => {
  limiterMod.resetAllRateLimitersForTest();
  dbMod.resetMemoryDbForTest();
  saveCallCount = 0;

  const { userA, userB, store } = seedAtlasStoreWithTwoUsers();
  const currentMonthYear = `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}`;
  store.budgetAllocations.push({
    id: `budget-${userB.id}-${currentMonthYear}`,
    userId: userB.id,
    monthYear: currentMonthYear,
    totalBudgetInPaise: 9900000,
    essentialBudgetInPaise: 5000000,
    funBudgetInPaise: 1000000,
    investmentBudgetInPaise: 2000000,
    emergencyBudgetInPaise: 1000000,
    savingsBudgetInPaise: 900000,
    carryForwardEnabled: false,
  });

  const tokenA = signAccessToken(userA);
  const headersA = { Authorization: `Bearer ${tokenA}`, 'Content-Type': 'application/json' };
  dbMod.setMongoConnectionStateForTest(true);
  dbMod.setMongoTestHarnessForTest({ authoritativeReady: true, financialStore: store });

  const { server, baseUrl } = await listenApp();
  try {
    // 1. Account ownership
    assert.equal((await fetch(`${baseUrl}/api/accounts/atlas-bank-b1`, { method: 'PUT', headers: headersA, body: JSON.stringify({ bankName: 'Pwned' }) })).status, 404);
    assert.equal((await fetch(`${baseUrl}/api/accounts/atlas-bank-b1/close`, { method: 'POST', headers: headersA })).status, 404);
    assert.equal(store.bankAccounts.find((b) => b.id === 'atlas-bank-b1')?.bankName, 'Atlas ICICI');

    // 2. Credit card ownership
    assert.equal((await fetch(`${baseUrl}/api/credit-cards/atlas-card-b`, { method: 'PUT', headers: headersA, body: JSON.stringify({ cardName: 'Pwned' }) })).status, 404);
    assert.equal((await fetch(`${baseUrl}/api/credit-cards/pay-bill`, { method: 'POST', headers: headersA, body: JSON.stringify({ creditCardId: 'atlas-card-b', sourceAccountId: 'atlas-bank-a1', paymentAmountInPaise: 1000 }) })).status, 404);
    assert.equal(store.bankAccounts.find((b) => b.id === 'atlas-bank-a1')?.balanceInPaise, 500000);

    // 3. Budget isolation (User A gets own budget, not User B's ₹99,000 budget)
    const budgetA: any = await (await fetch(`${baseUrl}/api/budget`, { headers: headersA })).json();
    assert.notEqual(budgetA.totalBudgetPaise, 9900000);

    // 4. Investment ownership
    assert.equal((await fetch(`${baseUrl}/api/investments/atlas-inv-b1`, { method: 'PUT', headers: headersA, body: JSON.stringify({ currentValueInPaise: 1 }) })).status, 404);
    assert.equal((await fetch(`${baseUrl}/api/investments/atlas-inv-b1`, { method: 'DELETE', headers: headersA })).status, 404);
    assert.equal(store.investments.find((i) => i.id === 'atlas-inv-b1')?.currentValueInPaise, 350000);

    // 5. FD ownership
    assert.equal((await fetch(`${baseUrl}/api/fixed-deposits/atlas-fd-b1`, { method: 'PUT', headers: headersA, body: JSON.stringify({ fdName: 'Pwned' }) })).status, 404);
    assert.equal((await fetch(`${baseUrl}/api/fixed-deposits/atlas-fd-b1`, { method: 'DELETE', headers: headersA })).status, 404);
    assert.equal(store.fixedDeposits.find((f) => f.id === 'atlas-fd-b1')?.fdName, 'B Fixed Deposit');

    // 6. Savings Goal ownership
    const goalsA: any[] = await (await fetch(`${baseUrl}/api/savings-goals`, { headers: headersA })).json();
    assert.equal(goalsA.length, 0);
    assert.equal((await fetch(`${baseUrl}/api/savings-goals/atlas-goal-b1/contribute`, { method: 'POST', headers: headersA, body: JSON.stringify({ amountInPaise: 5000, sourceAccountId: 'atlas-bank-a1' }) })).status, 404);
    assert.equal((await fetch(`${baseUrl}/api/savings-goals/atlas-goal-b1`, { method: 'DELETE', headers: headersA })).status, 404);
    assert.equal(store.savingsGoals.find((g) => g.id === 'atlas-goal-b1')?.savedAmountInPaise, 100000);

    // 7. Transaction ownership
    assert.equal((await fetch(`${baseUrl}/api/transactions/atlas-tx-b1`, { method: 'PUT', headers: headersA, body: JSON.stringify({ amountInPaise: 1 }) })).status, 404);
    assert.equal(store.transactions.find((t) => t.id === 'atlas-tx-b1')?.amountInPaise, 450000);

    // 8. Driver read error mid-operation -> sanitized 503 with zero memory fallback
    store.onRead = () => {
      throw new Error('mongodb+srv://dbuser:secretpass@cluster0.mongodb.net socket ETIMEDOUT');
    };
    const rAccounts = await fetch(`${baseUrl}/api/accounts`, { headers: headersA });
    assert.equal(rAccounts.status, 503);
    const rSummary = await fetch(`${baseUrl}/api/dashboard/summary`, { headers: headersA });
    assert.equal(rSummary.status, 503);
    const errText = await rSummary.text();
    assert.equal(errText.includes('secretpass'), false);
    assert.equal(errText.includes('mongodb+srv'), false);
    assert.equal(saveCallCount, 0);
  } finally {
    dbMod.setMongoTestHarnessForTest(null);
    dbMod.setMongoConnectionStateForTest(false);
    server.closeAllConnections?.();
    server.close();
    dbMod.resetMemoryDbForTest();
  }
});

test('Concurrent transfers, idempotency deduplication, FD/Tx mid-transaction rollback, and transaction patch safety', async () => {
  limiterMod.resetAllRateLimitersForTest();
  dbMod.resetMemoryDbForTest();
  saveCallCount = 0;

  const { userA, store } = seedAtlasStoreWithTwoUsers();
  const tokenA = signAccessToken(userA);
  const headersA = { Authorization: `Bearer ${tokenA}`, 'Content-Type': 'application/json' };
  dbMod.setMongoConnectionStateForTest(true);
  dbMod.setMongoTestHarnessForTest({ authoritativeReady: true, financialStore: store });

  const { server, baseUrl } = await listenApp();
  try {
    // 1. Concurrent duplicate idempotent transfers -> only one succeeds (201), duplicate gets 409
    const [dupA, dupB] = await Promise.all([
      fetch(`${baseUrl}/api/transfers`, {
        method: 'POST',
        headers: headersA,
        body: JSON.stringify({
          transferType: 'bank_to_bank',
          sourceAccountId: 'atlas-bank-a1',
          destinationAccountId: 'atlas-bank-a2',
          amountInPaise: 100000,
          idempotencyKey: 'idem-concurrent-transfer-1',
        }),
      }),
      fetch(`${baseUrl}/api/transfers`, {
        method: 'POST',
        headers: headersA,
        body: JSON.stringify({
          transferType: 'bank_to_bank',
          sourceAccountId: 'atlas-bank-a1',
          destinationAccountId: 'atlas-bank-a2',
          amountInPaise: 100000,
          idempotencyKey: 'idem-concurrent-transfer-1',
        }),
      }),
    ]);
    assert.deepEqual([dupA.status, dupB.status].sort(), [201, 409]);
    assert.equal(store.bankAccounts.find((b) => b.id === 'atlas-bank-a1')?.balanceInPaise, 400000);
    assert.equal(store.bankAccounts.find((b) => b.id === 'atlas-bank-a2')?.balanceInPaise, 300000);

    // 2. Concurrent distinct transfers without idempotencyKey -> serialized by withUserLock, no lost update
    const [c1, c2] = await Promise.all([
      fetch(`${baseUrl}/api/transfers`, {
        method: 'POST',
        headers: headersA,
        body: JSON.stringify({
          transferType: 'bank_to_bank',
          sourceAccountId: 'atlas-bank-a1',
          destinationAccountId: 'atlas-bank-a2',
          amountInPaise: 50000,
        }),
      }),
      fetch(`${baseUrl}/api/transfers`, {
        method: 'POST',
        headers: headersA,
        body: JSON.stringify({
          transferType: 'bank_to_bank',
          sourceAccountId: 'atlas-bank-a1',
          destinationAccountId: 'atlas-bank-a2',
          amountInPaise: 50000,
        }),
      }),
    ]);
    assert.equal(c1.status, 201);
    assert.equal(c2.status, 201);
    assert.equal(store.bankAccounts.find((b) => b.id === 'atlas-bank-a1')?.balanceInPaise, 300000);
    assert.equal(store.bankAccounts.find((b) => b.id === 'atlas-bank-a2')?.balanceInPaise, 400000);

    // 3. Transaction update rejects invalid amount & ignores injected status/userId tampering
    const badUpdate = await fetch(`${baseUrl}/api/transactions/atlas-tx-a1`, {
      method: 'PUT',
      headers: headersA,
      body: JSON.stringify({ amountInPaise: -500 }),
    });
    assert.equal(badUpdate.status, 400);

    const safeUpdate = await fetch(`${baseUrl}/api/transactions/atlas-tx-a1`, {
      method: 'PUT',
      headers: headersA,
      body: JSON.stringify({ amountInPaise: 30000, status: 'Reversed', userId: 'evil-other-user' }),
    });
    assert.equal(safeUpdate.status, 200);
    const updatedTxJson: any = await safeUpdate.json();
    assert.equal(updatedTxJson.status, 'Completed');
    assert.equal(updatedTxJson.userId, userA.id);
    assert.equal(store.bankAccounts.find((b) => b.id === 'atlas-bank-a1')?.balanceInPaise, 295000);

    // 4. Mid-transaction rollback on FD withdrawal (write fails when inserting tx after updating bank & FD)
    store.onWrite = (collection) => {
      if (collection === 'transactions') {
        throw new Error('Simulated Atlas write failure halfway through FD withdrawal');
      }
    };
    const fdWithdrawFail = await fetch(`${baseUrl}/api/fixed-deposits/atlas-fd-a1/withdraw`, {
      method: 'POST',
      headers: headersA,
      body: JSON.stringify({
        withdrawalType: 'maturity',
        earnedInterestInPaise: 7186,
        destinationType: 'bank',
        destinationAccountId: 'atlas-bank-a1',
      }),
    });
    assert.equal(fdWithdrawFail.status, 503);
    assert.equal(store.fixedDeposits.find((f) => f.id === 'atlas-fd-a1')?.status, 'Active');
    assert.equal(store.bankAccounts.find((b) => b.id === 'atlas-bank-a1')?.balanceInPaise, 295000);

    // 5. Mid-transaction rollback on transaction update
    const txUpdateFail = await fetch(`${baseUrl}/api/transactions/atlas-tx-a1`, {
      method: 'PUT',
      headers: headersA,
      body: JSON.stringify({ amountInPaise: 50000 }),
    });
    assert.equal(txUpdateFail.status, 503);
    assert.equal(store.bankAccounts.find((b) => b.id === 'atlas-bank-a1')?.balanceInPaise, 295000);
    assert.equal(store.transactions.find((t) => t.id === 'atlas-tx-a1')?.amountInPaise, 30000);
    assert.equal(saveCallCount, 0);
  } finally {
    dbMod.setMongoTestHarnessForTest(null);
    dbMod.setMongoConnectionStateForTest(false);
    server.closeAllConnections?.();
    server.close();
    dbMod.resetMemoryDbForTest();
  }
});

test('Scheduler & AI Context fail closed during Atlas outage, avoid duplicate alerts under concurrent runs, and recover on reconnect', async () => {
  limiterMod.resetAllRateLimitersForTest();
  dbMod.resetMemoryDbForTest();
  saveCallCount = 0;

  const { userA, store } = seedAtlasStoreWithTwoUsers();
  // Configure User A for maturing FD (<7 days) and low balance alert
  store.fixedDeposits[0].maturityDate = new Date(Date.now() + 4 * 86_400_000).toISOString();
  store.bankAccounts[0].balanceInPaise = 100000; // ₹1,000 < ₹2,000 low-balance threshold

  let atlasReady = false;
  dbMod.setMongoConnectionStateForTest(true);
  dbMod.setMongoTestHarnessForTest({
    get authoritativeReady() {
      return atlasReady;
    },
    financialStore: store,
  });

  try {
    // 1. Outage: Scheduler and AI Context fail closed with DatabaseUnavailableError and ZERO writes/mutations
    await assert.rejects(
      () => schedulerMod.SchedulerService.runChecks(userA.id),
      (err: any) => err?.name === 'DatabaseUnavailableError' && err?.status === 503
    );
    await assert.rejects(
      () => aiContextMod.buildSanitizedAiFinancialContext(userA.id),
      (err: any) => err?.name === 'DatabaseUnavailableError' && err?.status === 503
    );
    assert.equal(store.notifications.length, 0);
    assert.deepEqual(store.fixedDeposits[0].remindersSent, []);
    assert.equal(saveCallCount, 0);

    // 2. Reconnect: Concurrent scheduler runs deduplicate cleanly and persist single alert set in Atlas
    atlasReady = true;
    await Promise.all([
      schedulerMod.SchedulerService.runChecks(userA.id),
      schedulerMod.SchedulerService.runChecks(userA.id),
    ]);
    assert.deepEqual(store.fixedDeposits[0].remindersSent, ['7d']);
    const fdNotifs = store.notifications.filter((n) => n.userId === userA.id && n.type === 'fd_maturity');
    const lowBalNotifs = store.notifications.filter((n) => n.userId === userA.id && n.type === 'low_balance');
    assert.equal(fdNotifs.length, 1);
    assert.equal(lowBalNotifs.length, 1);

    // 3. Reconnected AI Context reads authoritative Atlas store and succeeds
    const aiCtx = await aiContextMod.buildSanitizedAiFinancialContext(userA.id);
    assert.equal(aiCtx.verifiedSnapshot.bankBalanceInr, 3000); // ₹1,000 + ₹2,000 from Atlas store
    assert.equal(saveCallCount, 0);
  } finally {
    dbMod.setMongoTestHarnessForTest(null);
    dbMod.setMongoConnectionStateForTest(false);
    dbMod.resetMemoryDbForTest();
  }
});

test('Local development mode (no MONGODB_URI): memory + isolated JSON persistence works as intended without touching real .data/db.json', async () => {
  limiterMod.resetAllRateLimitersForTest();
  dbMod.setMongoTestHarnessForTest(null);
  dbMod.setMongoConnectionStateForTest(false);
  dbMod.setAuthoritativeMongoOverrideForTest(null);
  dbMod.resetMemoryDbForTest();
  saveCallCount = 0;

  // Enable disk persistence strictly inside ISOLATED_TEST_DIR (never real .data/db.json)
  dbMod.setDatabasePersistenceForTest({
    enabled: true,
    dataDirOverride: ISOLATED_TEST_DIR,
    onSave: () => {
      saveCallCount += 1;
    },
  });

  const localUser = createUserFixture('local-dev-u1', 'localdev@example.com', 'Local Dev');
  dbMod.getDb().users.push(localUser);
  const token = signAccessToken(localUser);

  const { server, baseUrl } = await listenApp();
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

  try {
    const createBank = await fetch(`${baseUrl}/api/accounts`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        bankName: 'Local Dev Bank',
        accountHolderName: 'Local Dev',
        openingBalanceInPaise: 250000,
      }),
    });
    assert.equal(createBank.status, 201);
    const createdBank: any = await createBank.json();
    assert.equal(createdBank.balanceInPaise, 250000);

    const listBanks: any[] = await (await fetch(`${baseUrl}/api/accounts`, { headers })).json();
    assert.equal(listBanks.length, 1);
    assert.equal(listBanks[0].bankName, 'Local Dev Bank');
    assert.ok(saveCallCount >= 1);

    const isolatedDbPath = path.join(ISOLATED_TEST_DIR, 'db.json');
    assert.equal(fs.existsSync(isolatedDbPath), true);
    const diskParsed = JSON.parse(fs.readFileSync(isolatedDbPath, 'utf-8'));
    assert.equal(diskParsed.bankAccounts.length, 1);
    assert.equal(dbMod.getBlockedRealDbWriteCountForTest(), 0);
  } finally {
    dbMod.setDatabasePersistenceForTest({
      enabled: false,
      dataDirOverride: ISOLATED_TEST_DIR,
      onSave: () => {
        saveCallCount += 1;
      },
    });
    server.closeAllConnections?.();
    server.close();
    dbMod.resetMemoryDbForTest();
  }
});
