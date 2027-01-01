import type {
  IAnalyticsOverview,
  IBankAccount,
  ICashWallet,
  ICreditCard,
  IDashboardSummary,
  IEmergencyFund,
  IFixedDeposit,
  IMoneyObligation,
  INotification,
  ISavingsGoal,
  ITransaction,
  IUser,
} from '../../types';
import type {
  IMobileBudgetReport,
  IMobileInvestmentsResponse,
} from '../../mobile/types';
import type { EncryptedVault } from './encryptedVault';

export type OperationSyncStatus = 'pending' | 'syncing' | 'failed' | 'conflict';

export type SyncEntityType =
  | 'transaction'
  | 'transfer'
  | 'account'
  | 'cash'
  | 'credit_card'
  | 'credit_card_bill'
  | 'budget'
  | 'investment'
  | 'investment_pay'
  | 'investment_skip'
  | 'fixed_deposit'
  | 'emergency_fund'
  | 'savings_goal'
  | 'obligation'
  | 'notification'
  | 'profile';

export interface PendingSyncOperation {
  operationId: string;
  idempotencyKey: string;
  sequence: number;
  userId: string;
  entityType: SyncEntityType;
  action: string;
  endpoint: string;
  method: 'POST' | 'PUT' | 'DELETE';
  payload?: Record<string, any>;
  localEntityId?: string;
  targetEntityId?: string;
  expectedUpdatedAt?: string;
  createdAt: string;
  status: OperationSyncStatus;
  attemptCount: number;
  nextRetryAt: number;
  lastError?: string;
  lastHttpStatus?: number;
}

export interface PersistedSyncQueueState {
  version: 1;
  nextSequence: number;
  operations: PendingSyncOperation[];
  idMappings: Record<string, string>;
}

export interface CachedFinancialBundle {
  userId: string;
  selectedMonthYear: string;
  profile: IUser | null;
  summary: IDashboardSummary | null;
  analytics: IAnalyticsOverview | null;
  accounts: IBankAccount[];
  cash: ICashWallet | null;
  creditCards: ICreditCard[];
  transactions: ITransaction[];
  budget: IMobileBudgetReport | any | null;
  investments: IMobileInvestmentsResponse | any | null;
  fixedDeposits: IFixedDeposit[];
  emergencyFund: IEmergencyFund | null;
  savingsGoals: ISavingsGoal[];
  obligations?: IMoneyObligation[];
  notifications: INotification[];
  unreadNotificationsCount: number;
  lastSyncedAt: string | null;
}

export type SyncBannerCode =
  | 'offline_session'
  | 'offline_changes_saved'
  | 'sync_pending'
  | 'syncing'
  | 'sync_completed'
  | 'auth_required'
  | 'session_expired'
  | 'online';

export interface SyncStatusDescriptor {
  code: SyncBannerCode;
  label: string;
  pendingCount: number;
  failedCount: number;
  conflictCount: number;
  isSyncing: boolean;
  isOffline: boolean;
  canRetry: boolean;
  lastSyncedAt: string | null;
  lastError: string | null;
}

export function getSyncStatusLabel(code: SyncBannerCode): string {
  switch (code) {
    case 'offline_session':
      return 'Offline — Using saved session';
    case 'offline_changes_saved':
      return 'Offline — Changes saved locally';
    case 'sync_pending':
      return 'Synchronization pending';
    case 'syncing':
      return 'Synchronizing financial records';
    case 'sync_completed':
      return 'Synchronization completed';
    case 'auth_required':
      return 'Authentication required';
    case 'session_expired':
      return 'Session expired';
    case 'online':
    default:
      return 'Synchronized';
  }
}

export function generateOperationId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `op-${crypto.randomUUID()}`;
  }
  return `op-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function generateIdempotencyKey(prefix: string = 'idem'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function computeExponentialBackoffWithJitterMs(
  attemptCount: number,
  baseMs: number = 1500,
  maxMs: number = 120_000,
  randomFn: () => number = Math.random
): number {
  const safeAttempt = Math.max(1, Math.floor(attemptCount));
  const exp = Math.min(maxMs, baseMs * Math.pow(2, safeAttempt - 1));
  const jitter = 0.75 + randomFn() * 0.5;
  return Math.max(250, Math.round(exp * jitter));
}

export function createEmptyQueueState(): PersistedSyncQueueState {
  return {
    version: 1,
    nextSequence: 1,
    operations: [],
    idMappings: {},
  };
}

function isOfflineTempId(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('offline-');
}

export function resolveIdReferences(
  op: PendingSyncOperation,
  idMappings: Record<string, string>
): { resolvedEndpoint: string; resolvedPayload: Record<string, any> | undefined; hasUnresolvedDependency: boolean } {
  let hasUnresolvedDependency = false;

  const resolveStr = (val: string): string => {
    if (isOfflineTempId(val)) {
      if (idMappings[val]) {
        return idMappings[val];
      }
      hasUnresolvedDependency = true;
    }
    return val;
  };

  let resolvedEndpoint = op.endpoint;
  const offlineMatches = op.endpoint.match(/offline-[a-zA-Z0-9_-]+/g);
  if (offlineMatches) {
    for (const m of offlineMatches) {
      const mapped = resolveStr(m);
      if (mapped !== m) {
        resolvedEndpoint = resolvedEndpoint.replace(m, encodeURIComponent(mapped));
      }
    }
  }

  let resolvedPayload: Record<string, any> | undefined = op.payload ? { ...op.payload } : undefined;
  if (resolvedPayload) {
    for (const key of [
      'sourceAccountId',
      'destinationAccountId',
      'creditCardId',
      'defaultSourceAccountId',
      'defaultCreditCardId',
      'investmentId',
      'fdId',
      'goalId',
      'accountId',
    ]) {
      const val = resolvedPayload[key];
      if (typeof val === 'string') {
        resolvedPayload[key] = resolveStr(val);
      }
    }
  }

  return { resolvedEndpoint, resolvedPayload, hasUnresolvedDependency };
}

function extractCreatedServerId(entityType: SyncEntityType, response: any): string | null {
  if (!response || typeof response !== 'object') return null;
  switch (entityType) {
    case 'account':
      return response.id || response.account?.id || null;
    case 'credit_card':
      return response.id || response.card?.id || null;
    case 'transaction':
    case 'transfer':
      return response.id || response.transaction?.id || null;
    case 'investment':
      return response.id || response.investment?.id || null;
    case 'fixed_deposit':
      return response.id || response.fixedDeposit?.id || null;
    case 'savings_goal':
      return response.id || response.goal?.id || null;
    case 'obligation':
      return response.id || null;
    default:
      return response.id || null;
  }
}

export interface SyncTransport {
  executeRequest<T = any>(params: {
    endpoint: string;
    method: 'POST' | 'PUT' | 'DELETE';
    body?: Record<string, any>;
    idempotencyKey: string;
    expectedUpdatedAt?: string;
  }): Promise<T>;
  checkHealth?: () => Promise<boolean>;
  revalidateSession?: () => Promise<boolean>;
}

export interface SyncExecutionClassification {
  kind: 'success' | 'idempotent_duplicate' | 'conflict' | 'transient_error' | 'session_expired';
  status?: number;
  code?: string;
  message?: string;
  data?: any;
}

export function classifySyncError(err: any): SyncExecutionClassification {
  const status = Number(err?.status ?? 0);
  const code = String(err?.code || err?.data?.code || '');
  const message = err instanceof Error ? err.message : String(err || 'Synchronization failed');
  const data = err?.data;

  if (code === 'SESSION_EXPIRED' || code === 'NO_REFRESH_TOKEN') {
    return { kind: 'session_expired', status: status || 401, code, message, data };
  }

  if (status === 401 || status === 403) {
    if (code === 'FORBIDDEN' || code === 'ACCOUNT_LOCKED' || code === 'ACCOUNT_SUSPENDED') {
      return { kind: 'session_expired', status, code, message, data };
    }
    return { kind: 'session_expired', status, code: code || 'SESSION_EXPIRED', message, data };
  }

  if (status === 409) {
    if (
      code === 'DUPLICATE_IDEMPOTENCY_KEY' ||
      /duplicate .* prevented/i.test(message)
    ) {
      return { kind: 'idempotent_duplicate', status, code: 'DUPLICATE_IDEMPOTENCY_KEY', message, data };
    }
    return { kind: 'conflict', status, code: code || 'SYNC_CONFLICT', message, data };
  }

  if (status === 400 || status === 404 || status === 422) {
    return { kind: 'conflict', status, code: code || 'VALIDATION_CONFLICT', message, data };
  }

  // Network drop, timeout, 429 rate-limit, 5xx Render cold-start or outage -> transient retry
  return { kind: 'transient_error', status, code: code || 'NETWORK_ERROR', message, data };
}

export function isTransientOfflineError(err: any): boolean {
  const status = Number(err?.status ?? 0);
  const code = String(err?.code || err?.data?.code || '');
  if (err instanceof TypeError) return true;
  if (code === 'NETWORK_ERROR' || code === 'SERVER_ERROR') return true;
  if (status === 0 || status === 502 || status === 503 || status === 504 || status >= 500) {
    return true;
  }
  const msg = err instanceof Error ? err.message : '';
  return /Cannot connect to FinPulse backend|Cannot reach FinPulse backend|Failed to fetch|NetworkError|waking up|timed out/i.test(
    msg
  );
}

/**
 * Pure deterministic projection of queued local operations onto the last server-verified financial snapshot.
 * Every locally mutated record is clearly tagged with `syncStatus` and `pendingOperationId`.
 */
export function applyPendingOperationsToSnapshot(
  base: CachedFinancialBundle,
  operations: PendingSyncOperation[]
): CachedFinancialBundle {
  if (!operations.length) return base;

  const accounts = base.accounts.map((a) => ({ ...a }));
  let cash = base.cash ? { ...base.cash } : null;
  const creditCards = base.creditCards.map((c) => ({ ...c }));
  let transactions = base.transactions.map((t) => ({ ...t }));
  let budget = base.budget ? JSON.parse(JSON.stringify(base.budget)) : null;
  let investments = base.investments
    ? {
        ...base.investments,
        investments: Array.isArray(base.investments.investments)
          ? base.investments.investments.map((i: any) => ({ ...i }))
          : [],
      }
    : null;
  let fixedDeposits = base.fixedDeposits.map((f) => ({ ...f }));
  let emergencyFund = base.emergencyFund ? { ...base.emergencyFund } : null;
  let savingsGoals = base.savingsGoals.map((g) => ({ ...g }));
  let obligations = (base.obligations || []).map((o) => ({ ...o, settlements: [...(o.settlements || [])] }));
  let notifications = base.notifications.map((n) => ({ ...n }));
  let profile = base.profile ? { ...base.profile } : null;

  let incomeDelta = 0;
  let expenseDelta = 0;
  let investmentDepositDelta = 0;

  const tagRecord = <T extends Record<string, any>>(rec: T, op: PendingSyncOperation): T => ({
    ...rec,
    syncStatus: op.status,
    pendingOperationId: op.operationId,
  });

  const adjustBank = (accountId: string | undefined, deltaPaise: number, op?: PendingSyncOperation) => {
    if (!accountId || !deltaPaise) return;
    const idx = accounts.findIndex((a) => a.id === accountId);
    if (idx >= 0) {
      accounts[idx] = {
        ...accounts[idx],
        balanceInPaise: (Number(accounts[idx].balanceInPaise) || 0) + deltaPaise,
        ...(op ? { syncStatus: op.status, pendingOperationId: op.operationId } : {}),
      } as any;
    }
  };

  const adjustCashBalance = (deltaPaise: number, op?: PendingSyncOperation) => {
    if (!deltaPaise) return;
    if (!cash) {
      cash = {
        id: 'offline-cash',
        userId: base.userId,
        balanceInPaise: Math.max(0, deltaPaise),
        updatedAt: new Date().toISOString(),
      };
    } else {
      cash = {
        ...cash,
        balanceInPaise: (Number(cash.balanceInPaise) || 0) + deltaPaise,
        ...(op ? { syncStatus: op.status, pendingOperationId: op.operationId } : {}),
      } as any;
    }
  };

  const adjustCard = (cardId: string | undefined, outstandingDeltaPaise: number, op?: PendingSyncOperation) => {
    if (!cardId || !outstandingDeltaPaise) return;
    const idx = creditCards.findIndex((c) => c.id === cardId);
    if (idx >= 0) {
      const nextOutstanding = Math.max(0, (Number(creditCards[idx].outstandingBalanceInPaise) || 0) + outstandingDeltaPaise);
      const limit = Number(creditCards[idx].creditLimitInPaise) || 0;
      creditCards[idx] = {
        ...creditCards[idx],
        outstandingBalanceInPaise: nextOutstanding,
        availableCreditInPaise: Math.max(0, limit - nextOutstanding),
        ...(op ? { syncStatus: op.status, pendingOperationId: op.operationId } : {}),
      } as any;
    }
  };

  const applyTxEffect = (tx: Partial<ITransaction>, sign: 1 | -1, op?: PendingSyncOperation) => {
    const amt = (Number(tx.amountInPaise) || 0) * sign;
    const txMonth = typeof tx.date === 'string' ? tx.date.slice(0, 7) : '';
    const inSelectedMonth = !base.selectedMonthYear || txMonth === base.selectedMonthYear;

    switch (tx.type) {
      case 'income':
        adjustBank(tx.destinationAccountId, amt, op);
        if (inSelectedMonth) incomeDelta += amt;
        break;
      case 'expense':
        if (tx.paymentMethod === 'Cash') adjustCashBalance(-amt, op);
        else adjustBank(tx.sourceAccountId, -amt, op);
        if (inSelectedMonth && tx.mainCategory !== 'Investment' && tx.mainCategory !== 'Transfer') {
          expenseDelta += amt;
        }
        break;
      case 'credit_card_expense':
        adjustCard(tx.creditCardId, amt, op);
        if (inSelectedMonth && tx.mainCategory !== 'Investment') {
          expenseDelta += amt;
        }
        break;
      case 'credit_card_payment':
        adjustBank(tx.sourceAccountId, -amt, op);
        adjustCard(tx.creditCardId, -amt, op);
        break;
      case 'transfer':
        adjustBank(tx.sourceAccountId, -amt, op);
        adjustBank(tx.destinationAccountId, amt, op);
        break;
      case 'cash_deposit':
        adjustCashBalance(-amt, op);
        adjustBank(tx.destinationAccountId, amt, op);
        break;
      case 'cash_withdrawal':
        adjustBank(tx.sourceAccountId, -amt, op);
        adjustCashBalance(amt, op);
        break;
      case 'investment_deposit':
        if (tx.paymentMethod === 'Credit Card') adjustCard(tx.creditCardId, amt, op);
        else if (tx.paymentMethod === 'Cash') adjustCashBalance(-amt, op);
        else adjustBank(tx.sourceAccountId, -amt, op);
        if (inSelectedMonth) investmentDepositDelta += amt;
        break;
      case 'emergency_deposit':
        adjustBank(tx.sourceAccountId, -amt, op);
        break;
      case 'emergency_withdrawal':
        adjustBank(tx.destinationAccountId, amt, op);
        break;
      case 'savings_deposit':
        adjustBank(tx.sourceAccountId, -amt, op);
        break;
      case 'fd_withdrawal':
      case 'borrowing_inflow':
      case 'loan_recovery':
      case 'deposit_refund':
        if (tx.paymentMethod === 'Cash') adjustCashBalance(amt, op);
        else adjustBank(tx.destinationAccountId, amt, op);
        break;
      case 'loan_repayment':
      case 'lending_outflow':
      case 'deposit_paid':
        if (tx.paymentMethod === 'Cash') adjustCashBalance(-amt, op);
        else adjustBank(tx.sourceAccountId, -amt, op);
        break;
    }
  };

  for (const op of operations) {
    const p = op.payload || {};

    if (op.entityType === 'transaction') {
      if (op.action === 'create') {
        const newTx: ITransaction & { syncStatus?: string; pendingOperationId?: string } = tagRecord(
          {
            id: op.localEntityId || op.operationId,
            userId: op.userId,
            date: p.date || op.createdAt,
            type: p.type || 'expense',
            mainCategory: p.mainCategory || 'Essential',
            subCategory: p.customSubCategory || p.subCategory || 'General',
            customSubCategory: p.customSubCategory,
            amountInPaise: Number(p.amountInPaise) || 0,
            paymentMethod: p.paymentMethod || 'Bank Account',
            sourceAccountId: p.sourceAccountId,
            destinationAccountId: p.destinationAccountId,
            creditCardId: p.creditCardId,
            description: p.description || 'Pending transaction',
            notes: p.notes,
            status: 'Completed' as const,
            idempotencyKey: op.idempotencyKey,
            createdAt: op.createdAt,
          },
          op
        );
        transactions = [newTx, ...transactions];
        applyTxEffect(newTx, 1, op);
      } else if (op.action === 'update' && op.targetEntityId) {
        const idx = transactions.findIndex((t) => t.id === op.targetEntityId);
        if (idx >= 0) {
          const prevTx = transactions[idx];
          applyTxEffect(prevTx, -1);
          const nextTx = tagRecord(
            {
              ...prevTx,
              ...p,
              sourceAccountId: p.sourceAccountId === null ? undefined : p.sourceAccountId ?? prevTx.sourceAccountId,
              destinationAccountId:
                p.destinationAccountId === null ? undefined : p.destinationAccountId ?? prevTx.destinationAccountId,
              creditCardId: p.creditCardId === null ? undefined : p.creditCardId ?? prevTx.creditCardId,
              notes: p.notes === null ? undefined : p.notes ?? prevTx.notes,
            },
            op
          );
          transactions[idx] = nextTx;
          applyTxEffect(nextTx, 1, op);
        }
      } else if (op.action === 'delete' && op.targetEntityId) {
        const idx = transactions.findIndex((t) => t.id === op.targetEntityId);
        if (idx >= 0) {
          applyTxEffect(transactions[idx], -1);
          transactions.splice(idx, 1);
        }
      }
    } else if (op.entityType === 'transfer' && op.action === 'create') {
      const isC2B = p.transferType === 'cash_to_bank';
      const tx: ITransaction = tagRecord(
        {
          id: op.localEntityId || op.operationId,
          userId: op.userId,
          date: p.date || op.createdAt,
          type: isC2B ? 'cash_deposit' : 'transfer',
          mainCategory: 'Transfer',
          subCategory: isC2B ? 'Cash to Bank Transfer' : 'Bank to Bank Transfer',
          amountInPaise: Number(p.amountInPaise) || 0,
          paymentMethod: isC2B ? 'Cash' : 'Bank Account',
          sourceAccountId: isC2B ? undefined : p.sourceAccountId,
          destinationAccountId: p.destinationAccountId,
          description: p.description || (isC2B ? 'Cash to Bank Transfer' : 'Bank Transfer'),
          notes: p.notes,
          status: 'Completed',
          idempotencyKey: op.idempotencyKey,
          createdAt: op.createdAt,
        },
        op
      );
      transactions = [tx, ...transactions];
      applyTxEffect(tx, 1, op);
    } else if (op.entityType === 'account') {
      if (op.action === 'create') {
        const openBal = Number(p.openingBalanceInPaise) || 0;
        const accNum = typeof p.accountNumber === 'string' ? p.accountNumber.trim() : '';
        accounts.push(
          tagRecord(
            {
              id: op.localEntityId || op.operationId,
              userId: op.userId,
              bankName: p.bankName || 'Bank',
              accountHolderName: p.accountHolderName || base.profile?.name || '',
              accountType: p.accountType || 'Savings',
              accountNickname: p.accountNickname || p.bankName || 'Account',
              accountNumberMasked: accNum ? `•••• ${accNum.slice(-4)}` : '•••• 0000',
              balanceInPaise: openBal,
              openingBalanceInPaise: openBal,
              isActive: true,
              status: 'Active',
              notes: p.notes,
              createdAt: op.createdAt,
            },
            op
          )
        );
      } else if (op.targetEntityId) {
        const idx = accounts.findIndex((a) => a.id === op.targetEntityId);
        if (idx >= 0) {
          if (op.action === 'close') {
            accounts[idx] = tagRecord({ ...accounts[idx], isActive: false, status: 'Closed' }, op);
          } else if (op.action === 'reopen') {
            accounts[idx] = tagRecord({ ...accounts[idx], isActive: true, status: 'Active' }, op);
          } else {
            accounts[idx] = tagRecord({ ...accounts[idx], ...p }, op);
          }
        }
      }
    } else if (op.entityType === 'cash' && op.action === 'adjust') {
      cash = tagRecord(
        {
          id: cash?.id || 'offline-cash',
          userId: op.userId,
          balanceInPaise: Number(p.newBalanceInPaise) || 0,
          notes: p.reason || cash?.notes,
          updatedAt: op.createdAt,
        },
        op
      );
    } else if (op.entityType === 'credit_card') {
      if (op.action === 'create') {
        const limit = Number(p.creditLimitInPaise) || 0;
        creditCards.push(
          tagRecord(
            {
              id: op.localEntityId || op.operationId,
              userId: op.userId,
              cardName: p.cardName || 'Card',
              bankName: p.bankName || 'Bank',
              cardNickname: p.cardNickname || p.cardName || 'Card',
              lastFourDigits: String(p.lastFourDigits || '0000').slice(-4),
              creditLimitInPaise: limit,
              outstandingBalanceInPaise: 0,
              availableCreditInPaise: limit,
              statementDay: Number(p.statementDay) || 15,
              dueDay: Number(p.dueDay) || 5,
              billingCycle: p.billingCycle || '16th to 15th',
              notes: p.notes,
              isActive: true,
              status: 'Active',
            },
            op
          )
        );
      } else if (op.targetEntityId) {
        const idx = creditCards.findIndex((c) => c.id === op.targetEntityId);
        if (idx >= 0) {
          if (op.action === 'close') {
            creditCards[idx] = tagRecord({ ...creditCards[idx], isActive: false, status: 'Closed' }, op);
          } else if (op.action === 'reopen') {
            creditCards[idx] = tagRecord({ ...creditCards[idx], isActive: true, status: 'Active' }, op);
          } else {
            const nextLimit =
              p.creditLimitInPaise !== undefined
                ? Number(p.creditLimitInPaise)
                : creditCards[idx].creditLimitInPaise;
            creditCards[idx] = tagRecord(
              {
                ...creditCards[idx],
                ...p,
                creditLimitInPaise: nextLimit,
                availableCreditInPaise: Math.max(
                  0,
                  nextLimit - (Number(creditCards[idx].outstandingBalanceInPaise) || 0)
                ),
              },
              op
            );
          }
        }
      }
    } else if (op.entityType === 'credit_card_bill' && op.action === 'pay') {
      const amt = Number(p.paymentAmountInPaise) || 0;
      const tx: ITransaction = tagRecord(
        {
          id: op.localEntityId || op.operationId,
          userId: op.userId,
          date: op.createdAt,
          type: 'credit_card_payment',
          mainCategory: 'Liability Settlement',
          subCategory: 'Credit Card Bill Payment',
          amountInPaise: amt,
          paymentMethod: 'Bank Account',
          sourceAccountId: p.sourceAccountId,
          creditCardId: p.creditCardId,
          description: 'Credit Card Bill Payment',
          notes: p.notes,
          status: 'Completed',
          idempotencyKey: op.idempotencyKey,
          createdAt: op.createdAt,
        },
        op
      );
      transactions = [tx, ...transactions];
      applyTxEffect(tx, 1, op);
    } else if (op.entityType === 'budget') {
      if (budget) {
        if (op.action === 'update_total' && p.totalBudgetInPaise !== undefined) {
          budget = tagRecord(
            {
              ...budget,
              totalBudgetPaise: Number(p.totalBudgetInPaise),
              remainingBudgetPaise: Number(p.totalBudgetInPaise) - (Number(budget.eligibleExpensesPaise) || 0),
            },
            op
          );
        } else if (op.action === 'update') {
          budget = tagRecord(
            {
              ...budget,
              ...(p.totalBudgetInPaise !== undefined ? { totalBudgetPaise: Number(p.totalBudgetInPaise) } : {}),
              allocation: {
                ...(budget.allocation || {}),
                ...p,
              },
            },
            op
          );
        }
      }
    } else if (op.entityType === 'emergency_fund') {
      const amt = Number(p.amountInPaise ?? p.targetAmountInPaise) || 0;
      if (!emergencyFund) {
        emergencyFund = {
          id: 'offline-ef',
          userId: op.userId,
          targetAmountInPaise: 10000000,
          currentBalanceInPaise: 0,
          remainingAmountInPaise: 10000000,
          progressPercent: 0,
          updatedAt: op.createdAt,
        };
      }
      if (op.action === 'target') {
        emergencyFund = tagRecord(
          {
            ...emergencyFund,
            targetAmountInPaise: amt,
            remainingAmountInPaise: Math.max(0, amt - emergencyFund.currentBalanceInPaise),
            progressPercent: amt > 0 ? Math.min(100, Math.round((emergencyFund.currentBalanceInPaise / amt) * 100)) : 0,
          },
          op
        );
      } else if (op.action === 'deposit') {
        const nextBal = emergencyFund.currentBalanceInPaise + amt;
        emergencyFund = tagRecord(
          {
            ...emergencyFund,
            currentBalanceInPaise: nextBal,
            remainingAmountInPaise: Math.max(0, emergencyFund.targetAmountInPaise - nextBal),
            progressPercent:
              emergencyFund.targetAmountInPaise > 0
                ? Math.min(100, Math.round((nextBal / emergencyFund.targetAmountInPaise) * 100))
                : 0,
          },
          op
        );
        const tx: ITransaction = tagRecord(
          {
            id: op.localEntityId || op.operationId,
            userId: op.userId,
            date: op.createdAt,
            type: 'emergency_deposit',
            mainCategory: 'Emergency Fund',
            subCategory: 'Emergency Cushion Deposit',
            amountInPaise: amt,
            paymentMethod: 'Bank Account',
            sourceAccountId: p.sourceAccountId,
            description: 'Transfer to Emergency Fund',
            notes: p.notes,
            status: 'Completed',
            createdAt: op.createdAt,
          },
          op
        );
        transactions = [tx, ...transactions];
        applyTxEffect(tx, 1, op);
      } else if (op.action === 'withdraw') {
        const nextBal = Math.max(0, emergencyFund.currentBalanceInPaise - amt);
        emergencyFund = tagRecord(
          {
            ...emergencyFund,
            currentBalanceInPaise: nextBal,
            remainingAmountInPaise: Math.max(0, emergencyFund.targetAmountInPaise - nextBal),
            progressPercent:
              emergencyFund.targetAmountInPaise > 0
                ? Math.min(100, Math.round((nextBal / emergencyFund.targetAmountInPaise) * 100))
                : 0,
          },
          op
        );
        const tx: ITransaction = tagRecord(
          {
            id: op.localEntityId || op.operationId,
            userId: op.userId,
            date: op.createdAt,
            type: 'emergency_withdrawal',
            mainCategory: 'Emergency Fund',
            subCategory: 'Emergency Cushion Withdrawal',
            amountInPaise: amt,
            paymentMethod: 'Bank Account',
            destinationAccountId: p.destinationAccountId,
            description: 'Withdrawal from Emergency Fund',
            notes: p.notes,
            status: 'Completed',
            createdAt: op.createdAt,
          },
          op
        );
        transactions = [tx, ...transactions];
        applyTxEffect(tx, 1, op);
      }
    } else if (op.entityType === 'savings_goal') {
      if (op.action === 'create') {
        savingsGoals.push(
          tagRecord(
            {
              id: op.localEntityId || op.operationId,
              userId: op.userId,
              name: p.name || 'Savings Goal',
              targetAmountInPaise: Number(p.targetAmountInPaise) || 0,
              savedAmountInPaise: Number(p.savedAmountInPaise) || 0,
              targetDate: p.targetDate || '2027-12-31',
              monthlyContributionInPaise: Number(p.monthlyContributionInPaise) || 0,
              notes: p.notes,
            },
            op
          )
        );
      } else if (op.action === 'contribute' && op.targetEntityId) {
        const amt = Number(p.amountInPaise) || 0;
        const idx = savingsGoals.findIndex((g) => g.id === op.targetEntityId);
        if (idx >= 0) {
          savingsGoals[idx] = tagRecord(
            {
              ...savingsGoals[idx],
              savedAmountInPaise: (Number(savingsGoals[idx].savedAmountInPaise) || 0) + amt,
            },
            op
          );
        }
        const tx: ITransaction = tagRecord(
          {
            id: op.localEntityId || op.operationId,
            userId: op.userId,
            date: op.createdAt,
            type: 'savings_deposit',
            mainCategory: 'Savings',
            subCategory: idx >= 0 ? savingsGoals[idx].name : 'Savings',
            amountInPaise: amt,
            paymentMethod: 'Bank Account',
            sourceAccountId: p.sourceAccountId,
            description: 'Savings contribution',
            status: 'Completed',
            createdAt: op.createdAt,
          },
          op
        );
        transactions = [tx, ...transactions];
        applyTxEffect(tx, 1, op);
      } else if (op.action === 'delete' && op.targetEntityId) {
        savingsGoals = savingsGoals.filter((g) => g.id !== op.targetEntityId);
      }
    } else if (op.entityType === 'investment' || op.entityType === 'investment_pay' || op.entityType === 'investment_skip') {
      if (!investments) {
        investments = {
          investments: [],
          totalInvestedInPaise: 0,
          totalCurrentValueInPaise: 0,
          totalGainLossInPaise: 0,
          returnPercentage: 0,
        };
      }
      if (op.entityType === 'investment' && op.action === 'create') {
        const invAmt = Number(p.investedAmountInPaise) || 0;
        const currAmt = p.currentValueInPaise !== undefined ? Number(p.currentValueInPaise) : invAmt;
        investments.investments.push(
          tagRecord(
            {
              id: op.localEntityId || op.operationId,
              userId: op.userId,
              name: p.name || 'Investment',
              type: p.type || 'Mutual Funds',
              investedAmountInPaise: invAmt,
              currentValueInPaise: currAmt,
              investmentDate: p.investmentDate || p.startDate || op.createdAt,
              riskLevel: p.riskLevel || 'Moderate Risk',
              gainLossInPaise: currAmt - invAmt,
              returnPercentage: invAmt > 0 ? Number((((currAmt - invAmt) / invAmt) * 100).toFixed(2)) : 0,
              isRecurring: Boolean(p.isRecurring),
              frequency: p.frequency,
              contributionAmountInPaise: p.contributionAmountInPaise,
              contributions: [],
            },
            op
          )
        );
        if (p.recordInitialPayment !== false && (p.paymentMethod || p.sourceAccountId || p.creditCardId)) {
          const tx: ITransaction = tagRecord(
            {
              id: `${op.operationId}-tx`,
              userId: op.userId,
              date: p.investmentDate || op.createdAt,
              type: 'investment_deposit',
              mainCategory: 'Investment',
              subCategory: p.type || 'Mutual Funds',
              amountInPaise: invAmt,
              paymentMethod: p.paymentMethod || (p.creditCardId ? 'Credit Card' : 'Bank Account'),
              sourceAccountId: p.sourceAccountId,
              creditCardId: p.creditCardId,
              description: `Investment contribution: ${p.name || 'Investment'}`,
              status: 'Completed',
              createdAt: op.createdAt,
            },
            op
          );
          transactions = [tx, ...transactions];
          applyTxEffect(tx, 1, op);
        }
      } else if (op.entityType === 'investment' && op.action === 'delete' && op.targetEntityId) {
        investments.investments = investments.investments.filter((i: any) => i.id !== op.targetEntityId);
      } else if (op.entityType === 'investment' && op.targetEntityId) {
        const idx = investments.investments.findIndex((i: any) => i.id === op.targetEntityId);
        if (idx >= 0) {
          const prev = investments.investments[idx];
          const nextCurrent =
            p.currentValueInPaise !== undefined ? Number(p.currentValueInPaise) : prev.currentValueInPaise;
          investments.investments[idx] = tagRecord(
            {
              ...prev,
              ...p,
              currentValueInPaise: nextCurrent,
              gainLossInPaise: nextCurrent - (Number(p.investedAmountInPaise ?? prev.investedAmountInPaise) || 0),
            },
            op
          );
        }
      } else if (op.entityType === 'investment_pay' && op.targetEntityId) {
        const amt = Number(p.amountInPaise) || 0;
        const idx = investments.investments.findIndex((i: any) => i.id === op.targetEntityId);
        if (idx >= 0) {
          const prev = investments.investments[idx];
          const nextInv = (Number(prev.investedAmountInPaise) || 0) + amt;
          const nextCur = (Number(prev.currentValueInPaise) || 0) + amt;
          investments.investments[idx] = tagRecord(
            {
              ...prev,
              investedAmountInPaise: nextInv,
              currentValueInPaise: nextCur,
              contributions: [
                ...(Array.isArray(prev.contributions) ? prev.contributions : []),
                {
                  id: `${op.operationId}-c`,
                  periodKey: p.periodKey || op.createdAt.slice(0, 7),
                  dueDate: op.createdAt.slice(0, 10),
                  scheduledAmountInPaise: amt,
                  paidAmountInPaise: amt,
                  status: 'Paid',
                  paymentMethod: p.paymentMethod || 'Bank Account',
                  sourceAccountId: p.sourceAccountId,
                  creditCardId: p.creditCardId,
                  paidDate: p.paymentDate || op.createdAt,
                  createdAt: op.createdAt,
                },
              ],
            },
            op
          );
        }
        const tx: ITransaction = tagRecord(
          {
            id: op.localEntityId || op.operationId,
            userId: op.userId,
            date: p.paymentDate || op.createdAt,
            type: 'investment_deposit',
            mainCategory: 'Investment',
            subCategory: 'SIP Contribution',
            amountInPaise: amt,
            paymentMethod: p.paymentMethod || 'Bank Account',
            sourceAccountId: p.sourceAccountId,
            creditCardId: p.creditCardId,
            description: 'SIP Contribution',
            status: 'Completed',
            createdAt: op.createdAt,
          },
          op
        );
        transactions = [tx, ...transactions];
        applyTxEffect(tx, 1, op);
      }

      const totInv = investments.investments.reduce((s: number, i: any) => s + (Number(i.investedAmountInPaise) || 0), 0);
      const totCur = investments.investments.reduce((s: number, i: any) => s + (Number(i.currentValueInPaise) || 0), 0);
      investments.totalInvestedInPaise = totInv;
      investments.totalCurrentValueInPaise = totCur;
      investments.totalGainLossInPaise = totCur - totInv;
      investments.returnPercentage = totInv > 0 ? Number((((totCur - totInv) / totInv) * 100).toFixed(2)) : 0;
    } else if (op.entityType === 'fixed_deposit') {
      if (op.action === 'create') {
        const principal = Number(p.principalInPaise) || 0;
        const profit = Number(p.customProfitInPaise) || 0;
        fixedDeposits.push(
          tagRecord(
            {
              id: op.localEntityId || op.operationId,
              userId: op.userId,
              bankName: p.bankName || 'Bank',
              fdName: p.fdName || 'Fixed Deposit',
              principalInPaise: principal,
              interestRate: Number(p.interestRate) || 0,
              compoundingFrequency: p.compoundingFrequency || 'Quarterly',
              startDate: p.startDate || op.createdAt,
              maturityDate: p.maturityDate || op.createdAt,
              durationMonths: Number(p.durationMonths) || 12,
              maturityAmountInPaise: principal + profit,
              interestEarnedInPaise: profit,
              autoRenewal: Boolean(p.autoRenewal),
              status: 'Active',
              remindersSent: [],
            },
            op
          )
        );
        if (p.sourceAccountId) {
          adjustBank(p.sourceAccountId, -principal, op);
        }
      } else if (op.action === 'delete' && op.targetEntityId) {
        fixedDeposits = fixedDeposits.filter((fd) => fd.id !== op.targetEntityId);
      } else if (op.targetEntityId) {
        const idx = fixedDeposits.findIndex((fd) => fd.id === op.targetEntityId);
        if (idx >= 0) {
          if (op.action === 'withdraw') {
            const net =
              fixedDeposits[idx].principalInPaise +
              (Number(p.earnedInterestInPaise) || 0) -
              (Number(p.penaltyInPaise) || 0) -
              (Number(p.otherChargesInPaise) || 0);
            fixedDeposits[idx] = tagRecord({ ...fixedDeposits[idx], status: 'Withdrawn', withdrawnAt: p.withdrawalDate || op.createdAt }, op);
            if (p.destinationType === 'cash') adjustCashBalance(net, op);
            else adjustBank(p.destinationAccountId, net, op);
          } else {
            fixedDeposits[idx] = tagRecord({ ...fixedDeposits[idx], ...p }, op);
          }
        }
      }
    } else if (op.entityType === 'obligation') {
      if (op.action === 'create') {
        const amt = Number(p.amountInPaise) || 0;
        obligations.unshift(
          tagRecord(
            {
              id: op.localEntityId || op.operationId,
              userId: op.userId,
              type: p.type || 'borrow',
              counterpartyName: p.counterpartyName || 'Contact',
              amountInPaise: amt,
              settledAmountInPaise: 0,
              outstandingAmountInPaise: amt,
              date: p.date || op.createdAt,
              dueDate: p.dueDate,
              description: p.description || p.counterpartyName || 'Obligation',
              notes: p.notes,
              status: 'Pending',
              reminderEnabled: p.reminderEnabled !== false,
              reminderDaysBefore: p.reminderDaysBefore ?? 3,
              paymentMethod: p.paymentMethod || 'None',
              accountId: p.accountId,
              settlements: [],
              idempotencyKey: op.idempotencyKey,
              createdAt: op.createdAt,
              updatedAt: op.createdAt,
            },
            op
          )
        );
        if (p.paymentMethod === 'Cash') adjustCashBalance(p.type === 'borrow' ? amt : -amt, op);
        else if (p.accountId) adjustBank(p.accountId, p.type === 'borrow' ? amt : -amt, op);
      } else if (op.action === 'settle' && op.targetEntityId) {
        const amt = Number(p.amountInPaise) || 0;
        const idx = obligations.findIndex((o) => o.id === op.targetEntityId);
        if (idx >= 0) {
          const prev = obligations[idx];
          const nextSettled = prev.settledAmountInPaise + amt;
          const nextOut = Math.max(0, prev.amountInPaise - nextSettled);
          obligations[idx] = tagRecord(
            {
              ...prev,
              settledAmountInPaise: nextSettled,
              outstandingAmountInPaise: nextOut,
              status: nextOut <= 0 ? 'Fully settled' : 'Partially settled',
              settlements: [
                ...prev.settlements,
                {
                  id: `${op.operationId}-settle`,
                  amountInPaise: amt,
                  date: p.date || op.createdAt,
                  notes: p.notes,
                  paymentMethod: p.paymentMethod || 'None',
                  accountId: p.accountId,
                  idempotencyKey: op.idempotencyKey,
                  createdAt: op.createdAt,
                },
              ],
            },
            op
          );
          const isInflow = prev.type === 'lend' || prev.type === 'refundable_deposit';
          if (p.paymentMethod === 'Cash') adjustCashBalance(isInflow ? amt : -amt, op);
          else if (p.accountId) adjustBank(p.accountId, isInflow ? amt : -amt, op);
        }
      } else if (op.action === 'update' && op.targetEntityId) {
        obligations = obligations.map((o) =>
          o.id === op.targetEntityId ? tagRecord({ ...o, ...p }, op) : o
        );
      } else if (op.action === 'delete' && op.targetEntityId) {
        obligations = obligations.filter((o) => o.id !== op.targetEntityId);
      }
    } else if (op.entityType === 'notification') {
      if (op.action === 'mark_read' && op.targetEntityId) {
        notifications = notifications.map((n) => (n.id === op.targetEntityId ? { ...n, isRead: true } : n));
      } else if (op.action === 'mark_all_read') {
        notifications = notifications.map((n) => ({ ...n, isRead: true }));
      }
    } else if (op.entityType === 'profile' && profile) {
      profile = { ...profile, ...p };
    }
  }

  const totalBankPaise = accounts
    .filter((a) => a.isActive !== false && a.status !== 'Closed')
    .reduce((s, a) => s + (Number(a.balanceInPaise) || 0), 0);
  const totalCashPaise = Number(cash?.balanceInPaise) || 0;
  const totalCCOutstandingPaise = creditCards
    .filter((c) => c.isActive !== false && c.status !== 'Closed')
    .reduce((s, c) => s + (Number(c.outstandingBalanceInPaise) || 0), 0);
  const totalSavingsPaise = savingsGoals.reduce((s, g) => s + (Number(g.savedAmountInPaise) || 0), 0);

  let summary = base.summary ? { ...base.summary } : null;
  if (summary) {
    summary = {
      ...summary,
      totalBankPaise,
      totalCashPaise,
      totalAvailableMoneyPaise: totalBankPaise + totalCashPaise,
      totalCCOutstandingPaise,
      totalMonthlyIncomePaise: (Number(summary.totalMonthlyIncomePaise) || 0) + incomeDelta,
      totalMonthlyExpensesPaise: (Number(summary.totalMonthlyExpensesPaise) || 0) + expenseDelta,
      totalMonthlyInvestmentDepositsPaise:
        (Number(summary.totalMonthlyInvestmentDepositsPaise) || 0) + investmentDepositDelta,
      ...(investments
        ? {
            totalInvestedPaise: investments.totalInvestedInPaise,
            totalCurrentInvestmentsPaise: investments.totalCurrentValueInPaise,
          }
        : {}),
      ...(emergencyFund
        ? {
            emergencyFundBalancePaise: emergencyFund.currentBalanceInPaise,
            emergencyFundTargetPaise: emergencyFund.targetAmountInPaise,
          }
        : {}),
      totalSavingsPaise,
      remainingBudgetPaise: (Number(summary.remainingBudgetPaise) || 0) - expenseDelta,
      recentTransactions: transactions.slice(0, 10),
    };
  }

  return {
    ...base,
    profile,
    summary,
    accounts,
    cash,
    creditCards,
    transactions,
    budget,
    investments,
    fixedDeposits,
    emergencyFund,
    savingsGoals,
    obligations,
    notifications,
    unreadNotificationsCount: notifications.filter((n) => !n.isRead).length,
  };
}

export const MAX_SYNC_RETRY_ATTEMPTS = 8;

export interface SyncManagerDeps {
  vault: EncryptedVault;
  transport: SyncTransport;
  onSessionExpired?: (message?: string) => void;
  onSyncCompleted?: (syncedCount: number) => Promise<void> | void;
  nowMs?: () => number;
  randomFn?: () => number;
  isNavigatorOnline?: () => boolean;
}

export function createSyncManager(deps: SyncManagerDeps) {
  const nowMs = deps.nowMs ?? (() => Date.now());
  const randomFn = deps.randomFn ?? Math.random;
  const isNavOnline =
    deps.isNavigatorOnline ??
    (() => (typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean' ? navigator.onLine : true));

  let activeUserId: string | null = null;
  let queueState: PersistedSyncQueueState = createEmptyQueueState();
  let isSyncing = false;
  let isOffline = !isNavOnline();
  let justCompletedSync = false;
  let lastError: string | null = null;
  let lastSyncedAt: string | null = null;
  let authBannerState: 'ok' | 'auth_required' | 'session_expired' = 'ok';

  let inFlightSync: Promise<{ syncedCount: number; failedCount: number; conflictCount: number }> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let completionResetTimer: ReturnType<typeof setTimeout> | null = null;
  let healthProbeTimer: ReturnType<typeof setInterval> | null = null;

  const listeners = new Set<(status: SyncStatusDescriptor, queue: PendingSyncOperation[]) => void>();

  function getStatus(): SyncStatusDescriptor {
    const pendingCount = queueState.operations.filter((o) => o.status === 'pending' || o.status === 'syncing').length;
    const failedCount = queueState.operations.filter((o) => o.status === 'failed').length;
    const conflictCount = queueState.operations.filter((o) => o.status === 'conflict').length;
    const totalPending = pendingCount + failedCount + conflictCount;

    let code: SyncBannerCode = 'online';
    if (authBannerState === 'session_expired') {
      code = 'session_expired';
    } else if (authBannerState === 'auth_required') {
      code = 'auth_required';
    } else if (isSyncing) {
      code = 'syncing';
    } else if (isOffline && totalPending > 0) {
      code = 'offline_changes_saved';
    } else if (isOffline) {
      code = 'offline_session';
    } else if (totalPending > 0) {
      code = 'sync_pending';
    } else if (justCompletedSync) {
      code = 'sync_completed';
    }

    return {
      code,
      label: getSyncStatusLabel(code),
      pendingCount: totalPending,
      failedCount,
      conflictCount,
      isSyncing,
      isOffline,
      canRetry: isOffline || totalPending > 0 || Boolean(lastError),
      lastSyncedAt,
      lastError,
    };
  }

  function emit() {
    const status = getStatus();
    const ops = [...queueState.operations];
    for (const l of listeners) {
      l(status, ops);
    }
  }

  function clearRetryTimer() {
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  }

  function scheduleNextRetry() {
    clearRetryTimer();
    const retryable = queueState.operations.filter(
      (o) =>
        o.status === 'pending' ||
        (o.status === 'failed' && o.attemptCount < MAX_SYNC_RETRY_ATTEMPTS)
    );
    if (retryable.length === 0) return;

    const earliest = Math.min(...retryable.map((o) => o.nextRetryAt || nowMs()));
    const delayMs = Math.max(500, earliest - nowMs());
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void syncNow();
    }, delayMs);
    (retryTimer as any)?.unref?.();
  }

  async function persistQueue() {
    if (!activeUserId) return;
    await deps.vault.setItem('sync', activeUserId, 'queue_state', queueState);
  }

  async function bindUser(userId: string | null): Promise<PendingSyncOperation[]> {
    clearRetryTimer();
    if (!userId) {
      activeUserId = null;
      queueState = createEmptyQueueState();
      isSyncing = false;
      justCompletedSync = false;
      lastError = null;
      emit();
      return [];
    }

    activeUserId = userId;
    authBannerState = 'ok';
    const loaded = await deps.vault.getItem<PersistedSyncQueueState>('sync', userId, 'queue_state');
    if (loaded && loaded.version === 1 && Array.isArray(loaded.operations)) {
      // Recover any operation left in 'syncing' state after unexpected process termination
      queueState = {
        version: 1,
        nextSequence: loaded.nextSequence || loaded.operations.length + 1,
        operations: loaded.operations.map((op) =>
          op.status === 'syncing' ? { ...op, status: 'pending' } : op
        ),
        idMappings: loaded.idMappings || {},
      };
    } else {
      queueState = createEmptyQueueState();
    }
    emit();
    if (queueState.operations.some((o) => o.status === 'pending' || o.status === 'failed')) {
      scheduleNextRetry();
    }
    return [...queueState.operations];
  }

  async function enqueue(input: {
    userId: string;
    entityType: SyncEntityType;
    action: string;
    endpoint: string;
    method: 'POST' | 'PUT' | 'DELETE';
    payload?: Record<string, any>;
    localEntityId?: string;
    targetEntityId?: string;
    expectedUpdatedAt?: string;
    idempotencyKey?: string;
    initialStatus?: 'pending' | 'failed';
    lastError?: string;
  }): Promise<PendingSyncOperation> {
    if (activeUserId !== input.userId) {
      await bindUser(input.userId);
    }

    const op: PendingSyncOperation = {
      operationId: generateOperationId(),
      idempotencyKey: input.idempotencyKey || generateIdempotencyKey(input.entityType),
      sequence: queueState.nextSequence++,
      userId: input.userId,
      entityType: input.entityType,
      action: input.action,
      endpoint: input.endpoint,
      method: input.method,
      payload: input.payload,
      localEntityId: input.localEntityId,
      targetEntityId: input.targetEntityId,
      expectedUpdatedAt: input.expectedUpdatedAt,
      createdAt: new Date(nowMs()).toISOString(),
      status: input.initialStatus || 'pending',
      attemptCount: input.initialStatus === 'failed' ? 1 : 0,
      nextRetryAt:
        input.initialStatus === 'failed'
          ? nowMs() + computeExponentialBackoffWithJitterMs(1, 1500, 120_000, randomFn)
          : nowMs(),
      lastError: input.lastError,
    };

    queueState = {
      ...queueState,
      operations: [...queueState.operations, op],
    };
    justCompletedSync = false;
    await persistQueue();
    emit();
    scheduleNextRetry();
    return op;
  }

  async function syncNow(options?: {
    manual?: boolean;
    force?: boolean;
  }): Promise<{ syncedCount: number; failedCount: number; conflictCount: number }> {
    if (!activeUserId) {
      return { syncedCount: 0, failedCount: 0, conflictCount: 0 };
    }
    if (inFlightSync) {
      return inFlightSync;
    }

    const run = async () => {
      const userIdSnapshot = activeUserId;
      if (!userIdSnapshot) {
        return { syncedCount: 0, failedCount: 0, conflictCount: 0 };
      }

      if (!isNavOnline() && !options?.manual) {
        isOffline = true;
        emit();
        return {
          syncedCount: 0,
          failedCount: queueState.operations.filter((o) => o.status !== 'conflict').length,
          conflictCount: queueState.operations.filter((o) => o.status === 'conflict').length,
        };
      }

      // Check if any non-conflict ops exist
      const hasSyncable = queueState.operations.some((o) => o.status === 'pending' || o.status === 'failed');
      if (!hasSyncable) {
        if (options?.manual && deps.transport.checkHealth) {
          const healthy = await deps.transport.checkHealth().catch(() => false);
          isOffline = !healthy;
          if (healthy && deps.transport.revalidateSession) {
            await deps.transport.revalidateSession().catch(() => {});
          }
          emit();
        }
        return {
          syncedCount: 0,
          failedCount: 0,
          conflictCount: queueState.operations.filter((o) => o.status === 'conflict').length,
        };
      }

      isSyncing = true;
      lastError = null;
      justCompletedSync = false;
      emit();

      let syncedCount = 0;
      let failedCount = 0;
      let conflictCount = 0;

      try {
        if (deps.transport.revalidateSession) {
          try {
            const ok = await deps.transport.revalidateSession();
            if (!ok) {
              isOffline = true;
              emit();
              scheduleNextRetry();
              return {
                syncedCount: 0,
                failedCount: queueState.operations.filter((o) => o.status !== 'conflict').length,
                conflictCount: queueState.operations.filter((o) => o.status === 'conflict').length,
              };
            }
          } catch (revalErr: any) {
            const cls = classifySyncError(revalErr);
            if (cls.kind === 'session_expired') {
              authBannerState = 'session_expired';
              lastError = cls.message || 'Session expired. Please sign in again.';
              emit();
              deps.onSessionExpired?.(lastError);
              return { syncedCount: 0, failedCount: queueState.operations.length, conflictCount: 0 };
            }
            isOffline = true;
            lastError = cls.message || 'Backend unreachable';
            emit();
            scheduleNextRetry();
            return {
              syncedCount: 0,
              failedCount: queueState.operations.filter((o) => o.status !== 'conflict').length,
              conflictCount: queueState.operations.filter((o) => o.status === 'conflict').length,
            };
          }
        }

        isOffline = false;
        const ordered = [...queueState.operations].sort((a, b) => a.sequence - b.sequence);
        const now = nowMs();

        for (const op of ordered) {
          if (activeUserId !== userIdSnapshot) break;
          if (op.status === 'conflict') {
            conflictCount += 1;
            continue;
          }
          if (!options?.manual && !options?.force && op.status === 'failed' && op.nextRetryAt > now) {
            failedCount += 1;
            continue;
          }

          const { resolvedEndpoint, resolvedPayload, hasUnresolvedDependency } = resolveIdReferences(
            op,
            queueState.idMappings
          );
          if (hasUnresolvedDependency) {
            failedCount += 1;
            continue;
          }

          // Mark syncing
          queueState = {
            ...queueState,
            operations: queueState.operations.map((o) =>
              o.operationId === op.operationId ? { ...o, status: 'syncing' } : o
            ),
          };
          await persistQueue();
          emit();

          try {
            const response = await deps.transport.executeRequest({
              endpoint: resolvedEndpoint,
              method: op.method,
              body: resolvedPayload,
              idempotencyKey: op.idempotencyKey,
              expectedUpdatedAt: op.expectedUpdatedAt,
            });

            if (op.localEntityId) {
              const serverId = extractCreatedServerId(op.entityType, response);
              if (serverId) {
                queueState.idMappings = { ...queueState.idMappings, [op.localEntityId]: serverId };
              }
            }

            // Remove completed operation immediately so partial failures never re-send it
            queueState = {
              ...queueState,
              operations: queueState.operations.filter((o) => o.operationId !== op.operationId),
            };
            syncedCount += 1;
            await persistQueue();
          } catch (err: any) {
            const cls = classifySyncError(err);

            if (cls.kind === 'idempotent_duplicate') {
              if (op.localEntityId && cls.data) {
                const serverId = extractCreatedServerId(op.entityType, cls.data);
                if (serverId) {
                  queueState.idMappings = { ...queueState.idMappings, [op.localEntityId]: serverId };
                }
              }
              queueState = {
                ...queueState,
                operations: queueState.operations.filter((o) => o.operationId !== op.operationId),
              };
              syncedCount += 1;
              await persistQueue();
              continue;
            }

            if (cls.kind === 'session_expired') {
              queueState = {
                ...queueState,
                operations: queueState.operations.map((o) =>
                  o.operationId === op.operationId
                    ? { ...o, status: 'pending', lastError: cls.message, lastHttpStatus: cls.status }
                    : o
                ),
              };
              await persistQueue();
              authBannerState = 'session_expired';
              lastError = cls.message || 'Session expired. Please sign in again.';
              emit();
              deps.onSessionExpired?.(lastError);
              break;
            }

            if (cls.kind === 'conflict') {
              queueState = {
                ...queueState,
                operations: queueState.operations.map((o) =>
                  o.operationId === op.operationId
                    ? {
                        ...o,
                        status: 'conflict',
                        lastError: cls.message || 'Sync conflict detected.',
                        lastHttpStatus: cls.status,
                      }
                    : o
                ),
              };
              conflictCount += 1;
              lastError = cls.message || 'Sync conflict detected.';
              await persistQueue();
              emit();
              continue;
            }

            // Transient network or server error -> exponential backoff with jitter & halt further ordered ops in this pass
            const nextAttempt = op.attemptCount + 1;
            const backoffMs = computeExponentialBackoffWithJitterMs(nextAttempt, 1500, 120_000, randomFn);
            isOffline = cls.status === 0 || cls.code === 'NETWORK_ERROR';
            const errMsg = cls.message || 'Unable to reach backend. Retry scheduled.';
            lastError = errMsg;
            queueState = {
              ...queueState,
              operations: queueState.operations.map((o) =>
                o.operationId === op.operationId
                  ? {
                      ...o,
                      status: 'failed',
                      attemptCount: nextAttempt,
                      nextRetryAt: nowMs() + backoffMs,
                      lastError: errMsg,
                      lastHttpStatus: cls.status,
                    }
                  : o
              ),
            };
            failedCount += 1;
            await persistQueue();
            break;
          }
        }

        if (syncedCount > 0) {
          lastSyncedAt = new Date(nowMs()).toISOString();
          if (queueState.operations.length === 0) {
            justCompletedSync = true;
            if (completionResetTimer) clearTimeout(completionResetTimer);
            completionResetTimer = setTimeout(() => {
              justCompletedSync = false;
              emit();
            }, 6000);
            (completionResetTimer as any)?.unref?.();
          }
          await deps.onSyncCompleted?.(syncedCount);
        }
      } finally {
        isSyncing = false;
        emit();
        if (queueState.operations.some((o) => o.status === 'failed' || o.status === 'pending')) {
          scheduleNextRetry();
        }
      }

      return { syncedCount, failedCount, conflictCount };
    };

    inFlightSync = run().finally(() => {
      inFlightSync = null;
    });
    return inFlightSync;
  }

  async function resolveConflict(operationId: string, action: 'retry' | 'discard'): Promise<void> {
    if (!activeUserId) return;
    if (action === 'discard') {
      queueState = {
        ...queueState,
        operations: queueState.operations.filter((o) => o.operationId !== operationId),
      };
      if (queueState.operations.length === 0) {
        lastError = null;
      }
      await persistQueue();
      emit();
      return;
    }

    queueState = {
      ...queueState,
      operations: queueState.operations.map((o) => {
        if (o.operationId !== operationId) return o;
        let nextPayload = o.payload;
        if (nextPayload && 'expectedUpdatedAt' in nextPayload) {
          const { expectedUpdatedAt: _ignored, ...rest } = nextPayload;
          nextPayload = rest;
        }
        return {
          ...o,
          payload: nextPayload,
          status: 'pending',
          expectedUpdatedAt: undefined,
          attemptCount: 0,
          nextRetryAt: nowMs(),
          lastError: undefined,
          lastHttpStatus: undefined,
        };
      }),
    };
    lastError = null;
    await persistQueue();
    emit();
    await syncNow({ manual: true });
  }

  function setNetworkState(offline: boolean, error?: string | null) {
    isOffline = offline;
    if (error !== undefined) lastError = error;
    emit();
  }

  function setAuthBannerState(state: 'ok' | 'auth_required' | 'session_expired') {
    authBannerState = state;
    emit();
  }

  function setLastSyncedAt(ts: string | null) {
    lastSyncedAt = ts;
    emit();
  }

  function startLifecycleListeners(options?: { probeIntervalMs?: number }): () => void {
    const cleanups: Array<() => void> = [];

    const handleOnline = () => {
      isOffline = false;
      emit();
      void syncNow({ force: true });
    };
    const handleOffline = () => {
      isOffline = true;
      emit();
    };
    const handleResume = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      if (isNavOnline()) {
        void syncNow();
      }
    };

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('online', handleOnline);
      window.addEventListener('offline', handleOffline);
      window.addEventListener('focus', handleResume);
      window.addEventListener('pageshow', handleResume);
      cleanups.push(() => {
        window.removeEventListener('online', handleOnline);
        window.removeEventListener('offline', handleOffline);
        window.removeEventListener('focus', handleResume);
        window.removeEventListener('pageshow', handleResume);
      });
    }

    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', handleResume);
      document.addEventListener('resume', handleResume as any);
      cleanups.push(() => {
        document.removeEventListener('visibilitychange', handleResume);
        document.removeEventListener('resume', handleResume as any);
      });
    }

    const probeIntervalMs = options?.probeIntervalMs ?? 30_000;
    if (probeIntervalMs > 0 && deps.transport.checkHealth) {
      healthProbeTimer = setInterval(() => {
        if (!activeUserId) return;
        const hasPending = queueState.operations.some((o) => o.status === 'pending' || o.status === 'failed');
        if (!isOffline && !hasPending) return;
        if (!isNavOnline()) return;
        void deps.transport.checkHealth!().then((ok) => {
          if (ok) {
            isOffline = false;
            emit();
            if (hasPending) {
              void syncNow({ force: true });
            }
          }
        }).catch(() => {});
      }, probeIntervalMs);
      (healthProbeTimer as any)?.unref?.();
      cleanups.push(() => {
        if (healthProbeTimer !== null) {
          clearInterval(healthProbeTimer);
          healthProbeTimer = null;
        }
      });
    }

    return () => {
      clearRetryTimer();
      if (completionResetTimer) {
        clearTimeout(completionResetTimer);
        completionResetTimer = null;
      }
      for (const fn of cleanups) fn();
    };
  }

  function destroy() {
    clearRetryTimer();
    if (completionResetTimer !== null) {
      clearTimeout(completionResetTimer);
      completionResetTimer = null;
    }
    if (healthProbeTimer !== null) {
      clearInterval(healthProbeTimer);
      healthProbeTimer = null;
    }
    activeUserId = null;
    listeners.clear();
  }

  return {
    bindUser,
    destroy,
    enqueue,
    syncNow,
    resolveConflict,
    getStatus,
    getOperations: () => [...queueState.operations],
    getIdMappings: () => ({ ...queueState.idMappings }),
    setNetworkState,
    setAuthBannerState,
    setLastSyncedAt,
    startLifecycleListeners,
    subscribe(listener: (status: SyncStatusDescriptor, queue: PendingSyncOperation[]) => void) {
      listeners.add(listener);
      listener(getStatus(), [...queueState.operations]);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export type SyncManager = ReturnType<typeof createSyncManager>;
