import {
  IInvestment,
  IInvestmentContribution,
  InvestmentLifecycleStatus,
  InvestmentScheduleStatus,
  InvestmentSipFrequency,
} from '../types.js';
import { extractCalendarDate, getDaysInMonth } from './dateUtils.js';

export interface InvestmentScheduleItem {
  periodKey: string; // YYYY-MM
  dueDate: string; // YYYY-MM-DD
  scheduledAmountInPaise: number;
  paidAmountInPaise?: number;
  status: InvestmentScheduleStatus;
  paymentMethod?: 'Bank Account' | 'Cash' | 'Credit Card';
  sourceAccountId?: string;
  creditCardId?: string;
  transactionId?: string;
  paidDate?: string;
  reference?: string;
  notes?: string;
  deferredToDate?: string;
  contributionId?: string;
  isHistoricalExtra?: boolean;
}

export interface InvestmentSipSummary {
  isRecurring: boolean;
  frequency: InvestmentSipFrequency;
  paymentDayOfMonth: number;
  startDate: string;
  contributionDurationMonths: number;
  holdingDurationMonths: number;
  totalLifecycleMonths: number;
  contributionEndDate: string | null;
  maturityDate: string | null;
  lifecycleStatus: InvestmentLifecycleStatus;
  isContributionCompleted: boolean;
  nextPeriodKey: string | null;
  nextDueDate: string | null;
  nextPaymentStatus: InvestmentScheduleStatus | null;
  overdueCount: number;
  dueCount: number;
  paidCount: number;
  skippedCount: number;
  deferredCount: number;
  upcomingCount: number;
  totalScheduledInstallments: number;
  progressPercent: number;
  lifecycleProgressPercent: number;
  notificationsEnabled: boolean;
  reminderDaysBefore: number;
  snoozedUntil: string | null;
  isReminderDueNow: boolean;
  reminderPeriodKey: string | null;
}

export function getFrequencyStepMonths(frequency?: InvestmentSipFrequency): number {
  switch (frequency) {
    case 'Quarterly':
      return 3;
    case 'Half-Yearly':
      return 6;
    case 'Yearly':
      return 12;
    case 'Monthly':
    default:
      return 1;
  }
}

export function parseCalendarParts(dateInput?: string | null): { year: number; month: number; day: number } | null {
  const cal = extractCalendarDate(dateInput);
  if (!cal || !/^\d{4}-\d{2}-\d{2}$/.test(cal)) return null;
  const [y, m, d] = cal.split('-').map(Number);
  return { year: y, month: m, day: d };
}

export function formatCalendarParts(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Adds months to a calendar date (YYYY-MM-DD) while clamping to the last valid day of the target month
 * (handles 31st -> 28/29/30 and leap years like Feb 29 -> Feb 28 / Feb 29) without timezone drift.
 * If targetDayOverride is supplied, always clamps against that configured recurring day (e.g. 31st stays 31st in March).
 */
export function addMonthsClamped(
  baseDateInput: string,
  monthsToAdd: number,
  targetDayOverride?: number
): string {
  const parts = parseCalendarParts(baseDateInput);
  if (!parts) {
    const fallback = new Date();
    return formatCalendarParts(fallback.getUTCFullYear(), fallback.getUTCMonth() + 1, fallback.getUTCDate());
  }
  const zeroBased = parts.year * 12 + (parts.month - 1) + monthsToAdd;
  const newYear = Math.floor(zeroBased / 12);
  const newMonth = ((zeroBased % 12) + 12) % 12 + 1;
  const desiredDay = targetDayOverride !== undefined ? targetDayOverride : parts.day;
  const maxDay = getDaysInMonth(newYear, newMonth);
  const clampedDay = Math.min(Math.max(1, Math.trunc(desiredDay)), maxDay);
  return formatCalendarParts(newYear, newMonth, clampedDay);
}

export function calendarDaysBetween(fromCal: string, toCal: string): number {
  const a = parseCalendarParts(fromCal);
  const b = parseCalendarParts(toCal);
  if (!a || !b) return 0;
  const msA = Date.UTC(a.year, a.month - 1, a.day);
  const msB = Date.UTC(b.year, b.month - 1, b.day);
  return Math.round((msB - msA) / 86_400_000);
}

export function computeInvestmentDates(params: {
  startDate?: string | null;
  investmentDate?: string | null;
  contributionDurationMonths?: number;
  holdingDurationMonths?: number;
  durationMonths?: number;
  maturityDate?: string | null;
}): {
  startDate: string;
  contributionDurationMonths: number;
  holdingDurationMonths: number;
  totalLifecycleMonths: number;
  contributionEndDate: string | null;
  maturityDate: string | null;
} {
  const startDate =
    extractCalendarDate(params.startDate) ||
    extractCalendarDate(params.investmentDate) ||
    new Date().toISOString().slice(0, 10);

  const contributionDurationMonths = Math.max(
    0,
    Math.trunc(Number(params.contributionDurationMonths ?? params.durationMonths) || 0)
  );
  const holdingDurationMonths = Math.max(
    0,
    Math.trunc(Number(params.holdingDurationMonths) || 0)
  );
  const totalLifecycleMonths = contributionDurationMonths + holdingDurationMonths;

  const contributionEndDate =
    contributionDurationMonths > 0 ? addMonthsClamped(startDate, contributionDurationMonths) : null;

  const explicitMaturity = extractCalendarDate(params.maturityDate);
  const maturityDate =
    totalLifecycleMonths > 0
      ? addMonthsClamped(startDate, totalLifecycleMonths)
      : explicitMaturity || null;

  return {
    startDate,
    contributionDurationMonths,
    holdingDurationMonths,
    totalLifecycleMonths,
    contributionEndDate,
    maturityDate,
  };
}

export function buildInvestmentSchedule(
  inv: IInvestment,
  todayOverride?: string
): {
  schedule: InvestmentScheduleItem[];
  summary: InvestmentSipSummary;
} {
  const todayCal = extractCalendarDate(todayOverride) || new Date().toISOString().slice(0, 10);
  const isRecurring = Boolean(inv.isRecurring);
  const frequency: InvestmentSipFrequency = inv.frequency || 'Monthly';
  const stepMonths = getFrequencyStepMonths(frequency);

  const dates = computeInvestmentDates({
    startDate: inv.startDate,
    investmentDate: inv.investmentDate,
    contributionDurationMonths: inv.contributionDurationMonths,
    holdingDurationMonths: inv.holdingDurationMonths,
    durationMonths: inv.durationMonths,
    maturityDate: inv.maturityDate,
  });

  const startParts = parseCalendarParts(dates.startDate) || { year: 2026, month: 1, day: 1 };
  const paymentDayOfMonth = Math.min(
    31,
    Math.max(1, Math.trunc(Number(inv.paymentDayOfMonth) || startParts.day))
  );
  const scheduledAmt = Math.max(
    0,
    Math.round(Number(inv.contributionAmountInPaise ?? inv.investedAmountInPaise) || 0)
  );

  const storedContribs: IInvestmentContribution[] = Array.isArray(inv.contributions)
    ? inv.contributions
    : [];

  // Index primary (non-extra) contributions by periodKey so historical records are always preserved verbatim
  const primaryByPeriod = new Map<string, IInvestmentContribution>();
  const extraContribs: IInvestmentContribution[] = [];
  for (const c of storedContribs) {
    if (c.isExtraContribution) {
      extraContribs.push(c);
    } else if (!primaryByPeriod.has(c.periodKey)) {
      primaryByPeriod.set(c.periodKey, c);
    } else {
      // Preserve paid record if multiple exist for same period
      const existing = primaryByPeriod.get(c.periodKey)!;
      if (c.status === 'Paid' && existing.status !== 'Paid') {
        primaryByPeriod.set(c.periodKey, c);
      } else {
        extraContribs.push(c);
      }
    }
  }

  const schedule: InvestmentScheduleItem[] = [];
  const usedPeriods = new Set<string>();

  if (isRecurring) {
    const firstMonthCandidate = addMonthsClamped(dates.startDate, 0, paymentDayOfMonth);
    const firstPeriodKey = firstMonthCandidate.slice(0, 7);
    const hasInitialMonthStored = primaryByPeriod.has(firstPeriodKey);
    // If the chosen paymentDay in the start month already passed before startDate and wasn't paid on startDate,
    // start recurring installments on the next month so nothing starts artificially Overdue.
    const firstOffset = firstMonthCandidate < dates.startDate && !hasInitialMonthStored ? 1 : 0;

    const totalInstallments =
      dates.contributionDurationMonths > 0
        ? Math.max(1, Math.ceil(dates.contributionDurationMonths / stepMonths))
        : Math.max(12, storedContribs.length + 12);

    for (let idx = 0; idx < totalInstallments; idx++) {
      const monthOffset = firstOffset + idx * stepMonths;
      const computedDue = addMonthsClamped(dates.startDate, monthOffset, paymentDayOfMonth);
      const periodKey = computedDue.slice(0, 7);
      usedPeriods.add(periodKey);

      const stored = primaryByPeriod.get(periodKey);
      if (stored) {
        let effectiveStatus: InvestmentScheduleStatus = stored.status;
        if (stored.status === 'Deferred') {
          const targetDate = extractCalendarDate(stored.deferredToDate) || stored.dueDate || computedDue;
          if (todayCal > targetDate) {
            effectiveStatus = 'Overdue';
          } else if (todayCal === targetDate) {
            effectiveStatus = 'Due';
          } else {
            effectiveStatus = 'Deferred';
          }
        }
        schedule.push({
          periodKey,
          dueDate: stored.dueDate || computedDue,
          scheduledAmountInPaise: stored.scheduledAmountInPaise || scheduledAmt,
          paidAmountInPaise: stored.paidAmountInPaise,
          status: effectiveStatus,
          paymentMethod: stored.paymentMethod,
          sourceAccountId: stored.sourceAccountId,
          creditCardId: stored.creditCardId,
          transactionId: stored.transactionId,
          paidDate: stored.paidDate,
          reference: stored.reference,
          notes: stored.notes,
          deferredToDate: stored.deferredToDate,
          contributionId: stored.id,
        });
      } else {
        const effectiveDue =
          idx === 0 && firstMonthCandidate < dates.startDate && hasInitialMonthStored
            ? dates.startDate
            : computedDue;
        const status: InvestmentScheduleStatus =
          effectiveDue < todayCal ? 'Overdue' : effectiveDue === todayCal ? 'Due' : 'Upcoming';
        schedule.push({
          periodKey,
          dueDate: effectiveDue,
          scheduledAmountInPaise: scheduledAmt,
          status,
        });
      }
    }
  }

  // Always preserve any historical/extra contributions outside the current generated period grid
  for (const c of storedContribs) {
    if (c.isExtraContribution || !usedPeriods.has(c.periodKey)) {
      schedule.push({
        periodKey: c.periodKey,
        dueDate: c.dueDate,
        scheduledAmountInPaise: c.scheduledAmountInPaise,
        paidAmountInPaise: c.paidAmountInPaise,
        status: c.status,
        paymentMethod: c.paymentMethod,
        sourceAccountId: c.sourceAccountId,
        creditCardId: c.creditCardId,
        transactionId: c.transactionId,
        paidDate: c.paidDate,
        reference: c.reference,
        notes: c.notes,
        deferredToDate: c.deferredToDate,
        contributionId: c.id,
        isHistoricalExtra: true,
      });
    }
  }

  schedule.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.periodKey.localeCompare(b.periodKey));

  const primarySlots = schedule.filter((s) => !s.isHistoricalExtra);
  const overdueCount = primarySlots.filter((s) => s.status === 'Overdue').length;
  const dueCount = primarySlots.filter((s) => s.status === 'Due').length;
  const paidCount = primarySlots.filter((s) => s.status === 'Paid').length;
  const skippedCount = primarySlots.filter((s) => s.status === 'Skipped').length;
  const deferredCount = primarySlots.filter((s) => s.status === 'Deferred').length;
  const upcomingCount = primarySlots.filter((s) => s.status === 'Upcoming').length;

  const totalScheduledInstallments = isRecurring ? primarySlots.length : 0;
  const settledCount = paidCount + skippedCount;
  const allScheduledSettled =
    isRecurring && primarySlots.length > 0 && primarySlots.every((s) => s.status === 'Paid' || s.status === 'Skipped');

  const pastContributionEnd = Boolean(dates.contributionEndDate && todayCal >= dates.contributionEndDate);
  const pastMaturity = Boolean(dates.maturityDate && todayCal >= dates.maturityDate);

  let lifecycleStatus: InvestmentLifecycleStatus = 'Active';
  let isContributionCompleted = false;

  if (pastMaturity) {
    lifecycleStatus = 'Matured';
    isContributionCompleted = isRecurring ? allScheduledSettled || pastContributionEnd : true;
  } else if (!isRecurring) {
    if (dates.startDate > todayCal) {
      lifecycleStatus = 'Upcoming';
    } else if (dates.maturityDate && todayCal < dates.maturityDate) {
      lifecycleStatus = 'Holding';
      isContributionCompleted = true;
    } else {
      lifecycleStatus = 'Active';
    }
  } else {
    if (dates.startDate > todayCal && paidCount === 0 && skippedCount === 0) {
      lifecycleStatus = 'Upcoming';
    } else if (allScheduledSettled || (pastContributionEnd && overdueCount === 0 && dueCount === 0)) {
      isContributionCompleted = true;
      if (dates.holdingDurationMonths > 0 && pastContributionEnd) {
        lifecycleStatus = 'Holding';
      } else {
        lifecycleStatus = 'Contribution Completed';
      }
    } else {
      lifecycleStatus = 'Active';
    }
  }

  const nextActionable =
    primarySlots.find((s) => s.status === 'Overdue') ||
    primarySlots.find((s) => s.status === 'Due') ||
    primarySlots.find((s) => s.status === 'Deferred') ||
    primarySlots.find((s) => s.status === 'Upcoming') ||
    null;

  const progressPercent =
    totalScheduledInstallments > 0
      ? Math.min(100, Math.round((settledCount / totalScheduledInstallments) * 100))
      : isContributionCompleted
      ? 100
      : 0;

  let lifecycleProgressPercent = progressPercent;
  if (dates.maturityDate && dates.startDate) {
    const totalDays = Math.max(1, calendarDaysBetween(dates.startDate, dates.maturityDate));
    const elapsedDays = Math.max(0, calendarDaysBetween(dates.startDate, todayCal));
    lifecycleProgressPercent = Math.min(100, Math.round((elapsedDays / totalDays) * 100));
  }

  const notificationsEnabled = inv.notificationsEnabled !== false;
  const reminderDaysBefore = Math.max(0, Math.min(15, Math.trunc(Number(inv.reminderDaysBefore) || 0)));
  const dismissedPeriods = Array.isArray(inv.dismissedPeriods) ? inv.dismissedPeriods : [];
  const snoozedUntil = inv.snoozedUntil || null;
  const isSnoozed = Boolean(snoozedUntil && !Number.isNaN(Date.parse(snoozedUntil)) && Date.parse(snoozedUntil) > Date.now());

  let isReminderDueNow = false;
  let reminderPeriodKey: string | null = null;
  if (
    isRecurring &&
    notificationsEnabled &&
    lifecycleStatus === 'Active' &&
    !isSnoozed &&
    nextActionable
  ) {
    const effectiveTargetDate =
      nextActionable.status === 'Deferred' && nextActionable.deferredToDate
        ? extractCalendarDate(nextActionable.deferredToDate)
        : nextActionable.dueDate;
    const daysRemaining = calendarDaysBetween(todayCal, effectiveTargetDate);
    if (
      (nextActionable.status === 'Overdue' ||
        nextActionable.status === 'Due' ||
        daysRemaining <= reminderDaysBefore) &&
      !dismissedPeriods.includes(nextActionable.periodKey)
    ) {
      isReminderDueNow = true;
      reminderPeriodKey = nextActionable.periodKey;
    }
  }

  return {
    schedule,
    summary: {
      isRecurring,
      frequency,
      paymentDayOfMonth,
      startDate: dates.startDate,
      contributionDurationMonths: dates.contributionDurationMonths,
      holdingDurationMonths: dates.holdingDurationMonths,
      totalLifecycleMonths: dates.totalLifecycleMonths,
      contributionEndDate: dates.contributionEndDate,
      maturityDate: dates.maturityDate,
      lifecycleStatus,
      isContributionCompleted,
      nextPeriodKey: nextActionable ? nextActionable.periodKey : null,
      nextDueDate: nextActionable
        ? nextActionable.deferredToDate || nextActionable.dueDate
        : null,
      nextPaymentStatus: nextActionable ? nextActionable.status : null,
      overdueCount,
      dueCount,
      paidCount,
      skippedCount,
      deferredCount,
      upcomingCount,
      totalScheduledInstallments,
      progressPercent,
      lifecycleProgressPercent,
      notificationsEnabled,
      reminderDaysBefore,
      snoozedUntil,
      isReminderDueNow,
      reminderPeriodKey,
    },
  };
}
