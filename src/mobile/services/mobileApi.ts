import type { IUser } from '../../types';
import { buildMobileApiUrl, resolveMobileApiBase } from './apiConfig';
import { RefreshTokenStore, secureRefreshTokenStore } from './secureTokenStorage';

export type MobileApiErrorCode =
  | 'NETWORK_ERROR'
  | 'SERVER_ERROR'
  | 'SESSION_EXPIRED'
  | 'NO_REFRESH_TOKEN'
  | 'INVALID_CREDENTIALS'
  | 'ACCOUNT_LOCKED'
  | 'ACCOUNT_SUSPENDED'
  | 'EMAIL_ALREADY_EXISTS'
  | 'API_ERROR';

export class MobileApiError extends Error {
  status: number;
  code: MobileApiErrorCode | string;
  data?: unknown;

  constructor(message: string, status: number, code: MobileApiErrorCode | string, data?: unknown) {
    super(message);
    this.name = 'MobileApiError';
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

export interface AuthSessionResponse {
  success: boolean;
  message?: string;
  accessToken: string;
  refreshToken: string;
  sessionExpiresAt?: string;
  user: IUser;
}

export interface ReauthChallengeResponse extends OtpDispatchResponse {
  requiresOtp?: boolean;
  emailMasked?: string;
}

export interface RegisterResponse {
  success: boolean;
  requiresVerification?: boolean;
  email?: string;
  emailMasked?: string;
  message?: string;
  expiresInSeconds?: number;
  cooldownSeconds?: number;
  accessToken?: string;
  refreshToken?: string;
  user?: IUser;
}

export interface OtpDispatchResponse {
  success: boolean;
  message: string;
  expiresInSeconds?: number;
  cooldownSeconds?: number;
}

export interface MobileApiClientDeps {
  fetchImpl?: typeof fetch;
  tokenStore?: RefreshTokenStore;
  getBaseUrl?: () => string;
}

const NON_REFRESHABLE_AUTH_ENDPOINTS = [
  '/auth/login',
  '/auth/register',
  '/auth/verify-email',
  '/auth/resend-otp',
  '/auth/refresh',
  '/auth/logout',
  '/auth/forgot-password',
  '/auth/reset-password',
  '/auth/reauth',
];

function isNonRefreshableAuthEndpoint(cleanEndpoint: string): boolean {
  return NON_REFRESHABLE_AUTH_ENDPOINTS.some((prefix) => cleanEndpoint.startsWith(prefix));
}

export function isRecoverableNetworkOrServerError(err: unknown): boolean {
  if (!(err instanceof MobileApiError)) {
    return err instanceof TypeError;
  }
  return err.code === 'NETWORK_ERROR' || err.code === 'SERVER_ERROR' || err.status >= 500 || err.status === 0;
}

export function createMobileApiClient(deps?: MobileApiClientDeps) {
  const fetchFn: typeof fetch = deps?.fetchImpl ?? ((input, init) => fetch(input, init));
  const tokenStore = deps?.tokenStore ?? secureRefreshTokenStore;
  const getBaseUrl = deps?.getBaseUrl ?? (() => resolveMobileApiBase());

  // Access token is kept strictly in memory.
  let inMemoryAccessToken: string | null = null;
  let inFlightRefresh: Promise<AuthSessionResponse> | null = null;

  function getAccessToken(): string | null {
    return inMemoryAccessToken;
  }

  async function clearSessionTokens(): Promise<void> {
    inMemoryAccessToken = null;
    await tokenStore.clearRefreshToken();
  }

  async function parseResponsePayload(res: Response, fullUrl: string): Promise<any> {
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      try {
        return await res.json();
      } catch {
        throw new MobileApiError(
          'Received malformed JSON from FinPulse server.',
          res.status || 502,
          res.status >= 500 ? 'SERVER_ERROR' : 'API_ERROR'
        );
      }
    }

    const text = (await res.text()).trim();
    if (text.startsWith('<')) {
      throw new MobileApiError(
        `FinPulse backend is temporarily unavailable or waking up (HTTP ${res.status}).`,
        res.status || 503,
        'SERVER_ERROR'
      );
    }

    try {
      return text ? JSON.parse(text) : {};
    } catch {
      return { message: text || `Unexpected response from ${fullUrl}` };
    }
  }

  async function rawFetchJson<T = any>(
    endpoint: string,
    options: RequestInit = {},
    extraHeaders: Record<string, string> = {}
  ): Promise<{ res: Response; data: T }> {
    const baseUrl = getBaseUrl();
    const fullUrl = buildMobileApiUrl(endpoint, baseUrl);

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...extraHeaders,
      ...((options.headers as Record<string, string>) || {}),
    };

    let res: Response;
    try {
      res = await fetchFn(fullUrl, {
        ...options,
        credentials: 'omit',
        headers,
      });
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        throw err;
      }
      throw new MobileApiError(
        'Cannot reach FinPulse backend. Check your internet connection or wait briefly if the server is waking up.',
        0,
        'NETWORK_ERROR'
      );
    }

    const data = await parseResponsePayload(res, fullUrl);
    return { res, data };
  }

  async function executeRefresh(): Promise<AuthSessionResponse> {
    const storedRefreshToken = await tokenStore.getRefreshToken();
    if (!storedRefreshToken) {
      inMemoryAccessToken = null;
      throw new MobileApiError('No stored session found.', 401, 'NO_REFRESH_TOKEN');
    }

    const { res, data } = await rawFetchJson<AuthSessionResponse & { error?: string; code?: string }>(
      '/auth/refresh',
      {
        method: 'POST',
        body: JSON.stringify({ refreshToken: storedRefreshToken }),
      },
      {
        'x-refresh-token': storedRefreshToken,
      }
    );

    if (!res.ok) {
      const status = res.status;
      // Only wipe stored credentials when the server explicitly rejects/revokes the refresh token.
      if (status === 401 || status === 403) {
        await clearSessionTokens();
        throw new MobileApiError(
          data?.error || 'Your session has expired. Please sign in again.',
          status,
          'SESSION_EXPIRED',
          data
        );
      }

      throw new MobileApiError(
        data?.error || `Server error while refreshing session (${status}).`,
        status,
        'SERVER_ERROR',
        data
      );
    }

    if (!data?.accessToken || !data?.refreshToken || !data?.user) {
      throw new MobileApiError(
        'Incomplete session payload returned by refresh endpoint.',
        502,
        'SERVER_ERROR',
        data
      );
    }

    inMemoryAccessToken = data.accessToken;
    await tokenStore.setRefreshToken(data.refreshToken);
    return data;
  }

  async function refreshSession(): Promise<AuthSessionResponse> {
    if (!inFlightRefresh) {
      inFlightRefresh = executeRefresh().finally(() => {
        inFlightRefresh = null;
      });
    }
    return inFlightRefresh;
  }

  async function request<T = any>(
    endpoint: string,
    options: RequestInit = {},
    isRetry = false
  ): Promise<T> {
    const cleanEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
    const authHeader: Record<string, string> = inMemoryAccessToken
      ? { Authorization: `Bearer ${inMemoryAccessToken}` }
      : {};

    const { res, data } = await rawFetchJson<any>(cleanEndpoint, options, authHeader);

    if (
      res.status === 401 &&
      !isRetry &&
      !isNonRefreshableAuthEndpoint(cleanEndpoint)
    ) {
      await refreshSession();
      return request<T>(cleanEndpoint, options, true);
    }

    if (!res.ok) {
      const errorMsg = data?.error || data?.message || `Request failed (HTTP ${res.status})`;
      const code =
        data?.code ||
        (res.status >= 500 ? 'SERVER_ERROR' : res.status === 401 ? 'INVALID_CREDENTIALS' : 'API_ERROR');
      throw new MobileApiError(errorMsg, res.status, code, data);
    }

    return data as T;
  }

  async function login(payload: { email: string; password: string }): Promise<AuthSessionResponse> {
    const data = await request<AuthSessionResponse>('/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    });

    if (!data?.accessToken || !data?.refreshToken || !data?.user) {
      throw new MobileApiError('Login response missing required session tokens.', 502, 'SERVER_ERROR', data);
    }

    inMemoryAccessToken = data.accessToken;
    await tokenStore.setRefreshToken(data.refreshToken);
    return data;
  }

  async function register(payload: {
    name: string;
    email: string;
    password: string;
    confirmPassword?: string;
  }): Promise<RegisterResponse> {
    const data = await request<RegisterResponse>('/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    });

    if (data?.requiresVerification) {
      return data;
    }

    if (!data?.accessToken || !data?.refreshToken || !data?.user) {
      throw new MobileApiError('Registration response missing required verification or session payload.', 502, 'SERVER_ERROR', data);
    }

    inMemoryAccessToken = data.accessToken;
    await tokenStore.setRefreshToken(data.refreshToken);
    return data;
  }

  async function verifyEmail(payload: { email: string; otp: string }): Promise<AuthSessionResponse> {
    const data = await request<AuthSessionResponse>('/auth/verify-email', {
      method: 'POST',
      body: JSON.stringify(payload),
    });

    if (!data?.accessToken || !data?.refreshToken || !data?.user) {
      throw new MobileApiError('Verification response missing required session tokens.', 502, 'SERVER_ERROR', data);
    }

    inMemoryAccessToken = data.accessToken;
    await tokenStore.setRefreshToken(data.refreshToken);
    return data;
  }

  async function resendOtp(email: string): Promise<OtpDispatchResponse> {
    return request<OtpDispatchResponse>('/auth/resend-otp', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
  }

  async function restoreSession(): Promise<AuthSessionResponse> {
    return refreshSession();
  }

  async function getMe(): Promise<IUser> {
    return request<IUser>('/auth/me');
  }

  async function logout(): Promise<void> {
    let storedRefreshToken: string | null = null;
    try {
      storedRefreshToken = await tokenStore.getRefreshToken();
    } catch {
      storedRefreshToken = null;
    }

    try {
      if (storedRefreshToken) {
        await rawFetchJson(
          '/auth/logout',
          {
            method: 'POST',
            body: JSON.stringify({ refreshToken: storedRefreshToken }),
          },
          {
            'x-refresh-token': storedRefreshToken,
          }
        );
      }
    } catch {
      // Always complete local logout even when offline.
    } finally {
      await clearSessionTokens();
    }
  }

  async function forgotPassword(email: string): Promise<OtpDispatchResponse> {
    return request('/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
  }

  async function resetPassword(payload: {
    email: string;
    otp: string;
    newPassword: string;
  }): Promise<{ success: boolean; message: string }> {
    return request('/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  function clearAccessTokenOnly(): void {
    inMemoryAccessToken = null;
  }

  async function reauthChallenge(payload: {
    email: string;
    password: string;
  }): Promise<ReauthChallengeResponse> {
    return request<ReauthChallengeResponse>('/auth/reauth/challenge', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async function reauthVerify(payload: {
    email: string;
    password: string;
    otp: string;
  }): Promise<AuthSessionResponse> {
    const data = await request<AuthSessionResponse>('/auth/reauth/verify', {
      method: 'POST',
      body: JSON.stringify(payload),
    });

    if (!data?.accessToken || !data?.refreshToken || !data?.user) {
      throw new MobileApiError(
        'Re-verification response missing required session tokens.',
        502,
        'SERVER_ERROR',
        data
      );
    }

    inMemoryAccessToken = data.accessToken;
    await tokenStore.setRefreshToken(data.refreshToken);
    return data;
  }

  async function checkHealth(timeoutMs: number = 5000): Promise<boolean> {
    const baseUrl = getBaseUrl();
    const fullUrl = buildMobileApiUrl('/health', baseUrl);
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const res = await fetchFn(fullUrl, {
        method: 'GET',
        credentials: 'omit',
        headers: { Accept: 'application/json' },
        ...(controller ? { signal: controller.signal } : {}),
      });
      return res.ok;
    } catch {
      return false;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function hasStoredRefreshToken(): Promise<boolean> {
    try {
      const token = await tokenStore.getRefreshToken();
      return Boolean(token);
    } catch {
      return false;
    }
  }

  return {
    getBaseUrl,
    getAccessToken,
    clearAccessTokenOnly,
    hasStoredRefreshToken,
    login,
    register,
    verifyEmail,
    resendOtp,
    reauthChallenge,
    reauthVerify,
    checkHealth,
    refreshSession,
    restoreSession,
    getMe,
    logout,
    forgotPassword,
    resetPassword,
    request,
    clearSessionTokens,
  };
}

export const mobileApi = createMobileApiClient();
