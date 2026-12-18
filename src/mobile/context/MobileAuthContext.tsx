import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { IUser } from '../../types';
import {
  isRecoverableNetworkOrServerError,
  mobileApi,
  MobileApiError,
  type OtpDispatchResponse,
  type RegisterResponse,
} from '../services/mobileApi';

export type MobileSessionState = 'checking' | 'authenticated' | 'unauthenticated';

interface MobileAuthContextType {
  user: IUser | null;
  sessionState: MobileSessionState;
  isAuthenticated: boolean;
  isLoading: boolean;
  hasRecoverableSession: boolean;
  sessionError: string | null;
  login: (email: string, password: string) => Promise<void>;
  register: (
    name: string,
    email: string,
    password: string,
    confirmPassword?: string
  ) => Promise<RegisterResponse>;
  verifyEmail: (email: string, otp: string) => Promise<void>;
  resendOtp: (email: string) => Promise<OtpDispatchResponse>;
  logout: () => Promise<void>;
  forgotPassword: (email: string) => Promise<OtpDispatchResponse>;
  resetPassword: (email: string, otp: string, newPassword: string) => Promise<void>;
  checkSession: () => Promise<void>;
  handleSessionExpired: (message?: string) => void;
  updateUserSessionProfile: (updated: IUser) => void;
}

const MobileAuthContext = createContext<MobileAuthContextType | undefined>(undefined);

export const MobileAuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<IUser | null>(null);
  const [sessionState, setSessionState] = useState<MobileSessionState>('checking');
  const [hasRecoverableSession, setHasRecoverableSession] = useState(false);
  const [sessionError, setSessionError] = useState<string | null>(null);

  const checkSession = useCallback(async () => {
    setSessionState('checking');
    setSessionError(null);

    try {
      const res = await mobileApi.restoreSession();
      setUser(res.user);
      setHasRecoverableSession(false);
      setSessionState('authenticated');
    } catch (err) {
      const stillHasToken = await mobileApi.hasStoredRefreshToken();

      if (stillHasToken && isRecoverableNetworkOrServerError(err)) {
        // Network/Render cold-start failure: keep stored Keystore refresh token intact
        // while keeping protected screens locked until connectivity succeeds.
        setUser(null);
        setHasRecoverableSession(true);
        setSessionError(
          err instanceof Error
            ? err.message
            : 'Unable to reach FinPulse server. Please retry.'
        );
        setSessionState('unauthenticated');
        return;
      }

      setUser(null);
      setHasRecoverableSession(false);
      if (err instanceof MobileApiError && err.code === 'SESSION_EXPIRED') {
        setSessionError(err.message);
      }
      setSessionState('unauthenticated');
    }
  }, []);

  useEffect(() => {
    checkSession();
  }, [checkSession]);

  const login = async (email: string, password: string) => {
    setSessionError(null);
    const res = await mobileApi.login({
      email: email.trim(),
      password,
    });
    setUser(res.user);
    setHasRecoverableSession(false);
    setSessionState('authenticated');
  };

  const register = async (
    name: string,
    email: string,
    password: string,
    confirmPassword?: string
  ): Promise<RegisterResponse> => {
    setSessionError(null);
    const res = await mobileApi.register({
      name: name.trim(),
      email: email.trim(),
      password,
      confirmPassword: confirmPassword ?? password,
    });
    if (res.accessToken && res.user && !res.requiresVerification) {
      setUser(res.user);
      setHasRecoverableSession(false);
      setSessionState('authenticated');
    }
    return res;
  };

  const verifyEmail = async (email: string, otp: string) => {
    setSessionError(null);
    const res = await mobileApi.verifyEmail({
      email: email.trim(),
      otp: otp.trim(),
    });
    setUser(res.user);
    setHasRecoverableSession(false);
    setSessionState('authenticated');
  };

  const resendOtp = async (email: string) => {
    return mobileApi.resendOtp(email.trim());
  };

  const logout = async () => {
    await mobileApi.logout();
    setUser(null);
    setHasRecoverableSession(false);
    setSessionError(null);
    setSessionState('unauthenticated');
  };

  const handleSessionExpired = useCallback((message?: string) => {
    mobileApi.clearSessionTokens().catch(() => {});
    setUser(null);
    setHasRecoverableSession(false);
    setSessionError(message || 'Your session has expired. Please sign in again.');
    setSessionState('unauthenticated');
  }, []);

  const updateUserSessionProfile = useCallback((updated: IUser) => {
    setUser((prev) => (prev ? { ...prev, ...updated } : updated));
  }, []);

  const forgotPassword = async (email: string) => {
    return mobileApi.forgotPassword(email.trim());
  };

  const resetPassword = async (email: string, otp: string, newPassword: string) => {
    await mobileApi.resetPassword({
      email: email.trim(),
      otp: otp.trim(),
      newPassword,
    });
  };

  return (
    <MobileAuthContext.Provider
      value={{
        user,
        sessionState,
        isAuthenticated: sessionState === 'authenticated' && !!user,
        isLoading: sessionState === 'checking',
        hasRecoverableSession,
        sessionError,
        login,
        register,
        verifyEmail,
        resendOtp,
        logout,
        forgotPassword,
        resetPassword,
        checkSession,
        handleSessionExpired,
        updateUserSessionProfile,
      }}
    >
      {children}
    </MobileAuthContext.Provider>
  );
};

export const useMobileAuth = () => {
  const ctx = useContext(MobileAuthContext);
  if (!ctx) {
    throw new Error('useMobileAuth must be used within MobileAuthProvider');
  }
  return ctx;
};
