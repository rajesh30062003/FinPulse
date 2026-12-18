import React from 'react';
import { Home, ArrowLeftRight, Wallet, PieChart, Grid2x2 } from 'lucide-react';
import type { MobileTabId } from '../types';

interface MobileBottomNavProps {
  activeTab: MobileTabId;
  onSelectTab: (tab: MobileTabId) => void;
}

const NAV_ITEMS: Array<{ id: MobileTabId; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'transactions', label: 'Transactions', icon: ArrowLeftRight },
  { id: 'accounts', label: 'Accounts', icon: Wallet },
  { id: 'insights', label: 'Insights', icon: PieChart },
  { id: 'more', label: 'More', icon: Grid2x2 },
];

export const MobileBottomNav: React.FC<MobileBottomNavProps> = ({ activeTab, onSelectTab }) => {
  return (
    <nav
      aria-label="Mobile Primary Navigation"
      className="fixed bottom-0 inset-x-0 z-40 bg-[#0B1120]/95 backdrop-blur-xl border-t border-slate-800/80 mobile-safe-bottom"
    >
      <div className="max-w-lg mx-auto grid grid-cols-5 px-2 pt-1.5 pb-0.5">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              aria-current={isActive ? 'page' : undefined}
              className="min-h-[48px] flex flex-col items-center justify-center gap-1 py-1.5 rounded-xl transition-colors active:scale-95 cursor-pointer group"
            >
              <div
                className={`w-12 h-7 rounded-full flex items-center justify-center transition-all duration-200 ${
                  isActive
                    ? 'bg-indigo-500/20 text-indigo-400 ring-1 ring-indigo-400/35 shadow-xs'
                    : 'text-slate-400 group-hover:text-slate-200'
                }`}
              >
                <Icon className="w-[18px] h-[18px]" />
              </div>
              <span
                className={`text-[10px] tracking-tight font-medium transition-colors ${
                  isActive ? 'text-indigo-300 font-semibold' : 'text-slate-400'
                }`}
              >
                {item.label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
};
