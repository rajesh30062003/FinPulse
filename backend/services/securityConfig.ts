import type { Request, Response, NextFunction } from 'express';
import { sanitizeApplicationLog } from './cryptoService.js';

const INSECURE_PLACEHOLDER_SECRETS = new Set([
  'finpulse_jwt_secret_dev_2026',
  'finpulse_super_secure_jwt_secret_key_2026_xyz',
  'replace-with-random-64-char-secret-in-production',
  'changeme',
  'secret',
  'jwt_secret',
]);

const PRODUCTION_WEB_ORIGINS = [
  'https://fin-pulse-bay.vercel.app',
];

const CAPACITOR_NATIVE_ORIGINS = [
  'https://localhost',
  'capacitor://localhost',
  'ionic://localhost',
];

const DEV_LOCAL_ORIGINS = [
  'http://localhost',
  'http://localhost:3000',
  'http://localhost:4173',
  'http://localhost:5173',
  'http://127.0.0.1:3000',
  'http://127.0.0.1:4173',
  'http://127.0.0.1:5173',
];

export const DEV_FALLBACK_JWT_SECRET = 'finpulse_jwt_secret_dev_2026';

export function resolveJwtSecrets(env: NodeJS.ProcessEnv = process.env): {
  jwtSecret: string;
  jwtRefreshSecret: string;
  usingDevFallback: boolean;
} {
  const isProduction = (env.NODE_ENV || '').trim().toLowerCase() === 'production';
  const rawJwt = (env.JWT_SECRET || '').trim();
  const rawRefresh = (env.JWT_REFRESH_SECRET || '').trim();

  if (isProduction) {
    if (
      !rawJwt ||
      rawJwt.length < 32 ||
      INSECURE_PLACEHOLDER_SECRETS.has(rawJwt)
    ) {
      throw new Error(
        'FATAL SECURITY CONFIG: JWT_SECRET must be configured with a random secret (>= 32 chars) in production.'
      );
    }
    if (
      !rawRefresh ||
      rawRefresh.length < 32 ||
      INSECURE_PLACEHOLDER_SECRETS.has(rawRefresh) ||
      rawRefresh === rawJwt
    ) {
      throw new Error(
        'FATAL SECURITY CONFIG: JWT_REFRESH_SECRET must be configured with a distinct random secret (>= 32 chars) in production.'
      );
    }
    return {
      jwtSecret: rawJwt,
      jwtRefreshSecret: rawRefresh,
      usingDevFallback: false,
    };
  }

  const jwtSecret = rawJwt || DEV_FALLBACK_JWT_SECRET;
  const jwtRefreshSecret = rawRefresh || `${jwtSecret}_refresh_token_vault_2026`;
  return {
    jwtSecret,
    jwtRefreshSecret,
    usingDevFallback: !rawJwt || !rawRefresh,
  };
}

export function assertProductionJwtSecrets(env: NodeJS.ProcessEnv = process.env): void {
  resolveJwtSecrets(env);
}

function normalizeOrigin(origin: string): string {
  return origin.trim().replace(/\/+$/, '');
}

/**
 * Explicit CORS allowlist.
 * Never reflects arbitrary unknown origins alongside `credentials: true`.
 */
export function buildAllowedCorsOrigins(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const isProduction = (env.NODE_ENV || '').trim().toLowerCase() === 'production';
  const origins = new Set<string>([...PRODUCTION_WEB_ORIGINS, ...CAPACITOR_NATIVE_ORIGINS]);

  for (const key of ['FRONTEND_URL', 'CLIENT_URL', 'APP_URL']) {
    const val = env[key];
    if (val && val.trim()) {
      origins.add(normalizeOrigin(val));
    }
  }

  if (env.CORS_ALLOWED_ORIGINS) {
    for (const part of env.CORS_ALLOWED_ORIGINS.split(',')) {
      const cleaned = normalizeOrigin(part);
      if (cleaned) origins.add(cleaned);
    }
  }

  if (!isProduction) {
    for (const devOrigin of DEV_LOCAL_ORIGINS) {
      origins.add(devOrigin);
    }
  }

  return origins;
}

export function isOriginAllowed(origin: string | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  // Non-browser clients (native OkHttp, server-to-server, curl) do not send an Origin header
  if (!origin) return true;

  const normalized = normalizeOrigin(origin);
  const allowlist = buildAllowedCorsOrigins(env);
  if (allowlist.has(normalized)) return true;

  // Allow project-scoped Vercel preview deployments only if explicitly opted in
  if (
    env.ALLOW_VERCEL_PROJECT_PREVIEWS === 'true' &&
    /^https:\/\/fin-pulse-bay-[a-z0-9-]+\.vercel\.app$/i.test(normalized)
  ) {
    return true;
  }

  return false;
}

export function resolveTrustProxyHops(env: NodeJS.ProcessEnv = process.env): number | false {
  const raw = env.TRUST_PROXY_HOPS?.trim();
  if (raw !== undefined && raw !== '') {
    const parsed = parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed <= 0) return false;
    return Math.min(parsed, 5);
  }
  const isProduction = (env.NODE_ENV || '').trim().toLowerCase() === 'production';
  return isProduction ? 1 : false;
}

export function createStrictCorsGuard(env?: NodeJS.ProcessEnv) {
  return (req: Request, res: Response, next: NextFunction) => {
    const activeEnv = env ?? process.env;
    const origin = req.headers.origin;
    if (origin && !isOriginAllowed(origin, activeEnv)) {
      return res.status(403).json({
        error: 'Origin not allowed by CORS policy.',
        code: 'CORS_ORIGIN_REJECTED',
      });
    }
    next();
  };
}

export function buildContentSecurityPolicy(env: NodeJS.ProcessEnv = process.env): string {
  const isProduction = (env.NODE_ENV || '').trim().toLowerCase() === 'production';
  const connectSources = [
    "'self'",
    'https://finpulse-6xl1.onrender.com',
    'https://fin-pulse-bay.vercel.app',
  ];

  for (const key of ['APP_URL', 'CLIENT_URL', 'FRONTEND_URL']) {
    const val = env[key]?.trim();
    if (val && /^https?:\/\//i.test(val)) {
      connectSources.push(normalizeOrigin(val));
    }
  }

  if (!isProduction) {
    connectSources.push('http://localhost:*', 'http://127.0.0.1:*', 'ws://localhost:*', 'ws://127.0.0.1:*');
  }

  const scriptSrc = isProduction
    ? ["'self'"]
    : ["'self'", "'unsafe-inline'", "'unsafe-eval'"];

  return [
    "default-src 'self'",
    `script-src ${scriptSrc.join(' ')}`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "img-src 'self' data: blob: https://fin-pulse-bay.vercel.app",
    `connect-src ${Array.from(new Set(connectSources)).join(' ')}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

export function createSecurityHeadersMiddleware(env?: NodeJS.ProcessEnv) {
  return (req: Request, res: Response, next: NextFunction) => {
    const activeEnv = env ?? process.env;
    const isProduction = (activeEnv.NODE_ENV || '').trim().toLowerCase() === 'production';
    const proxyTrusted = resolveTrustProxyHops(activeEnv) !== false;
    const isHttps =
      req.secure ||
      (proxyTrusted && String(req.headers['x-forwarded-proto'] || '').toLowerCase().includes('https'));

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Content-Security-Policy', buildContentSecurityPolicy(activeEnv));

    if (isProduction || isHttps) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }

    next();
  };
}

function isErrorRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function getErrorHttpStatus(err: unknown): number | undefined {
  if (!isErrorRecord(err)) return undefined;
  const raw =
    typeof err.status === 'number'
      ? err.status
      : typeof err.statusCode === 'number'
      ? err.statusCode
      : undefined;
  return raw !== undefined && Number.isInteger(raw) && raw >= 400 && raw < 600 ? raw : undefined;
}

export function isMalformedJsonError(err: unknown): boolean {
  if (!isErrorRecord(err)) return false;
  if (err.type === 'entity.parse.failed') return true;
  return err instanceof SyntaxError && getErrorHttpStatus(err) === 400 && 'body' in err;
}

export function isPayloadTooLargeError(err: unknown): boolean {
  return isErrorRecord(err) && (err.type === 'entity.too.large' || getErrorHttpStatus(err) === 413);
}

/**
 * Shared Express global error handler aligned across standalone and root entrypoints.
 * Sanitizes parser errors and unhandled server faults without logging or reflecting raw payloads.
 */
export function createSanitizedErrorHandler() {
  return (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (isMalformedJsonError(err)) {
      return res.status(400).json({
        error: 'Malformed JSON request payload.',
        code: 'INVALID_JSON',
        status: 400,
      });
    }
    if (isPayloadTooLargeError(err)) {
      return res.status(413).json({
        error: 'Request payload is too large.',
        code: 'PAYLOAD_TOO_LARGE',
        status: 413,
      });
    }

    const status = getErrorHttpStatus(err) ?? 500;
    const rawMsg =
      err instanceof Error
        ? err.message
        : isErrorRecord(err) && typeof err.message === 'string'
        ? err.message
        : 'Internal server error occurred';
    const safeMsg = sanitizeApplicationLog(rawMsg || 'Internal server error occurred');
    console.error('Unhandled server error:', safeMsg);
    return res.status(status).json({
      error: status >= 500 ? 'Internal server error occurred' : safeMsg,
      status,
    });
  };
}
