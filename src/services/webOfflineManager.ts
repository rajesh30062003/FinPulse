import type { IUser } from '../types';
import {
  createEncryptedVault,
  type EncryptedVault,
  type VaultStorageBackend,
} from './offline/encryptedVault';
import {
  createPersistedSessionRecord,
  evaluateSessionPolicy,
  markSessionRequiresOtpReauth,
  refreshServerVerifiedSession,
  touchSessionActivity,
  type PersistedSessionRecord,
  type SessionEvaluation,
} from './offline/sessionPolicy';
import {
  applyPendingOperationsToSnapshot,
  createSyncManager,
  generateIdempotencyKey,
  type CachedFinancialBundle,
  type PendingSyncOperation,
  type SyncEntityType,
  type SyncStatusDescriptor,
} from './offline/syncEngine';

export interface OfflineMutationCoordinator {
  getActiveUserId(): string | null;
  enqueueOfflineMutation<T>(params: {
    entityType: SyncEntityType;
    action: string;
    endpoint: string;
    method: 'POST' | 'PUT' | 'DELETE';
    payload?: Record<string, any>;
    localEntityId?: string;
    targetEntityId?: string;
    expectedUpdatedAt?: string;
    idempotencyKey?: string;
    optimisticResult: T;
    lastError?: string;
  }): Promise<T>;
  isNavigatorOffline(): boolean;
}

export interface WebOfflineTransport {
  executeRequest<T = any>(params: {
    endpoint: string;
    method: 'POST' | 'PUT' | 'DELETE';
    body?: Record<string, any>;
    idempotencyKey: string;
    expectedUpdatedAt?: string;
  }): Promise<T>;
  checkHealth: () => Promise<boolean>;
  hasAccessToken: () => boolean;
  refreshSession: () => Promise<{ user: IUser; sessionExpiresAt?: string }>;
}

export function createWebOfflineManager(options?: {
  vault?: EncryptedVault;
  backend?: VaultStorageBackend | null;
  transport?: WebOfflineTransport;
  nowMs?: () => number;
}) {
  const vault = options?.vault ?? createEncryptedVault({ backend: options?.backend });
  const nowMs = options?.nowMs ?? (() => Date.now());

  let activeUserId: string | null = null;
  let transport: WebOfflineTransport | null = options?.transport ?? null;
  let onSessionExpiredCallback: ((message?: string) => void) | undefined;
  let onSyncCompletedCallback: ((syncedCount: number) => Promise<void> | void) | undefined;
  const mutationListeners = new Set<(ops: PendingSyncOperation[]) => void>();

  function setTransport(nextTransport: WebOfflineTransport) {
    transport = nextTransport;
  }

  async function getOrCreateDeviceId(): Promise<string> {
    const fromVault = await vault.getItem<string>('device', 'web', 'device_id').catch(() => null);
    if (fromVault) return fromVault;
    const created =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? `web-${crypto.randomUUID()}`
        : `web-${nowMs()}-${Math.random().toString(36).slice(2, 10)}`;
    await vault.setItem('device', 'web', 'device_id', created).catch(() => {});
    return created;
  }

  async function loadSessionRecord(): Promise<PersistedSessionRecord | null> {
    try {
      return await vault.getItem<PersistedSessionRecord>('auth', 'current', 'session_meta');
    } catch {
      return null;
    }
  }

  async function saveSessionRecord(record: PersistedSessionRecord): Promise<void> {
    await vault.setItem('auth', 'current', 'session_meta', record).catch(() => {});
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
    await vault.removeItem('auth', 'current', 'session_meta').catch(() => {});
  }

  const syncManager = createSyncManager({
    vault,
    nowMs,
    transport: {
      async executeRequest<T = any>(params: {
        endpoint: string;
        method: 'POST' | 'PUT' | 'DELETE';
        body?: Record<string, any>;
        idempotencyKey: string;
        expectedUpdatedAt?: string;
      }): Promise<T> {
        if (!transport) {
          throw new Error('Web transport not initialized');
        }
        return transport.executeRequest<T>(params);
      },
      async checkHealth(): Promise<boolean> {
        if (!transport) return false;
        return transport.checkHealth();
      },
      async revalidateSession(): Promise<boolean> {
        const { evaluation } = await evaluateStoredSession();
        if (!evaluation.valid) return false;
        if (!transport) return false;
        if (transport.hasAccessToken()) return true;
        const res = await transport.refreshSession();
        await establishServerVerifiedSession({
          user: res.user,
          serverExpiresAt: res.sessionExpiresAt,
        });
        return true;
      },
    },
    onSessionExpired(message) {
      onSessionExpiredCallback?.(message);
    },
    async onSyncCompleted(syncedCount) {
      await onSyncCompletedCallback?.(syncedCount);
    },
  });

  async function saveCachedBundle(userId: string, bundle: CachedFinancialBundle): Promise<void> {
    if (!userId) return;
    await vault.setItem('financial', userId, 'snapshot_v1', bundle).catch(() => {});
  }

  async function loadCachedBundle(userId: string): Promise<CachedFinancialBundle | null> {
    if (!userId) return null;
    return vault.getItem<CachedFinancialBundle>('financial', userId, 'snapshot_v1').catch(() => null);
  }

  function setHandlers(handlers: {
    onSessionExpired?: (message?: string) => void;
    onSyncCompleted?: (syncedCount: number) => Promise<void> | void;
  }) {
    onSessionExpiredCallback = handlers.onSessionExpired;
    onSyncCompletedCallback = handlers.onSyncCompleted;
  }

  async function bindUser(userId: string | null): Promise<PendingSyncOperation[]> {
    activeUserId = userId;
    const ops = await syncManager.bindUser(userId);
    for (const listener of mutationListeners) {
      listener(ops);
    }
    return ops;
  }

  function projectBundle(base: CachedFinancialBundle): CachedFinancialBundle {
    return applyPendingOperationsToSnapshot(base, syncManager.getOperations());
  }

  const mutationCoordinator: OfflineMutationCoordinator = {
    getActiveUserId: () => activeUserId,
    isNavigatorOffline: () =>
      typeof navigator !== 'undefined' && navigator.onLine === false,
    async enqueueOfflineMutation<T>(params: {
      entityType: SyncEntityType;
      action: string;
      endpoint: string;
      method: 'POST' | 'PUT' | 'DELETE';
      payload?: Record<string, any>;
      localEntityId?: string;
      targetEntityId?: string;
      expectedUpdatedAt?: string;
      idempotencyKey?: string;
      optimisticResult: T;
      lastError?: string;
    }): Promise<T> {
      const uid = activeUserId;
      if (!uid) {
        throw new Error('Authentication required before saving financial changes.');
      }
      await syncManager.enqueue({
        userId: uid,
        entityType: params.entityType,
        action: params.action,
        endpoint: params.endpoint,
        method: params.method,
        payload: params.payload,
        localEntityId: params.localEntityId,
        targetEntityId: params.targetEntityId,
        expectedUpdatedAt: params.expectedUpdatedAt,
        idempotencyKey: params.idempotencyKey || generateIdempotencyKey(params.entityType),
        initialStatus: 'pending',
        lastError: params.lastError,
      });
      const ops = syncManager.getOperations();
      for (const listener of mutationListeners) {
        listener(ops);
      }
      return params.optimisticResult;
    },
  };

  return {
    vault,
    syncManager,
    mutationCoordinator,
    setTransport,
    getOrCreateDeviceId,
    loadSessionRecord,
    saveSessionRecord,
    establishServerVerifiedSession,
    evaluateStoredSession,
    recordActivity,
    clearSessionRecord,
    bindUser,
    setHandlers,
    saveCachedBundle,
    loadCachedBundle,
    projectBundle,
    subscribeMutations(listener: (ops: PendingSyncOperation[]) => void) {
      mutationListeners.add(listener);
      return () => {
        mutationListeners.delete(listener);
      };
    },
    getStatus: (): SyncStatusDescriptor => syncManager.getStatus(),
    getOperations: (): PendingSyncOperation[] => syncManager.getOperations(),
    syncNow: (opts?: { manual?: boolean; force?: boolean }) => syncManager.syncNow(opts),
    resolveConflict: (opId: string, action: 'retry' | 'discard') =>
      syncManager.resolveConflict(opId, action),
    setNetworkState: (offline: boolean, err?: string | null) =>
      syncManager.setNetworkState(offline, err),
    setAuthBannerState: (state: 'ok' | 'auth_required' | 'session_expired') =>
      syncManager.setAuthBannerState(state),
    setLastSyncedAt: (ts: string | null) => syncManager.setLastSyncedAt(ts),
    startLifecycleListeners: (opts?: { probeIntervalMs?: number }) =>
      syncManager.startLifecycleListeners(opts),
    subscribe: (listener: (status: SyncStatusDescriptor, queue: PendingSyncOperation[]) => void) =>
      syncManager.subscribe(listener),
  };
}

export const webOfflineManager = createWebOfflineManager();
