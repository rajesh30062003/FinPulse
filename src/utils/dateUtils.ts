const MONTH_FULL_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

const MONTH_SHORT_NAMES = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'
];

export function isValidMonthYear(val?: string | null): val is string {
  return typeof val === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(val.trim());
}

export function getLocalDateString(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getCurrentMonthYear(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

export function parseMonthYear(monthYear: string): { year: number; month: number; monthYear: string } {
  if (isValidMonthYear(monthYear)) {
    const [yStr, mStr] = monthYear.trim().split('-');
    return {
      year: parseInt(yStr, 10),
      month: parseInt(mStr, 10),
      monthYear: monthYear.trim()
    };
  }
  const current = getCurrentMonthYear();
  const [yStr, mStr] = current.split('-');
  return {
    year: parseInt(yStr, 10),
    month: parseInt(mStr, 10),
    monthYear: current
  };
}

export function formatMonthYearParts(year: number, month: number): string {
  const clampedMonth = Math.max(1, Math.min(12, month));
  return `${year}-${String(clampedMonth).padStart(2, '0')}`;
}

export function shiftMonthYear(monthYear: string, deltaMonths: number): string {
  const { year, month } = parseMonthYear(monthYear);
  const zeroBased = year * 12 + (month - 1) + deltaMonths;
  const newYear = Math.floor(zeroBased / 12);
  const newMonth = ((zeroBased % 12) + 12) % 12 + 1;
  return `${newYear}-${String(newMonth).padStart(2, '0')}`;
}

export function getDaysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function getMonthRange(monthYear: string): {
  year: number;
  month: number;
  monthYear: string;
  daysInMonth: number;
  startDate: string;
  endDate: string;
} {
  const { year, month } = parseMonthYear(monthYear);
  const daysInMonth = getDaysInMonth(year, month);
  const mm = String(month).padStart(2, '0');
  const dd = String(daysInMonth).padStart(2, '0');
  return {
    year,
    month,
    monthYear: `${year}-${mm}`,
    daysInMonth,
    startDate: `${year}-${mm}-01`,
    endDate: `${year}-${mm}-${dd}`
  };
}

export function formatMonthYearLabel(monthYear: string): string {
  const { year, month } = parseMonthYear(monthYear);
  return `${MONTH_FULL_NAMES[month - 1]} ${year}`;
}

export function formatShortMonthLabel(monthYear: string): string {
  const { year, month } = parseMonthYear(monthYear);
  return `${MONTH_SHORT_NAMES[month - 1]} ${year}`;
}

export function getMonthNames(): Array<{ value: number; label: string; shortLabel: string }> {
  return MONTH_FULL_NAMES.map((label, idx) => ({
    value: idx + 1,
    label,
    shortLabel: MONTH_SHORT_NAMES[idx]
  }));
}

/**
 * Extracts YYYY-MM-DD calendar date without shifting midnight UTC timestamps across timezones.
 */
export function extractCalendarDate(dateInput?: string | null): string {
  if (!dateInput) return '';
  const trimmed = String(dateInput).trim();
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(trimmed);
  if (match) return match[1];
  const parsed = new Date(trimmed);
  if (!isNaN(parsed.getTime())) {
    return parsed.toISOString().slice(0, 10);
  }
  return '';
}

export function extractMonthYear(dateInput?: string | null): string {
  const cal = extractCalendarDate(dateInput);
  return cal ? cal.slice(0, 7) : '';
}

/**
 * Anchors a YYYY-MM-DD input at 12:00:00Z so it never shifts calendar day in any timezone.
 */
export function toNoonUtcIso(dateStr: string): string {
  const cal = extractCalendarDate(dateStr) || getLocalDateString();
  return `${cal}T12:00:00.000Z`;
}

/**
 * Formats a transaction calendar date safely without UTC-to-local off-by-one shifts.
 */
export function formatDisplayDate(
  dateInput?: string | null,
  options: Intl.DateTimeFormatOptions = { day: '2-digit', month: 'short', year: 'numeric' }
): string {
  const cal = extractCalendarDate(dateInput);
  if (!cal) return '';
  const [y, m, d] = cal.split('-').map(Number);
  const utcMid = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  return utcMid.toLocaleDateString('en-IN', { ...options, timeZone: 'UTC' });
}
