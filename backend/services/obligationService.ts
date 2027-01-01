import type {
  IMoneyObligation,
  IMoneyObligationSummary,
  IObligationSettlement,
  ITransaction,
  MoneyObligationType,
  TransactionType,
} from '../types.js';
import {
  computeObligationStatus,
  createObligationWithLedgerAtomic,
  FinancialValidationError,
  findObligationByIdForUser,
  generateSecureId,
  persistMoneyObligation,
  queryObligationsForUser,
  settleObligationWithLedgerAtomic,
} from '../db.js';

const VALID_OBLIGATION_TYPES = new Set<MoneyObligationType>(['borrow', 'lend', 'refundable_deposit']);

function parsePositivePaise(raw: unknown, fieldName: string): number {
  const num = typeof raw === 'string' && /^-?\d+$/.test(raw.trim()) ? Number(raw.trim()) : Number(raw);
  if (!Number.isFinite(num) || !Number.isInteger(num) || !Number.isSafeInteger(num) || num <= 0) {
    throw new FinancialValidationError(`${fieldName} must be a positive integer in paise.`, 400);
  }
  return num;
}

function getCreateTxType(type: MoneyObligationType): TransactionType {
  if (type === 'borrow') return 'borrowing_inflow';
  if (type === 'lend') return 'lending_outflow';
  return 'deposit_paid';
}

function getSettleTxType(type: MoneyObligationType): TransactionType {
  if (type === 'borrow') return 'loan_repayment';
  if (type === 'lend') return 'loan_recovery';
  return 'deposit_refund';
}

export async function listUserObligations(userId: string, typeFilter?: string) {
  const items = await queryObligationsForUser(userId);
  if (typeFilter && VALID_OBLIGATION_TYPES.has(typeFilter as MoneyObligationType)) {
    return items.filter((i) => i.type === typeFilter);
  }
  return items;
}

export async function getUserObligationsSummary(userId: string): Promise<IMoneyObligationSummary> {
  const items = await queryObligationsForUser(userId);
  const summary: IMoneyObligationSummary = {
    totalBorrowedInPaise: 0,
    totalLentInPaise: 0,
    totalDepositsPaidInPaise: 0,
    totalDepositsReturnedInPaise: 0,
    outstandingBorrowedInPaise: 0,
    outstandingLentInPaise: 0,
    outstandingDepositsInPaise: 0,
    counts: { pending: 0, partiallySettled: 0, fullySettled: 0, overdue: 0 },
  };

  for (const item of items) {
    if (item.type === 'borrow') {
      summary.totalBorrowedInPaise += item.amountInPaise;
      summary.outstandingBorrowedInPaise += item.outstandingAmountInPaise;
    } else if (item.type === 'lend') {
      summary.totalLentInPaise += item.amountInPaise;
      summary.outstandingLentInPaise += item.outstandingAmountInPaise;
    } else if (item.type === 'refundable_deposit') {
      summary.totalDepositsPaidInPaise += item.amountInPaise;
      summary.totalDepositsReturnedInPaise += item.settledAmountInPaise;
      summary.outstandingDepositsInPaise += item.outstandingAmountInPaise;
    }

    if (item.status === 'Pending') summary.counts.pending += 1;
    else if (item.status === 'Partially settled') summary.counts.partiallySettled += 1;
    else if (item.status === 'Fully settled') summary.counts.fullySettled += 1;
    else if (item.status === 'Overdue') summary.counts.overdue += 1;
  }

  return summary;
}

export async function createUserObligation(
  userId: string,
  body: Record<string, any>,
  headerIdempotencyKey?: string
): Promise<IMoneyObligation> {
  if (!body || typeof body !== 'object') {
    throw new FinancialValidationError('Invalid payload.', 400);
  }
  const type = body.type as MoneyObligationType;
  if (!VALID_OBLIGATION_TYPES.has(type)) {
    throw new FinancialValidationError('type must be borrow, lend, or refundable_deposit.', 400);
  }
  const counterpartyName = String(body.counterpartyName || '').trim();
  if (!counterpartyName) {
    throw new FinancialValidationError('Person or organization name is required.', 400);
  }
  const amountInPaise = parsePositivePaise(body.amountInPaise, 'amountInPaise');
  const description = String(body.description || '').trim() || counterpartyName;
  const date = typeof body.date === 'string' && body.date.trim() ? body.date.trim() : new Date().toISOString();
  const dueDate = typeof body.dueDate === 'string' && body.dueDate.trim() ? body.dueDate.trim() : undefined;
  const notes = typeof body.notes === 'string' && body.notes.trim() ? body.notes.trim() : undefined;
  const reminderEnabled = body.reminderEnabled !== false;
  const reminderDaysBefore =
    Number.isFinite(Number(body.reminderDaysBefore)) ? Math.max(0, Math.min(30, Number(body.reminderDaysBefore))) : 3;

  const paymentMethod: 'Cash' | 'Bank Account' | 'None' =
    body.paymentMethod === 'Cash' || body.paymentMethod === 'Bank Account' ? body.paymentMethod : 'None';
  const accountId = paymentMethod === 'Bank Account' && typeof body.accountId === 'string' ? body.accountId.trim() : undefined;
  if (paymentMethod === 'Bank Account' && !accountId) {
    throw new FinancialValidationError('Select a bank account when paymentMethod is Bank Account.', 400);
  }

  const idemKey =
    (typeof body.idempotencyKey === 'string' && body.idempotencyKey.trim()) ||
    headerIdempotencyKey ||
    undefined;

  const nowIso = new Date().toISOString();
  const obId = generateSecureId('obl');
  let linkedTx: ITransaction | null = null;

  if (paymentMethod === 'Cash' || paymentMethod === 'Bank Account') {
    const txType = getCreateTxType(type);
    const isInflow = txType === 'borrowing_inflow';
    linkedTx = {
      id: generateSecureId('tx-obl'),
      userId,
      date,
      type: txType,
      mainCategory: 'Money Owed & Deposits',
      subCategory:
        type === 'borrow'
          ? 'Money Borrowed'
          : type === 'lend'
          ? 'Money Lent'
          : 'Refundable Deposit Paid',
      amountInPaise,
      paymentMethod,
      ...(isInflow && accountId ? { destinationAccountId: accountId } : {}),
      ...(!isInflow && accountId ? { sourceAccountId: accountId } : {}),
      description: `${type === 'borrow' ? 'Borrowed from' : type === 'lend' ? 'Lent to' : 'Deposit to'} ${counterpartyName}: ${description}`,
      notes,
      status: 'Completed',
      idempotencyKey: idemKey ? `${idemKey}-tx` : undefined,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  }

  const obligation: IMoneyObligation = {
    id: obId,
    userId,
    type,
    counterpartyName,
    amountInPaise,
    settledAmountInPaise: 0,
    outstandingAmountInPaise: amountInPaise,
    date,
    dueDate,
    description,
    notes,
    status: computeObligationStatus(amountInPaise, 0, dueDate),
    reminderEnabled,
    reminderDaysBefore,
    paymentMethod,
    accountId,
    linkedTransactionId: linkedTx?.id,
    settlements: [],
    idempotencyKey: idemKey,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  return createObligationWithLedgerAtomic(userId, obligation, linkedTx);
}

export async function updateUserObligation(
  userId: string,
  id: string,
  body: Record<string, any>,
  expectedUpdatedAt?: string
): Promise<IMoneyObligation> {
  const existing = await findObligationByIdForUser(id, userId);
  if (!existing) {
    throw new FinancialValidationError('Record not found or unauthorized.', 404);
  }
  if (expectedUpdatedAt && existing.updatedAt && existing.updatedAt !== expectedUpdatedAt) {
    throw new FinancialValidationError(
      'Record was modified on the server since your last sync.',
      409,
      'SYNC_CONFLICT',
      { serverRecord: existing }
    );
  }

  let nextAmount = existing.amountInPaise;
  if (body.amountInPaise !== undefined) {
    nextAmount = parsePositivePaise(body.amountInPaise, 'amountInPaise');
    if (existing.linkedTransactionId && nextAmount !== existing.amountInPaise) {
      throw new FinancialValidationError(
        'Principal amount cannot be changed once linked to a bank or cash ledger transaction. Record a separate adjustment entry instead.',
        400,
        'LINKED_AMOUNT_IMMUTABLE'
      );
    }
    if (nextAmount < existing.settledAmountInPaise) {
      throw new FinancialValidationError(
        'Principal amount cannot be less than already settled amount.',
        400
      );
    }
  }

  const nextCounterparty =
    body.counterpartyName !== undefined
      ? String(body.counterpartyName || '').trim() || existing.counterpartyName
      : existing.counterpartyName;
  const nextDescription =
    body.description !== undefined
      ? String(body.description || '').trim() || existing.description
      : existing.description;
  const nextDueDate = body.dueDate !== undefined ? (String(body.dueDate || '').trim() || undefined) : existing.dueDate;
  const nextNotes = body.notes !== undefined ? (String(body.notes || '').trim() || undefined) : existing.notes;
  const nextReminderEnabled =
    body.reminderEnabled !== undefined ? Boolean(body.reminderEnabled) : existing.reminderEnabled;

  const updated: IMoneyObligation = {
    ...existing,
    counterpartyName: nextCounterparty,
    amountInPaise: nextAmount,
    outstandingAmountInPaise: Math.max(0, nextAmount - existing.settledAmountInPaise),
    description: nextDescription,
    dueDate: nextDueDate,
    notes: nextNotes,
    reminderEnabled: nextReminderEnabled,
    status: computeObligationStatus(nextAmount, existing.settledAmountInPaise, nextDueDate),
    updatedAt: new Date().toISOString(),
  };

  await persistMoneyObligation(updated);
  return updated;
}

export async function settleUserObligation(
  userId: string,
  id: string,
  body: Record<string, any>,
  headerIdempotencyKey?: string,
  expectedUpdatedAt?: string
): Promise<IMoneyObligation> {
  const existing = await findObligationByIdForUser(id, userId);
  if (!existing) {
    throw new FinancialValidationError('Record not found or unauthorized.', 404);
  }
  const amountInPaise = parsePositivePaise(body?.amountInPaise, 'amountInPaise');
  const date = typeof body?.date === 'string' && body.date.trim() ? body.date.trim() : new Date().toISOString();
  const notes = typeof body?.notes === 'string' && body.notes.trim() ? body.notes.trim() : undefined;
  const paymentMethod: 'Cash' | 'Bank Account' | 'None' =
    body?.paymentMethod === 'Cash' || body?.paymentMethod === 'Bank Account' ? body.paymentMethod : 'None';
  const accountId =
    paymentMethod === 'Bank Account' && typeof body?.accountId === 'string'
      ? body.accountId.trim()
      : undefined;
  if (paymentMethod === 'Bank Account' && !accountId) {
    throw new FinancialValidationError('Select a bank account when paymentMethod is Bank Account.', 400);
  }

  const idemKey =
    (typeof body?.idempotencyKey === 'string' && body.idempotencyKey.trim()) ||
    headerIdempotencyKey ||
    undefined;

  const nowIso = new Date().toISOString();
  const settlementId = generateSecureId('settle');
  let linkedTx: ITransaction | null = null;

  if (paymentMethod === 'Cash' || paymentMethod === 'Bank Account') {
    const txType = getSettleTxType(existing.type);
    const isInflow = txType === 'loan_recovery' || txType === 'deposit_refund';
    linkedTx = {
      id: generateSecureId('tx-settle'),
      userId,
      date,
      type: txType,
      mainCategory: 'Money Owed & Deposits',
      subCategory:
        existing.type === 'borrow'
          ? 'Loan Repayment'
          : existing.type === 'lend'
          ? 'Loan Recovery'
          : 'Deposit Refund',
      amountInPaise,
      paymentMethod,
      ...(isInflow && accountId ? { destinationAccountId: accountId } : {}),
      ...(!isInflow && accountId ? { sourceAccountId: accountId } : {}),
      description: `${
        existing.type === 'borrow'
          ? 'Repaid to'
          : existing.type === 'lend'
          ? 'Recovered from'
          : 'Deposit refund from'
      } ${existing.counterpartyName}`,
      notes,
      status: 'Completed',
      idempotencyKey: idemKey ? `${idemKey}-tx` : undefined,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  }

  const settlement: IObligationSettlement = {
    id: settlementId,
    amountInPaise,
    date,
    notes,
    paymentMethod,
    accountId,
    transactionId: linkedTx?.id,
    idempotencyKey: idemKey,
    createdAt: nowIso,
  };

  return settleObligationWithLedgerAtomic(userId, id, {
    settlement,
    allowOverpayment: Boolean(body?.allowOverpayment),
    expectedUpdatedAt: expectedUpdatedAt || body?.expectedUpdatedAt,
    linkedTx,
  });
}

export async function deleteUserObligation(userId: string, id: string): Promise<{ message: string }> {
  const existing = await findObligationByIdForUser(id, userId);
  if (!existing) {
    throw new FinancialValidationError('Record not found or unauthorized.', 404);
  }
  await persistMoneyObligation({
    ...existing,
    isDeleted: true,
    updatedAt: new Date().toISOString(),
  });
  return { message: 'Record archived cleanly while preserving ledger history.' };
}
