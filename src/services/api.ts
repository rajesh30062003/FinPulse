// FinPulse Frontend API Client with Smart URL Normalization, Session Persistence and Refresh Token Rotation

let inMemoryAccessToken: string | null = null;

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

const DEFAULT_PRODUCTION_API_URL = 'https://finpulse-6xl1.onrender.com';

export function getApiBase(): string {
  // 1. Check user override stored in browser
  if (typeof window !== 'undefined') {
    const custom = localStorage.getItem('finpulse_api_url');
    if (custom && custom.trim()) {
      return normalizeApiUrl(custom.trim());
    }
  }

  // 2. Check Vite environment variable VITE_API_URL
  const envUrl = (import.meta.env.VITE_API_URL as string | undefined)?.trim();
  if (envUrl) {
    return normalizeApiUrl(envUrl);
  }

  // 3. Vercel Preview fallback when VITE_API_URL is scoped to Production only
  if (typeof window !== 'undefined' && window.location.hostname.endsWith('.vercel.app')) {
    return normalizeApiUrl(DEFAULT_PRODUCTION_API_URL);
  }

  // 4. Fallback for same-origin dev server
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

function emitNetworkStatus(online: boolean) {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('finpulse:network-status', { detail: { online } }));
  }
}

export async function apiRequest<T = any>(
  endpoint: string,
  options: RequestInit = {},
  isRetry = false
): Promise<T> {
  const base = getApiBase();
  const cleanEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const fullUrl = `${base}${cleanEndpoint}`;
  const method = (options.method || 'GET').toUpperCase();
  const isWriteOperation = method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS';

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    emitNetworkStatus(false);
    const offlineErr = new Error(
      isWriteOperation
        ? 'You are currently offline. Financial write operations are disabled until your connection is restored.'
        : 'You are currently offline. Live financial data requires an active internet connection.'
    );
    (offlineErr as any).code = 'OFFLINE';
    throw offlineErr;
  }

  const headers: Record<string, string> = {
    ...getAuthHeaders(),
    ...((options.headers as Record<string, string>) || {})
  };

  let res: Response;
  try {
    res = await fetch(fullUrl, {
      ...options,
      cache: 'no-store', // Never serve stale financial or auth data from browser HTTP cache
      credentials: 'include', // Includes HttpOnly cookie in same-origin or cross-origin CORS
      headers
    });
    emitNetworkStatus(true);
  } catch (netErr: any) {
    if (netErr?.name === 'AbortError') {
      throw netErr;
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      emitNetworkStatus(false);
      const offlineErr = new Error(
        isWriteOperation
          ? 'Connection lost before the backend could confirm this operation. Please reconnect and verify before retrying.'
          : 'You are currently offline. Live financial data requires an active internet connection.'
      );
      (offlineErr as any).code = 'OFFLINE';
      throw offlineErr;
    }
    console.error('API Network Error:', fullUrl, netErr);
    throw new Error(
      `Cannot connect to FinPulse backend at "${fullUrl}". ` +
      `If using a Render free instance, it may be waking up (please wait 30s) or verify your backend URL.`
    );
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
    cleanEndpoint.startsWith('/auth/me');

  // Automatically attempt silent refresh on 401 Unauthorized ONLY for active sessions where access token expired
  if (res.status === 401 && !isRetry && !isAuthEndpoint && inMemoryAccessToken !== null) {
    try {
      if (!isRefreshingPromise) {
        isRefreshingPromise = api.refresh().finally(() => {
          isRefreshingPromise = null;
        });
      }
      await isRefreshingPromise;
      // Retry original request with refreshed access token
      return apiRequest<T>(endpoint, options, true);
    } catch {
      clearTokens();
      const err = new Error('Session expired. Please log in again.');
      (err as any).status = 401;
      (err as any).code = 'SESSION_EXPIRED';
      throw err;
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

export const api = {
  // Authentication & Session
  async login(payload: { email: string; password: string }) {
    const res = await apiRequest<{
      success: boolean;
      accessToken: string;
      refreshToken: string;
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
      message: string;
      accessToken?: string;
      refreshToken?: string;
      user?: any;
    }>('/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    if (res.accessToken) {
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

  async refresh() {
    const res = await apiRequest<{
      success: boolean;
      accessToken: string;
      refreshToken: string;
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
    return apiRequest('/auth/profile', {
      method: 'PUT',
      body: JSON.stringify(data)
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
    return apiRequest('/accounts', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  },

  async updateAccount(id: string, data: any) {
    return apiRequest(`/accounts/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data)
    });
  },

  async closeAccount(id: string) {
    return apiRequest(`/accounts/${id}/close`, {
      method: 'POST'
    });
  },

  async reopenAccount(id: string) {
    return apiRequest(`/accounts/${id}/reopen`, {
      method: 'POST'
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
    return apiRequest('/cash/adjust', {
      method: 'POST',
      body: JSON.stringify(data)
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
    return apiRequest('/transfers', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  },

  // Credit Cards
  async getCreditCards() {
    return apiRequest('/credit-cards');
  },

  async createCreditCard(data: any) {
    return apiRequest('/credit-cards', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  },

  async updateCreditCard(id: string, data: any) {
    return apiRequest(`/credit-cards/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data)
    });
  },

  async updateCreditCardLimit(id: string, creditLimitInPaise: number) {
    return apiRequest(`/credit-cards/${id}/limit`, {
      method: 'PUT',
      body: JSON.stringify({ creditLimitInPaise })
    });
  },

  async closeCreditCard(id: string) {
    return apiRequest(`/credit-cards/${id}/close`, {
      method: 'POST'
    });
  },

  async reopenCreditCard(id: string) {
    return apiRequest(`/credit-cards/${id}/reopen`, {
      method: 'POST'
    });
  },

  async deleteCreditCard(id: string) {
    return apiRequest(`/credit-cards/${id}`, {
      method: 'DELETE'
    });
  },

  async payCreditCardBill(data: { creditCardId: string; sourceAccountId: string; paymentAmountInPaise: number; notes?: string }) {
    return apiRequest('/credit-cards/pay-bill', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  },

  // Transactions
  async getTransactions(params?: Record<string, string>, signal?: AbortSignal) {
    const q = params ? '?' + new URLSearchParams(params).toString() : '';
    return apiRequest(`/transactions${q}`, { signal });
  },

  async exportTransactionsCsv() {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      emitNetworkStatus(false);
      throw new Error('You are currently offline. Exporting transactions requires an active internet connection.');
    }
    const base = getApiBase();
    const res = await fetch(`${base}/transactions/export/csv`, {
      cache: 'no-store',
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
    return apiRequest('/transactions', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  },

  async updateTransaction(id: string, data: any) {
    return apiRequest(`/transactions/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data)
    });
  },

  async deleteTransaction(id: string) {
    return apiRequest(`/transactions/${id}`, {
      method: 'DELETE'
    });
  },

  // Budget
  async getBudget(month?: string, signal?: AbortSignal) {
    const q = month ? `?month=${encodeURIComponent(month)}` : '';
    return apiRequest(`/budget${q}`, { signal });
  },

  async updateBudget(data: any) {
    return apiRequest('/budget', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  },

  async updateTotalBudget(data: { monthYear?: string; totalBudgetInPaise: number }) {
    return apiRequest('/budget/total', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  },

  // Investments
  async getInvestments() {
    return apiRequest('/investments');
  },

  async createInvestment(data: any) {
    return apiRequest('/investments', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  },

  async updateInvestment(id: string, data: any) {
    return apiRequest(`/investments/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data)
    });
  },

  async updateInvestmentValuation(id: string, currentValueInPaise: number) {
    return apiRequest(`/investments/${id}/valuation`, {
      method: 'PUT',
      body: JSON.stringify({ currentValueInPaise })
    });
  },

  async deleteInvestment(id: string) {
    return apiRequest(`/investments/${id}`, {
      method: 'DELETE'
    });
  },

  // Fixed Deposits
  async getFixedDeposits() {
    return apiRequest('/fixed-deposits');
  },

  async createFixedDeposit(data: any) {
    return apiRequest('/fixed-deposits', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  },

  async updateFixedDeposit(id: string, data: any) {
    return apiRequest(`/fixed-deposits/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data)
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
    return apiRequest(`/fixed-deposits/${id}/withdraw`, {
      method: 'POST',
      body: JSON.stringify(data)
    });
  },

  async deleteFixedDeposit(id: string) {
    return apiRequest(`/fixed-deposits/${id}`, {
      method: 'DELETE'
    });
  },

  // Emergency Fund
  async getEmergencyFund() {
    return apiRequest('/emergency-fund');
  },

  async updateEmergencyTarget(targetAmountInPaise: number) {
    return apiRequest('/emergency-fund/target', {
      method: 'POST',
      body: JSON.stringify({ targetAmountInPaise })
    });
  },

  async depositEmergencyFund(data: { amountInPaise: number; sourceAccountId: string; notes?: string }) {
    return apiRequest('/emergency-fund/deposit', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  },

  async withdrawEmergencyFund(data: { amountInPaise: number; destinationAccountId: string; notes?: string }) {
    return apiRequest('/emergency-fund/withdraw', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  },

  // Savings
  async getSavingsGoals() {
    return apiRequest('/savings-goals');
  },

  async createSavingsGoal(data: any) {
    return apiRequest('/savings-goals', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  },

  async contributeSavingsGoal(id: string, data: { amountInPaise: number; sourceAccountId: string }) {
    return apiRequest(`/savings-goals/${id}/contribute`, {
      method: 'POST',
      body: JSON.stringify(data)
    });
  },

  async deleteSavingsGoal(id: string) {
    return apiRequest(`/savings-goals/${id}`, {
      method: 'DELETE'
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

  // System Health
  async getHealth() {
    return apiRequest('/health');
  },

  async getSystemStatus() {
    return apiRequest('/system/status');
  }
};
