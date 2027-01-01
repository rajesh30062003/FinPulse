// FinPulse Frontend API Client with Smart URL Normalization, Session Persistence and Refresh Token Rotation
import type { AiChatMessage, AiChatResponse, AiInsightsResponse, AiStatusResponse } from '../types/ai';
import type {
  AdminFeedbackMetrics,
  FeedbackCategory,
  FeedbackPriority,
  FeedbackStatus,
  IImprovementRequest,
  ISupportMessage,
  SupportChatResponse,
  SupportStatusResponse,
} from '../types/support';
import {
  generateIdempotencyKey,
  generateOperationId,
  isTransientOfflineError,
  type SyncEntityType,
} from './offline/syncEngine';
import { webOfflineManager, type OfflineMutationCoordinator } from './webOfflineManager';

let inMemoryAccessToken: string | null = null;
let hasLocalRestoredSession = false;
let webOfflineCoordinator: OfflineMutationCoordinator | null = null;

export function registerWebOfflineCoordinator(coord: OfflineMutationCoordinator | null) {
  webOfflineCoordinator = coord;
}

export function setHasLocalSessionForRefresh(active: boolean) {
  hasLocalRestoredSession = active;
}

export function getAccessToken(): string | null {
  return inMemoryAccessToken;
}

export function setAccessToken(token: string | null) {
  inMemoryAccessToken = token;
}

export function getRefreshToken(): string | null {
  // Refresh token is stored strictly in HttpOnly cookie; never exposed in localStorage
  return null;
}

export function setRefreshToken(_token: string | null) {
  // Do not store long-lived refresh tokens in localStorage (enforced by security requirements)
}

export function clearTokens() {
  inMemoryAccessToken = null;
  hasLocalRestoredSession = false;
  if (typeof window !== 'undefined') {
    localStorage.removeItem('finpulse_refresh_token');
    localStorage.removeItem('finpulse_token');
  }
}

export function normalizeApiUrl(rawUrl: string): string {
  let clean = rawUrl.trim().replace(/\/+$/, '');
  if (/^https?:\/\//i.test(clean)) {
    // If user provided base URL without /api, append /api
    if (!clean.endsWith('/api')) {
      clean = `${clean}/api`;
    }
    return clean;
  }
  if (!clean.startsWith('/')) {
    clean = `/${clean}`;
  }
  return clean;
}

export function getEnvApiUrl(): string {
  const raw =
    typeof import.meta !== 'undefined' && typeof import.meta.env !== 'undefined'
      ? import.meta.env.VITE_API_URL
      : undefined;
  return typeof raw === 'string' ? raw.trim() : '';
}

export function getApiBase(): string {
  // 1. Check user override stored in browser
  if (typeof window !== 'undefined') {
    const custom = localStorage.getItem('finpulse_api_url');
    if (custom && custom.trim()) {
      return normalizeApiUrl(custom.trim());
    }
  }

  // 2. Check Vite environment variable VITE_API_URL
  const envUrl = getEnvApiUrl();
  if (envUrl) {
    return normalizeApiUrl(envUrl);
  }

  // 3. Fallback for same-origin dev server
  return '/api';
}

export function setCustomApiUrl(url: string | null) {
  if (typeof window !== 'undefined') {
    if (url && url.trim()) {
      localStorage.setItem('finpulse_api_url', url.trim());
    } else {
      localStorage.removeItem('finpulse_api_url');
    }
  }
}

export function getAuthHeaders(): Record<string, string> {
  const token = inMemoryAccessToken;

  return {
    'Content-Type': 'application/json',
    'Accept': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {})
  };
}

// Mutex promise to deduplicate concurrent refresh calls
let isRefreshingPromise: Promise<any> | null = null;

export async function apiRequest<T = any>(
  endpoint: string,
  options: RequestInit = {},
  isRetry = false
): Promise<T> {
  const base = getApiBase();
  const cleanEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const fullUrl = `${base}${cleanEndpoint}`;

  const headers: Record<string, string> = {
    ...getAuthHeaders(),
    ...((options.headers as Record<string, string>) || {})
  };

  let res: Response;
  try {
    res = await fetch(fullUrl, {
      ...options,
      credentials: 'include', // Includes HttpOnly cookie in same-origin or cross-origin CORS
      headers
    });
  } catch (netErr: any) {
    if (netErr?.name === 'AbortError') {
      throw netErr;
    }
    console.error('API Network Error:', fullUrl, netErr);
    const err = new Error(
      `Cannot connect to FinPulse backend at "${fullUrl}". ` +
      `If using a Render free instance, it may be waking up (please wait 30s) or verify your backend URL.`
    );
    (err as any).status = 0;
    (err as any).code = 'NETWORK_ERROR';
    throw err;
  }

  // Dedicated auth endpoints that must never trigger recursive silent refresh
  const isAuthEndpoint =
    cleanEndpoint.startsWith('/auth/login') ||
    cleanEndpoint.startsWith('/auth/register') ||
    cleanEndpoint.startsWith('/auth/refresh') ||
    cleanEndpoint.startsWith('/auth/logout') ||
    cleanEndpoint.startsWith('/auth/verify-email') ||
    cleanEndpoint.startsWith('/auth/resend-otp') ||
    cleanEndpoint.startsWith('/auth/forgot-password') ||
    cleanEndpoint.startsWith('/auth/reset-password') ||
    cleanEndpoint.startsWith('/auth/reauth') ||
    cleanEndpoint.startsWith('/auth/me');

  // Automatically attempt silent refresh on 401 Unauthorized ONLY for active sessions where access token expired or local offline session exists
  if (res.status === 401 && !isRetry && !isAuthEndpoint && (inMemoryAccessToken !== null || hasLocalRestoredSession)) {
    try {
      if (!isRefreshingPromise) {
        isRefreshingPromise = api.refresh().finally(() => {
          isRefreshingPromise = null;
        });
      }
      await isRefreshingPromise;
      // Retry original request with refreshed access token
      return apiRequest<T>(endpoint, options, true);
    } catch (refreshErr: any) {
      const refreshStatus = Number(refreshErr?.status);
      // Only clear session state on explicit 401/403 token rejection; preserve session on 503/network outages.
      if (refreshStatus === 401 || refreshStatus === 403) {
        clearTokens();
        const err = new Error('Session expired. Please log in again.');
        (err as any).status = 401;
        (err as any).code = 'SESSION_EXPIRED';
        throw err;
      }
      throw refreshErr;
    }
  }

  const contentType = res.headers.get('content-type') || '';
  let data: any = null;

  if (contentType.includes('application/json')) {
    try {
      data = await res.json();
    } catch (parseErr: any) {
      throw new Error(`Failed to parse backend JSON response: ${parseErr.message}`);
    }
  } else {
    const text = await res.text();
    const trimmed = text.trim();

    // Check if response is HTML
    if (trimmed.startsWith('<')) {
      const isVercel = typeof window !== 'undefined' && window.location.hostname.endsWith('vercel.app');
      const isRelative = !base.startsWith('http://') && !base.startsWith('https://');

      let explanation = `Backend returned HTML instead of JSON (HTTP ${res.status}). `;
      if (isVercel && isRelative) {
        explanation += `Your website is hosted on Vercel but trying to call "${fullUrl}" locally. Set VITE_API_URL to your Render backend URL (e.g. https://your-backend.onrender.com) in Vercel settings, or configure it in the login modal.`;
      } else {
        explanation += `The request reached "${fullUrl}", which returned an HTML document. Please verify your Render backend URL and ensure the server is online.`;
      }
      throw new Error(explanation);
    }

    try {
      data = JSON.parse(trimmed);
    } catch {
      data = { message: trimmed };
    }
  }

  if (!res.ok) {
    const errorMsg = data?.error || data?.message || `Request to ${cleanEndpoint} failed (Status ${res.status})`;
    const err = new Error(errorMsg);
    (err as any).status = res.status;
    (err as any).data = data;
    throw err;
  }

  return data as T;
}

export function formatINR(paise: number, showDecimals: boolean = false): string {
  const rupees = paise / 100;
  return rupees.toLocaleString('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: showDecimals ? 2 : 0,
    maximumFractionDigits: 2
  });
}

export function formatNumberINR(paise: number): string {
  const rupees = paise / 100;
  return rupees.toLocaleString('en-IN', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2
  });
}

async function webMutateWithOfflineQueue<T>(params: {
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
    params.expectedUpdatedAt ||
    (typeof params.payload?.expectedUpdatedAt === 'string'
      ? params.payload.expectedUpdatedAt.trim()
      : undefined);

  const enqueueLocal = (reason?: string) =>
    webOfflineCoordinator!.enqueueOfflineMutation<T>({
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
    webOfflineCoordinator &&
    webOfflineCoordinator.getActiveUserId() &&
    (webOfflineCoordinator.isNavigatorOffline() ||
      (params.targetEntityId && params.targetEntityId.startsWith('offline-')))
  ) {
    return enqueueLocal('Offline — Saved locally for automatic synchronization.');
  }

  const headers: Record<string, string> = {
    'X-Idempotency-Key': idemKey,
  };
  if (expectedUpdatedAt) {
    headers['X-Expected-Updated-At'] = expectedUpdatedAt;
  }

  try {
    return await apiRequest<T>(params.endpoint, {
      method: params.method,
      headers,
      ...(params.payload !== undefined ? { body: JSON.stringify(params.payload) } : {}),
    });
  } catch (err) {
    if (
      webOfflineCoordinator &&
      webOfflineCoordinator.getActiveUserId() &&
      isTransientOfflineError(err)
    ) {
      return enqueueLocal(err instanceof Error ? err.message : 'Backend unavailable');
    }
    throw err;
  }
}

export const api = {
  // Authentication & Session
  async login(payload: { email: string; password: string }) {
    const res = await apiRequest<{
      success: boolean;
      accessToken: string;
      refreshToken: string;
      sessionExpiresAt?: string;
      user: any;
      message?: string;
    }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    setAccessToken(res.accessToken);
    return res;
  },

  async register(payload: { name: string; email: string; password: string; confirmPassword?: string }) {
    const res = await apiRequest<{
      success: boolean;
      requiresVerification?: boolean;
      email?: string;
      emailMasked?: string;
      message: string;
      expiresInSeconds?: number;
      cooldownSeconds?: number;
      accessToken?: string;
      refreshToken?: string;
      user?: any;
    }>('/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    if (res.accessToken && !res.requiresVerification) {
      setAccessToken(res.accessToken);
    }
    return res;
  },

  async verifyEmail(payload: { email: string; otp: string }) {
    const res = await apiRequest<{
      success: boolean;
      message: string;
      accessToken: string;
      refreshToken: string;
      sessionExpiresAt?: string;
      user: any;
    }>('/auth/verify-email', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    setAccessToken(res.accessToken);
    return res;
  },

  async resendOtp(email: string) {
    return apiRequest<{
      success: boolean;
      message: string;
      expiresInSeconds: number;
    }>('/auth/resend-otp', {
      method: 'POST',
      body: JSON.stringify({ email })
    });
  },

  async reauthChallenge(payload: { email: string; password: string }) {
    return apiRequest<{
      success: boolean;
      requiresOtp?: boolean;
      emailMasked?: string;
      message: string;
      expiresInSeconds?: number;
      cooldownSeconds?: number;
    }>('/auth/reauth/challenge', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  },

  async reauthVerify(payload: { email: string; password: string; otp: string }) {
    const res = await apiRequest<{
      success: boolean;
      accessToken: string;
      refreshToken: string;
      sessionExpiresAt?: string;
      user: any;
    }>('/auth/reauth/verify', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    setAccessToken(res.accessToken);
    return res;
  },

  async checkHealth(timeoutMs: number = 5000): Promise<boolean> {
    const base = getApiBase();
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const res = await fetch(`${base}/health`, {
        method: 'GET',
        credentials: 'include',
        headers: { Accept: 'application/json' },
        ...(controller ? { signal: controller.signal } : {})
      });
      return res.ok;
    } catch {
      return false;
    } finally {
      if (timer) clearTimeout(timer);
    }
  },

  async refresh() {
    const res = await apiRequest<{
      success: boolean;
      accessToken: string;
      refreshToken: string;
      sessionExpiresAt?: string;
      user: any;
    }>('/auth/refresh', {
      method: 'POST'
    });
    setAccessToken(res.accessToken);
    return res;
  },

  async logout() {
    try {
      await apiRequest('/auth/logout', {
        method: 'POST'
      });
    } catch (e) {
      // Ignore logout errors and clean local tokens anyway
    } finally {
      clearTokens();
    }
  },

  async forgotPassword(email: string) {
    return apiRequest<{ success: boolean; message: string; expiresInSeconds?: number }>('/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email })
    });
  },

  async resetPassword(payload: { email: string; otp: string; newPassword: string; confirmPassword?: string }) {
    return apiRequest<{ success: boolean; message: string }>('/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  },

  async getMe() {
    return apiRequest('/auth/me');
  },

  async updateProfile(data: any) {
    return webMutateWithOfflineQueue({
      entityType: 'profile',
      action: 'update',
      endpoint: '/auth/profile',
      method: 'PUT',
      payload: data,
      buildOptimistic: () => ({
        message: 'Saved offline (pending sync).',
        user: { ...data },
        queuedOffline: true,
      }),
    });
  },

  // Dashboard
  async getDashboardSummary(month?: string, signal?: AbortSignal) {
    const q = month ? `?month=${encodeURIComponent(month)}` : '';
    return apiRequest(`/dashboard/summary${q}`, { signal });
  },

  // Analytics Overview
  async getAnalyticsOverview(
    params: { month?: string; year?: number; period?: 'monthly' | 'weekly' | 'yearly' } = {},
    signal?: AbortSignal
  ) {
    const search = new URLSearchParams();
    if (params.month) search.set('month', params.month);
    if (params.year) search.set('year', String(params.year));
    if (params.period) search.set('period', params.period);
    const q = search.toString() ? `?${search.toString()}` : '';
    return apiRequest(`/analytics/overview${q}`, { signal });
  },

  // Accounts
  async getAccounts() {
    return apiRequest('/accounts');
  },

  async createAccount(data: any) {
    const localId = `offline-bank-${generateOperationId().slice(3)}`;
    return webMutateWithOfflineQueue({
      entityType: 'account',
      action: 'create',
      endpoint: '/accounts',
      method: 'POST',
      payload: data,
      localEntityId: localId,
      buildOptimistic: (_, nowIso) => ({
        id: localId,
        ...data,
        balanceInPaise: Number(data?.openingBalanceInPaise) || 0,
        isActive: true,
        status: 'Active',
        createdAt: nowIso,
        syncStatus: 'pending',
        queuedOffline: true,
      }),
    });
  },

  async updateAccount(id: string, data: any) {
    return webMutateWithOfflineQueue({
      entityType: 'account',
      action: 'update',
      endpoint: `/accounts/${id}`,
      method: 'PUT',
      payload: data,
      targetEntityId: id,
      buildOptimistic: () => ({ id, ...data, syncStatus: 'pending', queuedOffline: true }),
    });
  },

  async closeAccount(id: string) {
    return webMutateWithOfflineQueue({
      entityType: 'account',
      action: 'close',
      endpoint: `/accounts/${id}/close`,
      method: 'POST',
      targetEntityId: id,
      buildOptimistic: () => ({
        message: 'Saved offline.',
        account: { id, isActive: false, status: 'Closed', syncStatus: 'pending' },
        queuedOffline: true,
      }),
    });
  },

  async reopenAccount(id: string) {
    return webMutateWithOfflineQueue({
      entityType: 'account',
      action: 'reopen',
      endpoint: `/accounts/${id}/reopen`,
      method: 'POST',
      targetEntityId: id,
      buildOptimistic: () => ({
        message: 'Saved offline.',
        account: { id, isActive: true, status: 'Active', syncStatus: 'pending' },
        queuedOffline: true,
      }),
    });
  },

  async deleteAccount(id: string) {
    return apiRequest(`/accounts/${id}`, {
      method: 'DELETE'
    });
  },

  async resetBankAndCardSetup(confirmation: string = 'RESET') {
    return apiRequest<{
      success: boolean;
      message: string;
      closedBankCount: number;
      closedCardCount: number;
      closedAccountsCount?: number;
      closedCardsCount?: number;
    }>('/accounts/reset-financial-setup', {
      method: 'POST',
      body: JSON.stringify({ confirmation })
    });
  },

  // Cash
  async getCash() {
    return apiRequest('/cash');
  },

  async adjustCash(data: { newBalanceInPaise: number; reason: string }) {
    return webMutateWithOfflineQueue({
      entityType: 'cash',
      action: 'adjust',
      endpoint: '/cash/adjust',
      method: 'POST',
      payload: data,
      buildOptimistic: (_, nowIso) => ({
        id: 'offline-cash',
        balanceInPaise: data.newBalanceInPaise,
        notes: data.reason,
        updatedAt: nowIso,
        syncStatus: 'pending',
        queuedOffline: true,
      }),
    });
  },

  // Bank Transfers (Cash to Bank & Bank to Bank)
  async getTransfers() {
    return apiRequest('/transfers');
  },

  async executeTransfer(data: {
    transferType: 'cash_to_bank' | 'bank_to_bank';
    sourceAccountId?: string;
    destinationAccountId: string;
    amountInPaise: number;
    description?: string;
    notes?: string;
    date?: string;
    idempotencyKey?: string;
  }) {
    const localId = `offline-xfer-${generateOperationId().slice(3)}`;
    const idemKey = data.idempotencyKey || generateIdempotencyKey('xfer');
    return webMutateWithOfflineQueue({
      entityType: 'transfer',
      action: 'create',
      endpoint: '/transfers',
      method: 'POST',
      payload: { ...data, idempotencyKey: idemKey },
      localEntityId: localId,
      idempotencyKey: idemKey,
      buildOptimistic: (resolvedKey, nowIso) => ({
        message: 'Transfer saved offline (pending sync).',
        queuedOffline: true,
        transaction: {
          id: localId,
          date: data.date || nowIso,
          type: data.transferType === 'cash_to_bank' ? 'cash_deposit' : 'transfer',
          mainCategory: 'Transfer',
          amountInPaise: data.amountInPaise,
          sourceAccountId: data.sourceAccountId,
          destinationAccountId: data.destinationAccountId,
          description: data.description || 'Transfer',
          idempotencyKey: resolvedKey,
          syncStatus: 'pending',
        },
      }),
    });
  },

  // Credit Cards
  async getCreditCards() {
    return apiRequest('/credit-cards');
  },

  async createCreditCard(data: any) {
    const localId = `offline-cc-${generateOperationId().slice(3)}`;
    return webMutateWithOfflineQueue({
      entityType: 'credit_card',
      action: 'create',
      endpoint: '/credit-cards',
      method: 'POST',
      payload: data,
      localEntityId: localId,
      buildOptimistic: () => ({
        id: localId,
        ...data,
        outstandingBalanceInPaise: 0,
        availableCreditInPaise: Number(data?.creditLimitInPaise) || 0,
        isActive: true,
        status: 'Active',
        syncStatus: 'pending',
        queuedOffline: true,
      }),
    });
  },

  async updateCreditCard(id: string, data: any) {
    return webMutateWithOfflineQueue({
      entityType: 'credit_card',
      action: 'update',
      endpoint: `/credit-cards/${id}`,
      method: 'PUT',
      payload: data,
      targetEntityId: id,
      buildOptimistic: () => ({ id, ...data, syncStatus: 'pending', queuedOffline: true }),
    });
  },

  async updateCreditCardLimit(id: string, creditLimitInPaise: number) {
    return webMutateWithOfflineQueue({
      entityType: 'credit_card',
      action: 'update_limit',
      endpoint: `/credit-cards/${id}/limit`,
      method: 'PUT',
      payload: { creditLimitInPaise },
      targetEntityId: id,
      buildOptimistic: () => ({ id, creditLimitInPaise, syncStatus: 'pending', queuedOffline: true }),
    });
  },

  async closeCreditCard(id: string) {
    return webMutateWithOfflineQueue({
      entityType: 'credit_card',
      action: 'close',
      endpoint: `/credit-cards/${id}/close`,
      method: 'POST',
      targetEntityId: id,
      buildOptimistic: () => ({
        message: 'Saved offline.',
        card: { id, isActive: false, status: 'Closed', syncStatus: 'pending' },
        queuedOffline: true,
      }),
    });
  },

  async reopenCreditCard(id: string) {
    return webMutateWithOfflineQueue({
      entityType: 'credit_card',
      action: 'reopen',
      endpoint: `/credit-cards/${id}/reopen`,
      method: 'POST',
      targetEntityId: id,
      buildOptimistic: () => ({
        message: 'Saved offline.',
        card: { id, isActive: true, status: 'Active', syncStatus: 'pending' },
        queuedOffline: true,
      }),
    });
  },

  async deleteCreditCard(id: string) {
    return apiRequest(`/credit-cards/${id}`, {
      method: 'DELETE'
    });
  },

  async payCreditCardBill(data: { creditCardId: string; sourceAccountId: string; paymentAmountInPaise: number; notes?: string }) {
    const localId = `offline-ccbill-${generateOperationId().slice(3)}`;
    return webMutateWithOfflineQueue({
      entityType: 'credit_card_bill',
      action: 'pay',
      endpoint: '/credit-cards/pay-bill',
      method: 'POST',
      payload: data,
      localEntityId: localId,
      buildOptimistic: (resolvedKey, nowIso) => ({
        message: 'Card bill payment saved offline (pending sync).',
        queuedOffline: true,
        transaction: {
          id: localId,
          date: nowIso,
          type: 'credit_card_payment',
          amountInPaise: data.paymentAmountInPaise,
          sourceAccountId: data.sourceAccountId,
          creditCardId: data.creditCardId,
          idempotencyKey: resolvedKey,
          syncStatus: 'pending',
        },
      }),
    });
  },

  // Transactions
  async getTransactions(params?: Record<string, string>, signal?: AbortSignal) {
    const q = params ? '?' + new URLSearchParams(params).toString() : '';
    return apiRequest(`/transactions${q}`, { signal });
  },

  async exportTransactionsCsv() {
    const base = getApiBase();
    const res = await fetch(`${base}/transactions/export/csv`, {
      credentials: 'include',
      headers: getAuthHeaders()
    });
    if (!res.ok) {
      throw new Error(`Failed to export CSV (Status ${res.status})`);
    }
    const blob = await res.blob();
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'finpulse_transactions.csv';
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.URL.revokeObjectURL(url);
  },

  async createTransaction(data: any) {
    const localId = `offline-tx-${generateOperationId().slice(3)}`;
    const idemKey = data?.idempotencyKey || generateIdempotencyKey('tx');
    return webMutateWithOfflineQueue({
      entityType: 'transaction',
      action: 'create',
      endpoint: '/transactions',
      method: 'POST',
      payload: { ...data, idempotencyKey: idemKey },
      localEntityId: localId,
      idempotencyKey: idemKey,
      buildOptimistic: (resolvedKey, nowIso) => ({
        id: localId,
        ...data,
        date: data?.date || nowIso,
        status: 'Completed',
        idempotencyKey: resolvedKey,
        createdAt: nowIso,
        syncStatus: 'pending',
        queuedOffline: true,
      }),
    });
  },

  async updateTransaction(id: string, data: any) {
    return webMutateWithOfflineQueue({
      entityType: 'transaction',
      action: 'update',
      endpoint: `/transactions/${id}`,
      method: 'PUT',
      payload: data,
      targetEntityId: id,
      buildOptimistic: () => ({ id, ...data, syncStatus: 'pending', queuedOffline: true }),
    });
  },

  async deleteTransaction(id: string) {
    return webMutateWithOfflineQueue({
      entityType: 'transaction',
      action: 'delete',
      endpoint: `/transactions/${id}`,
      method: 'DELETE',
      targetEntityId: id,
      buildOptimistic: () => ({ message: 'Deleted offline (pending sync).', queuedOffline: true }),
    });
  },

  // Budget
  async getBudget(month?: string, signal?: AbortSignal) {
    const q = month ? `?month=${encodeURIComponent(month)}` : '';
    return apiRequest(`/budget${q}`, { signal });
  },

  async updateBudget(data: any) {
    return webMutateWithOfflineQueue({
      entityType: 'budget',
      action: 'update',
      endpoint: '/budget',
      method: 'POST',
      payload: data,
      buildOptimistic: () => ({ message: 'Budget saved offline.', allocation: data, queuedOffline: true }),
    });
  },

  async updateTotalBudget(data: { monthYear?: string; totalBudgetInPaise: number }) {
    return webMutateWithOfflineQueue({
      entityType: 'budget',
      action: 'update_total',
      endpoint: '/budget/total',
      method: 'POST',
      payload: data,
      buildOptimistic: () => ({
        message: 'Total budget saved offline.',
        totalBudgetPaise: data.totalBudgetInPaise,
        queuedOffline: true,
      }),
    });
  },

  // Investments
  async getInvestments() {
    return apiRequest('/investments');
  },

  async createInvestment(data: any) {
    const localId = `offline-inv-${generateOperationId().slice(3)}`;
    return webMutateWithOfflineQueue({
      entityType: 'investment',
      action: 'create',
      endpoint: '/investments',
      method: 'POST',
      payload: data,
      localEntityId: localId,
      buildOptimistic: (_, nowIso) => ({
        id: localId,
        ...data,
        currentValueInPaise: data?.currentValueInPaise ?? data?.investedAmountInPaise,
        createdAt: nowIso,
        syncStatus: 'pending',
        queuedOffline: true,
      }),
    });
  },

  async updateInvestment(id: string, data: any) {
    return webMutateWithOfflineQueue({
      entityType: 'investment',
      action: 'update',
      endpoint: `/investments/${id}`,
      method: 'PUT',
      payload: data,
      targetEntityId: id,
      buildOptimistic: () => ({ id, ...data, syncStatus: 'pending', queuedOffline: true }),
    });
  },

  async updateInvestmentValuation(id: string, currentValueInPaise: number) {
    return webMutateWithOfflineQueue({
      entityType: 'investment',
      action: 'valuation',
      endpoint: `/investments/${id}/valuation`,
      method: 'PUT',
      payload: { currentValueInPaise },
      targetEntityId: id,
      buildOptimistic: () => ({ id, currentValueInPaise, syncStatus: 'pending', queuedOffline: true }),
    });
  },

  async getInvestmentSchedule(id: string, asOf?: string) {
    const q = asOf ? `?asOf=${encodeURIComponent(asOf)}` : '';
    return apiRequest(`/investments/${encodeURIComponent(id)}/schedule${q}`);
  },

  async payInvestment(id: string, data: any) {
    const localId = `offline-invpay-${generateOperationId().slice(3)}`;
    const idemKey = data?.idempotencyKey || generateIdempotencyKey('sip');
    return webMutateWithOfflineQueue({
      entityType: 'investment_pay',
      action: 'pay',
      endpoint: `/investments/${encodeURIComponent(id)}/pay`,
      method: 'POST',
      payload: { ...data, idempotencyKey: idemKey },
      localEntityId: localId,
      targetEntityId: id,
      idempotencyKey: idemKey,
      buildOptimistic: () => ({
        message: 'SIP contribution saved offline (pending sync).',
        syncStatus: 'pending',
        queuedOffline: true,
      }),
    });
  },

  async skipOrDeferInvestment(id: string, data: { periodKey: string; dueDate?: string; action: 'skip' | 'defer'; deferredToDate?: string; notes?: string }) {
    return webMutateWithOfflineQueue({
      entityType: 'investment_skip',
      action: 'skip',
      endpoint: `/investments/${encodeURIComponent(id)}/skip`,
      method: 'POST',
      payload: data,
      targetEntityId: id,
      buildOptimistic: () => ({ message: 'Saved offline.', queuedOffline: true }),
    });
  },

  async updateInvestmentNotifications(id: string, data: { notificationsEnabled?: boolean; reminderDaysBefore?: number; action?: 'dismiss' | 'remind_later' | 'clear_snooze'; periodKey?: string; snoozeHours?: number; snoozeUntil?: string }) {
    return webMutateWithOfflineQueue({
      entityType: 'investment',
      action: 'notifications',
      endpoint: `/investments/${encodeURIComponent(id)}/notifications`,
      method: 'PUT',
      payload: data,
      targetEntityId: id,
      buildOptimistic: () => ({ id, ...data, queuedOffline: true }),
    });
  },

  async deleteInvestment(id: string) {
    return webMutateWithOfflineQueue({
      entityType: 'investment',
      action: 'delete',
      endpoint: `/investments/${id}`,
      method: 'DELETE',
      targetEntityId: id,
      buildOptimistic: () => ({ message: 'Deleted offline (pending sync).', queuedOffline: true }),
    });
  },

  // Fixed Deposits
  async getFixedDeposits() {
    return apiRequest('/fixed-deposits');
  },

  async createFixedDeposit(data: any) {
    const localId = `offline-fd-${generateOperationId().slice(3)}`;
    return webMutateWithOfflineQueue({
      entityType: 'fixed_deposit',
      action: 'create',
      endpoint: '/fixed-deposits',
      method: 'POST',
      payload: data,
      localEntityId: localId,
      buildOptimistic: (_, nowIso) => ({
        id: localId,
        ...data,
        status: 'Active',
        createdAt: nowIso,
        syncStatus: 'pending',
        queuedOffline: true,
      }),
    });
  },

  async updateFixedDeposit(id: string, data: any) {
    return webMutateWithOfflineQueue({
      entityType: 'fixed_deposit',
      action: 'update',
      endpoint: `/fixed-deposits/${id}`,
      method: 'PUT',
      payload: data,
      targetEntityId: id,
      buildOptimistic: () => ({ id, ...data, syncStatus: 'pending', queuedOffline: true }),
    });
  },

  async withdrawFixedDeposit(
    id: string,
    data: {
      withdrawalType: 'premature' | 'maturity';
      earnedInterestInPaise: number;
      penaltyInPaise?: number;
      otherChargesInPaise?: number;
      chargesType?: 'estimated' | 'bank_confirmed';
      profitType?: 'estimated' | 'actual';
      destinationType: 'bank' | 'cash';
      destinationAccountId?: string;
      withdrawalDate?: string;
      notes?: string;
    }
  ) {
    return webMutateWithOfflineQueue({
      entityType: 'fixed_deposit',
      action: 'withdraw',
      endpoint: `/fixed-deposits/${id}/withdraw`,
      method: 'POST',
      payload: data,
      targetEntityId: id,
      buildOptimistic: () => ({ message: 'Withdrawal saved offline.', queuedOffline: true }),
    });
  },

  async deleteFixedDeposit(id: string) {
    return webMutateWithOfflineQueue({
      entityType: 'fixed_deposit',
      action: 'delete',
      endpoint: `/fixed-deposits/${id}`,
      method: 'DELETE',
      targetEntityId: id,
      buildOptimistic: () => ({ message: 'Deleted offline.', queuedOffline: true }),
    });
  },

  // Emergency Fund
  async getEmergencyFund() {
    return apiRequest('/emergency-fund');
  },

  async updateEmergencyTarget(targetAmountInPaise: number) {
    return webMutateWithOfflineQueue({
      entityType: 'emergency_fund',
      action: 'target',
      endpoint: '/emergency-fund/target',
      method: 'POST',
      payload: { targetAmountInPaise },
      buildOptimistic: () => ({ targetAmountInPaise, syncStatus: 'pending', queuedOffline: true }),
    });
  },

  async depositEmergencyFund(data: { amountInPaise: number; sourceAccountId: string; notes?: string }) {
    const localId = `offline-efd-${generateOperationId().slice(3)}`;
    return webMutateWithOfflineQueue({
      entityType: 'emergency_fund',
      action: 'deposit',
      endpoint: '/emergency-fund/deposit',
      method: 'POST',
      payload: data,
      localEntityId: localId,
      buildOptimistic: () => ({ message: 'Deposit saved offline.', queuedOffline: true }),
    });
  },

  async withdrawEmergencyFund(data: { amountInPaise: number; destinationAccountId: string; notes?: string }) {
    const localId = `offline-efw-${generateOperationId().slice(3)}`;
    return webMutateWithOfflineQueue({
      entityType: 'emergency_fund',
      action: 'withdraw',
      endpoint: '/emergency-fund/withdraw',
      method: 'POST',
      payload: data,
      localEntityId: localId,
      buildOptimistic: () => ({ message: 'Withdrawal saved offline.', queuedOffline: true }),
    });
  },

  // Savings
  async getSavingsGoals() {
    return apiRequest('/savings-goals');
  },

  async createSavingsGoal(data: any) {
    const localId = `offline-goal-${generateOperationId().slice(3)}`;
    return webMutateWithOfflineQueue({
      entityType: 'savings_goal',
      action: 'create',
      endpoint: '/savings-goals',
      method: 'POST',
      payload: data,
      localEntityId: localId,
      buildOptimistic: () => ({
        id: localId,
        ...data,
        savedAmountInPaise: 0,
        syncStatus: 'pending',
        queuedOffline: true,
      }),
    });
  },

  async contributeSavingsGoal(id: string, data: { amountInPaise: number; sourceAccountId: string }) {
    const localId = `offline-goaltx-${generateOperationId().slice(3)}`;
    return webMutateWithOfflineQueue({
      entityType: 'savings_goal',
      action: 'contribute',
      endpoint: `/savings-goals/${id}/contribute`,
      method: 'POST',
      payload: data,
      localEntityId: localId,
      targetEntityId: id,
      buildOptimistic: () => ({ message: 'Contribution saved offline.', queuedOffline: true }),
    });
  },

  async deleteSavingsGoal(id: string) {
    return webMutateWithOfflineQueue({
      entityType: 'savings_goal',
      action: 'delete',
      endpoint: `/savings-goals/${id}`,
      method: 'DELETE',
      targetEntityId: id,
      buildOptimistic: () => ({ message: 'Deleted offline.', queuedOffline: true }),
    });
  },

  // Notifications
  async getNotifications() {
    return apiRequest('/notifications');
  },

  async markNotificationRead(id: string) {
    return apiRequest(`/notifications/${id}/read`, {
      method: 'POST'
    });
  },

  async dismissNotification(id: string) {
    return apiRequest(`/notifications/${encodeURIComponent(id)}/dismiss`, {
      method: 'POST'
    });
  },

  async remindLaterNotification(id: string, snoozeHours = 24) {
    return apiRequest(`/notifications/${encodeURIComponent(id)}/remind-later`, {
      method: 'POST',
      body: JSON.stringify({ snoozeHours })
    });
  },

  async markAllNotificationsRead() {
    return apiRequest('/notifications/mark-all-read', {
      method: 'POST'
    });
  },

  async triggerReminderCheck() {
    return apiRequest('/notifications/trigger-check', {
      method: 'POST'
    });
  },

  // SMTP Diagnostics
  async getSmtpStatus() {
    return apiRequest<{
      configured: boolean;
      host: string;
      port: number;
      secure: boolean;
      userMasked: string;
      from: string;
      verified: boolean;
      message: string;
      timestamp: string;
    }>('/system/smtp-status');
  },

  async testSmtpConnection(targetEmail?: string) {
    return apiRequest<{
      success: boolean;
      message: string;
      messageId?: string;
      error?: string;
      code?: string;
      response?: string;
      details?: any;
    }>('/system/smtp-test', {
      method: 'POST',
      body: JSON.stringify({ email: targetEmail })
    });
  },

  // Scenarios
  async resetScenarios() {
    return apiRequest('/scenarios/reset', {
      method: 'POST'
    });
  },

  async verifyAllScenarios() {
    return apiRequest('/scenarios/verify-all');
  },

  // FinPulse Gemini AI
  async getAiStatus(): Promise<AiStatusResponse> {
    return apiRequest<AiStatusResponse>('/ai/status');
  },

  async getAiInsights(params: { monthYear?: string; forceRefresh?: boolean } = {}): Promise<AiInsightsResponse> {
    return apiRequest<AiInsightsResponse>('/ai/insights', {
      method: 'POST',
      body: JSON.stringify({
        monthYear: params.monthYear,
        forceRefresh: Boolean(params.forceRefresh),
      })
    });
  },

  async askAiAssistant(params: {
    message: string;
    monthYear?: string;
    history?: AiChatMessage[];
  }): Promise<AiChatResponse> {
    return apiRequest<AiChatResponse>('/ai/chat', {
      method: 'POST',
      body: JSON.stringify(params)
    });
  },

  // FinPulse AI Help & Support + Admin Feedback
  async getSupportStatus(): Promise<SupportStatusResponse> {
    return apiRequest<SupportStatusResponse>('/support/status');
  },

  async getSupportConversation(): Promise<{ messages: ISupportMessage[] }> {
    return apiRequest<{ messages: ISupportMessage[] }>('/support/conversation');
  },

  async clearSupportConversation(): Promise<{ success: boolean }> {
    return apiRequest<{ success: boolean }>('/support/conversation', {
      method: 'DELETE'
    });
  },

  async sendSupportChat(message: string): Promise<SupportChatResponse> {
    return apiRequest<SupportChatResponse>('/support/chat', {
      method: 'POST',
      body: JSON.stringify({ message, source: 'web' })
    });
  },

  async getMyFeedback(): Promise<{ items: IImprovementRequest[] }> {
    return apiRequest<{ items: IImprovementRequest[] }>('/support/feedback');
  },

  async submitFeedback(payload: {
    title: string;
    description: string;
    originalMessage?: string;
    category: FeedbackCategory;
    priority: FeedbackPriority;
    affectedModule: string;
    linkToExistingId?: string;
  }): Promise<{ success: boolean; request: IImprovementRequest; linkedToDuplicate: boolean }> {
    return apiRequest('/support/feedback', {
      method: 'POST',
      body: JSON.stringify({ ...payload, source: 'web' })
    });
  },

  async addFeedbackDetails(id: string, details: string): Promise<{ success: boolean; request: IImprovementRequest }> {
    return apiRequest(`/support/feedback/${encodeURIComponent(id)}/details`, {
      method: 'POST',
      body: JSON.stringify({ details })
    });
  },

  async getAdminFeedback(params?: {
    search?: string;
    status?: string;
    category?: string;
    priority?: string;
    sortBy?: string;
  }): Promise<{ metrics: AdminFeedbackMetrics; items: IImprovementRequest[] }> {
    const q = new URLSearchParams();
    if (params?.search) q.set('search', params.search);
    if (params?.status) q.set('status', params.status);
    if (params?.category) q.set('category', params.category);
    if (params?.priority) q.set('priority', params.priority);
    if (params?.sortBy) q.set('sortBy', params.sortBy);
    const qs = q.toString() ? `?${q.toString()}` : '';
    return apiRequest(`/admin/feedback${qs}`);
  },

  async updateAdminFeedback(
    id: string,
    payload: {
      status?: FeedbackStatus;
      priority?: FeedbackPriority;
      adminNotes?: string;
      adminResponse?: string;
      notifyUser?: boolean;
    }
  ): Promise<{ success: boolean; request: IImprovementRequest; userEmailResult?: any }> {
    return apiRequest(`/admin/feedback/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload)
    });
  },

  async exportAdminFeedbackCsv() {
    const headers: Record<string, string> = {};
    const token = getAccessToken();
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const res = await fetch(`${getApiBase()}/admin/feedback/export/csv`, {
      method: 'GET',
      headers,
      credentials: 'include'
    });
    if (!res.ok) throw new Error('Failed to export feedback CSV');
    const blob = await res.blob();
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `finpulse-user-feedback-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.URL.revokeObjectURL(url);
  },

  async testAdminSupportEmail(): Promise<{ success: boolean; provider: string; recipientMasked?: string; messageId?: string; error?: string; code?: string }> {
    return apiRequest('/admin/email/test-support', {
      method: 'POST'
    });
  },

  // Admin Panel, Account Deletion & Broadcast Email Center
  async getAdminOverview() {
    return apiRequest('/admin/overview');
  },

  async getAdminUsers(params?: { search?: string; role?: string }) {
    const q = new URLSearchParams();
    if (params?.search) q.set('search', params.search);
    if (params?.role) q.set('role', params.role);
    const qs = q.toString() ? `?${q.toString()}` : '';
    return apiRequest<{ users: any[] }>(`/admin/users${qs}`);
  },

  async requestAdminUserDeletionOtp(userId: string) {
    return apiRequest<{
      success: boolean;
      otpRecipientMasked: string;
      message: string;
      expiresInSeconds: number;
      cooldownSeconds: number;
    }>(`/admin/users/${encodeURIComponent(userId)}/delete/request-otp`, {
      method: 'POST'
    });
  },

  async confirmAdminUserDeletion(userId: string, payload: { otp: string; confirmation: string }) {
    return apiRequest<{ success: boolean; message: string; user: any; dateKey: string }>(
      `/admin/users/${encodeURIComponent(userId)}/delete/confirm`,
      {
        method: 'POST',
        body: JSON.stringify(payload)
      }
    );
  },

  async previewAdminBroadcastEmail(payload: {
    subject: string;
    bodyText: string;
    audienceGroup: string;
  }) {
    return apiRequest<{
      subject: string;
      bodyText: string;
      bodyHtml: string;
      audienceGroup: string;
      recipientCount: number;
      sampleRecipients: Array<{ name: string; emailMasked: string }>;
    }>('/admin/emails/preview', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  },

  async sendAdminBroadcastEmail(payload: {
    subject: string;
    bodyText: string;
    audienceGroup: string;
  }) {
    return apiRequest<{ success: boolean; campaign: any }>('/admin/emails/broadcast', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  },

  async getAdminBroadcastCampaigns() {
    return apiRequest<{ campaigns: any[] }>('/admin/emails/campaigns');
  },

  async retryAdminBroadcastCampaign(campaignId: string) {
    return apiRequest<{ success: boolean; campaign: any }>(
      `/admin/emails/campaigns/${encodeURIComponent(campaignId)}/retry`,
      { method: 'POST' }
    );
  },

  async getAdminReleaseDrafts() {
    return apiRequest<{ drafts: any[] }>('/admin/emails/release-drafts');
  },

  async detectAdminReleaseDrafts(custom?: {
    platform: 'android' | 'web';
    version: string;
    releaseNotes?: string[];
    updateInstructions?: string;
  }) {
    return apiRequest<{ drafts: any[] }>('/admin/emails/release-drafts/detect', {
      method: 'POST',
      body: JSON.stringify(custom || {})
    });
  },

  async approveAdminReleaseDraft(
    draftId: string,
    payload: { confirmed: boolean; subject?: string; bodyText?: string; audienceGroup?: string }
  ) {
    return apiRequest<{ success: boolean; draft: any; campaign: any }>(
      `/admin/emails/release-drafts/${encodeURIComponent(draftId)}/approve`,
      {
        method: 'POST',
        body: JSON.stringify(payload)
      }
    );
  },

  async rejectAdminReleaseDraft(draftId: string) {
    return apiRequest<{ success: boolean; draft: any }>(
      `/admin/emails/release-drafts/${encodeURIComponent(draftId)}/reject`,
      { method: 'POST' }
    );
  },

  // Money Owed & Deposits (Borrow, Lend, Refundable Deposits)
  async getObligations(type?: string) {
    const qs = type ? `?type=${encodeURIComponent(type)}` : '';
    return apiRequest<{ items: any[]; summary: any }>(`/obligations${qs}`);
  },

  async createObligation(payload: any) {
    const localId = `offline-obl-${generateOperationId().slice(3)}`;
    const idemKey = payload?.idempotencyKey || generateIdempotencyKey('obl');
    return webMutateWithOfflineQueue({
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
        outstandingAmountInPaise: Number(payload?.amountInPaise) || 0,
        status: 'Pending',
        settlements: [],
        idempotencyKey: resolvedKey,
        createdAt: nowIso,
        updatedAt: nowIso,
        syncStatus: 'pending',
        queuedOffline: true,
      }),
    });
  },

  async updateObligation(id: string, payload: any) {
    return webMutateWithOfflineQueue({
      entityType: 'obligation',
      action: 'update',
      endpoint: `/obligations/${encodeURIComponent(id)}`,
      method: 'PUT',
      payload,
      targetEntityId: id,
      buildOptimistic: () => ({ id, ...payload, syncStatus: 'pending', queuedOffline: true }),
    });
  },

  async settleObligation(id: string, payload: any) {
    const idemKey = payload?.idempotencyKey || generateIdempotencyKey('settle');
    return webMutateWithOfflineQueue({
      entityType: 'obligation',
      action: 'settle',
      endpoint: `/obligations/${encodeURIComponent(id)}/settle`,
      method: 'POST',
      payload: { ...payload, idempotencyKey: idemKey },
      targetEntityId: id,
      idempotencyKey: idemKey,
      buildOptimistic: () => ({ id, queuedOffline: true, syncStatus: 'pending' }),
    });
  },

  async deleteObligation(id: string) {
    return webMutateWithOfflineQueue({
      entityType: 'obligation',
      action: 'delete',
      endpoint: `/obligations/${encodeURIComponent(id)}`,
      method: 'DELETE',
      targetEntityId: id,
      buildOptimistic: () => ({ message: 'Archived offline.', queuedOffline: true }),
    });
  },

  // System Health
  async getHealth() {
    return apiRequest('/health');
  },

  async getSystemStatus() {
    return apiRequest('/system/status');
  }
};

// Connect WebOfflineManager transport & offline mutation hook cleanly
webOfflineManager.setTransport({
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
    return apiRequest<T>(endpoint, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  },
  checkHealth: () => api.checkHealth(),
  hasAccessToken: () => Boolean(getAccessToken()),
  refreshSession: () => api.refresh(),
});
registerWebOfflineCoordinator(webOfflineManager.mutationCoordinator);
