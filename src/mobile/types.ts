import type {
  IAnalyticsOverview,
  IBankAccount,
  IBudgetAllocation,
  ICashWallet,
  ICreditCard,
  IDashboardSummary,
  IEmergencyFund,
  IFixedDeposit,
  IInvestment,
  IInvestmentContribution,
  INotification,
  ISavingsGoal,
  ITransaction,
  IUser,
  InvestmentLifecycleStatus,
  InvestmentScheduleItem,
  InvestmentScheduleStatus,
  InvestmentSipFrequency,
  InvestmentSipSummary,
  MainCategory,
  PaymentMethodType,
  TransactionType,
} from '../types';

export type {
  IAnalyticsOverview,
  IBankAccount,
  IBudgetAllocation,
  ICashWallet,
  ICreditCard,
  IDashboardSummary,
  IEmergencyFund,
  IFixedDeposit,
  IInvestment,
  IInvestmentContribution,
  INotification,
  ISavingsGoal,
  ITransaction,
  IUser,
  InvestmentLifecycleStatus,
  InvestmentScheduleItem,
  InvestmentScheduleStatus,
  InvestmentSipFrequency,
  InvestmentSipSummary,
  MainCategory,
  PaymentMethodType,
  TransactionType,
};

export type MobileTabId = 'home' | 'transactions' | 'accounts' | 'insights' | 'more';

export type MobileAnalyticsPeriod = 'monthly' | 'weekly' | 'yearly' | 'custom';

export interface IBudgetBucketActual {
  budgetPaise: number;
  spentPaise: number;
  remainingPaise: number;
  utilizationPercent: number;
  exceededPaise?: number;
}

export interface IMobileBudgetReport {
  allocation: IBudgetAllocation;
  isDefaultAllocation: boolean;
  selectedMonthYear: string;
  year: number;
  month: number;
  totalBudgetPaise: number;
  totalPlannedAllocationPaise: number;
  unallocatedBudgetPaise: number;
  isOverAllocated: boolean;
  shortfallPaise: number;
  eligibleExpensesPaise: number;
  remainingBudgetPaise: number;
  budgetUtilizationPercent: number;
  monthlyInflowPaise: number;
  unallocatedCushionPaise: number;
  actuals: {
    Essential: IBudgetBucketActual;
    Fun: IBudgetBucketActual;
    Investment: IBudgetBucketActual;
    EmergencyFund: IBudgetBucketActual;
    Savings: IBudgetBucketActual;
  };
}

export interface IMobileInvestmentItem extends IInvestment {
  gainLossInPaise: number;
  returnPercentage: number;
}

export interface IMobileInvestmentsResponse {
  investments: IMobileInvestmentItem[];
  totalInvestedInPaise: number;
  totalCurrentValueInPaise: number;
  totalGainLossInPaise: number;
  returnPercentage: number;
}

export interface IMobileNotificationsResponse {
  notifications: INotification[];
  unreadCount: number;
}

export type FinancialSectionKey =
  | 'summary'
  | 'analytics'
  | 'accounts'
  | 'cash'
  | 'creditCards'
  | 'transactions'
  | 'budget'
  | 'investments'
  | 'fixedDeposits'
  | 'emergencyFund'
  | 'savingsGoals'
  | 'notifications';

export type SectionErrors = Partial<Record<FinancialSectionKey, string>>;

export interface CreateTransactionPayload {
  type: TransactionType;
  mainCategory: MainCategory;
  subCategory: string;
  customSubCategory?: string;
  amountInPaise: number;
  paymentMethod: PaymentMethodType;
  sourceAccountId?: string;
  destinationAccountId?: string;
  creditCardId?: string;
  description: string;
  notes?: string;
  date: string;
  idempotencyKey?: string;
}

export interface UpdateTransactionPayload {
  type?: TransactionType;
  mainCategory?: MainCategory;
  subCategory?: string;
  customSubCategory?: string | null;
  amountInPaise?: number;
  paymentMethod?: PaymentMethodType;
  sourceAccountId?: string | null;
  destinationAccountId?: string | null;
  creditCardId?: string | null;
  description?: string;
  notes?: string | null;
  date?: string;
}

export interface CreateAccountPayload {
  bankName: string;
  accountHolderName: string;
  accountType: 'Savings' | 'Current' | 'Salary' | 'Other';
  accountNickname?: string;
  accountNumber?: string;
  openingBalanceInPaise?: number;
  notes?: string;
}

export interface UpdateAccountPayload {
  bankName?: string;
  accountHolderName?: string;
  accountType?: 'Savings' | 'Current' | 'Salary' | 'Other';
  accountNickname?: string;
  notes?: string;
  isActive?: boolean;
  status?: 'Active' | 'Closed';
}

export interface AdjustCashPayload {
  newBalanceInPaise: number;
  reason: string;
}

export interface ExecuteTransferPayload {
  transferType: 'cash_to_bank' | 'bank_to_bank';
  sourceAccountId?: string;
  destinationAccountId: string;
  amountInPaise: number;
  description?: string;
  notes?: string;
  date?: string;
  idempotencyKey?: string;
}

export interface CreateCreditCardPayload {
  cardName: string;
  bankName: string;
  cardNickname?: string;
  lastFourDigits: string;
  creditLimitInPaise: number;
  statementDay?: number;
  dueDay?: number;
  billingCycle?: string;
  notes?: string;
}

export interface UpdateCreditCardPayload {
  cardName?: string;
  bankName?: string;
  cardNickname?: string;
  notes?: string;
  isActive?: boolean;
  status?: 'Active' | 'Closed';
  creditLimitInPaise?: number;
}

export interface PayCreditCardBillPayload {
  creditCardId: string;
  sourceAccountId: string;
  paymentAmountInPaise: number;
  notes?: string;
}

export interface UpdateBudgetPayload {
  monthYear: string;
  totalBudgetInPaise?: number;
  essentialBudgetInPaise: number;
  funBudgetInPaise: number;
  investmentBudgetInPaise: number;
  emergencyBudgetInPaise: number;
  savingsBudgetInPaise: number;
  carryForwardEnabled?: boolean;
}

export interface UpdateTotalBudgetPayload {
  monthYear?: string;
  totalBudgetInPaise: number;
}

export interface CreateInvestmentPayload {
  name: string;
  type: IInvestment['type'];
  investedAmountInPaise: number;
  currentValueInPaise?: number;
  units?: number;
  buyPriceInPaise?: number;
  currentPriceInPaise?: number;
  investmentDate?: string;
  expectedReturnRate?: number;
  riskLevel?: IInvestment['riskLevel'];
  notes?: string;
  paymentMethod?: 'Bank Account' | 'Cash' | 'Credit Card';
  sourceAccountId?: string;
  creditCardId?: string;
  reference?: string;
  recordInitialPayment?: boolean;
  isRecurring?: boolean;
  frequency?: InvestmentSipFrequency;
  contributionAmountInPaise?: number;
  contributionDurationMonths?: number;
  holdingDurationMonths?: number;
  paymentDayOfMonth?: number;
  startDate?: string;
  maturityDate?: string;
  defaultPaymentMethod?: 'Bank Account' | 'Cash' | 'Credit Card';
  defaultSourceAccountId?: string;
  defaultCreditCardId?: string;
  notificationsEnabled?: boolean;
  reminderDaysBefore?: number;
}

export interface UpdateInvestmentPayload {
  name?: string;
  type?: IInvestment['type'];
  investedAmountInPaise?: number;
  currentValueInPaise?: number;
  units?: number;
  buyPriceInPaise?: number;
  currentPriceInPaise?: number;
  investmentDate?: string;
  expectedReturnRate?: number;
  riskLevel?: IInvestment['riskLevel'];
  notes?: string;
  isRecurring?: boolean;
  frequency?: InvestmentSipFrequency;
  contributionAmountInPaise?: number;
  contributionDurationMonths?: number;
  holdingDurationMonths?: number;
  paymentDayOfMonth?: number;
  startDate?: string;
  maturityDate?: string;
  defaultPaymentMethod?: 'Bank Account' | 'Cash' | 'Credit Card';
  defaultSourceAccountId?: string | null;
  defaultCreditCardId?: string | null;
  notificationsEnabled?: boolean;
  reminderDaysBefore?: number;
}

export interface PayInvestmentPayload {
  periodKey?: string;
  amountInPaise?: number;
  paymentMethod: 'Bank Account' | 'Cash' | 'Credit Card';
  sourceAccountId?: string;
  creditCardId?: string;
  paymentDate?: string;
  reference?: string;
  notes?: string;
  allowDuplicatePeriod?: boolean;
  updateDefaultPaymentMethod?: boolean;
  idempotencyKey?: string;
}

export interface SkipOrDeferInvestmentPayload {
  periodKey: string;
  action: 'skip' | 'defer';
  deferredToDate?: string;
  notes?: string;
}

export interface UpdateInvestmentNotificationsPayload {
  notificationsEnabled?: boolean;
  reminderDaysBefore?: number;
  action?: 'dismiss' | 'remind_later' | 'clear_snooze';
  periodKey?: string;
  snoozeHours?: number;
  snoozeUntil?: string;
}

export interface CreateFixedDepositPayload {
  bankName: string;
  fdName: string;
  principalInPaise: number;
  interestRate: number;
  compoundingFrequency: IFixedDeposit['compoundingFrequency'];
  durationMonths: number;
  startDate?: string;
  maturityDate?: string;
  autoRenewal?: boolean;
  sourceAccountId?: string;
  customProfitInPaise?: number;
  profitType?: 'estimated' | 'actual';
  notes?: string;
}

export interface UpdateFixedDepositPayload {
  bankName?: string;
  fdName?: string;
  principalInPaise?: number;
  interestRate?: number;
  compoundingFrequency?: IFixedDeposit['compoundingFrequency'];
  durationMonths?: number;
  startDate?: string;
  maturityDate?: string;
  autoRenewal?: boolean;
  notes?: string;
  status?: 'Active' | 'Matured';
  customProfitInPaise?: number;
  expectedProfitInPaise?: number;
  resetProfitToFormula?: boolean;
  profitType?: 'estimated' | 'actual';
}

export interface WithdrawFixedDepositPayload {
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

export interface EmergencyFundTransferPayload {
  amountInPaise: number;
  sourceAccountId?: string;
  destinationAccountId?: string;
  notes?: string;
}

export interface CreateSavingsGoalPayload {
  name: string;
  targetAmountInPaise: number;
  savedAmountInPaise?: number;
  targetDate?: string;
  monthlyContributionInPaise?: number;
  notes?: string;
}

export interface ContributeSavingsGoalPayload {
  amountInPaise: number;
  sourceAccountId: string;
}

export interface UpdateProfilePayload {
  name?: string;
  currency?: string;
  monthlyBudgetInPaise?: number;
  reminderDayOfMonth?: number;
  emailNotificationsEnabled?: boolean;
}

export interface CreateObligationPayload {
  type: 'borrow' | 'lend' | 'refundable_deposit';
  counterpartyName: string;
  amountInPaise: number;
  date?: string;
  dueDate?: string;
  description: string;
  notes?: string;
  reminderEnabled?: boolean;
  reminderDaysBefore?: number;
  paymentMethod?: 'Cash' | 'Bank Account' | 'None';
  accountId?: string;
  idempotencyKey?: string;
}

export interface SettleObligationPayload {
  amountInPaise: number;
  date?: string;
  notes?: string;
  paymentMethod?: 'Cash' | 'Bank Account' | 'None';
  accountId?: string;
  idempotencyKey?: string;
  allowOverpayment?: boolean;
  expectedUpdatedAt?: string;
}
