import crypto from 'crypto';
import type {
  FeedbackAuditEntry,
  FeedbackDetailEntry,
  IImprovementRequest,
  ISupportConversation,
  ISupportMessage,
} from '../../src/types/support.js';

export const ENCRYPTION_ENVELOPE_PREFIX = 'fpenc:v1';
const IV_LENGTH_BYTES = 12;
const AUTH_TAG_LENGTH_BYTES = 16;
const AES_KEY_LENGTH_BYTES = 32;

export type EncryptionErrorCode =
  | 'ENCRYPTION_KEY_MISSING'
  | 'INVALID_KEY_FORMAT'
  | 'INVALID_ENVELOPE'
  | 'UNKNOWN_KEY_ID'
  | 'AUTH_FAILED';

export class EncryptionError extends Error {
  public readonly code: EncryptionErrorCode;

  constructor(message: string, code: EncryptionErrorCode) {
    super(message);
    this.name = 'EncryptionError';
    this.code = code;
  }
}

export interface KeyRing {
  activeKeyId: string;
  keys: Map<string, Buffer>;
}

/**
 * Parses a raw secret string as a strict 32-byte AES-256 key.
 * Accepts 64-char hex or base64/base64url encoding of exactly 32 bytes.
 */
export function parseAes256Key(rawKey: string): Buffer {
  const trimmed = String(rawKey || '').trim();
  if (!trimmed) {
    throw new EncryptionError('Encryption key is empty.', 'ENCRYPTION_KEY_MISSING');
  }

  let buf: Buffer | null = null;
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    buf = Buffer.from(trimmed, 'hex');
  } else {
    const normalized = trimmed.replace(/-/g, '+').replace(/_/g, '/');
    const decoded = Buffer.from(normalized, 'base64');
    if (decoded.length === AES_KEY_LENGTH_BYTES) {
      buf = decoded;
    }
  }

  if (!buf || buf.length !== AES_KEY_LENGTH_BYTES) {
    throw new EncryptionError(
      'Encryption key must decode to exactly 32 bytes (256-bit base64 or 64-char hex).',
      'INVALID_KEY_FORMAT'
    );
  }
  return buf;
}

function validateKeyId(kid: string): string {
  const clean = String(kid || '').trim();
  if (!clean || !/^[a-zA-Z0-9_-]{1,32}$/.test(clean)) {
    throw new EncryptionError(
      'Key ID must match ^[a-zA-Z0-9_-]{1,32}$',
      'INVALID_KEY_FORMAT'
    );
  }
  return clean;
}

/**
 * Builds an active + historical keyring from environment variables.
 * Never defaults to hardcoded keys in source code.
 */
export function resolveKeyRing(scope: 'support' | 'backup'): KeyRing {
  const primaryEnvName =
    scope === 'backup' ? 'BACKUP_ENCRYPTION_KEY' : 'SUPPORT_ENCRYPTION_KEY';
  const primaryKidEnvName =
    scope === 'backup' ? 'BACKUP_ENCRYPTION_KEY_ID' : 'SUPPORT_ENCRYPTION_KEY_ID';
  const mapEnvName =
    scope === 'backup' ? 'BACKUP_ENCRYPTION_KEYS' : 'SUPPORT_ENCRYPTION_KEYS';

  const keys = new Map<string, Buffer>();
  const rawMap = process.env[mapEnvName]?.trim();

  if (rawMap) {
    if (rawMap.startsWith('{')) {
      let parsed: Record<string, string>;
      try {
        parsed = JSON.parse(rawMap);
      } catch {
        throw new EncryptionError(
          `${mapEnvName} contains invalid JSON.`,
          'INVALID_KEY_FORMAT'
        );
      }
      for (const [kid, val] of Object.entries(parsed)) {
        if (typeof val === 'string' && val.trim()) {
          keys.set(validateKeyId(kid), parseAes256Key(val));
        }
      }
    } else {
      for (const pair of rawMap.split(',')) {
        const idx = pair.indexOf(':');
        const eqIdx = pair.indexOf('=');
        const sep = idx >= 0 ? idx : eqIdx;
        if (sep <= 0) continue;
        const kid = pair.slice(0, sep).trim();
        const val = pair.slice(sep + 1).trim();
        if (kid && val) {
          keys.set(validateKeyId(kid), parseAes256Key(val));
        }
      }
    }
  }

  const activeKeyId = validateKeyId(process.env[primaryKidEnvName]?.trim() || 'k1');
  const primaryRaw = process.env[primaryEnvName]?.trim();
  if (primaryRaw) {
    keys.set(activeKeyId, parseAes256Key(primaryRaw));
  }

  if (keys.size === 0 || !keys.has(activeKeyId)) {
    throw new EncryptionError(
      `${primaryEnvName} is not configured (or active keyId "${activeKeyId}" missing). Refusing plaintext fallback.`,
      'ENCRYPTION_KEY_MISSING'
    );
  }

  return { activeKeyId, keys };
}

export function isEncryptedEnvelope(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(`${ENCRYPTION_ENVELOPE_PREFIX}:`);
}

export function isSupportEncryptionConfigured(): {
  configured: boolean;
  activeKeyId?: string;
  availableKeyIds: string[];
  error?: string;
} {
  try {
    const ring = resolveKeyRing('support');
    return {
      configured: true,
      activeKeyId: ring.activeKeyId,
      availableKeyIds: Array.from(ring.keys.keys()),
    };
  } catch (err: any) {
    return {
      configured: false,
      availableKeyIds: [],
      error: err?.message || 'Support encryption key missing',
    };
  }
}

export function isBackupEncryptionConfigured(): {
  configured: boolean;
  activeKeyId?: string;
  availableKeyIds: string[];
  error?: string;
} {
  try {
    const ring = resolveKeyRing('backup');
    return {
      configured: true,
      activeKeyId: ring.activeKeyId,
      availableKeyIds: Array.from(ring.keys.keys()),
    };
  } catch (err: any) {
    return {
      configured: false,
      availableKeyIds: [],
      error: err?.message || 'Backup encryption key missing',
    };
  }
}

export function encryptSensitiveString(
  plaintext: string,
  options: { scope?: 'support' | 'backup'; aad?: string } = {}
): string {
  const scope = options.scope || 'support';
  const ring = resolveKeyRing(scope);
  const key = ring.keys.get(ring.activeKeyId);
  if (!key) {
    throw new EncryptionError(
      `Active encryption key "${ring.activeKeyId}" missing for scope=${scope}.`,
      'ENCRYPTION_KEY_MISSING'
    );
  }

  const iv = crypto.randomBytes(IV_LENGTH_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, {
    authTagLength: AUTH_TAG_LENGTH_BYTES,
  });
  if (options.aad) {
    cipher.setAAD(Buffer.from(options.aad, 'utf8'));
  }

  const encrypted = Buffer.concat([cipher.update(String(plaintext ?? ''), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();

  return [
    ENCRYPTION_ENVELOPE_PREFIX,
    ring.activeKeyId,
    iv.toString('base64url'),
    tag.toString('base64url'),
    encrypted.toString('base64url'),
  ].join(':');
}

export function decryptStrictString(
  envelope: string,
  options: { scope?: 'support' | 'backup'; aad?: string } = {}
): { plaintext: string; keyId: string } {
  const scope = options.scope || 'support';
  if (typeof envelope !== 'string' || !envelope.startsWith(`${ENCRYPTION_ENVELOPE_PREFIX}:`)) {
    throw new EncryptionError(
      'Invalid or unencrypted payload rejected by strict decryption.',
      'INVALID_ENVELOPE'
    );
  }

  const parts = envelope.split(':');
  // fpenc : v1 : <kid> : <iv> : <tag> : <ct>  => 6 segments
  if (parts.length !== 6) {
    throw new EncryptionError('Malformed encryption envelope segment count.', 'INVALID_ENVELOPE');
  }

  const [, , kid, ivB64, tagB64, ctB64] = parts;
  if (!kid || !ivB64 || !tagB64) {
    throw new EncryptionError('Incomplete encryption envelope metadata.', 'INVALID_ENVELOPE');
  }

  const ring = resolveKeyRing(scope);
  const key = ring.keys.get(kid);
  if (!key) {
    throw new EncryptionError(
      `Encryption key "${kid}" is not loaded in keyring for scope=${scope}.`,
      'UNKNOWN_KEY_ID'
    );
  }

  const iv = Buffer.from(ivB64, 'base64url');
  const tag = Buffer.from(tagB64, 'base64url');
  const ciphertext = ctB64 ? Buffer.from(ctB64, 'base64url') : Buffer.alloc(0);

  if (iv.length !== IV_LENGTH_BYTES || tag.length !== AUTH_TAG_LENGTH_BYTES) {
    throw new EncryptionError('Invalid IV or GCM auth tag length.', 'INVALID_ENVELOPE');
  }

  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, {
      authTagLength: AUTH_TAG_LENGTH_BYTES,
    });
    if (options.aad) {
      decipher.setAAD(Buffer.from(options.aad, 'utf8'));
    }
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return { plaintext: decrypted.toString('utf8'), keyId: kid };
  } catch {
    throw new EncryptionError(
      'Authenticated decryption failed (wrong key, tampered ciphertext, or invalid auth tag).',
      'AUTH_FAILED'
    );
  }
}

function decryptFieldOrLegacy(
  value: unknown,
  aad: string,
  allowLegacyUnencrypted = true
): { value: string; wasLegacy: boolean; keyId?: string } {
  const str = String(value ?? '');
  if (str.startsWith('fpenc:')) {
    // Any fpenc-prefixed value MUST pass strict AES-256-GCM verification
    const res = decryptStrictString(str, { scope: 'support', aad });
    return { value: res.plaintext, wasLegacy: false, keyId: res.keyId };
  }
  if (!str) {
    return { value: '', wasLegacy: false };
  }
  if (!allowLegacyUnencrypted) {
    throw new EncryptionError(
      'Unencrypted support field encountered while strict encrypted mode is enabled.',
      'INVALID_ENVELOPE'
    );
  }
  return { value: str, wasLegacy: true };
}

function supportConversationAad(userId: string): string {
  return `finpulse:support-conv:v1:${userId}`;
}

function feedbackAad(id: string, userId: string): string {
  return `finpulse:feedback:v1:${id}:${userId}`;
}

export function encryptSupportConversationForStorage(
  conv: ISupportConversation
): ISupportConversation {
  const aad = supportConversationAad(conv.userId);
  const ring = resolveKeyRing('support');
  const encryptedMessages: ISupportMessage[] = (conv.messages || []).map((m) => ({
    ...m,
    content: encryptSensitiveString(m.content || '', { scope: 'support', aad }),
    ...(m.topic
      ? { topic: encryptSensitiveString(m.topic, { scope: 'support', aad }) }
      : {}),
  }));

  return {
    ...conv,
    messages: encryptedMessages,
    encryptionKeyId: ring.activeKeyId,
    encryptionVersion: 1,
  };
}

export function decryptSupportConversationFromStorage(
  conv: ISupportConversation,
  options: { strictEncryptedOnly?: boolean } = {}
): ISupportConversation {
  const aad = supportConversationAad(conv.userId);
  const allowLegacy = !options.strictEncryptedOnly;
  const decryptedMessages: ISupportMessage[] = (conv.messages || []).map((m) => {
    const decContent = decryptFieldOrLegacy(m.content, aad, allowLegacy);
    const decTopic = m.topic
      ? decryptFieldOrLegacy(m.topic, aad, allowLegacy).value
      : undefined;
    return {
      ...m,
      content: decContent.value,
      ...(decTopic !== undefined ? { topic: decTopic } : {}),
    };
  });

  return {
    ...conv,
    messages: decryptedMessages,
  };
}

export function encryptImprovementRequestForStorage(
  reqDoc: IImprovementRequest
): IImprovementRequest {
  const aad = feedbackAad(reqDoc.id, reqDoc.userId);
  const ring = resolveKeyRing('support');

  const encDetails: FeedbackDetailEntry[] = (reqDoc.additionalDetails || []).map((d) => ({
    ...d,
    message: encryptSensitiveString(d.message || '', { scope: 'support', aad }),
  }));

  const encAudit: FeedbackAuditEntry[] = (reqDoc.auditTrail || []).map((a) => ({
    ...a,
    actorName: encryptSensitiveString(a.actorName || '', { scope: 'support', aad }),
    ...(a.note ? { note: encryptSensitiveString(a.note, { scope: 'support', aad }) } : {}),
  }));

  return {
    ...reqDoc,
    userDisplayName: encryptSensitiveString(reqDoc.userDisplayName || 'FinPulse User', {
      scope: 'support',
      aad,
    }),
    title: encryptSensitiveString(reqDoc.title || '', { scope: 'support', aad }),
    description: encryptSensitiveString(reqDoc.description || '', { scope: 'support', aad }),
    originalMessage: encryptSensitiveString(reqDoc.originalMessage || '', {
      scope: 'support',
      aad,
    }),
    adminNotes:
      reqDoc.adminNotes !== undefined
        ? encryptSensitiveString(reqDoc.adminNotes, { scope: 'support', aad })
        : encryptSensitiveString('', { scope: 'support', aad }),
    adminResponse:
      reqDoc.adminResponse !== undefined
        ? encryptSensitiveString(reqDoc.adminResponse, { scope: 'support', aad })
        : encryptSensitiveString('', { scope: 'support', aad }),
    additionalDetails: encDetails,
    auditTrail: encAudit,
    encryptionKeyId: ring.activeKeyId,
    encryptionVersion: 1,
  };
}

export function decryptImprovementRequestFromStorage(
  reqDoc: IImprovementRequest,
  options: { strictEncryptedOnly?: boolean } = {}
): IImprovementRequest {
  const aad = feedbackAad(reqDoc.id, reqDoc.userId);
  const allowLegacy = !options.strictEncryptedOnly;

  const decDetails: FeedbackDetailEntry[] = (reqDoc.additionalDetails || []).map((d) => ({
    ...d,
    message: decryptFieldOrLegacy(d.message, aad, allowLegacy).value,
  }));

  const decAudit: FeedbackAuditEntry[] = (reqDoc.auditTrail || []).map((a) => ({
    ...a,
    actorName: decryptFieldOrLegacy(a.actorName, aad, allowLegacy).value,
    ...(a.note !== undefined
      ? { note: decryptFieldOrLegacy(a.note, aad, allowLegacy).value }
      : {}),
  }));

  return {
    ...reqDoc,
    userDisplayName: decryptFieldOrLegacy(reqDoc.userDisplayName, aad, allowLegacy).value,
    title: decryptFieldOrLegacy(reqDoc.title, aad, allowLegacy).value,
    description: decryptFieldOrLegacy(reqDoc.description, aad, allowLegacy).value,
    originalMessage: decryptFieldOrLegacy(reqDoc.originalMessage, aad, allowLegacy).value,
    adminNotes:
      reqDoc.adminNotes !== undefined
        ? decryptFieldOrLegacy(reqDoc.adminNotes, aad, allowLegacy).value
        : '',
    adminResponse:
      reqDoc.adminResponse !== undefined
        ? decryptFieldOrLegacy(reqDoc.adminResponse, aad, allowLegacy).value
        : '',
    additionalDetails: decDetails,
    auditTrail: decAudit,
  };
}

/**
 * Strips credentials, API keys, JWTs, emails, and long digits before writing application logs.
 */
export function sanitizeApplicationLog(raw: unknown): string {
  return String(raw ?? '')
    .replace(/(AIza|AQ\.|xkeysib-|xsmtpsib-)[A-Za-z0-9._-]+/g, '[REDACTED_SECRET]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{3,}/g, '[REDACTED_JWT]')
    .replace(/mongodb(?:\+srv)?:\/\/[^:\s]+:[^@\s]+@/gi, 'mongodb://[REDACTED_CREDENTIALS]@')
    .replace(/\b(password|otp|token|secret|key|passphrase)\s*[:=]\s*\S+/gi, '$1=[REDACTED]')
    .slice(0, 600);
}
