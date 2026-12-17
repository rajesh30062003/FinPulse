import {
  extractCalendarDate,
  extractMonthYear,
  formatDisplayDate,
  formatMonthYearLabel,
  formatShortMonthLabel,
  getCurrentMonthYear,
  getLocalDateString,
  parseMonthYear,
  shiftMonthYear,
  toNoonUtcIso,
} from '../../utils/dateUtils';

export {
  extractCalendarDate,
  extractMonthYear,
  formatDisplayDate,
  formatMonthYearLabel,
  formatShortMonthLabel,
  getCurrentMonthYear,
  getLocalDateString,
  parseMonthYear,
  shiftMonthYear,
  toNoonUtcIso,
};

/**
 * Returns the currency symbol matching FinPulse supported currencies.
 */
export function getCurrencySymbol(currency: string = 'INR'): string {
  const code = (currency || 'INR').trim().toUpperCase();
  if (code === 'USD') return '$';
  if (code === 'EUR') return '€';
  if (code === 'GBP') return '£';
  return '₹';
}

export function formatMaskedCurrency(currency: string = 'INR'): string {
  return `${getCurrencySymbol(currency)} ••••••`;
}

/**
 * Formats monetary amounts stored in paise/minor units using FinPulse's
 * established en-IN locale and user currency convention (default INR).
 */
export function formatCurrencyFromPaise(
  paise: number,
  currency: string = 'INR',
  showDecimals: boolean = false
): string {
  const safePaise = Number.isFinite(paise) ? paise : 0;
  const majorUnits = safePaise / 100;
  const resolvedCurrency = (currency || 'INR').trim().toUpperCase();
  const locale = resolvedCurrency === 'INR' ? 'en-IN' : 'en-US';

  return majorUnits.toLocaleString(locale, {
    style: 'currency',
    currency: resolvedCurrency,
    minimumFractionDigits: showDecimals ? 2 : 0,
    maximumFractionDigits: 2,
  });
}

export function formatMobileTransactionDate(dateInput?: string | null): string {
  const cal = extractCalendarDate(dateInput);
  if (!cal) return 'Unknown date';
  return formatDisplayDate(cal, { day: '2-digit', month: 'short', year: 'numeric' });
}

export function formatMobileShortDate(dateInput?: string | null): string {
  const cal = extractCalendarDate(dateInput);
  if (!cal) return '—';
  return formatDisplayDate(cal, { day: 'numeric', month: 'short' });
}

export function formatRelativeTimestamp(isoString?: string | null): string {
  if (!isoString) return '';
  const parsed = new Date(isoString);
  if (isNaN(parsed.getTime())) return '';

  const diffMs = Date.now() - parsed.getTime();
  if (diffMs < 60_000) return 'Just now';
  const diffMins = Math.floor(diffMs / 60_000);
  if (diffMins < 60) return `${diffMins}m ago`;
  const diffHours = Math.floor(diffMins / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 7) return `${diffDays}d ago`;
  return parsed.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}
