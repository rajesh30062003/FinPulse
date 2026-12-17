import React, { useEffect, useState } from 'react';
import {
  EyeOff,
  Moon,
  Save,
  Sun,
  User,
} from 'lucide-react';
import { useMobileAuth } from '../context/MobileAuthContext';
import { useMobileFinancial } from '../context/MobileFinancialContext';
import { useMobilePreferences } from '../context/MobilePreferencesContext';
import { mobileFinancialService } from '../services/mobileFinancialService';
import { formatMobileTransactionDate } from '../utils/formatters';
import {
  MobileBottomSheet,
  MobileCurrencyInput,
  MobileFeedbackBanner,
} from './MobileFormFields';

interface ProfileSettingsSheetProps {
  isOpen: boolean;
  onClose: () => void;
}

export const ProfileSettingsSheet: React.FC<ProfileSettingsSheetProps> = ({
  isOpen,
  onClose,
}) => {
  const { user, updateUserSessionProfile } = useMobileAuth();
  const { profile, setProfileSnapshot, refreshAll } = useMobileFinancial();
  const {
    theme,
    setTheme,
    hideBalancesByDefault,
    setHideBalancesByDefault,
    showDecimals,
    setShowDecimals,
  } = useMobilePreferences();

  const activeUser = profile || user;

  const [name, setName] = useState('');
  const [currency, setCurrency] = useState('INR');
  const [monthlyBudgetRupees, setMonthlyBudgetRupees] = useState('40000');
  const [reminderDay, setReminderDay] = useState('25');
  const [emailNotifications, setEmailNotifications] = useState(true);
  const [isDirty, setIsDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'error' | 'success'; message: string } | null>(
    null
  );

  useEffect(() => {
    if (!isOpen || !activeUser) return;
    setFeedback(null);
    setIsDirty(false);
    setName(activeUser.name || '');
    setCurrency(activeUser.currency || 'INR');
    setMonthlyBudgetRupees(((activeUser.monthlyBudgetInPaise || 4000000) / 100).toString());
    setReminderDay(String(activeUser.reminderDayOfMonth || 25));
    setEmailNotifications(activeUser.emailNotificationsEnabled ?? true);
  }, [isOpen, activeUser]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setFeedback(null);

    if (!name.trim() || name.trim().length < 2) {
      setFeedback({ type: 'error', message: 'Name must be at least 2 characters.' });
      return;
    }

    const budgetNum = parseFloat(monthlyBudgetRupees);
    if (isNaN(budgetNum) || budgetNum <= 0) {
      setFeedback({ type: 'error', message: 'Monthly budget ceiling must be greater than zero.' });
      return;
    }

    const remDayNum = parseInt(reminderDay, 10);
    if (isNaN(remDayNum) || remDayNum < 1 || remDayNum > 31) {
      setFeedback({ type: 'error', message: 'Reminder day must be between 1 and 31.' });
      return;
    }

    try {
      setSaving(true);
      const res = await mobileFinancialService.updateProfile({
        name: name.trim(),
        currency,
        monthlyBudgetInPaise: Math.round(budgetNum * 100),
        reminderDayOfMonth: remDayNum,
        emailNotificationsEnabled: emailNotifications,
      });
      if (res?.user) {
        updateUserSessionProfile(res.user);
        setProfileSnapshot(res.user);
      }
      await refreshAll({ force: true });
      setIsDirty(false);
      setFeedback({ type: 'success', message: 'Profile and preferences saved.' });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to save settings.',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <MobileBottomSheet
      isOpen={isOpen}
      title="Profile & Settings"
      subtitle="Account profile, display & notification preferences"
      icon={
        <div className="w-9 h-9 rounded-xl bg-indigo-500/15 text-indigo-400 flex items-center justify-center">
          <User className="w-4 h-4" />
        </div>
      }
      isDirty={isDirty && !saving}
      onClose={onClose}
    >
      {feedback && (
        <MobileFeedbackBanner
          type={feedback.type}
          message={feedback.message}
          onDismiss={() => setFeedback(null)}
        />
      )}

      {/* Account info */}
      <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-3.5 space-y-1 text-xs">
        <div className="flex items-center justify-between">
          <span className="text-slate-400">Signed in email</span>
          <span className="font-mono text-slate-200 truncate max-w-[200px]">
            {activeUser?.email || '—'}
          </span>
        </div>
        {activeUser?.createdAt && (
          <div className="flex items-center justify-between">
            <span className="text-slate-400">Member since</span>
            <span className="font-mono text-slate-300">
              {formatMobileTransactionDate(activeUser.createdAt)}
            </span>
          </div>
        )}
      </div>

      {/* Server-synced profile & financial parameters */}
      <form onSubmit={handleSave} className="space-y-3.5">
        <div>
          <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
            Display Name
          </label>
          <input
            type="text"
            required
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setIsDirty(true);
            }}
            className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white"
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
              Currency
            </label>
            <select
              value={currency}
              onChange={(e) => {
                setCurrency(e.target.value);
                setIsDirty(true);
              }}
              className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white"
            >
              <option value="INR">INR (₹)</option>
              <option value="USD">USD ($)</option>
              <option value="EUR">EUR (€)</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
              Card Reminder Day
            </label>
            <input
              type="number"
              min={1}
              max={31}
              value={reminderDay}
              onChange={(e) => {
                setReminderDay(e.target.value);
                setIsDirty(true);
              }}
              className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs font-mono text-white"
            />
          </div>
        </div>

        <MobileCurrencyInput
          label="Default Monthly Budget Ceiling"
          value={monthlyBudgetRupees}
          onChange={(v) => {
            setMonthlyBudgetRupees(v);
            setIsDirty(true);
          }}
          required
        />

        <label className="flex items-center justify-between rounded-2xl bg-slate-900/80 border border-slate-800 px-3.5 py-3 text-xs text-slate-200 cursor-pointer">
          <span>Email reminders (bills &amp; FD maturities)</span>
          <input
            type="checkbox"
            checked={emailNotifications}
            onChange={(e) => {
              setEmailNotifications(e.target.checked);
              setIsDirty(true);
            }}
            className="rounded border-slate-700 bg-slate-950 text-indigo-600"
          />
        </label>

        <button
          type="submit"
          disabled={saving}
          className="w-full py-3 rounded-2xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
        >
          <Save className="w-4 h-4" />
          <span>{saving ? 'Saving Profile...' : 'Save Account Preferences'}</span>
        </button>
      </form>

      {/* Local UI Theme & Display Preferences */}
      <div className="space-y-2.5 pt-2 border-t border-slate-800">
        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          App Display Preferences (Device Session)
        </h3>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => setTheme('dark')}
            className={`py-2.5 px-3 rounded-2xl border text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${
              theme === 'dark'
                ? 'bg-indigo-600/20 border-indigo-500 text-indigo-200'
                : 'bg-slate-900 border-slate-800 text-slate-400'
            }`}
          >
            <Moon className="w-3.5 h-3.5" />
            <span>Dark Theme</span>
          </button>
          <button
            type="button"
            onClick={() => setTheme('light')}
            className={`py-2.5 px-3 rounded-2xl border text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${
              theme === 'light'
                ? 'bg-indigo-600/20 border-indigo-500 text-indigo-200'
                : 'bg-slate-900 border-slate-800 text-slate-400'
            }`}
          >
            <Sun className="w-3.5 h-3.5" />
            <span>Light Theme</span>
          </button>
        </div>

        <label className="flex items-center justify-between rounded-2xl bg-slate-900/80 border border-slate-800 px-3.5 py-3 text-xs text-slate-200 cursor-pointer">
          <span className="flex items-center gap-2">
            <EyeOff className="w-3.5 h-3.5 text-slate-400" />
            <span>Mask balances by default</span>
          </span>
          <input
            type="checkbox"
            checked={hideBalancesByDefault}
            onChange={(e) => setHideBalancesByDefault(e.target.checked)}
            className="rounded border-slate-700 bg-slate-950 text-indigo-600"
          />
        </label>

        <label className="flex items-center justify-between rounded-2xl bg-slate-900/80 border border-slate-800 px-3.5 py-3 text-xs text-slate-200 cursor-pointer">
          <span>Show decimal paise (e.g. ₹1,250.50)</span>
          <input
            type="checkbox"
            checked={showDecimals}
            onChange={(e) => setShowDecimals(e.target.checked)}
            className="rounded border-slate-700 bg-slate-950 text-indigo-600"
          />
        </label>
      </div>
    </MobileBottomSheet>
  );
};
