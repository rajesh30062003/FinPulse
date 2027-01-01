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
  role?: string | null;
  isAdmin?: boolean;
  passwordHash: string;
  isVerified: boolean;
  verificationToken?: string;
  verificationOtp?: string;
  resetPasswordToken?: string;
  resetPasswordOtp?: string;
  resetPasswordExpires?: number;
  resetPasswordLastSentAt?: number;
  resetPasswordAttempts?: number;
  currency: string;
  monthlyBudgetInPaise: number;
  reminderDayOfMonth: number;
  emailNotificationsEnabled: boolean;
  accountStatus?: 'active' | 'locked' | 'suspended' | 'deleted';
  deletedAt?: string;
  deletedByAdminId?: string;
  anonymized?: boolean;
  failedLoginAttempts?: number;
  lockUntil?: number | Date | string | null;
  smtpConfig?: {
    host: string;
    port: number;
    user: string;
    pass: string;
    from: string;
  };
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
  idempotencyKey?: string;
  updatedAt?: string;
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
  idempotencyKey?: string;
  updatedAt?: string;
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
  idempotencyKey?: string;
  metadata?: Record<string, any>;
  updatedAt?: string;
  createdAt: string;
}

export interface IBudgetAllocation {
  id: string;
  userId: string;
  monthYear: string; // e.g. "2026-11"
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
  periodKey: string; // YYYY-MM
  dueDate: string; // YYYY-MM-DD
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
  // Recurring SIP & Lifecycle Configuration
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
  updatedAt?: string;
}

export interface IFixedDeposit {
  id: string;
  userId: string;
  bankName: string;
  fdName: string;
  principalInPaise: number;
  interestRate: number; // percentage e.g. 7.5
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
  remindersSent: string[]; // e.g. ['30d', '7d', 'due']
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
  idempotencyKey?: string;
  updatedAt?: string;
}

export interface IEmergencyFund {
  id: string;
  userId: string;
  targetAmountInPaise: number;
  currentBalanceInPaise: number;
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
  idempotencyKey?: string;
  updatedAt?: string;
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
  status: 'sent' | 'simulated' | 'failed';
  triggerType:
    | 'verification'
    | 'password_reset'
    | 'cc_bill_reminder'
    | 'fd_maturity_reminder'
    | 'obligation_reminder'
    | 'admin_broadcast'
    | 'release_announcement'
    | 'admin_delete_otp'
    | 'monthly_summary'
    | 'feedback_admin_alert'
    | 'feedback_user_confirmation'
    | 'feedback_status_update'
    | 'smtp_test';
  metadata?: {
    token?: string;
    otp?: string;
    actionUrl?: string;
  };
}

export interface IRefreshToken {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: string;
  revoked: boolean;
  createdAt: string;
}

export interface IEmailVerification {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  otpHash: string;
  purpose?: 'verify' | 'reauth' | 'admin_delete';
  expiresAt: number;
  attempts: number;
  verified: boolean;
  lastSentAt: number;
  metadata?: Record<string, any>;
  createdAt: string;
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
  lastReminderSentDateKey?: string;
  paymentMethod?: 'Cash' | 'Bank Account' | 'None';
  accountId?: string;
  linkedTransactionId?: string;
  settlements: IObligationSettlement[];
  idempotencyKey?: string;
  isDeleted?: boolean;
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

export interface IAdminDeletionQuotaRecord {
  id: string;
  dateKey: string;
  deletedCount: number;
  targetUserId?: string;
  adminId?: string;
  status: 'reserved' | 'completed';
  updatedAt: string;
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
