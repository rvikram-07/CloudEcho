/**
 * Secure HTTP response and CORS helper utilities.
 * Note: CORS restricts browser cross-origin reads/writes — it is NOT authentication by itself.
 */

export function parseAllowedOrigins(env) {
  const raw = env?.ALLOWED_ORIGINS || '';
  return raw
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

export function isOriginAllowed(origin, env) {
  if (!origin) return false;
  const allowed = parseAllowedOrigins(env);
  return allowed.includes(origin);
}

export function buildCorsHeaders(request, env) {
  const origin = request.headers.get('Origin');
  const headers = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
    Vary: 'Origin',
  };

  if (origin && isOriginAllowed(origin, env)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Content-Type, X-API-Key';
    headers['Access-Control-Max-Age'] = '600';
  }

  return headers;
}

export function jsonResponse(data, status, request, env, extraHeaders = {}) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    ...buildCorsHeaders(request, env),
    ...extraHeaders,
  };

  return new Response(JSON.stringify(data), { status, headers });
}

export function errorResponse(message, status, request, env, code = 'REQUEST_ERROR', details = undefined, extraHeaders = {}) {
  const payload = {
    ok: false,
    error: {
      code,
      message,
      ...(details !== undefined ? { details } : {}),
    },
  };
  return jsonResponse(payload, status, request, env, extraHeaders);
}

export function preflightResponse(request, env) {
  const origin = request.headers.get('Origin');
  if (origin && !isOriginAllowed(origin, env)) {
    return errorResponse('Origin is not allowed.', 403, request, env, 'ORIGIN_FORBIDDEN');
  }
  return new Response(null, {
    status: 204,
    headers: buildCorsHeaders(request, env),
  });
}
