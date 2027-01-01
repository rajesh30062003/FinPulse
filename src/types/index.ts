export type TransactionType =
  | 'income'
  | 'expense'
  | 'transfer'
  | 'credit_card_expense'
  | 'credit_card_payment'
  | 'cash_withdrawal'
  | 'cash_deposit'
  | 'investment_deposit'
  | 'emergency_deposit'
  | 'emergency_withdrawal'
  | 'savings_deposit'
  | 'fd_withdrawal'
  | 'borrowing_inflow'
  | 'loan_repayment'
  | 'lending_outflow'
  | 'loan_recovery'
  | 'deposit_paid'
  | 'deposit_refund';

export type MainCategory =
  | 'Essential'
  | 'Fun'
  | 'Investment'
  | 'Emergency Fund'
  | 'Savings'
  | 'Transfer'
  | 'Liability Settlement'
  | 'Money Owed & Deposits'
  | 'Other';

export type PaymentMethodType = 'Cash' | 'Bank Account' | 'Credit Card' | 'UPI';

export interface IUser {
  id: string;
  name: string;
  email: string;
  role?: 'admin' | 'user';
  isAdmin?: boolean;
  isVerified: boolean;
  currency: string;
  monthlyBudgetInPaise: number;
  reminderDayOfMonth: number;
  emailNotificationsEnabled: boolean;
  accountStatus?: 'active' | 'locked' | 'suspended' | 'deleted';
  createdAt: string;
}

export interface IBankAccount {
  id: string;
  userId: string;
  bankName: string;
  accountHolderName: string;
  accountType: 'Savings' | 'Current' | 'Salary' | 'Other';
  accountNickname: string;
  accountNumberMasked: string;
  balanceInPaise: number;
  openingBalanceInPaise: number;
  isActive: boolean;
  status?: 'Active' | 'Closed';
  notes?: string;
  createdAt: string;
}

export interface ICashWallet {
  id: string;
  userId: string;
  balanceInPaise: number;
  notes?: string;
  updatedAt: string;
}

export interface ICreditCard {
  id: string;
  userId: string;
  cardName: string;
  bankName: string;
  cardNickname: string;
  lastFourDigits: string;
  creditLimitInPaise: number;
  outstandingBalanceInPaise: number;
  availableCreditInPaise: number;
  statementDay: number;
  dueDay: number;
  billingCycle: string;
  notes?: string;
  isActive: boolean;
  status?: 'Active' | 'Closed';
  lastPaymentDate?: string;
  lastPaymentAmountInPaise?: number;
}

export interface ITransaction {
  id: string;
  userId: string;
  date: string;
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
  status: 'Completed' | 'Pending' | 'Reversed';
  isDeleted?: boolean;
  idempotencyKey?: string;
  metadata?: Record<string, any>;
  createdAt: string;
}

export interface IBudgetAllocation {
  id: string;
  userId: string;
  monthYear: string;
  totalBudgetInPaise?: number;
  essentialBudgetInPaise: number;
  funBudgetInPaise: number;
  investmentBudgetInPaise: number;
  emergencyBudgetInPaise: number;
  savingsBudgetInPaise: number;
  carryForwardEnabled: boolean;
}

export type InvestmentSipFrequency = 'Monthly' | 'Quarterly' | 'Half-Yearly' | 'Yearly';

export type InvestmentContributionStatus = 'Paid' | 'Skipped' | 'Deferred';

export type InvestmentScheduleStatus =
  | 'Upcoming'
  | 'Due'
  | 'Paid'
  | 'Overdue'
  | 'Skipped'
  | 'Deferred';

export type InvestmentLifecycleStatus =
  | 'Upcoming'
  | 'Active'
  | 'Contribution Completed'
  | 'Holding'
  | 'Matured';

export interface IInvestmentContribution {
  id: string;
  periodKey: string;
  dueDate: string;
  scheduledAmountInPaise: number;
  paidAmountInPaise?: number;
  status: InvestmentContributionStatus;
  paymentMethod?: 'Bank Account' | 'Cash' | 'Credit Card';
  sourceAccountId?: string;
  creditCardId?: string;
  transactionId?: string;
  paidDate?: string;
  reference?: string;
  notes?: string;
  deferredToDate?: string;
  isExtraContribution?: boolean;
  idempotencyKey?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface InvestmentScheduleItem {
  periodKey: string;
  dueDate: string;
  scheduledAmountInPaise: number;
  paidAmountInPaise?: number;
  status: InvestmentScheduleStatus;
  paymentMethod?: 'Bank Account' | 'Cash' | 'Credit Card';
  sourceAccountId?: string;
  creditCardId?: string;
  transactionId?: string;
  paidDate?: string;
  reference?: string;
  notes?: string;
  deferredToDate?: string;
  contributionId?: string;
  isHistoricalExtra?: boolean;
}

export interface InvestmentSipSummary {
  isRecurring: boolean;
  frequency: InvestmentSipFrequency;
  paymentDayOfMonth: number;
  startDate: string;
  contributionDurationMonths: number;
  holdingDurationMonths: number;
  totalLifecycleMonths: number;
  contributionEndDate: string | null;
  maturityDate: string | null;
  lifecycleStatus: InvestmentLifecycleStatus;
  isContributionCompleted: boolean;
  nextPeriodKey: string | null;
  nextDueDate: string | null;
  nextPaymentStatus: InvestmentScheduleStatus | null;
  overdueCount: number;
  dueCount: number;
  paidCount: number;
  skippedCount: number;
  deferredCount: number;
  upcomingCount: number;
  totalScheduledInstallments: number;
  progressPercent: number;
  lifecycleProgressPercent: number;
  notificationsEnabled: boolean;
  reminderDaysBefore: number;
  snoozedUntil: string | null;
  isReminderDueNow: boolean;
  reminderPeriodKey: string | null;
}

export interface IInvestment {
  id: string;
  userId: string;
  name: string;
  type:
    | 'Fixed Deposit'
    | 'Recurring Deposit'
    | 'Mutual Funds'
    | 'Stocks'
    | 'Gold'
    | 'Bonds'
    | 'Other Investments';
  investedAmountInPaise: number;
  currentValueInPaise: number;
  units?: number;
  buyPriceInPaise?: number;
  currentPriceInPaise?: number;
  investmentDate: string;
  durationMonths?: number;
  maturityDate?: string;
  expectedReturnRate?: number;
  riskLevel: 'Very Low Risk' | 'Low Risk' | 'Moderate Risk' | 'High Risk' | 'Very High Risk';
  notes?: string;
  isRecurring?: boolean;
  frequency?: InvestmentSipFrequency;
  contributionAmountInPaise?: number;
  contributionDurationMonths?: number;
  holdingDurationMonths?: number;
  paymentDayOfMonth?: number;
  startDate?: string;
  contributionEndDate?: string;
  defaultPaymentMethod?: 'Bank Account' | 'Cash' | 'Credit Card';
  defaultSourceAccountId?: string;
  defaultCreditCardId?: string;
  notificationsEnabled?: boolean;
  reminderDaysBefore?: number;
  lastReminderSentForPeriod?: string;
  snoozedUntil?: string;
  dismissedPeriods?: string[];
  contributions?: IInvestmentContribution[];
  gainLossInPaise?: number;
  returnPercentage?: number;
  sipSummary?: InvestmentSipSummary;
}

export interface IFixedDeposit {
  id: string;
  userId: string;
  bankName: string;
  fdName: string;
  principalInPaise: number;
  interestRate: number;
  compoundingFrequency: 'Monthly' | 'Quarterly' | 'Half-Yearly' | 'Annually';
  startDate: string;
  maturityDate: string;
  durationMonths: number;
  maturityAmountInPaise: number;
  interestEarnedInPaise: number;
  calculatedInterestInPaise?: number;
  isProfitCustomized?: boolean;
  profitType?: 'estimated' | 'actual';
  notes?: string;
  sourceAccountId?: string;
  autoRenewal: boolean;
  status: 'Active' | 'Matured' | 'Withdrawn' | 'Closed';
  remindersSent: string[];
  withdrawnAt?: string;
  withdrawalType?: 'premature' | 'maturity';
  withdrawalDestinationType?: 'bank' | 'cash';
  withdrawalDestinationAccountId?: string;
  withdrawalTransactionId?: string;
  earnedInterestAtWithdrawalInPaise?: number;
  penaltyInPaise?: number;
  otherChargesInPaise?: number;
  netWithdrawalAmountInPaise?: number;
  chargesType?: 'estimated' | 'bank_confirmed';
  withdrawalProfitType?: 'estimated' | 'actual';
  withdrawalNotes?: string;
}

export interface IEmergencyFund {
  id: string;
  userId: string;
  targetAmountInPaise: number;
  currentBalanceInPaise: number;
  remainingAmountInPaise: number;
  progressPercent: number;
  updatedAt: string;
}

export interface ISavingsGoal {
  id: string;
  userId: string;
  name: string;
  targetAmountInPaise: number;
  savedAmountInPaise: number;
  targetDate: string;
  monthlyContributionInPaise: number;
  notes?: string;
}

export interface INotification {
  id: string;
  userId: string;
  title: string;
  message: string;
  type: 'bill_reminder' | 'fd_maturity' | 'budget_exceeded' | 'low_balance' | 'investment_sip' | 'general' | 'system';
  isRead: boolean;
  metadata?: Record<string, any>;
  createdAt: string;
}

export interface IEmailLog {
  id: string;
  userId?: string;
  to: string;
  subject: string;
  htmlBody: string;
  previewText: string;
  sentAt: string;
  status: 'sent' | 'simulated';
  triggerType: 'verification' | 'password_reset' | 'cc_bill_reminder' | 'fd_maturity_reminder' | 'monthly_summary';
  metadata?: {
    token?: string;
    otp?: string;
    actionUrl?: string;
  };
}

export interface IDashboardSummary {
  selectedMonthYear?: string;
  year?: number;
  month?: number;
  monthTransactionCount?: number;
  totalAvailableMoneyPaise: number;
  totalBankPaise: number;
  totalCashPaise: number;
  totalCCOutstandingPaise: number;
  totalAvailableCreditPaise?: number;
  totalCreditLimitPaise?: number;
  activeBankCount?: number;
  activeCardCount?: number;
  totalMonthlyIncomePaise: number;
  totalMonthlyExpensesPaise: number;
  totalMonthlyInvestmentDepositsPaise?: number;
  totalInvestedPaise: number;
  totalCurrentInvestmentsPaise: number;
  emergencyFundBalancePaise: number;
  emergencyFundTargetPaise: number;
  totalSavingsPaise: number;
  monthlyBudgetPaise: number;
  totalPlannedAllocationPaise?: number;
  unallocatedBudgetPaise?: number;
  remainingBudgetPaise: number;
  budgetUtilizationPercent?: number;
  unallocatedCushionPaise?: number;
  upcomingBills: Array<{
    cardId: string;
    cardName: string;
    lastFourDigits: string;
    outstandingPaise: number;
    dueDay: number;
  }>;
  upcomingFDs: Array<{
    fdId: string;
    fdName: string;
    bankName: string;
    principalPaise: number;
    maturityAmountPaise: number;
    maturityDate: string;
    daysRemaining: number;
  }>;
  recentTransactions: ITransaction[];
  monthlySpendingSummary: {
    essentialPaise: number;
    funPaise: number;
    otherPaise: number;
  };
}

export interface IAnalyticsOverview {
  selectedMonthYear: string;
  year: number;
  month: number;
  period: 'monthly' | 'weekly' | 'yearly' | 'custom';
  dateRange: {
    startDate: string;
    endDate: string;
    daysInMonth: number;
  };
  summary: {
    totalIncomePaise: number;
    totalExpensePaise: number;
    netSurplusPaise: number;
    savingsRatePercent: number;
    transactionCount: number;
    incomeCount: number;
    expenseCount: number;
    investmentDepositPaise: number;
    ccSpendPaise: number;
    ccPaymentPaise: number;
    transferPaise: number;
  };
  expenseByMainCategory: Array<{
    category: string;
    amountInPaise: number;
    count: number;
    percentage: number;
  }>;
  expenseBySubCategory: Array<{
    mainCategory: string;
    subCategory: string;
    amountInPaise: number;
    count: number;
    percentage: number;
  }>;
  incomeBySource: Array<{
    source: string;
    amountInPaise: number;
    count: number;
    percentage: number;
  }>;
  paymentMethodBreakdown: Array<{
    method: string;
    amountInPaise: number;
    count: number;
    percentage: number;
  }>;
  spendingTimeline: Array<{
    label: string;
    date: string;
    expensePaise: number;
    incomePaise: number;
    investmentPaise?: number;
    netPaise?: number;
  }>;
  yearlyMonthlySeries: Array<{
    month: number;
    monthYear: string;
    label: string;
    incomePaise: number;
    expensePaise: number;
    investmentPaise: number;
    netPaise: number;
    savingsRatePercent?: number;
    cumulativeCashflowPaise?: number;
    estimatedNetWorthPaise?: number;
    txCount: number;
    isSelectedMonth: boolean;
  }>;
  netWorthSummary?: {
    netWorthPaise: number;
    totalLiquidPaise: number;
    totalInvestmentsCurrentPaise: number;
    totalInvestmentsInvestedPaise: number;
    activeFdPrincipalPaise: number;
    activeFdMaturityPaise: number;
    emergencyFundPaise: number;
    savingsGoalsPaise: number;
    totalCreditCardDebtPaise: number;
  };
  budgetAnalytics: {
    selectedMonthYear: string;
    totalBudgetPaise: number;
    totalPlannedAllocationPaise: number;
    eligibleExpensesPaise: number;
    remainingBudgetPaise: number;
    exceededPaise: number;
    utilizationPercent: number;
    buckets: Array<{
      category: string;
      budgetPaise: number;
      actualPaise: number;
      remainingPaise: number;
      utilizationPercent: number;
    }>;
  };
  creditCardAnalytics: {
    cards: Array<{
      cardId: string;
      cardName: string;
      bankName: string;
      lastFourDigits: string;
      isActive: boolean;
      creditLimitInPaise: number;
      outstandingBalanceInPaise: number;
      availableCreditInPaise: number;
      utilizationPercent: number;
      periodSpendPaise: number;
      periodPaymentPaise: number;
    }>;
    activeCount: number;
    totalLimitPaise: number;
    totalOutstandingPaise: number;
    totalAvailablePaise: number;
    periodSpendPaise: number;
    periodPaymentPaise: number;
  };
  investmentAnalytics: {
    byType: Array<{
      type: string;
      investedInPaise: number;
      currentValueInPaise: number;
      gainLossInPaise: number;
      allocationPercent?: number;
      returnPercentage: number;
      count: number;
    }>;
    holdingsCount: number;
    totalInvestedInPaise: number;
    totalCurrentValueInPaise: number;
    totalGainLossInPaise: number;
    returnPercentage: number;
    periodInvestmentDepositPaise: number;
    fixedDeposits: {
      count: number;
      totalPrincipalPaise: number;
      totalMaturityPaise: number;
      totalInterestPaise?: number;
      items?: Array<{
        id: string;
        fdName: string;
        bankName: string;
        principalInPaise: number;
        interestEarnedInPaise: number;
        maturityAmountInPaise: number;
        interestRate: number;
        status: string;
      }>;
    };
  };
  accountBalanceAnalytics: {
    holdings: Array<{
      id: string;
      name: string;
      fullName: string;
      accountType: string;
      balanceInPaise: number;
      periodInflowPaise: number;
      periodOutflowPaise: number;
    }>;
    activeBankCount: number;
    totalBankPaise: number;
    totalCashPaise: number;
    totalLiquidPaise: number;
  };
}

export type MoneyObligationType = 'borrow' | 'lend' | 'refundable_deposit';
export type MoneyObligationStatus = 'Pending' | 'Partially settled' | 'Fully settled' | 'Overdue';

export interface IObligationSettlement {
  id: string;
  amountInPaise: number;
  date: string;
  notes?: string;
  paymentMethod?: 'Cash' | 'Bank Account' | 'None';
  accountId?: string;
  transactionId?: string;
  idempotencyKey?: string;
  isOverpayment?: boolean;
  createdAt: string;
}

export interface IMoneyObligation {
  id: string;
  userId: string;
  type: MoneyObligationType;
  counterpartyName: string;
  amountInPaise: number;
  settledAmountInPaise: number;
  outstandingAmountInPaise: number;
  date: string;
  dueDate?: string;
  description: string;
  notes?: string;
  status: MoneyObligationStatus;
  reminderEnabled: boolean;
  reminderDaysBefore?: number;
  paymentMethod?: 'Cash' | 'Bank Account' | 'None';
  accountId?: string;
  linkedTransactionId?: string;
  settlements: IObligationSettlement[];
  idempotencyKey?: string;
  createdAt: string;
  updatedAt: string;
}

export interface IMoneyObligationSummary {
  totalBorrowedInPaise: number;
  totalLentInPaise: number;
  totalDepositsPaidInPaise: number;
  totalDepositsReturnedInPaise: number;
  outstandingBorrowedInPaise: number;
  outstandingLentInPaise: number;
  outstandingDepositsInPaise: number;
  counts: {
    pending: number;
    partiallySettled: number;
    fullySettled: number;
    overdue: number;
  };
}

export interface AdminOverviewStats {
  totalUsers: number;
  publicUsers: number;
  adminUsers: number;
  verifiedUsers: number;
  unverifiedUsers: number;
  lockedOrSuspendedUsers: number;
  deletedUsers: number;
  dailyDeletionUsed: boolean;
  dailyDeletionDateKey: string;
}

export interface AdminUserSummary {
  id: string;
  name: string;
  email: string;
  role: string;
  isVerified: boolean;
  accountStatus: string;
  createdAt: string;
}

export type BroadcastAudienceGroup =
  | 'all_verified'
  | 'verified_notifications_enabled'
  | 'non_admin_verified'
  | 'admins_only';

export type BroadcastDeliveryStatus = 'queued' | 'sent' | 'delivered' | 'failed';

export interface IBroadcastRecipientDelivery {
  userId: string;
  email: string;
  emailMasked: string;
  name: string;
  status: BroadcastDeliveryStatus;
  messageId?: string;
  error?: string;
  retryCount: number;
  updatedAt: string;
}

export interface IBroadcastEmailCampaign {
  id: string;
  subject: string;
  bodyText: string;
  bodyHtml: string;
  audienceGroup: BroadcastAudienceGroup;
  createdByAdminId: string;
  createdByEmailMasked: string;
  kind: 'broadcast' | 'release_announcement';
  releaseDraftId?: string;
  status: 'queued' | 'sending' | 'completed' | 'partial_failure' | 'failed';
  counts: {
    total: number;
    queued: number;
    sent: number;
    delivered: number;
    failed: number;
  };
  deliveries: IBroadcastRecipientDelivery[];
  createdAt: string;
  updatedAt: string;
}

export interface IReleaseAnnouncementDraft {
  id: string;
  platform: 'android' | 'web';
  version: string;
  releaseKey: string;
  releaseDate: string;
  releaseNotes: string[];
  updateInstructions: string;
  subject: string;
  bodyText: string;
  bodyHtml: string;
  status: 'pending_approval' | 'approved_and_sent' | 'rejected';
  campaignId?: string;
  approvedByAdminId?: string;
  approvedAt?: string;
  createdAt: string;
  updatedAt: string;
}
