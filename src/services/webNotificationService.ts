import type { IInvestment } from '../types';
import { buildClientInvestmentSchedule } from '../utils/investmentSip';

export type BrowserNotificationPermission = 'granted' | 'denied' | 'default' | 'unsupported';

const WEB_SIP_NOTIF_ENABLED_KEY = 'finpulse_web_sip_notif_enabled_v1';
const WEB_SIP_SENT_KEYS_STORAGE = 'finpulse_web_sip_sent_keys_v1';

function readSentKeys(): Set<string> {
  try {
    if (typeof localStorage === 'undefined') return new Set();
    const raw = localStorage.getItem(WEB_SIP_SENT_KEYS_STORAGE);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? new Set(arr.map(String)) : new Set();
  } catch {
    return new Set();
  }
}

function writeSentKeys(keys: Set<string>): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(WEB_SIP_SENT_KEYS_STORAGE, JSON.stringify(Array.from(keys).slice(-250)));
  } catch {
    // Ignore storage quota errors
  }
}

export const webNotificationService = {
  isSupported(): boolean {
    return typeof window !== 'undefined' && 'Notification' in window;
  },

  getPermission(): BrowserNotificationPermission {
    if (!this.isSupported()) return 'unsupported';
    return window.Notification.permission as BrowserNotificationPermission;
  },

  async requestPermission(): Promise<BrowserNotificationPermission> {
    if (!this.isSupported()) return 'unsupported';
    try {
      const res = await window.Notification.requestPermission();
      return res as BrowserNotificationPermission;
    } catch {
      return 'denied';
    }
  },

  isSipBrowserNotificationsEnabled(): boolean {
    try {
      if (typeof localStorage === 'undefined') return true;
      const val = localStorage.getItem(WEB_SIP_NOTIF_ENABLED_KEY);
      return val !== 'false';
    } catch {
      return true;
    }
  },

  setSipBrowserNotificationsEnabled(enabled: boolean): void {
    try {
      if (typeof localStorage === 'undefined') return;
      localStorage.setItem(WEB_SIP_NOTIF_ENABLED_KEY, enabled ? 'true' : 'false');
    } catch {
      // Ignore storage errors
    }
  },

  /**
   * Dispatches browser notifications for due/overdue SIP installments without duplicates.
   * Opening/clicking a notification navigates to the investment and NEVER marks it paid.
   */
  dispatchDueSipNotifications(
    investments: IInvestment[],
    onSelectInvestment?: (investmentId: string) => void
  ): number {
    if (!this.isSupported()) return 0;
    if (this.getPermission() !== 'granted') return 0;
    if (!this.isSipBrowserNotificationsEnabled()) return 0;

    const sent = readSentKeys();
    let dispatched = 0;

    for (const inv of investments) {
      if (!inv.isRecurring || inv.notificationsEnabled === false) continue;
      const { summary } = buildClientInvestmentSchedule(inv);
      if (!summary.isReminderDueNow || !summary.reminderPeriodKey) continue;

      const dedupeKey = `${inv.id}:${summary.reminderPeriodKey}:${summary.nextDueDate || ''}`;
      if (sent.has(dedupeKey)) continue;

      const amt = (inv.contributionAmountInPaise || inv.investedAmountInPaise || 0) / 100;
      const amtFormatted = amt.toLocaleString('en-IN', { style: 'currency', currency: 'INR' });
      const statusLabel = summary.nextPaymentStatus === 'Overdue' ? 'Overdue' : 'Due';

      try {
        const notification = new window.Notification(
          `FinPulse SIP ${statusLabel}: ${inv.name}`,
          {
            body: `${summary.frequency} contribution of ${amtFormatted} (${summary.reminderPeriodKey}) is ${statusLabel.toLowerCase()}. Open to review or Pay Now.`,
            tag: `finpulse-sip-${inv.id}-${summary.reminderPeriodKey}`,
          }
        );
        notification.onclick = () => {
          try {
            window.focus();
          } catch {
            // Ignore focus restrictions
          }
          onSelectInvestment?.(inv.id);
          notification.close();
        };
        sent.add(dedupeKey);
        dispatched++;
      } catch {
        // Ignore browser notification exceptions
      }
    }

    if (dispatched > 0) {
      writeSentKeys(sent);
    }
    return dispatched;
  },
};
