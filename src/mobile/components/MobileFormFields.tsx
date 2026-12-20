import React, { useEffect, useId, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, X } from 'lucide-react';
import type { IBankAccount, ICreditCard, MainCategory } from '../types';
import { formatCurrencyFromPaise } from '../utils/formatters';
import { mobileBackCoordinator } from '../utils/backNavigation';

export const ESSENTIAL_SUBCATEGORIES = [
  'Food',
  'Clothing',
  'Travel',
  'Rent',
  'Family',
  'Gifts',
  'Mobile Recharge',
  'Internet',
  'Electricity',
  'Medical',
  'Education',
  'Groceries',
  'Household',
  'Personal Care',
  'Other',
];

export const FUN_SUBCATEGORIES = [
  'Entertainment',
  'Movies',
  'Restaurants',
  'Shopping',
  'Gaming',
  'Trips',
  'Hobbies',
  'Eating Outside',
  'Other',
];

export const INVESTMENT_SUBCATEGORIES = [
  'Fixed Deposit',
  'Recurring Deposit',
  'Mutual Funds',
  'Stocks',
  'Gold',
  'Bonds',
  'Other Investments',
  'Other',
];

export const INCOME_SOURCES = [
  'Salary',
  'Freelancing',
  'Business income',
  'Interest',
  'Bonus',
  'Gift received',
  'Other income',
];

export function getSubcategoriesForMain(mainCategory: MainCategory): string[] {
  if (mainCategory === 'Essential') return ESSENTIAL_SUBCATEGORIES;
  if (mainCategory === 'Fun') return FUN_SUBCATEGORIES;
  if (mainCategory === 'Investment') return INVESTMENT_SUBCATEGORIES;
  return ['General', 'Other'];
}

/**
 * Integrates modal/sheet closing with Android system back button (popstate) and Escape key.
 */
export function useBackCloseHandler(isOpen: boolean, onAttemptClose: () => void) {
  const overlayId = useId();
  const onAttemptCloseRef = useRef(onAttemptClose);
  onAttemptCloseRef.current = onAttemptClose;

  useEffect(() => {
    if (!isOpen) return;
    return mobileBackCoordinator.registerOverlay(overlayId, () => {
      onAttemptCloseRef.current();
    });
  }, [isOpen, overlayId]);
}

interface MobileConfirmDialogProps {
  isOpen: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'primary' | 'warning';
  isBusy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export const MobileConfirmDialog: React.FC<MobileConfirmDialogProps> = ({
  isOpen,
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'danger',
  isBusy = false,
  onConfirm,
  onCancel,
}) => {
  useBackCloseHandler(isOpen, () => {
    if (!isBusy) onCancel();
  });

  if (!isOpen) return null;

  const confirmBtnClass =
    tone === 'danger'
      ? 'bg-rose-600 hover:bg-rose-500 text-white'
      : tone === 'warning'
      ? 'bg-amber-600 hover:bg-amber-500 text-white'
      : 'bg-indigo-600 hover:bg-indigo-500 text-white';

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/75 backdrop-blur-xs fp-sheet-backdrop">
      <div
        role="alertdialog"
        aria-modal="true"
        className="w-full max-w-sm rounded-3xl bg-[#0F172A] border border-slate-700/80 p-5 shadow-2xl space-y-4 fp-sheet-panel"
      >
        <div className="space-y-1.5">
          <h3 className="font-display font-bold text-sm text-white">{title}</h3>
          <p className="text-xs text-slate-300 leading-relaxed">{message}</p>
        </div>

        <div className="flex items-center gap-2.5 pt-1">
          <button
            type="button"
            disabled={isBusy}
            onClick={onCancel}
            className="flex-1 py-2.5 rounded-2xl bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 text-xs font-semibold cursor-pointer"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={isBusy}
            onClick={onConfirm}
            className={`flex-1 py-2.5 rounded-2xl disabled:opacity-50 text-xs font-semibold cursor-pointer ${confirmBtnClass}`}
          >
            {isBusy ? 'Please wait...' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};

interface MobileBottomSheetProps {
  isOpen: boolean;
  title: string;
  subtitle?: string;
  icon?: React.ReactNode;
  isDirty?: boolean;
  onClose: () => void;
  children: React.ReactNode;
  headerAction?: React.ReactNode;
  zIndexClass?: string;
}

export const MobileBottomSheet: React.FC<MobileBottomSheetProps> = ({
  isOpen,
  title,
  subtitle,
  icon,
  isDirty = false,
  onClose,
  children,
  headerAction,
  zIndexClass = 'z-50',
}) => {
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);

  const attemptClose = () => {
    if (isDirty) {
      setConfirmDiscardOpen(true);
    } else {
      onClose();
    }
  };

  useBackCloseHandler(isOpen, attemptClose);

  useEffect(() => {
    if (!isOpen) {
      setConfirmDiscardOpen(false);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  return (
    <>
      <div
        className={`fixed inset-0 ${zIndexClass} flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-xs fp-sheet-backdrop`}
        onClick={(e) => {
          if (e.target === e.currentTarget) attemptClose();
        }}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label={title}
          className="w-full max-w-lg rounded-t-3xl sm:rounded-3xl bg-[#0F172A] border-t border-x sm:border border-slate-800 shadow-2xl overflow-hidden mobile-safe-bottom flex flex-col max-h-[90vh] fp-sheet-panel"
        >
          <div className="flex justify-center pt-3 pb-1 shrink-0">
            <div className="w-10 h-1 rounded-full bg-slate-700" />
          </div>

          <div className="px-5 py-3 flex items-center justify-between gap-2 border-b border-slate-800/80 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              {icon}
              <div className="min-w-0">
                <h2 className="font-display font-bold text-sm text-white truncate">{title}</h2>
                {subtitle && <p className="text-[11px] text-slate-400 truncate">{subtitle}</p>}
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {headerAction}
              <button
                type="button"
                onClick={attemptClose}
                aria-label={`Close ${title}`}
                className="w-10 h-10 rounded-xl bg-slate-800/80 text-slate-400 hover:text-white flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="p-4 overflow-y-auto flex-1 space-y-4">{children}</div>
        </div>
      </div>

      <MobileConfirmDialog
        isOpen={confirmDiscardOpen}
        title="Discard unsaved changes?"
        message="You have unsaved edits in this form. Closing now will discard them."
        confirmLabel="Discard"
        cancelLabel="Keep Editing"
        tone="warning"
        onConfirm={() => {
          setConfirmDiscardOpen(false);
          onClose();
        }}
        onCancel={() => setConfirmDiscardOpen(false)}
      />
    </>
  );
};

export const MobileFeedbackBanner: React.FC<{
  type: 'error' | 'success';
  message: string;
  onDismiss?: () => void;
}> = ({ type, message, onDismiss }) => (
  <div
    role={type === 'error' ? 'alert' : 'status'}
    className={`rounded-2xl p-3 border text-xs flex items-start justify-between gap-2 ${
      type === 'error'
        ? 'bg-rose-950/50 border-rose-500/40 text-rose-200'
        : 'bg-emerald-950/50 border-emerald-500/40 text-emerald-200'
    }`}
  >
    <div className="flex items-start gap-2 min-w-0">
      {type === 'error' ? (
        <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
      ) : (
        <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
      )}
      <span className="leading-relaxed">{message}</span>
    </div>
    {onDismiss && (
      <button
        type="button"
        onClick={onDismiss}
        className="text-slate-400 hover:text-white shrink-0 cursor-pointer"
        aria-label="Dismiss message"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    )}
  </div>
);

interface MobileCurrencyInputProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  required?: boolean;
  min?: string;
  step?: string;
  currencySymbol?: string;
  helperText?: string;
}

export const MobileCurrencyInput: React.FC<MobileCurrencyInputProps> = ({
  label,
  value,
  onChange,
  placeholder = '0.00',
  required = false,
  min = '0',
  step = '0.01',
  currencySymbol = '₹',
  helperText,
}) => (
  <div>
    <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">{label}</label>
    <div className="relative">
      <span className="absolute left-3.5 top-1/2 -translate-y-1/2 font-mono text-sm font-semibold text-slate-400">
        {currencySymbol}
      </span>
      <input
        type="number"
        inputMode="decimal"
        step={step}
        min={min}
        required={required}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="w-full pl-8 pr-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-sm font-mono font-semibold text-white placeholder-slate-500 focus:outline-hidden focus:border-indigo-500"
      />
    </div>
    {helperText && <p className="text-[10px] text-slate-500 mt-1">{helperText}</p>}
  </div>
);

interface MobileDateFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
}

export const MobileDateField: React.FC<MobileDateFieldProps> = ({
  label,
  value,
  onChange,
  required = false,
}) => (
  <div>
    <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">{label}</label>
    <input
      type="date"
      required={required}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs font-mono text-white focus:outline-hidden focus:border-indigo-500"
    />
  </div>
);

interface MobileAccountSelectProps {
  label: string;
  accounts: IBankAccount[];
  value: string;
  onChange: (id: string) => void;
  currency?: string;
  emptyWarning?: string;
  allowOptional?: boolean;
  optionalLabel?: string;
}

export const MobileAccountSelect: React.FC<MobileAccountSelectProps> = ({
  label,
  accounts,
  value,
  onChange,
  currency = 'INR',
  emptyWarning = 'No active bank accounts available. Add or reopen a bank account first.',
  allowOptional = false,
  optionalLabel = 'None (track without bank deduction)',
}) => (
  <div>
    <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">{label}</label>
    {accounts.length === 0 && !allowOptional ? (
      <div className="rounded-2xl bg-amber-950/40 border border-amber-500/30 px-3.5 py-2.5 text-xs text-amber-200">
        {emptyWarning}
      </div>
    ) : (
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white focus:outline-hidden focus:border-indigo-500"
      >
        {allowOptional && <option value="">{optionalLabel}</option>}
        {accounts.map((acc) => (
          <option key={acc.id} value={acc.id}>
            {acc.bankName} · {acc.accountNickname} (
            {formatCurrencyFromPaise(acc.balanceInPaise, currency)})
          </option>
        ))}
      </select>
    )}
  </div>
);

interface MobileCardSelectProps {
  label: string;
  cards: ICreditCard[];
  value: string;
  onChange: (id: string) => void;
  currency?: string;
  showOutstanding?: boolean;
  emptyWarning?: string;
}

export const MobileCardSelect: React.FC<MobileCardSelectProps> = ({
  label,
  cards,
  value,
  onChange,
  currency = 'INR',
  showOutstanding = false,
  emptyWarning = 'No active credit cards available. Register a card first.',
}) => (
  <div>
    <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">{label}</label>
    {cards.length === 0 ? (
      <div className="rounded-2xl bg-amber-950/40 border border-amber-500/30 px-3.5 py-2.5 text-xs text-amber-200">
        {emptyWarning}
      </div>
    ) : (
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white focus:outline-hidden focus:border-indigo-500"
      >
        {cards.map((card) => {
          const isClosed = card.isActive === false || card.status === 'Closed';
          const metric = showOutstanding
            ? `Due: ${formatCurrencyFromPaise(card.outstandingBalanceInPaise, currency)}`
            : `Avail: ${formatCurrencyFromPaise(card.availableCreditInPaise, currency)}`;
          return (
            <option key={card.id} value={card.id}>
              {card.cardName} (•••• {card.lastFourDigits}){isClosed ? ' [Closed]' : ''} · {metric}
            </option>
          );
        })}
      </select>
    )}
  </div>
);

interface MobileCategorySelectProps {
  mainCategory: MainCategory;
  subCategory: string;
  customSubCategory: string;
  onMainCategoryChange: (cat: MainCategory) => void;
  onSubCategoryChange: (sub: string) => void;
  onCustomSubCategoryChange: (val: string) => void;
}

export const MobileCategorySelect: React.FC<MobileCategorySelectProps> = ({
  mainCategory,
  subCategory,
  customSubCategory,
  onMainCategoryChange,
  onSubCategoryChange,
  onCustomSubCategoryChange,
}) => {
  const subs = getSubcategoriesForMain(mainCategory);

  return (
    <div className="space-y-3">
      <div>
        <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
          Category Bucket
        </label>
        <div className="grid grid-cols-3 gap-2">
          {(['Essential', 'Fun', 'Investment'] as MainCategory[]).map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => {
                onMainCategoryChange(cat);
                onSubCategoryChange(
                  cat === 'Essential'
                    ? 'Food'
                    : cat === 'Fun'
                    ? 'Entertainment'
                    : 'Mutual Funds'
                );
              }}
              className={`py-2 px-2 rounded-2xl border text-xs font-semibold transition-colors cursor-pointer ${
                mainCategory === cat
                  ? 'bg-indigo-600/20 border-indigo-500 text-indigo-200'
                  : 'bg-slate-950/80 border-slate-800 text-slate-400 hover:text-slate-200'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>
      </div>

      <div>
        <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
          Subcategory
        </label>
        <select
          value={subCategory}
          onChange={(e) => onSubCategoryChange(e.target.value)}
          className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white focus:outline-hidden focus:border-indigo-500"
        >
          {subs.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </div>

      {subCategory === 'Other' && (
        <div>
          <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
            Custom Subcategory Name
          </label>
          <input
            type="text"
            required
            value={customSubCategory}
            onChange={(e) => onCustomSubCategoryChange(e.target.value)}
            placeholder="e.g. Pet Care, Books"
            className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white placeholder-slate-500 focus:outline-hidden focus:border-indigo-500"
          />
        </div>
      )}
    </div>
  );
};
