import type { IUser } from '../../types';
import {
  createEncryptedVault,
  generateRandomAes256KeyBase64,
  type EncryptedVault,
  type VaultStorageBackend,
} from '../../services/offline/encryptedVault';
import {
  createPersistedSessionRecord,
  evaluateSessionPolicy,
  markSessionRequiresOtpReauth,
  refreshServerVerifiedSession,
  touchSessionActivity,
  type PersistedSessionRecord,
  type SessionEvaluation,
} from '../../services/offline/sessionPolicy';
import { secureRefreshTokenStore, type RefreshTokenStore } from './secureTokenStorage';

const VAULT_KEY_NAME = 'finpulse_native_vault_aes_key_v1';
const SESSION_META_KEY = 'finpulse_native_session_meta_v1';
const DEVICE_ID_KEY = 'finpulse_native_device_id_v1';

export function createMobileEncryptedVault(options?: {
  tokenStore?: RefreshTokenStore;
  backend?: VaultStorageBackend | null;
}): EncryptedVault {
  const tokenStore = options?.tokenStore ?? secureRefreshTokenStore;

  return createEncryptedVault({
    backend: options?.backend,
    keyProvider: tokenStore.getSecureItem && tokenStore.setSecureItem
      ? {
          async getOrCreateRawKeyBase64() {
            const existing = await tokenStore.getSecureItem!(VAULT_KEY_NAME);
            if (existing) return existing;
            const created = generateRandomAes256KeyBase64();
            await tokenStore.setSecureItem!(VAULT_KEY_NAME, created);
            return created;
          },
          async clearRawKey() {
            await tokenStore.removeSecureItem?.(VAULT_KEY_NAME);
          },
        }
      : undefined,
  });
}

export function createMobileOfflineSessionManager(options?: {
  tokenStore?: RefreshTokenStore;
  vault?: EncryptedVault;
  nowMs?: () => number;
}) {
  const tokenStore = options?.tokenStore ?? secureRefreshTokenStore;
  const vault = options?.vault ?? createMobileEncryptedVault({ tokenStore });
  const nowMs = options?.nowMs ?? (() => Date.now());

  async function getOrCreateDeviceId(): Promise<string> {
    if (tokenStore.getSecureItem && tokenStore.setSecureItem) {
      try {
        const existing = await tokenStore.getSecureItem(DEVICE_ID_KEY);
        if (existing) return existing;
        const created =
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? `android-${crypto.randomUUID()}`
            : `android-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
        await tokenStore.setSecureItem(DEVICE_ID_KEY, created);
        return created;
      } catch {
        // Fallback to encrypted vault below
      }
    }

    const fromVault = await vault.getItem<string>('device', 'current', 'device_id');
    if (fromVault) return fromVault;
    const created =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? `mob-${crypto.randomUUID()}`
        : `mob-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    await vault.setItem('device', 'current', 'device_id', created);
    return created;
  }

  async function loadSessionRecord(): Promise<PersistedSessionRecord | null> {
    if (tokenStore.getSecureItem && tokenStore.isHardwareBackedPlatform()) {
      try {
        const raw = await tokenStore.getSecureItem(SESSION_META_KEY);
        if (raw) {
          return JSON.parse(raw) as PersistedSessionRecord;
        }
      } catch {
        // Corrupted JSON or keystore error falls through to null/fail-closed
      }
    }
    return vault.getItem<PersistedSessionRecord>('auth', 'current', 'session_meta');
  }

  async function saveSessionRecord(record: PersistedSessionRecord): Promise<void> {
    await vault.setItem('auth', 'current', 'session_meta', record);
    if (tokenStore.setSecureItem) {
      try {
        await tokenStore.setSecureItem(SESSION_META_KEY, JSON.stringify(record));
      } catch {
        // Non-fatal if vault write succeeded
      }
    }
  }

  async function establishServerVerifiedSession(params: {
    user: IUser;
    serverExpiresAt?: string | number | null;
  }): Promise<PersistedSessionRecord> {
    const existing = await loadSessionRecord();
    const deviceId = await getOrCreateDeviceId();
    const record = existing
      ? await refreshServerVerifiedSession(existing, {
          user: params.user,
          deviceId,
          serverExpiresAt: params.serverExpiresAt,
          nowMs: nowMs(),
        })
      : await createPersistedSessionRecord({
          user: params.user,
          deviceId,
          serverExpiresAt: params.serverExpiresAt,
          nowMs: nowMs(),
        });
    await saveSessionRecord(record);
    return record;
  }

  async function evaluateStoredSession(): Promise<{
    record: PersistedSessionRecord | null;
    evaluation: SessionEvaluation;
  }> {
    const record = await loadSessionRecord();
    const evaluation = await evaluateSessionPolicy(record, nowMs());
    if (record && evaluation.reason === 'inactivity_expired' && !record.requiresOtpReauth) {
      const flagged = await markSessionRequiresOtpReauth(record);
      await saveSessionRecord(flagged);
      return { record: flagged, evaluation };
    }
    return { record, evaluation };
  }

  async function recordActivity(): Promise<SessionEvaluation | null> {
    const record = await loadSessionRecord();
    if (!record) return null;
    const { updated, evaluation } = await touchSessionActivity(record, nowMs());
    await saveSessionRecord(updated);
    return evaluation;
  }

  async function clearSessionRecord(): Promise<void> {
    await vault.removeItem('auth', 'current', 'session_meta');
    if (tokenStore.removeSecureItem) {
      try {
        await tokenStore.removeSecureItem(SESSION_META_KEY);
      } catch {
        // ignore missing key
      }
    }
  }

  return {
    vault,
    getOrCreateDeviceId,
    loadSessionRecord,
    saveSessionRecord,
    establishServerVerifiedSession,
    evaluateStoredSession,
    recordActivity,
    clearSessionRecord,
  };
}

export const mobileEncryptedVault = createMobileEncryptedVault();
export const mobileOfflineSession = createMobileOfflineSessionManager({
  vault: mobileEncryptedVault,
});
