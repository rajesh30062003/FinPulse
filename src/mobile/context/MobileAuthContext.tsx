import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { IUser } from '../../types';
import {
  isRecoverableNetworkOrServerError,
  mobileApi,
  MobileApiError,
  type OtpDispatchResponse,
  type ReauthChallengeResponse,
  type RegisterResponse,
} from '../services/mobileApi';
import { mobileOfflineSession } from '../services/mobileOfflineSession';

export type MobileSessionState = 'checking' | 'authenticated' | 'unauthenticated';

export type MobileAuthStatus =
  | 'checking'
  | 'authenticated_online'
  | 'authenticated_offline'
  | 'revalidating'
  | 'auth_required'
  | 'session_expired'
  | 'inactivity_otp_required'
  | 'unauthenticated';

interface MobileAuthContextType {
  user: IUser | null;
  sessionState: MobileSessionState;
  authStatus: MobileAuthStatus;
  isAuthenticated: boolean;
  isLoading: boolean;
  isOfflineMode: boolean;
  hasRecoverableSession: boolean;
  sessionError: string | null;
  reauthEmail: string | null;
  login: (email: string, password: string) => Promise<void>;
  register: (
    name: string,
    email: string,
    password: string,
    confirmPassword?: string
  ) => Promise<RegisterResponse>;
  verifyEmail: (email: string, otp: string) => Promise<void>;
  resendOtp: (email: string) => Promise<OtpDispatchResponse>;
  requestInactivityOtp: (email: string, password: string) => Promise<ReauthChallengeResponse>;
  verifyInactivityReauth: (email: string, password: string, otp: string) => Promise<void>;
  logout: () => Promise<void>;
  forgotPassword: (email: string) => Promise<OtpDispatchResponse>;
  resetPassword: (email: string, otp: string, newPassword: string) => Promise<void>;
  checkSession: () => Promise<void>;
  revalidateSessionNow: () => Promise<boolean>;
  recordActivity: () => void;
  handleSessionExpired: (message?: string) => void;
  updateUserSessionProfile: (updated: IUser) => void;
}

const MobileAuthContext = createContext<MobileAuthContextType | undefined>(undefined);

const ACTIVITY_THROTTLE_MS = 30_000;

export const MobileAuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<IUser | null>(null);
  const [sessionState, setSessionState] = useState<MobileSessionState>('checking');
  const [authStatus, setAuthStatus] = useState<MobileAuthStatus>('checking');
  const [hasRecoverableSession, setHasRecoverableSession] = useState(false);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [reauthEmail, setReauthEmail] = useState<string | null>(null);
  const lastActivityTouchRef = useRef<number>(0);

  const lockForInactivityOtp = useCallback((email: string | null, message?: string) => {
    mobileApi.clearAccessTokenOnly();
    setUser(null);
    setHasRecoverableSession(false);
    setReauthEmail(email);
    setAuthStatus('inactivity_otp_required');
    setSessionError(
      message ||
        'Authentication required: inactive for more than 48 hours. Confirm your password and email verification code to continue.'
    );
    setSessionState('unauthenticated');
  }, []);

  const handleSessionExpired = useCallback((message?: string) => {
    mobileApi.clearSessionTokens().catch(() => {});
    mobileOfflineSession.clearSessionRecord().catch(() => {});
    setUser(null);
    setHasRecoverableSession(false);
    setReauthEmail(null);
    setAuthStatus('session_expired');
    setSessionError(message || 'Session expired. Please sign in again.');
    setSessionState('unauthenticated');
  }, []);

  const revalidateSessionNow = useCallback(async (): Promise<boolean> => {
    const { record, evaluation } = await mobileOfflineSession.evaluateStoredSession();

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
          ? 'Session expired. Your offline session window has ended.'
          : 'Authentication required. Saved session integrity check failed.'
      );
      return false;
    }

    const hasToken = await mobileApi.hasStoredRefreshToken();
    if (!hasToken) {
      handleSessionExpired('Session expired. Please sign in again.');
      return false;
    }

    setAuthStatus((prev) => (prev === 'authenticated_online' ? 'revalidating' : prev));

    try {
      const res = await mobileApi.restoreSession();
      await mobileOfflineSession.establishServerVerifiedSession({
        user: res.user,
        serverExpiresAt: res.sessionExpiresAt,
      });
      setUser(res.user);
      setHasRecoverableSession(false);
      setReauthEmail(null);
      setSessionError(null);
      setAuthStatus('authenticated_online');
      setSessionState('authenticated');
      return true;
    } catch (err) {
      if (isRecoverableNetworkOrServerError(err)) {
        // Keep local restored user active in offline mode; never kick to login on network error.
        if (record?.user) {
          setUser((prev) => prev ?? record.user);
          setSessionState('authenticated');
          setAuthStatus('authenticated_offline');
        }
        return false;
      }

      if (
        err instanceof MobileApiError &&
        (err.code === 'SESSION_EXPIRED' ||
          err.code === 'NO_REFRESH_TOKEN' ||
          err.code === 'ACCOUNT_LOCKED' ||
          err.code === 'ACCOUNT_SUSPENDED' ||
          err.status === 401 ||
          err.status === 403)
      ) {
        handleSessionExpired(err.message);
        return false;
      }

      return false;
    }
  }, [handleSessionExpired, lockForInactivityOtp]);

  const checkSession = useCallback(async () => {
    setSessionState('checking');
    setAuthStatus('checking');
    setSessionError(null);

    const [{ record, evaluation }, hasToken] = await Promise.all([
      mobileOfflineSession.evaluateStoredSession(),
      mobileApi.hasStoredRefreshToken(),
    ]);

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
          : 'Authentication required. Saved session could not be verified.'
      );
      return;
    }

    // Valid locally within 48h inactivity & within non-extendable server lease -> restore immediately!
    if (evaluation.valid && record && hasToken) {
      setUser(record.user);
      setHasRecoverableSession(false);
      setReauthEmail(null);
      setSessionError(null);
      setSessionState('authenticated');
      const navOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
      setAuthStatus(navOffline ? 'authenticated_offline' : 'revalidating');
      void revalidateSessionNow();
      return;
    }

    if (hasToken) {
      // Upgrade path from earlier app versions without a persisted session record: try refresh once
      try {
        const res = await mobileApi.restoreSession();
        await mobileOfflineSession.establishServerVerifiedSession({
          user: res.user,
          serverExpiresAt: res.sessionExpiresAt,
        });
        setUser(res.user);
        setHasRecoverableSession(false);
        setReauthEmail(null);
        setAuthStatus('authenticated_online');
        setSessionState('authenticated');
        return;
      } catch (err) {
        if (isRecoverableNetworkOrServerError(err)) {
          setUser(null);
          setHasRecoverableSession(true);
          setAuthStatus('auth_required');
          setSessionError(
            err instanceof Error
              ? err.message
              : 'Authentication required. Unable to verify saved session while offline.'
          );
          setSessionState('unauthenticated');
          return;
        }
        await mobileOfflineSession.clearSessionRecord().catch(() => {});
        setUser(null);
        setHasRecoverableSession(false);
        setAuthStatus('session_expired');
        setSessionError(err instanceof Error ? err.message : 'Session expired. Please sign in again.');
        setSessionState('unauthenticated');
        return;
      }
    }

    await mobileOfflineSession.clearSessionRecord().catch(() => {});
    setUser(null);
    setHasRecoverableSession(false);
    setReauthEmail(null);
    setAuthStatus('unauthenticated');
    setSessionState('unauthenticated');
  }, [handleSessionExpired, lockForInactivityOtp, revalidateSessionNow]);

  useEffect(() => {
    void checkSession();
  }, [checkSession]);

  const recordActivity = useCallback(() => {
    if (sessionState !== 'authenticated') return;
    const now = Date.now();
    if (now - lastActivityTouchRef.current < ACTIVITY_THROTTLE_MS) return;
    lastActivityTouchRef.current = now;

    void mobileOfflineSession.recordActivity().then((evaluation) => {
      if (!evaluation) return;
      if (evaluation.reason === 'inactivity_expired' || evaluation.reason === 'otp_reauth_required') {
        void mobileOfflineSession.loadSessionRecord().then((rec) => {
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
      document.addEventListener('resume', onResume as any);
    }

    const policyTimer = setInterval(() => {
      void mobileOfflineSession.evaluateStoredSession().then(({ record, evaluation }) => {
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
        document.removeEventListener('resume', onResume as any);
      }
    };
  }, [handleSessionExpired, lockForInactivityOtp, recordActivity, revalidateSessionNow, sessionState]);

  const establishAuthenticatedState = useCallback(async (userObj: IUser, serverExpiresAt?: string) => {
    await mobileOfflineSession.establishServerVerifiedSession({
      user: userObj,
      serverExpiresAt,
    });
    lastActivityTouchRef.current = Date.now();
    setUser(userObj);
    setHasRecoverableSession(false);
    setReauthEmail(null);
    setSessionError(null);
    setAuthStatus('authenticated_online');
    setSessionState('authenticated');
  }, []);

  const login = async (email: string, password: string) => {
    setSessionError(null);
    const res = await mobileApi.login({
      email: email.trim(),
      password,
    });
    await establishAuthenticatedState(res.user, res.sessionExpiresAt);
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
      await establishAuthenticatedState(res.user);
    }
    return res;
  };

  const verifyEmail = async (email: string, otp: string) => {
    setSessionError(null);
    const res = await mobileApi.verifyEmail({
      email: email.trim(),
      otp: otp.trim(),
    });
    await establishAuthenticatedState(res.user, res.sessionExpiresAt);
  };

  const resendOtp = async (email: string) => {
    return mobileApi.resendOtp(email.trim());
  };

  const requestInactivityOtp = async (email: string, password: string) => {
    return mobileApi.reauthChallenge({
      email: email.trim(),
      password,
    });
  };

  const verifyInactivityReauth = async (email: string, password: string, otp: string) => {
    setSessionError(null);
    const res = await mobileApi.reauthVerify({
      email: email.trim(),
      password,
      otp: otp.trim(),
    });
    await establishAuthenticatedState(res.user, res.sessionExpiresAt);
  };

  const logout = async () => {
    await mobileApi.logout();
    await mobileOfflineSession.clearSessionRecord().catch(() => {});
    setUser(null);
    setHasRecoverableSession(false);
    setReauthEmail(null);
    setSessionError(null);
    setAuthStatus('unauthenticated');
    setSessionState('unauthenticated');
  };

  const updateUserSessionProfile = useCallback((updated: IUser) => {
    setUser((prev) => {
      const merged = prev ? { ...prev, ...updated } : updated;
      void mobileOfflineSession.loadSessionRecord().then((rec) => {
        if (rec) {
          void mobileOfflineSession.establishServerVerifiedSession({
            user: merged,
            serverExpiresAt: new Date(rec.offlineLeaseExpiresAt).toISOString(),
          });
        }
      });
      return merged;
    });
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
        authStatus,
        isAuthenticated: sessionState === 'authenticated' && !!user,
        isLoading: sessionState === 'checking',
        isOfflineMode: authStatus === 'authenticated_offline',
        hasRecoverableSession,
        sessionError,
        reauthEmail,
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
