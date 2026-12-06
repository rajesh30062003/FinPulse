export interface ParsedMonthYear {
  year: number;
  month: number; // 1-12
  monthYear: string; // YYYY-MM
}

export interface MonthBounds {
  year: number;
  month: number; // 1-12
  monthYear: string; // YYYY-MM
  daysInMonth: number;
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  startIso: string; // YYYY-MM-DDT00:00:00.000Z
  endIso: string; // YYYY-MM-DDT23:59:59.999Z
}

const MONTH_SHORT_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function getMonthShortLabel(month: number): string {
  return MONTH_SHORT_NAMES[(month - 1 + 12) % 12] || 'Jan';
}

export function getCurrentMonthYear(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

export function getDaysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function parseMonthYear(
  monthParam?: unknown,
  yearParam?: unknown,
  monthNumParam?: unknown
): ParsedMonthYear {
  if (typeof monthParam === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(monthParam.trim())) {
    const [yStr, mStr] = monthParam.trim().split('-');
    const year = parseInt(yStr, 10);
    const month = parseInt(mStr, 10);
    if (year >= 1900 && year <= 2100) {
      return { year, month, monthYear: `${year}-${String(month).padStart(2, '0')}` };
    }
  }

  const parsedYear = yearParam !== undefined ? parseInt(String(yearParam), 10) : NaN;
  const rawMonthCandidate = monthNumParam !== undefined ? monthNumParam : monthParam;
  const parsedMonth = rawMonthCandidate !== undefined ? parseInt(String(rawMonthCandidate), 10) : NaN;
  if (!isNaN(parsedYear) && parsedYear >= 1900 && parsedYear <= 2100 && !isNaN(parsedMonth) && parsedMonth >= 1 && parsedMonth <= 12) {
    return {
      year: parsedYear,
      month: parsedMonth,
      monthYear: `${parsedYear}-${String(parsedMonth).padStart(2, '0')}`
    };
  }

  const now = new Date();
  const year = !isNaN(parsedYear) && parsedYear >= 1900 && parsedYear <= 2100 ? parsedYear : now.getFullYear();
  const month = !isNaN(parsedMonth) && parsedMonth >= 1 && parsedMonth <= 12 ? parsedMonth : now.getMonth() + 1;
  return {
    year,
    month,
    monthYear: `${year}-${String(month).padStart(2, '0')}`
  };
}

export function getMonthBounds(year: number, month: number): MonthBounds {
  const daysInMonth = getDaysInMonth(year, month);
  const mm = String(month).padStart(2, '0');
  const dd = String(daysInMonth).padStart(2, '0');
  const monthYear = `${year}-${mm}`;
  const startDate = `${monthYear}-01`;
  const endDate = `${monthYear}-${dd}`;
  return {
    year,
    month,
    monthYear,
    daysInMonth,
    startDate,
    endDate,
    startIso: `${startDate}T00:00:00.000Z`,
    endIso: `${endDate}T23:59:59.999Z`
  };
}

export function getYearBounds(year: number) {
  return {
    year,
    startDate: `${year}-01-01`,
    endDate: `${year}-12-31`,
    startIso: `${year}-01-01T00:00:00.000Z`,
    endIso: `${year}-12-31T23:59:59.999Z`
  };
}

export function shiftMonthYear(monthYear: string, deltaMonths: number): string {
  const { year, month } = parseMonthYear(monthYear);
  const zeroBased = year * 12 + (month - 1) + deltaMonths;
  const newYear = Math.floor(zeroBased / 12);
  const newMonth = ((zeroBased % 12) + 12) % 12 + 1;
  return `${newYear}-${String(newMonth).padStart(2, '0')}`;
}

/**
 * Extracts a YYYY-MM-DD calendar date without local-timezone shifting.
 * ISO strings like "2026-11-06T00:00:00.000Z" or "2026-11-06" preserve "2026-11-06".
 */
export function extractCalendarDate(dateInput?: string | Date | null): string {
  if (!dateInput) return '';
  if (typeof dateInput === 'string') {
    const trimmed = dateInput.trim();
    const match = /^(\d{4}-\d{2}-\d{2})/.exec(trimmed);
    if (match) return match[1];
    const parsed = new Date(trimmed);
    if (!isNaN(parsed.getTime())) {
      return parsed.toISOString().slice(0, 10);
    }
    return '';
  }
  if (dateInput instanceof Date && !isNaN(dateInput.getTime())) {
    return dateInput.toISOString().slice(0, 10);
  }
  return '';
}

export function extractMonthYear(dateInput?: string | Date | null): string {
  const calDate = extractCalendarDate(dateInput);
  return calDate ? calDate.slice(0, 7) : '';
}

export function isDateInRange(dateInput: string | Date, startDate: string, endDate: string): boolean {
  const calDate = extractCalendarDate(dateInput);
  if (!calDate) return false;
  return calDate >= startDate && calDate <= endDate;
}

/**
 * Normalizes incoming transaction date strings so YYYY-MM-DD inputs are anchored at 12:00:00Z
 * (preventing +/- 1 day shifts across timezones), while preserving full ISO timestamps.
 */
export function normalizeTransactionDate(dateInput?: string | null): string {
  if (!dateInput || typeof dateInput !== 'string' || !dateInput.trim()) {
    return new Date().toISOString();
  }
  const trimmed = dateInput.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return `${trimmed}T12:00:00.000Z`;
  }
  const parsed = new Date(trimmed);
  if (isNaN(parsed.getTime())) {
    return new Date().toISOString();
  }
  return parsed.toISOString();
}
