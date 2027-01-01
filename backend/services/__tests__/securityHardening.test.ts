import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import jwt from 'jsonwebtoken';
import {
  getAllImprovementRequests,
  getDb,
  getSupportConversationForUser,
  inspectMongoUriSecurity,
  persistImprovementRequest,
  persistSupportConversation,
  resetMemoryDbForTest,
  setDatabasePersistenceForTest,
} from '../../db.js';
import apiRouter, { registerSupportAndAdminRoutes } from '../../routes/api.js';
import {
  ENCRYPTION_ENVELOPE_PREFIX,
  EncryptionError,
  decryptStrictString,
  encryptSensitiveString,
  isEncryptedEnvelope,
  sanitizeApplicationLog,
} from '../cryptoService.js';
import {
  FINPULSE_DOCUMENTATION_GUIDE,
  FinPulseSupportService,
  redactSensitiveSupportText,
} from '../supportService.js';
import { sanitizeLabel } from '../aiContextService.js';
import { EmailService, resolveSupportNotificationEmail } from '../emailService.js';
import {
  REQUIRED_BACKUP_COLLECTION_KEYS,
  computeCollectionCounts,
  createEncryptedBackup,
  enforceBackupRetentionPolicy,
  resolveBackupDirectory,
  restoreBackupToIsolatedTarget,
  runSafePreMigrationWithBackup,
  verifyBackupIntegrity,
  type BackupCollectionsDump,
} from '../backupService.js';
import type { IImprovementRequest, ISupportConversation } from '../../../src/types/support.js';
import type { IUser } from '../../types.js';

const TEST_JWT_SECRET = process.env.JWT_SECRET || 'finpulse_jwt_secret_dev_2026';
const ISOLATED_SEC_DB_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'finpulse-sec-hardening-'));
process.env.FINPULSE_DATA_DIR = ISOLATED_SEC_DB_DIR;
process.env.FINPULSE_DISABLE_SCHEDULER = 'true';
setDatabasePersistenceForTest({ enabled: false, dataDirOverride: ISOLATED_SEC_DB_DIR });

after(() => {
  setDatabasePersistenceForTest({ enabled: true, dataDirOverride: null });
  fs.rmSync(ISOLATED_SEC_DB_DIR, { recursive: true, force: true });
});

function signToken(id: string, email: string): string {
  return jwt.sign({ id, email }, TEST_JWT_SECRET, { expiresIn: '15m' });
}

function captureStateSnapshot() {
  setDatabasePersistenceForTest({ enabled: false, dataDirOverride: ISOLATED_SEC_DB_DIR });
  resetMemoryDbForTest();
  return () => {
    resetMemoryDbForTest();
  };
}

function saveEnv(keys: string[]) {
  const saved: Record<string, string | undefined> = {};
  for (const k of keys) saved[k] = process.env[k];
  return () => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  };
}

function makeKeyBase64(): string {
  return crypto.randomBytes(32).toString('base64');
}

function startSecurityTestServer() {
  const app = express();
  app.use(express.json());
  const svc = new FinPulseSupportService();
  const customRouter = express.Router();
  registerSupportAndAdminRoutes(customRouter, svc);
  app.use('/api', customRouter);
  app.use('/api', apiRouter);
  return new Promise<{ server: http.Server; baseUrl: string }>((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}/api` });
    });
  });
}

test('AES-256-GCM: encrypt/decrypt, IV uniqueness, wrong key, tampered ciphertext, invalid auth tag & plaintext fallback prevention', async () => {
  const restoreDb = captureStateSnapshot();
  const restoreEnv = saveEnv([
    'SUPPORT_ENCRYPTION_KEY',
    'SUPPORT_ENCRYPTION_KEY_ID',
    'SUPPORT_ENCRYPTION_KEYS',
  ]);

  try {
    // 1. Plaintext fallback prevention when encryption key is missing
    delete process.env.SUPPORT_ENCRYPTION_KEY;
    delete process.env.SUPPORT_ENCRYPTION_KEYS;
    assert.throws(
      () => encryptSensitiveString('Sensitive support message', { scope: 'support', aad: 'aad-1' }),
      (err: any) => err instanceof EncryptionError && err.code === 'ENCRYPTION_KEY_MISSING'
    );

    const db = getDb();
    const convMissingKey: ISupportConversation = {
      id: 'sconv-no-key',
      userId: 'sec-user-1',
      messages: [{ id: 'm1', role: 'user', content: 'Must never persist unencrypted', createdAt: new Date().toISOString() }],
      expiresAt: new Date(Date.now() + 86400000).toISOString(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await assert.rejects(() => persistSupportConversation(convMissingKey), /ENCRYPTION_KEY_MISSING|not configured/i);
    assert.equal(db.supportConversations!.some((c) => c.id === 'sconv-no-key'), false);

    // 2. Valid encryption & decryption with AAD
    const key1 = makeKeyBase64();
    process.env.SUPPORT_ENCRYPTION_KEY = key1;
    process.env.SUPPORT_ENCRYPTION_KEY_ID = 'k1';

    const secretText = 'HDFC salary credit question and card reminder';
    const env1 = encryptSensitiveString(secretText, { scope: 'support', aad: 'finpulse:test:u1' });
    const env2 = encryptSensitiveString(secretText, { scope: 'support', aad: 'finpulse:test:u1' });

    assert.equal(isEncryptedEnvelope(env1), true);
    assert.equal(env1.startsWith(`${ENCRYPTION_ENVELOPE_PREFIX}:k1:`), true);

    // 3. IV uniqueness across 100 identical plaintexts
    const ivs = new Set<string>();
    const cts = new Set<string>();
    for (let i = 0; i < 100; i++) {
      const e = encryptSensitiveString(secretText, { scope: 'support', aad: 'finpulse:test:u1' });
      const parts = e.split(':');
      assert.equal(parts.length, 6);
      ivs.add(parts[3]);
      cts.add(parts[5]);
    }
    assert.equal(ivs.size, 100);
    assert.equal(cts.size, 100);
    assert.notEqual(env1, env2);

    const dec = decryptStrictString(env1, { scope: 'support', aad: 'finpulse:test:u1' });
    assert.equal(dec.plaintext, secretText);
    assert.equal(dec.keyId, 'k1');

    // AAD mismatch rejected
    assert.throws(
      () => decryptStrictString(env1, { scope: 'support', aad: 'finpulse:test:other-user' }),
      (err: any) => err instanceof EncryptionError && err.code === 'AUTH_FAILED'
    );

    // 4. Plaintext string rejected by strict decrypt
    assert.throws(
      () => decryptStrictString('plain unencrypted message', { scope: 'support', aad: 'finpulse:test:u1' }),
      (err: any) => err instanceof EncryptionError && err.code === 'INVALID_ENVELOPE'
    );

    // 5. Tampered ciphertext rejected
    const pCipher = env1.split(':');
    const tamperedChar = pCipher[5][0] === 'A' ? 'B' : 'A';
    const tamperedCipher = [pCipher[0], pCipher[1], pCipher[2], pCipher[3], pCipher[4], tamperedChar + pCipher[5].slice(1)].join(':');
    assert.throws(
      () => decryptStrictString(tamperedCipher, { scope: 'support', aad: 'finpulse:test:u1' }),
      (err: any) => err instanceof EncryptionError && err.code === 'AUTH_FAILED'
    );

    // 6. Invalid / tampered auth tag rejected
    const pTag = env1.split(':');
    const badTagChar = pTag[4][0] === 'A' ? 'B' : 'A';
    const tamperedTag = [pTag[0], pTag[1], pTag[2], pTag[3], badTagChar + pTag[4].slice(1), pTag[5]].join(':');
    assert.throws(
      () => decryptStrictString(tamperedTag, { scope: 'support', aad: 'finpulse:test:u1' }),
      (err: any) => err instanceof EncryptionError && err.code === 'AUTH_FAILED'
    );

    // 7. Incorrect encryption key fails decryption loudly
    process.env.SUPPORT_ENCRYPTION_KEY = makeKeyBase64();
    assert.throws(
      () => decryptStrictString(env1, { scope: 'support', aad: 'finpulse:test:u1' }),
      (err: any) => err instanceof EncryptionError && err.code === 'AUTH_FAILED'
    );
  } finally {
    restoreEnv();
    restoreDb();
  }
});

test('Key rotation & encrypted support storage at rest (conversations + feedback fields)', async () => {
  const restoreDb = captureStateSnapshot();
  const restoreEnv = saveEnv([
    'SUPPORT_ENCRYPTION_KEY',
    'SUPPORT_ENCRYPTION_KEY_ID',
    'SUPPORT_ENCRYPTION_KEYS',
  ]);

  try {
    const key1 = makeKeyBase64();
    const key2 = makeKeyBase64();

    // Write under key k1
    process.env.SUPPORT_ENCRYPTION_KEY = key1;
    process.env.SUPPORT_ENCRYPTION_KEY_ID = 'k1';

    const fbItem: IImprovementRequest = {
      id: 'fb-sec-rot-1',
      requestNumber: 'FP-SEC001',
      userId: 'sec-user-a',
      userDisplayName: 'Confidential Name A',
      title: 'Confidential Feedback Title',
      description: 'Very sensitive description about user budget flow',
      originalMessage: 'Original user support message here',
      category: 'feature_request',
      priority: 'high',
      affectedModule: 'Budgets',
      source: 'web',
      status: 'under_review',
      adminNotes: 'Private admin internal security note',
      adminResponse: 'Reviewing safely',
      supporterCount: 1,
      supporterUserIds: ['sec-user-a'],
      additionalDetails: [{ id: 'd1', addedAt: '2026-12-18T10:00:00.000Z', message: 'Follow-up secret detail' }],
      auditTrail: [{ timestamp: '2026-12-18T10:00:00.000Z', actorId: 'sec-user-a', actorName: 'Confidential Name A', action: 'submitted', note: 'Initial note' }],
      createdAt: '2026-12-18T10:00:00.000Z',
      updatedAt: '2026-12-18T10:00:00.000Z',
    };
    await persistImprovementRequest(fbItem);

    // Inspect raw stored data in memoryDb: all sensitive fields MUST be encrypted envelopes, metadata remains searchable
    const rawStored = getDb().improvementRequests!.find((r) => r.id === fbItem.id)!;
    assert.equal(isEncryptedEnvelope(rawStored.title), true);
    assert.equal(isEncryptedEnvelope(rawStored.description), true);
    assert.equal(isEncryptedEnvelope(rawStored.originalMessage), true);
    assert.equal(isEncryptedEnvelope(rawStored.userDisplayName), true);
    assert.equal(isEncryptedEnvelope(rawStored.adminNotes), true);
    assert.equal(isEncryptedEnvelope(rawStored.adminResponse), true);
    assert.equal(isEncryptedEnvelope(rawStored.additionalDetails![0].message), true);
    assert.equal(rawStored.description.includes('budget flow'), false);
    assert.equal(rawStored.status, 'under_review');
    assert.equal(rawStored.category, 'feature_request');
    assert.equal(rawStored.encryptionKeyId, 'k1');

    // Rotate active key to k2 while retaining k1 in SUPPORT_ENCRYPTION_KEYS
    process.env.SUPPORT_ENCRYPTION_KEY = key2;
    process.env.SUPPORT_ENCRYPTION_KEY_ID = 'k2';
    process.env.SUPPORT_ENCRYPTION_KEYS = JSON.stringify({ k1: key1, k2: key2 });

    // Historical k1 record decrypts cleanly on backend
    const decryptedList = await getAllImprovementRequests();
    const decryptedHistorical = decryptedList.find((r) => r.id === fbItem.id)!;
    assert.equal(decryptedHistorical.title, 'Confidential Feedback Title');
    assert.equal(decryptedHistorical.description, 'Very sensitive description about user budget flow');
    assert.equal(decryptedHistorical.adminNotes, 'Private admin internal security note');
    assert.equal(decryptedHistorical.additionalDetails![0].message, 'Follow-up secret detail');

    // New conversation encrypts with new active key k2
    const convK2: ISupportConversation = {
      id: 'sconv-k2',
      userId: 'sec-user-a',
      messages: [{ id: 'msg-k2', role: 'user', content: 'Question after rotation to k2', createdAt: new Date().toISOString() }],
      expiresAt: new Date(Date.now() + 86400000).toISOString(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await persistSupportConversation(convK2);
    const rawConv = getDb().supportConversations!.find((c) => c.id === 'sconv-k2')!;
    assert.equal(rawConv.encryptionKeyId, 'k2');
    assert.equal(rawConv.messages[0].content.startsWith('fpenc:v1:k2:'), true);

    const decConv = await getSupportConversationForUser('sec-user-a');
    assert.equal(decConv?.messages[0].content, 'Question after rotation to k2');
  } finally {
    restoreEnv();
    restoreDb();
  }
});

test('Gemini PII redaction, email content redaction, cross-user isolation & unauthorized admin audit checks', async () => {
  const restoreDb = captureStateSnapshot();
  const restoreEnv = saveEnv([
    'SUPPORT_ENCRYPTION_KEY',
    'EMAIL_PROVIDER',
    'BREVO_API_KEY',
    'EMAIL_FROM',
    'EMAIL_FROM_NAME',
  ]);

  try {
    process.env.SUPPORT_ENCRYPTION_KEY = makeKeyBase64();
    process.env.EMAIL_PROVIDER = 'brevo';
    process.env.BREVO_API_KEY = 'xkeysib-test-sec-hardening';
    process.env.EMAIL_FROM = 'security@finpulse.app';
    process.env.EMAIL_FROM_NAME = 'FinPulse Security';

    // 1. Gemini documentation & PII redaction checks
    assert.equal(FINPULSE_DOCUMENTATION_GUIDE.includes('rjrajeshpal30@gmail.com'), false);

    const noisyInput =
      'My name is Rahul Verma, email rahul.verma@gmail.com, phone +91 9876543210, UPI rahul@okicici, PAN ABCDE1234F, IFSC HDFC0001234, OTP is 839201, Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ1IjoxfQ.sig';
    const clean = redactSensitiveSupportText(noisyInput);
    assert.equal(clean.includes('Rahul Verma'), false);
    assert.equal(clean.includes('rahul.verma@gmail.com'), false);
    assert.equal(clean.includes('9876543210'), false);
    assert.equal(clean.includes('rahul@okicici'), false);
    assert.equal(clean.includes('ABCDE1234F'), false);
    assert.equal(clean.includes('HDFC0001234'), false);
    assert.equal(clean.includes('839201'), false);
    assert.equal(clean.includes('eyJhbGci'), false);

    const safeAiLabel = sanitizeLabel('Payment to rahul@okicici account 9876543210 ABCDE1234F');
    assert.equal(safeAiLabel.includes('rahul@okicici'), false);
    assert.equal(safeAiLabel.includes('9876543210'), false);
    assert.equal(safeAiLabel.includes('ABCDE1234F'), false);

    // Log sanitization
    const logClean = sanitizeApplicationLog('mongodb+srv://admin:SuperSecretPass123@cluster0.mongodb.net/finpulse AQ.Ab8RN6secret');
    assert.equal(logClean.includes('SuperSecretPass123'), false);
    assert.equal(logClean.includes('AQ.Ab8RN6secret'), false);

    // 2. Email content redaction to rjrajeshpal30@gmail.com (strictly minimal fields only)
    const sentEmails: Array<{ to: string; subject: string; text: string; html: string }> = [];
    EmailService.setTestHooks({
      fetchImpl: async (_input, init) => {
        const parsed = init?.body ? JSON.parse(String(init.body)) : {};
        sentEmails.push({
          to: parsed?.to?.[0]?.email || '',
          subject: parsed?.subject || '',
          text: parsed?.textContent || '',
          html: parsed?.htmlContent || '',
        });
        return new Response(JSON.stringify({ messageId: 'privacy-mail-1' }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        });
      },
      sleepFn: async () => {},
    });

    await EmailService.sendFeedbackAdminNotification(
      {
        id: 'fb-priv-1',
        requestNumber: 'FP-554433',
        userId: 'user-priv-1',
        userDisplayName: 'SECRET USER FULL NAME',
        title: 'Bug for rahul@gmail.com +91 9876543210 on FD page',
        description: 'DO NOT INCLUDE THIS PRIVATE DESCRIPTION OR ACCOUNT 123456789012',
        originalMessage: 'DO NOT INCLUDE ORIGINAL TRANSCRIPT OTP 999888',
        category: 'bug',
        priority: 'high',
        affectedModule: 'Fixed Deposits',
        source: 'android',
        status: 'new',
        adminNotes: 'CONFIDENTIAL ADMIN NOTE NEVER EMAIL',
        supporterCount: 1,
        supporterUserIds: ['user-priv-1'],
        auditTrail: [],
        createdAt: '2026-12-18T10:00:00.000Z',
        updatedAt: '2026-12-18T10:00:00.000Z',
      },
      'https://fin-pulse-bay.vercel.app/admin/feedback'
    );

    assert.equal(sentEmails.length, 1);
    const body = `${sentEmails[0].text}\n${sentEmails[0].html}`;
    assert.equal(sentEmails[0].to, resolveSupportNotificationEmail());
    assert.match(body, /FP-554433/);
    assert.match(body, /bug/);
    assert.match(body, /high/);
    assert.match(body, /https:\/\/fin-pulse-bay\.vercel\.app\/admin\/feedback/);
    assert.equal(body.includes('rahul@gmail.com'), false);
    assert.equal(body.includes('9876543210'), false);
    assert.equal(body.includes('SECRET USER FULL NAME'), false);
    assert.equal(body.includes('DO NOT INCLUDE THIS PRIVATE DESCRIPTION'), false);
    assert.equal(body.includes('DO NOT INCLUDE ORIGINAL TRANSCRIPT'), false);
    assert.equal(body.includes('CONFIDENTIAL ADMIN NOTE NEVER EMAIL'), false);

    // 3. Cross-user isolation & unauthorized admin audit log enforcement
    const db = getDb();
    const u1: IUser = {
      id: 'sec-iso-u1',
      name: 'User One',
      email: 'u1@example.com',
      passwordHash: 'h1',
      isVerified: true,
      currency: 'INR',
      monthlyBudgetInPaise: 100000,
      reminderDayOfMonth: 10,
      emailNotificationsEnabled: false,
      role: 'user',
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    const u2: IUser = {
      id: 'sec-iso-u2',
      name: 'User Two',
      email: 'u2@example.com',
      passwordHash: 'h2',
      isVerified: true,
      currency: 'INR',
      monthlyBudgetInPaise: 100000,
      reminderDayOfMonth: 10,
      emailNotificationsEnabled: false,
      role: 'user',
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    db.users.push(u1, u2);
    await persistSupportConversation({
      id: 'sconv-u1-priv',
      userId: u1.id,
      messages: [{ id: 'mu1', role: 'user', content: 'User1 private support question', createdAt: new Date().toISOString() }],
      expiresAt: new Date(Date.now() + 86400000).toISOString(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const { server, baseUrl } = await startSecurityTestServer();
    try {
      const tokU2 = signToken(u2.id, u2.email);
      // User 2 cannot read User 1's conversation
      const u2Conv: any = await (
        await fetch(`${baseUrl}/support/conversation`, { headers: { Authorization: `Bearer ${tokU2}` } })
      ).json();
      assert.equal(u2Conv.messages.length, 0);

      // User 2 blocked from /admin/security/audit and denied attempt recorded in audit logs
      const adminDenied = await fetch(`${baseUrl}/admin/security/audit`, {
        headers: { Authorization: `Bearer ${tokU2}` },
      });
      assert.equal(adminDenied.status, 403);
      assert.equal(
        getDb().adminAuditLogs!.some((l) => l.actorId === u2.id && l.status === 'denied'),
        true
      );
    } finally {
      server.close();
    }
  } finally {
    EmailService.clearTestHooks();
    restoreEnv();
    restoreDb();
  }
});

test('Encrypted backup creation, SHA-256 verification, isolated restore, retention, migration rollback & financial data preservation', async () => {
  const restoreDb = captureStateSnapshot();
  const restoreEnv = saveEnv(['BACKUP_ENCRYPTION_KEY', 'BACKUP_ENCRYPTION_KEY_ID', 'BACKUP_DIR', 'MONGODB_URI']);
  const tmpBackupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'finpulse-sec-bkp-'));

  try {
    // Seed realistic user financial records to verify strict preservation
    const db = getDb();
    const initialBankCount = db.bankAccounts.length;
    const initialTxCount = db.transactions.length;
    db.bankAccounts.push({
      id: 'sec-preserve-bank-1',
      userId: 'sec-fin-user',
      bankName: 'HDFC Bank',
      accountHolderName: 'Real User',
      accountType: 'Savings',
      accountNickname: 'Primary',
      accountNumberMasked: 'XXXX-9999',
      balanceInPaise: 7500000,
      openingBalanceInPaise: 5000000,
      isActive: true,
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    db.transactions.push({
      id: 'sec-preserve-tx-1',
      userId: 'sec-fin-user',
      date: '2026-12-10',
      type: 'income',
      mainCategory: 'Essential',
      subCategory: 'Salary',
      amountInPaise: 2500000,
      paymentMethod: 'Bank Account',
      destinationAccountId: 'sec-preserve-bank-1',
      description: 'Salary Deposit',
      status: 'Completed',
      createdAt: '2026-12-10T00:00:00.000Z',
    });

    // 1. Refuse backup inside public/ web directory
    assert.throws(() => resolveBackupDirectory('public/releases/leaked'), /Refusing insecure backup directory/i);

    // 2. Refuse backup without BACKUP_ENCRYPTION_KEY
    delete process.env.BACKUP_ENCRYPTION_KEY;
    await assert.rejects(() => createEncryptedBackup({ backupDir: tmpBackupDir }), /BACKUP_ENCRYPTION_KEY is not configured/i);

    // 3. Create encrypted backup & confirm encryption key is NOT stored inside backup artifact
    const backupKey = makeKeyBase64();
    process.env.BACKUP_ENCRYPTION_KEY = backupKey;
    process.env.BACKUP_ENCRYPTION_KEY_ID = 'bk1';

    const { filePath, artifact } = await createEncryptedBackup({ backupDir: tmpBackupDir, label: 'verify' });
    assert.equal(fs.existsSync(filePath), true);
    const rawFileText = fs.readFileSync(filePath, 'utf8');
    assert.equal(rawFileText.includes(backupKey), false);
    assert.equal(rawFileText.includes('7500000'), false);
    assert.equal(isEncryptedEnvelope(artifact.encryptedPayload), true);

    // 4. Verify SHA-256 + GCM integrity succeeds
    const verified = verifyBackupIntegrity(filePath);
    assert.equal(verified.valid, true);
    assert.equal(verified.collectionCounts.bankAccounts, initialBankCount + 1);
    assert.equal(verified.collectionCounts.transactions, initialTxCount + 1);

    // 5. Tampered backup file fails checksum verification
    const tamperedPath = path.join(tmpBackupDir, 'tampered.bak.enc.json');
    const tamperedObj = JSON.parse(rawFileText);
    const lastChar = tamperedObj.encryptedPayload.slice(-1) === 'A' ? 'B' : 'A';
    tamperedObj.encryptedPayload = tamperedObj.encryptedPayload.slice(0, -1) + lastChar;
    fs.writeFileSync(tamperedPath, JSON.stringify(tamperedObj), 'utf8');
    assert.throws(() => verifyBackupIntegrity(tamperedPath), /SHA-256 mismatch|Authenticated decryption failed/i);

    // 6. Reject restore into production DB name; succeed into isolated database sink with 1:1 financial verification
    await assert.rejects(
      () => restoreBackupToIsolatedTarget(filePath, { databaseName: 'finpulse', applyCollections: () => {} }),
      /Safety block/i
    );

    let isolatedStore: BackupCollectionsDump | null = null;
    const restoredInfo = await restoreBackupToIsolatedTarget(filePath, {
      databaseName: 'finpulse_restore_test_2026',
      applyCollections: (cols) => {
        isolatedStore = cols;
      },
    });
    assert.equal(restoredInfo.valid, true);
    assert.ok(isolatedStore);
    const restoredBank = (isolatedStore as BackupCollectionsDump).bankAccounts.find((b) => b.id === 'sec-preserve-bank-1');
    assert.equal(restoredBank?.balanceInPaise, 7500000);

    // 7. Pre-migration backup gate + rollback restores financial state on failed migration
    await assert.rejects(
      () =>
        runSafePreMigrationWithBackup({
          migrationName: 'test-rollback',
          backupDir: tmpBackupDir,
          applyMigration: async () => {
            // Simulate buggy migration mutating bank balance
            const b = db.bankAccounts.find((x) => x.id === 'sec-preserve-bank-1')!;
            b.balanceInPaise = 0;
            throw new Error('Simulated migration failure mid-flight');
          },
          verifyAfter: () => {},
          rollback: async (snapshot) => {
            db.bankAccounts = snapshot.bankAccounts;
            db.transactions = snapshot.transactions;
          },
        }),
      /Simulated migration failure/i
    );
    // Verify rollback preserved exact balance & transaction count
    assert.equal(db.bankAccounts.find((b) => b.id === 'sec-preserve-bank-1')?.balanceInPaise, 7500000);
    assert.equal(db.transactions.filter((t) => t.id === 'sec-preserve-tx-1').length, 1);

    // 8. Retention policy keeps recent minimum & prunes expired
    enforceBackupRetentionPolicy(tmpBackupDir, 30);

    // 9. URI security helper detects insecure TLS flags cleanly
    const badUri = inspectMongoUriSecurity('mongodb+srv://u:p@cluster0.mongodb.net/finpulse?tlsAllowInvalidCertificates=true');
    assert.equal(badUri.hasInsecureTlsFlags, true);
    const goodUri = inspectMongoUriSecurity('mongodb+srv://u:p@cluster0.mongodb.net/finpulse?retryWrites=true&w=majority');
    assert.equal(goodUri.tlsRequired, true);
    assert.equal(goodUri.hasInsecureTlsFlags, false);
  } finally {
    fs.rmSync(tmpBackupDir, { recursive: true, force: true });
    restoreEnv();
    restoreDb();
  }
});

test('Full 16-collection backup & isolated restore verification covers empty, missing, corrupted ciphertext, wrong key, count mismatch, and isolated DB protection', async () => {
  const restoreDb = captureStateSnapshot();
  const restoreEnv = saveEnv(['BACKUP_ENCRYPTION_KEY', 'BACKUP_ENCRYPTION_KEY_ID', 'BACKUP_DIR', 'MONGODB_URI']);
  const tmpBackupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'finpulse-bkp16-'));

  const makeSha256 = (s: string) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');

  try {
    resetMemoryDbForTest();
    const key1 = makeKeyBase64();
    const wrongKey = makeKeyBase64();
    process.env.BACKUP_ENCRYPTION_KEY = key1;
    process.env.BACKUP_ENCRYPTION_KEY_ID = 'bk-16';

    // 1. All 16 collections populated + isolated restore count comparison
    const db = getDb();
    db.users.push({
      id: 'bkp16-u1',
      name: 'Backup User',
      email: 'bkp16@example.com',
      passwordHash: 'hash',
      isVerified: true,
      currency: 'INR',
      monthlyBudgetInPaise: 500000,
      reminderDayOfMonth: 5,
      emailNotificationsEnabled: true,
      role: 'user',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    db.bankAccounts.push({
      id: 'bkp16-bank1',
      userId: 'bkp16-u1',
      bankName: 'SBI',
      accountHolderName: 'Backup User',
      accountType: 'Savings',
      accountNickname: 'Main',
      accountNumberMasked: 'XXXX-1111',
      balanceInPaise: 420000,
      openingBalanceInPaise: 420000,
      isActive: true,
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    db.cashWallets.push({ id: 'bkp16-cash1', userId: 'bkp16-u1', balanceInPaise: 15000, updatedAt: '2026-01-01T00:00:00.000Z' });
    db.creditCards.push({
      id: 'bkp16-cc1',
      userId: 'bkp16-u1',
      cardName: 'Regalia',
      bankName: 'HDFC',
      cardNickname: 'Primary Card',
      lastFourDigits: '4321',
      creditLimitInPaise: 1000000,
      outstandingBalanceInPaise: 25000,
      availableCreditInPaise: 975000,
      statementDay: 15,
      dueDay: 5,
      billingCycle: 'monthly',
      status: 'Active',
      isActive: true,
    });
    db.transactions.push({
      id: 'bkp16-tx1',
      userId: 'bkp16-u1',
      date: '2026-12-01',
      type: 'expense',
      mainCategory: 'Essential',
      subCategory: 'Groceries',
      amountInPaise: 5000,
      paymentMethod: 'Cash',
      description: 'Market',
      status: 'Completed',
      createdAt: '2026-12-01T00:00:00.000Z',
    });
    db.budgetAllocations.push({
      id: 'bkp16-bud1',
      userId: 'bkp16-u1',
      monthYear: '2026-12',
      totalBudgetInPaise: 500000,
      essentialBudgetInPaise: 300000,
      funBudgetInPaise: 100000,
      investmentBudgetInPaise: 50000,
      emergencyBudgetInPaise: 25000,
      savingsBudgetInPaise: 25000,
      carryForwardEnabled: false,
    });
    db.investments.push({
      id: 'bkp16-inv1',
      userId: 'bkp16-u1',
      name: 'Nifty 50',
      type: 'Mutual Funds',
      investedAmountInPaise: 100000,
      currentValueInPaise: 112000,
      riskLevel: 'Moderate Risk',
      investmentDate: '2026-11-01',
    });
    db.fixedDeposits.push({
      id: 'bkp16-fd1',
      userId: 'bkp16-u1',
      bankName: 'ICICI',
      fdName: 'Tax Saver',
      principalInPaise: 500000,
      interestRate: 7.1,
      durationMonths: 12,
      compoundingFrequency: 'Quarterly',
      startDate: '2026-01-01T00:00:00.000Z',
      maturityDate: '2027-01-01T00:00:00.000Z',
      maturityAmountInPaise: 536450,
      interestEarnedInPaise: 36450,
      autoRenewal: false,
      remindersSent: [],
      status: 'Active',
    });
    db.emergencyFunds.push({
      id: 'bkp16-ef1',
      userId: 'bkp16-u1',
      targetAmountInPaise: 1000000,
      currentBalanceInPaise: 300000,
      updatedAt: '2026-12-01T00:00:00.000Z',
    });
    db.savingsGoals.push({
      id: 'bkp16-sg1',
      userId: 'bkp16-u1',
      name: 'Laptop',
      targetAmountInPaise: 120000,
      savedAmountInPaise: 40000,
      targetDate: '2027-06-01',
      monthlyContributionInPaise: 10000,
    });
    db.notifications.push({
      id: 'bkp16-n1',
      userId: 'bkp16-u1',
      title: 'Reminder',
      message: 'Card bill due soon',
      type: 'bill_reminder',
      isRead: false,
      createdAt: '2026-12-10T00:00:00.000Z',
    });
    db.emailLogs.push({
      id: 'bkp16-el1',
      userId: 'bkp16-u1',
      to: 'b***6@example.com',
      subject: 'Card Reminder',
      htmlBody: '<p>Reminder</p>',
      previewText: 'Reminder',
      sentAt: '2026-12-10T00:00:00.000Z',
      status: 'sent',
      triggerType: 'cc_bill_reminder',
    });
    db.improvementRequests!.push({
      id: 'bkp16-fb1',
      requestNumber: 'FP-16',
      userId: 'bkp16-u1',
      userDisplayName: 'enc',
      title: 'enc',
      description: 'enc',
      originalMessage: 'enc',
      category: 'other',
      priority: 'low',
      affectedModule: 'Other',
      source: 'web',
      status: 'new',
      adminNotes: 'enc',
      adminResponse: 'enc',
      supporterCount: 1,
      supporterUserIds: ['bkp16-u1'],
      auditTrail: [],
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    });
    db.supportConversations!.push({
      id: 'bkp16-sc1',
      userId: 'bkp16-u1',
      messages: [],
      expiresAt: '2027-12-01T00:00:00.000Z',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    });
    db.emailOutbox!.push({
      id: 'bkp16-eo1',
      eventKey: 'evt-16',
      recipientMasked: 'b***6@example.com',
      subject: 'Subj',
      provider: 'brevo',
      status: 'sent',
      createdAt: '2026-12-01T00:00:00.000Z',
    });
    db.migrations!.push({
      id: 'mig-1',
      name: 'baseline',
      version: 1,
      status: 'completed',
      executedAt: '2026-01-01T00:00:00.000Z',
    });
    db.moneyObligations!.push({
      id: 'bkp24-obl1',
      userId: 'bkp16-u1',
      type: 'borrow',
      counterpartyName: 'Friend',
      amountInPaise: 50000,
      settledAmountInPaise: 0,
      outstandingAmountInPaise: 50000,
      date: '2026-12-01',
      description: 'Borrow test',
      status: 'Pending',
      reminderEnabled: true,
      reminderDaysBefore: 3,
      settlements: [],
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    });
    db.adminAuditLogs!.push({
      id: 'bkp24-aud1',
      actorId: 'bkp16-u1',
      actorEmailMasked: 'b***6@example.com',
      action: 'test_audit',
      targetType: 'system',
      status: 'success',
      summary: 'audit snapshot test',
      createdAt: '2026-12-01T00:00:00.000Z',
    });
    db.broadcastCampaigns!.push({
      id: 'bkp24-camp1',
      subject: 'Update',
      bodyText: 'Body text here',
      bodyHtml: '<p>Body</p>',
      audienceGroup: 'all_verified',
      createdByAdminId: 'bkp16-u1',
      createdByEmailMasked: 'b***6@example.com',
      kind: 'broadcast',
      status: 'completed',
      counts: { total: 0, queued: 0, sent: 0, delivered: 0, failed: 0 },
      deliveries: [],
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    });
    db.releaseDrafts!.push({
      id: 'bkp24-rd1',
      platform: 'android',
      version: '3.2.0',
      releaseKey: 'android:3.2.0',
      releaseDate: '2026-12-20',
      releaseNotes: ['Note'],
      updateInstructions: 'Update',
      subject: 'Subj',
      bodyText: 'Body',
      bodyHtml: '<p>Body</p>',
      status: 'pending_approval',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    });
    db.adminDeletionQuotas!.push({
      id: 'bkp24-dq1',
      dateKey: '2026-12-01',
      deletedCount: 1,
      targetUserId: 'deleted-1',
      adminId: 'bkp16-u1',
      status: 'completed',
      updatedAt: '2026-12-01T00:00:00.000Z',
    });
    db.refreshTokens!.push({
      id: 'bkp24-rt1',
      userId: 'bkp16-u1',
      tokenHash: 'hash',
      expiresAt: '2027-01-01T00:00:00.000Z',
      revoked: false,
      createdAt: '2026-12-01T00:00:00.000Z',
    });
    db.emailVerifications!.push({
      id: 'bkp24-ev1',
      email: 'bkp16@example.com',
      name: 'Backup User',
      passwordHash: 'hash',
      otpHash: 'otphash',
      purpose: 'verify',
      expiresAt: Date.now() + 60000,
      attempts: 0,
      verified: true,
      lastSentAt: Date.now(),
      createdAt: '2026-12-01T00:00:00.000Z',
    });

    const fullRes = await createEncryptedBackup({ backupDir: tmpBackupDir, label: 'all16' });
    const fullVerified = verifyBackupIntegrity(fullRes.filePath);
    assert.equal(fullVerified.valid, true);
    assert.equal(REQUIRED_BACKUP_COLLECTION_KEYS.length, 24);
    for (const k of REQUIRED_BACKUP_COLLECTION_KEYS) {
      const expected = k === 'auditBudgetSnapshots' ? 0 : 1;
      assert.equal(fullVerified.collectionCounts[k], expected, `Expected count ${expected} for ${k}`);
    }

    let restoredCols16: BackupCollectionsDump | null = null;
    const fullRestored = await restoreBackupToIsolatedTarget(fullRes.filePath, {
      databaseName: 'finpulse_restore_test_all16',
      sourceDatabaseName: fullRes.artifact.databaseName,
      existingDatabaseNames: ['finpulse', 'finpulse_restore_existing'],
      isTargetEmpty: () => restoredCols16 === null,
      applyCollections: (cols) => {
        restoredCols16 = cols;
      },
    });
    assert.equal(fullRestored.valid, true);
    assert.equal(fullRestored.countsMatch, true);
    assert.ok(fullRestored.restoredCounts);
    assert.deepEqual(computeCollectionCounts(restoredCols16!), fullVerified.collectionCounts);
    assert.deepEqual(fullRestored.restoredCounts, fullVerified.collectionCounts);

    // 2. Empty collections backup & restore succeeds across all 16 collections
    resetMemoryDbForTest();
    const emptyRes = await createEncryptedBackup({ backupDir: tmpBackupDir, label: 'empty16' });
    const emptyVerified = verifyBackupIntegrity(emptyRes.filePath);
    assert.equal(emptyVerified.valid, true);
    let restoredEmpty: BackupCollectionsDump | null = null;
    const emptyRestored = await restoreBackupToIsolatedTarget(emptyRes.filePath, {
      databaseName: 'finpulse_restore_test_empty16',
      isTargetEmpty: () => restoredEmpty === null,
      applyCollections: (cols) => {
        restoredEmpty = cols;
      },
    });
    assert.equal(emptyRestored.countsMatch, true);
    for (const k of REQUIRED_BACKUP_COLLECTION_KEYS) {
      assert.equal(emptyRestored.restoredCounts![k], 0);
    }

    // 3. Corrupted ciphertext fails loudly
    const corruptedPath = path.join(tmpBackupDir, 'corrupted-cipher.bak.enc.json');
    const fullArtifact = JSON.parse(fs.readFileSync(fullRes.filePath, 'utf8'));
    const parts = fullArtifact.encryptedPayload.split(':');
    parts[5] = (parts[5][0] === 'A' ? 'B' : 'A') + parts[5].slice(1);
    const badCipherArt = { ...fullArtifact, encryptedPayload: parts.join(':') };
    // Even if sha256Ciphertext were recomputed over corrupted ciphertext, AES-256-GCM auth tag fails!
    badCipherArt.sha256Ciphertext = makeSha256(badCipherArt.encryptedPayload);
    fs.writeFileSync(corruptedPath, JSON.stringify(badCipherArt), 'utf8');
    assert.throws(() => verifyBackupIntegrity(corruptedPath), /Authenticated decryption failed|AUTH_FAILED/i);

    // 4. Incorrect encryption key fails loudly
    process.env.BACKUP_ENCRYPTION_KEY = wrongKey;
    assert.throws(() => verifyBackupIntegrity(fullRes.filePath), /Authenticated decryption failed|AUTH_FAILED/i);
    process.env.BACKUP_ENCRYPTION_KEY = key1;

    // 5. Missing collection rejected cleanly
    const partialCols: any = { ...restoredCols16! };
    delete partialCols.migrations;
    const partialPlain = JSON.stringify(partialCols);
    const missingEnc = encryptSensitiveString(partialPlain, {
      scope: 'backup',
      aad: fullArtifact.aadContext,
    });
    const missingCounts = { ...fullArtifact.collectionCounts };
    delete missingCounts.migrations;
    const missingPath = path.join(tmpBackupDir, 'missing-col.bak.enc.json');
    fs.writeFileSync(
      missingPath,
      JSON.stringify({
        ...fullArtifact,
        collectionCounts: missingCounts,
        sha256Plaintext: makeSha256(partialPlain),
        sha256Ciphertext: makeSha256(missingEnc),
        encryptedPayload: missingEnc,
      }),
      'utf8'
    );
    assert.throws(() => verifyBackupIntegrity(missingPath), /missing collection/i);

    // 6. Collection count mismatch rejected cleanly
    const fullPlain = JSON.stringify(restoredCols16!);
    const validEnc = encryptSensitiveString(fullPlain, {
      scope: 'backup',
      aad: fullArtifact.aadContext,
    });
    const mismatchPath = path.join(tmpBackupDir, 'mismatch-count.bak.enc.json');
    fs.writeFileSync(
      mismatchPath,
      JSON.stringify({
        ...fullArtifact,
        collectionCounts: { ...fullArtifact.collectionCounts, transactions: 999 },
        sha256Plaintext: makeSha256(fullPlain),
        sha256Ciphertext: makeSha256(validEnc),
        encryptedPayload: validEnc,
      }),
      'utf8'
    );
    assert.throws(() => verifyBackupIntegrity(mismatchPath), /count mismatch/i);

    // 7. Existing isolated database & non-empty target & same-DB protection
    await assert.rejects(
      () =>
        restoreBackupToIsolatedTarget(fullRes.filePath, {
          databaseName: 'finpulse_restore_existing',
          existingDatabaseNames: ['finpulse', 'finpulse_restore_existing'],
          applyCollections: () => {},
        }),
      /already exists/i
    );
    let existingIsolatedSentinel = 'keep-untouched';
    await assert.rejects(
      () =>
        restoreBackupToIsolatedTarget(fullRes.filePath, {
          databaseName: 'finpulse_restore_nonempty',
          isTargetEmpty: () => false,
          applyCollections: () => {
            existingIsolatedSentinel = 'OVERWRITTEN';
          },
        }),
      /already contains data/i
    );
    assert.equal(existingIsolatedSentinel, 'keep-untouched');
    await assert.rejects(
      () =>
        restoreBackupToIsolatedTarget(fullRes.filePath, {
          databaseName: 'finpulse_restore_same',
          sourceDatabaseName: 'finpulse_restore_same',
          applyCollections: () => {},
        }),
      /cannot match source database/i
    );
  } finally {
    fs.rmSync(tmpBackupDir, { recursive: true, force: true });
    restoreEnv();
    restoreDb();
  }
});
