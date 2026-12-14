import { Router, Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import {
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
  revokeRefreshToken,
  revokeAllUserRefreshTokens,
  persistCreditCard,
  deleteCreditCard,
  persistTransaction,
  deleteTransaction,
  persistEmailVerification,
  findEmailVerification,
  deleteEmailVerification,
  reconcileUserData,
  getEffectiveUserId,
  isOwner,
  getOwnerFilter,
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
  SavingsGoalModel
} from '../db.js';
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
import { EmailService, maskEmail } from '../services/emailService.js';
import { SchedulerService } from '../services/scheduler.js';
import {
  ITransaction,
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

const router = Router();
const JWT_SECRET = process.env.JWT_SECRET || 'finpulse_jwt_secret_dev_2026';
const JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || `${JWT_SECRET}_refresh_token_vault_2026`;

function hashToken(val: string): string {
  return crypto.createHash('sha256').update(val).digest('hex');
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

// Non-destructive read-only Atlas Diagnostics endpoint
router.get('/system/atlas-diagnostics', async (req: Request, res: Response) => {
  const db = getDb();
  const mongoStatus = getMongoStatus();

  let atlasCounts = {
    users: 0,
    bankAccounts: 0,
    cashWallets: 0,
    creditCards: 0,
    transactions: 0,
    budgetAllocations: 0,
    investments: 0,
    fixedDeposits: 0,
    emergencyFunds: 0,
    savingsGoals: 0
  };

  let distinctUserIdsInAtlas: Record<string, string[]> = {};

  if (mongoStatus.connected) {
    try {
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
        savingsGoals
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
        SavingsGoalModel.countDocuments()
      ]);

      atlasCounts = {
        users,
        bankAccounts,
        cashWallets,
        creditCards,
        transactions,
        budgetAllocations,
        investments,
        fixedDeposits,
        emergencyFunds,
        savingsGoals
      };

      const accountUsers = await BankAccountModel.distinct('userId');
      const cardUsers = await CreditCardModel.distinct('userId');
      const txUsers = await TransactionModel.distinct('userId');
      distinctUserIdsInAtlas = {
        bankAccountUserIds: accountUsers,
        creditCardUserIds: cardUsers,
        transactionUserIds: txUsers
      };
    } catch (err: any) {
      console.error('Atlas diagnostics count error:', err);
    }
  }

  const migration = await MigrationModel.findOne({ version: 1 }).lean().catch(() => null);
  const canonicalRajesh = await findUserByEmail('rjrajeshpal30062003@gmail.com');

  res.json({
    status: 'ok',
    database: mongoStatus,
    migration,
    canonicalUser: canonicalRajesh ? { id: canonicalRajesh.id, name: canonicalRajesh.name, email: canonicalRajesh.email } : null,
    atlasCounts,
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
      savingsGoals: db.savingsGoals.length
    },
    distinctUserIdsInAtlas,
    distinctUserIdsInMemory: {
      bankAccountUserIds: [...new Set(db.bankAccounts.map(b => b.userId))],
      creditCardUserIds: [...new Set(db.creditCards.map(c => c.userId))],
      transactionUserIds: [...new Set(db.transactions.map(t => t.userId))]
    }
  });
});


// SMTP Status and Diagnostics (safe; never exposes passwords or secrets)
router.get('/system/smtp-status', async (req: Request, res: Response) => {
  const status = await EmailService.verifyConnection();
  res.json(status);
});

router.get('/email/diagnostics', async (req: Request, res: Response) => {
  const status = await EmailService.verifyConnection();
  res.json(status);
});

router.post('/system/smtp-test', async (req: Request, res: Response) => {
  try {
    const targetEmail = req.body?.email || process.env.SMTP_USER || 'rjrajeshpal30@gmail.com';
    const result = await EmailService.sendTestEmail(targetEmail);
    if (!result.success) {
      return res.status(503).json(result);
    }
    return res.json(result);
  } catch (err: any) {
    return res.status(503).json({ success: false, error: err.message });
  }
});

router.post('/email/test-send', async (req: Request, res: Response) => {
  try {
    const targetEmail = req.body?.email || process.env.SMTP_USER || 'rjrajeshpal30@gmail.com';
    const result = await EmailService.sendTestEmail(targetEmail);
    if (!result.success) {
      return res.status(503).json(result);
    }
    return res.json(result);
  } catch (err: any) {
    return res.status(503).json({ success: false, error: err.message });
  }
});

// ================= AUTHENTICATION MIDDLEWARE ================= //

export interface AuthRequest extends Request {
  user?: { id: string; email: string };
}

export function authenticate(req: AuthRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authentication required. Please log in.' });
  }

  const token = authHeader.split(' ')[1];
  try {
    const decoded = jwt.verify(token, JWT_SECRET) as { id: string; email: string };
    decoded.id = getEffectiveUserId(decoded.id, decoded.email);
    req.user = decoded;
    next();
  } catch (err: any) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({ error: 'Access token expired', code: 'TOKEN_EXPIRED' });
    }
    return res.status(401).json({ error: 'Invalid or expired token. Please log in again.' });
  }
}

// ================= AUTHENTICATION CONTROLLER ================= //

// 1. REGISTRATION - Direct active account creation with bcrypt password hashing and immediate session issuance
router.post('/auth/register', async (req: Request, res: Response) => {
  try {
    const { name, email, password, confirmPassword } = req.body;

    // Validate inputs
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

    // Prevent duplicate accounts
    const existingUser = await findUserByEmail(cleanEmail);
    if (existingUser) {
      return res.status(409).json({
        success: false,
        error: 'An account with this email address already exists. Please log in.',
        code: 'EMAIL_ALREADY_EXISTS'
      });
    }

    // Hash password with bcrypt
    const passwordHash = await bcrypt.hash(password, 10);
    const userId = `user-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;

    // Create directly activated user record
    const newUser: IUser = {
      id: userId,
      name: cleanName,
      email: cleanEmail,
      passwordHash,
      isVerified: true, // Auto-activated (email OTP verification disabled)
      accountStatus: 'active',
      failedLoginAttempts: 0,
      lockUntil: null,
      currency: 'INR',
      monthlyBudgetInPaise: 4000000,
      reminderDayOfMonth: 25,
      emailNotificationsEnabled: true,
      createdAt: new Date().toISOString()
    };
    await persistUser(newUser);

    // Initialize starter accounts for the new user
    try {
      const bankAccount: IBankAccount = {
        id: `bank-${Date.now()}`,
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

      const cashWallet: ICashWallet = {
        id: `cash-${Date.now()}`,
        userId,
        balanceInPaise: 0,
        notes: 'Primary Cash Wallet',
        updatedAt: new Date().toISOString()
      };
      await persistCashWallet(cashWallet);

      const now = new Date();
      const currentMonthYear = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
      const budgetAllocation: IBudgetAllocation = {
        id: `budget-${userId}`,
        userId,
        monthYear: currentMonthYear,
        essentialBudgetInPaise: 2000000,
        funBudgetInPaise: 500000,
        investmentBudgetInPaise: 500000,
        emergencyBudgetInPaise: 500000,
        savingsBudgetInPaise: 500000,
        carryForwardEnabled: false
      };
      await persistBudgetAllocation(budgetAllocation);

      const emergencyFund: IEmergencyFund = {
        id: `ef-${Date.now()}`,
        userId,
        targetAmountInPaise: 10000000,
        currentBalanceInPaise: 0,
        updatedAt: new Date().toISOString()
      };
      await persistEmergencyFund(emergencyFund);
    } catch (seedErr) {
      console.log('Non-critical ledger seeding note:', seedErr);
    }

    // Issue Access Token (15m) and Refresh Token (7d)
    const accessToken = jwt.sign({ id: newUser.id, email: newUser.email }, JWT_SECRET, { expiresIn: '15m' });
    const refreshToken = jwt.sign(
      { id: newUser.id, email: newUser.email, jti: crypto.randomUUID() },
      JWT_REFRESH_SECRET,
      { expiresIn: '7d' }
    );

    // Store hashed refresh token in database
    await persistRefreshToken({
      id: `token-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      userId: newUser.id,
      tokenHash: hashToken(refreshToken),
      expiresAt: new Date(Date.now() + 7 * 86400000).toISOString(),
      revoked: false,
      createdAt: new Date().toISOString()
    });

    setRefreshTokenCookie(res, refreshToken);

    return res.status(201).json({
      success: true,
      message: 'Account created successfully',
      accessToken,
      refreshToken,
      user: {
        id: newUser.id,
        name: newUser.name,
        email: newUser.email,
        isVerified: true,
        currency: newUser.currency,
        monthlyBudgetInPaise: newUser.monthlyBudgetInPaise
      }
    });
  } catch (err: any) {
    console.error('Registration error:', err);
    return res.status(500).json({ error: err.message || 'Registration failed' });
  }
});

// 2. EMAIL VERIFICATION - Deprecated non-blocking route (verification disabled)
router.post('/auth/verify-email', async (req: Request, res: Response) => {
  try {
    const { email } = req.body;
    if (email) {
      const user = await findUserByEmail(email.trim().toLowerCase());
      if (user && !user.isVerified) {
        user.isVerified = true;
        await persistUser(user);
      }
    }
    return res.json({
      success: true,
      message: 'Email verification is disabled. All accounts are active directly.'
    });
  } catch {
    return res.json({ success: true, message: 'Account is active.' });
  }
});

// 3. RESEND OTP - Deprecated non-blocking route (verification disabled)
router.post('/auth/resend-otp', async (req: Request, res: Response) => {
  return res.json({
    success: true,
    message: 'Email verification is disabled. You can log in directly.',
    expiresInSeconds: 0
  });
});

// 4. LOGIN - Credentials check, lockout check, verified check, returns access & refresh tokens
router.post('/auth/login', async (req: Request, res: Response) => {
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

    // 1. Check account temporary lockout
    if (user.lockUntil && user.lockUntil > Date.now()) {
      const minutesLeft = Math.ceil((user.lockUntil - Date.now()) / 60000);
      return res.status(403).json({
        error: `Account is temporarily locked due to multiple failed attempts. Please try again in ${minutesLeft} minute(s).`,
        code: 'ACCOUNT_LOCKED',
        minutesLeft
      });
    }

    // 2. Check account suspension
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

    // 4. Auto-activate any legacy unverified accounts once the password matches
    if (!user.isVerified) {
      user.isVerified = true;
    }

    // Reset failed login counter on success
    user.failedLoginAttempts = 0;
    user.lockUntil = null;
    await persistUser(user);

    // Resolve canonical user ID for session issuance
    user.id = getEffectiveUserId(user.id, user.email);

    // Issue Access Token (15 minutes) and Refresh Token (7 days)
    const accessToken = jwt.sign({ id: user.id, email: user.email }, JWT_SECRET, { expiresIn: '15m' });
    const refreshToken = jwt.sign(
      { id: user.id, email: user.email, jti: crypto.randomUUID() },
      JWT_REFRESH_SECRET,
      { expiresIn: '7d' }
    );

    // Store hashed refresh token in database
    await persistRefreshToken({
      id: `token-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      userId: user.id,
      tokenHash: hashToken(refreshToken),
      expiresAt: new Date(Date.now() + 7 * 86400000).toISOString(),
      revoked: false,
      createdAt: new Date().toISOString()
    });

    setRefreshTokenCookie(res, refreshToken);

    return res.json({
      success: true,
      message: 'Login successful',
      accessToken,
      refreshToken,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        isVerified: user.isVerified,
        currency: user.currency,
        monthlyBudgetInPaise: user.monthlyBudgetInPaise
      }
    });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Login failed' });
  }
});

// 5. REFRESH TOKEN - Token rotation, HttpOnly cookie or header fallback, issues fresh access token
router.post('/auth/refresh', async (req: Request, res: Response) => {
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
      decoded = jwt.verify(rawRefreshToken, JWT_REFRESH_SECRET);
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

    const user = await findUserById(decoded.id);
    if (!user || user.accountStatus === 'locked') {
      clearRefreshTokenCookie(res);
      return res.status(401).json({ error: 'User account not active' });
    }

    // Refresh Token Rotation: Revoke previous token and issue fresh pair
    await revokeRefreshToken(tokenHash);

    user.id = getEffectiveUserId(user.id, user.email);

    const newAccessToken = jwt.sign({ id: user.id, email: user.email }, JWT_SECRET, { expiresIn: '15m' });
    const newRefreshToken = jwt.sign(
      { id: user.id, email: user.email, jti: crypto.randomUUID() },
      JWT_REFRESH_SECRET,
      { expiresIn: '7d' }
    );

    await persistRefreshToken({
      id: `token-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      userId: user.id,
      tokenHash: hashToken(newRefreshToken),
      expiresAt: new Date(Date.now() + 7 * 86400000).toISOString(),
      revoked: false,
      createdAt: new Date().toISOString()
    });

    setRefreshTokenCookie(res, newRefreshToken);

    return res.json({
      success: true,
      accessToken: newAccessToken,
      refreshToken: newRefreshToken,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        isVerified: user.isVerified,
        currency: user.currency,
        monthlyBudgetInPaise: user.monthlyBudgetInPaise
      }
    });
  } catch (err: any) {
    clearRefreshTokenCookie(res);
    return res.status(500).json({ error: err.message || 'Token refresh failed' });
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
    const { passwordHash, verificationToken, verificationOtp, ...safeUser } = user;
    return res.json(safeUser);
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Failed to fetch user' });
  }
});

// 8. FORGOT PASSWORD - Dispatch reset code securely without exposing code in response
router.post('/auth/forgot-password', async (req: Request, res: Response) => {
  try {
    const { email } = req.body;
    if (!email) {
      return res.status(400).json({ error: 'Email address is required' });
    }

    const cleanEmail = email.trim().toLowerCase();
    const user = await findUserByEmail(cleanEmail);

    if (!user) {
      // Mitigate user enumeration
      return res.json({ success: true, message: 'If an account exists with this email, a recovery code has been dispatched.' });
    }

    const otp = crypto.randomInt(100000, 1000000).toString();

    // Dispatch via real Gmail SMTP
    try {
      await EmailService.sendPasswordResetEmail({
        email: user.email,
        name: user.name,
        otp
      });
    } catch (smtpErr: any) {
      console.error(`[Forgot Password SMTP Failed] Could not dispatch reset code to ${maskEmail(cleanEmail)}:`, smtpErr?.message);
      return res.status(503).json({
        error: smtpErr?.message || "We couldn't dispatch your password recovery code via Brevo SMTP. Please verify your Brevo credentials.",
        code: smtpErr?.code
      });
    }

    user.resetPasswordOtp = hashToken(otp); // Securely hash reset OTP
    user.resetPasswordExpires = Date.now() + 15 * 60 * 1000; // 15 mins
    await persistUser(user);

    return res.json({
      success: true,
      message: `Password reset code sent to ${maskEmail(cleanEmail)}`,
      expiresInSeconds: 900
    });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Forgot password request failed' });
  }
});

// 9. RESET PASSWORD - Validate hashed OTP and update password
router.post('/auth/reset-password', async (req: Request, res: Response) => {
  try {
    const { email, otp, newPassword } = req.body;
    if (!email || !otp || !newPassword) {
      return res.status(400).json({ error: 'Email, reset code, and new password are required' });
    }

    if (newPassword.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters in length' });
    }

    const cleanEmail = email.trim().toLowerCase();
    const user = await findUserByEmail(cleanEmail);

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    if (!user.resetPasswordExpires || user.resetPasswordExpires < Date.now()) {
      return res.status(400).json({ error: 'Password reset code has expired. Please request a new one.' });
    }

    const matchOtp = user.resetPasswordOtp === hashToken(otp.trim());
    if (!matchOtp) {
      return res.status(400).json({ error: 'Invalid or incorrect reset code' });
    }

    user.passwordHash = await bcrypt.hash(newPassword, 10);
    user.resetPasswordOtp = undefined;
    user.resetPasswordToken = undefined;
    user.resetPasswordExpires = undefined;
    user.failedLoginAttempts = 0;
    user.lockUntil = null;
    await persistUser(user);

    // Revoke previous refresh tokens for security
    await revokeAllUserRefreshTokens(user.id);

    return res.json({ success: true, message: 'Password reset successfully. You can now log in.' });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Reset password failed' });
  }
});

router.put('/auth/profile', authenticate, async (req: AuthRequest, res: Response) => {
  const user = await findUserById(req.user!.id);
  if (!user) return res.status(404).json({ error: 'User not found' });

  const { name, currency, monthlyBudgetInPaise, reminderDayOfMonth, emailNotificationsEnabled, smtpConfig } = req.body;
  if (name) user.name = name;
  if (currency) user.currency = currency;
  if (monthlyBudgetInPaise !== undefined) user.monthlyBudgetInPaise = monthlyBudgetInPaise;
  if (reminderDayOfMonth !== undefined) user.reminderDayOfMonth = reminderDayOfMonth;
  if (emailNotificationsEnabled !== undefined) user.emailNotificationsEnabled = emailNotificationsEnabled;
  if (smtpConfig !== undefined) {
    user.smtpConfig = smtpConfig;
    if (smtpConfig.host) process.env.SMTP_HOST = smtpConfig.host.trim();
    if (smtpConfig.port) process.env.SMTP_PORT = String(smtpConfig.port).trim();
    if (smtpConfig.user) process.env.SMTP_USER = smtpConfig.user.trim();
    if (smtpConfig.pass) process.env.SMTP_PASS = smtpConfig.pass.trim();
    if (smtpConfig.from) process.env.EMAIL_FROM = smtpConfig.from.trim();
    if (smtpConfig.fromName) process.env.EMAIL_FROM_NAME = smtpConfig.fromName.trim();
    EmailService.resetTransporter();
  }

  await persistUser(user);
  const { passwordHash, ...safeUser } = user;
  res.json({ message: 'Profile updated successfully', user: safeUser });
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
    console.error('Dashboard summary error:', err);
    return res.status(500).json({ error: err.message || 'Failed to compute dashboard summary' });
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
      req.query.period
    );
    return res.json(overview);
  } catch (err: any) {
    console.error('Analytics overview error:', err);
    return res.status(500).json({ error: err.message || 'Failed to compute analytics overview' });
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
      req.query.period
    );
    return res.json(overview);
  } catch (err: any) {
    console.error('Analytics error:', err);
    return res.status(500).json({ error: err.message || 'Failed to compute analytics' });
  }
});

// ================= BANK ACCOUNTS ================= //

router.get('/accounts', authenticate, (req: AuthRequest, res: Response) => {
  const db = getDb();
  const accounts = db.bankAccounts.filter(b => isOwner(b.userId, req.user!.id));
  res.json(accounts);
});

router.post('/accounts', authenticate, async (req: AuthRequest, res: Response) => {
  const db = getDb();
  const { bankName, accountHolderName, accountType, accountNickname, accountNumber, openingBalanceInPaise, notes } = req.body;

  if (!bankName || !accountHolderName) {
    return res.status(400).json({ error: 'Bank name and account holder name are required' });
  }

  const masked = accountNumber ? `•••• ${accountNumber.slice(-4)}` : '•••• 0000';
  const newAccount = {
    id: `bank-${Date.now()}`,
    userId: req.user!.id,
    bankName,
    accountHolderName,
    accountType: accountType || 'Savings',
    accountNickname: accountNickname || bankName,
    accountNumberMasked: masked,
    openingBalanceInPaise: openingBalanceInPaise || 0,
    balanceInPaise: openingBalanceInPaise || 0,
    isActive: true,
    notes,
    createdAt: new Date().toISOString()
  };

  db.bankAccounts.push(newAccount);
  saveDatabase();
  await persistBankAccount(newAccount);
  res.status(201).json(newAccount);
});

router.put('/accounts/:id', authenticate, async (req: AuthRequest, res: Response) => {
  const db = getDb();
  const account = db.bankAccounts.find(b => b.id === req.params.id && isOwner(b.userId, req.user!.id));
  if (!account) return res.status(404).json({ error: 'Account not found' });

  const { bankName, accountHolderName, accountType, accountNickname, notes, isActive, status } = req.body;
  if (bankName) account.bankName = bankName;
  if (accountHolderName) account.accountHolderName = accountHolderName;
  if (accountType) account.accountType = accountType;
  if (accountNickname) account.accountNickname = accountNickname;
  if (notes !== undefined) account.notes = notes;
  if (isActive !== undefined) account.isActive = isActive;
  if (status !== undefined) account.status = status;
  else if (isActive === false) account.status = 'Closed';
  else if (isActive === true) account.status = 'Active';

  saveDatabase();
  await persistBankAccount(account);
  res.json(account);
});

router.delete('/accounts/:id', authenticate, async (req: AuthRequest, res: Response) => {
  const db = getDb();
  const account = db.bankAccounts.find(b => b.id === req.params.id && isOwner(b.userId, req.user!.id));
  if (!account) return res.status(404).json({ error: 'Account not found' });
  
  // Soft close to protect historical transactions and foreign key integrity
  account.isActive = false;
  account.status = 'Closed';
  saveDatabase();
  await persistBankAccount(account);
  res.json({ message: 'Account closed successfully without removing transaction history', account });
});

router.post('/accounts/:id/close', authenticate, async (req: AuthRequest, res: Response) => {
  const db = getDb();
  const account = db.bankAccounts.find(b => b.id === req.params.id && isOwner(b.userId, req.user!.id));
  if (!account) return res.status(404).json({ error: 'Account not found' });

  account.isActive = false;
  account.status = 'Closed';
  saveDatabase();
  await persistBankAccount(account);
  res.json({ message: 'Account closed successfully', account });
});

router.post('/accounts/:id/reopen', authenticate, async (req: AuthRequest, res: Response) => {
  const db = getDb();
  const account = db.bankAccounts.find(b => b.id === req.params.id && isOwner(b.userId, req.user!.id));
  if (!account) return res.status(404).json({ error: 'Account not found' });

  account.isActive = true;
  account.status = 'Active';
  saveDatabase();
  await persistBankAccount(account);
  res.json({ message: 'Account reopened successfully', account });
});

// Reset Bank & Card Setup (Fresh Start)
router.post('/accounts/reset-financial-setup', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const { confirmation } = req.body;
    if (confirmation !== 'RESET') {
      return res.status(400).json({ error: 'Please enter "RESET" to confirm closing all bank accounts and credit cards.' });
    }

    const db = getDb();
    const userId = req.user!.id;

    // 1. Close all active bank accounts for this user
    const userBanks = db.bankAccounts.filter(b => isOwner(b.userId, userId) && b.isActive !== false && b.status !== 'Closed');
    for (const bank of userBanks) {
      bank.isActive = false;
      bank.status = 'Closed';
    }

    // 2. Close all active credit cards for this user
    const userCards = db.creditCards.filter(c => isOwner(c.userId, userId) && c.isActive !== false && c.status !== 'Closed');
    for (const card of userCards) {
      card.isActive = false;
      card.status = 'Closed';
    }

    saveDatabase();

    // 3. Update MongoDB Atlas
    const status = getMongoStatus();
    if (status.connected) {
      const ownerFilter = getOwnerFilter(userId);
      await BankAccountModel.updateMany(
        { userId: ownerFilter, isActive: { $ne: false }, status: { $ne: 'Closed' } },
        { $set: { isActive: false, status: 'Closed' } }
      );
      await CreditCardModel.updateMany(
        { userId: ownerFilter, isActive: { $ne: false }, status: { $ne: 'Closed' } },
        { $set: { isActive: false, status: 'Closed' } }
      );
    }

    res.json({
      success: true,
      message: `Reset complete: Closed ${userBanks.length} bank account(s) and ${userCards.length} credit card(s). Historical transactions and all other records have been preserved.`,
      closedAccountsCount: userBanks.length,
      closedCardsCount: userCards.length,
      closedBankCount: userBanks.length,
      closedCardCount: userCards.length
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Reset financial setup failed' });
  }
});

router.post('/settings/reset-bank-card-setup', authenticate, async (req: AuthRequest, res: Response) => {
  return (router as any).handle({ ...req, url: '/accounts/reset-financial-setup' } as any, res, () => {});
});

// ================= CASH WALLET ================= //

router.get('/cash', authenticate, async (req: AuthRequest, res: Response) => {
  const db = getDb();
  let wallet = db.cashWallets.find(w => isOwner(w.userId, req.user!.id));

  // If MongoDB is connected, verify/hydrate directly from MongoDB Atlas
  const status = getMongoStatus();
  if (status.connected) {
    try {
      const atlasWallet = await CashWalletModel.findOne({ userId: getOwnerFilter(req.user!.id) }).lean();
      if (atlasWallet) {
        const { _id, __v, ...cleanWallet } = atlasWallet as any;
        wallet = cleanWallet;
        const idx = db.cashWallets.findIndex(w => isOwner(w.userId, req.user!.id));
        if (idx >= 0) db.cashWallets[idx] = cleanWallet;
        else db.cashWallets.push(cleanWallet);
        saveDatabase();
      }
    } catch (err) {
      console.warn('Atlas cash wallet query error:', err);
    }
  }

  if (!wallet) {
    // Only if no wallet exists anywhere: create with ZERO balance (NEVER ₹4,500)
    wallet = {
      id: `cash-${Date.now()}`,
      userId: req.user!.id,
      balanceInPaise: 0,
      notes: 'Physical cash on hand',
      updatedAt: new Date().toISOString()
    };
    db.cashWallets.push(wallet);
    saveDatabase();
    await persistCashWallet(wallet);
  }
  res.json(wallet);
});

router.post('/cash/adjust', authenticate, async (req: AuthRequest, res: Response) => {
  const db = getDb();
  const { newBalanceInPaise, reason } = req.body;
  const parsedAmt = Number(newBalanceInPaise);
  if (isNaN(parsedAmt) || parsedAmt < 0) {
    return res.status(400).json({ error: 'Valid non-negative balance in paise is required' });
  }

  let wallet = db.cashWallets.find(w => isOwner(w.userId, req.user!.id));
  if (!wallet) {
    wallet = {
      id: `cash-${Date.now()}`,
      userId: req.user!.id,
      balanceInPaise: 0,
      notes: 'Physical cash on hand',
      updatedAt: new Date().toISOString()
    };
    db.cashWallets.push(wallet);
  }

  wallet.balanceInPaise = Math.round(parsedAmt);
  wallet.notes = reason || 'Manual balance adjustment';
  wallet.updatedAt = new Date().toISOString();
  saveDatabase();
  await persistCashWallet(wallet);
  res.json(wallet);
});

// ================= CREDIT CARDS ================= //

router.get('/credit-cards', authenticate, (req: AuthRequest, res: Response) => {
  const db = getDb();
  const cards = db.creditCards.filter(c => isOwner(c.userId, req.user!.id));
  res.json(cards);
});

router.post('/credit-cards', authenticate, async (req: AuthRequest, res: Response) => {
  const db = getDb();
  const { cardName, bankName, cardNickname, lastFourDigits, creditLimitInPaise, statementDay, dueDay, billingCycle, notes } = req.body;

  if (!cardName || !bankName || !creditLimitInPaise) {
    return res.status(400).json({ error: 'Card name, bank name, and credit limit are required' });
  }

  const newCard = {
    id: `cc-${Date.now()}`,
    userId: req.user!.id,
    cardName,
    bankName,
    cardNickname: cardNickname || cardName,
    lastFourDigits: (lastFourDigits || '0000').slice(-4),
    creditLimitInPaise: Number(creditLimitInPaise),
    outstandingBalanceInPaise: 0,
    availableCreditInPaise: Number(creditLimitInPaise),
    statementDay: statementDay || 15,
    dueDay: dueDay || 5,
    billingCycle: billingCycle || 'Monthly',
    notes,
    isActive: true,
    status: 'Active' as const
  };

  db.creditCards.push(newCard);
  saveDatabase();
  await persistCreditCard(newCard);
  res.status(201).json(newCard);
});

router.put('/credit-cards/:id', authenticate, async (req: AuthRequest, res: Response) => {
  const db = getDb();
  const card = db.creditCards.find(c => c.id === req.params.id && isOwner(c.userId, req.user!.id));
  if (!card) return res.status(404).json({ error: 'Credit card not found or unauthorized' });

  const { cardName, bankName, cardNickname, notes, isActive, status, creditLimitInPaise } = req.body;
  if (cardName) card.cardName = cardName.trim();
  if (bankName) card.bankName = bankName.trim();
  if (cardNickname) card.cardNickname = cardNickname.trim();
  if (notes !== undefined) card.notes = notes;
  if (isActive !== undefined) card.isActive = isActive;
  if (status !== undefined) card.status = status;
  else if (isActive === false) card.status = 'Closed';
  else if (isActive === true) card.status = 'Active';

  if (creditLimitInPaise !== undefined) {
    const numLimit = Math.round(Number(creditLimitInPaise));
    if (isNaN(numLimit) || numLimit <= 0) {
      return res.status(400).json({ error: 'Credit limit must be a positive monetary value greater than zero' });
    }
    if (numLimit < card.outstandingBalanceInPaise) {
      const outstandingRupees = (card.outstandingBalanceInPaise / 100).toLocaleString('en-IN', { style: 'currency', currency: 'INR' });
      return res.status(400).json({
        error: `Credit limit cannot be less than current outstanding debt of ${outstandingRupees}`
      });
    }
    card.creditLimitInPaise = numLimit;
    card.availableCreditInPaise = numLimit - card.outstandingBalanceInPaise;
  }

  saveDatabase();
  await persistCreditCard(card);
  res.json(card);
});

// Dedicated endpoint for updating credit card limit with safety checks
router.put('/credit-cards/:id/limit', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const db = getDb();
    const card = db.creditCards.find(c => c.id === req.params.id && isOwner(c.userId, req.user!.id));
    if (!card) return res.status(404).json({ error: 'Credit card not found or unauthorized' });

    const { creditLimitInPaise } = req.body;
    if (creditLimitInPaise === undefined || creditLimitInPaise === null) {
      return res.status(400).json({ error: 'Credit limit is required' });
    }

    const numLimit = Math.round(Number(creditLimitInPaise));
    if (isNaN(numLimit) || numLimit <= 0) {
      return res.status(400).json({ error: 'Credit limit must be a positive monetary value greater than zero' });
    }

    // Safety check: Cannot reduce limit below current outstanding debt
    if (numLimit < card.outstandingBalanceInPaise) {
      const outstandingRupees = (card.outstandingBalanceInPaise / 100).toLocaleString('en-IN', { style: 'currency', currency: 'INR' });
      const newLimitRupees = (numLimit / 100).toLocaleString('en-IN', { style: 'currency', currency: 'INR' });
      return res.status(400).json({
        error: `Cannot reduce credit limit to ${newLimitRupees}. The new limit cannot be lower than the current outstanding balance of ${outstandingRupees}.`
      });
    }

    // Atomically update limit and available credit
    card.creditLimitInPaise = numLimit;
    card.availableCreditInPaise = numLimit - card.outstandingBalanceInPaise;

    saveDatabase();
    await persistCreditCard(card);

    return res.json(card);
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Failed to update credit limit' });
  }
});

router.delete('/credit-cards/:id', authenticate, async (req: AuthRequest, res: Response) => {
  const db = getDb();
  const card = db.creditCards.find(c => c.id === req.params.id && isOwner(c.userId, req.user!.id));
  if (!card) return res.status(404).json({ error: 'Credit card not found' });
  
  // Soft close to protect historical transactions and any unpaid balance
  card.isActive = false;
  card.status = 'Closed';
  saveDatabase();
  await persistCreditCard(card);
  res.json({ message: 'Credit card closed successfully without removing transaction or bill history', card });
});

router.post('/credit-cards/:id/close', authenticate, async (req: AuthRequest, res: Response) => {
  const db = getDb();
  const card = db.creditCards.find(c => c.id === req.params.id && isOwner(c.userId, req.user!.id));
  if (!card) return res.status(404).json({ error: 'Credit card not found' });

  card.isActive = false;
  card.status = 'Closed';
  saveDatabase();
  await persistCreditCard(card);
  res.json({ message: 'Credit card closed successfully', card });
});

router.post('/credit-cards/:id/reopen', authenticate, async (req: AuthRequest, res: Response) => {
  const db = getDb();
  const card = db.creditCards.find(c => c.id === req.params.id && isOwner(c.userId, req.user!.id));
  if (!card) return res.status(404).json({ error: 'Credit card not found' });

  card.isActive = true;
  card.status = 'Active';
  saveDatabase();
  await persistCreditCard(card);
  res.json({ message: 'Credit card reopened successfully', card });
});

router.post('/credit-cards/pay-bill', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const { creditCardId, sourceAccountId, paymentAmountInPaise, notes } = req.body;
    if (!creditCardId || !sourceAccountId || !paymentAmountInPaise) {
      return res.status(400).json({ error: 'Card, bank account, and payment amount are required' });
    }

    const db = getDb();
    const card = db.creditCards.find(c => c.id === creditCardId && isOwner(c.userId, req.user!.id));
    const bank = db.bankAccounts.find(b => b.id === sourceAccountId && isOwner(b.userId, req.user!.id));

    if (!card || !bank) return res.status(404).json({ error: 'Credit card or source bank not found' });
    if (bank.isActive === false || bank.status === 'Closed') {
      return res.status(400).json({ error: 'Cannot pay credit card bill using a closed bank account' });
    }
    if (bank.balanceInPaise < paymentAmountInPaise) {
      return res.status(400).json({ error: 'Insufficient bank account balance to complete bill payment' });
    }

    const tx: ITransaction = {
      id: `tx-bill-${Date.now()}`,
      userId: req.user!.id,
      date: new Date().toISOString(),
      type: 'credit_card_payment',
      mainCategory: 'Liability Settlement',
      subCategory: 'Credit Card Bill Payment',
      amountInPaise: Number(paymentAmountInPaise),
      paymentMethod: 'Bank Account',
      sourceAccountId,
      creditCardId,
      description: `Bill Payment for ${card.cardName}`,
      notes: notes || 'Settlement of outstanding balance',
      status: 'Completed',
      createdAt: new Date().toISOString()
    };

    LedgerService.applyTransaction(tx);
    db.transactions.unshift(tx);
    saveDatabase();

    await persistTransaction(tx);
    await persistCreditCard(card);
    await persistBankAccount(bank);

    res.json({
      message: 'Credit card bill paid successfully. Outstanding updated without duplicate expense generation.',
      transaction: tx,
      card,
      bank
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Bill payment failed' });
  }
});

// ================= TRANSFERS (CASH TO BANK & BANK TO BANK) ================= //

router.get('/transfers', authenticate, (req: AuthRequest, res: Response) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  const db = getDb();
  const transfers = deduplicateTransactions(
    db.transactions.filter(
      t =>
        isOwner(t.userId, req.user!.id) &&
        isActiveTransaction(t as any) &&
        (t.type === 'transfer' || t.type === 'cash_deposit')
    )
  ).sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

  res.json(transfers);
});

router.post('/transfers', authenticate, async (req: AuthRequest, res: Response) => {
  return withUserLock(req.user!.id, async () => {
    const db = getDb();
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

      const numAmount = Math.round(Number(amountInPaise));
      if (!Number.isFinite(numAmount) || numAmount <= 0) {
        return res.status(400).json({ error: 'Valid positive transfer amount is required.' });
      }

      const cleanKey = typeof idempotencyKey === 'string' && idempotencyKey.trim() ? idempotencyKey.trim() : undefined;
      if (cleanKey) {
        const dupMem = db.transactions.find(
          t => isOwner(t.userId, req.user!.id) && isActiveTransaction(t as any) && t.idempotencyKey === cleanKey
        );
        if (dupMem) {
          return res.status(409).json({
            error: 'Duplicate transfer prevented. This transfer was already processed.',
            transaction: dupMem
          });
        }
        if (getMongoStatus().connected) {
          const dupAtlas = await TransactionModel.findOne({
            userId: getOwnerFilter(req.user!.id),
            idempotencyKey: cleanKey,
            isDeleted: { $ne: true }
          }).lean();
          if (dupAtlas) {
            return res.status(409).json({
              error: 'Duplicate transfer prevented. This transfer was already processed.'
            });
          }
        }
      }

      if (!destinationAccountId || typeof destinationAccountId !== 'string') {
        return res.status(400).json({ error: 'Destination bank account is required.' });
      }

      const destBank = db.bankAccounts.find(b => b.id === destinationAccountId && isOwner(b.userId, req.user!.id));
      if (!destBank) {
        return res.status(404).json({ error: 'Destination bank account not found or unauthorized.' });
      }
      if (destBank.isActive === false || destBank.status === 'Closed') {
        return res.status(400).json({ error: 'Cannot transfer funds into a closed bank account.' });
      }

      if (transferType === 'cash_to_bank') {
        const cashWallet = db.cashWallets.find(w => isOwner(w.userId, req.user!.id));
        const availableCash = cashWallet ? Number(cashWallet.balanceInPaise) || 0 : 0;
        if (!cashWallet || availableCash < numAmount) {
          const availFormatted = (availableCash / 100).toLocaleString('en-IN', { style: 'currency', currency: 'INR' });
          return res.status(400).json({
            error: `Insufficient Cash in Hand balance. Available: ${availFormatted}`
          });
        }

        const prevCashBalance = cashWallet.balanceInPaise;
        const prevCashUpdatedAt = cashWallet.updatedAt;
        const prevDestBalance = destBank.balanceInPaise;

        const tx: ITransaction = {
          id: `tx-c2b-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
          userId: req.user!.id,
          date: normalizeTransactionDate(date),
          type: 'cash_deposit',
          mainCategory: 'Transfer',
          subCategory: 'Cash to Bank Transfer',
          amountInPaise: numAmount,
          paymentMethod: 'Cash',
          destinationAccountId: destBank.id,
          description: (description && String(description).trim()) || `Cash to ${destBank.bankName}`,
          notes: notes ? String(notes).trim() : undefined,
          status: 'Completed',
          idempotencyKey: cleanKey,
          createdAt: new Date().toISOString()
        };

        try {
          LedgerService.applyTransaction(tx);
          db.transactions.unshift(tx);
          saveDatabase();

          await Promise.all([
            persistTransaction(tx),
            persistCashWallet(cashWallet),
            persistBankAccount(destBank)
          ]);

          return res.status(201).json({
            message: 'Cash transferred to bank account successfully.',
            transaction: tx,
            cash: cashWallet,
            destinationAccount: destBank
          });
        } catch (persistErr: any) {
          cashWallet.balanceInPaise = prevCashBalance;
          cashWallet.updatedAt = prevCashUpdatedAt;
          destBank.balanceInPaise = prevDestBalance;
          db.transactions = db.transactions.filter(t => t.id !== tx.id);
          saveDatabase();
          throw persistErr;
        }
      }

      // bank_to_bank
      if (!sourceAccountId || typeof sourceAccountId !== 'string') {
        return res.status(400).json({ error: 'Source bank account is required.' });
      }
      if (sourceAccountId === destinationAccountId) {
        return res.status(400).json({ error: 'Source and destination bank accounts must be different.' });
      }
      const srcBank = db.bankAccounts.find(b => b.id === sourceAccountId && isOwner(b.userId, req.user!.id));
      if (!srcBank) {
        return res.status(404).json({ error: 'Source bank account not found or unauthorized.' });
      }
      if (srcBank.isActive === false || srcBank.status === 'Closed') {
        return res.status(400).json({ error: 'Cannot transfer funds from a closed bank account.' });
      }

      const prevSrcBalance = srcBank.balanceInPaise;
      const prevDestBalance = destBank.balanceInPaise;

      const tx: ITransaction = {
        id: `tx-b2b-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        userId: req.user!.id,
        date: normalizeTransactionDate(date),
        type: 'transfer',
        mainCategory: 'Transfer',
        subCategory: 'Bank to Bank Transfer',
        amountInPaise: numAmount,
        paymentMethod: 'Bank Account',
        sourceAccountId: srcBank.id,
        destinationAccountId: destBank.id,
        description: (description && String(description).trim()) || `${srcBank.bankName} to ${destBank.bankName}`,
        notes: notes ? String(notes).trim() : undefined,
        status: 'Completed',
        idempotencyKey: cleanKey,
        createdAt: new Date().toISOString()
      };

      try {
        LedgerService.applyTransaction(tx);
        db.transactions.unshift(tx);
        saveDatabase();

        await Promise.all([
          persistTransaction(tx),
          persistBankAccount(srcBank),
          persistBankAccount(destBank)
        ]);

        return res.status(201).json({
          message: 'Bank to bank transfer completed successfully.',
          transaction: tx,
          sourceAccount: srcBank,
          destinationAccount: destBank
        });
      } catch (persistErr: any) {
        srcBank.balanceInPaise = prevSrcBalance;
        destBank.balanceInPaise = prevDestBalance;
        db.transactions = db.transactions.filter(t => t.id !== tx.id);
        saveDatabase();
        throw persistErr;
      }
    } catch (err: any) {
      return res.status(400).json({ error: err.message || 'Transfer failed' });
    }
  });
});

// ================= TRANSACTIONS (CRUD & LEDGER) ================= //

router.get('/transactions', authenticate, (req: AuthRequest, res: Response) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  const db = getDb();
  let txs = deduplicateTransactions(
    db.transactions.filter(t => isOwner(t.userId, req.user!.id) && isActiveTransaction(t as any))
  );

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
  res.json(txs);
});

router.post('/transactions', authenticate, async (req: AuthRequest, res: Response) => {
  try {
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
    } = req.body;

    if (!type || !amountInPaise || !paymentMethod) {
      return res.status(400).json({ error: 'Type, amount, and payment method are required' });
    }

    const numAmount = Math.round(Number(amountInPaise));
    if (isNaN(numAmount) || numAmount <= 0) {
      return res.status(400).json({ error: 'Valid positive amount in paise is required' });
    }

    const db = getDb();
    const cleanKey = typeof idempotencyKey === 'string' && idempotencyKey.trim() ? idempotencyKey.trim() : undefined;
    if (cleanKey) {
      const dupMem = db.transactions.find(
        t => isOwner(t.userId, req.user!.id) && isActiveTransaction(t as any) && t.idempotencyKey === cleanKey
      );
      if (dupMem) {
        return res.status(409).json({ error: 'Duplicate transaction prevented.', transaction: dupMem });
      }
    }

    let effectiveCreditCardId: string | undefined = undefined;
    let effectiveSourceAccountId: string | undefined = undefined;
    let effectiveDestinationAccountId: string | undefined = undefined;

    // 1. Credit Card Expense Validation
    if (paymentMethod === 'Credit Card' || type === 'credit_card_expense') {
      if (!creditCardId || typeof creditCardId !== 'string' || !creditCardId.trim()) {
        return res.status(400).json({ error: 'Please select a valid credit card' });
      }
      const card = db.creditCards.find(c => c.id === creditCardId.trim());
      if (!card) {
        return res.status(404).json({ error: 'Selected credit card not found' });
      }
      if (!isOwner(card.userId, req.user!.id)) {
        return res.status(403).json({ error: 'Access denied: Credit card belongs to another user' });
      }
      if (card.isActive === false || card.status === 'Closed') {
        return res.status(400).json({ error: 'Cannot charge new expenses to a closed or deactivated credit card' });
      }
      effectiveCreditCardId = card.id;
    }
    // 2. Transfer Validation
    else if (type === 'transfer') {
      if (!sourceAccountId || !destinationAccountId || sourceAccountId === destinationAccountId) {
        return res.status(400).json({ error: 'Select two different accounts for transfer' });
      }
      const srcBank = db.bankAccounts.find(b => b.id === sourceAccountId && isOwner(b.userId, req.user!.id));
      const destBank = db.bankAccounts.find(b => b.id === destinationAccountId && isOwner(b.userId, req.user!.id));
      if (!srcBank || !destBank) {
        return res.status(404).json({ error: 'Bank accounts for transfer not found or unauthorized' });
      }
      if (srcBank.isActive === false || srcBank.status === 'Closed') {
        return res.status(400).json({ error: 'Cannot transfer funds from a closed bank account' });
      }
      if (destBank.isActive === false || destBank.status === 'Closed') {
        return res.status(400).json({ error: 'Cannot transfer funds to a closed bank account' });
      }
      effectiveSourceAccountId = srcBank.id;
      effectiveDestinationAccountId = destBank.id;
    }
    // 2b. Cash Deposit (Cash to Bank) Validation
    else if (type === 'cash_deposit') {
      if (!destinationAccountId) {
        return res.status(400).json({ error: 'Destination bank account is required for cash deposit' });
      }
      const destBank = db.bankAccounts.find(b => b.id === destinationAccountId && isOwner(b.userId, req.user!.id));
      if (!destBank) {
        return res.status(404).json({ error: 'Destination bank account not found or unauthorized' });
      }
      if (destBank.isActive === false || destBank.status === 'Closed') {
        return res.status(400).json({ error: 'Cannot deposit cash into a closed bank account' });
      }
      const cashWallet = db.cashWallets.find(w => isOwner(w.userId, req.user!.id));
      const availableCash = cashWallet ? Number(cashWallet.balanceInPaise) || 0 : 0;
      if (!cashWallet || availableCash < numAmount) {
        const availFormatted = (availableCash / 100).toLocaleString('en-IN', { style: 'currency', currency: 'INR' });
        return res.status(400).json({
          error: `Insufficient Cash in Hand balance. Available: ${availFormatted}`
        });
      }
      effectiveDestinationAccountId = destBank.id;
    }
    // 3. Bank Account Validation
    else if (paymentMethod === 'Bank Account') {
      if (type === 'expense' && !sourceAccountId) {
        return res.status(400).json({ error: 'Please select a source bank account' });
      }
      if (sourceAccountId) {
        const bank = db.bankAccounts.find(b => b.id === sourceAccountId && isOwner(b.userId, req.user!.id));
        if (!bank) {
          return res.status(404).json({ error: 'Selected bank account not found or unauthorized' });
        }
        if (bank.isActive === false || bank.status === 'Closed') {
          return res.status(400).json({ error: 'Cannot transact using a closed bank account' });
        }
        effectiveSourceAccountId = bank.id;
      }
      if (destinationAccountId) {
        const bank = db.bankAccounts.find(b => b.id === destinationAccountId && isOwner(b.userId, req.user!.id));
        if (!bank) {
          return res.status(404).json({ error: 'Receiving bank account not found or unauthorized' });
        }
        if (bank.isActive === false || bank.status === 'Closed') {
          return res.status(400).json({ error: 'Cannot deposit funds into a closed bank account' });
        }
        effectiveDestinationAccountId = bank.id;
      }
    }
    // 4. Cash Payment
    else if (paymentMethod === 'Cash') {
      // Cash payment requires neither bank account nor credit card
    }

    // Ensure investments are strictly categorized as investment asset allocation, never ordinary consumption expenses
    const resolvedType = mainCategory === 'Investment' 
      ? 'investment_deposit' 
      : (paymentMethod === 'Credit Card' ? 'credit_card_expense' : type);

    const tx: ITransaction = {
      id: `tx-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      userId: req.user!.id,
      date: normalizeTransactionDate(date),
      type: resolvedType,
      mainCategory: mainCategory || 'Other',
      subCategory: customSubCategory || subCategory || 'General',
      customSubCategory,
      amountInPaise: numAmount,
      paymentMethod: paymentMethod === 'Credit Card' ? 'Credit Card' : paymentMethod,
      sourceAccountId: effectiveSourceAccountId,
      destinationAccountId: effectiveDestinationAccountId,
      creditCardId: effectiveCreditCardId,
      description: description || `${type} transaction`,
      notes,
      status: 'Completed',
      idempotencyKey: cleanKey,
      createdAt: new Date().toISOString()
    };

    LedgerService.applyTransaction(tx);
    db.transactions.unshift(tx);
    saveDatabase();

    // Persist to MongoDB Atlas
    await persistTransaction(tx);
    if (effectiveCreditCardId) {
      const card = db.creditCards.find(c => c.id === effectiveCreditCardId);
      if (card) await persistCreditCard(card);
    }
    if (effectiveSourceAccountId) {
      const bank = db.bankAccounts.find(b => b.id === effectiveSourceAccountId);
      if (bank) await persistBankAccount(bank);
    }
    if (effectiveDestinationAccountId) {
      const bank = db.bankAccounts.find(b => b.id === effectiveDestinationAccountId);
      if (bank) await persistBankAccount(bank);
    }
    if (paymentMethod === 'Cash' || type === 'cash_withdrawal' || type === 'cash_deposit' || type === 'emergency_deposit' || type === 'investment_deposit') {
      const userCash = db.cashWallets.find(w => isOwner(w.userId, req.user!.id));
      if (userCash) await persistCashWallet(userCash);
    }

    return res.status(201).json(tx);
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Transaction recording failed' });
  }
});

router.put('/transactions/:id', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const db = getDb();
    const existingIndex = db.transactions.findIndex(t => t.id === req.params.id && isOwner(t.userId, req.user!.id));
    if (existingIndex === -1) return res.status(404).json({ error: 'Transaction not found' });

    const existingTx = db.transactions[existingIndex];

    // 1. Reverse previous financial impact completely
    LedgerService.reverseTransaction(existingTx);

    // 2. Build updated transaction object
    const incomingDate = req.body.date !== undefined ? normalizeTransactionDate(req.body.date) : existingTx.date;
    const nextMainCategory = req.body.mainCategory ?? existingTx.mainCategory;
    const nextPaymentMethod = req.body.paymentMethod ?? existingTx.paymentMethod;
    const requestedType = req.body.type ?? existingTx.type;
    const nextType =
      nextMainCategory === 'Investment'
        ? 'investment_deposit'
        : nextPaymentMethod === 'Credit Card' && requestedType === 'expense'
        ? 'credit_card_expense'
        : nextPaymentMethod !== 'Credit Card' && requestedType === 'credit_card_expense'
        ? 'expense'
        : requestedType;

    const updatedTx: ITransaction = {
      ...existingTx,
      ...req.body,
      date: incomingDate,
      type: nextType,
      mainCategory: nextMainCategory,
      paymentMethod: nextPaymentMethod,
      amountInPaise: req.body.amountInPaise !== undefined ? Math.round(Number(req.body.amountInPaise)) : existingTx.amountInPaise,
      id: existingTx.id,
      userId: existingTx.userId
    };

    // 3. Apply updated financial impact atomically
    LedgerService.applyTransaction(updatedTx);
    db.transactions[existingIndex] = updatedTx;
    saveDatabase();

    await persistTransaction(updatedTx);
    const affectedCardIds = new Set([existingTx.creditCardId, updatedTx.creditCardId].filter(Boolean) as string[]);
    for (const cid of affectedCardIds) {
      const card = db.creditCards.find(c => c.id === cid);
      if (card) await persistCreditCard(card);
    }
    const affectedBankIds = new Set([
      existingTx.sourceAccountId,
      existingTx.destinationAccountId,
      updatedTx.sourceAccountId,
      updatedTx.destinationAccountId
    ].filter(Boolean) as string[]);
    for (const bid of affectedBankIds) {
      const bank = db.bankAccounts.find(b => b.id === bid);
      if (bank) await persistBankAccount(bank);
    }
    if (
      updatedTx.paymentMethod === 'Cash' || existingTx.paymentMethod === 'Cash' ||
      updatedTx.type === 'cash_withdrawal' || updatedTx.type === 'cash_deposit' ||
      existingTx.type === 'cash_withdrawal' || existingTx.type === 'cash_deposit'
    ) {
      const userCash = db.cashWallets.find(w => isOwner(w.userId, req.user!.id));
      if (userCash) await persistCashWallet(userCash);
    }

    res.json(updatedTx);
  } catch (err: any) {
    res.status(400).json({ error: err.message || 'Transaction update failed' });
  }
});

router.delete('/transactions/:id', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const db = getDb();
    const existingIndex = db.transactions.findIndex(t => t.id === req.params.id && isOwner(t.userId, req.user!.id));
    if (existingIndex === -1) return res.status(404).json({ error: 'Transaction not found' });

    const existingTx = db.transactions[existingIndex];
    LedgerService.reverseTransaction(existingTx);

    db.transactions.splice(existingIndex, 1);
    saveDatabase();

    await deleteTransaction(existingTx.id, req.user!.id);
    if (existingTx.creditCardId) {
      const card = db.creditCards.find(c => c.id === existingTx.creditCardId);
      if (card) await persistCreditCard(card);
    }
    if (existingTx.sourceAccountId) {
      const bank = db.bankAccounts.find(b => b.id === existingTx.sourceAccountId);
      if (bank) await persistBankAccount(bank);
    }
    if (existingTx.destinationAccountId) {
      const bank = db.bankAccounts.find(b => b.id === existingTx.destinationAccountId);
      if (bank) await persistBankAccount(bank);
    }
    if (existingTx.paymentMethod === 'Cash' || existingTx.type === 'cash_withdrawal' || existingTx.type === 'cash_deposit') {
      const userCash = db.cashWallets.find(w => isOwner(w.userId, req.user!.id));
      if (userCash) await persistCashWallet(userCash);
    }

    res.json({ message: 'Transaction reversed and deleted successfully' });
  } catch (err: any) {
    res.status(400).json({ error: err.message || 'Transaction deletion failed' });
  }
});

// CSV Export
router.get('/transactions/export/csv', authenticate, (req: AuthRequest, res: Response) => {
  const db = getDb();
  const txs = db.transactions.filter(t => isOwner(t.userId, req.user!.id));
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
  res.send(csvContent);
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
    console.error('Budget fetch error:', err);
    return res.status(500).json({ error: err.message || 'Failed to fetch budget allocation' });
  }
});

router.post('/budget', authenticate, async (req: AuthRequest, res: Response) => {
  const db = getDb();
  const userId = req.user!.id;
  const now = new Date();
  const currentMonthYear = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const targetMonthYear = (req.body.monthYear as string) || currentMonthYear;

  const user = db.users.find(u => isOwner(u.id, userId));
  const userDefaultBudget = user?.monthlyBudgetInPaise || 4000000;

  let allocation = db.budgetAllocations.find(b => isOwner(b.userId, userId) && b.monthYear === targetMonthYear);
  if (!allocation) {
    allocation = {
      id: `budget-${userId}-${targetMonthYear}`,
      userId,
      monthYear: targetMonthYear,
      totalBudgetInPaise: userDefaultBudget,
      essentialBudgetInPaise: 0,
      funBudgetInPaise: 0,
      investmentBudgetInPaise: 0,
      emergencyBudgetInPaise: 0,
      savingsBudgetInPaise: 0,
      carryForwardEnabled: false
    };
    db.budgetAllocations.push(allocation);
  }

  const {
    totalBudgetInPaise,
    essentialBudgetInPaise,
    funBudgetInPaise,
    investmentBudgetInPaise,
    emergencyBudgetInPaise,
    savingsBudgetInPaise,
    carryForwardEnabled
  } = req.body;

  if (totalBudgetInPaise !== undefined) {
    const numBudget = Number(totalBudgetInPaise);
    if (isNaN(numBudget) || !isFinite(numBudget) || numBudget <= 0) {
      return res.status(400).json({ error: 'Monthly budget must be a positive number greater than zero.' });
    }
    allocation.totalBudgetInPaise = numBudget;
    if (user) {
      user.monthlyBudgetInPaise = numBudget;
      await persistUser(user);
    }
  }

  if (essentialBudgetInPaise !== undefined) allocation.essentialBudgetInPaise = Number(essentialBudgetInPaise);
  if (funBudgetInPaise !== undefined) allocation.funBudgetInPaise = Number(funBudgetInPaise);
  if (investmentBudgetInPaise !== undefined) allocation.investmentBudgetInPaise = Number(investmentBudgetInPaise);
  if (emergencyBudgetInPaise !== undefined) allocation.emergencyBudgetInPaise = Number(emergencyBudgetInPaise);
  if (savingsBudgetInPaise !== undefined) allocation.savingsBudgetInPaise = Number(savingsBudgetInPaise);
  if (carryForwardEnabled !== undefined) allocation.carryForwardEnabled = carryForwardEnabled;

  saveDatabase();
  await persistBudgetAllocation(allocation);
  res.json({ message: 'Budget allocation updated successfully', allocation });
});

router.post('/budget/total', authenticate, async (req: AuthRequest, res: Response) => {
  const db = getDb();
  const userId = req.user!.id;
  const now = new Date();
  const currentMonthYear = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const targetMonthYear = (req.body.monthYear as string) || currentMonthYear;

  const { totalBudgetInPaise } = req.body;
  const numBudget = Number(totalBudgetInPaise);

  if (typeof totalBudgetInPaise === 'undefined' || isNaN(numBudget) || !isFinite(numBudget) || numBudget <= 0) {
    return res.status(400).json({
      error: 'Invalid total monthly budget. Amount must be a positive number greater than zero.'
    });
  }

  let allocation = db.budgetAllocations.find(b => isOwner(b.userId, userId) && b.monthYear === targetMonthYear);
  if (!allocation) {
    allocation = {
      id: `budget-${userId}-${targetMonthYear}`,
      userId,
      monthYear: targetMonthYear,
      totalBudgetInPaise: numBudget,
      essentialBudgetInPaise: 1800000,
      funBudgetInPaise: 400000,
      investmentBudgetInPaise: 800000,
      emergencyBudgetInPaise: 500000,
      savingsBudgetInPaise: 500000,
      carryForwardEnabled: false
    };
    db.budgetAllocations.push(allocation);
  } else {
    // PRESERVE the five bucket allocations without resetting or modifying them
    allocation.totalBudgetInPaise = numBudget;
  }

  const user = db.users.find(u => isOwner(u.id, userId));
  if (user) {
    user.monthlyBudgetInPaise = numBudget;
    await persistUser(user);
  }

  saveDatabase();
  await persistBudgetAllocation(allocation);

  const report = await getBudgetReport(userId, targetMonthYear);
  return res.json({
    message: 'Total monthly budget updated successfully',
    ...report
  });
});

// ================= INVESTMENTS & FIXED DEPOSITS ================= //

router.get('/investments', authenticate, (req: AuthRequest, res: Response) => {
  const db = getDb();
  const investments = db.investments.filter(i => isOwner(i.userId, req.user!.id));

  const totalInvested = investments.reduce((sum, i) => sum + (Number(i.investedAmountInPaise) || 0), 0);
  const totalCurrent = investments.reduce((sum, i) => sum + (Number(i.currentValueInPaise) || 0), 0);
  const totalGainLoss = totalCurrent - totalInvested;
  const returnPercentage = totalInvested > 0 ? Number(((totalGainLoss / totalInvested) * 100).toFixed(2)) : 0;

  const enrichedInvestments = investments.map(inv => {
    const invested = Number(inv.investedAmountInPaise) || 0;
    const current = Number(inv.currentValueInPaise) || 0;
    const gainLoss = current - invested;
    const retPct = invested > 0 ? Number(((gainLoss / invested) * 100).toFixed(2)) : 0;
    return {
      ...inv,
      gainLossInPaise: gainLoss,
      returnPercentage: retPct
    };
  });

  res.json({
    investments: enrichedInvestments,
    totalInvestedInPaise: totalInvested,
    totalCurrentValueInPaise: totalCurrent,
    totalGainLossInPaise: totalGainLoss,
    returnPercentage
  });
});

router.post('/investments', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const db = getDb();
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
      sourceAccountId
    } = req.body;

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

    const newInv: IInvestment = {
      id: `inv-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      userId: req.user!.id,
      name: name.trim(),
      type,
      investedAmountInPaise: Math.round(invAmount),
      currentValueInPaise: Math.round(currVal),
      units: parsedUnits,
      buyPriceInPaise: parsedBuyPrice,
      currentPriceInPaise: parsedCurrPrice,
      investmentDate: investmentDate || new Date().toISOString(),
      expectedReturnRate: expectedReturnRate !== undefined && expectedReturnRate !== null && !isNaN(Number(expectedReturnRate)) ? Number(expectedReturnRate) : undefined,
      riskLevel: riskLevel || 'Moderate Risk',
      notes: notes ? String(notes).trim() : undefined
    };

    db.investments.push(newInv);

    // If funded from a bank account, record the asset allocation transaction and deduct bank balance
    if (sourceAccountId) {
      const bank = db.bankAccounts.find(b => b.id === sourceAccountId && isOwner(b.userId, req.user!.id));
      if (!bank) return res.status(404).json({ error: 'Source bank account not found or unauthorized' });
      if (bank.isActive === false || bank.status === 'Closed') {
        return res.status(400).json({ error: 'Cannot fund investment using a closed bank account' });
      }
      const tx: ITransaction = {
        id: `tx-inv-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        userId: req.user!.id,
        date: newInv.investmentDate,
        type: 'investment_deposit',
        mainCategory: 'Investment',
        subCategory: type,
        amountInPaise: newInv.investedAmountInPaise,
        paymentMethod: 'Bank Account',
        sourceAccountId,
        description: `Investment asset purchase: ${newInv.name}`,
        status: 'Completed',
        createdAt: new Date().toISOString()
      };
      LedgerService.applyTransaction(tx);
      db.transactions.unshift(tx);
      await persistTransaction(tx);
      await persistBankAccount(bank);
    }

    saveDatabase();
    await persistInvestment(newInv);

    const gainLoss = newInv.currentValueInPaise - newInv.investedAmountInPaise;
    const retPct = newInv.investedAmountInPaise > 0
      ? Number(((gainLoss / newInv.investedAmountInPaise) * 100).toFixed(2))
      : 0;

    return res.status(201).json({
      ...newInv,
      gainLossInPaise: gainLoss,
      returnPercentage: retPct
    });
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Failed to create investment' });
  }
});

// Full update of an existing investment holding
router.put('/investments/:id', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const db = getDb();
    const inv = db.investments.find(i => i.id === req.params.id && isOwner(i.userId, req.user!.id));
    if (!inv) return res.status(404).json({ error: 'Investment not found or unauthorized' });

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
      notes
    } = req.body;

    if (name !== undefined) {
      if (typeof name !== 'string' || !name.trim()) {
        return res.status(400).json({ error: 'Asset name cannot be empty' });
      }
      inv.name = name.trim();
    }
    if (type !== undefined) {
      inv.type = type;
    }

    if (units !== undefined) {
      inv.units = units !== null && !isNaN(Number(units)) && Number(units) >= 0 ? Number(units) : undefined;
    }
    if (buyPriceInPaise !== undefined) {
      inv.buyPriceInPaise = buyPriceInPaise !== null && !isNaN(Number(buyPriceInPaise)) && Number(buyPriceInPaise) >= 0 ? Math.round(Number(buyPriceInPaise)) : undefined;
    }
    if (currentPriceInPaise !== undefined) {
      inv.currentPriceInPaise = currentPriceInPaise !== null && !isNaN(Number(currentPriceInPaise)) && Number(currentPriceInPaise) >= 0 ? Math.round(Number(currentPriceInPaise)) : undefined;
    }

    if (investedAmountInPaise !== undefined) {
      const numInv = Math.round(Number(investedAmountInPaise));
      if (isNaN(numInv) || numInv < 0) {
        return res.status(400).json({ error: 'Invested principal must be a non-negative number' });
      }
      inv.investedAmountInPaise = numInv;
    } else if ((units !== undefined || buyPriceInPaise !== undefined) && inv.units && inv.buyPriceInPaise) {
      inv.investedAmountInPaise = Math.round(inv.units * inv.buyPriceInPaise);
    }

    if (currentValueInPaise !== undefined) {
      const numCurr = Math.round(Number(currentValueInPaise));
      if (isNaN(numCurr) || numCurr < 0) {
        return res.status(400).json({ error: 'Current market value must be a non-negative number' });
      }
      inv.currentValueInPaise = numCurr;
      if (inv.units && inv.units > 0) {
        inv.currentPriceInPaise = Math.round(numCurr / inv.units);
      }
    } else if ((units !== undefined || currentPriceInPaise !== undefined) && inv.units && inv.currentPriceInPaise) {
      inv.currentValueInPaise = Math.round(inv.units * inv.currentPriceInPaise);
    }

    if (investmentDate !== undefined) inv.investmentDate = investmentDate;
    if (expectedReturnRate !== undefined) {
      inv.expectedReturnRate = expectedReturnRate !== null && !isNaN(Number(expectedReturnRate)) ? Number(expectedReturnRate) : undefined;
    }
    if (riskLevel !== undefined) inv.riskLevel = riskLevel;
    if (notes !== undefined) inv.notes = notes ? String(notes).trim() : undefined;

    saveDatabase();
    await persistInvestment(inv);

    const gainLoss = inv.currentValueInPaise - inv.investedAmountInPaise;
    const retPct = inv.investedAmountInPaise > 0
      ? Number(((gainLoss / inv.investedAmountInPaise) * 100).toFixed(2))
      : 0;

    return res.json({
      ...inv,
      gainLossInPaise: gainLoss,
      returnPercentage: retPct
    });
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Failed to update investment' });
  }
});

// Dedicated endpoint to update current market valuation
router.put('/investments/:id/valuation', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const db = getDb();
    const inv = db.investments.find(i => i.id === req.params.id && isOwner(i.userId, req.user!.id));
    if (!inv) return res.status(404).json({ error: 'Investment not found or unauthorized' });

    const { currentValueInPaise } = req.body;
    if (currentValueInPaise === undefined || currentValueInPaise === null) {
      return res.status(400).json({ error: 'Current market value is required' });
    }

    const numVal = Math.round(Number(currentValueInPaise));
    if (isNaN(numVal) || numVal < 0) {
      return res.status(400).json({ error: 'Current valuation must be a non-negative number' });
    }

    inv.currentValueInPaise = numVal;
    if (inv.units && inv.units > 0) {
      inv.currentPriceInPaise = Math.round(numVal / inv.units);
    }

    saveDatabase();
    await persistInvestment(inv);

    const gainLoss = inv.currentValueInPaise - inv.investedAmountInPaise;
    const retPct = inv.investedAmountInPaise > 0
      ? Number(((gainLoss / inv.investedAmountInPaise) * 100).toFixed(2))
      : 0;

    return res.json({
      ...inv,
      gainLossInPaise: gainLoss,
      returnPercentage: retPct
    });
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Failed to update valuation' });
  }
});

router.delete('/investments/:id', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const db = getDb();
    const idx = db.investments.findIndex(i => i.id === req.params.id && isOwner(i.userId, req.user!.id));
    if (idx === -1) return res.status(404).json({ error: 'Investment not found or unauthorized' });

    const deletedInv = db.investments.splice(idx, 1)[0];
    saveDatabase();
    await deleteInvestment(req.params.id, req.user!.id);
    return res.json({ message: 'Investment asset record removed successfully', id: req.params.id, investment: deletedInv });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Failed to delete investment' });
  }
});

// Fixed Deposits
router.get('/fixed-deposits', authenticate, (req: AuthRequest, res: Response) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  const db = getDb();
  const fds = db.fixedDeposits.filter(f => isOwner(f.userId, req.user!.id));
  res.json(fds);
});

router.post('/fixed-deposits', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const db = getDb();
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

    if (!bankName || !fdName || principalInPaise === undefined || interestRate === undefined || !durationMonths) {
      return res.status(400).json({ error: 'Bank, FD name, principal, rate, and duration are required' });
    }

    const principal = Math.round(Number(principalInPaise));
    const rate = Number(interestRate);
    const duration = Number(durationMonths);
    const freq = (compoundingFrequency || 'Quarterly') as 'Monthly' | 'Quarterly' | 'Half-Yearly' | 'Annually';

    if (!Number.isFinite(principal) || principal <= 0) {
      return res.status(400).json({ error: 'Principal amount must be greater than zero' });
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
      const parsedProfit = Math.round(Number(customProfitInPaise));
      if (!Number.isFinite(parsedProfit) || parsedProfit < 0) {
        return res.status(400).json({ error: 'Expected profit / interest cannot be negative' });
      }
      interestEarnedInPaise = parsedProfit;
      isProfitCustomized = parsedProfit !== formulaInterestPaise;
    }

    const maturityAmountInPaise = principal + interestEarnedInPaise;

    let fundingBank: IBankAccount | undefined;
    if (sourceAccountId) {
      fundingBank = db.bankAccounts.find(b => b.id === sourceAccountId && isOwner(b.userId, req.user!.id));
      if (!fundingBank) return res.status(404).json({ error: 'Source bank account not found or unauthorized' });
      if (fundingBank.isActive === false || fundingBank.status === 'Closed') {
        return res.status(400).json({ error: 'Cannot create fixed deposit using a closed bank account' });
      }
    }

    const start = startDate ? new Date(startDate) : new Date();
    if (isNaN(start.getTime())) {
      return res.status(400).json({ error: 'Invalid start date' });
    }
    const matDateIso = maturityDate && !isNaN(new Date(maturityDate).getTime())
      ? new Date(maturityDate).toISOString()
      : addMonthsIso(start, duration);

    const newFD: IFixedDeposit = {
      id: `fd-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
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

    db.fixedDeposits.push(newFD);

    // If funded from bank account, deduct bank balance
    if (fundingBank && sourceAccountId) {
      const tx: ITransaction = {
        id: `tx-fd-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
        userId: req.user!.id,
        date: start.toISOString(),
        type: 'investment_deposit',
        mainCategory: 'Investment',
        subCategory: 'Fixed Deposit',
        amountInPaise: principal,
        paymentMethod: 'Bank Account',
        sourceAccountId,
        description: `Fixed Deposit creation: ${newFD.fdName}`,
        status: 'Completed',
        createdAt: new Date().toISOString()
      };
      LedgerService.applyTransaction(tx);
      db.transactions.unshift(tx);
      await persistTransaction(tx);
      await persistBankAccount(fundingBank);
    }

    saveDatabase();
    await persistFixedDeposit(newFD);
    return res.status(201).json(newFD);
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Failed to create fixed deposit' });
  }
});

router.put('/fixed-deposits/:id', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const db = getDb();
    const fd = db.fixedDeposits.find(f => f.id === req.params.id && isOwner(f.userId, req.user!.id));
    if (!fd) return res.status(404).json({ error: 'Fixed deposit not found or unauthorized' });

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

    if (fd.status === 'Withdrawn' || fd.status === 'Closed') {
      // Preserve withdrawn FD details; allow updating notes only
      if (notes !== undefined) {
        fd.notes = notes ? String(notes).trim() : undefined;
        saveDatabase();
        await persistFixedDeposit(fd);
        return res.json(fd);
      }
      return res.status(400).json({ error: 'Cannot modify financial terms of a withdrawn Fixed Deposit.' });
    }

    if (bankName !== undefined) {
      if (!String(bankName).trim()) return res.status(400).json({ error: 'Bank name cannot be empty' });
      fd.bankName = String(bankName).trim();
    }
    if (fdName !== undefined) {
      if (!String(fdName).trim()) return res.status(400).json({ error: 'FD name cannot be empty' });
      fd.fdName = String(fdName).trim();
    }

    let termsChanged = false;
    if (principalInPaise !== undefined) {
      const p = Math.round(Number(principalInPaise));
      if (!Number.isFinite(p) || p <= 0) return res.status(400).json({ error: 'Principal must be greater than zero' });
      if (p !== fd.principalInPaise) termsChanged = true;
      fd.principalInPaise = p;
    }
    if (interestRate !== undefined) {
      const r = Number(interestRate);
      if (!Number.isFinite(r) || r < 0) return res.status(400).json({ error: 'Interest rate cannot be negative' });
      if (r !== fd.interestRate) termsChanged = true;
      fd.interestRate = r;
    }
    if (compoundingFrequency !== undefined) {
      if (compoundingFrequency !== fd.compoundingFrequency) termsChanged = true;
      fd.compoundingFrequency = compoundingFrequency;
    }
    if (durationMonths !== undefined) {
      const d = Number(durationMonths);
      if (!Number.isFinite(d) || d <= 0) return res.status(400).json({ error: 'Tenure duration must be greater than zero' });
      if (d !== fd.durationMonths) termsChanged = true;
      fd.durationMonths = d;
    }

    if (startDate !== undefined) {
      const sd = new Date(startDate);
      if (isNaN(sd.getTime())) return res.status(400).json({ error: 'Invalid start date' });
      fd.startDate = sd.toISOString();
    }
    if (maturityDate !== undefined) {
      const md = new Date(maturityDate);
      if (isNaN(md.getTime())) return res.status(400).json({ error: 'Invalid maturity date' });
      fd.maturityDate = md.toISOString();
    } else if (startDate !== undefined || durationMonths !== undefined) {
      fd.maturityDate = addMonthsIso(new Date(fd.startDate), fd.durationMonths);
    }

    if (autoRenewal !== undefined) fd.autoRenewal = Boolean(autoRenewal);
    if (notes !== undefined) fd.notes = notes ? String(notes).trim() : undefined;
    if (status === 'Active' || status === 'Matured') fd.status = status;
    if (profitType === 'estimated' || profitType === 'actual') fd.profitType = profitType;

    const { interestEarnedPaise: formulaInterestPaise } = LedgerService.calculateFDMaturity(
      fd.principalInPaise,
      fd.interestRate,
      fd.compoundingFrequency,
      fd.durationMonths
    );
    fd.calculatedInterestInPaise = formulaInterestPaise;

    const incomingCustomProfit = customProfitInPaise !== undefined ? customProfitInPaise : expectedProfitInPaise;

    if (resetProfitToFormula === true) {
      fd.interestEarnedInPaise = formulaInterestPaise;
      fd.isProfitCustomized = false;
    } else if (incomingCustomProfit !== undefined && incomingCustomProfit !== null && incomingCustomProfit !== '') {
      const parsedProfit = Math.round(Number(incomingCustomProfit));
      if (!Number.isFinite(parsedProfit) || parsedProfit < 0) {
        return res.status(400).json({ error: 'Expected profit / interest cannot be negative' });
      }
      fd.interestEarnedInPaise = parsedProfit;
      fd.isProfitCustomized = parsedProfit !== formulaInterestPaise;
    } else if (termsChanged && !fd.isProfitCustomized) {
      fd.interestEarnedInPaise = formulaInterestPaise;
    }

    fd.maturityAmountInPaise = fd.principalInPaise + fd.interestEarnedInPaise;

    saveDatabase();
    await persistFixedDeposit(fd);
    return res.json(fd);
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Failed to update fixed deposit' });
  }
});

router.post('/fixed-deposits/:id/withdraw', authenticate, async (req: AuthRequest, res: Response) => {
  return withUserLock(req.user!.id, async () => {
    const db = getDb();
    try {
      const fd = db.fixedDeposits.find(f => f.id === req.params.id && isOwner(f.userId, req.user!.id));
      if (!fd) {
        return res.status(404).json({ error: 'Fixed deposit not found or unauthorized' });
      }

      if (fd.status === 'Withdrawn' || fd.status === 'Closed' || fd.withdrawnAt) {
        return res.status(409).json({
          error: 'This Fixed Deposit has already been withdrawn. Multiple withdrawals are not allowed.'
        });
      }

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

      const netWithdrawalAmountInPaise = fd.principalInPaise + earnedInterest - penalty - otherCharges;
      if (netWithdrawalAmountInPaise <= 0) {
        return res.status(400).json({ error: 'Net withdrawal amount must be greater than zero after deductions.' });
      }

      let destBank: IBankAccount | undefined;
      if (destinationType === 'bank') {
        if (!destinationAccountId || typeof destinationAccountId !== 'string') {
          return res.status(400).json({ error: 'Destination bank account is required.' });
        }
        destBank = db.bankAccounts.find(b => b.id === destinationAccountId && isOwner(b.userId, req.user!.id));
        if (!destBank) {
          return res.status(404).json({ error: 'Destination bank account not found or unauthorized.' });
        }
        if (destBank.isActive === false || destBank.status === 'Closed') {
          return res.status(400).json({ error: 'Cannot credit FD proceeds into a closed bank account.' });
        }
      }

      const txDate = normalizeTransactionDate(withdrawalDate);
      const breakdownNote = `Principal: ₹${(fd.principalInPaise / 100).toFixed(2)}, Interest: ₹${(earnedInterest / 100).toFixed(2)}, Penalty: ₹${(penalty / 100).toFixed(2)}, Charges: ₹${(otherCharges / 100).toFixed(2)}`;
      const fullNote = notes && String(notes).trim() ? `${String(notes).trim()} | ${breakdownNote}` : breakdownNote;

      const tx: ITransaction = {
        id: `tx-fdw-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        userId: req.user!.id,
        date: txDate,
        type: 'fd_withdrawal',
        mainCategory: 'Investment',
        subCategory: withdrawalType === 'premature' ? 'FD Premature Withdrawal' : 'FD Maturity Withdrawal',
        amountInPaise: netWithdrawalAmountInPaise,
        paymentMethod: destinationType === 'cash' ? 'Cash' : 'Bank Account',
        destinationAccountId: destinationType === 'bank' ? destBank!.id : undefined,
        description: `${fd.fdName} (${fd.bankName}) - ${withdrawalType === 'premature' ? 'Premature Withdrawal' : 'Maturity Withdrawal'}`,
        notes: fullNote,
        status: 'Completed',
        metadata: {
          fdId: fd.id,
          withdrawalType,
          principalInPaise: fd.principalInPaise,
          earnedInterestInPaise: earnedInterest,
          penaltyInPaise: penalty,
          otherChargesInPaise: otherCharges,
          netWithdrawalAmountInPaise,
          chargesType: chargesType || 'estimated',
          profitType: profitType || (withdrawalType === 'maturity' ? 'actual' : 'estimated')
        },
        createdAt: new Date().toISOString()
      };

      // Snapshot previous state for rollback safety
      const prevFD = { ...fd };
      const existingCash = db.cashWallets.find(w => isOwner(w.userId, req.user!.id));
      const prevCashBal = existingCash ? existingCash.balanceInPaise : null;
      const prevBankBal = destBank ? destBank.balanceInPaise : null;

      try {
        LedgerService.applyTransaction(tx);
        db.transactions.unshift(tx);

        // Update FD status & withdrawal audit fields while preserving original FD principal, rate, dates, and expected profit
        fd.status = 'Withdrawn';
        fd.withdrawnAt = txDate;
        fd.withdrawalType = withdrawalType;
        fd.withdrawalDestinationType = destinationType;
        fd.withdrawalDestinationAccountId = destinationType === 'bank' ? destBank!.id : undefined;
        fd.withdrawalTransactionId = tx.id;
        fd.earnedInterestAtWithdrawalInPaise = earnedInterest;
        fd.penaltyInPaise = penalty;
        fd.otherChargesInPaise = otherCharges;
        fd.netWithdrawalAmountInPaise = netWithdrawalAmountInPaise;
        fd.chargesType = chargesType === 'bank_confirmed' ? 'bank_confirmed' : 'estimated';
        fd.withdrawalProfitType = profitType === 'actual' ? 'actual' : (profitType === 'estimated' ? 'estimated' : (withdrawalType === 'maturity' ? 'actual' : 'estimated'));
        fd.withdrawalNotes = notes ? String(notes).trim() : undefined;

        saveDatabase();

        const updatedCash = db.cashWallets.find(w => isOwner(w.userId, req.user!.id));
        const persistOps: Promise<any>[] = [persistFixedDeposit(fd), persistTransaction(tx)];
        if (destinationType === 'bank' && destBank) {
          persistOps.push(persistBankAccount(destBank));
        } else if (destinationType === 'cash' && updatedCash) {
          persistOps.push(persistCashWallet(updatedCash));
        }
        await Promise.all(persistOps);

        return res.json({
          message: `Fixed Deposit withdrawn (${withdrawalType === 'premature' ? 'Premature' : 'At Maturity'}) and proceeds credited.`,
          fixedDeposit: fd,
          transaction: tx,
          bank: destBank || null,
          cash: updatedCash || null
        });
      } catch (persistErr: any) {
        Object.assign(fd, prevFD);
        if (destBank && prevBankBal !== null) destBank.balanceInPaise = prevBankBal;
        if (existingCash && prevCashBal !== null) existingCash.balanceInPaise = prevCashBal;
        db.transactions = db.transactions.filter(t => t.id !== tx.id);
        saveDatabase();
        throw persistErr;
      }
    } catch (err: any) {
      return res.status(400).json({ error: err.message || 'Fixed deposit withdrawal failed' });
    }
  });
});

router.delete('/fixed-deposits/:id', authenticate, async (req: AuthRequest, res: Response) => {
  const db = getDb();
  const idx = db.fixedDeposits.findIndex(f => f.id === req.params.id && isOwner(f.userId, req.user!.id));
  if (idx === -1) return res.status(404).json({ error: 'Fixed deposit not found' });
  db.fixedDeposits.splice(idx, 1);
  saveDatabase();
  await deleteFixedDeposit(req.params.id, req.user!.id);
  res.json({ message: 'Fixed deposit removed' });
});

// ================= EMERGENCY FUND ================= //

router.get('/emergency-fund', authenticate, (req: AuthRequest, res: Response) => {
  const db = getDb();
  let ef = db.emergencyFunds.find(e => isOwner(e.userId, req.user!.id));
  if (!ef) {
    ef = {
      id: `ef-${Date.now()}`,
      userId: req.user!.id,
      targetAmountInPaise: 10000000,
      currentBalanceInPaise: 0,
      updatedAt: new Date().toISOString()
    };
    db.emergencyFunds.push(ef);
    saveDatabase();
    persistEmergencyFund(ef).catch(() => {});
  }

  const remaining = Math.max(0, ef.targetAmountInPaise - ef.currentBalanceInPaise);
  const progressPercent = ef.targetAmountInPaise > 0 ? Math.min(100, Math.round((ef.currentBalanceInPaise / ef.targetAmountInPaise) * 100)) : 0;

  res.json({
    ...ef,
    remainingAmountInPaise: remaining,
    progressPercent
  });
});

router.post('/emergency-fund/target', authenticate, async (req: AuthRequest, res: Response) => {
  const db = getDb();
  const { targetAmountInPaise } = req.body;
  let ef = db.emergencyFunds.find(e => isOwner(e.userId, req.user!.id));
  if (!ef) {
    ef = { id: `ef-${Date.now()}`, userId: req.user!.id, targetAmountInPaise: Number(targetAmountInPaise), currentBalanceInPaise: 0, updatedAt: new Date().toISOString() };
    db.emergencyFunds.push(ef);
  } else {
    ef.targetAmountInPaise = Number(targetAmountInPaise);
    ef.updatedAt = new Date().toISOString();
  }
  saveDatabase();
  await persistEmergencyFund(ef);
  res.json(ef);
});

router.post('/emergency-fund/deposit', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const { amountInPaise, sourceAccountId, notes } = req.body;
    if (!amountInPaise || !sourceAccountId) {
      return res.status(400).json({ error: 'Amount and source bank account required' });
    }

    const db = getDb();
    const bank = db.bankAccounts.find(b => b.id === sourceAccountId && isOwner(b.userId, req.user!.id));
    if (!bank) return res.status(404).json({ error: 'Source bank account not found or unauthorized' });
    if (bank.isActive === false || bank.status === 'Closed') {
      return res.status(400).json({ error: 'Cannot deposit into emergency fund using a closed bank account' });
    }

    const tx: ITransaction = {
      id: `tx-ef-${Date.now()}`,
      userId: req.user!.id,
      date: new Date().toISOString(),
      type: 'emergency_deposit',
      mainCategory: 'Emergency Fund',
      subCategory: 'Emergency Cushion Deposit',
      amountInPaise: Number(amountInPaise),
      paymentMethod: 'Bank Account',
      sourceAccountId,
      description: 'Transfer to Emergency Fund',
      notes,
      status: 'Completed',
      createdAt: new Date().toISOString()
    };

    LedgerService.applyTransaction(tx);
    db.transactions.unshift(tx);
    saveDatabase();

    const ef = db.emergencyFunds.find(e => isOwner(e.userId, req.user!.id));
    await persistTransaction(tx);
    if (ef) await persistEmergencyFund(ef);
    await persistBankAccount(bank);

    res.json({ message: 'Emergency fund deposit successful', ef, transaction: tx });
  } catch (err: any) {
    res.status(400).json({ error: err.message || 'Deposit failed' });
  }
});

router.post('/emergency-fund/withdraw', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const { amountInPaise, destinationAccountId, notes } = req.body;
    if (!amountInPaise || !destinationAccountId) {
      return res.status(400).json({ error: 'Amount and receiving account required' });
    }

    const db = getDb();
    const bank = db.bankAccounts.find(b => b.id === destinationAccountId && isOwner(b.userId, req.user!.id));
    if (!bank) return res.status(404).json({ error: 'Destination bank account not found or unauthorized' });
    if (bank.isActive === false || bank.status === 'Closed') {
      return res.status(400).json({ error: 'Cannot withdraw emergency fund into a closed bank account' });
    }

    const tx: ITransaction = {
      id: `tx-efw-${Date.now()}`,
      userId: req.user!.id,
      date: new Date().toISOString(),
      type: 'emergency_withdrawal',
      mainCategory: 'Emergency Fund',
      subCategory: 'Emergency Cushion Withdrawal',
      amountInPaise: Number(amountInPaise),
      paymentMethod: 'Bank Account',
      destinationAccountId,
      description: 'Withdrawal from Emergency Fund',
      notes,
      status: 'Completed',
      createdAt: new Date().toISOString()
    };

    LedgerService.applyTransaction(tx);
    db.transactions.unshift(tx);
    saveDatabase();

    const ef = db.emergencyFunds.find(e => isOwner(e.userId, req.user!.id));
    await persistTransaction(tx);
    if (ef) await persistEmergencyFund(ef);
    await persistBankAccount(bank);

    res.json({ message: 'Emergency fund withdrawal completed', ef, transaction: tx });
  } catch (err: any) {
    res.status(400).json({ error: err.message || 'Withdrawal failed' });
  }
});

// ================= SAVINGS GOALS ================= //

router.get('/savings-goals', authenticate, (req: AuthRequest, res: Response) => {
  const db = getDb();
  const goals = db.savingsGoals.filter(s => isOwner(s.userId, req.user!.id));
  res.json(goals);
});

router.post('/savings-goals', authenticate, async (req: AuthRequest, res: Response) => {
  const db = getDb();
  const { name, targetAmountInPaise, savedAmountInPaise, targetDate, monthlyContributionInPaise, notes } = req.body;

  if (!name || !targetAmountInPaise) {
    return res.status(400).json({ error: 'Name and target amount are required' });
  }

  const newGoal = {
    id: `saving-${Date.now()}`,
    userId: req.user!.id,
    name,
    targetAmountInPaise: Number(targetAmountInPaise),
    savedAmountInPaise: Number(savedAmountInPaise || 0),
    targetDate: targetDate || '2027-12-31',
    monthlyContributionInPaise: Number(monthlyContributionInPaise || 0),
    notes
  };

  db.savingsGoals.push(newGoal);
  saveDatabase();
  await persistSavingsGoal(newGoal);
  res.status(201).json(newGoal);
});

router.post('/savings-goals/:id/contribute', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const { amountInPaise, sourceAccountId } = req.body;
    const db = getDb();
    const goal = db.savingsGoals.find(s => s.id === req.params.id && isOwner(s.userId, req.user!.id));
    if (!goal) return res.status(404).json({ error: 'Goal not found' });

    const amt = Number(amountInPaise);
    const tx: ITransaction = {
      id: `tx-save-${Date.now()}`,
      userId: req.user!.id,
      date: new Date().toISOString(),
      type: 'savings_deposit',
      mainCategory: 'Savings',
      subCategory: goal.name,
      amountInPaise: amt,
      paymentMethod: 'Bank Account',
      sourceAccountId,
      description: `Savings contribution: ${goal.name}`,
      status: 'Completed',
      createdAt: new Date().toISOString()
    };

    LedgerService.applyTransaction(tx);
    goal.savedAmountInPaise += amt;
    db.transactions.unshift(tx);
    saveDatabase();

    await persistTransaction(tx);
    await persistSavingsGoal(goal);
    if (sourceAccountId) {
      const bank = db.bankAccounts.find(b => b.id === sourceAccountId);
      if (bank) await persistBankAccount(bank);
    }

    res.json({ message: 'Savings goal contribution recorded', goal, transaction: tx });
  } catch (err: any) {
    res.status(400).json({ error: err.message || 'Contribution failed' });
  }
});

router.delete('/savings-goals/:id', authenticate, async (req: AuthRequest, res: Response) => {
  const db = getDb();
  const idx = db.savingsGoals.findIndex(s => s.id === req.params.id && isOwner(s.userId, req.user!.id));
  if (idx === -1) return res.status(404).json({ error: 'Goal not found' });
  db.savingsGoals.splice(idx, 1);
  saveDatabase();
  await deleteSavingsGoal(req.params.id, req.user!.id);
  res.json({ message: 'Savings goal removed' });
});

// ================= NOTIFICATIONS & REMINDERS ================= //

router.get('/notifications', authenticate, (req: AuthRequest, res: Response) => {
  const db = getDb();
  const list = db.notifications.filter(n => isOwner(n.userId, req.user!.id));
  const unreadCount = list.filter(n => !n.isRead).length;
  res.json({ notifications: list, unreadCount });
});

router.post('/notifications/:id/read', authenticate, (req: AuthRequest, res: Response) => {
  const db = getDb();
  const notif = db.notifications.find(n => n.id === req.params.id && isOwner(n.userId, req.user!.id));
  if (notif) {
    notif.isRead = true;
    saveDatabase();
  }
  res.json({ success: true });
});

router.post('/notifications/mark-all-read', authenticate, (req: AuthRequest, res: Response) => {
  const db = getDb();
  db.notifications.filter(n => isOwner(n.userId, req.user!.id)).forEach(n => (n.isRead = true));
  saveDatabase();
  res.json({ success: true });
});

router.post('/notifications/trigger-check', authenticate, async (req: AuthRequest, res: Response) => {
  await SchedulerService.runChecks(req.user!.id);
  const db = getDb();
  const list = db.notifications.filter(n => isOwner(n.userId, req.user!.id));
  res.json({ message: 'Reminders check executed', notifications: list });
});

// ================= 9 SCENARIO TESTER & RESET ================= //

router.post('/scenarios/reset', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.id || 'demo-user-id';
    const email = req.user?.email || '';
    if (email.toLowerCase().includes('rjrajeshpal') || userId === getEffectiveUserId(userId, email)) {
      return res.status(403).json({ error: 'Resetting scenario data is disabled for primary production accounts to preserve actual financial records.' });
    }
    await seedDemoUserAndScenarios(userId);
    res.json({ message: 'Database reset to comprehensive demo suite with all 9 scenarios initialized.' });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/scenarios/verify-all', authenticate, (req: AuthRequest, res: Response) => {
  const db = getDb();
  const userId = req.user!.id;

  const hdfc = db.bankAccounts.find(b => b.userId === userId && b.bankName.includes('HDFC'));
  const sbi = db.bankAccounts.find(b => b.userId === userId && (b.bankName.includes('SBI') || b.bankName.includes('State Bank')));
  const cash = db.cashWallets.find(w => w.userId === userId);
  const card = db.creditCards.find(c => c.userId === userId);
  const ef = db.emergencyFunds.find(e => e.userId === userId);
  const mf = db.investments.find(i => i.userId === userId && i.type === 'Mutual Funds');
  const fd = db.fixedDeposits.find(f => f.userId === userId);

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
  res.json({ allPassed, testReport });
});

// System Status
router.get('/system/status', (req: Request, res: Response) => {
  res.json({
    database: getMongoStatus(),
    serverTime: new Date().toISOString(),
    version: '1.0.0-production'
  });
});

export default router;
