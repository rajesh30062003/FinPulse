import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import jwt from 'jsonwebtoken';
import type { IUser } from '../../types.js';

// Establish isolated test environment BEFORE any backend module is dynamically imported.
const ISOLATED_TEST_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'finpulse-sec-remediation-'));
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
type RateLimiterModule = typeof import('../rateLimiter.js');
type SecurityConfigModule = typeof import('../securityConfig.js');
type SchedulerModule = typeof import('../scheduler.js');
type SupportServiceModule = typeof import('../supportService.js');

let dbMod: DbModule;
let serverMod: ServerModule;
let limiterMod: RateLimiterModule;
let secMod: SecurityConfigModule;
let schedulerMod: SchedulerModule;
let supportMod: SupportServiceModule;
let savedDbAttempts = 0;

before(async () => {
  // Dynamically import backend modules only after test env and isolated directory are active.
  [dbMod, serverMod, limiterMod, secMod, schedulerMod, supportMod] = await Promise.all([
    import('../../db.js'),
    import('../../server.standalone.js'),
    import('../rateLimiter.js'),
    import('../securityConfig.js'),
    import('../scheduler.js'),
    import('../supportService.js'),
  ]);

  dbMod.setDatabasePersistenceForTest({
    enabled: false,
    dataDirOverride: ISOLATED_TEST_DIR,
    onSave: () => {
      savedDbAttempts += 1;
    },
  });
  dbMod.resetMemoryDbForTest();
});

after(() => {
  schedulerMod?.SchedulerService.stopAllJobs();
  dbMod?.setDatabasePersistenceForTest({ enabled: true, onSave: null, dataDirOverride: null });
  for (const [k, v] of Object.entries(PREV_ENV)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(ISOLATED_TEST_DIR, { recursive: true, force: true });
});

function seedIsolatedInMemoryUsers() {
  dbMod.resetMemoryDbForTest();
  const db = dbMod.getDb();

  const normalUser: IUser = {
    id: 'rem-normal-user',
    name: 'Normal User',
    email: 'rem-normal@example.com',
    passwordHash: 'not-used',
    isVerified: true,
    currency: 'INR',
    monthlyBudgetInPaise: 3000000,
    reminderDayOfMonth: 5,
    emailNotificationsEnabled: false,
    role: 'user',
    createdAt: '2026-01-01T00:00:00.000Z',
  };

  const adminUser: IUser = {
    id: 'rem-admin-user',
    name: 'Admin User',
    email: 'rjrajeshpal30@gmail.com',
    passwordHash: 'not-used',
    isVerified: true,
    currency: 'INR',
    monthlyBudgetInPaise: 0,
    reminderDayOfMonth: 1,
    emailNotificationsEnabled: true,
    role: 'admin',
    createdAt: '2026-01-01T00:00:00.000Z',
  };

  db.users.push(normalUser, adminUser);
  db.bankAccounts.push({
    id: 'rem-preserve-bank-1',
    userId: normalUser.id,
    bankName: 'HDFC Bank',
    accountHolderName: 'Normal User',
    accountType: 'Savings',
    accountNickname: 'Primary',
    accountNumberMasked: 'XXXX-0001',
    balanceInPaise: 9876500,
    openingBalanceInPaise: 9876500,
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  });

  return { normalUser, adminUser };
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

function saveProcessEnv(keys: string[]) {
  const saved: Record<string, string | undefined> = {};
  for (const k of keys) saved[k] = process.env[k];
  return () => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  };
}

test('Isolation invariant: database, createDatabaseBackup(), test-only guards, FINPULSE_DATA_DIR validation, and proxy trust', () => {
  const realLocalDbPath = path.resolve(process.cwd(), '.data', 'db.json');
  assert.notEqual(path.resolve(dbMod.resolveDataFile()), path.resolve(realLocalDbPath));
  assert.equal(path.resolve(dbMod.resolveDataDir()), path.resolve(ISOLATED_TEST_DIR));

  // 1. Scheduler refuses to register cron timers during test runtime
  schedulerMod.SchedulerService.startScheduledJobs();
  assert.equal((schedulerMod.SchedulerService as any).cronTasks.length, 0);

  // 2. Test-only helpers reject production runtime when NODE_TEST_CONTEXT is absent
  let prodGuardThrew = false;
  try {
    const cleanProdEnv = { ...process.env, NODE_ENV: 'production' };
    delete (cleanProdEnv as any).NODE_TEST_CONTEXT;
    execFileSync(
      process.execPath,
      [
        path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs'),
        '-e',
        "import('./backend/db.ts').then(m => m.setDatabasePersistenceForTest({ enabled: false }))",
      ],
      { cwd: process.cwd(), env: cleanProdEnv, stdio: 'pipe', timeout: 10000 }
    );
  } catch (err: any) {
    prodGuardThrew = true;
    const out = `${err.stdout || ''}${err.stderr || ''}`;
    assert.match(out, /Security Error: setDatabasePersistenceForTest\(\) may only be called inside a recognized test runtime/i);
  }
  assert.equal(prodGuardThrew, true);

  let resetGuardThrew = false;
  try {
    const cleanProdEnv = { ...process.env, NODE_ENV: 'production' };
    delete (cleanProdEnv as any).NODE_TEST_CONTEXT;
    execFileSync(
      process.execPath,
      [
        path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs'),
        '-e',
        "import('./backend/db.ts').then(m => m.resetMemoryDbForTest())",
      ],
      { cwd: process.cwd(), env: cleanProdEnv, stdio: 'pipe', timeout: 10000 }
    );
  } catch (err: any) {
    resetGuardThrew = true;
    const out = `${err.stdout || ''}${err.stderr || ''}`;
    assert.match(out, /Security Error: resetMemoryDbForTest\(\) may only be called inside a recognized test runtime/i);
  }
  assert.equal(resetGuardThrew, true);

  // 3. FINPULSE_DATA_DIR validation and production default verification
  assert.throws(() => dbMod.validateDataDirPath('../outside'), /traversal/i);
  assert.throws(() => dbMod.validateDataDirPath('public/leaked'), /forbidden directory/i);
  assert.throws(() => dbMod.validateDataDirPath('dist/leaked'), /forbidden directory/i);

  // Verify production defaults (without FINPULSE_DATA_DIR and without NODE_TEST_CONTEXT) resolve to .data/db.json
  const prodDefaultOut = execFileSync(
    process.execPath,
    [
      path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs'),
      '-e',
      "import('./backend/db.ts').then(m => console.log(JSON.stringify({ dir: m.resolveDataDir(), file: m.resolveDataFile() })))",
    ],
    {
      cwd: process.cwd(),
      env: (() => {
        const e = { ...process.env, NODE_ENV: 'production' };
        delete (e as any).NODE_TEST_CONTEXT;
        delete (e as any).FINPULSE_DATA_DIR;
        return e;
      })(),
      encoding: 'utf8',
      timeout: 10000,
    }
  );
  const prodPaths = JSON.parse(prodDefaultOut.trim());
  assert.equal(path.resolve(prodPaths.file), path.resolve(realLocalDbPath));

  // Verify relative or un-opted FINPULSE_DATA_DIR in production fails validation cleanly
  let prodDirRejected = false;
  try {
    const badProdEnv = { ...process.env, NODE_ENV: 'production', FINPULSE_DATA_DIR: ISOLATED_TEST_DIR };
    delete (badProdEnv as any).NODE_TEST_CONTEXT;
    delete (badProdEnv as any).FINPULSE_ALLOW_CUSTOM_PROD_DATA_DIR;
    execFileSync(
      process.execPath,
      [
        path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs'),
        '-e',
        "import('./backend/db.ts').then(m => m.validateDataDirStartup())",
      ],
      { cwd: process.cwd(), env: badProdEnv, stdio: 'pipe', timeout: 10000 }
    );
  } catch (err: any) {
    prodDirRejected = true;
    const out = `${err.stdout || ''}${err.stderr || ''}`;
    assert.match(out, /FINPULSE_ALLOW_CUSTOM_PROD_DATA_DIR/i);
  }
  assert.equal(prodDirRejected, true);

  // 4. createDatabaseBackup() refuses writing while disabled, rejects traversal tags, and blocks default .data dir
  assert.throws(() => dbMod.createDatabaseBackup('../escape'), /Invalid database backup tag/i);
  assert.throws(() => dbMod.createDatabaseBackup('pre_migration'), /disk persistence is disabled/i);

  const prevBlocked = dbMod.getBlockedRealDbWriteCountForTest();
  dbMod.setDatabasePersistenceForTest({ enabled: true, dataDirOverride: null, onSave: null });
  const origEnvDir = process.env.FINPULSE_DATA_DIR;
  try {
    delete process.env.FINPULSE_DATA_DIR;
    dbMod.saveDatabase();
    assert.equal(dbMod.getBlockedRealDbWriteCountForTest(), prevBlocked + 1);
    assert.throws(() => dbMod.createDatabaseBackup('pre_migration'), /Blocked test backup write to default \.data/i);
    assert.equal(dbMod.getBlockedRealDbWriteCountForTest(), prevBlocked + 2);
  } finally {
    process.env.FINPULSE_DATA_DIR = origEnvDir;
    dbMod.setDatabasePersistenceForTest({
      enabled: false,
      dataDirOverride: ISOLATED_TEST_DIR,
      onSave: () => {
        savedDbAttempts += 1;
      },
    });
  }

  // 5. Proxy trust hops resolve 1 in production and false in dev/test unless overridden
  assert.equal(secMod.resolveTrustProxyHops({ NODE_ENV: 'production' }), 1);
  assert.equal(secMod.resolveTrustProxyHops({ NODE_ENV: 'test' }), false);
  assert.equal(secMod.resolveTrustProxyHops({ NODE_ENV: 'production', TRUST_PROXY_HOPS: '2' }), 2);
  assert.equal(secMod.resolveTrustProxyHops({ NODE_ENV: 'production', TRUST_PROXY_HOPS: '0' }), false);
});

test('Finding 1 & 5: Diagnostics endpoints require admin auth, strip user PII/IDs, and still log denied audit events via mocked persistence', async () => {
  limiterMod.resetAllRateLimitersForTest();
  const { normalUser, adminUser } = seedIsolatedInMemoryUsers();
  const { server, baseUrl } = await listenApp();

  try {
    const { jwtSecret } = secMod.resolveJwtSecrets(process.env);
    const normalToken = jwt.sign({ id: normalUser.id, email: normalUser.email }, jwtSecret, { expiresIn: '5m' });
    const adminToken = jwt.sign({ id: adminUser.id, email: adminUser.email }, jwtSecret, { expiresIn: '5m' });

    const beforeSaveAttempts = savedDbAttempts;
    for (const ep of ['/api/system/atlas-diagnostics', '/api/system/smtp-status', '/api/email/diagnostics']) {
      const unauth = await fetch(`${baseUrl}${ep}`);
      assert.equal(unauth.status, 401, `${ep} must reject unauthenticated requests with 401`);

      const nonAdmin = await fetch(`${baseUrl}${ep}`, {
        headers: { Authorization: `Bearer ${normalToken}` },
      });
      assert.equal(nonAdmin.status, 403, `${ep} must reject ordinary users with 403`);
    }

    // Legitimate audit logging still fired on 403 denials while disk persistence remained mocked in memory
    assert.equal(savedDbAttempts > beforeSaveAttempts, true);
    assert.equal(dbMod.getDb().adminAuditLogs!.filter((l) => l.status === 'denied').length, 3);
    assert.equal(fs.existsSync(dbMod.resolveDataFile()), false);

    const atlasOkRes = await fetch(`${baseUrl}/api/system/atlas-diagnostics`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(atlasOkRes.status, 200);
    const atlasBody: any = await atlasOkRes.json();
    assert.equal(atlasBody.canonicalUser, undefined);
    assert.equal(atlasBody.distinctUserIdsInAtlas, undefined);
    assert.equal(atlasBody.distinctUserIdsInMemory, undefined);
    assert.equal(typeof atlasBody.atlasCounts?.users, 'number');
    assert.equal(typeof atlasBody.memoryDbCounts?.users, 'number');

    const smtpOkRes = await fetch(`${baseUrl}/api/system/smtp-status`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(smtpOkRes.status, 200);
    const smtpBody: any = await smtpOkRes.json();
    assert.equal(smtpBody.from, undefined);
    assert.equal('pass' in smtpBody, false);
    assert.equal(typeof smtpBody.providerType, 'string');

    const sysRes = await fetch(`${baseUrl}/api/system/status`);
    assert.equal(sysRes.status, 200);
    const sysBody: any = await sysRes.json();
    assert.equal(sysBody.database?.activeUri, undefined);
    assert.equal(typeof sysBody.database?.connected, 'boolean');
  } finally {
    server.closeAllConnections?.();
    server.close();
    dbMod.resetMemoryDbForTest();
  }
});

test('Finding 2: Strict CORS allowlist rejects unknown origins and permits verified web & Android Capacitor origins', async () => {
  const restoreEnv = saveProcessEnv(['NODE_ENV', 'JWT_SECRET', 'JWT_REFRESH_SECRET']);
  try {
    const prodEnv: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: 'production',
      JWT_SECRET: 'P'.repeat(40),
      JWT_REFRESH_SECRET: 'R'.repeat(40),
    };

    assert.equal(secMod.isOriginAllowed('https://fin-pulse-bay.vercel.app', prodEnv), true);
    assert.equal(secMod.isOriginAllowed('https://localhost', prodEnv), true);
    assert.equal(secMod.isOriginAllowed('capacitor://localhost', prodEnv), true);
    assert.equal(secMod.isOriginAllowed(undefined, prodEnv), true);
    assert.equal(secMod.isOriginAllowed('https://evil.example.com', prodEnv), false);
    assert.equal(secMod.isOriginAllowed('https://evil-clone.vercel.app', prodEnv), false);
    assert.equal(secMod.isOriginAllowed('http://localhost:5173', prodEnv), false);
    assert.equal(secMod.isOriginAllowed('http://localhost:5173', { ...prodEnv, NODE_ENV: 'development' }), true);

    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = 'P'.repeat(40);
    process.env.JWT_REFRESH_SECRET = 'R'.repeat(40);

    const { server, baseUrl } = await listenApp();
    try {
      const allowedRes = await fetch(`${baseUrl}/api/health`, {
        headers: { Origin: 'https://fin-pulse-bay.vercel.app' },
      });
      assert.equal(allowedRes.status, 200);
      assert.equal(allowedRes.headers.get('access-control-allow-origin'), 'https://fin-pulse-bay.vercel.app');
      assert.equal(allowedRes.headers.get('access-control-allow-credentials'), 'true');

      const capRes = await fetch(`${baseUrl}/api/health`, {
        headers: { Origin: 'https://localhost' },
      });
      assert.equal(capRes.status, 200);
      assert.equal(capRes.headers.get('access-control-allow-origin'), 'https://localhost');

      const badRes = await fetch(`${baseUrl}/api/health`, {
        headers: { Origin: 'https://malicious-site.example.com' },
      });
      assert.equal(badRes.status, 403);
      assert.equal(badRes.headers.get('access-control-allow-origin'), null);
      assert.equal(badRes.headers.get('access-control-allow-credentials'), null);

      const badPreviewRes = await fetch(`${baseUrl}/api/health`, {
        headers: { Origin: 'https://phishing-finpulse.vercel.app' },
      });
      assert.equal(badPreviewRes.status, 403);
      assert.equal(badPreviewRes.headers.get('access-control-allow-origin'), null);
    } finally {
      server.closeAllConnections?.();
      server.close();
    }
  } finally {
    restoreEnv();
  }
});

test('Finding 3: JWT fail-closed validation rejects missing, short, placeholder, or identical secrets in production', () => {
  const strongJwt = crypto.randomBytes(32).toString('hex');
  const strongRefresh = crypto.randomBytes(32).toString('hex');

  assert.throws(
    () => secMod.assertProductionJwtSecrets({ NODE_ENV: 'production' }),
    /JWT_SECRET must be configured/i
  );
  assert.throws(
    () =>
      secMod.assertProductionJwtSecrets({
        NODE_ENV: 'production',
        JWT_SECRET: secMod.DEV_FALLBACK_JWT_SECRET,
        JWT_REFRESH_SECRET: strongRefresh,
      }),
    /JWT_SECRET must be configured/i
  );
  assert.throws(
    () =>
      secMod.assertProductionJwtSecrets({
        NODE_ENV: 'production',
        JWT_SECRET: strongJwt,
      }),
    /JWT_REFRESH_SECRET must be configured/i
  );
  assert.throws(
    () =>
      secMod.assertProductionJwtSecrets({
        NODE_ENV: 'production',
        JWT_SECRET: strongJwt,
        JWT_REFRESH_SECRET: strongJwt,
      }),
    /JWT_REFRESH_SECRET must be configured/i
  );

  const resolved = secMod.resolveJwtSecrets({
    NODE_ENV: 'production',
    JWT_SECRET: strongJwt,
    JWT_REFRESH_SECRET: strongRefresh,
  });
  assert.equal(resolved.usingDevFallback, false);
  assert.equal(resolved.jwtSecret, strongJwt);
  assert.equal(resolved.jwtRefreshSecret, strongRefresh);

  // Isolated child startup test pointing exclusively to ISOLATED_TEST_DIR with scheduler disabled
  let startupFailed = false;
  try {
    execFileSync(
      process.execPath,
      [
        path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs'),
        '-e',
        "import('./backend/server.standalone.ts').then(m => m.start())",
      ],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          NODE_ENV: 'production',
          FINPULSE_DATA_DIR: ISOLATED_TEST_DIR,
          FINPULSE_SKIP_AUTOSTART: 'true',
          FINPULSE_DISABLE_SCHEDULER: 'true',
          JWT_SECRET: '',
          JWT_REFRESH_SECRET: '',
        },
        stdio: 'pipe',
        timeout: 10000,
      }
    );
  } catch (err: any) {
    startupFailed = true;
    assert.notEqual(err.status, 0);
    const out = `${err.stdout || ''}${err.stderr || ''}`;
    assert.match(out, /FATAL SECURITY CONFIG|JWT_SECRET/i);
  }
  assert.equal(startupFailed, true);
});

test('Finding 4: Scenario reset is disabled in production and blocked for ordinary users without modifying ledger data', async () => {
  limiterMod.resetAllRateLimitersForTest();
  const { normalUser, adminUser } = seedIsolatedInMemoryUsers();
  const prevNodeEnv = process.env.NODE_ENV;
  const prevAllowReset = process.env.ALLOW_SCENARIO_RESET;
  const prevJwt = process.env.JWT_SECRET;
  const prevRef = process.env.JWT_REFRESH_SECRET;
  const testJwt = crypto.randomBytes(32).toString('hex');
  const testRef = crypto.randomBytes(32).toString('hex');

  try {
    process.env.JWT_SECRET = testJwt;
    process.env.JWT_REFRESH_SECRET = testRef;
    process.env.NODE_ENV = 'production';
    delete process.env.ALLOW_SCENARIO_RESET;

    const { server, baseUrl } = await listenApp();
    try {
      const normalToken = jwt.sign({ id: normalUser.id, email: normalUser.email }, testJwt, { expiresIn: '5m' });
      const adminToken = jwt.sign({ id: adminUser.id, email: adminUser.email }, testJwt, { expiresIn: '5m' });

      const unauth = await fetch(`${baseUrl}/api/scenarios/reset`, { method: 'POST' });
      assert.equal(unauth.status, 401);

      const ordRes = await fetch(`${baseUrl}/api/scenarios/reset`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${normalToken}` },
      });
      assert.equal(ordRes.status, 403);

      const admRes = await fetch(`${baseUrl}/api/scenarios/reset`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(admRes.status, 403);
      const admBody: any = await admRes.json();
      assert.equal(admBody.code, 'SCENARIO_RESET_DISABLED');

      assert.equal(
        dbMod.getDb().bankAccounts.find((b) => b.id === 'rem-preserve-bank-1')?.balanceInPaise,
        9876500
      );
    } finally {
      server.closeAllConnections?.();
      server.close();
    }
  } finally {
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    if (prevAllowReset === undefined) delete process.env.ALLOW_SCENARIO_RESET;
    else process.env.ALLOW_SCENARIO_RESET = prevAllowReset;
    if (prevJwt === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwt;
    if (prevRef === undefined) delete process.env.JWT_REFRESH_SECRET;
    else process.env.JWT_REFRESH_SECRET = prevRef;
    dbMod.resetMemoryDbForTest();
  }
});

test('Finding 6 & 7: Auth/admin rate limiters trigger non-enumerating 429s and HSTS/CSP security headers are emitted cleanly', async () => {
  limiterMod.resetAllRateLimitersForTest();
  const restoreEnv = saveProcessEnv(['NODE_ENV', 'JWT_SECRET', 'JWT_REFRESH_SECRET']);
  try {
    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = 'A'.repeat(40);
    process.env.JWT_REFRESH_SECRET = 'B'.repeat(40);
    const { server, baseUrl } = await listenApp();
    try {
    const hdrRes = await fetch(`${baseUrl}/api/health`, {
      headers: { 'x-forwarded-proto': 'https' },
    });
    assert.equal(hdrRes.status, 200);
    assert.equal(hdrRes.headers.get('strict-transport-security'), 'max-age=31536000; includeSubDomains');
    assert.equal(hdrRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(hdrRes.headers.get('x-frame-options'), 'DENY');
    const csp = hdrRes.headers.get('content-security-policy') || '';
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /script-src 'self'/);
    assert.equal(csp.includes("'unsafe-eval'"), false);
    assert.match(csp, /https:\/\/finpulse-6xl1\.onrender\.com/);
    assert.match(csp, /object-src 'none'/);
    assert.match(csp, /frame-ancestors 'none'/);

    const devCsp = secMod.buildContentSecurityPolicy({ NODE_ENV: 'development' });
    assert.match(devCsp, /ws:\/\/localhost:\*/);

    const vercelCfg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'vercel.json'), 'utf8'));
    const rootHeaderRule = vercelCfg.headers.find((h: any) => h.source === '/(.*)');
    assert.ok(rootHeaderRule);
    const hdrMap = Object.fromEntries(rootHeaderRule.headers.map((x: any) => [x.key, x.value]));
    assert.equal(hdrMap['Strict-Transport-Security'], 'max-age=31536000; includeSubDomains');
    assert.equal(hdrMap['X-Content-Type-Options'], 'nosniff');
    assert.match(hdrMap['Content-Security-Policy'], /frame-ancestors 'none'/);

    for (let i = 0; i < 10; i++) {
      const r = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'nonexistent-rl@example.com', password: 'WrongPassword1' }),
      });
      assert.equal(r.status, 401);
    }
    const loginBlocked = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'nonexistent-rl@example.com', password: 'WrongPassword1' }),
    });
    assert.equal(loginBlocked.status, 429);
    assert.ok(loginBlocked.headers.get('retry-after'));
    const loginBlockedBody: any = await loginBlocked.json();
    assert.equal(loginBlockedBody.code, 'RATE_LIMIT_EXCEEDED');
    assert.equal(/exist|registered|found/i.test(loginBlockedBody.error), false);

    for (let i = 0; i < 6; i++) {
      const r = await fetch(`${baseUrl}/api/auth/forgot-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'nobody-rl@example.com' }),
      });
      assert.equal(r.status, 200);
    }
    const forgotBlocked = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'nobody-rl@example.com' }),
    });
    assert.equal(forgotBlocked.status, 429);
    const forgotBody: any = await forgotBlocked.json();
    assert.equal(forgotBody.code, 'RATE_LIMIT_EXCEEDED');
    } finally {
      limiterMod.resetAllRateLimitersForTest();
      server.closeAllConnections?.();
      server.close();
    }
  } finally {
    restoreEnv();
  }
});

test('Round 3 regression: Multi-host URI parsing, lockUntil normalization, strict admin roles, Atlas outage fail-closed 503, and rate-limit bounds', async () => {
  limiterMod.resetAllRateLimitersForTest();

  // 1. Multi-host & encoded MongoDB URI parsing + test isolation validation (no DB connection)
  assert.equal(
    dbMod.extractMongoDbNameFromUri('mongodb+srv://u:p%40ss%2F1@cluster0.example.mongodb.net/finpulse?retryWrites=true'),
    'finpulse'
  );
  assert.equal(
    dbMod.extractMongoDbNameFromUri(
      'mongodb://u:p%40ss@host1:27017,host2:27017,host3:27017/finpulse%5Ftest_rs?replicaSet=rs0&authSource=admin'
    ),
    'finpulse_test_rs'
  );
  assert.equal(dbMod.extractMongoDbNameFromUri('mongodb://host1:27017,host2:27017/?replicaSet=rs0'), '');

  assert.throws(
    () =>
      dbMod.validateIsolatedTestMongoConfig({
        FINPULSE_ALLOW_MONGO_IN_TEST: 'true',
        MONGODB_URI: 'mongodb://u:p@h1:27017,h2:27017/finpulse',
        FINPULSE_TEST_MONGODB_URI: 'mongodb://u:p@h1:27017,h2:27017/finpulse',
      }),
    /must never match MONGODB_URI/i
  );
  assert.throws(
    () =>
      dbMod.validateIsolatedTestMongoConfig({
        FINPULSE_ALLOW_MONGO_IN_TEST: 'true',
        MONGODB_URI: 'mongodb://u:p@h1:27017,h2:27017/custom_prod',
        FINPULSE_TEST_MONGODB_URI: 'mongodb://u:p@test-h1:27017,test-h2:27017/finpulse',
        FINPULSE_TEST_MONGODB_DB_NAME: 'finpulse_test',
      }),
    /Refusing non-isolated or production database name/i
  );
  const okIsolatedCfg = dbMod.validateIsolatedTestMongoConfig({
    FINPULSE_ALLOW_MONGO_IN_TEST: 'true',
    MONGODB_URI: 'mongodb+srv://u:p@prod.mongodb.net/finpulse',
    FINPULSE_TEST_MONGODB_URI: 'mongodb://u:p@h1:27017,h2:27017/finpulse_test_suite?replicaSet=rs0',
  });
  assert.equal(okIsolatedCfg.allowed, true);
  assert.equal(okIsolatedCfg.dbName, 'finpulse_test_suite');

  // 2. Shared lockUntil normalization across numbers, Date, ISO strings, and malformed values
  const futureMs = Date.now() + 60_000;
  const pastMs = Date.now() - 60_000;
  assert.equal(dbMod.evaluateLockUntil(null).isLocked, false);
  assert.equal(dbMod.evaluateLockUntil(undefined).isLocked, false);
  assert.equal(dbMod.evaluateLockUntil(futureMs).isLocked, true);
  assert.equal(dbMod.evaluateLockUntil(pastMs).isLocked, false);
  assert.equal(dbMod.evaluateLockUntil(new Date(futureMs)).isLocked, true);
  assert.equal(dbMod.evaluateLockUntil(new Date(pastMs)).isLocked, false);
  assert.equal(dbMod.evaluateLockUntil(new Date(futureMs).toISOString()).isLocked, true);
  assert.equal(dbMod.evaluateLockUntil(new Date('invalid')).isLocked, true);
  assert.equal(dbMod.evaluateLockUntil(new Date('invalid')).isValid, false);
  assert.equal(dbMod.evaluateLockUntil('corrupted-lock').isLocked, true);
  assert.equal(dbMod.evaluateLockUntil('').isLocked, true);
  assert.equal(dbMod.evaluateLockUntil(-1).isLocked, true);
  assert.equal(dbMod.evaluateLockUntil(Number.NaN).isLocked, true);

  // 3. Strict role validation (rejects user, viewer, support, empty, null, undefined, and bad lockUntil)
  const baseVerifiedAdmin: IUser = {
    id: 'adm-strict-1',
    name: 'Strict Admin',
    email: 'rjrajeshpal30@gmail.com',
    passwordHash: 'hash',
    isVerified: true,
    role: 'admin',
    accountStatus: 'active',
    lockUntil: null,
    currency: 'INR',
    monthlyBudgetInPaise: 0,
    reminderDayOfMonth: 1,
    emailNotificationsEnabled: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
  assert.equal(supportMod.isAdminUser(baseVerifiedAdmin), true);
  for (const badRole of ['user', 'viewer', 'support', '', null, undefined] as Array<string | null | undefined>) {
    assert.equal(supportMod.isAdminUser({ ...baseVerifiedAdmin, role: badRole }), false);
  }
  assert.equal(supportMod.isAdminUser({ ...baseVerifiedAdmin, isVerified: false }), false);
  assert.equal(supportMod.isAdminUser({ ...baseVerifiedAdmin, accountStatus: 'suspended' }), false);
  assert.equal(supportMod.isAdminUser({ ...baseVerifiedAdmin, accountStatus: 'locked' }), false);
  assert.equal(supportMod.isAdminUser({ ...baseVerifiedAdmin, lockUntil: new Date(futureMs) }), false);
  assert.equal(supportMod.isAdminUser({ ...baseVerifiedAdmin, lockUntil: 'invalid-date' }), false);

  // 4. Rate-limit configuration bounds validation
  assert.equal(limiterMod.parsePositiveIntConfig('25', 10), 25);
  assert.equal(limiterMod.parsePositiveIntConfig('0', 10), 10);
  assert.equal(limiterMod.parsePositiveIntConfig('-5', 10), 10);
  assert.equal(limiterMod.parsePositiveIntConfig('Infinity', 10), 10);
  assert.equal(limiterMod.parsePositiveIntConfig('NaN', 10), 10);
  assert.equal(limiterMod.parsePositiveIntConfig('abc', 10), 10);
  assert.equal(limiterMod.parsePositiveIntConfig(1.5, 10), 10);

  // 5. Atlas outage fail-closed HTTP 503 on requireAdmin without falling back to stale memoryDb
  const { adminUser } = seedIsolatedInMemoryUsers();
  const { jwtSecret } = secMod.resolveJwtSecrets(process.env);
  const adminToken = jwt.sign({ id: adminUser.id, email: adminUser.email, role: 'admin' }, jwtSecret, { expiresIn: '5m' });
  const { server, baseUrl } = await listenApp();
  try {
    dbMod.setMongoConnectionStateForTest(true);
    const res = await fetch(`${baseUrl}/api/admin/feedback`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(res.status, 503);
    const body: any = await res.json();
    assert.equal(body.code, 'AUTH_DB_UNAVAILABLE');
  } finally {
    dbMod.setMongoConnectionStateForTest(false);
    server.closeAllConnections?.();
    server.close();
    dbMod.resetMemoryDbForTest();
  }
});

test('Round 5 regression: Refresh token Atlas outage 503 preserves cookies vs 401 clears, audited admin provisioning rollback, and hardened URI parser', async () => {
  limiterMod.resetAllRateLimitersForTest();

  // 1. Hardened URI parser rejects unencoded '/' in credentials, double-slash paths, and invalid percent escapes
  assert.equal(dbMod.extractMongoDbNameFromUri('mongodb://user:pa/ss@host1:27017/finpulse_test'), '');
  assert.equal(dbMod.extractMongoDbNameFromUri('mongodb://host1:27017//finpulse'), '');
  assert.equal(dbMod.extractMongoDbNameFromUri('mongodb://host1:27017/finpulse_test%ZZ'), '');
  assert.equal(dbMod.extractMongoDbNameFromUri('mongodb://host1:27017/finpulse_test/extra'), '');

  assert.throws(
    () =>
      dbMod.validateIsolatedTestMongoConfig({
        FINPULSE_ALLOW_MONGO_IN_TEST: 'true',
        FINPULSE_TEST_MONGODB_URI: 'mongodb://user:pa/ss@host1:27017/finpulse_test',
      }),
    /malformed test MongoDB URI/i
  );
  assert.throws(
    () =>
      dbMod.validateIsolatedTestMongoConfig({
        FINPULSE_ALLOW_MONGO_IN_TEST: 'true',
        FINPULSE_TEST_MONGODB_URI: 'mongodb://host1:27017//finpulse_test',
        FINPULSE_TEST_MONGODB_DB_NAME: 'finpulse_test',
      }),
    /malformed test MongoDB URI/i
  );
  const missingUriPathOk = dbMod.validateIsolatedTestMongoConfig({
    FINPULSE_ALLOW_MONGO_IN_TEST: 'true',
    MONGODB_URI: 'mongodb+srv://u:p%40ss@prod.mongodb.net/finpulse?retryWrites=true',
    FINPULSE_TEST_MONGODB_URI: 'mongodb://u:p%40ss@h1:27017,h2:27017/?replicaSet=rs0',
    FINPULSE_TEST_MONGODB_DB_NAME: 'finpulse_test_iso',
  });
  assert.equal(missingUriPathOk.allowed, true);
  assert.equal(missingUriPathOk.dbName, 'finpulse_test_iso');

  // 2. Refresh token Atlas outage returns 503 WITHOUT clearing cookies; invalid/missing token clears cookies with 401
  const { normalUser } = seedIsolatedInMemoryUsers();
  const { jwtRefreshSecret } = secMod.resolveJwtSecrets(process.env);
  const rawRefresh = jwt.sign(
    { id: normalUser.id, email: normalUser.email, jti: 'jti-r5-1' },
    jwtRefreshSecret,
    { expiresIn: '7d' }
  );
  const { server, baseUrl } = await listenApp();
  try {
    // 2a. Valid JWT refresh token NOT present in local DB -> 401 + Set-Cookie clears refresh cookies
    const badRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: { Cookie: `finpulse_refresh_token=${rawRefresh}` },
    });
    assert.equal(badRes.status, 401);
    const badSetCookies = badRes.headers.getSetCookie ? badRes.headers.getSetCookie().join(';') : (badRes.headers.get('set-cookie') || '');
    assert.match(badSetCookies, /finpulse_refresh_token=;/);

    // 2b. Atlas outage -> findRefreshTokenByHash throws DatabaseUnavailableError -> 503 + NO cookie clearing
    dbMod.setMongoConnectionStateForTest(true);
    const outageRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: { Cookie: `finpulse_refresh_token=${rawRefresh}` },
    });
    assert.equal(outageRes.status, 503);
    const outageBody: any = await outageRes.json();
    assert.equal(outageBody.code, 'AUTH_DB_UNAVAILABLE');
    const outageSetCookies = outageRes.headers.getSetCookie ? outageRes.headers.getSetCookie().join(';') : (outageRes.headers.get('set-cookie') || '');
    assert.equal(outageSetCookies, '');
  } finally {
    dbMod.setMongoConnectionStateForTest(false);
    server.closeAllConnections?.();
    server.close();
  }

  // 3. Explicit operator provisioning uses strict email lookup, audits success, and rolls back if audit fails
  seedIsolatedInMemoryUsers();
  const db = dbMod.getDb();
  // Remove the seeded exact-email admin fixture so rjrajeshpal30@gmail.com is genuinely absent
  // while keeping rem-normal-user and preserving the legacy alias candidate below.
  db.users = db.users.filter((u) => u.id !== 'rem-admin-user');
  assert.equal(db.users.some((u) => u.email.toLowerCase() === 'rjrajeshpal30@gmail.com'), false);

  const aliasCandidate: IUser = {
    id: 'user-1794473436793-0d16c1',
    name: 'Legacy Alias Target',
    email: 'rjrajeshpal30062003@gmail.com',
    passwordHash: 'not-used',
    isVerified: true,
    role: 'user',
    accountStatus: 'active',
    lockUntil: null,
    currency: 'INR',
    monthlyBudgetInPaise: 0,
    reminderDayOfMonth: 1,
    emailNotificationsEnabled: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
  const unverifiedCandidate: IUser = {
    ...aliasCandidate,
    id: 'unverif-prov-1',
    email: 'unverified-prov@example.com',
    isVerified: false,
  };
  db.users.push(aliasCandidate, unverifiedCandidate);

  try {
    // Rejects unverified user
    await assert.rejects(
      () => dbMod.provisionVerifiedAdminRole('unverified-prov@example.com'),
      /must verify email/i
    );
    // Rejects legacy Rajesh alias email unless an exact email match exists
    await assert.rejects(
      () => dbMod.provisionVerifiedAdminRole('rjrajeshpal30@gmail.com'),
      /no user found/i
    );
    assert.equal(db.users.find((u) => u.id === 'user-1794473436793-0d16c1')?.role, 'user');

    // Rolls back role cleanly if audit persistence fails
    dbMod.setAuditPersistenceHookForTest(() => {
      throw new Error('Simulated audit store write failure');
    });
    await assert.rejects(
      () => dbMod.provisionVerifiedAdminRole('rem-normal@example.com'),
      /rolled back because audit logging failed/i
    );
    assert.equal(db.users.find((u) => u.id === 'rem-normal-user')?.role, 'user');
    assert.equal(db.adminAuditLogs!.some((l) => l.action === 'provision_admin_role' && l.targetId === 'rem-normal-user'), false);

    // Succeeds and records audit entry without inventing an authenticated actor
    dbMod.setAuditPersistenceHookForTest(null);
    const promoted = await dbMod.provisionVerifiedAdminRole('rem-normal@example.com', {
      operatorContext: 'unit_test_operator',
    });
    assert.equal(promoted.role, 'admin');
    assert.equal(db.users.find((u) => u.id === 'user-1794473436793-0d16c1')?.role, 'user');
    const provAudit = db.adminAuditLogs!.find((l) => l.action === 'provision_admin_role' && l.targetId === 'rem-normal-user');
    assert.ok(provAudit);
    assert.equal(provAudit!.actorId, 'operator:manual-provisioning');
    assert.equal(provAudit!.status, 'success');
    assert.match(provAudit!.summary, /source=unit_test_operator/);
  } finally {
    dbMod.setAuditPersistenceHookForTest(null);
    dbMod.resetMemoryDbForTest();
  }
});

test('Round 7 regression: Atomic MongoDB transactions for refresh-token rotation and admin provisioning (mocked drivers, no Atlas)', async () => {
  limiterMod.resetAllRateLimitersForTest();

  const { normalUser } = seedIsolatedInMemoryUsers();
  const { jwtRefreshSecret } = secMod.resolveJwtSecrets(process.env);
  const oldRawRefresh = jwt.sign(
    { id: normalUser.id, email: normalUser.email, jti: 'jti-r7-old' },
    jwtRefreshSecret,
    { expiresIn: '7d' }
  );
  const oldHash = crypto.createHash('sha256').update(oldRawRefresh).digest('hex');

  type TokenDoc = { id: string; userId: string; tokenHash: string; expiresAt: string; revoked: boolean; createdAt: string };
  type AuditDoc = { id: string; actorId: string; actorEmailMasked: string; action: string; targetType: string; targetId?: string; status: 'success' | 'denied' | 'error'; summary: string; createdAt: string };

  let atlasUsers: IUser[] = [];
  let atlasTokens: TokenDoc[] = [];
  let atlasAudits: AuditDoc[] = [];

  const resetMockAtlas = () => {
    atlasUsers = [
      {
        id: normalUser.id,
        name: normalUser.name,
        email: normalUser.email,
        passwordHash: 'hash',
        isVerified: true,
        role: 'user',
        accountStatus: 'active',
        lockUntil: null,
        currency: 'INR',
        monthlyBudgetInPaise: 0,
        reminderDayOfMonth: 1,
        emailNotificationsEnabled: true,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ];
    atlasTokens = [
      {
        id: 'tok-r7-old',
        userId: normalUser.id,
        tokenHash: oldHash,
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        revoked: false,
        createdAt: new Date().toISOString(),
      },
    ];
    atlasAudits = [];
  };

  let revokeHook: (() => Promise<void>) | null = null;
  let insertTokenHook: (() => Promise<void>) | null = null;
  let commitRefreshHook: (() => Promise<void>) | null = null;
  let promoteUserHook: (() => Promise<void>) | null = null;
  let insertAuditHook: (() => Promise<void>) | null = null;
  let adminTxStartHook: (() => Promise<void>) | null = null;

  const installMockAtlasHarness = () => {
    dbMod.setMongoConnectionStateForTest(true);
    dbMod.setMongoTestHarnessForTest({
      authoritativeReady: true,
      findUserById: async (id) => atlasUsers.find((u) => u.id === id) || null,
      findUserByExactEmail: async (email) => atlasUsers.find((u) => u.email.toLowerCase() === email) || null,
      findRefreshTokenByHash: async (hash) => atlasTokens.find((t) => t.tokenHash === hash && !t.revoked) || null,
      refreshDriver: {
        async runTransaction(fn) {
          const snapshot = atlasTokens.map((t) => ({ ...t }));
          try {
            const res = await fn({
              findAndRevokeUnrevokedToken: async (hash) => {
                if (revokeHook) await revokeHook();
                const match = atlasTokens.find((t) => t.tokenHash === hash && !t.revoked);
                if (!match) return null;
                const before = { ...match };
                match.revoked = true;
                return before;
              },
              insertRefreshToken: async (token) => {
                if (insertTokenHook) await insertTokenHook();
                atlasTokens.push({ ...token });
              },
            });
            if (commitRefreshHook) await commitRefreshHook();
            return res;
          } catch (err) {
            atlasTokens = snapshot;
            throw err;
          }
        },
      },
      adminDriver: {
        async runTransaction(fn) {
          if (adminTxStartHook) await adminTxStartHook();
          const userSnap = atlasUsers.map((u) => ({ ...u }));
          const auditSnap = atlasAudits.map((a) => ({ ...a }));
          try {
            const res = await fn({
              findUserByExactEmail: async (email) => {
                const u = atlasUsers.find((x) => x.email.toLowerCase() === email);
                return u ? { ...u } : null;
              },
              promoteUserRoleToAdmin: async (uid) => {
                if (promoteUserHook) await promoteUserHook();
                const u = atlasUsers.find((x) => x.id === uid && x.role !== 'admin');
                if (!u) return null;
                u.role = 'admin';
                return { ...u };
              },
              insertAuditLog: async (entry) => {
                if (insertAuditHook) await insertAuditHook();
                atlasAudits.push({ ...entry });
              },
            });
            return res;
          } catch (err) {
            atlasUsers = userSnap;
            atlasAudits = auditSnap;
            throw err;
          }
        },
      },
    });
  };

  const { server, baseUrl } = await listenApp();
  try {
    installMockAtlasHarness();

    // --- PART 1: Refresh-token transaction semantics ---

    // 1.1 Revoke failure prevents replacement insertion and returns 503 without clearing cookies
    resetMockAtlas();
    revokeHook = async () => {
      throw new Error('Simulated revoke write failure');
    };
    const revokeFailRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: { Cookie: `finpulse_refresh_token=${oldRawRefresh}` },
    });
    assert.equal(revokeFailRes.status, 503);
    assert.equal(atlasTokens.length, 1);
    assert.equal(atlasTokens[0].revoked, false);
    assert.equal(revokeFailRes.headers.getSetCookie ? revokeFailRes.headers.getSetCookie().join('') : '', '');

    // 1.2 Replacement insert failure aborts transaction & rolls back old-token revocation -> 503 without clearing cookie
    resetMockAtlas();
    revokeHook = null;
    insertTokenHook = async () => {
      throw new Error('Simulated replacement insert failure');
    };
    const insertFailRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: { Cookie: `finpulse_refresh_token=${oldRawRefresh}` },
    });
    assert.equal(insertFailRes.status, 503);
    assert.equal(atlasTokens.length, 1);
    assert.equal(atlasTokens[0].revoked, false);
    assert.equal(insertFailRes.headers.getSetCookie ? insertFailRes.headers.getSetCookie().join('') : '', '');

    // 1.3 Commit failure rolls back both operations -> 503 without clearing/setting cookies
    resetMockAtlas();
    insertTokenHook = null;
    commitRefreshHook = async () => {
      throw new Error('Simulated transaction commit timeout');
    };
    const commitFailRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: { Cookie: `finpulse_refresh_token=${oldRawRefresh}` },
    });
    assert.equal(commitFailRes.status, 503);
    assert.equal(atlasTokens.length, 1);
    assert.equal(atlasTokens[0].revoked, false);
    assert.equal(commitFailRes.headers.getSetCookie ? commitFailRes.headers.getSetCookie().join('') : '', '');

    // 1.4 Concurrent refresh requests: only one can rotate; second fails cleanly with 401
    resetMockAtlas();
    commitRefreshHook = null;
    const [raceA, raceB] = await Promise.all([
      fetch(`${baseUrl}/api/auth/refresh`, {
        method: 'POST',
        headers: { Cookie: `finpulse_refresh_token=${oldRawRefresh}` },
      }),
      fetch(`${baseUrl}/api/auth/refresh`, {
        method: 'POST',
        headers: { Cookie: `finpulse_refresh_token=${oldRawRefresh}` },
      }),
    ]);
    const statuses = [raceA.status, raceB.status].sort();
    assert.deepEqual(statuses, [200, 401]);
    assert.equal(atlasTokens.length, 2);
    assert.equal(atlasTokens[0].revoked, true);
    assert.equal(atlasTokens[1].revoked, false);
    const okRes = raceA.status === 200 ? raceA : raceB;
    const okCookies = okRes.headers.getSetCookie ? okRes.headers.getSetCookie().join(';') : (okRes.headers.get('set-cookie') || '');
    assert.match(okCookies, /finpulse_refresh_token=/);

    // 1.5 Replaying already-revoked old token yields 401 + cookie clear
    const replayRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: { Cookie: `finpulse_refresh_token=${oldRawRefresh}` },
    });
    assert.equal(replayRes.status, 401);
    const replayCookies = replayRes.headers.getSetCookie ? replayRes.headers.getSetCookie().join(';') : (replayRes.headers.get('set-cookie') || '');
    assert.match(replayCookies, /finpulse_refresh_token=;/);

    // 1.6 Logout still uses best-effort revocation and clears cookies cleanly without 503
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: `finpulse_refresh_token=${oldRawRefresh}` },
    });
    assert.equal(logoutRes.status, 200);
    const logoutCookies = logoutRes.headers.getSetCookie ? logoutRes.headers.getSetCookie().join(';') : (logoutRes.headers.get('set-cookie') || '');
    assert.match(logoutCookies, /finpulse_refresh_token=;/);

    // --- PART 2: Atomic administrator provisioning ---

    // 2.1 Audit insertion failure aborts user promotion cleanly
    resetMockAtlas();
    insertAuditHook = async () => {
      throw new Error('Simulated audit log insert failure');
    };
    await assert.rejects(
      () => dbMod.provisionVerifiedAdminRole(normalUser.email),
      /audit log insert failure/i
    );
    assert.equal(atlasUsers[0].role, 'user');
    assert.equal(atlasAudits.length, 0);

    // 2.2 Promotion failure creates zero audit records
    resetMockAtlas();
    insertAuditHook = null;
    promoteUserHook = async () => {
      throw new Error('Simulated user promotion write failure');
    };
    await assert.rejects(
      () => dbMod.provisionVerifiedAdminRole(normalUser.email),
      /user promotion write failure/i
    );
    assert.equal(atlasUsers[0].role, 'user');
    assert.equal(atlasAudits.length, 0);

    // 2.3 Unsupported transaction environment fails closed cleanly
    resetMockAtlas();
    promoteUserHook = null;
    adminTxStartHook = async () => {
      const e: any = new Error('Transaction numbers are only allowed on a replica set member');
      e.code = 20;
      throw e;
    };
    await assert.rejects(
      () => dbMod.provisionVerifiedAdminRole(normalUser.email),
      /MongoDB transactions are required/i
    );
    assert.equal(atlasUsers[0].role, 'user');
    assert.equal(atlasAudits.length, 0);

    // 2.4 Ineligible accounts (unverified, suspended, locked) rejected before modifying state
    adminTxStartHook = null;
    atlasUsers.push(
      { ...atlasUsers[0], id: 'r7-unverif', email: 'r7-unverif@example.com', isVerified: false },
      { ...atlasUsers[0], id: 'r7-susp', email: 'r7-susp@example.com', accountStatus: 'suspended' },
      { ...atlasUsers[0], id: 'r7-lock', email: 'r7-lock@example.com', lockUntil: Date.now() + 60_000 }
    );
    await assert.rejects(() => dbMod.provisionVerifiedAdminRole('r7-unverif@example.com'), /verify email/i);
    await assert.rejects(() => dbMod.provisionVerifiedAdminRole('r7-susp@example.com'), /locked or suspended/i);
    await assert.rejects(() => dbMod.provisionVerifiedAdminRole('r7-lock@example.com'), /locked or suspended/i);

    // 2.5 Successful atomic promotion + audit commit, and repeated call is a safe idempotent no-op
    const promoted = await dbMod.provisionVerifiedAdminRole(normalUser.email, { operatorContext: 'r7_cli' });
    assert.equal(promoted.role, 'admin');
    assert.equal(atlasUsers[0].role, 'admin');
    assert.equal(atlasAudits.length, 1);
    assert.equal(atlasAudits[0].targetId, normalUser.id);

    const repeat = await dbMod.provisionVerifiedAdminRole(normalUser.email, { operatorContext: 'r7_cli' });
    assert.equal(repeat.role, 'admin');
    assert.equal(atlasAudits.length, 1);
  } finally {
    dbMod.setMongoTestHarnessForTest(null);
    dbMod.setMongoConnectionStateForTest(false);
    server.closeAllConnections?.();
    server.close();
    dbMod.resetMemoryDbForTest();
  }
});
