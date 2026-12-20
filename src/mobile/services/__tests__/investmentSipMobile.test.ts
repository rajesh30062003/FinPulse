import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addMonthsClamped,
  buildClientInvestmentSchedule,
  computeInvestmentDatesPreview,
  formatDurationLabel,
  getInvestmentStatusStyle,
} from '../../../utils/investmentSip';
import { createMobileApiClient } from '../mobileApi';
import { createMobileFinancialService } from '../mobileFinancialService';
import { mobileNotificationService } from '../mobileNotificationService';
import type { IInvestment } from '../../types';

function makeJsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function installMockLocalStorage() {
  const store = new Map<string, string>();
  const mockStorage: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
  (globalThis as any).localStorage = mockStorage;
  return mockStorage;
}

test('Client SIP math handles month-end clamping, leap years, 10+20=30yr lifecycle, and all 9 status badges', () => {
  assert.equal(addMonthsClamped('2025-01-31', 1, 31), '2025-02-28');
  assert.equal(addMonthsClamped('2024-01-31', 1, 31), '2024-02-29');
  assert.equal(addMonthsClamped('2024-02-29', 12), '2025-02-28');
  assert.equal(addMonthsClamped('2024-02-29', 48), '2028-02-29');

  const dates = computeInvestmentDatesPreview({
    startDate: '2026-06-01',
    contributionDurationMonths: 120,
    holdingDurationMonths: 240,
  });
  assert.equal(dates.totalLifecycleMonths, 360);
  assert.equal(dates.contributionEndDate, '2036-06-01');
  assert.equal(dates.maturityDate, '2056-06-01');
  assert.equal(formatDurationLabel(120), '10 yrs');
  assert.equal(formatDurationLabel(18), '1 yr 6 mos');

  const statuses = [
    'Upcoming',
    'Due',
    'Paid',
    'Overdue',
    'Skipped',
    'Deferred',
    'Contribution Completed',
    'Holding',
    'Matured',
  ] as const;

  for (const st of statuses) {
    const style = getInvestmentStatusStyle(st);
    assert.equal(style.label, st);
    assert.ok(style.webClass.length > 0);
    assert.ok(style.mobileClass.length > 0);
  }
});

test('Client SIP schedule transitions accurately between Active, Holding, and Matured', () => {
  const sipInv: IInvestment = {
    id: 'mob-inv-1',
    userId: 'u1',
    name: 'Long Term Index SIP',
    type: 'Mutual Funds',
    riskLevel: 'Moderate Risk',
    investedAmountInPaise: 200000,
    currentValueInPaise: 250000,
    investmentDate: '2024-01-15',
    startDate: '2024-01-15',
    isRecurring: true,
    frequency: 'Yearly',
    paymentDayOfMonth: 15,
    contributionAmountInPaise: 100000,
    contributionDurationMonths: 24,
    holdingDurationMonths: 12,
    contributions: [
      {
        id: 'mc1',
        periodKey: '2024-01',
        dueDate: '2024-01-15',
        scheduledAmountInPaise: 100000,
        paidAmountInPaise: 100000,
        status: 'Paid',
        paidDate: '2024-01-15',
        paymentMethod: 'Credit Card',
        creditCardId: 'card-1',
        createdAt: '2024-01-15T10:00:00Z',
      },
      {
        id: 'mc2',
        periodKey: '2025-01',
        dueDate: '2025-01-15',
        scheduledAmountInPaise: 100000,
        paidAmountInPaise: 100000,
        status: 'Paid',
        paidDate: '2025-01-15',
        paymentMethod: 'Bank Account',
        sourceAccountId: 'bank-1',
        createdAt: '2025-01-15T10:00:00Z',
      },
    ],
  };

  const holdBuilt = buildClientInvestmentSchedule(sipInv, '2026-06-01');
  assert.equal(holdBuilt.summary.lifecycleStatus, 'Holding');
  assert.equal(holdBuilt.summary.isContributionCompleted, true);
  assert.equal(holdBuilt.schedule.filter((s) => s.status === 'Paid').length, 2);

  const matBuilt = buildClientInvestmentSchedule(sipInv, '2027-02-01');
  assert.equal(matBuilt.summary.lifecycleStatus, 'Matured');
});

test('mobileFinancialService calls Credit Card investment payment, Pay Now, Skip/Defer, Schedule, and Notification endpoints accurately', async () => {
  const calls: Array<{ url: string; method: string; body?: any }> = [];
  const client = createMobileApiClient({
    getBaseUrl: () => 'https://finpulse.test/api',
    fetchImpl: async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method: init?.method || 'GET', body });

      if (url.endsWith('/investments/inv-1/schedule')) {
        return makeJsonResponse(200, {
          investment: { id: 'inv-1', name: 'Test SIP' },
          schedule: [],
          summary: { lifecycleStatus: 'Active' },
          contributions: [],
        });
      }
      if (url.endsWith('/investments/inv-1/pay')) {
        return makeJsonResponse(201, {
          investment: { id: 'inv-1', investedAmountInPaise: 500000 },
          contribution: { id: 'c-new', paymentMethod: 'Credit Card', creditCardId: 'card-1' },
        });
      }
      if (url.endsWith('/investments/inv-1/skip')) {
        return makeJsonResponse(200, { investment: { id: 'inv-1' } });
      }
      if (url.endsWith('/investments/inv-1/notifications')) {
        return makeJsonResponse(200, { investment: { id: 'inv-1', notificationsEnabled: false } });
      }
      if (url.endsWith('/transactions')) {
        return makeJsonResponse(201, { transaction: { id: 'tx-1', type: 'investment_deposit', creditCardId: 'card-1' } });
      }
      return makeJsonResponse(200, {});
    },
  });

  const svc = createMobileFinancialService({ client });

  await svc.createTransaction({
    type: 'investment_deposit',
    mainCategory: 'Investment',
    subCategory: 'Index Fund',
    amountInPaise: 500000,
    paymentMethod: 'Credit Card',
    creditCardId: 'card-1',
    date: '2026-06-15',
    description: 'CC SIP',
  });

  await svc.getInvestmentSchedule('inv-1');
  const payRes = await svc.payInvestment('inv-1', {
    periodKey: '2026-06',
    amountInPaise: 500000,
    paymentMethod: 'Credit Card',
    creditCardId: 'card-1',
    paymentDate: '2026-06-15',
    reference: 'MOB-CC-1',
    updateDefaultPaymentMethod: true,
  });
  await svc.skipOrDeferInvestment('inv-1', {
    periodKey: '2026-07',
    action: 'defer',
    deferredToDate: '2026-07-20',
  });
  await svc.updateInvestmentNotifications('inv-1', {
    notificationsEnabled: false,
    reminderDaysBefore: 3,
  });

  assert.equal(payRes.contribution.creditCardId, 'card-1');
  assert.equal(calls.length, 5);
  assert.equal(calls[0].body.creditCardId, 'card-1');
  assert.equal(calls[0].body.mainCategory, 'Investment');
  assert.equal(calls[2].body.reference, 'MOB-CC-1');
  assert.equal(calls[2].body.updateDefaultPaymentMethod, true);
  assert.equal(calls[3].body.action, 'defer');
  assert.equal(calls[4].body.notificationsEnabled, false);
});

test('mobileNotificationService tracks independent SIP device notification toggle and cancels stale schedules when disabled', async () => {
  installMockLocalStorage();
  const origGetPermissionStatus = mobileNotificationService.getPermissionStatus;
  mobileNotificationService.getPermissionStatus = async () => 'granted';

  try {
    assert.equal(mobileNotificationService.isSipDeviceNotificationsEnabled(), true);

    mobileNotificationService.setSipDeviceNotificationsEnabled(false);
    assert.equal(mobileNotificationService.isSipDeviceNotificationsEnabled(), false);

    const todayCal = new Date().toISOString().slice(0, 10);
    const activeInv: IInvestment = {
      id: 'mob-notif-inv-1',
      userId: 'u1',
      name: 'Notification SIP',
      type: 'Mutual Funds',
      riskLevel: 'Moderate Risk',
      investedAmountInPaise: 0,
      currentValueInPaise: 0,
      investmentDate: todayCal,
      startDate: todayCal,
      isRecurring: true,
      frequency: 'Monthly',
      paymentDayOfMonth: Number(todayCal.slice(8, 10)) || 1,
      contributionAmountInPaise: 500000,
      contributionDurationMonths: 12,
      notificationsEnabled: true,
      reminderDaysBefore: 2,
    };

    // Device toggle OFF -> 0 scheduled
    const offRes = await mobileNotificationService.scheduleInvestmentReminders([activeInv], 'INR');
    assert.equal(offRes.scheduledCount, 0);

    // Enable device toggle -> 1 active schedule tracked; muting investment cancels the tracked ID
    mobileNotificationService.setSipDeviceNotificationsEnabled(true);
    const onRes = await mobileNotificationService.scheduleInvestmentReminders([activeInv], 'INR');
    assert.equal(onRes.scheduledCount, 1);

    const mutedRes = await mobileNotificationService.scheduleInvestmentReminders(
      [{ ...activeInv, notificationsEnabled: false }],
      'INR'
    );
    assert.equal(mutedRes.scheduledCount, 0);
    assert.equal(mutedRes.cancelledIds.length, 1);
  } finally {
    mobileNotificationService.getPermissionStatus = origGetPermissionStatus;
  }
});
