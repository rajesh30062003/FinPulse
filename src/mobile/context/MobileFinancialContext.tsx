import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useMobileAuth } from './MobileAuthContext';
import {
  createMobileFinancialStore,
  type MobileFinancialSnapshot,
} from '../services/mobileFinancialStore';
import type { IUser, MobileAnalyticsPeriod } from '../types';
import { getCurrentMonthYear, shiftMonthYear } from '../utils/formatters';

interface MobileFinancialContextType extends MobileFinancialSnapshot {
  setSelectedMonthYear: (monthYear: string) => void;
  setAnalyticsPeriod: (period: MobileAnalyticsPeriod, customRange?: { startDate?: string; endDate?: string }) => void;
  setCustomAnalyticsRange: (startDate: string, endDate: string) => void;
  goToPrevMonth: () => void;
  goToNextMonth: () => void;
  goToCurrentMonth: () => void;
  refreshAll: (options?: { force?: boolean }) => Promise<void>;
  clearFinancialData: () => void;
  markNotificationRead: (id: string) => Promise<void>;
  markAllNotificationsRead: () => Promise<void>;
  triggerReminderCheck: () => Promise<any>;
  setProfileSnapshot: (profile: IUser) => void;
}

const MobileFinancialContext = createContext<MobileFinancialContextType | undefined>(undefined);

export const MobileFinancialProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, sessionState, isAuthenticated, handleSessionExpired } = useMobileAuth();

  const onSessionExpiredRef = useRef(handleSessionExpired);
  onSessionExpiredRef.current = handleSessionExpired;

  const storeRef = useRef<ReturnType<typeof createMobileFinancialStore> | null>(null);
  if (!storeRef.current) {
    storeRef.current = createMobileFinancialStore({
      onSessionExpired: (msg) => onSessionExpiredRef.current(msg),
    });
  }
  const store = storeRef.current;

  const [snapshot, setSnapshot] = useState<MobileFinancialSnapshot>(() => store.getSnapshot());

  useEffect(() => {
    return store.subscribe(setSnapshot);
  }, [store]);

  const userId = user?.id ?? null;

  useEffect(() => {
    if (sessionState === 'authenticated' && isAuthenticated && userId) {
      void store.fetchForUser({
        userId,
        isAuthenticated: true,
      });
    } else {
      store.clearFinancialData(true);
    }
  }, [sessionState, isAuthenticated, userId, store]);

  useEffect(() => {
    return () => {
      store.clearFinancialData(true);
    };
  }, [store]);

  const setSelectedMonthYear = useCallback(
    (monthYear: string) => {
      store.setPeriodSelection(monthYear);
      if (sessionState === 'authenticated' && isAuthenticated && userId) {
        void store.fetchForUser({
          userId,
          isAuthenticated: true,
          monthYear,
          force: true,
        });
      }
    },
    [store, sessionState, isAuthenticated, userId]
  );

  const setAnalyticsPeriod = useCallback(
    (period: MobileAnalyticsPeriod, customRange?: { startDate?: string; endDate?: string }) => {
      const snap = store.getSnapshot();
      const currentMonth = snap.selectedMonthYear;
      const startDate = customRange?.startDate ?? snap.customStartDate;
      const endDate = customRange?.endDate ?? snap.customEndDate;
      store.setPeriodSelection(currentMonth, period, { startDate, endDate });
      if (sessionState === 'authenticated' && isAuthenticated && userId) {
        if (period === 'custom' && (!startDate || !endDate || startDate > endDate)) {
          return;
        }
        void store.fetchForUser({
          userId,
          isAuthenticated: true,
          monthYear: currentMonth,
          period,
          startDate,
          endDate,
          force: true,
        });
      }
    },
    [store, sessionState, isAuthenticated, userId]
  );

  const setCustomAnalyticsRange = useCallback(
    (startDate: string, endDate: string) => {
      setAnalyticsPeriod('custom', { startDate, endDate });
    },
    [setAnalyticsPeriod]
  );

  const goToPrevMonth = useCallback(() => {
    const nextMonth = shiftMonthYear(store.getSnapshot().selectedMonthYear, -1);
    setSelectedMonthYear(nextMonth);
  }, [store, setSelectedMonthYear]);

  const goToNextMonth = useCallback(() => {
    const nextMonth = shiftMonthYear(store.getSnapshot().selectedMonthYear, 1);
    setSelectedMonthYear(nextMonth);
  }, [store, setSelectedMonthYear]);

  const goToCurrentMonth = useCallback(() => {
    setSelectedMonthYear(getCurrentMonthYear());
  }, [setSelectedMonthYear]);

  const refreshAll = useCallback(
    async (options?: { force?: boolean }) => {
      if (sessionState !== 'authenticated' || !isAuthenticated || !userId) {
        store.clearFinancialData(true);
        return;
      }
      const current = store.getSnapshot();
      await store.fetchForUser({
        userId,
        isAuthenticated: true,
        monthYear: current.selectedMonthYear,
        period: current.analyticsPeriod,
        force: options?.force ?? true,
      });
    },
    [store, sessionState, isAuthenticated, userId]
  );

  const clearFinancialData = useCallback(() => {
    store.clearFinancialData(true);
  }, [store]);

  const markNotificationRead = useCallback(
    (id: string) => store.markNotificationRead(id),
    [store]
  );

  const markAllNotificationsRead = useCallback(
    () => store.markAllNotificationsRead(),
    [store]
  );

  const triggerReminderCheck = useCallback(
    () => store.triggerReminderCheck(),
    [store]
  );

  const setProfileSnapshot = useCallback(
    (nextProfile: IUser) => store.setProfileSnapshot(nextProfile),
    [store]
  );

  const value = useMemo<MobileFinancialContextType>(
    () => ({
      ...snapshot,
      setSelectedMonthYear,
      setAnalyticsPeriod,
      setCustomAnalyticsRange,
      goToPrevMonth,
      goToNextMonth,
      goToCurrentMonth,
      refreshAll,
      clearFinancialData,
      markNotificationRead,
      markAllNotificationsRead,
      triggerReminderCheck,
      setProfileSnapshot,
    }),
    [
      snapshot,
      setSelectedMonthYear,
      setAnalyticsPeriod,
      setCustomAnalyticsRange,
      goToPrevMonth,
      goToNextMonth,
      goToCurrentMonth,
      refreshAll,
      clearFinancialData,
      markNotificationRead,
      markAllNotificationsRead,
      triggerReminderCheck,
      setProfileSnapshot,
    ]
  );

  return (
    <MobileFinancialContext.Provider value={value}>
      {children}
    </MobileFinancialContext.Provider>
  );
};

export const useMobileFinancial = () => {
  const ctx = useContext(MobileFinancialContext);
  if (!ctx) {
    throw new Error('useMobileFinancial must be used within MobileFinancialProvider');
  }
  return ctx;
};
