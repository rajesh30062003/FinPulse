import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import mongoose from 'mongoose';
import {
  AdminAuditLogModel,
  AdminDeletionQuotaModel,
  AuditBudgetSnapshotModel,
  BankAccountModel,
  BroadcastCampaignModel,
  BudgetAllocationModel,
  CashWalletModel,
  CreditCardModel,
  EmailLogModel,
  EmailOutboxModel,
  EmailVerificationModel,
  EmergencyFundModel,
  FixedDepositModel,
  ImprovementRequestModel,
  InvestmentModel,
  MigrationModel,
  MoneyObligationModel,
  NotificationModel,
  RefreshTokenModel,
  ReleaseDraftModel,
  SavingsGoalModel,
  SupportConversationModel,
  TransactionModel,
  UserModel,
  getDb,
  getMongoStatus,
  assertAuthoritativeDatabaseReady,
  isAuthoritativeMongoReady,
} from '../db.js';
import {
  EncryptionError,
  decryptStrictString,
  encryptSensitiveString,
  isBackupEncryptionConfigured,
  sanitizeApplicationLog,
} from './cryptoService.js';
import { EmailService, resolveSupportNotificationEmail } from './emailService.js';

export const BACKUP_FORMAT_VERSION = 1;
export const DEFAULT_BACKUP_RETENTION_DAYS = 30;
const MIN_BACKUPS_TO_RETAIN = 3;

export const LEGACY_PRE_V32_BACKUP_COLLECTION_KEYS = [
  'users',
  'bankAccounts',
  'cashWallets',
  'creditCards',
  'transactions',
  'budgetAllocations',
  'investments',
  'fixedDeposits',
  'emergencyFunds',
  'savingsGoals',
  'notifications',
  'emailLogs',
  'improvementRequests',
  'supportConversations',
  'emailOutbox',
  'migrations',
] as const;

export const REQUIRED_BACKUP_COLLECTION_KEYS = [
  'users',
  'bankAccounts',
  'cashWallets',
  'creditCards',
  'transactions',
  'budgetAllocations',
  'investments',
  'fixedDeposits',
  'emergencyFunds',
  'savingsGoals',
  'notifications',
  'emailLogs',
  'improvementRequests',
  'supportConversations',
  'emailOutbox',
  'migrations',
  'moneyObligations',
  'adminAuditLogs',
  'auditBudgetSnapshots',
  'broadcastCampaigns',
  'releaseDrafts',
  'adminDeletionQuotas',
  'refreshTokens',
  'emailVerifications',
] as const;

export interface BackupCollectionsDump {
  users: any[];
  bankAccounts: any[];
  cashWallets: any[];
  creditCards: any[];
  transactions: any[];
  budgetAllocations: any[];
  investments: any[];
  fixedDeposits: any[];
  emergencyFunds: any[];
  savingsGoals: any[];
  notifications: any[];
  emailLogs: any[];
  improvementRequests: any[];
  supportConversations: any[];
  emailOutbox: any[];
  migrations: any[];
  moneyObligations: any[];
  adminAuditLogs: any[];
  auditBudgetSnapshots: any[];
  broadcastCampaigns: any[];
  releaseDrafts: any[];
  adminDeletionQuotas: any[];
  refreshTokens: any[];
  emailVerifications: any[];
}

export interface EncryptedBackupArtifact {
  formatVersion: number;
  backupId: string;
  createdAt: string;
  source: 'mongodb_atlas' | 'memory_ledger';
  databaseName: string;
  keyId: string;
  aadContext: string;
  collectionCounts: Record<keyof BackupCollectionsDump, number>;
  sha256Plaintext: string;
  sha256Ciphertext: string;
  encryptedPayload: string;
}

export interface BackupVerificationResult {
  valid: boolean;
  backupId: string;
  filePath: string;
  createdAt: string;
  keyId: string;
  sha256Plaintext: string;
  sha256Ciphertext: string;
  collectionCounts: Record<keyof BackupCollectionsDump, number>;
  restoredCounts?: Record<keyof BackupCollectionsDump, number>;
  countsMatch?: boolean;
  decryptedCollections?: BackupCollectionsDump;
}

export interface IsolatedRestoreSink {
  databaseName: string;
  sourceDatabaseName?: string;
  existingDatabaseNames?: string[];
  expectedCollectionKeys?: readonly (keyof BackupCollectionsDump)[];
  isTargetEmpty?: () => Promise<boolean> | boolean;
  applyCollections: (collections: BackupCollectionsDump) => Promise<void> | void;
}

export interface BackupManifestEntry {
  backupId: string;
  fileName: string;
  createdAt: string;
  source: string;
  keyId: string;
  sha256Plaintext: string;
  sha256Ciphertext: string;
  totalDocuments: number;
  verifiedAt?: string;
}

function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

function stripMongoInternalFields<T>(doc: any): T {
  if (!doc || typeof doc !== 'object') return doc;
  const { _id, __v, ...rest } = doc;
  return rest as T;
}

/**
 * Resolves a private directory OUTSIDE public web roots so backup files are never exposed via HTTP.
 */
export function resolveBackupDirectory(customDir?: string): string {
  const root = process.cwd();
  const target = path.resolve(
    root,
    customDir || process.env.BACKUP_DIR?.trim() || path.join('.data', 'backups')
  );
  const forbiddenRoots = ['public', 'dist', 'dist-mobile', 'android'].map((seg) =>
    path.resolve(root, seg).toLowerCase()
  );
  const targetLower = target.toLowerCase();
  for (const bad of forbiddenRoots) {
    if (targetLower === bad || targetLower.startsWith(`${bad}${path.sep}`)) {
      throw new Error(
        `Refusing insecure backup directory "${target}" inside web-served or build output folder "${bad}".`
      );
    }
  }
  fs.mkdirSync(target, { recursive: true });
  return target;
}

/**
 * Reads all collections read-only from live MongoDB Atlas (if connected) or the resilient ledger store.
 * Never drops, modifies, or resets source records.
 */
export async function exportCollectionsReadOnly(): Promise<{
  source: 'mongodb_atlas' | 'memory_ledger';
  databaseName: string;
  collections: BackupCollectionsDump;
}> {
  assertAuthoritativeDatabaseReady('encrypted backup export');
  const mongoReady =
    isAuthoritativeMongoReady() ||
    (getMongoStatus().connected && mongoose.connection.readyState === 1);

  if (mongoReady) {
    const [
      users,
      bankAccounts,
      cashWallets,
      creditCards,
      transactions,
      budgetAllocations,
      investments,
      fixedDeposits,
      emergencyFunds,
      savingsGoals,
      notifications,
      emailLogs,
      improvementRequests,
      supportConversations,
      emailOutbox,
      migrations,
      moneyObligations,
      adminAuditLogs,
      auditBudgetSnapshots,
      broadcastCampaigns,
      releaseDrafts,
      adminDeletionQuotas,
      refreshTokens,
      emailVerifications,
    ] = await Promise.all([
      UserModel.find({}).lean(),
      BankAccountModel.find({}).lean(),
      CashWalletModel.find({}).lean(),
      CreditCardModel.find({}).lean(),
      TransactionModel.find({}).lean(),
      BudgetAllocationModel.find({}).lean(),
      InvestmentModel.find({}).lean(),
      FixedDepositModel.find({}).lean(),
      EmergencyFundModel.find({}).lean(),
      SavingsGoalModel.find({}).lean(),
      NotificationModel.find({}).lean(),
      EmailLogModel.find({}).lean(),
      ImprovementRequestModel.find({}).lean(),
      SupportConversationModel.find({}).lean(),
      EmailOutboxModel.find({}).lean(),
      MigrationModel.find({}).lean(),
      MoneyObligationModel.find({}).lean(),
      AdminAuditLogModel.find({}).lean(),
      AuditBudgetSnapshotModel.find({}).lean(),
      BroadcastCampaignModel.find({}).lean(),
      ReleaseDraftModel.find({}).lean(),
      AdminDeletionQuotaModel.find({}).lean(),
      RefreshTokenModel.find({}).lean(),
      EmailVerificationModel.find({}).lean(),
    ]);

    return {
      source: 'mongodb_atlas',
      databaseName: mongoose.connection.db?.databaseName || mongoose.connection.name || 'finpulse',
      collections: {
        users: users.map(stripMongoInternalFields),
        bankAccounts: bankAccounts.map(stripMongoInternalFields),
        cashWallets: cashWallets.map(stripMongoInternalFields),
        creditCards: creditCards.map(stripMongoInternalFields),
        transactions: transactions.map(stripMongoInternalFields),
        budgetAllocations: budgetAllocations.map(stripMongoInternalFields),
        investments: investments.map(stripMongoInternalFields),
        fixedDeposits: fixedDeposits.map(stripMongoInternalFields),
        emergencyFunds: emergencyFunds.map(stripMongoInternalFields),
        savingsGoals: savingsGoals.map(stripMongoInternalFields),
        notifications: notifications.map(stripMongoInternalFields),
        emailLogs: emailLogs.map(stripMongoInternalFields),
        improvementRequests: improvementRequests.map(stripMongoInternalFields),
        supportConversations: supportConversations.map(stripMongoInternalFields),
        emailOutbox: emailOutbox.map(stripMongoInternalFields),
        migrations: migrations.map(stripMongoInternalFields),
        moneyObligations: moneyObligations.map(stripMongoInternalFields),
        adminAuditLogs: adminAuditLogs.map(stripMongoInternalFields),
        auditBudgetSnapshots: auditBudgetSnapshots.map(stripMongoInternalFields),
        broadcastCampaigns: broadcastCampaigns.map(stripMongoInternalFields),
        releaseDrafts: releaseDrafts.map(stripMongoInternalFields),
        adminDeletionQuotas: adminDeletionQuotas.map(stripMongoInternalFields),
        refreshTokens: refreshTokens.map(stripMongoInternalFields),
        emailVerifications: emailVerifications.map(stripMongoInternalFields),
      },
    };
  }

  const db = getDb();
  return {
    source: 'memory_ledger',
    databaseName: 'memory_ledger',
    collections: JSON.parse(
      JSON.stringify({
        users: db.users || [],
        bankAccounts: db.bankAccounts || [],
        cashWallets: db.cashWallets || [],
        creditCards: db.creditCards || [],
        transactions: db.transactions || [],
        budgetAllocations: db.budgetAllocations || [],
        investments: db.investments || [],
        fixedDeposits: db.fixedDeposits || [],
        emergencyFunds: db.emergencyFunds || [],
        savingsGoals: db.savingsGoals || [],
        notifications: db.notifications || [],
        emailLogs: db.emailLogs || [],
        improvementRequests: db.improvementRequests || [],
        supportConversations: db.supportConversations || [],
        emailOutbox: db.emailOutbox || [],
        migrations: db.migrations || [],
        moneyObligations: db.moneyObligations || [],
        adminAuditLogs: db.adminAuditLogs || [],
        auditBudgetSnapshots: [],
        broadcastCampaigns: db.broadcastCampaigns || [],
        releaseDrafts: db.releaseDrafts || [],
        adminDeletionQuotas: db.adminDeletionQuotas || [],
        refreshTokens: db.refreshTokens || [],
        emailVerifications: db.emailVerifications || [],
      })
    ),
  };
}

export function computeCollectionCounts(
  cols: BackupCollectionsDump
): Record<keyof BackupCollectionsDump, number> {
  const counts = {} as Record<keyof BackupCollectionsDump, number>;
  for (const key of REQUIRED_BACKUP_COLLECTION_KEYS) {
    const list = (cols as unknown as Record<string, unknown>)[key];
    counts[key] = Array.isArray(list) ? list.length : 0;
  }
  return counts;
}

function appendBackupManifest(backupDir: string, entry: BackupManifestEntry) {
  const manifestPath = path.join(backupDir, 'backup-manifest.json');
  let list: BackupManifestEntry[] = [];
  if (fs.existsSync(manifestPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (Array.isArray(parsed)) list = parsed;
    } catch {
      list = [];
    }
  }
  const next = [entry, ...list.filter((e) => e.backupId !== entry.backupId)].slice(0, 120);
  fs.writeFileSync(manifestPath, JSON.stringify(next, null, 2), 'utf8');
}

export function listBackupManifest(customDir?: string): BackupManifestEntry[] {
  const dir = resolveBackupDirectory(customDir);
  const manifestPath = path.join(dir, 'backup-manifest.json');
  if (!fs.existsSync(manifestPath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * Creates an AES-256-GCM encrypted backup outside public/ with SHA-256 checksums.
 * Throws if BACKUP_ENCRYPTION_KEY is missing (never writes plaintext backup).
 */
export async function createEncryptedBackup(options?: {
  backupDir?: string;
  label?: string;
}): Promise<{ filePath: string; artifact: EncryptedBackupArtifact }> {
  const keyStatus = isBackupEncryptionConfigured();
  if (!keyStatus.configured) {
    throw new EncryptionError(
      keyStatus.error ||
        'BACKUP_ENCRYPTION_KEY is not configured. Refusing to create unencrypted backup.',
      'ENCRYPTION_KEY_MISSING'
    );
  }

  const backupDir = resolveBackupDirectory(options?.backupDir);
  const exported = await exportCollectionsReadOnly();
  const createdAt = new Date().toISOString();
  const safeStamp = createdAt.replace(/[:.]/g, '-');
  const tag = (options?.label || 'scheduled').replace(/[^a-zA-Z0-9_-]/g, '');
  const backupId = `bkp-${safeStamp}-${crypto.randomBytes(3).toString('hex')}`;
  const aadContext = `finpulse:backup:v1:${backupId}:${exported.databaseName}`;

  const canonicalPlaintext = JSON.stringify(exported.collections);
  const sha256Plaintext = sha256Hex(canonicalPlaintext);
  const encryptedPayload = encryptSensitiveString(canonicalPlaintext, {
    scope: 'backup',
    aad: aadContext,
  });
  const sha256Ciphertext = sha256Hex(encryptedPayload);
  const collectionCounts = computeCollectionCounts(exported.collections);

  const artifact: EncryptedBackupArtifact = {
    formatVersion: BACKUP_FORMAT_VERSION,
    backupId,
    createdAt,
    source: exported.source,
    databaseName: exported.databaseName,
    keyId: keyStatus.activeKeyId || 'k1',
    aadContext,
    collectionCounts,
    sha256Plaintext,
    sha256Ciphertext,
    encryptedPayload,
  };

  const fileName = `finpulse-${tag}-${safeStamp}.bak.enc.json`;
  const filePath = path.join(backupDir, fileName);
  fs.writeFileSync(filePath, JSON.stringify(artifact, null, 2), 'utf8');

  const totalDocuments = Object.values(collectionCounts).reduce((a, b) => a + b, 0);
  appendBackupManifest(backupDir, {
    backupId,
    fileName,
    createdAt,
    source: exported.source,
    keyId: artifact.keyId,
    sha256Plaintext,
    sha256Ciphertext,
    totalDocuments,
    verifiedAt: createdAt,
  });

  return { filePath, artifact };
}

/**
 * Verifies ciphertext SHA-256, decrypts with AES-256-GCM + AAD, verifies plaintext SHA-256,
 * and validates all collection arrays against recorded counts.
 */
export function verifyBackupIntegrity(
  backupFilePath: string,
  options: {
    includeCollections?: boolean;
    expectedCollectionKeys?: readonly (keyof BackupCollectionsDump)[];
  } = {}
): BackupVerificationResult {
  if (!fs.existsSync(backupFilePath)) {
    throw new Error(`Backup file not found: ${backupFilePath}`);
  }
  const raw = fs.readFileSync(backupFilePath, 'utf8');
  const artifact = JSON.parse(raw) as EncryptedBackupArtifact;

  if (
    !artifact ||
    artifact.formatVersion !== BACKUP_FORMAT_VERSION ||
    !artifact.encryptedPayload ||
    !artifact.sha256Ciphertext ||
    !artifact.sha256Plaintext
  ) {
    throw new Error('Malformed encrypted backup metadata or envelope.');
  }

  const actualCipherHash = sha256Hex(artifact.encryptedPayload);
  if (actualCipherHash !== artifact.sha256Ciphertext) {
    throw new Error(
      `Backup ciphertext SHA-256 mismatch (expected ${artifact.sha256Ciphertext}, got ${actualCipherHash}).`
    );
  }

  const { plaintext, keyId } = decryptStrictString(artifact.encryptedPayload, {
    scope: 'backup',
    aad: artifact.aadContext,
  });

  const actualPlainHash = sha256Hex(plaintext);
  if (actualPlainHash !== artifact.sha256Plaintext) {
    throw new Error(
      `Backup plaintext SHA-256 mismatch after decryption (expected ${artifact.sha256Plaintext}, got ${actualPlainHash}).`
    );
  }

  const collections = JSON.parse(plaintext) as BackupCollectionsDump;
  if (!artifact.collectionCounts || typeof artifact.collectionCounts !== 'object') {
    throw new Error('Malformed encrypted backup: missing collectionCounts metadata.');
  }
  const expectedKeys =
    options.expectedCollectionKeys && options.expectedCollectionKeys.length > 0
      ? options.expectedCollectionKeys
      : REQUIRED_BACKUP_COLLECTION_KEYS;

  for (const key of expectedKeys) {
    if (!(key in artifact.collectionCounts)) {
      throw new Error(`Backup verification failed: missing collection count for "${key}".`);
    }
    if (!(key in collections) || !Array.isArray(collections[key])) {
      throw new Error(`Backup verification failed: collection "${key}" is missing or not an array.`);
    }
    if (collections[key].length !== artifact.collectionCounts[key]) {
      throw new Error(
        `Backup count mismatch for "${key}": expected ${artifact.collectionCounts[key]}, got ${collections[key].length}.`
      );
    }
  }

  return {
    valid: true,
    backupId: artifact.backupId,
    filePath: backupFilePath,
    createdAt: artifact.createdAt,
    keyId,
    sha256Plaintext: actualPlainHash,
    sha256Ciphertext: actualCipherHash,
    collectionCounts: artifact.collectionCounts,
    ...(options.includeCollections ? { decryptedCollections: collections } : {}),
  };
}

/**
 * Restores an encrypted backup strictly into an isolated test database/sink.
 * Refuses to target live/production database names.
 */
export async function restoreBackupToIsolatedTarget(
  backupFilePath: string,
  sink: IsolatedRestoreSink
): Promise<BackupVerificationResult> {
  const dbName = String(sink?.databaseName || '').trim();
  const isIsolatedName =
    /^finpulse[_-](restore|test|isolated)[a-z0-9_-]*$/i.test(dbName) ||
    /^isolated[_-]/i.test(dbName);
  if (!isIsolatedName) {
    throw new Error(
      `Safety block: restore target "${dbName}" must be an explicitly isolated database name (e.g. finpulse_restore_test_*). Production auto-restore is forbidden.`
    );
  }
  if (sink.sourceDatabaseName && dbName.toLowerCase() === sink.sourceDatabaseName.trim().toLowerCase()) {
    throw new Error(
      `Safety block: restore target "${dbName}" cannot match source database "${sink.sourceDatabaseName}".`
    );
  }
  if (
    Array.isArray(sink.existingDatabaseNames) &&
    sink.existingDatabaseNames.some((n) => n.trim().toLowerCase() === dbName.toLowerCase())
  ) {
    throw new Error(
      `Safety block: isolated database "${dbName}" already exists; choose a fresh empty isolated database name.`
    );
  }
  if (sink.isTargetEmpty) {
    const empty = await sink.isTargetEmpty();
    if (!empty) {
      throw new Error(
        `Safety block: isolated restore target "${dbName}" already contains data; refusing to overwrite existing isolated records.`
      );
    }
  }

  const expectedKeys =
    sink.expectedCollectionKeys && sink.expectedCollectionKeys.length > 0
      ? sink.expectedCollectionKeys
      : REQUIRED_BACKUP_COLLECTION_KEYS;

  const verified = verifyBackupIntegrity(backupFilePath, {
    includeCollections: true,
    expectedCollectionKeys: expectedKeys,
  });
  const cols = verified.decryptedCollections!;
  const restoredCounts = computeCollectionCounts(cols);
  for (const key of expectedKeys) {
    if (restoredCounts[key] !== verified.collectionCounts[key]) {
      throw new Error(
        `Isolated restore count mismatch for "${key}": expected ${verified.collectionCounts[key]}, got ${restoredCounts[key]}.`
      );
    }
  }

  await sink.applyCollections(cols);
  return {
    ...verified,
    restoredCounts,
    countsMatch: true,
    decryptedCollections: undefined,
  };
}

export function enforceBackupRetentionPolicy(
  backupDir?: string,
  retentionDays = Number(process.env.BACKUP_RETENTION_DAYS || DEFAULT_BACKUP_RETENTION_DAYS)
): { deletedFiles: string[]; keptFiles: string[] } {
  const dir = resolveBackupDirectory(backupDir);
  const cutoffMs = Date.now() - Math.max(1, retentionDays) * 86_400_000;
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.bak.enc.json'))
    .map((f) => {
      const full = path.join(dir, f);
      return { name: f, full, mtimeMs: fs.statSync(full).mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);

  const keptFiles: string[] = [];
  const deletedFiles: string[] = [];

  files.forEach((f, idx) => {
    if (idx < MIN_BACKUPS_TO_RETAIN || f.mtimeMs >= cutoffMs) {
      keptFiles.push(f.name);
    } else {
      fs.unlinkSync(f.full);
      deletedFiles.push(f.name);
    }
  });

  return { deletedFiles, keptFiles };
}

/**
 * Mandatory pre-migration safety gate:
 * 1) Creates an encrypted backup.
 * 2) Verifies SHA-256 & AES-256-GCM integrity.
 * 3) Confirms restore succeeds against an isolated in-memory target.
 * 4) Executes migration; if migration or post-check fails, runs rollback().
 */
export async function runSafePreMigrationWithBackup<T>(params: {
  migrationName: string;
  backupDir?: string;
  applyMigration: () => Promise<T>;
  verifyAfter: (result: T) => Promise<void> | void;
  rollback: (snapshot: BackupCollectionsDump) => Promise<void>;
}): Promise<{
  backupFilePath: string;
  backupId: string;
  sha256Plaintext: string;
  migrationResult: T;
}> {
  const { filePath, artifact } = await createEncryptedBackup({
    backupDir: params.backupDir,
    label: `premigration-${params.migrationName}`,
  });

  let isolatedVerifiedCols: BackupCollectionsDump | null = null;
  const verification = await restoreBackupToIsolatedTarget(filePath, {
    databaseName: `finpulse_restore_test_${Date.now()}`,
    applyCollections: (cols) => {
      isolatedVerifiedCols = cols;
    },
  });

  if (!verification.valid || !isolatedVerifiedCols) {
    throw new Error('Pre-migration backup verification failed. Stopping migration cleanly.');
  }

  try {
    const migrationResult = await params.applyMigration();
    await params.verifyAfter(migrationResult);
    return {
      backupFilePath: filePath,
      backupId: artifact.backupId,
      sha256Plaintext: artifact.sha256Plaintext,
      migrationResult,
    };
  } catch (err) {
    await params.rollback(isolatedVerifiedCols);
    throw err;
  }
}

export async function runScheduledEncryptedBackup(options?: {
  backupDir?: string;
  sendAlertEmail?: boolean;
}): Promise<{
  success: boolean;
  filePath?: string;
  backupId?: string;
  sha256Prefix?: string;
  totalDocuments?: number;
  error?: string;
}> {
  try {
    const { filePath, artifact } = await createEncryptedBackup({
      backupDir: options?.backupDir,
      label: 'scheduled',
    });
    const verification = verifyBackupIntegrity(filePath);
    enforceBackupRetentionPolicy(options?.backupDir);
    const totalDocuments = Object.values(verification.collectionCounts).reduce((a, b) => a + b, 0);
    const sha256Prefix = verification.sha256Plaintext.slice(0, 12);

    if (options?.sendAlertEmail) {
      await EmailService.sendDeduplicatedMail({
        eventKey: `backup-success:${artifact.backupId}`,
        to: resolveSupportNotificationEmail(),
        subject: `[FinPulse] Encrypted Backup Verified (${artifact.createdAt.slice(0, 10)})`,
        text: `Backup ID: ${artifact.backupId}\nStatus: VERIFIED (AES-256-GCM + SHA-256)\nKey ID: ${artifact.keyId}\nTotal Documents: ${totalDocuments}\nSHA-256 Prefix: ${sha256Prefix}`,
        html: `<p><strong>FinPulse Automated Backup Verified</strong></p><ul><li>Backup ID: ${artifact.backupId}</li><li>Status: VERIFIED (AES-256-GCM + SHA-256)</li><li>Key ID: ${artifact.keyId}</li><li>Total Documents: ${totalDocuments}</li><li>Checksum Prefix: <code>${sha256Prefix}</code></li></ul>`,
      }).catch(() => {});
    }

    return {
      success: true,
      filePath,
      backupId: artifact.backupId,
      sha256Prefix,
      totalDocuments,
    };
  } catch (err: any) {
    const safeErr = sanitizeApplicationLog(err?.message || 'Scheduled backup failed');
    if (options?.sendAlertEmail) {
      await EmailService.sendMail({
        to: resolveSupportNotificationEmail(),
        subject: '[FinPulse] Backup Failed Alert',
        text: `Automated FinPulse backup failed at ${new Date().toISOString()}.\nReason: ${safeErr}`,
        html: `<p><strong>FinPulse Backup Alert</strong></p><p>Reason: ${safeErr}</p>`,
      }).catch(() => {});
    }
    return { success: false, error: safeErr };
  }
}
