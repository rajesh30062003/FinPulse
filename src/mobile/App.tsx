import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { ICreditCard, INotification, ITransaction, MobileTabId } from './types';
import { mobileBackCoordinator } from './utils/backNavigation';
import {
  mobileNotificationService,
  type NotificationTapRoute,
} from './services/mobileNotificationService';
import { mobileFinancialService } from './services/mobileFinancialService';
import { MobileAuthProvider, useMobileAuth } from './context/MobileAuthContext';
import { MobileFinancialProvider, useMobileFinancial } from './context/MobileFinancialContext';
import { MobilePreferencesProvider } from './context/MobilePreferencesContext';
import { MobileAppUpdateProvider, useMobileAppUpdate } from './context/MobileAppUpdateContext';
import { MobileSessionLoader } from './components/MobileSessionLoader';
import { UpdateCenterSheet } from './components/UpdateCenterSheet';
import { StartupUpdatePrompt } from './components/StartupUpdatePrompt';
import {
  MobileAiAssistantSheet,
  type MobileAiSection,
} from './components/MobileAiAssistantSheet';
import { MobileSupportSheet } from './components/MobileSupportSheet';
import { MoneyObligationsSheet } from './components/MoneyObligationsSheet';
import { MobileAdminPanelSheet } from './components/MobileAdminPanelSheet';
import { MobileAuthScreen } from './screens/MobileAuthScreen';
import { MobileHeader } from './components/MobileHeader';
import { MobileBottomNav } from './components/MobileBottomNav';
import { NotificationsSheet } from './components/NotificationsSheet';
import { PullToRefreshShell } from './components/MobileStateViews';
import { SyncStatusBanner } from '../components/SyncStatusBanner';
import { TransactionFormSheet, type TransactionFormMode } from './components/TransactionFormSheet';
import { TransactionDetailSheet } from './components/TransactionDetailSheet';
import { PayCreditCardBillSheet } from './components/CreditCardSheets';
import { BudgetManagerSheet } from './components/BudgetManagerSheet';
import { WealthDetailSheet, type WealthModuleType } from './components/WealthDetailSheet';
import { ProfileSettingsSheet } from './components/ProfileSettingsSheet';
import { HomeScreen } from './screens/HomeScreen';
import { TransactionsScreen } from './screens/TransactionsScreen';
import { AccountsScreen } from './screens/AccountsScreen';
import { InsightsScreen } from './screens/InsightsScreen';
import { MoreScreen } from './screens/MoreScreen';

function getTimeGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

const AuthenticatedMobileShell: React.FC = () => {
  const { user } = useMobileAuth();
  const {
    profile,
    creditCards,
    fixedDeposits,
    investments,
    budget,
    notifications,
    unreadNotificationsCount,
    isLoading,
    isRefreshing,
    fetchError,
    sectionErrors,
    syncStatus,
    pendingOperations,
    retrySync,
    resolveSyncConflict,
    refreshAll,
    markNotificationRead,
    markAllNotificationsRead,
    triggerReminderCheck,
  } = useMobileFinancial();

  const { setIsUpdateCenterOpen } = useMobileAppUpdate();
  const [activeTab, setActiveTabState] = useState<MobileTabId>('home');
  const [isNotificationsOpen, setIsNotificationsOpen] = useState(false);

  // Global interactive sheets
  const [isTxFormOpen, setIsTxFormOpen] = useState(false);
  const [txFormMode, setTxFormMode] = useState<TransactionFormMode>('expense');
  const [editingTx, setEditingTx] = useState<ITransaction | null>(null);
  const [selectedTx, setSelectedTx] = useState<ITransaction | null>(null);

  const [isPayBillOpen, setIsPayBillOpen] = useState(false);
  const [payBillCard, setPayBillCard] = useState<ICreditCard | null>(null);

  const [isBudgetOpen, setIsBudgetOpen] = useState(false);
  const [activeWealthModule, setActiveWealthModule] = useState<WealthModuleType>(null);
  const [isProfileSettingsOpen, setIsProfileSettingsOpen] = useState(false);
  const [isAiAssistantOpen, setIsAiAssistantOpen] = useState(false);
  const [aiInitialSection, setAiInitialSection] = useState<MobileAiSection>('chat');
  const [isSupportOpen, setIsSupportOpen] = useState(false);
  const [isObligationsOpen, setIsObligationsOpen] = useState(false);
  const [isAdminPanelOpen, setIsAdminPanelOpen] = useState(false);

  const openAiAssistant = (section: MobileAiSection = 'chat') => {
    setAiInitialSection(section);
    setIsAiAssistantOpen(true);
  };

  // Support Android hardware back button: coordinator ensures sheets/dialogs close before returning Home
  const selectTab = (next: MobileTabId) => {
    if (next === activeTab) return;
    mobileBackCoordinator.setTabState(next !== 'home', () => setActiveTabState('home'));
    setActiveTabState(next);
  };

  React.useEffect(() => {
    mobileBackCoordinator.setTabState(activeTab !== 'home', () => setActiveTabState('home'));
    return () => {
      mobileBackCoordinator.setTabState(false);
    };
  }, [activeTab]);

  const greeting = useMemo(() => getTimeGreeting(), []);
  const displayName = profile?.name || user?.name || 'FinPulse User';
  const hasSyncIssue = Boolean(fetchError || Object.keys(sectionErrors).length > 0);

  const openNewTransaction = (mode: TransactionFormMode) => {
    setEditingTx(null);
    setTxFormMode(mode);
    setIsTxFormOpen(true);
  };

  const handleNavigateNotification = (notif: INotification) => {
    setIsNotificationsOpen(false);
    if (notif.type === 'bill_reminder') {
      selectTab('accounts');
      setPayBillCard(null);
      setIsPayBillOpen(true);
    } else if (notif.type === 'fd_maturity') {
      setActiveWealthModule('fixed-deposits');
    } else if (notif.type === 'investment_sip') {
      setActiveWealthModule('investments');
    } else if (notif.type === 'budget_exceeded') {
      setIsBudgetOpen(true);
    } else if (notif.type === 'low_balance') {
      selectTab('accounts');
    }
  };

  const handleTapRouteRef = useRef<(route: NotificationTapRoute) => void>(() => {});
  handleTapRouteRef.current = (tap: NotificationTapRoute) => {
    if (tap.notificationId) {
      void markNotificationRead(tap.notificationId);
    }
    if (tap.route === 'investments' && tap.investmentId) {
      if (tap.actionId === 'remind_later') {
        void mobileFinancialService
          .updateInvestmentNotifications(tap.investmentId, {
            action: 'remind_later',
            snoozeHours: 24,
          })
          .then(() => refreshAll({ force: true }))
          .catch(() => {});
        return;
      }
      if (tap.actionId === 'dismiss' && tap.periodKey) {
        void mobileFinancialService
          .updateInvestmentNotifications(tap.investmentId, {
            action: 'dismiss',
            periodKey: tap.periodKey,
          })
          .then(() => refreshAll({ force: true }))
          .catch(() => {});
        return;
      }
      // Opening or tapping Pay Now opens Investments sheet — NEVER marks paid automatically
      setActiveWealthModule('investments');
      return;
    }
    if (tap.route === 'app-update') {
      setIsUpdateCenterOpen(true);
      return;
    }
    if (tap.route === 'transactions') {
      selectTab('transactions');
    } else if (tap.route === 'accounts') {
      selectTab('accounts');
      if (tap.cardId) {
        const matchedCard = creditCards.find((c) => c.id === tap.cardId) || null;
        setPayBillCard(matchedCard);
        setIsPayBillOpen(true);
      }
    } else if (tap.route === 'fixed-deposits') {
      setActiveWealthModule('fixed-deposits');
    } else if (tap.route === 'investments') {
      setActiveWealthModule('investments');
    } else if (tap.route === 'budget') {
      setIsBudgetOpen(true);
    } else if (tap.route === 'insights') {
      selectTab('insights');
    } else if (tap.route === 'notifications') {
      setIsNotificationsOpen(true);
    }
  };

  // Initialize Android notification channels, request permission once after login, and handle taps
  useEffect(() => {
    let cleanup: (() => void) | undefined;
    let active = true;

    void (async () => {
      await mobileNotificationService.ensureChannels();
      await mobileNotificationService.requestPermissionOnceOnLogin();
      const unlisten = await mobileNotificationService.registerListeners((tap) => {
        if (active) handleTapRouteRef.current(tap);
      });
      if (active) {
        cleanup = unlisten;
      } else {
        unlisten();
      }
    })();

    return () => {
      active = false;
      cleanup?.();
    };
  }, []);

  // Sync unread backend alerts, upcoming bill/FD reminders, and budget warnings to local notifications
  useEffect(() => {
    if (notifications.length > 0) {
      void mobileNotificationService.syncBackendNotifications(notifications);
    }
  }, [notifications]);

  useEffect(() => {
    const cur = profile?.currency || user?.currency || 'INR';
    if (creditCards.length > 0 || fixedDeposits.length > 0) {
      void mobileNotificationService.scheduleUpcomingReminders(creditCards, fixedDeposits, cur);
    }
  }, [creditCards, fixedDeposits, profile?.currency, user?.currency]);

  useEffect(() => {
    const cur = profile?.currency || user?.currency || 'INR';
    if (investments?.investments) {
      void mobileNotificationService.scheduleInvestmentReminders(investments.investments, cur);
    }
  }, [investments, profile?.currency, user?.currency]);

  useEffect(() => {
    if (!budget) return;
    const cur = profile?.currency || user?.currency || 'INR';
    void mobileNotificationService.notifyBudgetThresholdIfNeeded({
      monthYear: budget.selectedMonthYear,
      utilizationPercent: budget.budgetUtilizationPercent,
      spentPaise: budget.eligibleExpensesPaise,
      budgetPaise: budget.totalBudgetPaise,
      currency: cur,
    });
  }, [budget, profile?.currency, user?.currency]);

  return (
    <div className="finpulse-mobile-shell min-h-screen bg-[#090D16] text-slate-100 flex flex-col">
      <MobileHeader
        greeting={greeting}
        subtitle={displayName}
        unreadCount={unreadNotificationsCount}
        isSyncing={isLoading || isRefreshing || syncStatus.isSyncing}
        hasSyncIssue={hasSyncIssue}
        isOffline={syncStatus.isOffline}
        pendingCount={syncStatus.pendingCount}
        onRefresh={() => void retrySync()}
        onOpenNotifications={() => setIsNotificationsOpen(true)}
      />

      <main className="flex-1 w-full max-w-lg mx-auto px-4 pt-4 mobile-content-bottom">
        <div className="mb-3">
          <SyncStatusBanner
            status={syncStatus}
            pendingOperations={pendingOperations}
            onRetrySync={() => void retrySync()}
            onResolveConflict={(opId, action) => void resolveSyncConflict(opId, action)}
            darkSurface
          />
        </div>
        <PullToRefreshShell
          onRefresh={() => retrySync()}
          isRefreshing={isRefreshing || syncStatus.isSyncing}
        >
          <div key={activeTab} className="fp-screen-enter">
            {activeTab === 'home' && (
              <HomeScreen
                onNavigateTab={selectTab}
                onOpenTransactionForm={openNewTransaction}
                onSelectTransaction={setSelectedTx}
                onOpenPayCard={() => {
                  setPayBillCard(null);
                  setIsPayBillOpen(true);
                }}
                onOpenBudgetManager={() => setIsBudgetOpen(true)}
                onOpenWealthModule={(mod) => setActiveWealthModule(mod)}
                onOpenAiAssistant={openAiAssistant}
              />
            )}
            {activeTab === 'transactions' && (
              <TransactionsScreen
                onOpenAddTransaction={() => openNewTransaction('expense')}
                onSelectTransaction={setSelectedTx}
              />
            )}
            {activeTab === 'accounts' && (
              <AccountsScreen
                onOpenPayCardBill={(card) => {
                  setPayBillCard(card || null);
                  setIsPayBillOpen(true);
                }}
                onSelectTransaction={setSelectedTx}
              />
            )}
            {activeTab === 'insights' && (
              <InsightsScreen
                onOpenBudgetManager={() => setIsBudgetOpen(true)}
                onOpenWealthModule={(mod) => setActiveWealthModule(mod)}
                onOpenAiAssistant={openAiAssistant}
              />
            )}
            {activeTab === 'more' && (
              <MoreScreen
                onOpenNotifications={() => setIsNotificationsOpen(true)}
                onOpenBudgetManager={() => setIsBudgetOpen(true)}
                onOpenWealthModule={(mod) => setActiveWealthModule(mod)}
                onOpenProfileSettings={() => setIsProfileSettingsOpen(true)}
                onOpenAiAssistant={openAiAssistant}
                onOpenSupport={() => setIsSupportOpen(true)}
                onOpenObligations={() => setIsObligationsOpen(true)}
                onOpenAdminPanel={user?.isAdmin ? () => setIsAdminPanelOpen(true) : undefined}
              />
            )}
          </div>
        </PullToRefreshShell>
      </main>

      <MobileBottomNav activeTab={activeTab} onSelectTab={selectTab} />

      <NotificationsSheet
        isOpen={isNotificationsOpen}
        notifications={notifications}
        unreadCount={unreadNotificationsCount}
        error={sectionErrors.notifications}
        onRetry={() => void refreshAll({ force: true })}
        onClose={() => setIsNotificationsOpen(false)}
        onMarkRead={(id) => void markNotificationRead(id)}
        onMarkAllRead={() => void markAllNotificationsRead()}
        onDismissNotification={(id) => {
          void mobileFinancialService
            .dismissNotification(id)
            .then(() => refreshAll({ force: true }))
            .catch(() => {});
        }}
        onRemindLaterNotification={(id) => {
          void mobileFinancialService
            .remindLaterNotification(id, 24)
            .then(() => refreshAll({ force: true }))
            .catch(() => {});
        }}
        onCheckReminders={async () => {
          await triggerReminderCheck();
        }}
        onNavigateNotification={handleNavigateNotification}
      />

      <TransactionFormSheet
        isOpen={isTxFormOpen}
        defaultMode={txFormMode}
        editingTransaction={editingTx}
        onClose={() => {
          setIsTxFormOpen(false);
          setEditingTx(null);
        }}
      />

      <TransactionDetailSheet
        transaction={selectedTx}
        onClose={() => setSelectedTx(null)}
        onEdit={(tx) => {
          setEditingTx(tx);
          setTxFormMode(
            tx.type === 'income'
              ? 'income'
              : tx.type === 'transfer' || tx.type === 'cash_deposit'
              ? 'transfer'
              : 'expense'
          );
          setIsTxFormOpen(true);
        }}
      />

      <PayCreditCardBillSheet
        isOpen={isPayBillOpen}
        initialCard={payBillCard}
        onClose={() => {
          setIsPayBillOpen(false);
          setPayBillCard(null);
        }}
      />

      <BudgetManagerSheet
        isOpen={isBudgetOpen}
        onClose={() => setIsBudgetOpen(false)}
      />

      <WealthDetailSheet
        module={activeWealthModule}
        onClose={() => setActiveWealthModule(null)}
      />

      <ProfileSettingsSheet
        isOpen={isProfileSettingsOpen}
        onClose={() => setIsProfileSettingsOpen(false)}
        onOpenSupport={() => setIsSupportOpen(true)}
      />

      <MobileAiAssistantSheet
        isOpen={isAiAssistantOpen}
        initialSection={aiInitialSection}
        onClose={() => setIsAiAssistantOpen(false)}
      />

      <MobileSupportSheet
        isOpen={isSupportOpen}
        onClose={() => setIsSupportOpen(false)}
      />

      <MoneyObligationsSheet
        isOpen={isObligationsOpen}
        onClose={() => setIsObligationsOpen(false)}
      />

      <MobileAdminPanelSheet
        isOpen={isAdminPanelOpen}
        onClose={() => setIsAdminPanelOpen(false)}
      />
    </div>
  );
};

const MobileAppContent: React.FC = () => {
  const { sessionState, isAuthenticated } = useMobileAuth();

  if (sessionState === 'checking') {
    return <MobileSessionLoader />;
  }

  return (
    <>
      {!isAuthenticated || sessionState === 'unauthenticated' ? (
        <MobileAuthScreen />
      ) : (
        <MobileFinancialProvider>
          <AuthenticatedMobileShell />
        </MobileFinancialProvider>
      )}
      <StartupUpdatePrompt />
      <UpdateCenterSheet />
    </>
  );
};

export default function MobileApp() {
  return (
    <MobilePreferencesProvider>
      <MobileAppUpdateProvider>
        <MobileAuthProvider>
          <MobileAppContent />
        </MobileAuthProvider>
      </MobileAppUpdateProvider>
    </MobilePreferencesProvider>
  );
}
