import React, { useState, useMemo, useEffect } from 'react';
import {
  Landmark,
  Plus,
  Bell,
  Trash2,
  CheckCircle2,
  Eye,
  Edit3,
  ArrowDownToLine,
  AlertTriangle,
  Wallet,
  RotateCcw,
  Calendar,
  X
} from 'lucide-react';
import { useFinancial } from '../context/FinancialContext';
import { useNetwork } from '../context/NetworkContext';
import { api, formatINR } from '../services/api';
import { IFixedDeposit } from '../types';
import { extractCalendarDate, formatDisplayDate, getLocalDateString, toNoonUtcIso } from '../utils/dateUtils';

type FDStatusFilter = 'All' | 'Active' | 'Matured' | 'Withdrawn';

function computeCompoundInterestPaise(
  principalPaise: number,
  annualRatePercent: number,
  frequency: 'Monthly' | 'Quarterly' | 'Half-Yearly' | 'Annually',
  durationMonths: number
): number {
  if (principalPaise <= 0 || annualRatePercent < 0 || durationMonths <= 0) return 0;
  const r = annualRatePercent / 100;
  const n = frequency === 'Monthly' ? 12 : frequency === 'Quarterly' ? 4 : frequency === 'Half-Yearly' ? 2 : 1;
  const t = durationMonths / 12;
  const maturityPaise = Math.round(principalPaise * Math.pow(1 + r / n, n * t));
  return Math.max(0, maturityPaise - principalPaise);
}

function getEffectiveFDStatus(fd: IFixedDeposit): 'Active' | 'Matured' | 'Withdrawn' {
  if (fd.status === 'Withdrawn' || fd.status === 'Closed' || fd.withdrawnAt) {
    return 'Withdrawn';
  }
  if (fd.status === 'Matured') {
    return 'Matured';
  }
  const matTime = new Date(fd.maturityDate).getTime();
  if (!isNaN(matTime) && matTime <= Date.now()) {
    return 'Matured';
  }
  return 'Active';
}

function estimateAccruedPrematureInterestPaise(fd: IFixedDeposit, withdrawalDateStr: string): number {
  const startMs = new Date(fd.startDate).getTime();
  const matMs = new Date(fd.maturityDate).getTime();
  const wMs = new Date(withdrawalDateStr || Date.now()).getTime();
  if (isNaN(startMs) || isNaN(matMs) || isNaN(wMs) || matMs <= startMs) {
    return 0;
  }
  const elapsedFraction = Math.max(0, Math.min(1, (wMs - startMs) / (matMs - startMs)));
  const yearsElapsed = (fd.durationMonths / 12) * elapsedFraction;
  if (yearsElapsed <= 0) return 0;
  const r = fd.interestRate / 100;
  const n =
    fd.compoundingFrequency === 'Monthly'
      ? 12
      : fd.compoundingFrequency === 'Quarterly'
      ? 4
      : fd.compoundingFrequency === 'Half-Yearly'
      ? 2
      : 1;
  const accrued = Math.round(fd.principalInPaise * (Math.pow(1 + r / n, n * yearsElapsed) - 1));
  return Math.max(0, Math.min(fd.interestEarnedInPaise, accrued));
}

export const FixedDepositsView: React.FC = () => {
  const { fixedDeposits, accounts, cash, refreshAll } = useFinancial();
  const { isOffline } = useNetwork();

  const activeAccounts = useMemo(
    () => accounts.filter(a => a.isActive !== false && a.status !== 'Closed'),
    [accounts]
  );

  const [statusFilter, setStatusFilter] = useState<FDStatusFilter>('All');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [loading, setLoading] = useState(false);

  // Create FD Modal State
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [bankName, setBankName] = useState('HDFC Bank');
  const [fdName, setFdName] = useState('');
  const [principalRupees, setPrincipalRupees] = useState('');
  const [interestRate, setInterestRate] = useState('7.5');
  const [compoundingFrequency, setCompoundingFrequency] = useState<'Monthly' | 'Quarterly' | 'Half-Yearly' | 'Annually'>('Quarterly');
  const [durationMonths, setDurationMonths] = useState('12');
  const [startDate, setStartDate] = useState(getLocalDateString());
  const [customProfitRupees, setCustomProfitRupees] = useState('');
  const [isAddProfitManual, setIsAddProfitManual] = useState(false);
  const [sourceAccountId, setSourceAccountId] = useState(activeAccounts[0]?.id || '');
  const [autoRenewal, setAutoRenewal] = useState(false);
  const [fdNotes, setFdNotes] = useState('');

  // View Details Modal
  const [viewingFD, setViewingFD] = useState<IFixedDeposit | null>(null);

  // Edit FD Modal
  const [editingFD, setEditingFD] = useState<IFixedDeposit | null>(null);
  const [editBankName, setEditBankName] = useState('');
  const [editFdName, setEditFdName] = useState('');
  const [editPrincipalRupees, setEditPrincipalRupees] = useState('');
  const [editInterestRate, setEditInterestRate] = useState('');
  const [editCompounding, setEditCompounding] = useState<'Monthly' | 'Quarterly' | 'Half-Yearly' | 'Annually'>('Quarterly');
  const [editDurationMonths, setEditDurationMonths] = useState('');
  const [editStartDate, setEditStartDate] = useState('');
  const [editExpectedProfitRupees, setEditExpectedProfitRupees] = useState('');
  const [editProfitType, setEditProfitType] = useState<'estimated' | 'actual'>('estimated');
  const [editAutoRenewal, setEditAutoRenewal] = useState(false);
  const [editNotes, setEditNotes] = useState('');
  const [editError, setEditError] = useState<string | null>(null);

  // Withdraw FD Modal
  const [withdrawingFD, setWithdrawingFD] = useState<IFixedDeposit | null>(null);
  const [withdrawalType, setWithdrawalType] = useState<'premature' | 'maturity'>('premature');
  const [withdrawEarnedInterestRupees, setWithdrawEarnedInterestRupees] = useState('0');
  const [withdrawPenaltyRupees, setWithdrawPenaltyRupees] = useState('0');
  const [withdrawOtherChargesRupees, setWithdrawOtherChargesRupees] = useState('0');
  const [withdrawChargesType, setWithdrawChargesType] = useState<'estimated' | 'bank_confirmed'>('estimated');
  const [withdrawProfitType, setWithdrawProfitType] = useState<'estimated' | 'actual'>('estimated');
  const [withdrawDestType, setWithdrawDestType] = useState<'bank' | 'cash'>('bank');
  const [withdrawDestAccountId, setWithdrawDestAccountId] = useState(activeAccounts[0]?.id || '');
  const [withdrawDate, setWithdrawDate] = useState(getLocalDateString());
  const [withdrawNotes, setWithdrawNotes] = useState('');
  const [prematureConfirmed, setPrematureConfirmed] = useState(false);
  const [withdrawError, setWithdrawError] = useState<string | null>(null);

  // Delete FD Confirmation Modal
  const [deletingFD, setDeletingFD] = useState<IFixedDeposit | null>(null);

  useEffect(() => {
    if (activeAccounts.length > 0) {
      if (!sourceAccountId || !activeAccounts.some(a => a.id === sourceAccountId)) {
        setSourceAccountId(activeAccounts[0].id);
      }
      if (!withdrawDestAccountId || !activeAccounts.some(a => a.id === withdrawDestAccountId)) {
        setWithdrawDestAccountId(activeAccounts[0].id);
      }
    }
  }, [activeAccounts, sourceAccountId, withdrawDestAccountId]);

  // Live Add FD Calculator
  const addPrincipalPaise = Math.round((parseFloat(principalRupees) || 0) * 100);
  const addRateNum = parseFloat(interestRate) || 0;
  const addDurationNum = parseInt(durationMonths, 10) || 0;
  const addFormulaProfitPaise = computeCompoundInterestPaise(addPrincipalPaise, addRateNum, compoundingFrequency, addDurationNum);

  useEffect(() => {
    if (!isAddProfitManual) {
      setCustomProfitRupees(addPrincipalPaise > 0 ? (addFormulaProfitPaise / 100).toFixed(2) : '');
    }
  }, [addPrincipalPaise, addFormulaProfitPaise, isAddProfitManual]);

  const addEffectiveProfitPaise =
    isAddProfitManual && customProfitRupees !== ''
      ? Math.round((parseFloat(customProfitRupees) || 0) * 100)
      : addFormulaProfitPaise;
  const addMaturityPaise = addPrincipalPaise + Math.max(0, addEffectiveProfitPaise);

  // Live Edit FD Calculator
  const editPrincipalPaise = Math.round((parseFloat(editPrincipalRupees) || 0) * 100);
  const editRateNum = parseFloat(editInterestRate) || 0;
  const editDurationNum = parseInt(editDurationMonths, 10) || 0;
  const editFormulaProfitPaise = computeCompoundInterestPaise(editPrincipalPaise, editRateNum, editCompounding, editDurationNum);
  const editCustomProfitPaise = Math.round((parseFloat(editExpectedProfitRupees) || 0) * 100);
  const editMaturityPaise = editPrincipalPaise + Math.max(0, editCustomProfitPaise);

  // Live Withdraw FD Calculator
  const withdrawEarnedPaise = Math.round((parseFloat(withdrawEarnedInterestRupees) || 0) * 100);
  const withdrawPenaltyPaise = Math.round((parseFloat(withdrawPenaltyRupees) || 0) * 100);
  const withdrawOtherPaise = Math.round((parseFloat(withdrawOtherChargesRupees) || 0) * 100);
  const withdrawNetPaise = withdrawingFD
    ? withdrawingFD.principalInPaise + withdrawEarnedPaise - withdrawPenaltyPaise - withdrawOtherPaise
    : 0;

  const openCreateModal = () => {
    setBankName('HDFC Bank');
    setFdName('');
    setPrincipalRupees('');
    setInterestRate('7.5');
    setCompoundingFrequency('Quarterly');
    setDurationMonths('12');
    setStartDate(getLocalDateString());
    setCustomProfitRupees('');
    setIsAddProfitManual(false);
    setAutoRenewal(false);
    setFdNotes('');
    setFeedback(null);
    setIsAddOpen(true);
  };

  const openEditModal = (fd: IFixedDeposit) => {
    setEditingFD(fd);
    setEditBankName(fd.bankName);
    setEditFdName(fd.fdName);
    setEditPrincipalRupees((fd.principalInPaise / 100).toString());
    setEditInterestRate(fd.interestRate.toString());
    setEditCompounding(fd.compoundingFrequency);
    setEditDurationMonths(fd.durationMonths.toString());
    setEditStartDate(extractCalendarDate(fd.startDate) || getLocalDateString());
    setEditExpectedProfitRupees((fd.interestEarnedInPaise / 100).toFixed(2));
    setEditProfitType(fd.profitType === 'actual' ? 'actual' : 'estimated');
    setEditAutoRenewal(Boolean(fd.autoRenewal));
    setEditNotes(fd.notes || '');
    setEditError(null);
  };

  const openWithdrawModal = (fd: IFixedDeposit, forcedMode?: 'premature' | 'maturity') => {
    const effStatus = getEffectiveFDStatus(fd);
    if (effStatus === 'Withdrawn') return;
    const mode = forcedMode || (effStatus === 'Matured' ? 'maturity' : 'premature');
    const todayStr = getLocalDateString();

    setWithdrawingFD(fd);
    setWithdrawalType(mode);
    setWithdrawDate(todayStr);

    if (mode === 'maturity') {
      setWithdrawEarnedInterestRupees((fd.interestEarnedInPaise / 100).toFixed(2));
      setWithdrawProfitType('actual');
    } else {
      const accruedPaise = estimateAccruedPrematureInterestPaise(fd, todayStr);
      setWithdrawEarnedInterestRupees((accruedPaise / 100).toFixed(2));
      setWithdrawProfitType('estimated');
    }

    setWithdrawPenaltyRupees('0');
    setWithdrawOtherChargesRupees('0');
    setWithdrawChargesType('estimated');
    setWithdrawDestType(activeAccounts.length > 0 ? 'bank' : 'cash');
    if (activeAccounts.length > 0) {
      setWithdrawDestAccountId(activeAccounts[0].id);
    }
    setWithdrawNotes('');
    setPrematureConfirmed(false);
    setWithdrawError(null);
  };

  const switchWithdrawMode = (nextMode: 'premature' | 'maturity') => {
    if (!withdrawingFD) return;
    setWithdrawalType(nextMode);
    setWithdrawError(null);
    setPrematureConfirmed(false);
    if (nextMode === 'maturity') {
      setWithdrawEarnedInterestRupees((withdrawingFD.interestEarnedInPaise / 100).toFixed(2));
      setWithdrawProfitType('actual');
    } else {
      const accruedPaise = estimateAccruedPrematureInterestPaise(withdrawingFD, withdrawDate);
      setWithdrawEarnedInterestRupees((accruedPaise / 100).toFixed(2));
      setWithdrawProfitType('estimated');
    }
  };

  const handleCreateFD = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;

    const pNum = parseFloat(principalRupees);
    const rNum = parseFloat(interestRate);
    const dNum = parseInt(durationMonths, 10);
    const profitNum = isAddProfitManual && customProfitRupees !== '' ? parseFloat(customProfitRupees) : addFormulaProfitPaise / 100;

    if (isNaN(pNum) || pNum <= 0) {
      alert('Principal amount must be greater than zero.');
      return;
    }
    if (isNaN(rNum) || rNum < 0) {
      alert('Interest rate cannot be negative.');
      return;
    }
    if (isNaN(dNum) || dNum <= 0) {
      alert('Tenure duration must be greater than zero.');
      return;
    }
    if (isNaN(profitNum) || profitNum < 0) {
      alert('Expected profit / interest cannot be negative.');
      return;
    }

    try {
      setLoading(true);
      await api.createFixedDeposit({
        bankName: bankName.trim(),
        fdName: (fdName || `${bankName} Fixed Deposit`).trim(),
        principalInPaise: Math.round(pNum * 100),
        interestRate: rNum,
        compoundingFrequency,
        durationMonths: dNum,
        startDate: toNoonUtcIso(startDate),
        autoRenewal,
        sourceAccountId: sourceAccountId || undefined,
        customProfitInPaise: isAddProfitManual ? Math.round(profitNum * 100) : undefined,
        profitType: 'estimated',
        notes: fdNotes.trim() || undefined
      });
      await refreshAll();
      setIsAddOpen(false);
      setFeedback({ type: 'success', message: `Fixed Deposit "${fdName || bankName}" created successfully.` });
    } catch (err: any) {
      alert(err.message || 'Failed to create Fixed Deposit');
    } finally {
      setLoading(false);
    }
  };

  const handleUpdateFD = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingFD || loading) return;
    setEditError(null);

    const pNum = parseFloat(editPrincipalRupees);
    const rNum = parseFloat(editInterestRate);
    const dNum = parseInt(editDurationMonths, 10);
    const profitNum = parseFloat(editExpectedProfitRupees);

    if (isNaN(pNum) || pNum <= 0) {
      setEditError('Principal amount must be greater than zero.');
      return;
    }
    if (isNaN(rNum) || rNum < 0) {
      setEditError('Interest rate cannot be negative.');
      return;
    }
    if (isNaN(dNum) || dNum <= 0) {
      setEditError('Tenure duration must be greater than zero.');
      return;
    }
    if (isNaN(profitNum) || profitNum < 0) {
      setEditError('Expected profit / interest cannot be negative.');
      return;
    }

    try {
      setLoading(true);
      await api.updateFixedDeposit(editingFD.id, {
        bankName: editBankName.trim(),
        fdName: editFdName.trim(),
        principalInPaise: Math.round(pNum * 100),
        interestRate: rNum,
        compoundingFrequency: editCompounding,
        durationMonths: dNum,
        startDate: toNoonUtcIso(editStartDate),
        customProfitInPaise: Math.round(profitNum * 100),
        profitType: editProfitType,
        autoRenewal: editAutoRenewal,
        notes: editNotes.trim()
      });
      await refreshAll();
      setEditingFD(null);
      setFeedback({ type: 'success', message: `Updated "${editFdName}" and recalculated maturity payout.` });
    } catch (err: any) {
      setEditError(err.message || 'Failed to update Fixed Deposit');
    } finally {
      setLoading(false);
    }
  };

  const handleWithdrawFD = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!withdrawingFD || loading) return;
    setWithdrawError(null);

    const earnedNum = parseFloat(withdrawEarnedInterestRupees);
    const penaltyNum = parseFloat(withdrawPenaltyRupees || '0');
    const otherNum = parseFloat(withdrawOtherChargesRupees || '0');

    if (isNaN(earnedNum) || earnedNum < 0) {
      setWithdrawError('Earned interest / profit cannot be negative.');
      return;
    }
    if (isNaN(penaltyNum) || penaltyNum < 0) {
      setWithdrawError('Penalty cannot be negative.');
      return;
    }
    if (isNaN(otherNum) || otherNum < 0) {
      setWithdrawError('Other charges cannot be negative.');
      return;
    }
    if (withdrawalType === 'premature' && !prematureConfirmed) {
      setWithdrawError('Please confirm the premature withdrawal warning before proceeding.');
      return;
    }
    if (withdrawNetPaise <= 0) {
      setWithdrawError('Net withdrawal amount must be greater than ₹0 after deductions.');
      return;
    }
    if (withdrawDestType === 'bank' && !withdrawDestAccountId) {
      setWithdrawError('Please select a destination bank account.');
      return;
    }

    try {
      setLoading(true);
      await api.withdrawFixedDeposit(withdrawingFD.id, {
        withdrawalType,
        earnedInterestInPaise: Math.round(earnedNum * 100),
        penaltyInPaise: Math.round(penaltyNum * 100),
        otherChargesInPaise: Math.round(otherNum * 100),
        chargesType: withdrawChargesType,
        profitType: withdrawProfitType,
        destinationType: withdrawDestType,
        destinationAccountId: withdrawDestType === 'bank' ? withdrawDestAccountId : undefined,
        withdrawalDate: toNoonUtcIso(withdrawDate),
        notes: withdrawNotes.trim() || undefined
      });
      await refreshAll();
      setWithdrawingFD(null);
      setFeedback({
        type: 'success',
        message: `Withdrew ${formatINR(withdrawNetPaise, true)} from "${withdrawingFD.fdName}" into ${
          withdrawDestType === 'cash' ? 'Cash in Hand' : 'selected bank account'
        }.`
      });
    } catch (err: any) {
      setWithdrawError(err.message || 'FD withdrawal failed');
    } finally {
      setLoading(false);
    }
  };

  const handleConfirmDeleteFD = async () => {
    if (!deletingFD || loading) return;
    try {
      setLoading(true);
      await api.deleteFixedDeposit(deletingFD.id);
      await refreshAll();
      setFeedback({ type: 'success', message: `Fixed Deposit "${deletingFD.fdName}" removed.` });
      setDeletingFD(null);
    } catch (err: any) {
      setFeedback({ type: 'error', message: err.message || 'Failed to delete Fixed Deposit.' });
    } finally {
      setLoading(false);
    }
  };

  const activeOrMaturedFDs = useMemo(
    () => fixedDeposits.filter(f => getEffectiveFDStatus(f) !== 'Withdrawn'),
    [fixedDeposits]
  );
  const withdrawnFDs = useMemo(
    () => fixedDeposits.filter(f => getEffectiveFDStatus(f) === 'Withdrawn'),
    [fixedDeposits]
  );

  const filteredFDs = useMemo(() => {
    if (statusFilter === 'All') return fixedDeposits;
    return fixedDeposits.filter(f => getEffectiveFDStatus(f) === statusFilter);
  }, [fixedDeposits, statusFilter]);

  const totalPrincipalPaise = activeOrMaturedFDs.reduce((sum, f) => sum + f.principalInPaise, 0);
  const totalMaturityPaise = activeOrMaturedFDs.reduce((sum, f) => sum + f.maturityAmountInPaise, 0);
  const totalInterestEarnedPaise = totalMaturityPaise - totalPrincipalPaise;
  const totalWithdrawnProceedsPaise = withdrawnFDs.reduce(
    (sum, f) => sum + (f.netWithdrawalAmountInPaise ?? f.maturityAmountInPaise),
    0
  );

  const getAccountName = (id?: string) => {
    if (!id) return 'Bank Account';
    const found = accounts.find(a => a.id === id);
    return found ? `${found.bankName} (${found.accountNickname})` : id;
  };

  return (
    <div className="p-4 lg:p-8 space-y-6 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Landmark className="w-5 h-5 text-indigo-600" />
            Fixed Deposit (FD) Management &amp; Maturity Tracking
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Manage FD terms, customize expected profit, and process premature or maturity withdrawals with transparent charge breakdowns.
          </p>
        </div>

        <button
          onClick={openCreateModal}
          className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white transition-colors self-start sm:self-auto cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>New Fixed Deposit</span>
        </button>
      </div>

      {feedback && (
        <div
          className={`p-3 rounded-lg border text-xs font-medium flex items-center justify-between gap-2 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
              : 'bg-red-50 dark:bg-red-950/60 border-red-200 dark:border-red-800 text-red-700 dark:text-red-300'
          }`}
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{feedback.message}</span>
          </div>
          <button onClick={() => setFeedback(null)} className="text-xs font-bold opacity-70 hover:opacity-100">
            ✕
          </button>
        </div>
      )}

      {/* Metric Banner */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs">
          <span className="text-xs text-slate-500">Active FD Principal</span>
          <div className="text-2xl font-bold font-mono text-slate-900 dark:text-white mt-1">
            {formatINR(totalPrincipalPaise, true)}
          </div>
          <span className="text-[11px] text-slate-400">
            Across {activeOrMaturedFDs.length} active / matured FD{activeOrMaturedFDs.length !== 1 ? 's' : ''}
          </span>
        </div>

        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs">
          <span className="text-xs text-slate-500">Expected Profit / Interest</span>
          <div className="text-2xl font-bold font-mono text-emerald-600 dark:text-emerald-400 mt-1">
            +{formatINR(totalInterestEarnedPaise, true)}
          </div>
          <span className="text-[11px] text-slate-400">Estimated yield on held FDs</span>
        </div>

        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs">
          <span className="text-xs text-slate-500">Projected Maturity Value</span>
          <div className="text-2xl font-bold font-mono text-indigo-600 dark:text-indigo-400 mt-1">
            {formatINR(totalMaturityPaise, true)}
          </div>
          <span className="text-[11px] text-slate-400">Principal + Expected Profit</span>
        </div>

        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs">
          <span className="text-xs text-slate-500">Withdrawn FD Proceeds</span>
          <div className="text-2xl font-bold font-mono text-slate-700 dark:text-slate-200 mt-1">
            {formatINR(totalWithdrawnProceedsPaise, true)}
          </div>
          <span className="text-[11px] text-slate-400">
            {withdrawnFDs.length} withdrawn FD{withdrawnFDs.length !== 1 ? 's' : ''} settled
          </span>
        </div>
      </div>

      {/* Status Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center p-1 bg-slate-100 dark:bg-slate-800 rounded-lg text-xs font-medium">
          {(['All', 'Active', 'Matured', 'Withdrawn'] as FDStatusFilter[]).map(tab => (
            <button
              key={tab}
              type="button"
              onClick={() => setStatusFilter(tab)}
              className={`px-3 py-1.5 rounded-md transition-colors cursor-pointer ${
                statusFilter === tab
                  ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs font-semibold'
                  : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>
        <span className="text-xs text-slate-400">
          Showing {filteredFDs.length} of {fixedDeposits.length} Fixed Deposit{fixedDeposits.length !== 1 ? 's' : ''}
        </span>
      </div>

      {/* FD Cards */}
      {filteredFDs.length === 0 ? (
        <div className="p-10 rounded-2xl bg-white dark:bg-slate-900 border border-dashed border-slate-200 dark:border-slate-800 text-center text-xs text-slate-400">
          No Fixed Deposits match the selected status filter.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {filteredFDs.map(fd => {
            const effectiveStatus = getEffectiveFDStatus(fd);
            const matDate = new Date(fd.maturityDate);
            const daysLeft = Math.ceil((matDate.getTime() - Date.now()) / (1000 * 60 * 60 * 24));
            const isApproaching = effectiveStatus === 'Active' && daysLeft <= 30 && daysLeft >= 0;
            const isWithdrawn = effectiveStatus === 'Withdrawn';

            const statusBadgeClass =
              effectiveStatus === 'Withdrawn'
                ? 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                : effectiveStatus === 'Matured'
                ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300'
                : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300';

            return (
              <div
                key={fd.id}
                className={`p-6 rounded-2xl bg-white dark:bg-slate-900 border shadow-xs space-y-4 transition-all ${
                  isWithdrawn
                    ? 'border-slate-200 dark:border-slate-800 opacity-90'
                    : isApproaching
                    ? 'border-indigo-400 dark:border-indigo-600/80 ring-1 ring-indigo-400/20'
                    : 'border-slate-200 dark:border-slate-800'
                }`}
              >
                {/* Header */}
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs font-semibold text-indigo-600 dark:text-indigo-400">{fd.bankName}</span>
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${statusBadgeClass}`}>
                        {effectiveStatus}
                      </span>
                      {fd.isProfitCustomized && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-purple-100 text-purple-700 dark:bg-purple-950/60 dark:text-purple-300">
                          Custom Profit
                        </span>
                      )}
                    </div>
                    <h3 className="text-base font-bold text-slate-900 dark:text-white mt-0.5">{fd.fdName}</h3>
                  </div>

                  {isApproaching && (
                    <span className="inline-flex items-center gap-1 text-[11px] px-2.5 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 font-semibold shrink-0">
                      <Bell className="w-3 h-3" />
                      {daysLeft === 0 ? 'Matures Today' : `${daysLeft}d Left`}
                    </span>
                  )}
                </div>

                {/* Primary Numbers */}
                <div className="grid grid-cols-3 gap-2 py-3 border-y border-slate-100 dark:border-slate-800 text-xs">
                  <div>
                    <span className="text-[11px] text-slate-400">Principal</span>
                    <div className="font-mono font-bold text-sm text-slate-900 dark:text-white mt-0.5">
                      {formatINR(fd.principalInPaise, true)}
                    </div>
                  </div>
                  <div>
                    <span className="text-[11px] text-slate-400 flex items-center gap-1">
                      <span>{isWithdrawn ? 'Expected Profit' : 'Expected Profit'}</span>
                      <span className="text-[9px] px-1 rounded bg-slate-100 dark:bg-slate-800 text-slate-500">
                        {fd.profitType === 'actual' ? 'Actual' : 'Est.'}
                      </span>
                    </span>
                    <div className="font-mono font-bold text-sm text-emerald-600 dark:text-emerald-400 mt-0.5">
                      +{formatINR(fd.interestEarnedInPaise, true)}
                    </div>
                  </div>
                  <div>
                    <span className="text-[11px] text-slate-400">Maturity Amount</span>
                    <div className="font-mono font-bold text-sm text-indigo-600 dark:text-indigo-400 mt-0.5">
                      {formatINR(fd.maturityAmountInPaise, true)}
                    </div>
                  </div>
                </div>

                {/* Key FD Terms */}
                <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-[11px] text-slate-500">
                  <div className="flex justify-between">
                    <span>Interest Rate:</span>
                    <span className="font-semibold text-slate-800 dark:text-slate-200">{fd.interestRate}% p.a.</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Tenure:</span>
                    <span className="font-semibold text-slate-800 dark:text-slate-200">{fd.durationMonths} Months</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Start Date:</span>
                    <span className="font-semibold text-slate-800 dark:text-slate-200">{formatDisplayDate(fd.startDate)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Maturity Date:</span>
                    <span className="font-semibold text-slate-800 dark:text-slate-200">{formatDisplayDate(fd.maturityDate)}</span>
                  </div>
                </div>

                {/* Withdrawn Summary Strip */}
                {isWithdrawn && (
                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 text-[11px] space-y-1">
                    <div className="flex justify-between font-semibold text-slate-800 dark:text-slate-200">
                      <span>
                        Withdrawn ({fd.withdrawalType === 'premature' ? 'Premature' : 'At Maturity'}) on{' '}
                        {fd.withdrawnAt ? formatDisplayDate(fd.withdrawnAt) : '—'}
                      </span>
                      <span className="font-mono text-emerald-600 dark:text-emerald-400">
                        Net: {formatINR(fd.netWithdrawalAmountInPaise ?? fd.maturityAmountInPaise, true)}
                      </span>
                    </div>
                    <div className="flex justify-between text-slate-500">
                      <span>
                        Actual Earned: {formatINR(fd.earnedInterestAtWithdrawalInPaise ?? 0, true)} · Charges/Penalty:{' '}
                        {formatINR((fd.penaltyInPaise ?? 0) + (fd.otherChargesInPaise ?? 0), true)}
                      </span>
                      <span>
                        Credited to:{' '}
                        {fd.withdrawalDestinationType === 'cash'
                          ? 'Cash in Hand'
                          : getAccountName(fd.withdrawalDestinationAccountId)}
                      </span>
                    </div>
                  </div>
                )}

                {/* Card Actions */}
                <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setViewingFD(fd)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-medium cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>View Details</span>
                    </button>

                    {!isWithdrawn && (
                      <>
                        <button
                          type="button"
                          onClick={() => openEditModal(fd)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 dark:bg-blue-950/50 dark:hover:bg-blue-950 text-blue-700 dark:text-blue-300 font-medium cursor-pointer"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          <span>Edit FD</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => openWithdrawModal(fd)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold cursor-pointer"
                        >
                          <ArrowDownToLine className="w-3.5 h-3.5" />
                          <span>Withdraw</span>
                        </button>
                      </>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => setDeletingFD(fd)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40 font-medium cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* VIEW DETAILS MODAL */}
      {viewingFD && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="w-full max-w-lg bg-white dark:bg-slate-900 rounded-xl shadow-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-4 max-h-[92vh] overflow-y-auto">
            <div className="flex items-start justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div>
                <span className="text-xs font-semibold text-indigo-600 dark:text-indigo-400">{viewingFD.bankName}</span>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">{viewingFD.fdName}</h2>
              </div>
              <button onClick={() => setViewingFD(null)} className="p-1 text-slate-400 hover:text-slate-600">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/50">
                <span className="text-slate-400 text-[11px]">Status</span>
                <div className="font-bold text-slate-900 dark:text-white mt-0.5">{getEffectiveFDStatus(viewingFD)}</div>
              </div>
              <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/50">
                <span className="text-slate-400 text-[11px]">Principal Amount</span>
                <div className="font-mono font-bold text-slate-900 dark:text-white mt-0.5">
                  {formatINR(viewingFD.principalInPaise, true)}
                </div>
              </div>
              <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/50">
                <span className="text-slate-400 text-[11px]">Interest Rate &amp; Compounding</span>
                <div className="font-semibold text-slate-900 dark:text-white mt-0.5">
                  {viewingFD.interestRate}% p.a. ({viewingFD.compoundingFrequency})
                </div>
              </div>
              <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/50">
                <span className="text-slate-400 text-[11px]">Tenure</span>
                <div className="font-semibold text-slate-900 dark:text-white mt-0.5">{viewingFD.durationMonths} Months</div>
              </div>
              <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/50">
                <span className="text-slate-400 text-[11px]">FD Start Date</span>
                <div className="font-semibold text-slate-900 dark:text-white mt-0.5">{formatDisplayDate(viewingFD.startDate)}</div>
              </div>
              <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/50">
                <span className="text-slate-400 text-[11px]">Maturity Date</span>
                <div className="font-semibold text-slate-900 dark:text-white mt-0.5">{formatDisplayDate(viewingFD.maturityDate)}</div>
              </div>
              <div className="p-3 rounded-lg bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900">
                <span className="text-emerald-700 dark:text-emerald-300 text-[11px]">
                  Expected Profit ({viewingFD.profitType === 'actual' ? 'Actual' : 'Estimated'})
                </span>
                <div className="font-mono font-bold text-emerald-700 dark:text-emerald-300 mt-0.5">
                  +{formatINR(viewingFD.interestEarnedInPaise, true)}
                </div>
                {viewingFD.isProfitCustomized && viewingFD.calculatedInterestInPaise !== undefined && (
                  <div className="text-[10px] text-slate-500 mt-0.5">
                    Formula estimate: +{formatINR(viewingFD.calculatedInterestInPaise, true)}
                  </div>
                )}
              </div>
              <div className="p-3 rounded-lg bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-900">
                <span className="text-indigo-700 dark:text-indigo-300 text-[11px]">Total Maturity Amount</span>
                <div className="font-mono font-bold text-indigo-700 dark:text-indigo-300 mt-0.5">
                  {formatINR(viewingFD.maturityAmountInPaise, true)}
                </div>
              </div>
            </div>

            {viewingFD.notes && (
              <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/40 text-xs text-slate-600 dark:text-slate-300">
                <span className="font-semibold">Notes:</span> {viewingFD.notes}
              </div>
            )}

            {getEffectiveFDStatus(viewingFD) === 'Withdrawn' ? (
              <div className="p-4 rounded-xl bg-slate-100 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 space-y-2 text-xs">
                <div className="font-bold text-slate-900 dark:text-white">Withdrawal Settlement Record</div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Withdrawal Type:</span>
                  <span className="font-semibold">
                    {viewingFD.withdrawalType === 'premature' ? 'Premature Withdrawal (Before Maturity)' : 'Withdraw at Maturity'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Principal:</span>
                  <span className="font-mono">{formatINR(viewingFD.principalInPaise, true)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">
                    Earned Interest ({viewingFD.withdrawalProfitType === 'actual' ? 'Actual' : 'Estimated'}):
                  </span>
                  <span className="font-mono text-emerald-600">
                    +{formatINR(viewingFD.earnedInterestAtWithdrawalInPaise ?? 0, true)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">
                    Penalty ({viewingFD.chargesType === 'bank_confirmed' ? 'Bank-Confirmed' : 'Estimated'}):
                  </span>
                  <span className="font-mono text-red-500">-{formatINR(viewingFD.penaltyInPaise ?? 0, true)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Other Charges:</span>
                  <span className="font-mono text-red-500">-{formatINR(viewingFD.otherChargesInPaise ?? 0, true)}</span>
                </div>
                <div className="flex justify-between pt-2 border-t border-slate-200 dark:border-slate-700 font-bold">
                  <span>Net Withdrawal Amount:</span>
                  <span className="font-mono text-emerald-600 dark:text-emerald-400">
                    {formatINR(viewingFD.netWithdrawalAmountInPaise ?? viewingFD.maturityAmountInPaise, true)}
                  </span>
                </div>
                <div className="flex justify-between text-[11px] text-slate-500">
                  <span>Credited To:</span>
                  <span>
                    {viewingFD.withdrawalDestinationType === 'cash'
                      ? 'Cash in Hand'
                      : getAccountName(viewingFD.withdrawalDestinationAccountId)}
                  </span>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    const target = viewingFD;
                    setViewingFD(null);
                    openWithdrawModal(target, 'premature');
                  }}
                  className="flex-1 py-2 px-3 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 text-xs font-semibold cursor-pointer"
                >
                  Premature Withdrawal
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const target = viewingFD;
                    setViewingFD(null);
                    openWithdrawModal(target, 'maturity');
                  }}
                  className="flex-1 py-2 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer"
                >
                  Withdraw at Maturity
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* CREATE FD MODAL */}
      {isAddOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="w-full max-w-lg bg-white dark:bg-slate-900 rounded-xl shadow-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-4 max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">Create Fixed Deposit Record</h2>
              <button onClick={() => setIsAddOpen(false)} className="text-slate-400 hover:text-slate-600">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateFD} className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold mb-1">Bank Name</label>
                  <input
                    type="text"
                    required
                    value={bankName}
                    onChange={e => setBankName(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">FD Name</label>
                  <input
                    type="text"
                    placeholder="e.g. 1-Year Cumulative FD"
                    value={fdName}
                    onChange={e => setFdName(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold mb-1">Principal (₹)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    placeholder="50000"
                    value={principalRupees}
                    onChange={e => setPrincipalRupees(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Interest Rate (%)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    required
                    value={interestRate}
                    onChange={e => setInterestRate(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Tenure (Months)</label>
                  <input
                    type="number"
                    min="1"
                    required
                    value={durationMonths}
                    onChange={e => setDurationMonths(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold mb-1">FD Start Date</label>
                  <input
                    type="date"
                    required
                    value={startDate}
                    onChange={e => setStartDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Compounding Frequency</label>
                  <select
                    value={compoundingFrequency}
                    onChange={e => setCompoundingFrequency(e.target.value as any)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  >
                    <option value="Monthly">Monthly</option>
                    <option value="Quarterly">Quarterly</option>
                    <option value="Half-Yearly">Half-Yearly</option>
                    <option value="Annually">Annually</option>
                  </select>
                </div>
              </div>

              {/* Editable Expected Profit */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="font-semibold">
                    Expected Profit / Interest (₹){' '}
                    <span className="text-[10px] font-normal text-slate-400">
                      ({isAddProfitManual ? 'Custom Estimate' : 'Formula Estimate'})
                    </span>
                  </label>
                  {isAddProfitManual && (
                    <button
                      type="button"
                      onClick={() => setIsAddProfitManual(false)}
                      className="text-[11px] text-indigo-600 hover:underline flex items-center gap-1 cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                      Reset to formula
                    </button>
                  )}
                </div>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  placeholder="Auto-calculated or enter custom profit"
                  value={customProfitRupees}
                  onChange={e => {
                    setIsAddProfitManual(true);
                    setCustomProfitRupees(e.target.value);
                  }}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                />
              </div>

              {addPrincipalPaise > 0 && (
                <div className="p-3 rounded-lg bg-indigo-50/70 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800 text-xs space-y-1">
                  <div className="flex justify-between">
                    <span className="text-slate-600 dark:text-slate-400">Principal Amount:</span>
                    <span className="font-mono font-semibold">{formatINR(addPrincipalPaise, true)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-600 dark:text-slate-400">Expected Profit (Estimated):</span>
                    <span className="font-mono font-bold text-emerald-600 dark:text-emerald-400">
                      +{formatINR(Math.max(0, addEffectiveProfitPaise), true)}
                    </span>
                  </div>
                  <div className="flex justify-between pt-1 border-t border-indigo-200 dark:border-indigo-800">
                    <span className="text-slate-700 dark:text-slate-300 font-semibold">Total Maturity Amount:</span>
                    <span className="font-mono font-bold text-indigo-700 dark:text-indigo-300 text-sm">
                      {formatINR(addMaturityPaise, true)}
                    </span>
                  </div>
                </div>
              )}

              <div>
                <label className="block font-semibold mb-1">Fund From Bank Account</label>
                <select
                  value={sourceAccountId}
                  onChange={e => setSourceAccountId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                >
                  <option value="">No bank deduction (already booked)</option>
                  {activeAccounts.map(a => (
                    <option key={a.id} value={a.id}>
                      {a.bankName} ({formatINR(a.balanceInPaise, true)})
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center gap-2">
                <input
                  id="addAutoRenewal"
                  type="checkbox"
                  checked={autoRenewal}
                  onChange={e => setAutoRenewal(e.target.checked)}
                />
                <label htmlFor="addAutoRenewal" className="text-slate-600 dark:text-slate-300">
                  Auto-renew on maturity
                </label>
              </div>

              <div>
                <label className="block font-semibold mb-1">Notes (Optional)</label>
                <input
                  type="text"
                  placeholder="FD receipt number or bank branch note"
                  value={fdNotes}
                  onChange={e => setFdNotes(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                />
              </div>

              <div className="flex gap-2 pt-2">
                <button
                  type="submit"
                  disabled={loading || isOffline}
                  className="flex-1 py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-semibold cursor-pointer"
                >
                  {loading ? 'Booking...' : 'Book Fixed Deposit'}
                </button>
                <button
                  type="button"
                  onClick={() => setIsAddOpen(false)}
                  className="px-4 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* EDIT FD & CUSTOMIZE PROFIT MODAL */}
      {editingFD && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="w-full max-w-lg bg-white dark:bg-slate-900 rounded-xl shadow-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-4 max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">Edit FD &amp; Customize Expected Profit</h2>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Adjusting expected profit automatically recalculates maturity value without altering transaction history.
                </p>
              </div>
              <button onClick={() => setEditingFD(null)} className="text-slate-400 hover:text-slate-600">
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleUpdateFD} className="space-y-3 text-xs">
              {editError && (
                <div className="p-2.5 rounded-lg bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-300">
                  {editError}
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold mb-1">Bank Name</label>
                  <input
                    type="text"
                    required
                    value={editBankName}
                    onChange={e => setEditBankName(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">FD Name</label>
                  <input
                    type="text"
                    required
                    value={editFdName}
                    onChange={e => setEditFdName(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold mb-1">Principal (₹)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    value={editPrincipalRupees}
                    onChange={e => setEditPrincipalRupees(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Interest Rate (%)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    required
                    value={editInterestRate}
                    onChange={e => setEditInterestRate(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Tenure (Months)</label>
                  <input
                    type="number"
                    min="1"
                    required
                    value={editDurationMonths}
                    onChange={e => setEditDurationMonths(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold mb-1">Start Date</label>
                  <input
                    type="date"
                    required
                    value={editStartDate}
                    onChange={e => setEditStartDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Compounding</label>
                  <select
                    value={editCompounding}
                    onChange={e => setEditCompounding(e.target.value as any)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  >
                    <option value="Monthly">Monthly</option>
                    <option value="Quarterly">Quarterly</option>
                    <option value="Half-Yearly">Half-Yearly</option>
                    <option value="Annually">Annually</option>
                  </select>
                </div>
              </div>

              {/* Expected Profit Customization Box */}
              <div className="p-3.5 rounded-xl bg-purple-50/70 dark:bg-purple-950/30 border border-purple-200 dark:border-purple-800 space-y-2.5">
                <div className="flex items-center justify-between">
                  <label className="font-bold text-purple-900 dark:text-purple-200">
                    Expected Profit / Interest (₹)
                  </label>
                  <button
                    type="button"
                    onClick={() => setEditExpectedProfitRupees((editFormulaProfitPaise / 100).toFixed(2))}
                    className="text-[11px] text-purple-700 dark:text-purple-300 hover:underline flex items-center gap-1 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Reset to Formula ({formatINR(editFormulaProfitPaise, true)})
                  </button>
                </div>

                <input
                  type="number"
                  step="0.01"
                  min="0"
                  required
                  value={editExpectedProfitRupees}
                  onChange={e => setEditExpectedProfitRupees(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-purple-300 dark:border-purple-700 bg-white dark:bg-slate-900 font-mono text-sm"
                />

                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-slate-600 dark:text-slate-400">Profit Classification:</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setEditProfitType('estimated')}
                      className={`px-2 py-0.5 rounded font-semibold cursor-pointer ${
                        editProfitType === 'estimated'
                          ? 'bg-purple-600 text-white'
                          : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      Estimated Profit
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditProfitType('actual')}
                      className={`px-2 py-0.5 rounded font-semibold cursor-pointer ${
                        editProfitType === 'actual'
                          ? 'bg-emerald-600 text-white'
                          : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      Actual Earned Profit
                    </button>
                  </div>
                </div>

                <div className="pt-2 border-t border-purple-200 dark:border-purple-800 space-y-1 text-xs">
                  <div className="flex justify-between">
                    <span className="text-slate-600 dark:text-slate-400">Principal Amount:</span>
                    <span className="font-mono font-semibold">{formatINR(editPrincipalPaise, true)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-600 dark:text-slate-400">
                      {editProfitType === 'actual' ? 'Actual Profit:' : 'Customized Expected Profit:'}
                    </span>
                    <span className="font-mono font-bold text-emerald-600 dark:text-emerald-400">
                      +{formatINR(Math.max(0, editCustomProfitPaise), true)}
                    </span>
                  </div>
                  <div className="flex justify-between font-bold text-indigo-700 dark:text-indigo-300">
                    <span>Total Maturity Amount:</span>
                    <span className="font-mono">{formatINR(editMaturityPaise, true)}</span>
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <input
                  id="editAutoRenewal"
                  type="checkbox"
                  checked={editAutoRenewal}
                  onChange={e => setEditAutoRenewal(e.target.checked)}
                />
                <label htmlFor="editAutoRenewal" className="text-slate-600 dark:text-slate-300">
                  Auto-renew on maturity
                </label>
              </div>

              <div>
                <label className="block font-semibold mb-1">Notes</label>
                <input
                  type="text"
                  value={editNotes}
                  onChange={e => setEditNotes(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                />
              </div>

              <div className="flex gap-2 pt-2">
                <button
                  type="submit"
                  disabled={loading || isOffline}
                  className="flex-1 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-semibold cursor-pointer"
                >
                  {loading ? 'Saving Changes...' : 'Save Changes'}
                </button>
                <button
                  type="button"
                  onClick={() => setEditingFD(null)}
                  className="px-4 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* SEPARATE FD WITHDRAWAL MODAL */}
      {withdrawingFD && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="w-full max-w-xl bg-white dark:bg-slate-900 rounded-xl shadow-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-4 max-h-[92vh] overflow-y-auto">
            <div className="flex items-start justify-between">
              <div>
                <span className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400">
                  {withdrawingFD.bankName} · {withdrawingFD.fdName}
                </span>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">Withdraw Fixed Deposit</h2>
              </div>
              <button onClick={() => setWithdrawingFD(null)} className="text-slate-400 hover:text-slate-600">
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Two Clear Withdrawal Options */}
            <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs">
              <button
                type="button"
                onClick={() => switchWithdrawMode('premature')}
                className={`py-2.5 px-3 rounded-lg font-semibold transition-colors cursor-pointer ${
                  withdrawalType === 'premature'
                    ? 'bg-white dark:bg-slate-700 text-amber-700 dark:text-amber-300 shadow-xs'
                    : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
              >
                Premature Withdrawal
                <span className="block text-[10px] font-normal opacity-80">Withdraw Before Maturity</span>
              </button>
              <button
                type="button"
                onClick={() => switchWithdrawMode('maturity')}
                className={`py-2.5 px-3 rounded-lg font-semibold transition-colors cursor-pointer ${
                  withdrawalType === 'maturity'
                    ? 'bg-white dark:bg-slate-700 text-emerald-700 dark:text-emerald-300 shadow-xs'
                    : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
              >
                Withdraw at Maturity
                <span className="block text-[10px] font-normal opacity-80">Withdraw on Maturity</span>
              </button>
            </div>

            <form onSubmit={handleWithdrawFD} className="space-y-3.5 text-xs">
              {withdrawError && (
                <div className="p-2.5 rounded-lg bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-300 font-medium">
                  {withdrawError}
                </div>
              )}

              {withdrawalType === 'premature' && (
                <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200 space-y-1">
                  <div className="font-semibold flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    <span>Premature Withdrawal Notice</span>
                  </div>
                  <p className="text-[11px] leading-relaxed">
                    Withdrawing before {formatDisplayDate(withdrawingFD.maturityDate)} may yield reduced accrued interest and optional bank premature penalties. Customize values below to match your bank statement.
                  </p>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold mb-1">Withdrawal Date</label>
                  <input
                    type="date"
                    required
                    value={withdrawDate}
                    onChange={e => setWithdrawDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Charges Basis</label>
                  <select
                    value={withdrawChargesType}
                    onChange={e => setWithdrawChargesType(e.target.value as any)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  >
                    <option value="estimated">Estimated Charges</option>
                    <option value="bank_confirmed">Actual Bank-Confirmed Charges</option>
                  </select>
                </div>
              </div>

              {/* Earned Interest / Penalty / Other Charges */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold mb-1">
                    Earned Interest (₹)
                    <span className="ml-1 text-[10px] font-normal text-slate-400">
                      ({withdrawProfitType === 'actual' ? 'Actual' : 'Est.'})
                    </span>
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    required
                    value={withdrawEarnedInterestRupees}
                    onChange={e => setWithdrawEarnedInterestRupees(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Penalty (Optional, ₹)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={withdrawPenaltyRupees}
                    onChange={e => setWithdrawPenaltyRupees(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Other Charges (Optional, ₹)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={withdrawOtherChargesRupees}
                    onChange={e => setWithdrawOtherChargesRupees(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between text-[11px] px-1">
                <span className="text-slate-500">Earned Profit Type:</span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setWithdrawProfitType('estimated')}
                    className={`px-2 py-0.5 rounded font-semibold cursor-pointer ${
                      withdrawProfitType === 'estimated'
                        ? 'bg-slate-800 text-white dark:bg-slate-700'
                        : 'border border-slate-200 dark:border-slate-700 text-slate-500'
                    }`}
                  >
                    Estimated Profit
                  </button>
                  <button
                    type="button"
                    onClick={() => setWithdrawProfitType('actual')}
                    className={`px-2 py-0.5 rounded font-semibold cursor-pointer ${
                      withdrawProfitType === 'actual'
                        ? 'bg-emerald-600 text-white'
                        : 'border border-slate-200 dark:border-slate-700 text-slate-500'
                    }`}
                  >
                    Actual Earned Profit
                  </button>
                </div>
              </div>

              {/* Transparent Breakdown Card */}
              <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-2">
                <div className="font-bold text-slate-800 dark:text-slate-100 text-xs">Withdrawal Payout Breakdown</div>
                <div className="flex justify-between text-slate-600 dark:text-slate-300">
                  <span>Principal Amount</span>
                  <span className="font-mono font-semibold">{formatINR(withdrawingFD.principalInPaise, true)}</span>
                </div>
                <div className="flex justify-between text-slate-600 dark:text-slate-300">
                  <span>
                    Earned Interest ({withdrawProfitType === 'actual' ? 'Actual' : 'Estimated'})
                  </span>
                  <span className="font-mono font-semibold text-emerald-600 dark:text-emerald-400">
                    +{formatINR(Math.max(0, withdrawEarnedPaise), true)}
                  </span>
                </div>
                <div className="flex justify-between text-slate-600 dark:text-slate-300">
                  <span>
                    Applicable Penalty ({withdrawChargesType === 'bank_confirmed' ? 'Bank-Confirmed' : 'Estimated'})
                  </span>
                  <span className="font-mono text-red-600 dark:text-red-400">
                    {withdrawPenaltyPaise > 0 ? `-${formatINR(withdrawPenaltyPaise, true)}` : '₹0'}
                  </span>
                </div>
                <div className="flex justify-between text-slate-600 dark:text-slate-300">
                  <span>
                    Other Charges ({withdrawChargesType === 'bank_confirmed' ? 'Bank-Confirmed' : 'Estimated'})
                  </span>
                  <span className="font-mono text-red-600 dark:text-red-400">
                    {withdrawOtherPaise > 0 ? `-${formatINR(withdrawOtherPaise, true)}` : '₹0'}
                  </span>
                </div>
                <div className="flex justify-between pt-2 border-t border-slate-200 dark:border-slate-700 text-sm font-bold">
                  <span className="text-slate-900 dark:text-white">Net Withdrawal Amount</span>
                  <span className="font-mono text-indigo-600 dark:text-indigo-400">
                    {formatINR(withdrawNetPaise, true)}
                  </span>
                </div>
              </div>

              {/* Destination Selector */}
              <div className="space-y-2.5">
                <label className="block font-semibold">Credit Net Proceeds To</label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setWithdrawDestType('bank')}
                    disabled={activeAccounts.length === 0}
                    className={`py-2 px-3 rounded-lg border font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 ${
                      withdrawDestType === 'bank'
                        ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    <Landmark className="w-3.5 h-3.5" />
                    <span>Bank Account</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setWithdrawDestType('cash')}
                    className={`py-2 px-3 rounded-lg border font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${
                      withdrawDestType === 'cash'
                        ? 'border-emerald-600 bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    <Wallet className="w-3.5 h-3.5" />
                    <span>Cash in Hand</span>
                  </button>
                </div>

                {withdrawDestType === 'bank' ? (
                  <select
                    value={withdrawDestAccountId}
                    onChange={e => setWithdrawDestAccountId(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  >
                    {activeAccounts.map(a => (
                      <option key={a.id} value={a.id}>
                        {a.bankName} - {a.accountNickname} (Bal: {formatINR(a.balanceInPaise, true)})
                      </option>
                    ))}
                  </select>
                ) : (
                  <div className="p-2.5 rounded-lg bg-emerald-50/60 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 flex justify-between text-[11px]">
                    <span className="text-emerald-800 dark:text-emerald-300">Current Cash in Hand Balance:</span>
                    <span className="font-mono font-bold text-emerald-800 dark:text-emerald-200">
                      {formatINR(cash?.balanceInPaise || 0, true)}
                    </span>
                  </div>
                )}
              </div>

              <div>
                <label className="block font-semibold mb-1">Notes (Optional)</label>
                <input
                  type="text"
                  placeholder="Optional reference or bank settlement note"
                  value={withdrawNotes}
                  onChange={e => setWithdrawNotes(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                />
              </div>

              {withdrawalType === 'premature' && (
                <label className="flex items-start gap-2 p-2.5 rounded-lg bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={prematureConfirmed}
                    onChange={e => setPrematureConfirmed(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span className="text-[11px] text-amber-900 dark:text-amber-200">
                    I confirm I want to prematurely withdraw this Fixed Deposit before maturity and credit{' '}
                    <strong>{formatINR(withdrawNetPaise, true)}</strong> to my selected account.
                  </span>
                </label>
              )}

              <div className="flex gap-2 pt-2">
                <button
                  type="submit"
                  disabled={loading || isOffline || withdrawNetPaise <= 0 || (withdrawalType === 'premature' && !prematureConfirmed)}
                  className={`flex-1 py-2.5 rounded-lg text-white font-semibold disabled:opacity-50 cursor-pointer ${
                    withdrawalType === 'premature'
                      ? 'bg-amber-600 hover:bg-amber-500'
                      : 'bg-emerald-600 hover:bg-emerald-500'
                  }`}
                >
                  {loading
                    ? 'Processing Withdrawal...'
                    : withdrawalType === 'premature'
                    ? 'Confirm Premature Withdrawal'
                    : 'Confirm Withdrawal at Maturity'}
                </button>
                <button
                  type="button"
                  onClick={() => setWithdrawingFD(null)}
                  className="px-4 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* DELETE CONFIRMATION MODAL */}
      {deletingFD && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="w-full max-w-md max-h-[90dvh] overflow-y-auto bg-white dark:bg-slate-900 rounded-xl shadow-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-4">
            <div className="flex items-center gap-2.5 text-red-600">
              <AlertTriangle className="w-5 h-5 shrink-0" />
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">Confirm Delete Fixed Deposit</h2>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              Are you sure you want to delete <strong>{deletingFD.fdName}</strong> ({deletingFD.bankName}) with principal{' '}
              <strong className="font-mono">{formatINR(deletingFD.principalInPaise, true)}</strong>? Historical ledger transactions will remain preserved.
            </p>
            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={handleConfirmDeleteFD}
                disabled={loading || isOffline}
                className="flex-1 py-2 rounded-lg bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white font-semibold text-xs cursor-pointer"
              >
                {loading ? 'Deleting...' : 'Confirm Delete FD'}
              </button>
              <button
                type="button"
                onClick={() => setDeletingFD(null)}
                className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
