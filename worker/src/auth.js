/**
 * Authentication and rate-limiting module for CloudEcho ingestion endpoints.
 *
 * Security model:
 * 1. X-API-Key header: verified against env.INGEST_API_KEY using SHA-256 + constant-time comparison.
 *    Trusted CLI / server callers bypass demo origin & service restrictions.
 * 2. Browser Demo Mode (when ALLOW_DEMO_INGEST === "true" and no X-API-Key is provided):
 *    Requires allowed Origin header (defense in depth — NOT authentication by itself),
 *    enforces stricter service_name allowlist, payload limits, AND D1-backed per-client + global rate limits.
 *    Client IPs are SHA-256 hashed before storage so raw IPs are never persisted.
 */

import { getDemoGlobalRateLimitPerMin, getDemoRateLimitPerMin } from './config.js';
import { isOriginAllowed } from './responses.js';

async function sha256Hex(input) {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function sha256Bytes(input) {
  const bytes = new TextEncoder().encode(input);
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}

/**
 * Constant-time equality check over SHA-256 digests so secret length/prefix cannot leak via timing.
 */
export async function timingSafeSecretEqual(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string' || expected.length === 0) {
    return false;
  }
  const [a, b] = await Promise.all([sha256Bytes(provided), sha256Bytes(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export async function authorizeIngestion(request, env) {
  const providedKey = request.headers.get('X-API-Key');
  const configuredKey = env?.INGEST_API_KEY;

  // Path 1: Caller explicitly supplied X-API-Key
  if (providedKey !== null && providedKey !== '') {
    if (!configuredKey) {
      return {
        authorized: false,
        status: 401,
        code: 'API_KEY_NOT_CONFIGURED',
        message: 'API key authentication is not configured on this server.',
      };
    }
    const valid = await timingSafeSecretEqual(providedKey, configuredKey);
    if (!valid) {
      return {
        authorized: false,
        status: 401,
        code: 'INVALID_API_KEY',
        message: 'Invalid X-API-Key credential.',
      };
    }
    return { authorized: true, mode: 'api_key', isDemoMode: false };
  }

  // Path 2: Public browser demo mode (strictly scoped & rate-limited)
  const demoEnabled = String(env?.ALLOW_DEMO_INGEST ?? 'false').toLowerCase() === 'true';
  if (!demoEnabled) {
    return {
      authorized: false,
      status: 401,
      code: 'AUTHENTICATION_REQUIRED',
      message: 'X-API-Key header is required.',
    };
  }

  const origin = request.headers.get('Origin');
  if (origin && !isOriginAllowed(origin, env)) {
    return {
      authorized: false,
      status: 403,
      code: 'ORIGIN_FORBIDDEN',
      message: 'Request origin is not permitted for demo ingestion.',
    };
  }

  return { authorized: true, mode: 'demo', isDemoMode: true };
}

/**
 * Checks and increments fixed-window per-client and global demo ingestion rate limits in D1.
 */
export async function enforceDemoRateLimit(request, env, cost = 1) {
  const nowSec = Math.floor(Date.now() / 1000);
  const windowId = Math.floor(nowSec / 60);
  const windowExpiresAt = (windowId + 1) * 60;
  const retryAfterSec = Math.max(1, windowExpiresAt - nowSec);

  const clientIp =
    request.headers.get('CF-Connecting-IP') ||
    request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
    'unknown-client';

  const ipHash = (await sha256Hex(`cloudecho-rl:${clientIp}`)).slice(0, 24);
  const clientBucket = `ip:${ipHash}:${windowId}`;
  const globalBucket = `global:${windowId}`;

  const clientLimit = getDemoRateLimitPerMin(env);
  const globalLimit = getDemoGlobalRateLimitPerMin(env);

  // Atomically increment both buckets and clean up expired buckets opportunistically
  const results = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO rate_limits (bucket_key, request_count, window_expires_at)
       VALUES (?1, ?2, ?3)
       ON CONFLICT(bucket_key) DO UPDATE SET request_count = request_count + ?2
       RETURNING request_count`,
    ).bind(clientBucket, cost, windowExpiresAt),
    env.DB.prepare(
      `INSERT INTO rate_limits (bucket_key, request_count, window_expires_at)
       VALUES (?1, ?2, ?3)
       ON CONFLICT(bucket_key) DO UPDATE SET request_count = request_count + ?2
       RETURNING request_count`,
    ).bind(globalBucket, cost, windowExpiresAt),
    env.DB.prepare('DELETE FROM rate_limits WHERE window_expires_at < ?1').bind(nowSec - 120),
  ]);

  const clientCount = results[0]?.results?.[0]?.request_count ?? cost;
  const globalCount = results[1]?.results?.[0]?.request_count ?? cost;

  if (clientCount > clientLimit) {
    return {
      allowed: false,
      retryAfterSec,
      limit: clientLimit,
      remaining: 0,
      scope: 'client',
    };
  }

  if (globalCount > globalLimit) {
    return {
      allowed: false,
      retryAfterSec,
      limit: globalLimit,
      remaining: 0,
      scope: 'global',
    };
  }

  return {
    allowed: true,
    retryAfterSec,
    limit: clientLimit,
    remaining: Math.max(0, clientLimit - clientCount),
    scope: 'ok',
  };
}
