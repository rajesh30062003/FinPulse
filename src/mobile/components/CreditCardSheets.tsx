import React, { useEffect, useMemo, useState } from 'react';
import {
  Bell,
  CreditCard,
  Edit2,
  RotateCcw,
  ShieldCheck,
  Sliders,
  Trash2,
} from 'lucide-react';
import { useMobileAuth } from '../context/MobileAuthContext';
import { useMobileFinancial } from '../context/MobileFinancialContext';
import { useMobilePreferences } from '../context/MobilePreferencesContext';
import { mobileFinancialService } from '../services/mobileFinancialService';
import { mobileNotificationService } from '../services/mobileNotificationService';
import type { ICreditCard, ITransaction } from '../types';
import {
  isActiveTransaction,
  isBankAccountActive,
  isCreditCardActive,
} from '../utils/financialCalculations';
import { formatCurrencyFromPaise } from '../utils/formatters';
import {
  MobileAccountSelect,
  MobileBottomSheet,
  MobileCardSelect,
  MobileConfirmDialog,
  MobileCurrencyInput,
  MobileFeedbackBanner,
} from './MobileFormFields';
import { TransactionCard } from './TransactionCard';
import { MobileEmptyState } from './MobileStateViews';

interface CreditCardFormSheetProps {
  isOpen: boolean;
  editingCard?: ICreditCard | null;
  onClose: () => void;
  onSaved?: (msg: string) => void;
}

export const CreditCardFormSheet: React.FC<CreditCardFormSheetProps> = ({
  isOpen,
  editingCard = null,
  onClose,
  onSaved,
}) => {
  const { user } = useMobileAuth();
  const { profile, refreshAll } = useMobileFinancial();
  const currency = profile?.currency || user?.currency || 'INR';

  const [cardName, setCardName] = useState('');
  const [bankName, setBankName] = useState('');
  const [cardNickname, setCardNickname] = useState('');
  const [lastFourDigits, setLastFourDigits] = useState('');
  const [creditLimitRupees, setCreditLimitRupees] = useState('');
  const [statementDay, setStatementDay] = useState('15');
  const [dueDay, setDueDay] = useState('5');
  const [billingCycle, setBillingCycle] = useState('16th to 15th');
  const [notes, setNotes] = useState('');
  const [isDirty, setIsDirty] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    setSubmitting(false);
    setIsDirty(false);
    if (editingCard) {
      setCardName(editingCard.cardName);
      setBankName(editingCard.bankName);
      setCardNickname(editingCard.cardNickname || editingCard.cardName);
      setLastFourDigits(editingCard.lastFourDigits);
      setCreditLimitRupees((editingCard.creditLimitInPaise / 100).toString());
      setStatementDay(String(editingCard.statementDay || 15));
      setDueDay(String(editingCard.dueDay || 5));
      setBillingCycle(editingCard.billingCycle || '16th to 15th');
      setNotes(editingCard.notes || '');
    } else {
      setCardName('');
      setBankName('');
      setCardNickname('');
      setLastFourDigits('');
      setCreditLimitRupees('');
      setStatementDay('15');
      setDueDay('5');
      setBillingCycle('16th to 15th');
      setNotes('');
    }
  }, [isOpen, editingCard]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);

    const limitNum = parseFloat(creditLimitRupees);
    if (isNaN(limitNum) || limitNum <= 0) {
      setError('Credit limit must be greater than zero.');
      return;
    }
    const limitPaise = Math.round(limitNum * 100);

    if (editingCard && limitPaise < editingCard.outstandingBalanceInPaise) {
      setError(
        `Credit limit cannot be lower than current outstanding balance (${formatCurrencyFromPaise(
          editingCard.outstandingBalanceInPaise,
          currency
        )}).`
      );
      return;
    }

    if (!editingCard && !/^\d{4}$/.test(lastFourDigits.trim())) {
      setError('Please enter the 4 digits of your card number.');
      return;
    }

    try {
      setSubmitting(true);
      if (editingCard) {
        await mobileFinancialService.updateCreditCard(editingCard.id, {
          cardName: cardName.trim(),
          bankName: bankName.trim(),
          cardNickname: cardNickname.trim() || cardName.trim(),
          creditLimitInPaise: limitPaise,
          notes: notes.trim(),
        });
      } else {
        await mobileFinancialService.createCreditCard({
          cardName: cardName.trim(),
          bankName: bankName.trim(),
          cardNickname: cardNickname.trim() || cardName.trim(),
          lastFourDigits: (lastFourDigits.trim() || '0000').slice(-4),
          creditLimitInPaise: limitPaise,
          statementDay: parseInt(statementDay, 10) || 15,
          dueDay: parseInt(dueDay, 10) || 5,
          billingCycle: billingCycle.trim() || 'Monthly',
          notes: notes.trim() || undefined,
        });
      }

      await refreshAll({ force: true });
      setIsDirty(false);
      onSaved?.(editingCard ? 'Credit card updated.' : 'Credit card registered.');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save credit card.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <MobileBottomSheet
      isOpen={isOpen}
      title={editingCard ? 'Edit Credit Card' : 'Add Credit Card'}
      subtitle={editingCard ? `•••• ${editingCard.lastFourDigits}` : 'Track limit & liabilities'}
      isDirty={isDirty && !submitting}
      onClose={onClose}
    >
      {error && (
        <MobileFeedbackBanner type="error" message={error} onDismiss={() => setError(null)} />
      )}

      <form onSubmit={handleSubmit} className="space-y-3.5">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
              Card Name
            </label>
            <input
              type="text"
              required
              value={cardName}
              onChange={(e) => {
                setCardName(e.target.value);
                setIsDirty(true);
              }}
              placeholder="e.g. Regalia Gold"
              className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white placeholder-slate-500"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
              Issuer Bank
            </label>
            <input
              type="text"
              required
              value={bankName}
              onChange={(e) => {
                setBankName(e.target.value);
                setIsDirty(true);
              }}
              placeholder="e.g. HDFC Bank"
              className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white placeholder-slate-500"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
              Card Nickname
            </label>
            <input
              type="text"
              value={cardNickname}
              onChange={(e) => {
                setCardNickname(e.target.value);
                setIsDirty(true);
              }}
              placeholder="e.g. Travel Card"
              className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white placeholder-slate-500"
            />
          </div>
          {!editingCard && (
            <div>
              <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
                Last 4 Digits
              </label>
              <input
                type="text"
                required
                maxLength={4}
                value={lastFourDigits}
                onChange={(e) => {
                  setLastFourDigits(e.target.value.replace(/\D/g, '').slice(0, 4));
                  setIsDirty(true);
                }}
                placeholder="9182"
                className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs font-mono text-white placeholder-slate-500"
              />
            </div>
          )}
        </div>

        <MobileCurrencyInput
          label="Credit Limit"
          value={creditLimitRupees}
          onChange={(val) => {
            setCreditLimitRupees(val);
            setIsDirty(true);
          }}
          required
        />

        {!editingCard && (
          <div className="grid grid-cols-3 gap-2.5">
            <div>
              <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
                Statement Day
              </label>
              <input
                type="number"
                min={1}
                max={31}
                value={statementDay}
                onChange={(e) => {
                  setStatementDay(e.target.value);
                  setIsDirty(true);
                }}
                className="w-full px-3 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs font-mono text-white"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
                Due Day
              </label>
              <input
                type="number"
                min={1}
                max={31}
                value={dueDay}
                onChange={(e) => {
                  setDueDay(e.target.value);
                  setIsDirty(true);
                }}
                className="w-full px-3 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs font-mono text-white"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
                Billing Cycle
              </label>
              <input
                type="text"
                value={billingCycle}
                onChange={(e) => {
                  setBillingCycle(e.target.value);
                  setIsDirty(true);
                }}
                className="w-full px-3 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white"
              />
            </div>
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
            placeholder="Rewards note or annual fee info"
            className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white placeholder-slate-500"
          />
        </div>

        <button
          type="submit"
          disabled={submitting}
          className="w-full py-3.5 rounded-2xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
        >
          {submitting ? 'Saving...' : editingCard ? 'Save Card Changes' : 'Register Credit Card'}
        </button>
      </form>
    </MobileBottomSheet>
  );
};

interface PayCreditCardBillSheetProps {
  isOpen: boolean;
  initialCard?: ICreditCard | null;
  onClose: () => void;
  onSaved?: (msg: string) => void;
}

export const PayCreditCardBillSheet: React.FC<PayCreditCardBillSheetProps> = ({
  isOpen,
  initialCard = null,
  onClose,
  onSaved,
}) => {
  const { user } = useMobileAuth();
  const { profile, creditCards, accounts, refreshAll } = useMobileFinancial();

  const currency = profile?.currency || user?.currency || 'INR';
  const activeAccounts = useMemo(() => accounts.filter(isBankAccountActive), [accounts]);
  const eligibleCards = useMemo(
    () => creditCards.filter((c) => isCreditCardActive(c) || c.outstandingBalanceInPaise > 0),
    [creditCards]
  );

  const [cardId, setCardId] = useState('');
  const [sourceAccountId, setSourceAccountId] = useState('');
  const [amountRupees, setAmountRupees] = useState('');
  const [notes, setNotes] = useState('');
  const [isDirty, setIsDirty] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    setSubmitting(false);
    setIsDirty(false);
    const chosen =
      initialCard ||
      eligibleCards.find((c) => c.outstandingBalanceInPaise > 0) ||
      eligibleCards[0];
    setCardId(chosen?.id || '');
    setAmountRupees(chosen ? (chosen.outstandingBalanceInPaise / 100).toFixed(2) : '');
    setSourceAccountId(activeAccounts[0]?.id || '');
    setNotes('');
  }, [isOpen, initialCard, eligibleCards, activeAccounts]);

  const currentCard = creditCards.find((c) => c.id === cardId);
  const selectedBank = activeAccounts.find((a) => a.id === sourceAccountId);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);

    const parsed = parseFloat(amountRupees);
    if (isNaN(parsed) || parsed <= 0) {
      setError('Please enter a valid payment amount greater than zero.');
      return;
    }
    const paymentPaise = Math.round(parsed * 100);

    if (!currentCard) {
      setError('Please select a credit card.');
      return;
    }
    if (paymentPaise > currentCard.outstandingBalanceInPaise) {
      setError(
        `Payment cannot exceed current outstanding balance (${formatCurrencyFromPaise(
          currentCard.outstandingBalanceInPaise,
          currency
        )}).`
      );
      return;
    }
    if (!selectedBank) {
      setError('Please select an active paying bank account.');
      return;
    }
    if (selectedBank.balanceInPaise < paymentPaise) {
      setError(
        `Insufficient balance in ${selectedBank.bankName} (${formatCurrencyFromPaise(
          selectedBank.balanceInPaise,
          currency
        )}).`
      );
      return;
    }

    try {
      setSubmitting(true);
      await mobileFinancialService.payCreditCardBill({
        creditCardId: currentCard.id,
        sourceAccountId: selectedBank.id,
        paymentAmountInPaise: paymentPaise,
        notes: notes.trim() || 'Settlement of card liability',
      });
      await refreshAll({ force: true });
      void mobileNotificationService.notifyAccountActivity({
        title: `Card Bill Paid: ${currentCard.cardName}`,
        body: `Settled ${formatCurrencyFromPaise(paymentPaise, currency)} from ${selectedBank.bankName}.`,
        route: 'accounts',
      });
      setIsDirty(false);
      onSaved?.('Credit card bill paid without duplicate expense generation.');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Bill payment failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <MobileBottomSheet
      isOpen={isOpen}
      title="Pay Credit Card Bill"
      subtitle="Settle card liability cleanly"
      icon={
        <div className="w-9 h-9 rounded-xl bg-amber-500/15 text-amber-400 flex items-center justify-center">
          <CreditCard className="w-4 h-4" />
        </div>
      }
      isDirty={isDirty && !submitting}
      onClose={onClose}
    >
      <div className="rounded-2xl bg-indigo-950/40 border border-indigo-500/30 p-3 flex items-start gap-2 text-[11px] text-indigo-200">
        <ShieldCheck className="w-4 h-4 text-indigo-400 shrink-0 mt-0.5" />
        <span>
          Bill settlement reduces card outstanding and bank balance without double-counting monthly expenses.
        </span>
      </div>

      {error && (
        <MobileFeedbackBanner type="error" message={error} onDismiss={() => setError(null)} />
      )}

      <form onSubmit={handleSubmit} className="space-y-3.5">
        <MobileCardSelect
          label="Credit Card"
          cards={eligibleCards}
          value={cardId}
          currency={currency}
          showOutstanding
          onChange={(id) => {
            setCardId(id);
            const found = creditCards.find((c) => c.id === id);
            if (found) setAmountRupees((found.outstandingBalanceInPaise / 100).toFixed(2));
            setIsDirty(true);
          }}
        />

        {currentCard && (
          <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-3 grid grid-cols-2 gap-2 text-[11px]">
            <div>
              <span className="text-slate-400">Outstanding Due</span>
              <p className="font-mono font-bold text-sm text-rose-400 mt-0.5">
                {formatCurrencyFromPaise(currentCard.outstandingBalanceInPaise, currency)}
              </p>
            </div>
            <div className="text-right">
              <span className="text-slate-400">Available Credit</span>
              <p className="font-mono font-semibold text-sm text-emerald-400 mt-0.5">
                {formatCurrencyFromPaise(currentCard.availableCreditInPaise, currency)}
              </p>
            </div>
          </div>
        )}

        <div>
          <div className="flex items-center justify-between mb-1">
            <span className="text-[11px] font-semibold text-slate-300">Payment Amount</span>
            {currentCard && currentCard.outstandingBalanceInPaise > 0 && (
              <button
                type="button"
                onClick={() => {
                  setAmountRupees((currentCard.outstandingBalanceInPaise / 100).toFixed(2));
                  setIsDirty(true);
                }}
                className="text-[11px] font-semibold text-indigo-400 hover:text-indigo-300 cursor-pointer"
              >
                Pay Full Due
              </button>
            )}
          </div>
          <MobileCurrencyInput
            label=""
            value={amountRupees}
            onChange={(val) => {
              setAmountRupees(val);
              setIsDirty(true);
            }}
            required
          />
        </div>

        <MobileAccountSelect
          label="Pay From Bank Account"
          accounts={activeAccounts}
          value={sourceAccountId}
          currency={currency}
          onChange={(id) => {
            setSourceAccountId(id);
            setIsDirty(true);
          }}
        />

        <div>
          <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
            Reference / Notes (Optional)
          </label>
          <input
            type="text"
            value={notes}
            onChange={(e) => {
              setNotes(e.target.value);
              setIsDirty(true);
            }}
            placeholder="e.g. UPI or NetBanking reference"
            className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white placeholder-slate-500"
          />
        </div>

        <button
          type="submit"
          disabled={submitting || eligibleCards.length === 0 || activeAccounts.length === 0}
          className="w-full py-3.5 rounded-2xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
        >
          {submitting ? 'Settling Bill...' : 'Confirm Bill Payment'}
        </button>
      </form>
    </MobileBottomSheet>
  );
};

interface CreditCardDetailSheetProps {
  card: ICreditCard | null;
  onClose: () => void;
  onEdit: (card: ICreditCard) => void;
  onPayBill: (card: ICreditCard) => void;
  onSelectTransaction: (tx: ITransaction) => void;
}

export const CreditCardDetailSheet: React.FC<CreditCardDetailSheetProps> = ({
  card: cardProp,
  onClose,
  onEdit,
  onPayBill,
  onSelectTransaction,
}) => {
  const { user } = useMobileAuth();
  const { profile, accounts, creditCards, transactions, refreshAll } = useMobileFinancial();
  const { showDecimals } = useMobilePreferences();

  const card = useMemo(
    () => (cardProp ? creditCards.find((c) => c.id === cardProp.id) ?? cardProp : null),
    [creditCards, cardProp]
  );

  const [limitMode, setLimitMode] = useState(false);
  const [newLimitRupees, setNewLimitRupees] = useState('');
  const [confirmToggleOpen, setConfirmToggleOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLimitMode(false);
    setConfirmToggleOpen(false);
    setError(null);
    if (card) {
      setNewLimitRupees((card.creditLimitInPaise / 100).toString());
    }
  }, [cardProp?.id, card?.creditLimitInPaise]);

  const cardTransactions = useMemo(() => {
    if (!card) return [];
    return transactions.filter(
      (t) =>
        isActiveTransaction(t) &&
        t.creditCardId === card.id &&
        t.type !== 'credit_card_payment'
    );
  }, [card, transactions]);

  const billPayments = useMemo(() => {
    if (!card) return [];
    return transactions.filter(
      (t) =>
        isActiveTransaction(t) &&
        t.creditCardId === card.id &&
        t.type === 'credit_card_payment'
    );
  }, [card, transactions]);

  if (!card) return null;

  const currency = profile?.currency || user?.currency || 'INR';
  const isActive = isCreditCardActive(card);
  const utilPct =
    card.creditLimitInPaise > 0
      ? Math.min(100, Math.round((card.outstandingBalanceInPaise / card.creditLimitInPaise) * 100))
      : 0;

  const handleSaveLimit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError(null);
    const num = parseFloat(newLimitRupees);
    if (isNaN(num) || num <= 0) {
      setError('Credit limit must be greater than zero.');
      return;
    }
    const paise = Math.round(num * 100);
    if (paise < card.outstandingBalanceInPaise) {
      setError(
        `Credit limit cannot be below current outstanding (${formatCurrencyFromPaise(
          card.outstandingBalanceInPaise,
          currency
        )}).`
      );
      return;
    }

    try {
      setBusy(true);
      await mobileFinancialService.updateCreditCardLimit(card.id, paise);
      await refreshAll({ force: true });
      setLimitMode(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update credit limit.');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleCard = async () => {
    if (busy) return;

    try {
      setBusy(true);
      if (isActive) {
        await mobileFinancialService.closeCreditCard(card.id);
      } else {
        await mobileFinancialService.reopenCreditCard(card.id);
      }
      await refreshAll({ force: true });
      setConfirmToggleOpen(false);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update card status.');
      setConfirmToggleOpen(false);
    } finally {
      setBusy(false);
    }
  };

  const reminderDay = profile?.reminderDayOfMonth || user?.reminderDayOfMonth || 25;

  return (
    <>
      <MobileBottomSheet
        isOpen={Boolean(card)}
        title={card.cardNickname || card.cardName}
        subtitle={`${card.bankName} · •••• ${card.lastFourDigits}`}
        icon={
          <div className="w-9 h-9 rounded-xl bg-amber-500/15 text-amber-400 flex items-center justify-center">
            <CreditCard className="w-4 h-4" />
          </div>
        }
        onClose={onClose}
      >
        {error && (
          <MobileFeedbackBanner type="error" message={error} onDismiss={() => setError(null)} />
        )}

        <div className="rounded-3xl bg-slate-900/90 border border-slate-800 p-4 space-y-3">
          <div className="grid grid-cols-3 gap-2 text-xs">
            <div>
              <span className="text-[10px] text-slate-400">Outstanding</span>
              <p className="font-mono font-bold text-sm text-rose-400 mt-0.5">
                {formatCurrencyFromPaise(card.outstandingBalanceInPaise, currency, showDecimals)}
              </p>
            </div>
            <div>
              <span className="text-[10px] text-slate-400">Available</span>
              <p className="font-mono font-bold text-sm text-emerald-400 mt-0.5">
                {formatCurrencyFromPaise(card.availableCreditInPaise, currency, showDecimals)}
              </p>
            </div>
            <div className="text-right">
              <span className="text-[10px] text-slate-400">Limit</span>
              <p className="font-mono font-bold text-sm text-white mt-0.5">
                {formatCurrencyFromPaise(card.creditLimitInPaise, currency, showDecimals)}
              </p>
            </div>
          </div>

          <div className="space-y-1">
            <div className="flex justify-between text-[11px] text-slate-400">
              <span>Utilization</span>
              <span className="font-mono text-white">{utilPct}%</span>
            </div>
            <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
              <div
                className={`h-full rounded-full ${
                  utilPct > 30 ? 'bg-amber-500' : 'bg-indigo-500'
                }`}
                style={{ width: `${utilPct}%` }}
              />
            </div>
          </div>

          <div className="pt-2 border-t border-slate-800/80 text-[11px] text-slate-400 space-y-1">
            <div>
              Cycle: {card.billingCycle} · Statement: {card.statementDay}th · Due: {card.dueDay}th
            </div>
            <div className="flex items-center gap-1.5 text-amber-300">
              <Bell className="w-3 h-3" />
              <span>
                Due-date reminder scheduled monthly on the {reminderDay}th
              </span>
            </div>
          </div>
        </div>

        {limitMode && (
          <form
            onSubmit={handleSaveLimit}
            className="rounded-2xl bg-slate-900 border border-indigo-500/40 p-3.5 space-y-3"
          >
            <MobileCurrencyInput
              label="New Credit Limit"
              value={newLimitRupees}
              onChange={setNewLimitRupees}
              required
            />
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={busy}
                className="flex-1 py-2 rounded-xl bg-indigo-600 text-white text-xs font-semibold cursor-pointer"
              >
                {busy ? 'Updating...' : 'Save Limit'}
              </button>
              <button
                type="button"
                onClick={() => setLimitMode(false)}
                className="px-4 py-2 rounded-xl bg-slate-800 text-slate-300 text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => {
              onClose();
              onPayBill(card);
            }}
            className="py-2.5 rounded-2xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer"
          >
            Pay Bill
          </button>
          <button
            type="button"
            onClick={() => setLimitMode((v) => !v)}
            className="py-2.5 rounded-2xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Sliders className="w-3.5 h-3.5" />
            <span>Adjust Limit</span>
          </button>
          <button
            type="button"
            onClick={() => {
              onClose();
              onEdit(card);
            }}
            className="py-2.5 rounded-2xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Edit2 className="w-3.5 h-3.5" />
            <span>Edit Card</span>
          </button>
          <button
            type="button"
            onClick={() => setConfirmToggleOpen(true)}
            className={`py-2.5 rounded-2xl text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${
              isActive
                ? 'bg-rose-600/90 hover:bg-rose-500 text-white'
                : 'bg-sky-600 hover:bg-sky-500 text-white'
            }`}
          >
            {isActive ? (
              <>
                <Trash2 className="w-3.5 h-3.5" />
                <span>Close Card</span>
              </>
            ) : (
              <>
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reopen Card</span>
              </>
            )}
          </button>
        </div>

        <div className="space-y-2.5 pt-1">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Bill Payment History ({billPayments.length})
          </h3>
          {billPayments.length === 0 ? (
            <p className="text-xs text-slate-500">No bill settlements recorded yet.</p>
          ) : (
            <div className="space-y-2">
              {billPayments.slice(0, 8).map((tx) => (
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

        <div className="space-y-2.5 pt-1">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Card Transactions ({cardTransactions.length})
          </h3>
          {cardTransactions.length === 0 ? (
            <MobileEmptyState
              title="No card charges yet"
              description="Expenses charged to this credit card will appear here."
            />
          ) : (
            <div className="space-y-2">
              {cardTransactions.slice(0, 12).map((tx) => (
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
        title={isActive ? 'Close Credit Card?' : 'Reopen Credit Card?'}
        message={
          isActive
            ? 'Closing blocks new charges while preserving transaction history and any unpaid liability.'
            : 'Reopening reactivates this card for expenses and available limit tracking.'
        }
        confirmLabel={isActive ? 'Close Card' : 'Reopen Card'}
        tone={isActive ? 'danger' : 'primary'}
        isBusy={busy}
        onConfirm={() => void handleToggleCard()}
        onCancel={() => setConfirmToggleOpen(false)}
      />
    </>
  );
};
