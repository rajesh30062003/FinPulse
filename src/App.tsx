import React, { useState, useEffect, useRef, useCallback } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { FinancialProvider, useFinancial } from './context/FinancialContext';
import { NetworkProvider } from './context/NetworkContext';
import { SessionLoader } from './components/SessionLoader';
import { AuthView } from './components/AuthView';
import { Sidebar } from './components/Sidebar';
import { Header } from './components/Header';
import { OfflineBanner } from './components/OfflineBanner';
import { MonthYearNavigator } from './components/MonthYearNavigator';
import { AddTransactionModal } from './components/AddTransactionModal';
import { CreditCardBillModal } from './components/CreditCardBillModal';
import { ScenarioTesterModal } from './components/ScenarioTesterModal';
import { AuthModal } from './components/AuthModal';

import { DashboardView } from './views/DashboardView';
import { IncomeView } from './views/IncomeView';
import { ExpensesView } from './views/ExpensesView';
import { BudgetAllocationView } from './views/BudgetAllocationView';
import { BankAccountsView } from './views/BankAccountsView';
import { CashManagementView } from './views/CashManagementView';
import { CreditCardsView } from './views/CreditCardsView';
import { CreditCardBillsView } from './views/CreditCardBillsView';
import { InvestmentsView } from './views/InvestmentsView';
import { FixedDepositsView } from './views/FixedDepositsView';
import { EmergencyFundView } from './views/EmergencyFundView';
import { SavingsGoalsView } from './views/SavingsGoalsView';
import { AnalyticsView } from './views/AnalyticsView';
import { TransactionsView } from './views/TransactionsView';
import { NotificationsView } from './views/NotificationsView';
import { SettingsView } from './views/SettingsView';

const MainLayout: React.FC = () => {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const {
    activeTab,
    setActiveTab,
    isAddTxOpen,
    setIsAddTxOpen,
    setEditingTransaction,
    isPayBillOpen,
    setIsPayBillOpen,
    isScenarioModalOpen,
    setIsScenarioModalOpen,
    isAuthModalOpen,
    setIsAuthModalOpen
  } = useFinancial();

  const isHistoryPopRef = useRef(false);
  const ignoringNextPopRef = useRef(false);
  const overlayClosedByPopRef = useRef(false);
  const overlayHistoryPushedRef = useRef(false);
  const lastPushedTabRef = useRef(activeTab);
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;

  const hasOverlayOpen = sidebarOpen || isAddTxOpen || isPayBillOpen || isScenarioModalOpen || isAuthModalOpen;
  const prevOverlayOpenRef = useRef(false);
  const overlayRef = useRef({
    sidebarOpen,
    isAddTxOpen,
    isPayBillOpen,
    isScenarioModalOpen,
    isAuthModalOpen
  });
  overlayRef.current = {
    sidebarOpen,
    isAddTxOpen,
    isPayBillOpen,
    isScenarioModalOpen,
    isAuthModalOpen
  };

  // Keep browser history synchronized for Android Back-button handling across tabs and overlays
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const prevOverlayOpen = prevOverlayOpenRef.current;
    prevOverlayOpenRef.current = hasOverlayOpen;

    const tabChanged = activeTab !== lastPushedTabRef.current;

    // 1. Handle tab change
    if (isHistoryPopRef.current) {
      isHistoryPopRef.current = false;
      lastPushedTabRef.current = activeTab;
    } else if (tabChanged) {
      lastPushedTabRef.current = activeTab;
      if (prevOverlayOpen && !hasOverlayOpen && overlayHistoryPushedRef.current && window.history.state?.finpulseOverlay) {
        // Closed mobile sidebar/overlay by selecting a new tab: repurpose the overlay entry cleanly
        overlayHistoryPushedRef.current = false;
        overlayClosedByPopRef.current = false;
        window.history.replaceState(
          { ...(window.history.state || {}), finpulseTab: activeTab, finpulseOverlay: false },
          '',
          window.location.href
        );
        return;
      }
      window.history.pushState({ finpulseTab: activeTab }, '', window.location.href);
    }

    // 2. Handle overlay open/close transitions
    if (hasOverlayOpen && !overlayHistoryPushedRef.current && !window.history.state?.finpulseOverlay) {
      overlayHistoryPushedRef.current = true;
      overlayClosedByPopRef.current = false;
      window.history.pushState(
        { ...(window.history.state || {}), finpulseTab: activeTab, finpulseOverlay: true },
        '',
        window.location.href
      );
    } else if (!hasOverlayOpen && prevOverlayOpen) {
      const closedByPop = overlayClosedByPopRef.current;
      overlayClosedByPopRef.current = false;
      if (!closedByPop && overlayHistoryPushedRef.current && window.history.state?.finpulseOverlay) {
        overlayHistoryPushedRef.current = false;
        ignoringNextPopRef.current = true;
        window.history.back();
      } else {
        overlayHistoryPushedRef.current = false;
      }
    }
  }, [activeTab, hasOverlayOpen]);

  const handlePopState = useCallback(
    (event: PopStateEvent) => {
      if (ignoringNextPopRef.current) {
        ignoringNextPopRef.current = false;
        return;
      }

      const currentOverlays = overlayRef.current;
      if (currentOverlays.isAddTxOpen) {
        overlayClosedByPopRef.current = true;
        overlayHistoryPushedRef.current = false;
        setIsAddTxOpen(false);
        setEditingTransaction(null);
        return;
      }
      if (currentOverlays.isPayBillOpen) {
        overlayClosedByPopRef.current = true;
        overlayHistoryPushedRef.current = false;
        setIsPayBillOpen(false);
        return;
      }
      if (currentOverlays.isScenarioModalOpen) {
        overlayClosedByPopRef.current = true;
        overlayHistoryPushedRef.current = false;
        setIsScenarioModalOpen(false);
        return;
      }
      if (currentOverlays.isAuthModalOpen) {
        overlayClosedByPopRef.current = true;
        overlayHistoryPushedRef.current = false;
        setIsAuthModalOpen(false);
        return;
      }
      if (currentOverlays.sidebarOpen) {
        overlayClosedByPopRef.current = true;
        overlayHistoryPushedRef.current = false;
        setSidebarOpen(false);
        return;
      }

      const targetTab = event.state?.finpulseTab;
      const currentTab = activeTabRef.current;
      if (typeof targetTab === 'string' && targetTab !== currentTab) {
        isHistoryPopRef.current = true;
        setActiveTab(targetTab);
      } else if (!targetTab && currentTab !== 'dashboard') {
        isHistoryPopRef.current = true;
        setActiveTab('dashboard');
      }
    },
    [
      setActiveTab,
      setIsAddTxOpen,
      setEditingTransaction,
      setIsPayBillOpen,
      setIsScenarioModalOpen,
      setIsAuthModalOpen
    ]
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!window.history.state?.finpulseTab) {
      window.history.replaceState(
        { ...(window.history.state || {}), finpulseTab: activeTabRef.current },
        '',
        window.location.href
      );
    }
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [handlePopState]);

  const renderActiveView = () => {
    switch (activeTab) {
      case 'dashboard':
        return <DashboardView />;
      case 'income':
        return <IncomeView />;
      case 'expenses':
        return <ExpensesView />;
      case 'budget':
        return <BudgetAllocationView />;
      case 'banks':
        return <BankAccountsView />;
      case 'cash':
        return <CashManagementView />;
      case 'credit-cards':
        return <CreditCardsView />;
      case 'credit-card-bills':
        return <CreditCardBillsView />;
      case 'investments':
        return <InvestmentsView />;
      case 'fixed-deposits':
        return <FixedDepositsView />;
      case 'emergency-fund':
        return <EmergencyFundView />;
      case 'savings-goals':
        return <SavingsGoalsView />;
      case 'analytics':
        return <AnalyticsView />;
      case 'transactions':
        return <TransactionsView />;
      case 'notifications':
        return <NotificationsView />;
      case 'settings':
        return <SettingsView />;
      default:
        return <DashboardView />;
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col font-sans transition-colors">
      <Sidebar isOpen={sidebarOpen} onClose={() => setSidebarOpen(false)} />

      {/* Main Content Area */}
      <div className="lg:pl-72 flex flex-col min-h-screen flex-1 min-w-0 overflow-x-hidden">
        <Header onMenuClick={() => setSidebarOpen(true)} />
        <OfflineBanner />
        <MonthYearNavigator />

        <main className="flex-1 pb-20 sm:pb-16">
          {renderActiveView()}
        </main>
      </div>

      {/* Shared Modals */}
      <AddTransactionModal />
      <CreditCardBillModal />
      <ScenarioTesterModal />
      <AuthModal />
    </div>
  );
};

const AppContent: React.FC = () => {
  const { sessionState, isAuthenticated } = useAuth();

  // 1. Session verification in progress: Render dedicated SessionLoader
  // Zero financial metrics, balances, or dashboard layouts are rendered
  if (sessionState === 'checking') {
    return <SessionLoader />;
  }

  // 2. Unauthenticated: Full-screen AuthView with zero financial data exposure
  if (!isAuthenticated || sessionState === 'unauthenticated') {
    return <AuthView />;
  }

  // 3. Authenticated: Mount FinancialProvider and MainLayout
  return (
    <FinancialProvider>
      <MainLayout />
    </FinancialProvider>
  );
};

export default function App() {
  return (
    <NetworkProvider>
      <AuthProvider>
        <AppContent />
      </AuthProvider>
    </NetworkProvider>
  );
}
