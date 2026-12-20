import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  BarChart3,
  Bell,
  BellOff,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  CreditCard,
  Edit2,
  Inbox,
  Landmark,
  Play,
  Plus,
  Sliders,
  Trash2,
  TrendingUp,
  Wallet,
  X,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useFinancial } from '../context/FinancialContext';
import { api, formatINR } from '../services/api';
import {
  webNotificationService,
  type BrowserNotificationPermission,
} from '../services/webNotificationService';
import type { IInvestment, InvestmentSipFrequency } from '../types';
import { formatDisplayDate, formatMonthYearLabel, getLocalDateString, toNoonUtcIso } from '../utils/dateUtils';
import {
  buildClientInvestmentSchedule,
  computeInvestmentDatesPreview,
  formatDurationLabel,
} from '../utils/investmentSip';
import { InvestmentDetailModal } from '../components/investments/InvestmentDetailModal';
import { InvestmentPayNowModal } from '../components/investments/InvestmentPayNowModal';
import { InvestmentStatusBadge } from '../components/investments/InvestmentStatusBadge';

const SIP_FREQUENCIES: InvestmentSipFrequency[] = ['Monthly', 'Quarterly', 'Half-Yearly', 'Yearly'];

export const InvestmentsView: React.FC = () => {
  const {
    investmentsData,
    analyticsData,
    selectedMonthYear,
    accounts,
    creditCards,
    refreshAll,
  } = useFinancial();

  const activeAccounts = useMemo(
    () => accounts.filter((a) => a.isActive !== false && a.status !== 'Closed'),
    [accounts]
  );
  const activeCards = useMemo(
    () => creditCards.filter((c) => c.isActive !== false && c.status !== 'Closed'),
    [creditCards]
  );

  // Modals & Interactive States
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [editingInvestment, setEditingInvestment] = useState<IInvestment | null>(null);
  const [detailInvestmentId, setDetailInvestmentId] = useState<string | null>(null);
  const [payNowTarget, setPayNowTarget] = useState<{
    investment: IInvestment;
    periodKey?: string;
    dueDate?: string;
  } | null>(null);
  const [quickEditingId, setQuickEditingId] = useState<string | null>(null);
  const [quickEditValuationRupees, setQuickEditValuationRupees] = useState('');

  // Browser notification state (independent toggle)
  const [browserPerm, setBrowserPerm] = useState<BrowserNotificationPermission>(() =>
    webNotificationService.getPermission()
  );
  const [browserSipEnabled, setBrowserSipEnabled] = useState<boolean>(() =>
    webNotificationService.isSipBrowserNotificationsEnabled()
  );

  // Add Form State
  const [name, setName] = useState('');
  const [type, setType] = useState<IInvestment['type']>('Mutual Funds');
  const [investedAmountRupees, setInvestedAmountRupees] = useState('');
  const [currentValuationRupees, setCurrentValuationRupees] = useState('');
  const [units, setUnits] = useState('');
  const [buyPriceRupees, setBuyPriceRupees] = useState('');
  const [currentPriceRupees, setCurrentPriceRupees] = useState('');
  const [expectedReturnRate, setExpectedReturnRate] = useState('');
  const [riskLevel, setRiskLevel] = useState<IInvestment['riskLevel']>('Moderate Risk');
  const [fundingMethod, setFundingMethod] = useState<'Bank Account' | 'Credit Card' | 'Cash' | 'none'>('Bank Account');
  const [sourceAccountId, setSourceAccountId] = useState(activeAccounts[0]?.id || '');
  const [creditCardId, setCreditCardId] = useState(activeCards[0]?.id || '');
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');

  // Add SIP Configuration State
  const [isRecurring, setIsRecurring] = useState(false);
  const [frequency, setFrequency] = useState<InvestmentSipFrequency>('Monthly');
  const [startDate, setStartDate] = useState(getLocalDateString());
  const [contributionAmountRupees, setContributionAmountRupees] = useState('');
  const [contributionDurationMonths, setContributionDurationMonths] = useState('120');
  const [holdingDurationMonths, setHoldingDurationMonths] = useState('0');
  const [paymentDayOfMonth, setPaymentDayOfMonth] = useState(String(new Date().getDate()));
  const [notificationsEnabled, setNotificationsEnabled] = useState(true);

  // Edit Form State
  const [editName, setEditName] = useState('');
  const [editType, setEditType] = useState<IInvestment['type']>('Mutual Funds');
  const [editInvestedAmountRupees, setEditInvestedAmountRupees] = useState('');
  const [editCurrentValuationRupees, setEditCurrentValuationRupees] = useState('');
  const [editUnits, setEditUnits] = useState('');
  const [editBuyPriceRupees, setEditBuyPriceRupees] = useState('');
  const [editCurrentPriceRupees, setEditCurrentPriceRupees] = useState('');
  const [editExpectedReturnRate, setEditExpectedReturnRate] = useState('');
  const [editRiskLevel, setEditRiskLevel] = useState<IInvestment['riskLevel']>('Moderate Risk');
  const [editNotes, setEditNotes] = useState('');
  const [editIsRecurring, setEditIsRecurring] = useState(false);
  const [editFrequency, setEditFrequency] = useState<InvestmentSipFrequency>('Monthly');
  const [editStartDate, setEditStartDate] = useState(getLocalDateString());
  const [editContributionAmountRupees, setEditContributionAmountRupees] = useState('');
  const [editContributionDurationMonths, setEditContributionDurationMonths] = useState('120');
  const [editHoldingDurationMonths, setEditHoldingDurationMonths] = useState('0');
  const [editPaymentDayOfMonth, setEditPaymentDayOfMonth] = useState('5');
  const [editDefaultMethod, setEditDefaultMethod] = useState<'Bank Account' | 'Credit Card' | 'Cash'>('Bank Account');
  const [editDefaultSourceId, setEditDefaultSourceId] = useState('');
  const [editDefaultCardId, setEditDefaultCardId] = useState('');
  const [editNotificationsEnabled, setEditNotificationsEnabled] = useState(true);

  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const investments: IInvestment[] = investmentsData?.investments || [];
  const totalInvestedPaise = investmentsData?.totalInvestedInPaise || 0;
  const totalCurrentPaise = investmentsData?.totalCurrentValueInPaise || 0;
  const totalGainLossPaise = investmentsData?.totalGainLossInPaise || 0;
  const returnPercentage = investmentsData?.returnPercentage || 0;
  const monthInvestmentDepositPaise = analyticsData?.investmentAnalytics?.periodInvestmentDepositPaise || 0;

  const detailInvestment = useMemo(
    () => (detailInvestmentId ? investments.find((i) => i.id === detailInvestmentId) || null : null),
    [detailInvestmentId, investments]
  );

  // Sync default funding dropdowns when accounts/cards load
  useEffect(() => {
    if (activeAccounts.length > 0 && (!sourceAccountId || !activeAccounts.some((a) => a.id === sourceAccountId))) {
      setSourceAccountId(activeAccounts[0].id);
    }
    if (activeCards.length > 0 && (!creditCardId || !activeCards.some((c) => c.id === creditCardId))) {
      setCreditCardId(activeCards[0].id);
    }
  }, [activeAccounts, activeCards, sourceAccountId, creditCardId]);

  // Dispatch browser notifications (when supported & permission granted & enabled) without marking anything paid
  useEffect(() => {
    if (investments.length === 0) return;
    webNotificationService.dispatchDueSipNotifications(investments, (invId) => {
      setDetailInvestmentId(invId);
    });
  }, [investments, browserPerm, browserSipEnabled]);

  const enrichedRows = useMemo(() => {
    return investments.map((inv) => ({
      inv,
      ...buildClientInvestmentSchedule(inv),
    }));
  }, [investments]);

  const dueSipReminders = useMemo(
    () => enrichedRows.filter((r) => r.summary.isReminderDueNow && r.summary.reminderPeriodKey),
    [enrichedRows]
  );

  const recurringCount = useMemo(
    () => enrichedRows.filter((r) => r.summary.isRecurring).length,
    [enrichedRows]
  );

  const monthlySipCommitmentPaise = useMemo(() => {
    return enrichedRows
      .filter((r) => r.summary.isRecurring && r.summary.lifecycleStatus === 'Active')
      .reduce((sum, r) => sum + (Number(r.inv.contributionAmountInPaise) || 0), 0);
  }, [enrichedRows]);

  const addPreviewDates = useMemo(
    () =>
      computeInvestmentDatesPreview({
        startDate,
        contributionDurationMonths: isRecurring ? parseInt(contributionDurationMonths, 10) || 0 : 0,
        holdingDurationMonths: parseInt(holdingDurationMonths, 10) || 0,
      }),
    [startDate, isRecurring, contributionDurationMonths, holdingDurationMonths]
  );

  const editPreviewDates = useMemo(
    () =>
      computeInvestmentDatesPreview({
        startDate: editStartDate,
        contributionDurationMonths: editIsRecurring ? parseInt(editContributionDurationMonths, 10) || 0 : 0,
        holdingDurationMonths: parseInt(editHoldingDurationMonths, 10) || 0,
      }),
    [editStartDate, editIsRecurring, editContributionDurationMonths, editHoldingDurationMonths]
  );

  const invChartData = useMemo(() => {
    const map: Record<string, { name: string; Invested: number; Current: number }> = {};
    for (const inv of investments) {
      const t = inv.type || 'Other';
      if (!map[t]) map[t] = { name: t, Invested: 0, Current: 0 };
      map[t].Invested += (Number(inv.investedAmountInPaise) || 0) / 100;
      map[t].Current += (Number(inv.currentValueInPaise) || 0) / 100;
    }
    return Object.values(map);
  }, [investments]);

  const handleToggleBrowserNotifications = async () => {
    if (!browserSipEnabled) {
      if (browserPerm === 'default') {
        const perm = await webNotificationService.requestPermission();
        setBrowserPerm(perm);
      }
      webNotificationService.setSipBrowserNotificationsEnabled(true);
      setBrowserSipEnabled(true);
    } else {
      webNotificationService.setSipBrowserNotificationsEnabled(false);
      setBrowserSipEnabled(false);
    }
  };

  // Auto-calculate principal and current value from units in Add form
  const handleUnitsChange = (val: string) => {
    setUnits(val);
    const u = parseFloat(val);
    const bp = parseFloat(buyPriceRupees);
    const cp = parseFloat(currentPriceRupees);
    if (!isNaN(u) && u > 0 && !isNaN(bp) && bp > 0) {
      setInvestedAmountRupees((u * bp).toFixed(2));
    }
    if (!isNaN(u) && u > 0 && !isNaN(cp) && cp > 0) {
      setCurrentValuationRupees((u * cp).toFixed(2));
    }
  };

  const handleBuyPriceChange = (val: string) => {
    setBuyPriceRupees(val);
    const u = parseFloat(units);
    const bp = parseFloat(val);
    if (!isNaN(u) && u > 0 && !isNaN(bp) && bp > 0) {
      setInvestedAmountRupees((u * bp).toFixed(2));
    }
  };

  const handleCurrentPriceChange = (val: string) => {
    setCurrentPriceRupees(val);
    const u = parseFloat(units);
    const cp = parseFloat(val);
    if (!isNaN(u) && u > 0 && !isNaN(cp) && cp > 0) {
      setCurrentValuationRupees((u * cp).toFixed(2));
    }
  };

  // Auto-calculate in Edit form
  const handleEditUnitsChange = (val: string) => {
    setEditUnits(val);
    const u = parseFloat(val);
    const bp = parseFloat(editBuyPriceRupees);
    const cp = parseFloat(editCurrentPriceRupees);
    if (!isNaN(u) && u > 0 && !isNaN(bp) && bp > 0) {
      setEditInvestedAmountRupees((u * bp).toFixed(2));
    }
    if (!isNaN(u) && u > 0 && !isNaN(cp) && cp > 0) {
      setEditCurrentValuationRupees((u * cp).toFixed(2));
    }
  };

  const handleEditBuyPriceChange = (val: string) => {
    setEditBuyPriceRupees(val);
    const u = parseFloat(editUnits);
    const bp = parseFloat(val);
    if (!isNaN(u) && u > 0 && !isNaN(bp) && bp > 0) {
      setEditInvestedAmountRupees((u * bp).toFixed(2));
    }
  };

  const handleEditCurrentPriceChange = (val: string) => {
    setEditCurrentPriceRupees(val);
    const u = parseFloat(editUnits);
    const cp = parseFloat(val);
    if (!isNaN(u) && u > 0 && !isNaN(cp) && cp > 0) {
      setEditCurrentValuationRupees((u * cp).toFixed(2));
    }
  };

  const openAddModal = () => {
    setName('');
    setType('Mutual Funds');
    setInvestedAmountRupees('');
    setCurrentValuationRupees('');
    setUnits('');
    setBuyPriceRupees('');
    setCurrentPriceRupees('');
    setExpectedReturnRate('');
    setRiskLevel('Moderate Risk');
    setFundingMethod(activeAccounts.length > 0 ? 'Bank Account' : activeCards.length > 0 ? 'Credit Card' : 'Cash');
    setSourceAccountId(activeAccounts[0]?.id || '');
    setCreditCardId(activeCards[0]?.id || '');
    setReference('');
    setNotes('');
    setIsRecurring(false);
    setFrequency('Monthly');
    const todayStr = getLocalDateString();
    setStartDate(todayStr);
    setContributionAmountRupees('');
    setContributionDurationMonths('120');
    setHoldingDurationMonths('0');
    setPaymentDayOfMonth(String(Number(todayStr.slice(8, 10)) || 5));
    setNotificationsEnabled(true);
    setFeedback(null);
    setIsAddOpen(true);
  };

  const openEditModal = (inv: IInvestment) => {
    const { summary } = buildClientInvestmentSchedule(inv);
    setEditingInvestment(inv);
    setEditName(inv.name);
    setEditType(inv.type);
    setEditInvestedAmountRupees((inv.investedAmountInPaise / 100).toString());
    setEditCurrentValuationRupees((inv.currentValueInPaise / 100).toString());
    setEditUnits(inv.units ? inv.units.toString() : '');
    setEditBuyPriceRupees(inv.buyPriceInPaise ? (inv.buyPriceInPaise / 100).toString() : '');
    setEditCurrentPriceRupees(inv.currentPriceInPaise ? (inv.currentPriceInPaise / 100).toString() : '');
    setEditExpectedReturnRate(inv.expectedReturnRate ? inv.expectedReturnRate.toString() : '');
    setEditRiskLevel(inv.riskLevel || 'Moderate Risk');
    setEditNotes(inv.notes || '');
    setEditIsRecurring(Boolean(inv.isRecurring));
    setEditFrequency(inv.frequency || 'Monthly');
    setEditStartDate(summary.startDate);
    setEditContributionAmountRupees(
      inv.contributionAmountInPaise ? (inv.contributionAmountInPaise / 100).toString() : (inv.investedAmountInPaise / 100).toString()
    );
    setEditContributionDurationMonths(String(summary.contributionDurationMonths || 120));
    setEditHoldingDurationMonths(String(summary.holdingDurationMonths || 0));
    setEditPaymentDayOfMonth(String(summary.paymentDayOfMonth || 5));
    setEditDefaultMethod(inv.defaultPaymentMethod || 'Bank Account');
    setEditDefaultSourceId(inv.defaultSourceAccountId || activeAccounts[0]?.id || '');
    setEditDefaultCardId(inv.defaultCreditCardId || activeCards[0]?.id || '');
    setEditNotificationsEnabled(inv.notificationsEnabled !== false);
    setFeedback(null);
  };

  const handleCreateInvestment = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setLoading(true);
      setFeedback(null);

      const contribRupeesNum = parseFloat(contributionAmountRupees || investedAmountRupees) || 0;
      const invPaise = Math.round((parseFloat(investedAmountRupees || contributionAmountRupees) || 0) * 100);
      if (invPaise <= 0) {
        setFeedback({ type: 'error', message: 'Invested principal / contribution amount must be greater than zero.' });
        return;
      }

      if (fundingMethod === 'Bank Account' && (!sourceAccountId || !activeAccounts.some((a) => a.id === sourceAccountId))) {
        setFeedback({ type: 'error', message: 'Please select an active bank account or choose another payment method.' });
        return;
      }
      if (fundingMethod === 'Credit Card' && (!creditCardId || !activeCards.some((c) => c.id === creditCardId))) {
        setFeedback({ type: 'error', message: 'Please select an active credit card.' });
        return;
      }

      const currPaise = currentValuationRupees
        ? Math.round((parseFloat(currentValuationRupees) || 0) * 100)
        : invPaise;

      const parsedUnits = units ? parseFloat(units) : undefined;
      const parsedBuyPrice = buyPriceRupees ? Math.round(parseFloat(buyPriceRupees) * 100) : undefined;
      const parsedCurrentPrice = currentPriceRupees ? Math.round(parseFloat(currentPriceRupees) * 100) : undefined;

      const contribMonths = isRecurring ? Math.max(1, parseInt(contributionDurationMonths, 10) || 12) : 0;
      const holdMonths = Math.max(0, parseInt(holdingDurationMonths, 10) || 0);
      const payDay = Math.min(31, Math.max(1, parseInt(paymentDayOfMonth, 10) || 1));

      await api.createInvestment({
        name,
        type,
        investedAmountInPaise: invPaise,
        currentValueInPaise: currPaise,
        units: parsedUnits,
        buyPriceInPaise: parsedBuyPrice,
        currentPriceInPaise: parsedCurrentPrice,
        investmentDate: toNoonUtcIso(startDate),
        startDate,
        expectedReturnRate: expectedReturnRate ? parseFloat(expectedReturnRate) : undefined,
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
        contributionDurationMonths: isRecurring ? contribMonths : undefined,
        holdingDurationMonths: holdMonths,
        paymentDayOfMonth: isRecurring ? payDay : undefined,
        maturityDate: addPreviewDates.maturityDate || undefined,
        notificationsEnabled: isRecurring ? notificationsEnabled : undefined,
        notes,
      });

      await refreshAll();
      setIsAddOpen(false);
      setFeedback({ type: 'success', message: `Investment "${name}" recorded successfully.` });
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message || 'Failed to record investment.' });
    } finally {
      setLoading(false);
    }
  };

  const handleUpdateInvestment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingInvestment) return;
    try {
      setLoading(true);
      setFeedback(null);

      const invPaise = Math.round((parseFloat(editInvestedAmountRupees) || 0) * 100);
      const currPaise = Math.round((parseFloat(editCurrentValuationRupees) || 0) * 100);

      if (invPaise < 0 || currPaise < 0) {
        setFeedback({ type: 'error', message: 'Invested principal and valuation cannot be negative.' });
        return;
      }

      const parsedUnits = editUnits ? parseFloat(editUnits) : undefined;
      const parsedBuyPrice = editBuyPriceRupees ? Math.round(parseFloat(editBuyPriceRupees) * 100) : undefined;
      const parsedCurrentPrice = editCurrentPriceRupees ? Math.round(parseFloat(editCurrentPriceRupees) * 100) : undefined;

      const contribPaise = editIsRecurring
        ? Math.round((parseFloat(editContributionAmountRupees) || 0) * 100)
        : undefined;
      if (editIsRecurring && (!contribPaise || contribPaise <= 0)) {
        setFeedback({ type: 'error', message: 'Recurring contribution amount must be greater than zero.' });
        return;
      }

      await api.updateInvestment(editingInvestment.id, {
        name: editName,
        type: editType,
        investedAmountInPaise: invPaise,
        currentValueInPaise: currPaise,
        units: parsedUnits,
        buyPriceInPaise: parsedBuyPrice,
        currentPriceInPaise: parsedCurrentPrice,
        expectedReturnRate: editExpectedReturnRate ? parseFloat(editExpectedReturnRate) : undefined,
        riskLevel: editRiskLevel,
        notes: editNotes,
        isRecurring: editIsRecurring,
        frequency: editIsRecurring ? editFrequency : undefined,
        contributionAmountInPaise: contribPaise,
        contributionDurationMonths: editIsRecurring ? Math.max(1, parseInt(editContributionDurationMonths, 10) || 12) : 0,
        holdingDurationMonths: Math.max(0, parseInt(editHoldingDurationMonths, 10) || 0),
        paymentDayOfMonth: editIsRecurring ? Math.min(31, Math.max(1, parseInt(editPaymentDayOfMonth, 10) || 1)) : undefined,
        startDate: editStartDate,
        maturityDate: editPreviewDates.maturityDate || undefined,
        defaultPaymentMethod: editDefaultMethod,
        defaultSourceAccountId: editDefaultMethod === 'Bank Account' ? editDefaultSourceId || null : null,
        defaultCreditCardId: editDefaultMethod === 'Credit Card' ? editDefaultCardId || null : null,
        notificationsEnabled: editNotificationsEnabled,
      });

      await refreshAll();
      setEditingInvestment(null);
      setFeedback({ type: 'success', message: `Investment "${editName}" updated (historical payments preserved).` });
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message || 'Failed to update investment.' });
    } finally {
      setLoading(false);
    }
  };

  const handleSaveQuickValuation = async (id: string) => {
    try {
      setLoading(true);
      const valPaise = Math.round((parseFloat(quickEditValuationRupees) || 0) * 100);
      if (valPaise < 0) {
        setFeedback({ type: 'error', message: 'Valuation cannot be negative.' });
        return;
      }
      await api.updateInvestmentValuation(id, valPaise);
      await refreshAll();
      setQuickEditingId(null);
      setFeedback({ type: 'success', message: 'Asset market valuation updated successfully.' });
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message || 'Failed to update valuation.' });
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteInvestment = async (id: string, assetName: string) => {
    if (confirm(`Delete investment holding "${assetName}"? This operation cannot be undone.`)) {
      try {
        setLoading(true);
        await api.deleteInvestment(id);
        await refreshAll();
        setFeedback({ type: 'success', message: `Investment "${assetName}" removed from portfolio.` });
      } catch (err: any) {
        setFeedback({ type: 'error', message: err.message || 'Failed to delete investment.' });
      } finally {
        setLoading(false);
      }
    }
  };

  const handleSnoozeOrDismiss = async (inv: IInvestment, periodKey: string, action: 'dismiss' | 'remind_later') => {
    try {
      setLoading(true);
      await api.updateInvestmentNotifications(inv.id, {
        action,
        periodKey,
        snoozeHours: 24,
      });
      await refreshAll();
      setFeedback({
        type: 'success',
        message:
          action === 'dismiss'
            ? `Dismissed ${periodKey} reminder for "${inv.name}".`
            : `Snoozed "${inv.name}" reminder for 24 hours.`,
      });
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message || 'Failed to update reminder.' });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="p-4 lg:p-8 space-y-6 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <TrendingUp className="w-5 h-5 text-blue-600" />
            Investment Portfolio &amp; SIP Management
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Tracks mutual funds, equities, gold, bonds, and recurring SIP lifecycles. Bank, Cash, and Credit Card contributions are tracked as asset allocations, never ordinary expenses.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          {webNotificationService.isSupported() && (
            <button
              type="button"
              onClick={() => void handleToggleBrowserNotifications()}
              className={`flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border transition-colors cursor-pointer ${
                browserSipEnabled && browserPerm === 'granted'
                  ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                  : 'border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              {browserSipEnabled && browserPerm === 'granted' ? (
                <Bell className="w-3.5 h-3.5" />
              ) : (
                <BellOff className="w-3.5 h-3.5" />
              )}
              <span>
                {browserSipEnabled
                  ? browserPerm === 'granted'
                    ? 'Browser SIP Alerts On'
                    : 'Enable Browser Alerts'
                  : 'Browser Alerts Off'}
              </span>
            </button>
          )}
          <button
            onClick={openAddModal}
            className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-500 text-white transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Add Investment / SIP</span>
          </button>
        </div>
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div className={`p-3.5 rounded-xl border text-xs flex items-center justify-between gap-2 ${
          feedback.type === 'success'
            ? 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
            : 'bg-red-50 dark:bg-red-950/60 border-red-200 dark:border-red-800 text-red-800 dark:text-red-300'
        }`}>
          <div className="flex items-center gap-2">
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />
            )}
            <span>{feedback.message}</span>
          </div>
          <button
            onClick={() => setFeedback(null)}
            className="p-1 hover:opacity-70 text-slate-400 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Active Due / Overdue SIP Reminder Strip */}
      {dueSipReminders.length > 0 && (
        <div className="p-4 rounded-xl bg-amber-50/90 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 space-y-2.5">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-bold text-amber-900 dark:text-amber-200 flex items-center gap-1.5">
              <Bell className="w-4 h-4 text-amber-600 dark:text-amber-400" />
              <span>Recurring SIP Contributions Due ({dueSipReminders.length})</span>
            </h2>
            <span className="text-[11px] text-amber-700 dark:text-amber-300">
              Reminders never mark contributions paid automatically
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {dueSipReminders.map(({ inv, summary }) => (
              <div
                key={inv.id}
                className="p-3 rounded-lg bg-white/90 dark:bg-slate-900/90 border border-amber-200/80 dark:border-amber-800/60 flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-slate-900 dark:text-white">{inv.name}</span>
                    {summary.nextPaymentStatus && <InvestmentStatusBadge status={summary.nextPaymentStatus} />}
                  </div>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    {summary.reminderPeriodKey} · Due {summary.nextDueDate ? formatDisplayDate(summary.nextDueDate) : '—'} ·{' '}
                    <strong className="font-mono text-slate-700 dark:text-slate-200">
                      {formatINR(inv.contributionAmountInPaise || inv.investedAmountInPaise)}
                    </strong>
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      setPayNowTarget({
                        investment: inv,
                        periodKey: summary.reminderPeriodKey || undefined,
                        dueDate: summary.nextDueDate || undefined,
                      })
                    }
                    className="px-2.5 py-1 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-semibold cursor-pointer"
                  >
                    Pay Now
                  </button>
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => void handleSnoozeOrDismiss(inv, summary.reminderPeriodKey!, 'remind_later')}
                    className="px-2 py-1 rounded-md border border-slate-300 dark:border-slate-700 text-[11px] hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    Later
                  </button>
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => void handleSnoozeOrDismiss(inv, summary.reminderPeriodKey!, 'dismiss')}
                    className="px-2 py-1 rounded-md border border-slate-300 dark:border-slate-700 text-[11px] text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Portfolio Totals Banner */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs">
          <span className="text-xs text-slate-500">Total Invested Principal</span>
          <div className="text-2xl font-bold font-mono text-slate-900 dark:text-white mt-1">
            {formatINR(totalInvestedPaise)}
          </div>
          <span className="text-[11px] text-slate-400">
            {recurringCount} active SIP plan{recurringCount !== 1 ? 's' : ''} ({formatINR(monthlySipCommitmentPaise)}/cycle)
          </span>
        </div>

        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs">
          <span className="text-xs text-slate-500">Current Portfolio Value</span>
          <div className="text-2xl font-bold font-mono text-blue-600 dark:text-blue-400 mt-1">
            {formatINR(totalCurrentPaise)}
          </div>
          <span className="text-[11px] text-slate-400">Latest recorded market valuation</span>
        </div>

        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs">
          <span className="text-xs text-slate-500">Total Profit / Loss</span>
          <div className={`text-2xl font-bold font-mono mt-1 ${totalGainLossPaise >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-500'}`}>
            {totalGainLossPaise >= 0 ? '+' : ''}{formatINR(totalGainLossPaise)}
          </div>
          <span className="text-[11px] text-slate-400">Unrealized portfolio gain/loss</span>
        </div>

        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs">
          <span className="text-xs text-slate-500">Net Portfolio Return</span>
          <div className={`text-2xl font-bold font-mono mt-1 ${returnPercentage >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-500'}`}>
            {returnPercentage >= 0 ? '+' : ''}{returnPercentage}%
          </div>
          <span className="text-[11px] text-slate-400">
            {formatMonthYearLabel(selectedMonthYear)} deposits: {formatINR(monthInvestmentDepositPaise)}
          </span>
        </div>
      </div>

      {/* Portfolio Allocation & Performance Chart */}
      <div key={`inv-chart-${selectedMonthYear}-${investments.length}`} className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs space-y-3 min-w-0">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-indigo-600" />
            Portfolio Invested vs Current Valuation by Asset Class
          </h3>
          <span className="text-xs font-mono text-slate-500">
            {investments.length} active holding{investments.length !== 1 ? 's' : ''}
          </span>
        </div>
        {invChartData.length === 0 ? (
          <div className="h-52 flex flex-col items-center justify-center text-xs text-slate-400 bg-slate-50/70 dark:bg-slate-800/30 rounded-xl border border-dashed border-slate-200 dark:border-slate-700">
            <Inbox className="w-6 h-6 mb-1.5 opacity-60" />
            <span>No investment holdings recorded yet.</span>
          </div>
        ) : (
          <div className="h-56 min-w-0">
            <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={210}>
              <BarChart data={invChartData}>
                <CartesianGrid strokeDasharray="3 3" opacity={0.2} />
                <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                <YAxis tickFormatter={(v) => (v >= 1000 ? `₹${Math.round(v / 1000)}k` : `₹${v}`)} tick={{ fontSize: 11 }} />
                <Tooltip formatter={(value: any) => [`₹${Number(value).toLocaleString('en-IN')}`, '']} />
                <Legend />
                <Bar dataKey="Invested" fill="#6366f1" radius={[4, 4, 0, 0]} isAnimationActive={false} />
                <Bar dataKey="Current" fill="#059669" radius={[4, 4, 0, 0]} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>

      {/* Investment Holdings & SIP Schedule Table */}
      <div className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id="holdings-table-caption" className="text-sm font-bold text-slate-900 dark:text-white">
            Active Asset Holdings &amp; Recurring SIP Plans
          </h3>
          <span className="text-[11px] text-slate-400">
            Click &ldquo;Pay Now&rdquo; to record a contribution via Bank, Card, or Cash
          </span>
        </div>

        {investments.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-400">
            No investment holdings recorded. Click &ldquo;Add Investment / SIP&rdquo; to log mutual funds, equities, gold, or recurring SIPs.
          </div>
        ) : (
          <div tabIndex={0} role="region" aria-labelledby="holdings-table-caption" className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-100 dark:border-slate-800 text-slate-400 text-left">
                  <th scope="col" className="pb-2.5 font-medium">Asset Name &amp; Lifecycle</th>
                  <th scope="col" className="pb-2.5 font-medium">Schedule &amp; Status</th>
                  <th scope="col" className="pb-2.5 font-medium text-right">Invested Principal</th>
                  <th scope="col" className="pb-2.5 font-medium text-right">Current Valuation</th>
                  <th scope="col" className="pb-2.5 font-medium text-right">Gain / Loss</th>
                  <th scope="col" className="pb-2.5 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
                {enrichedRows.map(({ inv, summary }) => {
                  const invested = Number(inv.investedAmountInPaise) || 0;
                  const current = Number(inv.currentValueInPaise) || 0;
                  const gain = current - invested;
                  const ret = invested > 0 ? ((gain / invested) * 100).toFixed(2) : '0.00';
                  const isQuickEditing = quickEditingId === inv.id;

                  return (
                    <tr key={inv.id} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/30">
                      <td className="py-3 pr-3 font-semibold text-slate-800 dark:text-slate-200">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setDetailInvestmentId(inv.id)}
                            className="text-left hover:text-blue-600 dark:hover:text-blue-400 cursor-pointer"
                          >
                            {inv.name}
                          </button>
                          <InvestmentStatusBadge status={summary.lifecycleStatus} />
                          {summary.isContributionCompleted && summary.lifecycleStatus !== 'Contribution Completed' && (
                            <InvestmentStatusBadge status="Contribution Completed" />
                          )}
                        </div>
                        <span className="block text-[11px] text-slate-400 font-normal mt-0.5">
                          {inv.type} · {inv.riskLevel}
                          {inv.units ? ` · ${inv.units} units` : ''}
                        </span>
                        {summary.maturityDate && (
                          <span className="block text-[10px] text-indigo-600 dark:text-indigo-400 font-normal">
                            Lifecycle: {formatDurationLabel(summary.totalLifecycleMonths)} · Matures {formatDisplayDate(summary.maturityDate)}
                          </span>
                        )}
                      </td>
                      <td className="py-3 pr-3">
                        {summary.isRecurring ? (
                          <div className="space-y-1">
                            <div className="flex items-center gap-1.5">
                              {summary.nextPaymentStatus && <InvestmentStatusBadge status={summary.nextPaymentStatus} />}
                              <span className="text-[11px] font-mono text-slate-600 dark:text-slate-300">
                                {formatINR(inv.contributionAmountInPaise || 0)}/{summary.frequency.toLowerCase()}
                              </span>
                            </div>
                            <span className="block text-[10px] text-slate-400">
                              {summary.nextDueDate
                                ? `Next: ${formatDisplayDate(summary.nextDueDate)}`
                                : `Completed (${summary.paidCount}/${summary.totalScheduledInstallments})`}
                              {inv.defaultPaymentMethod ? ` · ${inv.defaultPaymentMethod}` : ''}
                            </span>
                          </div>
                        ) : (
                          <span className="text-[11px] text-slate-400">One-Time / Lump Sum</span>
                        )}
                      </td>
                      <td className="py-3 text-right font-mono font-medium text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {formatINR(invested)}
                      </td>
                      <td className="py-3 text-right font-mono font-bold text-slate-900 dark:text-white whitespace-nowrap">
                        {isQuickEditing ? (
                          <div className="flex items-center justify-end gap-1">
                            <input
                              type="number"
                              step="any"
                              value={quickEditValuationRupees}
                              onChange={(e) => setQuickEditValuationRupees(e.target.value)}
                              className="w-24 px-1.5 py-0.5 border border-blue-500 rounded text-xs font-mono text-right bg-white dark:bg-slate-800"
                            />
                            <button
                              onClick={() => handleSaveQuickValuation(inv.id)}
                              disabled={loading}
                              className="px-2 py-0.5 bg-blue-600 text-white rounded text-[10px] hover:bg-blue-500 cursor-pointer"
                              title="Save valuation"
                            >
                              <Check className="w-3 h-3" />
                            </button>
                            <button
                              onClick={() => setQuickEditingId(null)}
                              className="px-1.5 py-0.5 border border-slate-300 dark:border-slate-700 rounded text-[10px] hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                              title="Cancel"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </div>
                        ) : (
                          <span>{formatINR(current)}</span>
                        )}
                      </td>
                      <td className={`py-3 text-right font-mono font-semibold whitespace-nowrap ${gain >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-500'}`}>
                        {gain >= 0 ? '+' : ''}{formatINR(gain)} ({gain >= 0 ? '+' : ''}{ret}%)
                      </td>
                      <td className="py-3 text-right whitespace-nowrap">
                        <div className="flex items-center justify-end gap-1">
                          <button
                            type="button"
                            onClick={() =>
                              setPayNowTarget({
                                investment: inv,
                                periodKey: summary.nextPeriodKey || undefined,
                                dueDate: summary.nextDueDate || undefined,
                              })
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-semibold cursor-pointer mr-1"
                            title="Pay Now / Record Contribution"
                          >
                            <Play className="w-3 h-3" />
                            <span>Pay Now</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setDetailInvestmentId(inv.id)}
                            title="SIP Schedule, Calendar & Lifecycle"
                            className="p-1.5 rounded-md text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 transition-colors cursor-pointer"
                          >
                            <Calendar className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditModal(inv)}
                            title="Edit investment & SIP settings"
                            className="p-1.5 rounded-md text-slate-400 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-950/40 transition-colors cursor-pointer"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setQuickEditingId(inv.id);
                              setQuickEditValuationRupees((current / 100).toString());
                            }}
                            title="Quick edit market valuation"
                            className="p-1.5 rounded-md text-slate-400 hover:text-purple-600 hover:bg-purple-50 dark:hover:bg-purple-950/40 transition-colors cursor-pointer"
                          >
                            <Sliders className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteInvestment(inv.id, inv.name)}
                            title="Delete investment asset"
                            className="p-1.5 rounded-md text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Pay Now Modal */}
      <InvestmentPayNowModal
        investment={payNowTarget?.investment || null}
        initialPeriodKey={payNowTarget?.periodKey}
        initialDueDate={payNowTarget?.dueDate}
        accounts={accounts}
        creditCards={creditCards}
        onClose={() => setPayNowTarget(null)}
        onSuccess={async (message) => {
          await refreshAll();
          setFeedback({ type: 'success', message });
        }}
      />

      {/* Detailed SIP Schedule, Calendar, History & Lifecycle Modal */}
      <InvestmentDetailModal
        investment={detailInvestment}
        accounts={accounts}
        creditCards={creditCards}
        onClose={() => setDetailInvestmentId(null)}
        onOpenPayNow={(inv, periodKey, dueDate) => setPayNowTarget({ investment: inv, periodKey, dueDate })}
        onRefresh={refreshAll}
        onFeedback={(f) => setFeedback(f)}
      />

      {/* Edit Investment & SIP Modal */}
      {editingInvestment && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="w-full max-w-xl bg-white dark:bg-slate-900 rounded-xl shadow-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-4 max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <Edit2 className="w-4 h-4 text-blue-600" />
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">Edit Investment &amp; Recurring SIP</h2>
              </div>
              <button
                type="button"
                onClick={() => setEditingInvestment(null)}
                className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleUpdateInvestment} className="space-y-3.5 text-xs">
              <div>
                <label className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">Asset Name</label>
                <input
                  type="text"
                  required
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">Asset Type</label>
                  <select
                    value={editType}
                    onChange={(e) => setEditType(e.target.value as IInvestment['type'])}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
                  >
                    <option value="Mutual Funds">Mutual Funds</option>
                    <option value="Stocks">Stocks</option>
                    <option value="Gold">Gold</option>
                    <option value="Bonds">Bonds</option>
                    <option value="Recurring Deposit">Recurring Deposit</option>
                    <option value="Fixed Deposit">Fixed Deposit</option>
                    <option value="Other Investments">Other Investments</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">Risk Tier</label>
                  <select
                    value={editRiskLevel}
                    onChange={(e) => setEditRiskLevel(e.target.value as IInvestment['riskLevel'])}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
                  >
                    <option value="Very Low Risk">Very Low Risk</option>
                    <option value="Low Risk">Low Risk</option>
                    <option value="Moderate Risk">Moderate Risk</option>
                    <option value="High Risk">High Risk</option>
                    <option value="Very High Risk">Very High Risk</option>
                  </select>
                </div>
              </div>

              <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700/60 space-y-2">
                <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">
                  Optional Unit Pricing (Auto-calculates totals)
                </span>
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block text-[11px] text-slate-600 dark:text-slate-400 mb-0.5">Units</label>
                    <input
                      type="number"
                      step="any"
                      value={editUnits}
                      onChange={(e) => handleEditUnitsChange(e.target.value)}
                      className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-600 dark:text-slate-400 mb-0.5">Buy Price (₹)</label>
                    <input
                      type="number"
                      step="any"
                      value={editBuyPriceRupees}
                      onChange={(e) => handleEditBuyPriceChange(e.target.value)}
                      className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-600 dark:text-slate-400 mb-0.5">Current Price (₹)</label>
                    <input
                      type="number"
                      step="any"
                      value={editCurrentPriceRupees}
                      onChange={(e) => handleEditCurrentPriceChange(e.target.value)}
                      className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                    />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">Invested Principal (₹)</label>
                  <input
                    type="number"
                    step="any"
                    required
                    value={editInvestedAmountRupees}
                    onChange={(e) => setEditInvestedAmountRupees(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">Current Valuation (₹)</label>
                  <input
                    type="number"
                    step="any"
                    required
                    value={editCurrentValuationRupees}
                    onChange={(e) => setEditCurrentValuationRupees(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                  />
                </div>
              </div>

              {/* Recurring SIP Config Section */}
              <div className="p-3.5 rounded-xl bg-indigo-50/50 dark:bg-indigo-950/30 border border-indigo-200/70 dark:border-indigo-800/60 space-y-3">
                <label className="flex items-center justify-between cursor-pointer">
                  <span className="font-bold text-indigo-900 dark:text-indigo-200 flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5" />
                    Enable Recurring SIP Schedule &amp; Lifecycle
                  </span>
                  <input
                    type="checkbox"
                    checked={editIsRecurring}
                    onChange={(e) => setEditIsRecurring(e.target.checked)}
                    className="w-4 h-4"
                  />
                </label>

                {editIsRecurring && (
                  <div className="space-y-3 pt-1">
                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <label className="block text-[11px] font-semibold mb-1">Frequency</label>
                        <select
                          value={editFrequency}
                          onChange={(e) => setEditFrequency(e.target.value as InvestmentSipFrequency)}
                          className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                        >
                          {SIP_FREQUENCIES.map((f) => (
                            <option key={f} value={f}>{f}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold mb-1">SIP Amount (₹)</label>
                        <input
                          type="number"
                          step="any"
                          value={editContributionAmountRupees}
                          onChange={(e) => setEditContributionAmountRupees(e.target.value)}
                          className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold mb-1">Pay Day (1–31)</label>
                        <input
                          type="number"
                          min={1}
                          max={31}
                          value={editPaymentDayOfMonth}
                          onChange={(e) => setEditPaymentDayOfMonth(e.target.value)}
                          className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <label className="block text-[11px] font-semibold mb-1">Start Date</label>
                        <input
                          type="date"
                          value={editStartDate}
                          onChange={(e) => setEditStartDate(e.target.value)}
                          className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold mb-1">Contribution (Months)</label>
                        <input
                          type="number"
                          min={1}
                          value={editContributionDurationMonths}
                          onChange={(e) => setEditContributionDurationMonths(e.target.value)}
                          className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold mb-1">Holding (Months)</label>
                        <input
                          type="number"
                          min={0}
                          value={editHoldingDurationMonths}
                          onChange={(e) => setEditHoldingDurationMonths(e.target.value)}
                          className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[11px] font-semibold mb-1">Default Method</label>
                        <select
                          value={editDefaultMethod}
                          onChange={(e) => setEditDefaultMethod(e.target.value as any)}
                          className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                        >
                          <option value="Bank Account">Bank Account</option>
                          <option value="Credit Card">Credit Card</option>
                          <option value="Cash">Cash</option>
                        </select>
                      </div>
                      {editDefaultMethod === 'Bank Account' && (
                        <div>
                          <label className="block text-[11px] font-semibold mb-1">Default Bank</label>
                          <select
                            value={editDefaultSourceId}
                            onChange={(e) => setEditDefaultSourceId(e.target.value)}
                            className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                          >
                            <option value="">Select at payment</option>
                            {activeAccounts.map((a) => (
                              <option key={a.id} value={a.id}>{a.bankName}</option>
                            ))}
                          </select>
                        </div>
                      )}
                      {editDefaultMethod === 'Credit Card' && (
                        <div>
                          <label className="block text-[11px] font-semibold mb-1">Default Card</label>
                          <select
                            value={editDefaultCardId}
                            onChange={(e) => setEditDefaultCardId(e.target.value)}
                            className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                          >
                            <option value="">Select at payment</option>
                            {activeCards.map((c) => (
                              <option key={c.id} value={c.id}>{c.cardName} (•••• {c.lastFourDigits})</option>
                            ))}
                          </select>
                        </div>
                      )}
                    </div>

                    <div className="flex items-center justify-between text-[11px] text-indigo-800 dark:text-indigo-200 bg-white/70 dark:bg-slate-900/60 p-2 rounded-lg">
                      <span>
                        Contrib End: <strong className="font-mono">{editPreviewDates.contributionEndDate || '—'}</strong> · Maturity: <strong className="font-mono">{editPreviewDates.maturityDate || '—'}</strong>
                      </span>
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={editNotificationsEnabled}
                          onChange={(e) => setEditNotificationsEnabled(e.target.checked)}
                        />
                        <span>Reminders</span>
                      </label>
                    </div>
                  </div>
                )}
              </div>

              <div>
                <label className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">Notes &amp; Portfolio Comments</label>
                <input
                  type="text"
                  placeholder="e.g. SIP registered on Zerodha"
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                />
              </div>

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingInvestment(null)}
                  disabled={loading}
                  className="flex-1 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={loading}
                  className="flex-1 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  {loading ? 'Saving...' : 'Update Investment'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add Investment / SIP Modal */}
      {isAddOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="w-full max-w-xl bg-white dark:bg-slate-900 rounded-xl shadow-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-4 max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-slate-800">
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">Record Investment / SIP Plan</h2>
              <button
                type="button"
                onClick={() => setIsAddOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateInvestment} className="space-y-3.5 text-xs">
              {/* Holding vs Recurring SIP Toggle */}
              <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
                <button
                  type="button"
                  onClick={() => setIsRecurring(false)}
                  className={`py-1.5 rounded-md font-semibold cursor-pointer ${
                    !isRecurring ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs' : 'text-slate-500'
                  }`}
                >
                  One-Time / Lump Sum
                </button>
                <button
                  type="button"
                  onClick={() => setIsRecurring(true)}
                  className={`py-1.5 rounded-md font-semibold cursor-pointer ${
                    isRecurring ? 'bg-white dark:bg-slate-700 text-blue-600 dark:text-blue-400 shadow-xs' : 'text-slate-500'
                  }`}
                >
                  Recurring SIP Plan
                </button>
              </div>

              <div>
                <label className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">Asset Name</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Parag Parikh Flexi Cap Fund"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">Type</label>
                  <select
                    value={type}
                    onChange={(e) => setType(e.target.value as IInvestment['type'])}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  >
                    <option value="Mutual Funds">Mutual Funds</option>
                    <option value="Stocks">Stocks</option>
                    <option value="Gold">Gold</option>
                    <option value="Bonds">Bonds</option>
                    <option value="Recurring Deposit">Recurring Deposit</option>
                    <option value="Fixed Deposit">Fixed Deposit</option>
                    <option value="Other Investments">Other Investments</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">Risk Tier</label>
                  <select
                    value={riskLevel}
                    onChange={(e) => setRiskLevel(e.target.value as IInvestment['riskLevel'])}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  >
                    <option value="Very Low Risk">Very Low Risk</option>
                    <option value="Low Risk">Low Risk</option>
                    <option value="Moderate Risk">Moderate Risk</option>
                    <option value="High Risk">High Risk</option>
                    <option value="Very High Risk">Very High Risk</option>
                  </select>
                </div>
              </div>

              {isRecurring && (
                <div className="p-3.5 rounded-xl bg-indigo-50/50 dark:bg-indigo-950/30 border border-indigo-200/70 dark:border-indigo-800/60 space-y-3">
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="block text-[11px] font-semibold mb-1">Frequency</label>
                      <select
                        value={frequency}
                        onChange={(e) => setFrequency(e.target.value as InvestmentSipFrequency)}
                        className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                      >
                        {SIP_FREQUENCIES.map((f) => (
                          <option key={f} value={f}>{f}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold mb-1">SIP Amount (₹)</label>
                      <input
                        type="number"
                        step="any"
                        required
                        placeholder="5000"
                        value={contributionAmountRupees}
                        onChange={(e) => {
                          setContributionAmountRupees(e.target.value);
                          if (!investedAmountRupees) setInvestedAmountRupees(e.target.value);
                        }}
                        className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold mb-1">Pay Day (1–31)</label>
                      <input
                        type="number"
                        min={1}
                        max={31}
                        value={paymentDayOfMonth}
                        onChange={(e) => setPaymentDayOfMonth(e.target.value)}
                        className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="block text-[11px] font-semibold mb-1">Start Date</label>
                      <input
                        type="date"
                        value={startDate}
                        onChange={(e) => setStartDate(e.target.value)}
                        className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold mb-1">Contrib (Months)</label>
                      <input
                        type="number"
                        min={1}
                        value={contributionDurationMonths}
                        onChange={(e) => setContributionDurationMonths(e.target.value)}
                        className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold mb-1">Holding (Months)</label>
                      <input
                        type="number"
                        min={0}
                        value={holdingDurationMonths}
                        onChange={(e) => setHoldingDurationMonths(e.target.value)}
                        className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                      />
                    </div>
                  </div>

                  <div className="p-2.5 rounded-lg bg-white/80 dark:bg-slate-900/60 border border-indigo-200/60 dark:border-indigo-800/40 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <span>
                      Lifecycle: <strong>{formatDurationLabel(addPreviewDates.totalLifecycleMonths)}</strong> · Contrib Ends:{' '}
                      <strong className="font-mono">{addPreviewDates.contributionEndDate || '—'}</strong> · Matures:{' '}
                      <strong className="font-mono">{addPreviewDates.maturityDate || '—'}</strong>
                    </span>
                    <label className="flex items-center gap-1.5 cursor-pointer font-semibold">
                      <input
                        type="checkbox"
                        checked={notificationsEnabled}
                        onChange={(e) => setNotificationsEnabled(e.target.checked)}
                      />
                      <span>Monthly Reminders</span>
                    </label>
                  </div>
                </div>
              )}

              {/* Units & Pricing fields */}
              <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700/60 space-y-2">
                <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">
                  Optional Unit Pricing (Auto-calculates totals)
                </span>
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block text-[11px] text-slate-600 dark:text-slate-400 mb-0.5">Units</label>
                    <input
                      type="number"
                      step="any"
                      placeholder="e.g. 50"
                      value={units}
                      onChange={(e) => handleUnitsChange(e.target.value)}
                      className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-600 dark:text-slate-400 mb-0.5">Buy Price (₹)</label>
                    <input
                      type="number"
                      step="any"
                      placeholder="e.g. 100"
                      value={buyPriceRupees}
                      onChange={(e) => handleBuyPriceChange(e.target.value)}
                      className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-600 dark:text-slate-400 mb-0.5">Current Price (₹)</label>
                    <input
                      type="number"
                      step="any"
                      placeholder="e.g. 115"
                      value={currentPriceRupees}
                      onChange={(e) => handleCurrentPriceChange(e.target.value)}
                      className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                    />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">
                    {isRecurring ? 'Initial Contribution (₹)' : 'Invested Principal (₹)'}
                  </label>
                  <input
                    type="number"
                    step="any"
                    required
                    placeholder="5000"
                    value={investedAmountRupees || contributionAmountRupees}
                    onChange={(e) => setInvestedAmountRupees(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">Current Valuation (₹)</label>
                  <input
                    type="number"
                    step="any"
                    placeholder="Leave empty if same"
                    value={currentValuationRupees}
                    onChange={(e) => setCurrentValuationRupees(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                  />
                </div>
              </div>

              {/* Payment Method (Bank Account, Credit Card, Cash, or Existing/External) */}
              <div className="space-y-2">
                <span className="block font-semibold text-slate-700 dark:text-slate-300">
                  Initial Funding Payment Method
                </span>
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
                      onClick={() => setFundingMethod(id)}
                      className={`py-2 px-2 rounded-lg border text-[11px] font-semibold flex items-center justify-center gap-1 cursor-pointer ${
                        fundingMethod === id
                          ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
                          : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      <span>{label}</span>
                    </button>
                  ))}
                </div>

                {fundingMethod === 'Bank Account' && (
                  <select
                    value={sourceAccountId}
                    onChange={(e) => setSourceAccountId(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  >
                    <option value="">Select Bank Account</option>
                    {activeAccounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.bankName} ({formatINR(a.balanceInPaise)})
                      </option>
                    ))}
                  </select>
                )}

                {fundingMethod === 'Credit Card' && (
                  <select
                    value={creditCardId}
                    onChange={(e) => setCreditCardId(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  >
                    <option value="">Select Credit Card</option>
                    {activeCards.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.cardName} (•••• {c.lastFourDigits}) · Avail: {formatINR(c.availableCreditInPaise)}
                      </option>
                    ))}
                  </select>
                )}

                <span className="text-[11px] text-slate-400 block">
                  {fundingMethod === 'none'
                    ? 'Records existing holding without debiting any bank, cash, or card balance.'
                    : 'Records an investment allocation transaction (never counted as an ordinary monthly expense).'}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">Reference (Optional)</label>
                  <input
                    type="text"
                    placeholder="Folio / UTR / Ref"
                    value={reference}
                    onChange={(e) => setReference(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1 text-slate-700 dark:text-slate-300">Notes</label>
                  <input
                    type="text"
                    placeholder="e.g. Monthly SIP"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  />
                </div>
              </div>

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsAddOpen(false)}
                  className="flex-1 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={loading}
                  className="flex-1 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  {loading ? 'Saving...' : 'Record Investment'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
