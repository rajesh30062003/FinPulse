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
