import { mobileApi, MobileApiError } from './mobileApi';
import {
  generateIdempotencyKey,
  generateOperationId,
  isTransientOfflineError,
  type SyncEntityType,
} from '../../services/offline/syncEngine';
import {
  mobileSyncCoordinator,
  type OfflineMutationCoordinator,
} from './mobileSyncCoordinator';
import type {
  AiChatMessage,
  AiChatResponse,
  AiInsightsResponse,
  AiStatusResponse,
} from '../../types/ai';
import type {
  FeedbackCategory,
  FeedbackPriority,
  IImprovementRequest,
  ISupportMessage,
  SupportChatResponse,
  SupportStatusResponse,
} from '../../types/support';
import type {
  AdjustCashPayload,
  ContributeSavingsGoalPayload,
  CreateAccountPayload,
  CreateCreditCardPayload,
  CreateFixedDepositPayload,
  CreateInvestmentPayload,
  CreateObligationPayload,
  CreateSavingsGoalPayload,
  CreateTransactionPayload,
  ExecuteTransferPayload,
  IAnalyticsOverview,
  IBankAccount,
  ICashWallet,
  ICreditCard,
  IDashboardSummary,
  IEmergencyFund,
  IFixedDeposit,
  IMobileBudgetReport,
  IMobileInvestmentsResponse,
  IMobileNotificationsResponse,
  INotification,
  ISavingsGoal,
  ITransaction,
  IUser,
  MobileAnalyticsPeriod,
  PayCreditCardBillPayload,
  PayInvestmentPayload,
  SettleObligationPayload,
  SkipOrDeferInvestmentPayload,
  UpdateAccountPayload,
  UpdateBudgetPayload,
  UpdateCreditCardPayload,
  UpdateFixedDepositPayload,
  UpdateInvestmentNotificationsPayload,
  UpdateInvestmentPayload,
  UpdateProfilePayload,
  UpdateTotalBudgetPayload,
  UpdateTransactionPayload,
  WithdrawFixedDepositPayload,
} from '../types';

export interface MobileApiRequestClient {
  request: <T = any>(endpoint: string, options?: RequestInit, isRetry?: boolean) => Promise<T>;
}

export interface MobileFinancialServiceDeps {
  client?: MobileApiRequestClient;
  timeoutMs?: number;
  coldStartRetryDelayMs?: number;
  offlineCoordinator?: OfflineMutationCoordinator | null;
}

export interface TransactionQueryParams {
  month?: string;
  year?: number;
  search?: string;
  category?: string;
  paymentMethod?: string;
  type?: string;
  startDate?: string;
  endDate?: string;
}

const DEFAULT_REQUEST_TIMEOUT_MS = 45_000;
const DEFAULT_COLD_START_RETRY_DELAY_MS = 800;

export function createIdempotencyKey(prefix: string = 'mob'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const abortErr = new Error('Aborted');
      abortErr.name = 'AbortError';
      reject(abortErr);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      const abortErr = new Error('Aborted');
      abortErr.name = 'AbortError';
      reject(abortErr);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function createCombinedSignal(
  timeoutMs: number,
  externalSignal?: AbortSignal
): { signal: AbortSignal; cleanup: () => void; wasTimedOut: () => boolean } {
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort();
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  return {
    signal: controller.signal,
    wasTimedOut: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    },
  };
}

export function normalizeFinancialApiError(err: unknown): MobileApiError {
  if (err instanceof MobileApiError) {
    switch (err.status) {
      case 401:
        return err;
      case 403:
        return new MobileApiError(
          err.message || 'You do not have permission to access this financial resource.',
          403,
          err.code === 'API_ERROR' ? 'FORBIDDEN' : err.code,
          err.data
        );
      case 404:
        return new MobileApiError(
          err.message || 'Requested financial record was not found.',
          404,
          err.code === 'API_ERROR' ? 'NOT_FOUND' : err.code,
          err.data
        );
      case 429:
        return new MobileApiError(
          'Too many requests. Please wait a moment and try again.',
          429,
          'RATE_LIMITED',
          err.data
        );
      default:
        if (err.status >= 500 || err.code === 'SERVER_ERROR') {
          return new MobileApiError(
            err.message || 'FinPulse backend is waking up or temporarily unavailable. Please retry.',
            err.status || 503,
            'SERVER_ERROR',
            err.data
          );
        }
        return err;
    }
  }

  if (err instanceof Error && err.name === 'AbortError') {
    throw err;
  }

  return new MobileApiError(
    err instanceof Error ? err.message : 'Network error while contacting FinPulse backend.',
    0,
    'NETWORK_ERROR'
  );
}

export function isSessionInvalidError(err: unknown): boolean {
  if (!(err instanceof MobileApiError)) return false;
  return err.code === 'SESSION_EXPIRED' || err.code === 'NO_REFRESH_TOKEN';
}

function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

function toFiniteNumber(value: unknown, fallback: number = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function createMobileFinancialService(deps?: MobileFinancialServiceDeps) {
  const client: MobileApiRequestClient = deps?.client ?? mobileApi;
  const timeoutMs = deps?.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const coldStartRetryDelayMs = deps?.coldStartRetryDelayMs ?? DEFAULT_COLD_START_RETRY_DELAY_MS;
  const offlineCoordinator: OfflineMutationCoordinator | null =
    deps?.offlineCoordinator !== undefined
      ? deps.offlineCoordinator
      : deps?.client
      ? null
      : mobileSyncCoordinator.mutationCoordinator;

  function extractExpectedUpdatedAt(payload: any): string | undefined {
    const val = payload?.expectedUpdatedAt;
    return typeof val === 'string' && val.trim() ? val.trim() : undefined;
  }

  async function mutateWithOfflineQueue<T>(params: {
    entityType: SyncEntityType;
    action: string;
    endpoint: string;
    method: 'POST' | 'PUT' | 'DELETE';
    payload?: Record<string, any>;
    localEntityId?: string;
    targetEntityId?: string;
    expectedUpdatedAt?: string;
    idempotencyKey?: string;
    buildOptimistic: (idempotencyKey: string, nowIso: string) => T;
  }): Promise<T> {
    const idemKey = params.idempotencyKey || generateIdempotencyKey(params.entityType);
    const nowIso = new Date().toISOString();
    const expectedUpdatedAt =
      params.expectedUpdatedAt || extractExpectedUpdatedAt(params.payload);

    const buildQueued = (reason?: string) =>
      offlineCoordinator!.enqueueOfflineMutation<T>({
        entityType: params.entityType,
        action: params.action,
        endpoint: params.endpoint,
        method: params.method,
        payload: params.payload,
        localEntityId: params.localEntityId,
        targetEntityId: params.targetEntityId,
        expectedUpdatedAt,
        idempotencyKey: idemKey,
        lastError: reason,
        optimisticResult: params.buildOptimistic(idemKey, nowIso),
      });

    if (
      offlineCoordinator &&
      offlineCoordinator.getActiveUserId() &&
      (offlineCoordinator.isNavigatorOffline() ||
        (params.targetEntityId && params.targetEntityId.startsWith('offline-')))
    ) {
      return buildQueued('Offline — Saved locally for automatic synchronization.');
    }

    const headers: Record<string, string> = {
      'X-Idempotency-Key': idemKey,
    };
    if (expectedUpdatedAt) {
      headers['X-Expected-Updated-At'] = expectedUpdatedAt;
    }

    try {
      return await requestWithColdStartProtection<T>(params.endpoint, {
        method: params.method,
        headers,
        ...(params.payload !== undefined ? { body: JSON.stringify(params.payload) } : {}),
      });
    } catch (err) {
      if (
        offlineCoordinator &&
        offlineCoordinator.getActiveUserId() &&
        isTransientOfflineError(err)
      ) {
        return buildQueued(err instanceof Error ? err.message : 'Backend unavailable');
      }
      throw err;
    }
  }

  async function requestWithColdStartProtection<T>(
    endpoint: string,
    options: RequestInit = {},
    externalSignal?: AbortSignal,
    timeoutOverrideMs?: number
  ): Promise<T> {
    const method = (options.method || 'GET').toUpperCase();
    const maxAttempts = method === 'GET' ? 2 : 1;
    const effectiveTimeoutMs = timeoutOverrideMs ?? timeoutMs;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const { signal, cleanup, wasTimedOut } = createCombinedSignal(effectiveTimeoutMs, externalSignal);
      try {
        return await client.request<T>(endpoint, { ...options, signal });
      } catch (err: any) {
        if (err?.name === 'AbortError') {
          if (wasTimedOut() && !externalSignal?.aborted) {
            const timeoutErr = new MobileApiError(
              'FinPulse server took too long to respond (it may be waking up from sleep). Tap Retry.',
              504,
              'SERVER_ERROR'
            );
            if (attempt < maxAttempts) {
              await sleep(coldStartRetryDelayMs, externalSignal);
              continue;
            }
            throw timeoutErr;
          }
          throw err;
        }

        const normalized = normalizeFinancialApiError(err);
        const isTransientColdStart =
          normalized.status === 502 || normalized.status === 503 || normalized.status === 504;
        if (attempt < maxAttempts && isTransientColdStart && !externalSignal?.aborted) {
          await sleep(coldStartRetryDelayMs, externalSignal);
          continue;
        }
        throw normalized;
      } finally {
        cleanup();
      }
    }

    throw new MobileApiError('Unexpected request failure.', 500, 'SERVER_ERROR');
  }

  // ---- Profile ----
  async function getCurrentUser(signal?: AbortSignal): Promise<IUser> {
    return requestWithColdStartProtection<IUser>('/auth/me', {}, signal);
  }

  async function updateProfile(payload: UpdateProfilePayload): Promise<{ message: string; user: IUser }> {
    return mutateWithOfflineQueue<{ message: string; user: IUser }>({
      entityType: 'profile',
      action: 'update',
      endpoint: '/auth/profile',
      method: 'PUT',
      payload,
      buildOptimistic: () => ({
        message: 'Saved offline. Will synchronize automatically when online.',
        user: {
          id: offlineCoordinator?.getActiveUserId() || '',
          name: payload.name || '',
          email: '',
          currency: payload.currency || 'INR',
          monthlyBudgetInPaise: payload.monthlyBudgetInPaise ?? 4000000,
          reminderDayOfMonth: payload.reminderDayOfMonth ?? 25,
          emailNotificationsEnabled: payload.emailNotificationsEnabled ?? true,
          createdAt: new Date().toISOString(),
        },
        queuedOffline: true,
      } as any),
    });
  }

  // ---- Dashboard & Analytics ----
  async function getDashboardSummary(month?: string, signal?: AbortSignal): Promise<IDashboardSummary> {
    const q = month ? `?month=${encodeURIComponent(month)}` : '';
    const data = await requestWithColdStartProtection<IDashboardSummary>(`/dashboard/summary${q}`, {}, signal);
    return {
      ...data,
      upcomingBills: asArray(data?.upcomingBills),
      upcomingFDs: asArray(data?.upcomingFDs),
      recentTransactions: asArray(data?.recentTransactions),
      monthlySpendingSummary: data?.monthlySpendingSummary ?? {
        essentialPaise: 0,
        funPaise: 0,
        otherPaise: 0,
      },
    };
  }

  async function getAnalyticsOverview(
    params: {
      month?: string;
      year?: number;
      period?: MobileAnalyticsPeriod;
      startDate?: string;
      endDate?: string;
    } = {},
    signal?: AbortSignal
  ): Promise<IAnalyticsOverview> {
    const search = new URLSearchParams();
    if (params.month) search.set('month', params.month);
    if (params.year) search.set('year', String(params.year));
    if (params.period) search.set('period', params.period);
    if (params.startDate) search.set('startDate', params.startDate);
    if (params.endDate) search.set('endDate', params.endDate);
    const q = search.toString() ? `?${search.toString()}` : '';
    const data = await requestWithColdStartProtection<IAnalyticsOverview>(`/analytics/overview${q}`, {}, signal);
    return {
      ...data,
      expenseByMainCategory: asArray(data?.expenseByMainCategory),
      expenseBySubCategory: asArray(data?.expenseBySubCategory),
      incomeBySource: asArray(data?.incomeBySource),
      paymentMethodBreakdown: asArray(data?.paymentMethodBreakdown),
      spendingTimeline: asArray(data?.spendingTimeline),
      yearlyMonthlySeries: asArray(data?.yearlyMonthlySeries),
    };
  }

  // ---- Bank Accounts & Cash ----
  async function getAccounts(signal?: AbortSignal): Promise<IBankAccount[]> {
    const data = await requestWithColdStartProtection<IBankAccount[]>('/accounts', {}, signal);
    return asArray<IBankAccount>(data);
  }

  async function createAccount(payload: CreateAccountPayload): Promise<IBankAccount> {
    const localId = `offline-bank-${generateOperationId().slice(3)}`;
    return mutateWithOfflineQueue<IBankAccount>({
      entityType: 'account',
      action: 'create',
      endpoint: '/accounts',
      method: 'POST',
      payload,
      localEntityId: localId,
      buildOptimistic: (_, nowIso) => ({
        id: localId,
        userId: offlineCoordinator?.getActiveUserId() || '',
        bankName: payload.bankName,
        accountHolderName: payload.accountHolderName,
        accountType: payload.accountType || 'Savings',
        accountNickname: payload.accountNickname || payload.bankName,
        accountNumberMasked: payload.accountNumber ? `•••• ${payload.accountNumber.slice(-4)}` : '•••• 0000',
        balanceInPaise: Number(payload.openingBalanceInPaise) || 0,
        openingBalanceInPaise: Number(payload.openingBalanceInPaise) || 0,
        isActive: true,
        status: 'Active',
        notes: payload.notes,
        createdAt: nowIso,
        syncStatus: 'pending',
        queuedOffline: true,
      } as any),
    });
  }

  async function updateAccount(id: string, payload: UpdateAccountPayload): Promise<IBankAccount> {
    return mutateWithOfflineQueue<IBankAccount>({
      entityType: 'account',
      action: 'update',
      endpoint: `/accounts/${encodeURIComponent(id)}`,
      method: 'PUT',
      payload,
      targetEntityId: id,
      buildOptimistic: () => ({
        id,
        userId: offlineCoordinator?.getActiveUserId() || '',
        bankName: payload.bankName || '',
        accountHolderName: payload.accountHolderName || '',
        accountType: payload.accountType || 'Savings',
        accountNickname: payload.accountNickname || '',
        accountNumberMasked: '••••',
        balanceInPaise: 0,
        isActive: true,
        createdAt: new Date().toISOString(),
        syncStatus: 'pending',
        queuedOffline: true,
      } as any),
    });
  }

  async function closeAccount(id: string): Promise<{ message: string; account: IBankAccount }> {
    return mutateWithOfflineQueue<{ message: string; account: IBankAccount }>({
      entityType: 'account',
      action: 'close',
      endpoint: `/accounts/${encodeURIComponent(id)}/close`,
      method: 'POST',
      targetEntityId: id,
      buildOptimistic: () => ({
        message: 'Saved offline. Will close account when connected.',
        account: { id, isActive: false, status: 'Closed', syncStatus: 'pending' } as any,
        queuedOffline: true,
      } as any),
    });
  }

  async function reopenAccount(id: string): Promise<{ message: string; account: IBankAccount }> {
    return mutateWithOfflineQueue<{ message: string; account: IBankAccount }>({
      entityType: 'account',
      action: 'reopen',
      endpoint: `/accounts/${encodeURIComponent(id)}/reopen`,
      method: 'POST',
      targetEntityId: id,
      buildOptimistic: () => ({
        message: 'Saved offline. Will reopen account when connected.',
        account: { id, isActive: true, status: 'Active', syncStatus: 'pending' } as any,
        queuedOffline: true,
      } as any),
    });
  }

  async function getCash(signal?: AbortSignal): Promise<ICashWallet> {
    const data = await requestWithColdStartProtection<ICashWallet>('/cash', {}, signal);
    return {
      ...data,
      balanceInPaise: toFiniteNumber(data?.balanceInPaise, 0),
    };
  }

  async function adjustCash(payload: AdjustCashPayload): Promise<ICashWallet> {
    return mutateWithOfflineQueue<ICashWallet>({
      entityType: 'cash',
      action: 'adjust',
      endpoint: '/cash/adjust',
      method: 'POST',
      payload,
      buildOptimistic: (_, nowIso) => ({
        id: 'offline-cash',
        userId: offlineCoordinator?.getActiveUserId() || '',
        balanceInPaise: Number(payload.newBalanceInPaise) || 0,
        notes: payload.reason,
        updatedAt: nowIso,
        syncStatus: 'pending',
        queuedOffline: true,
      } as any),
    });
  }

  async function executeTransfer(payload: ExecuteTransferPayload): Promise<{
    message: string;
    transaction: ITransaction;
  }> {
    const localId = `offline-xfer-${generateOperationId().slice(3)}`;
    const idemKey = payload.idempotencyKey || createIdempotencyKey('xfer');
    const enrichedPayload = { ...payload, idempotencyKey: idemKey };
    return mutateWithOfflineQueue<{ message: string; transaction: ITransaction }>({
      entityType: 'transfer',
      action: 'create',
      endpoint: '/transfers',
      method: 'POST',
      payload: enrichedPayload,
      localEntityId: localId,
      idempotencyKey: idemKey,
      buildOptimistic: (resolvedKey, nowIso) => ({
        message: 'Transfer saved offline (pending sync).',
        queuedOffline: true,
        transaction: {
          id: localId,
          userId: offlineCoordinator?.getActiveUserId() || '',
          date: payload.date || nowIso,
          type: payload.transferType === 'cash_to_bank' ? 'cash_deposit' : 'transfer',
          mainCategory: 'Transfer',
          subCategory: payload.transferType === 'cash_to_bank' ? 'Cash to Bank Transfer' : 'Bank to Bank Transfer',
          amountInPaise: Number(payload.amountInPaise) || 0,
          paymentMethod: payload.transferType === 'cash_to_bank' ? 'Cash' : 'Bank Account',
          sourceAccountId: payload.sourceAccountId,
          destinationAccountId: payload.destinationAccountId,
          description: payload.description || 'Transfer',
          notes: payload.notes,
          status: 'Completed',
          idempotencyKey: resolvedKey,
          createdAt: nowIso,
          syncStatus: 'pending',
        } as any,
      } as any),
    });
  }

  // ---- Credit Cards ----
  async function getCreditCards(signal?: AbortSignal): Promise<ICreditCard[]> {
    const data = await requestWithColdStartProtection<ICreditCard[]>('/credit-cards', {}, signal);
    return asArray<ICreditCard>(data);
  }

  async function createCreditCard(payload: CreateCreditCardPayload): Promise<ICreditCard> {
    const localId = `offline-cc-${generateOperationId().slice(3)}`;
    return mutateWithOfflineQueue<ICreditCard>({
      entityType: 'credit_card',
      action: 'create',
      endpoint: '/credit-cards',
      method: 'POST',
      payload,
      localEntityId: localId,
      buildOptimistic: () => ({
        id: localId,
        userId: offlineCoordinator?.getActiveUserId() || '',
        cardName: payload.cardName,
        bankName: payload.bankName,
        cardNickname: payload.cardNickname || payload.cardName,
        lastFourDigits: payload.lastFourDigits,
        creditLimitInPaise: Number(payload.creditLimitInPaise) || 0,
        outstandingBalanceInPaise: 0,
        availableCreditInPaise: Number(payload.creditLimitInPaise) || 0,
        statementDay: payload.statementDay,
        dueDay: payload.dueDay,
        billingCycle: `${payload.statementDay}th`,
        notes: payload.notes,
        isActive: true,
        status: 'Active',
        syncStatus: 'pending',
        queuedOffline: true,
      } as any),
    });
  }

  async function updateCreditCard(id: string, payload: UpdateCreditCardPayload): Promise<ICreditCard> {
    return mutateWithOfflineQueue<ICreditCard>({
      entityType: 'credit_card',
      action: 'update',
      endpoint: `/credit-cards/${encodeURIComponent(id)}`,
      method: 'PUT',
      payload,
      targetEntityId: id,
      buildOptimistic: () => ({ id, ...payload, syncStatus: 'pending', queuedOffline: true } as any),
    });
  }

  async function updateCreditCardLimit(id: string, creditLimitInPaise: number): Promise<ICreditCard> {
    return mutateWithOfflineQueue<ICreditCard>({
      entityType: 'credit_card',
      action: 'update_limit',
      endpoint: `/credit-cards/${encodeURIComponent(id)}/limit`,
      method: 'PUT',
      payload: { creditLimitInPaise },
      targetEntityId: id,
      buildOptimistic: () => ({ id, creditLimitInPaise, syncStatus: 'pending', queuedOffline: true } as any),
    });
  }

  async function closeCreditCard(id: string): Promise<{ message: string; card: ICreditCard }> {
    return mutateWithOfflineQueue({
      entityType: 'credit_card',
      action: 'close',
      endpoint: `/credit-cards/${encodeURIComponent(id)}/close`,
      method: 'POST',
      targetEntityId: id,
      buildOptimistic: () => ({
        message: 'Saved offline.',
        card: { id, isActive: false, status: 'Closed', syncStatus: 'pending' } as any,
        queuedOffline: true,
      } as any),
    });
  }

  async function reopenCreditCard(id: string): Promise<{ message: string; card: ICreditCard }> {
    return mutateWithOfflineQueue({
      entityType: 'credit_card',
      action: 'reopen',
      endpoint: `/credit-cards/${encodeURIComponent(id)}/reopen`,
      method: 'POST',
      targetEntityId: id,
      buildOptimistic: () => ({
        message: 'Saved offline.',
        card: { id, isActive: true, status: 'Active', syncStatus: 'pending' } as any,
        queuedOffline: true,
      } as any),
    });
  }

  async function payCreditCardBill(payload: PayCreditCardBillPayload): Promise<{
    message: string;
    transaction: ITransaction;
    card: ICreditCard;
    bank: IBankAccount;
  }> {
    const localId = `offline-ccbill-${generateOperationId().slice(3)}`;
    return mutateWithOfflineQueue({
      entityType: 'credit_card_bill',
      action: 'pay',
      endpoint: '/credit-cards/pay-bill',
      method: 'POST',
      payload,
      localEntityId: localId,
      buildOptimistic: (resolvedKey, nowIso) => ({
        message: 'Card bill payment saved offline (pending sync).',
        queuedOffline: true,
        transaction: {
          id: localId,
          userId: offlineCoordinator?.getActiveUserId() || '',
          date: nowIso,
          type: 'credit_card_payment',
          mainCategory: 'Liability Settlement',
          subCategory: 'Credit Card Bill Payment',
          amountInPaise: Number(payload.paymentAmountInPaise) || 0,
          paymentMethod: 'Bank Account',
          sourceAccountId: payload.sourceAccountId,
          creditCardId: payload.creditCardId,
          description: 'Credit Card Bill Payment',
          notes: payload.notes,
          status: 'Completed',
          idempotencyKey: resolvedKey,
          createdAt: nowIso,
          syncStatus: 'pending',
        } as any,
        card: { id: payload.creditCardId } as any,
        bank: { id: payload.sourceAccountId } as any,
      } as any),
    });
  }

  // ---- Transactions ----
  async function getTransactions(
    params?: TransactionQueryParams,
    signal?: AbortSignal
  ): Promise<ITransaction[]> {
    const search = new URLSearchParams();
    if (params) {
      if (params.month) search.set('month', params.month);
      if (params.year) search.set('year', String(params.year));
      if (params.search) search.set('search', params.search);
      if (params.category) search.set('category', params.category);
      if (params.paymentMethod) search.set('paymentMethod', params.paymentMethod);
      if (params.type) search.set('type', params.type);
      if (params.startDate) search.set('startDate', params.startDate);
      if (params.endDate) search.set('endDate', params.endDate);
    }
    const q = search.toString() ? `?${search.toString()}` : '';
    const data = await requestWithColdStartProtection<ITransaction[]>(`/transactions${q}`, {}, signal);
    return asArray<ITransaction>(data);
  }

  async function createTransaction(payload: CreateTransactionPayload): Promise<ITransaction> {
    const localId = `offline-tx-${generateOperationId().slice(3)}`;
    const idemKey = payload.idempotencyKey || createIdempotencyKey('tx');
    const enrichedPayload = { ...payload, idempotencyKey: idemKey };
    return mutateWithOfflineQueue<ITransaction>({
      entityType: 'transaction',
      action: 'create',
      endpoint: '/transactions',
      method: 'POST',
      payload: enrichedPayload,
      localEntityId: localId,
      idempotencyKey: idemKey,
      buildOptimistic: (resolvedKey, nowIso) => ({
        id: localId,
        userId: offlineCoordinator?.getActiveUserId() || '',
        date: payload.date || nowIso,
        type: payload.type,
        mainCategory: payload.mainCategory,
        subCategory: payload.customSubCategory || payload.subCategory,
        customSubCategory: payload.customSubCategory,
        amountInPaise: Number(payload.amountInPaise) || 0,
        paymentMethod: payload.paymentMethod,
        sourceAccountId: payload.sourceAccountId,
        destinationAccountId: payload.destinationAccountId,
        creditCardId: payload.creditCardId,
        description: payload.description || payload.subCategory,
        notes: payload.notes,
        status: 'Completed',
        idempotencyKey: resolvedKey,
        createdAt: nowIso,
        syncStatus: 'pending',
        queuedOffline: true,
      } as any),
    });
  }

  async function updateTransaction(id: string, payload: UpdateTransactionPayload): Promise<ITransaction> {
    return mutateWithOfflineQueue<ITransaction>({
      entityType: 'transaction',
      action: 'update',
      endpoint: `/transactions/${encodeURIComponent(id)}`,
      method: 'PUT',
      payload,
      targetEntityId: id,
      buildOptimistic: () => ({ id, ...payload, syncStatus: 'pending', queuedOffline: true } as any),
    });
  }

  async function deleteTransaction(id: string): Promise<{ message: string }> {
    return mutateWithOfflineQueue<{ message: string }>({
      entityType: 'transaction',
      action: 'delete',
      endpoint: `/transactions/${encodeURIComponent(id)}`,
      method: 'DELETE',
      targetEntityId: id,
      buildOptimistic: () => ({ message: 'Deleted offline (pending sync).', queuedOffline: true } as any),
    });
  }

  // ---- Budget ----
  async function getBudget(month?: string, signal?: AbortSignal): Promise<IMobileBudgetReport> {
    const q = month ? `?month=${encodeURIComponent(month)}` : '';
    const data = await requestWithColdStartProtection<IMobileBudgetReport>(`/budget${q}`, {}, signal);
    const normalizeBucket = (bucket: any) => ({
      budgetPaise: toFiniteNumber(bucket?.budgetPaise, 0),
      spentPaise: toFiniteNumber(bucket?.spentPaise, 0),
      utilizationPercent: toFiniteNumber(bucket?.utilizationPercent, 0),
      remainingPaise: toFiniteNumber(bucket?.remainingPaise, 0),
      exceededPaise: bucket?.exceededPaise !== undefined ? toFiniteNumber(bucket.exceededPaise, 0) : undefined,
    });
    const fallbackMonth = data?.selectedMonthYear || month || '';
    const [yrStr, moStr] = fallbackMonth.split('-');
    return {
      allocation: data?.allocation ?? (null as any),
      isDefaultAllocation: Boolean(data?.isDefaultAllocation),
      selectedMonthYear: fallbackMonth,
      year: toFiniteNumber(data?.year, Number(yrStr) || new Date().getFullYear()),
      month: toFiniteNumber(data?.month, Number(moStr) || new Date().getMonth() + 1),
      totalBudgetPaise: toFiniteNumber(data?.totalBudgetPaise, 0),
      totalPlannedAllocationPaise: toFiniteNumber(data?.totalPlannedAllocationPaise, 0),
      unallocatedBudgetPaise: toFiniteNumber(data?.unallocatedBudgetPaise, 0),
      isOverAllocated: Boolean(data?.isOverAllocated),
      shortfallPaise: toFiniteNumber(data?.shortfallPaise, 0),
      eligibleExpensesPaise: toFiniteNumber(data?.eligibleExpensesPaise, 0),
      remainingBudgetPaise: toFiniteNumber(data?.remainingBudgetPaise, 0),
      budgetUtilizationPercent: toFiniteNumber(data?.budgetUtilizationPercent, 0),
      monthlyInflowPaise: toFiniteNumber(data?.monthlyInflowPaise, 0),
      unallocatedCushionPaise: toFiniteNumber(data?.unallocatedCushionPaise, 0),
      actuals: {
        Essential: normalizeBucket(data?.actuals?.Essential),
        Fun: normalizeBucket(data?.actuals?.Fun),
        Investment: normalizeBucket(data?.actuals?.Investment),
        EmergencyFund: normalizeBucket(data?.actuals?.EmergencyFund),
        Savings: normalizeBucket(data?.actuals?.Savings),
      },
    };
  }

  async function updateBudget(payload: UpdateBudgetPayload): Promise<{ message: string; allocation: any }> {
    return mutateWithOfflineQueue({
      entityType: 'budget',
      action: 'update',
      endpoint: '/budget',
      method: 'POST',
      payload,
      buildOptimistic: () => ({ message: 'Budget saved offline.', allocation: payload, queuedOffline: true } as any),
    });
  }

  async function updateTotalBudget(payload: UpdateTotalBudgetPayload): Promise<IMobileBudgetReport & { message: string }> {
    return mutateWithOfflineQueue({
      entityType: 'budget',
      action: 'update_total',
      endpoint: '/budget/total',
      method: 'POST',
      payload,
      buildOptimistic: () => ({
        message: 'Total budget saved offline.',
        totalBudgetPaise: Number(payload.totalBudgetInPaise) || 0,
        queuedOffline: true,
      } as any),
    });
  }

  // ---- Investments ----
  async function getInvestments(signal?: AbortSignal): Promise<IMobileInvestmentsResponse> {
    const data = await requestWithColdStartProtection<IMobileInvestmentsResponse>('/investments', {}, signal);
    return {
      investments: asArray(data?.investments),
      totalInvestedInPaise: toFiniteNumber(data?.totalInvestedInPaise, 0),
      totalCurrentValueInPaise: toFiniteNumber(data?.totalCurrentValueInPaise, 0),
      totalGainLossInPaise: toFiniteNumber(data?.totalGainLossInPaise, 0),
      returnPercentage: toFiniteNumber(data?.returnPercentage, 0),
    };
  }

  async function createInvestment(payload: CreateInvestmentPayload): Promise<any> {
    const localId = `offline-inv-${generateOperationId().slice(3)}`;
    return mutateWithOfflineQueue({
      entityType: 'investment',
      action: 'create',
      endpoint: '/investments',
      method: 'POST',
      payload,
      localEntityId: localId,
      buildOptimistic: (_, nowIso) => ({
        id: localId,
        ...payload,
        currentValueInPaise: payload.currentValueInPaise ?? payload.investedAmountInPaise,
        createdAt: nowIso,
        syncStatus: 'pending',
        queuedOffline: true,
      }),
    });
  }

  async function updateInvestment(id: string, payload: UpdateInvestmentPayload): Promise<any> {
    return mutateWithOfflineQueue({
      entityType: 'investment',
      action: 'update',
      endpoint: `/investments/${encodeURIComponent(id)}`,
      method: 'PUT',
      payload,
      targetEntityId: id,
      buildOptimistic: () => ({ id, ...payload, syncStatus: 'pending', queuedOffline: true }),
    });
  }

  async function updateInvestmentValuation(id: string, currentValueInPaise: number): Promise<any> {
    return mutateWithOfflineQueue({
      entityType: 'investment',
      action: 'valuation',
      endpoint: `/investments/${encodeURIComponent(id)}/valuation`,
      method: 'PUT',
      payload: { currentValueInPaise },
      targetEntityId: id,
      buildOptimistic: () => ({ id, currentValueInPaise, syncStatus: 'pending', queuedOffline: true }),
    });
  }

  async function getInvestmentSchedule(id: string, asOf?: string): Promise<any> {
    const q = asOf ? `?asOf=${encodeURIComponent(asOf)}` : '';
    return requestWithColdStartProtection(`/investments/${encodeURIComponent(id)}/schedule${q}`);
  }

  async function payInvestment(id: string, payload: PayInvestmentPayload): Promise<any> {
    const localId = `offline-invpay-${generateOperationId().slice(3)}`;
    const idemKey = payload.idempotencyKey || createIdempotencyKey('sip');
    return mutateWithOfflineQueue({
      entityType: 'investment_pay',
      action: 'pay',
      endpoint: `/investments/${encodeURIComponent(id)}/pay`,
      method: 'POST',
      payload: { ...payload, idempotencyKey: idemKey },
      localEntityId: localId,
      targetEntityId: id,
      idempotencyKey: idemKey,
      buildOptimistic: () => ({
        message: 'SIP contribution saved offline (pending sync).',
        syncStatus: 'pending',
        queuedOffline: true,
      }),
    });
  }

  async function skipOrDeferInvestment(id: string, payload: SkipOrDeferInvestmentPayload): Promise<any> {
    return mutateWithOfflineQueue({
      entityType: 'investment_skip',
      action: 'skip',
      endpoint: `/investments/${encodeURIComponent(id)}/skip`,
      method: 'POST',
      payload,
      targetEntityId: id,
      buildOptimistic: () => ({ message: 'Saved offline.', queuedOffline: true }),
    });
  }

  async function updateInvestmentNotifications(
    id: string,
    payload: UpdateInvestmentNotificationsPayload
  ): Promise<any> {
    return mutateWithOfflineQueue({
      entityType: 'investment',
      action: 'notifications',
      endpoint: `/investments/${encodeURIComponent(id)}/notifications`,
      method: 'PUT',
      payload,
      targetEntityId: id,
      buildOptimistic: () => ({ id, ...payload, queuedOffline: true }),
    });
  }

  async function deleteInvestment(id: string): Promise<{ message: string }> {
    return mutateWithOfflineQueue<{ message: string }>({
      entityType: 'investment',
      action: 'delete',
      endpoint: `/investments/${encodeURIComponent(id)}`,
      method: 'DELETE',
      targetEntityId: id,
      buildOptimistic: () => ({ message: 'Deleted offline (pending sync).', queuedOffline: true } as any),
    });
  }

  // ---- Fixed Deposits ----
  async function getFixedDeposits(signal?: AbortSignal): Promise<IFixedDeposit[]> {
    const data = await requestWithColdStartProtection<IFixedDeposit[]>('/fixed-deposits', {}, signal);
    return asArray<IFixedDeposit>(data);
  }

  async function createFixedDeposit(payload: CreateFixedDepositPayload): Promise<IFixedDeposit> {
    const localId = `offline-fd-${generateOperationId().slice(3)}`;
    return mutateWithOfflineQueue<IFixedDeposit>({
      entityType: 'fixed_deposit',
      action: 'create',
      endpoint: '/fixed-deposits',
      method: 'POST',
      payload,
      localEntityId: localId,
      buildOptimistic: (_, nowIso) => ({
        id: localId,
        userId: offlineCoordinator?.getActiveUserId() || '',
        bankName: payload.bankName,
        fdName: payload.fdName,
        principalInPaise: payload.principalInPaise,
        interestRate: payload.interestRate,
        compoundingFrequency: payload.compoundingFrequency,
        startDate: payload.startDate || nowIso,
        maturityDate: payload.maturityDate || nowIso,
        durationMonths: payload.durationMonths,
        maturityAmountInPaise: payload.principalInPaise + (payload.customProfitInPaise || 0),
        interestEarnedInPaise: payload.customProfitInPaise || 0,
        autoRenewal: Boolean(payload.autoRenewal),
        status: 'Active',
        remindersSent: [],
        syncStatus: 'pending',
        queuedOffline: true,
      } as any),
    });
  }

  async function updateFixedDeposit(id: string, payload: UpdateFixedDepositPayload): Promise<IFixedDeposit> {
    return mutateWithOfflineQueue<IFixedDeposit>({
      entityType: 'fixed_deposit',
      action: 'update',
      endpoint: `/fixed-deposits/${encodeURIComponent(id)}`,
      method: 'PUT',
      payload,
      targetEntityId: id,
      buildOptimistic: () => ({ id, ...payload, syncStatus: 'pending', queuedOffline: true } as any),
    });
  }

  async function withdrawFixedDeposit(id: string, payload: WithdrawFixedDepositPayload): Promise<any> {
    return mutateWithOfflineQueue({
      entityType: 'fixed_deposit',
      action: 'withdraw',
      endpoint: `/fixed-deposits/${encodeURIComponent(id)}/withdraw`,
      method: 'POST',
      payload,
      targetEntityId: id,
      buildOptimistic: () => ({ message: 'Withdrawal saved offline.', queuedOffline: true }),
    });
  }

  async function deleteFixedDeposit(id: string): Promise<{ message: string }> {
    return mutateWithOfflineQueue<{ message: string }>({
      entityType: 'fixed_deposit',
      action: 'delete',
      endpoint: `/fixed-deposits/${encodeURIComponent(id)}`,
      method: 'DELETE',
      targetEntityId: id,
      buildOptimistic: () => ({ message: 'Deleted offline.', queuedOffline: true } as any),
    });
  }

  // ---- Emergency Fund ----
  async function getEmergencyFund(signal?: AbortSignal): Promise<IEmergencyFund> {
    const data = await requestWithColdStartProtection<IEmergencyFund>('/emergency-fund', {}, signal);
    const target = toFiniteNumber(data?.targetAmountInPaise, 0);
    const current = toFiniteNumber(data?.currentBalanceInPaise, 0);
    const remaining =
      data?.remainingAmountInPaise !== undefined
        ? toFiniteNumber(data.remainingAmountInPaise, 0)
        : Math.max(0, target - current);
    const pct =
      data?.progressPercent !== undefined
        ? toFiniteNumber(data.progressPercent, 0)
        : target > 0
        ? Math.min(100, Math.round((current / target) * 100))
        : 0;
    return {
      id: data?.id || '',
      userId: data?.userId || '',
      targetAmountInPaise: target,
      currentBalanceInPaise: current,
      updatedAt: data?.updatedAt || '',
      remainingAmountInPaise: remaining,
      progressPercent: pct,
    };
  }

  async function updateEmergencyTarget(targetAmountInPaise: number): Promise<IEmergencyFund> {
    return mutateWithOfflineQueue<IEmergencyFund>({
      entityType: 'emergency_fund',
      action: 'target',
      endpoint: '/emergency-fund/target',
      method: 'POST',
      payload: { targetAmountInPaise },
      buildOptimistic: (_, nowIso) => ({
        id: 'offline-ef',
        userId: offlineCoordinator?.getActiveUserId() || '',
        targetAmountInPaise,
        currentBalanceInPaise: 0,
        updatedAt: nowIso,
        syncStatus: 'pending',
        queuedOffline: true,
      } as any),
    });
  }

  async function depositEmergencyFund(payload: {
    amountInPaise: number;
    sourceAccountId: string;
    notes?: string;
  }): Promise<any> {
    const localId = `offline-efd-${generateOperationId().slice(3)}`;
    return mutateWithOfflineQueue({
      entityType: 'emergency_fund',
      action: 'deposit',
      endpoint: '/emergency-fund/deposit',
      method: 'POST',
      payload,
      localEntityId: localId,
      buildOptimistic: () => ({ message: 'Emergency fund deposit saved offline.', queuedOffline: true }),
    });
  }

  async function withdrawEmergencyFund(payload: {
    amountInPaise: number;
    destinationAccountId: string;
    notes?: string;
  }): Promise<any> {
    const localId = `offline-efw-${generateOperationId().slice(3)}`;
    return mutateWithOfflineQueue({
      entityType: 'emergency_fund',
      action: 'withdraw',
      endpoint: '/emergency-fund/withdraw',
      method: 'POST',
      payload,
      localEntityId: localId,
      buildOptimistic: () => ({ message: 'Emergency fund withdrawal saved offline.', queuedOffline: true }),
    });
  }

  // ---- Savings Goals ----
  async function getSavingsGoals(signal?: AbortSignal): Promise<ISavingsGoal[]> {
    const data = await requestWithColdStartProtection<ISavingsGoal[]>('/savings-goals', {}, signal);
    return asArray<ISavingsGoal>(data);
  }

  async function createSavingsGoal(payload: CreateSavingsGoalPayload): Promise<ISavingsGoal> {
    const localId = `offline-goal-${generateOperationId().slice(3)}`;
    return mutateWithOfflineQueue<ISavingsGoal>({
      entityType: 'savings_goal',
      action: 'create',
      endpoint: '/savings-goals',
      method: 'POST',
      payload,
      localEntityId: localId,
      buildOptimistic: () => ({
        id: localId,
        userId: offlineCoordinator?.getActiveUserId() || '',
        name: payload.name,
        targetAmountInPaise: payload.targetAmountInPaise,
        savedAmountInPaise: 0,
        targetDate: payload.targetDate,
        monthlyContributionInPaise: payload.monthlyContributionInPaise || 0,
        notes: payload.notes,
        syncStatus: 'pending',
        queuedOffline: true,
      } as any),
    });
  }

  async function contributeSavingsGoal(id: string, payload: ContributeSavingsGoalPayload): Promise<any> {
    const localId = `offline-goaltx-${generateOperationId().slice(3)}`;
    return mutateWithOfflineQueue({
      entityType: 'savings_goal',
      action: 'contribute',
      endpoint: `/savings-goals/${encodeURIComponent(id)}/contribute`,
      method: 'POST',
      payload,
      localEntityId: localId,
      targetEntityId: id,
      buildOptimistic: () => ({ message: 'Contribution saved offline.', queuedOffline: true }),
    });
  }

  async function deleteSavingsGoal(id: string): Promise<{ message: string }> {
    return mutateWithOfflineQueue<{ message: string }>({
      entityType: 'savings_goal',
      action: 'delete',
      endpoint: `/savings-goals/${encodeURIComponent(id)}`,
      method: 'DELETE',
      targetEntityId: id,
      buildOptimistic: () => ({ message: 'Deleted offline.', queuedOffline: true } as any),
    });
  }

  // ---- Notifications ----
  async function getNotifications(signal?: AbortSignal): Promise<IMobileNotificationsResponse> {
    const data = await requestWithColdStartProtection<IMobileNotificationsResponse>('/notifications', {}, signal);
    const notifications = asArray<INotification>(data?.notifications);
    return {
      notifications,
      unreadCount:
        typeof data?.unreadCount === 'number'
          ? data.unreadCount
          : notifications.filter((n) => !n.isRead).length,
    };
  }

  async function markNotificationRead(id: string): Promise<{ success: boolean }> {
    return requestWithColdStartProtection<{ success: boolean }>(
      `/notifications/${encodeURIComponent(id)}/read`,
      { method: 'POST' }
    );
  }

  async function dismissNotification(id: string): Promise<{ success: boolean }> {
    return requestWithColdStartProtection<{ success: boolean }>(
      `/notifications/${encodeURIComponent(id)}/dismiss`,
      { method: 'POST' }
    );
  }

  async function remindLaterNotification(id: string, snoozeHours = 24): Promise<{ success: boolean }> {
    return requestWithColdStartProtection<{ success: boolean }>(
      `/notifications/${encodeURIComponent(id)}/remind-later`,
      {
        method: 'POST',
        body: JSON.stringify({ snoozeHours }),
      }
    );
  }

  async function markAllNotificationsRead(): Promise<{ success: boolean }> {
    return requestWithColdStartProtection<{ success: boolean }>('/notifications/mark-all-read', {
      method: 'POST',
    });
  }

  async function triggerReminderCheck(): Promise<{ message: string; notifications: INotification[] }> {
    return requestWithColdStartProtection<{ message: string; notifications: INotification[] }>(
      '/notifications/trigger-check',
      { method: 'POST' }
    );
  }

  // ---- FinPulse Gemini AI ----
  async function getAiStatus(): Promise<AiStatusResponse> {
    return requestWithColdStartProtection<AiStatusResponse>('/ai/status');
  }

  async function getAiInsights(params: {
    monthYear?: string;
    forceRefresh?: boolean;
  } = {}): Promise<AiInsightsResponse> {
    return requestWithColdStartProtection<AiInsightsResponse>(
      '/ai/insights',
      {
        method: 'POST',
        body: JSON.stringify({
          monthYear: params.monthYear,
          forceRefresh: Boolean(params.forceRefresh),
        }),
      },
      undefined,
      125_000
    );
  }

  async function askAiAssistant(params: {
    message: string;
    monthYear?: string;
    history?: AiChatMessage[];
  }): Promise<AiChatResponse> {
    return requestWithColdStartProtection<AiChatResponse>(
      '/ai/chat',
      {
        method: 'POST',
        body: JSON.stringify(params),
      },
      undefined,
      125_000
    );
  }

  // ---- FinPulse AI Help & Support ----
  async function getSupportStatus(): Promise<SupportStatusResponse> {
    return requestWithColdStartProtection<SupportStatusResponse>('/support/status');
  }

  async function getSupportConversation(): Promise<{ messages: ISupportMessage[] }> {
    return requestWithColdStartProtection<{ messages: ISupportMessage[] }>('/support/conversation');
  }

  async function clearSupportConversation(): Promise<{ success: boolean }> {
    return requestWithColdStartProtection<{ success: boolean }>('/support/conversation', {
      method: 'DELETE',
    });
  }

  async function sendSupportChat(message: string): Promise<SupportChatResponse> {
    return requestWithColdStartProtection<SupportChatResponse>(
      '/support/chat',
      {
        method: 'POST',
        body: JSON.stringify({ message, source: 'android' }),
      },
      undefined,
      30_000
    );
  }

  async function getMyFeedback(): Promise<{ items: IImprovementRequest[] }> {
    return requestWithColdStartProtection<{ items: IImprovementRequest[] }>('/support/feedback');
  }

  async function submitFeedback(payload: {
    title: string;
    description: string;
    originalMessage?: string;
    category: FeedbackCategory;
    priority: FeedbackPriority;
    affectedModule: string;
    linkToExistingId?: string;
  }): Promise<{ success: boolean; request: IImprovementRequest; linkedToDuplicate: boolean }> {
    return requestWithColdStartProtection('/support/feedback', {
      method: 'POST',
      body: JSON.stringify({ ...payload, source: 'android' }),
    });
  }

  async function addFeedbackDetails(
    id: string,
    details: string
  ): Promise<{ success: boolean; request: IImprovementRequest }> {
    return requestWithColdStartProtection(`/support/feedback/${encodeURIComponent(id)}/details`, {
      method: 'POST',
      body: JSON.stringify({ details }),
    });
  }

  // ---- Money Owed & Deposits ----
  async function getObligations(type?: string): Promise<{ items: any[]; summary: any }> {
    const qs = type ? `?type=${encodeURIComponent(type)}` : '';
    return requestWithColdStartProtection<{ items: any[]; summary: any }>(`/obligations${qs}`);
  }

  async function createObligation(payload: CreateObligationPayload): Promise<any> {
    const localId = `offline-obl-${generateOperationId().slice(3)}`;
    const idemKey = payload.idempotencyKey || createIdempotencyKey('obl');
    return mutateWithOfflineQueue({
      entityType: 'obligation',
      action: 'create',
      endpoint: '/obligations',
      method: 'POST',
      payload: { ...payload, idempotencyKey: idemKey },
      localEntityId: localId,
      idempotencyKey: idemKey,
      buildOptimistic: (resolvedKey, nowIso) => ({
        id: localId,
        ...payload,
        settledAmountInPaise: 0,
        outstandingAmountInPaise: payload.amountInPaise,
        status: 'Pending',
        settlements: [],
        idempotencyKey: resolvedKey,
        createdAt: nowIso,
        updatedAt: nowIso,
        syncStatus: 'pending',
        queuedOffline: true,
      }),
    });
  }

  async function updateObligation(id: string, payload: Record<string, any>): Promise<any> {
    return mutateWithOfflineQueue({
      entityType: 'obligation',
      action: 'update',
      endpoint: `/obligations/${encodeURIComponent(id)}`,
      method: 'PUT',
      payload,
      targetEntityId: id,
      buildOptimistic: () => ({ id, ...payload, syncStatus: 'pending', queuedOffline: true }),
    });
  }

  async function settleObligation(id: string, payload: SettleObligationPayload): Promise<any> {
    const idemKey = payload.idempotencyKey || createIdempotencyKey('settle');
    return mutateWithOfflineQueue({
      entityType: 'obligation',
      action: 'settle',
      endpoint: `/obligations/${encodeURIComponent(id)}/settle`,
      method: 'POST',
      payload: { ...payload, idempotencyKey: idemKey },
      targetEntityId: id,
      idempotencyKey: idemKey,
      buildOptimistic: () => ({ id, syncStatus: 'pending', queuedOffline: true }),
    });
  }

  async function deleteObligation(id: string): Promise<{ message: string }> {
    return mutateWithOfflineQueue<{ message: string }>({
      entityType: 'obligation',
      action: 'delete',
      endpoint: `/obligations/${encodeURIComponent(id)}`,
      method: 'DELETE',
      targetEntityId: id,
      buildOptimistic: () => ({ message: 'Archived offline.', queuedOffline: true }),
    });
  }

  // ---- Admin Panel & Broadcast Emails ----
  async function getAdminOverview(): Promise<any> {
    return requestWithColdStartProtection('/admin/overview');
  }

  async function getAdminUsers(search?: string): Promise<{ users: any[] }> {
    const qs = search ? `?search=${encodeURIComponent(search)}` : '';
    return requestWithColdStartProtection<{ users: any[] }>(`/admin/users${qs}`);
  }

  async function requestAdminUserDeletionOtp(userId: string): Promise<any> {
    return requestWithColdStartProtection(
      `/admin/users/${encodeURIComponent(userId)}/delete/request-otp`,
      { method: 'POST' }
    );
  }

  async function confirmAdminUserDeletion(
    userId: string,
    payload: { otp: string; confirmation: string }
  ): Promise<any> {
    return requestWithColdStartProtection(
      `/admin/users/${encodeURIComponent(userId)}/delete/confirm`,
      { method: 'POST', body: JSON.stringify(payload) }
    );
  }

  async function previewAdminBroadcastEmail(payload: {
    subject: string;
    bodyText: string;
    audienceGroup: string;
  }): Promise<any> {
    return requestWithColdStartProtection('/admin/emails/preview', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async function sendAdminBroadcastEmail(payload: {
    subject: string;
    bodyText: string;
    audienceGroup: string;
  }): Promise<any> {
    return requestWithColdStartProtection('/admin/emails/broadcast', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async function getAdminBroadcastCampaigns(): Promise<{ campaigns: any[] }> {
    return requestWithColdStartProtection<{ campaigns: any[] }>('/admin/emails/campaigns');
  }

  async function retryAdminBroadcastCampaign(campaignId: string): Promise<any> {
    return requestWithColdStartProtection(
      `/admin/emails/campaigns/${encodeURIComponent(campaignId)}/retry`,
      { method: 'POST' }
    );
  }

  async function getAdminReleaseDrafts(): Promise<{ drafts: any[] }> {
    return requestWithColdStartProtection<{ drafts: any[] }>('/admin/emails/release-drafts');
  }

  async function detectAdminReleaseDrafts(): Promise<{ drafts: any[] }> {
    return requestWithColdStartProtection<{ drafts: any[] }>('/admin/emails/release-drafts/detect', {
      method: 'POST',
    });
  }

  async function approveAdminReleaseDraft(
    draftId: string,
    payload: { confirmed: boolean; subject?: string; bodyText?: string; audienceGroup?: string }
  ): Promise<any> {
    return requestWithColdStartProtection(
      `/admin/emails/release-drafts/${encodeURIComponent(draftId)}/approve`,
      { method: 'POST', body: JSON.stringify(payload) }
    );
  }

  async function rejectAdminReleaseDraft(draftId: string): Promise<any> {
    return requestWithColdStartProtection(
      `/admin/emails/release-drafts/${encodeURIComponent(draftId)}/reject`,
      { method: 'POST' }
    );
  }

  return {
    getCurrentUser,
    updateProfile,
    getDashboardSummary,
    getAnalyticsOverview,
    getAccounts,
    createAccount,
    updateAccount,
    closeAccount,
    reopenAccount,
    getCash,
    adjustCash,
    executeTransfer,
    getCreditCards,
    createCreditCard,
    updateCreditCard,
    updateCreditCardLimit,
    closeCreditCard,
    reopenCreditCard,
    payCreditCardBill,
    getTransactions,
    createTransaction,
    updateTransaction,
    deleteTransaction,
    getBudget,
    updateBudget,
    updateTotalBudget,
    getInvestments,
    createInvestment,
    updateInvestment,
    updateInvestmentValuation,
    getInvestmentSchedule,
    payInvestment,
    skipOrDeferInvestment,
    updateInvestmentNotifications,
    deleteInvestment,
    getFixedDeposits,
    createFixedDeposit,
    updateFixedDeposit,
    withdrawFixedDeposit,
    deleteFixedDeposit,
    getEmergencyFund,
    updateEmergencyTarget,
    depositEmergencyFund,
    withdrawEmergencyFund,
    getSavingsGoals,
    createSavingsGoal,
    contributeSavingsGoal,
    deleteSavingsGoal,
    getNotifications,
    markNotificationRead,
    dismissNotification,
    remindLaterNotification,
    markAllNotificationsRead,
    triggerReminderCheck,
    getAiStatus,
    getAiInsights,
    askAiAssistant,
    getSupportStatus,
    getSupportConversation,
    clearSupportConversation,
    sendSupportChat,
    getMyFeedback,
    submitFeedback,
    addFeedbackDetails,
    getObligations,
    createObligation,
    updateObligation,
    settleObligation,
    deleteObligation,
    getAdminOverview,
    getAdminUsers,
    requestAdminUserDeletionOtp,
    confirmAdminUserDeletion,
    previewAdminBroadcastEmail,
    sendAdminBroadcastEmail,
    getAdminBroadcastCampaigns,
    retryAdminBroadcastCampaign,
    getAdminReleaseDrafts,
    detectAdminReleaseDrafts,
    approveAdminReleaseDraft,
    rejectAdminReleaseDraft,
  };
}

export const mobileFinancialService = createMobileFinancialService();
