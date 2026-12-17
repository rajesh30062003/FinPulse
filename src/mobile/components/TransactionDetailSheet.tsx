import React, { useEffect, useState } from 'react';
import { Edit2, Trash2 } from 'lucide-react';
import { useMobileAuth } from '../context/MobileAuthContext';
import { useMobileFinancial } from '../context/MobileFinancialContext';
import { useMobilePreferences } from '../context/MobilePreferencesContext';
import { mobileFinancialService } from '../services/mobileFinancialService';
import type { ITransaction } from '../types';
import {
  isTransferTransaction,
  resolveTransactionAccountLabel,
} from '../utils/financialCalculations';
import {
  formatCurrencyFromPaise,
  formatMobileTransactionDate,
} from '../utils/formatters';
import {
  MobileBottomSheet,
  MobileConfirmDialog,
  MobileFeedbackBanner,
} from './MobileFormFields';

interface TransactionDetailSheetProps {
  transaction: ITransaction | null;
  onClose: () => void;
  onEdit: (tx: ITransaction) => void;
}

export function canEditMobileTransaction(tx: ITransaction): boolean {
  return (
    tx.type === 'income' ||
    tx.type === 'expense' ||
    tx.type === 'credit_card_expense' ||
    tx.type === 'transfer' ||
    tx.type === 'cash_deposit' ||
    tx.type === 'investment_deposit'
  );
}

export const TransactionDetailSheet: React.FC<TransactionDetailSheetProps> = ({
  transaction,
  onClose,
  onEdit,
}) => {
  const { user } = useMobileAuth();
  const { profile, accounts, creditCards, refreshAll } = useMobileFinancial();
  const { showDecimals } = useMobilePreferences();

  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setConfirmDeleteOpen(false);
    setError(null);
    setDeleting(false);
  }, [transaction?.id]);

  if (!transaction) {
    return null;
  }

  const currency = profile?.currency || user?.currency || 'INR';
  const isPositive = transaction.type === 'income' || transaction.type === 'fd_withdrawal';
  const isTransfer = isTransferTransaction(transaction);
  const accountLabel = resolveTransactionAccountLabel(transaction, accounts, creditCards);
  const editable = canEditMobileTransaction(transaction);

  const handleDelete = async () => {
    if (deleting) return;
    try {
      setDeleting(true);
      setError(null);
      await mobileFinancialService.deleteTransaction(transaction.id);
      await refreshAll({ force: true });
      setConfirmDeleteOpen(false);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete transaction.');
      setConfirmDeleteOpen(false);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <>
      <MobileBottomSheet
        isOpen={Boolean(transaction)}
        title="Transaction Details"
        subtitle={formatMobileTransactionDate(transaction.date)}
        onClose={onClose}
      >
        {error && <MobileFeedbackBanner type="error" message={error} onDismiss={() => setError(null)} />}

        <div className="rounded-3xl bg-slate-900/90 border border-slate-800 p-4 text-center space-y-1.5">
          <span className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
            {transaction.type.replace(/_/g, ' ')}
          </span>
          <div
            className={`font-mono font-extrabold text-2xl ${
              isPositive ? 'text-emerald-400' : 'text-white'
            }`}
          >
            {isPositive ? '+' : isTransfer ? '' : '-'}
            {formatCurrencyFromPaise(transaction.amountInPaise, currency, showDecimals)}
          </div>
          <p className="text-xs font-medium text-slate-200">{transaction.description}</p>
        </div>

        <div className="rounded-3xl bg-slate-900/70 border border-slate-800/80 divide-y divide-slate-800/80 text-xs">
          <div className="px-4 py-3 flex items-center justify-between gap-2">
            <span className="text-slate-400">Category</span>
            <span className="font-semibold text-white text-right">
              {transaction.mainCategory} · {transaction.subCategory}
            </span>
          </div>
          <div className="px-4 py-3 flex items-center justify-between gap-2">
            <span className="text-slate-400">Payment Method</span>
            <span className="font-medium text-slate-200">{transaction.paymentMethod}</span>
          </div>
          <div className="px-4 py-3 flex items-center justify-between gap-2">
            <span className="text-slate-400">Account / Card</span>
            <span className="font-medium text-slate-200 text-right">{accountLabel}</span>
          </div>
          <div className="px-4 py-3 flex items-center justify-between gap-2">
            <span className="text-slate-400">Date</span>
            <span className="font-mono text-slate-200">
              {formatMobileTransactionDate(transaction.date)}
            </span>
          </div>
          <div className="px-4 py-3 flex items-center justify-between gap-2">
            <span className="text-slate-400">Status</span>
            <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 text-[10px] font-semibold">
              {transaction.status}
            </span>
          </div>
          {transaction.notes && (
            <div className="px-4 py-3 space-y-1">
              <span className="text-slate-400 block">Notes</span>
              <p className="text-slate-200 leading-relaxed">{transaction.notes}</p>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2.5 pt-1">
          {editable && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onEdit(transaction);
              }}
              className="flex-1 py-3 rounded-2xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Edit2 className="w-3.5 h-3.5" />
              <span>Edit</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setConfirmDeleteOpen(true)}
            className="flex-1 py-3 rounded-2xl bg-rose-600/90 hover:bg-rose-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Delete</span>
          </button>
        </div>
      </MobileBottomSheet>

      <MobileConfirmDialog
        isOpen={confirmDeleteOpen}
        title="Delete Transaction?"
        message="This will atomically reverse the transaction's balance and budget impact across your accounts."
        confirmLabel="Reverse & Delete"
        tone="danger"
        isBusy={deleting}
        onConfirm={() => void handleDelete()}
        onCancel={() => setConfirmDeleteOpen(false)}
      />
    </>
  );
};
