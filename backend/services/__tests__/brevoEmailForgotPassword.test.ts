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
const ISOLATED_TEST_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'finpulse-brevo-forgot-'));
const PREV_ENV = {
  NODE_ENV: process.env.NODE_ENV,
  FINPULSE_DATA_DIR: process.env.FINPULSE_DATA_DIR,
  FINPULSE_SKIP_AUTOSTART: process.env.FINPULSE_SKIP_AUTOSTART,
  FINPULSE_DISABLE_SCHEDULER: process.env.FINPULSE_DISABLE_SCHEDULER,
  BREVO_API_KEY: process.env.BREVO_API_KEY,
  EMAIL_FROM: process.env.EMAIL_FROM,
  EMAIL_FROM_NAME: process.env.EMAIL_FROM_NAME,
  EMAIL_PROVIDER: process.env.EMAIL_PROVIDER,
  SMTP_HOST: process.env.SMTP_HOST,
  SMTP_PORT: process.env.SMTP_PORT,
};

process.env.NODE_ENV = 'test';
process.env.FINPULSE_DATA_DIR = ISOLATED_TEST_DIR;
process.env.FINPULSE_SKIP_AUTOSTART = 'true';
process.env.FINPULSE_DISABLE_SCHEDULER = 'true';

type DbModule = typeof import('../../db.js');
type ServerModule = typeof import('../../server.standalone.js');
type EmailModule = typeof import('../emailService.js');
type LimiterModule = typeof import('../rateLimiter.js');
type SecModule = typeof import('../securityConfig.js');
type SchedulerModule = typeof import('../scheduler.js');

let dbMod: DbModule;
let serverMod: ServerModule;
let emailMod: EmailModule;
let limiterMod: LimiterModule;
let secMod: SecModule;
let schedulerMod: SchedulerModule;
let saveCallCount = 0;

before(async () => {
  [dbMod, serverMod, emailMod, limiterMod, secMod, schedulerMod] = await Promise.all([
    import('../../db.js'),
    import('../../server.standalone.js'),
    import('../emailService.js'),
    import('../rateLimiter.js'),
    import('../securityConfig.js'),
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
  emailMod?.EmailService.clearTestHooks();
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
    passwordHash: bcrypt.hashSync('OldPassword@123', 4),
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

async function listenApp(): Promise<{ server: http.Server; baseUrl: string }> {
  const app = serverMod.createStandaloneApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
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

function restoreEmailEnv(snapshot: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(snapshot)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

test('Brevo HTTP API delivers forgot-password OTP over HTTPS even with legacy Gmail SMTP vars, and matches nonexistent response without enumeration', async () => {
  limiterMod.resetAllRateLimitersForTest();
  dbMod.resetMemoryDbForTest();
  saveCallCount = 0;

  const envSnap = {
    BREVO_API_KEY: process.env.BREVO_API_KEY,
    EMAIL_FROM: process.env.EMAIL_FROM,
    EMAIL_FROM_NAME: process.env.EMAIL_FROM_NAME,
    EMAIL_PROVIDER: process.env.EMAIL_PROVIDER,
    SMTP_HOST: process.env.SMTP_HOST,
    SMTP_PORT: process.env.SMTP_PORT,
  };

  // Deliberately retain legacy Render Gmail SMTP env vars alongside Brevo HTTPS vars
  process.env.EMAIL_PROVIDER = 'gmail';
  process.env.SMTP_HOST = 'smtp.gmail.com';
  process.env.SMTP_PORT = '587';
  process.env.BREVO_API_KEY = 'xkeysib-test-secret-api-key-1234567890';
  process.env.EMAIL_FROM = 'no-reply@finpulse.app';
  process.env.EMAIL_FROM_NAME = 'FinPulse Security';

  const user = createUserFixture('brevo-u1', 'brevo-user@example.com', 'Brevo User', 'user');
  const adminUser = createUserFixture('brevo-adm1', 'brevo-admin@example.com', 'Brevo Admin', 'admin');
  const store = createEmptyStore([user, adminUser]);
  dbMod.setMongoConnectionStateForTest(true);
  dbMod.setMongoTestHarnessForTest({ authoritativeReady: true, financialStore: store });

  const capturedRequests: Array<{ url: string; headers: Record<string, string>; body: any }> = [];
  const capturedLogs: string[] = [];
  const origLog = console.log;
  const origError = console.error;
  console.log = (...args: unknown[]) => capturedLogs.push(args.map(String).join(' '));
  console.error = (...args: unknown[]) => capturedLogs.push(args.map(String).join(' '));

  emailMod.EmailService.setTestHooks({
    sleepFn: async () => {},
    fetchImpl: async (input, init) => {
      const url = String(input);
      const headers = Object.fromEntries(new Headers(init?.headers).entries());
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      capturedRequests.push({ url, headers, body });

      if (url === 'https://api.brevo.com/v3/account') {
        return new Response(JSON.stringify({ email: 'no-reply@finpulse.app' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ messageId: '<brevo-msg-001@finpulse.app>' }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      });
    },
  });

  const { server, baseUrl } = await listenApp();

  try {
    // 1. Existing user forgot-password dispatches via Brevo HTTPS API v3
    const existingRes = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: user.email }),
    });
    assert.equal(existingRes.status, 200);
    const existingBody: any = await existingRes.json();

    assert.equal(capturedRequests.length, 1);
    const reqSent = capturedRequests[0];
    assert.equal(reqSent.url, 'https://api.brevo.com/v3/smtp/email');
    assert.equal(reqSent.headers['api-key'], 'xkeysib-test-secret-api-key-1234567890');
    assert.deepEqual(reqSent.body.sender, { name: 'FinPulse Security', email: 'no-reply@finpulse.app' });
    assert.deepEqual(reqSent.body.to, [{ email: user.email }]);
    assert.match(reqSent.body.subject, /Password Reset Code/i);
    assert.match(reqSent.body.htmlContent, /FinPulse Security Recovery/i);

    const otpMatch = String(reqSent.body.textContent).match(/(\d{6})/);
    assert.ok(otpMatch, 'Expected 6-digit OTP in email textContent');
    const dispatchedOtp = otpMatch[1];

    // Stored OTP is hashed, never plaintext, and expires in ~5 minutes
    const persistedUser = store.users!.find((u) => u.id === user.id)!;
    assert.equal(persistedUser.resetPasswordOtp, hashOtp('reset', user.email, dispatchedOtp));
    assert.notEqual(persistedUser.resetPasswordOtp, dispatchedOtp);
    assert.ok((persistedUser.resetPasswordExpires || 0) > Date.now() + 240_000);

    // 2. Nonexistent account returns identical status & JSON shape (zero enumeration) and sends zero emails
    const missingRes = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'does-not-exist@example.com' }),
    });
    assert.equal(missingRes.status, 200);
    const missingBody: any = await missingRes.json();
    assert.deepEqual(existingBody, missingBody);
    assert.equal(capturedRequests.length, 1);

    // 3. Admin diagnostic status reports Brevo HTTPS API (port 443), never Gmail port 587
    const { jwtSecret } = secMod.resolveJwtSecrets(process.env);
    const adminToken = jwt.sign({ id: adminUser.id, email: adminUser.email }, jwtSecret, { expiresIn: '5m' });
    const diagRes = await fetch(`${baseUrl}/api/system/smtp-status`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(diagRes.status, 200);
    const diagBody: any = await diagRes.json();
    assert.equal(diagBody.providerType, 'brevo');
    assert.equal(diagBody.transport, 'brevo-api');
    assert.equal(diagBody.host, 'api.brevo.com');
    assert.equal(diagBody.port, 443);
    assert.equal(diagBody.verified, true);

    // 4. Logs never leak OTP or BREVO_API_KEY
    const combinedLogs = capturedLogs.join('\n');
    assert.equal(combinedLogs.includes(dispatchedOtp), false);
    assert.equal(combinedLogs.includes('xkeysib-test-secret-api-key-1234567890'), false);
    assert.equal(saveCallCount, 0);
  } finally {
    console.log = origLog;
    console.error = origError;
    emailMod.EmailService.clearTestHooks();
    restoreEmailEnv(envSnap);
    dbMod.setMongoTestHarnessForTest(null);
    dbMod.setMongoConnectionStateForTest(false);
    server.closeAllConnections?.();
    server.close();
    dbMod.resetMemoryDbForTest();
  }
});

test('Brevo invalid credentials, missing config, HTTP errors, and timeouts return 503 safely without crashing or storing OTP', async () => {
  limiterMod.resetAllRateLimitersForTest();
  dbMod.resetMemoryDbForTest();

  const envSnap = {
    BREVO_API_KEY: process.env.BREVO_API_KEY,
    EMAIL_FROM: process.env.EMAIL_FROM,
    EMAIL_FROM_NAME: process.env.EMAIL_FROM_NAME,
  };

  const user = createUserFixture('brevo-err1', 'brevo-err@example.com', 'Error User', 'user');
  const store = createEmptyStore([user]);
  dbMod.setMongoConnectionStateForTest(true);
  dbMod.setMongoTestHarnessForTest({ authoritativeReady: true, financialStore: store });

  const capturedLogs: string[] = [];
  const origLog = console.log;
  const origError = console.error;
  console.log = (...args: unknown[]) => capturedLogs.push(args.map(String).join(' '));
  console.error = (...args: unknown[]) => capturedLogs.push(args.map(String).join(' '));

  const { server, baseUrl } = await listenApp();

  try {
    // 1. Missing BREVO_API_KEY fails with HTTP 503 and does not store reset OTP
    delete process.env.BREVO_API_KEY;
    process.env.EMAIL_FROM = 'no-reply@finpulse.app';
    const missingKeyRes = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: user.email }),
    });
    assert.equal(missingKeyRes.status, 503);
    assert.equal(((await missingKeyRes.json()) as any).code, 'EMAIL_DELIVERY_FAILED');
    assert.equal(store.users![0].resetPasswordOtp, undefined);

    // 2. Invalid API key (HTTP 401 from Brevo) does NOT retry and returns 503
    limiterMod.resetAllRateLimitersForTest();
    process.env.BREVO_API_KEY = 'xkeysib-invalid-key-value-99999';
    let attemptCount = 0;
    emailMod.EmailService.setTestHooks({
      sleepFn: async () => {},
      fetchImpl: async () => {
        attemptCount++;
        return new Response(JSON.stringify({ code: 'unauthorized', message: 'Key not found: xkeysib-invalid-key-value-99999' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        });
      },
    });
    const badAuthRes = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: user.email }),
    });
    assert.equal(badAuthRes.status, 503);
    assert.equal(attemptCount, 1);
    assert.equal(store.users![0].resetPasswordOtp, undefined);

    // 3. Provider timeout retries boundedly and returns HTTP 503 without crashing backend
    limiterMod.resetAllRateLimitersForTest();
    attemptCount = 0;
    emailMod.EmailService.setTestHooks({
      sleepFn: async () => {},
      requestTimeoutMs: 500,
      fetchImpl: async () => {
        attemptCount++;
        const err = new Error('The operation was aborted due to timeout');
        err.name = 'TimeoutError';
        throw err;
      },
    });
    const timeoutRes = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: user.email }),
    });
    assert.equal(timeoutRes.status, 503);
    assert.equal(attemptCount, 3);
    assert.equal(store.users![0].resetPasswordOtp, undefined);

    // 4. Persistent HTTP 502 retries boundedly and fails with 503; transient 502 -> 201 succeeds cleanly
    limiterMod.resetAllRateLimitersForTest();
    attemptCount = 0;
    emailMod.EmailService.setTestHooks({
      sleepFn: async () => {},
      fetchImpl: async () => {
        attemptCount++;
        return new Response(JSON.stringify({ message: 'Bad Gateway' }), {
          status: 502,
          headers: { 'content-type': 'application/json' },
        });
      },
    });
    const serverErrRes = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: user.email }),
    });
    assert.equal(serverErrRes.status, 503);
    assert.equal(attemptCount, 3);
    assert.equal(store.users![0].resetPasswordOtp, undefined);

    limiterMod.resetAllRateLimitersForTest();
    attemptCount = 0;
    emailMod.EmailService.setTestHooks({
      sleepFn: async () => {},
      fetchImpl: async () => {
        attemptCount++;
        if (attemptCount === 1) {
          return new Response(JSON.stringify({ message: 'Temporary error' }), {
            status: 502,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ messageId: '<recovered-001@finpulse.app>' }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        });
      },
    });
    const recoveredRes = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: user.email }),
    });
    assert.equal(recoveredRes.status, 200);
    assert.equal(attemptCount, 2);
    assert.ok(store.users![0].resetPasswordOtp);

    // API key never appears in logs even when Brevo echoed it in an error message
    assert.equal(capturedLogs.join('\n').includes('xkeysib-invalid-key-value-99999'), false);

    // Health endpoint remains responsive after provider failures
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
  } finally {
    console.log = origLog;
    console.error = origError;
    emailMod.EmailService.clearTestHooks();
    restoreEmailEnv(envSnap);
    dbMod.setMongoTestHarnessForTest(null);
    dbMod.setMongoConnectionStateForTest(false);
    server.closeAllConnections?.();
    server.close();
    dbMod.resetMemoryDbForTest();
  }
});

test('Password reset OTP rejects expired/over-attempted codes, consumes atomically under concurrent requests, and revokes old tokens', async () => {
  limiterMod.resetAllRateLimitersForTest();
  dbMod.resetMemoryDbForTest();

  const user = createUserFixture('brevo-otp1', 'otp-reset@example.com', 'OTP User', 'user');
  const expiredOtp = '112233';
  user.resetPasswordOtp = hashOtp('reset', user.email, expiredOtp);
  user.resetPasswordExpires = Date.now() - 10_000;
  user.resetPasswordAttempts = 0;

  const store = createEmptyStore([user]);
  store.refreshTokens!.push({
    id: 'tok-reset-1',
    userId: user.id,
    tokenHash: hashToken('old-refresh-token'),
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    revoked: false,
    createdAt: new Date().toISOString(),
  });

  dbMod.setMongoConnectionStateForTest(true);
  dbMod.setMongoTestHarnessForTest({ authoritativeReady: true, financialStore: store });

  const { server, baseUrl } = await listenApp();

  try {
    // 1. Expired OTP is rejected and cleared
    const expiredRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: user.email,
        otp: expiredOtp,
        newPassword: 'NewStrongPassword@1',
      }),
    });
    assert.equal(expiredRes.status, 400);
    assert.equal(store.users![0].resetPasswordOtp, undefined);

    // 1b. Attempt limit: 5 wrong OTP attempts lock and clear the reset OTP (HTTP 429)
    const lockoutOtp = '998877';
    store.users![0].resetPasswordOtp = hashOtp('reset', user.email, lockoutOtp);
    store.users![0].resetPasswordExpires = Date.now() + 300_000;
    store.users![0].resetPasswordAttempts = 0;

    for (let attempt = 1; attempt <= 5; attempt++) {
      const badOtpRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: user.email,
          otp: '000000',
          newPassword: 'NewStrongPassword@1',
        }),
      });
      if (attempt < 5) {
        assert.equal(badOtpRes.status, 400);
      } else {
        assert.equal(badOtpRes.status, 429);
        assert.equal(store.users![0].resetPasswordOtp, undefined);
      }
    }

    // 2. Concurrent reset-password race with fresh valid OTP: strictly one consumes and succeeds
    const freshOtp = '654321';
    store.users![0].resetPasswordOtp = hashOtp('reset', user.email, freshOtp);
    store.users![0].resetPasswordExpires = Date.now() + 300_000;
    store.users![0].resetPasswordAttempts = 0;

    const [raceA, raceB] = await Promise.all([
      fetch(`${baseUrl}/api/auth/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: user.email,
          otp: freshOtp,
          newPassword: 'NewStrongPassword@2',
        }),
      }),
      fetch(`${baseUrl}/api/auth/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: user.email,
          otp: freshOtp,
          newPassword: 'NewStrongPassword@3',
        }),
      }),
    ]);

    const sortedStatuses = [raceA.status, raceB.status].sort();
    assert.deepEqual(sortedStatuses, [200, 400]);

    // Sequential replay is also rejected
    const replayRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: user.email,
        otp: freshOtp,
        newPassword: 'NewStrongPassword@4',
      }),
    });
    assert.equal(replayRes.status, 400);

    // Existing refresh token was revoked cleanly
    assert.equal(store.refreshTokens![0].revoked, true);

    // Old password fails and winning new password succeeds
    const oldLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: user.email, password: 'OldPassword@123' }),
    });
    assert.equal(oldLoginRes.status, 401);

    const winnerPass = raceA.status === 200 ? 'NewStrongPassword@2' : 'NewStrongPassword@3';
    const newLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: user.email, password: winnerPass }),
    });
    assert.equal(newLoginRes.status, 200);
  } finally {
    dbMod.setMongoTestHarnessForTest(null);
    dbMod.setMongoConnectionStateForTest(false);
    server.closeAllConnections?.();
    server.close();
    dbMod.resetMemoryDbForTest();
  }
});
