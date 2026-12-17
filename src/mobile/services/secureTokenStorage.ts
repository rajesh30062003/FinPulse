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

  return {
    isHardwareBackedPlatform() {
      return isNative();
    },

    async getRefreshToken(): Promise<string | null> {
      if (!isNative()) {
        return nonNativeMemoryToken;
      }
      try {
        const res = await nativePlugin.get({ key: REFRESH_TOKEN_KEY });
        const val = typeof res?.value === 'string' ? res.value.trim() : '';
        return val || null;
      } catch (err) {
        if (isMissingKeyError(err)) {
          return null;
        }
        throw err;
      }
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
      await nativePlugin.set({ key: REFRESH_TOKEN_KEY, value: clean });
    },

    async clearRefreshToken(): Promise<void> {
      nonNativeMemoryToken = null;
      if (!isNative()) {
        return;
      }
      try {
        await nativePlugin.remove({ key: REFRESH_TOKEN_KEY });
      } catch (err) {
        if (!isMissingKeyError(err)) {
          throw err;
        }
      }
    },
  };
}

export const secureRefreshTokenStore = createSecureRefreshTokenStore();
