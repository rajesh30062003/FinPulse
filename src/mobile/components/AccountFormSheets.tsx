import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  Edit2,
  Landmark,
  RotateCcw,
  Trash2,
  Wallet,
} from 'lucide-react';
import { useMobileAuth } from '../context/MobileAuthContext';
import { useMobileFinancial } from '../context/MobileFinancialContext';
import { useMobilePreferences } from '../context/MobilePreferencesContext';
import {
  createIdempotencyKey,
  mobileFinancialService,
} from '../services/mobileFinancialService';
import type { IBankAccount, ITransaction } from '../types';
import { isActiveTransaction, isBankAccountActive } from '../utils/financialCalculations';
import {
  formatCurrencyFromPaise,
  formatMobileTransactionDate,
  getLocalDateString,
  toNoonUtcIso,
} from '../utils/formatters';
import {
  MobileAccountSelect,
  MobileBottomSheet,
  MobileConfirmDialog,
  MobileCurrencyInput,
  MobileFeedbackBanner,
} from './MobileFormFields';
import { TransactionCard } from './TransactionCard';
import { MobileEmptyState } from './MobileStateViews';

interface BankAccountFormSheetProps {
  isOpen: boolean;
  editingAccount?: IBankAccount | null;
  onClose: () => void;
  onSaved?: (msg: string) => void;
}

export const BankAccountFormSheet: React.FC<BankAccountFormSheetProps> = ({
  isOpen,
  editingAccount = null,
  onClose,
  onSaved,
}) => {
  const { user } = useMobileAuth();
  const { profile, refreshAll } = useMobileFinancial();

  const [bankName, setBankName] = useState('');
  const [accountHolderName, setAccountHolderName] = useState('');
  const [accountType, setAccountType] = useState<'Savings' | 'Current' | 'Salary' | 'Other'>(
    'Savings'
  );
  const [accountNickname, setAccountNickname] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [openingBalanceRupees, setOpeningBalanceRupees] = useState('');
  const [notes, setNotes] = useState('');
  const [isDirty, setIsDirty] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    setSubmitting(false);
    setIsDirty(false);
    if (editingAccount) {
      setBankName(editingAccount.bankName);
      setAccountHolderName(editingAccount.accountHolderName);
      setAccountType(editingAccount.accountType);
      setAccountNickname(editingAccount.accountNickname);
      setAccountNumber('');
      setOpeningBalanceRupees('');
      setNotes(editingAccount.notes || '');
    } else {
      setBankName('');
      setAccountHolderName(profile?.name || user?.name || '');
      setAccountType('Savings');
      setAccountNickname('');
      setAccountNumber('');
      setOpeningBalanceRupees('');
      setNotes('');
    }
  }, [isOpen, editingAccount, profile, user]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);

    if (!bankName.trim() || !accountHolderName.trim()) {
      setError('Bank name and account holder name are required.');
      return;
    }

    try {
      setSubmitting(true);
      if (editingAccount) {
        await mobileFinancialService.updateAccount(editingAccount.id, {
          bankName: bankName.trim(),
          accountHolderName: accountHolderName.trim(),
          accountType,
          accountNickname: accountNickname.trim() || bankName.trim(),
          notes: notes.trim(),
        });
      } else {
        const openingPaise = Math.round((parseFloat(openingBalanceRupees) || 0) * 100);
        if (openingPaise < 0) {
          setError('Opening balance cannot be negative.');
          setSubmitting(false);
          return;
        }
        await mobileFinancialService.createAccount({
          bankName: bankName.trim(),
          accountHolderName: accountHolderName.trim(),
          accountType,
          accountNickname: accountNickname.trim() || `${bankName.trim()} ${accountType}`,
          accountNumber: accountNumber.trim() || undefined,
          openingBalanceInPaise: openingPaise,
          notes: notes.trim() || undefined,
        });
      }

      await refreshAll({ force: true });
      setIsDirty(false);
      onSaved?.(
        editingAccount ? 'Bank account details updated.' : 'Bank account added.'
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save bank account.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <MobileBottomSheet
      isOpen={isOpen}
      title={editingAccount ? 'Edit Bank Account' : 'Add Bank Account'}
      subtitle={editingAccount ? editingAccount.accountNumberMasked : 'Register a bank ledger'}
      isDirty={isDirty && !submitting}
      onClose={onClose}
    >
      {error && (
        <MobileFeedbackBanner type="error" message={error} onDismiss={() => setError(null)} />
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
            Bank Name
          </label>
          <input
            type="text"
            required
            value={bankName}
            onChange={(e) => {
              setBankName(e.target.value);
              setIsDirty(true);
            }}
            placeholder="e.g. HDFC Bank, SBI"
            className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white placeholder-slate-500 focus:outline-hidden focus:border-indigo-500"
          />
        </div>

        <div>
          <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
            Account Holder Name
          </label>
          <input
            type="text"
            required
            value={accountHolderName}
            onChange={(e) => {
              setAccountHolderName(e.target.value);
              setIsDirty(true);
            }}
            className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white focus:outline-hidden focus:border-indigo-500"
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
              Account Type
            </label>
            <select
              value={accountType}
              onChange={(e) => {
                setAccountType(e.target.value as any);
                setIsDirty(true);
              }}
              className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white focus:outline-hidden focus:border-indigo-500"
            >
              <option value="Savings">Savings</option>
              <option value="Salary">Salary</option>
              <option value="Current">Current</option>
              <option value="Other">Other</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
              Nickname
            </label>
            <input
              type="text"
              value={accountNickname}
              onChange={(e) => {
                setAccountNickname(e.target.value);
                setIsDirty(true);
              }}
              placeholder="e.g. Primary"
              className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white placeholder-slate-500 focus:outline-hidden focus:border-indigo-500"
            />
          </div>
        </div>

        {!editingAccount && (
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
                Last 4 Digits (Optional)
              </label>
              <input
                type="text"
                maxLength={12}
                value={accountNumber}
                onChange={(e) => {
                  setAccountNumber(e.target.value);
                  setIsDirty(true);
                }}
                placeholder="1234"
                className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs font-mono text-white placeholder-slate-500 focus:outline-hidden focus:border-indigo-500"
              />
            </div>
            <MobileCurrencyInput
              label="Opening Balance"
              value={openingBalanceRupees}
              onChange={(val) => {
                setOpeningBalanceRupees(val);
                setIsDirty(true);
              }}
            />
          </div>
        )}

        <div>
          <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
            Notes (Optional)
          </label>
          <input
            type="text"
            value={notes}
            onChange={(e) => {
              setNotes(e.target.value);
              setIsDirty(true);
            }}
            placeholder="Branch, IFSC note, or purpose"
            className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white placeholder-slate-500 focus:outline-hidden focus:border-indigo-500"
          />
        </div>

        <button
          type="submit"
          disabled={submitting}
          className="w-full py-3.5 rounded-2xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
        >
          {submitting
            ? 'Saving...'
            : editingAccount
            ? 'Save Account Changes'
            : 'Add Bank Account'}
        </button>
      </form>
    </MobileBottomSheet>
  );
};

interface BankAccountDetailSheetProps {
  account: IBankAccount | null;
  onClose: () => void;
  onEdit: (acc: IBankAccount) => void;
  onSelectTransaction: (tx: ITransaction) => void;
}

export const BankAccountDetailSheet: React.FC<BankAccountDetailSheetProps> = ({
  account: accountProp,
  onClose,
  onEdit,
  onSelectTransaction,
}) => {
  const { user } = useMobileAuth();
  const { profile, accounts, creditCards, transactions, refreshAll } = useMobileFinancial();
  const { showDecimals } = useMobilePreferences();

  const account = useMemo(
    () => (accountProp ? accounts.find((a) => a.id === accountProp.id) ?? accountProp : null),
    [accounts, accountProp]
  );

  const [confirmToggleOpen, setConfirmToggleOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setConfirmToggleOpen(false);
    setError(null);
  }, [accountProp?.id]);

  const accountTransactions = useMemo(() => {
    if (!account) return [];
    return transactions.filter(
      (t) =>
        isActiveTransaction(t) &&
        (t.sourceAccountId === account.id || t.destinationAccountId === account.id)
    );
  }, [account, transactions]);

  if (!account) return null;

  const currency = profile?.currency || user?.currency || 'INR';
  const isActive = isBankAccountActive(account);

  const handleToggleStatus = async () => {
    if (busy) return;
    try {
      setBusy(true);
      setError(null);
      if (isActive) {
        await mobileFinancialService.closeAccount(account.id);
      } else {
        await mobileFinancialService.reopenAccount(account.id);
      }
      await refreshAll({ force: true });
      setConfirmToggleOpen(false);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update account status.');
      setConfirmToggleOpen(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <MobileBottomSheet
        isOpen={Boolean(account)}
        title={account.accountNickname || account.bankName}
        subtitle={`${account.bankName} · ${account.accountType} · ${account.accountNumberMasked}`}
        icon={
          <div className="w-9 h-9 rounded-xl bg-sky-500/15 text-sky-400 flex items-center justify-center">
            <Landmark className="w-4 h-4" />
          </div>
        }
        onClose={onClose}
      >
        {error && (
          <MobileFeedbackBanner type="error" message={error} onDismiss={() => setError(null)} />
        )}

        <div className="rounded-3xl bg-slate-900/90 border border-slate-800 p-4 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-slate-400">Current Balance</span>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                isActive
                  ? 'bg-emerald-500/15 text-emerald-300'
                  : 'bg-slate-800 text-slate-400'
              }`}
            >
              {isActive ? 'Active' : 'Closed'}
            </span>
          </div>
          <div className="font-mono font-extrabold text-2xl text-white">
            {formatCurrencyFromPaise(account.balanceInPaise, currency, showDecimals)}
          </div>
          <p className="text-[11px] text-slate-400">
            Holder: {account.accountHolderName} · Opened{' '}
            {formatMobileTransactionDate(account.createdAt)}
          </p>
          {account.notes && (
            <p className="text-[11px] text-slate-500 italic">{account.notes}</p>
          )}
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => {
              onClose();
              onEdit(account);
            }}
            className="flex-1 py-2.5 rounded-2xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Edit2 className="w-3.5 h-3.5" />
            <span>Edit</span>
          </button>
          <button
            type="button"
            onClick={() => setConfirmToggleOpen(true)}
            className={`flex-1 py-2.5 rounded-2xl text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${
              isActive
                ? 'bg-rose-600/90 hover:bg-rose-500 text-white'
                : 'bg-emerald-600 hover:bg-emerald-500 text-white'
            }`}
          >
            {isActive ? (
              <>
                <Trash2 className="w-3.5 h-3.5" />
                <span>Close Account</span>
              </>
            ) : (
              <>
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reopen Account</span>
              </>
            )}
          </button>
        </div>

        <div className="space-y-2.5 pt-1">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Account Transactions ({accountTransactions.length})
            </h3>
          </div>
          {accountTransactions.length === 0 ? (
            <MobileEmptyState
              title="No transactions for this account"
              description="Deposits, expenses, and transfers using this bank account will appear here."
            />
          ) : (
            <div className="space-y-2">
              {accountTransactions.slice(0, 20).map((tx) => (
                <TransactionCard
                  key={tx.id}
                  tx={tx}
                  accounts={accounts}
                  creditCards={creditCards}
                  currency={currency}
                  showDecimals={showDecimals}
                  onSelect={(item) => {
                    onClose();
                    onSelectTransaction(item);
                  }}
                />
              ))}
            </div>
          )}
        </div>
      </MobileBottomSheet>

      <MobileConfirmDialog
        isOpen={confirmToggleOpen}
        title={isActive ? 'Close Bank Account?' : 'Reopen Bank Account?'}
        message={
          isActive
            ? 'Closing soft-deactivates this account so new transactions are blocked while preserving all historical records.'
            : 'Reopening restores this account to active liquid balance totals and transaction selectors.'
        }
        confirmLabel={isActive ? 'Close Account' : 'Reopen Account'}
        tone={isActive ? 'danger' : 'primary'}
        isBusy={busy}
        onConfirm={() => void handleToggleStatus()}
        onCancel={() => setConfirmToggleOpen(false)}
      />
    </>
  );
};

interface CashManagementSheetProps {
  isOpen: boolean;
  onClose: () => void;
  onSaved?: (msg: string) => void;
}

export const CashManagementSheet: React.FC<CashManagementSheetProps> = ({
  isOpen,
  onClose,
  onSaved,
}) => {
  const { user } = useMobileAuth();
  const { profile, accounts, cash, creditCards, transactions, refreshAll } = useMobileFinancial();
  const { showDecimals } = useMobilePreferences();

  const currency = profile?.currency || user?.currency || 'INR';
  const activeAccounts = useMemo(() => accounts.filter(isBankAccountActive), [accounts]);

  const [tab, setTab] = useState<'withdraw' | 'deposit' | 'adjust'>('withdraw');
  const [bankId, setBankId] = useState('');
  const [amountRupees, setAmountRupees] = useState('');
  const [reason, setReason] = useState('');
  const [isDirty, setIsDirty] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    setSubmitting(false);
    setIsDirty(false);
    setBankId(activeAccounts[0]?.id || '');
    setAmountRupees(
      tab === 'adjust' ? ((cash?.balanceInPaise || 0) / 100).toString() : ''
    );
    setReason('');
  }, [isOpen, activeAccounts]);

  const cashTxs = useMemo(
    () =>
      transactions.filter(
        (t) =>
          isActiveTransaction(t) &&
          (t.paymentMethod === 'Cash' ||
            t.type === 'cash_withdrawal' ||
            t.type === 'cash_deposit')
      ),
    [transactions]
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);

    const parsed = parseFloat(amountRupees);
    if (isNaN(parsed) || (tab === 'adjust' ? parsed < 0 : parsed <= 0)) {
      setError(
        tab === 'adjust'
          ? 'Please enter a valid non-negative cash balance.'
          : 'Please enter a valid positive amount.'
      );
      return;
    }
    const amtPaise = Math.round(parsed * 100);

    try {
      setSubmitting(true);
      if (tab === 'withdraw') {
        if (!bankId) {
          setError('Please select a source bank account.');
          setSubmitting(false);
          return;
        }
        await mobileFinancialService.createTransaction({
          type: 'cash_withdrawal',
          mainCategory: 'Transfer',
          subCategory: 'Cash Withdrawal from Bank',
          amountInPaise: amtPaise,
          paymentMethod: 'Bank Account',
          sourceAccountId: bankId,
          description: 'ATM / Bank cash withdrawal',
          date: toNoonUtcIso(getLocalDateString()),
        });
      } else if (tab === 'deposit') {
        if (!bankId) {
          setError('Please select a destination bank account.');
          setSubmitting(false);
          return;
        }
        const availCash = cash?.balanceInPaise || 0;
        if (amtPaise > availCash) {
          setError(
            `Insufficient cash on hand (${formatCurrencyFromPaise(availCash, currency, true)}).`
          );
          setSubmitting(false);
          return;
        }
        await mobileFinancialService.executeTransfer({
          transferType: 'cash_to_bank',
          destinationAccountId: bankId,
          amountInPaise: amtPaise,
          description: 'Cash deposit into bank',
          date: toNoonUtcIso(getLocalDateString()),
          idempotencyKey: createIdempotencyKey('c2b'),
        });
      } else {
        await mobileFinancialService.adjustCash({
          newBalanceInPaise: amtPaise,
          reason: reason.trim() || 'Physical cash audit recount',
        });
      }

      await refreshAll({ force: true });
      setIsDirty(false);
      onSaved?.('Cash wallet updated.');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Cash operation failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <MobileBottomSheet
      isOpen={isOpen}
      title="Cash Wallet Management"
      subtitle="Withdraw, deposit, or audit physical cash"
      icon={
        <div className="w-9 h-9 rounded-xl bg-emerald-500/15 text-emerald-400 flex items-center justify-center">
          <Wallet className="w-4 h-4" />
        </div>
      }
      isDirty={isDirty && !submitting}
      onClose={onClose}
    >
      <div className="rounded-3xl bg-slate-900/90 border border-slate-800 p-4 flex items-center justify-between">
        <div>
          <span className="text-[11px] text-slate-400">Cash on Hand</span>
          <div className="font-mono font-extrabold text-xl text-emerald-400 mt-0.5">
            {formatCurrencyFromPaise(cash?.balanceInPaise || 0, currency, showDecimals)}
          </div>
        </div>
        <span className="text-[10px] text-slate-500 text-right max-w-[140px]">
          Asset transfers never inflate monthly expenses
        </span>
      </div>

      <div className="grid grid-cols-3 gap-1.5 p-1 rounded-2xl bg-slate-950/90 border border-slate-800">
        {(
          [
            { id: 'withdraw', label: 'ATM Withdraw' },
            { id: 'deposit', label: 'To Bank' },
            { id: 'adjust', label: 'Audit Adjust' },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => {
              setTab(item.id);
              setError(null);
              if (item.id === 'adjust') {
                setAmountRupees(((cash?.balanceInPaise || 0) / 100).toString());
              } else {
                setAmountRupees('');
              }
            }}
            className={`py-2 rounded-xl text-[11px] font-semibold cursor-pointer ${
              tab === item.id
                ? 'bg-indigo-600 text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {error && (
        <MobileFeedbackBanner type="error" message={error} onDismiss={() => setError(null)} />
      )}

      <form onSubmit={handleSubmit} className="space-y-3.5">
        {tab !== 'adjust' && (
          <MobileAccountSelect
            label={tab === 'withdraw' ? 'Source Bank Account' : 'Destination Bank Account'}
            accounts={activeAccounts}
            value={bankId}
            currency={currency}
            onChange={(id) => {
              setBankId(id);
              setIsDirty(true);
            }}
          />
        )}

        <MobileCurrencyInput
          label={tab === 'adjust' ? 'New Physical Cash Balance' : 'Amount'}
          value={amountRupees}
          onChange={(val) => {
            setAmountRupees(val);
            setIsDirty(true);
          }}
          required
        />

        {tab === 'adjust' && (
          <div>
            <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
              Audit Reason
            </label>
            <input
              type="text"
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                setIsDirty(true);
              }}
              placeholder="e.g. Physical wallet recount"
              className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white placeholder-slate-500 focus:outline-hidden focus:border-indigo-500"
            />
          </div>
        )}

        <button
          type="submit"
          disabled={submitting || (tab !== 'adjust' && activeAccounts.length === 0)}
          className="w-full py-3 rounded-2xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
        >
          {submitting
            ? 'Processing...'
            : tab === 'withdraw'
            ? 'Withdraw to Cash Wallet'
            : tab === 'deposit'
            ? 'Deposit Cash to Bank'
            : 'Update Cash Balance'}
        </button>
      </form>

      {cashTxs.length > 0 && (
        <div className="space-y-2 pt-2 border-t border-slate-800">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Recent Cash Activity
          </h3>
          {cashTxs.slice(0, 6).map((tx) => (
            <TransactionCard
              key={tx.id}
              tx={tx}
              accounts={accounts}
              creditCards={creditCards}
              currency={currency}
              showDecimals={showDecimals}
            />
          ))}
        </div>
      )}
    </MobileBottomSheet>
  );
};

interface TransferSheetProps {
  isOpen: boolean;
  onClose: () => void;
  onSaved?: (msg: string) => void;
}

export const TransferSheet: React.FC<TransferSheetProps> = ({
  isOpen,
  onClose,
  onSaved,
}) => {
  const { user } = useMobileAuth();
  const { profile, accounts, cash, refreshAll } = useMobileFinancial();

  const currency = profile?.currency || user?.currency || 'INR';
  const activeAccounts = useMemo(() => accounts.filter(isBankAccountActive), [accounts]);

  const [transferType, setTransferType] = useState<'bank_to_bank' | 'cash_to_bank'>(
    'bank_to_bank'
  );
  const [sourceId, setSourceId] = useState('');
  const [destId, setDestId] = useState('');
  const [amountRupees, setAmountRupees] = useState('');
  const [description, setDescription] = useState('');
  const [notes, setNotes] = useState('');
  const [date, setDate] = useState(getLocalDateString());
  const [idempotencyKey, setIdempotencyKey] = useState(() => createIdempotencyKey('xfer'));
  const [isDirty, setIsDirty] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    setSubmitting(false);
    setIsDirty(false);
    setIdempotencyKey(createIdempotencyKey('xfer'));
    setTransferType(activeAccounts.length < 2 ? 'cash_to_bank' : 'bank_to_bank');
    setSourceId(activeAccounts[0]?.id || '');
    setDestId(activeAccounts[1]?.id || activeAccounts[0]?.id || '');
    setAmountRupees('');
    setDescription('');
    setNotes('');
    setDate(getLocalDateString());
  }, [isOpen, activeAccounts]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);

    const parsed = parseFloat(amountRupees);
    if (isNaN(parsed) || parsed <= 0) {
      setError('Please enter a valid positive transfer amount.');
      return;
    }
    const amtPaise = Math.round(parsed * 100);

    if (!destId) {
      setError('Please select a destination bank account.');
      return;
    }

    if (transferType === 'bank_to_bank') {
      if (!sourceId || sourceId === destId) {
        setError('Source and destination bank accounts must be different.');
        return;
      }
    } else {
      const availCash = cash?.balanceInPaise || 0;
      if (amtPaise > availCash) {
        setError(
          `Insufficient Cash in Hand (${formatCurrencyFromPaise(availCash, currency, true)}).`
        );
        return;
      }
    }

    try {
      setSubmitting(true);
      await mobileFinancialService.executeTransfer({
        transferType,
        sourceAccountId: transferType === 'bank_to_bank' ? sourceId : undefined,
        destinationAccountId: destId,
        amountInPaise: amtPaise,
        description: description.trim() || undefined,
        notes: notes.trim() || undefined,
        date: toNoonUtcIso(date),
        idempotencyKey,
      });
      await refreshAll({ force: true });
      setIsDirty(false);
      onSaved?.('Transfer completed without altering net wealth.');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Transfer failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <MobileBottomSheet
      isOpen={isOpen}
      title="Transfer Money"
      subtitle="Move funds between Cash and Bank accounts"
      icon={
        <div className="w-9 h-9 rounded-xl bg-sky-500/15 text-sky-400 flex items-center justify-center">
          <ArrowLeftRight className="w-4 h-4" />
        </div>
      }
      isDirty={isDirty && !submitting}
      onClose={onClose}
    >
      <div className="grid grid-cols-2 gap-1.5 p-1 rounded-2xl bg-slate-950/90 border border-slate-800">
        <button
          type="button"
          onClick={() => {
            setTransferType('bank_to_bank');
            setError(null);
          }}
          className={`py-2 rounded-xl text-xs font-semibold cursor-pointer ${
            transferType === 'bank_to_bank'
              ? 'bg-indigo-600 text-white'
              : 'text-slate-400'
          }`}
        >
          Bank to Bank
        </button>
        <button
          type="button"
          onClick={() => {
            setTransferType('cash_to_bank');
            setError(null);
          }}
          className={`py-2 rounded-xl text-xs font-semibold cursor-pointer ${
            transferType === 'cash_to_bank'
              ? 'bg-emerald-600 text-white'
              : 'text-slate-400'
          }`}
        >
          Cash to Bank
        </button>
      </div>

      {error && (
        <MobileFeedbackBanner type="error" message={error} onDismiss={() => setError(null)} />
      )}

      <form onSubmit={handleSubmit} className="space-y-3.5">
        {transferType === 'bank_to_bank' ? (
          <MobileAccountSelect
            label="From Bank Account"
            accounts={activeAccounts}
            value={sourceId}
            currency={currency}
            onChange={(id) => {
              setSourceId(id);
              setIsDirty(true);
            }}
          />
        ) : (
          <div className="rounded-2xl bg-emerald-950/30 border border-emerald-500/30 px-3.5 py-2.5 flex items-center justify-between text-xs">
            <span className="text-emerald-200 font-medium">Available Cash</span>
            <span className="font-mono font-bold text-emerald-300">
              {formatCurrencyFromPaise(cash?.balanceInPaise || 0, currency, true)}
            </span>
          </div>
        )}

        <MobileAccountSelect
          label="To Bank Account"
          accounts={activeAccounts}
          value={destId}
          currency={currency}
          onChange={(id) => {
            setDestId(id);
            setIsDirty(true);
          }}
        />

        <div className="grid grid-cols-2 gap-3">
          <MobileCurrencyInput
            label="Amount"
            value={amountRupees}
            onChange={(val) => {
              setAmountRupees(val);
              setIsDirty(true);
            }}
            required
          />
          <div>
            <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
              Date
            </label>
            <input
              type="date"
              required
              value={date}
              onChange={(e) => {
                setDate(e.target.value);
                setIsDirty(true);
              }}
              className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs font-mono text-white"
            />
          </div>
        </div>

        <div>
          <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
            Description (Optional)
          </label>
          <input
            type="text"
            value={description}
            onChange={(e) => {
              setDescription(e.target.value);
              setIsDirty(true);
            }}
            placeholder="e.g. Savings sweep, Cash deposit"
            className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white placeholder-slate-500"
          />
        </div>

        <button
          type="submit"
          disabled={submitting || activeAccounts.length === 0}
          className="w-full py-3.5 rounded-2xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
        >
          {submitting ? 'Executing Transfer...' : 'Confirm Transfer'}
        </button>
      </form>
    </MobileBottomSheet>
  );
};
