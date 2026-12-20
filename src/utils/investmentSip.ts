import type {
  IInvestment,
  IInvestmentContribution,
  InvestmentLifecycleStatus,
  InvestmentScheduleItem,
  InvestmentScheduleStatus,
  InvestmentSipFrequency,
  InvestmentSipSummary,
} from '../types';
import { extractCalendarDate, getLocalDateString } from './dateUtils';

export function getDaysInCalendarMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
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

export function parseCalendarDate(
  dateInput?: string | null
): { year: number; month: number; day: number } | null {
  const cal = extractCalendarDate(dateInput);
  if (!cal || !/^\d{4}-\d{2}-\d{2}$/.test(cal)) return null;
  const [y, m, d] = cal.split('-').map(Number);
  return { year: y, month: m, day: d };
}

export function formatCalendarDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function addMonthsClamped(
  baseDateInput: string,
  monthsToAdd: number,
  targetDayOverride?: number
): string {
  const parts = parseCalendarDate(baseDateInput);
  if (!parts) return getLocalDateString();
  const zeroBased = parts.year * 12 + (parts.month - 1) + monthsToAdd;
  const newYear = Math.floor(zeroBased / 12);
  const newMonth = ((zeroBased % 12) + 12) % 12 + 1;
  const desiredDay = targetDayOverride !== undefined ? targetDayOverride : parts.day;
  const maxDay = getDaysInCalendarMonth(newYear, newMonth);
  const clampedDay = Math.min(Math.max(1, Math.trunc(desiredDay)), maxDay);
  return formatCalendarDate(newYear, newMonth, clampedDay);
}

export function computeInvestmentDatesPreview(params: {
  startDate?: string | null;
  investmentDate?: string | null;
  contributionDurationMonths?: number;
  holdingDurationMonths?: number;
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
    getLocalDateString();
  const contributionDurationMonths = Math.max(
    0,
    Math.trunc(Number(params.contributionDurationMonths) || 0)
  );
  const holdingDurationMonths = Math.max(
    0,
    Math.trunc(Number(params.holdingDurationMonths) || 0)
  );
  const totalLifecycleMonths = contributionDurationMonths + holdingDurationMonths;

  const contributionEndDate =
    contributionDurationMonths > 0
      ? addMonthsClamped(startDate, contributionDurationMonths)
      : null;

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

export function buildClientInvestmentSchedule(
  inv: IInvestment,
  todayOverride?: string
): {
  schedule: InvestmentScheduleItem[];
  summary: InvestmentSipSummary;
} {
  const todayCal = extractCalendarDate(todayOverride) || getLocalDateString();
  const isRecurring = Boolean(inv.isRecurring);
  const frequency: InvestmentSipFrequency = inv.frequency || 'Monthly';
  const stepMonths = getFrequencyStepMonths(frequency);

  const dates = computeInvestmentDatesPreview({
    startDate: inv.startDate,
    investmentDate: inv.investmentDate,
    contributionDurationMonths: inv.contributionDurationMonths ?? inv.durationMonths,
    holdingDurationMonths: inv.holdingDurationMonths,
    maturityDate: inv.maturityDate,
  });

  const startParts = parseCalendarDate(dates.startDate) || { year: 2026, month: 1, day: 1 };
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

  const primaryByPeriod = new Map<string, IInvestmentContribution>();
  for (const c of storedContribs) {
    if (!c.isExtraContribution) {
      const existing = primaryByPeriod.get(c.periodKey);
      if (!existing || (c.status === 'Paid' && existing.status !== 'Paid')) {
        primaryByPeriod.set(c.periodKey, c);
      }
    }
  }

  const schedule: InvestmentScheduleItem[] = [];
  const usedPeriods = new Set<string>();

  if (isRecurring) {
    const firstMonthCandidate = addMonthsClamped(dates.startDate, 0, paymentDayOfMonth);
    const firstPeriodKey = firstMonthCandidate.slice(0, 7);
    const hasInitialMonthStored = primaryByPeriod.has(firstPeriodKey);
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
          const targetDate =
            extractCalendarDate(stored.deferredToDate) || stored.dueDate || computedDue;
          effectiveStatus =
            todayCal > targetDate ? 'Overdue' : todayCal === targetDate ? 'Due' : 'Deferred';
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

  if (inv.sipSummary) {
    return { schedule, summary: inv.sipSummary };
  }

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
    isRecurring &&
    primarySlots.length > 0 &&
    primarySlots.every((s) => s.status === 'Paid' || s.status === 'Skipped');

  const pastContributionEnd = Boolean(dates.contributionEndDate && todayCal >= dates.contributionEndDate);
  const pastMaturity = Boolean(dates.maturityDate && todayCal >= dates.maturityDate);

  let lifecycleStatus: InvestmentLifecycleStatus = 'Active';
  let isContributionCompleted = false;

  if (pastMaturity) {
    lifecycleStatus = 'Matured';
    isContributionCompleted = isRecurring ? allScheduledSettled || pastContributionEnd : true;
  } else if (!isRecurring) {
    lifecycleStatus =
      dates.startDate > todayCal ? 'Upcoming' : dates.maturityDate ? 'Holding' : 'Active';
    isContributionCompleted = Boolean(dates.maturityDate);
  } else if (dates.startDate > todayCal && paidCount === 0 && skippedCount === 0) {
    lifecycleStatus = 'Upcoming';
  } else if (allScheduledSettled || (pastContributionEnd && overdueCount === 0 && dueCount === 0)) {
    isContributionCompleted = true;
    lifecycleStatus =
      dates.holdingDurationMonths > 0 && pastContributionEnd
        ? 'Holding'
        : 'Contribution Completed';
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

  const notificationsEnabled = inv.notificationsEnabled !== false;
  const reminderDaysBefore = Math.max(0, Math.min(15, Math.trunc(Number(inv.reminderDaysBefore) || 0)));
  const dismissedPeriods = Array.isArray(inv.dismissedPeriods) ? inv.dismissedPeriods : [];
  const snoozedUntil = inv.snoozedUntil || null;
  const isSnoozed = Boolean(
    snoozedUntil && !Number.isNaN(Date.parse(snoozedUntil)) && Date.parse(snoozedUntil) > Date.now()
  );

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
    const dueParts = parseCalendarDate(effectiveTargetDate);
    const todayParts = parseCalendarDate(todayCal);
    const daysRemaining =
      dueParts && todayParts
        ? Math.round(
            (Date.UTC(dueParts.year, dueParts.month - 1, dueParts.day) -
              Date.UTC(todayParts.year, todayParts.month - 1, todayParts.day)) /
              86_400_000
          )
        : 999;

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
      nextDueDate: nextActionable ? nextActionable.deferredToDate || nextActionable.dueDate : null,
      nextPaymentStatus: nextActionable ? nextActionable.status : null,
      overdueCount,
      dueCount,
      paidCount,
      skippedCount,
      deferredCount,
      upcomingCount,
      totalScheduledInstallments,
      progressPercent,
      lifecycleProgressPercent: progressPercent,
      notificationsEnabled,
      reminderDaysBefore,
      snoozedUntil,
      isReminderDueNow,
      reminderPeriodKey,
    },
  };
}

export function formatDurationLabel(months?: number): string {
  const m = Math.max(0, Math.trunc(Number(months) || 0));
  if (m === 0) return '0 months';
  const yrs = Math.floor(m / 12);
  const rem = m % 12;
  if (yrs > 0 && rem > 0) return `${yrs} yr${yrs > 1 ? 's' : ''} ${rem} mo${rem > 1 ? 's' : ''}`;
  if (yrs > 0) return `${yrs} yr${yrs > 1 ? 's' : ''}`;
  return `${rem} mo${rem > 1 ? 's' : ''}`;
}

export type AnyInvestmentStatus = InvestmentScheduleStatus | InvestmentLifecycleStatus;

export function getInvestmentStatusStyle(status: AnyInvestmentStatus): {
  label: string;
  webClass: string;
  mobileClass: string;
  dotColor: string;
} {
  switch (status) {
    case 'Paid':
      return {
        label: 'Paid',
        webClass: 'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800',
        mobileClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
        dotColor: 'bg-emerald-500',
      };
    case 'Due':
      return {
        label: 'Due',
        webClass: 'bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800',
        mobileClass: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
        dotColor: 'bg-amber-500',
      };
    case 'Overdue':
      return {
        label: 'Overdue',
        webClass: 'bg-red-100 dark:bg-red-950/70 text-red-700 dark:text-red-300 border-red-200 dark:border-red-800',
        mobileClass: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
        dotColor: 'bg-rose-500',
      };
    case 'Skipped':
      return {
        label: 'Skipped',
        webClass: 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700',
        mobileClass: 'bg-slate-700/60 text-slate-300 border-slate-600/50',
        dotColor: 'bg-slate-400',
      };
    case 'Deferred':
      return {
        label: 'Deferred',
        webClass: 'bg-purple-100 dark:bg-purple-950/70 text-purple-700 dark:text-purple-300 border-purple-200 dark:border-purple-800',
        mobileClass: 'bg-purple-500/15 text-purple-300 border-purple-500/30',
        dotColor: 'bg-purple-500',
      };
    case 'Contribution Completed':
      return {
        label: 'Contribution Completed',
        webClass: 'bg-teal-100 dark:bg-teal-950/70 text-teal-700 dark:text-teal-300 border-teal-200 dark:border-teal-800',
        mobileClass: 'bg-teal-500/15 text-teal-300 border-teal-500/30',
        dotColor: 'bg-teal-500',
      };
    case 'Holding':
      return {
        label: 'Holding',
        webClass: 'bg-indigo-100 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800',
        mobileClass: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30',
        dotColor: 'bg-indigo-500',
      };
    case 'Matured':
      return {
        label: 'Matured',
        webClass: 'bg-cyan-100 dark:bg-cyan-950/70 text-cyan-800 dark:text-cyan-300 border-cyan-200 dark:border-cyan-800',
        mobileClass: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
        dotColor: 'bg-cyan-400',
      };
    case 'Active':
      return {
        label: 'Active',
        webClass: 'bg-blue-100 dark:bg-blue-950/70 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800',
        mobileClass: 'bg-blue-500/15 text-blue-300 border-blue-500/30',
        dotColor: 'bg-blue-500',
      };
    case 'Upcoming':
    default:
      return {
        label: 'Upcoming',
        webClass: 'bg-sky-100 dark:bg-sky-950/70 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800',
        mobileClass: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
        dotColor: 'bg-sky-500',
      };
  }
}
