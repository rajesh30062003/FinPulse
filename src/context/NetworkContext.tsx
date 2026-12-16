import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { getApiBase } from '../services/api';

interface NetworkContextType {
  isOnline: boolean;
  isOffline: boolean;
  isChecking: boolean;
  lastOfflineAt: number | null;
  checkConnectivity: () => Promise<boolean>;
}

const NetworkContext = createContext<NetworkContextType | undefined>(undefined);

export const NetworkProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [isChecking, setIsChecking] = useState(false);
  const [lastOfflineAt, setLastOfflineAt] = useState<number | null>(() =>
    typeof navigator !== 'undefined' && !navigator.onLine ? Date.now() : null
  );

  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
    };

    const handleOffline = () => {
      setIsOnline(false);
      setLastOfflineAt(Date.now());
    };

    const handleNetworkStatusEvent = (event: Event) => {
      const custom = event as CustomEvent<{ online?: boolean }>;
      if (typeof custom.detail?.online === 'boolean') {
        if (custom.detail.online && navigator.onLine) {
          setIsOnline(true);
        } else if (!custom.detail.online) {
          setIsOnline(false);
          setLastOfflineAt(Date.now());
        }
      }
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('finpulse:network-status', handleNetworkStatusEvent);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('finpulse:network-status', handleNetworkStatusEvent);
    };
  }, []);

  const checkConnectivity = useCallback(async (): Promise<boolean> => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setIsOnline(false);
      setLastOfflineAt(Date.now());
      return false;
    }

    setIsChecking(true);
    try {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 8000);
      const base = getApiBase();
      const res = await fetch(`${base}/health`, {
        method: 'GET',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      window.clearTimeout(timer);
      const ok = res.ok;
      setIsOnline(ok || navigator.onLine);
      return ok || navigator.onLine;
    } catch {
      const online = typeof navigator !== 'undefined' ? navigator.onLine : false;
      setIsOnline(online);
      if (!online) setLastOfflineAt(Date.now());
      return online;
    } finally {
      setIsChecking(false);
    }
  }, []);

  return (
    <NetworkContext.Provider
      value={{
        isOnline,
        isOffline: !isOnline,
        isChecking,
        lastOfflineAt,
        checkConnectivity,
      }}
    >
      {children}
    </NetworkContext.Provider>
  );
};

export const useNetwork = () => {
  const context = useContext(NetworkContext);
  if (!context) {
    throw new Error('useNetwork must be used within NetworkProvider');
  }
  return context;
};
