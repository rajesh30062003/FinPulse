import { mobileApi, MobileApiError } from './mobileApi';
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
    return requestWithColdStartProtection<{ message: string; user: IUser }>('/auth/profile', {
      method: 'PUT',
      body: JSON.stringify(payload),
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
    return requestWithColdStartProtection<IBankAccount>('/accounts', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async function updateAccount(id: string, payload: UpdateAccountPayload): Promise<IBankAccount> {
    return requestWithColdStartProtection<IBankAccount>(`/accounts/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async function closeAccount(id: string): Promise<{ message: string; account: IBankAccount }> {
    return requestWithColdStartProtection<{ message: string; account: IBankAccount }>(
      `/accounts/${encodeURIComponent(id)}/close`,
      { method: 'POST' }
    );
  }

  async function reopenAccount(id: string): Promise<{ message: string; account: IBankAccount }> {
    return requestWithColdStartProtection<{ message: string; account: IBankAccount }>(
      `/accounts/${encodeURIComponent(id)}/reopen`,
      { method: 'POST' }
    );
  }

  async function getCash(signal?: AbortSignal): Promise<ICashWallet> {
    const data = await requestWithColdStartProtection<ICashWallet>('/cash', {}, signal);
    return {
      ...data,
      balanceInPaise: toFiniteNumber(data?.balanceInPaise, 0),
    };
  }

  async function adjustCash(payload: AdjustCashPayload): Promise<ICashWallet> {
    return requestWithColdStartProtection<ICashWallet>('/cash/adjust', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async function executeTransfer(payload: ExecuteTransferPayload): Promise<{
    message: string;
    transaction: ITransaction;
  }> {
    return requestWithColdStartProtection<{ message: string; transaction: ITransaction }>('/transfers', {
      method: 'POST',
      body: JSON.stringify({
        ...payload,
        idempotencyKey: payload.idempotencyKey || createIdempotencyKey('xfer'),
      }),
    });
  }

  // ---- Credit Cards ----
  async function getCreditCards(signal?: AbortSignal): Promise<ICreditCard[]> {
    const data = await requestWithColdStartProtection<ICreditCard[]>('/credit-cards', {}, signal);
    return asArray<ICreditCard>(data);
  }

  async function createCreditCard(payload: CreateCreditCardPayload): Promise<ICreditCard> {
    return requestWithColdStartProtection<ICreditCard>('/credit-cards', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async function updateCreditCard(id: string, payload: UpdateCreditCardPayload): Promise<ICreditCard> {
    return requestWithColdStartProtection<ICreditCard>(`/credit-cards/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async function updateCreditCardLimit(id: string, creditLimitInPaise: number): Promise<ICreditCard> {
    return requestWithColdStartProtection<ICreditCard>(
      `/credit-cards/${encodeURIComponent(id)}/limit`,
      {
        method: 'PUT',
        body: JSON.stringify({ creditLimitInPaise }),
      }
    );
  }

  async function closeCreditCard(id: string): Promise<{ message: string; card: ICreditCard }> {
    return requestWithColdStartProtection<{ message: string; card: ICreditCard }>(
      `/credit-cards/${encodeURIComponent(id)}/close`,
      { method: 'POST' }
    );
  }

  async function reopenCreditCard(id: string): Promise<{ message: string; card: ICreditCard }> {
    return requestWithColdStartProtection<{ message: string; card: ICreditCard }>(
      `/credit-cards/${encodeURIComponent(id)}/reopen`,
      { method: 'POST' }
    );
  }

  async function payCreditCardBill(payload: PayCreditCardBillPayload): Promise<{
    message: string;
    transaction: ITransaction;
    card: ICreditCard;
    bank: IBankAccount;
  }> {
    return requestWithColdStartProtection('/credit-cards/pay-bill', {
      method: 'POST',
      body: JSON.stringify(payload),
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
    return requestWithColdStartProtection<ITransaction>('/transactions', {
      method: 'POST',
      body: JSON.stringify({
        ...payload,
        idempotencyKey: payload.idempotencyKey || createIdempotencyKey('tx'),
      }),
    });
  }

  async function updateTransaction(id: string, payload: UpdateTransactionPayload): Promise<ITransaction> {
    return requestWithColdStartProtection<ITransaction>(`/transactions/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async function deleteTransaction(id: string): Promise<{ message: string }> {
    return requestWithColdStartProtection<{ message: string }>(
      `/transactions/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    );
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
    return requestWithColdStartProtection('/budget', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async function updateTotalBudget(payload: UpdateTotalBudgetPayload): Promise<IMobileBudgetReport & { message: string }> {
    return requestWithColdStartProtection('/budget/total', {
      method: 'POST',
      body: JSON.stringify(payload),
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
    return requestWithColdStartProtection('/investments', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async function updateInvestment(id: string, payload: UpdateInvestmentPayload): Promise<any> {
    return requestWithColdStartProtection(`/investments/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async function updateInvestmentValuation(id: string, currentValueInPaise: number): Promise<any> {
    return requestWithColdStartProtection(`/investments/${encodeURIComponent(id)}/valuation`, {
      method: 'PUT',
      body: JSON.stringify({ currentValueInPaise }),
    });
  }

  async function getInvestmentSchedule(id: string, asOf?: string): Promise<any> {
    const q = asOf ? `?asOf=${encodeURIComponent(asOf)}` : '';
    return requestWithColdStartProtection(`/investments/${encodeURIComponent(id)}/schedule${q}`);
  }

  async function payInvestment(id: string, payload: PayInvestmentPayload): Promise<any> {
    return requestWithColdStartProtection(`/investments/${encodeURIComponent(id)}/pay`, {
      method: 'POST',
      body: JSON.stringify({
        ...payload,
        idempotencyKey: payload.idempotencyKey || createIdempotencyKey('sip'),
      }),
    });
  }

  async function skipOrDeferInvestment(id: string, payload: SkipOrDeferInvestmentPayload): Promise<any> {
    return requestWithColdStartProtection(`/investments/${encodeURIComponent(id)}/skip`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async function updateInvestmentNotifications(
    id: string,
    payload: UpdateInvestmentNotificationsPayload
  ): Promise<any> {
    return requestWithColdStartProtection(`/investments/${encodeURIComponent(id)}/notifications`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async function deleteInvestment(id: string): Promise<{ message: string }> {
    return requestWithColdStartProtection<{ message: string }>(
      `/investments/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    );
  }

  // ---- Fixed Deposits ----
  async function getFixedDeposits(signal?: AbortSignal): Promise<IFixedDeposit[]> {
    const data = await requestWithColdStartProtection<IFixedDeposit[]>('/fixed-deposits', {}, signal);
    return asArray<IFixedDeposit>(data);
  }

  async function createFixedDeposit(payload: CreateFixedDepositPayload): Promise<IFixedDeposit> {
    return requestWithColdStartProtection<IFixedDeposit>('/fixed-deposits', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async function updateFixedDeposit(id: string, payload: UpdateFixedDepositPayload): Promise<IFixedDeposit> {
    return requestWithColdStartProtection<IFixedDeposit>(`/fixed-deposits/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async function withdrawFixedDeposit(id: string, payload: WithdrawFixedDepositPayload): Promise<any> {
    return requestWithColdStartProtection(`/fixed-deposits/${encodeURIComponent(id)}/withdraw`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async function deleteFixedDeposit(id: string): Promise<{ message: string }> {
    return requestWithColdStartProtection<{ message: string }>(
      `/fixed-deposits/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    );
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
    return requestWithColdStartProtection<IEmergencyFund>('/emergency-fund/target', {
      method: 'POST',
      body: JSON.stringify({ targetAmountInPaise }),
    });
  }

  async function depositEmergencyFund(payload: {
    amountInPaise: number;
    sourceAccountId: string;
    notes?: string;
  }): Promise<any> {
    return requestWithColdStartProtection('/emergency-fund/deposit', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async function withdrawEmergencyFund(payload: {
    amountInPaise: number;
    destinationAccountId: string;
    notes?: string;
  }): Promise<any> {
    return requestWithColdStartProtection('/emergency-fund/withdraw', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  // ---- Savings Goals ----
  async function getSavingsGoals(signal?: AbortSignal): Promise<ISavingsGoal[]> {
    const data = await requestWithColdStartProtection<ISavingsGoal[]>('/savings-goals', {}, signal);
    return asArray<ISavingsGoal>(data);
  }

  async function createSavingsGoal(payload: CreateSavingsGoalPayload): Promise<ISavingsGoal> {
    return requestWithColdStartProtection<ISavingsGoal>('/savings-goals', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async function contributeSavingsGoal(id: string, payload: ContributeSavingsGoalPayload): Promise<any> {
    return requestWithColdStartProtection(`/savings-goals/${encodeURIComponent(id)}/contribute`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async function deleteSavingsGoal(id: string): Promise<{ message: string }> {
    return requestWithColdStartProtection<{ message: string }>(
      `/savings-goals/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    );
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
  };
}

export const mobileFinancialService = createMobileFinancialService();
