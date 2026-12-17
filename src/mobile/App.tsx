import React, { useMemo, useState } from 'react';
import type { ICreditCard, INotification, ITransaction, MobileTabId } from './types';
import { mobileBackCoordinator } from './utils/backNavigation';
import { MobileAuthProvider, useMobileAuth } from './context/MobileAuthContext';
import { MobileFinancialProvider, useMobileFinancial } from './context/MobileFinancialContext';
import { MobilePreferencesProvider } from './context/MobilePreferencesContext';
import { MobileSessionLoader } from './components/MobileSessionLoader';
import { MobileAuthScreen } from './screens/MobileAuthScreen';
import { MobileHeader } from './components/MobileHeader';
import { MobileBottomNav } from './components/MobileBottomNav';
import { NotificationsSheet } from './components/NotificationsSheet';
import { PullToRefreshShell } from './components/MobileStateViews';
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
    notifications,
    unreadNotificationsCount,
    isLoading,
    isRefreshing,
    fetchError,
    sectionErrors,
    refreshAll,
    markNotificationRead,
    markAllNotificationsRead,
    triggerReminderCheck,
  } = useMobileFinancial();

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
    } else if (notif.type === 'budget_exceeded') {
      setIsBudgetOpen(true);
    } else if (notif.type === 'low_balance') {
      selectTab('accounts');
    }
  };

  return (
    <div className="finpulse-mobile-shell min-h-screen bg-[#090D16] text-slate-100 flex flex-col">
      <MobileHeader
        greeting={greeting}
        subtitle={displayName}
        unreadCount={unreadNotificationsCount}
        isSyncing={isLoading || isRefreshing}
        hasSyncIssue={hasSyncIssue}
        onRefresh={() => void refreshAll({ force: true })}
        onOpenNotifications={() => setIsNotificationsOpen(true)}
      />

      <main className="flex-1 w-full max-w-md mx-auto px-4 pt-4 mobile-content-bottom">
        <PullToRefreshShell
          onRefresh={() => refreshAll({ force: true })}
          isRefreshing={isRefreshing}
        >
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
            />
          )}
          {activeTab === 'more' && (
            <MoreScreen
              onOpenNotifications={() => setIsNotificationsOpen(true)}
              onOpenBudgetManager={() => setIsBudgetOpen(true)}
              onOpenWealthModule={(mod) => setActiveWealthModule(mod)}
              onOpenProfileSettings={() => setIsProfileSettingsOpen(true)}
            />
          )}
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
      />
    </div>
  );
};

const MobileAppContent: React.FC = () => {
  const { sessionState, isAuthenticated } = useMobileAuth();

  if (sessionState === 'checking') {
    return <MobileSessionLoader />;
  }

  if (!isAuthenticated || sessionState === 'unauthenticated') {
    return <MobileAuthScreen />;
  }

  return (
    <MobileFinancialProvider>
      <AuthenticatedMobileShell />
    </MobileFinancialProvider>
  );
};

export default function MobileApp() {
  return (
    <MobilePreferencesProvider>
      <MobileAuthProvider>
        <MobileAppContent />
      </MobileAuthProvider>
    </MobilePreferencesProvider>
  );
}
