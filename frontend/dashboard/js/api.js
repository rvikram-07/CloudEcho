/**
 * Centralized API client for CloudEcho Dashboard.
 * Reads ONLY the public API base URL from window.CLOUDECHO_CONFIG — zero secrets.
 */

function getBaseUrl() {
  return (window.CLOUDECHO_CONFIG?.apiBaseUrl || '').replace(/\/$/, '');
}

async function requestJson(path, options = {}) {
  const url = `${getBaseUrl()}${path}`;
  const response = await fetch(url, {
    ...options,
    headers: {
      Accept: 'application/json',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  });

  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (!response.ok) {
    const message = data?.error?.message || `HTTP ${response.status} while calling ${path}`;
    const err = new Error(message);
    err.status = response.status;
    err.payload = data;
    throw err;
  }

  return data;
}

export function fetchHealth() {
  return requestJson('/api/health');
}

export function fetchStats() {
  return requestJson('/api/stats');
}

export function fetchTransactions(params = {}) {
  const query = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') {
      query.set(key, String(value));
    }
  });
  const suffix = query.toString() ? `?${query.toString()}` : '';
  return requestJson(`/api/transactions${suffix}`);
}

export function fetchTransactionDetail(transactionId) {
  return requestJson(`/api/transactions/${encodeURIComponent(transactionId)}`);
}

export function reevaluateTransaction(transactionId) {
  return requestJson(`/api/transactions/${encodeURIComponent(transactionId)}/evaluate`, {
    method: 'POST',
  });
}

export function fetchFailures(params = {}) {
  const query = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') {
      query.set(key, String(value));
    }
  });
  const suffix = query.toString() ? `?${query.toString()}` : '';
  return requestJson(`/api/failures${suffix}`);
}
