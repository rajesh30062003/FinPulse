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

const MobilePreferencesContext = createContext<MobilePreferencesContextType | undefined>(undefined);

export const MobilePreferencesProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [theme, setThemeState] = useState<MobileTheme>('dark');
  const [hideBalancesByDefault, setHideBalancesByDefault] = useState(false);
  const [showDecimals, setShowDecimals] = useState(false);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
      root.style.colorScheme = 'dark';
    } else {
      root.classList.remove('dark');
      root.style.colorScheme = 'light';
    }
  }, [theme]);

  const setTheme = useCallback((next: MobileTheme) => {
    setThemeState(next);
  }, []);

  const toggleTheme = useCallback(() => {
    setThemeState((prev) => (prev === 'dark' ? 'light' : 'dark'));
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
    [theme, setTheme, toggleTheme, hideBalancesByDefault, showDecimals]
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
