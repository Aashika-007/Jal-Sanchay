import type express from 'express';
import type { AuthenticatedRequest } from './firebaseAuth.ts';

interface WindowCounter {
  timestamps: number[];
}

interface QuotaBucket {
  dayKey: string;
  count: number;
}

const MAX_STORE_KEYS = 10000;

function getClientKey(req: AuthenticatedRequest): string {
  if (req.authUser?.uid) {
    return `uid:${req.authUser.uid}`;
  }
  const forwarded = req.ip || req.socket.remoteAddress || 'unknown';
  return `ip:${forwarded}`;
}

export function createSlidingWindowLimiter(options: {
  name: string;
  windowMs: number;
  maxRequests: number;
  message?: string;
}) {
  const store = new Map<string, WindowCounter>();

  return (req: AuthenticatedRequest, res: express.Response, next: express.NextFunction) => {
    const now = Date.now();
    const key = `${options.name}:${getClientKey(req)}`;

    if (store.size >= MAX_STORE_KEYS && !store.has(key)) {
      const oldest = store.keys().next().value;
      if (oldest !== undefined) store.delete(oldest);
    }

    const cutoff = now - options.windowMs;
    const entry = store.get(key) || { timestamps: [] };
    entry.timestamps = entry.timestamps.filter((ts) => ts > cutoff);

    const remaining = Math.max(0, options.maxRequests - entry.timestamps.length);
    const resetSec = entry.timestamps.length > 0
      ? Math.max(1, Math.ceil((entry.timestamps[0] + options.windowMs - now) / 1000))
      : Math.ceil(options.windowMs / 1000);

    res.setHeader('RateLimit-Limit', String(options.maxRequests));
    res.setHeader('RateLimit-Remaining', String(Math.max(0, remaining - 1)));
    res.setHeader('RateLimit-Reset', String(resetSec));

    if (entry.timestamps.length >= options.maxRequests) {
      res.setHeader('RateLimit-Remaining', '0');
      res.setHeader('Retry-After', String(resetSec));
      res.status(429).json({
        success: false,
        error: options.message || 'Too many requests. Please wait before retrying.',
        retry_after_seconds: resetSec,
      });
      return;
    }

    entry.timestamps.push(now);
    store.delete(key);
    store.set(key, entry);
    next();
  };
}

export function createDailyAiQuotaLimiter(defaultDailyQuota = 100) {
  const configured = Number(process.env.AI_DAILY_QUOTA);
  const dailyLimit =
    Number.isFinite(configured) && configured >= 5 && configured <= 10000
      ? Math.floor(configured)
      : defaultDailyQuota;

  const store = new Map<string, QuotaBucket>();

  return (req: AuthenticatedRequest, res: express.Response, next: express.NextFunction) => {
    const now = new Date();
    const dayKey = now.toISOString().slice(0, 10);
    const nextMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
    const resetSeconds = Math.max(1, Math.ceil((nextMidnight - now.getTime()) / 1000));
    const key = getClientKey(req);

    if (store.size >= MAX_STORE_KEYS && !store.has(key)) {
      const oldest = store.keys().next().value;
      if (oldest !== undefined) store.delete(oldest);
    }

    let bucket = store.get(key);
    if (!bucket || bucket.dayKey !== dayKey) {
      bucket = { dayKey, count: 0 };
    }

    if (bucket.count >= dailyLimit) {
      res.setHeader('X-AI-Quota-Limit', String(dailyLimit));
      res.setHeader('X-AI-Quota-Remaining', '0');
      res.setHeader('X-AI-Quota-Reset', String(resetSeconds));
      res.setHeader('Retry-After', String(resetSeconds));
      res.status(429).json({
        success: false,
        error: `Daily AI usage quota (${dailyLimit} requests/day) exceeded. Quota resets at UTC midnight.`,
        quota: {
          limit: dailyLimit,
          remaining: 0,
          reset_seconds: resetSeconds,
          day: dayKey,
        },
      });
      return;
    }

    bucket.count += 1;
    store.delete(key);
    store.set(key, bucket);

    res.setHeader('X-AI-Quota-Limit', String(dailyLimit));
    res.setHeader('X-AI-Quota-Remaining', String(Math.max(0, dailyLimit - bucket.count)));
    res.setHeader('X-AI-Quota-Reset', String(resetSeconds));
    next();
  };
}
