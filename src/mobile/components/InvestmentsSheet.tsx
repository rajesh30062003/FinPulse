import React, { useMemo, useState } from 'react';
import {
  Bell,
  BellOff,
  Calendar,
  Clock,
  CreditCard,
  Edit2,
  History,
  Landmark,
  Layers,
  Play,
  Plus,
  RefreshCw,
  Sliders,
  Trash2,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import { useMobileAuth } from '../context/MobileAuthContext';
import { useMobileFinancial } from '../context/MobileFinancialContext';
import { useMobilePreferences } from '../context/MobilePreferencesContext';
import {
  createIdempotencyKey,
  mobileFinancialService,
} from '../services/mobileFinancialService';
import { mobileNotificationService } from '../services/mobileNotificationService';
import type {
  IInvestment,
  IMobileInvestmentItem,
  InvestmentScheduleItem,
  InvestmentSipFrequency,
} from '../types';
import {
  isBankAccountActive,
  isCreditCardActive,
  isInvestmentDepositTransaction,
} from '../utils/financialCalculations';
import {
  extractCalendarDate,
  formatCurrencyFromPaise,
  formatMobileTransactionDate,
  getCurrentMonthYear,
  getLocalDateString,
  toNoonUtcIso,
} from '../utils/formatters';
import {
  buildClientInvestmentSchedule,
  computeInvestmentDatesPreview,
  formatCalendarDate,
  formatDurationLabel,
  getDaysInCalendarMonth,
} from '../../utils/investmentSip';
import { InvestmentStatusBadge } from '../../components/investments/InvestmentStatusBadge';
import {
  MobileAccountSelect,
  MobileBottomSheet,
  MobileCardSelect,
  MobileConfirmDialog,
  MobileCurrencyInput,
  MobileDateField,
  MobileFeedbackBanner,
} from './MobileFormFields';
import { TransactionCard } from './TransactionCard';
import { MobileEmptyState } from './MobileStateViews';

const INVESTMENT_TYPES: IInvestment['type'][] = [
  'Mutual Funds',
  'Stocks',
  'Gold',
  'Bonds',
  'Fixed Deposit',
  'Recurring Deposit',
  'Other Investments',
];

const RISK_LEVELS: IInvestment['riskLevel'][] = [
  'Very Low Risk',
  'Low Risk',
  'Moderate Risk',
  'High Risk',
  'Very High Risk',
];

const SIP_FREQUENCIES: InvestmentSipFrequency[] = ['Monthly', 'Quarterly', 'Half-Yearly', 'Yearly'];

type MobileSheetMode = 'list' | 'form' | 'detail' | 'pay';
type MobileDetailTab = 'overview' | 'schedule' | 'calendar' | 'history' | 'settings';

interface InvestmentsSheetProps {
  isOpen: boolean;
  onClose: () => void;
}

export const InvestmentsSheet: React.FC<InvestmentsSheetProps> = ({ isOpen, onClose }) => {
  const { user } = useMobileAuth();
  const {
    profile,
    investments,
    accounts,
    creditCards,
    transactions,
    refreshAll,
  } = useMobileFinancial();
  const { showDecimals } = useMobilePreferences();

  const currency = profile?.currency || user?.currency || 'INR';
  const fmt = (paise: number) => formatCurrencyFromPaise(paise, currency, showDecimals);
  const activeAccounts = useMemo(() => accounts.filter(isBankAccountActive), [accounts]);
  const activeCards = useMemo(() => creditCards.filter(isCreditCardActive), [creditCards]);

  const [viewMode, setViewMode] = useState<MobileSheetMode>('list');
  const [detailTab, setDetailTab] = useState<MobileDetailTab>('overview');
  const [selectedInvId, setSelectedInvId] = useState<string | null>(null);
  const [editingItem, setEditingItem] = useState<IMobileInvestmentItem | null>(null);
  const [quickValId, setQuickValId] = useState<string | null>(null);
  const [quickValRupees, setQuickValRupees] = useState('');
  const [deletingItem, setDeletingItem] = useState<IMobileInvestmentItem | null>(null);
  const [deviceSipNotifEnabled, setDeviceSipNotifEnabled] = useState<boolean>(() =>
    mobileNotificationService.isSipDeviceNotificationsEnabled()
  );

  // Form State (Create / Edit)
  const [name, setName] = useState('');
  const [type, setType] = useState<IInvestment['type']>('Mutual Funds');
  const [investedRupees, setInvestedRupees] = useState('');
  const [currentRupees, setCurrentRupees] = useState('');
  const [units, setUnits] = useState('');
  const [buyPriceRupees, setBuyPriceRupees] = useState('');
  const [currentPriceRupees, setCurrentPriceRupees] = useState('');
  const [investmentDate, setInvestmentDate] = useState(getLocalDateString());
  const [expectedReturn, setExpectedReturn] = useState('');
  const [riskLevel, setRiskLevel] = useState<IInvestment['riskLevel']>('Moderate Risk');
  const [fundingMethod, setFundingMethod] = useState<'Bank Account' | 'Credit Card' | 'Cash' | 'none'>('Bank Account');
  const [sourceAccountId, setSourceAccountId] = useState('');
  const [creditCardId, setCreditCardId] = useState('');
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');

  // SIP Config Form State
  const [isRecurring, setIsRecurring] = useState(false);
  const [frequency, setFrequency] = useState<InvestmentSipFrequency>('Monthly');
  const [contributionRupees, setContributionRupees] = useState('');
  const [contributionMonths, setContributionMonths] = useState('120');
  const [holdingMonths, setHoldingMonths] = useState('0');
  const [paymentDay, setPaymentDay] = useState(String(new Date().getDate()));
  const [sipNotifEnabled, setSipNotifEnabled] = useState(true);

  // Pay Now Form State
  const [payPeriodKey, setPayPeriodKey] = useState(getCurrentMonthYear());
  const [payDueDate, setPayDueDate] = useState<string | undefined>(undefined);
  const [payAmountRupees, setPayAmountRupees] = useState('');
  const [payMethod, setPayMethod] = useState<'Bank Account' | 'Credit Card' | 'Cash'>('Bank Account');
  const [payBankId, setPayBankId] = useState('');
  const [payCardId, setPayCardId] = useState('');
  const [payDate, setPayDate] = useState(getLocalDateString());
  const [payRef, setPayRef] = useState('');
  const [payNotes, setPayNotes] = useState('');
  const [payAllowDuplicate, setPayAllowDuplicate] = useState(false);
  const [payUpdateDefault, setPayUpdateDefault] = useState(false);
  const [payIdemKey, setPayIdemKey] = useState('');

  // Detail / Defer / Settings State
  const [calendarMonthYear, setCalendarMonthYear] = useState(getCurrentMonthYear());
  const [deferTarget, setDeferTarget] = useState<{ periodKey: string; dueDate: string } | null>(null);
  const [deferDate, setDeferDate] = useState(getLocalDateString());
  const [settingsMethod, setSettingsMethod] = useState<'Bank Account' | 'Credit Card' | 'Cash'>('Bank Account');
  const [settingsBankId, setSettingsBankId] = useState('');
  const [settingsCardId, setSettingsCardId] = useState('');
  const [settingsPayDay, setSettingsPayDay] = useState('5');
  const [settingsNotifEnabled, setSettingsNotifEnabled] = useState(true);
  const [settingsLeadDays, setSettingsLeadDays] = useState('0');

  const [isDirty, setIsDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'error' | 'success'; message: string } | null>(
    null
  );

  const selectedInvestment = useMemo(
    () => (selectedInvId ? investments?.investments.find((i) => i.id === selectedInvId) || null : null),
    [selectedInvId, investments]
  );

  const selectedScheduleData = useMemo(
    () => (selectedInvestment ? buildClientInvestmentSchedule(selectedInvestment) : null),
    [selectedInvestment]
  );

  const investmentTxs = useMemo(
    () => transactions.filter(isInvestmentDepositTransaction),
    [transactions]
  );

  const enrichedInvestments = useMemo(
    () =>
      (investments?.investments || []).map((inv) => ({
        inv,
        ...buildClientInvestmentSchedule(inv),
      })),
    [investments]
  );

  const dueReminders = useMemo(
    () => enrichedInvestments.filter((x) => x.summary.isReminderDueNow && x.summary.reminderPeriodKey),
    [enrichedInvestments]
  );

  const formDatesPreview = useMemo(
    () =>
      computeInvestmentDatesPreview({
        startDate: investmentDate,
        contributionDurationMonths: isRecurring ? parseInt(contributionMonths, 10) || 0 : 0,
        holdingDurationMonths: parseInt(holdingMonths, 10) || 0,
      }),
    [investmentDate, isRecurring, contributionMonths, holdingMonths]
  );

  const categoryTotals = useMemo(() => {
    const map = new Map<string, { type: string; invested: number; current: number }>();
    for (const inv of investments?.investments || []) {
      const curr = map.get(inv.type) || { type: inv.type, invested: 0, current: 0 };
      curr.invested += Number(inv.investedAmountInPaise) || 0;
      curr.current += Number(inv.currentValueInPaise) || 0;
      map.set(inv.type, curr);
    }
    return Array.from(map.values());
  }, [investments]);

  const toggleDeviceSipNotifications = async () => {
    const next = !deviceSipNotifEnabled;
    if (next) {
      await mobileNotificationService.requestPermissionExplicit();
    }
    mobileNotificationService.setSipDeviceNotificationsEnabled(next);
    setDeviceSipNotifEnabled(next);
    if (investments?.investments) {
      void mobileNotificationService.scheduleInvestmentReminders(investments.investments, currency);
    }
  };

  const openCreate = () => {
    setEditingItem(null);
    setName('');
    setType('Mutual Funds');
    setInvestedRupees('');
    setCurrentRupees('');
    setUnits('');
    setBuyPriceRupees('');
    setCurrentPriceRupees('');
    const today = getLocalDateString();
    setInvestmentDate(today);
    setExpectedReturn('');
    setRiskLevel('Moderate Risk');
    setFundingMethod(activeAccounts.length > 0 ? 'Bank Account' : activeCards.length > 0 ? 'Credit Card' : 'Cash');
    setSourceAccountId(activeAccounts[0]?.id || '');
    setCreditCardId(activeCards[0]?.id || '');
    setReference('');
    setNotes('');
    setIsRecurring(false);
    setFrequency('Monthly');
    setContributionRupees('');
    setContributionMonths('120');
    setHoldingMonths('0');
    setPaymentDay(String(Number(today.slice(8, 10)) || 5));
    setSipNotifEnabled(true);
    setIsDirty(false);
    setFeedback(null);
    setViewMode('form');
  };

  const openEdit = (item: IMobileInvestmentItem) => {
    const { summary } = buildClientInvestmentSchedule(item);
    setEditingItem(item);
    setName(item.name);
    setType(item.type);
    setInvestedRupees((item.investedAmountInPaise / 100).toString());
    setCurrentRupees((item.currentValueInPaise / 100).toString());
    setUnits(item.units !== undefined ? String(item.units) : '');
    setBuyPriceRupees(item.buyPriceInPaise !== undefined ? (item.buyPriceInPaise / 100).toString() : '');
    setCurrentPriceRupees(
      item.currentPriceInPaise !== undefined ? (item.currentPriceInPaise / 100).toString() : ''
    );
    setInvestmentDate(summary.startDate || extractCalendarDate(item.investmentDate) || getLocalDateString());
    setExpectedReturn(item.expectedReturnRate !== undefined ? String(item.expectedReturnRate) : '');
    setRiskLevel(item.riskLevel || 'Moderate Risk');
    setFundingMethod(item.defaultPaymentMethod || 'Bank Account');
    setSourceAccountId(item.defaultSourceAccountId || activeAccounts[0]?.id || '');
    setCreditCardId(item.defaultCreditCardId || activeCards[0]?.id || '');
    setNotes(item.notes || '');
    setIsRecurring(Boolean(item.isRecurring));
    setFrequency(item.frequency || 'Monthly');
    setContributionRupees(
      item.contributionAmountInPaise
        ? (item.contributionAmountInPaise / 100).toString()
        : (item.investedAmountInPaise / 100).toString()
    );
    setContributionMonths(String(summary.contributionDurationMonths || 120));
    setHoldingMonths(String(summary.holdingDurationMonths || 0));
    setPaymentDay(String(summary.paymentDayOfMonth || 5));
    setSipNotifEnabled(item.notificationsEnabled !== false);
    setIsDirty(false);
    setFeedback(null);
    setViewMode('form');
  };

  const openDetail = (item: IMobileInvestmentItem, initialTab: MobileDetailTab = 'overview') => {
    const { summary } = buildClientInvestmentSchedule(item);
    setSelectedInvId(item.id);
    setDetailTab(initialTab);
    setCalendarMonthYear(summary.nextPeriodKey || getCurrentMonthYear());
    setDeferTarget(null);
    setSettingsMethod(item.defaultPaymentMethod || 'Bank Account');
    setSettingsBankId(item.defaultSourceAccountId || activeAccounts[0]?.id || '');
    setSettingsCardId(item.defaultCreditCardId || activeCards[0]?.id || '');
    setSettingsPayDay(String(summary.paymentDayOfMonth || 5));
    setSettingsNotifEnabled(item.notificationsEnabled !== false);
    setSettingsLeadDays(String(item.reminderDaysBefore ?? 0));
    setFeedback(null);
    setViewMode('detail');
  };

  const openPayNow = (item: IMobileInvestmentItem, periodKey?: string, dueDate?: string) => {
    const { summary } = buildClientInvestmentSchedule(item);
    setSelectedInvId(item.id);
    setPayPeriodKey(periodKey || summary.nextPeriodKey || getCurrentMonthYear());
    setPayDueDate(dueDate || summary.nextDueDate || undefined);
    const amtPaise = item.contributionAmountInPaise || item.investedAmountInPaise || 0;
    setPayAmountRupees(amtPaise > 0 ? (amtPaise / 100).toString() : '');
    setPayMethod(item.defaultPaymentMethod || 'Bank Account');
    setPayBankId(
      item.defaultSourceAccountId && activeAccounts.some((a) => a.id === item.defaultSourceAccountId)
        ? item.defaultSourceAccountId
        : activeAccounts[0]?.id || ''
    );
    setPayCardId(
      item.defaultCreditCardId && activeCards.some((c) => c.id === item.defaultCreditCardId)
        ? item.defaultCreditCardId
        : activeCards[0]?.id || ''
    );
    setPayDate(getLocalDateString());
    setPayRef('');
    setPayNotes('');
    setPayAllowDuplicate(false);
    setPayUpdateDefault(false);
    setPayIdemKey(createIdempotencyKey('sip-pay'));
    setFeedback(null);
    setViewMode('pay');
  };

  const handleSaveForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setFeedback(null);

    if (!name.trim()) {
      setFeedback({ type: 'error', message: 'Asset name is required.' });
      return;
    }

    const contribRupeesNum = parseFloat(contributionRupees || investedRupees) || 0;
    const invPaise = Math.round((parseFloat(investedRupees || contributionRupees) || 0) * 100);
    if (invPaise <= 0 && !editingItem) {
      setFeedback({ type: 'error', message: 'Invested principal must be greater than zero.' });
      return;
    }
    const currPaise =
      currentRupees !== '' ? Math.round((parseFloat(currentRupees) || 0) * 100) : invPaise;
    if (currPaise < 0 || invPaise < 0) {
      setFeedback({ type: 'error', message: 'Amounts cannot be negative.' });
      return;
    }

    if (!editingItem) {
      if (fundingMethod === 'Bank Account' && (!sourceAccountId || !activeAccounts.some((a) => a.id === sourceAccountId))) {
        setFeedback({ type: 'error', message: 'Please select an active bank account.' });
        return;
      }
      if (fundingMethod === 'Credit Card' && (!creditCardId || !activeCards.some((c) => c.id === creditCardId))) {
        setFeedback({ type: 'error', message: 'Please select an active credit card.' });
        return;
      }
    }

    try {
      setBusy(true);
      const parsedUnits = units ? parseFloat(units) : undefined;
      const parsedBuy = buyPriceRupees ? Math.round(parseFloat(buyPriceRupees) * 100) : undefined;
      const parsedCurr = currentPriceRupees ? Math.round(parseFloat(currentPriceRupees) * 100) : undefined;
      const parsedRet = expectedReturn ? parseFloat(expectedReturn) : undefined;
      const contribMonthsNum = isRecurring ? Math.max(1, parseInt(contributionMonths, 10) || 12) : 0;
      const holdingMonthsNum = Math.max(0, parseInt(holdingMonths, 10) || 0);
      const payDayNum = Math.min(31, Math.max(1, parseInt(paymentDay, 10) || 1));

      if (editingItem) {
        await mobileFinancialService.updateInvestment(editingItem.id, {
          name: name.trim(),
          type,
          investedAmountInPaise: invPaise,
          currentValueInPaise: currPaise,
          units: parsedUnits,
          buyPriceInPaise: parsedBuy,
          currentPriceInPaise: parsedCurr,
          investmentDate: toNoonUtcIso(investmentDate),
          startDate: investmentDate,
          expectedReturnRate: parsedRet,
          riskLevel,
          notes: notes.trim(),
          isRecurring,
          frequency: isRecurring ? frequency : undefined,
          contributionAmountInPaise: isRecurring ? Math.round(contribRupeesNum * 100) || invPaise : undefined,
          contributionDurationMonths: isRecurring ? contribMonthsNum : 0,
          holdingDurationMonths: holdingMonthsNum,
          paymentDayOfMonth: isRecurring ? payDayNum : undefined,
          maturityDate: formDatesPreview.maturityDate || undefined,
          defaultPaymentMethod: fundingMethod === 'none' ? 'Bank Account' : fundingMethod,
          defaultSourceAccountId: fundingMethod === 'Bank Account' ? sourceAccountId || null : null,
          defaultCreditCardId: fundingMethod === 'Credit Card' ? creditCardId || null : null,
          notificationsEnabled: sipNotifEnabled,
        });
      } else {
        await mobileFinancialService.createInvestment({
          name: name.trim(),
          type,
          investedAmountInPaise: invPaise,
          currentValueInPaise: currPaise,
          units: parsedUnits,
          buyPriceInPaise: parsedBuy,
          currentPriceInPaise: parsedCurr,
          investmentDate: toNoonUtcIso(investmentDate),
          startDate: investmentDate,
          expectedReturnRate: parsedRet,
          riskLevel,
          paymentMethod: fundingMethod === 'none' ? undefined : fundingMethod,
          sourceAccountId: fundingMethod === 'Bank Account' ? sourceAccountId : undefined,
          creditCardId: fundingMethod === 'Credit Card' ? creditCardId : undefined,
          defaultPaymentMethod: fundingMethod === 'none' ? 'Bank Account' : fundingMethod,
          defaultSourceAccountId: fundingMethod === 'Bank Account' ? sourceAccountId : undefined,
          defaultCreditCardId: fundingMethod === 'Credit Card' ? creditCardId : undefined,
          reference: reference.trim() || undefined,
          recordInitialPayment: fundingMethod !== 'none',
          isRecurring,
          frequency: isRecurring ? frequency : undefined,
          contributionAmountInPaise: isRecurring ? Math.round(contribRupeesNum * 100) || invPaise : undefined,
          contributionDurationMonths: isRecurring ? contribMonthsNum : undefined,
          holdingDurationMonths: holdingMonthsNum,
          paymentDayOfMonth: isRecurring ? payDayNum : undefined,
          maturityDate: formDatesPreview.maturityDate || undefined,
          notificationsEnabled: isRecurring ? sipNotifEnabled : undefined,
          notes: notes.trim() || undefined,
        });
      }

      await refreshAll({ force: true });
      setIsDirty(false);
      setViewMode('list');
      setFeedback({
        type: 'success',
        message: editingItem ? 'Investment updated (history preserved).' : 'Investment added to portfolio.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to save investment.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmPayNow = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedInvestment || busy) return;
    setFeedback(null);

    const parsedRupees = parseFloat(payAmountRupees);
    if (isNaN(parsedRupees) || parsedRupees <= 0) {
      setFeedback({ type: 'error', message: 'Enter a valid positive amount.' });
      return;
    }
    const amtPaise = Math.round(parsedRupees * 100);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(payPeriodKey.trim())) {
      setFeedback({ type: 'error', message: 'Enter a valid month/year (YYYY-MM).' });
      return;
    }
    if (payMethod === 'Bank Account' && (!payBankId || !activeAccounts.some((a) => a.id === payBankId))) {
      setFeedback({ type: 'error', message: 'Select an active bank account.' });
      return;
    }
    if (payMethod === 'Credit Card' && (!payCardId || !activeCards.some((c) => c.id === payCardId))) {
      setFeedback({ type: 'error', message: 'Select an active credit card.' });
      return;
    }

    try {
      setBusy(true);
      await mobileFinancialService.payInvestment(selectedInvestment.id, {
        periodKey: payPeriodKey.trim(),
        amountInPaise: amtPaise,
        paymentMethod: payMethod,
        sourceAccountId: payMethod === 'Bank Account' ? payBankId : undefined,
        creditCardId: payMethod === 'Credit Card' ? payCardId : undefined,
        paymentDate: toNoonUtcIso(payDate),
        reference: payRef.trim() || undefined,
        notes: payNotes.trim() || undefined,
        allowDuplicatePeriod: payAllowDuplicate,
        updateDefaultPaymentMethod: payUpdateDefault,
        idempotencyKey: payIdemKey,
      });

      await refreshAll({ force: true });
      setFeedback({
        type: 'success',
        message: `Recorded ${fmt(amtPaise)} for ${selectedInvestment.name} (${payPeriodKey}) via ${payMethod}.`,
      });
      setViewMode('detail');
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Payment recording failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSkipItem = async (item: ScheduleItemCompat) => {
    if (!selectedInvestment || busy) return;
    try {
      setBusy(true);
      await mobileFinancialService.skipOrDeferInvestment(selectedInvestment.id, {
        periodKey: item.periodKey,
        action: 'skip',
      });
      await refreshAll({ force: true });
      setFeedback({ type: 'success', message: `Skipped ${item.periodKey} contribution.` });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to skip contribution.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmDefer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedInvestment || !deferTarget || busy) return;
    try {
      setBusy(true);
      await mobileFinancialService.skipOrDeferInvestment(selectedInvestment.id, {
        periodKey: deferTarget.periodKey,
        action: 'defer',
        deferredToDate: deferDate,
      });
      setDeferTarget(null);
      await refreshAll({ force: true });
      setFeedback({ type: 'success', message: `Deferred ${deferTarget.periodKey} to ${deferDate}.` });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to defer contribution.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveDetailSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedInvestment || busy) return;
    try {
      setBusy(true);
      await mobileFinancialService.updateInvestment(selectedInvestment.id, {
        defaultPaymentMethod: settingsMethod,
        defaultSourceAccountId: settingsMethod === 'Bank Account' ? settingsBankId || null : null,
        defaultCreditCardId: settingsMethod === 'Credit Card' ? settingsCardId || null : null,
        paymentDayOfMonth: selectedInvestment.isRecurring
          ? Math.min(31, Math.max(1, parseInt(settingsPayDay, 10) || 1))
          : undefined,
        notificationsEnabled: settingsNotifEnabled,
        reminderDaysBefore: Math.max(0, Math.min(15, parseInt(settingsLeadDays, 10) || 0)),
      });
      await refreshAll({ force: true });
      setFeedback({ type: 'success', message: 'Future payment & alert settings saved.' });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to update settings.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleReminderAction = async (
    inv: IInvestment,
    periodKey: string,
    action: 'dismiss' | 'remind_later'
  ) => {
    if (busy) return;
    try {
      setBusy(true);
      await mobileFinancialService.updateInvestmentNotifications(inv.id, {
        action,
        periodKey,
        snoozeHours: 24,
      });
      await refreshAll({ force: true });
      setFeedback({
        type: 'success',
        message: action === 'dismiss' ? `Dismissed ${periodKey} reminder.` : 'Snoozed for 24 hours.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to update reminder.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveQuickValuation = async (id: string) => {
    if (busy) return;
    const valPaise = Math.round((parseFloat(quickValRupees) || 0) * 100);
    if (isNaN(valPaise) || valPaise < 0) {
      setFeedback({ type: 'error', message: 'Valuation cannot be negative.' });
      return;
    }
    try {
      setBusy(true);
      await mobileFinancialService.updateInvestmentValuation(id, valPaise);
      await refreshAll({ force: true });
      setQuickValId(null);
      setFeedback({ type: 'success', message: 'Market valuation updated.' });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to update valuation.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingItem || busy) return;
    try {
      setBusy(true);
      await mobileFinancialService.deleteInvestment(deletingItem.id);
      await refreshAll({ force: true });
      setDeletingItem(null);
      setFeedback({ type: 'success', message: `"${deletingItem.name}" removed.` });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to delete investment.',
      });
      setDeletingItem(null);
    } finally {
      setBusy(false);
    }
  };

  const sheetTitle =
    viewMode === 'form'
      ? editingItem
        ? 'Edit Investment / SIP'
        : 'Add Investment / SIP'
      : viewMode === 'pay'
      ? 'Pay Contribution'
      : viewMode === 'detail'
      ? selectedInvestment?.name || 'SIP Details'
      : 'Investments & SIPs';

  type ScheduleItemCompat = InvestmentScheduleItem;

  return (
    <>
      <MobileBottomSheet
        isOpen={isOpen}
        title={sheetTitle}
        subtitle={
          viewMode === 'pay'
            ? 'Bank, Credit Card, or Cash (never counted as expense)'
            : 'Recurring SIPs, lifecycle & asset allocations'
        }
        icon={
          <div className="w-9 h-9 rounded-xl bg-indigo-500/15 text-indigo-400 flex items-center justify-center">
            <TrendingUp className="w-4 h-4" />
          </div>
        }
        headerAction={
          viewMode === 'list' ? (
            <button
              type="button"
              onClick={openCreate}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-semibold cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                setViewMode(viewMode === 'pay' && selectedInvId ? 'detail' : 'list');
                setIsDirty(false);
              }}
              className="px-2.5 py-1.5 rounded-xl bg-slate-800 text-slate-300 text-[11px] font-semibold cursor-pointer"
            >
              Back
            </button>
          )
        }
        isDirty={viewMode === 'form' && isDirty && !busy}
        onClose={() => {
          setViewMode('list');
          onClose();
        }}
      >
        {feedback && (
          <MobileFeedbackBanner
            type={feedback.type}
            message={feedback.message}
            onDismiss={() => setFeedback(null)}
          />
        )}

        {viewMode === 'pay' && selectedInvestment && selectedScheduleData && (
          <form onSubmit={handleConfirmPayNow} className="space-y-3.5">
            <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-3 flex items-center justify-between">
              <div>
                <p className="text-xs font-semibold text-white">{selectedInvestment.name}</p>
                <p className="text-[11px] text-slate-400">{selectedInvestment.type}</p>
              </div>
              <InvestmentStatusBadge status={selectedScheduleData.summary.lifecycleStatus} variant="mobile" />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
                  Contribution Month
                </label>
                <input
                  type="month"
                  required
                  value={payPeriodKey}
                  onChange={(e) => setPayPeriodKey(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs font-mono text-white"
                />
              </div>
              <MobileCurrencyInput
                label="Amount"
                value={payAmountRupees}
                onChange={setPayAmountRupees}
                required
              />
            </div>

            <MobileDateField label="Transaction Date" value={payDate} onChange={setPayDate} required />

            <div>
              <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
                Payment Method
              </label>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: 'Bank Account', label: 'Bank', Icon: Landmark },
                    { id: 'Credit Card', label: 'Card', Icon: CreditCard },
                    { id: 'Cash', label: 'Cash', Icon: Wallet },
                  ] as const
                ).map(({ id, label, Icon }) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setPayMethod(id)}
                    className={`py-2 px-2 rounded-2xl border text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${
                      payMethod === id
                        ? 'bg-indigo-600/20 border-indigo-500 text-indigo-200'
                        : 'bg-slate-950/80 border-slate-800 text-slate-400'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            </div>

            {payMethod === 'Bank Account' && (
              <MobileAccountSelect
                label="Paying Bank Account"
                accounts={activeAccounts}
                value={payBankId}
                currency={currency}
                onChange={setPayBankId}
              />
            )}

            {payMethod === 'Credit Card' && (
              <MobileCardSelect
                label="Credit Card (Updates card outstanding; not an ordinary expense)"
                cards={activeCards}
                value={payCardId}
                currency={currency}
                onChange={setPayCardId}
              />
            )}

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
                  Reference (Optional)
                </label>
                <input
                  type="text"
                  value={payRef}
                  onChange={(e) => setPayRef(e.target.value)}
                  placeholder="UTR / Folio / Ref"
                  className="w-full px-3 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
                  Notes (Optional)
                </label>
                <input
                  type="text"
                  value={payNotes}
                  onChange={(e) => setPayNotes(e.target.value)}
                  placeholder="Installment note"
                  className="w-full px-3 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white"
                />
              </div>
            </div>

            <label className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={payUpdateDefault}
                onChange={(e) => setPayUpdateDefault(e.target.checked)}
              />
              <span>Set as default payment method for future SIPs</span>
            </label>

            {selectedInvestment.contributions?.some(
              (c) => c.periodKey === payPeriodKey && c.status === 'Paid' && !c.isExtraContribution
            ) && (
              <label className="flex items-center gap-2 text-[11px] text-amber-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={payAllowDuplicate}
                  onChange={(e) => setPayAllowDuplicate(e.target.checked)}
                />
                <span>{payPeriodKey} is paid — record as separate extra contribution</span>
              </label>
            )}

            <button
              type="submit"
              disabled={busy}
              className="w-full py-3.5 rounded-2xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
            >
              {busy ? 'Recording Payment...' : 'Confirm & Record Payment'}
            </button>
          </form>
        )}

        {viewMode === 'detail' && selectedInvestment && selectedScheduleData && (
          <div className="space-y-3.5">
            <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-3.5 flex items-center justify-between gap-2">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <InvestmentStatusBadge status={selectedScheduleData.summary.lifecycleStatus} variant="mobile" />
                  {selectedScheduleData.summary.nextPaymentStatus &&
                    selectedScheduleData.summary.lifecycleStatus === 'Active' && (
                      <InvestmentStatusBadge
                        status={selectedScheduleData.summary.nextPaymentStatus}
                        variant="mobile"
                      />
                    )}
                </div>
                <p className="text-[11px] text-slate-400">
                  Invested: <strong className="font-mono text-white">{fmt(selectedInvestment.investedAmountInPaise)}</strong> · Value:{' '}
                  <strong className="font-mono text-indigo-300">{fmt(selectedInvestment.currentValueInPaise)}</strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  openPayNow(
                    selectedInvestment,
                    selectedScheduleData.summary.nextPeriodKey || undefined,
                    selectedScheduleData.summary.nextDueDate || undefined
                  )
                }
                className="px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0"
              >
                <Play className="w-3.5 h-3.5" />
                <span>Pay Now</span>
              </button>
            </div>

            {/* Sub-tabs */}
            <div className="flex gap-1 overflow-x-auto pb-1">
              {(
                [
                  { id: 'overview', label: 'Lifecycle', Icon: Layers },
                  { id: 'schedule', label: 'Schedule', Icon: Clock },
                  { id: 'calendar', label: 'Calendar', Icon: Calendar },
                  { id: 'history', label: 'History', Icon: History },
                  { id: 'settings', label: 'Alerts', Icon: Sliders },
                ] as const
              ).map(({ id, label, Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setDetailTab(id)}
                  className={`px-2.5 py-1.5 rounded-xl text-[11px] font-semibold inline-flex items-center gap-1 whitespace-nowrap cursor-pointer ${
                    detailTab === id
                      ? 'bg-indigo-600 text-white'
                      : 'bg-slate-900 border border-slate-800 text-slate-400'
                  }`}
                >
                  <Icon className="w-3 h-3" />
                  <span>{label}</span>
                </button>
              ))}
            </div>

            {detailTab === 'overview' && (
              <div className="space-y-3">
                <div className="rounded-2xl bg-slate-900/80 border border-slate-800 p-3.5 space-y-2 text-xs">
                  <div className="flex justify-between">
                    <span className="text-slate-400">Frequency</span>
                    <span className="font-semibold text-white">
                      {selectedScheduleData.summary.isRecurring
                        ? `${selectedScheduleData.summary.frequency} (Day ${selectedScheduleData.summary.paymentDayOfMonth})`
                        : 'One-Time Holding'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Start Date</span>
                    <span className="font-mono text-white">
                      {formatMobileTransactionDate(selectedScheduleData.summary.startDate)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">
                      Contribution End ({formatDurationLabel(selectedScheduleData.summary.contributionDurationMonths)})
                    </span>
                    <span className="font-mono text-white">
                      {selectedScheduleData.summary.contributionEndDate
                        ? formatMobileTransactionDate(selectedScheduleData.summary.contributionEndDate)
                        : '—'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">
                      Maturity Date (+{formatDurationLabel(selectedScheduleData.summary.holdingDurationMonths)})
                    </span>
                    <span className="font-mono text-indigo-300">
                      {selectedScheduleData.summary.maturityDate
                        ? formatMobileTransactionDate(selectedScheduleData.summary.maturityDate)
                        : '—'}
                    </span>
                  </div>
                  <div className="flex justify-between pt-1 border-t border-slate-800">
                    <span className="text-slate-400">Total Lifecycle</span>
                    <span className="font-mono font-semibold text-white">
                      {formatDurationLabel(selectedScheduleData.summary.totalLifecycleMonths)}
                    </span>
                  </div>
                </div>

                {selectedScheduleData.summary.isRecurring && (
                  <div className="rounded-2xl bg-slate-900/80 border border-slate-800 p-3.5 space-y-2 text-xs">
                    <div className="flex justify-between text-[11px]">
                      <span className="text-slate-400">
                        Installments: {selectedScheduleData.summary.paidCount}/{selectedScheduleData.summary.totalScheduledInstallments} paid
                      </span>
                      <span className="font-mono text-white">{selectedScheduleData.summary.progressPercent}%</span>
                    </div>
                    <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
                      <div
                        className="h-full bg-emerald-500 rounded-full"
                        style={{ width: `${selectedScheduleData.summary.progressPercent}%` }}
                      />
                    </div>
                  </div>
                )}
              </div>
            )}

            {detailTab === 'schedule' && (
              <div className="space-y-2.5">
                {deferTarget && (
                  <form
                    onSubmit={handleConfirmDefer}
                    className="rounded-2xl bg-purple-950/30 border border-purple-500/40 p-3 space-y-2"
                  >
                    <p className="text-xs font-semibold text-purple-200">
                      Defer {deferTarget.periodKey} to new date
                    </p>
                    <MobileDateField label="Target Date" value={deferDate} onChange={setDeferDate} required />
                    <div className="flex gap-2">
                      <button
                        type="submit"
                        disabled={busy}
                        className="flex-1 py-2 rounded-xl bg-purple-600 text-white text-xs font-semibold cursor-pointer"
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeferTarget(null)}
                        className="px-3 py-2 rounded-xl bg-slate-800 text-slate-300 text-xs cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                )}

                {selectedScheduleData.schedule.slice(0, 36).map((slot, i) => (
                  <div
                    key={`${slot.periodKey}-${i}`}
                    className="rounded-2xl bg-slate-900/80 border border-slate-800 p-3 flex items-center justify-between gap-2"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs font-semibold text-white">{slot.periodKey}</span>
                        <InvestmentStatusBadge status={slot.status} variant="mobile" />
                      </div>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        Due {formatMobileTransactionDate(slot.dueDate)} ·{' '}
                        <span className="font-mono">{fmt(slot.paidAmountInPaise ?? slot.scheduledAmountInPaise)}</span>
                      </p>
                    </div>
                    {slot.status !== 'Paid' && (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openPayNow(selectedInvestment, slot.periodKey, slot.dueDate)}
                          className="px-2.5 py-1 rounded-lg bg-indigo-600 text-white text-[11px] font-semibold cursor-pointer"
                        >
                          Pay
                        </button>
                        {slot.status !== 'Skipped' && (
                          <>
                            <button
                              type="button"
                              onClick={() => void handleSkipItem(slot)}
                              className="px-2 py-1 rounded-lg bg-slate-800 text-slate-300 text-[11px] cursor-pointer"
                            >
                              Skip
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setDeferTarget({ periodKey: slot.periodKey, dueDate: slot.dueDate });
                                setDeferDate(slot.deferredToDate || getLocalDateString());
                              }}
                              className="px-2 py-1 rounded-lg bg-purple-600/20 text-purple-300 text-[11px] cursor-pointer"
                            >
                              Defer
                            </button>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {detailTab === 'calendar' && (() => {
              const [cy, cm] = calendarMonthYear.split('-').map(Number);
              const totalDays = getDaysInCalendarMonth(cy, cm);
              const firstDay = new Date(Date.UTC(cy, cm - 1, 1)).getUTCDay();
              const monthItems = selectedScheduleData.schedule.filter((s) =>
                (s.deferredToDate || s.dueDate).startsWith(calendarMonthYear)
              );

              return (
                <div className="space-y-3">
                  <input
                    type="month"
                    value={calendarMonthYear}
                    onChange={(e) => e.target.value && setCalendarMonthYear(e.target.value)}
                    className="w-full px-3 py-2 rounded-2xl bg-slate-950 border border-slate-800 text-xs font-mono text-white"
                  />
                  <div className="grid grid-cols-7 gap-1 text-center">
                    {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d, idx) => (
                      <span key={idx} className="text-[10px] text-slate-500 font-semibold py-1">
                        {d}
                      </span>
                    ))}
                    {Array.from({ length: firstDay }).map((_, idx) => (
                      <div key={`e-${idx}`} className="h-11 rounded-lg bg-slate-900/30" />
                    ))}
                    {Array.from({ length: totalDays }, (_, idx) => {
                      const d = idx + 1;
                      const cal = formatCalendarDate(cy, cm, d);
                      const items = monthItems.filter((s) => (s.deferredToDate || s.dueDate) === cal);
                      return (
                        <button
                          key={cal}
                          type="button"
                          onClick={() => {
                            const unpaid = items.find((it) => it.status !== 'Paid');
                            if (unpaid) openPayNow(selectedInvestment, unpaid.periodKey, unpaid.dueDate);
                          }}
                          className={`h-11 rounded-lg border text-[10px] flex flex-col items-center justify-center gap-0.5 ${
                            items.length > 0
                              ? 'border-indigo-500/50 bg-indigo-950/30'
                              : 'border-slate-800/70 bg-slate-900/50'
                          }`}
                        >
                          <span className="font-mono text-slate-300">{d}</span>
                          {items.map((it, k) => (
                            <span
                              key={k}
                              className={`w-1.5 h-1.5 rounded-full ${
                                it.status === 'Paid'
                                  ? 'bg-emerald-400'
                                  : it.status === 'Overdue'
                                  ? 'bg-rose-400'
                                  : it.status === 'Due'
                                  ? 'bg-amber-400'
                                  : 'bg-sky-400'
                              }`}
                            />
                          ))}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })()}

            {detailTab === 'history' && (
              <div className="space-y-2">
                {selectedScheduleData.schedule.filter((s) => s.status === 'Paid').length === 0 ? (
                  <p className="text-center text-xs text-slate-400 py-6">No payments recorded yet.</p>
                ) : (
                  selectedScheduleData.schedule
                    .filter((s) => s.status === 'Paid')
                    .map((h, i) => (
                      <div
                        key={`${h.contributionId || h.periodKey}-${i}`}
                        className="rounded-2xl bg-slate-900/80 border border-slate-800 p-3 flex items-center justify-between"
                      >
                        <div>
                          <p className="text-xs font-semibold text-white">
                            {h.periodKey} · {h.paymentMethod || 'Recorded'}
                          </p>
                          <p className="text-[11px] text-slate-400">
                            {formatMobileTransactionDate(h.paidDate || h.dueDate)}
                            {h.reference ? ` · Ref: ${h.reference}` : ''}
                          </p>
                        </div>
                        <span className="font-mono font-bold text-xs text-emerald-400">
                          {fmt(h.paidAmountInPaise ?? h.scheduledAmountInPaise)}
                        </span>
                      </div>
                    ))
                )}
              </div>
            )}

            {detailTab === 'settings' && (
              <form onSubmit={handleSaveDetailSettings} className="space-y-3">
                {selectedInvestment.isRecurring && (
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                      Payment Day of Month (1–31)
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={31}
                      value={settingsPayDay}
                      onChange={(e) => setSettingsPayDay(e.target.value)}
                      className="w-full px-3 py-2.5 rounded-2xl bg-slate-950 border border-slate-800 text-xs font-mono text-white"
                    />
                  </div>
                )}
                <div>
                  <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                    Default Future Payment Method
                  </label>
                  <select
                    value={settingsMethod}
                    onChange={(e) => setSettingsMethod(e.target.value as any)}
                    className="w-full px-3 py-2.5 rounded-2xl bg-slate-950 border border-slate-800 text-xs text-white"
                  >
                    <option value="Bank Account">Bank Account</option>
                    <option value="Credit Card">Credit Card</option>
                    <option value="Cash">Cash</option>
                  </select>
                </div>
                {settingsMethod === 'Bank Account' && (
                  <MobileAccountSelect
                    label="Default Bank Account"
                    accounts={activeAccounts}
                    value={settingsBankId}
                    currency={currency}
                    allowOptional
                    onChange={setSettingsBankId}
                  />
                )}
                {settingsMethod === 'Credit Card' && (
                  <MobileCardSelect
                    label="Default Credit Card"
                    cards={activeCards}
                    value={settingsCardId}
                    currency={currency}
                    onChange={setSettingsCardId}
                  />
                )}
                <label className="flex items-center justify-between rounded-2xl bg-slate-900 border border-slate-800 p-3 text-xs text-white cursor-pointer">
                  <span>Monthly SIP Reminders</span>
                  <input
                    type="checkbox"
                    checked={settingsNotifEnabled}
                    onChange={(e) => setSettingsNotifEnabled(e.target.checked)}
                  />
                </label>
                {settingsNotifEnabled && (
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                      Remind Days Before (0–15)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={15}
                      value={settingsLeadDays}
                      onChange={(e) => setSettingsLeadDays(e.target.value)}
                      className="w-full px-3 py-2.5 rounded-2xl bg-slate-950 border border-slate-800 text-xs font-mono text-white"
                    />
                  </div>
                )}
                <button
                  type="submit"
                  disabled={busy}
                  className="w-full py-3 rounded-2xl bg-indigo-600 text-white text-xs font-semibold cursor-pointer"
                >
                  {busy ? 'Saving...' : 'Save Future Settings'}
                </button>
              </form>
            )}
          </div>
        )}

        {viewMode === 'form' && (
          <form onSubmit={handleSaveForm} className="space-y-3.5">
            <div className="grid grid-cols-2 gap-1.5 p-1 rounded-2xl bg-slate-950 border border-slate-800">
              <button
                type="button"
                onClick={() => {
                  setIsRecurring(false);
                  setIsDirty(true);
                }}
                className={`py-2 rounded-xl text-xs font-semibold cursor-pointer ${
                  !isRecurring ? 'bg-indigo-600 text-white' : 'text-slate-400'
                }`}
              >
                One-Time
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsRecurring(true);
                  setIsDirty(true);
                }}
                className={`py-2 rounded-xl text-xs font-semibold cursor-pointer ${
                  isRecurring ? 'bg-indigo-600 text-white' : 'text-slate-400'
                }`}
              >
                Recurring SIP
              </button>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
                Asset Name
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setIsDirty(true);
                }}
                placeholder="e.g. Nifty 50 Index Fund"
                className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white placeholder-slate-500"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
                  Category
                </label>
                <select
                  value={type}
                  onChange={(e) => {
                    setType(e.target.value as IInvestment['type']);
                    setIsDirty(true);
                  }}
                  className="w-full px-3 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white"
                >
                  {INVESTMENT_TYPES.map((t) => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
                  Risk Level
                </label>
                <select
                  value={riskLevel}
                  onChange={(e) => {
                    setRiskLevel(e.target.value as IInvestment['riskLevel']);
                    setIsDirty(true);
                  }}
                  className="w-full px-3 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white"
                >
                  {RISK_LEVELS.map((r) => (
                    <option key={r} value={r}>{r}</option>
                  ))}
                </select>
              </div>
            </div>

            {isRecurring && (
              <div className="rounded-2xl bg-indigo-950/25 border border-indigo-500/30 p-3 space-y-3">
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                      Frequency
                    </label>
                    <select
                      value={frequency}
                      onChange={(e) => {
                        setFrequency(e.target.value as InvestmentSipFrequency);
                        setIsDirty(true);
                      }}
                      className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white"
                    >
                      {SIP_FREQUENCIES.map((f) => (
                        <option key={f} value={f}>{f}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                      Pay Day (1–31)
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={31}
                      value={paymentDay}
                      onChange={(e) => {
                        setPaymentDay(e.target.value);
                        setIsDirty(true);
                      }}
                      className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-white"
                    />
                  </div>
                </div>
                <MobileCurrencyInput
                  label="Recurring SIP Amount"
                  value={contributionRupees}
                  onChange={(v) => {
                    setContributionRupees(v);
                    if (!investedRupees) setInvestedRupees(v);
                    setIsDirty(true);
                  }}
                />
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                      Contrib (Months)
                    </label>
                    <input
                      type="number"
                      min={1}
                      value={contributionMonths}
                      onChange={(e) => {
                        setContributionMonths(e.target.value);
                        setIsDirty(true);
                      }}
                      className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                      Holding (Months)
                    </label>
                    <input
                      type="number"
                      min={0}
                      value={holdingMonths}
                      onChange={(e) => {
                        setHoldingMonths(e.target.value);
                        setIsDirty(true);
                      }}
                      className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-white"
                    />
                  </div>
                </div>
                <div className="text-[11px] text-indigo-200 flex items-center justify-between">
                  <span>
                    End: {formDatesPreview.contributionEndDate || '—'} · Maturity: {formDatesPreview.maturityDate || '—'}
                  </span>
                  <label className="flex items-center gap-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={sipNotifEnabled}
                      onChange={(e) => setSipNotifEnabled(e.target.checked)}
                    />
                    <span>Alerts</span>
                  </label>
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <MobileCurrencyInput
                label={isRecurring ? 'Initial Contribution' : 'Invested Principal'}
                value={investedRupees || contributionRupees}
                onChange={(v) => {
                  setInvestedRupees(v);
                  setIsDirty(true);
                }}
                required
              />
              <MobileCurrencyInput
                label="Current Value"
                value={currentRupees}
                onChange={(v) => {
                  setCurrentRupees(v);
                  setIsDirty(true);
                }}
                placeholder={investedRupees || '0.00'}
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <MobileDateField
                label="Start / Investment Date"
                value={investmentDate}
                onChange={(v) => {
                  setInvestmentDate(v);
                  setIsDirty(true);
                }}
              />
              <div>
                <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
                  Units (Optional)
                </label>
                <input
                  type="number"
                  step="any"
                  value={units}
                  onChange={(e) => {
                    setUnits(e.target.value);
                    setIsDirty(true);
                  }}
                  placeholder="e.g. 25.5"
                  className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs font-mono text-white"
                />
              </div>
            </div>

            {!editingItem && (
              <div className="space-y-2.5">
                <label className="block text-[11px] font-semibold text-slate-300">
                  Initial Funding Payment Method
                </label>
                <div className="grid grid-cols-4 gap-1.5">
                  {(
                    [
                      { id: 'Bank Account', label: 'Bank', Icon: Landmark },
                      { id: 'Credit Card', label: 'Card', Icon: CreditCard },
                      { id: 'Cash', label: 'Cash', Icon: Wallet },
                      { id: 'none', label: 'External', Icon: Clock },
                    ] as const
                  ).map(({ id, label, Icon }) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => {
                        setFundingMethod(id);
                        setIsDirty(true);
                      }}
                      className={`py-2 px-1.5 rounded-xl border text-[11px] font-semibold flex items-center justify-center gap-1 cursor-pointer ${
                        fundingMethod === id
                          ? 'bg-indigo-600/20 border-indigo-500 text-indigo-200'
                          : 'bg-slate-950/80 border-slate-800 text-slate-400'
                      }`}
                    >
                      <Icon className="w-3 h-3" />
                      <span>{label}</span>
                    </button>
                  ))}
                </div>

                {fundingMethod === 'Bank Account' && (
                  <MobileAccountSelect
                    label="Paying Bank Account"
                    accounts={activeAccounts}
                    value={sourceAccountId}
                    currency={currency}
                    onChange={(id) => {
                      setSourceAccountId(id);
                      setIsDirty(true);
                    }}
                  />
                )}

                {fundingMethod === 'Credit Card' && (
                  <MobileCardSelect
                    label="Credit Card (Updates card outstanding; not an expense)"
                    cards={activeCards}
                    value={creditCardId}
                    currency={currency}
                    onChange={(id) => {
                      setCreditCardId(id);
                      setIsDirty(true);
                    }}
                  />
                )}
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
                  Reference (Optional)
                </label>
                <input
                  type="text"
                  value={reference}
                  onChange={(e) => {
                    setReference(e.target.value);
                    setIsDirty(true);
                  }}
                  placeholder="Folio / UTR"
                  className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white"
                />
              </div>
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
                  placeholder="Broker note"
                  className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-950/90 border border-slate-800 text-xs text-white"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={busy}
              className="w-full py-3.5 rounded-2xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
            >
              {busy ? 'Saving...' : editingItem ? 'Update Investment' : 'Add Investment'}
            </button>
          </form>
        )}

        {viewMode === 'list' && (
          <>
            <div className="flex items-center justify-between rounded-2xl bg-slate-900/80 border border-slate-800 px-3.5 py-2.5">
              <div className="flex items-center gap-2 text-xs">
                {deviceSipNotifEnabled ? (
                  <Bell className="w-4 h-4 text-emerald-400" />
                ) : (
                  <BellOff className="w-4 h-4 text-slate-500" />
                )}
                <span className="text-slate-200 font-medium">SIP Device Reminders</span>
              </div>
              <button
                type="button"
                onClick={() => void toggleDeviceSipNotifications()}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer ${
                  deviceSipNotifEnabled
                    ? 'bg-emerald-500/15 text-emerald-300'
                    : 'bg-slate-800 text-slate-400'
                }`}
              >
                {deviceSipNotifEnabled ? 'Enabled' : 'Paused'}
              </button>
            </div>

            {dueReminders.length > 0 && (
              <div className="space-y-2">
                {dueReminders.map(({ inv, summary }) => (
                  <div
                    key={`rem-${inv.id}`}
                    className="rounded-2xl bg-amber-950/35 border border-amber-500/40 p-3 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-amber-200 truncate">{inv.name}</span>
                      {summary.nextPaymentStatus && (
                        <InvestmentStatusBadge status={summary.nextPaymentStatus} variant="mobile" />
                      )}
                    </div>
                    <p className="text-[11px] text-amber-300/90">
                      {summary.reminderPeriodKey} due {summary.nextDueDate} ·{' '}
                      <strong className="font-mono">
                        {fmt(inv.contributionAmountInPaise || inv.investedAmountInPaise)}
                      </strong>
                    </p>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          openPayNow(inv, summary.reminderPeriodKey || undefined, summary.nextDueDate || undefined)
                        }
                        className="px-3 py-1.5 rounded-xl bg-indigo-600 text-white text-[11px] font-semibold cursor-pointer"
                      >
                        Pay Now
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleReminderAction(inv, summary.reminderPeriodKey!, 'remind_later')}
                        className="px-2.5 py-1.5 rounded-xl bg-slate-800 text-slate-300 text-[11px] cursor-pointer"
                      >
                        Later
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleReminderAction(inv, summary.reminderPeriodKey!, 'dismiss')}
                        className="px-2.5 py-1.5 rounded-xl bg-slate-800 text-slate-400 text-[11px] cursor-pointer"
                      >
                        Dismiss
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {investments && (
              <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-4 grid grid-cols-2 gap-3">
                <div>
                  <span className="text-[11px] text-slate-400">Current Value</span>
                  <p className="font-mono font-bold text-lg text-white mt-0.5">
                    {fmt(investments.totalCurrentValueInPaise)}
                  </p>
                </div>
                <div className="text-right">
                  <span className="text-[11px] text-slate-400">Invested</span>
                  <p className="font-mono font-semibold text-sm text-slate-200 mt-1">
                    {fmt(investments.totalInvestedInPaise)}
                  </p>
                  <p
                    className={`text-[11px] font-mono mt-0.5 ${
                      investments.totalGainLossInPaise >= 0 ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {investments.totalGainLossInPaise >= 0 ? '+' : '-'}
                    {fmt(Math.abs(investments.totalGainLossInPaise))} ({investments.returnPercentage}%)
                  </p>
                </div>
              </div>
            )}

            {categoryTotals.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {categoryTotals.map((cat) => (
                  <span
                    key={cat.type}
                    className="px-2.5 py-1 rounded-full bg-slate-900 border border-slate-800 text-[10px] text-slate-300"
                  >
                    {cat.type}: <strong className="font-mono">{fmt(cat.current)}</strong>
                  </span>
                ))}
              </div>
            )}

            {!investments || investments.investments.length === 0 ? (
              <MobileEmptyState
                icon={TrendingUp}
                title="No investment holdings yet"
                description="Tap Add to track mutual funds, stocks, gold, bonds, or recurring SIPs."
                actionLabel="Add Investment"
                onAction={openCreate}
              />
            ) : (
              <div className="space-y-2.5">
                {enrichedInvestments.map(({ inv, summary }) => (
                  <div
                    key={inv.id}
                    className="rounded-2xl bg-slate-900/80 border border-slate-800 p-3.5 space-y-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <p className="text-xs font-semibold text-white truncate">{inv.name}</p>
                          <InvestmentStatusBadge status={summary.lifecycleStatus} variant="mobile" />
                          {summary.isRecurring && summary.nextPaymentStatus && (
                            <InvestmentStatusBadge status={summary.nextPaymentStatus} variant="mobile" />
                          )}
                        </div>
                        <p className="text-[11px] text-slate-400">
                          {inv.type} · {inv.riskLevel}
                          {summary.isRecurring &&
                            ` · ${fmt(inv.contributionAmountInPaise || 0)}/${summary.frequency.toLowerCase()}`}
                        </p>
                      </div>
                      <div className="text-right shrink-0">
                        <p className="font-mono font-bold text-xs text-white">
                          {fmt(inv.currentValueInPaise)}
                        </p>
                        <p
                          className={`font-mono text-[10px] ${
                            inv.gainLossInPaise >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {inv.gainLossInPaise >= 0 ? '+' : '-'}
                          {fmt(Math.abs(inv.gainLossInPaise))} ({inv.returnPercentage}%)
                        </p>
                      </div>
                    </div>

                    {quickValId === inv.id && (
                      <div className="flex items-center gap-2 pt-1">
                        <input
                          type="number"
                          step="0.01"
                          value={quickValRupees}
                          onChange={(e) => setQuickValRupees(e.target.value)}
                          className="flex-1 px-3 py-1.5 rounded-xl bg-slate-950 border border-indigo-500/50 text-xs font-mono text-white"
                        />
                        <button
                          type="button"
                          onClick={() => void handleSaveQuickValuation(inv.id)}
                          className="px-3 py-1.5 rounded-xl bg-indigo-600 text-white text-[11px] font-semibold cursor-pointer"
                        >
                          Save
                        </button>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-500 border-t border-slate-800/80 pt-2">
                      <span>
                        Invested: {fmt(inv.investedAmountInPaise)} ·{' '}
                        {summary.nextDueDate
                          ? `Due ${formatMobileTransactionDate(summary.nextDueDate)}`
                          : formatMobileTransactionDate(inv.investmentDate)}
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            openPayNow(
                              inv,
                              summary.nextPeriodKey || undefined,
                              summary.nextDueDate || undefined
                            )
                          }
                          className="px-2.5 py-1 rounded-lg bg-indigo-600 text-white font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Play className="w-2.5 h-2.5" />
                          Pay Now
                        </button>
                        <button
                          type="button"
                          onClick={() => openDetail(inv, 'schedule')}
                          className="text-emerald-400 hover:text-emerald-300 font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Calendar className="w-3 h-3" />
                          SIP
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setQuickValId(quickValId === inv.id ? null : inv.id);
                            setQuickValRupees((inv.currentValueInPaise / 100).toString());
                          }}
                          className="text-sky-400 hover:text-sky-300 font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <RefreshCw className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => openEdit(inv)}
                          className="text-indigo-400 hover:text-indigo-300 font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Edit2 className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeletingItem(inv)}
                          className="text-rose-400 hover:text-rose-300 font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {investmentTxs.length > 0 && (
              <div className="space-y-2 pt-2 border-t border-slate-800">
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Investment History ({investmentTxs.length})
                </h3>
                {investmentTxs.slice(0, 6).map((tx) => (
                  <TransactionCard
                    key={tx.id}
                    tx={tx}
                    accounts={accounts}
                    creditCards={creditCards}
                    currency={currency}
                    showDecimals={showDecimals}
                  />
                ))}
              </div>
            )}
          </>
        )}
      </MobileBottomSheet>

      <MobileConfirmDialog
        isOpen={Boolean(deletingItem)}
        title="Delete Investment?"
        message={
          deletingItem
            ? `Remove "${deletingItem.name}" from your investment portfolio? This cannot be undone.`
            : ''
        }
        confirmLabel="Delete"
        tone="danger"
        isBusy={busy}
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => setDeletingItem(null)}
      />
    </>
  );
};
