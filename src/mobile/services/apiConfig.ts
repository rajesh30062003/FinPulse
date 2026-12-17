export const DEFAULT_MOBILE_BACKEND_URL = 'https://finpulse-6xl1.onrender.com';

/**
 * Normalizes an explicit HTTP(S) API URL so it ends with `/api` exactly once.
 * Rejects relative paths (e.g. `/api`) because Capacitor Android serves the bundle
 * from `https://localhost`, where relative `/api` would hit the local WebView instead of Render.
 */
export function normalizeMobileApiBase(rawUrl?: string | null): string {
  const candidate = (rawUrl ?? '').trim();
  if (!candidate) {
    throw new Error('Mobile API base URL is not configured.');
  }

  const stripped = candidate.replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(stripped)) {
    throw new Error(
      `Mobile API URL must be an absolute http(s) URL, received "${candidate}". Relative "/api" paths are prohibited on Android.`
    );
  }

  if (/\/api$/i.test(stripped)) {
    return stripped;
  }
  return `${stripped}/api`;
}

/**
 * Resolves the active API base URL for the dedicated mobile build.
 * Uses `VITE_API_URL` from `.env.mobile` (falling back to the confirmed Render URL),
 * and never alters the website's `src/services/api.ts` configuration.
 */
export function resolveMobileApiBase(envApiUrl?: string): string {
  const fromEnv =
    envApiUrl !== undefined
      ? envApiUrl
      : ((import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_API_URL ?? '');

  const raw = fromEnv.trim() || DEFAULT_MOBILE_BACKEND_URL;
  return normalizeMobileApiBase(raw);
}

/**
 * Joins a normalized mobile API base URL and an endpoint path cleanly.
 */
export function buildMobileApiUrl(endpoint: string, baseUrl?: string): string {
  const base = baseUrl ? normalizeMobileApiBase(baseUrl) : resolveMobileApiBase();
  const cleanEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const withoutDuplicateApi = cleanEndpoint.replace(/^\/api(?=\/|$)/i, '') || '/';
  return `${base}${withoutDuplicateApi === '/' ? '' : withoutDuplicateApi}`;
}
