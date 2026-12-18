import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import type { IUser } from '../../types.js';
import type { FinancialMongoTestStore } from '../../db.js';

// Establish isolated test environment BEFORE dynamically importing backend modules.
const ISOLATED_TEST_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'finpulse-round8-'));
const PREV_ENV = {
  NODE_ENV: process.env.NODE_ENV,
  FINPULSE_DATA_DIR: process.env.FINPULSE_DATA_DIR,
  BACKUP_DIR: process.env.BACKUP_DIR,
  FINPULSE_SKIP_AUTOSTART: process.env.FINPULSE_SKIP_AUTOSTART,
  FINPULSE_DISABLE_SCHEDULER: process.env.FINPULSE_DISABLE_SCHEDULER,
};

process.env.NODE_ENV = 'test';
process.env.FINPULSE_DATA_DIR = ISOLATED_TEST_DIR;
process.env.BACKUP_DIR = path.join(ISOLATED_TEST_DIR, 'backups');
process.env.FINPULSE_SKIP_AUTOSTART = 'true';
process.env.FINPULSE_DISABLE_SCHEDULER = 'true';

type DbModule = typeof import('../../db.js');
type ServerModule = typeof import('../../server.standalone.js');
type SecurityConfigModule = typeof import('../securityConfig.js');
type RateLimiterModule = typeof import('../rateLimiter.js');
type SchedulerModule = typeof import('../scheduler.js');

let dbMod: DbModule;
let serverMod: ServerModule;
let secMod: SecurityConfigModule;
let limiterMod: RateLimiterModule;
let schedulerMod: SchedulerModule;

let saveCallCount = 0;

before(async () => {
  [dbMod, serverMod, secMod, limiterMod, schedulerMod] = await Promise.all([
    import('../../db.js'),
    import('../../server.standalone.js'),
    import('../securityConfig.js'),
    import('../rateLimiter.js'),
    import('../scheduler.js'),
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

function createUserFixture(id: string, email: string, name: string, role: 'user' | 'admin' = 'user'): IUser {
  return {
    id,
    name,
    email,
    passwordHash: bcrypt.hashSync('Password@123', 4),
    isVerified: true,
    role,
    accountStatus: 'active',
    lockUntil: null,
    currency: 'INR',
    monthlyBudgetInPaise: 5000000,
    reminderDayOfMonth: 15,
    emailNotificationsEnabled: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

function createEmptyStore(users: IUser[] = []): FinancialMongoTestStore {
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
    emailVerifications: [],
    refreshTokens: [],
  };
}

function signAccessToken(user: IUser): string {
  const { jwtSecret } = secMod.resolveJwtSecrets(process.env);
  return jwt.sign({ id: user.id, email: user.email, role: user.role }, jwtSecret, { expiresIn: '5m' });
}

function hashOtp(purpose: 'verify' | 'reset', email: string, otp: string): string {
  return crypto
    .createHash('sha256')
    .update(`${purpose}:${email.trim().toLowerCase()}:${otp.trim()}`)
    .digest('hex');
}

function hashToken(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

async function listenApp(): Promise<{ server: http.Server; baseUrl: string }> {
  const app = serverMod.createStandaloneApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as any;
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

test('Round 8 Finding A & E: Financial input validation, zero account balance, profile mass-assignment prevention, and secure UUID IDs', async () => {
  limiterMod.resetAllRateLimitersForTest();
  dbMod.resetMemoryDbForTest();
  saveCallCount = 0;

  const user = createUserFixture('r8-user-1', 'r8user@example.com', 'Original Name', 'user');
  const store = createEmptyStore([user]);
  dbMod.setMongoConnectionStateForTest(true);
  dbMod.setMongoTestHarnessForTest({ authoritativeReady: true, financialStore: store });

  const { server, baseUrl } = await listenApp();
  const headers = { Authorization: `Bearer ${signAccessToken(user)}`, 'Content-Type': 'application/json' };

  try {
    // 1. POST /api/accounts rejects negative, NaN/string, float, null, and accepts valid 0 balance
    for (const badBalance of [-1, -50000, 'abc', '', null, true, 12.5, '100abc']) {
      const res = await fetch(`${baseUrl}/api/accounts`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          bankName: 'HDFC',
          accountHolderName: 'Original Name',
          openingBalanceInPaise: badBalance,
        }),
      });
      assert.equal(res.status, 400, `Expected 400 for openingBalanceInPaise=${JSON.stringify(badBalance)}`);
    }

    // Infinity / NaN serialized as JSON null would fail above; test non-finite strings explicitly too
    for (const nonFinite of ['NaN', 'Infinity', '-Infinity']) {
      const res = await fetch(`${baseUrl}/api/accounts`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          bankName: 'HDFC',
          accountHolderName: 'Original Name',
          openingBalanceInPaise: nonFinite,
        }),
      });
      assert.equal(res.status, 400);
    }

    // Zero opening balance succeeds and receives a cryptographic UUID ID
    const [zeroAccRes, concurrentAccRes] = await Promise.all([
      fetch(`${baseUrl}/api/accounts`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          bankName: 'Zero Balance Bank',
          accountHolderName: 'Original Name',
          openingBalanceInPaise: 0,
        }),
      }),
      fetch(`${baseUrl}/api/accounts`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          bankName: 'Concurrent Bank',
          accountHolderName: 'Original Name',
          openingBalanceInPaise: 15000,
        }),
      }),
    ]);
    assert.equal(zeroAccRes.status, 201);
    assert.equal(concurrentAccRes.status, 201);
    const zeroAcc: any = await zeroAccRes.json();
    const concAcc: any = await concurrentAccRes.json();
    assert.equal(zeroAcc.balanceInPaise, 0);
    assert.equal(zeroAcc.openingBalanceInPaise, 0);
    assert.match(zeroAcc.id, /^bank-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    assert.notEqual(zeroAcc.id, concAcc.id);

    // 2. POST /api/credit-cards rejects 0, negative, float, and invalid string limits before DB write
    const cardsBefore = store.creditCards.length;
    for (const badLimit of [0, -100, -50000, 'invalid', '', null, false, 99.95, 'NaN', 'Infinity']) {
      const res = await fetch(`${baseUrl}/api/credit-cards`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          cardName: 'Test Card',
          bankName: 'HDFC',
          creditLimitInPaise: badLimit,
        }),
      });
      assert.equal(res.status, 400, `Expected 400 for creditLimitInPaise=${JSON.stringify(badLimit)}`);
    }
    assert.equal(store.creditCards.length, cardsBefore);

    const okCardRes = await fetch(`${baseUrl}/api/credit-cards`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        cardName: 'Millennia',
        bankName: 'HDFC',
        creditLimitInPaise: 250000,
      }),
    });
    assert.equal(okCardRes.status, 201);
    const okCard: any = await okCardRes.json();
    assert.equal(okCard.creditLimitInPaise, 250000);
    assert.equal(okCard.availableCreditInPaise, 250000);
    assert.match(okCard.id, /^cc-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

    // 3. POST /api/budget validates totalBudgetInPaise, all 5 categories, and monthYear
    for (const field of [
      'essentialBudgetInPaise',
      'funBudgetInPaise',
      'investmentBudgetInPaise',
      'emergencyBudgetInPaise',
      'savingsBudgetInPaise',
    ]) {
      for (const badVal of [-1, 'bad', 10.5, null, 'Infinity']) {
        const res = await fetch(`${baseUrl}/api/budget`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ monthYear: '2026-12', [field]: badVal }),
        });
        assert.equal(res.status, 400, `Expected 400 for ${field}=${JSON.stringify(badVal)}`);
      }
    }
    const badTotalRes = await fetch(`${baseUrl}/api/budget`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ monthYear: '2026-12', totalBudgetInPaise: 0 }),
    });
    assert.equal(badTotalRes.status, 400);

    const badMonthRes = await fetch(`${baseUrl}/api/budget`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ monthYear: '2026-13', essentialBudgetInPaise: 1000 }),
    });
    assert.equal(badMonthRes.status, 400);

    const validBudgetRes = await fetch(`${baseUrl}/api/budget`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        monthYear: '2026-12',
        totalBudgetInPaise: 6000000,
        essentialBudgetInPaise: 0,
        funBudgetInPaise: 500000,
        investmentBudgetInPaise: 1500000,
        emergencyBudgetInPaise: 500000,
        savingsBudgetInPaise: 500000,
        carryForwardEnabled: false,
      }),
    });
    assert.equal(validBudgetRes.status, 200);

    // 4. PUT /api/auth/profile validates types/ranges and blocks mass assignment of protected properties
    for (const badProfile of [
      { name: 'A' },
      { currency: 'INVALID' },
      { monthlyBudgetInPaise: -100 },
      { monthlyBudgetInPaise: 0 },
      { reminderDayOfMonth: 35 },
      { reminderDayOfMonth: 0 },
      { emailNotificationsEnabled: 'yes' },
    ]) {
      const res = await fetch(`${baseUrl}/api/auth/profile`, {
        method: 'PUT',
        headers,
        body: JSON.stringify(badProfile),
      });
      assert.equal(res.status, 400, `Expected 400 for profile payload=${JSON.stringify(badProfile)}`);
    }

    const massAssignRes = await fetch(`${baseUrl}/api/auth/profile`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        name: 'Updated Name',
        currency: 'usd',
        monthlyBudgetInPaise: 7500000,
        reminderDayOfMonth: 10,
        emailNotificationsEnabled: false,
        role: 'admin',
        isAdmin: true,
        isVerified: false,
        accountStatus: 'suspended',
        lockUntil: Date.now() + 999999,
        id: 'hijacked-id',
      }),
    });
    assert.equal(massAssignRes.status, 200);
    const profBody: any = await massAssignRes.json();
    assert.equal(profBody.user.name, 'Updated Name');
    assert.equal(profBody.user.currency, 'USD');
    assert.equal(profBody.user.isAdmin, false);
    const storedUser = store.users!.find((u) => u.email === 'r8user@example.com')!;
    assert.equal(storedUser.id, 'r8-user-1');
    assert.equal(storedUser.role, 'user');
    assert.equal(storedUser.isVerified, true);
    assert.equal(storedUser.accountStatus, 'active');
    assert.equal(storedUser.lockUntil, null);

    // 5. Secure IDs on cash wallet & investments
    const wallet = await dbMod.getOrCreateCashWalletForUser(user.id);
    assert.match(wallet.id, /^cash-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

    const invRes = await fetch(`${baseUrl}/api/investments`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Nifty ETF', type: 'Stocks', investedAmountInPaise: 50000 }),
    });
    assert.equal(invRes.status, 201);
    const invBody: any = await invRes.json();
    assert.match(invBody.id, /^inv-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    assert.equal(saveCallCount, 0);
  } finally {
    dbMod.setMongoTestHarnessForTest(null);
    dbMod.setMongoConnectionStateForTest(false);
    server.closeAllConnections?.();
    server.close();
    dbMod.resetMemoryDbForTest();
  }
});

test('Round 8 Finding B: Concurrent OTP consumption, replay/expiry/purpose checks, and transactional rollback + idempotent retry during starter failure', async () => {
  limiterMod.resetAllRateLimitersForTest();
  dbMod.resetMemoryDbForTest();
  saveCallCount = 0;

  const store = createEmptyStore([]);
  dbMod.setMongoConnectionStateForTest(true);
  dbMod.setMongoTestHarnessForTest({ authoritativeReady: true, financialStore: store });

  const { server, baseUrl } = await listenApp();

  try {
    // 1. Concurrent OTP verification & replay prevention
    const concEmail = 'concurrent-otp@example.com';
    const otp = '482913';
    store.emailVerifications!.push({
      id: 'verif-conc-1',
      email: concEmail,
      name: 'Concurrent User',
      passwordHash: bcrypt.hashSync('Password@123', 4),
      otpHash: hashOtp('verify', concEmail, otp),
      purpose: 'verify',
      expiresAt: Date.now() + 300_000,
      attempts: 0,
      verified: false,
      lastSentAt: Date.now(),
      createdAt: new Date().toISOString(),
    });

    const [resA, resB] = await Promise.all([
      fetch(`${baseUrl}/api/auth/verify-email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: concEmail, otp }),
      }),
      fetch(`${baseUrl}/api/auth/verify-email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: concEmail, otp }),
      }),
    ]);

    const statuses = [resA.status, resB.status].sort();
    assert.equal(statuses.filter((s) => s === 200).length, 1);
    assert.ok(statuses[1] === 400 || statuses[1] === 409);
    assert.equal(store.users!.filter((u) => u.email === concEmail).length, 1);
    assert.equal(store.bankAccounts.length, 1);
    assert.equal(store.cashWallets.length, 1);
    assert.equal(store.emergencyFunds.length, 1);
    assert.equal(store.refreshTokens!.length, 1);
    assert.match(store.refreshTokens![0].id, /^token-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

    // Sequential replay fails cleanly
    const replayRes = await fetch(`${baseUrl}/api/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: concEmail, otp }),
    });
    assert.equal(replayRes.status, 409);

    // 2. Expired OTP & invalid purpose rejection
    const expEmail = 'expired-otp@example.com';
    store.emailVerifications!.push({
      id: 'verif-exp-1',
      email: expEmail,
      name: 'Expired User',
      passwordHash: 'hash',
      otpHash: hashOtp('verify', expEmail, '111222'),
      purpose: 'verify',
      expiresAt: Date.now() - 10_000,
      attempts: 0,
      verified: false,
      lastSentAt: Date.now() - 70_000,
      createdAt: new Date().toISOString(),
    });
    const expRes = await fetch(`${baseUrl}/api/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: expEmail, otp: '111222' }),
    });
    assert.equal(expRes.status, 400);
    assert.equal(((await expRes.json()) as any).code, 'OTP_EXPIRED');

    const badPurposeEmail = 'purpose-otp@example.com';
    store.emailVerifications!.push({
      id: 'verif-purp-1',
      email: badPurposeEmail,
      name: 'Wrong Purpose',
      passwordHash: 'hash',
      otpHash: hashOtp('verify', badPurposeEmail, '333444'),
      purpose: 'reset' as any,
      expiresAt: Date.now() + 300_000,
      attempts: 0,
      verified: false,
      lastSentAt: Date.now(),
      createdAt: new Date().toISOString(),
    });
    const purpRes = await fetch(`${baseUrl}/api/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: badPurposeEmail, otp: '333444' }),
    });
    assert.equal(purpRes.status, 400);
    assert.equal(((await purpRes.json()) as any).code, 'INVALID_OTP_PURPOSE');

    // 3. Atlas failure during starter-account creation rolls back user activation, preserves OTP, and allows idempotent retry without duplicates
    limiterMod.resetAllRateLimitersForTest();
    const failEmail = 'starter-fail@example.com';
    const failOtp = '654321';
    store.emailVerifications!.push({
      id: 'verif-fail-1',
      email: failEmail,
      name: 'Starter Fail User',
      passwordHash: bcrypt.hashSync('Password@123', 4),
      otpHash: hashOtp('verify', failEmail, failOtp),
      purpose: 'verify',
      expiresAt: Date.now() + 300_000,
      attempts: 0,
      verified: false,
      lastSentAt: Date.now(),
      createdAt: new Date().toISOString(),
    });

    store.onWrite = async (col) => {
      if (col === 'bankAccounts') {
        throw new dbMod.DatabaseUnavailableError('mongodb://user:pass@atlas-cluster:27017 write outage');
      }
    };

    const failVerifyRes = await fetch(`${baseUrl}/api/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: failEmail, otp: failOtp }),
    });
    assert.equal(failVerifyRes.status, 503);
    const failBody: any = await failVerifyRes.json();
    assert.equal(failBody.code, 'AUTH_DB_UNAVAILABLE');
    assert.doesNotMatch(failBody.error, /mongodb:\/\/|user:pass|atlas-cluster/i);
    // Partial user was rolled back and not committed without starter accounts
    assert.equal(store.users!.some((u) => u.email === failEmail), false);
    assert.equal(store.bankAccounts.length, 1); // Only concEmail's bank remains

    // Recover Atlas -> retry succeeds cleanly with zero duplicate starter accounts
    store.onWrite = undefined;
    const retryVerifyRes = await fetch(`${baseUrl}/api/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: failEmail, otp: failOtp }),
    });
    assert.equal(retryVerifyRes.status, 200);
    const newUser = store.users!.find((u) => u.email === failEmail)!;
    assert.equal(newUser.isVerified, true);
    assert.equal(store.bankAccounts.filter((b) => b.userId === newUser.id).length, 1);
    assert.equal(store.cashWallets.filter((w) => w.userId === newUser.id).length, 1);
    assert.equal(store.emergencyFunds.filter((e) => e.userId === newUser.id).length, 1);
    assert.equal(saveCallCount, 0);
  } finally {
    dbMod.setMongoTestHarnessForTest(null);
    dbMod.setMongoConnectionStateForTest(false);
    server.closeAllConnections?.();
    server.close();
    dbMod.resetMemoryDbForTest();
  }
});

test('Round 8 Finding C, D & F: Password reset revocation failure 503, Atlas diagnostics failure 503, and error sanitization', async () => {
  limiterMod.resetAllRateLimitersForTest();
  dbMod.resetMemoryDbForTest();
  saveCallCount = 0;

  const adminUser = createUserFixture('r8-admin', 'r8admin@example.com', 'R8 Admin', 'admin');
  const resetUser = createUserFixture('r8-reset', 'r8reset@example.com', 'R8 Reset', 'user');
  const oldPasswordHash = resetUser.passwordHash;
  const resetOtp = '778899';
  resetUser.resetPasswordOtp = hashOtp('reset', resetUser.email, resetOtp);
  resetUser.resetPasswordExpires = Date.now() + 300_000;
  resetUser.resetPasswordAttempts = 0;

  const store = createEmptyStore([adminUser, resetUser]);
  store.refreshTokens!.push({
    id: 'tok-active-1',
    userId: resetUser.id,
    tokenHash: hashToken('existing-active-refresh-token'),
    expiresAt: new Date(Date.now() + 86400_000).toISOString(),
    revoked: false,
    createdAt: new Date().toISOString(),
  });

  let failTokenRevocation = true;
  let failDiagnostics = false;

  store.onWrite = async (col) => {
    if (col === 'refreshTokens' && failTokenRevocation) {
      throw new dbMod.DatabaseUnavailableError('Simulated Atlas outage during refresh token revocation');
    }
  };

  dbMod.setMongoConnectionStateForTest(true);
  dbMod.setMongoTestHarnessForTest({
    authoritativeReady: true,
    financialStore: store,
    diagnosticsCountDriver: async () => {
      if (failDiagnostics) {
        throw new Error('mongodb+srv://admin:SuperSecretPass@prod-cluster.mongodb.net/finpulse countDocuments timed out');
      }
      return {
        atlasCounts: {
          users: 2,
          bankAccounts: 0,
          cashWallets: 0,
          creditCards: 0,
          transactions: 0,
          budgetAllocations: 0,
          investments: 0,
          fixedDeposits: 0,
          emergencyFunds: 0,
          savingsGoals: 0,
        },
        migration: null,
      };
    },
  });

  const { server, baseUrl } = await listenApp();

  try {
    // 1. Password reset fails closed with 503 if refresh token revocation fails, rolling back password update
    const resetFailRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: resetUser.email,
        otp: resetOtp,
        newPassword: 'NewStrongPassword@999',
      }),
    });
    assert.equal(resetFailRes.status, 503);
    const resetFailBody: any = await resetFailRes.json();
    assert.equal(resetFailBody.code, 'AUTH_DB_UNAVAILABLE');
    assert.doesNotMatch(resetFailBody.error, /mongodb|SuperSecret/i);
    // Password was rolled back and old refresh token was not orphaned under false 200
    const userAfterFail = await dbMod.findUserById(resetUser.id, { strictExact: true });
    assert.equal(userAfterFail?.passwordHash, oldPasswordHash);

    // Recover revocation -> reset succeeds and revokes all user refresh tokens atomically
    failTokenRevocation = false;
    limiterMod.resetAllRateLimitersForTest();
    const resetOkRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: resetUser.email,
        otp: resetOtp,
        newPassword: 'NewStrongPassword@999',
      }),
    });
    assert.equal(resetOkRes.status, 200);
    const oldTokenStillValid = await dbMod.findRefreshTokenByHash(hashToken('existing-active-refresh-token'));
    assert.equal(oldTokenStillValid, null);

    // 2. Atlas diagnostics: healthy authoritative mode omits memoryDbCounts; failure returns 503 sanitized without leaking URI/secrets
    const adminHeaders = { Authorization: `Bearer ${signAccessToken(adminUser)}`, 'Content-Type': 'application/json' };
    const diagOk = await fetch(`${baseUrl}/api/system/atlas-diagnostics`, { headers: adminHeaders });
    assert.equal(diagOk.status, 200);
    const diagOkBody: any = await diagOk.json();
    assert.equal(diagOkBody.status, 'ok');
    assert.equal(diagOkBody.atlasCounts.users, 2);
    assert.equal(diagOkBody.memoryDbCounts, undefined);

    failDiagnostics = true;
    const diagFail = await fetch(`${baseUrl}/api/system/atlas-diagnostics`, { headers: adminHeaders });
    assert.equal(diagFail.status, 503);
    const diagFailBody: any = await diagFail.json();
    assert.equal(diagFailBody.status, 'unavailable');
    assert.equal(diagFailBody.code, 'ATLAS_DIAGNOSTICS_UNAVAILABLE');
    assert.doesNotMatch(JSON.stringify(diagFailBody), /SuperSecretPass|prod-cluster|mongodb\+srv/i);

    // 3. Error sanitization on admin backup verify (invalid snapshot returns sanitized message without fs paths)
    const verifyBackupFail = await fetch(`${baseUrl}/api/admin/security/backup/verify`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ fileName: 'nonexistent.enc.json' }),
    });
    assert.equal(verifyBackupFail.status, 400);
    const verifyBackupBody: any = await verifyBackupFail.json();
    assert.equal(verifyBackupBody.valid, false);
    assert.doesNotMatch(verifyBackupBody.error, /[A-Z]:\\|\/var\/|nonexistent\.enc\.json/i);

    // Unmatched /api route returns sanitized JSON 404
    const notFoundRes = await fetch(`${baseUrl}/api/definitely-missing-route`);
    assert.equal(notFoundRes.status, 404);
    const notFoundBody: any = await notFoundRes.json();
    assert.equal(notFoundBody.status, 404);
    assert.equal(saveCallCount, 0);
  } finally {
    dbMod.setMongoTestHarnessForTest(null);
    dbMod.setMongoConnectionStateForTest(false);
    server.closeAllConnections?.();
    server.close();
    dbMod.resetMemoryDbForTest();
  }
});

test('Final Audit: Strict integer validation across ledger/investments/EF/goals, transaction PUT mass-assignment prevention, and scheduler UUID notifications', async () => {
  limiterMod.resetAllRateLimitersForTest();
  dbMod.resetMemoryDbForTest();
  saveCallCount = 0;

  const user = createUserFixture('r8-fin-1', 'r8fin@example.com', 'Fin User', 'user');
  const otherUser = createUserFixture('r8-fin-other', 'r8other@example.com', 'Other User', 'user');
  const store = createEmptyStore([user, otherUser]);
  store.bankAccounts.push(
    {
      id: 'r8-bank-1',
      userId: user.id,
      bankName: 'HDFC',
      accountHolderName: user.name,
      accountType: 'Savings',
      accountNickname: 'Main',
      accountNumberMasked: '•••• 1111',
      openingBalanceInPaise: 500000,
      balanceInPaise: 500000,
      isActive: true,
      status: 'Active',
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'r8-bank-2',
      userId: user.id,
      bankName: 'SBI',
      accountHolderName: user.name,
      accountType: 'Savings',
      accountNickname: 'Second',
      accountNumberMasked: '•••• 2222',
      openingBalanceInPaise: 100000,
      balanceInPaise: 100000,
      isActive: true,
      status: 'Active',
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'r8-bank-closed',
      userId: user.id,
      bankName: 'Axis',
      accountHolderName: user.name,
      accountType: 'Savings',
      accountNickname: 'Closed Account',
      accountNumberMasked: '•••• 3333',
      openingBalanceInPaise: 50000,
      balanceInPaise: 50000,
      isActive: false,
      status: 'Closed',
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'r8-bank-other',
      userId: otherUser.id,
      bankName: 'ICICI',
      accountHolderName: otherUser.name,
      accountType: 'Savings',
      accountNickname: 'Foreign Account',
      accountNumberMasked: '•••• 9999',
      openingBalanceInPaise: 200000,
      balanceInPaise: 200000,
      isActive: true,
      status: 'Active',
      createdAt: '2026-01-01T00:00:00.000Z',
    }
  );
  store.creditCards.push({
    id: 'r8-card-1',
    userId: user.id,
    cardName: 'Regalia',
    bankName: 'HDFC',
    cardNickname: 'Regalia',
    lastFourDigits: '4444',
    creditLimitInPaise: 1000000,
    outstandingBalanceInPaise: 50000,
    availableCreditInPaise: 950000,
    statementDay: 15,
    dueDay: new Date().getDate(),
    billingCycle: 'Monthly',
    isActive: true,
    status: 'Active',
  });
  store.investments.push({
    id: 'r8-inv-1',
    userId: user.id,
    name: 'Index Fund',
    type: 'Mutual Funds',
    investedAmountInPaise: 100000,
    currentValueInPaise: 110000,
    investmentDate: '2026-01-01T00:00:00.000Z',
    riskLevel: 'Moderate Risk',
  });
  store.savingsGoals.push({
    id: 'r8-goal-1',
    userId: user.id,
    name: 'Laptop',
    targetAmountInPaise: 500000,
    savedAmountInPaise: 50000,
    targetDate: '2027-01-01',
    monthlyContributionInPaise: 10000,
  });

  dbMod.setMongoConnectionStateForTest(true);
  dbMod.setMongoTestHarnessForTest({ authoritativeReady: true, financialStore: store });

  const { server, baseUrl } = await listenApp();
  const headers = { Authorization: `Bearer ${signAccessToken(user)}`, 'Content-Type': 'application/json' };

  try {
    // Reject Infinity / floats / booleans across ledger mutation routes
    for (const badVal of ['Infinity', 10.5, true, -100]) {
      assert.equal((await fetch(`${baseUrl}/api/cash/adjust`, { method: 'POST', headers, body: JSON.stringify({ newBalanceInPaise: badVal }) })).status, 400);
      assert.equal((await fetch(`${baseUrl}/api/credit-cards/r8-card-1/limit`, { method: 'PUT', headers, body: JSON.stringify({ creditLimitInPaise: badVal }) })).status, 400);
      assert.equal((await fetch(`${baseUrl}/api/credit-cards/pay-bill`, { method: 'POST', headers, body: JSON.stringify({ creditCardId: 'r8-card-1', sourceAccountId: 'r8-bank-1', paymentAmountInPaise: badVal }) })).status, 400);
      assert.equal((await fetch(`${baseUrl}/api/transfers`, { method: 'POST', headers, body: JSON.stringify({ transferType: 'bank_to_bank', sourceAccountId: 'r8-bank-1', destinationAccountId: 'r8-bank-2', amountInPaise: badVal }) })).status, 400);
      assert.equal((await fetch(`${baseUrl}/api/transactions`, { method: 'POST', headers, body: JSON.stringify({ type: 'expense', mainCategory: 'Essential', subCategory: 'Food', paymentMethod: 'Bank Account', sourceAccountId: 'r8-bank-1', amountInPaise: badVal }) })).status, 400);
      assert.equal((await fetch(`${baseUrl}/api/investments/r8-inv-1/valuation`, { method: 'PUT', headers, body: JSON.stringify({ currentValueInPaise: badVal }) })).status, 400);
      assert.equal((await fetch(`${baseUrl}/api/emergency-fund/target`, { method: 'POST', headers, body: JSON.stringify({ targetAmountInPaise: badVal }) })).status, 400);
      assert.equal((await fetch(`${baseUrl}/api/savings-goals/r8-goal-1/contribute`, { method: 'POST', headers, body: JSON.stringify({ amountInPaise: badVal, sourceAccountId: 'r8-bank-1' }) })).status, 400);
    }

    // Reject unsupported, missing, or malformed TransactionType & PaymentMethodType values
    for (const badTxBody of [
      { paymentMethod: 'Bank Account', amountInPaise: 5000 }, // missing type
      { type: 'expense', amountInPaise: 5000 }, // missing paymentMethod
      { type: 'crypto_swap', paymentMethod: 'Bank Account', amountInPaise: 5000 }, // unsupported type
      { type: 'expense', paymentMethod: 'Bitcoin', amountInPaise: 5000 }, // unsupported paymentMethod
      { type: ' expense ', paymentMethod: 'Bank Account', amountInPaise: 5000 }, // padded whitespace
      { type: 123, paymentMethod: 'Bank Account', amountInPaise: 5000 }, // malformed non-string
      { type: 'expense', paymentMethod: ['Cash'], amountInPaise: 5000 }, // malformed array
      ['not-an-object'], // valid JSON array rejected as non-object payload
    ]) {
      const badRes = await fetch(`${baseUrl}/api/transactions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(badTxBody),
      });
      assert.equal(badRes.status, 400, `Expected 400 for payload ${JSON.stringify(badTxBody)}`);
    }

    // Malformed JSON bodies return sanitized HTTP 400 without leaking raw body tokens or parser internals
    for (const rawInvalidJson of ['{"type":"expense", broken}', '"not-an-object"', '{"password":"SecretValue99", bad}']) {
      const malformedRes = await fetch(`${baseUrl}/api/transactions`, {
        method: 'POST',
        headers,
        body: rawInvalidJson,
      });
      assert.equal(malformedRes.status, 400);
      const malformedBody: any = await malformedRes.json();
      assert.equal(malformedBody.code, 'INVALID_JSON');
      assert.equal(malformedBody.error, 'Malformed JSON request payload.');
      assert.doesNotMatch(JSON.stringify(malformedBody), /Unexpected token|SecretValue99|not-an-object/i);
    }

    // Oversized JSON payload (>100 KB default body-parser limit) returns sanitized HTTP 413 without body leakage
    const oversizedPayload = JSON.stringify({
      type: 'expense',
      paymentMethod: 'Cash',
      amountInPaise: 1000,
      description: 'X'.repeat(120 * 1024),
    });
    const oversizedRes = await fetch(`${baseUrl}/api/transactions`, {
      method: 'POST',
      headers,
      body: oversizedPayload,
    });
    assert.equal(oversizedRes.status, 413);
    const oversizedBody: any = await oversizedRes.json();
    assert.equal(oversizedBody.code, 'PAYLOAD_TOO_LARGE');
    assert.equal(oversizedBody.error, 'Request payload is too large.');

    // Valid payment methods & transaction types update linked bank ledger atomically without silently dropping balances
    const upiIncomeRes = await fetch(`${baseUrl}/api/transactions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        type: 'income',
        mainCategory: 'Other',
        subCategory: 'Refund',
        paymentMethod: 'UPI',
        destinationAccountId: 'r8-bank-1',
        amountInPaise: 5000,
        description: 'UPI cashback refund',
      }),
    });
    assert.equal(upiIncomeRes.status, 201);
    const upiIncomeTx: any = await upiIncomeRes.json();
    assert.equal(upiIncomeTx.type, 'income');
    assert.equal(upiIncomeTx.paymentMethod, 'UPI');
    assert.equal(upiIncomeTx.destinationAccountId, 'r8-bank-1');
    // Balance credited immediately: 500000 + 5000 = 505000
    assert.equal(store.bankAccounts.find((b) => b.id === 'r8-bank-1')?.balanceInPaise, 505000);

    // UPI expense also debits linked source bank account and verifies closed/unauthorized accounts
    const upiExpenseRes = await fetch(`${baseUrl}/api/transactions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        type: 'expense',
        mainCategory: 'Essential',
        subCategory: 'Food',
        paymentMethod: 'UPI',
        sourceAccountId: 'r8-bank-2',
        amountInPaise: 2500,
        description: 'UPI tea',
      }),
    });
    assert.equal(upiExpenseRes.status, 201);
    const upiExpenseTx: any = await upiExpenseRes.json();
    assert.equal(upiExpenseTx.sourceAccountId, 'r8-bank-2');
    assert.equal(store.bankAccounts.find((b) => b.id === 'r8-bank-2')?.balanceInPaise, 97500);

    // Closed or foreign bank accounts are rejected for UPI income and UPI expense
    assert.equal((await fetch(`${baseUrl}/api/transactions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        type: 'expense',
        mainCategory: 'Essential',
        subCategory: 'Food',
        paymentMethod: 'UPI',
        sourceAccountId: 'r8-bank-closed',
        amountInPaise: 1000,
      }),
    })).status, 400);
    assert.equal((await fetch(`${baseUrl}/api/transactions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        type: 'income',
        mainCategory: 'Other',
        subCategory: 'Refund',
        paymentMethod: 'UPI',
        destinationAccountId: 'r8-bank-other',
        amountInPaise: 1000,
      }),
    })).status, 404);
    assert.equal(store.bankAccounts.find((b) => b.id === 'r8-bank-closed')?.balanceInPaise, 50000);
    assert.equal(store.bankAccounts.find((b) => b.id === 'r8-bank-other')?.balanceInPaise, 200000);

    // Credit card expense updates card liability and leaves bank balance untouched
    const ccTxRes = await fetch(`${baseUrl}/api/transactions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        type: 'credit_card_expense',
        mainCategory: 'Essential',
        subCategory: 'Dining',
        paymentMethod: 'Credit Card',
        creditCardId: 'r8-card-1',
        amountInPaise: 12000,
        description: 'Credit card dinner',
      }),
    });
    assert.equal(ccTxRes.status, 201);
    const cardAfterCharge = store.creditCards.find((c) => c.id === 'r8-card-1')!;
    assert.equal(cardAfterCharge.outstandingBalanceInPaise, 62000);
    assert.equal(cardAfterCharge.availableCreditInPaise, 938000);
    assert.equal(store.bankAccounts.find((b) => b.id === 'r8-bank-1')?.balanceInPaise, 505000);

    // Valid transaction + PUT /api/transactions/:id mass-assignment protection & enum checks
    const createTxRes = await fetch(`${baseUrl}/api/transactions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        type: 'expense',
        mainCategory: 'Essential',
        subCategory: 'Groceries',
        paymentMethod: 'Bank Account',
        sourceAccountId: 'r8-bank-1',
        amountInPaise: 25000,
        description: 'Weekly groceries',
      }),
    });
    assert.equal(createTxRes.status, 201);
    const createdTx: any = await createTxRes.json();
    assert.match(createdTx.id, /^tx-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

    assert.equal((await fetch(`${baseUrl}/api/transactions/${createdTx.id}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ amountInPaise: 12.5 }),
    })).status, 400);
    assert.equal((await fetch(`${baseUrl}/api/transactions/${createdTx.id}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ type: 'invalid_type' }),
    })).status, 400);
    assert.equal((await fetch(`${baseUrl}/api/transactions/${createdTx.id}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ paymentMethod: 'UnsupportedWallet' }),
    })).status, 400);

    const updateTxRes = await fetch(`${baseUrl}/api/transactions/${createdTx.id}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        amountInPaise: 30000,
        description: 'Updated groceries',
        status: 'Reversed',
        isDeleted: true,
        userId: 'attacker-id',
        id: 'hijacked-tx-id',
        idempotencyKey: 'hijacked-key',
      }),
    });
    assert.equal(updateTxRes.status, 200);
    const updatedTx: any = await updateTxRes.json();
    assert.equal(updatedTx.id, createdTx.id);
    assert.equal(updatedTx.userId, user.id);
    assert.equal(updatedTx.status, 'Completed');
    assert.equal(updatedTx.isDeleted, undefined);
    assert.equal(updatedTx.amountInPaise, 30000);
    // 500000 + 5000 (UPI income) - 30000 (updated expense) = 475000
    assert.equal(store.bankAccounts.find((b) => b.id === 'r8-bank-1')?.balanceInPaise, 475000);

    // Scheduler notification IDs use cryptographic UUIDs
    await schedulerMod.SchedulerService.runChecks(user.id);
    assert.ok(store.notifications.length >= 1);
    for (const n of store.notifications) {
      assert.match(n.id, /^notif-[a-z]+-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    }
    assert.equal(saveCallCount, 0);
  } finally {
    dbMod.setMongoTestHarnessForTest(null);
    dbMod.setMongoConnectionStateForTest(false);
    server.closeAllConnections?.();
    server.close();
    dbMod.resetMemoryDbForTest();
  }
});
