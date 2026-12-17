export type MobileTabId = 'home' | 'transactions' | 'accounts' | 'insights' | 'more';

export interface PreviewAccount {
  id: string;
  label: string;
  institution: string;
  masked: string;
  type: 'Savings' | 'Salary' | 'Cash' | 'Credit Card';
  balanceInPaise: number;
  limitInPaise?: number;
}

export interface PreviewTransaction {
  id: string;
  title: string;
  category: string;
  method: string;
  dateLabel: string;
  amountInPaise: number;
  kind: 'income' | 'expense' | 'transfer' | 'investment';
}

export interface PreviewBudgetBucket {
  id: string;
  label: string;
  spentPaise: number;
  budgetPaise: number;
  accentClass: string;
}

export interface PreviewNotification {
  id: string;
  title: string;
  message: string;
  timeLabel: string;
  kind: 'bill' | 'fd' | 'budget';
  unread: boolean;
}

export const PREVIEW_SUMMARY = {
  periodLabel: 'Preview · Current Month',
  totalLiquidBalancePaise: 14285000, // ₹1,42,850
  bankBalancePaise: 13640000,        // ₹1,36,400
  cashBalancePaise: 645000,          // ₹6,450
  monthlyIncomePaise: 9500000,       // ₹95,000
  monthlyExpensePaise: 3842000,      // ₹38,420
  monthlyBudgetPaise: 5500000,       // ₹55,000
  creditCardOutstandingPaise: 1245000, // ₹12,450
  investmentsCurrentPaise: 41850000, // ₹4,18,500
  emergencyFundPaise: 18500000,      // ₹1,85,000
  emergencyTargetPaise: 25000000,    // ₹2,50,000
};

export const PREVIEW_BUDGET_BUCKETS: PreviewBudgetBucket[] = [
  {
    id: 'essential',
    label: 'Essential',
    spentPaise: 2480000,
    budgetPaise: 3000000,
    accentClass: 'bg-indigo-500',
  },
  {
    id: 'fun',
    label: 'Fun & Lifestyle',
    spentPaise: 842000,
    budgetPaise: 1000000,
    accentClass: 'bg-sky-400',
  },
  {
    id: 'investment',
    label: 'Investments',
    spentPaise: 1200000,
    budgetPaise: 1500000,
    accentClass: 'bg-emerald-400',
  },
];

export const PREVIEW_TRANSACTIONS: PreviewTransaction[] = [
  {
    id: 'prev-tx-1',
    title: 'Monthly Salary Credit',
    category: 'Income · Salary',
    method: 'Primary Bank',
    dateLabel: 'Today, 09:30 AM',
    amountInPaise: 9500000,
    kind: 'income',
  },
  {
    id: 'prev-tx-2',
    title: 'Fresh Market Groceries',
    category: 'Essential · Groceries',
    method: 'UPI · Primary Bank',
    dateLabel: 'Yesterday',
    amountInPaise: 245000,
    kind: 'expense',
  },
  {
    id: 'prev-tx-3',
    title: 'Index Fund SIP',
    category: 'Investment · Mutual Funds',
    method: 'Auto-Debit',
    dateLabel: '2 days ago',
    amountInPaise: 1000000,
    kind: 'investment',
  },
  {
    id: 'prev-tx-4',
    title: 'Dining & Coffee',
    category: 'Fun · Restaurants',
    method: 'Rewards Card •• 9182',
    dateLabel: '3 days ago',
    amountInPaise: 118000,
    kind: 'expense',
  },
  {
    id: 'prev-tx-5',
    title: 'Interbank Reserve Transfer',
    category: 'Transfer · Bank to Bank',
    method: 'Savings Vault',
    dateLabel: '5 days ago',
    amountInPaise: 1500000,
    kind: 'transfer',
  },
];

export const PREVIEW_ACCOUNTS: PreviewAccount[] = [
  {
    id: 'prev-acc-1',
    label: 'Primary Salary Account',
    institution: 'Sample Bank A',
    masked: '•••• 4892',
    type: 'Salary',
    balanceInPaise: 9420000,
  },
  {
    id: 'prev-acc-2',
    label: 'High-Yield Savings',
    institution: 'Sample Bank B',
    masked: '•••• 7120',
    type: 'Savings',
    balanceInPaise: 4220000,
  },
  {
    id: 'prev-acc-3',
    label: 'Cash Wallet',
    institution: 'Physical Cash on Hand',
    masked: 'Cash',
    type: 'Cash',
    balanceInPaise: 645000,
  },
  {
    id: 'prev-acc-4',
    label: 'Rewards Credit Card',
    institution: 'Sample Card Issuer',
    masked: '•••• 9182',
    type: 'Credit Card',
    balanceInPaise: 1245000,
    limitInPaise: 15000000,
  },
];

export const PREVIEW_NOTIFICATIONS: PreviewNotification[] = [
  {
    id: 'prev-notif-1',
    title: 'Credit Card Reminder (Preview)',
    message: 'Sample statement reminder: ₹12,450 due on the 5th.',
    timeLabel: '2h ago',
    kind: 'bill',
    unread: true,
  },
  {
    id: 'prev-notif-2',
    title: 'Fixed Deposit Maturity (Preview)',
    message: 'Sample FD matures in 14 days. Review renewal options.',
    timeLabel: '1d ago',
    kind: 'fd',
    unread: true,
  },
  {
    id: 'prev-notif-3',
    title: 'Budget Pace Healthy (Preview)',
    message: '69.8% of monthly spending budget utilized so far.',
    timeLabel: '3d ago',
    kind: 'budget',
    unread: false,
  },
];

export function formatPreviewINR(paise: number): string {
  const rupees = paise / 100;
  return rupees.toLocaleString('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  });
}
