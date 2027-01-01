import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { IUser } from '../types';
import { api, clearTokens, setHasLocalSessionForRefresh } from '../services/api';
import { webOfflineManager } from '../services/webOfflineManager';
import { isTransientOfflineError } from '../services/offline/syncEngine';

export type SessionState = 'checking' | 'authenticated' | 'unauthenticated';

export type WebAuthStatus =
  | 'checking'
  | 'authenticated_online'
  | 'authenticated_offline'
  | 'revalidating'
  | 'auth_required'
  | 'session_expired'
  | 'inactivity_otp_required'
  | 'unauthenticated';

interface AuthContextType {
  user: IUser | null;
  sessionState: SessionState;
  authStatus: WebAuthStatus;
  sessionError: string | null;
  reauthEmail: string | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  isOfflineMode: boolean;
  login: (email: string, pass: string) => Promise<void>;
  register: (name: string, email: string, pass: string, confirmPassword?: string) => Promise<{
    success: boolean;
    requiresVerification?: boolean;
    email?: string;
    emailMasked?: string;
    message: string;
    expiresInSeconds?: number;
    cooldownSeconds?: number;
    accessToken?: string;
    refreshToken?: string;
    user?: any;
  }>;
  verifyEmail: (email: string, otp: string) => Promise<void>;
  resendOtp: (email: string) => Promise<{ success: boolean; message: string; expiresInSeconds: number }>;
  requestInactivityOtp: (email: string, password: string) => Promise<{
    success: boolean;
    requiresOtp?: boolean;
    emailMasked?: string;
    message: string;
    expiresInSeconds?: number;
    cooldownSeconds?: number;
  }>;
  verifyInactivityReauth: (email: string, password: string, otp: string) => Promise<void>;
  logout: () => Promise<void>;
  forgotPassword: (email: string) => Promise<{ success: boolean; message: string }>;
  resetPassword: (email: string, pass: string, otp: string, confirmPassword?: string) => Promise<void>;
  checkSession: () => Promise<void>;
  revalidateSessionNow: () => Promise<boolean>;
  recordActivity: () => void;
  refreshUser: () => Promise<void>;
  handleSessionExpired: (message?: string) => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

const ACTIVITY_THROTTLE_MS = 30_000;

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<IUser | null>(null);
  const [sessionState, setSessionState] = useState<SessionState>('checking');
  const [authStatus, setAuthStatus] = useState<WebAuthStatus>('checking');
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [reauthEmail, setReauthEmail] = useState<string | null>(null);
  const lastActivityTouchRef = useRef<number>(0);

  const lockForInactivityOtp = useCallback((email: string | null, message?: string) => {
    clearTokens();
    setHasLocalSessionForRefresh(false);
    setUser(null);
    setReauthEmail(email);
    setAuthStatus('inactivity_otp_required');
    setSessionError(
      message ||
        'Authentication required: inactive for more than 48 hours. Confirm your password and email verification code to continue.'
    );
    setSessionState('unauthenticated');
  }, []);

  const handleSessionExpired = useCallback((message?: string) => {
    clearTokens();
    webOfflineManager.clearSessionRecord().catch(() => {});
    setUser(null);
    setReauthEmail(null);
    setAuthStatus('session_expired');
    setSessionError(message || 'Session expired. Please sign in again.');
    setSessionState('unauthenticated');
  }, []);

  const revalidateSessionNow = useCallback(async (): Promise<boolean> => {
    const { record, evaluation } = await webOfflineManager.evaluateStoredSession();

    if (
      record &&
      (evaluation.reason === 'inactivity_expired' || evaluation.reason === 'otp_reauth_required')
    ) {
      lockForInactivityOtp(record.user.email);
      return false;
    }

    if (
      record &&
      (evaluation.reason === 'lease_expired' || evaluation.reason === 'integrity_invalid')
    ) {
      handleSessionExpired(
        evaluation.reason === 'lease_expired'
          ? 'Session expired. Please sign in again.'
          : 'Authentication required. Saved session could not be verified.'
      );
      return false;
    }

    setAuthStatus((prev) => (prev === 'authenticated_online' ? 'revalidating' : prev));

    try {
      const res = await api.refresh();
      if (res && res.user) {
        await webOfflineManager.establishServerVerifiedSession({
          user: res.user,
          serverExpiresAt: res.sessionExpiresAt,
        });
        setHasLocalSessionForRefresh(true);
        setUser(res.user);
        setReauthEmail(null);
        setSessionError(null);
        setAuthStatus('authenticated_online');
        setSessionState('authenticated');
        return true;
      }
      return false;
    } catch (err: any) {
      const status = Number(err?.status ?? 0);
      const code = String(err?.code || err?.data?.code || '');
      if (status === 401 || status === 403 || code === 'SESSION_EXPIRED') {
        handleSessionExpired(err?.message || 'Session expired. Please sign in again.');
        return false;
      }
      if (isTransientOfflineError(err) || status === 0 || status >= 500) {
        if (record?.user) {
          setUser((prev) => prev ?? record.user);
          setSessionState('authenticated');
          setAuthStatus('authenticated_offline');
        }
        return false;
      }
      return false;
    }
  }, [handleSessionExpired, lockForInactivityOtp]);

  const checkSession = useCallback(async () => {
    setSessionState('checking');
    setAuthStatus('checking');
    setSessionError(null);

    const { record, evaluation } = await webOfflineManager.evaluateStoredSession();

    if (
      record &&
      (evaluation.reason === 'inactivity_expired' || evaluation.reason === 'otp_reauth_required')
    ) {
      lockForInactivityOtp(record.user.email);
      return;
    }

    if (
      record &&
      (evaluation.reason === 'lease_expired' || evaluation.reason === 'integrity_invalid')
    ) {
      handleSessionExpired(
        evaluation.reason === 'lease_expired'
          ? 'Session expired. Please sign in again.'
          : 'Authentication required. Saved session integrity check failed.'
      );
      return;
    }

    // Valid local session within 48h inactivity & within server lease -> open dashboard immediately!
    if (evaluation.valid && record) {
      setHasLocalSessionForRefresh(true);
      setUser(record.user);
      setReauthEmail(null);
      setSessionError(null);
      setSessionState('authenticated');
      const navOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
      setAuthStatus(navOffline ? 'authenticated_offline' : 'revalidating');
      void revalidateSessionNow();
      return;
    }

    // No valid saved session record yet -> attempt single HttpOnly cookie refresh
    try {
      const res = await api.refresh();
      if (res && res.user) {
        await webOfflineManager.establishServerVerifiedSession({
          user: res.user,
          serverExpiresAt: res.sessionExpiresAt,
        });
        setHasLocalSessionForRefresh(true);
        setUser(res.user);
        setReauthEmail(null);
        setAuthStatus('authenticated_online');
        setSessionState('authenticated');
        return;
      }
    } catch {
      // Logged-out visitor or backend unavailable without a local session
    }

    clearTokens();
    setUser(null);
    setReauthEmail(null);
    setAuthStatus('unauthenticated');
    setSessionState('unauthenticated');
  }, [handleSessionExpired, lockForInactivityOtp, revalidateSessionNow]);

  const refreshUser = useCallback(async () => {
    try {
      const profile = await api.getMe();
      if (profile && profile.id) {
        setUser(profile);
      }
    } catch {
      await revalidateSessionNow();
    }
  }, [revalidateSessionNow]);

  useEffect(() => {
    void checkSession();
  }, [checkSession]);

  const recordActivity = useCallback(() => {
    if (sessionState !== 'authenticated') return;
    const now = Date.now();
    if (now - lastActivityTouchRef.current < ACTIVITY_THROTTLE_MS) return;
    lastActivityTouchRef.current = now;

    void webOfflineManager.recordActivity().then((evaluation) => {
      if (!evaluation) return;
      if (evaluation.reason === 'inactivity_expired' || evaluation.reason === 'otp_reauth_required') {
        void webOfflineManager.loadSessionRecord().then((rec) => {
          lockForInactivityOtp(rec?.user.email || null);
        });
      } else if (evaluation.reason === 'lease_expired' || evaluation.reason === 'integrity_invalid') {
        handleSessionExpired('Session expired. Please sign in again.');
      }
    });
  }, [handleSessionExpired, lockForInactivityOtp, sessionState]);

  useEffect(() => {
    if (sessionState !== 'authenticated') return;

    const onActivity = () => recordActivity();
    const onResume = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void revalidateSessionNow();
    };
    const onOnline = () => {
      void revalidateSessionNow();
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('pointerdown', onActivity, { passive: true });
      window.addEventListener('keydown', onActivity, { passive: true });
      window.addEventListener('online', onOnline);
      window.addEventListener('focus', onResume);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onResume);
    }

    const policyTimer = setInterval(() => {
      void webOfflineManager.evaluateStoredSession().then(({ record, evaluation }) => {
        if (
          record &&
          (evaluation.reason === 'inactivity_expired' || evaluation.reason === 'otp_reauth_required')
        ) {
          lockForInactivityOtp(record.user.email);
        } else if (
          record &&
          (evaluation.reason === 'lease_expired' || evaluation.reason === 'integrity_invalid')
        ) {
          handleSessionExpired('Session expired. Please sign in again.');
        }
      });
    }, 60_000);

    return () => {
      clearInterval(policyTimer);
      if (typeof window !== 'undefined') {
        window.removeEventListener('pointerdown', onActivity);
        window.removeEventListener('keydown', onActivity);
        window.removeEventListener('online', onOnline);
        window.removeEventListener('focus', onResume);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onResume);
      }
    };
  }, [handleSessionExpired, lockForInactivityOtp, recordActivity, revalidateSessionNow, sessionState]);

  const establishAuthenticatedState = useCallback(async (userObj: IUser, serverExpiresAt?: string) => {
    await webOfflineManager.establishServerVerifiedSession({
      user: userObj,
      serverExpiresAt,
    });
    setHasLocalSessionForRefresh(true);
    lastActivityTouchRef.current = Date.now();
    setUser(userObj);
    setReauthEmail(null);
    setSessionError(null);
    setAuthStatus('authenticated_online');
    setSessionState('authenticated');
  }, []);

  const login = async (email: string, pass: string) => {
    setSessionError(null);
    const res = await api.login({ email, password: pass });
    await establishAuthenticatedState(res.user, res.sessionExpiresAt);
  };

  const register = async (name: string, email: string, pass: string, confirmPassword?: string) => {
    setSessionError(null);
    const res = await api.register({
      name,
      email,
      password: pass,
      confirmPassword: confirmPassword || pass
    });
    if (res && res.user && res.accessToken && !res.requiresVerification) {
      await establishAuthenticatedState(res.user);
    }
    return res;
  };

  const verifyEmail = async (email: string, otp: string) => {
    setSessionError(null);
    const res = await api.verifyEmail({ email, otp });
    await establishAuthenticatedState(res.user, res.sessionExpiresAt);
  };

  const resendOtp = async (email: string) => {
    return api.resendOtp(email);
  };

  const requestInactivityOtp = async (email: string, password: string) => {
    return api.reauthChallenge({ email: email.trim(), password });
  };

  const verifyInactivityReauth = async (email: string, password: string, otp: string) => {
    setSessionError(null);
    const res = await api.reauthVerify({
      email: email.trim(),
      password,
      otp: otp.trim(),
    });
    await establishAuthenticatedState(res.user, res.sessionExpiresAt);
  };

  const logout = async () => {
    try {
      await api.logout();
    } catch {
      // Ignore network errors during logout
    } finally {
      clearTokens();
      await webOfflineManager.clearSessionRecord().catch(() => {});
      setUser(null);
      setReauthEmail(null);
      setSessionError(null);
      setAuthStatus('unauthenticated');
      setSessionState('unauthenticated');
    }
  };

  const forgotPassword = async (email: string) => {
    return api.forgotPassword(email);
  };

  const resetPassword = async (email: string, pass: string, otp: string, confirmPassword?: string) => {
    await api.resetPassword({
      email,
      otp,
      newPassword: pass,
      confirmPassword: confirmPassword || pass
    });
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        sessionState,
        authStatus,
        sessionError,
        reauthEmail,
        isAuthenticated: sessionState === 'authenticated' && !!user,
        isLoading: sessionState === 'checking',
        isOfflineMode: authStatus === 'authenticated_offline',
        login,
        register,
        verifyEmail,
        resendOtp,
        requestInactivityOtp,
        verifyInactivityReauth,
        logout,
        forgotPassword,
        resetPassword,
        checkSession,
        revalidateSessionNow,
        recordActivity,
        refreshUser,
        handleSessionExpired,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within AuthProvider');
  return context;
};
