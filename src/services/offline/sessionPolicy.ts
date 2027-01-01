import type { IUser } from '../../types';

export const INACTIVITY_LIMIT_MS = 48 * 60 * 60 * 1000; // 48 hours
export const DEFAULT_SERVER_LEASE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000; // 5 minutes tolerance

export interface PersistedSessionRecord {
  version: 1;
  user: IUser;
  deviceId: string;
  lastActivityAt: number;
  lastServerVerifiedAt: number;
  offlineLeaseExpiresAt: number;
  requiresOtpReauth: boolean;
  integrityDigest: string;
}

export type SessionPolicyReason =
  | 'valid'
  | 'missing'
  | 'integrity_invalid'
  | 'inactivity_expired'
  | 'lease_expired'
  | 'otp_reauth_required';

export interface SessionEvaluation {
  valid: boolean;
  reason: SessionPolicyReason;
  requiresOtpReauth: boolean;
  inactiveDurationMs?: number;
  remainingLeaseMs?: number;
}

async function sha256Hex(input: string): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const data = new TextEncoder().encode(input);
    const hashBuf = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(hashBuf))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  // Deterministic fallback hash only if WebCrypto subtle is unavailable
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

function canonicalSessionPayload(record: Omit<PersistedSessionRecord, 'integrityDigest'>): string {
  return JSON.stringify({
    v: record.version,
    uid: record.user?.id || '',
    email: (record.user?.email || '').toLowerCase().trim(),
    did: record.deviceId,
    la: record.lastActivityAt,
    lsv: record.lastServerVerifiedAt,
    ole: record.offlineLeaseExpiresAt,
    otp: Boolean(record.requiresOtpReauth),
  });
}

export function sanitizeUserForSessionStorage(user: IUser): IUser {
  return {
    id: String(user.id),
    name: String(user.name || ''),
    email: String(user.email || ''),
    role: user.role,
    isAdmin: Boolean(user.isAdmin),
    isVerified: Boolean(user.isVerified),
    currency: String(user.currency || 'INR'),
    monthlyBudgetInPaise: Number(user.monthlyBudgetInPaise) || 4000000,
    reminderDayOfMonth: Number(user.reminderDayOfMonth) || 25,
    emailNotificationsEnabled: user.emailNotificationsEnabled !== false,
    createdAt: String(user.createdAt || ''),
  };
}

export function resolveLeaseExpiryMs(serverExpiresAt?: string | number | null, nowMs: number = Date.now()): number {
  const maxAllowed = nowMs + DEFAULT_SERVER_LEASE_MS;
  if (typeof serverExpiresAt === 'number' && Number.isFinite(serverExpiresAt) && serverExpiresAt > nowMs) {
    return Math.min(serverExpiresAt, maxAllowed);
  }
  if (typeof serverExpiresAt === 'string' && serverExpiresAt.trim()) {
    const parsed = Date.parse(serverExpiresAt);
    if (Number.isFinite(parsed) && parsed > nowMs) {
      return Math.min(parsed, maxAllowed);
    }
  }
  return maxAllowed;
}

export async function createPersistedSessionRecord(params: {
  user: IUser;
  deviceId: string;
  serverExpiresAt?: string | number | null;
  nowMs?: number;
}): Promise<PersistedSessionRecord> {
  const nowMs = params.nowMs ?? Date.now();
  const safeUser = sanitizeUserForSessionStorage(params.user);
  const base: Omit<PersistedSessionRecord, 'integrityDigest'> = {
    version: 1,
    user: safeUser,
    deviceId: params.deviceId,
    lastActivityAt: nowMs,
    lastServerVerifiedAt: nowMs,
    offlineLeaseExpiresAt: resolveLeaseExpiryMs(params.serverExpiresAt, nowMs),
    requiresOtpReauth: false,
  };
  const integrityDigest = await sha256Hex(canonicalSessionPayload(base));
  return { ...base, integrityDigest };
}

export async function verifySessionIntegrity(record: PersistedSessionRecord | null | undefined): Promise<boolean> {
  if (!record || typeof record !== 'object' || record.version !== 1) {
    return false;
  }
  if (!record.user?.id || !record.user?.email || !record.deviceId) {
    return false;
  }
  if (
    !Number.isFinite(record.lastActivityAt) ||
    !Number.isFinite(record.lastServerVerifiedAt) ||
    !Number.isFinite(record.offlineLeaseExpiresAt) ||
    record.lastActivityAt <= 0 ||
    record.lastServerVerifiedAt <= 0 ||
    record.offlineLeaseExpiresAt <= 0
  ) {
    return false;
  }
  if (record.offlineLeaseExpiresAt < record.lastServerVerifiedAt) {
    return false;
  }
  if (typeof record.integrityDigest !== 'string' || !record.integrityDigest) {
    return false;
  }
  const expected = await sha256Hex(
    canonicalSessionPayload({
      version: record.version,
      user: record.user,
      deviceId: record.deviceId,
      lastActivityAt: record.lastActivityAt,
      lastServerVerifiedAt: record.lastServerVerifiedAt,
      offlineLeaseExpiresAt: record.offlineLeaseExpiresAt,
      requiresOtpReauth: record.requiresOtpReauth,
    })
  );
  return expected === record.integrityDigest;
}

export async function evaluateSessionPolicy(
  record: PersistedSessionRecord | null | undefined,
  nowMs: number = Date.now()
): Promise<SessionEvaluation> {
  if (!record) {
    return { valid: false, reason: 'missing', requiresOtpReauth: false };
  }

  const intact = await verifySessionIntegrity(record);
  if (!intact) {
    return { valid: false, reason: 'integrity_invalid', requiresOtpReauth: false };
  }

  // Fail closed on implausible future timestamps (clock rollback/tampering)
  if (
    record.lastActivityAt > nowMs + MAX_CLOCK_SKEW_MS ||
    record.lastServerVerifiedAt > nowMs + MAX_CLOCK_SKEW_MS
  ) {
    return { valid: false, reason: 'integrity_invalid', requiresOtpReauth: true };
  }

  if (nowMs > record.offlineLeaseExpiresAt) {
    return {
      valid: false,
      reason: 'lease_expired',
      requiresOtpReauth: false,
      remainingLeaseMs: 0,
    };
  }

  if (record.requiresOtpReauth) {
    return {
      valid: false,
      reason: 'otp_reauth_required',
      requiresOtpReauth: true,
      inactiveDurationMs: Math.max(0, nowMs - record.lastActivityAt),
      remainingLeaseMs: Math.max(0, record.offlineLeaseExpiresAt - nowMs),
    };
  }

  const inactiveDurationMs = Math.max(0, nowMs - record.lastActivityAt);
  if (inactiveDurationMs > INACTIVITY_LIMIT_MS) {
    return {
      valid: false,
      reason: 'inactivity_expired',
      requiresOtpReauth: true,
      inactiveDurationMs,
      remainingLeaseMs: Math.max(0, record.offlineLeaseExpiresAt - nowMs),
    };
  }

  return {
    valid: true,
    reason: 'valid',
    requiresOtpReauth: false,
    inactiveDurationMs,
    remainingLeaseMs: Math.max(0, record.offlineLeaseExpiresAt - nowMs),
  };
}

/**
 * Updates `lastActivityAt` ONLY if the session is currently valid.
 * Never extends `lastServerVerifiedAt` or `offlineLeaseExpiresAt` offline.
 */
export async function touchSessionActivity(
  record: PersistedSessionRecord,
  nowMs: number = Date.now()
): Promise<{ updated: PersistedSessionRecord; evaluation: SessionEvaluation }> {
  const evaluation = await evaluateSessionPolicy(record, nowMs);
  if (!evaluation.valid) {
    if (evaluation.reason === 'inactivity_expired' && !record.requiresOtpReauth) {
      const flagged = await markSessionRequiresOtpReauth(record);
      return { updated: flagged, evaluation };
    }
    return { updated: record, evaluation };
  }

  const nextBase: Omit<PersistedSessionRecord, 'integrityDigest'> = {
    version: 1,
    user: record.user,
    deviceId: record.deviceId,
    lastActivityAt: Math.max(record.lastActivityAt, nowMs),
    lastServerVerifiedAt: record.lastServerVerifiedAt,
    offlineLeaseExpiresAt: record.offlineLeaseExpiresAt, // Strictly non-extendable offline
    requiresOtpReauth: false,
  };
  const integrityDigest = await sha256Hex(canonicalSessionPayload(nextBase));
  return {
    updated: { ...nextBase, integrityDigest },
    evaluation,
  };
}

export async function markSessionRequiresOtpReauth(
  record: PersistedSessionRecord
): Promise<PersistedSessionRecord> {
  const nextBase: Omit<PersistedSessionRecord, 'integrityDigest'> = {
    version: 1,
    user: record.user,
    deviceId: record.deviceId,
    lastActivityAt: record.lastActivityAt,
    lastServerVerifiedAt: record.lastServerVerifiedAt,
    offlineLeaseExpiresAt: record.offlineLeaseExpiresAt,
    requiresOtpReauth: true,
  };
  const integrityDigest = await sha256Hex(canonicalSessionPayload(nextBase));
  return { ...nextBase, integrityDigest };
}

export async function refreshServerVerifiedSession(
  existing: PersistedSessionRecord | null | undefined,
  params: {
    user: IUser;
    deviceId: string;
    serverExpiresAt?: string | number | null;
    nowMs?: number;
  }
): Promise<PersistedSessionRecord> {
  const nowMs = params.nowMs ?? Date.now();
  return createPersistedSessionRecord({
    user: params.user,
    deviceId: existing?.deviceId || params.deviceId,
    serverExpiresAt: params.serverExpiresAt,
    nowMs,
  });
}
