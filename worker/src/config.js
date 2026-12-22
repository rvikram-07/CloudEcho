/**
 * CloudEcho Worker configuration constants and domain definitions.
 * Kept centralized so rules, enums, and workflow expectations are easy to audit.
 */

export const MAX_REQUEST_BYTES = 16 * 1024; // 16 KB hard limit for single event payloads
export const MAX_BATCH_REQUEST_BYTES = 128 * 1024; // 128 KB limit for batch ingestion
export const MAX_BATCH_SIZE = 25;
export const MAX_METADATA_BYTES = 8 * 1024; // 8 KB serialized metadata limit
export const MAX_METADATA_DEPTH = 4;

export const ALLOWED_LEVELS = Object.freeze(['info', 'warn', 'error', 'fatal']);
export const ALLOWED_STATUSES = Object.freeze(['started', 'in_progress', 'succeeded', 'failed', 'skipped']);
export const ALLOWED_TRANSACTION_STATUSES = Object.freeze(['in_progress', 'completed', 'failed', 'incomplete']);
export const ALLOWED_SEVERITIES = Object.freeze(['low', 'medium', 'high', 'critical']);
export const ALLOWED_FAILURE_CATEGORIES = Object.freeze([
  'processing_error',
  'validation_error',
  'storage_error',
  'auth_error',
  'timeout',
  'interruption',
  'sequence_anomaly',
  'warning_spike',
  'latency_anomaly',
  'runtime_error',
]);

// Allowlisted service names accepted in public browser demo mode (when X-API-Key is not supplied)
export const DEMO_ALLOWED_SERVICES = Object.freeze([
  'docuflow-web',
  'docuflow-processor',
  'cloudecho-demo',
]);

// Standard document processing workflow steps in expected execution order
export const DOCUMENT_WORKFLOW_STEPS = Object.freeze([
  'workflow_started',
  'file_validated',
  'file_uploaded',
  'file_parsed',
  'metadata_indexed',
  'storage_committed',
  'workflow_completed',
]);

// Steps that must be observed before a document processing workflow is validly completed
export const REQUIRED_COMPLETION_STEPS = Object.freeze([
  'file_validated',
  'storage_committed',
]);

export const TERMINAL_EVENT_TYPES = Object.freeze([
  'workflow_completed',
  'workflow_failed',
  'workflow_cancelled',
]);

export const DEFAULT_INCOMPLETE_TIMEOUT_SECONDS = 30;
export const DEFAULT_DEMO_RATE_LIMIT_PER_MIN = 60;
export const DEFAULT_DEMO_GLOBAL_RATE_LIMIT_PER_MIN = 240;
export const HIGH_LATENCY_THRESHOLD_MS = 10000;
export const WARNING_SPIKE_THRESHOLD = 2;

export const MAX_STRING_LENGTHS = Object.freeze({
  service_name: 64,
  workflow_name: 64,
  scenario_tag: 64,
  step_name: 64,
  event_type: 64,
  message: 500,
  error_code: 64,
  search: 120,
});

// Safe error code catalog used by the rule-based failure detector
export const ERROR_CAUSE_MAP = Object.freeze({
  FILE_FORMAT_UNSUPPORTED: {
    category: 'validation_error',
    severity: 'high',
    title: 'Unsupported File Format',
    probable_cause: 'The uploaded document used an unsupported MIME type or extension rejected by the parser.',
    recommendation: 'Restrict allowed file types during pre-upload validation and display clear format guidance to users.',
  },
  FILE_TOO_LARGE: {
    category: 'validation_error',
    severity: 'medium',
    title: 'File Size Limit Exceeded',
    probable_cause: 'The uploaded document exceeded the configured processing size quota.',
    recommendation: 'Enforce client-side and API-gateway size checks before transferring the payload.',
  },
  FILE_CORRUPTED: {
    category: 'processing_error',
    severity: 'high',
    title: 'Corrupted Document Payload',
    probable_cause: 'File structure was damaged or incomplete, preventing the parser from reading document blocks.',
    recommendation: 'Verify file checksums before parsing and prompt the user to re-upload the document.',
  },
  FILE_PARSE_ERROR: {
    category: 'processing_error',
    severity: 'high',
    title: 'Document Parsing Failure',
    probable_cause: 'The processing stage failed to decode or extract structured content from the uploaded file.',
    recommendation: 'Inspect file encoding and parser logs, and add fallback error handling for malformed documents.',
  },
  CHECKSUM_MISMATCH: {
    category: 'processing_error',
    severity: 'high',
    title: 'Data Integrity Checksum Mismatch',
    probable_cause: 'The computed hash after upload did not match the source hash, suggesting transfer truncation or tampering.',
    recommendation: 'Retry the upload with integrity verification and inspect client network stability.',
  },
  STORAGE_WRITE_FAILED: {
    category: 'storage_error',
    severity: 'critical',
    title: 'Persistent Storage Write Failure',
    probable_cause: 'The workflow could not commit processed output to persistent cloud storage due to an I/O error or quota limit.',
    recommendation: 'Check storage binding health, quotas, and implement bounded retry with idempotency keys.',
  },
  DATABASE_WRITE_FAILED: {
    category: 'storage_error',
    severity: 'critical',
    title: 'Database Commit Failure',
    probable_cause: 'Processed metadata could not be written to the database layer before workflow completion.',
    recommendation: 'Inspect database connectivity, constraints, and retry transient write failures safely.',
  },
  AUTH_FAILED: {
    category: 'auth_error',
    severity: 'high',
    title: 'Authentication or Authorization Failure',
    probable_cause: 'The caller session token was missing, expired, or lacked permission to execute this stage.',
    recommendation: 'Verify session refresh logic and ensure protected workflow stages enforce consistent credentials.',
  },
  TIMEOUT_EXCEEDED: {
    category: 'timeout',
    severity: 'high',
    title: 'Operation Timeout Exceeded',
    probable_cause: 'A downstream processing or I/O step failed to respond within the allowed execution deadline.',
    recommendation: 'Increase timeout margins if justified, profile slow stages, and add asynchronous retry policies.',
  },
});

export function parsePositiveInt(value, fallback, min = 1, max = 86400) {
  const num = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(num) || num < min) return fallback;
  return Math.min(num, max);
}

export function getIncompleteTimeoutSeconds(env) {
  return parsePositiveInt(env?.INCOMPLETE_TIMEOUT_SECONDS, DEFAULT_INCOMPLETE_TIMEOUT_SECONDS, 5, 86400);
}

export function getDemoRateLimitPerMin(env) {
  return parsePositiveInt(env?.DEMO_RATE_LIMIT_PER_MIN, DEFAULT_DEMO_RATE_LIMIT_PER_MIN, 1, 10000);
}

export function getDemoGlobalRateLimitPerMin(env) {
  return parsePositiveInt(env?.DEMO_GLOBAL_RATE_LIMIT_PER_MIN, DEFAULT_DEMO_GLOBAL_RATE_LIMIT_PER_MIN, 1, 50000);
}
