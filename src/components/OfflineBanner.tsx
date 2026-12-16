import React from 'react';
import { WifiOff, RefreshCw } from 'lucide-react';
import { useNetwork } from '../context/NetworkContext';
import { useFinancial } from '../context/FinancialContext';

export const OfflineBanner: React.FC = () => {
  const { isOffline, isChecking, checkConnectivity } = useNetwork();
  const { refreshAll } = useFinancial();

  if (!isOffline) return null;

  const handleRetry = async () => {
    const online = await checkConnectivity();
    if (online) {
      await refreshAll();
    }
  };

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="offline-banner"
      className="bg-amber-50 dark:bg-amber-950/90 border-b border-amber-200 dark:border-amber-800/80 px-4 lg:px-8 py-2.5 text-amber-900 dark:text-amber-200"
    >
      <div className="max-w-7xl mx-auto flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
        <div className="flex items-start sm:items-center gap-2.5">
          <WifiOff className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5 sm:mt-0" />
          <div>
            <span className="font-bold">You are offline.</span>{' '}
            <span className="text-amber-800 dark:text-amber-300">
              Live financial balances cannot be verified without internet access. Financial write operations are disabled until reconnected.
            </span>
          </div>
        </div>
        <button
          type="button"
          onClick={handleRetry}
          disabled={isChecking}
          className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-60 text-white font-semibold text-[11px] shrink-0 transition-colors cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isChecking ? 'animate-spin' : ''}`} />
          <span>{isChecking ? 'Checking...' : 'Retry Connection'}</span>
        </button>
      </div>
    </div>
  );
};
