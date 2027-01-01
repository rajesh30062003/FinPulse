import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import {
  IUser,
  IBankAccount,
  ICashWallet,
  ICreditCard,
  ITransaction,
  IBudgetAllocation,
  IInvestment,
  IInvestmentContribution,
  IFixedDeposit,
  IEmergencyFund,
  ISavingsGoal,
  INotification,
  IEmailLog,
  IRefreshToken,
  IEmailVerification,
  IMoneyObligation,
  IObligationSettlement,
  MoneyObligationStatus,
  IAdminDeletionQuotaRecord,
  IBroadcastEmailCampaign,
  IReleaseAnnouncementDraft,
} from './types.js';
import { extractCalendarDate } from './utils/dateUtils.js';
import { addMonthsClamped } from './utils/investmentSipUtils.js';
import type {
  IImprovementRequest,
  ISupportConversation,
  IEmailOutboxRecord,
  IAdminAuditLog
} from '../src/types/support.js';
import {
  decryptImprovementRequestFromStorage,
  decryptSupportConversationFromStorage,
  encryptImprovementRequestForStorage,
  encryptSupportConversationForStorage,
  isBackupEncryptionConfigured,
  isSupportEncryptionConfigured,
  sanitizeApplicationLog
} from './services/cryptoService.js';

const DEFAULT_DATA_DIR = path.resolve(process.cwd(), '.data');
const DEFAULT_DATA_FILE = path.join(DEFAULT_DATA_DIR, 'db.json');

export function generateSecureId(prefix: string): string {
  const cleanPrefix = String(prefix || 'id').replace(/[^a-zA-Z0-9_-]/g, '') || 'id';
  return `${cleanPrefix}-${crypto.randomUUID()}`;
}

let testDataDirOverride: string | null = null;
let diskPersistenceEnabled = true;
let diskPersistenceHook: ((targetFile: string) => void) | null = null;
let blockedRealDbWriteCount = 0;

export class CriticalMigrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CriticalMigrationError';
  }
}

export class TestIsolationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TestIsolationError';
  }
}

export class DatabaseUnavailableError extends Error {
  status = 503;
  code = 'AUTH_DB_UNAVAILABLE';
  constructor(message = 'Authoritative user database is unavailable. Please try again later.') {
    super(message);
    this.name = 'DatabaseUnavailableError';
  }
}

export class FinancialValidationError extends Error {
  status: number;
  code?: string;
  details?: Record<string, unknown>;
  constructor(message: string, status = 400, code?: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'FinancialValidationError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface NormalizedLockUntilResult {
  isLocked: boolean;
  timestampMs: number | null;
  isValid: boolean;
}

const ISO_LOCK_TIMESTAMP_REGEX =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/i;

/**
 * Shared fail-closed timestamp evaluator for account lockUntil values.
 * Null/undefined means unlocked; malformed non-null values fail closed as locked.
 */
export function evaluateLockUntil(raw: unknown, nowMs = Date.now()): NormalizedLockUntilResult {
  if (raw === null || raw === undefined) {
    return { isLocked: false, timestampMs: null, isValid: true };
  }

  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0) {
      return { isLocked: true, timestampMs: null, isValid: false };
    }
    return { isLocked: raw > nowMs, timestampMs: raw, isValid: true };
  }

  if (raw instanceof Date) {
    const ms = raw.getTime();
    if (!Number.isFinite(ms) || ms < 0) {
      return { isLocked: true, timestampMs: null, isValid: false };
    }
    return { isLocked: ms > nowMs, timestampMs: ms, isValid: true };
  }

  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed || !ISO_LOCK_TIMESTAMP_REGEX.test(trimmed)) {
      return { isLocked: true, timestampMs: null, isValid: false };
    }
    const ms = Date.parse(trimmed);
    if (!Number.isFinite(ms) || ms < 0) {
      return { isLocked: true, timestampMs: null, isValid: false };
    }
    return { isLocked: ms > nowMs, timestampMs: ms, isValid: true };
  }

  return { isLocked: true, timestampMs: null, isValid: false };
}

interface ParsedMongoUriResult {
  dbName: string;
  malformed: boolean;
  reason?: string;
}

/**
 * Parses and URL-decodes the database name from mongodb:// or mongodb+srv:// URIs,
 * validating authority boundary after the final '@' and rejecting unencoded '/' in credentials
 * or double-slash database paths without ever logging URIs or secrets.
 */
function parseMongoUriDatabase(uri: string): ParsedMongoUriResult {
  const raw = String(uri || '').trim();
  const schemeMatch = raw.match(/^mongodb(?:\+srv)?:\/\/(.*)$/i);
  if (!schemeMatch) {
    return { dbName: '', malformed: true, reason: 'URI must start with mongodb:// or mongodb+srv://.' };
  }

  const withoutScheme = schemeMatch[1];
  const beforeQuery = withoutScheme.split(/[?#]/, 1)[0];
  if (!beforeQuery) {
    return { dbName: '', malformed: true, reason: 'MongoDB URI authority is missing.' };
  }

  const firstSlash = beforeQuery.indexOf('/');
  const lastAt = beforeQuery.lastIndexOf('@');
  if (lastAt >= 0 && firstSlash >= 0 && lastAt > firstSlash) {
    return {
      dbName: '',
      malformed: true,
      reason: 'Malformed MongoDB URI: unencoded "/" before "@" in credentials or authority.',
    };
  }

  const authority = firstSlash >= 0 ? beforeQuery.slice(0, firstSlash) : beforeQuery;
  const authAt = authority.lastIndexOf('@');
  const hostPart = authAt >= 0 ? authority.slice(authAt + 1) : authority;
  if (!hostPart.trim()) {
    return { dbName: '', malformed: true, reason: 'MongoDB URI host segment is missing.' };
  }

  if (firstSlash < 0) {
    return { dbName: '', malformed: false };
  }

  const rawPath = beforeQuery.slice(firstSlash + 1);
  if (!rawPath) {
    return { dbName: '', malformed: false };
  }

  if (rawPath.startsWith('/') || rawPath.includes('//') || rawPath.includes('/')) {
    return {
      dbName: '',
      malformed: true,
      reason: 'Malformed MongoDB URI: invalid double-slash or nested database path.',
    };
  }

  try {
    const decoded = decodeURIComponent(rawPath.trim());
    if (decoded.includes('/') || decoded.includes('\\')) {
      return {
        dbName: '',
        malformed: true,
        reason: 'Malformed MongoDB URI: encoded path separator in database name.',
      };
    }
    return { dbName: decoded, malformed: false };
  } catch {
    return { dbName: '', malformed: true, reason: 'Malformed percent-encoding in database name.' };
  }
}

export function extractMongoDbNameFromUri(uri: string): string {
  const parsed = parseMongoUriDatabase(uri);
  return parsed.malformed ? '' : parsed.dbName;
}

export function validateIsolatedTestMongoConfig(env: NodeJS.ProcessEnv = process.env): {
  allowed: boolean;
  uri?: string;
  dbName?: string;
  reason: string;
} {
  if (env.FINPULSE_ALLOW_MONGO_IN_TEST !== 'true') {
    return {
      allowed: false,
      reason: 'MongoDB connection blocked inside test runtime unless explicit isolated test config is provided.',
    };
  }

  const testUri = (env.FINPULSE_TEST_MONGODB_URI || '').trim();
  if (!testUri || !testUri.startsWith('mongodb')) {
    return {
      allowed: false,
      reason:
        'Ignored FINPULSE_ALLOW_MONGO_IN_TEST without a separate FINPULSE_TEST_MONGODB_URI; blocked MONGODB_URI in test runtime.',
    };
  }

  const prodUri = (env.MONGODB_URI || '').trim();
  if (prodUri && testUri === prodUri) {
    throw new TestIsolationError(
      '[DB Isolation Guard] Refusing test MongoDB connection: FINPULSE_TEST_MONGODB_URI must never match MONGODB_URI.'
    );
  }

  const parsedTestUri = parseMongoUriDatabase(testUri);
  if (parsedTestUri.malformed) {
    throw new TestIsolationError(
      `[DB Isolation Guard] Refusing malformed test MongoDB URI: ${parsedTestUri.reason || 'invalid URI structure'}`
    );
  }

  const uriDbName = parsedTestUri.dbName;
  const envTestDbName = (env.FINPULSE_TEST_MONGODB_DB_NAME || '').trim();
  const testDbName = envTestDbName || uriDbName;

  const parsedProdUri = prodUri ? parseMongoUriDatabase(prodUri) : { dbName: '', malformed: false };
  const prodDbName = (env.MONGODB_DB_NAME || '').trim() || (!parsedProdUri.malformed ? parsedProdUri.dbName : '');

  if (!testDbName) {
    throw new TestIsolationError(
      '[DB Isolation Guard] Refusing test MongoDB connection: an explicit isolated test database name (FINPULSE_TEST_MONGODB_DB_NAME or URI path) is required.'
    );
  }

  const isReservedOrProd = (name: string) =>
    /^(finpulse|prod|production|admin|local|config)$/i.test(name) ||
    (Boolean(prodDbName) && name.toLowerCase() === prodDbName.toLowerCase());

  const isIsolatedDbName = /^(finpulse[_-])?(test|isolated|restore)[a-z0-9_-]*$/i.test(testDbName);

  if (
    !isIsolatedDbName ||
    isReservedOrProd(testDbName) ||
    (Boolean(uriDbName) && isReservedOrProd(uriDbName))
  ) {
    throw new TestIsolationError(
      `[DB Isolation Guard] Refusing non-isolated or production database name "${testDbName}" in test runtime.`
    );
  }

  return {
    allowed: true,
    uri: testUri,
    dbName: testDbName,
    reason: 'Isolated test MongoDB configuration verified.',
  };
}

export function isRecognizedTestRuntime(): boolean {
  return process.env.NODE_ENV === 'test' || Boolean(process.env.NODE_TEST_CONTEXT);
}

function assertTestRuntimeOnly(callerName: string): void {
  if (!isRecognizedTestRuntime()) {
    throw new Error(
      `Security Error: ${callerName}() may only be called inside a recognized test runtime (NODE_ENV=test or NODE_TEST_CONTEXT).`
    );
  }
}

function getForbiddenDataRoots(): string[] {
  const cwd = process.cwd();
  return ['public', 'dist', 'dist-mobile', 'android', 'node_modules', '.git'].map((seg) =>
    path.resolve(cwd, seg)
  );
}

export function validateDataDirPath(rawInput: string, env: NodeJS.ProcessEnv = process.env): string {
  const raw = String(rawInput ?? '').trim();
  if (!raw) {
    throw new Error('Invalid FINPULSE_DATA_DIR: path must not be empty.');
  }
  if (raw.includes('\0')) {
    throw new Error('Invalid FINPULSE_DATA_DIR: null byte is not allowed.');
  }
  const rawSegments = raw.split(/[\\/]+/);
  if (rawSegments.includes('..')) {
    throw new Error('Invalid FINPULSE_DATA_DIR: parent directory traversal ("..") is not allowed.');
  }

  const isProdNonTest =
    (env.NODE_ENV || '').trim().toLowerCase() === 'production' && !isRecognizedTestRuntime();

  if (isProdNonTest) {
    if (!path.isAbsolute(raw)) {
      throw new Error(
        'Invalid FINPULSE_DATA_DIR in production: path must be absolute to avoid unintended relative redirection.'
      );
    }
    if (env.FINPULSE_ALLOW_CUSTOM_PROD_DATA_DIR !== 'true') {
      throw new Error(
        'FINPULSE_DATA_DIR is set in production without FINPULSE_ALLOW_CUSTOM_PROD_DATA_DIR="true". Refusing to silently redirect production storage.'
      );
    }
  }

  const resolved = path.resolve(raw);
  const resolvedLower = resolved.toLowerCase();
  for (const forbidden of getForbiddenDataRoots()) {
    const fLower = forbidden.toLowerCase();
    if (resolvedLower === fLower || resolvedLower.startsWith(`${fLower}${path.sep}`)) {
      throw new Error(
        `Invalid FINPULSE_DATA_DIR: "${resolved}" inside forbidden directory "${forbidden}".`
      );
    }
  }

  if (isProdNonTest) {
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new Error(
        `Invalid FINPULSE_DATA_DIR in production: "${resolved}" must already exist as a directory.`
      );
    }
  }

  return resolved;
}

export function resolveDataDir(): string {
  if (isRecognizedTestRuntime() && testDataDirOverride) {
    return validateDataDirPath(testDataDirOverride);
  }
  const envDir = process.env.FINPULSE_DATA_DIR?.trim();
  if (envDir) {
    return validateDataDirPath(envDir);
  }
  return DEFAULT_DATA_DIR;
}

export function resolveDataFile(): string {
  return path.join(resolveDataDir(), 'db.json');
}

export function validateDataDirStartup(): string {
  return resolveDataDir();
}

export function setDatabasePersistenceForTest(options: {
  enabled?: boolean;
  onSave?: ((targetFile: string) => void) | null;
  dataDirOverride?: string | null;
}) {
  assertTestRuntimeOnly('setDatabasePersistenceForTest');
  if (options.dataDirOverride !== undefined) {
    testDataDirOverride =
      options.dataDirOverride === null ? null : validateDataDirPath(options.dataDirOverride);
  }
  if (options.enabled !== undefined) diskPersistenceEnabled = options.enabled;
  if (options.onSave !== undefined) diskPersistenceHook = options.onSave;
}

export function getBlockedRealDbWriteCountForTest(): number {
  assertTestRuntimeOnly('getBlockedRealDbWriteCountForTest');
  return blockedRealDbWriteCount;
}

export interface RefreshRotationResult {
  rotated: boolean;
  reason?: 'invalid_or_replayed' | 'expired';
}

export interface RefreshRotationDriver {
  runTransaction<T>(
    fn: (tx: {
      findAndRevokeUnrevokedToken: (tokenHash: string) => Promise<IRefreshToken | null>;
      insertRefreshToken: (token: IRefreshToken) => Promise<void>;
    }) => Promise<T>
  ): Promise<T>;
}

export interface AdminProvisionDriver {
  runTransaction<T>(
    fn: (tx: {
      findUserByExactEmail: (cleanEmail: string) => Promise<IUser | null>;
      promoteUserRoleToAdmin: (userId: string) => Promise<IUser | null>;
      insertAuditLog: (entry: IAdminAuditLog) => Promise<void>;
    }) => Promise<T>
  ): Promise<T>;
}

export interface FinancialMongoTestStore {
  users?: IUser[];
  bankAccounts: IBankAccount[];
  cashWallets: ICashWallet[];
  creditCards: ICreditCard[];
  transactions: ITransaction[];
  budgetAllocations: IBudgetAllocation[];
  investments: IInvestment[];
  fixedDeposits: IFixedDeposit[];
  emergencyFunds: IEmergencyFund[];
  savingsGoals: ISavingsGoal[];
  notifications: INotification[];
  emailVerifications?: IEmailVerification[];
  refreshTokens?: IRefreshToken[];
  moneyObligations?: IMoneyObligation[];
  adminDeletionQuotas?: IAdminDeletionQuotaRecord[];
  broadcastCampaigns?: IBroadcastEmailCampaign[];
  releaseDrafts?: IReleaseAnnouncementDraft[];
  onRead?: (collection: string) => Promise<void> | void;
  onWrite?: (collection: string) => Promise<void> | void;
}

export interface MongoTestHarness {
  authoritativeReady?: boolean;
  findUserById?: (id: string) => Promise<IUser | null>;
  findUserByExactEmail?: (cleanEmail: string) => Promise<IUser | null>;
  findRefreshTokenByHash?: (tokenHash: string) => Promise<IRefreshToken | null>;
  diagnosticsCountDriver?: () => Promise<{
    atlasCounts: Record<string, number>;
    migration: { version: number; name: string; status: string; executedAt?: string } | null;
  }>;
  refreshDriver?: RefreshRotationDriver;
  adminDriver?: AdminProvisionDriver;
  financialStore?: FinancialMongoTestStore;
}

let auditPersistenceHookForTest: ((entry: IAdminAuditLog) => Promise<void> | void) | null = null;
let mongoTestHarness: MongoTestHarness | null = null;
let authoritativeMongoOverrideForTest: boolean | null = null;

export function setMongoConnectionStateForTest(connected: boolean): void {
  assertTestRuntimeOnly('setMongoConnectionStateForTest');
  mongoConnected = connected;
}

export function setAuthoritativeMongoOverrideForTest(enabled: boolean | null): void {
  assertTestRuntimeOnly('setAuthoritativeMongoOverrideForTest');
  authoritativeMongoOverrideForTest = enabled;
}

export function setAuditPersistenceHookForTest(
  hook: ((entry: IAdminAuditLog) => Promise<void> | void) | null
): void {
  assertTestRuntimeOnly('setAuditPersistenceHookForTest');
  auditPersistenceHookForTest = hook;
}

export function setMongoTestHarnessForTest(harness: MongoTestHarness | null): void {
  assertTestRuntimeOnly('setMongoTestHarnessForTest');
  mongoTestHarness = harness;
}

function getActiveMongoTestHarness(): MongoTestHarness | null {
  return isRecognizedTestRuntime() ? mongoTestHarness : null;
}

function isMongoReadyForAuthoritativeOps(): boolean {
  const harness = getActiveMongoTestHarness();
  if (harness && harness.authoritativeReady !== undefined) {
    return Boolean(harness.authoritativeReady);
  }
  return mongoose.connection.readyState === 1;
}

export function resetMemoryDbForTest() {
  assertTestRuntimeOnly('resetMemoryDbForTest');
  memoryDb = {
    users: [],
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
    emailLogs: [],
    refreshTokens: [],
    emailVerifications: [],
    improvementRequests: [],
    supportConversations: [],
    emailOutbox: [],
    adminAuditLogs: [],
    migrations: [],
    moneyObligations: [],
    adminDeletionQuotas: [],
    broadcastCampaigns: [],
    releaseDrafts: []
  };
}

export interface IMigrationRecord {
  id: string;
  name: string;
  version: number;
  status: 'pending' | 'running' | 'completed' | 'failed';
  executedAt: string;
  details?: any;
  error?: string;
}

export interface DatabaseStore {
  users: IUser[];
  bankAccounts: IBankAccount[];
  cashWallets: ICashWallet[];
  creditCards: ICreditCard[];
  transactions: ITransaction[];
  budgetAllocations: IBudgetAllocation[];
  investments: IInvestment[];
  fixedDeposits: IFixedDeposit[];
  emergencyFunds: IEmergencyFund[];
  savingsGoals: ISavingsGoal[];
  notifications: INotification[];
  emailLogs: IEmailLog[];
  refreshTokens: IRefreshToken[];
  emailVerifications: IEmailVerification[];
  improvementRequests?: IImprovementRequest[];
  supportConversations?: ISupportConversation[];
  emailOutbox?: IEmailOutboxRecord[];
  adminAuditLogs?: IAdminAuditLog[];
  migrations?: IMigrationRecord[];
  moneyObligations?: IMoneyObligation[];
  adminDeletionQuotas?: IAdminDeletionQuotaRecord[];
  broadcastCampaigns?: IBroadcastEmailCampaign[];
  releaseDrafts?: IReleaseAnnouncementDraft[];
}

let memoryDb: DatabaseStore = {
  users: [],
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
  emailLogs: [],
  refreshTokens: [],
  emailVerifications: [],
  improvementRequests: [],
  supportConversations: [],
  emailOutbox: [],
  adminAuditLogs: [],
  moneyObligations: [],
  adminDeletionQuotas: [],
  broadcastCampaigns: [],
  releaseDrafts: []
};

let mongoConnected = false;
let mongoError: string | null = null;

// ================= MONGOOSE SCHEMAS & MODELS ================= //

export const UserSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  name: { type: String, required: true },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  role: { type: String, enum: ['admin', 'user'], default: 'user' },
  passwordHash: { type: String, required: true },
  isVerified: { type: Boolean, default: false },
  verificationToken: { type: String },
  verificationOtp: { type: String },
  resetPasswordToken: { type: String },
  resetPasswordOtp: { type: String },
  resetPasswordExpires: { type: Number },
  resetPasswordLastSentAt: { type: Number },
  resetPasswordAttempts: { type: Number, default: 0 },
  accountStatus: { type: String, default: 'active' },
  deletedAt: { type: String },
  deletedByAdminId: { type: String },
  anonymized: { type: Boolean, default: false },
  failedLoginAttempts: { type: Number, default: 0 },
  lockUntil: { type: Number, default: null },
  currency: { type: String, default: 'INR' },
  monthlyBudgetInPaise: { type: Number, default: 4000000 },
  reminderDayOfMonth: { type: Number, default: 25 },
  emailNotificationsEnabled: { type: Boolean, default: true },
  createdAt: { type: String, default: () => new Date().toISOString() }
}, { timestamps: true });

export const BankAccountSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  userId: { type: String, required: true, index: true },
  bankName: { type: String, required: true },
  accountHolderName: { type: String, required: true },
  accountType: { type: String, default: 'Savings' },
  accountNickname: { type: String, required: true },
  accountNumberMasked: { type: String, required: true },
  balanceInPaise: { type: Number, default: 0 },
  openingBalanceInPaise: { type: Number, default: 0 },
  isActive: { type: Boolean, default: true },
  status: { type: String, default: 'Active' },
  notes: { type: String },
  idempotencyKey: { type: String, index: true },
  updatedAt: { type: String },
  createdAt: { type: String, default: () => new Date().toISOString() }
});

export const CashWalletSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  userId: { type: String, required: true, index: true },
  balanceInPaise: { type: Number, default: 0 },
  notes: { type: String },
  updatedAt: { type: String, default: () => new Date().toISOString() }
});

export const CreditCardSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  userId: { type: String, required: true, index: true },
  cardName: { type: String, required: true },
  bankName: { type: String, required: true },
  cardNickname: { type: String, required: true },
  lastFourDigits: { type: String, required: true },
  creditLimitInPaise: { type: Number, required: true },
  outstandingBalanceInPaise: { type: Number, default: 0 },
  availableCreditInPaise: { type: Number, required: true },
  statementDay: { type: Number, default: 15 },
  dueDay: { type: Number, default: 5 },
  billingCycle: { type: String, default: '16th to 15th' },
  notes: { type: String },
  isActive: { type: Boolean, default: true },
  status: { type: String, default: 'Active' },
  lastPaymentDate: { type: String },
  lastPaymentAmountInPaise: { type: Number },
  idempotencyKey: { type: String, index: true },
  updatedAt: { type: String }
});

export const TransactionSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  userId: { type: String, required: true, index: true },
  date: { type: String, required: true },
  type: { type: String, required: true },
  mainCategory: { type: String, required: true },
  subCategory: { type: String, required: true },
  customSubCategory: { type: String },
  amountInPaise: { type: Number, required: true },
  paymentMethod: { type: String, required: true },
  sourceAccountId: { type: String },
  destinationAccountId: { type: String },
  creditCardId: { type: String },
  description: { type: String, required: true },
  notes: { type: String },
  status: { type: String, default: 'Completed' },
  isDeleted: { type: Boolean, default: false },
  idempotencyKey: { type: String, index: true },
  metadata: { type: mongoose.Schema.Types.Mixed },
  updatedAt: { type: String },
  createdAt: { type: String, default: () => new Date().toISOString() }
});
TransactionSchema.index({ userId: 1, date: -1 });
TransactionSchema.index({ userId: 1, type: 1, date: -1 });
TransactionSchema.index({ userId: 1, status: 1, date: -1 });

export const BudgetAllocationSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  userId: { type: String, required: true, index: true },
  monthYear: { type: String, required: true },
  totalBudgetInPaise: { type: Number },
  essentialBudgetInPaise: { type: Number, default: 0 },
  funBudgetInPaise: { type: Number, default: 0 },
  investmentBudgetInPaise: { type: Number, default: 0 },
  emergencyBudgetInPaise: { type: Number, default: 0 },
  savingsBudgetInPaise: { type: Number, default: 0 },
  carryForwardEnabled: { type: Boolean, default: false }
});
BudgetAllocationSchema.index({ userId: 1, monthYear: 1 }, { unique: true });

export const EmergencyFundSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  userId: { type: String, required: true, index: true },
  targetAmountInPaise: { type: Number, default: 0 },
  currentBalanceInPaise: { type: Number, default: 0 },
  updatedAt: { type: String, default: () => new Date().toISOString() }
});

export const SavingsGoalSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  userId: { type: String, required: true, index: true },
  name: { type: String, required: true },
  targetAmountInPaise: { type: Number, required: true },
  savedAmountInPaise: { type: Number, default: 0 },
  targetDate: { type: String, required: true },
  monthlyContributionInPaise: { type: Number, default: 0 },
  notes: { type: String },
  idempotencyKey: { type: String, index: true },
  updatedAt: { type: String }
});

export const InvestmentSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  userId: { type: String, required: true, index: true },
  name: { type: String, required: true },
  type: { type: String, required: true },
  investedAmountInPaise: { type: Number, required: true },
  currentValueInPaise: { type: Number, required: true },
  units: { type: Number },
  buyPriceInPaise: { type: Number },
  currentPriceInPaise: { type: Number },
  investmentDate: { type: String, required: true },
  durationMonths: { type: Number },
  maturityDate: { type: String },
  expectedReturnRate: { type: Number },
  riskLevel: { type: String, default: 'Moderate Risk' },
  notes: { type: String },
  isRecurring: { type: Boolean, default: false },
  frequency: { type: String },
  contributionAmountInPaise: { type: Number },
  contributionDurationMonths: { type: Number },
  holdingDurationMonths: { type: Number },
  paymentDayOfMonth: { type: Number },
  startDate: { type: String },
  contributionEndDate: { type: String },
  defaultPaymentMethod: { type: String },
  defaultSourceAccountId: { type: String },
  defaultCreditCardId: { type: String },
  notificationsEnabled: { type: Boolean },
  reminderDaysBefore: { type: Number },
  lastReminderSentForPeriod: { type: String },
  snoozedUntil: { type: String },
  dismissedPeriods: [{ type: String }],
  contributions: [{ type: mongoose.Schema.Types.Mixed }],
  updatedAt: { type: String }
});

export const FixedDepositSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  userId: { type: String, required: true, index: true },
  bankName: { type: String, required: true },
  fdName: { type: String, required: true },
  principalInPaise: { type: Number, required: true },
  interestRate: { type: Number, required: true },
  compoundingFrequency: { type: String, default: 'Quarterly' },
  startDate: { type: String, required: true },
  maturityDate: { type: String, required: true },
  durationMonths: { type: Number, required: true },
  maturityAmountInPaise: { type: Number, required: true },
  interestEarnedInPaise: { type: Number, required: true },
  calculatedInterestInPaise: { type: Number },
  isProfitCustomized: { type: Boolean, default: false },
  profitType: { type: String, default: 'estimated' },
  notes: { type: String },
  sourceAccountId: { type: String },
  autoRenewal: { type: Boolean, default: false },
  status: { type: String, default: 'Active' },
  remindersSent: [{ type: String }],
  withdrawnAt: { type: String },
  withdrawalType: { type: String },
  withdrawalDestinationType: { type: String },
  withdrawalDestinationAccountId: { type: String },
  withdrawalTransactionId: { type: String },
  earnedInterestAtWithdrawalInPaise: { type: Number },
  penaltyInPaise: { type: Number },
  otherChargesInPaise: { type: Number },
  netWithdrawalAmountInPaise: { type: Number },
  chargesType: { type: String },
  withdrawalProfitType: { type: String },
  withdrawalNotes: { type: String },
  idempotencyKey: { type: String, index: true },
  updatedAt: { type: String }
});

export const NotificationSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  userId: { type: String, required: true, index: true },
  title: { type: String, required: true },
  message: { type: String, required: true },
  type: { type: String, required: true },
  isRead: { type: Boolean, default: false },
  metadata: { type: mongoose.Schema.Types.Mixed },
  createdAt: { type: String, default: () => new Date().toISOString() }
});

export const EmailLogSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  userId: { type: String },
  to: { type: String, required: true },
  subject: { type: String, required: true },
  htmlBody: { type: String, required: true },
  previewText: { type: String, required: true },
  sentAt: { type: String, default: () => new Date().toISOString() },
  status: { type: String, default: 'sent' },
  triggerType: { type: String, required: true },
  metadata: { type: mongoose.Schema.Types.Mixed }
});

export const RefreshTokenSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  userId: { type: String, required: true, index: true },
  tokenHash: { type: String, required: true, index: true },
  expiresAt: { type: String, required: true },
  revoked: { type: Boolean, default: false },
  createdAt: { type: String, default: () => new Date().toISOString() }
});

export const EmailVerificationSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  email: { type: String, required: true, lowercase: true, index: true },
  name: { type: String, required: true },
  passwordHash: { type: String, required: true },
  otpHash: { type: String, required: true },
  purpose: { type: String, default: 'verify' },
  expiresAt: { type: Number, required: true },
  attempts: { type: Number, default: 0 },
  verified: { type: Boolean, default: false },
  lastSentAt: { type: Number, default: Date.now },
  metadata: { type: mongoose.Schema.Types.Mixed },
  createdAt: { type: String, default: () => new Date().toISOString() }
});

export const AdminDeletionQuotaSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  dateKey: { type: String, required: true, unique: true, index: true },
  deletedCount: { type: Number, default: 1 },
  targetUserId: { type: String },
  adminId: { type: String },
  status: { type: String, enum: ['reserved', 'completed'], default: 'reserved' },
  updatedAt: { type: String, default: () => new Date().toISOString() }
}, { timestamps: true });

export const BroadcastCampaignSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  subject: { type: String, required: true },
  bodyText: { type: String, required: true },
  bodyHtml: { type: String, required: true },
  audienceGroup: { type: String, required: true },
  createdByAdminId: { type: String, required: true },
  createdByEmailMasked: { type: String, required: true },
  kind: { type: String, default: 'broadcast' },
  releaseDraftId: { type: String },
  status: { type: String, default: 'queued' },
  counts: { type: mongoose.Schema.Types.Mixed, required: true },
  deliveries: [{ type: mongoose.Schema.Types.Mixed }],
  createdAt: { type: String, default: () => new Date().toISOString(), index: true },
  updatedAt: { type: String, default: () => new Date().toISOString() }
}, { timestamps: true });

export const ReleaseDraftSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  platform: { type: String, enum: ['android', 'web'], required: true },
  version: { type: String, required: true },
  releaseKey: { type: String, required: true, unique: true, index: true },
  releaseDate: { type: String, required: true },
  releaseNotes: [{ type: String }],
  updateInstructions: { type: String, required: true },
  subject: { type: String, required: true },
  bodyText: { type: String, required: true },
  bodyHtml: { type: String, required: true },
  status: { type: String, default: 'pending_approval' },
  campaignId: { type: String },
  approvedByAdminId: { type: String },
  approvedAt: { type: String },
  createdAt: { type: String, default: () => new Date().toISOString(), index: true },
  updatedAt: { type: String, default: () => new Date().toISOString() }
}, { timestamps: true });

export const MoneyObligationSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  userId: { type: String, required: true, index: true },
  type: { type: String, enum: ['borrow', 'lend', 'refundable_deposit'], required: true },
  counterpartyName: { type: String, required: true },
  amountInPaise: { type: Number, required: true },
  settledAmountInPaise: { type: Number, default: 0 },
  outstandingAmountInPaise: { type: Number, required: true },
  date: { type: String, required: true },
  dueDate: { type: String },
  description: { type: String, required: true },
  notes: { type: String },
  status: { type: String, default: 'Pending' },
  reminderEnabled: { type: Boolean, default: true },
  reminderDaysBefore: { type: Number, default: 3 },
  lastReminderSentDateKey: { type: String },
  paymentMethod: { type: String },
  accountId: { type: String },
  linkedTransactionId: { type: String },
  settlements: [{ type: mongoose.Schema.Types.Mixed }],
  idempotencyKey: { type: String, index: true },
  isDeleted: { type: Boolean, default: false },
  createdAt: { type: String, default: () => new Date().toISOString() },
  updatedAt: { type: String, default: () => new Date().toISOString() }
}, { timestamps: true });

export const AdminDeletionQuotaModel =
  mongoose.models.AdminDeletionQuota || mongoose.model('AdminDeletionQuota', AdminDeletionQuotaSchema);
export const BroadcastCampaignModel =
  mongoose.models.BroadcastCampaign || mongoose.model('BroadcastCampaign', BroadcastCampaignSchema);
export const ReleaseDraftModel =
  mongoose.models.ReleaseDraft || mongoose.model('ReleaseDraft', ReleaseDraftSchema);
export const MoneyObligationModel =
  mongoose.models.MoneyObligation || mongoose.model('MoneyObligation', MoneyObligationSchema);

export const UserModel = mongoose.models.User || mongoose.model('User', UserSchema);
export const RefreshTokenModel = mongoose.models.RefreshToken || mongoose.model('RefreshToken', RefreshTokenSchema);
export const EmailVerificationModel = mongoose.models.EmailVerification || mongoose.model('EmailVerification', EmailVerificationSchema);
export const BankAccountModel = mongoose.models.BankAccount || mongoose.model('BankAccount', BankAccountSchema);
export const CashWalletModel = mongoose.models.CashWallet || mongoose.model('CashWallet', CashWalletSchema);
export const CreditCardModel = mongoose.models.CreditCard || mongoose.model('CreditCard', CreditCardSchema);
export const TransactionModel = mongoose.models.Transaction || mongoose.model('Transaction', TransactionSchema);
export const BudgetAllocationModel = mongoose.models.BudgetAllocation || mongoose.model('BudgetAllocation', BudgetAllocationSchema);
export const EmergencyFundModel = mongoose.models.EmergencyFund || mongoose.model('EmergencyFund', EmergencyFundSchema);
export const SavingsGoalModel = mongoose.models.SavingsGoal || mongoose.model('SavingsGoal', SavingsGoalSchema);
export const InvestmentModel = mongoose.models.Investment || mongoose.model('Investment', InvestmentSchema);
export const FixedDepositModel = mongoose.models.FixedDeposit || mongoose.model('FixedDeposit', FixedDepositSchema);
export const NotificationModel = mongoose.models.Notification || mongoose.model('Notification', NotificationSchema);
export const EmailLogModel = mongoose.models.EmailLog || mongoose.model('EmailLog', EmailLogSchema);

export const MigrationSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  name: { type: String, required: true },
  version: { type: Number, required: true, unique: true },
  status: { type: String, enum: ['pending', 'running', 'completed', 'failed'], default: 'pending' },
  executedAt: { type: String },
  details: { type: mongoose.Schema.Types.Mixed },
  error: { type: String }
}, { timestamps: true });

export const MigrationModel = mongoose.models.Migration || mongoose.model('Migration', MigrationSchema);

export const AuditBudgetSnapshotSchema = new mongoose.Schema({
  originalId: { type: String, required: true },
  originalUserId: { type: String, required: true },
  monthYear: { type: String, required: true },
  fullDocument: { type: mongoose.Schema.Types.Mixed, required: true },
  archivedAt: { type: String, default: () => new Date().toISOString() },
  reason: { type: String, default: 'pre_deduplication_audit_archive' }
}, { timestamps: true });

export const AuditBudgetSnapshotModel = mongoose.models.AuditBudgetSnapshot || mongoose.model('AuditBudgetSnapshot', AuditBudgetSnapshotSchema);

export const ImprovementRequestSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  requestNumber: { type: String, required: true, index: true },
  userId: { type: String, required: true, index: true },
  userDisplayName: { type: String, required: true },
  title: { type: String, required: true },
  description: { type: String, required: true },
  originalMessage: { type: String, required: true },
  category: {
    type: String,
    enum: ['feature_request', 'ui_ux', 'missing_functionality', 'bug', 'performance', 'android', 'security', 'calculation', 'other'],
    default: 'other',
    index: true
  },
  priority: {
    type: String,
    enum: ['low', 'medium', 'high', 'critical'],
    default: 'medium',
    index: true
  },
  affectedModule: { type: String, required: true },
  source: { type: String, enum: ['web', 'android'], default: 'web' },
  status: {
    type: String,
    enum: ['new', 'under_review', 'planned', 'in_progress', 'completed', 'rejected'],
    default: 'new',
    index: true
  },
  adminNotes: { type: String, default: '' },
  adminResponse: { type: String, default: '' },
  supporterCount: { type: Number, default: 1 },
  supporterUserIds: [{ type: String }],
  duplicateOfId: { type: String, default: null },
  additionalDetails: [{ type: mongoose.Schema.Types.Mixed }],
  auditTrail: [{ type: mongoose.Schema.Types.Mixed }],
  encryptionKeyId: { type: String },
  encryptionVersion: { type: Number },
  createdAt: { type: String, default: () => new Date().toISOString() },
  updatedAt: { type: String, default: () => new Date().toISOString() }
}, { timestamps: true });

export const SupportConversationSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  userId: { type: String, required: true, unique: true, index: true },
  messages: [{ type: mongoose.Schema.Types.Mixed }],
  expiresAt: { type: String, required: true, index: true },
  encryptionKeyId: { type: String },
  encryptionVersion: { type: Number },
  createdAt: { type: String, default: () => new Date().toISOString() },
  updatedAt: { type: String, default: () => new Date().toISOString() }
}, { timestamps: true });

export const EmailOutboxSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  eventKey: { type: String, required: true, unique: true, index: true },
  recipientMasked: { type: String, required: true },
  subject: { type: String, required: true },
  provider: { type: String, enum: ['gmail', 'brevo'], required: true },
  status: { type: String, enum: ['sent', 'failed'], required: true },
  messageId: { type: String },
  error: { type: String },
  createdAt: { type: String, default: () => new Date().toISOString() }
}, { timestamps: true });

export const ImprovementRequestModel =
  mongoose.models.ImprovementRequest || mongoose.model('ImprovementRequest', ImprovementRequestSchema);
export const SupportConversationModel =
  mongoose.models.SupportConversation || mongoose.model('SupportConversation', SupportConversationSchema);
export const EmailOutboxModel =
  mongoose.models.EmailOutbox || mongoose.model('EmailOutbox', EmailOutboxSchema);

export const AdminAuditLogSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  actorId: { type: String, required: true, index: true },
  actorEmailMasked: { type: String, required: true },
  action: { type: String, required: true, index: true },
  targetType: { type: String, required: true },
  targetId: { type: String },
  status: { type: String, enum: ['success', 'denied', 'error'], required: true },
  summary: { type: String, required: true },
  createdAt: { type: String, default: () => new Date().toISOString(), index: true }
}, { timestamps: true });

export const AdminAuditLogModel =
  mongoose.models.AdminAuditLog || mongoose.model('AdminAuditLog', AdminAuditLogSchema);

export function inspectMongoUriSecurity(uri?: string) {
  const raw = (uri || '').trim();
  if (!raw) {
    return {
      configured: false,
      scheme: 'none' as const,
      isSrv: false,
      isLocalhost: false,
      tlsRequired: false,
      hasInsecureTlsFlags: false,
    };
  }
  const lower = raw.toLowerCase();
  const isSrv = lower.startsWith('mongodb+srv://');
  const isLocalhost = /@(?:localhost|127\.0\.0\.1)(?::|\/|$)/i.test(raw);
  const hasInsecureTlsFlags = /(?:tlsallowinvalidcertificates|tlsinsecure|sslvalidate=false)=true/i.test(lower);
  const tlsExplicitTrue = /(?:tls|ssl)=true/i.test(lower) || isSrv;
  return {
    configured: true,
    scheme: isSrv ? ('mongodb+srv' as const) : ('mongodb' as const),
    isSrv,
    isLocalhost,
    tlsRequired: tlsExplicitTrue || !isLocalhost,
    hasInsecureTlsFlags,
  };
}

export function getMongoStatus() {
  const uriInfo = inspectMongoUriSecurity(process.env.MONGODB_URI);
  return {
    connected: mongoConnected,
    connectionState: mongoose.connection.readyState,
    error: mongoError ? sanitizeApplicationLog(mongoError) : null,
    tlsEnforced: uriInfo.configured ? uriInfo.tlsRequired && !uriInfo.hasInsecureTlsFlags : false,
    activeUri: process.env.MONGODB_URI ? 'Configured (MongoDB Atlas)' : 'Not set (Using internal resilient store)'
  };
}

export async function auditDatabaseSecurity() {
  const uriInfo = inspectMongoUriSecurity(process.env.MONGODB_URI);
  const supportKeyStatus = isSupportEncryptionConfigured();
  const backupKeyStatus = isBackupEncryptionConfigured();
  const jwtSecretConfigured = Boolean(process.env.JWT_SECRET && process.env.JWT_SECRET.trim().length >= 32);

  let serverTlsState: string = 'not_connected';
  if (mongoConnected && mongoose.connection.readyState === 1 && mongoose.connection.db) {
    try {
      const connStatus: any = await mongoose.connection.db.admin().command({ connectionStatus: 1 }).catch(() => null);
      serverTlsState = connStatus?.authInfo ? 'connected_tls_verified' : 'connected';
    } catch {
      serverTlsState = 'connected_status_restricted';
    }
  }

  return {
    timestamp: new Date().toISOString(),
    nodeEnv: process.env.NODE_ENV || 'development',
    mongoConnected,
    uriConfigured: uriInfo.configured,
    uriScheme: uriInfo.scheme,
    tlsEnforcedOnConnect: uriInfo.configured && uriInfo.tlsRequired && !uriInfo.hasInsecureTlsFlags,
    hasInsecureTlsQueryFlags: uriInfo.hasInsecureTlsFlags,
    serverTlsVerification: serverTlsState,
    atlasEncryptionAtRestVerified: false,
    atlasAuditNote:
      'MongoDB Atlas storage encryption at rest, IAM/DB least-privilege roles, and Atlas Continuous Snapshots must be verified directly in the MongoDB Atlas console/API with admin credentials.',
    supportEncryptionConfigured: supportKeyStatus.configured,
    supportActiveKeyId: supportKeyStatus.activeKeyId || null,
    supportAvailableKeyIds: supportKeyStatus.availableKeyIds,
    backupEncryptionConfigured: backupKeyStatus.configured,
    backupActiveKeyId: backupKeyStatus.activeKeyId || null,
    strongJwtSecretConfigured: jwtSecretConfigured,
  };
}

export async function initDatabase() {
  try {
    const inTest = isRecognizedTestRuntime();
    const mongoUriConfigured = !inTest && hasConfiguredMongoUri(process.env);
    const dataDir = resolveDataDir();
    const dataFile = resolveDataFile();

    // Local-only mode (or isolated test store): load JSON file store.
    // Authoritative production/cloud MongoDB mode must NEVER hydrate or fall back to local db.json.
    if (!mongoUriConfigured) {
      if (!fs.existsSync(dataDir)) {
        fs.mkdirSync(dataDir, { recursive: true });
      }

      if (fs.existsSync(dataFile)) {
        try {
          const raw = fs.readFileSync(dataFile, 'utf-8');
          const parsed = JSON.parse(raw);
          memoryDb = {
            users: parsed.users || [],
            bankAccounts: parsed.bankAccounts || [],
            cashWallets: parsed.cashWallets || [],
            creditCards: parsed.creditCards || [],
            transactions: parsed.transactions || [],
            budgetAllocations: parsed.budgetAllocations || [],
            investments: parsed.investments || [],
            fixedDeposits: parsed.fixedDeposits || [],
            emergencyFunds: parsed.emergencyFunds || [],
            savingsGoals: parsed.savingsGoals || [],
            notifications: parsed.notifications || [],
            emailLogs: parsed.emailLogs || [],
            refreshTokens: parsed.refreshTokens || [],
            emailVerifications: parsed.emailVerifications || [],
            improvementRequests: parsed.improvementRequests || [],
            supportConversations: parsed.supportConversations || [],
            emailOutbox: parsed.emailOutbox || [],
            adminAuditLogs: parsed.adminAuditLogs || [],
            migrations: parsed.migrations || []
          };
        } catch (err) {
          console.warn('Could not parse existing db.json, initializing fresh store:', err);
        }
      }
    }

    // Try MongoDB connection (test runtimes can never connect to production MONGODB_URI)
    if (isRecognizedTestRuntime()) {
      const testMongoCfg = validateIsolatedTestMongoConfig(process.env);
      if (!testMongoCfg.allowed || !testMongoCfg.uri) {
        mongoConnected = false;
        mongoError = testMongoCfg.reason;
        if (process.env.MONGODB_URI?.trim().startsWith('mongodb') || process.env.FINPULSE_ALLOW_MONGO_IN_TEST === 'true') {
          console.warn(`[DB Isolation Guard] ${testMongoCfg.reason}`);
        }
      } else {
        try {
          const uriSecurity = inspectMongoUriSecurity(testMongoCfg.uri);
          if (uriSecurity.hasInsecureTlsFlags) {
            throw new Error('Refusing insecure MongoDB URI (tlsAllowInvalidCertificates/tlsInsecure detected).');
          }
          console.log(`Connecting to isolated test MongoDB database (${testMongoCfg.dbName})...`);
          await mongoose.connect(testMongoCfg.uri, {
            serverSelectionTimeoutMS: 5000,
            dbName: testMongoCfg.dbName,
            ...(uriSecurity.tlsRequired ? { tls: true } : {})
          });
          mongoConnected = true;
          mongoError = null;
        } catch (err: any) {
          mongoConnected = false;
          mongoError = err.message || 'Connection timeout';
          console.warn('Isolated test MongoDB connection failed:', sanitizeApplicationLog(mongoError));
        }
      }
    } else {
      const mongoUri = process.env.MONGODB_URI;
      if (mongoUri && mongoUri.startsWith('mongodb')) {
        if (!mongoose.connection.listenerCount('reconnected')) {
          mongoose.connection.on('reconnected', () => {
            mongoConnected = true;
            mongoError = null;
          });
          mongoose.connection.on('connected', () => {
            mongoConnected = true;
            mongoError = null;
          });
          mongoose.connection.on('disconnected', () => {
            mongoConnected = false;
          });
        }
        try {
          const uriSecurity = inspectMongoUriSecurity(mongoUri);
          if (uriSecurity.hasInsecureTlsFlags) {
            throw new Error('Refusing insecure MongoDB URI (tlsAllowInvalidCertificates/tlsInsecure detected).');
          }
          console.log('Connecting to MongoDB Atlas with TLS verification...');
          await mongoose.connect(mongoUri, {
            serverSelectionTimeoutMS: 5000,
            dbName: process.env.MONGODB_DB_NAME || undefined,
            ...(uriSecurity.tlsRequired ? { tls: true } : {})
          });
          mongoConnected = true;
          mongoError = null;
          const activeDb = mongoose.connection.db?.databaseName || mongoose.connection.name || 'default';
          console.log(`Successfully connected to MongoDB Atlas! Active database: ${activeDb}`);
        } catch (err: any) {
          mongoConnected = false;
          mongoError = err.message || 'Connection timeout';
          console.warn(
            '[DB] Authoritative MongoDB connection failed or timed out. Financial operations will fail closed with HTTP 503 until MongoDB reconnects:',
            sanitizeApplicationLog(mongoError)
          );
          return;
        }
      }
    }

    // Run safe idempotent migration ONCE (handles backup, deduplication, and canonical ownership)
    await runIdempotentMigrations();

    // Always deduplicate transactions in memory by id (protects against duplicate entries in db.json)
    if (memoryDb.transactions && memoryDb.transactions.length > 0) {
      const seenTxIds = new Set<string>();
      memoryDb.transactions = memoryDb.transactions.filter(t => {
        if (!t?.id) return true;
        if (seenTxIds.has(t.id)) return false;
        seenTxIds.add(t.id);
        return true;
      });
    }

    // Never overwrite or seed demo data in production; guard dev test resets explicitly
    if (process.env.NODE_ENV !== 'production') {
      if ((!memoryDb.users || memoryDb.users.length === 0) && process.env.ALLOW_DEV_DEMO_SEED === 'true') {
        await seedDemoUserAndScenarios();
      } else if (process.env.ALLOW_DEV_TEST_ACCOUNT_RESET === 'true') {
        const aaravUser = memoryDb.users.find(u => u.email.toLowerCase() === 'aarav@test.local');
        if (aaravUser) {
          aaravUser.passwordHash = await bcrypt.hash('TestPassword@123', 10);
          aaravUser.failedLoginAttempts = 0;
          aaravUser.lockUntil = null;
          aaravUser.isVerified = true;
        }
        saveDatabase();
      }
    }
  } catch (err) {
    console.error('Database initialization error:', err);
    if (err instanceof CriticalMigrationError || err instanceof TestIsolationError) {
      throw err;
    }
  }
}

export function saveDatabase() {
  try {
    // Authoritative MongoDB mode must never use local db.json as a fallback store.
    if (isAuthoritativeMongoMode()) {
      return;
    }
    const targetFile = resolveDataFile();
    const inTest = isRecognizedTestRuntime();
    if (inTest && !diskPersistenceEnabled) {
      diskPersistenceHook?.(targetFile);
      return;
    }

    if (
      inTest &&
      path.resolve(targetFile) === path.resolve(DEFAULT_DATA_FILE) &&
      process.env.FINPULSE_ALLOW_REAL_DB_WRITE_IN_TEST !== 'true'
    ) {
      blockedRealDbWriteCount += 1;
      console.warn('[DB Test Guard] Blocked test write to default .data/db.json; configure isolated FINPULSE_DATA_DIR or mock persistence.');
      return;
    }

    const dataDir = path.dirname(targetFile);
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    if (inTest) diskPersistenceHook?.(targetFile);
    fs.writeFileSync(targetFile, JSON.stringify(memoryDb, null, 2), 'utf-8');
  } catch (err) {
    console.error('Failed to write db.json:', err);
  }
}

export function getDb(): DatabaseStore {
  if (!memoryDb.emailVerifications) memoryDb.emailVerifications = [];
  if (!memoryDb.refreshTokens) memoryDb.refreshTokens = [];
  if (!memoryDb.improvementRequests) memoryDb.improvementRequests = [];
  if (!memoryDb.supportConversations) memoryDb.supportConversations = [];
  if (!memoryDb.emailOutbox) memoryDb.emailOutbox = [];
  if (!memoryDb.adminAuditLogs) memoryDb.adminAuditLogs = [];
  if (!memoryDb.moneyObligations) memoryDb.moneyObligations = [];
  if (!memoryDb.adminDeletionQuotas) memoryDb.adminDeletionQuotas = [];
  if (!memoryDb.broadcastCampaigns) memoryDb.broadcastCampaigns = [];
  if (!memoryDb.releaseDrafts) memoryDb.releaseDrafts = [];
  return memoryDb;
}

// ================= ATLAS & RESILIENT PERSISTENCE HELPERS ================= //

export function getEffectiveUserId(userId?: string, userEmail?: string): string {
  if (!userId && !userEmail) return '';
  const cleanEmail = (userEmail || '').trim().toLowerCase();

  const canonicalRajesh = (memoryDb.users || []).find(u =>
    u.email.toLowerCase() === 'rjrajeshpal30062003@gmail.com' ||
    u.id === 'user-1794473436793-0d16c1' ||
    u.email.toLowerCase() === 'rjrajeshpal30@gmail.com'
  );
  const canonicalRajeshId = canonicalRajesh ? canonicalRajesh.id : 'user-1794473436793-0d16c1';

  if (
    userId === 'user-1794473436793-0d16c1' ||
    userId === 'user-rjrajeshpal30' ||
    userId === 'demo-user-id' ||
    cleanEmail === 'rjrajeshpal30062003@gmail.com' ||
    cleanEmail === 'rjrajeshpal30@gmail.com'
  ) {
    return canonicalRajeshId;
  }
  return userId || '';
}

export function isOwner(itemUserId?: string, authUserId?: string): boolean {
  if (!itemUserId || !authUserId) return false;
  if (itemUserId === authUserId) return true;
  return getEffectiveUserId(itemUserId) === getEffectiveUserId(authUserId);
}

export function getOwnerFilter(userId: string): any {
  const canonical = getEffectiveUserId(userId);
  if (canonical === 'user-1794473436793-0d16c1') {
    return { $in: ['user-1794473436793-0d16c1', 'user-rjrajeshpal30', 'demo-user-id'] };
  }
  return userId;
}

export function stripMongoDoc<T>(doc: any): T {
  if (!doc) return doc;
  const { _id, __v, ...rest } = doc;
  return rest as T;
}

function hasConfiguredMongoUri(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = (env.MONGODB_URI || '').trim();
  return Boolean(raw && raw.startsWith('mongodb'));
}

export function isAuthoritativeMongoMode(): boolean {
  if (mongoConnected) return true;
  if (isRecognizedTestRuntime()) {
    return authoritativeMongoOverrideForTest === true;
  }
  return hasConfiguredMongoUri(process.env);
}

export function isAuthoritativeMongoReady(): boolean {
  return isAuthoritativeMongoMode() && isMongoReadyForAuthoritativeOps();
}

export function assertAuthoritativeDatabaseReady(operation = 'financial operation'): void {
  if (isAuthoritativeMongoMode() && !isMongoReadyForAuthoritativeOps()) {
    throw new DatabaseUnavailableError(
      `Authoritative database is unavailable for ${operation}. Please try again later.`
    );
  }
}

async function executeAuthoritativeMongo<T>(
  operation: string,
  fn: (harness: MongoTestHarness | null) => Promise<T>
): Promise<T> {
  assertAuthoritativeDatabaseReady(operation);
  const harness = getActiveMongoTestHarness();
  try {
    return await fn(harness);
  } catch (err) {
    if (err instanceof DatabaseUnavailableError || err instanceof FinancialValidationError) {
      throw err;
    }
    console.error(`[DB] Authoritative MongoDB ${operation} failed:`, sanitizeApplicationLog(err));
    throw new DatabaseUnavailableError(
      `Authoritative database operation failed (${operation}). Please try again later.`
    );
  }
}

function mapAtlasUserDoc(doc: any): IUser {
  const lockEval = evaluateLockUntil(doc.lockUntil);
  return {
    id: doc.id,
    name: doc.name,
    email: doc.email,
    // Preserve actual database role verbatim so unexpected values never coerce to undefined.
    role: 'role' in doc ? doc.role : undefined,
    passwordHash: doc.passwordHash,
    isVerified: Boolean(doc.isVerified),
    verificationToken: doc.verificationToken,
    verificationOtp: doc.verificationOtp,
    resetPasswordToken: doc.resetPasswordToken,
    resetPasswordOtp: doc.resetPasswordOtp,
    resetPasswordExpires: doc.resetPasswordExpires,
    resetPasswordLastSentAt: doc.resetPasswordLastSentAt,
    resetPasswordAttempts: doc.resetPasswordAttempts ?? 0,
    accountStatus: doc.accountStatus || 'active',
    failedLoginAttempts: doc.failedLoginAttempts ?? 0,
    // Normalize valid lockUntil representations while retaining invalid non-null values so callers fail closed.
    lockUntil: lockEval.isValid ? lockEval.timestampMs : doc.lockUntil,
    currency: doc.currency || 'INR',
    monthlyBudgetInPaise: doc.monthlyBudgetInPaise || 4000000,
    reminderDayOfMonth: doc.reminderDayOfMonth || 25,
    emailNotificationsEnabled: doc.emailNotificationsEnabled !== false,
    createdAt: doc.createdAt
  };
}

function syncUserToMemoryCache(mappedUser: IUser): void {
  const existingIdx = memoryDb.users.findIndex(u => u.id === mappedUser.id);
  if (existingIdx >= 0) {
    memoryDb.users[existingIdx] = mappedUser;
  } else {
    memoryDb.users.push(mappedUser);
  }
}

export async function findUserByEmail(email: string): Promise<IUser | null> {
  const cleanEmail = email.trim().toLowerCase();
  const isRajesh = cleanEmail === 'rjrajeshpal30062003@gmail.com' || cleanEmail === 'rjrajeshpal30@gmail.com';

  // 1. Authoritative MongoDB Atlas mode: fail closed whenever disconnected or query fails (no stale memory/disk fallback)
  if (isAuthoritativeMongoMode()) {
    if (!isMongoReadyForAuthoritativeOps()) {
      throw new DatabaseUnavailableError(
        'Authoritative MongoDB user database is disconnected or unavailable.'
      );
    }

    const harness = getActiveMongoTestHarness();
    if (harness?.findUserByExactEmail || harness?.financialStore?.users) {
      try {
        if (harness.financialStore?.users) {
          await harness.financialStore.onRead?.('users');
          const found = isRajesh
            ? harness.financialStore.users.find(u =>
                u.email.toLowerCase() === 'rjrajeshpal30062003@gmail.com' ||
                u.id === 'user-rjrajeshpal30' ||
                u.id === 'user-1794473436793-0d16c1' ||
                u.email.toLowerCase() === 'rjrajeshpal30@gmail.com'
              )
            : harness.financialStore.users.find(u => u.email.toLowerCase() === cleanEmail);
          return found ? { ...found } : null;
        }
        const doc = await harness.findUserByExactEmail!(cleanEmail);
        return doc ? { ...doc } : null;
      } catch (err) {
        if (err instanceof DatabaseUnavailableError) throw err;
        throw new DatabaseUnavailableError('Authoritative MongoDB user lookup failed.');
      }
    }

    let doc: any = null;
    try {
      if (isRajesh) {
        doc = await UserModel.findOne({
          $or: [
            { email: 'rjrajeshpal30062003@gmail.com' },
            { id: 'user-rjrajeshpal30' },
            { id: 'user-1794473436793-0d16c1' },
            { email: 'rjrajeshpal30@gmail.com' }
          ]
        }).lean();
      } else {
        doc = await UserModel.findOne({ email: cleanEmail }).lean();
      }
    } catch (err) {
      console.error('[Security] Authoritative Atlas findUserByEmail lookup error:', err);
      throw new DatabaseUnavailableError('Authoritative MongoDB user lookup failed.');
    }

    if (!doc) {
      return null;
    }

    return mapAtlasUserDoc(doc);
  }

  // 2. Local-only resilient store lookup (only when MongoDB is not configured and never previously connected)
  let found = isRajesh
    ? memoryDb.users.find(u =>
        u.email.toLowerCase() === 'rjrajeshpal30062003@gmail.com' ||
        u.id === 'user-rjrajeshpal30' ||
        u.id === 'user-1794473436793-0d16c1' ||
        u.email.toLowerCase() === 'rjrajeshpal30@gmail.com'
      )
    : memoryDb.users.find(u => u.email.toLowerCase() === cleanEmail);

  const activeDataFile = resolveDataFile();
  const inTest = isRecognizedTestRuntime();
  const canReadDiskLookup =
    (!inTest || diskPersistenceEnabled) &&
    (!inTest || path.resolve(activeDataFile) !== path.resolve(DEFAULT_DATA_FILE));

  if (!found && canReadDiskLookup && fs.existsSync(activeDataFile)) {
    try {
      const raw = JSON.parse(fs.readFileSync(activeDataFile, 'utf8'));
      const list = raw.users || [];
      found = isRajesh
        ? list.find((u: any) =>
            u.email.toLowerCase() === 'rjrajeshpal30062003@gmail.com' ||
            u.id === 'user-rjrajeshpal30' ||
            u.id === 'user-1794473436793-0d16c1' ||
            u.email.toLowerCase() === 'rjrajeshpal30@gmail.com'
          )
        : list.find((u: any) => u.email.toLowerCase() === cleanEmail);

      if (found) {
        memoryDb.users.push(found);
      }
    } catch {}
  }
  return found || null;
}

export async function findUserById(
  id: string,
  options?: { strictExact?: boolean }
): Promise<IUser | null> {
  const strictExact = Boolean(options?.strictExact);
  const effectiveId = strictExact ? id : getEffectiveUserId(id);

  // 1. Authoritative MongoDB Atlas mode: fail closed whenever disconnected or query fails (no stale memory/disk fallback)
  if (isAuthoritativeMongoMode()) {
    if (!isMongoReadyForAuthoritativeOps()) {
      throw new DatabaseUnavailableError(
        'Authoritative MongoDB user database is disconnected or unavailable.'
      );
    }

    const harness = getActiveMongoTestHarness();
    if (harness?.findUserById || harness?.financialStore?.users) {
      try {
        const lookup = harness.findUserById
          ? harness.findUserById
          : async (uid: string) => {
              await harness.financialStore!.onRead?.('users');
              const match = harness.financialStore!.users!.find((u) => u.id === uid);
              return match ? { ...match } : null;
            };
        const doc = await lookup(effectiveId);
        if (doc) return doc;
        if (!strictExact && effectiveId !== id) {
          const origDoc = await lookup(id);
          if (origDoc) return origDoc;
        }
        return null;
      } catch (err) {
        if (err instanceof DatabaseUnavailableError) throw err;
        throw new DatabaseUnavailableError('Authoritative MongoDB user lookup failed.');
      }
    }

    try {
      const doc: any = await UserModel.findOne({ id: effectiveId }).lean();
      if (doc) {
        return mapAtlasUserDoc(doc);
      }
      if (!strictExact && effectiveId !== id) {
        const origDoc: any = await UserModel.findOne({ id }).lean();
        if (origDoc) {
          return mapAtlasUserDoc(origDoc);
        }
      }
      return null;
    } catch (err) {
      console.error('[Security] Authoritative Atlas findUserById lookup error:', err);
      throw new DatabaseUnavailableError('Authoritative MongoDB user lookup failed.');
    }
  }

  // 2. Local-only resilient store lookup (only when MongoDB is not configured and never previously connected)
  if (strictExact) {
    return memoryDb.users.find(u => u.id === id) || null;
  }
  return memoryDb.users.find(u => u.id === effectiveId) || memoryDb.users.find(u => u.id === id) || null;
}

async function findUserByExactNormalizedEmail(cleanEmail: string): Promise<IUser | null> {
  if (isAuthoritativeMongoMode()) {
    if (!isMongoReadyForAuthoritativeOps()) {
      throw new DatabaseUnavailableError(
        'Authoritative MongoDB user database is disconnected or unavailable.'
      );
    }
    const harness = getActiveMongoTestHarness();
    if (harness?.findUserByExactEmail) {
      try {
        return await harness.findUserByExactEmail(cleanEmail);
      } catch (err) {
        if (err instanceof DatabaseUnavailableError) throw err;
        throw new DatabaseUnavailableError('Authoritative MongoDB user lookup failed.');
      }
    }
    try {
      const doc: any = await UserModel.findOne({ email: cleanEmail }).lean();
      if (!doc) return null;
      const mapped = mapAtlasUserDoc(doc);
      syncUserToMemoryCache(mapped);
      return mapped;
    } catch (err) {
      console.error('[Security] Authoritative Atlas findUserByExactNormalizedEmail lookup error:', err);
      throw new DatabaseUnavailableError('Authoritative MongoDB user lookup failed.');
    }
  }

  let found = memoryDb.users.find(u => u.email.toLowerCase() === cleanEmail);
  const activeDataFile = resolveDataFile();
  const inTest = isRecognizedTestRuntime();
  const canReadDiskLookup =
    (!inTest || diskPersistenceEnabled) &&
    (!inTest || path.resolve(activeDataFile) !== path.resolve(DEFAULT_DATA_FILE));

  if (!found && canReadDiskLookup && fs.existsSync(activeDataFile)) {
    try {
      const raw = JSON.parse(fs.readFileSync(activeDataFile, 'utf8'));
      const list = raw.users || [];
      found = list.find((u: any) => String(u.email || '').toLowerCase().trim() === cleanEmail);
      if (found) {
        memoryDb.users.push(found);
      }
    } catch {}
  }
  return found || null;
}

function maskEmailForAudit(email: string): string {
  const parts = String(email || '').trim().split('@');
  if (parts.length !== 2 || !parts[0]) return 'redacted';
  const local = parts[0];
  return `${local[0]}***@${parts[1]}`;
}

function isUnsupportedTransactionError(err: any): boolean {
  const msg = String(err?.message || '');
  return (
    err?.code === 20 ||
    err?.codeName === 'IllegalOperation' ||
    /transaction numbers are only allowed|replica set|does not support transactions/i.test(msg)
  );
}

function createDefaultAdminProvisionDriver(): AdminProvisionDriver {
  return {
    async runTransaction<T>(
      fn: (tx: {
        findUserByExactEmail: (cleanEmail: string) => Promise<IUser | null>;
        promoteUserRoleToAdmin: (userId: string) => Promise<IUser | null>;
        insertAuditLog: (entry: IAdminAuditLog) => Promise<void>;
      }) => Promise<T>
    ): Promise<T> {
      const session = await mongoose.startSession();
      try {
        session.startTransaction();
        const result = await fn({
          findUserByExactEmail: async (cleanEmail: string) => {
            const doc: any = await UserModel.findOne({ email: cleanEmail }, null, { session }).lean();
            return doc ? mapAtlasUserDoc(doc) : null;
          },
          promoteUserRoleToAdmin: async (userId: string) => {
            const updated: any = await UserModel.findOneAndUpdate(
              { id: userId, role: { $ne: 'admin' } },
              { $set: { role: 'admin' } },
              { session, upsert: false, returnDocument: 'after' }
            ).lean();
            return updated ? mapAtlasUserDoc(updated) : null;
          },
          insertAuditLog: async (entry: IAdminAuditLog) => {
            await AdminAuditLogModel.create([entry], { session });
          },
        });
        await session.commitTransaction();
        return result;
      } catch (err) {
        await session.abortTransaction().catch(() => {});
        throw err;
      } finally {
        await session.endSession().catch(() => {});
      }
    },
  };
}

/**
 * Explicit operator-only helper to promote an already-registered, verified, active account to role='admin'.
 * Never invoked automatically at startup or migration, never creates users or default passwords,
 * uses strict exact normalized email lookup, re-reads inside a MongoDB transaction, returns a no-op if already admin,
 * and fails closed if transactions or audit writes fail.
 */
export async function provisionVerifiedAdminRole(
  email: string,
  options?: { operatorContext?: string }
): Promise<IUser> {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail) {
    throw new Error('Administrator email is required for explicit role provisioning.');
  }

  const operatorSource = (options?.operatorContext || '').trim() || 'manual_operator_helper';

  if (isAuthoritativeMongoMode()) {
    if (!isMongoReadyForAuthoritativeOps()) {
      throw new DatabaseUnavailableError(
        'Authoritative MongoDB user database is unavailable during admin provisioning.'
      );
    }

    const harness = getActiveMongoTestHarness();
    const driver = harness?.adminDriver || createDefaultAdminProvisionDriver();

    let txOutcome: {
      user: IUser;
      auditEntry: IAdminAuditLog | null;
      alreadyAdmin: boolean;
    };

    try {
      txOutcome = await driver.runTransaction(async (tx) => {
        const currentUser = await tx.findUserByExactEmail(cleanEmail);
        if (!currentUser) {
          throw new Error(
            `Cannot provision admin role: no user found for ${cleanEmail}. Register and verify the account first.`
          );
        }
        if (currentUser.isVerified !== true) {
          throw new Error(
            `Cannot provision admin role: account ${cleanEmail} must verify email before elevation.`
          );
        }
        if (
          currentUser.accountStatus === 'locked' ||
          currentUser.accountStatus === 'suspended' ||
          evaluateLockUntil(currentUser.lockUntil).isLocked
        ) {
          throw new Error(`Cannot provision admin role: account ${cleanEmail} is locked or suspended.`);
        }
        if (currentUser.role === 'admin') {
          return { user: currentUser, auditEntry: null, alreadyAdmin: true };
        }

        const previousRole = currentUser.role;
        const nowIso = new Date().toISOString();
        const auditEntry: IAdminAuditLog = {
          id: `audit-admin-prov-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
          actorId: 'operator:manual-provisioning',
          actorEmailMasked: 'unauthenticated-operator-context',
          action: 'provision_admin_role',
          targetType: 'user',
          targetId: currentUser.id,
          status: 'success',
          summary: `Promoted verified account ${currentUser.id} (${maskEmailForAudit(currentUser.email)}) from role=${String(previousRole ?? 'unset')} to role=admin (source=${operatorSource})`,
          createdAt: nowIso,
        };

        const promoted = await tx.promoteUserRoleToAdmin(currentUser.id);
        if (!promoted || promoted.role !== 'admin') {
          throw new Error(
            `Cannot provision admin role: failed to update role for ${cleanEmail} inside transaction.`
          );
        }

        if (isRecognizedTestRuntime() && auditPersistenceHookForTest) {
          await auditPersistenceHookForTest(auditEntry);
        }
        await tx.insertAuditLog(auditEntry);

        return { user: promoted, auditEntry, alreadyAdmin: false };
      });
    } catch (err: any) {
      if (isUnsupportedTransactionError(err)) {
        throw new Error(
          `Administrator provisioning aborted fail-closed: MongoDB transactions are required for atomic promotion and audit logging (${err?.message || 'unsupported'}).`
        );
      }
      throw err;
    }

    syncUserToMemoryCache(txOutcome.user);
    if (!txOutcome.alreadyAdmin && txOutcome.auditEntry) {
      const db = getDb();
      db.adminAuditLogs!.unshift(txOutcome.auditEntry);
      if (db.adminAuditLogs!.length > 500) {
        db.adminAuditLogs = db.adminAuditLogs!.slice(0, 500);
      }
      saveDatabase();
    }
    return txOutcome.user;
  }

  // Local-only / isolated non-Mongo mode: synchronous atomic state + rollback on audit failure
  const user = await findUserByExactNormalizedEmail(cleanEmail);
  if (!user) {
    throw new Error(`Cannot provision admin role: no user found for ${cleanEmail}. Register and verify the account first.`);
  }
  if (user.isVerified !== true) {
    throw new Error(`Cannot provision admin role: account ${cleanEmail} must verify email before elevation.`);
  }
  if (user.accountStatus === 'locked' || user.accountStatus === 'suspended' || evaluateLockUntil(user.lockUntil).isLocked) {
    throw new Error(`Cannot provision admin role: account ${cleanEmail} is locked or suspended.`);
  }
  if (user.role === 'admin') {
    return user;
  }

  const previousRole = user.role;
  const nowIso = new Date().toISOString();
  const auditEntry: IAdminAuditLog = {
    id: `audit-admin-prov-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
    actorId: 'operator:manual-provisioning',
    actorEmailMasked: 'unauthenticated-operator-context',
    action: 'provision_admin_role',
    targetType: 'user',
    targetId: user.id,
    status: 'success',
    summary: `Promoted verified account ${user.id} (${maskEmailForAudit(user.email)}) from role=${String(previousRole ?? 'unset')} to role=admin (source=${operatorSource})`,
    createdAt: nowIso,
  };

  try {
    if (isRecognizedTestRuntime() && auditPersistenceHookForTest) {
      await auditPersistenceHookForTest(auditEntry);
    }
    user.role = 'admin';
    syncUserToMemoryCache(user);
    const db = getDb();
    db.adminAuditLogs!.unshift(auditEntry);
    if (db.adminAuditLogs!.length > 500) {
      db.adminAuditLogs = db.adminAuditLogs!.slice(0, 500);
    }
    saveDatabase();
  } catch (err) {
    user.role = previousRole;
    syncUserToMemoryCache(user);
    const db = getDb();
    db.adminAuditLogs = (db.adminAuditLogs || []).filter(entry => entry.id !== auditEntry.id);
    saveDatabase();
    throw new Error(
      `Admin provisioning aborted and rolled back because audit logging failed: ${(err as any)?.message || String(err)}`
    );
  }

  return user;
}

async function persistEntityRecord<T extends Record<string, any>>(opts: {
  opName: string;
  harnessKey: keyof FinancialMongoTestStore;
  harnessMatch: (item: any) => boolean;
  model: mongoose.Model<any>;
  mongoFilter: Record<string, any>;
  record: T;
  prepend?: boolean;
  memUpdater: () => void;
}): Promise<void> {
  if (isAuthoritativeMongoMode()) {
    await executeAuthoritativeMongo(opts.opName, async (harness) => {
      if (harness?.financialStore) {
        await harness.financialStore.onWrite?.(String(opts.harnessKey));
        const arr = harness.financialStore[opts.harnessKey] as any[] | undefined;
        if (!arr) {
          throw new DatabaseUnavailableError(`Authoritative test store missing collection: ${String(opts.harnessKey)}`);
        }
        const idx = arr.findIndex(opts.harnessMatch);
        if (idx >= 0) {
          arr[idx] = { ...opts.record };
        } else if (opts.prepend) {
          arr.unshift({ ...opts.record });
        } else {
          arr.push({ ...opts.record });
        }
        return;
      }
      await opts.model.findOneAndUpdate(opts.mongoFilter, opts.record, { upsert: true });
    });
    return;
  }

  opts.memUpdater();
  saveDatabase();
}

async function deleteEntityRecord(opts: {
  opName: string;
  harnessKey: keyof FinancialMongoTestStore;
  id: string;
  userId: string;
  model: mongoose.Model<any>;
  memRemover: () => void;
}): Promise<boolean> {
  if (isAuthoritativeMongoMode()) {
    return executeAuthoritativeMongo(opts.opName, async (harness) => {
      if (harness?.financialStore) {
        await harness.financialStore.onWrite?.(String(opts.harnessKey));
        const arr = harness.financialStore[opts.harnessKey] as any[] | undefined;
        if (!arr) return false;
        const filtered = arr.filter((item: any) => !(item.id === opts.id && isOwner(item.userId, opts.userId)));
        const deleted = filtered.length < arr.length;
        (harness.financialStore[opts.harnessKey] as any) = filtered;
        return deleted;
      }
      const res = await opts.model.deleteOne({ id: opts.id, userId: getOwnerFilter(opts.userId) });
      return (res?.deletedCount || 0) > 0;
    });
  }

  opts.memRemover();
  saveDatabase();
  return true;
}

export async function persistUser(user: IUser): Promise<void> {
  const normalizedUser = { ...user, email: user.email.toLowerCase().trim() };
  if (isAuthoritativeMongoMode()) {
    await executeAuthoritativeMongo('persistUser', async (harness) => {
      if (harness?.financialStore?.users) {
        await harness.financialStore.onWrite?.('users');
        const idx = harness.financialStore.users.findIndex((u) => u.id === normalizedUser.id);
        if (idx >= 0) harness.financialStore.users[idx] = normalizedUser;
        else harness.financialStore.users.push(normalizedUser);
        return;
      }
      await UserModel.findOneAndUpdate(
        { id: normalizedUser.id },
        normalizedUser,
        { upsert: true, returnDocument: 'after' }
      );
    });
    return;
  }

  const idx = memoryDb.users.findIndex(u => u.id === user.id);
  if (idx >= 0) {
    memoryDb.users[idx] = user;
  } else {
    memoryDb.users.push(user);
  }
  saveDatabase();
}

export async function persistBankAccount(account: IBankAccount): Promise<void> {
  await persistEntityRecord({
    opName: 'persistBankAccount',
    harnessKey: 'bankAccounts',
    harnessMatch: (a) => a.id === account.id,
    model: BankAccountModel,
    mongoFilter: { id: account.id },
    record: account,
    memUpdater: () => {
      const idx = memoryDb.bankAccounts.findIndex(a => a.id === account.id);
      if (idx >= 0) memoryDb.bankAccounts[idx] = account;
      else memoryDb.bankAccounts.push(account);
    },
  });
}

export async function persistCashWallet(wallet: ICashWallet): Promise<void> {
  await persistEntityRecord({
    opName: 'persistCashWallet',
    harnessKey: 'cashWallets',
    harnessMatch: (w) => w.id === wallet.id || isOwner(w.userId, wallet.userId),
    model: CashWalletModel,
    mongoFilter: { $or: [{ id: wallet.id }, { userId: getOwnerFilter(wallet.userId) }] },
    record: wallet,
    memUpdater: () => {
      const idx = memoryDb.cashWallets.findIndex(w => w.id === wallet.id || isOwner(w.userId, wallet.userId));
      if (idx >= 0) memoryDb.cashWallets[idx] = wallet;
      else memoryDb.cashWallets.push(wallet);
    },
  });
}

export async function persistCreditCard(card: ICreditCard): Promise<void> {
  await persistEntityRecord({
    opName: 'persistCreditCard',
    harnessKey: 'creditCards',
    harnessMatch: (c) => c.id === card.id,
    model: CreditCardModel,
    mongoFilter: { id: card.id },
    record: card,
    memUpdater: () => {
      const idx = memoryDb.creditCards.findIndex(c => c.id === card.id);
      if (idx >= 0) memoryDb.creditCards[idx] = card;
      else memoryDb.creditCards.push(card);
    },
  });
}

export async function persistTransaction(tx: ITransaction): Promise<void> {
  await persistEntityRecord({
    opName: 'persistTransaction',
    harnessKey: 'transactions',
    harnessMatch: (t) => t.id === tx.id,
    model: TransactionModel,
    mongoFilter: { id: tx.id },
    record: tx,
    prepend: true,
    memUpdater: () => {
      const idx = memoryDb.transactions.findIndex(t => t.id === tx.id);
      if (idx >= 0) memoryDb.transactions[idx] = tx;
      else memoryDb.transactions.unshift(tx);
    },
  });
}

export async function persistBudgetAllocation(budget: IBudgetAllocation): Promise<void> {
  await persistEntityRecord({
    opName: 'persistBudgetAllocation',
    harnessKey: 'budgetAllocations',
    harnessMatch: (b) => b.id === budget.id || (isOwner(b.userId, budget.userId) && b.monthYear === budget.monthYear),
    model: BudgetAllocationModel,
    mongoFilter: { $or: [{ id: budget.id }, { userId: getOwnerFilter(budget.userId), monthYear: budget.monthYear }] },
    record: budget,
    memUpdater: () => {
      const idx = memoryDb.budgetAllocations.findIndex(
        b => b.id === budget.id || (isOwner(b.userId, budget.userId) && b.monthYear === budget.monthYear)
      );
      if (idx >= 0) memoryDb.budgetAllocations[idx] = budget;
      else memoryDb.budgetAllocations.push(budget);
    },
  });
}

export async function persistEmergencyFund(ef: IEmergencyFund): Promise<void> {
  await persistEntityRecord({
    opName: 'persistEmergencyFund',
    harnessKey: 'emergencyFunds',
    harnessMatch: (e) => e.id === ef.id || isOwner(e.userId, ef.userId),
    model: EmergencyFundModel,
    mongoFilter: { $or: [{ id: ef.id }, { userId: getOwnerFilter(ef.userId) }] },
    record: ef,
    memUpdater: () => {
      const idx = memoryDb.emergencyFunds.findIndex(e => e.id === ef.id || isOwner(e.userId, ef.userId));
      if (idx >= 0) memoryDb.emergencyFunds[idx] = ef;
      else memoryDb.emergencyFunds.push(ef);
    },
  });
}

export async function persistSavingsGoal(goal: ISavingsGoal): Promise<void> {
  await persistEntityRecord({
    opName: 'persistSavingsGoal',
    harnessKey: 'savingsGoals',
    harnessMatch: (s) => s.id === goal.id,
    model: SavingsGoalModel,
    mongoFilter: { id: goal.id },
    record: goal,
    memUpdater: () => {
      const idx = memoryDb.savingsGoals.findIndex(s => s.id === goal.id);
      if (idx >= 0) memoryDb.savingsGoals[idx] = goal;
      else memoryDb.savingsGoals.push(goal);
    },
  });
}

export async function persistInvestment(inv: IInvestment): Promise<void> {
  await persistEntityRecord({
    opName: 'persistInvestment',
    harnessKey: 'investments',
    harnessMatch: (i) => i.id === inv.id,
    model: InvestmentModel,
    mongoFilter: { id: inv.id },
    record: inv,
    memUpdater: () => {
      const idx = memoryDb.investments.findIndex(i => i.id === inv.id);
      if (idx >= 0) memoryDb.investments[idx] = inv;
      else memoryDb.investments.push(inv);
    },
  });
}

export async function persistFixedDeposit(fd: IFixedDeposit): Promise<void> {
  await persistEntityRecord({
    opName: 'persistFixedDeposit',
    harnessKey: 'fixedDeposits',
    harnessMatch: (f) => f.id === fd.id,
    model: FixedDepositModel,
    mongoFilter: { id: fd.id },
    record: fd,
    memUpdater: () => {
      const idx = memoryDb.fixedDeposits.findIndex(f => f.id === fd.id);
      if (idx >= 0) memoryDb.fixedDeposits[idx] = fd;
      else memoryDb.fixedDeposits.push(fd);
    },
  });
}

export async function persistNotification(notif: INotification): Promise<void> {
  await persistEntityRecord({
    opName: 'persistNotification',
    harnessKey: 'notifications',
    harnessMatch: (n) => n.id === notif.id,
    model: NotificationModel,
    mongoFilter: { id: notif.id },
    record: notif,
    prepend: true,
    memUpdater: () => {
      const idx = memoryDb.notifications.findIndex(n => n.id === notif.id);
      if (idx >= 0) memoryDb.notifications[idx] = notif;
      else memoryDb.notifications.unshift(notif);
    },
  });
}

export async function persistEmailLog(log: IEmailLog): Promise<void> {
  if (isAuthoritativeMongoMode()) {
    await executeAuthoritativeMongo('persistEmailLog', async () => {
      await EmailLogModel.create(log);
    });
    return;
  }

  try {
    memoryDb.emailLogs.unshift(log);
    saveDatabase();
  } catch (err) {
    console.error('Failed to log email:', err);
  }
}

// ================= REFRESH TOKEN & EMAIL VERIFICATION PERSISTENCE ================= //

export async function persistRefreshToken(token: IRefreshToken): Promise<void> {
  if (isAuthoritativeMongoMode()) {
    await executeAuthoritativeMongo('persistRefreshToken', async (harness) => {
      if (harness?.financialStore?.refreshTokens) {
        await harness.financialStore.onWrite?.('refreshTokens');
        const idx = harness.financialStore.refreshTokens.findIndex(t => t.id === token.id);
        if (idx >= 0) harness.financialStore.refreshTokens[idx] = { ...token };
        else harness.financialStore.refreshTokens.push({ ...token });
        return;
      }
      await RefreshTokenModel.findOneAndUpdate({ id: token.id }, token, { upsert: true });
    });
    return;
  }

  if (!memoryDb.refreshTokens) memoryDb.refreshTokens = [];
  const idx = memoryDb.refreshTokens.findIndex(t => t.id === token.id);
  if (idx >= 0) {
    memoryDb.refreshTokens[idx] = token;
  } else {
    memoryDb.refreshTokens.push(token);
  }
  saveDatabase();
}

export async function findRefreshTokenByHash(tokenHash: string): Promise<IRefreshToken | null> {
  if (isAuthoritativeMongoMode()) {
    if (!isMongoReadyForAuthoritativeOps()) {
      throw new DatabaseUnavailableError(
        'Authoritative MongoDB refresh-token store is disconnected or unavailable.'
      );
    }
    const harness = getActiveMongoTestHarness();
    if (harness?.findRefreshTokenByHash) {
      try {
        return await harness.findRefreshTokenByHash(tokenHash);
      } catch (err) {
        if (err instanceof DatabaseUnavailableError) throw err;
        throw new DatabaseUnavailableError('Authoritative MongoDB refresh-token lookup failed.');
      }
    }
    if (harness?.financialStore?.refreshTokens) {
      try {
        await harness.financialStore.onRead?.('refreshTokens');
        const found = harness.financialStore.refreshTokens.find(t => t.tokenHash === tokenHash && !t.revoked);
        return found ? { ...found } : null;
      } catch (err) {
        if (err instanceof DatabaseUnavailableError) throw err;
        throw new DatabaseUnavailableError('Authoritative MongoDB refresh-token lookup failed.');
      }
    }
    try {
      const doc: any = await RefreshTokenModel.findOne({ tokenHash, revoked: false }).lean();
      if (!doc) {
        return null;
      }
      const { _id, __v, ...cleanDoc } = doc;
      return cleanDoc as IRefreshToken;
    } catch (err) {
      console.error('[Security] Authoritative Atlas findRefreshTokenByHash lookup error:', sanitizeApplicationLog(err));
      throw new DatabaseUnavailableError('Authoritative MongoDB refresh-token lookup failed.');
    }
  }

  if (!memoryDb.refreshTokens) memoryDb.refreshTokens = [];
  const token = memoryDb.refreshTokens.find(t => t.tokenHash === tokenHash && !t.revoked);
  return token || null;
}

class TokenRotationRejectedError extends Error {
  reason: 'invalid_or_replayed' | 'expired';
  constructor(reason: 'invalid_or_replayed' | 'expired') {
    super(reason);
    this.reason = reason;
  }
}

function createDefaultRefreshRotationDriver(): RefreshRotationDriver {
  return {
    async runTransaction<T>(
      fn: (tx: {
        findAndRevokeUnrevokedToken: (tokenHash: string) => Promise<IRefreshToken | null>;
        insertRefreshToken: (token: IRefreshToken) => Promise<void>;
      }) => Promise<T>
    ): Promise<T> {
      const session = await mongoose.startSession();
      try {
        session.startTransaction();
        const result = await fn({
          findAndRevokeUnrevokedToken: async (tokenHash: string) => {
            const doc: any = await RefreshTokenModel.findOneAndUpdate(
              { tokenHash, revoked: false },
              { $set: { revoked: true } },
              { session, returnDocument: 'before' }
            ).lean();
            if (!doc) return null;
            const { _id, __v, ...cleanDoc } = doc;
            return cleanDoc as IRefreshToken;
          },
          insertRefreshToken: async (token: IRefreshToken) => {
            await RefreshTokenModel.create([token], { session });
          },
        });
        await session.commitTransaction();
        return result;
      } catch (err) {
        await session.abortTransaction().catch(() => {});
        throw err;
      } finally {
        await session.endSession().catch(() => {});
      }
    },
  };
}

/**
 * Atomic, fail-closed refresh-token rotation strictly for POST /api/auth/refresh.
 * Authoritative MongoDB mode executes conditional revocation and replacement insertion inside a single transaction.
 */
export async function rotateRefreshTokenStrict(params: {
  oldTokenHash: string;
  newToken: IRefreshToken;
}): Promise<RefreshRotationResult> {
  const { oldTokenHash, newToken } = params;

  if (isAuthoritativeMongoMode()) {
    if (!isMongoReadyForAuthoritativeOps()) {
      throw new DatabaseUnavailableError(
        'Authoritative MongoDB refresh-token store is disconnected or unavailable.'
      );
    }

    const harness = getActiveMongoTestHarness();
    const driver = harness?.refreshDriver || createDefaultRefreshRotationDriver();

    try {
      await driver.runTransaction(async (tx) => {
        const revokedOld = await tx.findAndRevokeUnrevokedToken(oldTokenHash);
        if (!revokedOld) {
          throw new TokenRotationRejectedError('invalid_or_replayed');
        }
        if (new Date(revokedOld.expiresAt) < new Date()) {
          throw new TokenRotationRejectedError('expired');
        }
        await tx.insertRefreshToken(newToken);
      });
    } catch (err) {
      if (err instanceof TokenRotationRejectedError) {
        return { rotated: false, reason: err.reason };
      }
      if (err instanceof DatabaseUnavailableError) {
        throw err;
      }
      console.error(
        '[Security] Authoritative Atlas refresh-token rotation transaction failed:',
        sanitizeApplicationLog(err)
      );
      throw new DatabaseUnavailableError(
        'Authoritative MongoDB refresh-token rotation transaction failed.'
      );
    }

    // Only sync local memory cache after MongoDB transaction commits
    if (!memoryDb.refreshTokens) memoryDb.refreshTokens = [];
    const memOld = memoryDb.refreshTokens.find(t => t.tokenHash === oldTokenHash);
    if (memOld) memOld.revoked = true;
    memoryDb.refreshTokens.push(newToken);
    saveDatabase();
    return { rotated: true };
  }

  // Local-only / isolated non-Mongo mode: perform check, revocation, and insertion synchronously
  // without awaiting in between so concurrent requests cannot double-rotate the same token.
  if (!memoryDb.refreshTokens) memoryDb.refreshTokens = [];
  const existing = memoryDb.refreshTokens.find(t => t.tokenHash === oldTokenHash && !t.revoked);
  if (!existing) {
    return { rotated: false, reason: 'invalid_or_replayed' };
  }
  if (new Date(existing.expiresAt) < new Date()) {
    return { rotated: false, reason: 'expired' };
  }

  existing.revoked = true;
  memoryDb.refreshTokens.push(newToken);
  saveDatabase();
  return { rotated: true };
}

export async function revokeRefreshToken(tokenHash: string): Promise<void> {
  if (!memoryDb.refreshTokens) memoryDb.refreshTokens = [];
  const token = memoryDb.refreshTokens.find(t => t.tokenHash === tokenHash);
  if (token) {
    token.revoked = true;
    saveDatabase();
  }
  if (mongoConnected && mongoose.connection.readyState === 1) {
    try {
      await RefreshTokenModel.updateMany({ tokenHash }, { $set: { revoked: true } });
    } catch (err) {
      console.error('Error revoking refresh token in MongoDB Atlas:', err);
    }
  }
}

export async function revokeAllUserRefreshTokens(
  userId: string,
  options?: { strict?: boolean }
): Promise<void> {
  if (isAuthoritativeMongoMode()) {
    if (options?.strict) {
      await executeAuthoritativeMongo('revokeAllUserRefreshTokens', async (harness) => {
        if (harness?.financialStore?.refreshTokens) {
          await harness.financialStore.onWrite?.('refreshTokens');
          harness.financialStore.refreshTokens.forEach(t => {
            if (isOwner(t.userId, userId)) t.revoked = true;
          });
          return;
        }
        await RefreshTokenModel.updateMany({ userId: getOwnerFilter(userId) }, { $set: { revoked: true } });
      });
      return;
    }
    if (mongoConnected && mongoose.connection.readyState === 1) {
      try {
        await RefreshTokenModel.updateMany({ userId }, { $set: { revoked: true } });
      } catch (err) {
        console.error('Error revoking user refresh tokens in MongoDB Atlas:', sanitizeApplicationLog(err));
      }
    }
    return;
  }

  if (!memoryDb.refreshTokens) memoryDb.refreshTokens = [];
  memoryDb.refreshTokens.forEach(t => {
    if (isOwner(t.userId, userId)) t.revoked = true;
  });
  saveDatabase();
}

export async function resetPasswordAndRevokeTokensAtomic(params: {
  user: IUser;
  newPasswordHash: string;
  expectedResetOtpHash?: string;
  nowMs?: number;
}): Promise<IUser> {
  const nowMs = params.nowMs ?? Date.now();
  const updatedFields: Partial<IUser> = {
    passwordHash: params.newPasswordHash,
    resetPasswordOtp: undefined,
    resetPasswordToken: undefined,
    resetPasswordExpires: undefined,
    resetPasswordAttempts: 0,
    failedLoginAttempts: 0,
    lockUntil: null,
  };

  if (isAuthoritativeMongoMode()) {
    return executeAuthoritativeMongo('resetPasswordAndRevokeTokensAtomic', async (harness) => {
      if (harness?.financialStore) {
        const fsStore = harness.financialStore;
        const usersSnap = (fsStore.users || []).map(u => ({ ...u }));
        const tokensSnap = (fsStore.refreshTokens || []).map(t => ({ ...t }));
        try {
          await fsStore.onWrite?.('users');
          if (!fsStore.users) {
            throw new DatabaseUnavailableError('Authoritative test store missing users collection.');
          }
          const idx = fsStore.users.findIndex(u => u.id === params.user.id);
          if (idx < 0) {
            throw new FinancialValidationError('User not found', 404);
          }
          const currentUser = fsStore.users[idx];
          if (
            params.expectedResetOtpHash !== undefined &&
            (!currentUser.resetPasswordOtp ||
              currentUser.resetPasswordOtp !== params.expectedResetOtpHash ||
              !currentUser.resetPasswordExpires ||
              currentUser.resetPasswordExpires < nowMs)
          ) {
            throw new FinancialValidationError(
              'Invalid or expired reset code. Please request a new one.',
              400,
              'OTP_ALREADY_CONSUMED'
            );
          }
          const updatedUser: IUser = { ...currentUser, ...updatedFields };
          fsStore.users[idx] = updatedUser;

          await fsStore.onWrite?.('refreshTokens');
          if (fsStore.refreshTokens) {
            for (const token of fsStore.refreshTokens) {
              if (isOwner(token.userId, updatedUser.id)) {
                token.revoked = true;
              }
            }
          }
          return { ...updatedUser };
        } catch (err) {
          fsStore.users = usersSnap;
          if (fsStore.refreshTokens) fsStore.refreshTokens = tokensSnap;
          throw err;
        }
      }

      const session = await mongoose.startSession();
      try {
        let committedUser: IUser | null = null;
        await session.withTransaction(async () => {
          const matchFilter: Record<string, any> = { id: params.user.id };
          if (params.expectedResetOtpHash !== undefined) {
            matchFilter.resetPasswordOtp = params.expectedResetOtpHash;
            matchFilter.resetPasswordExpires = { $gte: nowMs };
          }
          const updatedDoc: any = await UserModel.findOneAndUpdate(
            matchFilter,
            {
              $set: {
                passwordHash: params.newPasswordHash,
                resetPasswordAttempts: 0,
                failedLoginAttempts: 0,
                lockUntil: null,
              },
              $unset: {
                resetPasswordOtp: '',
                resetPasswordToken: '',
                resetPasswordExpires: '',
              },
            },
            { session, returnDocument: 'after' }
          ).lean();
          if (!updatedDoc) {
            throw new FinancialValidationError(
              params.expectedResetOtpHash !== undefined
                ? 'Invalid or expired reset code. Please request a new one.'
                : 'User not found',
              params.expectedResetOtpHash !== undefined ? 400 : 404,
              params.expectedResetOtpHash !== undefined ? 'OTP_ALREADY_CONSUMED' : undefined
            );
          }
          await RefreshTokenModel.updateMany(
            { userId: getOwnerFilter(params.user.id) },
            { $set: { revoked: true } },
            { session }
          );
          committedUser = mapAtlasUserDoc(updatedDoc);
        });
        if (!committedUser) {
          throw new DatabaseUnavailableError('Password reset transaction did not commit cleanly.');
        }
        return committedUser;
      } finally {
        await session.endSession();
      }
    });
  }

  const usersSnap = memoryDb.users.map(u => ({ ...u }));
  const tokensSnap = (memoryDb.refreshTokens || []).map(t => ({ ...t }));
  try {
    const idx = memoryDb.users.findIndex(u => u.id === params.user.id);
    if (idx < 0) {
      throw new FinancialValidationError('User not found', 404);
    }
    const currentUser = memoryDb.users[idx];
    if (
      params.expectedResetOtpHash !== undefined &&
      (!currentUser.resetPasswordOtp ||
        currentUser.resetPasswordOtp !== params.expectedResetOtpHash ||
        !currentUser.resetPasswordExpires ||
        currentUser.resetPasswordExpires < nowMs)
    ) {
      throw new FinancialValidationError(
        'Invalid or expired reset code. Please request a new one.',
        400,
        'OTP_ALREADY_CONSUMED'
      );
    }
    const updatedUser: IUser = { ...currentUser, ...updatedFields };
    memoryDb.users[idx] = updatedUser;
    if (!memoryDb.refreshTokens) memoryDb.refreshTokens = [];
    for (const token of memoryDb.refreshTokens) {
      if (isOwner(token.userId, updatedUser.id)) {
        token.revoked = true;
      }
    }
    saveDatabase();
    return { ...updatedUser };
  } catch (err) {
    memoryDb.users = usersSnap;
    memoryDb.refreshTokens = tokensSnap;
    throw err;
  }
}

export type ConsumeOtpResult =
  | { status: 'consumed'; verification: IEmailVerification }
  | { status: 'not_found' | 'invalid_purpose' | 'max_attempts' | 'expired' }
  | { status: 'invalid_otp'; remainingAttempts: number };

export async function consumeEmailVerificationAtomic(params: {
  email: string;
  expectedHashes: string[];
  expectedPurpose?: 'verify' | 'reauth' | 'admin_delete';
  nowMs: number;
  maxAttempts: number;
}): Promise<ConsumeOtpResult> {
  const cleanEmail = params.email.toLowerCase().trim();
  const expectedPurpose = params.expectedPurpose || 'verify';

  if (isAuthoritativeMongoMode()) {
    return executeAuthoritativeMongo('consumeEmailVerificationAtomic', async (harness) => {
      if (harness?.financialStore?.emailVerifications) {
        const storeList = harness.financialStore.emailVerifications;
        await harness.financialStore.onRead?.('emailVerifications');

        const idx = storeList.findIndex(v => v.email.toLowerCase().trim() === cleanEmail);
        if (idx < 0 || storeList[idx].verified) {
          return { status: 'not_found' };
        }
        const doc = storeList[idx];
        const docPurpose = doc.purpose || 'verify';
        if (docPurpose !== expectedPurpose) {
          return { status: 'invalid_purpose' };
        }
        if ((doc.attempts || 0) >= params.maxAttempts) {
          return { status: 'max_attempts' };
        }
        if (!doc.expiresAt || doc.expiresAt < params.nowMs) {
          return { status: 'expired' };
        }
        if (!params.expectedHashes.includes(doc.otpHash)) {
          doc.attempts = (doc.attempts || 0) + 1;
          await harness.financialStore.onWrite?.('emailVerifications');
          return {
            status: 'invalid_otp',
            remainingAttempts: Math.max(0, params.maxAttempts - doc.attempts),
          };
        }

        // Synchronously remove before any await so concurrent callers cannot both consume.
        const [consumed] = storeList.splice(idx, 1);
        try {
          await harness.financialStore.onWrite?.('emailVerifications');
        } catch (writeErr) {
          storeList.splice(idx, 0, consumed);
          throw writeErr;
        }
        return { status: 'consumed', verification: { ...consumed, verified: true } };
      }

      const purposeQuery =
        expectedPurpose === 'verify'
          ? { $or: [{ purpose: 'verify' }, { purpose: { $exists: false } }] }
          : { purpose: expectedPurpose };
      const deleted: any = await EmailVerificationModel.findOneAndDelete({
        email: cleanEmail,
        verified: { $ne: true },
        otpHash: { $in: params.expectedHashes },
        expiresAt: { $gte: params.nowMs },
        attempts: { $lt: params.maxAttempts },
        ...purposeQuery,
      }).lean();

      if (deleted) {
        return { status: 'consumed', verification: { ...stripMongoDoc<IEmailVerification>(deleted), verified: true } };
      }

      const existing: any = await EmailVerificationModel.findOne({ email: cleanEmail }).lean();
      if (!existing || existing.verified) {
        return { status: 'not_found' };
      }
      const docPurpose = existing.purpose || 'verify';
      if (docPurpose !== expectedPurpose) {
        return { status: 'invalid_purpose' };
      }
      if ((existing.attempts || 0) >= params.maxAttempts) {
        return { status: 'max_attempts' };
      }
      if (!existing.expiresAt || existing.expiresAt < params.nowMs) {
        return { status: 'expired' };
      }

      const updated: any = await EmailVerificationModel.findOneAndUpdate(
        { email: cleanEmail, verified: { $ne: true } },
        { $inc: { attempts: 1 } },
        { returnDocument: 'after' }
      ).lean();
      const nextAttempts = updated?.attempts ?? ((existing.attempts || 0) + 1);
      return {
        status: 'invalid_otp',
        remainingAttempts: Math.max(0, params.maxAttempts - nextAttempts),
      };
    });
  }

  if (!memoryDb.emailVerifications) memoryDb.emailVerifications = [];
  const idx = memoryDb.emailVerifications.findIndex(v => v.email.toLowerCase().trim() === cleanEmail);
  if (idx < 0 || memoryDb.emailVerifications[idx].verified) {
    return { status: 'not_found' };
  }
  const doc = memoryDb.emailVerifications[idx];
  const docPurpose = doc.purpose || 'verify';
  if (docPurpose !== expectedPurpose) {
    return { status: 'invalid_purpose' };
  }
  if ((doc.attempts || 0) >= params.maxAttempts) {
    return { status: 'max_attempts' };
  }
  if (!doc.expiresAt || doc.expiresAt < params.nowMs) {
    return { status: 'expired' };
  }
  if (!params.expectedHashes.includes(doc.otpHash)) {
    doc.attempts = (doc.attempts || 0) + 1;
    saveDatabase();
    return {
      status: 'invalid_otp',
      remainingAttempts: Math.max(0, params.maxAttempts - doc.attempts),
    };
  }

  const [consumed] = memoryDb.emailVerifications.splice(idx, 1);
  saveDatabase();
  return { status: 'consumed', verification: { ...consumed, verified: true } };
}

export async function persistEmailVerification(verif: IEmailVerification): Promise<void> {
  const normalizedVerif: IEmailVerification = {
    ...verif,
    email: verif.email.toLowerCase().trim(),
    purpose: verif.purpose || 'verify',
  };
  if (isAuthoritativeMongoMode()) {
    await executeAuthoritativeMongo('persistEmailVerification', async (harness) => {
      if (harness?.financialStore?.emailVerifications) {
        await harness.financialStore.onWrite?.('emailVerifications');
        const idx = harness.financialStore.emailVerifications.findIndex(v => v.email === normalizedVerif.email);
        if (idx >= 0) harness.financialStore.emailVerifications[idx] = { ...normalizedVerif };
        else harness.financialStore.emailVerifications.push({ ...normalizedVerif });
        return;
      }
      await EmailVerificationModel.findOneAndUpdate({ email: normalizedVerif.email }, normalizedVerif, { upsert: true });
    });
    return;
  }

  if (!memoryDb.emailVerifications) memoryDb.emailVerifications = [];
  const idx = memoryDb.emailVerifications.findIndex(v => v.email === normalizedVerif.email);
  if (idx >= 0) {
    memoryDb.emailVerifications[idx] = normalizedVerif;
  } else {
    memoryDb.emailVerifications.push(normalizedVerif);
  }
  saveDatabase();
}

async function executeAuthoritativeMongoPreservingEncryption<T>(
  opName: string,
  fn: () => Promise<T>
): Promise<T> {
  assertAuthoritativeDatabaseReady(opName);
  try {
    return await fn();
  } catch (err: any) {
    if (err instanceof DatabaseUnavailableError || err?.name === 'EncryptionError') {
      throw err;
    }
    console.error(`[DB] Authoritative MongoDB ${opName} failed:`, sanitizeApplicationLog(err));
    throw new DatabaseUnavailableError(
      `Authoritative database operation failed (${opName}). Please try again later.`
    );
  }
}

export async function persistImprovementRequest(reqDoc: IImprovementRequest): Promise<void> {
  // Encrypt BEFORE touching storage — throws EncryptionError if key missing (zero plaintext fallback)
  const encryptedDoc = encryptImprovementRequestForStorage(reqDoc);

  if (isAuthoritativeMongoMode()) {
    await executeAuthoritativeMongoPreservingEncryption('persistImprovementRequest', async () => {
      await ImprovementRequestModel.findOneAndUpdate({ id: encryptedDoc.id }, encryptedDoc, { upsert: true });
    });
    return;
  }

  const db = getDb();
  const idx = db.improvementRequests!.findIndex(r => r.id === encryptedDoc.id);
  if (idx >= 0) {
    db.improvementRequests![idx] = encryptedDoc;
  } else {
    db.improvementRequests!.unshift(encryptedDoc);
  }
  saveDatabase();
}

export async function getAllImprovementRequests(): Promise<IImprovementRequest[]> {
  if (isAuthoritativeMongoMode()) {
    return executeAuthoritativeMongoPreservingEncryption('getAllImprovementRequests', async () => {
      const docs: any[] = await ImprovementRequestModel.find({}).sort({ createdAt: -1 }).lean();
      return docs.map(({ _id, __v, ...rest }) => decryptImprovementRequestFromStorage(rest as IImprovementRequest));
    });
  }
  const db = getDb();
  return [...(db.improvementRequests || [])]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map(doc => decryptImprovementRequestFromStorage(doc));
}

export async function getImprovementRequestsByUser(userId: string): Promise<IImprovementRequest[]> {
  const ownerFilter = getOwnerFilter(userId);
  if (isAuthoritativeMongoMode()) {
    return executeAuthoritativeMongoPreservingEncryption('getImprovementRequestsByUser', async () => {
      const docs: any[] = await ImprovementRequestModel.find({
        $or: [{ userId: ownerFilter }, { supporterUserIds: userId }]
      })
        .sort({ createdAt: -1 })
        .lean();
      return docs.map(({ _id, __v, ...rest }) => decryptImprovementRequestFromStorage(rest as IImprovementRequest));
    });
  }
  const db = getDb();
  return (db.improvementRequests || [])
    .filter(r => isOwner(r.userId, userId) || (r.supporterUserIds || []).includes(userId))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map(doc => decryptImprovementRequestFromStorage(doc));
}

export async function findImprovementRequestById(id: string): Promise<IImprovementRequest | null> {
  if (isAuthoritativeMongoMode()) {
    return executeAuthoritativeMongoPreservingEncryption('findImprovementRequestById', async () => {
      const doc: any = await ImprovementRequestModel.findOne({ id }).lean();
      if (!doc) return null;
      const { _id, __v, ...rest } = doc;
      return decryptImprovementRequestFromStorage(rest as IImprovementRequest);
    });
  }
  const db = getDb();
  const found = (db.improvementRequests || []).find(r => r.id === id) || null;
  return found ? decryptImprovementRequestFromStorage(found) : null;
}

export async function getSupportConversationForUser(userId: string): Promise<ISupportConversation | null> {
  const nowIso = new Date().toISOString();
  if (isAuthoritativeMongoMode()) {
    return executeAuthoritativeMongoPreservingEncryption('getSupportConversationForUser', async () => {
      await SupportConversationModel.deleteMany({ expiresAt: { $lte: nowIso } });
      const doc: any = await SupportConversationModel.findOne({ userId: getOwnerFilter(userId) }).lean();
      if (!doc) return null;
      const { _id, __v, ...rest } = doc;
      return decryptSupportConversationFromStorage(rest as ISupportConversation);
    });
  }
  const db = getDb();
  db.supportConversations = (db.supportConversations || []).filter(c => c.expiresAt > nowIso);
  const found = db.supportConversations.find(c => isOwner(c.userId, userId)) || null;
  return found ? decryptSupportConversationFromStorage(found) : null;
}

export async function persistSupportConversation(conv: ISupportConversation): Promise<void> {
  // Encrypt BEFORE touching storage — throws EncryptionError if key missing (zero plaintext fallback)
  const encryptedConv = encryptSupportConversationForStorage(conv);

  if (isAuthoritativeMongoMode()) {
    await executeAuthoritativeMongoPreservingEncryption('persistSupportConversation', async () => {
      await SupportConversationModel.findOneAndUpdate({ userId: encryptedConv.userId }, encryptedConv, { upsert: true });
    });
    return;
  }

  const db = getDb();
  const idx = db.supportConversations!.findIndex(c => c.userId === encryptedConv.userId || c.id === encryptedConv.id);
  if (idx >= 0) {
    db.supportConversations![idx] = encryptedConv;
  } else {
    db.supportConversations!.push(encryptedConv);
  }
  saveDatabase();
}

export async function persistAdminAuditLog(entry: IAdminAuditLog): Promise<void> {
  if (isAuthoritativeMongoMode()) {
    await executeAuthoritativeMongo('persistAdminAuditLog', async () => {
      await AdminAuditLogModel.create(entry);
    });
    return;
  }

  const db = getDb();
  db.adminAuditLogs!.unshift(entry);
  if (db.adminAuditLogs!.length > 500) {
    db.adminAuditLogs = db.adminAuditLogs!.slice(0, 500);
  }
  saveDatabase();
}

export async function getAdminAuditLogs(limit = 50): Promise<IAdminAuditLog[]> {
  const capped = Math.min(Math.max(limit, 1), 200);
  if (isAuthoritativeMongoMode()) {
    return executeAuthoritativeMongo('getAdminAuditLogs', async () => {
      const docs: any[] = await AdminAuditLogModel.find({}).sort({ createdAt: -1 }).limit(capped).lean();
      return docs.map(({ _id, __v, ...rest }) => rest as IAdminAuditLog);
    });
  }
  const db = getDb();
  return [...(db.adminAuditLogs || [])].slice(0, capped);
}

export async function collectAuthoritativeAtlasDiagnostics(): Promise<{
  authoritativeMongo: boolean;
  database: { connected: boolean; connectionState: number; tlsEnforced: boolean; error: string | null };
  migration: { version: number; name: string; status: string; executedAt?: string } | null;
  atlasCounts: {
    users: number;
    bankAccounts: number;
    cashWallets: number;
    creditCards: number;
    transactions: number;
    budgetAllocations: number;
    investments: number;
    fixedDeposits: number;
    emergencyFunds: number;
    savingsGoals: number;
  } | null;
  memoryDbCounts?: {
    users: number;
    bankAccounts: number;
    cashWallets: number;
    creditCards: number;
    transactions: number;
    budgetAllocations: number;
    investments: number;
    fixedDeposits: number;
    emergencyFunds: number;
    savingsGoals: number;
  };
}> {
  const status = getMongoStatus();
  const safeDatabase = {
    connected: status.connected,
    connectionState: status.connectionState,
    tlsEnforced: status.tlsEnforced,
    error: status.error,
  };

  if (isAuthoritativeMongoMode()) {
    return executeAuthoritativeMongo('collectAuthoritativeAtlasDiagnostics', async (harness) => {
      if (harness?.diagnosticsCountDriver) {
        const res = await harness.diagnosticsCountDriver();
        return {
          authoritativeMongo: true,
          database: safeDatabase,
          migration: res.migration,
          atlasCounts: res.atlasCounts as any,
        };
      }
      if (harness?.financialStore) {
        const s = harness.financialStore;
        await s.onRead?.('diagnostics');
        return {
          authoritativeMongo: true,
          database: safeDatabase,
          migration: null,
          atlasCounts: {
            users: (s.users || []).length,
            bankAccounts: s.bankAccounts.length,
            cashWallets: s.cashWallets.length,
            creditCards: s.creditCards.length,
            transactions: s.transactions.length,
            budgetAllocations: s.budgetAllocations.length,
            investments: s.investments.length,
            fixedDeposits: s.fixedDeposits.length,
            emergencyFunds: s.emergencyFunds.length,
            savingsGoals: s.savingsGoals.length,
          },
        };
      }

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
        migration,
      ] = await Promise.all([
        UserModel.countDocuments(),
        BankAccountModel.countDocuments(),
        CashWalletModel.countDocuments(),
        CreditCardModel.countDocuments(),
        TransactionModel.countDocuments(),
        BudgetAllocationModel.countDocuments(),
        InvestmentModel.countDocuments(),
        FixedDepositModel.countDocuments(),
        EmergencyFundModel.countDocuments(),
        SavingsGoalModel.countDocuments(),
        MigrationModel.findOne({ version: 1 }).lean(),
      ]);

      return {
        authoritativeMongo: true,
        database: safeDatabase,
        migration: migration
          ? {
              version: (migration as any).version,
              name: (migration as any).name,
              status: (migration as any).status,
              executedAt: (migration as any).executedAt,
            }
          : null,
        atlasCounts: {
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
        },
      };
    });
  }

  const db = getDb();
  return {
    authoritativeMongo: false,
    database: safeDatabase,
    migration: null,
    atlasCounts: {
      users: 0,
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
    memoryDbCounts: {
      users: db.users.length,
      bankAccounts: db.bankAccounts.length,
      cashWallets: db.cashWallets.length,
      creditCards: db.creditCards.length,
      transactions: db.transactions.length,
      budgetAllocations: db.budgetAllocations.length,
      investments: db.investments.length,
      fixedDeposits: db.fixedDeposits.length,
      emergencyFunds: db.emergencyFunds.length,
      savingsGoals: db.savingsGoals.length,
    },
  };
}

export async function clearSupportConversationForUser(userId: string): Promise<void> {
  if (isAuthoritativeMongoMode()) {
    await executeAuthoritativeMongo('clearSupportConversationForUser', async () => {
      await SupportConversationModel.deleteMany({ userId: getOwnerFilter(userId) });
    });
    return;
  }

  const db = getDb();
  db.supportConversations = (db.supportConversations || []).filter(c => !isOwner(c.userId, userId));
  saveDatabase();
}

export async function findOutboxByEventKey(eventKey: string): Promise<IEmailOutboxRecord | null> {
  if (isAuthoritativeMongoMode()) {
    return executeAuthoritativeMongo('findOutboxByEventKey', async () => {
      const doc: any = await EmailOutboxModel.findOne({ eventKey }).lean();
      return doc ? stripMongoDoc<IEmailOutboxRecord>(doc) : null;
    });
  }
  const db = getDb();
  return (db.emailOutbox || []).find(o => o.eventKey === eventKey) || null;
}

export async function persistOutboxRecord(record: IEmailOutboxRecord): Promise<void> {
  if (isAuthoritativeMongoMode()) {
    await executeAuthoritativeMongo('persistOutboxRecord', async () => {
      await EmailOutboxModel.findOneAndUpdate({ eventKey: record.eventKey }, record, { upsert: true });
    });
    return;
  }

  const db = getDb();
  const idx = db.emailOutbox!.findIndex(o => o.eventKey === record.eventKey);
  if (idx >= 0) {
    db.emailOutbox![idx] = record;
  } else {
    db.emailOutbox!.push(record);
    if (db.emailOutbox!.length > 500) {
      db.emailOutbox = db.emailOutbox!.slice(-500);
    }
  }
  saveDatabase();
}

export async function findEmailVerification(email: string): Promise<IEmailVerification | null> {
  const cleanEmail = email.toLowerCase().trim();
  if (isAuthoritativeMongoMode()) {
    return executeAuthoritativeMongo('findEmailVerification', async (harness) => {
      if (harness?.financialStore?.emailVerifications) {
        await harness.financialStore.onRead?.('emailVerifications');
        const found = harness.financialStore.emailVerifications.find(v => v.email.toLowerCase().trim() === cleanEmail);
        return found ? { ...found } : null;
      }
      const doc: any = await EmailVerificationModel.findOne({ email: cleanEmail }).lean();
      return doc ? stripMongoDoc<IEmailVerification>(doc) : null;
    });
  }
  if (!memoryDb.emailVerifications) memoryDb.emailVerifications = [];
  const found = memoryDb.emailVerifications.find(v => v.email === cleanEmail);
  return found || null;
}

export async function deleteEmailVerification(email: string): Promise<void> {
  const cleanEmail = email.toLowerCase().trim();
  if (isAuthoritativeMongoMode()) {
    await executeAuthoritativeMongo('deleteEmailVerification', async (harness) => {
      if (harness?.financialStore?.emailVerifications) {
        await harness.financialStore.onWrite?.('emailVerifications');
        harness.financialStore.emailVerifications = harness.financialStore.emailVerifications.filter(
          v => v.email.toLowerCase().trim() !== cleanEmail
        );
        return;
      }
      await EmailVerificationModel.deleteMany({ email: cleanEmail });
    });
    return;
  }
  if (!memoryDb.emailVerifications) memoryDb.emailVerifications = [];
  memoryDb.emailVerifications = memoryDb.emailVerifications.filter(v => v.email !== cleanEmail);
  saveDatabase();
}

export async function deleteBankAccount(id: string, userId: string): Promise<void> {
  await deleteEntityRecord({
    opName: 'deleteBankAccount',
    harnessKey: 'bankAccounts',
    id,
    userId,
    model: BankAccountModel,
    memRemover: () => {
      memoryDb.bankAccounts = memoryDb.bankAccounts.filter(b => !(b.id === id && isOwner(b.userId, userId)));
    },
  });
}

export async function deleteCreditCard(id: string, userId: string): Promise<void> {
  await deleteEntityRecord({
    opName: 'deleteCreditCard',
    harnessKey: 'creditCards',
    id,
    userId,
    model: CreditCardModel,
    memRemover: () => {
      memoryDb.creditCards = memoryDb.creditCards.filter(c => !(c.id === id && isOwner(c.userId, userId)));
    },
  });
}

export async function deleteTransaction(id: string, userId: string): Promise<void> {
  await deleteEntityRecord({
    opName: 'deleteTransaction',
    harnessKey: 'transactions',
    id,
    userId,
    model: TransactionModel,
    memRemover: () => {
      memoryDb.transactions = memoryDb.transactions.filter(t => !(t.id === id && isOwner(t.userId, userId)));
    },
  });
}

export async function deleteInvestment(id: string, userId: string): Promise<void> {
  await deleteEntityRecord({
    opName: 'deleteInvestment',
    harnessKey: 'investments',
    id,
    userId,
    model: InvestmentModel,
    memRemover: () => {
      memoryDb.investments = memoryDb.investments.filter(i => !(i.id === id && isOwner(i.userId, userId)));
    },
  });
}

export async function deleteFixedDeposit(id: string, userId: string): Promise<void> {
  await deleteEntityRecord({
    opName: 'deleteFixedDeposit',
    harnessKey: 'fixedDeposits',
    id,
    userId,
    model: FixedDepositModel,
    memRemover: () => {
      memoryDb.fixedDeposits = memoryDb.fixedDeposits.filter(f => !(f.id === id && isOwner(f.userId, userId)));
    },
  });
}

export async function deleteSavingsGoal(id: string, userId: string): Promise<void> {
  await deleteEntityRecord({
    opName: 'deleteSavingsGoal',
    harnessKey: 'savingsGoals',
    id,
    userId,
    model: SavingsGoalModel,
    memRemover: () => {
      memoryDb.savingsGoals = memoryDb.savingsGoals.filter(s => !(s.id === id && isOwner(s.userId, userId)));
    },
  });
}

// ================= CENTRALIZED AUTHORITATIVE FINANCIAL REPOSITORY ================= //

async function queryCollectionForUser<T>(
  opts: {
    opName: string;
    harnessKey: keyof FinancialMongoTestStore;
    model: mongoose.Model<any>;
    mongoQuery: (ownerFilter: any) => Record<string, any>;
    localFilter: (item: any) => boolean;
    memList: () => any[];
    sortSpec?: Record<string, 1 | -1>;
    localSort?: (a: T, b: T) => number;
    limit?: number;
  },
  userId: string
): Promise<T[]> {
  if (isAuthoritativeMongoMode()) {
    return executeAuthoritativeMongo<T[]>(opts.opName, async (harness) => {
      if (harness?.financialStore) {
        await harness.financialStore.onRead?.(String(opts.harnessKey));
        const arr = (harness.financialStore[opts.harnessKey] as any[]) || [];
        let results = arr.filter(opts.localFilter).map((d) => ({ ...d } as T));
        if (opts.localSort) results.sort(opts.localSort);
        if (opts.limit && opts.limit > 0) results = results.slice(0, opts.limit);
        return results;
      }
      let q = opts.model.find(opts.mongoQuery(getOwnerFilter(userId)));
      if (opts.sortSpec) q = q.sort(opts.sortSpec);
      if (opts.limit && opts.limit > 0) q = q.limit(opts.limit);
      const rawDocs = await q.lean();
      return rawDocs.map((d) => stripMongoDoc<T>(d));
    });
  }

  let items = opts.memList().filter(opts.localFilter).map((x) => ({ ...x } as T));
  if (opts.localSort) items.sort(opts.localSort);
  if (opts.limit && opts.limit > 0) items = items.slice(0, opts.limit);
  return items;
}

function isActiveRecordFilter(rec: any): boolean {
  return rec?.isActive !== false && rec?.status !== 'Closed';
}

function isActiveTxLocal(tx: Partial<ITransaction> & { isDeleted?: boolean }): boolean {
  return tx.isDeleted !== true && String(tx.status || '').trim().toLowerCase() !== 'reversed';
}

export async function queryBankAccounts(userId: string, opts?: { activeOnly?: boolean }): Promise<IBankAccount[]> {
  const activeOnly = Boolean(opts?.activeOnly);
  return queryCollectionForUser<IBankAccount>(
    {
      opName: 'queryBankAccounts',
      harnessKey: 'bankAccounts',
      model: BankAccountModel,
      mongoQuery: (ownerFilter) =>
        activeOnly
          ? { userId: ownerFilter, isActive: { $ne: false }, status: { $ne: 'Closed' } }
          : { userId: ownerFilter },
      localFilter: (b) => isOwner(b.userId, userId) && (!activeOnly || isActiveRecordFilter(b)),
      memList: () => getDb().bankAccounts,
    },
    userId
  );
}

export async function queryCashWallet(userId: string): Promise<ICashWallet | null> {
  const list = await queryCollectionForUser<ICashWallet>(
    {
      opName: 'queryCashWallet',
      harnessKey: 'cashWallets',
      model: CashWalletModel,
      mongoQuery: (ownerFilter) => ({ userId: ownerFilter }),
      localFilter: (w) => isOwner(w.userId, userId),
      memList: () => getDb().cashWallets,
      limit: 1,
    },
    userId
  );
  return list[0] || null;
}

export async function getOrCreateCashWalletForUser(userId: string): Promise<ICashWallet> {
  const existing = await queryCashWallet(userId);
  if (existing) return existing;
  const wallet: ICashWallet = {
    id: generateSecureId('cash'),
    userId,
    balanceInPaise: 0,
    notes: 'Physical cash on hand',
    updatedAt: new Date().toISOString(),
  };
  await persistCashWallet(wallet);
  return wallet;
}

export async function queryCreditCards(userId: string, opts?: { activeOnly?: boolean }): Promise<ICreditCard[]> {
  const activeOnly = Boolean(opts?.activeOnly);
  return queryCollectionForUser<ICreditCard>(
    {
      opName: 'queryCreditCards',
      harnessKey: 'creditCards',
      model: CreditCardModel,
      mongoQuery: (ownerFilter) =>
        activeOnly
          ? { userId: ownerFilter, isActive: { $ne: false }, status: { $ne: 'Closed' } }
          : { userId: ownerFilter },
      localFilter: (c) => isOwner(c.userId, userId) && (!activeOnly || isActiveRecordFilter(c)),
      memList: () => getDb().creditCards,
    },
    userId
  );
}

export async function queryTransactions(
  userId: string,
  opts?: { activeOnly?: boolean; types?: string[]; limit?: number }
): Promise<ITransaction[]> {
  const activeOnly = opts?.activeOnly !== false;
  const typesSet = opts?.types ? new Set(opts.types) : null;
  return queryCollectionForUser<ITransaction>(
    {
      opName: 'queryTransactions',
      harnessKey: 'transactions',
      model: TransactionModel,
      mongoQuery: (ownerFilter) => {
        const q: Record<string, any> = { userId: ownerFilter };
        if (activeOnly) {
          q.isDeleted = { $ne: true };
          q.status = { $not: /^reversed$/i };
        }
        if (opts?.types && opts.types.length > 0) {
          q.type = { $in: opts.types };
        }
        return q;
      },
      localFilter: (t) =>
        isOwner(t.userId, userId) &&
        (!activeOnly || isActiveTxLocal(t)) &&
        (!typesSet || typesSet.has(t.type)),
      memList: () => getDb().transactions,
      sortSpec: { date: -1 },
      localSort: (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime(),
      limit: opts?.limit,
    },
    userId
  );
}

export async function queryBudgetAllocations(userId: string): Promise<IBudgetAllocation[]> {
  return queryCollectionForUser<IBudgetAllocation>(
    {
      opName: 'queryBudgetAllocations',
      harnessKey: 'budgetAllocations',
      model: BudgetAllocationModel,
      mongoQuery: (ownerFilter) => ({ userId: ownerFilter }),
      localFilter: (b) => isOwner(b.userId, userId),
      memList: () => getDb().budgetAllocations,
    },
    userId
  );
}

export async function findBudgetAllocationForMonth(
  userId: string,
  monthYear: string
): Promise<IBudgetAllocation | null> {
  const list = await queryCollectionForUser<IBudgetAllocation>(
    {
      opName: 'findBudgetAllocationForMonth',
      harnessKey: 'budgetAllocations',
      model: BudgetAllocationModel,
      mongoQuery: (ownerFilter) => ({ userId: ownerFilter, monthYear }),
      localFilter: (b) => isOwner(b.userId, userId) && b.monthYear === monthYear,
      memList: () => getDb().budgetAllocations,
      limit: 1,
    },
    userId
  );
  return list[0] || null;
}

export async function queryInvestments(userId: string): Promise<IInvestment[]> {
  return queryCollectionForUser<IInvestment>(
    {
      opName: 'queryInvestments',
      harnessKey: 'investments',
      model: InvestmentModel,
      mongoQuery: (ownerFilter) => ({ userId: ownerFilter }),
      localFilter: (i) => isOwner(i.userId, userId),
      memList: () => getDb().investments,
    },
    userId
  );
}

export async function queryFixedDeposits(userId: string, opts?: { activeOnly?: boolean }): Promise<IFixedDeposit[]> {
  const activeOnly = Boolean(opts?.activeOnly);
  return queryCollectionForUser<IFixedDeposit>(
    {
      opName: 'queryFixedDeposits',
      harnessKey: 'fixedDeposits',
      model: FixedDepositModel,
      mongoQuery: (ownerFilter) =>
        activeOnly ? { userId: ownerFilter, status: 'Active' } : { userId: ownerFilter },
      localFilter: (f) => isOwner(f.userId, userId) && (!activeOnly || f.status === 'Active'),
      memList: () => getDb().fixedDeposits,
    },
    userId
  );
}

export async function queryEmergencyFund(userId: string): Promise<IEmergencyFund | null> {
  const list = await queryCollectionForUser<IEmergencyFund>(
    {
      opName: 'queryEmergencyFund',
      harnessKey: 'emergencyFunds',
      model: EmergencyFundModel,
      mongoQuery: (ownerFilter) => ({ userId: ownerFilter }),
      localFilter: (e) => isOwner(e.userId, userId),
      memList: () => getDb().emergencyFunds,
      limit: 1,
    },
    userId
  );
  return list[0] || null;
}

export async function getOrCreateEmergencyFundForUser(userId: string): Promise<IEmergencyFund> {
  const existing = await queryEmergencyFund(userId);
  if (existing) return existing;
  const ef: IEmergencyFund = {
    id: `ef-${Date.now()}`,
    userId,
    targetAmountInPaise: 10000000,
    currentBalanceInPaise: 0,
    updatedAt: new Date().toISOString(),
  };
  await persistEmergencyFund(ef);
  return ef;
}

export async function querySavingsGoals(userId: string): Promise<ISavingsGoal[]> {
  return queryCollectionForUser<ISavingsGoal>(
    {
      opName: 'querySavingsGoals',
      harnessKey: 'savingsGoals',
      model: SavingsGoalModel,
      mongoQuery: (ownerFilter) => ({ userId: ownerFilter }),
      localFilter: (s) => isOwner(s.userId, userId),
      memList: () => getDb().savingsGoals,
    },
    userId
  );
}

export async function queryNotifications(userId: string): Promise<INotification[]> {
  return queryCollectionForUser<INotification>(
    {
      opName: 'queryNotifications',
      harnessKey: 'notifications',
      model: NotificationModel,
      mongoQuery: (ownerFilter) => ({ userId: ownerFilter }),
      localFilter: (n) => isOwner(n.userId, userId),
      memList: () => getDb().notifications,
      sortSpec: { createdAt: -1 },
      localSort: (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    },
    userId
  );
}

export async function markNotificationReadForUser(id: string, userId: string): Promise<void> {
  if (isAuthoritativeMongoMode()) {
    await executeAuthoritativeMongo('markNotificationReadForUser', async (harness) => {
      if (harness?.financialStore) {
        await harness.financialStore.onWrite?.('notifications');
        const match = harness.financialStore.notifications.find((n) => n.id === id && isOwner(n.userId, userId));
        if (match) match.isRead = true;
        return;
      }
      await NotificationModel.updateOne({ id, userId: getOwnerFilter(userId) }, { $set: { isRead: true } });
    });
    return;
  }

  const notif = getDb().notifications.find((n) => n.id === id && isOwner(n.userId, userId));
  if (notif) {
    notif.isRead = true;
    saveDatabase();
  }
}

export async function markAllNotificationsReadForUser(userId: string): Promise<void> {
  if (isAuthoritativeMongoMode()) {
    await executeAuthoritativeMongo('markAllNotificationsReadForUser', async (harness) => {
      if (harness?.financialStore) {
        await harness.financialStore.onWrite?.('notifications');
        harness.financialStore.notifications
          .filter((n) => isOwner(n.userId, userId))
          .forEach((n) => { n.isRead = true; });
        return;
      }
      await NotificationModel.updateMany({ userId: getOwnerFilter(userId) }, { $set: { isRead: true } });
    });
    return;
  }

  getDb().notifications.filter((n) => isOwner(n.userId, userId)).forEach((n) => { n.isRead = true; });
  saveDatabase();
}

export async function findNotificationByIdForUser(id: string, userId: string): Promise<INotification | null> {
  const list = await queryNotifications(userId);
  return list.find((n) => n.id === id) || null;
}

export async function queryAllUsersForScheduler(specificUserId?: string): Promise<IUser[]> {
  if (isAuthoritativeMongoMode()) {
    return executeAuthoritativeMongo('queryAllUsersForScheduler', async (harness) => {
      if (harness?.financialStore?.users) {
        await harness.financialStore.onRead?.('users');
        const list = harness.financialStore.users;
        return (specificUserId ? list.filter((u) => isOwner(u.id, specificUserId)) : list).map((u) => ({ ...u }));
      }
      const docs = specificUserId
        ? await UserModel.find({ id: getOwnerFilter(specificUserId) }).lean()
        : await UserModel.find({}).lean();
      return docs.map((d) => mapAtlasUserDoc(d));
    });
  }

  const users = getDb().users;
  return (specificUserId ? users.filter((u) => isOwner(u.id, specificUserId)) : users).map((u) => ({ ...u }));
}

// ================= TRANSACTIONAL FINANCIAL LEDGER COORDINATOR ================= //

export interface FinancialTxContext {
  upsertUser: (user: IUser) => Promise<void>;
  listBanks: (userId: string) => Promise<IBankAccount[]>;
  getBank: (id: string, userId: string) => Promise<IBankAccount | null>;
  upsertBank: (bank: IBankAccount) => Promise<void>;
  getCashWallet: (userId: string) => Promise<ICashWallet | null>;
  upsertCashWallet: (wallet: ICashWallet) => Promise<void>;
  getCreditCard: (id: string, userId: string) => Promise<ICreditCard | null>;
  upsertCreditCard: (card: ICreditCard) => Promise<void>;
  getTransaction: (id: string, userId: string) => Promise<ITransaction | null>;
  findTxByIdempotencyKey: (userId: string, key: string) => Promise<ITransaction | null>;
  upsertTransaction: (tx: ITransaction) => Promise<void>;
  removeTransaction: (id: string, userId: string) => Promise<boolean>;
  getEmergencyFund: (userId: string) => Promise<IEmergencyFund | null>;
  upsertEmergencyFund: (ef: IEmergencyFund) => Promise<void>;
  getInvestment: (id: string, userId: string) => Promise<IInvestment | null>;
  upsertInvestment: (inv: IInvestment) => Promise<void>;
  removeInvestment: (id: string, userId: string) => Promise<IInvestment | null>;
  getFixedDeposit: (id: string, userId: string) => Promise<IFixedDeposit | null>;
  upsertFixedDeposit: (fd: IFixedDeposit) => Promise<void>;
  removeFixedDeposit: (id: string, userId: string) => Promise<boolean>;
  getSavingsGoal: (id: string, userId: string) => Promise<ISavingsGoal | null>;
  upsertSavingsGoal: (goal: ISavingsGoal) => Promise<void>;
  removeSavingsGoal: (id: string, userId: string) => Promise<boolean>;
  getBudgetAllocation: (userId: string, monthYear: string) => Promise<IBudgetAllocation | null>;
  upsertBudgetAllocation: (alloc: IBudgetAllocation) => Promise<void>;
  updateUserMonthlyBudget: (userId: string, monthlyBudgetInPaise: number) => Promise<void>;
  closeAllActiveBanksAndCards: (userId: string) => Promise<{ closedBankCount: number; closedCardCount: number }>;
}

function createStoreTxContext(
  store: {
    users: IUser[];
    bankAccounts: IBankAccount[];
    cashWallets: ICashWallet[];
    creditCards: ICreditCard[];
    transactions: ITransaction[];
    budgetAllocations: IBudgetAllocation[];
    investments: IInvestment[];
    fixedDeposits: IFixedDeposit[];
    emergencyFunds: IEmergencyFund[];
    savingsGoals: ISavingsGoal[];
  },
  hooks?: { onRead?: (col: string) => Promise<void> | void; onWrite?: (col: string) => Promise<void> | void }
): FinancialTxContext {
  const upsertIn = async <T>(arr: T[], col: string, match: (x: T) => boolean, item: T, prepend = false) => {
    await hooks?.onWrite?.(col);
    const idx = arr.findIndex(match);
    if (idx >= 0) arr[idx] = { ...item };
    else if (prepend) arr.unshift({ ...item });
    else arr.push({ ...item });
  };
  return {
    upsertUser: async (user) => {
      const normalized = { ...user, email: user.email.toLowerCase().trim() };
      await upsertIn(store.users, 'users', (u) => u.id === normalized.id, normalized);
    },
    listBanks: async (userId) => {
      await hooks?.onRead?.('bankAccounts');
      return store.bankAccounts.filter((x) => isOwner(x.userId, userId)).map((x) => ({ ...x }));
    },
    getBank: async (id, userId) => {
      await hooks?.onRead?.('bankAccounts');
      const b = store.bankAccounts.find((x) => x.id === id && isOwner(x.userId, userId));
      return b ? { ...b } : null;
    },
    upsertBank: (bank) => upsertIn(store.bankAccounts, 'bankAccounts', (x) => x.id === bank.id, bank),
    getCashWallet: async (userId) => {
      await hooks?.onRead?.('cashWallets');
      const w = store.cashWallets.find((x) => isOwner(x.userId, userId));
      return w ? { ...w } : null;
    },
    upsertCashWallet: (wallet) =>
      upsertIn(store.cashWallets, 'cashWallets', (x) => x.id === wallet.id || isOwner(x.userId, wallet.userId), wallet),
    getCreditCard: async (id, userId) => {
      await hooks?.onRead?.('creditCards');
      const c = store.creditCards.find((x) => x.id === id && isOwner(x.userId, userId));
      return c ? { ...c } : null;
    },
    upsertCreditCard: (card) => upsertIn(store.creditCards, 'creditCards', (x) => x.id === card.id, card),
    getTransaction: async (id, userId) => {
      await hooks?.onRead?.('transactions');
      const t = store.transactions.find((x) => x.id === id && isOwner(x.userId, userId));
      return t ? { ...t } : null;
    },
    findTxByIdempotencyKey: async (userId, key) => {
      await hooks?.onRead?.('transactions');
      const t = store.transactions.find(
        (x) => isOwner(x.userId, userId) && isActiveTxLocal(x) && x.idempotencyKey === key
      );
      return t ? { ...t } : null;
    },
    upsertTransaction: (tx) => upsertIn(store.transactions, 'transactions', (x) => x.id === tx.id, tx, true),
    removeTransaction: async (id, userId) => {
      await hooks?.onWrite?.('transactions');
      const idx = store.transactions.findIndex((x) => x.id === id && isOwner(x.userId, userId));
      if (idx < 0) return false;
      store.transactions.splice(idx, 1);
      return true;
    },
    getEmergencyFund: async (userId) => {
      await hooks?.onRead?.('emergencyFunds');
      const ef = store.emergencyFunds.find((x) => isOwner(x.userId, userId));
      return ef ? { ...ef } : null;
    },
    upsertEmergencyFund: (ef) =>
      upsertIn(store.emergencyFunds, 'emergencyFunds', (x) => x.id === ef.id || isOwner(x.userId, ef.userId), ef),
    getInvestment: async (id, userId) => {
      await hooks?.onRead?.('investments');
      const inv = store.investments.find((x) => x.id === id && isOwner(x.userId, userId));
      return inv ? { ...inv } : null;
    },
    upsertInvestment: (inv) => upsertIn(store.investments, 'investments', (x) => x.id === inv.id, inv),
    removeInvestment: async (id, userId) => {
      await hooks?.onWrite?.('investments');
      const idx = store.investments.findIndex((x) => x.id === id && isOwner(x.userId, userId));
      if (idx < 0) return null;
      return store.investments.splice(idx, 1)[0];
    },
    getFixedDeposit: async (id, userId) => {
      await hooks?.onRead?.('fixedDeposits');
      const fd = store.fixedDeposits.find((x) => x.id === id && isOwner(x.userId, userId));
      return fd ? { ...fd } : null;
    },
    upsertFixedDeposit: (fd) => upsertIn(store.fixedDeposits, 'fixedDeposits', (x) => x.id === fd.id, fd),
    removeFixedDeposit: async (id, userId) => {
      await hooks?.onWrite?.('fixedDeposits');
      const idx = store.fixedDeposits.findIndex((x) => x.id === id && isOwner(x.userId, userId));
      if (idx < 0) return false;
      store.fixedDeposits.splice(idx, 1);
      return true;
    },
    getSavingsGoal: async (id, userId) => {
      await hooks?.onRead?.('savingsGoals');
      const g = store.savingsGoals.find((x) => x.id === id && isOwner(x.userId, userId));
      return g ? { ...g } : null;
    },
    upsertSavingsGoal: (goal) => upsertIn(store.savingsGoals, 'savingsGoals', (x) => x.id === goal.id, goal),
    removeSavingsGoal: async (id, userId) => {
      await hooks?.onWrite?.('savingsGoals');
      const idx = store.savingsGoals.findIndex((x) => x.id === id && isOwner(x.userId, userId));
      if (idx < 0) return false;
      store.savingsGoals.splice(idx, 1);
      return true;
    },
    getBudgetAllocation: async (userId, monthYear) => {
      await hooks?.onRead?.('budgetAllocations');
      const b = store.budgetAllocations.find((x) => isOwner(x.userId, userId) && x.monthYear === monthYear);
      return b ? { ...b } : null;
    },
    upsertBudgetAllocation: (alloc) =>
      upsertIn(
        store.budgetAllocations,
        'budgetAllocations',
        (x) => x.id === alloc.id || (isOwner(x.userId, alloc.userId) && x.monthYear === alloc.monthYear),
        alloc
      ),
    updateUserMonthlyBudget: async (userId, monthlyBudgetInPaise) => {
      await hooks?.onWrite?.('users');
      const u = store.users.find((x) => isOwner(x.id, userId));
      if (u) u.monthlyBudgetInPaise = monthlyBudgetInPaise;
    },
    closeAllActiveBanksAndCards: async (userId) => {
      await hooks?.onWrite?.('bankAccounts');
      await hooks?.onWrite?.('creditCards');
      let closedBankCount = 0;
      let closedCardCount = 0;
      for (const b of store.bankAccounts) {
        if (isOwner(b.userId, userId) && isActiveRecordFilter(b)) {
          b.isActive = false;
          b.status = 'Closed';
          closedBankCount++;
        }
      }
      for (const c of store.creditCards) {
        if (isOwner(c.userId, userId) && isActiveRecordFilter(c)) {
          c.isActive = false;
          c.status = 'Closed';
          closedCardCount++;
        }
      }
      return { closedBankCount, closedCardCount };
    },
  };
}

function createMongooseTxContext(session: mongoose.ClientSession): FinancialTxContext {
  const clean = <T>(doc: any): T | null => (doc ? stripMongoDoc<T>(doc) : null);
  return {
    upsertUser: async (user) => {
      const normalized = { ...user, email: user.email.toLowerCase().trim() };
      await UserModel.findOneAndUpdate(
        { id: normalized.id },
        normalized,
        { upsert: true, session }
      );
    },
    listBanks: async (userId) => {
      const docs = await BankAccountModel.find({ userId: getOwnerFilter(userId) }).session(session).lean();
      return docs.map((d) => stripMongoDoc<IBankAccount>(d));
    },
    getBank: async (id, userId) =>
      clean<IBankAccount>(await BankAccountModel.findOne({ id, userId: getOwnerFilter(userId) }).session(session).lean()),
    upsertBank: async (bank) => {
      await BankAccountModel.findOneAndUpdate({ id: bank.id }, bank, { upsert: true, session });
    },
    getCashWallet: async (userId) =>
      clean<ICashWallet>(await CashWalletModel.findOne({ userId: getOwnerFilter(userId) }).session(session).lean()),
    upsertCashWallet: async (wallet) => {
      await CashWalletModel.findOneAndUpdate(
        { $or: [{ id: wallet.id }, { userId: getOwnerFilter(wallet.userId) }] },
        wallet,
        { upsert: true, session }
      );
    },
    getCreditCard: async (id, userId) =>
      clean<ICreditCard>(await CreditCardModel.findOne({ id, userId: getOwnerFilter(userId) }).session(session).lean()),
    upsertCreditCard: async (card) => {
      await CreditCardModel.findOneAndUpdate({ id: card.id }, card, { upsert: true, session });
    },
    getTransaction: async (id, userId) =>
      clean<ITransaction>(await TransactionModel.findOne({ id, userId: getOwnerFilter(userId) }).session(session).lean()),
    findTxByIdempotencyKey: async (userId, key) =>
      clean<ITransaction>(
        await TransactionModel.findOne({
          userId: getOwnerFilter(userId),
          idempotencyKey: key,
          isDeleted: { $ne: true },
        })
          .session(session)
          .lean()
      ),
    upsertTransaction: async (tx) => {
      await TransactionModel.findOneAndUpdate({ id: tx.id }, tx, { upsert: true, session });
    },
    removeTransaction: async (id, userId) => {
      const res = await TransactionModel.deleteOne({ id, userId: getOwnerFilter(userId) }).session(session);
      return (res?.deletedCount || 0) > 0;
    },
    getEmergencyFund: async (userId) =>
      clean<IEmergencyFund>(await EmergencyFundModel.findOne({ userId: getOwnerFilter(userId) }).session(session).lean()),
    upsertEmergencyFund: async (ef) => {
      await EmergencyFundModel.findOneAndUpdate(
        { $or: [{ id: ef.id }, { userId: getOwnerFilter(ef.userId) }] },
        ef,
        { upsert: true, session }
      );
    },
    getInvestment: async (id, userId) =>
      clean<IInvestment>(await InvestmentModel.findOne({ id, userId: getOwnerFilter(userId) }).session(session).lean()),
    upsertInvestment: async (inv) => {
      await InvestmentModel.findOneAndUpdate({ id: inv.id }, inv, { upsert: true, session });
    },
    removeInvestment: async (id, userId) => {
      const existing = await InvestmentModel.findOne({ id, userId: getOwnerFilter(userId) }).session(session).lean();
      if (!existing) return null;
      await InvestmentModel.deleteOne({ id, userId: getOwnerFilter(userId) }).session(session);
      return stripMongoDoc<IInvestment>(existing);
    },
    getFixedDeposit: async (id, userId) =>
      clean<IFixedDeposit>(await FixedDepositModel.findOne({ id, userId: getOwnerFilter(userId) }).session(session).lean()),
    upsertFixedDeposit: async (fd) => {
      await FixedDepositModel.findOneAndUpdate({ id: fd.id }, fd, { upsert: true, session });
    },
    removeFixedDeposit: async (id, userId) => {
      const res = await FixedDepositModel.deleteOne({ id, userId: getOwnerFilter(userId) }).session(session);
      return (res?.deletedCount || 0) > 0;
    },
    getSavingsGoal: async (id, userId) =>
      clean<ISavingsGoal>(await SavingsGoalModel.findOne({ id, userId: getOwnerFilter(userId) }).session(session).lean()),
    upsertSavingsGoal: async (goal) => {
      await SavingsGoalModel.findOneAndUpdate({ id: goal.id }, goal, { upsert: true, session });
    },
    removeSavingsGoal: async (id, userId) => {
      const res = await SavingsGoalModel.deleteOne({ id, userId: getOwnerFilter(userId) }).session(session);
      return (res?.deletedCount || 0) > 0;
    },
    getBudgetAllocation: async (userId, monthYear) =>
      clean<IBudgetAllocation>(
        await BudgetAllocationModel.findOne({ userId: getOwnerFilter(userId), monthYear }).session(session).lean()
      ),
    upsertBudgetAllocation: async (alloc) => {
      await BudgetAllocationModel.findOneAndUpdate(
        { $or: [{ id: alloc.id }, { userId: getOwnerFilter(alloc.userId), monthYear: alloc.monthYear }] },
        alloc,
        { upsert: true, session }
      );
    },
    updateUserMonthlyBudget: async (userId, monthlyBudgetInPaise) => {
      await UserModel.updateMany({ id: getOwnerFilter(userId) }, { $set: { monthlyBudgetInPaise } }, { session });
    },
    closeAllActiveBanksAndCards: async (userId) => {
      const ownerFilter = getOwnerFilter(userId);
      const bankRes = await BankAccountModel.updateMany(
        { userId: ownerFilter, isActive: { $ne: false }, status: { $ne: 'Closed' } },
        { $set: { isActive: false, status: 'Closed' } },
        { session }
      );
      const cardRes = await CreditCardModel.updateMany(
        { userId: ownerFilter, isActive: { $ne: false }, status: { $ne: 'Closed' } },
        { $set: { isActive: false, status: 'Closed' } },
        { session }
      );
      return {
        closedBankCount: bankRes?.modifiedCount || 0,
        closedCardCount: cardRes?.modifiedCount || 0,
      };
    },
  };
}

export async function runAuthoritativeFinancialTransaction<T>(
  opName: string,
  runner: (tx: FinancialTxContext) => Promise<T>
): Promise<T> {
  if (isAuthoritativeMongoMode()) {
    return executeAuthoritativeMongo(opName, async (harness) => {
      if (harness?.financialStore) {
        const fsStore = harness.financialStore;
        const snapshot = {
          users: (fsStore.users || []).map((x) => ({ ...x })),
          bankAccounts: fsStore.bankAccounts.map((x) => ({ ...x })),
          cashWallets: fsStore.cashWallets.map((x) => ({ ...x })),
          creditCards: fsStore.creditCards.map((x) => ({ ...x })),
          transactions: fsStore.transactions.map((x) => ({ ...x })),
          budgetAllocations: fsStore.budgetAllocations.map((x) => ({ ...x })),
          investments: fsStore.investments.map((x) => ({ ...x })),
          fixedDeposits: fsStore.fixedDeposits.map((x) => ({ ...x })),
          emergencyFunds: fsStore.emergencyFunds.map((x) => ({ ...x })),
          savingsGoals: fsStore.savingsGoals.map((x) => ({ ...x })),
        };
        const workingUsers = fsStore.users || [];
        const ctx = createStoreTxContext(
          { ...fsStore, users: workingUsers },
          { onRead: fsStore.onRead, onWrite: fsStore.onWrite }
        );
        try {
          return await runner(ctx);
        } catch (err) {
          if (fsStore.users) fsStore.users = snapshot.users;
          fsStore.bankAccounts = snapshot.bankAccounts;
          fsStore.cashWallets = snapshot.cashWallets;
          fsStore.creditCards = snapshot.creditCards;
          fsStore.transactions = snapshot.transactions;
          fsStore.budgetAllocations = snapshot.budgetAllocations;
          fsStore.investments = snapshot.investments;
          fsStore.fixedDeposits = snapshot.fixedDeposits;
          fsStore.emergencyFunds = snapshot.emergencyFunds;
          fsStore.savingsGoals = snapshot.savingsGoals;
          throw err;
        }
      }

      const session = await mongoose.startSession();
      try {
        let output!: T;
        await session.withTransaction(async () => {
          output = await runner(createMongooseTxContext(session));
        });
        return output;
      } finally {
        await session.endSession();
      }
    });
  }

  // Local-only / non-Mongo isolated test mode: snapshot + atomic rollback + saveDatabase only on commit.
  const db = getDb();
  const snapshot = {
    users: db.users.map((x) => ({ ...x })),
    bankAccounts: db.bankAccounts.map((x) => ({ ...x })),
    cashWallets: db.cashWallets.map((x) => ({ ...x })),
    creditCards: db.creditCards.map((x) => ({ ...x })),
    transactions: db.transactions.map((x) => ({ ...x })),
    budgetAllocations: db.budgetAllocations.map((x) => ({ ...x })),
    investments: db.investments.map((x) => ({ ...x })),
    fixedDeposits: db.fixedDeposits.map((x) => ({ ...x })),
    emergencyFunds: db.emergencyFunds.map((x) => ({ ...x })),
    savingsGoals: db.savingsGoals.map((x) => ({ ...x })),
  };
  try {
    const res = await runner(createStoreTxContext(db));
    saveDatabase();
    return res;
  } catch (err) {
    db.users = snapshot.users;
    db.bankAccounts = snapshot.bankAccounts;
    db.cashWallets = snapshot.cashWallets;
    db.creditCards = snapshot.creditCards;
    db.transactions = snapshot.transactions;
    db.budgetAllocations = snapshot.budgetAllocations;
    db.investments = snapshot.investments;
    db.fixedDeposits = snapshot.fixedDeposits;
    db.emergencyFunds = snapshot.emergencyFunds;
    db.savingsGoals = snapshot.savingsGoals;
    throw err;
  }
}

async function applyLedgerEffectsInTx(ctx: FinancialTxContext, tx: ITransaction, userId: string): Promise<void> {
  const { type, amountInPaise, sourceAccountId, destinationAccountId, creditCardId, paymentMethod } = tx;
  const adjustBank = async (bankId: string, delta: number, label: string) => {
    const bank = await ctx.getBank(bankId, userId);
    if (!bank) throw new FinancialValidationError(`${label} not found or unauthorized`, 404);
    bank.balanceInPaise += delta;
    await ctx.upsertBank(bank);
  };
  const creditCash = async (delta: number, createIfMissing: boolean) => {
    let cash = await ctx.getCashWallet(userId);
    if (!cash) {
      if (!createIfMissing) return;
      cash = { id: generateSecureId('cash'), userId, balanceInPaise: 0, updatedAt: new Date().toISOString() };
    }
    cash.balanceInPaise += delta;
    cash.updatedAt = new Date().toISOString();
    await ctx.upsertCashWallet(cash);
  };

  switch (type) {
    case 'income':
      if (destinationAccountId) await adjustBank(destinationAccountId, amountInPaise, 'Receiving bank account');
      else if (paymentMethod === 'Cash') await creditCash(amountInPaise, true);
      break;
    case 'expense':
      if (paymentMethod === 'Cash') await creditCash(-amountInPaise, false);
      else if (sourceAccountId) await adjustBank(sourceAccountId, -amountInPaise, 'Source bank account');
      break;
    case 'credit_card_expense': {
      if (!creditCardId) throw new FinancialValidationError('Credit card must be specified for credit card expense', 400);
      const card = await ctx.getCreditCard(creditCardId, userId);
      if (!card) throw new FinancialValidationError('Credit card not found or unauthorized', 404);
      card.outstandingBalanceInPaise += amountInPaise;
      card.availableCreditInPaise = card.creditLimitInPaise - card.outstandingBalanceInPaise;
      await ctx.upsertCreditCard(card);
      break;
    }
    case 'credit_card_payment': {
      if (!creditCardId || !sourceAccountId) {
        throw new FinancialValidationError('Credit card and source bank account required for bill payment', 400);
      }
      await adjustBank(sourceAccountId, -amountInPaise, 'Source bank account');
      const card = await ctx.getCreditCard(creditCardId, userId);
      if (!card) throw new FinancialValidationError('Credit card not found or unauthorized', 404);
      card.outstandingBalanceInPaise = Math.max(0, card.outstandingBalanceInPaise - amountInPaise);
      card.availableCreditInPaise = card.creditLimitInPaise - card.outstandingBalanceInPaise;
      card.lastPaymentDate = tx.date;
      card.lastPaymentAmountInPaise = amountInPaise;
      await ctx.upsertCreditCard(card);
      break;
    }
    case 'transfer':
      if (!sourceAccountId || !destinationAccountId || sourceAccountId === destinationAccountId) {
        throw new FinancialValidationError('Distinct source and destination accounts are required for transfer', 400);
      }
      await adjustBank(sourceAccountId, -amountInPaise, 'Source bank account');
      await adjustBank(destinationAccountId, amountInPaise, 'Destination bank account');
      break;
    case 'cash_withdrawal':
      if (!sourceAccountId) throw new FinancialValidationError('Source bank account required for cash withdrawal', 400);
      await adjustBank(sourceAccountId, -amountInPaise, 'Source bank account');
      await creditCash(amountInPaise, true);
      break;
    case 'cash_deposit': {
      if (!destinationAccountId) throw new FinancialValidationError('Destination bank account required for cash deposit', 400);
      const cash = await ctx.getCashWallet(userId);
      if (!cash || cash.balanceInPaise < amountInPaise) {
        throw new FinancialValidationError('Insufficient Cash in Hand balance for this transfer', 400);
      }
      await creditCash(-amountInPaise, false);
      await adjustBank(destinationAccountId, amountInPaise, 'Destination bank account');
      break;
    }
    case 'emergency_deposit': {
      if (sourceAccountId) await adjustBank(sourceAccountId, -amountInPaise, 'Source bank account');
      else if (paymentMethod === 'Cash') await creditCash(-amountInPaise, false);
      const ef = (await ctx.getEmergencyFund(userId)) || {
        id: `ef-${Date.now()}`,
        userId,
        targetAmountInPaise: 10000000,
        currentBalanceInPaise: 0,
        updatedAt: new Date().toISOString(),
      };
      ef.currentBalanceInPaise += amountInPaise;
      ef.updatedAt = new Date().toISOString();
      await ctx.upsertEmergencyFund(ef);
      break;
    }
    case 'emergency_withdrawal': {
      const ef = await ctx.getEmergencyFund(userId);
      if (ef) {
        ef.currentBalanceInPaise = Math.max(0, ef.currentBalanceInPaise - amountInPaise);
        ef.updatedAt = new Date().toISOString();
        await ctx.upsertEmergencyFund(ef);
      }
      if (destinationAccountId) await adjustBank(destinationAccountId, amountInPaise, 'Destination bank account');
      break;
    }
    case 'investment_deposit':
      if (paymentMethod === 'Credit Card') {
        if (!creditCardId) {
          throw new FinancialValidationError('Credit card must be specified for credit card investment contribution', 400);
        }
        const card = await ctx.getCreditCard(creditCardId, userId);
        if (!card) throw new FinancialValidationError('Selected credit card not found or unauthorized', 404);
        if (!isActiveRecordFilter(card)) {
          throw new FinancialValidationError('Cannot charge investment contribution to a closed or deactivated credit card', 400);
        }
        card.outstandingBalanceInPaise += amountInPaise;
        card.availableCreditInPaise = card.creditLimitInPaise - card.outstandingBalanceInPaise;
        await ctx.upsertCreditCard(card);
      } else if (sourceAccountId) {
        await adjustBank(sourceAccountId, -amountInPaise, 'Source bank account');
      } else if (paymentMethod === 'Cash') {
        await creditCash(-amountInPaise, false);
      }
      break;
    case 'savings_deposit':
      if (sourceAccountId) await adjustBank(sourceAccountId, -amountInPaise, 'Source bank account');
      break;
    case 'fd_withdrawal':
      if (destinationAccountId) await adjustBank(destinationAccountId, amountInPaise, 'Destination bank account');
      else if (paymentMethod === 'Cash') await creditCash(amountInPaise, true);
      else throw new FinancialValidationError('Destination bank account or Cash wallet required for FD withdrawal', 400);
      break;
    case 'borrowing_inflow':
    case 'loan_recovery':
    case 'deposit_refund':
      if (destinationAccountId) await adjustBank(destinationAccountId, amountInPaise, 'Destination bank account');
      else if (paymentMethod === 'Cash') await creditCash(amountInPaise, true);
      break;
    case 'loan_repayment':
    case 'lending_outflow':
    case 'deposit_paid':
      if (paymentMethod === 'Cash') {
        const cash = await ctx.getCashWallet(userId);
        if (!cash || cash.balanceInPaise < amountInPaise) {
          throw new FinancialValidationError('Insufficient Cash in Hand balance for this operation', 400);
        }
        await creditCash(-amountInPaise, false);
      } else if (sourceAccountId) {
        const bank = await ctx.getBank(sourceAccountId, userId);
        if (!bank) throw new FinancialValidationError('Source bank account not found or unauthorized', 404);
        if (bank.balanceInPaise < amountInPaise) {
          throw new FinancialValidationError('Insufficient bank account balance for this operation', 400);
        }
        await adjustBank(sourceAccountId, -amountInPaise, 'Source bank account');
      }
      break;
  }
}

async function reverseLedgerEffectsInTx(ctx: FinancialTxContext, tx: ITransaction, userId: string): Promise<void> {
  const { type, amountInPaise, sourceAccountId, destinationAccountId, creditCardId, paymentMethod } = tx;
  const adjustBankIfPresent = async (bankId: string, delta: number) => {
    const bank = await ctx.getBank(bankId, userId);
    if (bank) {
      bank.balanceInPaise += delta;
      await ctx.upsertBank(bank);
    }
  };
  const adjustCashIfPresent = async (delta: number) => {
    const cash = await ctx.getCashWallet(userId);
    if (cash) {
      cash.balanceInPaise += delta;
      cash.updatedAt = new Date().toISOString();
      await ctx.upsertCashWallet(cash);
    }
  };

  switch (type) {
    case 'income':
      if (destinationAccountId) await adjustBankIfPresent(destinationAccountId, -amountInPaise);
      else if (paymentMethod === 'Cash') await adjustCashIfPresent(-amountInPaise);
      break;
    case 'expense':
      if (paymentMethod === 'Cash') await adjustCashIfPresent(amountInPaise);
      else if (sourceAccountId) await adjustBankIfPresent(sourceAccountId, amountInPaise);
      break;
    case 'credit_card_expense':
      if (creditCardId) {
        const card = await ctx.getCreditCard(creditCardId, userId);
        if (card) {
          card.outstandingBalanceInPaise = Math.max(0, card.outstandingBalanceInPaise - amountInPaise);
          card.availableCreditInPaise = card.creditLimitInPaise - card.outstandingBalanceInPaise;
          await ctx.upsertCreditCard(card);
        }
      }
      break;
    case 'credit_card_payment':
      if (sourceAccountId) await adjustBankIfPresent(sourceAccountId, amountInPaise);
      if (creditCardId) {
        const card = await ctx.getCreditCard(creditCardId, userId);
        if (card) {
          card.outstandingBalanceInPaise += amountInPaise;
          card.availableCreditInPaise = card.creditLimitInPaise - card.outstandingBalanceInPaise;
          await ctx.upsertCreditCard(card);
        }
      }
      break;
    case 'transfer':
      if (sourceAccountId) await adjustBankIfPresent(sourceAccountId, amountInPaise);
      if (destinationAccountId) await adjustBankIfPresent(destinationAccountId, -amountInPaise);
      break;
    case 'cash_withdrawal':
      if (sourceAccountId) await adjustBankIfPresent(sourceAccountId, amountInPaise);
      await adjustCashIfPresent(-amountInPaise);
      break;
    case 'cash_deposit':
      await adjustCashIfPresent(amountInPaise);
      if (destinationAccountId) await adjustBankIfPresent(destinationAccountId, -amountInPaise);
      break;
    case 'emergency_deposit':
      if (sourceAccountId) await adjustBankIfPresent(sourceAccountId, amountInPaise);
      else if (paymentMethod === 'Cash') await adjustCashIfPresent(amountInPaise);
      {
        const ef = await ctx.getEmergencyFund(userId);
        if (ef) {
          ef.currentBalanceInPaise = Math.max(0, ef.currentBalanceInPaise - amountInPaise);
          await ctx.upsertEmergencyFund(ef);
        }
      }
      break;
    case 'emergency_withdrawal':
      if (destinationAccountId) await adjustBankIfPresent(destinationAccountId, -amountInPaise);
      {
        const ef = await ctx.getEmergencyFund(userId);
        if (ef) {
          ef.currentBalanceInPaise += amountInPaise;
          await ctx.upsertEmergencyFund(ef);
        }
      }
      break;
    case 'investment_deposit':
      if (paymentMethod === 'Credit Card' && creditCardId) {
        const card = await ctx.getCreditCard(creditCardId, userId);
        if (card) {
          card.outstandingBalanceInPaise = Math.max(0, card.outstandingBalanceInPaise - amountInPaise);
          card.availableCreditInPaise = card.creditLimitInPaise - card.outstandingBalanceInPaise;
          await ctx.upsertCreditCard(card);
        }
      } else if (sourceAccountId) {
        await adjustBankIfPresent(sourceAccountId, amountInPaise);
      } else if (paymentMethod === 'Cash') {
        await adjustCashIfPresent(amountInPaise);
      }
      break;
    case 'savings_deposit':
      if (sourceAccountId) await adjustBankIfPresent(sourceAccountId, amountInPaise);
      break;
    case 'fd_withdrawal':
      if (destinationAccountId) await adjustBankIfPresent(destinationAccountId, -amountInPaise);
      else if (paymentMethod === 'Cash') await adjustCashIfPresent(-amountInPaise);
      break;
    case 'borrowing_inflow':
    case 'loan_recovery':
    case 'deposit_refund':
      if (destinationAccountId) await adjustBankIfPresent(destinationAccountId, -amountInPaise);
      else if (paymentMethod === 'Cash') await adjustCashIfPresent(-amountInPaise);
      break;
    case 'loan_repayment':
    case 'lending_outflow':
    case 'deposit_paid':
      if (sourceAccountId) await adjustBankIfPresent(sourceAccountId, amountInPaise);
      else if (paymentMethod === 'Cash') await adjustCashIfPresent(amountInPaise);
      break;
  }
}

export async function resetFinancialSetupForUserAtomic(
  userId: string
): Promise<{ closedBankCount: number; closedCardCount: number }> {
  return runAuthoritativeFinancialTransaction('resetFinancialSetup', async (ctx) => {
    return ctx.closeAllActiveBanksAndCards(userId);
  });
}

export async function activateVerifiedUserWithStarterAccountsAtomic(params: {
  existingUser: IUser | null;
  verification: IEmailVerification;
  cleanEmail: string;
}): Promise<IUser> {
  return runAuthoritativeFinancialTransaction('activateVerifiedUserWithStarterAccounts', async (ctx) => {
    let activeUser: IUser;
    if (params.existingUser) {
      activeUser = {
        ...params.existingUser,
        isVerified: true,
        passwordHash: params.verification.passwordHash || params.existingUser.passwordHash,
        name: params.verification.name || params.existingUser.name,
        verificationOtp: undefined,
        verificationToken: undefined,
      };
      await ctx.upsertUser(activeUser);
    } else {
      activeUser = {
        id: generateSecureId('user'),
        name: params.verification.name,
        email: params.cleanEmail,
        passwordHash: params.verification.passwordHash,
        isVerified: true,
        accountStatus: 'active',
        failedLoginAttempts: 0,
        lockUntil: null,
        currency: 'INR',
        monthlyBudgetInPaise: 4000000,
        reminderDayOfMonth: 25,
        emailNotificationsEnabled: true,
        createdAt: new Date().toISOString(),
      };
      await ctx.upsertUser(activeUser);
    }

    const userId = activeUser.id;
    const cleanName = activeUser.name || 'FinPulse User';
    const existingBanks = await ctx.listBanks(userId);
    if (existingBanks.length === 0) {
      await ctx.upsertBank({
        id: generateSecureId('bank'),
        userId,
        bankName: 'Primary Bank',
        accountHolderName: cleanName,
        accountType: 'Savings',
        accountNickname: 'Primary Savings',
        accountNumberMasked: '•••• 1234',
        balanceInPaise: 0,
        openingBalanceInPaise: 0,
        isActive: true,
        createdAt: new Date().toISOString(),
      });
    }

    const existingCash = await ctx.getCashWallet(userId);
    if (!existingCash) {
      await ctx.upsertCashWallet({
        id: generateSecureId('cash'),
        userId,
        balanceInPaise: 0,
        notes: 'Primary Cash Wallet',
        updatedAt: new Date().toISOString(),
      });
    }

    const now = new Date();
    const currentMonthYear = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const existingBudget = await ctx.getBudgetAllocation(userId, currentMonthYear);
    if (!existingBudget) {
      await ctx.upsertBudgetAllocation({
        id: `budget-${userId}-${currentMonthYear}`,
        userId,
        monthYear: currentMonthYear,
        essentialBudgetInPaise: 2000000,
        funBudgetInPaise: 500000,
        investmentBudgetInPaise: 500000,
        emergencyBudgetInPaise: 500000,
        savingsBudgetInPaise: 500000,
        carryForwardEnabled: false,
      });
    }

    const existingEf = await ctx.getEmergencyFund(userId);
    if (!existingEf) {
      await ctx.upsertEmergencyFund({
        id: generateSecureId('ef'),
        userId,
        targetAmountInPaise: 10000000,
        currentBalanceInPaise: 0,
        updatedAt: new Date().toISOString(),
      });
    }

    return activeUser;
  });
}

export async function updateBankAccountForUser(
  id: string,
  userId: string,
  updater: (bank: IBankAccount) => void,
  expectedUpdatedAt?: string
): Promise<IBankAccount> {
  return runAuthoritativeFinancialTransaction('updateBankAccount', async (ctx) => {
    const bank = await ctx.getBank(id, userId);
    if (!bank) throw new FinancialValidationError('Account not found', 404);
    if (expectedUpdatedAt && bank.updatedAt && bank.updatedAt !== expectedUpdatedAt) {
      throw new FinancialValidationError(
        'Bank account was updated on the server since your last sync.',
        409,
        'SYNC_CONFLICT',
        { serverRecord: bank }
      );
    }
    updater(bank);
    bank.updatedAt = new Date().toISOString();
    await ctx.upsertBank(bank);
    return bank;
  });
}

export async function adjustCashWalletForUser(
  userId: string,
  newBalanceInPaise: number,
  notes: string
): Promise<ICashWallet> {
  return runAuthoritativeFinancialTransaction('adjustCashWallet', async (ctx) => {
    let wallet = await ctx.getCashWallet(userId);
    if (!wallet) {
      wallet = {
        id: generateSecureId('cash'),
        userId,
        balanceInPaise: 0,
        notes: 'Physical cash on hand',
        updatedAt: new Date().toISOString(),
      };
    }
    wallet.balanceInPaise = Math.round(newBalanceInPaise);
    wallet.notes = notes;
    wallet.updatedAt = new Date().toISOString();
    await ctx.upsertCashWallet(wallet);
    return wallet;
  });
}

export async function updateCreditCardForUser(
  id: string,
  userId: string,
  updater: (card: ICreditCard) => void,
  expectedUpdatedAt?: string
): Promise<ICreditCard> {
  return runAuthoritativeFinancialTransaction('updateCreditCard', async (ctx) => {
    const card = await ctx.getCreditCard(id, userId);
    if (!card) throw new FinancialValidationError('Credit card not found or unauthorized', 404);
    if (expectedUpdatedAt && card.updatedAt && card.updatedAt !== expectedUpdatedAt) {
      throw new FinancialValidationError(
        'Credit card was updated on the server since your last sync.',
        409,
        'SYNC_CONFLICT',
        { serverRecord: card }
      );
    }
    updater(card);
    card.updatedAt = new Date().toISOString();
    await ctx.upsertCreditCard(card);
    return card;
  });
}

export async function payCreditCardBillAtomic(
  userId: string,
  input: { creditCardId: string; sourceAccountId: string; paymentAmountInPaise: number; notes?: string; idempotencyKey?: string }
): Promise<{ transaction: ITransaction; card: ICreditCard; bank: IBankAccount }> {
  return runAuthoritativeFinancialTransaction('payCreditCardBill', async (ctx) => {
    if (input.idempotencyKey) {
      const dup = await ctx.findTxByIdempotencyKey(userId, input.idempotencyKey);
      if (dup) {
        throw new FinancialValidationError('Duplicate bill payment prevented.', 409, 'DUPLICATE_IDEMPOTENCY_KEY', { transaction: dup });
      }
    }
    const card = await ctx.getCreditCard(input.creditCardId, userId);
    const bank = await ctx.getBank(input.sourceAccountId, userId);
    if (!card || !bank) {
      throw new FinancialValidationError('Credit card or source bank not found', 404);
    }
    if (!isActiveRecordFilter(bank)) {
      throw new FinancialValidationError('Cannot pay credit card bill using a closed bank account', 400);
    }
    const amt = Math.round(Number(input.paymentAmountInPaise));
    if (!Number.isFinite(amt) || amt <= 0) {
      throw new FinancialValidationError('Valid positive payment amount is required', 400);
    }
    if (bank.balanceInPaise < amt) {
      throw new FinancialValidationError('Insufficient bank account balance to complete bill payment', 400);
    }

    const tx: ITransaction = {
      id: `tx-bill-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
      userId,
      date: new Date().toISOString(),
      type: 'credit_card_payment',
      mainCategory: 'Liability Settlement',
      subCategory: 'Credit Card Bill Payment',
      amountInPaise: amt,
      paymentMethod: 'Bank Account',
      sourceAccountId: input.sourceAccountId,
      creditCardId: input.creditCardId,
      description: `Bill Payment for ${card.cardName}`,
      notes: input.notes || 'Settlement of outstanding balance',
      status: 'Completed',
      idempotencyKey: input.idempotencyKey,
      createdAt: new Date().toISOString(),
    };

    await applyLedgerEffectsInTx(ctx, tx, userId);
    await ctx.upsertTransaction(tx);
    const updatedCard = (await ctx.getCreditCard(card.id, userId))!;
    const updatedBank = (await ctx.getBank(bank.id, userId))!;
    return { transaction: tx, card: updatedCard, bank: updatedBank };
  });
}

export async function recordTransferAtomic(
  userId: string,
  input: {
    transferType: 'cash_to_bank' | 'bank_to_bank';
    sourceAccountId?: string;
    destinationAccountId: string;
    amountInPaise: number;
    description?: string;
    notes?: string;
    dateIso: string;
    idempotencyKey?: string;
  }
): Promise<{
  transaction: ITransaction;
  cash?: ICashWallet | null;
  sourceAccount?: IBankAccount | null;
  destinationAccount: IBankAccount;
}> {
  return runAuthoritativeFinancialTransaction('recordTransfer', async (ctx) => {
    if (input.idempotencyKey) {
      const dup = await ctx.findTxByIdempotencyKey(userId, input.idempotencyKey);
      if (dup) {
        throw new FinancialValidationError(
          'Duplicate transfer prevented. This transfer was already processed.',
          409,
          'DUPLICATE_IDEMPOTENCY_KEY',
          { transaction: dup }
        );
      }
    }

    const destBank = await ctx.getBank(input.destinationAccountId, userId);
    if (!destBank) {
      throw new FinancialValidationError('Destination bank account not found or unauthorized.', 404);
    }
    if (!isActiveRecordFilter(destBank)) {
      throw new FinancialValidationError('Cannot transfer funds into a closed bank account.', 400);
    }

    if (input.transferType === 'cash_to_bank') {
      const cashWallet = await ctx.getCashWallet(userId);
      const availableCash = cashWallet ? Number(cashWallet.balanceInPaise) || 0 : 0;
      if (!cashWallet || availableCash < input.amountInPaise) {
        const availFormatted = (availableCash / 100).toLocaleString('en-IN', { style: 'currency', currency: 'INR' });
        throw new FinancialValidationError(`Insufficient Cash in Hand balance. Available: ${availFormatted}`, 400);
      }

      const tx: ITransaction = {
        id: `tx-c2b-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        userId,
        date: input.dateIso,
        type: 'cash_deposit',
        mainCategory: 'Transfer',
        subCategory: 'Cash to Bank Transfer',
        amountInPaise: input.amountInPaise,
        paymentMethod: 'Cash',
        destinationAccountId: destBank.id,
        description: (input.description && input.description.trim()) || `Cash to ${destBank.bankName}`,
        notes: input.notes ? input.notes.trim() : undefined,
        status: 'Completed',
        idempotencyKey: input.idempotencyKey,
        createdAt: new Date().toISOString(),
      };
      await applyLedgerEffectsInTx(ctx, tx, userId);
      await ctx.upsertTransaction(tx);
      return {
        transaction: tx,
        cash: await ctx.getCashWallet(userId),
        destinationAccount: (await ctx.getBank(destBank.id, userId))!,
      };
    }

    if (!input.sourceAccountId || input.sourceAccountId === input.destinationAccountId) {
      throw new FinancialValidationError('Valid distinct source bank account is required.', 400);
    }
    const srcBank = await ctx.getBank(input.sourceAccountId, userId);
    if (!srcBank) {
      throw new FinancialValidationError('Source bank account not found or unauthorized.', 404);
    }
    if (!isActiveRecordFilter(srcBank)) {
      throw new FinancialValidationError('Cannot transfer funds from a closed bank account.', 400);
    }

    const tx: ITransaction = {
      id: `tx-b2b-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
      userId,
      date: input.dateIso,
      type: 'transfer',
      mainCategory: 'Transfer',
      subCategory: 'Bank to Bank Transfer',
      amountInPaise: input.amountInPaise,
      paymentMethod: 'Bank Account',
      sourceAccountId: srcBank.id,
      destinationAccountId: destBank.id,
      description: (input.description && input.description.trim()) || `${srcBank.bankName} to ${destBank.bankName}`,
      notes: input.notes ? input.notes.trim() : undefined,
      status: 'Completed',
      idempotencyKey: input.idempotencyKey,
      createdAt: new Date().toISOString(),
    };
    await applyLedgerEffectsInTx(ctx, tx, userId);
    await ctx.upsertTransaction(tx);
    return {
      transaction: tx,
      sourceAccount: (await ctx.getBank(srcBank.id, userId))!,
      destinationAccount: (await ctx.getBank(destBank.id, userId))!,
    };
  });
}

export async function createTransactionAtomic(
  userId: string,
  input: {
    type: ITransaction['type'];
    mainCategory?: string;
    subCategory?: string;
    customSubCategory?: string;
    amountInPaise: number;
    paymentMethod: ITransaction['paymentMethod'];
    sourceAccountId?: string;
    destinationAccountId?: string;
    creditCardId?: string;
    description?: string;
    notes?: string;
    dateIso: string;
    idempotencyKey?: string;
  }
): Promise<ITransaction> {
  return runAuthoritativeFinancialTransaction('createTransaction', async (ctx) => {
    if (input.idempotencyKey) {
      const dup = await ctx.findTxByIdempotencyKey(userId, input.idempotencyKey);
      if (dup) {
        throw new FinancialValidationError('Duplicate transaction prevented.', 409, 'DUPLICATE_IDEMPOTENCY_KEY', { transaction: dup });
      }
    }

    let effectiveCreditCardId: string | undefined;
    let effectiveSourceAccountId: string | undefined;
    let effectiveDestinationAccountId: string | undefined;

    if (input.paymentMethod === 'Credit Card' || input.type === 'credit_card_expense') {
      if (!input.creditCardId || !input.creditCardId.trim()) {
        throw new FinancialValidationError('Please select a valid credit card', 400);
      }
      const card = await ctx.getCreditCard(input.creditCardId.trim(), userId);
      if (!card) {
        throw new FinancialValidationError('Selected credit card not found or unauthorized', 404);
      }
      if (!isActiveRecordFilter(card)) {
        throw new FinancialValidationError('Cannot charge new expenses to a closed or deactivated credit card', 400);
      }
      effectiveCreditCardId = card.id;
    } else if (input.type === 'transfer') {
      if (!input.sourceAccountId || !input.destinationAccountId || input.sourceAccountId === input.destinationAccountId) {
        throw new FinancialValidationError('Select two different accounts for transfer', 400);
      }
      const srcBank = await ctx.getBank(input.sourceAccountId, userId);
      const destBank = await ctx.getBank(input.destinationAccountId, userId);
      if (!srcBank || !destBank) {
        throw new FinancialValidationError('Bank accounts for transfer not found or unauthorized', 404);
      }
      if (!isActiveRecordFilter(srcBank)) {
        throw new FinancialValidationError('Cannot transfer funds from a closed bank account', 400);
      }
      if (!isActiveRecordFilter(destBank)) {
        throw new FinancialValidationError('Cannot transfer funds to a closed bank account', 400);
      }
      effectiveSourceAccountId = srcBank.id;
      effectiveDestinationAccountId = destBank.id;
    } else if (input.type === 'cash_deposit') {
      if (!input.destinationAccountId) {
        throw new FinancialValidationError('Destination bank account is required for cash deposit', 400);
      }
      const destBank = await ctx.getBank(input.destinationAccountId, userId);
      if (!destBank) {
        throw new FinancialValidationError('Destination bank account not found or unauthorized', 404);
      }
      if (!isActiveRecordFilter(destBank)) {
        throw new FinancialValidationError('Cannot deposit cash into a closed bank account', 400);
      }
      const cashWallet = await ctx.getCashWallet(userId);
      const availableCash = cashWallet ? Number(cashWallet.balanceInPaise) || 0 : 0;
      if (!cashWallet || availableCash < input.amountInPaise) {
        const availFormatted = (availableCash / 100).toLocaleString('en-IN', { style: 'currency', currency: 'INR' });
        throw new FinancialValidationError(`Insufficient Cash in Hand balance. Available: ${availFormatted}`, 400);
      }
      effectiveDestinationAccountId = destBank.id;
    } else {
      if (input.paymentMethod === 'Bank Account' && input.type === 'expense' && !input.sourceAccountId) {
        throw new FinancialValidationError('Please select a source bank account', 400);
      }
      if (input.sourceAccountId && (input.paymentMethod !== 'Cash' || input.type === 'cash_withdrawal')) {
        const bank = await ctx.getBank(input.sourceAccountId, userId);
        if (!bank) throw new FinancialValidationError('Selected bank account not found or unauthorized', 404);
        if (!isActiveRecordFilter(bank)) throw new FinancialValidationError('Cannot transact using a closed bank account', 400);
        effectiveSourceAccountId = bank.id;
      }
      if (
        input.destinationAccountId &&
        (input.paymentMethod !== 'Cash' ||
          input.type === 'fd_withdrawal' ||
          input.type === 'emergency_withdrawal')
      ) {
        const bank = await ctx.getBank(input.destinationAccountId, userId);
        if (!bank) throw new FinancialValidationError('Receiving bank account not found or unauthorized', 404);
        if (!isActiveRecordFilter(bank)) throw new FinancialValidationError('Cannot deposit funds into a closed bank account', 400);
        effectiveDestinationAccountId = bank.id;
      }
    }

    const resolvedType: ITransaction['type'] =
      input.mainCategory === 'Investment'
        ? 'investment_deposit'
        : input.paymentMethod === 'Credit Card'
        ? 'credit_card_expense'
        : input.type;

    const nowIso = new Date().toISOString();
    const tx: ITransaction = {
      id: generateSecureId('tx'),
      userId,
      date: input.dateIso,
      type: resolvedType,
      mainCategory: (input.mainCategory || 'Other') as ITransaction['mainCategory'],
      subCategory: input.customSubCategory || input.subCategory || 'General',
      customSubCategory: input.customSubCategory,
      amountInPaise: input.amountInPaise,
      paymentMethod: input.paymentMethod === 'Credit Card' ? 'Credit Card' : input.paymentMethod,
      sourceAccountId: effectiveSourceAccountId,
      destinationAccountId: effectiveDestinationAccountId,
      creditCardId: effectiveCreditCardId,
      description: input.description || `${input.type} transaction`,
      notes: input.notes,
      status: 'Completed',
      idempotencyKey: input.idempotencyKey,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    await applyLedgerEffectsInTx(ctx, tx, userId);
    await ctx.upsertTransaction(tx);
    return tx;
  });
}

export async function updateTransactionAtomic(
  id: string,
  userId: string,
  patch: Record<string, any>,
  incomingDateIso?: string,
  expectedUpdatedAt?: string
): Promise<ITransaction> {
  return runAuthoritativeFinancialTransaction('updateTransaction', async (ctx) => {
    const existingTx = await ctx.getTransaction(id, userId);
    if (!existingTx) throw new FinancialValidationError('Transaction not found', 404);
    const currentVersion = existingTx.updatedAt || existingTx.createdAt;
    if (expectedUpdatedAt && currentVersion && currentVersion !== expectedUpdatedAt) {
      throw new FinancialValidationError(
        'Transaction was modified on the server since your last sync.',
        409,
        'SYNC_CONFLICT',
        { serverRecord: existingTx }
      );
    }

    await reverseLedgerEffectsInTx(ctx, existingTx, userId);

    const nextMainCategory = patch.mainCategory ?? existingTx.mainCategory;
    const nextPaymentMethod = patch.paymentMethod ?? existingTx.paymentMethod;
    const requestedType = patch.type ?? existingTx.type;
    const nextType: ITransaction['type'] =
      nextMainCategory === 'Investment'
        ? 'investment_deposit'
        : nextPaymentMethod === 'Credit Card' && requestedType === 'expense'
        ? 'credit_card_expense'
        : nextPaymentMethod !== 'Credit Card' && requestedType === 'credit_card_expense'
        ? 'expense'
        : requestedType;

    let nextAmount = existingTx.amountInPaise;
    if (patch.amountInPaise !== undefined) {
      if (
        patch.amountInPaise === null ||
        typeof patch.amountInPaise === 'boolean' ||
        typeof patch.amountInPaise === 'object'
      ) {
        throw new FinancialValidationError('Valid positive integer amount in paise is required', 400);
      }
      const rawAmt = typeof patch.amountInPaise === 'string' ? patch.amountInPaise.trim() : patch.amountInPaise;
      if (rawAmt === '') {
        throw new FinancialValidationError('Valid positive integer amount in paise is required', 400);
      }
      const parsedAmt = Number(rawAmt);
      if (!Number.isFinite(parsedAmt) || !Number.isInteger(parsedAmt) || parsedAmt <= 0) {
        throw new FinancialValidationError('Valid positive integer amount in paise is required', 400);
      }
      nextAmount = parsedAmt;
    }

    const nextSourceAccountId =
      patch.sourceAccountId !== undefined ? (patch.sourceAccountId || undefined) : existingTx.sourceAccountId;
    const nextDestAccountId =
      patch.destinationAccountId !== undefined
        ? (patch.destinationAccountId || undefined)
        : existingTx.destinationAccountId;
    const nextCreditCardId =
      patch.creditCardId !== undefined ? (patch.creditCardId || undefined) : existingTx.creditCardId;

    if (nextPaymentMethod === 'Credit Card' && !nextCreditCardId) {
      throw new FinancialValidationError('Please select a valid credit card', 400);
    }
    if (nextPaymentMethod === 'Bank Account' && nextType === 'investment_deposit' && !nextSourceAccountId) {
      throw new FinancialValidationError('Please select a valid source bank account', 400);
    }

    if (nextSourceAccountId) {
      const bank = await ctx.getBank(nextSourceAccountId, userId);
      if (!bank) throw new FinancialValidationError('Selected source bank account not found or unauthorized', 404);
      if (!isActiveRecordFilter(bank)) throw new FinancialValidationError('Cannot transact using a closed bank account', 400);
    }
    if (nextDestAccountId) {
      const bank = await ctx.getBank(nextDestAccountId, userId);
      if (!bank) throw new FinancialValidationError('Receiving bank account not found or unauthorized', 404);
      if (!isActiveRecordFilter(bank)) throw new FinancialValidationError('Cannot deposit funds into a closed bank account', 400);
    }
    if (nextCreditCardId) {
      const card = await ctx.getCreditCard(nextCreditCardId, userId);
      if (!card) throw new FinancialValidationError('Selected credit card not found or unauthorized', 404);
      if (!isActiveRecordFilter(card)) throw new FinancialValidationError('Cannot charge closed or deactivated credit card', 400);
    }

    const updatedTx: ITransaction = {
      ...existingTx,
      date: incomingDateIso ?? existingTx.date,
      type: nextType,
      mainCategory: nextMainCategory as ITransaction['mainCategory'],
      subCategory: patch.subCategory !== undefined ? String(patch.subCategory) : existingTx.subCategory,
      customSubCategory: patch.customSubCategory !== undefined ? patch.customSubCategory : existingTx.customSubCategory,
      paymentMethod: nextPaymentMethod,
      amountInPaise: nextAmount,
      sourceAccountId: nextPaymentMethod === 'Bank Account' || nextType === 'transfer' ? nextSourceAccountId : undefined,
      destinationAccountId: nextDestAccountId,
      creditCardId: nextPaymentMethod === 'Credit Card' ? nextCreditCardId : undefined,
      description: patch.description !== undefined ? String(patch.description) : existingTx.description,
      notes: patch.notes !== undefined ? patch.notes : existingTx.notes,
      id: existingTx.id,
      userId: existingTx.userId,
      updatedAt: new Date().toISOString(),
    };

    await applyLedgerEffectsInTx(ctx, updatedTx, userId);
    await ctx.upsertTransaction(updatedTx);
    return updatedTx;
  });
}

export async function deleteTransactionAtomic(id: string, userId: string): Promise<void> {
  await runAuthoritativeFinancialTransaction('deleteTransaction', async (ctx) => {
    const existingTx = await ctx.getTransaction(id, userId);
    if (!existingTx) throw new FinancialValidationError('Transaction not found', 404);
    await reverseLedgerEffectsInTx(ctx, existingTx, userId);
    if (existingTx.type === 'investment_deposit' && existingTx.metadata?.investmentId) {
      const inv = await ctx.getInvestment(String(existingTx.metadata.investmentId), userId);
      if (inv && Array.isArray(inv.contributions)) {
        const contribId = existingTx.metadata.contributionId;
        const nextContribs = inv.contributions.filter((c) =>
          contribId ? c.id !== contribId : c.transactionId !== existingTx.id
        );
        if (nextContribs.length !== inv.contributions.length) {
          inv.contributions = nextContribs;
          inv.investedAmountInPaise = Math.max(0, inv.investedAmountInPaise - existingTx.amountInPaise);
          inv.currentValueInPaise = Math.max(0, inv.currentValueInPaise - existingTx.amountInPaise);
          await ctx.upsertInvestment(inv);
        }
      }
    }
    await ctx.removeTransaction(existingTx.id, userId);
  });
}

export async function upsertBudgetForUser(
  userId: string,
  targetMonthYear: string,
  userDefaultBudget: number,
  defaults: {
    essential: number;
    fun: number;
    investment: number;
    emergency: number;
    savings: number;
  },
  applyPatch: (allocation: IBudgetAllocation) => { updatedTotalBudgetInPaise?: number }
): Promise<IBudgetAllocation> {
  return runAuthoritativeFinancialTransaction('upsertBudget', async (ctx) => {
    let allocation = await ctx.getBudgetAllocation(userId, targetMonthYear);
    if (!allocation) {
      allocation = {
        id: `budget-${userId}-${targetMonthYear}`,
        userId,
        monthYear: targetMonthYear,
        totalBudgetInPaise: userDefaultBudget,
        essentialBudgetInPaise: defaults.essential,
        funBudgetInPaise: defaults.fun,
        investmentBudgetInPaise: defaults.investment,
        emergencyBudgetInPaise: defaults.emergency,
        savingsBudgetInPaise: defaults.savings,
        carryForwardEnabled: false,
      };
    }
    const { updatedTotalBudgetInPaise } = applyPatch(allocation);
    if (updatedTotalBudgetInPaise !== undefined) {
      await ctx.updateUserMonthlyBudget(userId, updatedTotalBudgetInPaise);
    }
    await ctx.upsertBudgetAllocation(allocation);
    return allocation;
  });
}

export interface CreateInvestmentFundingInput {
  paymentMethod?: 'Bank Account' | 'Cash' | 'Credit Card';
  sourceAccountId?: string;
  creditCardId?: string;
  reference?: string;
  recordInitialPayment?: boolean;
  idempotencyKey?: string;
}

export async function createInvestmentAtomic(
  userId: string,
  newInv: IInvestment,
  fundingOrSourceAccountId?: string | CreateInvestmentFundingInput
): Promise<{ investment: IInvestment; transaction?: ITransaction }> {
  return runAuthoritativeFinancialTransaction('createInvestment', async (ctx) => {
    const funding: CreateInvestmentFundingInput =
      typeof fundingOrSourceAccountId === 'string'
        ? { paymentMethod: 'Bank Account', sourceAccountId: fundingOrSourceAccountId, recordInitialPayment: true }
        : fundingOrSourceAccountId || {};

    if (funding.idempotencyKey) {
      const dup = await ctx.findTxByIdempotencyKey(userId, funding.idempotencyKey);
      if (dup) {
        throw new FinancialValidationError('Duplicate investment creation prevented.', 409, 'DUPLICATE_IDEMPOTENCY_KEY', { transaction: dup });
      }
    }

    const effectiveMethod =
      funding.paymentMethod ||
      (funding.creditCardId ? 'Credit Card' : funding.sourceAccountId ? 'Bank Account' : undefined);

    const shouldRecordPayment =
      funding.recordInitialPayment !== false && Boolean(effectiveMethod);

    let createdTx: ITransaction | undefined;

    if (shouldRecordPayment && effectiveMethod) {
      if (effectiveMethod === 'Bank Account') {
        if (!funding.sourceAccountId) {
          throw new FinancialValidationError('Source bank account is required when funding via Bank Account', 400);
        }
        const bank = await ctx.getBank(funding.sourceAccountId, userId);
        if (!bank) throw new FinancialValidationError('Source bank account not found or unauthorized', 404);
        if (!isActiveRecordFilter(bank)) {
          throw new FinancialValidationError('Cannot fund investment using a closed bank account', 400);
        }
      } else if (effectiveMethod === 'Credit Card') {
        if (!funding.creditCardId) {
          throw new FinancialValidationError('Credit card must be selected when funding via Credit Card', 400);
        }
        const card = await ctx.getCreditCard(funding.creditCardId, userId);
        if (!card) throw new FinancialValidationError('Selected credit card not found or unauthorized', 404);
        if (!isActiveRecordFilter(card)) {
          throw new FinancialValidationError('Cannot fund investment using a closed credit card', 400);
        }
      }

      const calDate = extractCalendarDate(newInv.startDate || newInv.investmentDate) || new Date().toISOString().slice(0, 10);
      const periodKey = calDate.slice(0, 7);
      const contributionId = generateSecureId('contrib');
      const refText = funding.reference?.trim() || undefined;

      createdTx = {
        id: generateSecureId('tx-inv'),
        userId,
        date: newInv.investmentDate,
        type: 'investment_deposit',
        mainCategory: 'Investment',
        subCategory: newInv.type,
        amountInPaise: newInv.investedAmountInPaise,
        paymentMethod: effectiveMethod,
        sourceAccountId: effectiveMethod === 'Bank Account' ? funding.sourceAccountId : undefined,
        creditCardId: effectiveMethod === 'Credit Card' ? funding.creditCardId : undefined,
        description: `Investment contribution: ${newInv.name}`,
        notes: refText ? `Ref: ${refText}` : newInv.notes,
        status: 'Completed',
        idempotencyKey: funding.idempotencyKey,
        metadata: {
          investmentId: newInv.id,
          contributionId,
          periodKey,
          reference: refText,
          isSipContribution: Boolean(newInv.isRecurring),
        },
        createdAt: new Date().toISOString(),
      };

      await applyLedgerEffectsInTx(ctx, createdTx, userId);
      await ctx.upsertTransaction(createdTx);

      const initialContrib: IInvestmentContribution = {
        id: contributionId,
        periodKey,
        dueDate: calDate,
        scheduledAmountInPaise: newInv.contributionAmountInPaise || newInv.investedAmountInPaise,
        paidAmountInPaise: newInv.investedAmountInPaise,
        status: 'Paid',
        paymentMethod: effectiveMethod,
        sourceAccountId: createdTx.sourceAccountId,
        creditCardId: createdTx.creditCardId,
        transactionId: createdTx.id,
        paidDate: newInv.investmentDate,
        reference: refText,
        notes: newInv.notes,
        idempotencyKey: funding.idempotencyKey,
        createdAt: createdTx.createdAt,
      };
      newInv.contributions = [...(newInv.contributions || []), initialContrib];
    }

    await ctx.upsertInvestment(newInv);
    return { investment: newInv, transaction: createdTx };
  });
}

export async function payInvestmentContributionAtomic(
  userId: string,
  investmentId: string,
  input: {
    periodKey: string;
    dueDate?: string;
    amountInPaise: number;
    paymentMethod: 'Bank Account' | 'Cash' | 'Credit Card';
    sourceAccountId?: string;
    creditCardId?: string;
    paymentDateIso: string;
    reference?: string;
    notes?: string;
    allowDuplicatePeriod?: boolean;
    updateDefaultPaymentMethod?: boolean;
    idempotencyKey?: string;
  }
): Promise<{
  investment: IInvestment;
  contribution: IInvestmentContribution;
  transaction: ITransaction;
  bank: IBankAccount | null;
  card: ICreditCard | null;
  cash: ICashWallet | null;
}> {
  return runAuthoritativeFinancialTransaction('payInvestmentContribution', async (ctx) => {
    if (input.idempotencyKey) {
      const dupTx = await ctx.findTxByIdempotencyKey(userId, input.idempotencyKey);
      if (dupTx) {
        throw new FinancialValidationError('Duplicate investment contribution prevented.', 409, 'DUPLICATE_IDEMPOTENCY_KEY', {
          transaction: dupTx,
        });
      }
    }

    const inv = await ctx.getInvestment(investmentId, userId);
    if (!inv) {
      throw new FinancialValidationError('Investment not found or unauthorized', 404);
    }

    const existingContribs = Array.isArray(inv.contributions) ? [...inv.contributions] : [];
    if (input.idempotencyKey && existingContribs.some((c) => c.idempotencyKey === input.idempotencyKey)) {
      throw new FinancialValidationError('Duplicate investment contribution prevented.', 409, 'DUPLICATE_IDEMPOTENCY_KEY');
    }

    const existingPaidForPeriod = existingContribs.find(
      (c) => c.periodKey === input.periodKey && c.status === 'Paid' && !c.isExtraContribution
    );
    if (existingPaidForPeriod && !input.allowDuplicatePeriod) {
      throw new FinancialValidationError(
        `Contribution for ${input.periodKey} is already marked Paid. Use separate extra contribution mode to record an additional payment.`,
        409,
        'DUPLICATE_PERIOD_CONTRIBUTION'
      );
    }

    if (input.paymentMethod === 'Bank Account') {
      if (!input.sourceAccountId) {
        throw new FinancialValidationError('Please select an active bank account', 400);
      }
      const bank = await ctx.getBank(input.sourceAccountId, userId);
      if (!bank) throw new FinancialValidationError('Selected bank account not found or unauthorized', 404);
      if (!isActiveRecordFilter(bank)) {
        throw new FinancialValidationError('Cannot pay investment contribution using a closed bank account', 400);
      }
    } else if (input.paymentMethod === 'Credit Card') {
      if (!input.creditCardId) {
        throw new FinancialValidationError('Please select an active credit card', 400);
      }
      const card = await ctx.getCreditCard(input.creditCardId, userId);
      if (!card) throw new FinancialValidationError('Selected credit card not found or unauthorized', 404);
      if (!isActiveRecordFilter(card)) {
        throw new FinancialValidationError('Cannot pay investment contribution using a closed credit card', 400);
      }
    }

    const amt = Math.round(Number(input.amountInPaise));
    if (!Number.isFinite(amt) || amt <= 0) {
      throw new FinancialValidationError('Contribution amount must be a positive integer in paise', 400);
    }

    const contributionId = generateSecureId('contrib');
    const paidCalDate = extractCalendarDate(input.paymentDateIso) || input.periodKey + '-01';
    const dueDateCal =
      extractCalendarDate(input.dueDate) ||
      addMonthsClamped(`${input.periodKey}-01`, 0, inv.paymentDayOfMonth || Number(paidCalDate.slice(8, 10)) || 1);
    const refText = input.reference?.trim() || undefined;
    const noteParts = [refText ? `Ref: ${refText}` : '', input.notes?.trim() || ''].filter(Boolean);

    const tx: ITransaction = {
      id: generateSecureId('tx-sip'),
      userId,
      date: input.paymentDateIso,
      type: 'investment_deposit',
      mainCategory: 'Investment',
      subCategory: inv.type,
      amountInPaise: amt,
      paymentMethod: input.paymentMethod,
      sourceAccountId: input.paymentMethod === 'Bank Account' ? input.sourceAccountId : undefined,
      creditCardId: input.paymentMethod === 'Credit Card' ? input.creditCardId : undefined,
      description: `${inv.isRecurring ? 'SIP Contribution' : 'Investment Contribution'}: ${inv.name} (${input.periodKey})`,
      notes: noteParts.length > 0 ? noteParts.join(' | ') : undefined,
      status: 'Completed',
      idempotencyKey: input.idempotencyKey,
      metadata: {
        investmentId: inv.id,
        contributionId,
        periodKey: input.periodKey,
        reference: refText,
        isSipContribution: true,
        isExtraContribution: Boolean(existingPaidForPeriod && input.allowDuplicatePeriod),
      },
      createdAt: new Date().toISOString(),
    };

    await applyLedgerEffectsInTx(ctx, tx, userId);
    await ctx.upsertTransaction(tx);

    const isExtra = Boolean(existingPaidForPeriod && input.allowDuplicatePeriod);
    const newContribution: IInvestmentContribution = {
      id: contributionId,
      periodKey: input.periodKey,
      dueDate: dueDateCal,
      scheduledAmountInPaise: inv.contributionAmountInPaise || amt,
      paidAmountInPaise: amt,
      status: 'Paid',
      paymentMethod: input.paymentMethod,
      sourceAccountId: tx.sourceAccountId,
      creditCardId: tx.creditCardId,
      transactionId: tx.id,
      paidDate: input.paymentDateIso,
      reference: refText,
      notes: input.notes?.trim() || undefined,
      isExtraContribution: isExtra,
      idempotencyKey: input.idempotencyKey,
      createdAt: tx.createdAt,
    };

    // Preserve all existing historical Paid records; if the period had a Deferred/Skipped placeholder, replace only that non-paid placeholder.
    const nextContribs = isExtra
      ? [...existingContribs, newContribution]
      : [
          ...existingContribs.filter(
            (c) => !(c.periodKey === input.periodKey && c.status !== 'Paid' && !c.isExtraContribution)
          ),
          newContribution,
        ];

    inv.contributions = nextContribs;
    inv.investedAmountInPaise = (Number(inv.investedAmountInPaise) || 0) + amt;
    inv.currentValueInPaise = (Number(inv.currentValueInPaise) || 0) + amt;
    inv.snoozedUntil = undefined;

    if (input.updateDefaultPaymentMethod) {
      inv.defaultPaymentMethod = input.paymentMethod;
      inv.defaultSourceAccountId = input.paymentMethod === 'Bank Account' ? input.sourceAccountId : undefined;
      inv.defaultCreditCardId = input.paymentMethod === 'Credit Card' ? input.creditCardId : undefined;
    }

    await ctx.upsertInvestment(inv);

    return {
      investment: inv,
      contribution: newContribution,
      transaction: tx,
      bank: tx.sourceAccountId ? await ctx.getBank(tx.sourceAccountId, userId) : null,
      card: tx.creditCardId ? await ctx.getCreditCard(tx.creditCardId, userId) : null,
      cash: input.paymentMethod === 'Cash' ? await ctx.getCashWallet(userId) : null,
    };
  });
}

export async function skipOrDeferInvestmentContributionAtomic(
  userId: string,
  investmentId: string,
  input: {
    periodKey: string;
    dueDate?: string;
    action: 'skip' | 'defer';
    deferredToDate?: string;
    notes?: string;
  }
): Promise<{ investment: IInvestment; contribution: IInvestmentContribution }> {
  return runAuthoritativeFinancialTransaction('skipOrDeferInvestmentContribution', async (ctx) => {
    const inv = await ctx.getInvestment(investmentId, userId);
    if (!inv) {
      throw new FinancialValidationError('Investment not found or unauthorized', 404);
    }

    const existingContribs = Array.isArray(inv.contributions) ? [...inv.contributions] : [];
    const existingPaid = existingContribs.find(
      (c) => c.periodKey === input.periodKey && c.status === 'Paid' && !c.isExtraContribution
    );
    if (existingPaid) {
      throw new FinancialValidationError(
        `Contribution for ${input.periodKey} is already Paid and cannot be skipped or deferred.`,
        409
      );
    }

    const dueDateCal =
      extractCalendarDate(input.dueDate) ||
      addMonthsClamped(`${input.periodKey}-01`, 0, inv.paymentDayOfMonth || 1);

    if (input.action === 'defer' && !extractCalendarDate(input.deferredToDate)) {
      throw new FinancialValidationError('A valid target date (YYYY-MM-DD) is required when deferring a contribution', 400);
    }

    const nowIso = new Date().toISOString();
    const record: IInvestmentContribution = {
      id: generateSecureId('contrib'),
      periodKey: input.periodKey,
      dueDate: dueDateCal,
      scheduledAmountInPaise: inv.contributionAmountInPaise || inv.investedAmountInPaise || 0,
      status: input.action === 'skip' ? 'Skipped' : 'Deferred',
      deferredToDate: input.action === 'defer' ? extractCalendarDate(input.deferredToDate) : undefined,
      notes: input.notes?.trim() || undefined,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const nextContribs = [
      ...existingContribs.filter((c) => !(c.periodKey === input.periodKey && !c.isExtraContribution)),
      record,
    ];
    inv.contributions = nextContribs;
    if (input.action === 'skip') {
      inv.snoozedUntil = undefined;
    }

    await ctx.upsertInvestment(inv);
    return { investment: inv, contribution: record };
  });
}

export async function updateInvestmentNotificationsAtomic(
  userId: string,
  investmentId: string,
  input: {
    notificationsEnabled?: boolean;
    reminderDaysBefore?: number;
    action?: 'dismiss' | 'remind_later' | 'clear_snooze';
    periodKey?: string;
    snoozeHours?: number;
    snoozeUntil?: string;
  }
): Promise<IInvestment> {
  return runAuthoritativeFinancialTransaction('updateInvestmentNotifications', async (ctx) => {
    const inv = await ctx.getInvestment(investmentId, userId);
    if (!inv) {
      throw new FinancialValidationError('Investment not found or unauthorized', 404);
    }
    if (input.notificationsEnabled !== undefined) {
      inv.notificationsEnabled = Boolean(input.notificationsEnabled);
    }
    if (input.reminderDaysBefore !== undefined) {
      const days = Math.max(0, Math.min(15, Math.trunc(Number(input.reminderDaysBefore) || 0)));
      inv.reminderDaysBefore = days;
    }
    if (input.action === 'dismiss' && input.periodKey) {
      const existingDismissed = Array.isArray(inv.dismissedPeriods) ? inv.dismissedPeriods : [];
      if (!existingDismissed.includes(input.periodKey)) {
        inv.dismissedPeriods = [...existingDismissed, input.periodKey];
      }
      inv.snoozedUntil = undefined;
    } else if (input.action === 'remind_later') {
      if (input.snoozeUntil && !Number.isNaN(Date.parse(input.snoozeUntil))) {
        inv.snoozedUntil = new Date(input.snoozeUntil).toISOString();
      } else {
        const hours = Math.max(1, Math.min(24 * 30, Number(input.snoozeHours) || 24));
        inv.snoozedUntil = new Date(Date.now() + hours * 3600_000).toISOString();
      }
    } else if (input.action === 'clear_snooze') {
      inv.snoozedUntil = undefined;
    }
    await ctx.upsertInvestment(inv);
    return inv;
  });
}

export async function updateInvestmentForUser(
  id: string,
  userId: string,
  updater: (inv: IInvestment) => void,
  expectedUpdatedAt?: string
): Promise<IInvestment> {
  return runAuthoritativeFinancialTransaction('updateInvestment', async (ctx) => {
    const inv = await ctx.getInvestment(id, userId);
    if (!inv) throw new FinancialValidationError('Investment not found or unauthorized', 404);
    if (expectedUpdatedAt && inv.updatedAt && inv.updatedAt !== expectedUpdatedAt) {
      throw new FinancialValidationError(
        'Investment was modified on the server since your last sync.',
        409,
        'SYNC_CONFLICT',
        { serverRecord: inv }
      );
    }
    updater(inv);
    inv.updatedAt = new Date().toISOString();
    await ctx.upsertInvestment(inv);
    return inv;
  });
}

export async function deleteInvestmentForUser(id: string, userId: string): Promise<IInvestment> {
  return runAuthoritativeFinancialTransaction('deleteInvestment', async (ctx) => {
    const deleted = await ctx.removeInvestment(id, userId);
    if (!deleted) throw new FinancialValidationError('Investment not found or unauthorized', 404);
    return deleted;
  });
}

export async function createFixedDepositAtomic(
  userId: string,
  newFD: IFixedDeposit,
  sourceAccountId?: string,
  idempotencyKey?: string
): Promise<IFixedDeposit> {
  return runAuthoritativeFinancialTransaction('createFixedDeposit', async (ctx) => {
    if (idempotencyKey) {
      const dup = await ctx.findTxByIdempotencyKey(userId, idempotencyKey);
      if (dup) {
        throw new FinancialValidationError('Duplicate fixed deposit creation prevented.', 409, 'DUPLICATE_IDEMPOTENCY_KEY', { transaction: dup });
      }
    }
    if (sourceAccountId) {
      const bank = await ctx.getBank(sourceAccountId, userId);
      if (!bank) throw new FinancialValidationError('Source bank account not found or unauthorized', 404);
      if (!isActiveRecordFilter(bank)) throw new FinancialValidationError('Cannot create fixed deposit using a closed bank account', 400);
      const tx: ITransaction = {
        id: `tx-fd-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
        userId,
        date: newFD.startDate,
        type: 'investment_deposit',
        mainCategory: 'Investment',
        subCategory: 'Fixed Deposit',
        amountInPaise: newFD.principalInPaise,
        paymentMethod: 'Bank Account',
        sourceAccountId,
        description: `Fixed Deposit creation: ${newFD.fdName}`,
        status: 'Completed',
        idempotencyKey,
        createdAt: new Date().toISOString(),
      };
      await applyLedgerEffectsInTx(ctx, tx, userId);
      await ctx.upsertTransaction(tx);
    }
    if (idempotencyKey) {
      newFD.idempotencyKey = idempotencyKey;
    }
    await ctx.upsertFixedDeposit(newFD);
    return newFD;
  });
}

export async function updateFixedDepositForUser(
  id: string,
  userId: string,
  updater: (fd: IFixedDeposit) => void,
  expectedUpdatedAt?: string
): Promise<IFixedDeposit> {
  return runAuthoritativeFinancialTransaction('updateFixedDeposit', async (ctx) => {
    const fd = await ctx.getFixedDeposit(id, userId);
    if (!fd) throw new FinancialValidationError('Fixed deposit not found or unauthorized', 404);
    if (expectedUpdatedAt && fd.updatedAt && fd.updatedAt !== expectedUpdatedAt) {
      throw new FinancialValidationError(
        'Fixed deposit was modified on the server since your last sync.',
        409,
        'SYNC_CONFLICT',
        { serverRecord: fd }
      );
    }
    updater(fd);
    fd.updatedAt = new Date().toISOString();
    await ctx.upsertFixedDeposit(fd);
    return fd;
  });
}

export async function withdrawFixedDepositAtomic(
  id: string,
  userId: string,
  input: {
    withdrawalType: 'premature' | 'maturity';
    earnedInterest: number;
    penalty: number;
    otherCharges: number;
    chargesType: 'estimated' | 'bank_confirmed';
    profitType: 'estimated' | 'actual';
    destinationType: 'bank' | 'cash';
    destinationAccountId?: string;
    txDate: string;
    notes?: string;
    idempotencyKey?: string;
  }
): Promise<{
  fixedDeposit: IFixedDeposit;
  transaction: ITransaction;
  bank: IBankAccount | null;
  cash: ICashWallet | null;
}> {
  return runAuthoritativeFinancialTransaction('withdrawFixedDeposit', async (ctx) => {
    if (input.idempotencyKey) {
      const dup = await ctx.findTxByIdempotencyKey(userId, input.idempotencyKey);
      if (dup) {
        throw new FinancialValidationError(
          'Duplicate fixed deposit withdrawal prevented.',
          409,
          'DUPLICATE_IDEMPOTENCY_KEY',
          { transaction: dup }
        );
      }
    }
    const fd = await ctx.getFixedDeposit(id, userId);
    if (!fd) throw new FinancialValidationError('Fixed deposit not found or unauthorized', 404);
    if (fd.status === 'Withdrawn' || fd.status === 'Closed' || fd.withdrawnAt) {
      throw new FinancialValidationError(
        'This Fixed Deposit has already been withdrawn. Multiple withdrawals are not allowed.',
        409
      );
    }

    const netWithdrawalAmountInPaise = fd.principalInPaise + input.earnedInterest - input.penalty - input.otherCharges;
    if (netWithdrawalAmountInPaise <= 0) {
      throw new FinancialValidationError('Net withdrawal amount must be greater than zero after deductions.', 400);
    }

    let destBank: IBankAccount | null = null;
    if (input.destinationType === 'bank') {
      if (!input.destinationAccountId) {
        throw new FinancialValidationError('Destination bank account is required.', 400);
      }
      destBank = await ctx.getBank(input.destinationAccountId, userId);
      if (!destBank) throw new FinancialValidationError('Destination bank account not found or unauthorized.', 404);
      if (!isActiveRecordFilter(destBank)) {
        throw new FinancialValidationError('Cannot credit FD proceeds into a closed bank account.', 400);
      }
    }

    const breakdownNote = `Principal: ₹${(fd.principalInPaise / 100).toFixed(2)}, Interest: ₹${(input.earnedInterest / 100).toFixed(2)}, Penalty: ₹${(input.penalty / 100).toFixed(2)}, Charges: ₹${(input.otherCharges / 100).toFixed(2)}`;
    const fullNote = input.notes && input.notes.trim() ? `${input.notes.trim()} | ${breakdownNote}` : breakdownNote;

    const tx: ITransaction = {
      id: `tx-fdw-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
      userId,
      date: input.txDate,
      type: 'fd_withdrawal',
      mainCategory: 'Investment',
      subCategory: input.withdrawalType === 'premature' ? 'FD Premature Withdrawal' : 'FD Maturity Withdrawal',
      amountInPaise: netWithdrawalAmountInPaise,
      paymentMethod: input.destinationType === 'cash' ? 'Cash' : 'Bank Account',
      destinationAccountId: input.destinationType === 'bank' ? destBank!.id : undefined,
      description: `${fd.fdName} (${fd.bankName}) - ${input.withdrawalType === 'premature' ? 'Premature Withdrawal' : 'Maturity Withdrawal'}`,
      notes: fullNote,
      status: 'Completed',
      idempotencyKey: input.idempotencyKey,
      metadata: {
        fdId: fd.id,
        withdrawalType: input.withdrawalType,
        principalInPaise: fd.principalInPaise,
        earnedInterestInPaise: input.earnedInterest,
        penaltyInPaise: input.penalty,
        otherChargesInPaise: input.otherCharges,
        netWithdrawalAmountInPaise,
        chargesType: input.chargesType,
        profitType: input.profitType,
      },
      createdAt: new Date().toISOString(),
    };

    await applyLedgerEffectsInTx(ctx, tx, userId);

    fd.status = 'Withdrawn';
    fd.withdrawnAt = input.txDate;
    fd.withdrawalType = input.withdrawalType;
    fd.withdrawalDestinationType = input.destinationType;
    fd.withdrawalDestinationAccountId = input.destinationType === 'bank' ? destBank!.id : undefined;
    fd.withdrawalTransactionId = tx.id;
    fd.earnedInterestAtWithdrawalInPaise = input.earnedInterest;
    fd.penaltyInPaise = input.penalty;
    fd.otherChargesInPaise = input.otherCharges;
    fd.netWithdrawalAmountInPaise = netWithdrawalAmountInPaise;
    fd.chargesType = input.chargesType;
    fd.withdrawalProfitType = input.profitType;
    fd.withdrawalNotes = input.notes && input.notes.trim() ? input.notes.trim() : undefined;

    await ctx.upsertFixedDeposit(fd);
    await ctx.upsertTransaction(tx);

    return {
      fixedDeposit: fd,
      transaction: tx,
      bank: input.destinationType === 'bank' ? await ctx.getBank(destBank!.id, userId) : null,
      cash: input.destinationType === 'cash' ? await ctx.getCashWallet(userId) : null,
    };
  });
}

export async function deleteFixedDepositForUser(id: string, userId: string): Promise<void> {
  await runAuthoritativeFinancialTransaction('deleteFixedDeposit', async (ctx) => {
    const ok = await ctx.removeFixedDeposit(id, userId);
    if (!ok) throw new FinancialValidationError('Fixed deposit not found', 404);
  });
}

export async function updateEmergencyFundTargetForUser(
  userId: string,
  targetAmountInPaise: number
): Promise<IEmergencyFund> {
  const numTarget = Math.round(Number(targetAmountInPaise));
  if (!Number.isFinite(numTarget) || numTarget <= 0) {
    throw new FinancialValidationError('Emergency fund target must be a positive number greater than zero', 400);
  }
  return runAuthoritativeFinancialTransaction('updateEmergencyFundTarget', async (ctx) => {
    let ef = await ctx.getEmergencyFund(userId);
    if (!ef) {
      ef = {
        id: `ef-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
        userId,
        targetAmountInPaise: numTarget,
        currentBalanceInPaise: 0,
        updatedAt: new Date().toISOString(),
      };
    } else {
      ef.targetAmountInPaise = numTarget;
      ef.updatedAt = new Date().toISOString();
    }
    await ctx.upsertEmergencyFund(ef);
    return ef;
  });
}

export async function depositEmergencyFundAtomic(
  userId: string,
  input: { amountInPaise: number; sourceAccountId: string; notes?: string; idempotencyKey?: string }
): Promise<{ ef: IEmergencyFund | null; transaction: ITransaction }> {
  const amt = Math.round(Number(input.amountInPaise));
  if (!Number.isFinite(amt) || amt <= 0) {
    throw new FinancialValidationError('Valid positive deposit amount is required', 400);
  }
  return runAuthoritativeFinancialTransaction('depositEmergencyFund', async (ctx) => {
    if (input.idempotencyKey) {
      const dup = await ctx.findTxByIdempotencyKey(userId, input.idempotencyKey);
      if (dup) {
        throw new FinancialValidationError('Duplicate emergency fund deposit prevented.', 409, 'DUPLICATE_IDEMPOTENCY_KEY', { transaction: dup });
      }
    }
    const bank = await ctx.getBank(input.sourceAccountId, userId);
    if (!bank) throw new FinancialValidationError('Source bank account not found or unauthorized', 404);
    if (!isActiveRecordFilter(bank)) {
      throw new FinancialValidationError('Cannot deposit into emergency fund using a closed bank account', 400);
    }
    const tx: ITransaction = {
      id: `tx-ef-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
      userId,
      date: new Date().toISOString(),
      type: 'emergency_deposit',
      mainCategory: 'Emergency Fund',
      subCategory: 'Emergency Cushion Deposit',
      amountInPaise: amt,
      paymentMethod: 'Bank Account',
      sourceAccountId: input.sourceAccountId,
      description: 'Transfer to Emergency Fund',
      notes: input.notes,
      status: 'Completed',
      idempotencyKey: input.idempotencyKey,
      createdAt: new Date().toISOString(),
    };
    await applyLedgerEffectsInTx(ctx, tx, userId);
    await ctx.upsertTransaction(tx);
    return { ef: await ctx.getEmergencyFund(userId), transaction: tx };
  });
}

export async function withdrawEmergencyFundAtomic(
  userId: string,
  input: { amountInPaise: number; destinationAccountId: string; notes?: string; idempotencyKey?: string }
): Promise<{ ef: IEmergencyFund | null; transaction: ITransaction }> {
  const amt = Math.round(Number(input.amountInPaise));
  if (!Number.isFinite(amt) || amt <= 0) {
    throw new FinancialValidationError('Valid positive withdrawal amount is required', 400);
  }
  return runAuthoritativeFinancialTransaction('withdrawEmergencyFund', async (ctx) => {
    if (input.idempotencyKey) {
      const dup = await ctx.findTxByIdempotencyKey(userId, input.idempotencyKey);
      if (dup) {
        throw new FinancialValidationError('Duplicate emergency fund withdrawal prevented.', 409, 'DUPLICATE_IDEMPOTENCY_KEY', { transaction: dup });
      }
    }
    const bank = await ctx.getBank(input.destinationAccountId, userId);
    if (!bank) throw new FinancialValidationError('Destination bank account not found or unauthorized', 404);
    if (!isActiveRecordFilter(bank)) {
      throw new FinancialValidationError('Cannot withdraw emergency fund into a closed bank account', 400);
    }
    const tx: ITransaction = {
      id: `tx-efw-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
      userId,
      date: new Date().toISOString(),
      type: 'emergency_withdrawal',
      mainCategory: 'Emergency Fund',
      subCategory: 'Emergency Cushion Withdrawal',
      amountInPaise: amt,
      paymentMethod: 'Bank Account',
      destinationAccountId: input.destinationAccountId,
      description: 'Withdrawal from Emergency Fund',
      notes: input.notes,
      status: 'Completed',
      idempotencyKey: input.idempotencyKey,
      createdAt: new Date().toISOString(),
    };
    await applyLedgerEffectsInTx(ctx, tx, userId);
    await ctx.upsertTransaction(tx);
    return { ef: await ctx.getEmergencyFund(userId), transaction: tx };
  });
}

export async function contributeSavingsGoalAtomic(
  id: string,
  userId: string,
  input: { amountInPaise: number; sourceAccountId?: string; idempotencyKey?: string }
): Promise<{ goal: ISavingsGoal; transaction: ITransaction }> {
  const amt = Math.round(Number(input.amountInPaise));
  if (!Number.isFinite(amt) || amt <= 0) {
    throw new FinancialValidationError('Valid positive contribution amount is required', 400);
  }
  return runAuthoritativeFinancialTransaction('contributeSavingsGoal', async (ctx) => {
    if (input.idempotencyKey) {
      const dup = await ctx.findTxByIdempotencyKey(userId, input.idempotencyKey);
      if (dup) {
        throw new FinancialValidationError('Duplicate savings contribution prevented.', 409, 'DUPLICATE_IDEMPOTENCY_KEY', { transaction: dup });
      }
    }
    const goal = await ctx.getSavingsGoal(id, userId);
    if (!goal) throw new FinancialValidationError('Goal not found', 404);
    if (input.sourceAccountId) {
      const bank = await ctx.getBank(input.sourceAccountId, userId);
      if (!bank) throw new FinancialValidationError('Source bank account not found or unauthorized', 404);
      if (!isActiveRecordFilter(bank)) {
        throw new FinancialValidationError('Cannot contribute to savings goal using a closed bank account', 400);
      }
    }
    const tx: ITransaction = {
      id: `tx-save-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
      userId,
      date: new Date().toISOString(),
      type: 'savings_deposit',
      mainCategory: 'Savings',
      subCategory: goal.name,
      amountInPaise: amt,
      paymentMethod: 'Bank Account',
      sourceAccountId: input.sourceAccountId,
      description: `Savings contribution: ${goal.name}`,
      status: 'Completed',
      idempotencyKey: input.idempotencyKey,
      createdAt: new Date().toISOString(),
    };
    await applyLedgerEffectsInTx(ctx, tx, userId);
    goal.savedAmountInPaise += amt;
    await ctx.upsertSavingsGoal(goal);
    await ctx.upsertTransaction(tx);
    return { goal, transaction: tx };
  });
}

export async function deleteSavingsGoalForUser(id: string, userId: string): Promise<void> {
  await runAuthoritativeFinancialTransaction('deleteSavingsGoal', async (ctx) => {
    const ok = await ctx.removeSavingsGoal(id, userId);
    if (!ok) throw new FinancialValidationError('Goal not found', 404);
  });
}

export function createDatabaseBackup(tag = 'pre_migration'): string {
  const cleanTag = String(tag ?? '').trim();
  if (!cleanTag || !/^[a-zA-Z0-9_-]{1,48}$/.test(cleanTag)) {
    throw new Error(
      'Invalid database backup tag: only alphanumeric characters, underscores, and hyphens (max 48) are permitted.'
    );
  }

  const dataDir = path.resolve(resolveDataDir());
  const inTest = isRecognizedTestRuntime();
  if (inTest && !diskPersistenceEnabled) {
    throw new Error(
      '[DB Test Guard] Refusing to write database backup file while disk persistence is disabled in test runtime.'
    );
  }
  if (
    inTest &&
    dataDir === path.resolve(DEFAULT_DATA_DIR) &&
    process.env.FINPULSE_ALLOW_REAL_DB_WRITE_IN_TEST !== 'true'
  ) {
    blockedRealDbWriteCount += 1;
    throw new Error(
      '[DB Test Guard] Blocked test backup write to default .data directory; configure isolated FINPULSE_DATA_DIR.'
    );
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupFileName = `backup_${cleanTag}_${timestamp}.json`;
  const backupFilePath = path.resolve(dataDir, backupFileName);
  if (!backupFilePath.startsWith(`${dataDir}${path.sep}`)) {
    throw new Error('Blocked database backup path escape outside configured data directory.');
  }

  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }
  fs.writeFileSync(backupFilePath, JSON.stringify(memoryDb, null, 2), 'utf-8');
  console.log(`[Database Backup] Snapshot successfully saved: ${backupFilePath}`);
  return backupFilePath;
}

export async function runIdempotentMigrations(): Promise<void> {
  const MIGRATION_VERSION = 1;
  const MIGRATION_NAME = 'canonical_ownership_reconciliation_v1';

  // 1. Check if migration already completed (memory or MongoDB Atlas)
  if (!memoryDb.migrations) memoryDb.migrations = [];
  const inMemoryDone = memoryDb.migrations.find(m => m.version === MIGRATION_VERSION && m.status === 'completed');

  let atlasDone = false;
  if (mongoConnected && mongoose.connection.readyState === 1) {
    try {
      const doc = await MigrationModel.findOne({ version: MIGRATION_VERSION, status: 'completed' }).lean();
      if (doc) atlasDone = true;
    } catch (err) {
      console.warn('Could not query MigrationModel in Atlas:', err);
    }
  }

  if (inMemoryDone || atlasDone) {
    console.log(`[Migration] Version ${MIGRATION_VERSION} (${MIGRATION_NAME}) already completed. Skipping startup migration.`);
    return;
  }

  console.log(`[Migration] Initiating Migration v${MIGRATION_VERSION} (${MIGRATION_NAME})...`);

  // 2. Resolve existing Canonical User without ever creating default credentials or mutating existing account fields
  let canonicalUser: any = null;

  // Search Atlas first if connected
  if (mongoConnected && mongoose.connection.readyState === 1) {
    try {
      canonicalUser = await UserModel.findOne({ email: 'rjrajeshpal30062003@gmail.com' }).lean();
      if (!canonicalUser) {
        canonicalUser = await UserModel.findOne({ id: 'user-1794473436793-0d16c1' }).lean();
      }
      if (!canonicalUser) {
        canonicalUser = await UserModel.findOne({ id: 'user-rjrajeshpal30' }).lean();
      }
      if (!canonicalUser) {
        canonicalUser = await UserModel.findOne({ email: 'rjrajeshpal30@gmail.com' }).lean();
      }
    } catch (qErr) {
      console.warn('[Migration] Querying Atlas for canonical user warning:', qErr);
    }
  }

  // Memory fallbacks
  if (!canonicalUser) {
    canonicalUser = memoryDb.users.find(u => u.email.toLowerCase() === 'rjrajeshpal30062003@gmail.com');
  }
  if (!canonicalUser) {
    canonicalUser = memoryDb.users.find(u => u.id === 'user-1794473436793-0d16c1');
  }
  if (!canonicalUser) {
    canonicalUser = memoryDb.users.find(u => u.id === 'user-rjrajeshpal30');
  }
  if (!canonicalUser) {
    canonicalUser = memoryDb.users.find(u => u.email.toLowerCase() === 'rjrajeshpal30@gmail.com');
  }

  // Never create a default-password canonical admin automatically in production, test, or unconfigured environments
  const candidateIds = ['demo-user-id', 'user-1794473436793-0d16c1', 'user-rjrajeshpal30'];
  if (!canonicalUser) {
    const hasLegacyOrphanData =
      memoryDb.bankAccounts.some(x => candidateIds.includes(x.userId)) ||
      memoryDb.creditCards.some(x => candidateIds.includes(x.userId)) ||
      memoryDb.transactions.some(x => candidateIds.includes(x.userId)) ||
      memoryDb.budgetAllocations.some(x => candidateIds.includes(x.userId)) ||
      memoryDb.investments.some(x => candidateIds.includes(x.userId)) ||
      memoryDb.fixedDeposits.some(x => candidateIds.includes(x.userId)) ||
      memoryDb.savingsGoals.some(x => candidateIds.includes(x.userId));

    if (hasLegacyOrphanData) {
      throw new CriticalMigrationError(
        '[Migration] Fail-closed: canonical owner account not found for v1 legacy data reconciliation. Provision the administrator account manually before running migration.'
      );
    }

    console.log('[Migration] No canonical account or legacy v1 data found; skipping v1 reconciliation without creating default credentials. Provision admin accounts manually.');
    return;
  }

  // 3. Pre-Migration Backup Snapshot (only after confirming canonical reconciliation is actually needed & viable)
  const backupPath = createDatabaseBackup('pre_reconcile_v1');
  console.log(`[Migration] Pre-migration backup verified at: ${backupPath || 'In-memory ledger'}`);

  // Preserve existing canonical user profile attributes without altering name, email, passwordHash, or verification state
  const canonicalUserId = canonicalUser.id;

  // 4. Collect historical IDs associated specifically with Rajesh Pal
  const legacyIds = candidateIds.filter(id => id !== canonicalUserId);
  console.log(`[Migration] Authoritative Canonical User: ${canonicalUserId} (${canonicalUser.email})`);
  console.log(`[Migration] Reconciling legacy user IDs: [${legacyIds.join(', ')}] -> Canonical: ${canonicalUserId}`);

  if (mongoConnected && mongoose.connection.readyState === 1) {
    try {
      // Remove only duplicate/secondary user documents with legacy IDs so existing canonical user stays untouched
      if (legacyIds.length > 0) {
        await UserModel.deleteMany({
          id: { $in: legacyIds },
          _id: { $ne: canonicalUser._id }
        });
      }
    } catch (uErr) {
      console.warn('[Migration] Cleaning duplicate legacy user IDs in Atlas warning:', uErr);
    }
  }

  // Update memory store for users: drop only duplicate legacy IDs, keep existing canonicalUser intact
  memoryDb.users = memoryDb.users.filter(u => !legacyIds.includes(u.id));
  const existingUserIdx = memoryDb.users.findIndex(u => u.id === canonicalUserId);
  if (existingUserIdx < 0) memoryDb.users.push(canonicalUser);

  // 5. BUDGET ALLOCATION DEDUPLICATION & MERGE (Resolves E11000 duplicate key collision)
  const allRajeshBudgets = memoryDb.budgetAllocations.filter(
    b => b.userId === canonicalUserId || legacyIds.includes(b.userId)
  );

  const budgetsByMonth = new Map<string, IBudgetAllocation[]>();
  for (const b of allRajeshBudgets) {
    const list = budgetsByMonth.get(b.monthYear) || [];
    list.push(b);
    budgetsByMonth.set(b.monthYear, list);
  }

  let resolvedDuplicateBudgetsCount = 0;
  const duplicateBudgetIdsToDelete: string[] = [];
  const duplicateBudgetDocsToArchive: any[] = [];
  const authoritativeBudgets: IBudgetAllocation[] = [];

  for (const [monthYear, records] of budgetsByMonth.entries()) {
    if (records.length === 1) {
      const rec = { ...records[0] };
      rec.userId = canonicalUserId;
      authoritativeBudgets.push(rec);
    } else {
      // Multiple records exist for this monthYear: resolve without Math.max heuristics
      resolvedDuplicateBudgetsCount += (records.length - 1);
      console.log(`[Migration] Resolving ${records.length} duplicate budget records for month ${monthYear}...`);

      // Determine authoritative base: select user customized record with totalBudget or canonical ID
      const userCustomRecord = records.find(r => typeof r.totalBudgetInPaise === 'number' && r.totalBudgetInPaise > 0);
      const authRecord = userCustomRecord || records.find(r => r.id.includes(canonicalUserId)) || records[0];

      for (const other of records) {
        if (other.id !== authRecord.id) {
          duplicateBudgetIdsToDelete.push(other.id);
          duplicateBudgetDocsToArchive.push(other);
        }
      }

      const consolidatedBudget: IBudgetAllocation = {
        id: `budget-${canonicalUserId}-${monthYear}`,
        userId: canonicalUserId,
        monthYear,
        totalBudgetInPaise: authRecord.totalBudgetInPaise || 4000000,
        essentialBudgetInPaise: authRecord.essentialBudgetInPaise ?? 1800000,
        funBudgetInPaise: authRecord.funBudgetInPaise ?? 400000,
        investmentBudgetInPaise: authRecord.investmentBudgetInPaise ?? 800000,
        emergencyBudgetInPaise: authRecord.emergencyBudgetInPaise ?? 500000,
        savingsBudgetInPaise: authRecord.savingsBudgetInPaise ?? 500000,
        carryForwardEnabled: Boolean(authRecord.carryForwardEnabled)
      };

      authoritativeBudgets.push(consolidatedBudget);
    }
  }

  // Remove duplicate budget records from memoryDb
  if (duplicateBudgetIdsToDelete.length > 0) {
    memoryDb.budgetAllocations = memoryDb.budgetAllocations.filter(
      b => !duplicateBudgetIdsToDelete.includes(b.id)
    );
  }
  // Ensure authoritative budgets are in memoryDb
  for (const authB of authoritativeBudgets) {
    const idx = memoryDb.budgetAllocations.findIndex(b => b.id === authB.id);
    if (idx >= 0) memoryDb.budgetAllocations[idx] = authB;
    else memoryDb.budgetAllocations.push(authB);
  }

  // 6. CASH WALLET DEDUPLICATION & PERSISTENCE
  // Strictly filter wallets associated with Rajesh; do NOT reassign demo-user-id to Rajesh
  const rajeshWallets = memoryDb.cashWallets.filter(
    w => w.userId === canonicalUserId || w.userId === 'user-rjrajeshpal30'
  );
  let authWallet: any = null;
  const dupWalletIds: string[] = [];
  if (rajeshWallets.length > 1) {
    // Authoritative selection: prefer canonical ID wallet; otherwise most recently updated
    authWallet = rajeshWallets.find(w => w.userId === canonicalUserId && w.id !== 'cash-wallet-01') ||
      rajeshWallets.find(w => w.userId === canonicalUserId) ||
      rajeshWallets[0];
    authWallet.userId = canonicalUserId;
    for (const w of rajeshWallets) {
      if (w.id !== authWallet.id) dupWalletIds.push(w.id);
    }
    memoryDb.cashWallets = memoryDb.cashWallets.filter(w => !dupWalletIds.includes(w.id));
    if (mongoConnected && mongoose.connection.readyState === 1) {
      await CashWalletModel.deleteMany({ id: { $in: dupWalletIds } });
      await CashWalletModel.findOneAndUpdate({ id: authWallet.id }, authWallet, { upsert: true });
    }
  } else if (rajeshWallets.length === 1) {
    authWallet = rajeshWallets[0];
    authWallet.userId = canonicalUserId;
  } else {
    // If no cash wallet exists for Rajesh, initialize at 0 paise (NEVER ₹4,500)
    authWallet = {
      id: `cash-${canonicalUserId}`,
      userId: canonicalUserId,
      balanceInPaise: 0,
      notes: 'Physical cash on hand',
      updatedAt: new Date().toISOString()
    };
    memoryDb.cashWallets.push(authWallet);
    if (mongoConnected && mongoose.connection.readyState === 1) {
      await CashWalletModel.findOneAndUpdate({ id: authWallet.id }, authWallet, { upsert: true });
    }
  }

  // 7. EMERGENCY FUND DEDUPLICATION & MERGE
  const rajeshFunds = memoryDb.emergencyFunds.filter(
    f => f.userId === canonicalUserId || legacyIds.includes(f.userId)
  );
  let authFund: any = null;
  const dupFundIds: string[] = [];
  if (rajeshFunds.length > 1) {
    authFund = rajeshFunds.reduce((max, f) => (f.currentBalanceInPaise > max.currentBalanceInPaise ? f : max), rajeshFunds[0]);
    authFund.userId = canonicalUserId;
    for (const f of rajeshFunds) {
      if (f.id !== authFund.id) dupFundIds.push(f.id);
    }
    memoryDb.emergencyFunds = memoryDb.emergencyFunds.filter(f => !dupFundIds.includes(f.id));
    if (mongoConnected && mongoose.connection.readyState === 1) {
      await EmergencyFundModel.deleteMany({ id: { $in: dupFundIds } });
      await EmergencyFundModel.findOneAndUpdate({ id: authFund.id }, authFund, { upsert: true });
    }
  } else if (rajeshFunds.length === 1) {
    authFund = rajeshFunds[0];
    authFund.userId = canonicalUserId;
  }

  // 8. REASSIGN REMAINING COLLECTIONS IN MEMORY
  const reassignInMemory = (arr: any[]) => {
    let count = 0;
    for (const item of (arr || [])) {
      if (legacyIds.includes(item.userId)) {
        item.userId = canonicalUserId;
        count++;
      }
    }
    return count;
  };

  const deduplicateById = (arr: any[]) => {
    const map = new Map();
    for (const item of (arr || [])) {
      if (item.id) map.set(item.id, item);
    }
    return Array.from(map.values());
  };

  memoryDb.bankAccounts = deduplicateById(memoryDb.bankAccounts);
  memoryDb.creditCards = deduplicateById(memoryDb.creditCards);
  memoryDb.transactions = deduplicateById(memoryDb.transactions);
  memoryDb.investments = deduplicateById(memoryDb.investments);
  memoryDb.fixedDeposits = deduplicateById(memoryDb.fixedDeposits);
  memoryDb.savingsGoals = deduplicateById(memoryDb.savingsGoals);

  const reassignedBanks = reassignInMemory(memoryDb.bankAccounts);
  const reassignedCards = reassignInMemory(memoryDb.creditCards);
  const reassignedTxs = reassignInMemory(memoryDb.transactions);
  const reassignedInvs = reassignInMemory(memoryDb.investments);
  const reassignedFDs = reassignInMemory(memoryDb.fixedDeposits);
  const reassignedSavings = reassignInMemory(memoryDb.savingsGoals);
  const reassignedNotifs = reassignInMemory(memoryDb.notifications);

  // 9. SYNC TO MONGODB ATLAS SAFELY
  if (mongoConnected && mongoose.connection.readyState === 1) {
    try {
      // 9.1 Archive duplicate budget allocations to audit collection before removing to ensure zero data loss
      if (duplicateBudgetDocsToArchive.length > 0) {
        await AuditBudgetSnapshotModel.insertMany(duplicateBudgetDocsToArchive.map(doc => ({
          originalId: doc.id,
          originalUserId: doc.userId,
          monthYear: doc.monthYear,
          fullDocument: doc,
          archivedAt: new Date().toISOString(),
          reason: 'Resolved E11000 duplicate key collision for canonical migration v1'
        }))).catch(err => console.warn('Audit snapshot warning:', err));
        console.log(`[Migration Atlas] Archived ${duplicateBudgetDocsToArchive.length} duplicate budget documents to "audit_budget_snapshots".`);
      }

      if (duplicateBudgetIdsToDelete.length > 0) {
        await BudgetAllocationModel.deleteMany({ id: { $in: duplicateBudgetIdsToDelete } });
        console.log(`[Migration Atlas] Deleted ${duplicateBudgetIdsToDelete.length} duplicate budget documents.`);
      }

      // Also clean up any lingering legacy budget documents
      await BudgetAllocationModel.deleteMany({ userId: { $in: legacyIds } });

      // 9.2 Upsert authoritative budgets individually (avoids compound unique key collisions)
      for (const authBudget of authoritativeBudgets) {
        await BudgetAllocationModel.findOneAndUpdate(
          { userId: canonicalUserId, monthYear: authBudget.monthYear },
          authBudget,
          { upsert: true, new: true }
        );
      }

      // 9.3 Safely reassign non-unique collections in Atlas
      await Promise.all([
        BankAccountModel.updateMany({ userId: { $in: legacyIds } }, { $set: { userId: canonicalUserId } }),
        CreditCardModel.updateMany({ userId: { $in: legacyIds } }, { $set: { userId: canonicalUserId } }),
        TransactionModel.updateMany({ userId: { $in: legacyIds } }, { $set: { userId: canonicalUserId } }),
        InvestmentModel.updateMany({ userId: { $in: legacyIds } }, { $set: { userId: canonicalUserId } }),
        FixedDepositModel.updateMany({ userId: { $in: legacyIds } }, { $set: { userId: canonicalUserId } }),
        SavingsGoalModel.updateMany({ userId: { $in: legacyIds } }, { $set: { userId: canonicalUserId } }),
        NotificationModel.updateMany({ userId: { $in: legacyIds } }, { $set: { userId: canonicalUserId } })
      ]);
      console.log(`[Migration Atlas] Successfully updated records in MongoDB Atlas to ${canonicalUserId}`);
    } catch (atlasErr) {
      console.error('[Migration Atlas Error] Failed during MongoDB Atlas migration:', atlasErr);
      const failedRecord: IMigrationRecord = {
        id: `migration-v1-failed-${Date.now()}`,
        name: MIGRATION_NAME,
        version: MIGRATION_VERSION,
        status: 'failed',
        executedAt: new Date().toISOString(),
        error: (atlasErr as any)?.message || String(atlasErr)
      };
      if (mongoConnected && mongoose.connection.readyState === 1) {
        await MigrationModel.findOneAndUpdate({ version: MIGRATION_VERSION }, failedRecord, { upsert: true }).catch(() => {});
      }
      throw new CriticalMigrationError(
        `[Migration Atlas Error] Failed during MongoDB Atlas migration v${MIGRATION_VERSION}: ${(atlasErr as any)?.message || String(atlasErr)}`
      );
    }
  }

  // 10. RECORD MIGRATION COMPLETION
  const migrationRecord: IMigrationRecord = {
    id: 'migration-v1-canonical-ownership',
    name: MIGRATION_NAME,
    version: MIGRATION_VERSION,
    status: 'completed',
    executedAt: new Date().toISOString(),
    details: {
      canonicalUserId,
      canonicalEmail: canonicalUser.email,
      legacyIds,
      resolvedDuplicateBudgetsCount,
      reassigned: {
        bankAccounts: reassignedBanks,
        creditCards: reassignedCards,
        transactions: reassignedTxs,
        investments: reassignedInvs,
        fixedDeposits: reassignedFDs,
        savingsGoals: reassignedSavings,
        notifications: reassignedNotifs
      }
    }
  };

  memoryDb.migrations.push(migrationRecord);
  saveDatabase();

  if (mongoConnected && mongoose.connection.readyState === 1) {
    try {
      await MigrationModel.findOneAndUpdate(
        { version: MIGRATION_VERSION },
        migrationRecord,
        { upsert: true }
      );
    } catch (mErr) {
      console.warn('Could not persist migration record in Atlas:', mErr);
    }
  }

  console.log(`[Migration SUCCESS] Version ${MIGRATION_VERSION} (${MIGRATION_NAME}) completed! Canonical User: ${canonicalUserId} (${canonicalUser.email}). Merged and resolved ${resolvedDuplicateBudgetsCount} duplicate budget records.`);
}

export async function reconcileUserData(user?: IUser): Promise<void> {
  // Safe permanent no-op: Data ownership is strictly managed once via versioned idempotent migrations.
  return;
}


export async function seedDemoUserAndScenarios(targetUserId?: string): Promise<string> {
  if ((process.env.NODE_ENV || '').trim().toLowerCase() === 'production') {
    throw new Error('Demo scenario seeding is disabled in production.');
  }
  const passwordHash = await bcrypt.hash('Demo@1234', 10);
  const now = new Date();
  const currentMonthYear = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const nowIso = now.toISOString();

  const userId = targetUserId || 'demo-user-id';

  const demoUser: IUser = {
    id: userId,
    name: 'Rajesh Sharma',
    email: 'rjrajeshpal30@gmail.com',
    passwordHash,
    isVerified: true,
    currency: 'INR',
    monthlyBudgetInPaise: 4000000, // ₹40,000
    reminderDayOfMonth: 25,
    emailNotificationsEnabled: true,
    createdAt: nowIso
  };

  // 1. Bank Accounts (HDFC & SBI)
  const hdfcAccount: IBankAccount = {
    id: 'bank-hdfc-01',
    userId,
    bankName: 'HDFC Bank',
    accountHolderName: 'Rajesh Sharma',
    accountType: 'Savings',
    accountNickname: 'HDFC Salary Account',
    accountNumberMasked: '•••• 4892',
    openingBalanceInPaise: 0,
    balanceInPaise: 6700000, // ₹67,000 (after transactions)
    isActive: true,
    notes: 'Primary salary account',
    createdAt: nowIso
  };

  const sbiAccount: IBankAccount = {
    id: 'bank-sbi-01',
    userId,
    bankName: 'State Bank of India',
    accountHolderName: 'Rajesh Sharma',
    accountType: 'Savings',
    accountNickname: 'SBI Savings',
    accountNumberMasked: '•••• 7120',
    openingBalanceInPaise: 1500000, // ₹15,000
    balanceInPaise: 1800000, // ₹18,000
    isActive: true,
    notes: 'Secondary emergency & bill pay account',
    createdAt: nowIso
  };

  // 2. Cash Wallet
  const cashWallet: ICashWallet = {
    id: 'cash-wallet-01',
    userId,
    balanceInPaise: 450000, // ₹4,500 (₹5,000 initial - ₹500 food expense)
    notes: 'Physical cash on hand',
    updatedAt: nowIso
  };

  // 3. Credit Cards (HDFC Regalia & ICICI Coral)
  const hdfcCreditCard: ICreditCard = {
    id: 'cc-hdfc-01',
    userId,
    cardName: 'HDFC Regalia Gold',
    bankName: 'HDFC Bank',
    cardNickname: 'HDFC Card',
    lastFourDigits: '9182',
    creditLimitInPaise: 15000000, // ₹1,50,000 limit
    outstandingBalanceInPaise: 300000, // ₹3,000 remaining (Scenario 8: had 10k, paid 7k)
    availableCreditInPaise: 14700000, // ₹1,47,000
    statementDay: 15,
    dueDay: 5,
    billingCycle: '16th to 15th',
    notes: 'Rewards on dining & travel',
    isActive: true,
    lastPaymentDate: new Date(Date.now() - 2 * 86400000).toISOString(),
    lastPaymentAmountInPaise: 700000
  };

  // 4. Budget Allocation for current month
  const budgetAllocation: IBudgetAllocation = {
    id: `budget-${userId}-${currentMonthYear}`,
    userId,
    monthYear: currentMonthYear,
    essentialBudgetInPaise: 1800000, // ₹18,000
    funBudgetInPaise: 400000, // ₹4,000
    investmentBudgetInPaise: 800000, // ₹8,000
    emergencyBudgetInPaise: 500000, // ₹5,000
    savingsBudgetInPaise: 500000, // ₹5,000
    carryForwardEnabled: false
  };

  // 5. Emergency Fund
  const emergencyFund: IEmergencyFund = {
    id: 'emergency-fund-01',
    userId,
    targetAmountInPaise: 10000000, // ₹1,00,000
    currentBalanceInPaise: 3300000, // ₹33,000 (Scenario 7 added ₹3,000)
    updatedAt: nowIso
  };

  // 6. Savings Goals
  const savingsGoals: ISavingsGoal[] = [
    {
      id: 'saving-laptop-01',
      userId,
      name: 'MacBook Pro Upgrade',
      targetAmountInPaise: 12000000, // ₹1,20,000
      savedAmountInPaise: 4500000, // ₹45,000
      targetDate: '2027-03-31',
      monthlyContributionInPaise: 1000000,
      notes: 'For coding and freelance projects'
    },
    {
      id: 'saving-travel-01',
      userId,
      name: 'Annual Family Vacation',
      targetAmountInPaise: 6000000, // ₹60,000
      savedAmountInPaise: 3000000, // ₹30,000
      targetDate: '2026-12-25',
      monthlyContributionInPaise: 500000,
      notes: 'Year-end holiday'
    }
  ];

  // 7. Investments (Scenario 6 Mutual Fund + Stocks)
  const investments: IInvestment[] = [
    {
      id: 'inv-mf-01',
      userId,
      name: 'Parag Parikh Flexi Cap Fund',
      type: 'Mutual Funds',
      investedAmountInPaise: 500000, // ₹5,000 (Scenario 6)
      currentValueInPaise: 545000, // ₹5,450 (+9%)
      investmentDate: new Date(Date.now() - 15 * 86400000).toISOString(),
      expectedReturnRate: 14.5,
      riskLevel: 'Moderate Risk',
      notes: 'Monthly SIP'
    },
    {
      id: 'inv-stocks-01',
      userId,
      name: 'NIFTY 50 Index Basket',
      type: 'Stocks',
      investedAmountInPaise: 2500000, // ₹25,000
      currentValueInPaise: 2820000, // ₹28,200 (+12.8%)
      investmentDate: new Date(Date.now() - 90 * 86400000).toISOString(),
      expectedReturnRate: 12,
      riskLevel: 'Moderate Risk',
      notes: 'Long-term equity allocation'
    }
  ];

  // 8. Fixed Deposit (Scenario 9: Principal ₹50,000, 1 year, 7.5% quarterly compounding)
  const fdStartDate = new Date(Date.now() - 335 * 86400000); // 30 days remaining!
  const fdMaturityDate = new Date(fdStartDate.getTime() + 365 * 86400000);
  const principal = 5000000; // ₹50,000 in paise
  const rate = 0.075;
  const n = 4; // Quarterly
  const t = 1;
  const maturityAmountPaise = Math.round(principal * Math.pow(1 + rate / n, n * t));
  const interestEarnedPaise = maturityAmountPaise - principal;

  const fixedDeposits: IFixedDeposit[] = [
    {
      id: 'fd-hdfc-01',
      userId,
      bankName: 'HDFC Bank',
      fdName: 'HDFC High Yield FD 1-Year',
      principalInPaise: principal,
      interestRate: 7.5,
      compoundingFrequency: 'Quarterly',
      startDate: fdStartDate.toISOString(),
      maturityDate: fdMaturityDate.toISOString(),
      durationMonths: 12,
      maturityAmountInPaise: maturityAmountPaise,
      interestEarnedInPaise: interestEarnedPaise,
      autoRenewal: false,
      status: 'Active',
      remindersSent: ['30d']
    }
  ];

  // 9. Pre-populate all 9 Mandatory Financial Scenarios in Transactions
  const transactions: ITransaction[] = [
    // Scenario 1: Salary ₹40,000 into HDFC
    {
      id: 'tx-scenario-1',
      userId,
      date: new Date(Date.now() - 10 * 86400000).toISOString(),
      type: 'income',
      mainCategory: 'Essential',
      subCategory: 'Salary',
      amountInPaise: 4000000, // ₹40,000
      paymentMethod: 'Bank Account',
      destinationAccountId: 'bank-hdfc-01',
      description: 'Monthly Salary Credit',
      notes: 'Scenario 1: Verified salary inflow directly to HDFC',
      status: 'Completed',
      createdAt: new Date(Date.now() - 10 * 86400000).toISOString()
    },
    // Scenario 2: Cash Expense ₹500 on Food
    {
      id: 'tx-scenario-2',
      userId,
      date: new Date(Date.now() - 8 * 86400000).toISOString(),
      type: 'expense',
      mainCategory: 'Essential',
      subCategory: 'Food',
      amountInPaise: 50000, // ₹500
      paymentMethod: 'Cash',
      description: 'Grocery & Fresh Food Market',
      notes: 'Scenario 2: Cash expense deducts cash balance & Essential allocation',
      status: 'Completed',
      createdAt: new Date(Date.now() - 8 * 86400000).toISOString()
    },
    // Scenario 3: Credit Card Purchase ₹2,000
    {
      id: 'tx-scenario-3',
      userId,
      date: new Date(Date.now() - 7 * 86400000).toISOString(),
      type: 'credit_card_expense',
      mainCategory: 'Essential',
      subCategory: 'Groceries',
      amountInPaise: 200000, // ₹2,000
      paymentMethod: 'Credit Card',
      creditCardId: 'cc-hdfc-01',
      description: 'Supermarket Household Supplies',
      notes: 'Scenario 3: Card outstanding increases without deducting bank balance',
      status: 'Completed',
      createdAt: new Date(Date.now() - 7 * 86400000).toISOString()
    },
    // Scenario 4: Credit Card Bill Payment ₹2,000 from SBI
    {
      id: 'tx-scenario-4',
      userId,
      date: new Date(Date.now() - 6 * 86400000).toISOString(),
      type: 'credit_card_payment',
      mainCategory: 'Liability Settlement',
      subCategory: 'Credit Card Bill Payment',
      amountInPaise: 200000, // ₹2,000
      paymentMethod: 'Bank Account',
      sourceAccountId: 'bank-sbi-01',
      creditCardId: 'cc-hdfc-01',
      description: 'Bill Settlement for HDFC Card',
      notes: 'Scenario 4: Paid from SBI; liability settled without duplicate expense',
      status: 'Completed',
      createdAt: new Date(Date.now() - 6 * 86400000).toISOString()
    },
    // Scenario 5: Bank Transfer ₹5,000 from HDFC to SBI
    {
      id: 'tx-scenario-5',
      userId,
      date: new Date(Date.now() - 5 * 86400000).toISOString(),
      type: 'transfer',
      mainCategory: 'Transfer',
      subCategory: 'Bank to Bank Transfer',
      amountInPaise: 500000, // ₹5,000
      paymentMethod: 'Bank Account',
      sourceAccountId: 'bank-hdfc-01',
      destinationAccountId: 'bank-sbi-01',
      description: 'Fund transfer to SBI for bill coverage',
      notes: 'Scenario 5: Interbank transfer; total wealth unchanged',
      status: 'Completed',
      createdAt: new Date(Date.now() - 5 * 86400000).toISOString()
    },
    // Scenario 6: Mutual Fund Investment ₹5,000 from HDFC
    {
      id: 'tx-scenario-6',
      userId,
      date: new Date(Date.now() - 4 * 86400000).toISOString(),
      type: 'investment_deposit',
      mainCategory: 'Investment',
      subCategory: 'Mutual Funds',
      amountInPaise: 500000, // ₹5,000
      paymentMethod: 'Bank Account',
      sourceAccountId: 'bank-hdfc-01',
      description: 'SIP in Parag Parikh Flexi Cap',
      notes: 'Scenario 6: Asset reallocation into investment holdings',
      status: 'Completed',
      createdAt: new Date(Date.now() - 4 * 86400000).toISOString()
    },
    // Scenario 7: Emergency Fund Deposit ₹3,000 from HDFC
    {
      id: 'tx-scenario-7',
      userId,
      date: new Date(Date.now() - 3 * 86400000).toISOString(),
      type: 'emergency_deposit',
      mainCategory: 'Emergency Fund',
      subCategory: 'Emergency Fund Deposit',
      amountInPaise: 300000, // ₹3,000
      paymentMethod: 'Bank Account',
      sourceAccountId: 'bank-hdfc-01',
      description: 'Monthly emergency cushion deposit',
      notes: 'Scenario 7: Dedicated reserve build without double expense',
      status: 'Completed',
      createdAt: new Date(Date.now() - 3 * 86400000).toISOString()
    },
    // Scenario 8: Partial Credit Card Payment (Owed ₹10,000, paid ₹7,000, remaining ₹3,000)
    {
      id: 'tx-scenario-8',
      userId,
      date: new Date(Date.now() - 2 * 86400000).toISOString(),
      type: 'credit_card_payment',
      mainCategory: 'Liability Settlement',
      subCategory: 'Credit Card Bill Payment',
      amountInPaise: 700000, // ₹7,000 paid towards 10k
      paymentMethod: 'Bank Account',
      sourceAccountId: 'bank-hdfc-01',
      creditCardId: 'cc-hdfc-01',
      description: 'Partial Bill Settlement for HDFC Card',
      notes: 'Scenario 8: Paid ₹7,000 against ₹10,000 outstanding; ₹3,000 remains',
      status: 'Completed',
      createdAt: new Date(Date.now() - 2 * 86400000).toISOString()
    }
  ];

  // In-App Notifications
  const notifications: INotification[] = [
    {
      id: 'notif-fd-01',
      userId,
      title: 'Upcoming FD Maturity in 30 Days',
      message: 'Your HDFC High Yield FD (₹50,000 principal) matures soon. Projected payout: ₹53,854.',
      type: 'fd_maturity',
      isRead: false,
      metadata: { fdId: 'fd-hdfc-01', daysRemaining: 30 },
      createdAt: new Date(Date.now() - 1 * 86400000).toISOString()
    },
    {
      id: 'notif-cc-01',
      userId,
      title: 'Credit Card Bill Reminder',
      message: 'HDFC Regalia Gold has ₹3,000 outstanding due on the 5th. Avoid late fees.',
      type: 'bill_reminder',
      isRead: false,
      metadata: { cardId: 'cc-hdfc-01', amountInPaise: 300000 },
      createdAt: new Date(Date.now() - 4 * 3600000).toISOString()
    }
  ];

  // Filter out any existing data for this user and inject seeded items
  memoryDb.users = memoryDb.users.filter(u => u.id !== userId).concat(demoUser);
  memoryDb.bankAccounts = memoryDb.bankAccounts.filter(a => a.userId !== userId).concat([hdfcAccount, sbiAccount]);
  memoryDb.cashWallets = memoryDb.cashWallets.filter(w => w.userId !== userId).concat(cashWallet);
  memoryDb.creditCards = memoryDb.creditCards.filter(c => c.userId !== userId).concat(hdfcCreditCard);
  memoryDb.budgetAllocations = memoryDb.budgetAllocations.filter(b => b.userId !== userId).concat(budgetAllocation);
  memoryDb.emergencyFunds = memoryDb.emergencyFunds.filter(e => e.userId !== userId).concat(emergencyFund);
  memoryDb.savingsGoals = memoryDb.savingsGoals.filter(s => s.userId !== userId).concat(savingsGoals);
  memoryDb.investments = memoryDb.investments.filter(i => i.userId !== userId).concat(investments);
  memoryDb.fixedDeposits = memoryDb.fixedDeposits.filter(f => f.userId !== userId).concat(fixedDeposits);
  memoryDb.transactions = memoryDb.transactions.filter(t => t.userId !== userId).concat(transactions);
  memoryDb.notifications = memoryDb.notifications.filter(n => n.userId !== userId).concat(notifications);
  memoryDb.emailLogs = [];

  saveDatabase();

  if (mongoConnected && mongoose.connection.readyState === 1) {
    try {
      await Promise.all([
        UserModel.findOneAndUpdate({ id: demoUser.id }, demoUser, { upsert: true }),
        BankAccountModel.findOneAndUpdate({ id: hdfcAccount.id }, hdfcAccount, { upsert: true }),
        BankAccountModel.findOneAndUpdate({ id: sbiAccount.id }, sbiAccount, { upsert: true }),
        CashWalletModel.findOneAndUpdate({ id: cashWallet.id }, cashWallet, { upsert: true }),
        CreditCardModel.findOneAndUpdate({ id: hdfcCreditCard.id }, hdfcCreditCard, { upsert: true }),
        BudgetAllocationModel.findOneAndUpdate({ id: budgetAllocation.id }, budgetAllocation, { upsert: true }),
        EmergencyFundModel.findOneAndUpdate({ id: emergencyFund.id }, emergencyFund, { upsert: true }),
        ...savingsGoals.map(s => SavingsGoalModel.findOneAndUpdate({ id: s.id }, s, { upsert: true })),
        ...investments.map(i => InvestmentModel.findOneAndUpdate({ id: i.id }, i, { upsert: true })),
        ...fixedDeposits.map(f => FixedDepositModel.findOneAndUpdate({ id: f.id }, f, { upsert: true })),
        ...transactions.map(t => TransactionModel.findOneAndUpdate({ id: t.id }, t, { upsert: true })),
        ...notifications.map(n => NotificationModel.findOneAndUpdate({ id: n.id }, n, { upsert: true }))
      ]);
      console.log(`Seeded demo data persisted to MongoDB Atlas for ${userId}`);
    } catch (err) {
      console.error('Error persisting seeded data to MongoDB Atlas:', err);
    }
  }

  return userId;
}

// ================= ADMIN PANEL, QUOTA, BROADCAST & OBLIGATIONS PERSISTENCE ================= //

const localDailyQuotaLocks = new Set<string>();

export async function queryAllUsersForAdmin(): Promise<IUser[]> {
  assertAuthoritativeDatabaseReady('queryAllUsersForAdmin');
  if (isAuthoritativeMongoMode()) {
    return executeAuthoritativeMongo('queryAllUsersForAdmin', async (harness) => {
      if (harness?.financialStore) {
        await harness.financialStore.onRead?.('users');
        return (harness.financialStore.users || []).map((u) => ({ ...u }));
      }
      const docs = await UserModel.find({}).sort({ createdAt: -1 }).lean();
      return docs.map((d: any) => mapAtlasUserDoc(d));
    });
  }
  return (getDb().users || []).map((u) => ({ ...u }));
}

export async function getDailyDeletionQuotaStatus(dateKey: string): Promise<IAdminDeletionQuotaRecord | null> {
  assertAuthoritativeDatabaseReady('getDailyDeletionQuotaStatus');
  if (isAuthoritativeMongoMode()) {
    return executeAuthoritativeMongo('getDailyDeletionQuotaStatus', async (harness) => {
      if (harness?.financialStore) {
        await harness.financialStore.onRead?.('adminDeletionQuotas');
        const found = (harness.financialStore.adminDeletionQuotas || []).find((q) => q.dateKey === dateKey);
        return found ? { ...found } : null;
      }
      const doc: any = await AdminDeletionQuotaModel.findOne({ dateKey }).lean();
      return doc ? stripMongoDoc<IAdminDeletionQuotaRecord>(doc) : null;
    });
  }
  const found = (getDb().adminDeletionQuotas || []).find((q) => q.dateKey === dateKey);
  return found ? { ...found } : null;
}

/**
 * Atomically claims the single account-deletion slot for `dateKey` (YYYY-MM-DD).
 * Throws 409 DAILY_DELETION_LIMIT_REACHED if already claimed today (concurrent-safe).
 */
export async function claimDailyDeletionQuotaAtomic(params: {
  dateKey: string;
  targetUserId: string;
  adminId: string;
}): Promise<IAdminDeletionQuotaRecord> {
  assertAuthoritativeDatabaseReady('claimDailyDeletionQuotaAtomic');
  const nowIso = new Date().toISOString();

  if (isAuthoritativeMongoMode()) {
    return executeAuthoritativeMongo('claimDailyDeletionQuotaAtomic', async (harness) => {
      if (harness?.financialStore) {
        if (localDailyQuotaLocks.has(params.dateKey)) {
          throw new FinancialValidationError(
            `Daily account deletion limit (1 per day) has already been reached for ${params.dateKey}.`,
            409,
            'DAILY_DELETION_LIMIT_REACHED'
          );
        }
        localDailyQuotaLocks.add(params.dateKey);
        try {
          await harness.financialStore.onWrite?.('adminDeletionQuotas');
          if (!harness.financialStore.adminDeletionQuotas) harness.financialStore.adminDeletionQuotas = [];
          const existing = harness.financialStore.adminDeletionQuotas.find((q) => q.dateKey === params.dateKey);
          if (existing) {
            throw new FinancialValidationError(
              `Daily account deletion limit (1 per day) has already been reached for ${params.dateKey}.`,
              409,
              'DAILY_DELETION_LIMIT_REACHED'
            );
          }
          const rec: IAdminDeletionQuotaRecord = {
            id: generateSecureId('delquota'),
            dateKey: params.dateKey,
            deletedCount: 1,
            targetUserId: params.targetUserId,
            adminId: params.adminId,
            status: 'reserved',
            updatedAt: nowIso,
          };
          harness.financialStore.adminDeletionQuotas.push(rec);
          return { ...rec };
        } catch (err) {
          const stillExists = (harness.financialStore.adminDeletionQuotas || []).some((q) => q.dateKey === params.dateKey);
          if (!stillExists) localDailyQuotaLocks.delete(params.dateKey);
          throw err;
        }
      }
      try {
        const created: any = await AdminDeletionQuotaModel.findOneAndUpdate(
          { dateKey: params.dateKey },
          {
            $setOnInsert: {
              id: generateSecureId('delquota'),
              dateKey: params.dateKey,
              deletedCount: 1,
              targetUserId: params.targetUserId,
              adminId: params.adminId,
              status: 'reserved',
              updatedAt: nowIso,
            },
          },
          { upsert: true, returnDocument: 'before' }
        ).lean();
        if (created) {
          throw new FinancialValidationError(
            `Daily account deletion limit (1 per day) has already been reached for ${params.dateKey}.`,
            409,
            'DAILY_DELETION_LIMIT_REACHED'
          );
        }
        const doc: any = await AdminDeletionQuotaModel.findOne({ dateKey: params.dateKey }).lean();
        return stripMongoDoc<IAdminDeletionQuotaRecord>(doc);
      } catch (err: any) {
        if (err instanceof FinancialValidationError) throw err;
        if (err?.code === 11000) {
          throw new FinancialValidationError(
            `Daily account deletion limit (1 per day) has already been reached for ${params.dateKey}.`,
            409,
            'DAILY_DELETION_LIMIT_REACHED'
          );
        }
        throw err;
      }
    });
  }

  // Single-event-loop synchronous guard prevents concurrent async races in local/test mode
  if (localDailyQuotaLocks.has(params.dateKey)) {
    throw new FinancialValidationError(
      `Daily account deletion limit (1 per day) has already been reached for ${params.dateKey}.`,
      409,
      'DAILY_DELETION_LIMIT_REACHED'
    );
  }
  localDailyQuotaLocks.add(params.dateKey);
  try {
    const db = getDb();
    const quotas = db.adminDeletionQuotas!;
    const existing = quotas.find((q) => q.dateKey === params.dateKey);
    if (existing) {
      throw new FinancialValidationError(
        `Daily account deletion limit (1 per day) has already been reached for ${params.dateKey}.`,
        409,
        'DAILY_DELETION_LIMIT_REACHED'
      );
    }
    const rec: IAdminDeletionQuotaRecord = {
      id: generateSecureId('delquota'),
      dateKey: params.dateKey,
      deletedCount: 1,
      targetUserId: params.targetUserId,
      adminId: params.adminId,
      status: 'reserved',
      updatedAt: nowIso,
    };
    quotas.push(rec);
    saveDatabase();
    return { ...rec };
  } catch (err) {
    const db = getDb();
    const stillExists = (db.adminDeletionQuotas || []).some((q) => q.dateKey === params.dateKey);
    if (!stillExists) {
      localDailyQuotaLocks.delete(params.dateKey);
    }
    throw err;
  }
}

export async function releaseDailyDeletionQuotaAtomic(dateKey: string): Promise<void> {
  localDailyQuotaLocks.delete(dateKey);
  if (isAuthoritativeMongoMode()) {
    await executeAuthoritativeMongo('releaseDailyDeletionQuotaAtomic', async (harness) => {
      if (harness?.financialStore) {
        await harness.financialStore.onWrite?.('adminDeletionQuotas');
        harness.financialStore.adminDeletionQuotas = (harness.financialStore.adminDeletionQuotas || []).filter(
          (q) => !(q.dateKey === dateKey && q.status === 'reserved')
        );
        return;
      }
      await AdminDeletionQuotaModel.deleteOne({ dateKey, status: 'reserved' });
    });
    return;
  }
  const db = getDb();
  db.adminDeletionQuotas = (db.adminDeletionQuotas || []).filter(
    (q) => !(q.dateKey === dateKey && q.status === 'reserved')
  );
  saveDatabase();
}

export async function softDeleteUserAndRevokeSessionsAtomic(params: {
  targetUserId: string;
  adminId: string;
  dateKey: string;
}): Promise<IUser> {
  assertAuthoritativeDatabaseReady('softDeleteUserAndRevokeSessionsAtomic');
  const nowIso = new Date().toISOString();
  const anonymizedEmail = `deleted+${params.targetUserId}@anonymized.finpulse.local`;
  const lockedHash = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10);

  if (isAuthoritativeMongoMode()) {
    return executeAuthoritativeMongo('softDeleteUserAndRevokeSessionsAtomic', async (harness) => {
      if (harness?.financialStore) {
        const fsStore = harness.financialStore;
        await fsStore.onWrite?.('users');
        const users = fsStore.users || [];
        const idx = users.findIndex((u) => u.id === params.targetUserId);
        if (idx < 0 || users[idx].accountStatus === 'deleted') {
          throw new FinancialValidationError('User not found or already deleted.', 404);
        }
        const updated: IUser = {
          ...users[idx],
          name: 'Deleted User',
          email: anonymizedEmail,
          passwordHash: lockedHash,
          role: 'user',
          isVerified: false,
          accountStatus: 'deleted',
          anonymized: true,
          deletedAt: nowIso,
          deletedByAdminId: params.adminId,
          emailNotificationsEnabled: false,
        };
        users[idx] = updated;
        for (const rt of fsStore.refreshTokens || []) {
          if (isOwner(rt.userId, params.targetUserId)) rt.revoked = true;
        }
        const quota = (fsStore.adminDeletionQuotas || []).find((q) => q.dateKey === params.dateKey);
        if (quota) {
          quota.status = 'completed';
          quota.updatedAt = nowIso;
        }
        return { ...updated };
      }

      const session = await mongoose.startSession();
      try {
        let updatedUser: IUser | null = null;
        await session.withTransaction(async () => {
          const doc: any = await UserModel.findOneAndUpdate(
            { id: params.targetUserId, accountStatus: { $ne: 'deleted' } },
            {
              $set: {
                name: 'Deleted User',
                email: anonymizedEmail,
                passwordHash: lockedHash,
                role: 'user',
                isVerified: false,
                accountStatus: 'deleted',
                anonymized: true,
                deletedAt: nowIso,
                deletedByAdminId: params.adminId,
                emailNotificationsEnabled: false,
              },
            },
            { session, returnDocument: 'after' }
          ).lean();
          if (!doc) {
            throw new FinancialValidationError('User not found or already deleted.', 404);
          }
          await RefreshTokenModel.updateMany(
            { userId: getOwnerFilter(params.targetUserId) },
            { $set: { revoked: true } },
            { session }
          );
          await AdminDeletionQuotaModel.findOneAndUpdate(
            { dateKey: params.dateKey },
            { $set: { status: 'completed', targetUserId: params.targetUserId, updatedAt: nowIso } },
            { session }
          );
          updatedUser = mapAtlasUserDoc(doc);
        });
        if (!updatedUser) throw new FinancialValidationError('Account deletion did not commit.', 500);
        return updatedUser;
      } finally {
        await session.endSession();
      }
    });
  }

  const db = getDb();
  const idx = db.users.findIndex((u) => u.id === params.targetUserId);
  if (idx < 0 || db.users[idx].accountStatus === 'deleted') {
    throw new FinancialValidationError('User not found or already deleted.', 404);
  }
  const prev = db.users[idx];
  const updated: IUser = {
    ...prev,
    name: 'Deleted User',
    email: anonymizedEmail,
    passwordHash: lockedHash,
    role: 'user',
    isVerified: false,
    accountStatus: 'deleted',
    anonymized: true,
    deletedAt: nowIso,
    deletedByAdminId: params.adminId,
    emailNotificationsEnabled: false,
  };
  db.users[idx] = updated;
  for (const rt of db.refreshTokens || []) {
    if (isOwner(rt.userId, params.targetUserId)) {
      rt.revoked = true;
    }
  }
  const quota = (db.adminDeletionQuotas || []).find((q) => q.dateKey === params.dateKey);
  if (quota) {
    quota.status = 'completed';
    quota.updatedAt = nowIso;
  }
  saveDatabase();
  return { ...updated };
}

export async function queryBroadcastCampaigns(limit = 30): Promise<IBroadcastEmailCampaign[]> {
  assertAuthoritativeDatabaseReady('queryBroadcastCampaigns');
  if (isAuthoritativeMongoMode()) {
    return executeAuthoritativeMongo('queryBroadcastCampaigns', async (harness) => {
      if (harness?.financialStore) {
        await harness.financialStore.onRead?.('broadcastCampaigns');
        return [...(harness.financialStore.broadcastCampaigns || [])]
          .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
          .slice(0, limit)
          .map((c) => JSON.parse(JSON.stringify(c)));
      }
      const docs = await BroadcastCampaignModel.find({}).sort({ createdAt: -1 }).limit(limit).lean();
      return docs.map((d: any) => stripMongoDoc<IBroadcastEmailCampaign>(d));
    });
  }
  return [...(getDb().broadcastCampaigns || [])]
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, limit)
    .map((c) => JSON.parse(JSON.stringify(c)));
}

export async function findBroadcastCampaignById(id: string): Promise<IBroadcastEmailCampaign | null> {
  assertAuthoritativeDatabaseReady('findBroadcastCampaignById');
  if (isAuthoritativeMongoMode()) {
    return executeAuthoritativeMongo('findBroadcastCampaignById', async (harness) => {
      if (harness?.financialStore) {
        await harness.financialStore.onRead?.('broadcastCampaigns');
        const c = (harness.financialStore.broadcastCampaigns || []).find((x) => x.id === id);
        return c ? JSON.parse(JSON.stringify(c)) : null;
      }
      const doc: any = await BroadcastCampaignModel.findOne({ id }).lean();
      return doc ? stripMongoDoc<IBroadcastEmailCampaign>(doc) : null;
    });
  }
  const c = (getDb().broadcastCampaigns || []).find((x) => x.id === id);
  return c ? JSON.parse(JSON.stringify(c)) : null;
}

export async function persistBroadcastCampaign(campaign: IBroadcastEmailCampaign): Promise<void> {
  assertAuthoritativeDatabaseReady('persistBroadcastCampaign');
  if (isAuthoritativeMongoMode()) {
    await executeAuthoritativeMongo('persistBroadcastCampaign', async (harness) => {
      if (harness?.financialStore) {
        await harness.financialStore.onWrite?.('broadcastCampaigns');
        if (!harness.financialStore.broadcastCampaigns) harness.financialStore.broadcastCampaigns = [];
        const list = harness.financialStore.broadcastCampaigns;
        const idx = list.findIndex((x) => x.id === campaign.id);
        const copy = JSON.parse(JSON.stringify(campaign));
        if (idx >= 0) list[idx] = copy;
        else list.unshift(copy);
        return;
      }
      await BroadcastCampaignModel.findOneAndUpdate({ id: campaign.id }, campaign, { upsert: true });
    });
    return;
  }
  const db = getDb();
  const list = db.broadcastCampaigns!;
  const idx = list.findIndex((x) => x.id === campaign.id);
  const copy = JSON.parse(JSON.stringify(campaign));
  if (idx >= 0) list[idx] = copy;
  else list.unshift(copy);
  saveDatabase();
}

export async function queryReleaseDrafts(): Promise<IReleaseAnnouncementDraft[]> {
  assertAuthoritativeDatabaseReady('queryReleaseDrafts');
  if (isAuthoritativeMongoMode()) {
    return executeAuthoritativeMongo('queryReleaseDrafts', async (harness) => {
      if (harness?.financialStore) {
        await harness.financialStore.onRead?.('releaseDrafts');
        return [...(harness.financialStore.releaseDrafts || [])]
          .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
          .map((d) => ({ ...d, releaseNotes: [...(d.releaseNotes || [])] }));
      }
      const docs = await ReleaseDraftModel.find({}).sort({ createdAt: -1 }).lean();
      return docs.map((d: any) => stripMongoDoc<IReleaseAnnouncementDraft>(d));
    });
  }
  return [...(getDb().releaseDrafts || [])]
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .map((d) => ({ ...d, releaseNotes: [...(d.releaseNotes || [])] }));
}

export async function findReleaseDraftById(id: string): Promise<IReleaseAnnouncementDraft | null> {
  assertAuthoritativeDatabaseReady('findReleaseDraftById');
  if (isAuthoritativeMongoMode()) {
    return executeAuthoritativeMongo('findReleaseDraftById', async (harness) => {
      if (harness?.financialStore) {
        await harness.financialStore.onRead?.('releaseDrafts');
        const d = (harness.financialStore.releaseDrafts || []).find((x) => x.id === id);
        return d ? { ...d, releaseNotes: [...(d.releaseNotes || [])] } : null;
      }
      const doc: any = await ReleaseDraftModel.findOne({ id }).lean();
      return doc ? stripMongoDoc<IReleaseAnnouncementDraft>(doc) : null;
    });
  }
  const d = (getDb().releaseDrafts || []).find((x) => x.id === id);
  return d ? { ...d, releaseNotes: [...(d.releaseNotes || [])] } : null;
}

export async function persistReleaseDraft(draft: IReleaseAnnouncementDraft): Promise<void> {
  assertAuthoritativeDatabaseReady('persistReleaseDraft');
  if (isAuthoritativeMongoMode()) {
    await executeAuthoritativeMongo('persistReleaseDraft', async (harness) => {
      if (harness?.financialStore) {
        await harness.financialStore.onWrite?.('releaseDrafts');
        if (!harness.financialStore.releaseDrafts) harness.financialStore.releaseDrafts = [];
        const list = harness.financialStore.releaseDrafts;
        const idx = list.findIndex((x) => x.id === draft.id || x.releaseKey === draft.releaseKey);
        const copy = { ...draft, releaseNotes: [...(draft.releaseNotes || [])] };
        if (idx >= 0) list[idx] = copy;
        else list.unshift(copy);
        return;
      }
      await ReleaseDraftModel.findOneAndUpdate({ releaseKey: draft.releaseKey }, draft, { upsert: true });
    });
    return;
  }
  const db = getDb();
  const list = db.releaseDrafts!;
  const idx = list.findIndex((x) => x.id === draft.id || x.releaseKey === draft.releaseKey);
  const copy = { ...draft, releaseNotes: [...(draft.releaseNotes || [])] };
  if (idx >= 0) list[idx] = copy;
  else list.unshift(copy);
  saveDatabase();
}

export function computeObligationStatus(
  amountInPaise: number,
  settledAmountInPaise: number,
  dueDate?: string,
  nowDate: Date = new Date()
): MoneyObligationStatus {
  const outstanding = Math.max(0, amountInPaise - settledAmountInPaise);
  if (outstanding <= 0) return 'Fully settled';
  if (dueDate) {
    const todayKey = nowDate.toISOString().slice(0, 10);
    const dueKey = String(dueDate).slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(dueKey) && dueKey < todayKey) {
      return 'Overdue';
    }
  }
  if (settledAmountInPaise > 0) return 'Partially settled';
  return 'Pending';
}

export async function queryObligationsForUser(userId: string): Promise<IMoneyObligation[]> {
  assertAuthoritativeDatabaseReady('queryObligationsForUser');
  const normalize = (o: IMoneyObligation): IMoneyObligation => {
    const settled = Number(o.settledAmountInPaise) || 0;
    const total = Number(o.amountInPaise) || 0;
    const outstanding = Math.max(0, total - settled);
    return {
      ...o,
      settledAmountInPaise: settled,
      outstandingAmountInPaise: outstanding,
      status: computeObligationStatus(total, settled, o.dueDate),
      settlements: Array.isArray(o.settlements) ? o.settlements : [],
    };
  };
  if (isAuthoritativeMongoMode()) {
    return executeAuthoritativeMongo('queryObligationsForUser', async (harness) => {
      if (harness?.financialStore) {
        await harness.financialStore.onRead?.('moneyObligations');
        return (harness.financialStore.moneyObligations || [])
          .filter((o) => isOwner(o.userId, userId) && o.isDeleted !== true)
          .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
          .map((o) => normalize(JSON.parse(JSON.stringify(o))));
      }
      const docs = await MoneyObligationModel.find({
        userId: getOwnerFilter(userId),
        isDeleted: { $ne: true },
      })
        .sort({ createdAt: -1 })
        .lean();
      return docs.map((d: any) => normalize(stripMongoDoc<IMoneyObligation>(d)));
    });
  }
  return (getDb().moneyObligations || [])
    .filter((o) => isOwner(o.userId, userId) && o.isDeleted !== true)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .map((o) => normalize(JSON.parse(JSON.stringify(o))));
}

export async function queryAllObligationsForScheduler(specificUserId?: string): Promise<IMoneyObligation[]> {
  assertAuthoritativeDatabaseReady('queryAllObligationsForScheduler');
  if (isAuthoritativeMongoMode()) {
    return executeAuthoritativeMongo('queryAllObligationsForScheduler', async (harness) => {
      if (harness?.financialStore) {
        await harness.financialStore.onRead?.('moneyObligations');
        return (harness.financialStore.moneyObligations || [])
          .filter((o) => o.isDeleted !== true && o.reminderEnabled && (!specificUserId || isOwner(o.userId, specificUserId)))
          .map((o) => JSON.parse(JSON.stringify(o)));
      }
      const q: any = { isDeleted: { $ne: true }, reminderEnabled: true };
      if (specificUserId) q.userId = getOwnerFilter(specificUserId);
      const docs = await MoneyObligationModel.find(q).lean();
      return docs.map((d: any) => stripMongoDoc<IMoneyObligation>(d));
    });
  }
  return (getDb().moneyObligations || [])
    .filter((o) => o.isDeleted !== true && o.reminderEnabled && (!specificUserId || isOwner(o.userId, specificUserId)))
    .map((o) => JSON.parse(JSON.stringify(o)));
}

export async function persistMoneyObligation(ob: IMoneyObligation): Promise<void> {
  assertAuthoritativeDatabaseReady('persistMoneyObligation');
  if (isAuthoritativeMongoMode()) {
    await executeAuthoritativeMongo('persistMoneyObligation', async (harness) => {
      if (harness?.financialStore) {
        await harness.financialStore.onWrite?.('moneyObligations');
        if (!harness.financialStore.moneyObligations) harness.financialStore.moneyObligations = [];
        const list = harness.financialStore.moneyObligations;
        const idx = list.findIndex((x) => x.id === ob.id);
        const copy = JSON.parse(JSON.stringify(ob));
        if (idx >= 0) list[idx] = copy;
        else list.unshift(copy);
        return;
      }
      await MoneyObligationModel.findOneAndUpdate({ id: ob.id }, ob, { upsert: true });
    });
    return;
  }
  const db = getDb();
  const list = db.moneyObligations!;
  const idx = list.findIndex((x) => x.id === ob.id);
  const copy = JSON.parse(JSON.stringify(ob));
  if (idx >= 0) list[idx] = copy;
  else list.unshift(copy);
  saveDatabase();
}

export async function findObligationByIdForUser(id: string, userId: string): Promise<IMoneyObligation | null> {
  assertAuthoritativeDatabaseReady('findObligationByIdForUser');
  if (isAuthoritativeMongoMode()) {
    return executeAuthoritativeMongo('findObligationByIdForUser', async (harness) => {
      if (harness?.financialStore) {
        await harness.financialStore.onRead?.('moneyObligations');
        const found = (harness.financialStore.moneyObligations || []).find(
          (o) => o.id === id && isOwner(o.userId, userId) && o.isDeleted !== true
        );
        return found ? JSON.parse(JSON.stringify(found)) : null;
      }
      const doc: any = await MoneyObligationModel.findOne({
        id,
        userId: getOwnerFilter(userId),
        isDeleted: { $ne: true },
      }).lean();
      return doc ? stripMongoDoc<IMoneyObligation>(doc) : null;
    });
  }
  const found = (getDb().moneyObligations || []).find(
    (o) => o.id === id && isOwner(o.userId, userId) && o.isDeleted !== true
  );
  return found ? JSON.parse(JSON.stringify(found)) : null;
}

export async function createObligationWithLedgerAtomic(
  userId: string,
  obligation: IMoneyObligation,
  linkedTx?: ITransaction | null
): Promise<IMoneyObligation> {
  const existing = (await queryObligationsForUser(userId)).find(
    (o) => obligation.idempotencyKey && o.idempotencyKey === obligation.idempotencyKey
  );
  if (existing) {
    throw new FinancialValidationError(
      'Duplicate obligation entry prevented.',
      409,
      'DUPLICATE_IDEMPOTENCY_KEY',
      { obligation: existing }
    );
  }

  if (linkedTx) {
    await runAuthoritativeFinancialTransaction('createObligationLedger', async (ctx) => {
      await applyLedgerEffectsInTx(ctx, linkedTx, userId);
      await ctx.upsertTransaction(linkedTx);
    });
  }
  await persistMoneyObligation(obligation);
  return obligation;
}

export async function settleObligationWithLedgerAtomic(
  userId: string,
  obligationId: string,
  params: {
    settlement: IObligationSettlement;
    allowOverpayment?: boolean;
    expectedUpdatedAt?: string;
    linkedTx?: ITransaction | null;
  }
): Promise<IMoneyObligation> {
  const current = await findObligationByIdForUser(obligationId, userId);
  if (!current) {
    throw new FinancialValidationError('Record not found or unauthorized.', 404);
  }
  if (params.expectedUpdatedAt && current.updatedAt && current.updatedAt !== params.expectedUpdatedAt) {
    throw new FinancialValidationError(
      'Record was modified on the server since your last sync.',
      409,
      'SYNC_CONFLICT',
      { serverRecord: current }
    );
  }
  if (
    params.settlement.idempotencyKey &&
    current.settlements.some((s) => s.idempotencyKey === params.settlement.idempotencyKey)
  ) {
    throw new FinancialValidationError(
      'Duplicate repayment/refund entry prevented.',
      409,
      'DUPLICATE_IDEMPOTENCY_KEY',
      { obligation: current }
    );
  }

  const outstanding = Math.max(0, current.amountInPaise - current.settledAmountInPaise);
  if (!params.allowOverpayment && params.settlement.amountInPaise > outstanding) {
    throw new FinancialValidationError(
      `Amount exceeds outstanding balance (${(outstanding / 100).toFixed(2)}). Enable explicit overpayment or enter up to ${outstanding} paise.`,
      400,
      'OVERPAYMENT_NOT_ALLOWED',
      { outstandingAmountInPaise: outstanding }
    );
  }

  if (params.linkedTx) {
    await runAuthoritativeFinancialTransaction('settleObligationLedger', async (ctx) => {
      await applyLedgerEffectsInTx(ctx, params.linkedTx!, userId);
      await ctx.upsertTransaction(params.linkedTx!);
    });
  }

  const nextSettled = current.settledAmountInPaise + params.settlement.amountInPaise;
  const nextOutstanding = Math.max(0, current.amountInPaise - nextSettled);
  const nowIso = new Date().toISOString();
  const updated: IMoneyObligation = {
    ...current,
    settledAmountInPaise: nextSettled,
    outstandingAmountInPaise: nextOutstanding,
    status: computeObligationStatus(current.amountInPaise, nextSettled, current.dueDate),
    settlements: [
      ...current.settlements,
      {
        ...params.settlement,
        isOverpayment: params.settlement.amountInPaise > outstanding,
      },
    ],
    updatedAt: nowIso,
  };
  await persistMoneyObligation(updated);
  return updated;
}

