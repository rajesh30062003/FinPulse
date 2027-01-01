import React from 'react';
import {
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpRight,
  CreditCard,
  TrendingUp,
} from 'lucide-react';
import type { IBankAccount, ICreditCard, ITransaction } from '../types';
import {
  isInvestmentDepositTransaction,
  isOrdinaryExpenseTransaction,
  isTransferTransaction,
  resolveTransactionAccountLabel,
} from '../utils/financialCalculations';
import {
  formatCurrencyFromPaise,
  formatMaskedCurrency,
  formatMobileTransactionDate,
} from '../utils/formatters';

interface TransactionCardProps {
  tx: ITransaction;
  accounts: IBankAccount[];
  creditCards: ICreditCard[];
  currency: string;
  showDecimals?: boolean;
  hideAmount?: boolean;
  onSelect?: (tx: ITransaction) => void;
}

export const TransactionCard: React.FC<TransactionCardProps> = ({
  tx,
  accounts,
  creditCards,
  currency,
  showDecimals = false,
  hideAmount = false,
  onSelect,
}) => {
  const isPositive = tx.type === 'income' || tx.type === 'fd_withdrawal';
  const isInvestment = isInvestmentDepositTransaction(tx);
  const isTransfer = isTransferTransaction(tx);
  const isOrdinaryExpense = isOrdinaryExpenseTransaction(tx);

  const accountLabel = resolveTransactionAccountLabel(tx, accounts, creditCards);
  const formattedType = tx.type.replace(/_/g, ' ');
  const amountText = hideAmount
    ? formatMaskedCurrency(currency)
    : formatCurrencyFromPaise(tx.amountInPaise, currency, showDecimals);

  const Wrapper = onSelect ? 'button' : 'div';

  return (
    <Wrapper
      {...(onSelect ? { type: 'button' as const, onClick: () => onSelect(tx) } : {})}
      className={`w-full text-left rounded-2xl bg-[#111827]/90 border border-slate-800/80 p-3.5 flex items-center justify-between gap-3 ${
        onSelect ? 'hover:border-indigo-500/40 active:scale-[0.99] transition-all cursor-pointer' : ''
      }`}
    >
      <div className="flex items-center gap-3 min-w-0">
        <div
          className={`w-10 h-10 rounded-2xl flex items-center justify-center shrink-0 ${
            isPositive
              ? 'bg-emerald-500/15 text-emerald-400'
              : isInvestment
              ? 'bg-indigo-500/15 text-indigo-400'
              : isTransfer
              ? 'bg-sky-500/15 text-sky-400'
              : isOrdinaryExpense
              ? 'bg-rose-500/15 text-rose-400'
              : 'bg-amber-500/15 text-amber-400'
          }`}
        >
          {isPositive ? (
            <ArrowDownLeft className="w-4 h-4" />
          ) : isInvestment ? (
            <TrendingUp className="w-4 h-4" />
          ) : isTransfer ? (
            <ArrowLeftRight className="w-4 h-4" />
          ) : !isOrdinaryExpense ? (
            <CreditCard className="w-4 h-4" />
          ) : (
            <ArrowUpRight className="w-4 h-4" />
          )}
        </div>

        <div className="min-w-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <p className="text-xs font-semibold text-white truncate">{tx.description}</p>
            {(tx as any).syncStatus === 'conflict' ? (
              <span className="shrink-0 px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 text-[9px] font-semibold">
                Conflict
              </span>
            ) : (tx as any).syncStatus ? (
              <span className="shrink-0 px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[9px] font-semibold">
                Pending sync
              </span>
            ) : null}
          </div>
          <p className="text-[11px] text-slate-400 truncate mt-0.5">
            {tx.mainCategory} · {tx.subCategory}
          </p>
          <p className="text-[10px] text-slate-500 truncate mt-0.5">
            <span className="capitalize text-slate-400">{formattedType}</span> · {accountLabel} ·{' '}
            {formatMobileTransactionDate(tx.date)}
          </p>
          {tx.notes && (
            <p className="text-[10px] text-slate-500 italic truncate mt-0.5">{tx.notes}</p>
          )}
        </div>
      </div>

      <div
        className={`font-mono text-xs font-bold shrink-0 ${
          isPositive ? 'text-emerald-400' : isInvestment ? 'text-indigo-300' : 'text-white'
        }`}
      >
        {isPositive ? '+' : isTransfer ? '' : '-'}
        {amountText}
      </div>
    </Wrapper>
  );
};
