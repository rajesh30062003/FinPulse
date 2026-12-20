import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CreditCard, Landmark, Wallet, X, AlertCircle, CheckCircle2 } from 'lucide-react';
import type { IBankAccount, ICreditCard, IInvestment } from '../../types';
import { api, formatINR } from '../../services/api';
import { getCurrentMonthYear, getLocalDateString, toNoonUtcIso } from '../../utils/dateUtils';
import { buildClientInvestmentSchedule } from '../../utils/investmentSip';
import { InvestmentStatusBadge } from './InvestmentStatusBadge';

interface InvestmentPayNowModalProps {
  investment: IInvestment | null;
  initialPeriodKey?: string;
  initialDueDate?: string;
  accounts: IBankAccount[];
  creditCards: ICreditCard[];
  onClose: () => void;
  onSuccess: (message: string) => Promise<void> | void;
}

export const InvestmentPayNowModal: React.FC<InvestmentPayNowModalProps> = ({
  investment,
  initialPeriodKey,
  initialDueDate,
  accounts,
  creditCards,
  onClose,
  onSuccess,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const activeAccounts = useMemo(
    () => accounts.filter((a) => a.isActive !== false && a.status !== 'Closed'),
    [accounts]
  );
  const activeCards = useMemo(
    () => creditCards.filter((c) => c.isActive !== false && c.status !== 'Closed'),
    [creditCards]
  );

  const [periodKey, setPeriodKey] = useState(getCurrentMonthYear());
  const [amountRupees, setAmountRupees] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<'Bank Account' | 'Credit Card' | 'Cash'>('Bank Account');
  const [sourceAccountId, setSourceAccountId] = useState('');
  const [creditCardId, setCreditCardId] = useState('');
  const [paymentDate, setPaymentDate] = useState(getLocalDateString());
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [allowDuplicatePeriod, setAllowDuplicatePeriod] = useState(false);
  const [updateDefaultMethod, setUpdateDefaultMethod] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const scheduleInfo = useMemo(() => {
    if (!investment) return null;
    return buildClientInvestmentSchedule(investment);
  }, [investment]);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (investment) {
      if (!dlg.open) dlg.showModal();
    } else if (dlg.open) {
      dlg.close();
    }
  }, [investment]);

  useEffect(() => {
    if (!investment) return;
    const computed = buildClientInvestmentSchedule(investment);
    const defaultPeriod =
      initialPeriodKey ||
      computed.summary.nextPeriodKey ||
      getCurrentMonthYear();
    setPeriodKey(defaultPeriod);

    const amtPaise =
      investment.contributionAmountInPaise ||
      investment.investedAmountInPaise ||
      0;
    setAmountRupees(amtPaise > 0 ? (amtPaise / 100).toString() : '');

    const defMethod = investment.defaultPaymentMethod || 'Bank Account';
    setPaymentMethod(defMethod);
    setSourceAccountId(
      investment.defaultSourceAccountId && activeAccounts.some((a) => a.id === investment.defaultSourceAccountId)
        ? investment.defaultSourceAccountId
        : activeAccounts[0]?.id || ''
    );
    setCreditCardId(
      investment.defaultCreditCardId && activeCards.some((c) => c.id === investment.defaultCreditCardId)
        ? investment.defaultCreditCardId
        : activeCards[0]?.id || ''
    );
    setPaymentDate(getLocalDateString());
    setReference('');
    setNotes('');
    setAllowDuplicatePeriod(false);
    setUpdateDefaultMethod(false);
    setIdempotencyKey(`sip-pay-${investment.id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    setError(null);
  }, [investment, initialPeriodKey, activeAccounts, activeCards]);

  if (!investment || !scheduleInfo) {
    return <dialog ref={dialogRef} className="hidden" />;
  }

  const selectedSlot = scheduleInfo.schedule.find(
    (s) => s.periodKey === periodKey && !s.isHistoricalExtra
  );
  const isPeriodAlreadyPaid = Boolean(
    selectedSlot?.status === 'Paid' ||
      investment.contributions?.some(
        (c) => c.periodKey === periodKey && c.status === 'Paid' && !c.isExtraContribution
      )
  );

  const quickPeriodPills = scheduleInfo.schedule
    .filter((s) => !s.isHistoricalExtra && (s.status === 'Overdue' || s.status === 'Due' || s.status === 'Deferred' || s.status === 'Upcoming'))
    .slice(0, 4);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError(null);

    const parsedRupees = parseFloat(amountRupees);
    if (isNaN(parsedRupees) || parsedRupees <= 0) {
      setError('Please enter a valid positive contribution amount.');
      return;
    }
    const amountInPaise = Math.round(parsedRupees * 100);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(periodKey.trim())) {
      setError('Please select a valid contribution month/year (YYYY-MM).');
      return;
    }
    if (paymentMethod === 'Bank Account' && (!sourceAccountId || !activeAccounts.some((a) => a.id === sourceAccountId))) {
      setError('Please select an active bank account.');
      return;
    }
    if (paymentMethod === 'Credit Card' && (!creditCardId || !activeCards.some((c) => c.id === creditCardId))) {
      setError('Please select an active credit card.');
      return;
    }
    if (isPeriodAlreadyPaid && !allowDuplicatePeriod) {
      setError(`Contribution for ${periodKey} is already Paid. Check "Record as separate extra contribution" to add another payment for this month.`);
      return;
    }

    try {
      setBusy(true);
      await api.payInvestment(investment.id, {
        periodKey: periodKey.trim(),
        dueDate: initialDueDate || selectedSlot?.dueDate,
        amountInPaise,
        paymentMethod,
        sourceAccountId: paymentMethod === 'Bank Account' ? sourceAccountId : undefined,
        creditCardId: paymentMethod === 'Credit Card' ? creditCardId : undefined,
        paymentDate: toNoonUtcIso(paymentDate),
        reference: reference.trim() || undefined,
        notes: notes.trim() || undefined,
        allowDuplicatePeriod,
        updateDefaultPaymentMethod: updateDefaultMethod,
        idempotencyKey,
      });
      await onSuccess(
        `Contribution of ${formatINR(amountInPaise)} recorded for "${investment.name}" (${periodKey}) via ${paymentMethod}.`
      );
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to record contribution.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="pay-now-modal-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
      className="m-auto w-full max-w-lg rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl p-0 text-slate-900 dark:text-slate-100 max-h-[92vh] overflow-y-auto"
    >
      <div className="p-6 space-y-4">
        <div className="flex items-start justify-between gap-3 pb-3 border-b border-slate-100 dark:border-slate-800">
          <div>
            <h1 id="pay-now-modal-title" className="text-base font-bold text-slate-900 dark:text-white">
              Pay Investment Contribution
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {investment.name} · {investment.type}
            </p>
          </div>
          <button
            type="button"
            onClick={() => !busy && onClose()}
            aria-label="Close payment modal"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {error && (
          <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-300 text-xs flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4 text-xs">
          {/* Quick Period Selector */}
          {quickPeriodPills.length > 0 && (
            <div className="space-y-1.5">
              <span className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                Quick Select Scheduled Period
              </span>
              <div className="flex flex-wrap gap-1.5">
                {quickPeriodPills.map((slot) => (
                  <button
                    key={slot.periodKey}
                    type="button"
                    onClick={() => {
                      setPeriodKey(slot.periodKey);
                      setError(null);
                    }}
                    className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-medium flex items-center gap-1.5 cursor-pointer transition-colors ${
                      periodKey === slot.periodKey
                        ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
                        : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    <span className="font-mono">{slot.periodKey}</span>
                    <InvestmentStatusBadge status={slot.status} />
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Month/Year, Amount, Payment Date */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label htmlFor="sip-period-month" className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">
                Contribution Month
              </label>
              <input
                id="sip-period-month"
                type="month"
                required
                value={periodKey}
                onChange={(e) => {
                  setPeriodKey(e.target.value);
                  setError(null);
                }}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono text-slate-900 dark:text-white"
              />
            </div>

            <div>
              <label htmlFor="sip-pay-amount" className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">
                Amount (₹)
              </label>
              <input
                id="sip-pay-amount"
                type="number"
                step="0.01"
                required
                autoFocus
                value={amountRupees}
                onChange={(e) => setAmountRupees(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono text-slate-900 dark:text-white"
              />
            </div>

            <div>
              <label htmlFor="sip-pay-date" className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">
                Transaction Date
              </label>
              <input
                id="sip-pay-date"
                type="date"
                required
                value={paymentDate}
                onChange={(e) => setPaymentDate(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
              />
            </div>
          </div>

          {isPeriodAlreadyPaid && (
            <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 space-y-2">
              <div className="flex items-center gap-2 text-amber-800 dark:text-amber-300 font-semibold">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{periodKey} already has a recorded payment.</span>
              </div>
              <label className="flex items-center gap-2 text-[11px] text-amber-700 dark:text-amber-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={allowDuplicatePeriod}
                  onChange={(e) => {
                    setAllowDuplicatePeriod(e.target.checked);
                    setError(null);
                  }}
                  className="rounded border-amber-400"
                />
                <span>Record this as a separate extra contribution for {periodKey}</span>
              </label>
            </div>
          )}

          {/* Payment Method Selector */}
          <div>
            <span className="block font-semibold mb-1.5 text-slate-700 dark:text-slate-300">
              Payment Method
            </span>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: 'Bank Account', label: 'Bank Account', Icon: Landmark },
                  { id: 'Credit Card', label: 'Credit Card', Icon: CreditCard },
                  { id: 'Cash', label: 'Cash', Icon: Wallet },
                ] as const
              ).map(({ id, label, Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    setPaymentMethod(id);
                    setError(null);
                  }}
                  className={`py-2 px-2.5 rounded-lg border text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                    paymentMethod === id
                      ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
                      : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{label}</span>
                </button>
              ))}
            </div>
          </div>

          {paymentMethod === 'Bank Account' && (
            <div>
              <label htmlFor="sip-bank-select" className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">
                Paying Bank Account
              </label>
              {activeAccounts.length === 0 ? (
                <div className="p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-300">
                  No active bank accounts available.
                </div>
              ) : (
                <select
                  id="sip-bank-select"
                  value={sourceAccountId}
                  onChange={(e) => setSourceAccountId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
                >
                  {activeAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.bankName} - {a.accountNickname} ({formatINR(a.balanceInPaise)})
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}

          {paymentMethod === 'Credit Card' && (
            <div>
              <label htmlFor="sip-card-select" className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">
                Select Credit Card
              </label>
              {activeCards.length === 0 ? (
                <div className="p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-300">
                  No active credit cards registered. Register a card in Credit Cards first.
                </div>
              ) : (
                <>
                  <select
                    id="sip-card-select"
                    value={creditCardId}
                    onChange={(e) => setCreditCardId(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
                  >
                    {activeCards.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.cardName} (•••• {c.lastFourDigits}) · Avail: {formatINR(c.availableCreditInPaise)}
                      </option>
                    ))}
                  </select>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                    Updates card outstanding liability accurately and records as an investment allocation (not an ordinary monthly expense).
                  </p>
                </>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="sip-ref" className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">
                Reference / UTR / Folio (Optional)
              </label>
              <input
                id="sip-ref"
                type="text"
                placeholder="e.g. UTR-982341 or Folio"
                value={reference}
                onChange={(e) => setReference(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
              />
            </div>
            <div>
              <label htmlFor="sip-pay-notes" className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">
                Notes (Optional)
              </label>
              <input
                id="sip-pay-notes"
                type="text"
                placeholder="e.g. Monthly SIP installment"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
              />
            </div>
          </div>

          <label className="flex items-center gap-2 text-[11px] text-slate-600 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={updateDefaultMethod}
              onChange={(e) => setUpdateDefaultMethod(e.target.checked)}
              className="rounded border-slate-400"
            />
            <span>Set as default payment method for future contributions (preserves past history)</span>
          </label>

          <div className="flex gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              onClick={() => !busy && onClose()}
              disabled={busy}
              className="flex-1 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="flex-1 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white font-semibold cursor-pointer"
            >
              {busy ? 'Recording Payment...' : 'Confirm & Record Payment'}
            </button>
          </div>
        </form>
      </div>
    </dialog>
  );
};
