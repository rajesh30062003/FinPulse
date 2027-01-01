import crypto from 'crypto';
import type { IUser } from '../types.js';
import {
  claimDailyDeletionQuotaAtomic,
  consumeEmailVerificationAtomic,
  FinancialValidationError,
  findEmailVerification,
  findUserById,
  generateSecureId,
  getDailyDeletionQuotaStatus,
  persistAdminAuditLog,
  persistEmailVerification,
  queryAllUsersForAdmin,
  releaseDailyDeletionQuotaAtomic,
  softDeleteUserAndRevokeSessionsAtomic,
} from '../db.js';
import { EmailService, maskEmail } from './emailService.js';

export const DESIGNATED_ADMIN_EMAIL = 'finalsemprojectmail@gmail.com';
const DELETION_OTP_TTL_MS = 5 * 60 * 1000;
const DELETION_OTP_COOLDOWN_MS = 60 * 1000;
const DELETION_OTP_MAX_ATTEMPTS = 5;

export function getCalendarDateKey(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function resolveAdminDeletionOtpEmail(): string {
  // In production/staging, deletion OTPs MUST always route exclusively to the designated admin email.
  if (process.env.NODE_ENV === 'test' || Boolean(process.env.NODE_TEST_CONTEXT)) {
    const testOverride = process.env.ADMIN_DELETION_OTP_EMAIL?.trim().toLowerCase();
    if (testOverride) return testOverride;
  }
  return DESIGNATED_ADMIN_EMAIL;
}

function buildAdminDeleteOtpKey(recipientEmail: string, targetUserId: string): string {
  return `admin_delete:${recipientEmail.toLowerCase().trim()}:${targetUserId}`;
}

function hashAdminDeleteOtp(otpKey: string, otp: string): string {
  return crypto
    .createHash('sha256')
    .update(`admin_delete:${otpKey}:${otp.trim()}`)
    .digest('hex');
}

export async function getAdminOverviewData() {
  const users = await queryAllUsersForAdmin();
  const dateKey = getCalendarDateKey();
  const quota = await getDailyDeletionQuotaStatus(dateKey);

  const deletedUsers = users.filter((u) => u.accountStatus === 'deleted').length;
  const activeOrOther = users.filter((u) => u.accountStatus !== 'deleted');
  const adminUsers = activeOrOther.filter((u) => u.role === 'admin').length;
  const publicUsers = activeOrOther.filter((u) => u.role !== 'admin').length;
  const verifiedUsers = activeOrOther.filter((u) => u.isVerified === true).length;
  const unverifiedUsers = activeOrOther.filter((u) => u.isVerified !== true).length;
  const lockedOrSuspendedUsers = activeOrOther.filter(
    (u) => u.accountStatus === 'locked' || u.accountStatus === 'suspended'
  ).length;

  return {
    totalUsers: users.length,
    publicUsers,
    adminUsers,
    verifiedUsers,
    unverifiedUsers,
    lockedOrSuspendedUsers,
    deletedUsers,
    dailyDeletionUsed: Boolean(quota && quota.deletedCount >= 1),
    dailyDeletionDateKey: dateKey,
  };
}

/**
 * Strictly returns non-financial directory metadata only (`name`, `email`, role, status).
 * Never exposes balances, transactions, accounts, cards, investments, or secrets.
 */
export async function listSafeAdminUsers(options?: { search?: string; role?: string }) {
  const users = await queryAllUsersForAdmin();
  const q = (options?.search || '').trim().toLowerCase();
  const roleFilter = (options?.role || 'all').trim().toLowerCase();

  return users
    .filter((u) => {
      if (roleFilter === 'admin' && u.role !== 'admin') return false;
      if (roleFilter === 'user' && u.role === 'admin') return false;
      if (q) {
        const hay = `${u.name || ''} ${u.email || ''} ${u.accountStatus || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    })
    .map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      role: u.role || 'user',
      isVerified: Boolean(u.isVerified),
      accountStatus: u.accountStatus || 'active',
      createdAt: u.createdAt,
    }));
}

export async function requestUserDeletionOtp(params: {
  adminUser: IUser;
  targetUserId: string;
}) {
  const { adminUser, targetUserId } = params;
  const target = await findUserById(targetUserId);
  if (!target || target.accountStatus === 'deleted') {
    throw new FinancialValidationError('Target account not found or already deleted.', 404);
  }
  if (target.id === adminUser.id || target.role === 'admin') {
    throw new FinancialValidationError(
      'Administrator accounts cannot be deleted through self-service account deletion.',
      400,
      'CANNOT_DELETE_ADMIN'
    );
  }

  const dateKey = getCalendarDateKey();
  const existingQuota = await getDailyDeletionQuotaStatus(dateKey);
  if (existingQuota && existingQuota.deletedCount >= 1) {
    throw new FinancialValidationError(
      `Daily deletion limit (1 account per day) has already been used for ${dateKey}.`,
      409,
      'DAILY_DELETION_LIMIT_REACHED'
    );
  }

  const otpRecipient = resolveAdminDeletionOtpEmail();
  const otpKey = buildAdminDeleteOtpKey(otpRecipient, target.id);
  const existingVerif = await findEmailVerification(otpKey);
  if (
    existingVerif &&
    existingVerif.purpose === 'admin_delete' &&
    !existingVerif.verified &&
    existingVerif.lastSentAt &&
    Date.now() - existingVerif.lastSentAt < DELETION_OTP_COOLDOWN_MS
  ) {
    const retryAfterSeconds = Math.ceil(
      (DELETION_OTP_COOLDOWN_MS - (Date.now() - existingVerif.lastSentAt)) / 1000
    );
    throw new FinancialValidationError(
      `Please wait ${retryAfterSeconds}s before requesting another deletion verification code.`,
      429,
      'RESEND_COOLDOWN',
      { retryAfterSeconds }
    );
  }

  const otp = crypto.randomInt(100000, 1000000).toString();
  const otpHash = hashAdminDeleteOtp(otpKey, otp);

  await EmailService.sendAdminDeletionOtpEmail({
    recipientEmail: otpRecipient,
    adminName: adminUser.name,
    targetName: target.name,
    targetEmailMasked: maskEmail(target.email),
    otp,
  });

  const nowMs = Date.now();
  await persistEmailVerification({
    id: existingVerif?.id || generateSecureId('adm-del'),
    email: otpKey,
    name: target.name,
    passwordHash: 'admin-delete-otp',
    otpHash,
    purpose: 'admin_delete',
    expiresAt: nowMs + DELETION_OTP_TTL_MS,
    attempts: 0,
    verified: false,
    lastSentAt: nowMs,
    metadata: {
      adminId: adminUser.id,
      targetUserId: target.id,
      otpRecipientMasked: maskEmail(otpRecipient),
    },
    createdAt: existingVerif?.createdAt || new Date(nowMs).toISOString(),
  });

  await persistAdminAuditLog({
    id: generateSecureId('audit'),
    actorId: adminUser.id,
    actorEmailMasked: maskEmail(adminUser.email),
    action: 'admin_delete_user_otp_requested',
    targetType: 'user',
    targetId: target.id,
    status: 'success',
    summary: `Requested deletion OTP to ${maskEmail(otpRecipient)} for target ${target.id} (${maskEmail(target.email)})`,
    createdAt: new Date(nowMs).toISOString(),
  }).catch(() => {});

  return {
    success: true,
    otpRecipientMasked: maskEmail(otpRecipient),
    message: `A 6-digit security confirmation OTP was sent to ${maskEmail(otpRecipient)}.`,
    expiresInSeconds: Math.floor(DELETION_OTP_TTL_MS / 1000),
    cooldownSeconds: Math.floor(DELETION_OTP_COOLDOWN_MS / 1000),
  };
}

export async function confirmAndSoftDeleteUser(params: {
  adminUser: IUser;
  targetUserId: string;
  otp: string;
  confirmation: string;
}) {
  const { adminUser, targetUserId, otp, confirmation } = params;
  const dateKey = getCalendarDateKey();

  const writeAudit = async (status: 'success' | 'denied' | 'error', summary: string) => {
    await persistAdminAuditLog({
      id: generateSecureId('audit'),
      actorId: adminUser.id,
      actorEmailMasked: maskEmail(adminUser.email),
      action: 'admin_delete_user',
      targetType: 'user',
      targetId: targetUserId,
      status,
      summary,
      createdAt: new Date().toISOString(),
    }).catch(() => {});
  };

  if (confirmation !== 'DELETE_USER') {
    await writeAudit('denied', `Rejected deletion for ${targetUserId}: missing explicit DELETE_USER confirmation`);
    throw new FinancialValidationError('Explicit confirmation "DELETE_USER" is required.', 400, 'CONFIRMATION_REQUIRED');
  }

  const cleanOtp = String(otp || '').trim();
  if (!/^\d{6}$/.test(cleanOtp)) {
    await writeAudit('denied', `Rejected deletion for ${targetUserId}: invalid 6-digit OTP format`);
    throw new FinancialValidationError('Verification code must be a 6-digit number.', 400, 'INVALID_OTP_FORMAT');
  }

  const target = await findUserById(targetUserId);
  if (!target || target.accountStatus === 'deleted') {
    await writeAudit('denied', `Rejected deletion for ${targetUserId}: user not found or already deleted`);
    throw new FinancialValidationError('Target account not found or already deleted.', 404);
  }
  if (target.id === adminUser.id || target.role === 'admin') {
    await writeAudit('denied', `Rejected deletion for ${targetUserId}: admin accounts protected`);
    throw new FinancialValidationError('Administrator accounts cannot be deleted.', 400, 'CANNOT_DELETE_ADMIN');
  }

  // Step 1: Atomically claim daily quota BEFORE consuming OTP or mutating account so concurrent requests cannot race past 1/day.
  try {
    await claimDailyDeletionQuotaAtomic({
      dateKey,
      targetUserId: target.id,
      adminId: adminUser.id,
    });
  } catch (err: any) {
    await writeAudit('denied', `Daily deletion limit blocked deletion of ${target.id} on ${dateKey}`);
    throw err;
  }

  // Step 2: Verify & consume deletion OTP scoped strictly to otpRecipient + targetUserId.
  // Release quota reservation ONLY if OTP validation fails so an attacker guessing bad OTPs doesn't consume quota prematurely or bypass quota.
  const otpRecipient = resolveAdminDeletionOtpEmail();
  const otpKey = buildAdminDeleteOtpKey(otpRecipient, target.id);
  const expectedHash = hashAdminDeleteOtp(otpKey, cleanOtp);

  try {
    const otpResult = await consumeEmailVerificationAtomic({
      email: otpKey,
      expectedHashes: [expectedHash],
      expectedPurpose: 'admin_delete',
      nowMs: Date.now(),
      maxAttempts: DELETION_OTP_MAX_ATTEMPTS,
    });

    if (otpResult.status !== 'consumed') {
      await releaseDailyDeletionQuotaAtomic(dateKey);
      const errMsg =
        otpResult.status === 'expired'
          ? 'Deletion OTP has expired. Request a new OTP.'
          : otpResult.status === 'max_attempts'
          ? 'Too many failed OTP attempts. Request a new OTP.'
          : otpResult.status === 'not_found'
          ? 'No active deletion OTP found. Request an OTP first.'
          : `Invalid verification code (${otpResult.status}).`;
      await writeAudit('denied', `OTP check failed for ${target.id}: ${otpResult.status}`);
      throw new FinancialValidationError(errMsg, otpResult.status === 'max_attempts' ? 429 : 400, 'INVALID_ADMIN_OTP');
    }

    // Step 3: Execute atomic soft-delete + anonymization + session revocation
    const softDeleted = await softDeleteUserAndRevokeSessionsAtomic({
      targetUserId: target.id,
      adminId: adminUser.id,
      dateKey,
    });

    await writeAudit(
      'success',
      `Soft-deleted & anonymized account ${target.id} (${maskEmail(target.email)}); preserved ledger records; quota=${dateKey}`
    );

    return {
      success: true,
      message: `Account anonymized and soft-deleted safely. Financial audit records preserved. Daily limit used for ${dateKey}.`,
      user: {
        id: softDeleted.id,
        name: softDeleted.name,
        email: softDeleted.email,
        accountStatus: softDeleted.accountStatus,
        deletedAt: softDeleted.deletedAt,
      },
      dateKey,
    };
  } catch (err) {
    // If anything failed before soft-delete completed, ensure unused 'reserved' quota is cleanly released
    const quotaNow = await getDailyDeletionQuotaStatus(dateKey).catch(() => null);
    if (quotaNow?.status === 'reserved') {
      await releaseDailyDeletionQuotaAtomic(dateKey).catch(() => {});
    }
    throw err;
  }
}
