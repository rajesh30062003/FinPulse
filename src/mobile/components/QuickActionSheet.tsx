import React from 'react';
import { ArrowDownLeft, ArrowUpRight, ArrowLeftRight, CreditCard, Lock, X } from 'lucide-react';

export type QuickActionType = 'expense' | 'income' | 'transfer' | 'pay-card' | null;

interface QuickActionSheetProps {
  action: QuickActionType;
  onClose: () => void;
}

const ACTION_META: Record<
  Exclude<QuickActionType, null>,
  {
    title: string;
    subtitle: string;
    icon: React.ComponentType<{ className?: string }>;
    accent: string;
    endpointHint: string;
  }
> = {
  expense: {
    title: 'Record Expense',
    subtitle: 'Bank, UPI, Cash, or Credit Card outflow',
    icon: ArrowUpRight,
    accent: 'bg-rose-500/15 text-rose-400',
    endpointHint: 'POST /api/transactions',
  },
  income: {
    title: 'Record Income',
    subtitle: 'Salary, freelance, interest, or inflow credit',
    icon: ArrowDownLeft,
    accent: 'bg-emerald-500/15 text-emerald-400',
    endpointHint: 'POST /api/transactions',
  },
  transfer: {
    title: 'Bank & Cash Transfer',
    subtitle: 'Interbank or Cash-to-Bank movement',
    icon: ArrowLeftRight,
    accent: 'bg-sky-500/15 text-sky-400',
    endpointHint: 'POST /api/transfers',
  },
  'pay-card': {
    title: 'Pay Credit Card Bill',
    subtitle: 'Settle card liability without double-counting spend',
    icon: CreditCard,
    accent: 'bg-amber-500/15 text-amber-400',
    endpointHint: 'POST /api/credit-cards/pay-bill',
  },
};

export const QuickActionSheet: React.FC<QuickActionSheetProps> = ({ action, onClose }) => {
  if (!action) return null;
  const meta = ACTION_META[action];
  const Icon = meta.icon;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 backdrop-blur-xs">
      <div className="w-full max-w-md rounded-t-3xl bg-[#0F172A] border-t border-x border-slate-800 shadow-2xl overflow-hidden mobile-safe-bottom">
        <div className="flex justify-center pt-3 pb-1">
          <div className="w-10 h-1 rounded-full bg-slate-700" />
        </div>

        <div className="px-5 py-3 flex items-center justify-between border-b border-slate-800/80">
          <div className="flex items-center gap-3">
            <div className={`w-9 h-9 rounded-xl flex items-center justify-center ${meta.accent}`}>
              <Icon className="w-4 h-4" />
            </div>
            <div>
              <h2 className="font-display font-bold text-sm text-white">{meta.title}</h2>
              <p className="text-[11px] text-slate-400">{meta.subtitle}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close action info"
            className="w-8 h-8 rounded-xl bg-slate-800/80 text-slate-400 hover:text-white flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="p-4 rounded-2xl bg-slate-900/90 border border-slate-800 space-y-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-indigo-300">
              <Lock className="w-3.5 h-3.5" />
              <span>Read-Only Mobile Sync (Phase 3)</span>
            </div>
            <p className="text-xs text-slate-400 leading-relaxed">
              Your mobile app is synced in read-only mode to protect production ledger balances. Interactive mobile entry for{' '}
              <code className="font-mono text-[11px] text-slate-200 bg-slate-800 px-1.5 py-0.5 rounded">
                {meta.endpointHint}
              </code>{' '}
              is reserved for Phase 4; you can continue creating or editing entries on FinPulse Web.
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="w-full py-3 rounded-2xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs transition-colors cursor-pointer"
          >
            Got it
          </button>
        </div>
      </div>
    </div>
  );
};
