import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import cookieParser from 'cookie-parser';
import {
  DEFAULT_SERVER_LEASE_MS,
  INACTIVITY_LIMIT_MS,
  createPersistedSessionRecord,
  evaluateSessionPolicy,
  markSessionRequiresOtpReauth,
  touchSessionActivity,
} from '../sessionPolicy';
import {
  createEncryptedVault,
  createMemoryVaultBackend,
  generateRandomAes256KeyBase64,
  type VaultStorageBackend,
} from '../encryptedVault';
import {
  applyPendingOperationsToSnapshot,
  classifySyncError,
  computeExponentialBackoffWithJitterMs,
  createSyncManager,
  resolveIdReferences,
  type CachedFinancialBundle,
} from '../syncEngine';
import {
  createSecureRefreshTokenStore,
  type NativeSecureStorageAdapter,
} from '../../../mobile/services/secureTokenStorage';
import { createMobileApiClient } from '../../../mobile/services/mobileApi';
import { createMobileOfflineSessionManager } from '../../../mobile/services/mobileOfflineSession';
import { createMobileFinancialService } from '../../../mobile/services/mobileFinancialService';
import { createMobileFinancialStore } from '../../../mobile/services/mobileFinancialStore';
import { createMobileSyncCoordinator } from '../../../mobile/services/mobileSyncCoordinator';
import { createWebOfflineManager } from '../../webOfflineManager';

let tempDir = '';
let setDatabasePersistenceForTest: any;
let EmailServiceRef: any;
let origSendVerificationEmail: any;
let origSendReauthEmail: any;
let origSendPasswordResetEmail: any;
let getDb: any;
let saveDatabase: any;
let apiRoutes: any;
let server: http.Server | null = null;
let serverBaseUrl = '';
let serverPort = 0;
let isBackendAvailable = true;
const capturedOtps: Array<{ email: string; otp: string }> = [];

function createMockNativePlugin(initial?: Record<string, string>): NativeSecureStorageAdapter {
  const store = new Map<string, string>(Object.entries(initial || {}));
  return {
    async get({ key }) {
      if (!store.has(key)) throw new Error('Item with given key does not exist');
      return { value: store.get(key)! };
    },
    async set({ key, value }) {
      store.set(key, value);
      return { value: true };
    },
    async remove({ key }) {
      if (!store.has(key)) throw new Error('Item with given key does not exist');
      store.delete(key);
      return { value: true };
    },
  };
}

function createPersistentFileBackend(filePath: string): VaultStorageBackend {
  const loadState = (): { keys: Record<string, any>; records: Record<string, any> } => {
    try {
      if (fs.existsSync(filePath)) {
        return JSON.parse(fs.readFileSync(filePath, 'utf8'));
      }
    } catch {
      // ignore
    }
    return { keys: {}, records: {} };
  };
  const saveState = (data: { keys: Record<string, any>; records: Record<string, any> }) => {
    fs.writeFileSync(filePath, JSON.stringify(data), 'utf8');
  };

  return {
    async getRecord<T = unknown>(store: 'keys' | 'records', key: string): Promise<T | null> {
      const s = loadState();
      return (s[store][key] as T | undefined) ?? null;
    },
    async putRecord(store: 'keys' | 'records', key: string, value: unknown): Promise<void> {
      const s = loadState();
      s[store][key] = value;
      saveState(s);
    },
    async deleteRecord(store: 'keys' | 'records', key: string): Promise<void> {
      const s = loadState();
      delete s[store][key];
      saveState(s);
    },
    async listKeys(store: 'keys' | 'records'): Promise<string[]> {
      const s = loadState();
      return Object.keys(s[store]);
    },
    async clearStore(store: 'keys' | 'records'): Promise<void> {
      const s = loadState();
      s[store] = {};
      saveState(s);
    },
  };
}

async function startBackendServer(): Promise<void> {
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use((req, res, next) => {
    if (!isBackendAvailable) {
      res.status(503).json({
        error: 'Render backend temporarily unavailable (cold start or offline simulation)',
        code: 'SERVER_ERROR',
      });
      return;
    }
    next();
  });
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'FinPulse Offline Sync Test Backend' });
  });
  app.use('/api', apiRoutes);

  await new Promise<void>((resolve) => {
    server = app.listen(serverPort || 0, '127.0.0.1', () => {
      const addr = server!.address() as any;
      serverPort = addr.port;
      serverBaseUrl = `http://127.0.0.1:${serverPort}/api`;
      resolve();
    });
  });
}

async function stopBackendServer(): Promise<void> {
  if (!server) return;
  const s = server;
  server = null;
  (s as any).closeAllConnections?.();
  await new Promise<void>((resolve) => s.close(() => resolve()));
}

function resetInMemoryDb() {
  const db = getDb();
  db.users = [];
  db.bankAccounts = [];
  db.cashWallets = [];
  db.creditCards = [];
  db.transactions = [];
  db.budgetAllocations = [];
  db.investments = [];
  db.fixedDeposits = [];
  db.emergencyFunds = [];
  db.savingsGoals = [];
  db.notifications = [];
  db.refreshTokens = [];
  db.emailVerifications = [];
  db.adminAuditLogs = [];
  saveDatabase();
}

async function registerAndLoginUser(email: string, password: string, name = 'Offline User') {
  capturedOtps.length = 0;
  const regRes = await fetch(`${serverBaseUrl}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, email, password, confirmPassword: password }),
  });
  const regData: any = await regRes.json();
  if (regRes.status !== 200 && regRes.status !== 201) {
    throw new Error(`Register failed (${regRes.status}): ${JSON.stringify(regData)}`);
  }

  let verifyResData = regData;
  if (regData.requiresVerification) {
    const otpEntry = capturedOtps.find((m) => m.email.toLowerCase() === email.toLowerCase());
    assert.ok(otpEntry?.otp, 'Expected OTP to be captured for registration email');
    const verRes = await fetch(`${serverBaseUrl}/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, otp: otpEntry.otp }),
    });
    verifyResData = await verRes.json();
    assert.equal(verRes.status, 200);
  }
  return verifyResData;
}

before(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'finpulse-offline-test-'));
  process.env.FINPULSE_DATA_DIR = tempDir;
  process.env.JWT_SECRET = 'offline-test-jwt-secret-key-at-least-32-chars!!';
  process.env.JWT_REFRESH_SECRET = 'offline-test-refresh-secret-key-at-least-32!!';
  process.env.NODE_ENV = 'test';
  process.env.RATE_LIMIT_LOGIN_IP_MAX = '1000';
  process.env.RATE_LIMIT_REGISTER_IP_MAX = '1000';
  process.env.RATE_LIMIT_OTP_IP_MAX = '1000';

  const dbMod = await import('../../../../backend/db');
  setDatabasePersistenceForTest = dbMod.setDatabasePersistenceForTest;
  getDb = dbMod.getDb;
  saveDatabase = dbMod.saveDatabase;

  const emailMod = await import('../../../../backend/services/emailService');
  EmailServiceRef = emailMod.EmailService;
  origSendVerificationEmail = EmailServiceRef.sendVerificationEmail;
  origSendReauthEmail = EmailServiceRef.sendReauthVerificationEmail;
  origSendPasswordResetEmail = EmailServiceRef.sendPasswordResetEmail;

  EmailServiceRef.sendVerificationEmail = async ({ email, otp }: any) => {
    capturedOtps.push({ email, otp });
    return { messageId: `mock-verify-${Date.now()}` };
  };
  EmailServiceRef.sendReauthVerificationEmail = async ({ email, otp }: any) => {
    capturedOtps.push({ email, otp });
    return { messageId: `mock-reauth-${Date.now()}` };
  };
  EmailServiceRef.sendPasswordResetEmail = async ({ email, otp }: any) => {
    capturedOtps.push({ email, otp });
    return { messageId: `mock-reset-${Date.now()}` };
  };

  setDatabasePersistenceForTest({
    enabled: false,
    dataDir: tempDir,
    dbFilePath: path.join(tempDir, 'db.json'),
  });

  const apiMod = await import('../../../../backend/routes/api');
  apiRoutes = apiMod.default;
  await startBackendServer();
});

beforeEach(async () => {
  isBackendAvailable = true;
  if (!server) {
    await startBackendServer();
  }
  capturedOtps.length = 0;
  resetInMemoryDb();
});

after(async () => {
  if (EmailServiceRef) {
    EmailServiceRef.sendVerificationEmail = origSendVerificationEmail;
    EmailServiceRef.sendReauthVerificationEmail = origSendReauthEmail;
    EmailServiceRef.sendPasswordResetEmail = origSendPasswordResetEmail;
  }
  await stopBackendServer();
  if (tempDir && fs.existsSync(tempDir)) {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('Scenario 1 & 2: Valid saved session opens immediately when backend is unavailable vs available, without waiting for Render', async () => {
  const userPayload = await registerAndLoginUser('s1@finpulse.test', 'StrongPass#123', 'Aarav');
  const nativePlugin = createMockNativePlugin();
  const tokenStore = createSecureRefreshTokenStore({
    isNative: () => true,
    nativePlugin,
  });
  await tokenStore.setRefreshToken(userPayload.refreshToken);

  const vaultFile = path.join(tempDir, 'vault-s1.json');
  let clock = 1_750_000_000_000;
  const backend = createPersistentFileBackend(vaultFile);

  const offlineSessionMgr = createMobileOfflineSessionManager({
    tokenStore,
    vault: createEncryptedVault({
      backend,
      keyProvider: {
        async getOrCreateRawKeyBase64() {
          const existing = await tokenStore.getSecureItem?.('finpulse_native_vault_aes_key_v1');
          if (existing) return existing;
          const created = generateRandomAes256KeyBase64();
          await tokenStore.setSecureItem?.('finpulse_native_vault_aes_key_v1', created);
          return created;
        },
      },
    }),
    nowMs: () => clock,
  });

  await offlineSessionMgr.establishServerVerifiedSession({
    user: userPayload.user,
    serverExpiresAt: userPayload.sessionExpiresAt,
  });

  // Scenario 1: Stop backend completely (connection refused / unavailable)
  await stopBackendServer();
  clock += 6 * 60 * 60 * 1000; // 6 hours later (<48h)

  const evalOffline = await offlineSessionMgr.evaluateStoredSession();
  assert.equal(evalOffline.evaluation.valid, true, 'Session within 48h and lease must validate locally');
  assert.equal(evalOffline.record?.user.id, userPayload.user.id);

  const mobileClient = createMobileApiClient({
    tokenStore,
    getBaseUrl: () => serverBaseUrl,
  });
  await assert.rejects(() => mobileClient.restoreSession(), /Cannot reach FinPulse backend/);
  // Stored Keystore refresh token must still remain intact after backend outage
  assert.equal(await mobileClient.hasStoredRefreshToken(), true);

  // Scenario 2: Bring backend back up -> background revalidation succeeds & updates lastServerVerifiedAt
  await startBackendServer();
  clock += 60 * 60 * 1000;
  const refreshed = await mobileClient.restoreSession();
  assert.equal(refreshed.user.id, userPayload.user.id);
  const updatedRec = await offlineSessionMgr.establishServerVerifiedSession({
    user: refreshed.user,
    serverExpiresAt: refreshed.sessionExpiresAt,
  });
  assert.equal(updatedRec.lastServerVerifiedAt, clock);
});

test('Scenario 3: Session inactive > 48h cannot be bypassed offline and requires password + email OTP re-verification', async () => {
  const email = 'inactive48@finpulse.test';
  const password = 'Password#48h!';
  const userPayload = await registerAndLoginUser(email, password);

  let clock = 1_750_000_000_000;
  const rec = await createPersistedSessionRecord({
    user: userPayload.user,
    deviceId: 'dev-1',
    serverExpiresAt: new Date(clock + DEFAULT_SERVER_LEASE_MS).toISOString(),
    nowMs: clock,
  });

  // Advance 49 hours (> 48h inactivity limit) -> must fail closed even offline!
  clock += INACTIVITY_LIMIT_MS + 60 * 60 * 1000;
  const evalExpired = await evaluateSessionPolicy(rec, clock);
  assert.equal(evalExpired.valid, false);
  assert.equal(evalExpired.reason, 'inactivity_expired');
  assert.equal(evalExpired.requiresOtpReauth, true);

  // Offline activity touch after expiry MUST NOT extend or restore the session
  const touchAfterExpiry = await touchSessionActivity(rec, clock);
  assert.equal(touchAfterExpiry.evaluation.valid, false);
  assert.equal(touchAfterExpiry.updated.requiresOtpReauth, true);
  assert.equal(touchAfterExpiry.updated.offlineLeaseExpiresAt, rec.offlineLeaseExpiresAt);

  // Real backend Password + Email OTP re-verification flow
  const mobileClient = createMobileApiClient({
    tokenStore: createSecureRefreshTokenStore({
      isNative: () => true,
      nativePlugin: createMockNativePlugin(),
    }),
    getBaseUrl: () => serverBaseUrl,
  });

  // Wrong password rejected cleanly
  await assert.rejects(
    () => mobileClient.reauthChallenge({ email, password: 'WrongPassword!' }),
    (err: any) => err.status === 401
  );

  // Valid password triggers 6-digit email OTP
  capturedOtps.length = 0;
  const challenge = await mobileClient.reauthChallenge({ email, password });
  assert.equal(challenge.success, true);
  assert.equal(challenge.requiresOtp, true);
  const reauthOtp = capturedOtps[0]?.otp;
  assert.ok(reauthOtp && /^\d{6}$/.test(reauthOtp));

  // Verify wrong OTP fails without unlocking
  await assert.rejects(
    () => mobileClient.reauthVerify({ email, password, otp: '000000' }),
    (err: any) => err.status === 400
  );

  // Verify valid password + real OTP issues new session tokens
  const unlocked = await mobileClient.reauthVerify({ email, password, otp: reauthOtp });
  assert.equal(unlocked.success, true);
  assert.ok(unlocked.accessToken);
  assert.ok(unlocked.refreshToken);
  assert.equal(unlocked.user.id, userPayload.user.id);
});

test('Scenario 4 & 5: Expired access token silently refreshes; revoked session immediately clears local state', async () => {
  const userPayload = await registerAndLoginUser('s4s5@finpulse.test', 'RotatePass#1');
  const nativePlugin = createMockNativePlugin();
  const tokenStore = createSecureRefreshTokenStore({
    isNative: () => true,
    nativePlugin,
  });
  await tokenStore.setRefreshToken(userPayload.refreshToken);

  const client = createMobileApiClient({
    tokenStore,
    getBaseUrl: () => serverBaseUrl,
  });

  // Scenario 4: Simulate process restart/expired in-memory access token (accessToken === null) while refresh token is valid
  client.clearAccessTokenOnly();
  assert.equal(client.getAccessToken(), null);
  const accounts = await client.request<any[]>('/accounts');
  assert.ok(Array.isArray(accounts) && accounts.length >= 1, 'Expected auto refresh to fetch accounts');
  assert.ok(client.getAccessToken(), 'Expected rotated accessToken in memory');

  // Scenario 5: Revoke all refresh tokens on server -> next refresh must return 401 & clear stored Keystore token
  const db = getDb();
  db.refreshTokens = db.refreshTokens.map((rt: any) => ({ ...rt, revoked: true }));
  saveDatabase();
  client.clearAccessTokenOnly();

  await assert.rejects(
    () => client.restoreSession(),
    (err: any) => err.code === 'SESSION_EXPIRED' && err.status === 401
  );
  assert.equal(await client.hasStoredRefreshToken(), false, 'Revoked session must wipe stored refresh token');
});

test('Scenario 6, 7, 8, 9, 13: Encrypted persistence across offline restart/crash, ordered queue, temp-ID resolution & reconnect sync', async () => {
  const userPayload = await registerAndLoginUser('syncflow@finpulse.test', 'SyncPass#123');
  const uid = userPayload.user.id;
  const nativePlugin = createMockNativePlugin();
  const tokenStore = createSecureRefreshTokenStore({
    isNative: () => true,
    nativePlugin,
  });
  await tokenStore.setRefreshToken(userPayload.refreshToken);

  const vaultFile = path.join(tempDir, 'mobile-vault-crash.json');
  const vault = createEncryptedVault({
    backend: createPersistentFileBackend(vaultFile),
    keyProvider: {
      async getOrCreateRawKeyBase64() {
        const k = await tokenStore.getSecureItem?.('finpulse_native_vault_aes_key_v1');
        if (k) return k;
        const created = generateRandomAes256KeyBase64();
        await tokenStore.setSecureItem?.('finpulse_native_vault_aes_key_v1', created);
        return created;
      },
    },
  });

  const apiClient = createMobileApiClient({
    tokenStore,
    getBaseUrl: () => serverBaseUrl,
  });
  const baseBundle: CachedFinancialBundle = {
    userId: uid,
    selectedMonthYear: '2026-12',
    profile: userPayload.user,
    summary: null,
    analytics: null,
    accounts: await (async () => {
      await apiClient.restoreSession();
      return apiClient.request<any[]>('/accounts');
    })(),
    cash: await apiClient.request<any>('/cash'),
    creditCards: [],
    transactions: [],
    budget: null,
    investments: null,
    fixedDeposits: [],
    emergencyFund: null,
    savingsGoals: [],
    notifications: [],
    unreadNotificationsCount: 0,
    lastSyncedAt: new Date().toISOString(),
  };

  // Persist encrypted snapshot while online
  await vault.setItem('financial', uid, 'snapshot_v1', baseBundle);

  // Verify raw encrypted file on disk does NOT contain plaintext financial fields
  const rawDisk = fs.readFileSync(vaultFile, 'utf8');
  assert.equal(rawDisk.includes('Primary Bank'), false, 'Encrypted vault on disk must not expose plaintext');

  // Stop backend to simulate offline session + restart
  await stopBackendServer();
  apiClient.clearAccessTokenOnly();

  // Recreate fresh SyncManager after "app restart while offline" (Scenario 6)
  const syncMgr1 = createSyncManager({
    vault,
    transport: {
      executeRequest: ({ endpoint, method, body, idempotencyKey }) =>
        apiClient.request(endpoint, {
          method,
          headers: { 'X-Idempotency-Key': idempotencyKey },
          ...(body ? { body: JSON.stringify(body) } : {}),
        }),
      checkHealth: () => apiClient.checkHealth(),
      revalidateSession: async () => {
        await apiClient.restoreSession();
        return true;
      },
    },
  });
  await syncMgr1.bindUser(uid);
  const restoredBundle = await vault.getItem<CachedFinancialBundle>('financial', uid, 'snapshot_v1');
  assert.equal(restoredBundle?.accounts[0]?.bankName, 'Primary Bank');

  // Scenario 7 & 8: Create new bank account offline + create expense referencing that temp offline bank ID!
  const svc1 = createMobileFinancialService({
    client: apiClient,
    coldStartRetryDelayMs: 0,
    offlineCoordinator: {
      getActiveUserId: () => uid,
      isNavigatorOffline: () => false, // prove it also works cleanly via real network failure!
      enqueueOfflineMutation: async (p) => {
        await syncMgr1.enqueue({
          userId: uid,
          entityType: p.entityType,
          action: p.action,
          endpoint: p.endpoint,
          method: p.method,
          payload: p.payload,
          localEntityId: p.localEntityId,
          targetEntityId: p.targetEntityId,
          idempotencyKey: p.idempotencyKey,
        });
        return p.optimisticResult;
      },
    },
  });

  const offlineBank = await svc1.createAccount({
    bankName: 'Offline Vault Bank',
    accountHolderName: 'Sync User',
    accountType: 'Savings',
    accountNickname: 'Offline Reserve',
    accountNumber: '9876543210',
    openingBalanceInPaise: 500000,
  });
  assert.ok(offlineBank.id.startsWith('offline-bank-'));

  const offlineTx = await svc1.createTransaction({
    type: 'expense',
    mainCategory: 'Essential',
    subCategory: 'Groceries',
    amountInPaise: 12000,
    paymentMethod: 'Bank Account',
    sourceAccountId: offlineBank.id,
    description: 'Offline Organic Mart',
    date: '2026-12-20T10:00:00.000Z',
  });
  assert.ok(offlineTx.id.startsWith('offline-tx-'));
  assert.equal(syncMgr1.getOperations().length, 2);
  assert.equal(syncMgr1.getStatus().label, 'Synchronization pending');

  // Verify projection accurately computes bank balance minus offline expense & tags pending records
  const projected = applyPendingOperationsToSnapshot(restoredBundle!, syncMgr1.getOperations());
  const projectedBank = projected.accounts.find((a) => a.id === offlineBank.id);
  assert.equal(projectedBank?.balanceInPaise, 488000);
  assert.equal((projectedBank as any)?.syncStatus, 'pending');

  // Scenario 13: Simulate Android process termination mid-'syncing' by writing 'syncing' into persisted queue
  const queueOnDisk = await vault.getItem<any>('sync', uid, 'queue_state');
  queueOnDisk.operations[0].status = 'syncing';
  await vault.setItem('sync', uid, 'queue_state', queueOnDisk);

  // Recover in brand-new SyncManager instance after process restart -> 'syncing' becomes 'pending'
  const apiClientRestarted = createMobileApiClient({
    tokenStore,
    getBaseUrl: () => serverBaseUrl,
  });
  const syncMgrRestarted = createSyncManager({
    vault,
    transport: {
      executeRequest: ({ endpoint, method, body, idempotencyKey }) =>
        apiClientRestarted.request(endpoint, {
          method,
          headers: { 'X-Idempotency-Key': idempotencyKey },
          ...(body ? { body: JSON.stringify(body) } : {}),
        }),
      checkHealth: () => apiClientRestarted.checkHealth(),
      revalidateSession: async () => {
        await apiClientRestarted.restoreSession();
        return true;
      },
    },
  });
  syncMgr1.destroy();
  try {
    const recoveredOps = await syncMgrRestarted.bindUser(uid);
    assert.equal(recoveredOps.length, 2);
    assert.equal(recoveredOps[0].status, 'pending', 'Mid-sync op must recover to pending on process restart');

    // Scenario 9: Backend comes back online -> automatic sync resolves temp ID and saves both records in order
    await startBackendServer();
    const syncRes = await syncMgrRestarted.syncNow({ force: true });
    assert.equal(syncRes.syncedCount, 2);
    assert.equal(syncRes.failedCount, 0);
    assert.equal(syncMgrRestarted.getOperations().length, 0);

    const serverBanks = await apiClientRestarted.request<any[]>('/accounts');
    const createdBank = serverBanks.find((b) => b.bankName === 'Offline Vault Bank');
    assert.ok(createdBank, 'Offline created bank must exist on backend');
    assert.equal(createdBank.balanceInPaise, 488000, 'Dependent offline expense must have debited the newly synced bank');

    const serverTxs = await apiClientRestarted.request<any[]>('/transactions');
    assert.ok(serverTxs.some((t) => t.description === 'Offline Organic Mart' && t.sourceAccountId === createdBank.id));
  } finally {
    syncMgrRestarted.destroy();
  }
});

test('Scenario 10: Duplicate synchronization prevention via single-flight lock & server idempotency keys', async () => {
  const userPayload = await registerAndLoginUser('dup@finpulse.test', 'DupPass#123');
  const uid = userPayload.user.id;
  const vault = createEncryptedVault({ backend: createMemoryVaultBackend() });

  const tokenStore = createSecureRefreshTokenStore({
    isNative: () => true,
    nativePlugin: createMockNativePlugin(),
  });
  await tokenStore.setRefreshToken(userPayload.refreshToken);
  const apiClient = createMobileApiClient({ tokenStore, getBaseUrl: () => serverBaseUrl });
  await apiClient.restoreSession();
  const banks = await apiClient.request<any[]>('/accounts');

  const syncMgr = createSyncManager({
    vault,
    transport: {
      executeRequest: ({ endpoint, method, body, idempotencyKey }) =>
        apiClient.request(endpoint, {
          method,
          headers: { 'X-Idempotency-Key': idempotencyKey },
          ...(body ? { body: JSON.stringify(body) } : {}),
        }),
    },
  });
  await syncMgr.bindUser(uid);

  const fixedKey = 'idem-dup-check-1';
  const payload = {
    type: 'expense',
    mainCategory: 'Fun',
    subCategory: 'Movies',
    amountInPaise: 50000,
    paymentMethod: 'Bank Account',
    sourceAccountId: banks[0].id,
    description: 'Idempotent Cinema',
    date: '2026-12-21T12:00:00.000Z',
    idempotencyKey: fixedKey,
  };

  // Enqueue two ops carrying the EXACT same idempotencyKey (simulating retry after ambiguous server response)
  await syncMgr.enqueue({
    userId: uid,
    entityType: 'transaction',
    action: 'create',
    endpoint: '/transactions',
    method: 'POST',
    payload,
    idempotencyKey: fixedKey,
  });
  await syncMgr.enqueue({
    userId: uid,
    entityType: 'transaction',
    action: 'create',
    endpoint: '/transactions',
    method: 'POST',
    payload,
    idempotencyKey: fixedKey,
  });

  // Fire concurrent syncNow calls -> single-flight deduplication + server 409 idempotent duplicate handling!
  const [r1, r2] = await Promise.all([syncMgr.syncNow({ force: true }), syncMgr.syncNow({ force: true })]);
  syncMgr.destroy();
  assert.equal(r1.syncedCount, 2);
  assert.equal(r2.syncedCount, 2);
  assert.equal(syncMgr.getOperations().length, 0);

  const txs = await apiClient.request<any[]>('/transactions');
  const matches = txs.filter((t) => t.idempotencyKey === fixedKey);
  assert.equal(matches.length, 1, 'Exactly one transaction must exist even under duplicate retries');
});

test('Scenario 11 & 12: Partial synchronization failure preserves completed removals + exponential backoff, and conflict handling reconciles 409 SYNC_CONFLICT', async () => {
  const userPayload = await registerAndLoginUser('partial@finpulse.test', 'Partial#123');
  const uid = userPayload.user.id;
  const vault = createEncryptedVault({ backend: createMemoryVaultBackend() });
  const tokenStore = createSecureRefreshTokenStore({
    isNative: () => true,
    nativePlugin: createMockNativePlugin(),
  });
  await tokenStore.setRefreshToken(userPayload.refreshToken);
  const apiClient = createMobileApiClient({ tokenStore, getBaseUrl: () => serverBaseUrl });
  await apiClient.restoreSession();
  const banks = await apiClient.request<any[]>('/accounts');

  // Create initial transaction online so we can trigger a stale-version conflict later
  const createdTx = await apiClient.request<any>('/transactions', {
    method: 'POST',
    body: JSON.stringify({
      type: 'expense',
      mainCategory: 'Essential',
      subCategory: 'Bills',
      amountInPaise: 10000,
      paymentMethod: 'Bank Account',
      sourceAccountId: banks[0].id,
      description: 'Original Electricity',
      date: '2026-12-10T10:00:00.000Z',
    }),
  });
  const staleUpdatedAt = createdTx.updatedAt;

  // Another client modifies the transaction -> bumps updatedAt on server
  await new Promise((r) => setTimeout(r, 15));
  const updatedByPeer = await apiClient.request<any>(`/transactions/${createdTx.id}`, {
    method: 'PUT',
    body: JSON.stringify({ description: 'Peer Edited Electricity' }),
  });
  assert.notEqual(updatedByPeer.updatedAt, staleUpdatedAt);

  let callNumber = 0;
  const syncMgr = createSyncManager({
    vault,
    randomFn: () => 0.5, // deterministic jitter = 1.0x
    transport: {
      executeRequest: async ({ endpoint, method, body, idempotencyKey, expectedUpdatedAt }) => {
        callNumber += 1;
        // Inject 503 outage only on the 2nd HTTP attempt to simulate partial failure!
        if (callNumber === 2) {
          const e: any = new Error('Simulated transient 503 mid-queue');
          e.status = 503;
          e.code = 'SERVER_ERROR';
          throw e;
        }
        const headers: Record<string, string> = { 'X-Idempotency-Key': idempotencyKey };
        if (expectedUpdatedAt) headers['X-Expected-Updated-At'] = expectedUpdatedAt;
        return apiClient.request(endpoint, {
          method,
          headers,
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
      },
    },
  });
  await syncMgr.bindUser(uid);

  const op1 = await syncMgr.enqueue({
    userId: uid,
    entityType: 'cash',
    action: 'adjust',
    endpoint: '/cash/adjust',
    method: 'POST',
    payload: { newBalanceInPaise: 250000, reason: 'ATM withdrawal' },
  });
  const op2 = await syncMgr.enqueue({
    userId: uid,
    entityType: 'transaction',
    action: 'update',
    endpoint: `/transactions/${createdTx.id}`,
    method: 'PUT',
    targetEntityId: createdTx.id,
    expectedUpdatedAt: staleUpdatedAt,
    payload: { description: 'Offline Edited Electricity', expectedUpdatedAt: staleUpdatedAt },
  });

  // Pass 1: op1 succeeds, op2 hits injected 503 -> partial failure!
  const pass1 = await syncMgr.syncNow({ force: true });
  assert.equal(pass1.syncedCount, 1);
  assert.equal(pass1.failedCount, 1);
  let remaining = syncMgr.getOperations();
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].operationId, op2.operationId, 'Completed op1 must not stay in queue');
  assert.equal(remaining[0].status, 'failed');
  assert.equal(remaining[0].attemptCount, 1);
  assert.ok(remaining[0].nextRetryAt > Date.now() - 100, 'Exponential backoff retry timestamp scheduled');

  // Verify backoff helper bounds + jitter
  const b1 = computeExponentialBackoffWithJitterMs(1, 1500, 120_000, () => 0);
  const b2 = computeExponentialBackoffWithJitterMs(3, 1500, 120_000, () => 1);
  assert.ok(b1 < b2);

  // Pass 2 (forced manual retry): op2 reaches backend with stale expectedUpdatedAt -> 409 SYNC_CONFLICT!
  const pass2 = await syncMgr.syncNow({ force: true });
  assert.equal(pass2.conflictCount, 1);
  remaining = syncMgr.getOperations();
  assert.equal(remaining[0].status, 'conflict');
  assert.equal(remaining[0].lastHttpStatus, 409);

  // Conflict resolution ('retry' clears expectedUpdatedAt and forces update through cleanly)
  await syncMgr.resolveConflict(op2.operationId, 'retry');
  assert.equal(syncMgr.getOperations().length, 0);
  syncMgr.destroy();
  const finalTxs = await apiClient.request<any[]>('/transactions');
  assert.equal(finalTxs.find((t) => t.id === createdTx.id)?.description, 'Offline Edited Electricity');
});

test('Scenario 14: Web offline session restoration enforces non-extendable lease & encrypted storage without localStorage tokens', async () => {
  let clock = 1_750_000_000_000;
  const vault = createEncryptedVault({ backend: createMemoryVaultBackend() });
  const webMgr = createWebOfflineManager({
    vault,
    nowMs: () => clock,
  });

  const user = {
    id: 'web-user-1',
    name: 'Web User',
    email: 'web@finpulse.test',
    isVerified: true,
    currency: 'INR',
    monthlyBudgetInPaise: 5000000,
    reminderDayOfMonth: 25,
    emailNotificationsEnabled: true,
    createdAt: new Date(clock).toISOString(),
  };

  const initialLeaseIso = new Date(clock + 72 * 60 * 60 * 1000).toISOString(); // 3-day server lease
  const rec = await webMgr.establishServerVerifiedSession({
    user,
    serverExpiresAt: initialLeaseIso,
  });
  const fixedLeaseMs = rec.offlineLeaseExpiresAt;

  // Offline restoration at +24h works & touches lastActivityAt WITHOUT extending offlineLeaseExpiresAt
  clock += 24 * 60 * 60 * 1000;
  const eval24 = await webMgr.evaluateStoredSession();
  assert.equal(eval24.evaluation.valid, true);
  await webMgr.recordActivity();

  clock += 24 * 60 * 60 * 1000; // +48h total; lastActivityAt is at 24h (so active 24h ago), still valid
  const eval48 = await webMgr.evaluateStoredSession();
  assert.equal(eval48.evaluation.valid, true);
  assert.equal(eval48.record?.offlineLeaseExpiresAt, fixedLeaseMs, 'Offline activity must NEVER extend offline lease');
  await webMgr.recordActivity();

  // Advance past the 72h server lease even with prior offline activity -> MUST expire!
  clock += 25 * 60 * 60 * 1000; // +73h total > 72h lease
  const evalLeaseExpired = await webMgr.evaluateStoredSession();
  assert.equal(evalLeaseExpired.evaluation.valid, false);
  assert.equal(evalLeaseExpired.evaluation.reason, 'lease_expired');

  // Verify tampered record fails integrity check fail-closed
  const tampered = { ...rec, offlineLeaseExpiresAt: fixedLeaseMs + 999999 };
  const tamperedEval = await evaluateSessionPolicy(tampered, 1_750_000_000_000 + 1000);
  assert.equal(tamperedEval.valid, false);
  assert.equal(tamperedEval.reason, 'integrity_invalid');
});

test('Scenario 15: Preserves app-lock (5-attempt ACCOUNT_LOCKED lockout) and forgot-password / OTP reset revocation', async () => {
  const email = 'lockout@finpulse.test';
  const password = 'ValidLockPass#1';
  const userPayload = await registerAndLoginUser(email, password);

  const client = createMobileApiClient({
    tokenStore: createSecureRefreshTokenStore({
      isNative: () => true,
      nativePlugin: createMockNativePlugin(),
    }),
    getBaseUrl: () => serverBaseUrl,
  });

  // 5 consecutive bad passwords trigger ACCOUNT_LOCKED (403)
  for (let i = 0; i < 5; i++) {
    await assert.rejects(
      () => client.login({ email, password: `WrongPass${i}` }),
      (err: any) => err.status === 401
    );
  }

  // 6th attempt even with CORRECT password is blocked with ACCOUNT_LOCKED (403)
  await assert.rejects(
    () => client.login({ email, password }),
    (err: any) => err.status === 403 && err.code === 'ACCOUNT_LOCKED'
  );

  // Clear lockUntil to verify forgot-password -> OTP reset revokes prior tokens cleanly
  const db = getDb();
  const u = db.users.find((x: any) => x.email === email);
  u.lockUntil = null;
  u.failedLoginAttempts = 0;
  saveDatabase();

  capturedOtps.length = 0;
  const forgotRes = await client.forgotPassword(email);
  assert.equal(forgotRes.success, true);
  const resetOtp = capturedOtps[0]?.otp;
  assert.ok(resetOtp && /^\d{6}$/.test(resetOtp));

  const newPass = 'ResetNewPass#99';
  const resetRes = await client.resetPassword({ email, otp: resetOtp, newPassword: newPass });
  assert.equal(resetRes.success, true);

  // Old refresh token issued before password reset must now be revoked (401)
  const oldTokenStore = createSecureRefreshTokenStore({
    isNative: () => true,
    nativePlugin: createMockNativePlugin({ finpulse_native_refresh_token: userPayload.refreshToken }),
  });
  const oldClient = createMobileApiClient({ tokenStore: oldTokenStore, getBaseUrl: () => serverBaseUrl });
  await assert.rejects(() => oldClient.restoreSession(), (err: any) => err.status === 401);

  // Logging in with new password succeeds
  const freshLogin = await client.login({ email, password: newPass });
  assert.equal(freshLogin.user.email, email);
});
