import {
  applyPendingOperationsToSnapshot,
  createSyncManager,
  generateIdempotencyKey,
  type CachedFinancialBundle,
  type PendingSyncOperation,
  type SyncEntityType,
  type SyncStatusDescriptor,
} from '../../services/offline/syncEngine';
import { mobileApi } from './mobileApi';
import { mobileEncryptedVault, mobileOfflineSession } from './mobileOfflineSession';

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

export function createMobileSyncCoordinator() {
  let activeUserId: string | null = null;
  let onSessionExpiredCallback: ((message?: string) => void) | undefined;
  let onSyncCompletedCallback: ((syncedCount: number) => Promise<void> | void) | undefined;
  const mutationListeners = new Set<(ops: PendingSyncOperation[]) => void>();

  const syncManager = createSyncManager({
    vault: mobileEncryptedVault,
    transport: {
      async executeRequest<T = any>({
        endpoint,
        method,
        body,
        idempotencyKey,
        expectedUpdatedAt,
      }: {
        endpoint: string;
        method: 'POST' | 'PUT' | 'DELETE';
        body?: Record<string, any>;
        idempotencyKey: string;
        expectedUpdatedAt?: string;
      }): Promise<T> {
        const headers: Record<string, string> = {
          'X-Idempotency-Key': idempotencyKey,
        };
        if (expectedUpdatedAt) {
          headers['X-Expected-Updated-At'] = expectedUpdatedAt;
        }
        return mobileApi.request<T>(endpoint, {
          method,
          headers,
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
      },
      async checkHealth() {
        return mobileApi.checkHealth();
      },
      async revalidateSession() {
        const { evaluation } = await mobileOfflineSession.evaluateStoredSession();
        if (!evaluation.valid) {
          return false;
        }
        if (mobileApi.getAccessToken()) {
          return true;
        }
        const res = await mobileApi.restoreSession();
        await mobileOfflineSession.establishServerVerifiedSession({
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
    await mobileEncryptedVault.setItem('financial', userId, 'snapshot_v1', bundle);
  }

  async function loadCachedBundle(userId: string): Promise<CachedFinancialBundle | null> {
    if (!userId) return null;
    return mobileEncryptedVault.getItem<CachedFinancialBundle>('financial', userId, 'snapshot_v1');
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
    syncManager,
    mutationCoordinator,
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

export const mobileSyncCoordinator = createMobileSyncCoordinator();
