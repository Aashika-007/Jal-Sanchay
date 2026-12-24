/**
 * geeCache.js
 * Two-tier (L1 memory LRU + L2 sessionStorage) response cache and in-flight
 * request deduplication for GEE/Planetary Computer endpoints.
 */

import { getComposite, getTimeseries, analyzePondAndLandCover } from "../services/api";

const MAX_CACHE_ENTRIES = 60;
const MAX_SESSION_ENTRIES = 28;
const CACHE_TTL_MS = 20 * 60 * 1000; // 20 minutes
const SESSION_PREFIX = "js_gee_v1_";

const responseCache = new Map();
const inflightRequests = new Map();

function normalizeForKey(value) {
  if (value === null || value === undefined) return value;
  if (typeof value === "number") {
    return Number.isFinite(value) ? Number(value.toFixed(5)) : value;
  }
  if (Array.isArray(value)) {
    return value.map(normalizeForKey);
  }
  if (typeof value === "object") {
    const out = {};
    for (const k of Object.keys(value).sort()) {
      const v = value[k];
      if (v !== undefined) out[k] = normalizeForKey(v);
    }
    return out;
  }
  return value;
}

function stableKey(prefix, payload) {
  return `${prefix}:${JSON.stringify(normalizeForKey(payload))}`;
}

function hashKey(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${SESSION_PREFIX}${(h >>> 0).toString(36)}`;
}

function readSessionCache(key) {
  if (typeof sessionStorage === "undefined") return null;
  try {
    const raw = sessionStorage.getItem(hashKey(key));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.key !== key || Date.now() - parsed.ts > CACHE_TTL_MS) {
      sessionStorage.removeItem(hashKey(key));
      return null;
    }
    return parsed.data;
  } catch {
    return null;
  }
}

function writeSessionCache(key, data) {
  if (typeof sessionStorage === "undefined") return;
  try {
    const serialized = JSON.stringify({ key, ts: Date.now(), data });
    if (serialized.length > 180000) return;

    const sessionKeys = [];
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      if (k && k.startsWith(SESSION_PREFIX)) sessionKeys.push(k);
    }
    if (sessionKeys.length >= MAX_SESSION_ENTRIES) {
      sessionStorage.removeItem(sessionKeys[0]);
    }
    sessionStorage.setItem(hashKey(key), serialized);
  } catch {
    // Ignore storage quota errors
  }
}

function getCached(key) {
  const entry = responseCache.get(key);
  if (entry) {
    if (Date.now() - entry.ts > CACHE_TTL_MS) {
      responseCache.delete(key);
    } else {
      responseCache.delete(key);
      responseCache.set(key, entry);
      return entry.data;
    }
  }

  const sessionData = readSessionCache(key);
  if (sessionData) {
    setCached(key, sessionData, false);
    return sessionData;
  }
  return null;
}

function setCached(key, data, persistSession = true) {
  if (responseCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = responseCache.keys().next().value;
    if (oldestKey !== undefined) responseCache.delete(oldestKey);
  }
  responseCache.set(key, { data, ts: Date.now() });
  if (persistSession) {
    writeSessionCache(key, data);
  }
}

async function runDeduplicated(key, fetcher, forceRefresh = false) {
  if (!forceRefresh) {
    const cached = getCached(key);
    if (cached) {
      return { ...cached, _fromCache: true };
    }
  }

  if (inflightRequests.has(key)) {
    return inflightRequests.get(key);
  }

  const promise = fetcher()
    .then((res) => {
      if (res && res.success) {
        setCached(key, res);
      }
      return res;
    })
    .finally(() => {
      inflightRequests.delete(key);
    });

  inflightRequests.set(key, promise);
  return promise;
}

export function cachedGetComposite(payload, options = {}) {
  const key = stableKey("composite", payload);
  return runDeduplicated(key, () => getComposite(payload), Boolean(options.forceRefresh));
}

export function cachedGetTimeseries(payload, options = {}) {
  const key = stableKey("timeseries", payload);
  return runDeduplicated(key, () => getTimeseries(payload), Boolean(options.forceRefresh));
}

export function cachedAnalyzePond(payload, options = {}) {
  const key = stableKey("pond", payload);
  return runDeduplicated(
    key,
    () => analyzePondAndLandCover(payload),
    Boolean(options.forceRefresh)
  );
}

export function clearGeeCache() {
  responseCache.clear();
  if (typeof sessionStorage !== "undefined") {
    try {
      for (let i = sessionStorage.length - 1; i >= 0; i--) {
        const k = sessionStorage.key(i);
        if (k && k.startsWith(SESSION_PREFIX)) sessionStorage.removeItem(k);
      }
    } catch {
      // ignore
    }
  }
}
