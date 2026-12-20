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
  | 'fd_withdrawal';

export type MainCategory =
  | 'Essential'
  | 'Fun'
  | 'Investment'
  | 'Emergency Fund'
  | 'Savings'
  | 'Transfer'
  | 'Liability Settlement'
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
  accountStatus?: 'active' | 'locked' | 'suspended';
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
  idempotencyKey?: string;
  metadata?: Record<string, any>;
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
  purpose?: 'verify';
  expiresAt: number;
  attempts: number;
  verified: boolean;
  lastSentAt: number;
  createdAt: string;
}
