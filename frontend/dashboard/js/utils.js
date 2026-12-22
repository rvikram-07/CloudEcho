/**
 * Safe DOM/escaping and formatting utilities for CloudEcho Dashboard.
 * All dynamic strings from the database MUST pass through escapeHtml() before HTML insertion.
 */

export const EXPECTED_PIPELINE_STEPS = Object.freeze([
  'workflow_started',
  'file_validated',
  'file_uploaded',
  'file_parsed',
  'metadata_indexed',
  'storage_committed',
  'workflow_completed',
]);

export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function shortId(uuid) {
  if (!uuid || typeof uuid !== 'string') return '—';
  return `${uuid.slice(0, 8)}…${uuid.slice(-4)}`;
}

export function formatDuration(ms) {
  const num = Number(ms);
  if (!Number.isFinite(num) || num <= 0) return '0ms';
  if (num < 1000) return `${Math.round(num)}ms`;
  return `${(num / 1000).toFixed(2)}s`;
}

export function formatTimestamp(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, {
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function formatRelativeTime(iso) {
  if (!iso) return '—';
  const diffSec = Math.round((Date.now() - Date.parse(iso)) / 1000);
  if (!Number.isFinite(diffSec)) return '—';
  if (diffSec < 5) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return `${Math.floor(diffHr / 24)}d ago`;
}

export function labelize(value) {
  if (!value) return '—';
  return String(value).replaceAll('_', ' ');
}

export function statusBadgeHtml(status) {
  const safe = escapeHtml(status || 'unknown');
  return `<span class="badge badge-${safe}">${escapeHtml(labelize(status || 'unknown'))}</span>`;
}
