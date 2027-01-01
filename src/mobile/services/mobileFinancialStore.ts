import { isSessionInvalidError, mobileFinancialService } from './mobileFinancialService';
import {
  isTransientOfflineError,
  type CachedFinancialBundle,
} from '../../services/offline/syncEngine';
import { mobileSyncCoordinator } from './mobileSyncCoordinator';
import type {
  FinancialSectionKey,
  IAnalyticsOverview,
  IBankAccount,
  ICashWallet,
  ICreditCard,
  IDashboardSummary,
  IEmergencyFund,
  IFixedDeposit,
  IMobileBudgetReport,
  IMobileInvestmentsResponse,
  INotification,
  ISavingsGoal,
  ITransaction,
  IUser,
  MobileAnalyticsPeriod,
  SectionErrors,
} from '../types';
import { getCurrentMonthYear, parseMonthYear } from '../utils/formatters';

export type MobileFinancialDataService = Pick<
  typeof mobileFinancialService,
  | 'getCurrentUser'
  | 'getDashboardSummary'
  | 'getAnalyticsOverview'
  | 'getAccounts'
  | 'getCash'
  | 'getCreditCards'
  | 'getTransactions'
  | 'getBudget'
  | 'getInvestments'
  | 'getFixedDeposits'
  | 'getEmergencyFund'
  | 'getSavingsGoals'
  | 'getNotifications'
  | 'markNotificationRead'
  | 'markAllNotificationsRead'
  | 'triggerReminderCheck'
>;

export interface MobileFinancialSnapshot {
  activeUserId: string | null;
  selectedMonthYear: string;
  selectedYear: number;
  selectedMonth: number;
  analyticsPeriod: MobileAnalyticsPeriod;
  customStartDate: string;
  customEndDate: string;
  loadedMonthYear: string | null;
  loadedPeriod: MobileAnalyticsPeriod | null;

  profile: IUser | null;
  summary: IDashboardSummary | null;
  analytics: IAnalyticsOverview | null;
  accounts: IBankAccount[];
  cash: ICashWallet | null;
  creditCards: ICreditCard[];
  transactions: ITransaction[];
  budget: IMobileBudgetReport | null;
  investments: IMobileInvestmentsResponse | null;
  fixedDeposits: IFixedDeposit[];
  emergencyFund: IEmergencyFund | null;
  savingsGoals: ISavingsGoal[];
  notifications: INotification[];
  unreadNotificationsCount: number;

  isLoading: boolean;
  isRefreshing: boolean;
  isMonthLoading: boolean;
  hasLoadedOnce: boolean;
  fetchError: string | null;
  sectionErrors: SectionErrors;
  lastSyncedAt: string | null;
}

export interface MobileFinancialStoreDeps {
  service?: MobileFinancialDataService;
  onSessionExpired?: (message?: string) => void;
  now?: () => string;
  syncCoordinator?: ReturnType<typeof import('./mobileSyncCoordinator').createMobileSyncCoordinator> | null;
}

function createInitialSnapshot(
  monthYear: string = getCurrentMonthYear(),
  period: MobileAnalyticsPeriod = 'monthly',
  customStartDate: string = '',
  customEndDate: string = ''
): MobileFinancialSnapshot {
  const parsed = parseMonthYear(monthYear);
  return {
    activeUserId: null,
    selectedMonthYear: parsed.monthYear,
    selectedYear: parsed.year,
    selectedMonth: parsed.month,
    analyticsPeriod: period,
    customStartDate,
    customEndDate,
    loadedMonthYear: null,
    loadedPeriod: null,
    profile: null,
    summary: null,
    analytics: null,
    accounts: [],
    cash: null,
    creditCards: [],
    transactions: [],
    budget: null,
    investments: null,
    fixedDeposits: [],
    emergencyFund: null,
    savingsGoals: [],
    notifications: [],
    unreadNotificationsCount: 0,
    isLoading: false,
    isRefreshing: false,
    isMonthLoading: false,
    hasLoadedOnce: false,
    fetchError: null,
    sectionErrors: {},
    lastSyncedAt: null,
  };
}

export function createMobileFinancialStore(deps?: MobileFinancialStoreDeps) {
  const service = deps?.service ?? mobileFinancialService;
  const nowFn = deps?.now ?? (() => new Date().toISOString());
  const syncCoord =
    deps?.syncCoordinator !== undefined
      ? deps.syncCoordinator
      : deps?.service
      ? null
      : mobileSyncCoordinator;

  let state: MobileFinancialSnapshot = createInitialSnapshot();
  const listeners = new Set<(snapshot: MobileFinancialSnapshot) => void>();

  let requestSeq = 0;
  let activeAbortController: AbortController | null = null;
  let inFlightKey: string | null = null;
  let inFlightPromise: Promise<void> | null = null;
  let lastSuccessfulKey: string | null = null;
  let currentSessionUserId: string | null = null;
  let serverBaseBundle: CachedFinancialBundle | null = null;

  function buildBundleFromState(userId: string): CachedFinancialBundle {
    return {
      userId,
      selectedMonthYear: state.selectedMonthYear,
      profile: state.profile,
      summary: state.summary,
      analytics: state.analytics,
      accounts: state.accounts,
      cash: state.cash,
      creditCards: state.creditCards,
      transactions: state.transactions,
      budget: state.budget,
      investments: state.investments,
      fixedDeposits: state.fixedDeposits,
      emergencyFund: state.emergencyFund,
      savingsGoals: state.savingsGoals,
      notifications: state.notifications,
      unreadNotificationsCount: state.unreadNotificationsCount,
      lastSyncedAt: state.lastSyncedAt,
    };
  }

  function applyBundleToState(projected: CachedFinancialBundle, extraPatch: Partial<MobileFinancialSnapshot> = {}) {
    updateState({
      activeUserId: projected.userId,
      profile: projected.profile,
      summary: projected.summary,
      analytics: projected.analytics,
      accounts: projected.accounts,
      cash: projected.cash,
      creditCards: projected.creditCards,
      transactions: projected.transactions,
      budget: projected.budget,
      investments: projected.investments,
      fixedDeposits: projected.fixedDeposits,
      emergencyFund: projected.emergencyFund,
      savingsGoals: projected.savingsGoals,
      notifications: projected.notifications,
      unreadNotificationsCount: projected.unreadNotificationsCount,
      ...extraPatch,
    });
  }

  if (syncCoord) {
    syncCoord.subscribeMutations(() => {
      if (!currentSessionUserId) return;
      const base = serverBaseBundle && serverBaseBundle.userId === currentSessionUserId
        ? serverBaseBundle
        : buildBundleFromState(currentSessionUserId);
      const projected = syncCoord.projectBundle(base);
      applyBundleToState(projected, {
        hasLoadedOnce: state.hasLoadedOnce || Boolean(projected.summary || projected.accounts.length || projected.transactions.length),
      });
    });
  }

  function emit() {
    for (const listener of listeners) {
      listener(state);
    }
  }

  function updateState(patch: Partial<MobileFinancialSnapshot>) {
    state = { ...state, ...patch };
    emit();
  }

  function subscribe(listener: (snapshot: MobileFinancialSnapshot) => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  function getSnapshot(): MobileFinancialSnapshot {
    return state;
  }

  function clearFinancialData(preservePeriodSelection: boolean = true) {
    if (activeAbortController) {
      activeAbortController.abort();
      activeAbortController = null;
    }
    requestSeq += 1;
    inFlightKey = null;
    inFlightPromise = null;
    lastSuccessfulKey = null;
    currentSessionUserId = null;
    serverBaseBundle = null;
    if (syncCoord) {
      void syncCoord.bindUser(null);
    }

    const nextMonth = preservePeriodSelection ? state.selectedMonthYear : getCurrentMonthYear();
    const nextPeriod = preservePeriodSelection ? state.analyticsPeriod : 'monthly';
    const nextStart = preservePeriodSelection ? state.customStartDate : '';
    const nextEnd = preservePeriodSelection ? state.customEndDate : '';
    state = createInitialSnapshot(nextMonth, nextPeriod, nextStart, nextEnd);
    emit();
  }

  function setPeriodSelection(
    monthYear: string,
    period?: MobileAnalyticsPeriod,
    customRange?: { startDate?: string; endDate?: string }
  ) {
    const parsed = parseMonthYear(monthYear);
    const nextPeriod = period ?? state.analyticsPeriod;
    const nextStart = customRange?.startDate ?? state.customStartDate;
    const nextEnd = customRange?.endDate ?? state.customEndDate;
    if (
      parsed.monthYear === state.selectedMonthYear &&
      nextPeriod === state.analyticsPeriod &&
      nextStart === state.customStartDate &&
      nextEnd === state.customEndDate
    ) {
      return;
    }
    updateState({
      selectedMonthYear: parsed.monthYear,
      selectedYear: parsed.year,
      selectedMonth: parsed.month,
      analyticsPeriod: nextPeriod,
      customStartDate: nextStart,
      customEndDate: nextEnd,
    });
  }

  async function fetchForUser(params: {
    userId: string;
    isAuthenticated: boolean;
    monthYear?: string;
    period?: MobileAnalyticsPeriod;
    startDate?: string;
    endDate?: string;
    force?: boolean;
  }): Promise<void> {
    const { userId, isAuthenticated, force = false } = params;

    if (!isAuthenticated || !userId) {
      clearFinancialData(true);
      return;
    }

    const parsed = parseMonthYear(params.monthYear ?? state.selectedMonthYear);
    const targetMonth = parsed.monthYear;
    const targetYear = parsed.year;
    const targetPeriod = params.period ?? state.analyticsPeriod;
    const targetStart = params.startDate ?? state.customStartDate;
    const targetEnd = params.endDate ?? state.customEndDate;

    // Immediately wipe previous user's data on account switch so it is never visible
    if (currentSessionUserId !== null && currentSessionUserId !== userId) {
      clearFinancialData(true);
    }

    currentSessionUserId = userId;
    const requestKey = `${userId}|${targetMonth}|${targetPeriod}|${targetStart}|${targetEnd}`;

    if (
      targetMonth !== state.selectedMonthYear ||
      targetPeriod !== state.analyticsPeriod ||
      targetStart !== state.customStartDate ||
      targetEnd !== state.customEndDate ||
      state.activeUserId !== userId
    ) {
      updateState({
        activeUserId: userId,
        selectedMonthYear: targetMonth,
        selectedYear: targetYear,
        selectedMonth: parsed.month,
        analyticsPeriod: targetPeriod,
        customStartDate: targetStart,
        customEndDate: targetEnd,
      });
    }

    // Deduplicate concurrent identical non-forced requests
    if (!force && inFlightPromise && inFlightKey === requestKey) {
      return inFlightPromise;
    }

    // Avoid redundant identical fetches if already cleanly synced for this exact key
    if (
      !force &&
      lastSuccessfulKey === requestKey &&
      state.hasLoadedOnce &&
      Object.keys(state.sectionErrors).length === 0
    ) {
      return;
    }

    if (activeAbortController) {
      activeAbortController.abort();
    }
    const controller = new AbortController();
    activeAbortController = controller;
    const mySeq = ++requestSeq;
    inFlightKey = requestKey;

    let hydratedFromCache = state.hasLoadedOnce;
    if (syncCoord && (!state.hasLoadedOnce || state.activeUserId !== userId)) {
      await syncCoord.bindUser(userId);
      const cached = await syncCoord.loadCachedBundle(userId).catch(() => null);
      if (mySeq !== requestSeq || currentSessionUserId !== userId) {
        return;
      }
      if (cached) {
        serverBaseBundle = cached;
        const projected = syncCoord.projectBundle(cached);
        hydratedFromCache = true;
        applyBundleToState(projected, {
          loadedMonthYear: cached.selectedMonthYear || state.loadedMonthYear,
          lastSyncedAt: cached.lastSyncedAt ?? state.lastSyncedAt,
          hasLoadedOnce: true,
          isLoading: false,
          isRefreshing: true,
          isMonthLoading: false,
          fetchError: null,
        });
      }
    }

    const isInitial = !hydratedFromCache;
    updateState({
      isLoading: isInitial,
      isRefreshing: !isInitial,
      isMonthLoading: isInitial,
      fetchError: null,
    });

    const run = async () => {
      const sectionErrors: SectionErrors = {};
      let sessionInvalidErr: Error | null = null;
      let sawTransientOfflineError = false;

      const safeFetch = async <T>(
        section: FinancialSectionKey | 'profile',
        fn: () => Promise<T>
      ): Promise<T | null> => {
        try {
          return await fn();
        } catch (err: any) {
          if (err?.name === 'AbortError' || controller.signal.aborted) {
            return null;
          }
          if (isSessionInvalidError(err)) {
            sessionInvalidErr = err;
            return null;
          }
          if (isTransientOfflineError(err)) {
            sawTransientOfflineError = true;
          }
          if (section !== 'profile') {
            sectionErrors[section] =
              err instanceof Error ? err.message : `Failed to load ${section}`;
          }
          return null;
        }
      };

      const [
        profileData,
        summaryData,
        analyticsData,
        accountsData,
        cashData,
        cardsData,
        txData,
        budgetData,
        investmentsData,
        fdData,
        efData,
        savingsData,
        notificationsData,
      ] = await Promise.all([
        safeFetch('profile', () => service.getCurrentUser(controller.signal)),
        safeFetch('summary', () => service.getDashboardSummary(targetMonth, controller.signal)),
        safeFetch('analytics', () =>
          service.getAnalyticsOverview(
            {
              month: targetMonth,
              year: targetYear,
              period: targetPeriod,
              startDate: targetPeriod === 'custom' && targetStart ? targetStart : undefined,
              endDate: targetPeriod === 'custom' && targetEnd ? targetEnd : undefined,
            },
            controller.signal
          )
        ),
        safeFetch('accounts', () => service.getAccounts(controller.signal)),
        safeFetch('cash', () => service.getCash(controller.signal)),
        safeFetch('creditCards', () => service.getCreditCards(controller.signal)),
        safeFetch('transactions', () => service.getTransactions(undefined, controller.signal)),
        safeFetch('budget', () => service.getBudget(targetMonth, controller.signal)),
        safeFetch('investments', () => service.getInvestments(controller.signal)),
        safeFetch('fixedDeposits', () => service.getFixedDeposits(controller.signal)),
        safeFetch('emergencyFund', () => service.getEmergencyFund(controller.signal)),
        safeFetch('savingsGoals', () => service.getSavingsGoals(controller.signal)),
        safeFetch('notifications', () => service.getNotifications(controller.signal)),
      ]);

      // Reject stale, cancelled, or cross-user responses
      if (
        mySeq !== requestSeq ||
        controller.signal.aborted ||
        currentSessionUserId !== userId
      ) {
        return;
      }

      if (sessionInvalidErr) {
        const expiredMsg = (sessionInvalidErr as Error).message;
        clearFinancialData(true);
        deps?.onSessionExpired?.(expiredMsg);
        return;
      }

      const errorCount = Object.keys(sectionErrors).length;
      const coreSuccess =
        summaryData !== null ||
        accountsData !== null ||
        txData !== null ||
        analyticsData !== null;

      let fetchError: string | null = null;
      if (errorCount > 0) {
        fetchError = !coreSuccess
          ? 'Unable to reach FinPulse backend. Check your connection or wait briefly if the server is waking up, then tap Retry.'
          : 'Some financial sections could not be refreshed. Tap Retry to sync all data.';
      }

      if (errorCount === 0) {
        lastSuccessfulKey = requestKey;
      } else {
        lastSuccessfulKey = null;
      }

      const syncedTimestamp = coreSuccess ? nowFn() : state.lastSyncedAt;
      const baseFallback =
        serverBaseBundle && serverBaseBundle.userId === userId
          ? serverBaseBundle
          : buildBundleFromState(userId);

      const cleanServerBundle: CachedFinancialBundle = {
        userId,
        selectedMonthYear:
          summaryData !== null || analyticsData !== null || budgetData !== null
            ? targetMonth
            : baseFallback.selectedMonthYear,
        profile: profileData ?? baseFallback.profile,
        summary: summaryData ?? baseFallback.summary,
        analytics: analyticsData ?? baseFallback.analytics,
        accounts: accountsData ?? baseFallback.accounts,
        cash: cashData ?? baseFallback.cash,
        creditCards: cardsData ?? baseFallback.creditCards,
        transactions: txData ?? baseFallback.transactions,
        budget: budgetData ?? baseFallback.budget,
        investments: investmentsData ?? baseFallback.investments,
        fixedDeposits: fdData ?? baseFallback.fixedDeposits,
        emergencyFund: efData ?? baseFallback.emergencyFund,
        savingsGoals: savingsData ?? baseFallback.savingsGoals,
        notifications: notificationsData ? notificationsData.notifications : baseFallback.notifications,
        unreadNotificationsCount: notificationsData
          ? notificationsData.unreadCount
          : baseFallback.unreadNotificationsCount,
        lastSyncedAt: syncedTimestamp,
      };

      if (coreSuccess && syncCoord) {
        serverBaseBundle = cleanServerBundle;
        await syncCoord.saveCachedBundle(userId, cleanServerBundle).catch(() => {});
        syncCoord.setNetworkState(false, null);
        if (errorCount === 0) {
          syncCoord.setLastSyncedAt(syncedTimestamp);
        }
      } else if (syncCoord && sawTransientOfflineError) {
        syncCoord.setNetworkState(true, fetchError);
      }

      const projectedBundle = syncCoord ? syncCoord.projectBundle(cleanServerBundle) : cleanServerBundle;
      const hasUsableCachedSnapshot = state.hasLoadedOnce || coreSuccess;
      // Do not show a blocking connection error banner when offline sync coordinator & cached data are active.
      const effectiveFetchError =
        syncCoord && hasUsableCachedSnapshot && sawTransientOfflineError && !coreSuccess ? null : fetchError;

      updateState({
        activeUserId: userId,
        profile: projectedBundle.profile,
        summary: projectedBundle.summary,
        analytics: projectedBundle.analytics,
        accounts: projectedBundle.accounts,
        cash: projectedBundle.cash,
        creditCards: projectedBundle.creditCards,
        transactions: projectedBundle.transactions,
        budget: projectedBundle.budget,
        investments: projectedBundle.investments,
        fixedDeposits: projectedBundle.fixedDeposits,
        emergencyFund: projectedBundle.emergencyFund,
        savingsGoals: projectedBundle.savingsGoals,
        notifications: projectedBundle.notifications,
        unreadNotificationsCount: projectedBundle.unreadNotificationsCount,
        loadedMonthYear:
          summaryData !== null || analyticsData !== null || budgetData !== null
            ? targetMonth
            : state.loadedMonthYear,
        loadedPeriod: analyticsData !== null ? targetPeriod : state.loadedPeriod,
        isLoading: false,
        isRefreshing: false,
        isMonthLoading: false,
        hasLoadedOnce: hasUsableCachedSnapshot,
        fetchError: effectiveFetchError,
        sectionErrors: syncCoord && hasUsableCachedSnapshot && sawTransientOfflineError && !coreSuccess ? {} : sectionErrors,
        lastSyncedAt: syncedTimestamp,
      });
    };

    const promise = run().finally(() => {
      if (inFlightPromise === promise) {
        inFlightPromise = null;
        inFlightKey = null;
      }
    });

    inFlightPromise = promise;
    return promise;
  }

  async function markNotificationRead(id: string): Promise<void> {
    const activeUser = currentSessionUserId;
    if (!activeUser) return;

    const prev = state.notifications;
    const next = prev.map((n) => (n.id === id ? { ...n, isRead: true } : n));
    updateState({
      notifications: next,
      unreadNotificationsCount: next.filter((n) => !n.isRead).length,
    });

    try {
      await service.markNotificationRead(id);
    } catch (err) {
      if (currentSessionUserId === activeUser) {
        if (isSessionInvalidError(err)) {
          clearFinancialData(true);
          deps?.onSessionExpired?.(err instanceof Error ? err.message : undefined);
          return;
        }
        // Revert optimistic update if request failed
        updateState({
          notifications: prev,
          unreadNotificationsCount: prev.filter((n) => !n.isRead).length,
        });
      }
    }
  }

  async function markAllNotificationsRead(): Promise<void> {
    const activeUser = currentSessionUserId;
    if (!activeUser) return;

    const prev = state.notifications;
    const next = prev.map((n) => ({ ...n, isRead: true }));
    updateState({
      notifications: next,
      unreadNotificationsCount: 0,
    });

    try {
      await service.markAllNotificationsRead();
    } catch (err) {
      if (currentSessionUserId === activeUser) {
        if (isSessionInvalidError(err)) {
          clearFinancialData(true);
          deps?.onSessionExpired?.(err instanceof Error ? err.message : undefined);
          return;
        }
        updateState({
          notifications: prev,
          unreadNotificationsCount: prev.filter((n) => !n.isRead).length,
        });
      }
    }
  }

  async function triggerReminderCheck(): Promise<INotification[]> {
    const activeUser = currentSessionUserId;
    if (!activeUser) return [];
    try {
      const res = await service.triggerReminderCheck();
      if (currentSessionUserId === activeUser && Array.isArray(res?.notifications)) {
        updateState({
          notifications: res.notifications,
          unreadNotificationsCount: res.notifications.filter((n) => !n.isRead).length,
        });
        return res.notifications;
      }
      return [];
    } catch (err) {
      if (isSessionInvalidError(err)) {
        clearFinancialData(true);
        deps?.onSessionExpired?.(err instanceof Error ? err.message : undefined);
      }
      throw err;
    }
  }

  function setProfileSnapshot(nextProfile: IUser) {
    if (currentSessionUserId && nextProfile.id === currentSessionUserId) {
      updateState({ profile: nextProfile });
    }
  }

  return {
    getSnapshot,
    subscribe,
    setPeriodSelection,
    fetchForUser,
    clearFinancialData,
    markNotificationRead,
    markAllNotificationsRead,
    triggerReminderCheck,
    setProfileSnapshot,
  };
}
