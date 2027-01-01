export interface VaultRecordEnvelope {
  v: 1;
  alg: 'AES-256-GCM';
  iv: string; // base64
  ct: string; // base64
  aad: string;
  updatedAt: string;
}

export interface VaultKeyProvider {
  getOrCreateRawKeyBase64?: () => Promise<string | null>;
  clearRawKey?: () => Promise<void>;
}

export interface VaultStorageBackend {
  getRecord<T = unknown>(store: 'keys' | 'records', key: string): Promise<T | null>;
  putRecord(store: 'keys' | 'records', key: string, value: unknown): Promise<void>;
  deleteRecord(store: 'keys' | 'records', key: string): Promise<void>;
  listKeys(store: 'keys' | 'records'): Promise<string[]>;
  clearStore(store: 'keys' | 'records'): Promise<void>;
}

const DB_NAME = 'finpulse_encrypted_vault_v1';
const DB_VERSION = 1;
const WEB_CRYPTO_KEY_RECORD = 'finpulse_web_non_extractable_aes_key_v1';

function toBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function fromBase64(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

export function createMemoryVaultBackend(): VaultStorageBackend {
  const keys = new Map<string, unknown>();
  const records = new Map<string, unknown>();
  const select = (store: 'keys' | 'records') => (store === 'keys' ? keys : records);

  return {
    async getRecord<T = unknown>(store: 'keys' | 'records', key: string): Promise<T | null> {
      return (select(store).get(key) as T | undefined) ?? null;
    },
    async putRecord(store: 'keys' | 'records', key: string, value: unknown): Promise<void> {
      select(store).set(key, value);
    },
    async deleteRecord(store: 'keys' | 'records', key: string): Promise<void> {
      select(store).delete(key);
    },
    async listKeys(store: 'keys' | 'records'): Promise<string[]> {
      return Array.from(select(store).keys());
    },
    async clearStore(store: 'keys' | 'records'): Promise<void> {
      select(store).clear();
    },
  };
}

export function createIndexedDbVaultBackend(dbName: string = DB_NAME): VaultStorageBackend | null {
  if (typeof indexedDB === 'undefined') {
    return null;
  }

  let dbPromise: Promise<IDBDatabase> | null = null;

  const openDb = (): Promise<IDBDatabase> => {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      try {
        const req = indexedDB.open(dbName, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('keys')) {
            db.createObjectStore('keys');
          }
          if (!db.objectStoreNames.contains('records')) {
            db.createObjectStore('records');
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => {
          dbPromise = null;
          reject(req.error || new Error('Failed to open IndexedDB vault'));
        };
      } catch (err) {
        dbPromise = null;
        reject(err);
      }
    });
    return dbPromise;
  };

  return {
    async getRecord<T = unknown>(store: 'keys' | 'records', key: string): Promise<T | null> {
      const db = await openDb();
      return new Promise<T | null>((resolve, reject) => {
        const tx = db.transaction(store, 'readonly');
        const req = tx.objectStore(store).get(key);
        req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
        req.onerror = () => reject(req.error || new Error(`Failed reading ${store}:${key}`));
      });
    },
    async putRecord(store: 'keys' | 'records', key: string, value: unknown): Promise<void> {
      const db = await openDb();
      return new Promise<void>((resolve, reject) => {
        const tx = db.transaction(store, 'readwrite');
        tx.objectStore(store).put(value, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error(`Failed writing ${store}:${key}`));
      });
    },
    async deleteRecord(store: 'keys' | 'records', key: string): Promise<void> {
      const db = await openDb();
      return new Promise<void>((resolve, reject) => {
        const tx = db.transaction(store, 'readwrite');
        tx.objectStore(store).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error(`Failed deleting ${store}:${key}`));
      });
    },
    async listKeys(store: 'keys' | 'records'): Promise<string[]> {
      const db = await openDb();
      return new Promise<string[]>((resolve, reject) => {
        const tx = db.transaction(store, 'readonly');
        const req = tx.objectStore(store).getAllKeys();
        req.onsuccess = () => resolve((req.result || []).map(String));
        req.onerror = () => reject(req.error || new Error(`Failed listing ${store}`));
      });
    },
    async clearStore(store: 'keys' | 'records'): Promise<void> {
      const db = await openDb();
      return new Promise<void>((resolve, reject) => {
        const tx = db.transaction(store, 'readwrite');
        tx.objectStore(store).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error(`Failed clearing ${store}`));
      });
    },
  };
}

export interface EncryptedVault {
  setItem<T>(scope: string, userId: string, key: string, value: T): Promise<void>;
  getItem<T>(scope: string, userId: string, key: string): Promise<T | null>;
  removeItem(scope: string, userId: string, key: string): Promise<void>;
  clearUserScope(userId: string): Promise<void>;
  clearAll(): Promise<void>;
}

export function createEncryptedVault(options?: {
  backend?: VaultStorageBackend | null;
  keyProvider?: VaultKeyProvider;
}): EncryptedVault {
  let backend: VaultStorageBackend | null = options?.backend ?? null;
  let memoryFallback: VaultStorageBackend | null = null;
  let cachedCryptoKey: CryptoKey | null = null;
  let keyInitPromise: Promise<CryptoKey> | null = null;

  const getBackend = (): VaultStorageBackend => {
    if (backend) return backend;
    const idb = createIndexedDbVaultBackend();
    if (idb) {
      backend = idb;
      return idb;
    }
    if (!memoryFallback) {
      memoryFallback = createMemoryVaultBackend();
    }
    return memoryFallback;
  };

  const getSubtle = (): SubtleCrypto => {
    if (typeof crypto === 'undefined' || !crypto.subtle) {
      throw new Error('WebCrypto SubtleCrypto is required for encrypted offline storage.');
    }
    return crypto.subtle;
  };

  const resolveCryptoKey = async (): Promise<CryptoKey> => {
    if (cachedCryptoKey) return cachedCryptoKey;
    if (keyInitPromise) return keyInitPromise;

    keyInitPromise = (async () => {
      const subtle = getSubtle();

      // 1. Android Keystore-backed key provider (or injected key provider)
      if (options?.keyProvider?.getOrCreateRawKeyBase64) {
        const rawB64 = await options.keyProvider.getOrCreateRawKeyBase64();
        if (rawB64) {
          const rawBytes = fromBase64(rawB64);
          const key = await subtle.importKey(
            'raw',
            toArrayBuffer(rawBytes),
            { name: 'AES-GCM', length: 256 },
            false, // non-extractable once imported into WebCrypto
            ['encrypt', 'decrypt']
          );
          cachedCryptoKey = key;
          return key;
        }
      }

      // 2. Web browser: Non-extractable CryptoKey persisted directly in IndexedDB
      const store = getBackend();
      const existing = await store.getRecord<CryptoKey>('keys', WEB_CRYPTO_KEY_RECORD);
      if (existing) {
        cachedCryptoKey = existing;
        return existing;
      }

      const generated = await subtle.generateKey(
        { name: 'AES-GCM', length: 256 },
        false, // Strictly non-extractable
        ['encrypt', 'decrypt']
      );
      await store.putRecord('keys', WEB_CRYPTO_KEY_RECORD, generated);
      cachedCryptoKey = generated;
      return generated;
    })().finally(() => {
      keyInitPromise = null;
    });

    return keyInitPromise;
  };

  const buildStorageKey = (scope: string, userId: string, key: string) =>
    `v1:${scope}:${userId}:${key}`;

  const buildAad = (scope: string, userId: string, key: string) =>
    `finpulse-vault:v1:${scope}:${userId}:${key}`;

  return {
    async setItem<T>(scope: string, userId: string, key: string, value: T): Promise<void> {
      const subtle = getSubtle();
      const cryptoKey = await resolveCryptoKey();
      const store = getBackend();
      const storageKey = buildStorageKey(scope, userId, key);
      const aadText = buildAad(scope, userId, key);

      const iv = new Uint8Array(12);
      crypto.getRandomValues(iv);
      const plaintextBytes = new TextEncoder().encode(JSON.stringify(value));
      const aadBytes = new TextEncoder().encode(aadText);

      const cipherBuf = await subtle.encrypt(
        { name: 'AES-GCM', iv: toArrayBuffer(iv), additionalData: toArrayBuffer(aadBytes) },
        cryptoKey,
        toArrayBuffer(plaintextBytes)
      );

      const envelope: VaultRecordEnvelope = {
        v: 1,
        alg: 'AES-256-GCM',
        iv: toBase64(iv),
        ct: toBase64(new Uint8Array(cipherBuf)),
        aad: aadText,
        updatedAt: new Date().toISOString(),
      };

      await store.putRecord('records', storageKey, envelope);
    },

    async getItem<T>(scope: string, userId: string, key: string): Promise<T | null> {
      const store = getBackend();
      const storageKey = buildStorageKey(scope, userId, key);
      const envelope = await store.getRecord<VaultRecordEnvelope>('records', storageKey);
      if (!envelope || envelope.v !== 1 || !envelope.iv || !envelope.ct) {
        return null;
      }

      const expectedAad = buildAad(scope, userId, key);
      if (envelope.aad !== expectedAad) {
        return null;
      }

      try {
        const subtle = getSubtle();
        const cryptoKey = await resolveCryptoKey();
        const iv = fromBase64(envelope.iv);
        const ct = fromBase64(envelope.ct);
        const aadBytes = new TextEncoder().encode(expectedAad);
        const plainBuf = await subtle.decrypt(
          { name: 'AES-GCM', iv: toArrayBuffer(iv), additionalData: toArrayBuffer(aadBytes) },
          cryptoKey,
          toArrayBuffer(ct)
        );
        const json = new TextDecoder().decode(plainBuf);
        return JSON.parse(json) as T;
      } catch {
        // Tampered ciphertext or key mismatch fails closed
        return null;
      }
    },

    async removeItem(scope: string, userId: string, key: string): Promise<void> {
      const store = getBackend();
      await store.deleteRecord('records', buildStorageKey(scope, userId, key));
    },

    async clearUserScope(userId: string): Promise<void> {
      const store = getBackend();
      const keys = await store.listKeys('records');
      const marker = `:${userId}:`;
      await Promise.all(
        keys
          .filter((k) => k.includes(marker))
          .map((k) => store.deleteRecord('records', k))
      );
    },

    async clearAll(): Promise<void> {
      cachedCryptoKey = null;
      const store = getBackend();
      await store.clearStore('records');
      await store.clearStore('keys');
      if (options?.keyProvider?.clearRawKey) {
        await options.keyProvider.clearRawKey();
      }
    },
  };
}

/**
 * Generates a random 256-bit AES key encoded as base64 (for Keystore storage on Android).
 */
export function generateRandomAes256KeyBase64(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return toBase64(bytes);
}
