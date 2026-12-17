import React, { useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  ChevronRight,
  CreditCard,
  Landmark,
  Plus,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import { useMobileAuth } from '../context/MobileAuthContext';
import { useMobileFinancial } from '../context/MobileFinancialContext';
import { useMobilePreferences } from '../context/MobilePreferencesContext';
import type { IBankAccount, ICreditCard, ITransaction } from '../types';
import {
  computeCreditCardSummary,
  computeLiquidityTotals,
} from '../utils/financialCalculations';
import {
  formatCurrencyFromPaise,
  formatMaskedCurrency,
  formatMobileTransactionDate,
} from '../utils/formatters';
import {
  MobileEmptyState,
  MobileErrorBanner,
  MobileListSkeleton,
} from '../components/MobileStateViews';
import {
  BankAccountDetailSheet,
  BankAccountFormSheet,
  CashManagementSheet,
  TransferSheet,
} from '../components/AccountFormSheets';
import {
  CreditCardDetailSheet,
  CreditCardFormSheet,
} from '../components/CreditCardSheets';

interface AccountsScreenProps {
  onOpenPayCardBill: (card?: ICreditCard | null) => void;
  onSelectTransaction: (tx: ITransaction) => void;
}

export const AccountsScreen: React.FC<AccountsScreenProps> = ({
  onOpenPayCardBill,
  onSelectTransaction,
}) => {
  const { user } = useMobileAuth();
  const {
    profile,
    accounts,
    cash,
    creditCards,
    isLoading,
    isRefreshing,
    hasLoadedOnce,
    sectionErrors,
    refreshAll,
  } = useMobileFinancial();
  const { hideBalancesByDefault, showDecimals } = useMobilePreferences();

  const currency = profile?.currency || user?.currency || 'INR';
  const fmt = (paise: number) =>
    hideBalancesByDefault
      ? formatMaskedCurrency(currency)
      : formatCurrencyFromPaise(paise, currency, showDecimals);

  const [isBankFormOpen, setIsBankFormOpen] = useState(false);
  const [editingBank, setEditingBank] = useState<IBankAccount | null>(null);
  const [selectedBank, setSelectedBank] = useState<IBankAccount | null>(null);
  const [isCashOpen, setIsCashOpen] = useState(false);
  const [isTransferOpen, setIsTransferOpen] = useState(false);

  const [isCardFormOpen, setIsCardFormOpen] = useState(false);
  const [editingCard, setEditingCard] = useState<ICreditCard | null>(null);
  const [selectedCard, setSelectedCard] = useState<ICreditCard | null>(null);

  const liquidity = useMemo(
    () => computeLiquidityTotals(accounts, cash),
    [accounts, cash]
  );

  const cardsSummary = useMemo(
    () => computeCreditCardSummary(creditCards),
    [creditCards]
  );

  const accountsError = sectionErrors.accounts || sectionErrors.cash || sectionErrors.creditCards;

  if (isLoading && !hasLoadedOnce) {
    return <MobileListSkeleton count={4} />;
  }

  return (
    <div className="space-y-5">
      {accountsError && (
        <MobileErrorBanner
          message={accountsError}
          onRetry={() => void refreshAll({ force: true })}
          isRetrying={isRefreshing}
        />
      )}

      {/* Liquidity & Liabilities Summary */}
      <div className="rounded-3xl bg-gradient-to-br from-[#141D3B] to-[#0E1529] border border-indigo-400/20 p-5 space-y-3">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-indigo-300">
            Liquidity &amp; Liabilities
          </span>
          <span className="px-2 py-0.5 rounded-full bg-white/10 text-[10px] font-mono text-slate-200">
            {currency}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <p className="text-[11px] text-slate-400">Cash + Active Banks</p>
            <p className="font-mono font-bold text-xl text-white mt-0.5">
              {sectionErrors.accounts && sectionErrors.cash ? '—' : fmt(liquidity.totalLiquidPaise)}
            </p>
          </div>
          <div>
            <p className="text-[11px] text-slate-400">Card Outstanding</p>
            <p className="font-mono font-bold text-xl text-rose-400 mt-0.5">
              {sectionErrors.creditCards ? '—' : fmt(cardsSummary.totalOutstandingPaise)}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 pt-2 border-t border-white/10 text-[11px]">
          <div>
            <span className="text-slate-400">Available Credit</span>
            <p className="font-mono font-semibold text-emerald-400 mt-0.5">
              {fmt(cardsSummary.totalAvailablePaise)}
            </p>
          </div>
          <div>
            <span className="text-slate-400">Total Card Limit</span>
            <p className="font-mono font-semibold text-slate-200 mt-0.5">
              {fmt(cardsSummary.totalLimitPaise)}
            </p>
          </div>
        </div>
      </div>

      {/* Action Bar */}
      <div className="grid grid-cols-4 gap-2">
        <button
          type="button"
          onClick={() => {
            setEditingBank(null);
            setIsBankFormOpen(true);
          }}
          className="rounded-2xl bg-[#111827]/90 border border-slate-800/80 py-2.5 px-2 flex flex-col items-center gap-1.5 text-[11px] font-semibold text-slate-200 hover:border-indigo-500/40 cursor-pointer"
        >
          <Plus className="w-4 h-4 text-sky-400" />
          <span>Add Bank</span>
        </button>

        <button
          type="button"
          onClick={() => setIsCashOpen(true)}
          className="rounded-2xl bg-[#111827]/90 border border-slate-800/80 py-2.5 px-2 flex flex-col items-center gap-1.5 text-[11px] font-semibold text-slate-200 hover:border-indigo-500/40 cursor-pointer"
        >
          <Wallet className="w-4 h-4 text-emerald-400" />
          <span>Cash</span>
        </button>

        <button
          type="button"
          onClick={() => setIsTransferOpen(true)}
          className="rounded-2xl bg-[#111827]/90 border border-slate-800/80 py-2.5 px-2 flex flex-col items-center gap-1.5 text-[11px] font-semibold text-slate-200 hover:border-indigo-500/40 cursor-pointer"
        >
          <ArrowLeftRight className="w-4 h-4 text-indigo-400" />
          <span>Transfer</span>
        </button>

        <button
          type="button"
          onClick={() => onOpenPayCardBill(null)}
          className="rounded-2xl bg-[#111827]/90 border border-slate-800/80 py-2.5 px-2 flex flex-col items-center gap-1.5 text-[11px] font-semibold text-slate-200 hover:border-indigo-500/40 cursor-pointer"
        >
          <ShieldCheck className="w-4 h-4 text-amber-400" />
          <span>Pay Bill</span>
        </button>
      </div>

      {/* Bank Accounts & Cash */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between px-0.5">
          <h2 className="font-display font-semibold text-xs uppercase tracking-wider text-slate-400">
            Bank Accounts &amp; Cash
          </h2>
          <span className="text-[11px] text-slate-500">
            {liquidity.activeAccounts.length} active · Tap to manage
          </span>
        </div>

        {liquidity.activeAccounts.length === 0 && !cash && liquidity.closedAccounts.length === 0 ? (
          <MobileEmptyState
            icon={Landmark}
            title="No bank or cash accounts"
            description="Tap Add Bank above to register your bank accounts."
            actionLabel="Add Bank Account"
            onAction={() => {
              setEditingBank(null);
              setIsBankFormOpen(true);
            }}
          />
        ) : (
          <div className="space-y-2.5">
            {liquidity.activeAccounts.map((acc) => (
              <button
                key={acc.id}
                type="button"
                onClick={() => setSelectedBank(acc)}
                className="w-full text-left rounded-2xl bg-[#111827]/90 border border-slate-800/80 hover:border-indigo-500/40 p-4 flex items-center justify-between gap-3 cursor-pointer transition-colors"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-2xl bg-sky-500/15 text-sky-400 flex items-center justify-center shrink-0">
                    <Landmark className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <p className="text-xs font-semibold text-white truncate">
                        {acc.accountNickname || acc.bankName}
                      </p>
                      <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-[10px] font-medium text-emerald-300">
                        {acc.accountType}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-400 truncate mt-0.5">
                      {acc.bankName} · {acc.accountNumberMasked}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <div className="text-right">
                    <div className="font-mono font-bold text-sm text-white">
                      {fmt(acc.balanceInPaise)}
                    </div>
                    <span className="text-[10px] font-mono text-slate-500">{currency}</span>
                  </div>
                  <ChevronRight className="w-4 h-4 text-slate-500" />
                </div>
              </button>
            ))}

            {cash && (
              <button
                type="button"
                onClick={() => setIsCashOpen(true)}
                className="w-full text-left rounded-2xl bg-[#111827]/90 border border-slate-800/80 hover:border-emerald-500/40 p-4 flex items-center justify-between gap-3 cursor-pointer transition-colors"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-2xl bg-emerald-500/15 text-emerald-400 flex items-center justify-center shrink-0">
                    <Wallet className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <p className="text-xs font-semibold text-white truncate">Cash Wallet</p>
                      <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-[10px] font-medium text-emerald-300">
                        Cash
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-400 truncate mt-0.5">
                      {cash.notes || 'Physical cash on hand'} · Updated{' '}
                      {formatMobileTransactionDate(cash.updatedAt)}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <div className="text-right">
                    <div className="font-mono font-bold text-sm text-emerald-400">
                      {fmt(cash.balanceInPaise)}
                    </div>
                    <span className="text-[10px] font-mono text-slate-500">{currency}</span>
                  </div>
                  <ChevronRight className="w-4 h-4 text-slate-500" />
                </div>
              </button>
            )}

            {liquidity.closedAccounts.map((acc) => (
              <button
                key={acc.id}
                type="button"
                onClick={() => setSelectedBank(acc)}
                className="w-full text-left rounded-2xl bg-[#111827]/60 border border-slate-800/60 p-4 flex items-center justify-between gap-3 opacity-70 cursor-pointer"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-2xl bg-slate-800 text-slate-400 flex items-center justify-center shrink-0">
                    <Landmark className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <p className="text-xs font-semibold text-slate-300 truncate">
                        {acc.accountNickname || acc.bankName}
                      </p>
                      <span className="px-1.5 py-0.5 rounded bg-slate-800 text-[10px] font-medium text-slate-400">
                        Closed
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 truncate mt-0.5">
                      {acc.bankName} · {acc.accountType} · {acc.accountNumberMasked}
                    </p>
                  </div>
                </div>
                <div className="font-mono font-bold text-sm text-slate-400 shrink-0">
                  {fmt(acc.balanceInPaise)}
                </div>
              </button>
            ))}
          </div>
        )}
      </section>

      {/* Credit Cards */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between px-0.5">
          <h2 className="font-display font-semibold text-xs uppercase tracking-wider text-slate-400">
            Credit Cards ({cardsSummary.activeCards.length} active)
          </h2>
          <button
            type="button"
            onClick={() => {
              setEditingCard(null);
              setIsCardFormOpen(true);
            }}
            className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-400 hover:text-indigo-300 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Card</span>
          </button>
        </div>

        {creditCards.length === 0 ? (
          <MobileEmptyState
            icon={CreditCard}
            title="No credit cards linked"
            description="Register a credit card to track limits, billing cycles, due dates, and bill payments."
            actionLabel="Add Credit Card"
            onAction={() => {
              setEditingCard(null);
              setIsCardFormOpen(true);
            }}
          />
        ) : (
          <div className="space-y-3">
            {creditCards.map((card) => {
              const isClosed = card.isActive === false || card.status === 'Closed';
              const limit = Math.max(0, Number(card.creditLimitInPaise) || 0);
              const outstanding = Math.max(0, Number(card.outstandingBalanceInPaise) || 0);
              const available = Math.max(0, Number(card.availableCreditInPaise) || 0);
              const utilPct = limit > 0 ? Math.min(100, Math.round((outstanding / limit) * 100)) : 0;

              return (
                <button
                  key={card.id}
                  type="button"
                  onClick={() => setSelectedCard(card)}
                  className={`w-full text-left rounded-3xl bg-[#111827]/90 border border-slate-800/80 hover:border-amber-500/40 p-4 space-y-3 cursor-pointer transition-colors ${
                    isClosed ? 'opacity-70' : ''
                  }`}
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-10 h-10 rounded-2xl bg-amber-500/15 text-amber-400 flex items-center justify-center shrink-0">
                        <CreditCard className="w-5 h-5" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <p className="text-xs font-semibold text-white truncate">
                            {card.cardNickname || card.cardName}
                          </p>
                          {isClosed && (
                            <span className="px-1.5 py-0.5 rounded bg-slate-800 text-[10px] text-slate-400">
                              Closed
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-400 truncate mt-0.5">
                          {card.bankName} · •••• {card.lastFourDigits} · Due {card.dueDay}th
                        </p>
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <p className="font-mono font-bold text-sm text-rose-400">
                        {fmt(outstanding)}
                      </p>
                      <p className="text-[10px] text-slate-500">Outstanding</p>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-[11px] rounded-2xl bg-slate-950/60 border border-slate-800/70 px-3 py-2">
                    <div>
                      <span className="text-slate-500">Available Credit</span>
                      <p className="font-mono font-semibold text-emerald-400 mt-0.5">
                        {fmt(available)}
                      </p>
                    </div>
                    <div className="text-right">
                      <span className="text-slate-500">Credit Limit</span>
                      <p className="font-mono font-semibold text-slate-200 mt-0.5">
                        {fmt(limit)}
                      </p>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px] text-slate-400">
                      <span>Credit Utilization</span>
                      <span className="font-mono text-slate-200">{utilPct}%</span>
                    </div>
                    <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
                      <div
                        className={`h-full rounded-full ${
                          utilPct > 30
                            ? 'bg-gradient-to-r from-amber-400 to-rose-400'
                            : 'bg-indigo-500'
                        }`}
                        style={{ width: `${utilPct}%` }}
                      />
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      <BankAccountFormSheet
        isOpen={isBankFormOpen}
        editingAccount={editingBank}
        onClose={() => {
          setIsBankFormOpen(false);
          setEditingBank(null);
        }}
      />

      <BankAccountDetailSheet
        account={selectedBank}
        onClose={() => setSelectedBank(null)}
        onEdit={(acc) => {
          setEditingBank(acc);
          setIsBankFormOpen(true);
        }}
        onSelectTransaction={onSelectTransaction}
      />

      <CashManagementSheet
        isOpen={isCashOpen}
        onClose={() => setIsCashOpen(false)}
      />

      <TransferSheet
        isOpen={isTransferOpen}
        onClose={() => setIsTransferOpen(false)}
      />

      <CreditCardFormSheet
        isOpen={isCardFormOpen}
        editingCard={editingCard}
        onClose={() => {
          setIsCardFormOpen(false);
          setEditingCard(null);
        }}
      />

      <CreditCardDetailSheet
        card={selectedCard}
        onClose={() => setSelectedCard(null)}
        onEdit={(card) => {
          setEditingCard(card);
          setIsCardFormOpen(true);
        }}
        onPayBill={(card) => onOpenPayCardBill(card)}
        onSelectTransaction={onSelectTransaction}
      />
    </div>
  );
};
