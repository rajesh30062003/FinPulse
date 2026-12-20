import React, { useEffect, useMemo, useState } from 'react';
import { CreditCard, Landmark, Wallet } from 'lucide-react';
import { useMobileAuth } from '../context/MobileAuthContext';
import { useMobileFinancial } from '../context/MobileFinancialContext';
import {
  createIdempotencyKey,
  mobileFinancialService,
} from '../services/mobileFinancialService';
import { mobileNotificationService } from '../services/mobileNotificationService';
import type {
  ITransaction,
  MainCategory,
  PaymentMethodType,
  TransactionType,
} from '../types';
import {
  isBankAccountActive,
  isCreditCardActive,
} from '../utils/financialCalculations';
import {
  extractCalendarDate,
  formatCurrencyFromPaise,
  getLocalDateString,
  toNoonUtcIso,
} from '../utils/formatters';
import {
  INCOME_SOURCES,
  MobileAccountSelect,
  MobileBottomSheet,
  MobileCardSelect,
  MobileCategorySelect,
  MobileCurrencyInput,
  MobileDateField,
  MobileFeedbackBanner,
} from './MobileFormFields';

export type TransactionFormMode = 'expense' | 'income' | 'transfer';

interface TransactionFormSheetProps {
  isOpen: boolean;
  defaultMode?: TransactionFormMode;
  editingTransaction?: ITransaction | null;
  onClose: () => void;
  onSaved?: (message: string) => void;
}

export const TransactionFormSheet: React.FC<TransactionFormSheetProps> = ({
  isOpen,
  defaultMode = 'expense',
  editingTransaction = null,
  onClose,
  onSaved,
}) => {
  const { user } = useMobileAuth();
  const { profile, accounts, cash, creditCards, refreshAll } = useMobileFinancial();

  const currency = profile?.currency || user?.currency || 'INR';
  const activeAccounts = useMemo(() => accounts.filter(isBankAccountActive), [accounts]);
  const activeCards = useMemo(() => creditCards.filter(isCreditCardActive), [creditCards]);

  const [mode, setMode] = useState<TransactionFormMode>(defaultMode);
  const [transferSubType, setTransferSubType] = useState<'bank_to_bank' | 'cash_to_bank'>(
    'bank_to_bank'
  );
  const [mainCategory, setMainCategory] = useState<MainCategory>('Essential');
  const [subCategory, setSubCategory] = useState('Food');
  const [customSubCategory, setCustomSubCategory] = useState('');
  const [incomeSource, setIncomeSource] = useState('Salary');
  const [amountRupees, setAmountRupees] = useState('');
  const [date, setDate] = useState(getLocalDateString());
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethodType>('Bank Account');
  const [sourceAccountId, setSourceAccountId] = useState('');
  const [destinationAccountId, setDestinationAccountId] = useState('');
  const [creditCardId, setCreditCardId] = useState('');
  const [description, setDescription] = useState('');
  const [notes, setNotes] = useState('');
  const [requestKey, setRequestKey] = useState(() => createIdempotencyKey('tx'));
  const [isDirty, setIsDirty] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    setSubmitting(false);
    setIsDirty(false);
    setRequestKey(createIdempotencyKey('tx'));

    const firstBankId = activeAccounts[0]?.id || '';
    const secondBankId = activeAccounts[1]?.id || firstBankId;
    const firstCardId = activeCards[0]?.id || '';

    if (editingTransaction) {
      const tx = editingTransaction;
      setAmountRupees((tx.amountInPaise / 100).toString());
      setDate(extractCalendarDate(tx.date) || getLocalDateString());
      setDescription(tx.description || '');
      setNotes(tx.notes || '');

      if (tx.type === 'income') {
        setMode('income');
        setIncomeSource(tx.subCategory || 'Salary');
        setPaymentMethod('Bank Account');
        setSourceAccountId(tx.destinationAccountId || firstBankId);
        setDestinationAccountId(secondBankId);
        setCreditCardId(firstCardId);
      } else if (tx.type === 'transfer') {
        setMode('transfer');
        setTransferSubType('bank_to_bank');
        setPaymentMethod('Bank Account');
        setSourceAccountId(tx.sourceAccountId || firstBankId);
        setDestinationAccountId(tx.destinationAccountId || secondBankId);
        setCreditCardId(firstCardId);
      } else if (tx.type === 'cash_deposit') {
        setMode('transfer');
        setTransferSubType('cash_to_bank');
        setPaymentMethod('Cash');
        setSourceAccountId(firstBankId);
        setDestinationAccountId(tx.destinationAccountId || firstBankId);
        setCreditCardId(firstCardId);
      } else {
        setMode('expense');
        setMainCategory(
          tx.mainCategory === 'Fun'
            ? 'Fun'
            : tx.mainCategory === 'Investment'
            ? 'Investment'
            : 'Essential'
        );
        setSubCategory(tx.subCategory || 'Food');
        setCustomSubCategory(tx.customSubCategory || '');
        setPaymentMethod(tx.paymentMethod || 'Bank Account');
        setSourceAccountId(tx.sourceAccountId || firstBankId);
        setDestinationAccountId(secondBankId);
        setCreditCardId(tx.creditCardId || firstCardId);
      }
    } else {
      setMode(defaultMode);
      setTransferSubType(activeAccounts.length < 2 ? 'cash_to_bank' : 'bank_to_bank');
      setMainCategory('Essential');
      setSubCategory('Food');
      setCustomSubCategory('');
      setIncomeSource('Salary');
      setAmountRupees('');
      setDate(getLocalDateString());
      setPaymentMethod('Bank Account');
      setSourceAccountId(firstBankId);
      setDestinationAccountId(secondBankId);
      setCreditCardId(firstCardId);
      setDescription('');
      setNotes('');
    }
  }, [isOpen, defaultMode, editingTransaction, activeAccounts, activeCards]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);

    const parsedRupees = parseFloat(amountRupees);
    if (isNaN(parsedRupees) || parsedRupees <= 0) {
      setError('Please enter a valid positive amount greater than zero.');
      return;
    }
    const amountInPaise = Math.round(parsedRupees * 100);
    if (amountInPaise <= 0) {
      setError('Amount must be greater than zero.');
      return;
    }

    if (!date) {
      setError('Please select a transaction date.');
      return;
    }

    let txType: TransactionType = 'expense';
    let finalMainCategory: MainCategory = mainCategory;
    let finalSubCategory = subCategory;
    let finalPaymentMethod: PaymentMethodType = paymentMethod;
    let finalSourceId: string | undefined;
    let finalDestId: string | undefined;
    let finalCardId: string | undefined;

    if (mode === 'income') {
      txType = 'income';
      finalMainCategory = 'Essential';
      finalSubCategory = incomeSource;
      finalPaymentMethod = 'Bank Account';
      if (!sourceAccountId || !activeAccounts.some((a) => a.id === sourceAccountId)) {
        setError('Please select an active receiving bank account.');
        return;
      }
      finalDestId = sourceAccountId;
    } else if (mode === 'transfer') {
      if (transferSubType === 'cash_to_bank') {
        txType = 'cash_deposit';
        finalMainCategory = 'Transfer';
        finalSubCategory = 'Cash to Bank Transfer';
        finalPaymentMethod = 'Cash';
        const availCash = cash?.balanceInPaise || 0;
        if (!destinationAccountId || !activeAccounts.some((a) => a.id === destinationAccountId)) {
          setError('Please select an active destination bank account.');
          return;
        }
        if (!editingTransaction && amountInPaise > availCash) {
          setError(
            `Insufficient Cash in Hand balance (${formatCurrencyFromPaise(availCash, currency)}).`
          );
          return;
        }
        finalDestId = destinationAccountId;
      } else {
        txType = 'transfer';
        finalMainCategory = 'Transfer';
        finalSubCategory = 'Bank to Bank Transfer';
        finalPaymentMethod = 'Bank Account';
        if (
          !sourceAccountId ||
          !destinationAccountId ||
          sourceAccountId === destinationAccountId
        ) {
          setError('Please select two different active bank accounts for transfer.');
          return;
        }
        finalSourceId = sourceAccountId;
        finalDestId = destinationAccountId;
      }
    } else {
      if (subCategory === 'Other' && !customSubCategory.trim()) {
        setError('Please enter a custom subcategory name.');
        return;
      }
      finalSubCategory =
        subCategory === 'Other' && customSubCategory.trim()
          ? customSubCategory.trim()
          : subCategory;

      if (mainCategory === 'Investment') {
        txType = 'investment_deposit';
        if (
          paymentMethod === 'Bank Account' &&
          (!sourceAccountId || !activeAccounts.some((a) => a.id === sourceAccountId))
        ) {
          setError('Please select an active source bank account for this investment.');
          return;
        }
        if (
          paymentMethod === 'Credit Card' &&
          (!creditCardId || !activeCards.some((c) => c.id === creditCardId))
        ) {
          setError('Please select an active credit card for this investment contribution.');
          return;
        }
        if (paymentMethod === 'Bank Account') finalSourceId = sourceAccountId;
        if (paymentMethod === 'Credit Card') finalCardId = creditCardId;
      } else if (paymentMethod === 'Credit Card') {
        txType = 'credit_card_expense';
        if (!creditCardId || !activeCards.some((c) => c.id === creditCardId)) {
          setError('Please select an active credit card.');
          return;
        }
        finalCardId = creditCardId;
      } else if (paymentMethod === 'Bank Account') {
        txType = 'expense';
        if (!sourceAccountId || !activeAccounts.some((a) => a.id === sourceAccountId)) {
          setError('Please select an active paying bank account.');
          return;
        }
        finalSourceId = sourceAccountId;
      } else {
        txType = 'expense';
      }
    }

    const cleanDescription =
      description.trim() || `${finalSubCategory} ${mode}`;

    try {
      setSubmitting(true);
      if (editingTransaction) {
        await mobileFinancialService.updateTransaction(editingTransaction.id, {
          type: txType,
          mainCategory: finalMainCategory,
          subCategory: finalSubCategory,
          customSubCategory:
            mode === 'expense' && subCategory === 'Other'
              ? customSubCategory.trim()
              : null,
          amountInPaise,
          paymentMethod: finalPaymentMethod,
          sourceAccountId: finalSourceId ?? null,
          destinationAccountId: finalDestId ?? null,
          creditCardId: finalCardId ?? null,
          description: cleanDescription,
          notes: notes.trim() ? notes.trim() : null,
          date: toNoonUtcIso(date),
        });
      } else if (mode === 'transfer') {
        await mobileFinancialService.executeTransfer({
          transferType: transferSubType,
          sourceAccountId: transferSubType === 'bank_to_bank' ? finalSourceId : undefined,
          destinationAccountId: finalDestId!,
          amountInPaise,
          description: cleanDescription,
          notes: notes.trim() || undefined,
          date: toNoonUtcIso(date),
          idempotencyKey: requestKey,
        });
      } else {
        await mobileFinancialService.createTransaction({
          type: txType,
          mainCategory: finalMainCategory,
          subCategory: finalSubCategory,
          customSubCategory:
            mode === 'expense' && subCategory === 'Other'
              ? customSubCategory.trim()
              : undefined,
          amountInPaise,
          paymentMethod: finalPaymentMethod,
          sourceAccountId: finalSourceId,
          destinationAccountId: finalDestId,
          creditCardId: finalCardId,
          description: cleanDescription,
          notes: notes.trim() || undefined,
          date: toNoonUtcIso(date),
          idempotencyKey: requestKey,
        });
      }

      await refreshAll({ force: true });
      if (!editingTransaction) {
        void mobileNotificationService.notifyTransactionRecorded({
          mode,
          amountInPaise,
          description: cleanDescription,
          currency,
        });
      }
      setIsDirty(false);
      onSaved?.(
        editingTransaction
          ? 'Transaction updated and ledger recalculated.'
          : 'Transaction saved to FinPulse ledger.'
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save transaction.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <MobileBottomSheet
      isOpen={isOpen}
      title={editingTransaction ? 'Edit Transaction' : 'Record Transaction'}
      subtitle="Authoritative double-entry ledger sync"
      isDirty={isDirty && !submitting}
      onClose={onClose}
    >
      <div className="grid grid-cols-3 gap-1.5 p-1 rounded-2xl bg-slate-950/90 border border-slate-800">
        {(['expense', 'income', 'transfer'] as TransactionFormMode[]).map((m) => (
          <button
            key={m}
            type="button"
            onClick={() => {
              setMode(m);
              if (m !== 'expense') setPaymentMethod('Bank Account');
              setError(null);
              setIsDirty(true);
            }}
            className={`py-2 rounded-xl text-xs font-semibold capitalize transition-colors cursor-pointer ${
              mode === m
                ? 'bg-indigo-600 text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {m}
          </button>
        ))}
      </div>

      {error && (
        <MobileFeedbackBanner
          type="error"
          message={error}
          onDismiss={() => setError(null)}
        />
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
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
          <MobileDateField
            label="Date"
            value={date}
            onChange={(val) => {
              setDate(val);
              setIsDirty(true);
            }}
            required
          />
        </div>

        {mode === 'income' && (
          <>
            <div>
              <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
                Income Source
              </label>
              <select
                value={incomeSource}
                onChange={(e) => {
                  setIncomeSource(e.target.value);
                  setIsDirty(true);
                }}
                className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white focus:outline-hidden focus:border-indigo-500"
              >
                {INCOME_SOURCES.map((src) => (
                  <option key={src} value={src}>
                    {src}
                  </option>
                ))}
              </select>
            </div>

            <MobileAccountSelect
              label="Receiving Bank Account"
              accounts={activeAccounts}
              value={sourceAccountId}
              currency={currency}
              onChange={(id) => {
                setSourceAccountId(id);
                setIsDirty(true);
              }}
            />
          </>
        )}

        {mode === 'transfer' && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-1.5 p-1 rounded-2xl bg-slate-950/90 border border-slate-800">
              <button
                type="button"
                onClick={() => {
                  setTransferSubType('bank_to_bank');
                  setError(null);
                  setIsDirty(true);
                }}
                className={`py-2 rounded-xl text-xs font-semibold cursor-pointer ${
                  transferSubType === 'bank_to_bank'
                    ? 'bg-sky-600/25 text-sky-200 border border-sky-500/40'
                    : 'text-slate-400'
                }`}
              >
                Bank to Bank
              </button>
              <button
                type="button"
                onClick={() => {
                  setTransferSubType('cash_to_bank');
                  setError(null);
                  setIsDirty(true);
                }}
                className={`py-2 rounded-xl text-xs font-semibold cursor-pointer ${
                  transferSubType === 'cash_to_bank'
                    ? 'bg-emerald-600/25 text-emerald-200 border border-emerald-500/40'
                    : 'text-slate-400'
                }`}
              >
                Cash to Bank
              </button>
            </div>

            {transferSubType === 'cash_to_bank' ? (
              <>
                <div className="rounded-2xl bg-emerald-950/30 border border-emerald-500/30 px-3.5 py-2.5 flex items-center justify-between text-xs">
                  <span className="text-emerald-200 font-medium">Available Cash</span>
                  <span className="font-mono font-bold text-emerald-300">
                    {formatCurrencyFromPaise(cash?.balanceInPaise || 0, currency, true)}
                  </span>
                </div>
                <MobileAccountSelect
                  label="Destination Bank Account"
                  accounts={activeAccounts}
                  value={destinationAccountId}
                  currency={currency}
                  onChange={(id) => {
                    setDestinationAccountId(id);
                    setIsDirty(true);
                  }}
                />
              </>
            ) : (
              <>
                <MobileAccountSelect
                  label="From Bank Account"
                  accounts={activeAccounts}
                  value={sourceAccountId}
                  currency={currency}
                  onChange={(id) => {
                    setSourceAccountId(id);
                    setIsDirty(true);
                  }}
                />
                <MobileAccountSelect
                  label="To Bank Account"
                  accounts={activeAccounts}
                  value={destinationAccountId}
                  currency={currency}
                  onChange={(id) => {
                    setDestinationAccountId(id);
                    setIsDirty(true);
                  }}
                />
              </>
            )}
          </div>
        )}

        {mode === 'expense' && (
          <>
            <MobileCategorySelect
              mainCategory={mainCategory}
              subCategory={subCategory}
              customSubCategory={customSubCategory}
              onMainCategoryChange={(cat) => {
                setMainCategory(cat);
                setIsDirty(true);
              }}
              onSubCategoryChange={(sub) => {
                setSubCategory(sub);
                setIsDirty(true);
              }}
              onCustomSubCategoryChange={(val) => {
                setCustomSubCategory(val);
                setIsDirty(true);
              }}
            />

            <div>
              <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
                Payment Method
              </label>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: 'Bank Account', label: 'Bank', Icon: Landmark },
                    { id: 'Credit Card', label: 'Card', Icon: CreditCard },
                    { id: 'Cash', label: 'Cash', Icon: Wallet },
                  ] as const
                ).map(({ id, label, Icon }) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      setPaymentMethod(id);
                      setError(null);
                      setIsDirty(true);
                    }}
                    className={`py-2 px-2 rounded-2xl border text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${
                      paymentMethod === id
                        ? 'bg-indigo-600/20 border-indigo-500 text-indigo-200'
                        : 'bg-slate-950/80 border-slate-800 text-slate-400'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            </div>

            {paymentMethod === 'Bank Account' && (
              <MobileAccountSelect
                label="Paying Bank Account"
                accounts={activeAccounts}
                value={sourceAccountId}
                currency={currency}
                onChange={(id) => {
                  setSourceAccountId(id);
                  setIsDirty(true);
                }}
              />
            )}

            {paymentMethod === 'Credit Card' && (
              <MobileCardSelect
                label={
                  mainCategory === 'Investment'
                    ? 'Credit Card (Updates card outstanding; tracked as investment)'
                    : 'Credit Card (Updates card outstanding, not bank)'
                }
                cards={activeCards}
                value={creditCardId}
                currency={currency}
                onChange={(id) => {
                  setCreditCardId(id);
                  setIsDirty(true);
                }}
              />
            )}
          </>
        )}

        <div>
          <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
            Description
          </label>
          <input
            type="text"
            required
            value={description}
            onChange={(e) => {
              setDescription(e.target.value);
              setIsDirty(true);
            }}
            placeholder="e.g. Groceries, Monthly Salary, Rent"
            className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white placeholder-slate-500 focus:outline-hidden focus:border-indigo-500"
          />
        </div>

        <div>
          <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
            Notes (Optional)
          </label>
          <textarea
            rows={2}
            value={notes}
            onChange={(e) => {
              setNotes(e.target.value);
              setIsDirty(true);
            }}
            placeholder="Reference number, tags, or details"
            className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white placeholder-slate-500 focus:outline-hidden focus:border-indigo-500 resize-none"
          />
        </div>

        <button
          type="submit"
          disabled={submitting}
          className="w-full py-3.5 rounded-2xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
        >
          {submitting
            ? 'Saving to Ledger...'
            : editingTransaction
            ? 'Update Transaction'
            : 'Save Transaction'}
        </button>
      </form>
    </MobileBottomSheet>
  );
};
