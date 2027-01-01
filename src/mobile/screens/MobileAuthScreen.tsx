import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Mail,
  RefreshCw,
  ShieldCheck,
  User,
  WifiOff,
} from 'lucide-react';
import { useMobileAuth } from '../context/MobileAuthContext';
import { BrandMark } from '../../components/BrandMark';
import { resolveMobileApiBase } from '../services/apiConfig';
import { MobileApiError } from '../services/mobileApi';
import { secureRefreshTokenStore } from '../services/secureTokenStorage';
import {
  validateForgotPasswordEmail,
  validateLoginForm,
  validateOtpCode,
  validateRegisterForm,
  validateResetPasswordForm,
} from '../services/authValidation';

type AuthTab = 'login' | 'register' | 'verify' | 'forgot' | 'reset' | 'reauth';

export const MobileAuthScreen: React.FC = () => {
  const {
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
    hasRecoverableSession,
    authStatus,
    reauthEmail,
    sessionError,
  } = useMobileAuth();

  const [tab, setTab] = useState<AuthTab>(
    authStatus === 'inactivity_otp_required' ? 'reauth' : 'login'
  );
  const [name, setName] = useState('');
  const [email, setEmail] = useState(reauthEmail || '');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [otp, setOtp] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [reauthOtpSent, setReauthOtpSent] = useState(false);

  const [otpCooldown, setOtpCooldown] = useState(0);
  const [otpExpiresIn, setOtpExpiresIn] = useState(0);
  const [resending, setResending] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    if (authStatus === 'inactivity_otp_required') {
      setTab('reauth');
      if (reauthEmail) setEmail(reauthEmail);
    }
  }, [authStatus, reauthEmail]);

  useEffect(() => {
    if (otpCooldown <= 0 && otpExpiresIn <= 0) return;
    const timer = setInterval(() => {
      setOtpCooldown((prev) => (prev > 0 ? prev - 1 : 0));
      setOtpExpiresIn((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [otpCooldown > 0, otpExpiresIn > 0]);

  const formatMmSs = (secs: number) => {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  };

  const apiBase = resolveMobileApiBase();
  const isHardwareBacked = secureRefreshTokenStore.isHardwareBackedPlatform();

  const switchTab = (next: AuthTab) => {
    setTab(next);
    setError(null);
    setSuccess(null);
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    setSuccess(null);

    const validationError = validateLoginForm(email, password);
    if (validationError) {
      setError(validationError);
      return;
    }

    try {
      setSubmitting(true);
      await login(email, password);
    } catch (err) {
      if (err instanceof MobileApiError) {
        if (err.code === 'EMAIL_NOT_VERIFIED') {
          setOtp('');
          setOtpCooldown(0);
          setOtpExpiresIn(0);
          setTab('verify');
          setError(err.message);
          return;
        }
        setError(err.message);
      } else {
        setError(err instanceof Error ? err.message : 'Unable to sign in right now.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    setSuccess(null);

    const validationError = validateRegisterForm(name, email, password, confirmPassword);
    if (validationError) {
      setError(validationError);
      return;
    }

    try {
      setSubmitting(true);
      const res = await register(name, email, password, confirmPassword);
      if (res?.requiresVerification) {
        setOtp('');
        setOtpCooldown(res.cooldownSeconds ?? 60);
        setOtpExpiresIn(res.expiresInSeconds ?? 300);
        setSuccess(res.message || 'Verification code sent to your email.');
        setTab('verify');
      }
    } catch (err) {
      if (err instanceof MobileApiError) {
        const retrySecs = Number((err.data as any)?.retryAfterSeconds);
        if (err.code === 'RESEND_COOLDOWN' && retrySecs > 0) {
          setOtpCooldown(retrySecs);
          setTab('verify');
        }
        setError(err.message);
      } else {
        setError(err instanceof Error ? err.message : 'Account registration failed.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    setSuccess(null);

    const validationError = validateOtpCode(otp);
    if (validationError) {
      setError(validationError);
      return;
    }

    try {
      setSubmitting(true);
      await verifyEmail(email, otp);
    } catch (err) {
      if (err instanceof MobileApiError) {
        setError(err.message);
      } else {
        setError(err instanceof Error ? err.message : 'Email verification failed.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleResendOtp = async () => {
    if (resending || otpCooldown > 0) return;
    setError(null);
    setSuccess(null);
    try {
      setResending(true);
      const res = await resendOtp(email);
      setOtpCooldown(res.cooldownSeconds ?? 60);
      setOtpExpiresIn(res.expiresInSeconds ?? 300);
      setOtp('');
      setSuccess(res.message || 'A fresh 6-digit verification code has been sent.');
    } catch (err) {
      if (err instanceof MobileApiError) {
        const retrySecs = Number((err.data as any)?.retryAfterSeconds);
        if (err.code === 'RESEND_COOLDOWN' && retrySecs > 0) {
          setOtpCooldown(retrySecs);
        }
        setError(err.message);
      } else {
        setError(err instanceof Error ? err.message : 'Could not resend verification code.');
      }
    } finally {
      setResending(false);
    }
  };

  const handleForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    setSuccess(null);

    const validationError = validateForgotPasswordEmail(email);
    if (validationError) {
      setError(validationError);
      return;
    }

    try {
      setSubmitting(true);
      const res = await forgotPassword(email);
      setSuccess(res.message || 'Recovery code sent to your email.');
      setOtpCooldown(res.cooldownSeconds ?? 60);
      setOtpExpiresIn(res.expiresInSeconds ?? 300);
      setOtp('');
      setTab('reset');
    } catch (err) {
      if (err instanceof MobileApiError) {
        const retrySecs = Number((err.data as any)?.retryAfterSeconds);
        if (err.code === 'RESEND_COOLDOWN' && retrySecs > 0) {
          setOtpCooldown(retrySecs);
          setTab('reset');
        }
        setError(err.message);
      } else {
        setError(err instanceof Error ? err.message : 'Could not dispatch recovery code.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleResendResetOtp = async () => {
    if (resending || otpCooldown > 0) return;
    setError(null);
    setSuccess(null);
    try {
      setResending(true);
      const res = await forgotPassword(email);
      setOtpCooldown(res.cooldownSeconds ?? 60);
      setOtpExpiresIn(res.expiresInSeconds ?? 300);
      setOtp('');
      setSuccess(res.message || 'New recovery code sent to your email.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not resend recovery code.');
    } finally {
      setResending(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    setSuccess(null);

    const validationError = validateResetPasswordForm(otp, newPassword, confirmNewPassword);
    if (validationError) {
      setError(validationError);
      return;
    }

    try {
      setSubmitting(true);
      await resetPassword(email, otp, newPassword);
      setPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
      setSuccess('Password updated. Sign in with your new password.');
      setTab('login');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Password reset failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRequestInactivityOtp = async () => {
    if (submitting || resending) return;
    setError(null);
    setSuccess(null);

    const validationError = validateLoginForm(email, password);
    if (validationError) {
      setError(validationError);
      return;
    }

    try {
      setResending(true);
      const res = await requestInactivityOtp(email, password);
      setReauthOtpSent(true);
      setOtp('');
      setOtpCooldown(res.cooldownSeconds ?? 60);
      setOtpExpiresIn(res.expiresInSeconds ?? 600);
      setSuccess(res.message || 'Verification code sent to your email.');
    } catch (err) {
      if (err instanceof MobileApiError) {
        const retrySecs = Number((err.data as any)?.retryAfterSeconds);
        if (err.code === 'RESEND_COOLDOWN' && retrySecs > 0) {
          setOtpCooldown(retrySecs);
          setReauthOtpSent(true);
        }
        setError(err.message);
      } else {
        setError(err instanceof Error ? err.message : 'Unable to send verification code.');
      }
    } finally {
      setResending(false);
    }
  };

  const handleVerifyInactivityReauth = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    setSuccess(null);

    if (!reauthOtpSent && !otp.trim()) {
      await handleRequestInactivityOtp();
      return;
    }

    const passErr = validateLoginForm(email, password);
    if (passErr) {
      setError(passErr);
      return;
    }
    const otpErr = validateOtpCode(otp);
    if (otpErr) {
      setError(otpErr);
      return;
    }

    try {
      setSubmitting(true);
      await verifyInactivityReauth(email, password, otp);
    } catch (err) {
      if (err instanceof MobileApiError) {
        setError(err.message);
      } else {
        setError(err instanceof Error ? err.message : 'Re-verification failed.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const activeError = error || sessionError;

  return (
    <div className="min-h-screen bg-[#090D16] text-slate-100 flex flex-col justify-between px-4 py-6 mobile-safe-top mobile-safe-bottom">
      <div className="w-full max-w-md mx-auto space-y-6">
        {/* Brand Header */}
        <div className="flex items-center gap-3 pt-2">
          <BrandMark size="lg" priority className="shadow-lg shadow-indigo-950/70" />
          <div>
            <div className="flex items-center gap-2">
              <h1 className="font-display font-extrabold text-xl text-white tracking-tight">FinPulse</h1>
              <span className="px-2 py-0.5 rounded-full bg-indigo-500/15 border border-indigo-400/25 text-[10px] font-semibold text-indigo-300">
                Android
              </span>
            </div>
            <p className="text-xs text-slate-400">Sign in with your existing FinPulse account</p>
          </div>
        </div>

        {/* Recoverable Offline / Cold-Start Session Banner */}
        {hasRecoverableSession && (
          <div className="rounded-3xl bg-amber-950/35 border border-amber-500/30 p-4 space-y-3">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-xl bg-amber-500/15 text-amber-400 flex items-center justify-center shrink-0">
                <WifiOff className="w-4 h-4" />
              </div>
              <div className="space-y-1">
                <h2 className="font-display font-bold text-xs text-amber-200">
                  {authStatus === 'session_expired' ? 'Session expired' : 'Authentication required'}
                </h2>
                <p className="text-[11px] text-amber-200/80 leading-relaxed">
                  Your saved device credentials are intact, but server verification could not be completed while offline. Retry when connected or sign in again.
                </p>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => checkSession()}
                className="py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Retry Connection</span>
              </button>
              <button
                type="button"
                onClick={() => logout()}
                className="py-2.5 rounded-xl bg-slate-900 border border-slate-700 text-slate-200 font-medium text-xs cursor-pointer"
              >
                Switch Account
              </button>
            </div>
          </div>
        )}

        {/* Auth Card */}
        <div className="rounded-3xl bg-[#111827]/95 border border-slate-800/90 p-5 shadow-2xl space-y-5">
          {(tab === 'login' || tab === 'register') && (
            <div className="grid grid-cols-2 p-1 rounded-2xl bg-slate-950 border border-slate-800/80">
              <button
                type="button"
                onClick={() => switchTab('login')}
                className={`py-2.5 rounded-xl text-xs font-semibold transition-all cursor-pointer ${
                  tab === 'login'
                    ? 'bg-indigo-600 text-white shadow-md'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Sign In
              </button>
              <button
                type="button"
                onClick={() => switchTab('register')}
                className={`py-2.5 rounded-xl text-xs font-semibold transition-all cursor-pointer ${
                  tab === 'register'
                    ? 'bg-indigo-600 text-white shadow-md'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Create Account
              </button>
            </div>
          )}

          {activeError && (
            <div
              role="alert"
              className="rounded-2xl bg-rose-950/60 border border-rose-500/30 p-3.5 flex items-start gap-2.5 text-xs text-rose-200"
            >
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span className="leading-relaxed">{activeError}</span>
            </div>
          )}

          {success && (
            <div className="rounded-2xl bg-emerald-950/60 border border-emerald-500/30 p-3.5 flex items-start gap-2.5 text-xs text-emerald-200">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              <span className="leading-relaxed">{success}</span>
            </div>
          )}

          {tab === 'login' && (
            <form onSubmit={handleLogin} className="space-y-4" noValidate>
              <div>
                <label htmlFor="mobile-login-email" className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Email Address
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    id="mobile-login-email"
                    type="email"
                    autoComplete="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    className="w-full pl-10 pr-4 py-3 rounded-2xl bg-slate-950 border border-slate-800 text-sm text-white placeholder-slate-500 focus:outline-hidden focus:border-indigo-500"
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label htmlFor="mobile-login-password" className="text-xs font-semibold text-slate-300">
                    Password
                  </label>
                  <button
                    type="button"
                    onClick={() => switchTab('forgot')}
                    className="text-[11px] font-medium text-indigo-400 hover:underline cursor-pointer"
                  >
                    Forgot password?
                  </button>
                </div>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    id="mobile-login-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full pl-10 pr-11 py-3 rounded-2xl bg-slate-950 border border-slate-800 text-sm text-white placeholder-slate-500 focus:outline-hidden focus:border-indigo-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-3 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-white cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full py-3.5 rounded-2xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white font-semibold text-sm flex items-center justify-center gap-2 shadow-lg shadow-indigo-950/60 transition-all cursor-pointer"
              >
                {submitting ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    <span>Signing In...</span>
                  </>
                ) : (
                  <>
                    <span>Sign In</span>
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>
            </form>
          )}

          {tab === 'register' && (
            <form onSubmit={handleRegister} className="space-y-3.5" noValidate>
              <div>
                <label htmlFor="mobile-reg-name" className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Full Name
                </label>
                <div className="relative">
                  <User className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    id="mobile-reg-name"
                    type="text"
                    autoComplete="name"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Your full name"
                    className="w-full pl-10 pr-4 py-3 rounded-2xl bg-slate-950 border border-slate-800 text-sm text-white placeholder-slate-500 focus:outline-hidden focus:border-indigo-500"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="mobile-reg-email" className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Email Address
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    id="mobile-reg-email"
                    type="email"
                    autoComplete="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    className="w-full pl-10 pr-4 py-3 rounded-2xl bg-slate-950 border border-slate-800 text-sm text-white placeholder-slate-500 focus:outline-hidden focus:border-indigo-500"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="mobile-reg-password" className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Password (min 6 characters)
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    id="mobile-reg-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    required
                    minLength={6}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full pl-10 pr-11 py-3 rounded-2xl bg-slate-950 border border-slate-800 text-sm text-white placeholder-slate-500 focus:outline-hidden focus:border-indigo-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-3 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-white cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label htmlFor="mobile-reg-confirm" className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Confirm Password
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    id="mobile-reg-confirm"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    required
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full pl-10 pr-4 py-3 rounded-2xl bg-slate-950 border border-slate-800 text-sm text-white placeholder-slate-500 focus:outline-hidden focus:border-indigo-500"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full py-3.5 rounded-2xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white font-semibold text-sm flex items-center justify-center gap-2 shadow-lg shadow-indigo-950/60 transition-all cursor-pointer mt-1"
              >
                {submitting ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    <span>Creating Account...</span>
                  </>
                ) : (
                  <>
                    <span>Create FinPulse Account</span>
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>
            </form>
          )}

          {tab === 'verify' && (
            <form onSubmit={handleVerifyEmail} className="space-y-4" noValidate>
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="font-display font-bold text-base text-white">Verify Your Email</h2>
                  {otpExpiresIn > 0 && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-300 font-mono text-[10px] font-semibold">
                      <Clock className="w-3 h-3" />
                      {formatMmSs(otpExpiresIn)}
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Enter the 6-digit verification code sent to{' '}
                  <span className="font-mono text-slate-200">{email}</span>.
                </p>
              </div>

              <div>
                <label htmlFor="mobile-verify-otp" className="block text-xs font-semibold text-slate-300 mb-1.5">
                  6-Digit Verification Code
                </label>
                <div className="relative">
                  <KeyRound className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    id="mobile-verify-otp"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    required
                    value={otp}
                    onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))}
                    placeholder="••••••"
                    className="w-full pl-10 pr-4 py-3.5 rounded-2xl bg-slate-950 border border-slate-800 text-lg font-mono tracking-[0.4em] text-center text-white focus:outline-hidden focus:border-indigo-500"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full py-3.5 rounded-2xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white font-semibold text-sm flex items-center justify-center gap-2 shadow-lg shadow-indigo-950/60 transition-all cursor-pointer"
              >
                {submitting ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    <span>Verifying Code...</span>
                  </>
                ) : (
                  <>
                    <span>Verify &amp; Activate Account</span>
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>

              <div className="flex items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  disabled={resending || otpCooldown > 0}
                  onClick={() => void handleResendOtp()}
                  className="text-xs font-semibold text-indigo-400 hover:text-indigo-300 disabled:text-slate-500 disabled:cursor-not-allowed cursor-pointer"
                >
                  {resending
                    ? 'Sending new code...'
                    : otpCooldown > 0
                    ? `Resend code in ${otpCooldown}s`
                    : 'Resend verification code'}
                </button>
                <button
                  type="button"
                  onClick={() => switchTab('register')}
                  className="text-xs text-slate-400 hover:text-white cursor-pointer"
                >
                  Change email
                </button>
              </div>
            </form>
          )}

          {tab === 'forgot' && (
            <form onSubmit={handleForgotPassword} className="space-y-4" noValidate>
              <div>
                <h2 className="font-display font-bold text-base text-white">Reset Password</h2>
                <p className="text-xs text-slate-400 mt-1">
                  Enter your FinPulse email to receive a 6-digit recovery code.
                </p>
              </div>
              <div className="relative">
                <Mail className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="w-full pl-10 pr-4 py-3 rounded-2xl bg-slate-950 border border-slate-800 text-sm text-white placeholder-slate-500 focus:outline-hidden focus:border-indigo-500"
                />
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="w-full py-3.5 rounded-2xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white font-semibold text-sm flex items-center justify-center gap-2 cursor-pointer"
              >
                {submitting ? 'Sending Code...' : 'Send Recovery Code'}
              </button>
              <button
                type="button"
                onClick={() => switchTab('login')}
                className="w-full py-2 text-xs text-slate-400 hover:text-white cursor-pointer"
              >
                Back to Sign In
              </button>
            </form>
          )}

          {tab === 'reset' && (
            <form onSubmit={handleResetPassword} className="space-y-3.5" noValidate>
              <div>
                <h2 className="font-display font-bold text-base text-white">Enter Recovery Code</h2>
                <p className="text-xs text-slate-400 mt-1">Sent to {email}</p>
              </div>
              <div className="relative">
                <KeyRound className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  required
                  value={otp}
                  onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))}
                  placeholder="6-digit code"
                  className="w-full pl-10 pr-4 py-3 rounded-2xl bg-slate-950 border border-slate-800 text-sm font-mono tracking-widest text-white focus:outline-hidden focus:border-indigo-500"
                />
              </div>
              <input
                type="password"
                required
                minLength={6}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="New password (min 6 chars)"
                className="w-full px-4 py-3 rounded-2xl bg-slate-950 border border-slate-800 text-sm text-white placeholder-slate-500 focus:outline-hidden focus:border-indigo-500"
              />
              <input
                type="password"
                required
                value={confirmNewPassword}
                onChange={(e) => setConfirmNewPassword(e.target.value)}
                placeholder="Confirm new password"
                className="w-full px-4 py-3 rounded-2xl bg-slate-950 border border-slate-800 text-sm text-white placeholder-slate-500 focus:outline-hidden focus:border-indigo-500"
              />
              <button
                type="submit"
                disabled={submitting}
                className="w-full py-3.5 rounded-2xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white font-semibold text-sm cursor-pointer"
              >
                {submitting ? 'Updating Password...' : 'Update Password'}
              </button>
              <div className="flex items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  disabled={resending || otpCooldown > 0}
                  onClick={() => void handleResendResetOtp()}
                  className="text-xs font-semibold text-indigo-400 hover:text-indigo-300 disabled:text-slate-500 disabled:cursor-not-allowed cursor-pointer"
                >
                  {resending
                    ? 'Sending...'
                    : otpCooldown > 0
                    ? `Resend in ${otpCooldown}s`
                    : 'Resend recovery code'}
                </button>
                <button
                  type="button"
                  onClick={() => switchTab('login')}
                  className="text-xs text-slate-400 hover:text-white cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </form>
          )}

          {tab === 'reauth' && (
            <form onSubmit={handleVerifyInactivityReauth} className="space-y-4" noValidate>
              <div>
                <h2 className="font-display font-bold text-base text-white">Authentication required</h2>
                <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                  Your session was inactive for more than 48 hours. Confirm your password and verify with a 6-digit email code to unlock your account.
                </p>
              </div>

              <div>
                <label htmlFor="mobile-reauth-email" className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Email Address
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    id="mobile-reauth-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    className="w-full pl-10 pr-4 py-3 rounded-2xl bg-slate-950 border border-slate-800 text-sm text-white placeholder-slate-500 focus:outline-hidden focus:border-indigo-500"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="mobile-reauth-password" className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Password
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    id="mobile-reauth-password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter your password"
                    className="w-full pl-10 pr-11 py-3 rounded-2xl bg-slate-950 border border-slate-800 text-sm text-white placeholder-slate-500 focus:outline-hidden focus:border-indigo-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {reauthOtpSent && (
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label htmlFor="mobile-reauth-otp" className="text-xs font-semibold text-slate-300">
                      6-Digit Email Verification Code
                    </label>
                    {otpExpiresIn > 0 && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-mono text-indigo-300">
                        <Clock className="w-3 h-3" />
                        {formatMmSs(otpExpiresIn)}
                      </span>
                    )}
                  </div>
                  <div className="relative">
                    <KeyRound className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      id="mobile-reauth-otp"
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      value={otp}
                      onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))}
                      placeholder="123456"
                      className="w-full pl-10 pr-4 py-3 rounded-2xl bg-slate-950 border border-slate-800 text-base font-mono tracking-[0.35em] text-white placeholder-slate-500 focus:outline-hidden focus:border-indigo-500"
                    />
                  </div>
                </div>
              )}

              {!reauthOtpSent ? (
                <button
                  type="button"
                  disabled={resending}
                  onClick={() => void handleRequestInactivityOtp()}
                  className="w-full py-3.5 rounded-2xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white font-semibold text-sm flex items-center justify-center gap-2 cursor-pointer"
                >
                  {resending ? 'Sending Verification Code...' : 'Verify Password & Send Email OTP'}
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full py-3.5 rounded-2xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white font-semibold text-sm flex items-center justify-center gap-2 cursor-pointer"
                >
                  {submitting ? 'Unlocking Session...' : 'Verify OTP & Unlock FinPulse'}
                </button>
              )}

              <div className="flex items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  disabled={resending || otpCooldown > 0}
                  onClick={() => void handleRequestInactivityOtp()}
                  className="text-xs font-semibold text-indigo-400 hover:text-indigo-300 disabled:text-slate-500 disabled:cursor-not-allowed cursor-pointer"
                >
                  {resending
                    ? 'Sending...'
                    : otpCooldown > 0
                    ? `Resend OTP in ${otpCooldown}s`
                    : 'Resend email OTP'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void logout();
                    switchTab('login');
                  }}
                  className="text-xs text-slate-400 hover:text-white cursor-pointer"
                >
                  Sign in manually
                </button>
              </div>
            </form>
          )}
        </div>
      </div>

      {/* Security & Endpoint Footer */}
      <footer className="w-full max-w-md mx-auto pt-6 space-y-2 text-center">
        <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-slate-900 border border-slate-800 text-[11px] text-slate-400">
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
          <span>{isHardwareBacked ? 'Android Keystore Session Storage' : 'In-Memory Browser Preview'}</span>
        </div>
        <p className="text-[10px] font-mono text-slate-500 break-all">{apiBase}</p>
      </footer>
    </div>
  );
};
