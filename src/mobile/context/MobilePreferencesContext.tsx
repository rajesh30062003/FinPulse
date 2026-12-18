import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

export type MobileTheme = 'dark' | 'light';

interface MobilePreferencesContextType {
  theme: MobileTheme;
  setTheme: (theme: MobileTheme) => void;
  toggleTheme: () => void;
  hideBalancesByDefault: boolean;
  setHideBalancesByDefault: (val: boolean) => void;
  showDecimals: boolean;
  setShowDecimals: (val: boolean) => void;
}

const PREFS_STORAGE_KEY = 'finpulse_mobile_prefs_v1';

interface StoredPrefs {
  theme?: MobileTheme;
  hideBalancesByDefault?: boolean;
  showDecimals?: boolean;
}

function loadStoredPrefs(): StoredPrefs {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(PREFS_STORAGE_KEY) : null;
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

const MobilePreferencesContext = createContext<MobilePreferencesContextType | undefined>(undefined);

export const MobilePreferencesProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [initial] = useState<StoredPrefs>(() => loadStoredPrefs());
  const [theme, setThemeState] = useState<MobileTheme>(
    initial.theme === 'light' ? 'light' : 'dark'
  );
  const [hideBalancesByDefault, setHideBalancesByDefaultState] = useState(
    Boolean(initial.hideBalancesByDefault)
  );
  const [showDecimals, setShowDecimalsState] = useState(Boolean(initial.showDecimals));

  useEffect(() => {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(
          PREFS_STORAGE_KEY,
          JSON.stringify({ theme, hideBalancesByDefault, showDecimals })
        );
      }
    } catch {
      // Ignore storage failures
    }
  }, [theme, hideBalancesByDefault, showDecimals]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (theme === 'dark') {
      root.classList.add('dark');
      root.style.colorScheme = 'dark';
      themeMeta?.setAttribute('content', '#090D16');
    } else {
      root.classList.remove('dark');
      root.style.colorScheme = 'light';
      themeMeta?.setAttribute('content', '#F1F5F9');
    }
  }, [theme]);

  const setTheme = useCallback((next: MobileTheme) => {
    setThemeState(next);
  }, []);

  const toggleTheme = useCallback(() => {
    setThemeState((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  const setHideBalancesByDefault = useCallback((val: boolean) => {
    setHideBalancesByDefaultState(val);
  }, []);

  const setShowDecimals = useCallback((val: boolean) => {
    setShowDecimalsState(val);
  }, []);

  const value = useMemo<MobilePreferencesContextType>(
    () => ({
      theme,
      setTheme,
      toggleTheme,
      hideBalancesByDefault,
      setHideBalancesByDefault,
      showDecimals,
      setShowDecimals,
    }),
    [
      theme,
      setTheme,
      toggleTheme,
      hideBalancesByDefault,
      setHideBalancesByDefault,
      showDecimals,
      setShowDecimals,
    ]
  );

  return (
    <MobilePreferencesContext.Provider value={value}>
      {children}
    </MobilePreferencesContext.Provider>
  );
};

export const useMobilePreferences = () => {
  const ctx = useContext(MobilePreferencesContext);
  if (!ctx) {
    throw new Error('useMobilePreferences must be used within MobilePreferencesProvider');
  }
  return ctx;
};
