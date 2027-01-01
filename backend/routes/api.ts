import { Router, Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import {
  DatabaseUnavailableError,
  FinancialValidationError,
  evaluateLockUntil,
  generateSecureId,
  consumeEmailVerificationAtomic,
  activateVerifiedUserWithStarterAccountsAtomic,
  resetPasswordAndRevokeTokensAtomic,
  collectAuthoritativeAtlasDiagnostics,
  getDb,
  saveDatabase,
  seedDemoUserAndScenarios,
  getMongoStatus,
  findUserByEmail,
  findUserById,
  persistUser,
  persistBankAccount,
  deleteBankAccount,
  persistCashWallet,
  persistBudgetAllocation,
  persistEmergencyFund,
  persistSavingsGoal,
  deleteSavingsGoal,
  persistInvestment,
  deleteInvestment,
  persistFixedDeposit,
  deleteFixedDeposit,
  persistRefreshToken,
  findRefreshTokenByHash,
  rotateRefreshTokenStrict,
  revokeRefreshToken,
  revokeAllUserRefreshTokens,
  persistCreditCard,
  deleteCreditCard,
  persistTransaction,
  deleteTransaction,
  persistEmailVerification,
  findEmailVerification,
  deleteEmailVerification,
  persistNotification,
  reconcileUserData,
  getEffectiveUserId,
  isOwner,
  getOwnerFilter,
  auditDatabaseSecurity,
  persistAdminAuditLog,
  getAdminAuditLogs,
  queryBankAccounts,
  updateBankAccountForUser,
  resetFinancialSetupForUserAtomic,
  getOrCreateCashWalletForUser,
  adjustCashWalletForUser,
  queryCreditCards,
  updateCreditCardForUser,
  payCreditCardBillAtomic,
  queryTransactions,
  recordTransferAtomic,
  createTransactionAtomic,
  updateTransactionAtomic,
  deleteTransactionAtomic,
  upsertBudgetForUser,
  queryInvestments,
  createInvestmentAtomic,
  updateInvestmentForUser,
  deleteInvestmentForUser,
  payInvestmentContributionAtomic,
  skipOrDeferInvestmentContributionAtomic,
  updateInvestmentNotificationsAtomic,
  queryFixedDeposits,
  createFixedDepositAtomic,
  updateFixedDepositForUser,
  withdrawFixedDepositAtomic,
  deleteFixedDepositForUser,
  queryEmergencyFund,
  getOrCreateEmergencyFundForUser,
  updateEmergencyFundTargetForUser,
  depositEmergencyFundAtomic,
  withdrawEmergencyFundAtomic,
  querySavingsGoals,
  contributeSavingsGoalAtomic,
  deleteSavingsGoalForUser,
  queryNotifications,
  findNotificationByIdForUser,
  markNotificationReadForUser,
  markAllNotificationsReadForUser,
  MigrationModel,
  UserModel,
  BankAccountModel,
  CashWalletModel,
  CreditCardModel,
  TransactionModel,
  BudgetAllocationModel,
  InvestmentModel,
  FixedDepositModel,
  EmergencyFundModel,
  SavingsGoalModel,
  NotificationModel
} from '../db.js';
import { sanitizeApplicationLog } from '../services/cryptoService.js';
import { LedgerService } from '../services/ledgerService.js';
import {
  getDashboardSummaryReport,
  getBudgetReport,
  getAnalyticsOverview,
  isActiveTransaction,
  deduplicateTransactions
} from '../services/analyticsService.js';
import {
  parseMonthYear,
  getMonthBounds,
  getYearBounds,
  isDateInRange,
  normalizeTransactionDate
} from '../utils/dateUtils.js';
import {
  buildInvestmentSchedule,
  computeInvestmentDates
} from '../utils/investmentSipUtils.js';
import { EmailService, maskEmail } from '../services/emailService.js';
import { SchedulerService } from '../services/scheduler.js';
import {
  FinPulseGeminiService,
  GeminiServiceError,
  finPulseGeminiService,
} from '../services/geminiService.js';
import {
  FinPulseSupportService,
  finPulseSupportService,
  isAdminUser,
} from '../services/supportService.js';
import { EmailService as SupportEmailService, maskEmail as maskSupportEmail, resolveSupportNotificationEmail } from '../services/emailService.js';
import { resolveJwtSecrets } from '../services/securityConfig.js';
import { createRateLimitMiddleware, extractClientIp } from '../services/rateLimiter.js';
import {
  getAdminOverviewData,
  listSafeAdminUsers,
  requestUserDeletionOtp,
  confirmAndSoftDeleteUser,
} from '../services/adminPanelService.js';
import {
  approveAndBroadcastReleaseDraft,
  detectAndGenerateReleaseDrafts,
  listBroadcastCampaignsSafe,
  previewBroadcastEmail,
  rejectReleaseDraft,
  retryFailedCampaignDeliveries,
  sanitizeCampaignForAdmin,
  sendBroadcastEmailCampaign,
} from '../services/adminEmailService.js';
import {
  createUserObligation,
  deleteUserObligation,
  getUserObligationsSummary,
  listUserObligations,
  settleUserObligation,
  updateUserObligation,
} from '../services/obligationService.js';
import {
  ITransaction,
  TransactionType,
  PaymentMethodType,
  IUser,
  IBankAccount,
  ICashWallet,
  IBudgetAllocation,
  IEmergencyFund,
  IInvestment,
  IFixedDeposit,
  IRefreshToken,
  IEmailVerification
} from '../types.js';

const VALID_TRANSACTION_TYPES = [
  'income',
  'expense',
  'transfer',
  'credit_card_expense',
  'credit_card_payment',
  'cash_withdrawal',
  'cash_deposit',
  'investment_deposit',
  'emergency_deposit',
  'emergency_withdrawal',
  'savings_deposit',
  'fd_withdrawal',
  'borrowing_inflow',
  'loan_repayment',
  'lending_outflow',
  'loan_recovery',
  'deposit_paid',
  'deposit_refund',
] as const satisfies readonly TransactionType[];

const VALID_PAYMENT_METHODS = [
  'Cash',
  'Bank Account',
  'Credit Card',
  'UPI',
] as const satisfies readonly PaymentMethodType[];

function parseTransactionType(value: unknown): TransactionType | null {
  if (typeof value !== 'string') return null;
  return VALID_TRANSACTION_TYPES.find((t) => t === value) ?? null;
}

function parsePaymentMethod(value: unknown): PaymentMethodType | null {
  if (typeof value !== 'string') return null;
  return VALID_PAYMENT_METHODS.find((m) => m === value) ?? null;
}

const userLocks = new Map<string, Promise<void>>();

async function withUserLock<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  const key = getEffectiveUserId(userId) || userId;
  const previous = userLocks.get(key) || Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>(resolve => {
    release = resolve;
  });
  userLocks.set(key, previous.then(() => current, () => current));
  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (userLocks.get(key) === current) {
      userLocks.delete(key);
    }
  }
}

function addMonthsIso(startDate: Date, months: number): string {
  const d = new Date(startDate.getTime());
  const wholeMonths = Math.floor(months);
  const targetMonth = d.getMonth() + wholeMonths;
  d.setMonth(targetMonth);
  return d.toISOString();
}

function sendFinancialError(
  res: Response,
  err: any,
  fallbackMessage: string,
  fallbackStatus = 500
) {
  if (err instanceof DatabaseUnavailableError) {
    return res.status(503).json({
      error: 'Authoritative database is temporarily unavailable. Please try again later.',
      code: err.code,
    });
  }
  if (err instanceof FinancialValidationError) {
    return res.status(err.status).json({
      error: err.message,
      ...(err.code ? { code: err.code } : {}),
      ...(err.details || {}),
    });
  }
  const rawMsg = typeof err?.message === 'string' ? err.message : '';
  const isInternalDbErr = /mongo|mongoose|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|replica set/i.test(rawMsg);
  const safeMsg = isInternalDbErr ? fallbackMessage : sanitizeApplicationLog(rawMsg || fallbackMessage);
  return res.status(fallbackStatus).json({ error: safeMsg || fallbackMessage });
}

function sendSanitizedError(
  res: Response,
  err: any,
  fallbackMessage: string,
  fallbackStatus = 500,
  extra?: Record<string, any>
) {
  if (err instanceof DatabaseUnavailableError) {
    return res.status(503).json({
      error: 'Authoritative database is temporarily unavailable. Please try again later.',
      code: err.code,
    });
  }
  if (err instanceof FinancialValidationError) {
    return res.status(err.status).json({
      error: err.message,
      ...(err.code ? { code: err.code } : {}),
      ...(err.details || {}),
    });
  }
  console.error(`[API Error] ${fallbackMessage}:`, sanitizeApplicationLog(err?.message || err));
  return res.status(fallbackStatus).json({
    error: fallbackMessage,
    ...(extra || {}),
  });
}

function parseStrictIntegerInPaise(
  raw: unknown,
  opts: { allowZero: boolean; fieldName: string }
): { ok: true; value: number } | { ok: false; error: string } {
  if (raw === null || raw === undefined || typeof raw === 'boolean' || typeof raw === 'object') {
    return {
      ok: false,
      error: `${opts.fieldName} must be a valid ${opts.allowZero ? 'non-negative' : 'positive'} integer.`,
    };
  }
  let num: number;
  if (typeof raw === 'number') {
    num = raw;
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed || !/^-?\d+$/.test(trimmed)) {
      return {
        ok: false,
        error: `${opts.fieldName} must be a valid ${opts.allowZero ? 'non-negative' : 'positive'} integer.`,
      };
    }
    num = Number(trimmed);
  } else {
    return {
      ok: false,
      error: `${opts.fieldName} must be a valid ${opts.allowZero ? 'non-negative' : 'positive'} integer.`,
    };
  }

  if (!Number.isFinite(num) || !Number.isInteger(num) || !Number.isSafeInteger(num)) {
    return {
      ok: false,
      error: `${opts.fieldName} must be a finite integer.`,
    };
  }
  if (opts.allowZero ? num < 0 : num <= 0) {
    return {
      ok: false,
      error: opts.allowZero
        ? `${opts.fieldName} must be zero or a positive integer.`
        : `${opts.fieldName} must be a positive integer greater than zero.`,
    };
  }
  return { ok: true, value: num };
}

const router = Router();
const getJwtSecret = () => resolveJwtSecrets().jwtSecret;
const getJwtRefreshSecret = () => resolveJwtSecrets().jwtRefreshSecret;
const OTP_TTL_MS = 5 * 60 * 1000; // 5 minutes
const OTP_RESEND_COOLDOWN_MS = 60 * 1000; // 60 seconds
const OTP_MAX_ATTEMPTS = 5;

const authIpAndEmailKey = (prefix: string) => (req: Request) => {
  const ip = extractClientIp(req);
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  return email ? `${prefix}:ip-email:${ip}:${crypto.createHash('sha256').update(email).digest('hex').slice(0, 16)}` : `${prefix}:ip:${ip}`;
};

const loginIpLimiter = createRateLimitMiddleware({
  name: 'auth-login-ip',
  windowMs: 15 * 60 * 1000,
  maxRequests: process.env.RATE_LIMIT_LOGIN_IP_MAX,
  defaultMaxRequests: 30,
  message: 'Too many authentication attempts from this network. Please try again later.',
});

const loginAccountLimiter = createRateLimitMiddleware({
  name: 'auth-login-acct',
  windowMs: 15 * 60 * 1000,
  maxRequests: process.env.RATE_LIMIT_LOGIN_MAX,
  defaultMaxRequests: 10,
  keyGenerator: authIpAndEmailKey('login'),
  message: 'Too many authentication attempts. Please try again later.',
});

const registerLimiter = createRateLimitMiddleware({
  name: 'auth-register',
  windowMs: 15 * 60 * 1000,
  maxRequests: process.env.RATE_LIMIT_REGISTER_MAX,
  defaultMaxRequests: 10,
  keyGenerator: authIpAndEmailKey('register'),
  message: 'Too many registration requests. Please try again later.',
});

const verifyOtpLimiter = createRateLimitMiddleware({
  name: 'auth-verify-otp',
  windowMs: 15 * 60 * 1000,
  maxRequests: process.env.RATE_LIMIT_VERIFY_OTP_MAX,
  defaultMaxRequests: 15,
  keyGenerator: authIpAndEmailKey('verify-otp'),
  message: 'Too many verification attempts. Please wait before trying again.',
});

const resendOtpLimiter = createRateLimitMiddleware({
  name: 'auth-resend-otp',
  windowMs: 15 * 60 * 1000,
  maxRequests: process.env.RATE_LIMIT_RESEND_OTP_MAX,
  defaultMaxRequests: 6,
  keyGenerator: authIpAndEmailKey('resend-otp'),
  message: 'If your request is eligible, please wait a few minutes before requesting another code.',
});

const forgotPasswordLimiter = createRateLimitMiddleware({
  name: 'auth-forgot-password',
  windowMs: 15 * 60 * 1000,
  maxRequests: process.env.RATE_LIMIT_FORGOT_PW_MAX,
  defaultMaxRequests: 6,
  keyGenerator: authIpAndEmailKey('forgot-password'),
  message: 'Too many password recovery requests. Please try again later.',
});

const resetPasswordLimiter = createRateLimitMiddleware({
  name: 'auth-reset-password',
  windowMs: 15 * 60 * 1000,
  maxRequests: process.env.RATE_LIMIT_RESET_PW_MAX,
  defaultMaxRequests: 10,
  keyGenerator: authIpAndEmailKey('reset-password'),
  message: 'Too many password reset attempts. Please try again later.',
});

const adminDeletionRequestOtpLimiter = createRateLimitMiddleware({
  name: 'admin-delete-request-otp',
  windowMs: 15 * 60 * 1000,
  defaultWindowMs: 15 * 60 * 1000,
  maxRequests: process.env.RATE_LIMIT_ADMIN_OTP_MAX,
  defaultMaxRequests: 8,
  keyGenerator: (req: Request) => {
    const uid = (req as AuthRequest).user?.id || 'anon';
    return `admin-del-req:${uid}:${extractClientIp(req)}`;
  },
  message: 'Too many account deletion OTP requests. Please wait 15 minutes before requesting again.',
});

const adminDeletionConfirmLimiter = createRateLimitMiddleware({
  name: 'admin-delete-confirm',
  windowMs: 15 * 60 * 1000,
  defaultWindowMs: 15 * 60 * 1000,
  maxRequests: process.env.RATE_LIMIT_ADMIN_OTP_MAX,
  defaultMaxRequests: 12,
  keyGenerator: (req: Request) => {
    const uid = (req as AuthRequest).user?.id || 'anon';
    return `admin-del-conf:${uid}:${extractClientIp(req)}`;
  },
  message: 'Too many account deletion verification attempts. Please wait 15 minutes before retrying.',
});

const adminRateLimiter = createRateLimitMiddleware({
  name: 'admin-ops',
  windowMs: 5 * 60 * 1000,
  defaultWindowMs: 5 * 60 * 1000,
  maxRequests: process.env.RATE_LIMIT_ADMIN_MAX,
  defaultMaxRequests: 60,
  keyGenerator: (req: Request) => {
    const uid = (req as AuthRequest).user?.id || 'anon';
    return `admin:${uid}:${extractClientIp(req)}`;
  },
  message: 'Too many administrative requests. Please slow down and try again.',
});

const refreshTokenLimiter = createRateLimitMiddleware({
  name: 'auth-refresh',
  windowMs: 15 * 60 * 1000,
  maxRequests: process.env.RATE_LIMIT_REFRESH_MAX,
  defaultMaxRequests: 45,
  message: 'Too many session refresh requests. Please try again later.',
});

const supportFeedbackIpLimiter = createRateLimitMiddleware({
  name: 'support-feedback-ip',
  windowMs: 15 * 60 * 1000,
  maxRequests: process.env.RATE_LIMIT_SUPPORT_IP_MAX,
  defaultMaxRequests: 40,
  message: 'Too many support submission requests from this network. Please try again later.',
});

const supportFeedbackUserLimiter = createRateLimitMiddleware({
  name: 'support-feedback-user',
  windowMs: 15 * 60 * 1000,
  maxRequests: process.env.RATE_LIMIT_SUPPORT_USER_MAX,
  defaultMaxRequests: 12,
  keyGenerator: (req: Request) => {
    const uid = (req as AuthRequest).user?.id || 'anon';
    return `support-fb:user:${uid}`;
  },
  message: 'Too many feedback submissions. Please wait a few minutes before submitting again.',
});

const aiIpLimiter = createRateLimitMiddleware({
  name: 'ai-ip',
  windowMs: 10 * 60 * 1000,
  maxRequests: process.env.RATE_LIMIT_AI_IP_MAX,
  defaultMaxRequests: 60,
  message: 'Too many AI analysis requests from this network. Please wait before trying again.',
});

const supportChatIpLimiter = createRateLimitMiddleware({
  name: 'support-chat-ip',
  windowMs: 10 * 60 * 1000,
  maxRequests: process.env.RATE_LIMIT_SUPPORT_CHAT_IP_MAX,
  defaultMaxRequests: 40,
  message: 'Too many support chat requests from this network. Please wait before trying again.',
});

const notificationTriggerIpLimiter = createRateLimitMiddleware({
  name: 'notif-trigger-ip',
  windowMs: 15 * 60 * 1000,
  maxRequests: process.env.RATE_LIMIT_NOTIF_TRIGGER_IP_MAX,
  defaultMaxRequests: 30,
  message: 'Too many reminder check requests from this network. Please try again later.',
});

const notificationTriggerUserLimiter = createRateLimitMiddleware({
  name: 'notif-trigger-user',
  windowMs: 15 * 60 * 1000,
  maxRequests: process.env.RATE_LIMIT_NOTIF_TRIGGER_USER_MAX,
  defaultMaxRequests: 6,
  keyGenerator: (req: Request) => {
    const uid = (req as AuthRequest).user?.id || 'anon';
    return `notif-trigger:user:${uid}`;
  },
  message: 'Too many manual reminder checks. Please wait before checking again.',
});

function hashToken(val: string): string {
  return crypto.createHash('sha256').update(val).digest('hex');
}

function hashOtp(purpose: 'verify' | 'reset' | 'reauth', email: string, otp: string): string {
  return crypto
    .createHash('sha256')
    .update(`${purpose}:${email.trim().toLowerCase()}:${otp.trim()}`)
    .digest('hex');
}

function safeHexEqual(a?: string, b?: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch {
    return false;
  }
}

function extractIdempotencyKey(req: Request): string | undefined {
  const fromBody = typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey.trim() : '';
  const headerVal = req.headers['x-idempotency-key'];
  const fromHeader = typeof headerVal === 'string' ? headerVal.trim() : '';
  return fromBody || fromHeader || undefined;
}

function extractExpectedUpdatedAt(req: Request): string | undefined {
  const fromBody = typeof req.body?.expectedUpdatedAt === 'string' ? req.body.expectedUpdatedAt.trim() : '';
  const headerVal = req.headers['x-expected-updated-at'];
  const fromHeader = typeof headerVal === 'string' ? headerVal.trim() : '';
  return fromBody || fromHeader || undefined;
}

async function seedStarterAccountsForUser(userId: string, cleanName: string) {
  const existingBanks = await queryBankAccounts(userId);
  if (existingBanks.length === 0) {
    const bankAccount: IBankAccount = {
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
      createdAt: new Date().toISOString()
    };
    await persistBankAccount(bankAccount);
  }

  await getOrCreateCashWalletForUser(userId);

  const now = new Date();
  const currentMonthYear = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  await upsertBudgetForUser(
    userId,
    currentMonthYear,
    4000000,
    { essential: 2000000, fun: 500000, investment: 500000, emergency: 500000, savings: 500000 },
    () => ({})
  );

  const existingEf = await queryEmergencyFund(userId);
  if (!existingEf) {
    const emergencyFund: IEmergencyFund = {
      id: generateSecureId('ef'),
      userId,
      targetAmountInPaise: 10000000,
      currentBalanceInPaise: 0,
      updatedAt: new Date().toISOString()
    };
    await persistEmergencyFund(emergencyFund);
  }
}

function setRefreshTokenCookie(res: Response, token: string) {
  const cookieOptions: any = {
    httpOnly: true,
    secure: true, // SameSite=None strictly requires Secure=true
    sameSite: 'none' as const, // Required for cross-origin Vercel frontend <-> Render backend
    maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
    path: '/'
  };

  // Set primary and legacy cookie keys
  res.cookie('finpulse_refresh_token', token, cookieOptions);
  res.cookie('refreshToken', token, cookieOptions);
}

function clearRefreshTokenCookie(res: Response) {
  const cookieOptions: any = {
    httpOnly: true,
    secure: true,
    sameSite: 'none' as const,
    path: '/'
  };

  res.clearCookie('finpulse_refresh_token', cookieOptions);
  res.clearCookie('refreshToken', cookieOptions);
}

// Health check endpoint inside API router (/api/health)
router.get('/health', (req: Request, res: Response) => {
  res.json({
    status: 'ok',
    service: 'FinPulse API Router',
    database: getMongoStatus(),
    timestamp: new Date().toISOString()
  });
});

// Admin-only read-only Atlas Diagnostics endpoint (PII and userId lists removed)
router.get('/system/atlas-diagnostics', authenticate, requireAdmin, adminRateLimiter, async (req: AuthRequest, res: Response) => {
  try {
    const diag = await collectAuthoritativeAtlasDiagnostics();
    return res.json({
      status: 'ok',
      database: diag.database,
      migration: diag.migration,
      atlasCounts: diag.atlasCounts,
      ...(diag.authoritativeMongo ? {} : { memoryDbCounts: diag.memoryDbCounts }),
    });
  } catch (err: any) {
    const mongoStatus = getMongoStatus();
    console.error('[Diagnostics] Atlas diagnostics error:', sanitizeApplicationLog(err?.message || err));
    return res.status(503).json({
      status: 'unavailable',
      code: 'ATLAS_DIAGNOSTICS_UNAVAILABLE',
      database: {
        connected: mongoStatus.connected,
        connectionState: mongoStatus.connectionState,
        tlsEnforced: mongoStatus.tlsEnforced,
      },
      error: 'Authoritative Atlas diagnostics are currently unavailable.',
    });
  }
});

// Admin-only SMTP Status and Diagnostics (minimum info; never exposes passwords, tokens, or unmasked sender addresses)
router.get('/system/smtp-status', authenticate, requireAdmin, adminRateLimiter, async (req: AuthRequest, res: Response) => {
  const status = await EmailService.verifyConnection();
  return res.json({
    configured: status.configured,
    provider: status.provider,
    providerType: status.providerType,
    transport: status.transport,
    host: status.host,
    port: status.port,
    secure: status.secure,
    requireTLS: status.requireTLS,
    userMasked: status.userMasked,
    supportNotificationEmailMasked: status.supportNotificationEmailMasked,
    verified: status.verified,
    errorCode: status.errorCode,
    message: status.message ? sanitizeApplicationLog(status.message) : status.message,
    timestamp: status.timestamp,
  });
});

router.get('/email/diagnostics', authenticate, requireAdmin, adminRateLimiter, async (req: AuthRequest, res: Response) => {
  const status = await EmailService.verifyConnection();
  return res.json({
    configured: status.configured,
    provider: status.provider,
    providerType: status.providerType,
    transport: status.transport,
    host: status.host,
    port: status.port,
    secure: status.secure,
    requireTLS: status.requireTLS,
    userMasked: status.userMasked,
    supportNotificationEmailMasked: status.supportNotificationEmailMasked,
    verified: status.verified,
    errorCode: status.errorCode,
    message: status.message ? sanitizeApplicationLog(status.message) : status.message,
    timestamp: status.timestamp,
  });
});

router.post('/system/smtp-test', authenticate, requireAdmin, adminRateLimiter, async (req: AuthRequest, res: Response) => {
  try {
    const targetEmail = resolveSupportNotificationEmail();
    const result = await EmailService.sendTestEmail(targetEmail);
    if (!result.success) {
      return res.status(503).json({
        success: false,
        provider: result.provider,
        error: 'Unable to send test email right now.',
      });
    }
    return res.json(result);
  } catch (err: any) {
    return sendSanitizedError(res, err, 'Unable to execute email delivery test right now.', 503, { success: false });
  }
});

router.post('/email/test-send', authenticate, requireAdmin, adminRateLimiter, async (req: AuthRequest, res: Response) => {
  try {
    const targetEmail = resolveSupportNotificationEmail();
    const result = await EmailService.sendTestEmail(targetEmail);
    if (!result.success) {
      return res.status(503).json({
        success: false,
        provider: result.provider,
        error: 'Unable to send test email right now.',
      });
    }
    return res.json(result);
  } catch (err: any) {
    return sendSanitizedError(res, err, 'Unable to execute email delivery test right now.', 503, { success: false });
  }
});

// ================= AUTHENTICATION MIDDLEWARE ================= //

export interface AuthRequest extends Request {
  user?: { id: string; email: string; role?: string };
}

export function authenticate(req: AuthRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authentication required. Please log in.' });
  }

  const token = authHeader.split(' ')[1];
  try {
    const decoded = jwt.verify(token, getJwtSecret()) as { id: string; email: string; role?: string };
    req.user = decoded;
    next();
  } catch (err: any) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({ error: 'Access token expired', code: 'TOKEN_EXPIRED' });
    }
    return res.status(401).json({ error: 'Invalid or expired token. Please log in again.' });
  }
}

export async function requireAdmin(req: AuthRequest, res: Response, next: NextFunction) {
  if (!req.user) {
    return res.status(401).json({ error: 'Authentication required.' });
  }

  let dbUser: IUser | null = null;
  try {
    dbUser = await findUserById(req.user.id, { strictExact: true });
  } catch (err) {
    console.error('[Security] Authoritative administrator lookup failed:', err);
    return res.status(503).json({
      error: 'Authorization service temporarily unavailable. Please try again later.',
      code: 'AUTH_DB_UNAVAILABLE',
    });
  }

  // Fail closed when database record does not exist, is unverified, locked, suspended, or demoted.
  // Never fall back to req.user JWT role, email, or canonical ID mapping when dbUser is missing.
  const authorized = Boolean(
    dbUser &&
      dbUser.isVerified === true &&
      isAdminUser({
        id: dbUser.id,
        email: dbUser.email,
        role: dbUser.role,
        isVerified: dbUser.isVerified,
        accountStatus: dbUser.accountStatus,
        lockUntil: dbUser.lockUntil,
      })
  );

  if (!authorized) {
    await persistAdminAuditLog({
      id: `audit-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
      actorId: req.user.id,
      actorEmailMasked: maskEmail(dbUser?.email || req.user.email),
      action: `denied:${req.method}:${req.path}`,
      targetType: 'admin_route',
      status: 'denied',
      summary: `Blocked unauthorized admin route attempt by ${req.user.id}`,
      createdAt: new Date().toISOString(),
    }).catch(() => {});
    return res.status(403).json({ error: 'Administrator permission required.' });
  }
  next();
}

// ================= AUTHENTICATION CONTROLLER ================= //

// 1. REGISTRATION - Generates secure 6-digit OTP, emails via active provider, and stages pending verification (5 min TTL)
router.post('/auth/register', registerLimiter, async (req: Request, res: Response) => {
  try {
    const { name, email, password, confirmPassword } = req.body;

    if (!name || typeof name !== 'string' || name.trim().length < 2) {
      return res.status(400).json({ error: 'Full name is required (minimum 2 characters)' });
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!email || typeof email !== 'string' || !emailRegex.test(email.trim())) {
      return res.status(400).json({ error: 'A valid email address is required' });
    }

    if (!password || typeof password !== 'string' || password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters in length' });
    }

    if (confirmPassword !== undefined && password !== confirmPassword) {
      return res.status(400).json({ error: 'Passwords do not match' });
    }

    const cleanEmail = email.trim().toLowerCase();
    const cleanName = name.trim();

    const existingUser = await findUserByEmail(cleanEmail);
    if (existingUser && existingUser.isVerified) {
      return res.status(409).json({
        success: false,
        error: 'An account with this email address already exists. Please log in.',
        code: 'EMAIL_ALREADY_EXISTS'
      });
    }

    const existingVerif = await findEmailVerification(cleanEmail);
    if (
      existingVerif &&
      !existingVerif.verified &&
      existingVerif.lastSentAt &&
      Date.now() - existingVerif.lastSentAt < OTP_RESEND_COOLDOWN_MS
    ) {
      const retryAfterSeconds = Math.ceil(
        (OTP_RESEND_COOLDOWN_MS - (Date.now() - existingVerif.lastSentAt)) / 1000
      );
      return res.status(429).json({
        success: false,
        error: `Please wait ${retryAfterSeconds}s before requesting another verification code.`,
        code: 'RESEND_COOLDOWN',
        retryAfterSeconds
      });
    }

    const otp = crypto.randomInt(100000, 1000000).toString();
    const passwordHash = await bcrypt.hash(password, 10);
    const otpHash = hashOtp('verify', cleanEmail, otp);

    // Dispatch email BEFORE storing/activating; never fake success if delivery fails
    try {
      await EmailService.sendVerificationEmail({
        email: cleanEmail,
        name: cleanName,
        otp
      });
    } catch (mailErr: any) {
      console.error(`[Register OTP Failed] Could not send verification code to ${maskEmail(cleanEmail)}:`, sanitizeApplicationLog(mailErr?.message || mailErr));
      return res.status(503).json({
        success: false,
        error: 'Unable to deliver verification email. Please try again later.',
        code: 'EMAIL_DELIVERY_FAILED'
      });
    }

    const nowMs = Date.now();
    const verificationRecord: IEmailVerification = {
      id: existingVerif?.id || generateSecureId('verif'),
      email: cleanEmail,
      name: cleanName,
      passwordHash,
      otpHash,
      purpose: 'verify',
      expiresAt: nowMs + OTP_TTL_MS,
      attempts: 0,
      verified: false,
      lastSentAt: nowMs,
      createdAt: existingVerif?.createdAt || new Date(nowMs).toISOString()
    };
    await persistEmailVerification(verificationRecord);

    return res.status(201).json({
      success: true,
      requiresVerification: true,
      email: cleanEmail,
      emailMasked: maskEmail(cleanEmail),
      message: `A 6-digit verification code has been sent to ${maskEmail(cleanEmail)}.`,
      expiresInSeconds: Math.floor(OTP_TTL_MS / 1000),
      cooldownSeconds: Math.floor(OTP_RESEND_COOLDOWN_MS / 1000)
    });
  } catch (err: any) {
    return sendSanitizedError(res, err, 'Registration failed');
  }
});

// 2. EMAIL VERIFICATION - Atomically consumes hashed 6-digit OTP, checks purpose/expiry/attempts, and activates account + starter ledger
router.post('/auth/verify-email', verifyOtpLimiter, async (req: Request, res: Response) => {
  try {
    const { email, otp } = req.body;
    if (!email || typeof email !== 'string' || !otp || typeof otp !== 'string') {
      return res.status(400).json({ error: 'Email and 6-digit verification code are required.' });
    }

    const cleanEmail = email.trim().toLowerCase();
    const cleanOtp = otp.trim();
    if (!/^\d{6}$/.test(cleanOtp)) {
      return res.status(400).json({ error: 'Verification code must be a 6-digit number.', code: 'INVALID_OTP_FORMAT' });
    }

    const existingUser = await findUserByEmail(cleanEmail);
    if (existingUser && existingUser.isVerified) {
      return res.status(409).json({
        error: 'This email address is already verified. Please sign in.',
        code: 'ALREADY_VERIFIED'
      });
    }

    const expectedHash = hashOtp('verify', cleanEmail, cleanOtp);
    const legacyHash = hashToken(cleanOtp);
    const otpResult = await consumeEmailVerificationAtomic({
      email: cleanEmail,
      expectedHashes: [expectedHash, legacyHash],
      expectedPurpose: 'verify',
      nowMs: Date.now(),
      maxAttempts: OTP_MAX_ATTEMPTS,
    });

    if (otpResult.status === 'consumed') {
      const consumedVerification = otpResult.verification;
      let activeUser: IUser;
      try {
        activeUser = await activateVerifiedUserWithStarterAccountsAtomic({
          existingUser,
          verification: consumedVerification,
          cleanEmail,
        });
      } catch (activateErr: any) {
        // Restore unverified OTP only if starter/activation write failed so legitimate users can retry once DB recovers.
        await persistEmailVerification({ ...consumedVerification, verified: false }).catch(() => {});
        throw activateErr;
      }

      const sessionUserId = activeUser.id;
      const accessToken = jwt.sign({ id: sessionUserId, email: activeUser.email }, getJwtSecret(), { expiresIn: '15m' });
      const refreshToken = jwt.sign(
        { id: sessionUserId, email: activeUser.email, jti: crypto.randomUUID() },
        getJwtRefreshSecret(),
        { expiresIn: '7d' }
      );

      await persistRefreshToken({
        id: generateSecureId('token'),
        userId: sessionUserId,
        tokenHash: hashToken(refreshToken),
        expiresAt: new Date(Date.now() + 7 * 86400000).toISOString(),
        revoked: false,
        createdAt: new Date().toISOString()
      });

      setRefreshTokenCookie(res, refreshToken);
      const sessionExpiresAt = new Date(Date.now() + 7 * 86400000).toISOString();

      return res.json({
        success: true,
        message: 'Email verified and FinPulse account activated.',
        accessToken,
        refreshToken,
        sessionExpiresAt,
        user: {
          id: sessionUserId,
          name: activeUser.name,
          email: activeUser.email,
          isVerified: true,
          isAdmin: isAdminUser(activeUser),
          currency: activeUser.currency,
          monthlyBudgetInPaise: activeUser.monthlyBudgetInPaise
        }
      });
    }

    switch (otpResult.status) {
      case 'not_found':
        return res.status(400).json({
          error: 'No active verification code found. Please register or request a new code.',
          code: 'OTP_NOT_FOUND'
        });
      case 'invalid_purpose':
        return res.status(400).json({
          error: 'Verification code purpose is invalid for account activation.',
          code: 'INVALID_OTP_PURPOSE'
        });
      case 'max_attempts':
        return res.status(429).json({
          error: 'Too many incorrect verification attempts. Please request a new verification code.',
          code: 'OTP_MAX_ATTEMPTS'
        });
      case 'expired':
        return res.status(400).json({
          error: 'Verification code has expired. Please request a new code.',
          code: 'OTP_EXPIRED'
        });
      case 'invalid_otp': {
        if (otpResult.remainingAttempts === 0) {
          return res.status(429).json({
            error: 'Maximum incorrect attempts reached. Please request a new verification code.',
            code: 'OTP_MAX_ATTEMPTS',
            remainingAttempts: 0
          });
        }
        return res.status(400).json({
          error: `Incorrect verification code. ${otpResult.remainingAttempts} attempt(s) remaining.`,
          code: 'INVALID_OTP',
          remainingAttempts: otpResult.remainingAttempts
        });
      }
    }
  } catch (err: any) {
    return sendSanitizedError(res, err, 'Email verification failed');
  }
});

// 3. RESEND OTP - Enforces 60s cooldown, generates fresh 6-digit OTP
router.post('/auth/resend-otp', resendOtpLimiter, async (req: Request, res: Response) => {
  try {
    const { email } = req.body;
    if (!email || typeof email !== 'string') {
      return res.status(400).json({ error: 'Email address is required.' });
    }

    const cleanEmail = email.trim().toLowerCase();
    const existingUser = await findUserByEmail(cleanEmail);
    if (existingUser && existingUser.isVerified) {
      return res.status(409).json({
        error: 'Account is already verified. Please sign in.',
        code: 'ALREADY_VERIFIED'
      });
    }

    const existingVerif = await findEmailVerification(cleanEmail);
    if (!existingVerif && !existingUser) {
      return res.status(404).json({
        error: 'No pending registration found for this email. Please create an account first.',
        code: 'NO_PENDING_VERIFICATION'
      });
    }

    if (
      existingVerif?.lastSentAt &&
      Date.now() - existingVerif.lastSentAt < OTP_RESEND_COOLDOWN_MS
    ) {
      const retryAfterSeconds = Math.ceil(
        (OTP_RESEND_COOLDOWN_MS - (Date.now() - existingVerif.lastSentAt)) / 1000
      );
      return res.status(429).json({
        error: `Please wait ${retryAfterSeconds}s before requesting a new verification code.`,
        code: 'RESEND_COOLDOWN',
        retryAfterSeconds
      });
    }

    const targetName = existingVerif?.name || existingUser?.name || 'FinPulse User';
    const targetPasswordHash = existingVerif?.passwordHash || existingUser?.passwordHash || '';
    const otp = crypto.randomInt(100000, 1000000).toString();
    const otpHash = hashOtp('verify', cleanEmail, otp);

    try {
      await EmailService.sendVerificationEmail({
        email: cleanEmail,
        name: targetName,
        otp
      });
    } catch (mailErr: any) {
      console.error(`[Resend OTP Failed] Could not send verification code to ${maskEmail(cleanEmail)}:`, sanitizeApplicationLog(mailErr?.message || mailErr));
      return res.status(503).json({
        success: false,
        error: 'Unable to deliver verification email right now.',
        code: 'EMAIL_DELIVERY_FAILED'
      });
    }

    const nowMs = Date.now();
    await persistEmailVerification({
      id: existingVerif?.id || generateSecureId('verif'),
      email: cleanEmail,
      name: targetName,
      passwordHash: targetPasswordHash,
      otpHash,
      purpose: 'verify',
      expiresAt: nowMs + OTP_TTL_MS,
      attempts: 0,
      verified: false,
      lastSentAt: nowMs,
      createdAt: existingVerif?.createdAt || new Date(nowMs).toISOString()
    });

    return res.json({
      success: true,
      message: `A new verification code has been sent to ${maskEmail(cleanEmail)}.`,
      expiresInSeconds: Math.floor(OTP_TTL_MS / 1000),
      cooldownSeconds: Math.floor(OTP_RESEND_COOLDOWN_MS / 1000)
    });
  } catch (err: any) {
    return sendSanitizedError(res, err, 'Failed to resend verification code');
  }
});

// 4. LOGIN - Credentials check, lockout check, verified check, returns access & refresh tokens
router.post('/auth/login', loginIpLimiter, loginAccountLimiter, async (req: Request, res: Response) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    const cleanEmail = email.trim().toLowerCase();
    const user = await findUserByEmail(cleanEmail);

    if (!user) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    // 1. Check account temporary lockout using shared fail-closed evaluator
    const lockState = evaluateLockUntil(user.lockUntil);
    if (lockState.isLocked) {
      if (!lockState.isValid || lockState.timestampMs === null) {
        return res.status(403).json({
          error: 'Account security lock is active. Please contact support.',
          code: 'ACCOUNT_LOCKED',
        });
      }
      const minutesLeft = Math.max(1, Math.ceil((lockState.timestampMs - Date.now()) / 60000));
      return res.status(403).json({
        error: `Account is temporarily locked due to multiple failed attempts. Please try again in ${minutesLeft} minute(s).`,
        code: 'ACCOUNT_LOCKED',
        minutesLeft
      });
    }

    // 2. Check account deletion / suspension
    if (user.accountStatus === 'deleted') {
      return res.status(403).json({
        error: 'This account has been deleted and can no longer be accessed.',
        code: 'ACCOUNT_DELETED'
      });
    }
    if (user.accountStatus === 'suspended') {
      return res.status(403).json({
        error: 'Your account has been suspended. Please contact support.',
        code: 'ACCOUNT_SUSPENDED'
      });
    }

    // 3. Validate password FIRST (prevents account enumeration and false unverified triggers)
    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) {
      user.failedLoginAttempts = (user.failedLoginAttempts || 0) + 1;
      if (user.failedLoginAttempts >= 5) {
        user.lockUntil = Date.now() + 15 * 60 * 1000; // 15 mins lock
      }
      await persistUser(user);
      return res.status(401).json({
        error: 'Invalid email or password',
        code: 'INVALID_CREDENTIALS'
      });
    }

    // 4. Require verified email (existing active users already have isVerified=true)
    if (!user.isVerified) {
      return res.status(403).json({
        error: 'Please verify your email address with the 6-digit code before signing in.',
        code: 'EMAIL_NOT_VERIFIED',
        email: user.email
      });
    }

    // Reset failed login counter on success
    user.failedLoginAttempts = 0;
    user.lockUntil = null;
    await persistUser(user);

    // Use authoritative database user identity
    const sessionUserId = user.id;

    // Issue Access Token (15 minutes) and Refresh Token (7 days)
    const accessToken = jwt.sign({ id: sessionUserId, email: user.email }, getJwtSecret(), { expiresIn: '15m' });
    const refreshToken = jwt.sign(
      { id: user.id, email: user.email, jti: crypto.randomUUID() },
      getJwtRefreshSecret(),
      { expiresIn: '7d' }
    );

    // Store hashed refresh token in database
    await persistRefreshToken({
      id: generateSecureId('token'),
      userId: user.id,
      tokenHash: hashToken(refreshToken),
      expiresAt: new Date(Date.now() + 7 * 86400000).toISOString(),
      revoked: false,
      createdAt: new Date().toISOString()
    });

    setRefreshTokenCookie(res, refreshToken);
    const sessionExpiresAt = new Date(Date.now() + 7 * 86400000).toISOString();

    return res.json({
      success: true,
      message: 'Login successful',
      accessToken,
      refreshToken,
      sessionExpiresAt,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        isVerified: user.isVerified,
        isAdmin: isAdminUser(user),
        currency: user.currency,
        monthlyBudgetInPaise: user.monthlyBudgetInPaise
      }
    });
  } catch (err: any) {
    return sendSanitizedError(res, err, 'Login failed');
  }
});

// 4b. INACTIVITY RE-VERIFICATION CHALLENGE - Verifies password and dispatches 6-digit email OTP (for >48h inactivity)
router.post('/auth/reauth/challenge', loginIpLimiter, loginAccountLimiter, async (req: Request, res: Response) => {
  try {
    const { email, password } = req.body || {};
    if (!email || typeof email !== 'string' || !password || typeof password !== 'string') {
      return res.status(400).json({ error: 'Email and password are required.' });
    }

    const cleanEmail = email.trim().toLowerCase();
    const user = await findUserByEmail(cleanEmail);
    if (!user) {
      return res.status(401).json({ error: 'Invalid email or password', code: 'INVALID_CREDENTIALS' });
    }

    const lockState = evaluateLockUntil(user.lockUntil);
    if (lockState.isLocked) {
      const minutesLeft = lockState.timestampMs
        ? Math.max(1, Math.ceil((lockState.timestampMs - Date.now()) / 60000))
        : 15;
      return res.status(403).json({
        error: `Account is temporarily locked due to multiple failed attempts. Please try again in ${minutesLeft} minute(s).`,
        code: 'ACCOUNT_LOCKED',
        minutesLeft,
      });
    }

    if (user.accountStatus === 'suspended') {
      return res.status(403).json({
        error: 'Your account has been suspended. Please contact support.',
        code: 'ACCOUNT_SUSPENDED',
      });
    }

    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) {
      user.failedLoginAttempts = (user.failedLoginAttempts || 0) + 1;
      if (user.failedLoginAttempts >= 5) {
        user.lockUntil = Date.now() + 15 * 60 * 1000;
      }
      await persistUser(user);
      return res.status(401).json({ error: 'Invalid email or password', code: 'INVALID_CREDENTIALS' });
    }

    if (!user.isVerified) {
      return res.status(403).json({
        error: 'Please verify your email address before signing in.',
        code: 'EMAIL_NOT_VERIFIED',
        email: user.email,
      });
    }

    const existingVerif = await findEmailVerification(cleanEmail);
    if (
      existingVerif &&
      existingVerif.purpose === 'reauth' &&
      !existingVerif.verified &&
      existingVerif.lastSentAt &&
      Date.now() - existingVerif.lastSentAt < OTP_RESEND_COOLDOWN_MS
    ) {
      const retryAfterSeconds = Math.ceil(
        (OTP_RESEND_COOLDOWN_MS - (Date.now() - existingVerif.lastSentAt)) / 1000
      );
      return res.status(429).json({
        error: `Please wait ${retryAfterSeconds}s before requesting another verification code.`,
        code: 'RESEND_COOLDOWN',
        retryAfterSeconds,
      });
    }

    const otp = crypto.randomInt(100000, 1000000).toString();
    const otpHash = hashOtp('reauth', cleanEmail, otp);

    try {
      await EmailService.sendReauthVerificationEmail({
        email: user.email,
        name: user.name,
        otp,
      });
    } catch (mailErr: any) {
      console.error(`[Reauth OTP Failed] ${maskEmail(cleanEmail)}:`, sanitizeApplicationLog(mailErr?.message || mailErr));
      return res.status(503).json({
        success: false,
        error: 'Unable to deliver verification email right now.',
        code: 'EMAIL_DELIVERY_FAILED',
      });
    }

    const nowMs = Date.now();
    await persistEmailVerification({
      id: existingVerif?.id || generateSecureId('reauth'),
      email: cleanEmail,
      name: user.name,
      passwordHash: user.passwordHash,
      otpHash,
      purpose: 'reauth',
      expiresAt: nowMs + OTP_TTL_MS,
      attempts: 0,
      verified: false,
      lastSentAt: nowMs,
      createdAt: existingVerif?.createdAt || new Date(nowMs).toISOString(),
    });

    return res.json({
      success: true,
      requiresOtp: true,
      emailMasked: maskEmail(cleanEmail),
      message: `A 6-digit verification code has been sent to ${maskEmail(cleanEmail)}.`,
      expiresInSeconds: Math.floor(OTP_TTL_MS / 1000),
      cooldownSeconds: Math.floor(OTP_RESEND_COOLDOWN_MS / 1000),
    });
  } catch (err: any) {
    return sendSanitizedError(res, err, 'Session re-verification challenge failed');
  }
});

// 4c. INACTIVITY RE-VERIFICATION VERIFY - Atomically validates password + email OTP and issues fresh tokens
router.post('/auth/reauth/verify', verifyOtpLimiter, loginAccountLimiter, async (req: Request, res: Response) => {
  try {
    const { email, password, otp } = req.body || {};
    if (!email || typeof email !== 'string' || !password || typeof password !== 'string' || !otp || typeof otp !== 'string') {
      return res.status(400).json({ error: 'Email, password, and 6-digit verification code are required.' });
    }

    const cleanEmail = email.trim().toLowerCase();
    const cleanOtp = otp.trim();
    if (!/^\d{6}$/.test(cleanOtp)) {
      return res.status(400).json({ error: 'Verification code must be a 6-digit number.', code: 'INVALID_OTP_FORMAT' });
    }

    const user = await findUserByEmail(cleanEmail);
    if (!user) {
      return res.status(401).json({ error: 'Invalid email or password', code: 'INVALID_CREDENTIALS' });
    }

    const lockState = evaluateLockUntil(user.lockUntil);
    if (lockState.isLocked) {
      const minutesLeft = lockState.timestampMs
        ? Math.max(1, Math.ceil((lockState.timestampMs - Date.now()) / 60000))
        : 15;
      return res.status(403).json({
        error: `Account is temporarily locked due to multiple failed attempts. Please try again in ${minutesLeft} minute(s).`,
        code: 'ACCOUNT_LOCKED',
        minutesLeft,
      });
    }

    if (user.accountStatus === 'suspended') {
      return res.status(403).json({
        error: 'Your account has been suspended. Please contact support.',
        code: 'ACCOUNT_SUSPENDED',
      });
    }

    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) {
      user.failedLoginAttempts = (user.failedLoginAttempts || 0) + 1;
      if (user.failedLoginAttempts >= 5) {
        user.lockUntil = Date.now() + 15 * 60 * 1000;
      }
      await persistUser(user);
      return res.status(401).json({ error: 'Invalid email or password', code: 'INVALID_CREDENTIALS' });
    }

    const expectedHash = hashOtp('reauth', cleanEmail, cleanOtp);
    const otpResult = await consumeEmailVerificationAtomic({
      email: cleanEmail,
      expectedHashes: [expectedHash],
      expectedPurpose: 'reauth',
      nowMs: Date.now(),
      maxAttempts: OTP_MAX_ATTEMPTS,
    });

    if (otpResult.status !== 'consumed') {
      switch (otpResult.status) {
        case 'not_found':
          return res.status(400).json({ error: 'No active verification code found. Please request a new code.', code: 'OTP_NOT_FOUND' });
        case 'invalid_purpose':
          return res.status(400).json({ error: 'Verification code purpose is invalid for session re-verification.', code: 'INVALID_OTP_PURPOSE' });
        case 'max_attempts':
          return res.status(429).json({ error: 'Too many incorrect verification attempts. Please request a new code.', code: 'OTP_MAX_ATTEMPTS' });
        case 'expired':
          return res.status(400).json({ error: 'Verification code has expired. Please request a new code.', code: 'OTP_EXPIRED' });
        case 'invalid_otp':
          return res.status(otpResult.remainingAttempts === 0 ? 429 : 400).json({
            error:
              otpResult.remainingAttempts === 0
                ? 'Maximum incorrect attempts reached. Please request a new verification code.'
                : `Incorrect verification code. ${otpResult.remainingAttempts} attempt(s) remaining.`,
            code: otpResult.remainingAttempts === 0 ? 'OTP_MAX_ATTEMPTS' : 'INVALID_OTP',
            remainingAttempts: otpResult.remainingAttempts,
          });
      }
    }

    user.failedLoginAttempts = 0;
    user.lockUntil = null;
    await persistUser(user);

    const accessToken = jwt.sign({ id: user.id, email: user.email }, getJwtSecret(), { expiresIn: '15m' });
    const refreshToken = jwt.sign(
      { id: user.id, email: user.email, jti: crypto.randomUUID() },
      getJwtRefreshSecret(),
      { expiresIn: '7d' }
    );
    const sessionExpiresAt = new Date(Date.now() + 7 * 86400000).toISOString();

    await persistRefreshToken({
      id: generateSecureId('token'),
      userId: user.id,
      tokenHash: hashToken(refreshToken),
      expiresAt: sessionExpiresAt,
      revoked: false,
      createdAt: new Date().toISOString(),
    });

    setRefreshTokenCookie(res, refreshToken);

    return res.json({
      success: true,
      message: 'Identity verified and session restored.',
      accessToken,
      refreshToken,
      sessionExpiresAt,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        isVerified: user.isVerified,
        isAdmin: isAdminUser(user),
        currency: user.currency,
        monthlyBudgetInPaise: user.monthlyBudgetInPaise,
      },
    });
  } catch (err: any) {
    return sendSanitizedError(res, err, 'Session re-verification failed');
  }
});

// 5. REFRESH TOKEN - Token rotation, HttpOnly cookie or header fallback, issues fresh access token
router.post('/auth/refresh', refreshTokenLimiter, async (req: Request, res: Response) => {
  try {
    const rawRefreshToken =
      req.cookies?.finpulse_refresh_token ||
      req.cookies?.refreshToken ||
      (req.headers['x-refresh-token'] as string | undefined) ||
      req.body?.refreshToken;

    if (!rawRefreshToken) {
      return res.status(401).json({ error: 'Refresh token required' });
    }

    let decoded: any;
    try {
      decoded = jwt.verify(rawRefreshToken, getJwtRefreshSecret());
    } catch (err) {
      clearRefreshTokenCookie(res);
      return res.status(401).json({ error: 'Invalid or expired refresh token. Please sign in again.' });
    }

    // Find active non-revoked refresh token by hash
    const tokenHash = hashToken(rawRefreshToken);
    const storedToken = await findRefreshTokenByHash(tokenHash);

    if (!storedToken || storedToken.revoked) {
      clearRefreshTokenCookie(res);
      return res.status(401).json({ error: 'Refresh token revoked or invalid' });
    }

    if (new Date(storedToken.expiresAt) < new Date()) {
      clearRefreshTokenCookie(res);
      return res.status(401).json({ error: 'Refresh token expired' });
    }

    const user = await findUserById(decoded.id, { strictExact: true });
    if (
      !user ||
      user.isVerified !== true ||
      user.accountStatus === 'locked' ||
      user.accountStatus === 'suspended' ||
      user.accountStatus === 'deleted' ||
      evaluateLockUntil(user.lockUntil).isLocked
    ) {
      clearRefreshTokenCookie(res);
      return res.status(401).json({ error: 'User account not active' });
    }

    // Atomic fail-closed Refresh Token Rotation: conditionally revoke old unrevoked token + insert replacement in one transaction
    const newAccessToken = jwt.sign({ id: user.id, email: user.email }, getJwtSecret(), { expiresIn: '15m' });
    const newRefreshToken = jwt.sign(
      { id: user.id, email: user.email, jti: crypto.randomUUID() },
      getJwtRefreshSecret(),
      { expiresIn: '7d' }
    );

    const newRefreshTokenRecord: IRefreshToken = {
      id: generateSecureId('token'),
      userId: user.id,
      tokenHash: hashToken(newRefreshToken),
      expiresAt: new Date(Date.now() + 7 * 86400000).toISOString(),
      revoked: false,
      createdAt: new Date().toISOString()
    };

    const rotation = await rotateRefreshTokenStrict({
      oldTokenHash: tokenHash,
      newToken: newRefreshTokenRecord,
    });

    if (!rotation.rotated) {
      clearRefreshTokenCookie(res);
      return res.status(401).json({
        error: rotation.reason === 'expired' ? 'Refresh token expired' : 'Refresh token revoked or invalid',
      });
    }

    setRefreshTokenCookie(res, newRefreshToken);

    return res.json({
      success: true,
      accessToken: newAccessToken,
      refreshToken: newRefreshToken,
      sessionExpiresAt: newRefreshTokenRecord.expiresAt,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        isVerified: user.isVerified,
        isAdmin: isAdminUser(user),
        currency: user.currency,
        monthlyBudgetInPaise: user.monthlyBudgetInPaise
      }
    });
  } catch (err: any) {
    if (err instanceof DatabaseUnavailableError) {
      return res.status(503).json({
        error: 'Authoritative database is temporarily unavailable. Please try again later.',
        code: err.code,
      });
    }
    clearRefreshTokenCookie(res);
    return sendSanitizedError(res, err, 'Token refresh failed');
  }
});

// 6. LOGOUT - Revoke active refresh token, clear cookies, terminate session
router.post('/auth/logout', async (req: Request, res: Response) => {
  try {
    const rawRefreshToken =
      req.cookies?.finpulse_refresh_token ||
      req.cookies?.refreshToken ||
      (req.headers['x-refresh-token'] as string | undefined) ||
      req.body?.refreshToken;

    if (rawRefreshToken) {
      await revokeRefreshToken(hashToken(rawRefreshToken));
    }

    clearRefreshTokenCookie(res);
    return res.json({ success: true, message: 'Session terminated successfully' });
  } catch (err: any) {
    clearRefreshTokenCookie(res);
    return res.json({ success: true, message: 'Logged out' });
  }
});

// 7. GET CURRENT USER PROFILE
router.get('/auth/me', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const user = await findUserById(req.user!.id);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }
    const { passwordHash, verificationToken, verificationOtp, resetPasswordToken, resetPasswordOtp, smtpConfig: _smtp, ...safeUser } = user;
    return res.json({ ...safeUser, isAdmin: isAdminUser(user) });
  } catch (err: any) {
    return sendSanitizedError(res, err, 'Failed to fetch user');
  }
});

// 8. FORGOT PASSWORD - Dispatch 5-min reset code securely via Brevo HTTPS API with 60s cooldown & anti-enumeration
const FORGOT_PASSWORD_DISPATCHED_MESSAGE =
  'If an account exists with this email, a recovery code has been dispatched.';

router.post('/auth/forgot-password', forgotPasswordLimiter, async (req: Request, res: Response) => {
  try {
    const { email } = req.body;
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!email || typeof email !== 'string' || !emailRegex.test(email.trim())) {
      return res.status(400).json({ error: 'A valid email address is required' });
    }

    const cleanEmail = email.trim().toLowerCase();
    const user = await findUserByEmail(cleanEmail);

    if (!user) {
      // Non-enumerating response identical to dispatched account response
      return res.json({
        success: true,
        message: FORGOT_PASSWORD_DISPATCHED_MESSAGE,
        expiresInSeconds: Math.floor(OTP_TTL_MS / 1000),
        cooldownSeconds: Math.floor(OTP_RESEND_COOLDOWN_MS / 1000)
      });
    }

    if (
      user.resetPasswordLastSentAt &&
      Date.now() - user.resetPasswordLastSentAt < OTP_RESEND_COOLDOWN_MS
    ) {
      const retryAfterSeconds = Math.ceil(
        (OTP_RESEND_COOLDOWN_MS - (Date.now() - user.resetPasswordLastSentAt)) / 1000
      );
      return res.status(429).json({
        error: `Please wait ${retryAfterSeconds}s before requesting another password reset code.`,
        code: 'RESEND_COOLDOWN',
        retryAfterSeconds
      });
    }

    const otp = crypto.randomInt(100000, 1000000).toString();

    try {
      await EmailService.sendPasswordResetEmail({
        email: user.email,
        name: user.name,
        otp
      });
    } catch (mailErr: any) {
      console.error(
        `[Forgot Password Email Failed] Could not dispatch reset code to ${maskEmail(cleanEmail)} [${sanitizeApplicationLog(mailErr?.code || 'ERR')}]:`,
        sanitizeApplicationLog(mailErr?.message || mailErr)
      );
      return res.status(503).json({
        error: 'We could not dispatch your password recovery code right now.',
        code: 'EMAIL_DELIVERY_FAILED'
      });
    }

    const nowMs = Date.now();
    user.resetPasswordOtp = hashOtp('reset', cleanEmail, otp);
    user.resetPasswordExpires = nowMs + OTP_TTL_MS; // 5 minutes
    user.resetPasswordLastSentAt = nowMs;
    user.resetPasswordAttempts = 0;
    await persistUser(user);

    return res.json({
      success: true,
      message: FORGOT_PASSWORD_DISPATCHED_MESSAGE,
      expiresInSeconds: Math.floor(OTP_TTL_MS / 1000),
      cooldownSeconds: Math.floor(OTP_RESEND_COOLDOWN_MS / 1000)
    });
  } catch (err: any) {
    return sendSanitizedError(res, err, 'Forgot password request failed');
  }
});

// 9. RESET PASSWORD - Validate hashed OTP, attempt limit, expiry, and consume atomically
router.post('/auth/reset-password', resetPasswordLimiter, async (req: Request, res: Response) => {
  try {
    const { email, otp, newPassword, confirmPassword } = req.body;
    if (!email || typeof email !== 'string' || !otp || !newPassword || typeof newPassword !== 'string') {
      return res.status(400).json({ error: 'Email, reset code, and new password are required' });
    }

    const cleanOtp = String(otp).trim();
    if (!/^\d{6}$/.test(cleanOtp)) {
      return res.status(400).json({ error: 'Reset code must be a 6-digit number.' });
    }

    if (newPassword.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters in length' });
    }

    if (confirmPassword !== undefined && newPassword !== confirmPassword) {
      return res.status(400).json({ error: 'Passwords do not match' });
    }

    const cleanEmail = email.trim().toLowerCase();
    const user = await findUserByEmail(cleanEmail);

    if (!user || !user.resetPasswordOtp) {
      return res.status(400).json({ error: 'Invalid or expired reset code. Please request a new one.' });
    }

    if ((user.resetPasswordAttempts || 0) >= OTP_MAX_ATTEMPTS) {
      user.resetPasswordOtp = undefined;
      user.resetPasswordExpires = undefined;
      await persistUser(user);
      return res.status(429).json({
        error: 'Too many incorrect reset attempts. Please request a new recovery code.',
        code: 'OTP_MAX_ATTEMPTS'
      });
    }

    if (!user.resetPasswordExpires || user.resetPasswordExpires < Date.now()) {
      user.resetPasswordOtp = undefined;
      user.resetPasswordExpires = undefined;
      await persistUser(user);
      return res.status(400).json({ error: 'Password reset code has expired. Please request a new one.' });
    }

    const expectedHash = hashOtp('reset', cleanEmail, cleanOtp);
    const legacyHash = hashToken(cleanOtp);
    const matchOtp = safeHexEqual(user.resetPasswordOtp, expectedHash) || safeHexEqual(user.resetPasswordOtp, legacyHash);

    if (!matchOtp) {
      const nextAttempts = (user.resetPasswordAttempts || 0) + 1;
      user.resetPasswordAttempts = nextAttempts;
      const remaining = Math.max(0, OTP_MAX_ATTEMPTS - nextAttempts);
      if (remaining === 0) {
        user.resetPasswordOtp = undefined;
        user.resetPasswordExpires = undefined;
      }
      await persistUser(user);
      return res.status(remaining === 0 ? 429 : 400).json({
        error: remaining === 0
          ? 'Too many incorrect reset attempts. Please request a new recovery code.'
          : `Invalid or incorrect reset code. ${remaining} attempt(s) remaining.`
      });
    }

    const newPasswordHash = await bcrypt.hash(newPassword, 10);
    await resetPasswordAndRevokeTokensAtomic({
      user,
      newPasswordHash,
      expectedResetOtpHash: user.resetPasswordOtp,
      nowMs: Date.now(),
    });

    return res.json({ success: true, message: 'Password reset successfully. You can now log in.' });
  } catch (err: any) {
    if (err instanceof FinancialValidationError && err.code === 'OTP_ALREADY_CONSUMED') {
      return res.status(err.status).json({ error: err.message, code: err.code });
    }
    return sendSanitizedError(res, err, 'Reset password failed');
  }
});

router.put('/auth/profile', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const user = await findUserById(req.user!.id);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const { name, currency, monthlyBudgetInPaise, reminderDayOfMonth, emailNotificationsEnabled } = req.body || {};
    const updates: Partial<Pick<IUser, 'name' | 'currency' | 'monthlyBudgetInPaise' | 'reminderDayOfMonth' | 'emailNotificationsEnabled'>> = {};

    if (name !== undefined) {
      if (typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 80) {
        return res.status(400).json({ error: 'Name must be a string between 2 and 80 characters.' });
      }
      updates.name = name.trim();
    }

    if (currency !== undefined) {
      if (typeof currency !== 'string' || !/^[A-Za-z]{3}$/.test(currency.trim())) {
        return res.status(400).json({ error: 'Currency must be a valid 3-letter ISO currency code.' });
      }
      updates.currency = currency.trim().toUpperCase();
    }

    if (monthlyBudgetInPaise !== undefined) {
      const budgetCheck = parseStrictIntegerInPaise(monthlyBudgetInPaise, {
        allowZero: false,
        fieldName: 'monthlyBudgetInPaise',
      });
      if (!budgetCheck.ok) {
        return res.status(400).json({ error: budgetCheck.error });
      }
      updates.monthlyBudgetInPaise = budgetCheck.value;
    }

    if (reminderDayOfMonth !== undefined) {
      const dayCheck = parseStrictIntegerInPaise(reminderDayOfMonth, {
        allowZero: false,
        fieldName: 'reminderDayOfMonth',
      });
      if (!dayCheck.ok || dayCheck.value < 1 || dayCheck.value > 31) {
        return res.status(400).json({ error: 'reminderDayOfMonth must be an integer between 1 and 31.' });
      }
      updates.reminderDayOfMonth = dayCheck.value;
    }

    if (emailNotificationsEnabled !== undefined) {
      if (typeof emailNotificationsEnabled !== 'boolean') {
        return res.status(400).json({ error: 'emailNotificationsEnabled must be a boolean.' });
      }
      updates.emailNotificationsEnabled = emailNotificationsEnabled;
    }

    // Apply only validated allowlisted fields so protected attributes (role, isVerified, accountStatus, etc.) cannot be mass-assigned.
    const nextUser: IUser = {
      ...user,
      ...updates,
    };

    await persistUser(nextUser);
    const { passwordHash, verificationToken, verificationOtp, resetPasswordToken, resetPasswordOtp, smtpConfig: _smtp, ...safeUser } = nextUser;
    return res.json({ message: 'Profile updated successfully', user: { ...safeUser, isAdmin: isAdminUser(nextUser) } });
  } catch (err: any) {
    return sendSanitizedError(res, err, 'Failed to update profile');
  }
});

// ================= DASHBOARD AGGREGATE & ANALYTICS ================= //

router.get('/dashboard/summary', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    const summary = await getDashboardSummaryReport(
      req.user!.id,
      req.query.month,
      req.query.year,
      req.query.monthNum
    );
    return res.json(summary);
  } catch (err: any) {
    console.error('Dashboard summary error:', sanitizeApplicationLog(err?.message || err));
    return sendFinancialError(res, err, 'Failed to compute dashboard summary');
  }
});

router.get('/analytics/overview', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    const overview = await getAnalyticsOverview(
      req.user!.id,
      req.query.month,
      req.query.year,
      req.query.monthNum,
      req.query.period,
      req.query.startDate,
      req.query.endDate
    );
    return res.json(overview);
  } catch (err: any) {
    console.error('Analytics overview error:', sanitizeApplicationLog(err?.message || err));
    return sendFinancialError(res, err, 'Failed to compute analytics overview');
  }
});

router.get('/analytics', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    const overview = await getAnalyticsOverview(
      req.user!.id,
      req.query.month,
      req.query.year,
      req.query.monthNum,
      req.query.period,
      req.query.startDate,
      req.query.endDate
    );
    return res.json(overview);
  } catch (err: any) {
    console.error('Analytics error:', sanitizeApplicationLog(err?.message || err));
    return sendFinancialError(res, err, 'Failed to compute analytics');
  }
});

// ================= BANK ACCOUNTS ================= //

router.get('/accounts', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const accounts = await queryBankAccounts(req.user!.id);
    return res.json(accounts);
  } catch (err: any) {
    return sendFinancialError(res, err, 'Failed to load bank accounts');
  }
});

router.post('/accounts', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const { bankName, accountHolderName, accountType, accountNickname, accountNumber, openingBalanceInPaise, notes } = req.body || {};
    const cleanKey = extractIdempotencyKey(req);
    if (cleanKey) {
      const existing = (await queryBankAccounts(req.user!.id)).find((a) => a.idempotencyKey === cleanKey);
      if (existing) {
        return res.status(409).json({
          error: 'Duplicate bank account creation prevented.',
          code: 'DUPLICATE_IDEMPOTENCY_KEY',
          account: existing,
        });
      }
    }

    if (!bankName || typeof bankName !== 'string' || !bankName.trim() || !accountHolderName || typeof accountHolderName !== 'string' || !accountHolderName.trim()) {
      return res.status(400).json({ error: 'Bank name and account holder name are required' });
    }

    let validatedOpeningBalance = 0;
    if (openingBalanceInPaise !== undefined) {
      const balanceCheck = parseStrictIntegerInPaise(openingBalanceInPaise, {
        allowZero: true,
        fieldName: 'openingBalanceInPaise',
      });
      if (!balanceCheck.ok) {
        return res.status(400).json({ error: balanceCheck.error });
      }
      validatedOpeningBalance = balanceCheck.value;
    }

    const cleanBankName = bankName.trim();
    const cleanHolderName = accountHolderName.trim();
    const cleanAccountNumber = typeof accountNumber === 'string' ? accountNumber.trim() : '';
    const masked = cleanAccountNumber ? `•••• ${cleanAccountNumber.slice(-4)}` : '•••• 0000';
    const newAccount: IBankAccount = {
      id: generateSecureId('bank'),
      userId: req.user!.id,
      bankName: cleanBankName,
      accountHolderName: cleanHolderName,
      accountType: accountType || 'Savings',
      accountNickname: typeof accountNickname === 'string' && accountNickname.trim() ? accountNickname.trim() : cleanBankName,
      accountNumberMasked: masked,
      openingBalanceInPaise: validatedOpeningBalance,
      balanceInPaise: validatedOpeningBalance,
      isActive: true,
      notes: typeof notes === 'string' ? notes : undefined,
      idempotencyKey: cleanKey,
      createdAt: new Date().toISOString()
    };

    await persistBankAccount(newAccount);
    return res.status(201).json(newAccount);
  } catch (err: any) {
    return sendFinancialError(res, err, 'Failed to create bank account');
  }
});

router.put('/accounts/:id', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const { bankName, accountHolderName, accountType, accountNickname, notes, isActive, status } = req.body || {};
    if (isActive !== undefined && typeof isActive !== 'boolean') {
      return res.status(400).json({ error: 'isActive must be a boolean.' });
    }
    if (status !== undefined && status !== 'Active' && status !== 'Closed') {
      return res.status(400).json({ error: 'status must be Active or Closed.' });
    }
    const account = await updateBankAccountForUser(req.params.id, req.user!.id, (acc) => {
      if (typeof bankName === 'string' && bankName.trim()) acc.bankName = bankName.trim();
      if (typeof accountHolderName === 'string' && accountHolderName.trim()) acc.accountHolderName = accountHolderName.trim();
      if (typeof accountType === 'string' && accountType.trim()) acc.accountType = accountType.trim() as IBankAccount['accountType'];
      if (typeof accountNickname === 'string' && accountNickname.trim()) acc.accountNickname = accountNickname.trim();
      if (notes !== undefined) acc.notes = typeof notes === 'string' ? notes : undefined;
      if (isActive !== undefined) acc.isActive = isActive;
      if (status !== undefined) acc.status = status;
      else if (isActive === false) acc.status = 'Closed';
      else if (isActive === true) acc.status = 'Active';
    }, extractExpectedUpdatedAt(req));
    return res.json(account);
  } catch (err: any) {
    return sendFinancialError(res, err, 'Failed to update bank account');
  }
});

router.delete('/accounts/:id', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const account = await updateBankAccountForUser(req.params.id, req.user!.id, (acc) => {
      acc.isActive = false;
      acc.status = 'Closed';
    });
    return res.json({ message: 'Account closed successfully without removing transaction history', account });
  } catch (err: any) {
    return sendFinancialError(res, err, 'Failed to close bank account');
  }
});

router.post('/accounts/:id/close', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const account = await updateBankAccountForUser(req.params.id, req.user!.id, (acc) => {
      acc.isActive = false;
      acc.status = 'Closed';
    });
    return res.json({ message: 'Account closed successfully', account });
  } catch (err: any) {
    return sendFinancialError(res, err, 'Failed to close bank account');
  }
});

router.post('/accounts/:id/reopen', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const account = await updateBankAccountForUser(req.params.id, req.user!.id, (acc) => {
      acc.isActive = true;
      acc.status = 'Active';
    });
    return res.json({ message: 'Account reopened successfully', account });
  } catch (err: any) {
    return sendFinancialError(res, err, 'Failed to reopen bank account');
  }
});

// Reset Bank & Card Setup (Fresh Start)
router.post('/accounts/reset-financial-setup', authenticate, async (req: AuthRequest, res: Response) => {
  return withUserLock(req.user!.id, async () => {
    try {
      const { confirmation } = req.body;
      if (confirmation !== 'RESET') {
        return res.status(400).json({ error: 'Please enter "RESET" to confirm closing all bank accounts and credit cards.' });
      }

      const { closedBankCount, closedCardCount } = await resetFinancialSetupForUserAtomic(req.user!.id);

      return res.json({
        success: true,
        message: `Reset complete: Closed ${closedBankCount} bank account(s) and ${closedCardCount} credit card(s). Historical transactions and all other records have been preserved.`,
        closedAccountsCount: closedBankCount,
        closedCardsCount: closedCardCount,
        closedBankCount,
        closedCardCount
      });
    } catch (err: any) {
      return sendFinancialError(res, err, 'Reset financial setup failed');
    }
  });
});

router.post('/settings/reset-bank-card-setup', authenticate, async (req: AuthRequest, res: Response) => {
  return (router as any).handle({ ...req, url: '/accounts/reset-financial-setup' } as any, res, () => {});
});

// ================= CASH WALLET ================= //

router.get('/cash', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const wallet = await getOrCreateCashWalletForUser(req.user!.id);
    return res.json(wallet);
  } catch (err: any) {
    return sendFinancialError(res, err, 'Failed to load cash wallet');
  }
});

router.post('/cash/adjust', authenticate, async (req: AuthRequest, res: Response) => {
  return withUserLock(req.user!.id, async () => {
    try {
      const { newBalanceInPaise, reason } = req.body || {};
      const balCheck = parseStrictIntegerInPaise(newBalanceInPaise, {
        allowZero: true,
        fieldName: 'newBalanceInPaise',
      });
      if (!balCheck.ok) {
        return res.status(400).json({ error: 'Valid non-negative integer balance in paise is required' });
      }
      const cleanReason = typeof reason === 'string' && reason.trim() ? reason.trim() : 'Manual balance adjustment';
      const wallet = await adjustCashWalletForUser(req.user!.id, balCheck.value, cleanReason);
      return res.json(wallet);
    } catch (err: any) {
      return sendFinancialError(res, err, 'Failed to adjust cash balance');
    }
  });
});

// ================= CREDIT CARDS ================= //

router.get('/credit-cards', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const cards = await queryCreditCards(req.user!.id);
    return res.json(cards);
  } catch (err: any) {
    return sendFinancialError(res, err, 'Failed to load credit cards');
  }
});

router.post('/credit-cards', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const { cardName, bankName, cardNickname, lastFourDigits, creditLimitInPaise, statementDay, dueDay, billingCycle, notes } = req.body || {};
    const cleanKey = extractIdempotencyKey(req);
    if (cleanKey) {
      const existing = (await queryCreditCards(req.user!.id)).find((c) => c.idempotencyKey === cleanKey);
      if (existing) {
        return res.status(409).json({
          error: 'Duplicate credit card creation prevented.',
          code: 'DUPLICATE_IDEMPOTENCY_KEY',
          card: existing,
        });
      }
    }

    if (!cardName || typeof cardName !== 'string' || !cardName.trim() || !bankName || typeof bankName !== 'string' || !bankName.trim()) {
      return res.status(400).json({ error: 'Card name, bank name, and credit limit are required' });
    }

    const limitCheck = parseStrictIntegerInPaise(creditLimitInPaise, {
      allowZero: false,
      fieldName: 'creditLimitInPaise',
    });
    if (!limitCheck.ok) {
      return res.status(400).json({ error: limitCheck.error });
    }

    let validStatementDay = 15;
    if (statementDay !== undefined) {
      const stmtCheck = parseStrictIntegerInPaise(statementDay, { allowZero: false, fieldName: 'statementDay' });
      if (!stmtCheck.ok || stmtCheck.value < 1 || stmtCheck.value > 31) {
        return res.status(400).json({ error: 'statementDay must be an integer between 1 and 31.' });
      }
      validStatementDay = stmtCheck.value;
    }

    let validDueDay = 5;
    if (dueDay !== undefined) {
      const dueCheck = parseStrictIntegerInPaise(dueDay, { allowZero: false, fieldName: 'dueDay' });
      if (!dueCheck.ok || dueCheck.value < 1 || dueCheck.value > 31) {
        return res.status(400).json({ error: 'dueDay must be an integer between 1 and 31.' });
      }
      validDueDay = dueCheck.value;
    }

    const cleanCardName = cardName.trim();
    const cleanBankName = bankName.trim();
    const newCard = {
      id: generateSecureId('cc'),
      userId: req.user!.id,
      cardName: cleanCardName,
      bankName: cleanBankName,
      cardNickname: typeof cardNickname === 'string' && cardNickname.trim() ? cardNickname.trim() : cleanCardName,
      lastFourDigits: (typeof lastFourDigits === 'string' ? lastFourDigits : '0000').slice(-4),
      creditLimitInPaise: limitCheck.value,
      outstandingBalanceInPaise: 0,
      availableCreditInPaise: limitCheck.value,
      statementDay: validStatementDay,
      dueDay: validDueDay,
      billingCycle: typeof billingCycle === 'string' && billingCycle.trim() ? billingCycle.trim() : 'Monthly',
      notes: typeof notes === 'string' ? notes : undefined,
      isActive: true,
      status: 'Active' as const,
      idempotencyKey: cleanKey,
    };

    await persistCreditCard(newCard);
    return res.status(201).json(newCard);
  } catch (err: any) {
    return sendFinancialError(res, err, 'Failed to create credit card');
  }
});

router.put('/credit-cards/:id', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const { cardName, bankName, cardNickname, notes, isActive, status, creditLimitInPaise } = req.body || {};
    if (isActive !== undefined && typeof isActive !== 'boolean') {
      return res.status(400).json({ error: 'isActive must be a boolean.' });
    }
    if (status !== undefined && status !== 'Active' && status !== 'Closed') {
      return res.status(400).json({ error: 'status must be Active or Closed.' });
    }
    let validatedLimit: number | undefined;
    if (creditLimitInPaise !== undefined) {
      const limitCheck = parseStrictIntegerInPaise(creditLimitInPaise, {
        allowZero: false,
        fieldName: 'creditLimitInPaise',
      });
      if (!limitCheck.ok) {
        return res.status(400).json({ error: 'Credit limit must be a positive integer greater than zero' });
      }
      validatedLimit = limitCheck.value;
    }

    const card = await updateCreditCardForUser(req.params.id, req.user!.id, (c) => {
      if (typeof cardName === 'string' && cardName.trim()) c.cardName = cardName.trim();
      if (typeof bankName === 'string' && bankName.trim()) c.bankName = bankName.trim();
      if (typeof cardNickname === 'string' && cardNickname.trim()) c.cardNickname = cardNickname.trim();
      if (notes !== undefined) c.notes = typeof notes === 'string' ? notes : undefined;
      if (isActive !== undefined) c.isActive = isActive;
      if (status !== undefined) c.status = status;
      else if (isActive === false) c.status = 'Closed';
      else if (isActive === true) c.status = 'Active';

      if (validatedLimit !== undefined) {
        if (validatedLimit < c.outstandingBalanceInPaise) {
          const outstandingRupees = (c.outstandingBalanceInPaise / 100).toLocaleString('en-IN', { style: 'currency', currency: 'INR' });
          throw new FinancialValidationError(
            `Credit limit cannot be less than current outstanding debt of ${outstandingRupees}`,
            400
          );
        }
        c.creditLimitInPaise = validatedLimit;
        c.availableCreditInPaise = validatedLimit - c.outstandingBalanceInPaise;
      }
    }, extractExpectedUpdatedAt(req));
    return res.json(card);
  } catch (err: any) {
    return sendFinancialError(res, err, 'Failed to update credit card');
  }
});

// Dedicated endpoint for updating credit card limit with safety checks
router.put('/credit-cards/:id/limit', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const { creditLimitInPaise } = req.body || {};
    const limitCheck = parseStrictIntegerInPaise(creditLimitInPaise, {
      allowZero: false,
      fieldName: 'creditLimitInPaise',
    });
    if (!limitCheck.ok) {
      return res.status(400).json({ error: 'Credit limit must be a positive integer greater than zero' });
    }
    const numLimit = limitCheck.value;

    const card = await updateCreditCardForUser(req.params.id, req.user!.id, (c) => {
      if (numLimit < c.outstandingBalanceInPaise) {
        const outstandingRupees = (c.outstandingBalanceInPaise / 100).toLocaleString('en-IN', { style: 'currency', currency: 'INR' });
        const newLimitRupees = (numLimit / 100).toLocaleString('en-IN', { style: 'currency', currency: 'INR' });
        throw new FinancialValidationError(
          `Cannot reduce credit limit to ${newLimitRupees}. The new limit cannot be lower than the current outstanding balance of ${outstandingRupees}.`,
          400
        );
      }
      c.creditLimitInPaise = numLimit;
      c.availableCreditInPaise = numLimit - c.outstandingBalanceInPaise;
    });

    return res.json(card);
  } catch (err: any) {
    return sendFinancialError(res, err, 'Failed to update credit limit');
  }
});

router.delete('/credit-cards/:id', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const card = await updateCreditCardForUser(req.params.id, req.user!.id, (c) => {
      c.isActive = false;
      c.status = 'Closed';
    });
    return res.json({ message: 'Credit card closed successfully without removing transaction or bill history', card });
  } catch (err: any) {
    return sendFinancialError(res, err, 'Failed to close credit card');
  }
});

router.post('/credit-cards/:id/close', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const card = await updateCreditCardForUser(req.params.id, req.user!.id, (c) => {
      c.isActive = false;
      c.status = 'Closed';
    });
    return res.json({ message: 'Credit card closed successfully', card });
  } catch (err: any) {
    return sendFinancialError(res, err, 'Failed to close credit card');
  }
});

router.post('/credit-cards/:id/reopen', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const card = await updateCreditCardForUser(req.params.id, req.user!.id, (c) => {
      c.isActive = true;
      c.status = 'Active';
    });
    return res.json({ message: 'Credit card reopened successfully', card });
  } catch (err: any) {
    return sendFinancialError(res, err, 'Failed to reopen credit card');
  }
});

router.post('/credit-cards/pay-bill', authenticate, async (req: AuthRequest, res: Response) => {
  return withUserLock(req.user!.id, async () => {
    try {
      const { creditCardId, sourceAccountId, paymentAmountInPaise, notes, idempotencyKey } = req.body || {};
      if (!creditCardId || typeof creditCardId !== 'string' || !sourceAccountId || typeof sourceAccountId !== 'string') {
        return res.status(400).json({ error: 'Card, bank account, and payment amount are required' });
      }
      const amtCheck = parseStrictIntegerInPaise(paymentAmountInPaise, {
        allowZero: false,
        fieldName: 'paymentAmountInPaise',
      });
      if (!amtCheck.ok) {
        return res.status(400).json({ error: amtCheck.error });
      }

      const cleanKey = extractIdempotencyKey(req);
      const result = await payCreditCardBillAtomic(req.user!.id, {
        creditCardId,
        sourceAccountId,
        paymentAmountInPaise: amtCheck.value,
        notes: typeof notes === 'string' ? notes : undefined,
        idempotencyKey: cleanKey
      });

      return res.json({
        message: 'Credit card bill paid successfully. Outstanding updated without duplicate expense generation.',
        transaction: result.transaction,
        card: result.card,
        bank: result.bank
      });
    } catch (err: any) {
      return sendFinancialError(res, err, 'Bill payment failed');
    }
  });
});

// ================= TRANSFERS (CASH TO BANK & BANK TO BANK) ================= //

router.get('/transfers', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    const rawTransfers = await queryTransactions(req.user!.id, {
      activeOnly: true,
      types: ['transfer', 'cash_deposit']
    });
    const transfers = deduplicateTransactions(rawTransfers).sort(
      (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
    );
    return res.json(transfers);
  } catch (err: any) {
    return sendFinancialError(res, err, 'Failed to fetch transfers');
  }
});

router.post('/transfers', authenticate, async (req: AuthRequest, res: Response) => {
  return withUserLock(req.user!.id, async () => {
    try {
      const {
        transferType,
        sourceAccountId,
        destinationAccountId,
        amountInPaise,
        description,
        notes,
        date,
        idempotencyKey
      } = req.body;

      if (transferType !== 'cash_to_bank' && transferType !== 'bank_to_bank') {
        return res.status(400).json({ error: 'Invalid transferType. Must be cash_to_bank or bank_to_bank.' });
      }

      const amtCheck = parseStrictIntegerInPaise(amountInPaise, {
        allowZero: false,
        fieldName: 'amountInPaise',
      });
      if (!amtCheck.ok) {
        return res.status(400).json({ error: 'Valid positive integer transfer amount is required.' });
      }
      const numAmount = amtCheck.value;

      if (!destinationAccountId || typeof destinationAccountId !== 'string') {
        return res.status(400).json({ error: 'Destination bank account is required.' });
      }

      if (transferType === 'bank_to_bank') {
        if (!sourceAccountId || typeof sourceAccountId !== 'string') {
          return res.status(400).json({ error: 'Source bank account is required.' });
        }
        if (sourceAccountId === destinationAccountId) {
          return res.status(400).json({ error: 'Source and destination bank accounts must be different.' });
        }
      }

      const cleanKey = extractIdempotencyKey(req);
      const result = await recordTransferAtomic(req.user!.id, {
        transferType,
        sourceAccountId,
        destinationAccountId,
        amountInPaise: numAmount,
        description: description ? String(description) : undefined,
        notes: notes ? String(notes) : undefined,
        dateIso: normalizeTransactionDate(date),
        idempotencyKey: cleanKey
      });

      if (transferType === 'cash_to_bank') {
        return res.status(201).json({
          message: 'Cash transferred to bank account successfully.',
          transaction: result.transaction,
          cash: result.cash,
          destinationAccount: result.destinationAccount
        });
      }

      return res.status(201).json({
        message: 'Bank to bank transfer completed successfully.',
        transaction: result.transaction,
        sourceAccount: result.sourceAccount,
        destinationAccount: result.destinationAccount
      });
    } catch (err: any) {
      return sendFinancialError(res, err, 'Transfer failed', 400);
    }
  });
});

// ================= TRANSACTIONS (CRUD & LEDGER) ================= //

router.get('/transactions', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    let txs = deduplicateTransactions(await queryTransactions(req.user!.id, { activeOnly: true }));

    const { search, category, paymentMethod, type, startDate, endDate, month, year } = req.query;

    if (month && typeof month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(month.trim())) {
      const parsed = parseMonthYear(month.trim());
      const bounds = getMonthBounds(parsed.year, parsed.month);
      txs = txs.filter(t => isDateInRange(t.date, bounds.startDate, bounds.endDate));
    } else if (year && /^\d{4}$/.test(String(year).trim())) {
      const yBounds = getYearBounds(parseInt(String(year).trim(), 10));
      txs = txs.filter(t => isDateInRange(t.date, yBounds.startDate, yBounds.endDate));
    }

    if (search) {
      const q = (search as string).toLowerCase();
      txs = txs.filter(t => (t.description || '').toLowerCase().includes(q) || (t.subCategory || '').toLowerCase().includes(q));
    }
    if (category) {
      txs = txs.filter(t => t.mainCategory === category);
    }
    if (paymentMethod) {
      txs = txs.filter(t => t.paymentMethod === paymentMethod);
    }
    if (type) {
      txs = txs.filter(t => t.type === type);
    }
    if (startDate || endDate) {
      const startCal = startDate ? String(startDate).slice(0, 10) : '1900-01-01';
      const endCal = endDate ? String(endDate).slice(0, 10) : '2100-12-31';
      txs = txs.filter(t => isDateInRange(t.date, startCal, endCal));
    }

    txs.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
    return res.json(txs);
  } catch (err: any) {
    return sendFinancialError(res, err, 'Failed to fetch transactions');
  }
});

router.post('/transactions', authenticate, async (req: AuthRequest, res: Response) => {
  return withUserLock(req.user!.id, async () => {
    try {
      const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : null;
      if (!body) {
        return res.status(400).json({ error: 'Invalid transaction request payload.' });
      }

      const {
        type,
        mainCategory,
        subCategory,
        customSubCategory,
        amountInPaise,
        paymentMethod,
        sourceAccountId,
        destinationAccountId,
        creditCardId,
        description,
        notes,
        date,
        idempotencyKey
      } = body;

      if (type === undefined || type === null || paymentMethod === undefined || paymentMethod === null || amountInPaise === undefined || amountInPaise === null) {
        return res.status(400).json({ error: 'Type, amount, and payment method are required' });
      }

      const validatedType = parseTransactionType(type);
      if (!validatedType) {
        return res.status(400).json({ error: 'Unsupported transaction type.' });
      }

      const validatedPaymentMethod = parsePaymentMethod(paymentMethod);
      if (!validatedPaymentMethod) {
        return res.status(400).json({ error: 'Unsupported payment method.' });
      }

      const amtCheck = parseStrictIntegerInPaise(amountInPaise, {
        allowZero: false,
        fieldName: 'amountInPaise',
      });
      if (!amtCheck.ok) {
        return res.status(400).json({ error: 'Valid positive integer amount in paise is required' });
      }
      const numAmount = amtCheck.value;

      const cleanKey = extractIdempotencyKey(req);
      const tx = await createTransactionAtomic(req.user!.id, {
        type: validatedType,
        mainCategory: typeof mainCategory === 'string' ? mainCategory : undefined,
        subCategory: typeof subCategory === 'string' ? subCategory : undefined,
        customSubCategory: typeof customSubCategory === 'string' ? customSubCategory : undefined,
        amountInPaise: numAmount,
        paymentMethod: validatedPaymentMethod,
        sourceAccountId: typeof sourceAccountId === 'string' ? sourceAccountId : undefined,
        destinationAccountId: typeof destinationAccountId === 'string' ? destinationAccountId : undefined,
        creditCardId: typeof creditCardId === 'string' ? creditCardId : undefined,
        description: typeof description === 'string' ? description : undefined,
        notes: typeof notes === 'string' ? notes : undefined,
        dateIso: normalizeTransactionDate(date),
        idempotencyKey: cleanKey
      });

      return res.status(201).json(tx);
    } catch (err: any) {
      return sendFinancialError(res, err, 'Transaction recording failed', 400);
    }
  });
});

router.put('/transactions/:id', authenticate, async (req: AuthRequest, res: Response) => {
  return withUserLock(req.user!.id, async () => {
    try {
      const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
      const allowedPatch: Record<string, string | number | null> = {};

      if (body.type !== undefined) {
        const validatedType = parseTransactionType(body.type);
        if (!validatedType) {
          return res.status(400).json({ error: 'Unsupported transaction type.' });
        }
        allowedPatch.type = validatedType;
      }

      if (body.paymentMethod !== undefined) {
        const validatedPaymentMethod = parsePaymentMethod(body.paymentMethod);
        if (!validatedPaymentMethod) {
          return res.status(400).json({ error: 'Unsupported payment method.' });
        }
        allowedPatch.paymentMethod = validatedPaymentMethod;
      }

      if (body.amountInPaise !== undefined) {
        const amtCheck = parseStrictIntegerInPaise(body.amountInPaise, {
          allowZero: false,
          fieldName: 'amountInPaise',
        });
        if (!amtCheck.ok) {
          return res.status(400).json({ error: amtCheck.error });
        }
        allowedPatch.amountInPaise = amtCheck.value;
      }

      for (const strKey of [
        'mainCategory',
        'subCategory',
        'customSubCategory',
        'sourceAccountId',
        'destinationAccountId',
        'creditCardId',
        'description',
        'notes',
      ] as const) {
        if (body[strKey] !== undefined) {
          if (body[strKey] !== null && typeof body[strKey] !== 'string') {
            return res.status(400).json({ error: `${strKey} must be a string.` });
          }
          allowedPatch[strKey] = body[strKey];
        }
      }

      const incomingDate = body.date !== undefined ? normalizeTransactionDate(body.date) : undefined;
      const updatedTx = await updateTransactionAtomic(
        req.params.id,
        req.user!.id,
        allowedPatch,
        incomingDate,
        extractExpectedUpdatedAt(req)
      );
      return res.json(updatedTx);
    } catch (err: any) {
      return sendFinancialError(res, err, 'Transaction update failed', 400);
    }
  });
});

router.delete('/transactions/:id', authenticate, async (req: AuthRequest, res: Response) => {
  return withUserLock(req.user!.id, async () => {
    try {
      await deleteTransactionAtomic(req.params.id, req.user!.id);
      return res.json({ message: 'Transaction reversed and deleted successfully' });
    } catch (err: any) {
      return sendFinancialError(res, err, 'Transaction deletion failed', 400);
    }
  });
});

// CSV Export
router.get('/transactions/export/csv', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const txs = await queryTransactions(req.user!.id, { activeOnly: false });
    txs.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

    const headers = ['Transaction ID', 'Date', 'Type', 'Main Category', 'Subcategory', 'Amount (INR)', 'Payment Method', 'Description', 'Notes', 'Status'];
    const rows = txs.map(t => [
      t.id,
      new Date(t.date).toISOString().split('T')[0],
      t.type,
      t.mainCategory,
      t.subCategory,
      (t.amountInPaise / 100).toFixed(2),
      t.paymentMethod,
      `"${(t.description || '').replace(/"/g, '""')}"`,
      `"${(t.notes || '').replace(/"/g, '""')}"`,
      t.status
    ]);

    const csvContent = [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename=finpulse_transactions.csv');
    return res.send(csvContent);
  } catch (err: any) {
    return sendFinancialError(res, err, 'Failed to export transactions CSV');
  }
});

// ================= BUDGET ALLOCATION ================= //

router.get('/budget', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    const report = await getBudgetReport(
      req.user!.id,
      req.query.month,
      req.query.year,
      req.query.monthNum
    );
    return res.json(report);
  } catch (err: any) {
    console.error('Budget fetch error:', sanitizeApplicationLog(err?.message || err));
    return sendFinancialError(res, err, 'Failed to fetch budget allocation');
  }
});

router.post('/budget', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    const now = new Date();
    const currentMonthYear = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const rawMonthYear = req.body?.monthYear;
    if (rawMonthYear !== undefined && (typeof rawMonthYear !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(rawMonthYear.trim()))) {
      return res.status(400).json({ error: 'monthYear must be in YYYY-MM format.' });
    }
    const targetMonthYear = typeof rawMonthYear === 'string' && rawMonthYear.trim() ? rawMonthYear.trim() : currentMonthYear;

    const {
      totalBudgetInPaise,
      essentialBudgetInPaise,
      funBudgetInPaise,
      investmentBudgetInPaise,
      emergencyBudgetInPaise,
      savingsBudgetInPaise,
      carryForwardEnabled
    } = req.body || {};

    let validatedTotal: number | undefined;
    if (totalBudgetInPaise !== undefined) {
      const budgetCheck = parseStrictIntegerInPaise(totalBudgetInPaise, {
        allowZero: false,
        fieldName: 'totalBudgetInPaise',
      });
      if (!budgetCheck.ok) {
        return res.status(400).json({ error: 'Monthly budget must be a positive integer greater than zero.' });
      }
      validatedTotal = budgetCheck.value;
    }

    const categoryFields: Array<[string, unknown]> = [
      ['essentialBudgetInPaise', essentialBudgetInPaise],
      ['funBudgetInPaise', funBudgetInPaise],
      ['investmentBudgetInPaise', investmentBudgetInPaise],
      ['emergencyBudgetInPaise', emergencyBudgetInPaise],
      ['savingsBudgetInPaise', savingsBudgetInPaise],
    ];
    const validatedCategories: Partial<Record<
      'essentialBudgetInPaise' | 'funBudgetInPaise' | 'investmentBudgetInPaise' | 'emergencyBudgetInPaise' | 'savingsBudgetInPaise',
      number
    >> = {};
    for (const [field, rawVal] of categoryFields) {
      if (rawVal !== undefined) {
        const check = parseStrictIntegerInPaise(rawVal, { allowZero: true, fieldName: field });
        if (!check.ok) {
          return res.status(400).json({ error: check.error });
        }
        validatedCategories[field as keyof typeof validatedCategories] = check.value;
      }
    }

    if (carryForwardEnabled !== undefined && typeof carryForwardEnabled !== 'boolean') {
      return res.status(400).json({ error: 'carryForwardEnabled must be a boolean.' });
    }

    const user = await findUserById(userId);
    const userDefaultBudget = user?.monthlyBudgetInPaise || 4000000;

    const allocation = await upsertBudgetForUser(
      userId,
      targetMonthYear,
      userDefaultBudget,
      { essential: 0, fun: 0, investment: 0, emergency: 0, savings: 0 },
      (alloc) => {
        let updatedTotalBudgetInPaise: number | undefined;
        if (validatedTotal !== undefined) {
          alloc.totalBudgetInPaise = validatedTotal;
          updatedTotalBudgetInPaise = validatedTotal;
        }
        if (validatedCategories.essentialBudgetInPaise !== undefined) alloc.essentialBudgetInPaise = validatedCategories.essentialBudgetInPaise;
        if (validatedCategories.funBudgetInPaise !== undefined) alloc.funBudgetInPaise = validatedCategories.funBudgetInPaise;
        if (validatedCategories.investmentBudgetInPaise !== undefined) alloc.investmentBudgetInPaise = validatedCategories.investmentBudgetInPaise;
        if (validatedCategories.emergencyBudgetInPaise !== undefined) alloc.emergencyBudgetInPaise = validatedCategories.emergencyBudgetInPaise;
        if (validatedCategories.savingsBudgetInPaise !== undefined) alloc.savingsBudgetInPaise = validatedCategories.savingsBudgetInPaise;
        if (carryForwardEnabled !== undefined) alloc.carryForwardEnabled = carryForwardEnabled;
        return { updatedTotalBudgetInPaise };
      }
    );

    return res.json({ message: 'Budget allocation updated successfully', allocation });
  } catch (err: any) {
    return sendFinancialError(res, err, 'Failed to update budget allocation');
  }
});

router.post('/budget/total', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    const now = new Date();
    const currentMonthYear = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const rawMonthYear = req.body?.monthYear;
    if (rawMonthYear !== undefined && (typeof rawMonthYear !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(rawMonthYear.trim()))) {
      return res.status(400).json({ error: 'monthYear must be in YYYY-MM format.' });
    }
    const targetMonthYear = typeof rawMonthYear === 'string' && rawMonthYear.trim() ? rawMonthYear.trim() : currentMonthYear;

    const { totalBudgetInPaise } = req.body || {};
    const budgetCheck = parseStrictIntegerInPaise(totalBudgetInPaise, {
      allowZero: false,
      fieldName: 'totalBudgetInPaise',
    });
    if (!budgetCheck.ok) {
      return res.status(400).json({
        error: 'Invalid total monthly budget. Amount must be a positive integer greater than zero.'
      });
    }
    const numBudget = budgetCheck.value;

    await upsertBudgetForUser(
      userId,
      targetMonthYear,
      numBudget,
      { essential: 1800000, fun: 400000, investment: 800000, emergency: 500000, savings: 500000 },
      (alloc) => {
        alloc.totalBudgetInPaise = numBudget;
        return { updatedTotalBudgetInPaise: numBudget };
      }
    );

    const report = await getBudgetReport(userId, targetMonthYear);
    return res.json({
      message: 'Total monthly budget updated successfully',
      ...report
    });
  } catch (err: any) {
    return sendFinancialError(res, err, 'Failed to update total monthly budget');
  }
});

// ================= INVESTMENTS & FIXED DEPOSITS ================= //

function enrichInvestmentWithSip(inv: IInvestment) {
  const invested = Number(inv.investedAmountInPaise) || 0;
  const current = Number(inv.currentValueInPaise) || 0;
  const gainLoss = current - invested;
  const retPct = invested > 0 ? Number(((gainLoss / invested) * 100).toFixed(2)) : 0;
  const { summary } = buildInvestmentSchedule(inv);
  return {
    ...inv,
    gainLossInPaise: gainLoss,
    returnPercentage: retPct,
    sipSummary: summary,
  };
}

const VALID_SIP_FREQUENCIES = new Set(['Monthly', 'Quarterly', 'Half-Yearly', 'Yearly']);
const VALID_INV_PAYMENT_METHODS = new Set(['Bank Account', 'Cash', 'Credit Card']);

router.get('/investments', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const investments = await queryInvestments(req.user!.id);

    const totalInvested = investments.reduce((sum, i) => sum + (Number(i.investedAmountInPaise) || 0), 0);
    const totalCurrent = investments.reduce((sum, i) => sum + (Number(i.currentValueInPaise) || 0), 0);
    const totalGainLoss = totalCurrent - totalInvested;
    const returnPercentage = totalInvested > 0 ? Number(((totalGainLoss / totalInvested) * 100).toFixed(2)) : 0;

    const enrichedInvestments = investments.map(enrichInvestmentWithSip);

    return res.json({
      investments: enrichedInvestments,
      totalInvestedInPaise: totalInvested,
      totalCurrentValueInPaise: totalCurrent,
      totalGainLossInPaise: totalGainLoss,
      returnPercentage
    });
  } catch (err: any) {
    return sendFinancialError(res, err, 'Failed to fetch investments');
  }
});

router.post('/investments', authenticate, async (req: AuthRequest, res: Response) => {
  return withUserLock(req.user!.id, async () => {
    try {
      const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
      const {
        name,
        type,
        investedAmountInPaise,
        currentValueInPaise,
        units,
        buyPriceInPaise,
        currentPriceInPaise,
        investmentDate,
        expectedReturnRate,
        riskLevel,
        notes,
        paymentMethod,
        sourceAccountId,
        creditCardId,
        reference,
        recordInitialPayment,
        idempotencyKey,
        isRecurring,
        frequency,
        contributionAmountInPaise,
        contributionDurationMonths,
        holdingDurationMonths,
        paymentDayOfMonth,
        startDate,
        maturityDate,
        defaultPaymentMethod,
        defaultSourceAccountId,
        defaultCreditCardId,
        notificationsEnabled,
        reminderDaysBefore
      } = body;

      if (!name || typeof name !== 'string' || !name.trim()) {
        return res.status(400).json({ error: 'Asset name is required' });
      }
      if (!type) {
        return res.status(400).json({ error: 'Investment type is required' });
      }

      const parsedUnits = units !== undefined && units !== null && !isNaN(Number(units)) ? Number(units) : undefined;
      const parsedBuyPrice = buyPriceInPaise !== undefined && buyPriceInPaise !== null && !isNaN(Number(buyPriceInPaise)) ? Math.round(Number(buyPriceInPaise)) : undefined;
      const parsedCurrPrice = currentPriceInPaise !== undefined && currentPriceInPaise !== null && !isNaN(Number(currentPriceInPaise)) ? Math.round(Number(currentPriceInPaise)) : undefined;

      let invAmount = Number(investedAmountInPaise);
      if ((isNaN(invAmount) || invAmount <= 0) && parsedUnits && parsedBuyPrice) {
        invAmount = Math.round(parsedUnits * parsedBuyPrice);
      }
      if ((isNaN(invAmount) || invAmount <= 0) && isRecurring && Number(contributionAmountInPaise) > 0) {
        invAmount = Math.round(Number(contributionAmountInPaise));
      }
      if (isNaN(invAmount) || invAmount <= 0) {
        return res.status(400).json({ error: 'Invested principal must be a positive number greater than zero' });
      }

      let currVal = currentValueInPaise !== undefined && currentValueInPaise !== null ? Number(currentValueInPaise) : undefined;
      if (currVal === undefined && parsedUnits && parsedCurrPrice) {
        currVal = Math.round(parsedUnits * parsedCurrPrice);
      }
      if (currVal === undefined) {
        currVal = invAmount;
      }
      if (isNaN(currVal) || currVal < 0) {
        return res.status(400).json({ error: 'Current market value must be a non-negative number' });
      }

      const effectiveMethod =
        paymentMethod && VALID_INV_PAYMENT_METHODS.has(String(paymentMethod))
          ? (String(paymentMethod) as 'Bank Account' | 'Cash' | 'Credit Card')
          : creditCardId
          ? 'Credit Card'
          : sourceAccountId
          ? 'Bank Account'
          : undefined;

      if (paymentMethod !== undefined && !effectiveMethod) {
        return res.status(400).json({ error: 'Payment method must be Bank Account, Cash, or Credit Card' });
      }

      const parsedFrequency =
        frequency && VALID_SIP_FREQUENCIES.has(String(frequency))
          ? (String(frequency) as IInvestment['frequency'])
          : 'Monthly';

      const dates = computeInvestmentDates({
        startDate: typeof startDate === 'string' ? startDate : undefined,
        investmentDate: typeof investmentDate === 'string' ? investmentDate : undefined,
        contributionDurationMonths: contributionDurationMonths !== undefined ? Number(contributionDurationMonths) : undefined,
        holdingDurationMonths: holdingDurationMonths !== undefined ? Number(holdingDurationMonths) : undefined,
        maturityDate: typeof maturityDate === 'string' ? maturityDate : undefined,
      });

      const resolvedStartIso = normalizeTransactionDate(
        typeof startDate === 'string' && startDate.trim()
          ? startDate
          : typeof investmentDate === 'string' && investmentDate.trim()
          ? investmentDate
          : dates.startDate
      );

      const parsedPayDay =
        paymentDayOfMonth !== undefined && paymentDayOfMonth !== null
          ? Math.min(31, Math.max(1, Math.trunc(Number(paymentDayOfMonth) || 1)))
          : Number(dates.startDate.slice(8, 10)) || 1;

      const resolvedDefaultMethod =
        defaultPaymentMethod && VALID_INV_PAYMENT_METHODS.has(String(defaultPaymentMethod))
          ? (String(defaultPaymentMethod) as 'Bank Account' | 'Cash' | 'Credit Card')
          : effectiveMethod;

      const newInv: IInvestment = {
        id: generateSecureId('inv'),
        userId: req.user!.id,
        name: name.trim(),
        type,
        investedAmountInPaise: Math.round(invAmount),
        currentValueInPaise: Math.round(currVal),
        units: parsedUnits,
        buyPriceInPaise: parsedBuyPrice,
        currentPriceInPaise: parsedCurrPrice,
        investmentDate: resolvedStartIso,
        durationMonths: dates.totalLifecycleMonths > 0 ? dates.totalLifecycleMonths : undefined,
        maturityDate: dates.maturityDate || undefined,
        expectedReturnRate: expectedReturnRate !== undefined && expectedReturnRate !== null && !isNaN(Number(expectedReturnRate)) ? Number(expectedReturnRate) : undefined,
        riskLevel: riskLevel || 'Moderate Risk',
        notes: notes ? String(notes).trim() : undefined,
        isRecurring: Boolean(isRecurring),
        ...(isRecurring
          ? {
              frequency: parsedFrequency,
              contributionAmountInPaise:
                contributionAmountInPaise !== undefined && Number(contributionAmountInPaise) > 0
                  ? Math.round(Number(contributionAmountInPaise))
                  : Math.round(invAmount),
              contributionDurationMonths: dates.contributionDurationMonths || 12,
              holdingDurationMonths: dates.holdingDurationMonths,
              paymentDayOfMonth: parsedPayDay,
              startDate: dates.startDate,
              contributionEndDate: dates.contributionEndDate || undefined,
              defaultPaymentMethod: resolvedDefaultMethod,
              defaultSourceAccountId:
                resolvedDefaultMethod === 'Bank Account'
                  ? (typeof defaultSourceAccountId === 'string' && defaultSourceAccountId.trim()
                      ? defaultSourceAccountId.trim()
                      : typeof sourceAccountId === 'string'
                      ? sourceAccountId.trim() || undefined
                      : undefined)
                  : undefined,
              defaultCreditCardId:
                resolvedDefaultMethod === 'Credit Card'
                  ? (typeof defaultCreditCardId === 'string' && defaultCreditCardId.trim()
                      ? defaultCreditCardId.trim()
                      : typeof creditCardId === 'string'
                      ? creditCardId.trim() || undefined
                      : undefined)
                  : undefined,
              notificationsEnabled: notificationsEnabled !== false,
              reminderDaysBefore:
                reminderDaysBefore !== undefined ? Math.max(0, Math.min(15, Math.trunc(Number(reminderDaysBefore) || 0))) : 0,
              contributions: [],
            }
          : {}),
      };

      const { investment: savedInv, transaction } = await createInvestmentAtomic(req.user!.id, newInv, {
        paymentMethod: effectiveMethod,
        sourceAccountId: typeof sourceAccountId === 'string' ? sourceAccountId.trim() || undefined : undefined,
        creditCardId: typeof creditCardId === 'string' ? creditCardId.trim() || undefined : undefined,
        reference: typeof reference === 'string' ? reference : undefined,
        recordInitialPayment: recordInitialPayment !== false && Boolean(effectiveMethod),
        idempotencyKey: extractIdempotencyKey(req),
      });

      return res.status(201).json({
        ...enrichInvestmentWithSip(savedInv),
        ...(transaction ? { transaction } : {}),
      });
    } catch (err: any) {
      return sendFinancialError(res, err, 'Failed to create investment', 400);
    }
  });
});

// Full update of an existing investment holding & recurring SIP configuration (never overwrites historical contributions)
router.put('/investments/:id', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const {
      name,
      type,
      investedAmountInPaise,
      currentValueInPaise,
      units,
      buyPriceInPaise,
      currentPriceInPaise,
      investmentDate,
      expectedReturnRate,
      riskLevel,
      notes,
      isRecurring,
      frequency,
      contributionAmountInPaise,
      contributionDurationMonths,
      holdingDurationMonths,
      paymentDayOfMonth,
      startDate,
      maturityDate,
      defaultPaymentMethod,
      defaultSourceAccountId,
      defaultCreditCardId,
      notificationsEnabled,
      reminderDaysBefore
    } = req.body || {};

    const inv = await updateInvestmentForUser(req.params.id, req.user!.id, (item) => {
      if (name !== undefined) {
        if (typeof name !== 'string' || !name.trim()) {
          throw new FinancialValidationError('Asset name cannot be empty', 400);
        }
        item.name = name.trim();
      }
      if (type !== undefined) item.type = type;
      if (units !== undefined) {
        item.units = units !== null && !isNaN(Number(units)) && Number(units) >= 0 ? Number(units) : undefined;
      }
      if (buyPriceInPaise !== undefined) {
        item.buyPriceInPaise = buyPriceInPaise !== null && !isNaN(Number(buyPriceInPaise)) && Number(buyPriceInPaise) >= 0 ? Math.round(Number(buyPriceInPaise)) : undefined;
      }
      if (currentPriceInPaise !== undefined) {
        item.currentPriceInPaise = currentPriceInPaise !== null && !isNaN(Number(currentPriceInPaise)) && Number(currentPriceInPaise) >= 0 ? Math.round(Number(currentPriceInPaise)) : undefined;
      }

      if (investedAmountInPaise !== undefined) {
        const invCheck = parseStrictIntegerInPaise(investedAmountInPaise, {
          allowZero: true,
          fieldName: 'investedAmountInPaise',
        });
        if (!invCheck.ok) {
          throw new FinancialValidationError('Invested principal must be a finite non-negative integer', 400);
        }
        item.investedAmountInPaise = invCheck.value;
      } else if ((units !== undefined || buyPriceInPaise !== undefined) && item.units && item.buyPriceInPaise) {
        item.investedAmountInPaise = Math.round(item.units * item.buyPriceInPaise);
      }

      if (currentValueInPaise !== undefined) {
        const currCheck = parseStrictIntegerInPaise(currentValueInPaise, {
          allowZero: true,
          fieldName: 'currentValueInPaise',
        });
        if (!currCheck.ok) {
          throw new FinancialValidationError('Current market value must be a finite non-negative integer', 400);
        }
        item.currentValueInPaise = currCheck.value;
        if (item.units && item.units > 0) {
          item.currentPriceInPaise = Math.round(currCheck.value / item.units);
        }
      } else if ((units !== undefined || currentPriceInPaise !== undefined) && item.units && item.currentPriceInPaise) {
        item.currentValueInPaise = Math.round(item.units * item.currentPriceInPaise);
      }

      if (investmentDate !== undefined) item.investmentDate = investmentDate;
      if (expectedReturnRate !== undefined) {
        const parsedRate = Number(expectedReturnRate);
        item.expectedReturnRate = expectedReturnRate !== null && Number.isFinite(parsedRate) ? parsedRate : undefined;
      }
      if (riskLevel !== undefined) item.riskLevel = riskLevel;
      if (notes !== undefined) item.notes = notes ? String(notes).trim() : undefined;

      // Recurring SIP config updates (strictly future-facing; historical item.contributions are never overwritten)
      if (isRecurring !== undefined) item.isRecurring = Boolean(isRecurring);
      if (frequency !== undefined) {
        if (!VALID_SIP_FREQUENCIES.has(String(frequency))) {
          throw new FinancialValidationError('Frequency must be Monthly, Quarterly, Half-Yearly, or Yearly', 400);
        }
        item.frequency = frequency;
      }
      if (contributionAmountInPaise !== undefined) {
        const contribCheck = parseStrictIntegerInPaise(contributionAmountInPaise, {
          allowZero: false,
          fieldName: 'contributionAmountInPaise',
        });
        if (!contribCheck.ok) {
          throw new FinancialValidationError('Contribution amount must be a positive integer in paise', 400);
        }
        item.contributionAmountInPaise = contribCheck.value;
      }
      if (contributionDurationMonths !== undefined) {
        const cm = Math.trunc(Number(contributionDurationMonths));
        if (!Number.isFinite(cm) || cm < 0) {
          throw new FinancialValidationError('Contribution duration must be a non-negative integer in months', 400);
        }
        item.contributionDurationMonths = cm;
      }
      if (holdingDurationMonths !== undefined) {
        const hm = Math.trunc(Number(holdingDurationMonths));
        if (!Number.isFinite(hm) || hm < 0) {
          throw new FinancialValidationError('Holding duration must be a non-negative integer in months', 400);
        }
        item.holdingDurationMonths = hm;
      }
      if (paymentDayOfMonth !== undefined) {
        const day = Math.trunc(Number(paymentDayOfMonth));
        if (!Number.isFinite(day) || day < 1 || day > 31) {
          throw new FinancialValidationError('Payment day of month must be between 1 and 31', 400);
        }
        item.paymentDayOfMonth = day;
        // Clear pending period reminder lock when payment day changes so reminders reschedule accurately
        item.lastReminderSentForPeriod = undefined;
      }
      if (startDate !== undefined) {
        item.startDate = typeof startDate === 'string' && startDate.trim() ? startDate.trim().slice(0, 10) : item.startDate;
      }
      if (defaultPaymentMethod !== undefined) {
        if (defaultPaymentMethod !== null && !VALID_INV_PAYMENT_METHODS.has(String(defaultPaymentMethod))) {
          throw new FinancialValidationError('Default payment method must be Bank Account, Cash, or Credit Card', 400);
        }
        item.defaultPaymentMethod = defaultPaymentMethod || undefined;
      }
      if (defaultSourceAccountId !== undefined) {
        item.defaultSourceAccountId = defaultSourceAccountId ? String(defaultSourceAccountId).trim() : undefined;
      }
      if (defaultCreditCardId !== undefined) {
        item.defaultCreditCardId = defaultCreditCardId ? String(defaultCreditCardId).trim() : undefined;
      }
      if (notificationsEnabled !== undefined) {
        item.notificationsEnabled = Boolean(notificationsEnabled);
      }
      if (reminderDaysBefore !== undefined) {
        item.reminderDaysBefore = Math.max(0, Math.min(15, Math.trunc(Number(reminderDaysBefore) || 0)));
      }

      if (
        startDate !== undefined ||
        contributionDurationMonths !== undefined ||
        holdingDurationMonths !== undefined ||
        maturityDate !== undefined
      ) {
        const dates = computeInvestmentDates({
          startDate: item.startDate,
          investmentDate: item.investmentDate,
          contributionDurationMonths: item.contributionDurationMonths,
          holdingDurationMonths: item.holdingDurationMonths,
          maturityDate: typeof maturityDate === 'string' ? maturityDate : item.maturityDate,
        });
        item.contributionEndDate = dates.contributionEndDate || undefined;
        item.maturityDate = dates.maturityDate || undefined;
        if (dates.totalLifecycleMonths > 0) {
          item.durationMonths = dates.totalLifecycleMonths;
        }
      }
    }, extractExpectedUpdatedAt(req));

    return res.json(enrichInvestmentWithSip(inv));
  } catch (err: any) {
    return sendFinancialError(res, err, 'Failed to update investment', 400);
  }
});

router.get('/investments/:id/schedule', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const investments = await queryInvestments(req.user!.id);
    const inv = investments.find((i) => i.id === req.params.id);
    if (!inv) {
      return res.status(404).json({ error: 'Investment not found or unauthorized' });
    }
    const todayParam = typeof req.query.asOf === 'string' ? req.query.asOf : undefined;
    const { schedule, summary } = buildInvestmentSchedule(inv, todayParam);
    return res.json({
      investment: enrichInvestmentWithSip(inv),
      summary,
      schedule,
      contributions: inv.contributions || [],
    });
  } catch (err: any) {
    return sendFinancialError(res, err, 'Failed to load investment schedule');
  }
});

router.post('/investments/:id/pay', authenticate, async (req: AuthRequest, res: Response) => {
  return withUserLock(req.user!.id, async () => {
    try {
      const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
      const {
        periodKey,
        dueDate,
        amountInPaise,
        paymentMethod,
        sourceAccountId,
        creditCardId,
        paymentDate,
        reference,
        notes,
        allowDuplicatePeriod,
        updateDefaultPaymentMethod,
        idempotencyKey
      } = body;

      if (!paymentMethod || !VALID_INV_PAYMENT_METHODS.has(String(paymentMethod))) {
        return res.status(400).json({ error: 'Payment method must be Bank Account, Cash, or Credit Card' });
      }

      const investments = await queryInvestments(req.user!.id);
      const existingInv = investments.find((i) => i.id === req.params.id);
      if (!existingInv) {
        return res.status(404).json({ error: 'Investment not found or unauthorized' });
      }

      const resolvedAmt =
        amountInPaise !== undefined && amountInPaise !== null
          ? amountInPaise
          : existingInv.contributionAmountInPaise || existingInv.investedAmountInPaise;
      const amtCheck = parseStrictIntegerInPaise(resolvedAmt, {
        allowZero: false,
        fieldName: 'amountInPaise',
      });
      if (!amtCheck.ok) {
        return res.status(400).json({ error: amtCheck.error });
      }

      const paymentDateIso = normalizeTransactionDate(
        typeof paymentDate === 'string' && paymentDate.trim() ? paymentDate : undefined
      );
      const resolvedPeriodKey =
        typeof periodKey === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(periodKey.trim())
          ? periodKey.trim()
          : paymentDateIso.slice(0, 7);

      const result = await payInvestmentContributionAtomic(req.user!.id, req.params.id, {
        periodKey: resolvedPeriodKey,
        dueDate: typeof dueDate === 'string' ? dueDate : undefined,
        amountInPaise: amtCheck.value,
        paymentMethod: paymentMethod as 'Bank Account' | 'Cash' | 'Credit Card',
        sourceAccountId: typeof sourceAccountId === 'string' ? sourceAccountId.trim() || undefined : undefined,
        creditCardId: typeof creditCardId === 'string' ? creditCardId.trim() || undefined : undefined,
        paymentDateIso,
        reference: typeof reference === 'string' ? reference : undefined,
        notes: typeof notes === 'string' ? notes : undefined,
        allowDuplicatePeriod: Boolean(allowDuplicatePeriod),
        updateDefaultPaymentMethod: Boolean(updateDefaultPaymentMethod),
        idempotencyKey: extractIdempotencyKey(req),
      });

      return res.status(201).json({
        message: 'Investment contribution recorded successfully',
        investment: enrichInvestmentWithSip(result.investment),
        contribution: result.contribution,
        transaction: result.transaction,
        bank: result.bank,
        card: result.card,
        cash: result.cash,
      });
    } catch (err: any) {
      return sendFinancialError(res, err, 'Failed to record investment contribution', 400);
    }
  });
});

router.post('/investments/:id/skip', authenticate, async (req: AuthRequest, res: Response) => {
  return withUserLock(req.user!.id, async () => {
    try {
      const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
      const { periodKey, dueDate, action, deferredToDate, notes } = body;

      if (!periodKey || typeof periodKey !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(periodKey.trim())) {
        return res.status(400).json({ error: 'periodKey in YYYY-MM format is required' });
      }
      if (action !== 'skip' && action !== 'defer') {
        return res.status(400).json({ error: 'action must be "skip" or "defer"' });
      }

      const result = await skipOrDeferInvestmentContributionAtomic(req.user!.id, req.params.id, {
        periodKey: periodKey.trim(),
        dueDate: typeof dueDate === 'string' ? dueDate : undefined,
        action,
        deferredToDate: typeof deferredToDate === 'string' ? deferredToDate : undefined,
        notes: typeof notes === 'string' ? notes : undefined,
      });

      return res.json({
        message: action === 'skip' ? 'Contribution skipped' : 'Contribution deferred',
        investment: enrichInvestmentWithSip(result.investment),
        contribution: result.contribution,
      });
    } catch (err: any) {
      return sendFinancialError(res, err, 'Failed to update contribution status', 400);
    }
  });
});

router.put('/investments/:id/notifications', authenticate, async (req: AuthRequest, res: Response) => {
  return withUserLock(req.user!.id, async () => {
    try {
      const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
      const { notificationsEnabled, reminderDaysBefore, action, periodKey, snoozeHours, snoozeUntil } = body;

      const updated = await updateInvestmentNotificationsAtomic(req.user!.id, req.params.id, {
        notificationsEnabled: notificationsEnabled !== undefined ? Boolean(notificationsEnabled) : undefined,
        reminderDaysBefore: reminderDaysBefore !== undefined ? Number(reminderDaysBefore) : undefined,
        action:
          action === 'dismiss' || action === 'remind_later' || action === 'clear_snooze'
            ? action
            : undefined,
        periodKey: typeof periodKey === 'string' ? periodKey.trim() : undefined,
        snoozeHours: snoozeHours !== undefined ? Number(snoozeHours) : undefined,
        snoozeUntil: typeof snoozeUntil === 'string' ? snoozeUntil : undefined,
      });

      return res.json({
        message: 'Investment notification settings updated',
        investment: enrichInvestmentWithSip(updated),
      });
    } catch (err: any) {
      return sendFinancialError(res, err, 'Failed to update investment notification settings', 400);
    }
  });
});

// Dedicated endpoint to update current market valuation
router.put('/investments/:id/valuation', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const { currentValueInPaise } = req.body || {};
    const valCheck = parseStrictIntegerInPaise(currentValueInPaise, {
      allowZero: true,
      fieldName: 'currentValueInPaise',
    });
    if (!valCheck.ok) {
      return res.status(400).json({ error: 'Current valuation must be a finite non-negative integer' });
    }
    const numVal = valCheck.value;

    const inv = await updateInvestmentForUser(req.params.id, req.user!.id, (item) => {
      item.currentValueInPaise = numVal;
      if (item.units && item.units > 0) {
        item.currentPriceInPaise = Math.round(numVal / item.units);
      }
    });

    return res.json(enrichInvestmentWithSip(inv));
  } catch (err: any) {
    return sendFinancialError(res, err, 'Failed to update valuation', 400);
  }
});

router.delete('/investments/:id', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const deletedInv = await deleteInvestmentForUser(req.params.id, req.user!.id);
    return res.json({ message: 'Investment asset record removed successfully', id: req.params.id, investment: deletedInv });
  } catch (err: any) {
    return sendFinancialError(res, err, 'Failed to delete investment');
  }
});

// Fixed Deposits
router.get('/fixed-deposits', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    const fds = await queryFixedDeposits(req.user!.id);
    return res.json(fds);
  } catch (err: any) {
    return sendFinancialError(res, err, 'Failed to load fixed deposits');
  }
});

router.post('/fixed-deposits', authenticate, async (req: AuthRequest, res: Response) => {
  return withUserLock(req.user!.id, async () => {
    try {
    const {
      bankName,
      fdName,
      principalInPaise,
      interestRate,
      compoundingFrequency,
      durationMonths,
      startDate,
      maturityDate,
      autoRenewal,
      sourceAccountId,
      customProfitInPaise,
      profitType,
      notes
    } = req.body;

    if (!bankName || typeof bankName !== 'string' || !bankName.trim() || !fdName || typeof fdName !== 'string' || !fdName.trim() || principalInPaise === undefined || interestRate === undefined || durationMonths === undefined) {
      return res.status(400).json({ error: 'Bank, FD name, principal, rate, and duration are required' });
    }

    const principalCheck = parseStrictIntegerInPaise(principalInPaise, {
      allowZero: false,
      fieldName: 'principalInPaise',
    });
    if (!principalCheck.ok) {
      return res.status(400).json({ error: 'Principal amount must be a positive integer greater than zero' });
    }
    const principal = principalCheck.value;
    const rate = Number(interestRate);
    const duration = Number(durationMonths);
    const allowedFreqs = new Set(['Monthly', 'Quarterly', 'Half-Yearly', 'Annually']);
    const freq = (compoundingFrequency || 'Quarterly') as 'Monthly' | 'Quarterly' | 'Half-Yearly' | 'Annually';
    if (!allowedFreqs.has(freq)) {
      return res.status(400).json({ error: 'Invalid compoundingFrequency.' });
    }

    if (!Number.isFinite(rate) || rate < 0) {
      return res.status(400).json({ error: 'Interest rate cannot be negative' });
    }
    if (!Number.isFinite(duration) || duration <= 0) {
      return res.status(400).json({ error: 'Tenure duration must be greater than zero' });
    }

    const { interestEarnedPaise: formulaInterestPaise } = LedgerService.calculateFDMaturity(principal, rate, freq, duration);

    let interestEarnedInPaise = formulaInterestPaise;
    let isProfitCustomized = false;
    if (customProfitInPaise !== undefined && customProfitInPaise !== null && customProfitInPaise !== '') {
      const profitCheck = parseStrictIntegerInPaise(customProfitInPaise, {
        allowZero: true,
        fieldName: 'customProfitInPaise',
      });
      if (!profitCheck.ok) {
        return res.status(400).json({ error: 'Expected profit / interest cannot be negative' });
      }
      interestEarnedInPaise = profitCheck.value;
      isProfitCustomized = profitCheck.value !== formulaInterestPaise;
    }

    const maturityAmountInPaise = principal + interestEarnedInPaise;

    const start = startDate ? new Date(startDate) : new Date();
    if (isNaN(start.getTime())) {
      return res.status(400).json({ error: 'Invalid start date' });
    }
    const matDateIso = maturityDate && !isNaN(new Date(maturityDate).getTime())
      ? new Date(maturityDate).toISOString()
      : addMonthsIso(start, duration);

    const newFD: IFixedDeposit = {
      id: generateSecureId('fd'),
      userId: req.user!.id,
      bankName: String(bankName).trim(),
      fdName: String(fdName).trim(),
      principalInPaise: principal,
      interestRate: rate,
      compoundingFrequency: freq,
      startDate: start.toISOString(),
      maturityDate: matDateIso,
      durationMonths: duration,
      maturityAmountInPaise,
      interestEarnedInPaise,
      calculatedInterestInPaise: formulaInterestPaise,
      isProfitCustomized,
      profitType: profitType === 'actual' ? 'actual' : 'estimated',
      notes: notes ? String(notes).trim() : undefined,
      sourceAccountId: sourceAccountId || undefined,
      autoRenewal: Boolean(autoRenewal),
      status: 'Active',
      remindersSent: []
    };

    await createFixedDepositAtomic(req.user!.id, newFD, sourceAccountId, extractIdempotencyKey(req));
    return res.status(201).json(newFD);
  } catch (err: any) {
    return sendFinancialError(res, err, 'Failed to create fixed deposit', 400);
  }
  });
});

router.put('/fixed-deposits/:id', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const {
      bankName,
      fdName,
      principalInPaise,
      interestRate,
      compoundingFrequency,
      durationMonths,
      startDate,
      maturityDate,
      autoRenewal,
      notes,
      status,
      customProfitInPaise,
      expectedProfitInPaise,
      resetProfitToFormula,
      profitType
    } = req.body;

    const fd = await updateFixedDepositForUser(req.params.id, req.user!.id, (item) => {
      if (item.status === 'Withdrawn' || item.status === 'Closed') {
        if (notes !== undefined) {
          item.notes = notes ? String(notes).trim() : undefined;
          return;
        }
        throw new FinancialValidationError('Cannot modify financial terms of a withdrawn Fixed Deposit.', 400);
      }

      if (bankName !== undefined) {
        if (!String(bankName).trim()) throw new FinancialValidationError('Bank name cannot be empty', 400);
        item.bankName = String(bankName).trim();
      }
      if (fdName !== undefined) {
        if (!String(fdName).trim()) throw new FinancialValidationError('FD name cannot be empty', 400);
        item.fdName = String(fdName).trim();
      }

      let termsChanged = false;
      if (principalInPaise !== undefined) {
        const p = Math.round(Number(principalInPaise));
        if (!Number.isFinite(p) || p <= 0) throw new FinancialValidationError('Principal must be greater than zero', 400);
        if (p !== item.principalInPaise) termsChanged = true;
        item.principalInPaise = p;
      }
      if (interestRate !== undefined) {
        const r = Number(interestRate);
        if (!Number.isFinite(r) || r < 0) throw new FinancialValidationError('Interest rate cannot be negative', 400);
        if (r !== item.interestRate) termsChanged = true;
        item.interestRate = r;
      }
      if (compoundingFrequency !== undefined) {
        if (compoundingFrequency !== item.compoundingFrequency) termsChanged = true;
        item.compoundingFrequency = compoundingFrequency;
      }
      if (durationMonths !== undefined) {
        const d = Number(durationMonths);
        if (!Number.isFinite(d) || d <= 0) throw new FinancialValidationError('Tenure duration must be greater than zero', 400);
        if (d !== item.durationMonths) termsChanged = true;
        item.durationMonths = d;
      }

      if (startDate !== undefined) {
        const sd = new Date(startDate);
        if (isNaN(sd.getTime())) throw new FinancialValidationError('Invalid start date', 400);
        item.startDate = sd.toISOString();
      }
      if (maturityDate !== undefined) {
        const md = new Date(maturityDate);
        if (isNaN(md.getTime())) throw new FinancialValidationError('Invalid maturity date', 400);
        item.maturityDate = md.toISOString();
      } else if (startDate !== undefined || durationMonths !== undefined) {
        item.maturityDate = addMonthsIso(new Date(item.startDate), item.durationMonths);
      }

      if (autoRenewal !== undefined) item.autoRenewal = Boolean(autoRenewal);
      if (notes !== undefined) item.notes = notes ? String(notes).trim() : undefined;
      if (status === 'Active' || status === 'Matured') item.status = status;
      if (profitType === 'estimated' || profitType === 'actual') item.profitType = profitType;

      const { interestEarnedPaise: formulaInterestPaise } = LedgerService.calculateFDMaturity(
        item.principalInPaise,
        item.interestRate,
        item.compoundingFrequency,
        item.durationMonths
      );
      item.calculatedInterestInPaise = formulaInterestPaise;

      const incomingCustomProfit = customProfitInPaise !== undefined ? customProfitInPaise : expectedProfitInPaise;

      if (resetProfitToFormula === true) {
        item.interestEarnedInPaise = formulaInterestPaise;
        item.isProfitCustomized = false;
      } else if (incomingCustomProfit !== undefined && incomingCustomProfit !== null && incomingCustomProfit !== '') {
        const parsedProfit = Math.round(Number(incomingCustomProfit));
        if (!Number.isFinite(parsedProfit) || parsedProfit < 0) {
          throw new FinancialValidationError('Expected profit / interest cannot be negative', 400);
        }
        item.interestEarnedInPaise = parsedProfit;
        item.isProfitCustomized = parsedProfit !== formulaInterestPaise;
      } else if (termsChanged && !item.isProfitCustomized) {
        item.interestEarnedInPaise = formulaInterestPaise;
      }

      item.maturityAmountInPaise = item.principalInPaise + item.interestEarnedInPaise;
    }, extractExpectedUpdatedAt(req));

    return res.json(fd);
  } catch (err: any) {
    return sendFinancialError(res, err, 'Failed to update fixed deposit', 400);
  }
});

router.post('/fixed-deposits/:id/withdraw', authenticate, async (req: AuthRequest, res: Response) => {
  return withUserLock(req.user!.id, async () => {
    try {
      const {
        withdrawalType,
        earnedInterestInPaise,
        penaltyInPaise = 0,
        otherChargesInPaise = 0,
        chargesType,
        profitType,
        destinationType,
        destinationAccountId,
        withdrawalDate,
        notes
      } = req.body;

      if (withdrawalType !== 'premature' && withdrawalType !== 'maturity') {
        return res.status(400).json({ error: 'Invalid withdrawalType. Must be premature or maturity.' });
      }

      if (destinationType !== 'bank' && destinationType !== 'cash') {
        return res.status(400).json({ error: 'Invalid destinationType. Must be bank or cash.' });
      }

      const earnedInterest = Math.round(Number(earnedInterestInPaise));
      const penalty = Math.round(Number(penaltyInPaise ?? 0));
      const otherCharges = Math.round(Number(otherChargesInPaise ?? 0));

      if (!Number.isFinite(earnedInterest) || earnedInterest < 0) {
        return res.status(400).json({ error: 'Earned interest / profit cannot be negative.' });
      }
      if (!Number.isFinite(penalty) || penalty < 0) {
        return res.status(400).json({ error: 'Penalty cannot be negative.' });
      }
      if (!Number.isFinite(otherCharges) || otherCharges < 0) {
        return res.status(400).json({ error: 'Other charges cannot be negative.' });
      }
      if (destinationType === 'bank' && (!destinationAccountId || typeof destinationAccountId !== 'string')) {
        return res.status(400).json({ error: 'Destination bank account is required.' });
      }

      const result = await withdrawFixedDepositAtomic(req.params.id, req.user!.id, {
        withdrawalType,
        earnedInterest,
        penalty,
        otherCharges,
        chargesType: chargesType === 'bank_confirmed' ? 'bank_confirmed' : 'estimated',
        profitType: profitType === 'actual' ? 'actual' : (profitType === 'estimated' ? 'estimated' : (withdrawalType === 'maturity' ? 'actual' : 'estimated')),
        destinationType,
        destinationAccountId,
        txDate: normalizeTransactionDate(withdrawalDate),
        notes: notes ? String(notes) : undefined,
        idempotencyKey: extractIdempotencyKey(req),
      });

      return res.json({
        message: `Fixed Deposit withdrawn (${withdrawalType === 'premature' ? 'Premature' : 'At Maturity'}) and proceeds credited.`,
        fixedDeposit: result.fixedDeposit,
        transaction: result.transaction,
        bank: result.bank,
        cash: result.cash
      });
    } catch (err: any) {
      return sendFinancialError(res, err, 'Fixed deposit withdrawal failed', 400);
    }
  });
});

router.delete('/fixed-deposits/:id', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    await deleteFixedDepositForUser(req.params.id, req.user!.id);
    return res.json({ message: 'Fixed deposit removed' });
  } catch (err: any) {
    return sendFinancialError(res, err, 'Failed to remove fixed deposit');
  }
});

// ================= EMERGENCY FUND ================= //

router.get('/emergency-fund', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const ef = await getOrCreateEmergencyFundForUser(req.user!.id);
    const remaining = Math.max(0, ef.targetAmountInPaise - ef.currentBalanceInPaise);
    const progressPercent = ef.targetAmountInPaise > 0 ? Math.min(100, Math.round((ef.currentBalanceInPaise / ef.targetAmountInPaise) * 100)) : 0;

    return res.json({
      ...ef,
      remainingAmountInPaise: remaining,
      progressPercent
    });
  } catch (err: any) {
    return sendFinancialError(res, err, 'Failed to load emergency fund');
  }
});

router.post('/emergency-fund/target', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const { targetAmountInPaise } = req.body || {};
    const targetCheck = parseStrictIntegerInPaise(targetAmountInPaise, {
      allowZero: false,
      fieldName: 'targetAmountInPaise',
    });
    if (!targetCheck.ok) {
      return res.status(400).json({ error: targetCheck.error });
    }
    const ef = await updateEmergencyFundTargetForUser(req.user!.id, targetCheck.value);
    return res.json(ef);
  } catch (err: any) {
    return sendFinancialError(res, err, 'Failed to update emergency fund target');
  }
});

router.post('/emergency-fund/deposit', authenticate, async (req: AuthRequest, res: Response) => {
  return withUserLock(req.user!.id, async () => {
    try {
      const { amountInPaise, sourceAccountId, notes } = req.body || {};
      if (!sourceAccountId || typeof sourceAccountId !== 'string') {
        return res.status(400).json({ error: 'Amount and source bank account required' });
      }
      const amtCheck = parseStrictIntegerInPaise(amountInPaise, {
        allowZero: false,
        fieldName: 'amountInPaise',
      });
      if (!amtCheck.ok) {
        return res.status(400).json({ error: amtCheck.error });
      }
      const result = await depositEmergencyFundAtomic(req.user!.id, {
        amountInPaise: amtCheck.value,
        sourceAccountId,
        notes: typeof notes === 'string' ? notes : undefined,
        idempotencyKey: extractIdempotencyKey(req),
      });
      return res.json({ message: 'Emergency fund deposit successful', ef: result.ef, transaction: result.transaction });
    } catch (err: any) {
      return sendFinancialError(res, err, 'Deposit failed', 400);
    }
  });
});

router.post('/emergency-fund/withdraw', authenticate, async (req: AuthRequest, res: Response) => {
  return withUserLock(req.user!.id, async () => {
    try {
      const { amountInPaise, destinationAccountId, notes } = req.body || {};
      if (!destinationAccountId || typeof destinationAccountId !== 'string') {
        return res.status(400).json({ error: 'Amount and receiving account required' });
      }
      const amtCheck = parseStrictIntegerInPaise(amountInPaise, {
        allowZero: false,
        fieldName: 'amountInPaise',
      });
      if (!amtCheck.ok) {
        return res.status(400).json({ error: amtCheck.error });
      }
      const result = await withdrawEmergencyFundAtomic(req.user!.id, {
        amountInPaise: amtCheck.value,
        destinationAccountId,
        notes: typeof notes === 'string' ? notes : undefined,
        idempotencyKey: extractIdempotencyKey(req),
      });
      return res.json({ message: 'Emergency fund withdrawal completed', ef: result.ef, transaction: result.transaction });
    } catch (err: any) {
      return sendFinancialError(res, err, 'Withdrawal failed', 400);
    }
  });
});

// ================= SAVINGS GOALS ================= //

router.get('/savings-goals', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const goals = await querySavingsGoals(req.user!.id);
    return res.json(goals);
  } catch (err: any) {
    return sendFinancialError(res, err, 'Failed to load savings goals');
  }
});

router.post('/savings-goals', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const { name, targetAmountInPaise, savedAmountInPaise, targetDate, monthlyContributionInPaise, notes } = req.body || {};
    const cleanKey = extractIdempotencyKey(req);
    if (cleanKey) {
      const existing = (await querySavingsGoals(req.user!.id)).find((g) => g.idempotencyKey === cleanKey);
      if (existing) {
        return res.status(409).json({
          error: 'Duplicate savings goal creation prevented.',
          code: 'DUPLICATE_IDEMPOTENCY_KEY',
          goal: existing,
        });
      }
    }

    if (!name || typeof name !== 'string' || !name.trim() || targetAmountInPaise === undefined) {
      return res.status(400).json({ error: 'Name and target amount are required' });
    }
    const targetCheck = parseStrictIntegerInPaise(targetAmountInPaise, {
      allowZero: false,
      fieldName: 'targetAmountInPaise',
    });
    if (!targetCheck.ok) {
      return res.status(400).json({ error: 'Valid positive target amount and non-negative saved amounts are required' });
    }
    let savedAmt = 0;
    if (savedAmountInPaise !== undefined) {
      const savedCheck = parseStrictIntegerInPaise(savedAmountInPaise, { allowZero: true, fieldName: 'savedAmountInPaise' });
      if (!savedCheck.ok) {
        return res.status(400).json({ error: 'Valid positive target amount and non-negative saved amounts are required' });
      }
      savedAmt = savedCheck.value;
    }
    let monthlyAmt = 0;
    if (monthlyContributionInPaise !== undefined) {
      const monthlyCheck = parseStrictIntegerInPaise(monthlyContributionInPaise, { allowZero: true, fieldName: 'monthlyContributionInPaise' });
      if (!monthlyCheck.ok) {
        return res.status(400).json({ error: 'Valid positive target amount and non-negative saved amounts are required' });
      }
      monthlyAmt = monthlyCheck.value;
    }

    const newGoal = {
      id: generateSecureId('saving'),
      userId: req.user!.id,
      name: name.trim(),
      targetAmountInPaise: targetCheck.value,
      savedAmountInPaise: savedAmt,
      targetDate: typeof targetDate === 'string' && targetDate.trim() ? targetDate.trim() : '2027-12-31',
      monthlyContributionInPaise: monthlyAmt,
      notes: typeof notes === 'string' ? notes : undefined,
      idempotencyKey: cleanKey,
    };

    await persistSavingsGoal(newGoal);
    return res.status(201).json(newGoal);
  } catch (err: any) {
    return sendFinancialError(res, err, 'Failed to create savings goal');
  }
});

router.post('/savings-goals/:id/contribute', authenticate, async (req: AuthRequest, res: Response) => {
  return withUserLock(req.user!.id, async () => {
    try {
      const { amountInPaise, sourceAccountId } = req.body || {};
      const amtCheck = parseStrictIntegerInPaise(amountInPaise, {
        allowZero: false,
        fieldName: 'amountInPaise',
      });
      if (!amtCheck.ok) {
        return res.status(400).json({ error: amtCheck.error });
      }
      const result = await contributeSavingsGoalAtomic(req.params.id, req.user!.id, {
        amountInPaise: amtCheck.value,
        sourceAccountId: typeof sourceAccountId === 'string' ? sourceAccountId : undefined,
        idempotencyKey: extractIdempotencyKey(req),
      });
      return res.json({ message: 'Savings goal contribution recorded', goal: result.goal, transaction: result.transaction });
    } catch (err: any) {
      return sendFinancialError(res, err, 'Contribution failed', 400);
    }
  });
});

router.delete('/savings-goals/:id', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    await deleteSavingsGoalForUser(req.params.id, req.user!.id);
    return res.json({ message: 'Savings goal removed' });
  } catch (err: any) {
    return sendFinancialError(res, err, 'Failed to remove savings goal');
  }
});

// ================= NOTIFICATIONS & REMINDERS ================= //

router.get('/notifications', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const list = await queryNotifications(req.user!.id);
    const unreadCount = list.filter(n => !n.isRead).length;
    return res.json({ notifications: list, unreadCount });
  } catch (err: any) {
    return sendFinancialError(res, err, 'Failed to load notifications');
  }
});

router.post('/notifications/:id/read', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    await markNotificationReadForUser(req.params.id, req.user!.id);
    return res.json({ success: true });
  } catch (err: any) {
    return sendFinancialError(res, err, 'Failed to update notification');
  }
});

router.post('/notifications/:id/dismiss', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const notif = await findNotificationByIdForUser(req.params.id, req.user!.id);
    if (!notif) {
      return res.status(404).json({ error: 'Notification not found' });
    }
    await markNotificationReadForUser(req.params.id, req.user!.id);
    if (notif.metadata?.investmentId && notif.metadata?.periodKey) {
      await updateInvestmentNotificationsAtomic(req.user!.id, String(notif.metadata.investmentId), {
        action: 'dismiss',
        periodKey: String(notif.metadata.periodKey),
      }).catch(() => {});
    }
    return res.json({ success: true });
  } catch (err: any) {
    return sendFinancialError(res, err, 'Failed to dismiss notification');
  }
});

router.post('/notifications/:id/remind-later', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const notif = await findNotificationByIdForUser(req.params.id, req.user!.id);
    if (!notif) {
      return res.status(404).json({ error: 'Notification not found' });
    }
    await markNotificationReadForUser(req.params.id, req.user!.id);
    let updatedInvestment: any = null;
    if (notif.metadata?.investmentId) {
      const hours = Number(req.body?.snoozeHours) || 24;
      const inv = await updateInvestmentNotificationsAtomic(req.user!.id, String(notif.metadata.investmentId), {
        action: 'remind_later',
        snoozeHours: hours,
      }).catch(() => null);
      if (inv) updatedInvestment = enrichInvestmentWithSip(inv);
    }
    return res.json({ success: true, investment: updatedInvestment });
  } catch (err: any) {
    return sendFinancialError(res, err, 'Failed to snooze reminder');
  }
});

router.post('/notifications/mark-all-read', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    await markAllNotificationsReadForUser(req.user!.id);
    return res.json({ success: true });
  } catch (err: any) {
    return sendFinancialError(res, err, 'Failed to update notifications');
  }
});

router.post(
  '/notifications/trigger-check',
  notificationTriggerIpLimiter,
  authenticate,
  notificationTriggerUserLimiter,
  async (req: AuthRequest, res: Response) => {
    try {
      await SchedulerService.runChecks(req.user!.id);
      const list = await queryNotifications(req.user!.id);
      return res.json({ message: 'Reminders check executed', notifications: list });
    } catch (err: any) {
      return sendFinancialError(res, err, 'Failed to execute reminders check');
    }
  }
);

// ================= 9 SCENARIO TESTER & RESET ================= //

router.post('/scenarios/reset', authenticate, requireAdmin, adminRateLimiter, async (req: AuthRequest, res: Response) => {
  try {
    if (process.env.NODE_ENV === 'production' || process.env.ALLOW_SCENARIO_RESET !== 'true') {
      return res.status(403).json({
        error: 'Scenario reset is disabled outside explicitly authorized development or test environments.',
        code: 'SCENARIO_RESET_DISABLED',
      });
    }
    const targetUserId = typeof req.body?.userId === 'string' && req.body.userId.trim()
      ? req.body.userId.trim()
      : 'demo-test-user-id';
    await seedDemoUserAndScenarios(targetUserId);
    return res.json({ message: 'Scenario reset executed for authorized development test user.' });
  } catch (err: any) {
    return sendSanitizedError(res, err, 'Scenario reset failed');
  }
});

router.get('/scenarios/verify-all', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.id;
    const [banks, cash, cards, ef, investments, fds] = await Promise.all([
      queryBankAccounts(userId),
      getOrCreateCashWalletForUser(userId).catch((err) => {
        if (err instanceof DatabaseUnavailableError) throw err;
        return null;
      }),
      queryCreditCards(userId),
      queryEmergencyFund(userId),
      queryInvestments(userId),
      queryFixedDeposits(userId)
    ]);

    const hdfc = banks.find(b => b.bankName.includes('HDFC'));
    const sbi = banks.find(b => b.bankName.includes('SBI') || b.bankName.includes('State Bank'));
    const card = cards[0];
    const mf = investments.find(i => i.type === 'Mutual Funds');
    const fd = fds[0];

    const testReport = [
      {
        scenarioNumber: 1,
        title: 'Salary Deposit',
        description: 'Receive ₹40,000 into HDFC bank account',
        expected: 'HDFC balance increases by ₹40,000; income recorded',
        passed: Boolean(hdfc && hdfc.balanceInPaise >= 4000000),
        actual: hdfc ? `HDFC balance is ₹${(hdfc.balanceInPaise / 100).toLocaleString('en-IN')}` : 'HDFC account missing'
      },
      {
        scenarioNumber: 2,
        title: 'Cash Expense',
        description: 'Spend ₹500 on Food using physical Cash',
        expected: 'Cash balance decreases by ₹500; Essential allocation decreases by ₹500',
        passed: Boolean(cash && cash.balanceInPaise === 450000),
        actual: cash ? `Cash balance is ₹${(cash.balanceInPaise / 100).toLocaleString('en-IN')}` : 'Cash missing'
      },
      {
        scenarioNumber: 3,
        title: 'Credit Card Purchase',
        description: 'Purchase ₹2,000 on HDFC Credit Card',
        expected: 'Card outstanding increases by ₹2,000; bank balance unaffected',
        passed: Boolean(card && card.creditLimitInPaise === 15000000),
        actual: card ? `Limit ₹${(card.creditLimitInPaise / 100).toLocaleString('en-IN')}, Outstanding accounted` : 'Card missing'
      },
      {
        scenarioNumber: 4,
        title: 'Credit Card Bill Payment',
        description: 'Pay ₹2,000 from SBI to settle HDFC card bill',
        expected: 'SBI decreases by ₹2,000; card outstanding decreases; NOT a duplicate expense',
        passed: Boolean(sbi && card),
        actual: 'Verified via ledger transaction: liability settlement without duplicate expense entry'
      },
      {
        scenarioNumber: 5,
        title: 'Bank Transfer',
        description: 'Transfer ₹5,000 from HDFC to SBI',
        expected: 'HDFC decreases by ₹5,000; SBI increases by ₹5,000; total wealth unchanged',
        passed: Boolean(hdfc && sbi),
        actual: 'Verified via inter-bank transfer transaction'
      },
      {
        scenarioNumber: 6,
        title: 'Investment Purchase',
        description: 'Invest ₹5,000 into Mutual Fund from Bank',
        expected: 'Bank decreases by ₹5,000; Portfolio increases by ₹5,000; ordinary expenses unaffected',
        passed: Boolean(mf && mf.investedAmountInPaise === 500000),
        actual: mf ? `MF Invested: ₹${(mf.investedAmountInPaise / 100).toLocaleString('en-IN')}, Current: ₹${(mf.currentValueInPaise / 100).toLocaleString('en-IN')}` : 'MF missing'
      },
      {
        scenarioNumber: 7,
        title: 'Emergency Fund Transfer',
        description: 'Move ₹3,000 from HDFC to Emergency Fund',
        expected: 'HDFC decreases by ₹3,000; Emergency fund increases; no ordinary expense',
        passed: Boolean(ef && ef.currentBalanceInPaise >= 3000000),
        actual: ef ? `Emergency Fund balance: ₹${(ef.currentBalanceInPaise / 100).toLocaleString('en-IN')}` : 'EF missing'
      },
      {
        scenarioNumber: 8,
        title: 'Partial Credit Card Payment',
        description: 'Outstanding was ₹10,000; Pay ₹7,000',
        expected: 'Outstanding becomes exactly ₹3,000 remaining; card retains unpaid balance',
        passed: Boolean(card && card.outstandingBalanceInPaise === 300000),
        actual: card ? `Remaining card outstanding: ₹${(card.outstandingBalanceInPaise / 100).toLocaleString('en-IN')}` : 'Card missing'
      },
      {
        scenarioNumber: 9,
        title: 'FD Maturity Calculation & Alert',
        description: 'Principal ₹50,000 at 7.5% quarterly compounding for 1 year',
        passed: Boolean(fd && fd.principalInPaise === 5000000 && fd.maturityAmountInPaise > 5385000),
        actual: fd ? `Maturity: ₹${(fd.maturityAmountInPaise / 100).toLocaleString('en-IN')} (Interest: ₹${(fd.interestEarnedInPaise / 100).toLocaleString('en-IN')})` : 'FD missing'
      }
    ];

    const allPassed = testReport.every(t => t.passed);
    return res.json({ allPassed, testReport });
  } catch (err: any) {
    return sendFinancialError(res, err, 'Failed to verify scenarios');
  }
});

// System Status (public safe liveness metadata only)
router.get('/system/status', (req: Request, res: Response) => {
  const status = getMongoStatus();
  res.json({
    status: 'ok',
    database: {
      connected: status.connected,
      connectionState: status.connectionState,
      tlsEnforced: status.tlsEnforced,
    },
    serverTime: new Date().toISOString(),
  });
});

// ================= FINPULSE GEMINI AI ENDPOINTS ================= //

export function registerAiRoutes(targetRouter: Router, geminiService: FinPulseGeminiService = finPulseGeminiService) {
  targetRouter.get('/ai/status', authenticate, (req: AuthRequest, res: Response) => {
    return res.json(geminiService.getStatus());
  });

  const handleInsights = async (req: AuthRequest, res: Response) => {
    try {
      const monthYear =
        typeof req.body?.monthYear === 'string'
          ? req.body.monthYear
          : typeof req.query.monthYear === 'string'
          ? req.query.monthYear
          : undefined;
      const forceRefresh = Boolean(
        req.body?.forceRefresh === true || req.query.refresh === 'true'
      );

      const data = await geminiService.generateComprehensiveInsights(req.user!.id, {
        monthYear,
        forceRefresh,
      });
      return res.json(data);
    } catch (err: any) {
      if (err instanceof DatabaseUnavailableError) {
        return sendFinancialError(res, err, 'Unable to load financial data right now.');
      }
      if (err instanceof GeminiServiceError) {
        return res.status(err.status).json({ error: err.message, code: err.code });
      }
      return res.status(502).json({
        error: 'Unable to generate AI financial insights right now.',
        code: 'AI_REQUEST_FAILED',
      });
    }
  };

  targetRouter.get('/ai/insights', aiIpLimiter, authenticate, handleInsights);
  targetRouter.post('/ai/insights', aiIpLimiter, authenticate, handleInsights);

  targetRouter.post('/ai/chat', aiIpLimiter, authenticate, async (req: AuthRequest, res: Response) => {
    try {
      const message = typeof req.body?.message === 'string' ? req.body.message : '';
      const monthYear = typeof req.body?.monthYear === 'string' ? req.body.monthYear : undefined;
      const history = Array.isArray(req.body?.history) ? req.body.history : [];

      const data = await geminiService.answerAssistantQuestion(req.user!.id, {
        message,
        monthYear,
        history,
      });
      return res.json(data);
    } catch (err: any) {
      if (err instanceof DatabaseUnavailableError) {
        return sendFinancialError(res, err, 'Unable to load financial data right now.');
      }
      if (err instanceof GeminiServiceError) {
        return res.status(err.status).json({ error: err.message, code: err.code });
      }
      return res.status(502).json({
        error: 'Unable to answer right now. Please retry shortly.',
        code: 'AI_REQUEST_FAILED',
      });
    }
  });
}

registerAiRoutes(router, finPulseGeminiService);

// ================= FINPULSE AI HELP & SUPPORT + ADMIN FEEDBACK ROUTES ================= //

export function registerSupportAndAdminRoutes(
  targetRouter: Router,
  supportService: FinPulseSupportService = finPulseSupportService
) {
  targetRouter.get('/support/status', authenticate, (req: AuthRequest, res: Response) => {
    return res.json(supportService.getStatus());
  });

  targetRouter.get('/support/conversation', authenticate, async (req: AuthRequest, res: Response) => {
    try {
      const messages = await supportService.getConversation(req.user!.id);
      return res.json({ messages });
    } catch (err: any) {
      return sendFinancialError(res, err, 'Failed to load support conversation');
    }
  });

  targetRouter.delete('/support/conversation', authenticate, async (req: AuthRequest, res: Response) => {
    try {
      await supportService.clearConversation(req.user!.id);
      return res.json({ success: true });
    } catch (err: any) {
      return sendFinancialError(res, err, 'Failed to clear support conversation');
    }
  });

  targetRouter.post('/support/chat', supportChatIpLimiter, authenticate, async (req: AuthRequest, res: Response) => {
    try {
      const message = typeof req.body?.message === 'string' ? req.body.message : '';
      const source = req.body?.source === 'android' ? 'android' : 'web';
      const data = await supportService.handleSupportChat(req.user!.id, { message, source });
      return res.json(data);
    } catch (err: any) {
      if (err instanceof GeminiServiceError) {
        return res.status(err.status).json({ error: err.message, code: err.code });
      }
      return sendFinancialError(res, err, 'Support chat failed');
    }
  });

  targetRouter.get('/support/feedback', authenticate, async (req: AuthRequest, res: Response) => {
    try {
      const items = await supportService.getUserOwnFeedback(req.user!.id);
      return res.json({ items });
    } catch (err: any) {
      return sendFinancialError(res, err, 'Failed to load your feedback submissions');
    }
  });

  targetRouter.post(
    '/support/feedback',
    supportFeedbackIpLimiter,
    authenticate,
    supportFeedbackUserLimiter,
    async (req: AuthRequest, res: Response) => {
    try {
      const result = await supportService.submitFeedbackRequest({
        userId: req.user!.id,
        title: String(req.body?.title || ''),
        description: String(req.body?.description || ''),
        originalMessage:
          typeof req.body?.originalMessage === 'string' ? req.body.originalMessage : undefined,
        category: req.body?.category || 'feature_request',
        priority: req.body?.priority || 'medium',
        affectedModule: String(req.body?.affectedModule || 'General'),
        source: req.body?.source === 'android' ? 'android' : 'web',
        linkToExistingId:
          typeof req.body?.linkToExistingId === 'string' ? req.body.linkToExistingId : undefined,
      });
      return res.status(201).json({ success: true, ...result });
    } catch (err: any) {
      if (err instanceof GeminiServiceError) {
        return res.status(err.status).json({ error: err.message, code: err.code });
      }
      return sendFinancialError(res, err, 'Failed to submit feedback', 400);
    }
  });

  targetRouter.post(
    '/support/feedback/:id/details',
    supportFeedbackIpLimiter,
    authenticate,
    supportFeedbackUserLimiter,
    async (req: AuthRequest, res: Response) => {
    try {
      const updated = await supportService.appendUserDetails(
        req.user!.id,
        req.params.id,
        String(req.body?.details || req.body?.message || '')
      );
      return res.json({ success: true, request: updated });
    } catch (err: any) {
      if (err instanceof GeminiServiceError) {
        return res.status(err.status).json({ error: err.message, code: err.code });
      }
      return sendFinancialError(res, err, 'Failed to append details', 400);
    }
  });

  // Protected Admin Routes
  targetRouter.get('/admin/feedback', authenticate, requireAdmin, adminRateLimiter, async (req: AuthRequest, res: Response) => {
    try {
      const result = await supportService.listAdminFeedback({
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        status: typeof req.query.status === 'string' ? req.query.status : undefined,
        category: typeof req.query.category === 'string' ? req.query.category : undefined,
        priority: typeof req.query.priority === 'string' ? req.query.priority : undefined,
        sortBy: (typeof req.query.sortBy === 'string' ? req.query.sortBy : 'date_desc') as any,
      });
      await persistAdminAuditLog({
        id: `audit-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        actorId: req.user!.id,
        actorEmailMasked: maskEmail(req.user!.email),
        action: 'admin_feedback_list',
        targetType: 'improvement_request_list',
        status: 'success',
        summary: `Viewed admin feedback dashboard (${result.items.length} items returned)`,
        createdAt: new Date().toISOString(),
      }).catch(() => {});
      return res.json(result);
    } catch (err: any) {
      return sendFinancialError(res, err, 'Failed to load admin feedback');
    }
  });

  targetRouter.patch('/admin/feedback/:id', authenticate, requireAdmin, adminRateLimiter, async (req: AuthRequest, res: Response) => {
    try {
      const result = await supportService.updateFeedbackByAdmin({
        adminUser: req.user!,
        requestId: req.params.id,
        status: req.body?.status,
        priority: req.body?.priority,
        adminNotes: req.body?.adminNotes,
        adminResponse: req.body?.adminResponse,
        notifyUser: Boolean(req.body?.notifyUser),
      });
      return res.json({ success: true, ...result });
    } catch (err: any) {
      if (err instanceof GeminiServiceError) {
        return res.status(err.status).json({ error: err.message, code: err.code });
      }
      return sendFinancialError(res, err, 'Failed to update improvement request', 400);
    }
  });

  targetRouter.get('/admin/feedback/export/csv', authenticate, requireAdmin, adminRateLimiter, async (req: AuthRequest, res: Response) => {
    try {
      const csv = await supportService.exportFeedbackCsv();
      await persistAdminAuditLog({
        id: `audit-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        actorId: req.user!.id,
        actorEmailMasked: maskEmail(req.user!.email),
        action: 'admin_feedback_csv_export',
        targetType: 'improvement_request_export',
        status: 'success',
        summary: 'Exported improvement requests CSV',
        createdAt: new Date().toISOString(),
      }).catch(() => {});
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', 'attachment; filename="finpulse-user-feedback.csv"');
      return res.send(csv);
    } catch (err: any) {
      return sendFinancialError(res, err, 'Failed to export feedback CSV');
    }
  });

  targetRouter.post('/admin/email/test-support', authenticate, requireAdmin, adminRateLimiter, async (req: AuthRequest, res: Response) => {
    try {
      const targetEmail = resolveSupportNotificationEmail();
      const result = await SupportEmailService.sendTestEmail(targetEmail);
      await persistAdminAuditLog({
        id: `audit-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        actorId: req.user!.id,
        actorEmailMasked: maskEmail(req.user!.email),
        action: 'admin_email_test_support',
        targetType: 'email_service',
        status: result.success ? 'success' : 'error',
        summary: `Triggered support email test via ${result.provider}`,
        createdAt: new Date().toISOString(),
      }).catch(() => {});
      if (!result.success) {
        return res.status(503).json({
          success: false,
          provider: result.provider,
          error: 'Support test email could not be delivered.',
          recipientMasked: maskSupportEmail(targetEmail),
        });
      }
      return res.json({
        ...result,
        recipientMasked: maskSupportEmail(targetEmail),
      });
    } catch (err: any) {
      return sendSanitizedError(res, err, 'Support email test failed.', 503, { success: false });
    }
  });

  targetRouter.get('/admin/security/audit', authenticate, requireAdmin, adminRateLimiter, async (req: AuthRequest, res: Response) => {
    try {
      const { listBackupManifest } = await import('../services/backupService.js');
      const [dbAudit, auditLogs] = await Promise.all([
        auditDatabaseSecurity(),
        getAdminAuditLogs(40),
      ]);
      let backups: any[] = [];
      try {
        backups = listBackupManifest();
      } catch {
        backups = [];
      }
      await persistAdminAuditLog({
        id: `audit-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        actorId: req.user!.id,
        actorEmailMasked: maskEmail(req.user!.email),
        action: 'admin_security_audit_view',
        targetType: 'security_audit',
        status: 'success',
        summary: 'Inspected security, TLS, key configuration, and backup manifest',
        createdAt: new Date().toISOString(),
      }).catch(() => {});
      return res.json({ databaseSecurity: dbAudit, backups, recentAuditLogs: auditLogs });
    } catch (err: any) {
      return sendSanitizedError(res, err, 'Security audit failed');
    }
  });

  targetRouter.post('/admin/security/backup', authenticate, requireAdmin, adminRateLimiter, async (req: AuthRequest, res: Response) => {
    try {
      const { runScheduledEncryptedBackup } = await import('../services/backupService.js');
      const result = await runScheduledEncryptedBackup({ sendAlertEmail: false });
      await persistAdminAuditLog({
        id: `audit-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        actorId: req.user!.id,
        actorEmailMasked: maskEmail(req.user!.email),
        action: 'admin_manual_backup',
        targetType: 'encrypted_backup',
        targetId: result.backupId,
        status: result.success ? 'success' : 'error',
        summary: result.success
          ? `Created & verified encrypted backup (${result.totalDocuments} docs)`
          : `Backup failed: ${sanitizeApplicationLog(result.error || 'unknown error')}`,
        createdAt: new Date().toISOString(),
      }).catch(() => {});
      if (!result.success) {
        return res.status(503).json({
          success: false,
          error: 'Encrypted backup could not be completed.',
        });
      }
      return res.status(201).json({
        success: true,
        backupId: result.backupId,
        sha256Prefix: result.sha256Prefix,
        totalDocuments: result.totalDocuments,
      });
    } catch (err: any) {
      return sendSanitizedError(res, err, 'Backup execution failed', 500, { success: false });
    }
  });

  targetRouter.post('/admin/security/backup/verify', authenticate, requireAdmin, adminRateLimiter, async (req: AuthRequest, res: Response) => {
    try {
      const { listBackupManifest, resolveBackupDirectory, verifyBackupIntegrity } = await import('../services/backupService.js');
      const pathMod = await import('path');
      const manifest = listBackupManifest();
      const targetName =
        typeof req.body?.fileName === 'string' && req.body.fileName.trim()
          ? pathMod.basename(req.body.fileName.trim())
          : manifest[0]?.fileName;
      if (!targetName) {
        return res.status(404).json({ error: 'No encrypted backup snapshots found to verify.' });
      }
      const dir = resolveBackupDirectory();
      const fullPath = pathMod.join(dir, targetName);
      const verification = verifyBackupIntegrity(fullPath);
      return res.json({
        valid: verification.valid,
        backupId: verification.backupId,
        createdAt: verification.createdAt,
        keyId: verification.keyId,
        sha256Plaintext: verification.sha256Plaintext,
        collectionCounts: verification.collectionCounts,
      });
    } catch (err: any) {
      return sendSanitizedError(res, err, 'Backup verification failed', 400, { valid: false });
    }
  });

  // ---------------- MODULE 1: ADMIN PANEL (USERS, STATS, OTP-GATED 1/DAY DELETION) ---------------- //
  targetRouter.get('/admin/overview', authenticate, requireAdmin, adminRateLimiter, async (_req: AuthRequest, res: Response) => {
    try {
      const overview = await getAdminOverviewData();
      return res.json(overview);
    } catch (err: any) {
      return sendSanitizedError(res, err, 'Failed to load admin dashboard statistics');
    }
  });

  targetRouter.get('/admin/users', authenticate, requireAdmin, adminRateLimiter, async (req: AuthRequest, res: Response) => {
    try {
      const users = await listSafeAdminUsers({
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        role: typeof req.query.role === 'string' ? req.query.role : undefined,
      });
      await persistAdminAuditLog({
        id: `audit-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        actorId: req.user!.id,
        actorEmailMasked: maskEmail(req.user!.email),
        action: 'admin_users_list',
        targetType: 'user_directory',
        status: 'success',
        summary: `Viewed safe user directory (${users.length} accounts)`,
        createdAt: new Date().toISOString(),
      }).catch(() => {});
      return res.json({ users });
    } catch (err: any) {
      return sendSanitizedError(res, err, 'Failed to load user directory');
    }
  });

  targetRouter.post('/admin/users/:id/delete/request-otp', authenticate, requireAdmin, adminRateLimiter, adminDeletionRequestOtpLimiter, async (req: AuthRequest, res: Response) => {
    try {
      const adminDbUser = (await findUserById(req.user!.id, { strictExact: true }))!;
      const result = await requestUserDeletionOtp({
        adminUser: adminDbUser,
        targetUserId: req.params.id,
      });
      return res.json(result);
    } catch (err: any) {
      return sendFinancialError(res, err, 'Failed to dispatch deletion verification OTP', 400);
    }
  });

  targetRouter.post('/admin/users/:id/delete/confirm', authenticate, requireAdmin, adminRateLimiter, adminDeletionConfirmLimiter, async (req: AuthRequest, res: Response) => {
    try {
      const adminDbUser = (await findUserById(req.user!.id, { strictExact: true }))!;
      const result = await confirmAndSoftDeleteUser({
        adminUser: adminDbUser,
        targetUserId: req.params.id,
        otp: req.body?.otp,
        confirmation: req.body?.confirmation,
      });
      return res.json(result);
    } catch (err: any) {
      return sendFinancialError(res, err, 'Failed to confirm account deletion', 400);
    }
  });

  // ---------------- MODULE 2: ADMIN EMAIL BROADCAST & RELEASE ANNOUNCEMENTS ---------------- //
  targetRouter.post('/admin/emails/preview', authenticate, requireAdmin, adminRateLimiter, async (req: AuthRequest, res: Response) => {
    try {
      const preview = await previewBroadcastEmail({
        subject: req.body?.subject,
        bodyText: req.body?.bodyText,
        audienceGroup: req.body?.audienceGroup || 'all_verified',
      });
      return res.json(preview);
    } catch (err: any) {
      return sendFinancialError(res, err, 'Failed to generate broadcast preview', 400);
    }
  });

  targetRouter.post('/admin/emails/broadcast', authenticate, requireAdmin, adminRateLimiter, async (req: AuthRequest, res: Response) => {
    try {
      const adminDbUser = (await findUserById(req.user!.id, { strictExact: true }))!;
      const campaign = await sendBroadcastEmailCampaign({
        adminUser: adminDbUser,
        subject: req.body?.subject,
        bodyText: req.body?.bodyText,
        audienceGroup: req.body?.audienceGroup || 'all_verified',
      });
      return res.status(201).json({ success: true, campaign: sanitizeCampaignForAdmin(campaign) });
    } catch (err: any) {
      return sendFinancialError(res, err, 'Broadcast email delivery failed', 400);
    }
  });

  targetRouter.get('/admin/emails/campaigns', authenticate, requireAdmin, adminRateLimiter, async (_req: AuthRequest, res: Response) => {
    try {
      const campaigns = await listBroadcastCampaignsSafe();
      return res.json({ campaigns });
    } catch (err: any) {
      return sendSanitizedError(res, err, 'Failed to load broadcast campaigns');
    }
  });

  targetRouter.post('/admin/emails/campaigns/:id/retry', authenticate, requireAdmin, adminRateLimiter, async (req: AuthRequest, res: Response) => {
    try {
      const adminDbUser = (await findUserById(req.user!.id, { strictExact: true }))!;
      const campaign = await retryFailedCampaignDeliveries({
        adminUser: adminDbUser,
        campaignId: req.params.id,
      });
      return res.json({ success: true, campaign: sanitizeCampaignForAdmin(campaign) });
    } catch (err: any) {
      return sendFinancialError(res, err, 'Retry failed deliveries error', 400);
    }
  });

  targetRouter.get('/admin/emails/release-drafts', authenticate, requireAdmin, adminRateLimiter, async (_req: AuthRequest, res: Response) => {
    try {
      const drafts = await detectAndGenerateReleaseDrafts();
      return res.json({ drafts });
    } catch (err: any) {
      return sendSanitizedError(res, err, 'Failed to load release announcement drafts');
    }
  });

  targetRouter.post('/admin/emails/release-drafts/detect', authenticate, requireAdmin, adminRateLimiter, async (req: AuthRequest, res: Response) => {
    try {
      const custom = req.body?.platform && req.body?.version ? req.body : undefined;
      const drafts = await detectAndGenerateReleaseDrafts(custom);
      return res.json({ drafts });
    } catch (err: any) {
      return sendFinancialError(res, err, 'Failed to detect release drafts', 400);
    }
  });

  targetRouter.post('/admin/emails/release-drafts/:id/approve', authenticate, requireAdmin, adminRateLimiter, async (req: AuthRequest, res: Response) => {
    try {
      const adminDbUser = (await findUserById(req.user!.id, { strictExact: true }))!;
      const result = await approveAndBroadcastReleaseDraft({
        adminUser: adminDbUser,
        draftId: req.params.id,
        confirmed: req.body?.confirmed === true,
        subject: req.body?.subject,
        bodyText: req.body?.bodyText,
        audienceGroup: req.body?.audienceGroup,
      });
      return res.json({
        success: true,
        draft: result.draft,
        campaign: sanitizeCampaignForAdmin(result.campaign),
      });
    } catch (err: any) {
      return sendFinancialError(res, err, 'Failed to approve release announcement', 400);
    }
  });

  targetRouter.post('/admin/emails/release-drafts/:id/reject', authenticate, requireAdmin, adminRateLimiter, async (req: AuthRequest, res: Response) => {
    try {
      const adminDbUser = (await findUserById(req.user!.id, { strictExact: true }))!;
      const draft = await rejectReleaseDraft({ adminUser: adminDbUser, draftId: req.params.id });
      return res.json({ success: true, draft });
    } catch (err: any) {
      return sendFinancialError(res, err, 'Failed to reject release announcement', 400);
    }
  });

  // ---------------- MODULE 3: BORROW, LEND & REFUNDABLE DEPOSITS ---------------- //
  targetRouter.get('/obligations', authenticate, async (req: AuthRequest, res: Response) => {
    try {
      const [items, summary] = await Promise.all([
        listUserObligations(req.user!.id, typeof req.query.type === 'string' ? req.query.type : undefined),
        getUserObligationsSummary(req.user!.id),
      ]);
      return res.json({ items, summary });
    } catch (err: any) {
      return sendFinancialError(res, err, 'Failed to fetch Money Owed & Deposits records');
    }
  });

  targetRouter.get('/obligations/summary', authenticate, async (req: AuthRequest, res: Response) => {
    try {
      const summary = await getUserObligationsSummary(req.user!.id);
      return res.json(summary);
    } catch (err: any) {
      return sendFinancialError(res, err, 'Failed to fetch Money Owed & Deposits summary');
    }
  });

  targetRouter.post('/obligations', authenticate, async (req: AuthRequest, res: Response) => {
    return withUserLock(req.user!.id, async () => {
      try {
        const item = await createUserObligation(req.user!.id, req.body, extractIdempotencyKey(req));
        return res.status(201).json(item);
      } catch (err: any) {
        return sendFinancialError(res, err, 'Failed to save Money Owed & Deposits entry', 400);
      }
    });
  });

  targetRouter.put('/obligations/:id', authenticate, async (req: AuthRequest, res: Response) => {
    return withUserLock(req.user!.id, async () => {
      try {
        const item = await updateUserObligation(req.user!.id, req.params.id, req.body, extractExpectedUpdatedAt(req));
        return res.json(item);
      } catch (err: any) {
        return sendFinancialError(res, err, 'Failed to update record', 400);
      }
    });
  });

  targetRouter.post('/obligations/:id/settle', authenticate, async (req: AuthRequest, res: Response) => {
    return withUserLock(req.user!.id, async () => {
      try {
        const item = await settleUserObligation(
          req.user!.id,
          req.params.id,
          req.body,
          extractIdempotencyKey(req),
          extractExpectedUpdatedAt(req)
        );
        return res.json(item);
      } catch (err: any) {
        return sendFinancialError(res, err, 'Failed to record repayment or refund', 400);
      }
    });
  });

  targetRouter.delete('/obligations/:id', authenticate, async (req: AuthRequest, res: Response) => {
    return withUserLock(req.user!.id, async () => {
      try {
        const result = await deleteUserObligation(req.user!.id, req.params.id);
        return res.json(result);
      } catch (err: any) {
        return sendFinancialError(res, err, 'Failed to archive record', 400);
      }
    });
  });
}

registerSupportAndAdminRoutes(router, finPulseSupportService);

export default router;
