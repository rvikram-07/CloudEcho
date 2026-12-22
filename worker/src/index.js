/**
 * CloudEcho Cloudflare Worker Entry Point (`cloudecho-api`)
 * Lightweight, zero-dependency router over native fetch(request, env, ctx).
 */

import { authorizeIngestion, enforceDemoRateLimit } from './auth.js';
import { getIncompleteTimeoutSeconds } from './config.js';
import {
  checkHealth,
  evaluateAndPersistTransaction,
  getDashboardStats,
  getTransactionDetail,
  ingestSingleEvent,
  listFailures,
  listTransactions,
} from './db.js';
import { errorResponse, isOriginAllowed, jsonResponse, preflightResponse } from './responses.js';
import {
  isValidUuid,
  parseFailureFilters,
  parseJsonBodyWithLimit,
  parseTransactionFilters,
  validateBatchPayload,
  validateBatchSizeLimit,
  validateEventPayload,
} from './validator.js';

const TRANSACTION_DETAIL_REGEX = /^\/api\/transactions\/([^/]+)$/;
const TRANSACTION_EVALUATE_REGEX = /^\/api\/transactions\/([^/]+)\/evaluate$/;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname, searchParams } = url;
    const method = request.method.toUpperCase();

    // Handle CORS preflight
    if (method === 'OPTIONS' && pathname.startsWith('/api/')) {
      return preflightResponse(request, env);
    }

    try {
      const timeoutSeconds = getIncompleteTimeoutSeconds(env);

      // GET /api/health
      if (method === 'GET' && pathname === '/api/health') {
        const dbHealthy = await checkHealth(env.DB);
        return jsonResponse(
          {
            ok: true,
            service: 'cloudecho-api',
            environment: env.ENVIRONMENT || 'development',
            database: dbHealthy ? 'connected' : 'unreachable',
            incomplete_timeout_seconds: timeoutSeconds,
            demo_ingest_enabled: String(env.ALLOW_DEMO_INGEST ?? 'false').toLowerCase() === 'true',
            timestamp: new Date().toISOString(),
          },
          dbHealthy ? 200 : 503,
          request,
          env,
        );
      }

      // POST /api/events
      if (method === 'POST' && pathname === '/api/events') {
        const auth = await authorizeIngestion(request, env);
        if (!auth.authorized) {
          return errorResponse(auth.message, auth.status, request, env, auth.code);
        }

        const rateHeaders = {};
        if (auth.isDemoMode) {
          const rl = await enforceDemoRateLimit(request, env, 1);
          rateHeaders['X-RateLimit-Limit'] = String(rl.limit);
          rateHeaders['X-RateLimit-Remaining'] = String(rl.remaining);
          if (!rl.allowed) {
            return errorResponse(
              `Rate limit exceeded (${rl.scope}). Please wait before sending more events.`,
              429,
              request,
              env,
              'RATE_LIMITED',
              undefined,
              { ...rateHeaders, 'Retry-After': String(rl.retryAfterSec) },
            );
          }
        }

        const parsed = await parseJsonBodyWithLimit(request);
        if (!parsed.ok) {
          return errorResponse(parsed.message, parsed.status, request, env, parsed.code, undefined, rateHeaders);
        }

        const validation = validateEventPayload(parsed.data, { isDemoMode: auth.isDemoMode });
        if (!validation.valid) {
          return errorResponse(
            'Event payload validation failed.',
            400,
            request,
            env,
            'VALIDATION_ERROR',
            validation.errors,
            rateHeaders,
          );
        }

        const result = await ingestSingleEvent(env.DB, validation.event, timeoutSeconds);
        return jsonResponse(
          {
            ok: true,
            ...result,
            auth_mode: auth.mode,
          },
          result.duplicate ? 200 : 201,
          request,
          env,
          rateHeaders,
        );
      }

      // POST /api/events/batch
      if (method === 'POST' && pathname === '/api/events/batch') {
        const auth = await authorizeIngestion(request, env);
        if (!auth.authorized) {
          return errorResponse(auth.message, auth.status, request, env, auth.code);
        }

        const parsed = await validateBatchSizeLimit(request);
        if (!parsed.ok) {
          return errorResponse(parsed.message, parsed.status, request, env, parsed.code);
        }

        const validation = validateBatchPayload(parsed.data, { isDemoMode: auth.isDemoMode });
        if (!validation.valid) {
          return errorResponse(
            'Batch validation failed.',
            400,
            request,
            env,
            'VALIDATION_ERROR',
            validation.errors,
          );
        }

        const rateHeaders = {};
        if (auth.isDemoMode) {
          const rl = await enforceDemoRateLimit(request, env, validation.events.length);
          rateHeaders['X-RateLimit-Limit'] = String(rl.limit);
          rateHeaders['X-RateLimit-Remaining'] = String(rl.remaining);
          if (!rl.allowed) {
            return errorResponse(
              `Rate limit exceeded (${rl.scope}). Please wait before sending more events.`,
              429,
              request,
              env,
              'RATE_LIMITED',
              undefined,
              { ...rateHeaders, 'Retry-After': String(rl.retryAfterSec) },
            );
          }
        }

        const results = [];
        for (const evt of validation.events) {
          results.push(await ingestSingleEvent(env.DB, evt, timeoutSeconds));
        }

        return jsonResponse(
          {
            ok: true,
            processed: results.length,
            results,
            auth_mode: auth.mode,
          },
          201,
          request,
          env,
          rateHeaders,
        );
      }

      // GET /api/stats
      if (method === 'GET' && pathname === '/api/stats') {
        const stats = await getDashboardStats(env.DB, timeoutSeconds);
        return jsonResponse({ ok: true, ...stats }, 200, request, env);
      }

      // GET /api/transactions
      if (method === 'GET' && pathname === '/api/transactions') {
        const { valid, errors, filters } = parseTransactionFilters(searchParams);
        if (!valid) {
          return errorResponse('Invalid query parameters.', 400, request, env, 'INVALID_QUERY', errors);
        }
        const data = await listTransactions(env.DB, filters, timeoutSeconds);
        return jsonResponse({ ok: true, ...data }, 200, request, env);
      }

      // POST /api/transactions/:id/evaluate
      const evalMatch = pathname.match(TRANSACTION_EVALUATE_REGEX);
      if (method === 'POST' && evalMatch) {
        const origin = request.headers.get('Origin');
        if (origin && !isOriginAllowed(origin, env)) {
          return errorResponse('Origin is not allowed.', 403, request, env, 'ORIGIN_FORBIDDEN');
        }
        const transactionId = evalMatch[1].trim().toLowerCase();
        if (!isValidUuid(transactionId)) {
          return errorResponse('transaction_id must be a valid UUID.', 400, request, env, 'INVALID_ID');
        }
        const analysis = await evaluateAndPersistTransaction(env.DB, transactionId, timeoutSeconds);
        if (!analysis) {
          return errorResponse('Transaction not found.', 404, request, env, 'NOT_FOUND');
        }
        return jsonResponse({ ok: true, transaction_id: transactionId, analysis }, 200, request, env);
      }

      // GET /api/transactions/:id
      const detailMatch = pathname.match(TRANSACTION_DETAIL_REGEX);
      if (method === 'GET' && detailMatch) {
        const transactionId = detailMatch[1].trim().toLowerCase();
        if (!isValidUuid(transactionId)) {
          return errorResponse('transaction_id must be a valid UUID.', 400, request, env, 'INVALID_ID');
        }
        const detail = await getTransactionDetail(env.DB, transactionId, timeoutSeconds);
        if (!detail) {
          return errorResponse('Transaction not found.', 404, request, env, 'NOT_FOUND');
        }
        return jsonResponse({ ok: true, ...detail }, 200, request, env);
      }

      // GET /api/failures
      if (method === 'GET' && pathname === '/api/failures') {
        const { valid, errors, filters } = parseFailureFilters(searchParams);
        if (!valid) {
          return errorResponse('Invalid query parameters.', 400, request, env, 'INVALID_QUERY', errors);
        }
        const data = await listFailures(env.DB, filters, timeoutSeconds);
        return jsonResponse({ ok: true, ...data }, 200, request, env);
      }

      // Friendly root message
      if (method === 'GET' && pathname === '/') {
        return jsonResponse(
          {
            ok: true,
            service: 'cloudecho-api',
            message: 'CloudEcho monitoring API is running. Use /api/health for status.',
          },
          200,
          request,
          env,
        );
      }

      return errorResponse('Endpoint not found.', 404, request, env, 'NOT_FOUND');
    } catch (err) {
      // Never leak internal stack traces or SQL details to clients
      console.error('Unhandled Worker error:', err?.message || err);
      return errorResponse('An internal server error occurred.', 500, request, env, 'INTERNAL_ERROR');
    }
  },
};
