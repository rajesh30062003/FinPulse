import { Capacitor } from '@capacitor/core';
import { SecureStoragePlugin } from 'capacitor-secure-storage-plugin';

const REFRESH_TOKEN_KEY = 'finpulse_native_refresh_token';

export interface NativeSecureStorageAdapter {
  get(options: { key: string }): Promise<{ value: string }>;
  set(options: { key: string; value: string }): Promise<{ value: boolean }>;
  remove(options: { key: string }): Promise<{ value: boolean }>;
}

export interface RefreshTokenStore {
  getRefreshToken(): Promise<string | null>;
  setRefreshToken(token: string): Promise<void>;
  clearRefreshToken(): Promise<void>;
  isHardwareBackedPlatform(): boolean;
  getSecureItem?(key: string): Promise<string | null>;
  setSecureItem?(key: string, value: string): Promise<void>;
  removeSecureItem?(key: string): Promise<void>;
}

function isMissingKeyError(err: unknown): boolean {
  const msg =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
      ? err
      : String((err as { message?: unknown })?.message ?? err ?? '');
  return msg.toLowerCase().includes('does not exist');
}

/**
 * Creates a refresh-token store that uses AndroidKeyStore-backed storage on native platforms
 * and strictly avoids `localStorage` / `sessionStorage` in non-native browser previews.
 */
export function createSecureRefreshTokenStore(options?: {
  isNative?: () => boolean;
  nativePlugin?: NativeSecureStorageAdapter;
}): RefreshTokenStore {
  const isNative = options?.isNative ?? (() => Capacitor.isNativePlatform());
  const nativePlugin = options?.nativePlugin ?? SecureStoragePlugin;

  // Ephemeral in-memory fallback ONLY for non-native desktop browser preview of mobile.html.
  // Never touches localStorage or sessionStorage.
  let nonNativeMemoryToken: string | null = null;
  const nonNativeMemoryItems = new Map<string, string>();

  async function getNativeKey(key: string): Promise<string | null> {
    if (!isNative()) {
      return nonNativeMemoryItems.get(key) ?? null;
    }
    try {
      const res = await nativePlugin.get({ key });
      const val = typeof res?.value === 'string' ? res.value.trim() : '';
      return val || null;
    } catch (err) {
      if (isMissingKeyError(err)) {
        return null;
      }
      throw err;
    }
  }

  async function setNativeKey(key: string, value: string): Promise<void> {
    const clean = value.trim();
    if (!clean) {
      await removeNativeKey(key);
      return;
    }
    if (!isNative()) {
      nonNativeMemoryItems.set(key, clean);
      return;
    }
    await nativePlugin.set({ key, value: clean });
  }

  async function removeNativeKey(key: string): Promise<void> {
    nonNativeMemoryItems.delete(key);
    if (!isNative()) {
      return;
    }
    try {
      await nativePlugin.remove({ key });
    } catch (err) {
      if (!isMissingKeyError(err)) {
        throw err;
      }
    }
  }

  return {
    isHardwareBackedPlatform() {
      return isNative();
    },

    async getRefreshToken(): Promise<string | null> {
      if (!isNative()) {
        return nonNativeMemoryToken;
      }
      return getNativeKey(REFRESH_TOKEN_KEY);
    },

    async setRefreshToken(token: string): Promise<void> {
      const clean = token.trim();
      if (!clean) {
        await this.clearRefreshToken();
        return;
      }
      if (!isNative()) {
        nonNativeMemoryToken = clean;
        return;
      }
      await setNativeKey(REFRESH_TOKEN_KEY, clean);
    },

    async clearRefreshToken(): Promise<void> {
      nonNativeMemoryToken = null;
      await removeNativeKey(REFRESH_TOKEN_KEY);
    },

    async getSecureItem(key: string): Promise<string | null> {
      return getNativeKey(key);
    },

    async setSecureItem(key: string, value: string): Promise<void> {
      await setNativeKey(key, value);
    },

    async removeSecureItem(key: string): Promise<void> {
      await removeNativeKey(key);
    },
  };
}

export const secureRefreshTokenStore = createSecureRefreshTokenStore();
