import React, { createContext, useContext, useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  IDashboardSummary,
  IAnalyticsOverview,
  IBankAccount,
  ICashWallet,
  ICreditCard,
  ITransaction,
  IFixedDeposit,
  IEmergencyFund,
  ISavingsGoal,
  INotification
} from '../types';
import { api } from '../services/api';
import { useAuth } from './AuthContext';
import { webOfflineManager } from '../services/webOfflineManager';
import {
  isTransientOfflineError,
  type CachedFinancialBundle,
  type PendingSyncOperation,
  type SyncStatusDescriptor,
} from '../services/offline/syncEngine';
import {
  getCurrentMonthYear,
  isValidMonthYear,
  parseMonthYear,
  shiftMonthYear,
  formatMonthYearParts
} from '../utils/dateUtils';

export type AnalyticsPeriod = 'monthly' | 'weekly' | 'yearly';

interface FinancialContextType {
  summary: IDashboardSummary | null;
  analyticsData: IAnalyticsOverview | null;
  accounts: IBankAccount[];
  cash: ICashWallet | null;
  creditCards: ICreditCard[];
  transactions: ITransaction[];
  budgetData: any;
  investmentsData: any;
  fixedDeposits: IFixedDeposit[];
  emergencyFund: IEmergencyFund | null;
  savingsGoals: ISavingsGoal[];
  notifications: INotification[];
  unreadNotificationsCount: number;
  activeTab: string;
  setActiveTab: (tab: string) => void;

  // Global Month / Year / Period synchronization
  selectedMonthYear: string;
  selectedYear: number;
  selectedMonth: number;
  loadedMonthYear: string | null;
  analyticsPeriod: AnalyticsPeriod;
  setAnalyticsPeriod: (period: AnalyticsPeriod) => void;
  setSelectedMonthYear: (monthYear: string) => void;
  setMonthAndYear: (year: number, month: number) => void;
  goToPrevMonth: () => void;
  goToNextMonth: () => void;
  goToCurrentMonth: () => void;
  isMonthLoading: boolean;

  // Modals
  isAddTxOpen: boolean;
  setIsAddTxOpen: (open: boolean) => void;
  addTxDefaultType?: string;
  setAddTxDefaultType: (type?: string) => void;
  editingTransaction: ITransaction | null;
  setEditingTransaction: (tx: ITransaction | null) => void;
  isPayBillOpen: boolean;
  setIsPayBillOpen: (open: boolean) => void;
  selectedCardForBill: ICreditCard | null;
  setSelectedCardForBill: (card: ICreditCard | null) => void;
  isScenarioModalOpen: boolean;
  setIsScenarioModalOpen: (open: boolean) => void;
  isAuthModalOpen: boolean;
  setIsAuthModalOpen: (open: boolean) => void;

  refreshAll: () => Promise<void>;
  retrySync: () => Promise<void>;
  resolveSyncConflict: (operationId: string, action: 'retry' | 'discard') => Promise<void>;
  syncStatus: SyncStatusDescriptor;
  pendingOperations: PendingSyncOperation[];
  clearFinancialData: () => void;
  isLoading: boolean;
  fetchError: string | null;
}

const FinancialContext = createContext<FinancialContextType | undefined>(undefined);

function getInitialMonthYear(): string {
  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search);
    const fromUrl = params.get('month');
    if (isValidMonthYear(fromUrl)) {
      return fromUrl.trim();
    }
  }
  return getCurrentMonthYear();
}

function getInitialPeriod(): AnalyticsPeriod {
  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search);
    const fromUrl = params.get('period');
    if (fromUrl === 'weekly' || fromUrl === 'monthly' || fromUrl === 'yearly') {
      return fromUrl;
    }
  }
  return 'monthly';
}

export const FinancialProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const {
    user,
    sessionState,
    authStatus,
    isAuthenticated,
    handleSessionExpired,
    revalidateSessionNow,
  } = useAuth();
  const userId = user?.id ?? null;

  const [selectedMonthYear, setSelectedMonthYearState] = useState<string>(getInitialMonthYear);
  const [analyticsPeriod, setAnalyticsPeriodState] = useState<AnalyticsPeriod>(getInitialPeriod);
  const [loadedMonthYear, setLoadedMonthYear] = useState<string | null>(null);

  const [summary, setSummary] = useState<IDashboardSummary | null>(null);
  const [analyticsData, setAnalyticsData] = useState<IAnalyticsOverview | null>(null);
  const [accounts, setAccounts] = useState<IBankAccount[]>([]);
  const [cash, setCash] = useState<ICashWallet | null>(null);
  const [creditCards, setCreditCards] = useState<ICreditCard[]>([]);
  const [transactions, setTransactions] = useState<ITransaction[]>([]);
  const [budgetData, setBudgetData] = useState<any>(null);
  const [investmentsData, setInvestmentsData] = useState<any>(null);
  const [fixedDeposits, setFixedDeposits] = useState<IFixedDeposit[]>([]);
  const [emergencyFund, setEmergencyFund] = useState<IEmergencyFund | null>(null);
  const [savingsGoals, setSavingsGoals] = useState<ISavingsGoal[]>([]);
  const [notifications, setNotifications] = useState<INotification[]>([]);
  const [unreadNotificationsCount, setUnreadNotificationsCount] = useState(0);
  const [activeTab, setActiveTab] = useState('dashboard');
  const [isLoading, setIsLoading] = useState(false);
  const [isMonthLoading, setIsMonthLoading] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [syncStatus, setSyncStatus] = useState<SyncStatusDescriptor>(() =>
    webOfflineManager.getStatus()
  );
  const [pendingOperations, setPendingOperations] = useState<PendingSyncOperation[]>(() =>
    webOfflineManager.getOperations()
  );
  const serverBaseBundleRef = useRef<CachedFinancialBundle | null>(null);
  const hasHydratedCacheRef = useRef(false);
  const onSessionExpiredRef = useRef(handleSessionExpired);
  onSessionExpiredRef.current = handleSessionExpired;

  // Modals
  const [isAddTxOpen, setIsAddTxOpen] = useState(false);
  const [addTxDefaultType, setAddTxDefaultType] = useState<string | undefined>(undefined);
  const [editingTransaction, setEditingTransaction] = useState<ITransaction | null>(null);
  const [isPayBillOpen, setIsPayBillOpen] = useState(false);
  const [selectedCardForBill, setSelectedCardForBill] = useState<ICreditCard | null>(null);
  const [isScenarioModalOpen, setIsScenarioModalOpen] = useState(false);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);

  // Request sequencing & cancellation refs to prevent race conditions during rapid month switching
  const requestSeqRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  const { year: selectedYear, month: selectedMonth } = useMemo(
    () => parseMonthYear(selectedMonthYear),
    [selectedMonthYear]
  );

  const setSelectedMonthYear = useCallback((monthYear: string) => {
    const parsed = parseMonthYear(monthYear);
    setSelectedMonthYearState(parsed.monthYear);
  }, []);

  const setAnalyticsPeriod = useCallback((period: AnalyticsPeriod) => {
    setAnalyticsPeriodState(period);
  }, []);

  const setMonthAndYear = useCallback(
    (year: number, month: number) => {
      setSelectedMonthYear(formatMonthYearParts(year, month));
    },
    [setSelectedMonthYear]
  );

  const goToPrevMonth = useCallback(() => {
    setSelectedMonthYearState(prev => shiftMonthYear(prev, -1));
  }, []);

  const goToNextMonth = useCallback(() => {
    setSelectedMonthYearState(prev => shiftMonthYear(prev, 1));
  }, []);

  const goToCurrentMonth = useCallback(() => {
    setSelectedMonthYear(getCurrentMonthYear());
  }, [setSelectedMonthYear]);

  // Synchronize selectedMonthYear and analyticsPeriod with URL query parameters for browser refresh persistence
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    let changed = false;
    if (url.searchParams.get('month') !== selectedMonthYear) {
      url.searchParams.set('month', selectedMonthYear);
      changed = true;
    }
    if (url.searchParams.get('period') !== analyticsPeriod) {
      url.searchParams.set('period', analyticsPeriod);
      changed = true;
    }
    if (changed) {
      window.history.replaceState({}, '', url.toString());
    }
  }, [selectedMonthYear, analyticsPeriod]);

  const applyProjectedBundle = useCallback((projected: CachedFinancialBundle) => {
    setSummary(projected.summary);
    setAnalyticsData(projected.analytics);
    setAccounts(projected.accounts);
    setCash(projected.cash);
    setCreditCards(projected.creditCards);
    setTransactions(projected.transactions);
    setBudgetData(projected.budget);
    setInvestmentsData(projected.investments);
    setFixedDeposits(projected.fixedDeposits);
    setEmergencyFund(projected.emergencyFund);
    setSavingsGoals(projected.savingsGoals);
    setNotifications(projected.notifications);
    setUnreadNotificationsCount(projected.unreadNotificationsCount);
    if (projected.selectedMonthYear) {
      setLoadedMonthYear(projected.selectedMonthYear);
    }
  }, []);

  const clearFinancialData = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    requestSeqRef.current++;
    serverBaseBundleRef.current = null;
    hasHydratedCacheRef.current = false;
    void webOfflineManager.bindUser(null);
    setSummary(null);
    setAnalyticsData(null);
    setLoadedMonthYear(null);
    setAccounts([]);
    setCash(null);
    setCreditCards([]);
    setTransactions([]);
    setBudgetData(null);
    setInvestmentsData(null);
    setFixedDeposits([]);
    setEmergencyFund(null);
    setSavingsGoals([]);
    setNotifications([]);
    setUnreadNotificationsCount(0);
    setFetchError(null);
    setIsLoading(false);
    setIsMonthLoading(false);
  }, []);

  const refreshAll = useCallback(async () => {
    if (!isAuthenticated || !userId) {
      clearFinancialData();
      return;
    }

    // Abort any older in-flight fetch so slower earlier responses cannot overwrite newer months
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const reqId = ++requestSeqRef.current;
    const targetMonth = selectedMonthYear;
    const targetYear = selectedYear;
    const targetPeriod = analyticsPeriod;

    try {
      await webOfflineManager.bindUser(userId);
      if (!hasHydratedCacheRef.current) {
        const cached = await webOfflineManager.loadCachedBundle(userId);
        if (cached && reqId === requestSeqRef.current && !controller.signal.aborted) {
          serverBaseBundleRef.current = cached;
          hasHydratedCacheRef.current = true;
          applyProjectedBundle(webOfflineManager.projectBundle(cached));
        }
      }

      const showSpinner = !hasHydratedCacheRef.current && !serverBaseBundleRef.current;
      setIsLoading(showSpinner);
      setIsMonthLoading(showSpinner);
      let errorOccurred = false;
      let monthScopedError = false;
      let sawTransientOfflineError = false;

      const safeFetch = async <T,>(
        fn: () => Promise<T>,
        name: string,
        isMonthScoped = false
      ): Promise<T | null> => {
        try {
          return await fn();
        } catch (err: any) {
          if (err?.name === 'AbortError' || controller.signal.aborted) {
            return null;
          }
          console.error(`Failed to fetch ${name}:`, err);
          errorOccurred = true;
          if (isTransientOfflineError(err)) {
            sawTransientOfflineError = true;
          }
          if (isMonthScoped) monthScopedError = true;
          return null;
        }
      };

      const [
        sumData,
        analyticsRes,
        accData,
        cashData,
        ccData,
        txData,
        bgData,
        invData,
        fdData,
        efData,
        saveData,
        notifData
      ] = await Promise.all([
        safeFetch(() => api.getDashboardSummary(targetMonth, controller.signal), 'dashboard summary', true),
        safeFetch(
          () => api.getAnalyticsOverview({ month: targetMonth, year: targetYear, period: targetPeriod }, controller.signal),
          'analytics overview',
          true
        ),
        safeFetch(() => api.getAccounts(), 'bank accounts'),
        safeFetch(() => api.getCash(), 'cash wallet'),
        safeFetch(() => api.getCreditCards(), 'credit cards'),
        safeFetch(() => api.getTransactions(undefined, controller.signal), 'transactions'),
        safeFetch(() => api.getBudget(targetMonth, controller.signal), 'budget', true),
        safeFetch(() => api.getInvestments(), 'investments'),
        safeFetch(() => api.getFixedDeposits(), 'fixed deposits'),
        safeFetch(() => api.getEmergencyFund(), 'emergency fund'),
        safeFetch(() => api.getSavingsGoals(), 'savings goals'),
        safeFetch(() => api.getNotifications(), 'notifications')
      ]);

      // Ignore stale or aborted responses
      if (reqId !== requestSeqRef.current || controller.signal.aborted) {
        return;
      }

      const coreSuccess = sumData !== null || accData !== null || txData !== null || analyticsRes !== null;
      const base = serverBaseBundleRef.current;
      const nextBase: CachedFinancialBundle = {
        userId,
        selectedMonthYear: !monthScopedError && (sumData !== null || analyticsRes !== null || bgData !== null)
          ? targetMonth
          : base?.selectedMonthYear || targetMonth,
        profile: user ?? base?.profile ?? null,
        summary: sumData ?? base?.summary ?? null,
        analytics: analyticsRes ?? base?.analytics ?? null,
        accounts: accData ?? base?.accounts ?? [],
        cash: cashData ?? base?.cash ?? null,
        creditCards: ccData ?? base?.creditCards ?? [],
        transactions: txData ?? base?.transactions ?? [],
        budget: bgData ?? base?.budget ?? null,
        investments: invData ?? base?.investments ?? null,
        fixedDeposits: fdData ?? base?.fixedDeposits ?? [],
        emergencyFund: efData ?? base?.emergencyFund ?? null,
        savingsGoals: saveData ?? base?.savingsGoals ?? [],
        notifications: notifData ? notifData.notifications || [] : base?.notifications ?? [],
        unreadNotificationsCount: notifData ? notifData.unreadCount || 0 : base?.unreadNotificationsCount ?? 0,
        lastSyncedAt: coreSuccess ? new Date().toISOString() : base?.lastSyncedAt ?? null,
      };

      if (coreSuccess) {
        serverBaseBundleRef.current = nextBase;
        hasHydratedCacheRef.current = true;
        await webOfflineManager.saveCachedBundle(userId, nextBase);
        webOfflineManager.setNetworkState(false, null);
        if (!errorOccurred && nextBase.lastSyncedAt) {
          webOfflineManager.setLastSyncedAt(nextBase.lastSyncedAt);
        }
      } else if (sawTransientOfflineError) {
        webOfflineManager.setNetworkState(true, 'Backend unreachable. Showing offline cached data.');
      }

      const hasUsableCache = hasHydratedCacheRef.current || coreSuccess;
      if (errorOccurred && !(hasUsableCache && sawTransientOfflineError && !coreSuccess)) {
        setFetchError('Some financial services could not be reached. Please retry or check your connection.');
      } else {
        setFetchError(null);
      }

      applyProjectedBundle(webOfflineManager.projectBundle(nextBase));
    } catch (err: any) {
      if (err?.name === 'AbortError' || controller.signal.aborted) {
        return;
      }
      console.error('Error fetching financial datasets:', err);
      if (reqId === requestSeqRef.current && !hasHydratedCacheRef.current) {
        setFetchError('An unexpected error occurred while synchronizing financial records.');
      }
    } finally {
      if (reqId === requestSeqRef.current) {
        setIsLoading(false);
        setIsMonthLoading(false);
      }
    }
  }, [isAuthenticated, userId, user, selectedMonthYear, selectedYear, analyticsPeriod, clearFinancialData, applyProjectedBundle]);

  useEffect(() => {
    return webOfflineManager.subscribe((status, ops) => {
      setSyncStatus(status);
      setPendingOperations(ops);
    });
  }, []);

  useEffect(() => {
    return webOfflineManager.subscribeMutations(() => {
      if (!userId) return;
      const base: CachedFinancialBundle = serverBaseBundleRef.current || {
        userId,
        selectedMonthYear,
        profile: user,
        summary,
        analytics: analyticsData,
        accounts,
        cash,
        creditCards,
        transactions,
        budget: budgetData,
        investments: investmentsData,
        fixedDeposits,
        emergencyFund,
        savingsGoals,
        notifications,
        unreadNotificationsCount,
        lastSyncedAt: null,
      };
      applyProjectedBundle(webOfflineManager.projectBundle(base));
    });
  }, [userId, user, selectedMonthYear, summary, analyticsData, accounts, cash, creditCards, transactions, budgetData, investmentsData, fixedDeposits, emergencyFund, savingsGoals, notifications, unreadNotificationsCount, applyProjectedBundle]);

  useEffect(() => {
    webOfflineManager.setHandlers({
      onSessionExpired: (msg) => onSessionExpiredRef.current(msg),
      onSyncCompleted: async () => {
        if (sessionState === 'authenticated' && isAuthenticated && userId) {
          await refreshAll();
        }
      },
    });
  }, [sessionState, isAuthenticated, userId, refreshAll]);

  useEffect(() => {
    if (authStatus === 'authenticated_offline') {
      webOfflineManager.setNetworkState(true);
    } else if (authStatus === 'authenticated_online') {
      webOfflineManager.setNetworkState(false);
    } else if (authStatus === 'session_expired') {
      webOfflineManager.setAuthBannerState('session_expired');
    } else if (authStatus === 'auth_required' || authStatus === 'inactivity_otp_required') {
      webOfflineManager.setAuthBannerState('auth_required');
    }
  }, [authStatus]);

  useEffect(() => {
    if (sessionState !== 'authenticated' || !isAuthenticated || !userId) return;
    return webOfflineManager.startLifecycleListeners({ probeIntervalMs: 30_000 });
  }, [sessionState, isAuthenticated, userId]);

  const retrySync = useCallback(async () => {
    const authedOk = await revalidateSessionNow();
    await webOfflineManager.syncNow({ manual: true, force: true });
    if (authedOk || (typeof navigator !== 'undefined' && navigator.onLine !== false)) {
      await refreshAll();
    }
  }, [refreshAll, revalidateSessionNow]);

  const resolveSyncConflict = useCallback(
    async (operationId: string, action: 'retry' | 'discard') => {
      await webOfflineManager.resolveConflict(operationId, action);
    },
    []
  );

  // Sync state when session state, selected month/year, or analytics period changes
  useEffect(() => {
    if (sessionState === 'authenticated') {
      refreshAll();
    } else {
      clearFinancialData();
    }
  }, [sessionState, refreshAll, clearFinancialData]);

  useEffect(() => {
    return () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
    };
  }, []);

  return (
    <FinancialContext.Provider
      value={{
        summary,
        analyticsData,
        accounts,
        cash,
        creditCards,
        transactions,
        budgetData,
        investmentsData,
        fixedDeposits,
        emergencyFund,
        savingsGoals,
        notifications,
        unreadNotificationsCount,
        activeTab,
        setActiveTab,
        selectedMonthYear,
        selectedYear,
        selectedMonth,
        loadedMonthYear,
        analyticsPeriod,
        setAnalyticsPeriod,
        setSelectedMonthYear,
        setMonthAndYear,
        goToPrevMonth,
        goToNextMonth,
        goToCurrentMonth,
        isMonthLoading,
        isAddTxOpen,
        setIsAddTxOpen,
        addTxDefaultType,
        setAddTxDefaultType,
        editingTransaction,
        setEditingTransaction,
        isPayBillOpen,
        setIsPayBillOpen,
        selectedCardForBill,
        setSelectedCardForBill,
        isScenarioModalOpen,
        setIsScenarioModalOpen,
        isAuthModalOpen,
        setIsAuthModalOpen,
        refreshAll,
        retrySync,
        resolveSyncConflict,
        syncStatus,
        pendingOperations,
        clearFinancialData,
        isLoading,
        fetchError
      }}
    >
      {children}
    </FinancialContext.Provider>
  );
};

export const useFinancial = () => {
  const context = useContext(FinancialContext);
  if (!context) throw new Error('useFinancial must be used within FinancialProvider');
  return context;
};
