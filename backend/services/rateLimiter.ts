import type { Request, Response, NextFunction } from 'express';

export interface RateLimitRuleOptions {
  name: string;
  windowMs: unknown;
  maxRequests: unknown;
  defaultWindowMs?: number;
  defaultMaxRequests?: number;
  keyGenerator?: (req: Request) => string;
  message?: string;
}

const DEFAULT_FALLBACK_WINDOW_MS = 15 * 60 * 1000;
const DEFAULT_FALLBACK_MAX_REQUESTS = 60;

/**
 * Validates rate-limit numeric configuration as a finite positive integer >= 1.
 * Rejects zero, negative values, NaN, Infinity, floats, and invalid strings.
 */
export function parsePositiveIntConfig(rawValue: unknown, defaultValue: number): number {
  const safeDefault =
    typeof defaultValue === 'number' && Number.isSafeInteger(defaultValue) && defaultValue >= 1
      ? defaultValue
      : 1;

  if (typeof rawValue === 'number') {
    return Number.isSafeInteger(rawValue) && rawValue >= 1 ? rawValue : safeDefault;
  }

  if (typeof rawValue === 'string') {
    const trimmed = rawValue.trim();
    if (!/^\d+$/.test(trimmed)) return safeDefault;
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : safeDefault;
  }

  return safeDefault;
}

export class SlidingWindowRateLimiter {
  private readonly windows = new Map<string, number[]>();

  public consume(key: string, maxRequests: number, windowMs: number, nowMs = Date.now()): {
    allowed: boolean;
    remaining: number;
    retryAfterSeconds: number;
  } {
    const safeMax = parsePositiveIntConfig(maxRequests, DEFAULT_FALLBACK_MAX_REQUESTS);
    const safeWindowMs = parsePositiveIntConfig(windowMs, DEFAULT_FALLBACK_WINDOW_MS);
    const valid = (this.windows.get(key) || []).filter((ts) => nowMs - ts < safeWindowMs);
    if (valid.length >= safeMax) {
      const oldest = valid[0] || nowMs;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + safeWindowMs - nowMs) / 1000));
      this.windows.set(key, valid);
      return { allowed: false, remaining: 0, retryAfterSeconds };
    }

    valid.push(nowMs);
    this.windows.set(key, valid);
    if (this.windows.size > 5000) {
      const firstKey = this.windows.keys().next().value;
      if (firstKey) this.windows.delete(firstKey);
    }

    return {
      allowed: true,
      remaining: Math.max(0, safeMax - valid.length),
      retryAfterSeconds: 0,
    };
  }

  public clear(): void {
    this.windows.clear();
  }
}

const activeLimiters: SlidingWindowRateLimiter[] = [];

export function resetAllRateLimitersForTest(): void {
  for (const limiter of activeLimiters) {
    limiter.clear();
  }
}

export function extractClientIp(req: Request): string {
  // Rely on Express's trust-proxy-validated req.ip (never parse raw X-Forwarded-For[0] directly, which is client-spoofable)
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

export function createRateLimitMiddleware(options: RateLimitRuleOptions) {
  const limiter = new SlidingWindowRateLimiter();
  activeLimiters.push(limiter);

  const safeDefaultMax = parsePositiveIntConfig(options.defaultMaxRequests, DEFAULT_FALLBACK_MAX_REQUESTS);
  const safeDefaultWindowMs = parsePositiveIntConfig(options.defaultWindowMs, DEFAULT_FALLBACK_WINDOW_MS);
  const validatedMaxRequests = parsePositiveIntConfig(options.maxRequests, safeDefaultMax);
  const validatedWindowMs = parsePositiveIntConfig(options.windowMs, safeDefaultWindowMs);

  return (req: Request, res: Response, next: NextFunction) => {
    const key = options.keyGenerator
      ? options.keyGenerator(req)
      : `${options.name}:ip:${extractClientIp(req)}`;

    const result = limiter.consume(key, validatedMaxRequests, validatedWindowMs);
    res.setHeader('X-RateLimit-Limit', String(validatedMaxRequests));
    res.setHeader('X-RateLimit-Remaining', String(result.remaining));

    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfterSeconds));
      return res.status(429).json({
        error:
          options.message ||
          'Too many requests. Please wait a few minutes before trying again.',
        code: 'RATE_LIMIT_EXCEEDED',
        retryAfterSeconds: result.retryAfterSeconds,
      });
    }

    next();
  };
}
