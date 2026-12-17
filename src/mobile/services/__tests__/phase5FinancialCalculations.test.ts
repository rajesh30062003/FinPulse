import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeCreditCardSummary,
  computeFdCompoundInterestPaise,
  computeLiquidityTotals,
  estimateAccruedPrematureFdInterestPaise,
  getEffectiveFdStatus,
  isActiveTransaction,
  isBankAccountActive,
  isCreditCardActive,
  isInvestmentDepositTransaction,
  isOrdinaryExpenseTransaction,
  isTransferTransaction,
  resolveTransactionAccountLabel,
} from '../../utils/financialCalculations';
import {
  extractCalendarDate,
  extractMonthYear,
  formatCurrencyFromPaise,
  formatMaskedCurrency,
  getCurrencySymbol,
  shiftMonthYear,
  toNoonUtcIso,
} from '../../utils/formatters';
import type { IBankAccount, ICashWallet, ICreditCard, IFixedDeposit, ITransaction } from '../../types';

test('Phase 5 Calculations: Liquid balance includes active banks + cash only; excludes closed accounts, CC limits & debt', () => {
  const accounts: IBankAccount[] = [
    {
      id: 'b1',
      userId: 'u1',
      bankName: 'HDFC Bank',
      accountHolderName: 'Asha',
      accountNickname: 'Salary Main',
      accountType: 'Salary',
      accountNumberMasked: '••••1234',
      openingBalanceInPaise: 15000075,
      balanceInPaise: 15000075, // ₹1,50,000.75
      isActive: true,
      status: 'Active',
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'b2',
      userId: 'u1',
      bankName: 'SBI',
      accountHolderName: 'Asha',
      accountNickname: 'Savings',
      accountType: 'Savings',
      accountNumberMasked: '••••5678',
      openingBalanceInPaise: 4500025,
      balanceInPaise: 4500025, // ₹45,000.25
      isActive: true,
      status: 'Active',
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'b3-closed',
      userId: 'u1',
      bankName: 'Old Bank',
      accountHolderName: 'Asha',
      accountNickname: 'Old Current',
      accountType: 'Current',
      accountNumberMasked: '••••9999',
      openingBalanceInPaise: 9999900,
      balanceInPaise: 9999900, // Must NOT be counted
      isActive: false,
      status: 'Closed',
      createdAt: '2025-01-01T00:00:00.000Z',
    },
  ];
  const cash: ICashWallet = {
    id: 'cash-1',
    userId: 'u1',
    balanceInPaise: 250050, // ₹2,500.50
    updatedAt: '2026-04-01T00:00:00.000Z',
  };

  // Independent expected calculation: 15000075 + 4500025 + 250050
  const expectedBank = 19500100;
  const expectedCash = 250050;
  const expectedLiquid = 19750150;

  const result = computeLiquidityTotals(accounts, cash);
  assert.equal(isBankAccountActive(accounts[0]), true);
  assert.equal(isBankAccountActive(accounts[2]), false);
  assert.equal(result.activeAccounts.length, 2);
  assert.equal(result.closedAccounts.length, 1);
  assert.equal(result.totalBankPaise, expectedBank);
  assert.equal(result.totalCashPaise, expectedCash);
  assert.equal(result.totalLiquidPaise, expectedLiquid);
});

test('Phase 5 Calculations: Credit card summary separates liabilities from limits and closed card limits', () => {
  const cards: ICreditCard[] = [
    {
      id: 'c1',
      userId: 'u1',
      cardName: 'Regalia',
      bankName: 'HDFC',
      cardNickname: 'Regalia Gold',
      lastFourDigits: '4321',
      creditLimitInPaise: 20000000,
      outstandingBalanceInPaise: 3250000,
      availableCreditInPaise: 16750000,
      statementDay: 15,
      dueDay: 5,
      billingCycle: '16th-15th',
      isActive: true,
      status: 'Active',
    },
    {
      id: 'c2-closed',
      userId: 'u1',
      cardName: 'Legacy Card',
      bankName: 'ICICI',
      cardNickname: 'Legacy',
      lastFourDigits: '0007',
      creditLimitInPaise: 5000000, // Closed limit excluded from active totalLimitPaise
      outstandingBalanceInPaise: 150000, // Unpaid debt still counts as liability
      availableCreditInPaise: 4850000,
      statementDay: 10,
      dueDay: 1,
      billingCycle: '11th-10th',
      isActive: false,
      status: 'Closed',
    },
  ];

  const summary = computeCreditCardSummary(cards);
  assert.equal(isCreditCardActive(cards[0]), true);
  assert.equal(isCreditCardActive(cards[1]), false);
  assert.equal(summary.totalOutstandingPaise, 3400000);
  assert.equal(summary.totalLimitPaise, 20000000);
  assert.equal(summary.totalAvailablePaise, 16750000);
});

test('Phase 5 Calculations: Ordinary expense filter excludes investments, transfers, settlements, savings, EF, deleted, reversed, and non-positive', () => {
  const txs: Array<{ label: string; tx: Partial<ITransaction>; expectedOrdinary: boolean; expectedInvest: boolean; expectedTransfer: boolean; expectedActive: boolean }> = [
    {
      label: 'Cash grocery expense',
      tx: { type: 'expense', mainCategory: 'Essential', subCategory: 'Groceries', amountInPaise: 54000, paymentMethod: 'Cash' },
      expectedOrdinary: true,
      expectedInvest: false,
      expectedTransfer: false,
      expectedActive: true,
    },
    {
      label: 'Credit card dining expense',
      tx: { type: 'credit_card_expense', mainCategory: 'Fun', subCategory: 'Restaurants', amountInPaise: 185000, paymentMethod: 'Credit Card' },
      expectedOrdinary: true,
      expectedInvest: false,
      expectedTransfer: false,
      expectedActive: true,
    },
    {
      label: 'Income credit',
      tx: { type: 'income', mainCategory: 'Essential', subCategory: 'Salary', amountInPaise: 9000000 },
      expectedOrdinary: false,
      expectedInvest: false,
      expectedTransfer: false,
      expectedActive: true,
    },
    {
      label: 'Investment deposit',
      tx: { type: 'investment_deposit', mainCategory: 'Investment', subCategory: 'Mutual Funds', amountInPaise: 1500000 },
      expectedOrdinary: false,
      expectedInvest: true,
      expectedTransfer: false,
      expectedActive: true,
    },
    {
      label: 'Legacy expense under Investment mainCategory',
      tx: { type: 'expense', mainCategory: 'Investment', subCategory: 'Stocks', amountInPaise: 500000 },
      expectedOrdinary: false,
      expectedInvest: true,
      expectedTransfer: false,
      expectedActive: true,
    },
    {
      label: 'Bank to bank transfer',
      tx: { type: 'transfer', mainCategory: 'Transfer', subCategory: 'Bank to Bank Transfer', amountInPaise: 1000000 },
      expectedOrdinary: false,
      expectedInvest: false,
      expectedTransfer: true,
      expectedActive: true,
    },
    {
      label: 'Cash deposit',
      tx: { type: 'cash_deposit', mainCategory: 'Transfer', subCategory: 'Cash to Bank Transfer', amountInPaise: 200000 },
      expectedOrdinary: false,
      expectedInvest: false,
      expectedTransfer: true,
      expectedActive: true,
    },
    {
      label: 'Cash withdrawal',
      tx: { type: 'cash_withdrawal', mainCategory: 'Transfer', subCategory: 'Cash Withdrawal', amountInPaise: 100000 },
      expectedOrdinary: false,
      expectedInvest: false,
      expectedTransfer: true,
      expectedActive: true,
    },
    {
      label: 'Credit card bill settlement',
      tx: { type: 'credit_card_payment', mainCategory: 'Liability Settlement', subCategory: 'Credit Card Bill Payment', amountInPaise: 3250000 },
      expectedOrdinary: false,
      expectedInvest: false,
      expectedTransfer: false,
      expectedActive: true,
    },
    {
      label: 'Emergency fund contribution',
      tx: { type: 'emergency_deposit', mainCategory: 'Emergency Fund', subCategory: 'Emergency Cushion Deposit', amountInPaise: 500000 },
      expectedOrdinary: false,
      expectedInvest: false,
      expectedTransfer: false,
      expectedActive: true,
    },
    {
      label: 'Savings goal deposit',
      tx: { type: 'savings_deposit', mainCategory: 'Savings', subCategory: 'Savings Contribution', amountInPaise: 300000 },
      expectedOrdinary: false,
      expectedInvest: false,
      expectedTransfer: false,
      expectedActive: true,
    },
    {
      label: 'Reversed expense',
      tx: { type: 'expense', mainCategory: 'Essential', subCategory: 'Rent', amountInPaise: 2000000, status: 'Reversed' },
      expectedOrdinary: false,
      expectedInvest: false,
      expectedTransfer: false,
      expectedActive: false,
    },
    {
      label: 'Deleted expense',
      tx: { type: 'expense', mainCategory: 'Essential', subCategory: 'Rent', amountInPaise: 2000000, isDeleted: true },
      expectedOrdinary: false,
      expectedInvest: false,
      expectedTransfer: false,
      expectedActive: false,
    },
    {
      label: 'Zero or negative amount expense',
      tx: { type: 'expense', mainCategory: 'Essential', subCategory: 'Food', amountInPaise: -500 },
      expectedOrdinary: false,
      expectedInvest: false,
      expectedTransfer: false,
      expectedActive: true,
    },
  ];

  for (const item of txs) {
    assert.equal(isActiveTransaction(item.tx), item.expectedActive, `${item.label} active`);
    assert.equal(isOrdinaryExpenseTransaction(item.tx), item.expectedOrdinary, `${item.label} ordinary`);
    assert.equal(isInvestmentDepositTransaction(item.tx), item.expectedInvest, `${item.label} invest`);
    assert.equal(isTransferTransaction(item.tx), item.expectedTransfer, `${item.label} transfer`);
  }
});

test('Phase 5 Calculations: FD compound interest, effective status, and premature accrued estimation', () => {
  // P = ₹1,00,000 (10000000 paise), r = 8% p.a., Quarterly (n=4), 12 months (t=1)
  // Independent A = 10000000 * (1 + 0.08/4)^4 = 10000000 * 1.08243216 = 10824322 -> interest = 824322 paise
  const quarterlyInterest = computeFdCompoundInterestPaise(10000000, 8, 'Quarterly', 12);
  assert.equal(quarterlyInterest, 824322);

  // Zero interest rate / invalid negative principal returns 0
  assert.equal(computeFdCompoundInterestPaise(10000000, 0, 'Annually', 12), 0);
  assert.equal(computeFdCompoundInterestPaise(-5000, 7.5, 'Quarterly', 12), 0);
  assert.equal(computeFdCompoundInterestPaise(10000000, 7.5, 'Monthly', 0), 0);

  const activeFd: IFixedDeposit = {
    id: 'fd-1',
    userId: 'u1',
    bankName: 'HDFC',
    fdName: '1Y Deposit',
    principalInPaise: 10000000,
    interestRate: 8,
    compoundingFrequency: 'Quarterly',
    durationMonths: 12,
    startDate: '2025-01-01T12:00:00.000Z',
    maturityDate: '2099-01-01T12:00:00.000Z',
    interestEarnedInPaise: 824322,
    maturityAmountInPaise: 10824322,
    autoRenewal: false,
    status: 'Active',
    remindersSent: [],
  };
  assert.equal(getEffectiveFdStatus(activeFd), 'Active');

  const pastDueFd: IFixedDeposit = { ...activeFd, maturityDate: '2020-01-01T12:00:00.000Z' };
  assert.equal(getEffectiveFdStatus(pastDueFd), 'Matured');

  const withdrawnByTimestamp: IFixedDeposit = { ...activeFd, withdrawnAt: '2026-06-01T12:00:00.000Z' };
  assert.equal(getEffectiveFdStatus(withdrawnByTimestamp), 'Withdrawn');

  // Midpoint premature withdrawal: elapsedFraction ~ 0.5 -> bounded within [0, interestEarnedInPaise]
  const boundedFd: IFixedDeposit = { ...activeFd, startDate: '2026-01-01T12:00:00.000Z', maturityDate: '2027-01-01T12:00:00.000Z' };
  const halfYearAccrued = estimateAccruedPrematureFdInterestPaise(boundedFd, '2026-07-02');
  assert.ok(halfYearAccrued > 390000 && halfYearAccrued < 420000);
  assert.equal(estimateAccruedPrematureFdInterestPaise(boundedFd, '2025-01-01'), 0);
});

test('Phase 5 Formatting & Dates: Paise-to-rupee conversions, negative/zero/large amounts, masking, and timezone boundaries', () => {
  assert.equal(formatCurrencyFromPaise(0, 'INR', false), '₹0');
  assert.equal(formatCurrencyFromPaise(0, 'INR', true), '₹0.00');
  assert.equal(formatCurrencyFromPaise(1234567, 'INR', true), '₹12,345.67');
  assert.equal(formatCurrencyFromPaise(-123450, 'INR', true), '-₹1,234.50');
  assert.equal(formatCurrencyFromPaise(1250000000, 'INR', false), '₹1,25,00,000');
  assert.equal(formatCurrencyFromPaise(99999, 'USD', true), '$999.99');
  assert.equal(getCurrencySymbol('USD'), '$');
  assert.equal(getCurrencySymbol('EUR'), '€');
  assert.equal(getCurrencySymbol('INR'), '₹');
  assert.equal(formatMaskedCurrency('USD'), '$ ••••••');
  assert.equal(formatMaskedCurrency('INR'), '₹ ••••••');

  // Account label formatting
  const accs: IBankAccount[] = [
    { id: 'b1', userId: 'u1', bankName: 'HDFC', accountHolderName: 'A', accountType: 'Salary', accountNumberMasked: '••11', openingBalanceInPaise: 0, balanceInPaise: 0, accountNickname: 'Main', isActive: true, createdAt: '' },
    { id: 'b2', userId: 'u1', bankName: 'SBI', accountHolderName: 'A', accountType: 'Savings', accountNumberMasked: '••22', openingBalanceInPaise: 0, balanceInPaise: 0, accountNickname: 'Secondary', isActive: true, createdAt: '' },
  ];
  assert.equal(
    resolveTransactionAccountLabel({ id: 't1', userId: 'u1', date: '', type: 'transfer', mainCategory: 'Transfer', subCategory: 'Bank to Bank', amountInPaise: 100, paymentMethod: 'Bank Account', sourceAccountId: 'b1', destinationAccountId: 'b2', description: '', status: 'Completed', createdAt: '' }, accs, []),
    'HDFC (Main) -> SBI (Secondary)'
  );

  // Month & date boundaries
  assert.equal(extractCalendarDate('2026-04-30T23:59:59.000Z'), '2026-04-30');
  assert.equal(extractMonthYear('2026-04-30T23:59:59.000Z'), '2026-04');
  assert.equal(toNoonUtcIso('2026-12-31'), '2026-12-31T12:00:00.000Z');
  assert.equal(shiftMonthYear('2026-01', -1), '2025-12');
  assert.equal(shiftMonthYear('2026-12', 1), '2027-01');
});
