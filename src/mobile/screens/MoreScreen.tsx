import React, { useEffect, useState } from 'react';
import {
  Landmark,
  PiggyBank,
  ShieldAlert,
  TrendingUp,
  Smartphone,
  ShieldCheck,
  Bell,
  ChevronRight,
  LogOut,
  Server,
  Calendar,
  PieChart,
  Settings,
  Sparkles,
  LifeBuoy,
  HandCoins,
} from 'lucide-react';
import { useMobileAuth } from '../context/MobileAuthContext';
import { useMobileFinancial } from '../context/MobileFinancialContext';
import { useMobilePreferences } from '../context/MobilePreferencesContext';
import { resolveMobileApiBase } from '../services/apiConfig';
import { secureRefreshTokenStore } from '../services/secureTokenStorage';
import {
  mobileNotificationService,
  type NotificationPermissionState,
} from '../services/mobileNotificationService';
import type { WealthModuleType } from '../components/WealthDetailSheet';
import type { MobileAiSection } from '../components/MobileAiAssistantSheet';
import {
  formatCurrencyFromPaise,
  formatMaskedCurrency,
  formatMobileTransactionDate,
} from '../utils/formatters';
import { BrandMark } from '../../components/BrandMark';
import { useMobileAppUpdate } from '../context/MobileAppUpdateContext';

interface MoreScreenProps {
  onOpenNotifications: () => void;
  onOpenBudgetManager: () => void;
  onOpenWealthModule: (mod: Exclude<WealthModuleType, null>) => void;
  onOpenProfileSettings: () => void;
  onOpenAiAssistant: (section?: MobileAiSection) => void;
  onOpenSupport: () => void;
  onOpenObligations: () => void;
  onOpenAdminPanel?: () => void;
}

export const MoreScreen: React.FC<MoreScreenProps> = ({
  onOpenNotifications,
  onOpenBudgetManager,
  onOpenWealthModule,
  onOpenProfileSettings,
  onOpenAiAssistant,
  onOpenSupport,
  onOpenObligations,
  onOpenAdminPanel,
}) => {
  const { user, logout } = useMobileAuth();
  const {
    profile,
    budget,
    investments,
    fixedDeposits,
    emergencyFund,
    savingsGoals,
    unreadNotificationsCount,
    clearFinancialData,
  } = useMobileFinancial();
  const { hideBalancesByDefault, showDecimals } = useMobilePreferences();
  const {
    installedApp,
    latestRelease,
    updateAvailable,
    updateType,
    phase: updatePhase,
    setIsUpdateCenterOpen,
  } = useMobileAppUpdate();

  const [signingOut, setSigningOut] = useState(false);
  const [notifPerm, setNotifPerm] = useState<NotificationPermissionState>('prompt');

  useEffect(() => {
    void mobileNotificationService.getPermissionStatus().then(setNotifPerm);
  }, []);

  const activeUser = profile || user;
  const currency = activeUser?.currency || 'INR';
  const fmt = (paise: number) =>
    hideBalancesByDefault
      ? formatMaskedCurrency(currency)
      : formatCurrencyFromPaise(paise, currency, showDecimals);

  const handleLogout = async () => {
    if (signingOut) return;
    try {
      setSigningOut(true);
      clearFinancialData();
      await logout();
    } finally {
      setSigningOut(false);
    }
  };

  const initials = activeUser?.name ? activeUser.name.trim()[0].toUpperCase() : 'F';
  const activeFdCount = fixedDeposits.filter(
    (fd) => fd.status === 'Active' || fd.status === 'Matured'
  ).length;
  const totalSavingsPaise = savingsGoals.reduce(
    (sum, g) => sum + (Number(g.savedAmountInPaise) || 0),
    0
  );

  const wealthModules: Array<{
    id: Exclude<WealthModuleType, null>;
    label: string;
    subtitle: string;
    valueLabel: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    {
      id: 'investments',
      label: 'Investments',
      subtitle: `${investments?.investments.length ?? 0} holding(s) tracked`,
      valueLabel: investments ? fmt(investments.totalCurrentValueInPaise) : '—',
      icon: TrendingUp,
    },
    {
      id: 'fixed-deposits',
      label: 'Fixed Deposits',
      subtitle: `${activeFdCount} active/matured · ${fixedDeposits.length} total`,
      valueLabel:
        fixedDeposits.length > 0
          ? fmt(
              fixedDeposits
                .filter((f) => f.status === 'Active' || f.status === 'Matured')
                .reduce((s, f) => s + (Number(f.principalInPaise) || 0), 0)
            )
          : '—',
      icon: Landmark,
    },
    {
      id: 'emergency-fund',
      label: 'Emergency Fund',
      subtitle: emergencyFund
        ? `${emergencyFund.progressPercent}% of ${fmt(emergencyFund.targetAmountInPaise)}`
        : 'Dedicated safety cushion',
      valueLabel: emergencyFund ? fmt(emergencyFund.currentBalanceInPaise) : '—',
      icon: ShieldAlert,
    },
    {
      id: 'savings-goals',
      label: 'Savings Goals',
      subtitle: `${savingsGoals.length} active milestone(s)`,
      valueLabel: savingsGoals.length > 0 ? fmt(totalSavingsPaise) : '—',
      icon: PiggyBank,
    },
  ];

  return (
    <div className="space-y-5">
      {/* Authenticated User Profile Card */}
      <button
        type="button"
        onClick={onOpenProfileSettings}
        className="w-full text-left rounded-3xl bg-[#111827]/90 border border-slate-800/80 hover:border-indigo-500/40 p-4 space-y-3 cursor-pointer transition-colors"
      >
        <div className="flex items-center gap-3.5">
          <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-indigo-500 to-blue-600 flex items-center justify-center text-white font-display font-extrabold text-base shadow-lg shadow-indigo-950/60 shrink-0">
            {initials}
          </div>
          <div className="min-w-0 flex-1">
            <h1 className="font-display font-bold text-base text-white truncate">
              {activeUser?.name || 'FinPulse User'}
            </h1>
            <p className="text-xs font-mono text-slate-400 truncate mt-0.5">
              {activeUser?.email || ''}
            </p>
          </div>
          <span className="px-2.5 py-1 rounded-full bg-emerald-500/15 text-emerald-300 text-[10px] font-semibold shrink-0">
            {currency}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-800/80 text-[11px]">
          <div>
            <span className="text-slate-500">Monthly Budget Ceiling</span>
            <p className="font-mono font-semibold text-slate-200 mt-0.5">
              {activeUser?.monthlyBudgetInPaise !== undefined
                ? fmt(activeUser.monthlyBudgetInPaise)
                : '—'}
            </p>
          </div>
          <div>
            <span className="text-slate-500">Card Reminder Day</span>
            <p className="font-mono font-semibold text-slate-200 mt-0.5">
              {activeUser?.reminderDayOfMonth
                ? `${activeUser.reminderDayOfMonth}th of month`
                : '25th of month'}
            </p>
          </div>
        </div>

        <div className="flex items-center justify-between text-[10px] text-slate-400 pt-1">
          <span className="flex items-center gap-1.5">
            <Calendar className="w-3 h-3" />
            <span>
              {activeUser?.createdAt
                ? `Member since ${formatMobileTransactionDate(activeUser.createdAt)}`
                : 'Authenticated account'}
            </span>
          </span>
          <span className="inline-flex items-center gap-1 text-indigo-400 font-semibold">
            <Settings className="w-3 h-3" />
            <span>Edit &amp; Preferences</span>
          </span>
        </div>
      </button>

      {/* Wealth & Planning Modules */}
      <section className="space-y-2.5">
        <h2 className="font-display font-semibold text-xs uppercase tracking-wider text-slate-400 px-0.5">
          Wealth &amp; Planning Modules
        </h2>
        <div className="rounded-3xl bg-[#111827]/90 border border-slate-800/80 divide-y divide-slate-800/70">
          <button
            type="button"
            onClick={() => onOpenAiAssistant('chat')}
            className="w-full p-4 flex items-center justify-between gap-3 text-left hover:bg-slate-800/40 first:rounded-t-3xl transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-indigo-500/20 text-indigo-300 flex items-center justify-center shrink-0">
                <Sparkles className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-semibold text-white truncate">FinPulse AI Advisor &amp; Chat</p>
                <p className="text-[11px] text-slate-400 truncate mt-0.5">
                  Financial health, spending &amp; INR Q&amp;A
                </p>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-indigo-400 shrink-0" />
          </button>

          <button
            type="button"
            onClick={onOpenBudgetManager}
            className="w-full p-4 flex items-center justify-between gap-3 text-left hover:bg-slate-800/40 transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-indigo-500/15 text-indigo-400 flex items-center justify-center shrink-0">
                <PieChart className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-semibold text-white truncate">Monthly Budget Engine</p>
                <p className="text-[11px] text-slate-400 truncate mt-0.5">
                  5-bucket allocations &amp; limits
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <span className="font-mono text-xs font-semibold text-slate-200">
                {budget ? `${budget.budgetUtilizationPercent}%` : '—'}
              </span>
              <ChevronRight className="w-4 h-4 text-slate-500" />
            </div>
          </button>

          {wealthModules.map((mod) => {
            const Icon = mod.icon;
            return (
              <button
                key={mod.id}
                type="button"
                onClick={() => onOpenWealthModule(mod.id)}
                className="w-full p-4 flex items-center justify-between gap-3 text-left hover:bg-slate-800/40 last:rounded-b-3xl transition-colors cursor-pointer"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-slate-800 text-indigo-400 flex items-center justify-center shrink-0">
                    <Icon className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-white truncate">{mod.label}</p>
                    <p className="text-[11px] text-slate-400 truncate mt-0.5">{mod.subtitle}</p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="font-mono text-xs font-semibold text-slate-200">
                    {mod.valueLabel}
                  </span>
                  <ChevronRight className="w-4 h-4 text-slate-500" />
                </div>
              </button>
            );
          })}

          <button
            type="button"
            onClick={onOpenObligations}
            className="w-full p-4 flex items-center justify-between gap-3 text-left hover:bg-slate-800/40 last:rounded-b-3xl transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-amber-500/15 text-amber-400 flex items-center justify-center shrink-0">
                <HandCoins className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-semibold text-white truncate">Money Owed &amp; Deposits</p>
                <p className="text-[11px] text-slate-400 truncate mt-0.5">
                  Borrowed, lent &amp; refundable deposits
                </p>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-slate-500 shrink-0" />
          </button>
        </div>
      </section>

      {/* Session & Security */}
      <section className="space-y-2.5">
        <h2 className="font-display font-semibold text-xs uppercase tracking-wider text-slate-400 px-0.5">
          Session &amp; Security
        </h2>
        <div className="rounded-3xl bg-[#111827]/90 border border-slate-800/80 divide-y divide-slate-800/70">
          {user?.isAdmin && onOpenAdminPanel && (
            <button
              type="button"
              onClick={onOpenAdminPanel}
              className="w-full p-4 flex items-center justify-between gap-3 text-left hover:bg-slate-800/40 transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-indigo-500/20 text-indigo-400 flex items-center justify-center shrink-0">
                  <ShieldCheck className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-white truncate">Admin Control &amp; Email Center</p>
                  <p className="text-[11px] text-slate-400 truncate mt-0.5">
                    Protected stats, OTP deletion &amp; broadcasts
                  </p>
                </div>
              </div>
              <ChevronRight className="w-4 h-4 text-indigo-400 shrink-0" />
            </button>
          )}
          <button
            type="button"
            onClick={onOpenSupport}
            className="w-full p-4 flex items-center justify-between gap-3 text-left hover:bg-slate-800/40 transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-emerald-500/15 text-emerald-400 flex items-center justify-center shrink-0">
                <LifeBuoy className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-semibold text-white truncate">FinPulse AI Help &amp; Support</p>
                <p className="text-[11px] text-slate-400 truncate mt-0.5">
                  Troubleshooting, OTP help &amp; feedback queue
                </p>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-slate-500 shrink-0" />
          </button>

          <button
            type="button"
            onClick={onOpenProfileSettings}
            className="w-full p-4 flex items-center justify-between gap-3 text-left hover:bg-slate-800/40 transition-colors cursor-pointer rounded-t-3xl"
          >
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-indigo-500/15 text-indigo-400 flex items-center justify-center">
                <Settings className="w-4 h-4" />
              </div>
              <div>
                <p className="text-xs font-semibold text-white">Profile &amp; Preferences</p>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Theme, currency, display &amp; alerts
                </p>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-slate-500" />
          </button>

          <button
            type="button"
            onClick={onOpenNotifications}
            className="w-full p-4 flex items-center justify-between gap-3 text-left hover:bg-slate-800/40 transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-indigo-500/15 text-indigo-400 flex items-center justify-center">
                <Bell className="w-4 h-4" />
              </div>
              <div>
                <p className="text-xs font-semibold text-white">Notification Center</p>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  {unreadNotificationsCount > 0
                    ? `${unreadNotificationsCount} unread alert${unreadNotificationsCount === 1 ? '' : 's'}`
                    : 'All reminders read'}
                </p>
              </div>
            </div>
              <div className="flex items-center gap-2">
                {notifPerm === 'denied' && (
                  <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 text-[10px] font-semibold">
                    Blocked
                  </span>
                )}
                {unreadNotificationsCount > 0 && (
                  <span className="px-2 py-0.5 rounded-full bg-rose-500/20 text-rose-300 font-mono text-[10px] font-bold">
                    {unreadNotificationsCount}
                  </span>
                )}
                <ChevronRight className="w-4 h-4 text-slate-500" />
              </div>
          </button>

          <div className="p-4 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-sky-500/15 text-sky-400 flex items-center justify-center shrink-0">
                <Server className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-semibold text-white">API Endpoint</p>
                <p className="text-[11px] font-mono text-slate-400 truncate mt-0.5">
                  {resolveMobileApiBase()}
                </p>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setIsUpdateCenterOpen(true)}
            className="w-full p-4 flex items-center justify-between gap-3 text-left hover:bg-slate-800/40 transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-3">
              <BrandMark size="sm" decorative />
              <div>
                <p className="text-xs font-semibold text-white">
                  App Updates · v{installedApp.versionName} (Build {installedApp.versionCode})
                </p>
                <p className="text-[11px] font-mono text-slate-400 mt-0.5">
                  {updateAvailable && latestRelease
                    ? `v${latestRelease.version} (Build ${latestRelease.buildNumber}) available`
                    : updatePhase === 'checking'
                    ? 'Checking for updates...'
                    : `${installedApp.packageId} · ${
                        secureRefreshTokenStore.isHardwareBackedPlatform() ? 'Keystore' : 'Memory'
                      }`}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {updateAvailable ? (
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                    updateType === 'critical'
                      ? 'bg-rose-500/20 text-rose-300'
                      : 'bg-emerald-500/20 text-emerald-300'
                  }`}
                >
                  Update
                </span>
              ) : (
                <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
              )}
              <ChevronRight className="w-4 h-4 text-slate-500" />
            </div>
          </button>
        </div>
      </section>

      <button
        type="button"
        onClick={handleLogout}
        disabled={signingOut}
        className="w-full py-3.5 rounded-2xl bg-rose-600/90 hover:bg-rose-500 disabled:opacity-60 text-white font-semibold text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer"
      >
        <LogOut className="w-4 h-4" />
        <span>{signingOut ? 'Signing Out...' : 'Sign Out'}</span>
      </button>
    </div>
  );
};
