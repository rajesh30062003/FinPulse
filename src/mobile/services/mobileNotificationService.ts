import { Capacitor } from '@capacitor/core';
import {
  LocalNotifications,
  type ActionPerformed,
  type LocalNotificationSchema,
} from '@capacitor/local-notifications';
import type { ICreditCard, IFixedDeposit, IInvestment, INotification } from '../types';
import { formatCurrencyFromPaise } from '../utils/formatters';
import { buildClientInvestmentSchedule } from '../../utils/investmentSip';

export type NotificationPermissionState =
  | 'granted'
  | 'denied'
  | 'prompt'
  | 'prompt-with-rationale'
  | 'unsupported';

export type FinPulseNotificationChannelId =
  | 'finpulse_transactions'
  | 'finpulse_budgets'
  | 'finpulse_bills'
  | 'finpulse_fd'
  | 'finpulse_investments'
  | 'finpulse_account'
  | 'finpulse_updates';

export interface NotificationTapRoute {
  route:
    | 'home'
    | 'transactions'
    | 'accounts'
    | 'insights'
    | 'budget'
    | 'fixed-deposits'
    | 'investments'
    | 'notifications'
    | 'app-update';
  notificationId?: string;
  cardId?: string;
  fdId?: string;
  investmentId?: string;
  periodKey?: string;
  actionId?: string;
  version?: string;
  buildNumber?: number;
}

const PROMPT_ASKED_STORAGE_KEY = 'finpulse_notif_prompt_asked_v1';
const NOTIFIED_IDS_STORAGE_KEY = 'finpulse_notified_ids_v1';
const NOTIFIED_UPDATE_BUILD_KEY = 'finpulse_notified_update_build_v1';
const BUDGET_ALERT_KEY = 'finpulse_budget_alert_state_v1';
const SCHEDULED_SIP_IDS_KEY = 'finpulse_scheduled_sip_ids_v1';
const SIP_LOCAL_NOTIF_ENABLED_KEY = 'finpulse_mobile_sip_notif_enabled_v1';
const SIP_ACTION_TYPE_ID = 'FINPULSE_SIP_REMINDER';

let channelsInitialized = false;
let channelsInitPromise: Promise<void> | null = null;

function isNativeAndroidOrIos(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

function stablePositiveIntId(seed: string): number {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  const abs = Math.abs(hash);
  return abs === 0 ? 1001 : (abs % 2_000_000_000) + 1;
}

function readStringSet(key: string): Set<string> {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? new Set(arr.map(String)) : new Set();
  } catch {
    return new Set();
  }
}

function writeStringSet(key: string, set: Set<string>): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const trimmed = Array.from(set).slice(-250);
    localStorage.setItem(key, JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota errors
  }
}

function channelForBackendType(type: INotification['type']): FinPulseNotificationChannelId {
  switch (type) {
    case 'bill_reminder':
      return 'finpulse_bills';
    case 'fd_maturity':
      return 'finpulse_fd';
    case 'investment_sip':
      return 'finpulse_investments';
    case 'budget_exceeded':
      return 'finpulse_budgets';
    case 'low_balance':
    case 'general':
    case 'system':
    default:
      return 'finpulse_account';
  }
}

function routeForBackendType(notif: INotification): NotificationTapRoute {
  switch (notif.type) {
    case 'bill_reminder':
      return {
        route: 'accounts',
        notificationId: notif.id,
        cardId: notif.metadata?.cardId,
      };
    case 'fd_maturity':
      return {
        route: 'fixed-deposits',
        notificationId: notif.id,
        fdId: notif.metadata?.fdId,
      };
    case 'investment_sip':
      return {
        route: 'investments',
        notificationId: notif.id,
        investmentId: notif.metadata?.investmentId,
        periodKey: notif.metadata?.periodKey,
      };
    case 'budget_exceeded':
      return {
        route: 'budget',
        notificationId: notif.id,
      };
    case 'low_balance':
      return {
        route: 'accounts',
        notificationId: notif.id,
      };
    default:
      return {
        route: 'notifications',
        notificationId: notif.id,
      };
  }
}

export const mobileNotificationService = {
  isNativePlatform(): boolean {
    return isNativeAndroidOrIos();
  },

  async ensureChannels(): Promise<void> {
    if (!isNativeAndroidOrIos() || channelsInitialized) return;
    if (channelsInitPromise) return channelsInitPromise;
    if (Capacitor.getPlatform() !== 'android') {
      channelsInitialized = true;
      return;
    }

    const channels = [
      {
        id: 'finpulse_transactions',
        name: 'Transaction Alerts',
        description: 'Confirmations and activity alerts for income, expenses, and transfers',
        importance: 4 as const,
        visibility: 1 as const,
        vibration: true,
      },
      {
        id: 'finpulse_budgets',
        name: 'Budget Warnings',
        description: 'Alerts when spending reaches or exceeds monthly budget thresholds',
        importance: 4 as const,
        visibility: 1 as const,
        vibration: true,
      },
      {
        id: 'finpulse_bills',
        name: 'Bill Reminders',
        description: 'Upcoming credit card statement and payment due date reminders',
        importance: 4 as const,
        visibility: 1 as const,
        vibration: true,
      },
      {
        id: 'finpulse_fd',
        name: 'Fixed Deposit Alerts',
        description: 'Fixed Deposit maturity countdowns and payout reminders',
        importance: 3 as const,
        visibility: 1 as const,
        vibration: true,
      },
      {
        id: 'finpulse_investments',
        name: 'Investment SIP Reminders',
        description: 'Recurring SIP contribution due dates and maturity alerts',
        importance: 4 as const,
        visibility: 1 as const,
        vibration: true,
      },
      {
        id: 'finpulse_account',
        name: 'Account & Balance Alerts',
        description: 'Low bank balance warnings and important account activity',
        importance: 3 as const,
        visibility: 1 as const,
        vibration: true,
      },
      {
        id: 'finpulse_updates',
        name: 'App Updates',
        description: 'Alerts when a new verified FinPulse Android release is available to install',
        importance: 4 as const,
        visibility: 1 as const,
        vibration: true,
      },
    ];

    channelsInitPromise = (async () => {
      await Promise.all(
        channels.map((ch) =>
          LocalNotifications.createChannel(ch).catch(() => {
            // Ignore channel errors on older Android APIs
          })
        )
      );
      try {
        await LocalNotifications.registerActionTypes({
          types: [
            {
              id: SIP_ACTION_TYPE_ID,
              actions: [
                { id: 'pay_now', title: 'Pay Now' },
                { id: 'remind_later', title: 'Remind Later' },
                { id: 'dismiss', title: 'Dismiss', destructive: false },
              ],
            },
          ],
        });
      } catch {
        // Ignore action type errors on unsupported environments
      }
      channelsInitialized = true;
    })().finally(() => {
      channelsInitPromise = null;
    });

    return channelsInitPromise;
  },

  isSipDeviceNotificationsEnabled(): boolean {
    try {
      if (typeof localStorage === 'undefined') return true;
      return localStorage.getItem(SIP_LOCAL_NOTIF_ENABLED_KEY) !== 'false';
    } catch {
      return true;
    }
  },

  setSipDeviceNotificationsEnabled(enabled: boolean): void {
    try {
      if (typeof localStorage === 'undefined') return;
      localStorage.setItem(SIP_LOCAL_NOTIF_ENABLED_KEY, enabled ? 'true' : 'false');
    } catch {
      // Ignore storage errors
    }
  },

  async getPermissionStatus(): Promise<NotificationPermissionState> {
    if (isNativeAndroidOrIos()) {
      try {
        const res = await LocalNotifications.checkPermissions();
        return (res.display as NotificationPermissionState) || 'prompt';
      } catch {
        return 'unsupported';
      }
    }

    if (typeof window !== 'undefined' && 'Notification' in window) {
      const perm = window.Notification.permission;
      if (perm === 'granted') return 'granted';
      if (perm === 'denied') return 'denied';
      return 'prompt';
    }

    return 'unsupported';
  },

  async requestPermissionExplicit(): Promise<NotificationPermissionState> {
    if (isNativeAndroidOrIos()) {
      try {
        await this.ensureChannels();
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(PROMPT_ASKED_STORAGE_KEY, '1');
        }
        const res = await LocalNotifications.requestPermissions();
        return (res.display as NotificationPermissionState) || 'denied';
      } catch {
        return 'denied';
      }
    }

    if (typeof window !== 'undefined' && 'Notification' in window) {
      try {
        const res = await window.Notification.requestPermission();
        return res === 'granted' ? 'granted' : res === 'denied' ? 'denied' : 'prompt';
      } catch {
        return 'denied';
      }
    }

    return 'unsupported';
  },

  /**
   * Requests notification permission automatically once after sign-in when status is prompt.
   * Never repeatedly prompts if the user already granted or denied permission.
   */
  async requestPermissionOnceOnLogin(): Promise<NotificationPermissionState> {
    const current = await this.getPermissionStatus();
    if (current === 'granted' || current === 'denied' || current === 'unsupported') {
      return current;
    }

    const alreadyAsked =
      typeof localStorage !== 'undefined' &&
      localStorage.getItem(PROMPT_ASKED_STORAGE_KEY) === '1';

    if (alreadyAsked) {
      return current;
    }

    return this.requestPermissionExplicit();
  },

  async dispatchImmediate(params: {
    idKey: string;
    title: string;
    body: string;
    largeBody?: string;
    channelId: FinPulseNotificationChannelId;
    extra?: NotificationTapRoute;
  }): Promise<boolean> {
    const status = await this.getPermissionStatus();
    if (status !== 'granted') return false;

    if (isNativeAndroidOrIos()) {
      try {
        await this.ensureChannels();
        const notification: LocalNotificationSchema = {
          id: stablePositiveIntId(params.idKey),
          title: params.title,
          body: params.body,
          largeBody: params.largeBody || params.body,
          channelId: params.channelId,
          smallIcon: 'ic_stat_finpulse',
          iconColor: '#4F46E5',
          autoCancel: true,
          foreground: true,
          isExactNotification: false,
          extra: params.extra,
        };
        await LocalNotifications.schedule({ notifications: [notification] });
        return true;
      } catch {
        return false;
      }
    }

    if (typeof window !== 'undefined' && 'Notification' in window && window.Notification.permission === 'granted') {
      try {
        new window.Notification(params.title, { body: params.body });
        return true;
      } catch {
        return false;
      }
    }

    return false;
  },

  async sendTestNotification(): Promise<{ sent: boolean; status: NotificationPermissionState }> {
    const status = await this.getPermissionStatus();
    if (status !== 'granted') {
      return { sent: false, status };
    }
    const sent = await this.dispatchImmediate({
      idKey: `finpulse-test-${Date.now()}`,
      title: 'FinPulse Notifications Active',
      body: 'Transaction alerts, budget warnings, bill reminders, and FD maturity alerts are enabled on this device.',
      channelId: 'finpulse_account',
      extra: { route: 'notifications' },
    });
    return { sent, status };
  },

  async syncBackendNotifications(notifications: INotification[]): Promise<void> {
    const status = await this.getPermissionStatus();
    if (status !== 'granted' || notifications.length === 0) return;

    const seen = readStringSet(NOTIFIED_IDS_STORAGE_KEY);
    const unreadFresh = notifications.filter((n) => !n.isRead && !seen.has(n.id));
    if (unreadFresh.length === 0) return;

    // Limit burst to most recent 3 unread notifications per sync
    for (const notif of unreadFresh.slice(0, 3)) {
      const dispatched = await this.dispatchImmediate({
        idKey: `srv-${notif.id}`,
        title: notif.title,
        body: notif.message,
        channelId: channelForBackendType(notif.type),
        extra: routeForBackendType(notif),
      });
      if (dispatched) {
        seen.add(notif.id);
      }
    }
    // Mark remaining older unread IDs as seen after initial burst to avoid flooding
    for (const notif of unreadFresh.slice(3)) {
      seen.add(notif.id);
    }
    writeStringSet(NOTIFIED_IDS_STORAGE_KEY, seen);
  },

  async scheduleUpcomingReminders(
    cards: ICreditCard[],
    fixedDeposits: IFixedDeposit[],
    currency: string = 'INR'
  ): Promise<void> {
    if (!isNativeAndroidOrIos()) return;
    const status = await this.getPermissionStatus();
    if (status !== 'granted') return;

    await this.ensureChannels();
    const now = new Date();
    const toSchedule: LocalNotificationSchema[] = [];

    // 1. Schedule credit card bill reminders 2 days before due date at 09:30 AM
    for (const card of cards) {
      if (card.isActive === false || card.status === 'Closed' || card.outstandingBalanceInPaise <= 0) {
        continue;
      }
      const reminderDay = Math.max(1, card.dueDay - 2);
      const target = new Date(now.getFullYear(), now.getMonth(), reminderDay, 9, 30, 0);
      if (target.getTime() <= now.getTime()) {
        target.setMonth(target.getMonth() + 1);
      }
      toSchedule.push({
        id: stablePositiveIntId(`cc-due-${card.id}`),
        title: `Upcoming Card Bill: ${card.cardName}`,
        body: `Outstanding ${formatCurrencyFromPaise(card.outstandingBalanceInPaise, currency)} is due on the ${card.dueDay}th.`,
        channelId: 'finpulse_bills',
        smallIcon: 'ic_stat_finpulse',
        iconColor: '#4F46E5',
        autoCancel: true,
        isExactNotification: false,
        schedule: { at: target },
        extra: { route: 'accounts', cardId: card.id } satisfies NotificationTapRoute,
      });
    }

    // 2. Schedule FD maturity reminders 7 days before maturity at 09:30 AM
    for (const fd of fixedDeposits) {
      if (fd.status !== 'Active') continue;
      const mat = new Date(fd.maturityDate);
      if (isNaN(mat.getTime())) continue;
      const remindAt = new Date(mat.getTime() - 7 * 86_400_000);
      remindAt.setHours(9, 30, 0, 0);
      if (remindAt.getTime() > now.getTime()) {
        toSchedule.push({
          id: stablePositiveIntId(`fd-mat-${fd.id}`),
          title: `FD Maturing Soon: ${fd.fdName}`,
          body: `${fd.bankName} FD matures on ${mat.toLocaleDateString('en-IN')} (${formatCurrencyFromPaise(fd.maturityAmountInPaise, currency)}).`,
          channelId: 'finpulse_fd',
          smallIcon: 'ic_stat_finpulse',
          iconColor: '#4F46E5',
          autoCancel: true,
          isExactNotification: false,
          schedule: { at: remindAt },
          extra: { route: 'fixed-deposits', fdId: fd.id } satisfies NotificationTapRoute,
        });
      }
    }

    if (toSchedule.length > 0) {
      try {
        await LocalNotifications.schedule({ notifications: toSchedule });
      } catch {
        // Non-fatal if OS rejects scheduling
      }
    }
  },

  /**
   * Cancels stale/disabled/paid SIP local notifications and schedules updated monthly reminders
   * for active recurring investments without duplicates. Never marks any contribution paid.
   */
  async scheduleInvestmentReminders(
    investments: IInvestment[],
    currency: string = 'INR'
  ): Promise<{ cancelledIds: number[]; scheduledCount: number }> {
    const previouslyTracked = Array.from(readStringSet(SCHEDULED_SIP_IDS_KEY))
      .map((v) => Number(v))
      .filter((n) => Number.isFinite(n) && n > 0);

    const status = await this.getPermissionStatus();
    const deviceSipEnabled = this.isSipDeviceNotificationsEnabled();
    const now = new Date();
    const toSchedule: LocalNotificationSchema[] = [];
    const activeIds = new Set<string>();

    if (deviceSipEnabled && status === 'granted') {
      for (const inv of investments) {
        if (!inv.isRecurring || inv.notificationsEnabled === false) continue;
        const { summary } = buildClientInvestmentSchedule(inv);
        if (summary.lifecycleStatus !== 'Active' || !summary.nextDueDate || !summary.nextPeriodKey) {
          continue;
        }
        const dismissed = Array.isArray(inv.dismissedPeriods) ? inv.dismissedPeriods : [];
        if (dismissed.includes(summary.nextPeriodKey)) continue;

        let triggerAt: Date | null = null;
        if (inv.snoozedUntil && !Number.isNaN(Date.parse(inv.snoozedUntil))) {
          const snoozed = new Date(inv.snoozedUntil);
          if (snoozed.getTime() > now.getTime()) {
            triggerAt = snoozed;
          }
        }
        if (!triggerAt) {
          const [y, m, d] = summary.nextDueDate.split('-').map(Number);
          if (!y || !m || !d) continue;
          const leadDays = summary.reminderDaysBefore || 0;
          triggerAt = new Date(y, m - 1, d - leadDays, 9, 0, 0, 0);
          if (triggerAt.getTime() <= now.getTime()) {
            // If due date is today or overdue, schedule shortly (1 min ahead) unless already notified
            triggerAt = new Date(now.getTime() + 60_000);
          }
        }

        const notifId = stablePositiveIntId(`sip-${inv.id}`);
        activeIds.add(String(notifId));
        const amtPaise = inv.contributionAmountInPaise || inv.investedAmountInPaise || 0;
        toSchedule.push({
          id: notifId,
          title: `SIP Reminder: ${inv.name}`,
          body: `${summary.frequency} contribution of ${formatCurrencyFromPaise(amtPaise, currency)} (${summary.nextPeriodKey}) is due on ${summary.nextDueDate}.`,
          channelId: 'finpulse_investments',
          actionTypeId: SIP_ACTION_TYPE_ID,
          smallIcon: 'ic_stat_finpulse',
          iconColor: '#4F46E5',
          autoCancel: true,
          isExactNotification: false,
          schedule: { at: triggerAt },
          extra: {
            route: 'investments',
            investmentId: inv.id,
            periodKey: summary.nextPeriodKey,
          } satisfies NotificationTapRoute,
        });
      }
    }

    const cancelledIds = previouslyTracked.filter((id) => !activeIds.has(String(id)));
    if (isNativeAndroidOrIos()) {
      try {
        // Cancel both obsolete tracked IDs and any active IDs before rescheduling updated dates
        const idsToCancel = Array.from(new Set([...previouslyTracked, ...Array.from(activeIds).map(Number)]));
        if (idsToCancel.length > 0) {
          await LocalNotifications.cancel({
            notifications: idsToCancel.map((id) => ({ id })),
          });
        }
        if (toSchedule.length > 0 && status === 'granted' && deviceSipEnabled) {
          await this.ensureChannels();
          await LocalNotifications.schedule({ notifications: toSchedule });
        }
      } catch {
        // Non-fatal on unsupported runtimes
      }
    }

    writeStringSet(SCHEDULED_SIP_IDS_KEY, activeIds);
    return { cancelledIds, scheduledCount: toSchedule.length };
  },

  async notifyTransactionRecorded(params: {
    mode: 'expense' | 'income' | 'transfer';
    amountInPaise: number;
    description: string;
    currency: string;
  }): Promise<void> {
    const formatted = formatCurrencyFromPaise(params.amountInPaise, params.currency);
    const title =
      params.mode === 'income'
        ? `Income Credited: ${formatted}`
        : params.mode === 'transfer'
        ? `Transfer Completed: ${formatted}`
        : `Expense Recorded: ${formatted}`;

    await this.dispatchImmediate({
      idKey: `tx-${Date.now()}`,
      title,
      body: params.description,
      channelId: 'finpulse_transactions',
      extra: { route: 'transactions' },
    });
  },

  async notifyBudgetThresholdIfNeeded(params: {
    monthYear: string;
    utilizationPercent: number;
    spentPaise: number;
    budgetPaise: number;
    currency: string;
  }): Promise<void> {
    if (params.budgetPaise <= 0 || params.utilizationPercent < 80) return;

    const level = params.utilizationPercent >= 100 ? 'exceeded' : 'warning';
    const key = `${params.monthYear}:${level}`;
    const seen = readStringSet(BUDGET_ALERT_KEY);
    if (seen.has(key)) return;

    const sent = await this.dispatchImmediate({
      idKey: `budget-${key}`,
      title:
        level === 'exceeded'
          ? `Monthly Budget Exceeded (${params.utilizationPercent}%)`
          : `Budget Warning: ${params.utilizationPercent}% Used`,
      body: `Spent ${formatCurrencyFromPaise(params.spentPaise, params.currency)} of ${formatCurrencyFromPaise(params.budgetPaise, params.currency)} for ${params.monthYear}.`,
      channelId: 'finpulse_budgets',
      extra: { route: 'budget' },
    });

    if (sent) {
      seen.add(key);
      writeStringSet(BUDGET_ALERT_KEY, seen);
    }
  },

  async notifyAccountActivity(params: {
    title: string;
    body: string;
    route?: NotificationTapRoute['route'];
  }): Promise<void> {
    await this.dispatchImmediate({
      idKey: `act-${Date.now()}`,
      title: params.title,
      body: params.body,
      channelId: 'finpulse_account',
      extra: { route: params.route || 'accounts' },
    });
  },

  /**
   * Sends a local Android/web notification once per buildNumber when a new app release is detected.
   * Respects notification permissions and never sends duplicate notifications for the same build.
   */
  async notifyAppUpdateAvailable(params: {
    version: string;
    buildNumber: number;
    updateType?: 'normal' | 'important' | 'critical';
    releaseNotes?: string[];
  }): Promise<{
    sent: boolean;
    skippedDuplicate: boolean;
    permissionStatus: NotificationPermissionState;
  }> {
    const buildKey = String(params.buildNumber);
    const seen = readStringSet(NOTIFIED_UPDATE_BUILD_KEY);
    if (seen.has(buildKey)) {
      return {
        sent: false,
        skippedDuplicate: true,
        permissionStatus: await this.getPermissionStatus(),
      };
    }

    let status = await this.getPermissionStatus();
    if (status === 'prompt' || status === 'prompt-with-rationale') {
      status = await this.requestPermissionOnceOnLogin();
    }

    if (status !== 'granted') {
      return {
        sent: false,
        skippedDuplicate: false,
        permissionStatus: status,
      };
    }

    const label =
      params.updateType === 'critical'
        ? `Critical Update: FinPulse v${params.version}`
        : params.updateType === 'important'
        ? `Important Update: FinPulse v${params.version}`
        : `FinPulse v${params.version} Available`;
    const firstNote = params.releaseNotes?.[0]
      ? ` ${params.releaseNotes[0]}`
      : ' Tap to review release notes and install securely.';

    const sent = await this.dispatchImmediate({
      idKey: `app-update-${params.buildNumber}`,
      title: label,
      body: `Build ${params.buildNumber} is ready.${firstNote}`,
      channelId: 'finpulse_updates',
      extra: {
        route: 'app-update',
        version: params.version,
        buildNumber: params.buildNumber,
      },
    });

    if (sent) {
      seen.add(buildKey);
      writeStringSet(NOTIFIED_UPDATE_BUILD_KEY, seen);
    }

    return {
      sent,
      skippedDuplicate: false,
      permissionStatus: status,
    };
  },

  async registerListeners(
    onActionPerformed: (route: NotificationTapRoute) => void,
    onReceived?: () => void
  ): Promise<() => void> {
    if (!isNativeAndroidOrIos()) return () => {};

    const handles: Array<{ remove: () => Promise<void> }> = [];
    try {
      const h1 = await LocalNotifications.addListener('localNotificationReceived', () => {
        onReceived?.();
      });
      handles.push(h1);

      const h2 = await LocalNotifications.addListener(
        'localNotificationActionPerformed',
        (event: ActionPerformed) => {
          const extra = (event.notification?.extra as NotificationTapRoute | undefined) || {
            route: 'notifications',
          };
          onActionPerformed({
            ...extra,
            actionId: event.actionId,
          });
        }
      );
      handles.push(h2);
    } catch {
      // Ignore if plugin unavailable
    }

    return () => {
      for (const h of handles) {
        void h.remove();
      }
    };
  },
};
