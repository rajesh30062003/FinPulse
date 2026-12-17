import type { IBankAccount, ICashWallet, ICreditCard, IFixedDeposit, ITransaction } from '../types';

const NON_ORDINARY_EXPENSE_CATEGORIES = new Set([
  'investment',
  'transfer',
  'liability settlement',
  'emergency fund',
  'savings',
]);

const NON_ORDINARY_EXPENSE_SUBCATEGORIES = new Set([
  'credit card bill payment',
  'bank to bank transfer',
  'emergency fund deposit',
  'emergency cushion deposit',
  'emergency cushion withdrawal',
  'savings contribution',
]);

export function isBankAccountActive(account: Pick<IBankAccount, 'isActive' | 'status'>): boolean {
  return account.isActive !== false && account.status !== 'Closed';
}

export function isCreditCardActive(card: Pick<ICreditCard, 'isActive' | 'status'>): boolean {
  return card.isActive !== false && card.status !== 'Closed';
}

export function isActiveTransaction(tx: Partial<ITransaction>): boolean {
  const statusNorm = String(tx.status || '').trim().toLowerCase();
  return statusNorm !== 'reversed' && tx.isDeleted !== true;
}

/**
 * Matches backend `isOrdinaryExpenseTransaction` in `backend/services/analyticsService.ts`
 * so investments, transfers, credit card bill payments, emergency fund transfers, and savings
 * contributions are never double-counted as monthly expenses.
 */
export function isOrdinaryExpenseTransaction(tx: Partial<ITransaction>): boolean {
  if (!isActiveTransaction(tx)) return false;
  if (tx.type !== 'expense' && tx.type !== 'credit_card_expense') return false;
  const amount = Number(tx.amountInPaise);
  if (!Number.isFinite(amount) || amount <= 0) return false;
  const mainNorm = String(tx.mainCategory || '').trim().toLowerCase();
  if (mainNorm && NON_ORDINARY_EXPENSE_CATEGORIES.has(mainNorm)) return false;
  const subNorm = String(tx.subCategory || '').trim().toLowerCase();
  if (subNorm && NON_ORDINARY_EXPENSE_SUBCATEGORIES.has(subNorm)) return false;
  return true;
}

export function isInvestmentDepositTransaction(tx: Partial<ITransaction>): boolean {
  if (!isActiveTransaction(tx)) return false;
  const mainNorm = String(tx.mainCategory || '').trim().toLowerCase();
  return tx.type === 'investment_deposit' || (tx.type === 'expense' && mainNorm === 'investment');
}

export function isTransferTransaction(tx: Partial<ITransaction>): boolean {
  if (!isActiveTransaction(tx)) return false;
  return (
    tx.type === 'transfer' ||
    tx.type === 'cash_deposit' ||
    tx.type === 'cash_withdrawal'
  );
}

/**
 * Total liquid available money = sum of active bank account balances + cash wallet balance.
 * Excludes closed accounts, credit card debt/limits, and illiquid investments.
 */
export function computeLiquidityTotals(
  accounts: IBankAccount[],
  cash: ICashWallet | null
): {
  activeAccounts: IBankAccount[];
  closedAccounts: IBankAccount[];
  totalBankPaise: number;
  totalCashPaise: number;
  totalLiquidPaise: number;
} {
  const activeAccounts = accounts.filter(isBankAccountActive);
  const closedAccounts = accounts.filter((a) => !isBankAccountActive(a));
  const totalBankPaise = activeAccounts.reduce(
    (sum, a) => sum + (Number(a.balanceInPaise) || 0),
    0
  );
  const totalCashPaise = cash ? Number(cash.balanceInPaise) || 0 : 0;
  return {
    activeAccounts,
    closedAccounts,
    totalBankPaise,
    totalCashPaise,
    totalLiquidPaise: totalBankPaise + totalCashPaise,
  };
}

/**
 * Summarizes credit card liabilities separately from credit limits and available headroom.
 */
export function computeCreditCardSummary(cards: ICreditCard[]): {
  activeCards: ICreditCard[];
  closedCards: ICreditCard[];
  totalOutstandingPaise: number;
  totalLimitPaise: number;
  totalAvailablePaise: number;
} {
  const activeCards = cards.filter(isCreditCardActive);
  const closedCards = cards.filter((c) => !isCreditCardActive(c));
  const totalOutstandingPaise = cards.reduce(
    (sum, c) => sum + Math.max(0, Number(c.outstandingBalanceInPaise) || 0),
    0
  );
  const totalLimitPaise = activeCards.reduce(
    (sum, c) => sum + Math.max(0, Number(c.creditLimitInPaise) || 0),
    0
  );
  const totalAvailablePaise = activeCards.reduce(
    (sum, c) => sum + Math.max(0, Number(c.availableCreditInPaise) || 0),
    0
  );
  return {
    activeCards,
    closedCards,
    totalOutstandingPaise,
    totalLimitPaise,
    totalAvailablePaise,
  };
}

export function resolveTransactionAccountLabel(
  tx: ITransaction,
  accounts: IBankAccount[],
  creditCards: ICreditCard[]
): string {
  const findBank = (id?: string) => {
    if (!id) return null;
    const bank = accounts.find((a) => a.id === id);
    return bank ? `${bank.bankName}${bank.accountNickname ? ` (${bank.accountNickname})` : ''}` : null;
  };

  if (tx.type === 'transfer') {
    const src = findBank(tx.sourceAccountId);
    const dst = findBank(tx.destinationAccountId);
    if (src && dst) return `${src} -> ${dst}`;
  }
  if (tx.type === 'cash_deposit') {
    const dst = findBank(tx.destinationAccountId);
    if (dst) return `Cash -> ${dst}`;
  }
  if (tx.type === 'cash_withdrawal') {
    const src = findBank(tx.sourceAccountId);
    if (src) return `${src} -> Cash`;
  }
  if (tx.creditCardId) {
    const card = creditCards.find((c) => c.id === tx.creditCardId);
    if (card) return `${card.cardName} ••${card.lastFourDigits}`;
  }
  const srcBank = findBank(tx.sourceAccountId);
  if (srcBank) return srcBank;
  const dstBank = findBank(tx.destinationAccountId);
  if (dstBank) return dstBank;
  return tx.paymentMethod || 'Account';
}

export function computeFdCompoundInterestPaise(
  principalPaise: number,
  annualRatePercent: number,
  frequency: IFixedDeposit['compoundingFrequency'],
  durationMonths: number
): number {
  if (principalPaise <= 0 || annualRatePercent < 0 || durationMonths <= 0) return 0;
  const r = annualRatePercent / 100;
  const n =
    frequency === 'Monthly'
      ? 12
      : frequency === 'Quarterly'
      ? 4
      : frequency === 'Half-Yearly'
      ? 2
      : 1;
  const t = durationMonths / 12;
  const maturityPaise = Math.round(principalPaise * Math.pow(1 + r / n, n * t));
  return Math.max(0, maturityPaise - principalPaise);
}

export function getEffectiveFdStatus(fd: IFixedDeposit): 'Active' | 'Matured' | 'Withdrawn' {
  if (fd.status === 'Withdrawn' || fd.status === 'Closed' || fd.withdrawnAt) {
    return 'Withdrawn';
  }
  if (fd.status === 'Matured') {
    return 'Matured';
  }
  const matTime = new Date(fd.maturityDate).getTime();
  if (!isNaN(matTime) && matTime <= Date.now()) {
    return 'Matured';
  }
  return 'Active';
}

export function estimateAccruedPrematureFdInterestPaise(
  fd: IFixedDeposit,
  withdrawalDateStr: string
): number {
  const startMs = new Date(fd.startDate).getTime();
  const matMs = new Date(fd.maturityDate).getTime();
  const wMs = new Date(withdrawalDateStr || Date.now()).getTime();
  if (isNaN(startMs) || isNaN(matMs) || isNaN(wMs) || matMs <= startMs) {
    return 0;
  }
  const elapsedFraction = Math.max(0, Math.min(1, (wMs - startMs) / (matMs - startMs)));
  const yearsElapsed = (fd.durationMonths / 12) * elapsedFraction;
  if (yearsElapsed <= 0) return 0;
  const r = fd.interestRate / 100;
  const n =
    fd.compoundingFrequency === 'Monthly'
      ? 12
      : fd.compoundingFrequency === 'Quarterly'
      ? 4
      : fd.compoundingFrequency === 'Half-Yearly'
      ? 2
      : 1;
  const accrued = Math.round(fd.principalInPaise * (Math.pow(1 + r / n, n * yearsElapsed) - 1));
  return Math.max(0, Math.min(fd.interestEarnedInPaise, accrued));
}

