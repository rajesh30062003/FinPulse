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
  const { sessionState, isAuthenticated } = useAuth();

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
      window.history.replaceState(window.history.state || {}, '', url.toString());
    }
  }, [selectedMonthYear, analyticsPeriod]);

  const clearFinancialData = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    requestSeqRef.current++;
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
    if (!isAuthenticated) {
      clearFinancialData();
      return;
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setFetchError('You are offline. Connect to the internet to sync live financial records.');
      setIsLoading(false);
      setIsMonthLoading(false);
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
      setIsLoading(true);
      setIsMonthLoading(true);
      let errorOccurred = false;
      let monthScopedError = false;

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

      if (errorOccurred) {
        setFetchError('Some financial services could not be reached. Please retry or check your connection.');
      } else {
        setFetchError(null);
      }

      if (sumData !== null) setSummary(sumData);
      if (analyticsRes !== null) setAnalyticsData(analyticsRes);
      if (accData !== null) setAccounts(accData);
      if (cashData !== null) setCash(cashData);
      if (ccData !== null) setCreditCards(ccData);
      if (txData !== null) setTransactions(txData);
      if (bgData !== null) setBudgetData(bgData);
      if (invData !== null) setInvestmentsData(invData);
      if (fdData !== null) setFixedDeposits(fdData);
      if (efData !== null) setEmergencyFund(efData);
      if (saveData !== null) setSavingsGoals(saveData);
      if (notifData !== null) {
        setNotifications(notifData.notifications || []);
        setUnreadNotificationsCount(notifData.unreadCount || 0);
      }

      if (!monthScopedError && (sumData !== null || analyticsRes !== null || bgData !== null)) {
        setLoadedMonthYear(targetMonth);
      }
    } catch (err: any) {
      if (err?.name === 'AbortError' || controller.signal.aborted) {
        return;
      }
      console.error('Error fetching financial datasets:', err);
      if (reqId === requestSeqRef.current) {
        setFetchError('An unexpected error occurred while synchronizing financial records.');
      }
    } finally {
      if (reqId === requestSeqRef.current) {
        setIsLoading(false);
        setIsMonthLoading(false);
      }
    }
  }, [isAuthenticated, selectedMonthYear, selectedYear, analyticsPeriod, clearFinancialData]);

  // Sync state when session state, selected month/year, or analytics period changes
  useEffect(() => {
    if (sessionState === 'authenticated') {
      refreshAll();
    } else {
      clearFinancialData();
    }
  }, [sessionState, refreshAll, clearFinancialData]);

  // Automatically re-sync live financial data when internet connectivity returns
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleOnline = () => {
      if (sessionState === 'authenticated') {
        refreshAll();
      }
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [sessionState, refreshAll]);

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
