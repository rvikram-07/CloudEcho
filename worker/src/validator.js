/**
 * Strict backend validation for event ingestion and query parameters.
 * Protects D1 from malformed payloads, oversized inputs, and unexpected enum values.
 */

import {
  ALLOWED_FAILURE_CATEGORIES,
  ALLOWED_LEVELS,
  ALLOWED_SEVERITIES,
  ALLOWED_STATUSES,
  ALLOWED_TRANSACTION_STATUSES,
  DEMO_ALLOWED_SERVICES,
  MAX_BATCH_REQUEST_BYTES,
  MAX_BATCH_SIZE,
  MAX_METADATA_BYTES,
  MAX_METADATA_DEPTH,
  MAX_REQUEST_BYTES,
  MAX_STRING_LENGTHS,
} from './config.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const IDENTIFIER_REGEX = /^[a-zA-Z0-9._:-]+$/;
const ERROR_CODE_REGEX = /^[A-Z0-9_.-]+$/;
const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function isValidUuid(value) {
  return typeof value === 'string' && UUID_REGEX.test(value);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasUnsafeDepthOrKeys(value, depth = 0) {
  if (depth > MAX_METADATA_DEPTH) return true;
  if (Array.isArray(value)) {
    if (value.length > 50) return true;
    return value.some((item) => hasUnsafeDepthOrKeys(item, depth + 1));
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value);
    if (keys.length > 50) return true;
    for (const key of keys) {
      if (FORBIDDEN_KEYS.has(key) || key.length > 64) return true;
      if (hasUnsafeDepthOrKeys(value[key], depth + 1)) return true;
    }
  }
  return false;
}

function normalizeIsoTimestamp(value, fieldName, errors, fallbackNow) {
  if (value === undefined || value === null || value === '') {
    return fallbackNow;
  }
  if (typeof value !== 'string' || !ISO_DATE_REGEX.test(value)) {
    errors.push(`${fieldName} must be a valid ISO-8601 timestamp.`);
    return null;
  }
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) {
    errors.push(`${fieldName} must be a parseable timestamp.`);
    return null;
  }
  // Reject wildly skewed timestamps (> 24h in future or > 1 year in past)
  const nowMs = Date.now();
  if (parsed > nowMs + 24 * 60 * 60 * 1000 || parsed < nowMs - 365 * 24 * 60 * 60 * 1000) {
    errors.push(`${fieldName} is outside the accepted time range.`);
    return null;
  }
  return new Date(parsed).toISOString();
}

function validateIdentifier(value, fieldName, maxLen, errors, required = true) {
  if (value === undefined || value === null || value === '') {
    if (required) errors.push(`${fieldName} is required.`);
    return null;
  }
  if (typeof value !== 'string') {
    errors.push(`${fieldName} must be a string.`);
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    if (required) errors.push(`${fieldName} cannot be empty.`);
    return null;
  }
  if (trimmed.length > maxLen) {
    errors.push(`${fieldName} exceeds max length of ${maxLen}.`);
    return null;
  }
  if (!IDENTIFIER_REGEX.test(trimmed)) {
    errors.push(`${fieldName} may contain only letters, numbers, '.', '_', ':', and '-'.`);
    return null;
  }
  return trimmed;
}

/**
 * Validates and normalizes a single event object.
 * When `isDemoMode` is true, enforces the stricter `DEMO_ALLOWED_SERVICES` allowlist.
 */
export function validateEventPayload(raw, options = {}) {
  const { isDemoMode = false, nowIso = new Date().toISOString() } = options;
  const errors = [];

  if (!isPlainObject(raw)) {
    return { valid: false, errors: ['Event payload must be a JSON object.'], event: null };
  }

  const transactionId = typeof raw.transaction_id === 'string' ? raw.transaction_id.trim().toLowerCase() : '';
  if (!isValidUuid(transactionId)) {
    errors.push('transaction_id must be a valid UUID.');
  }

  const eventId = raw.event_id !== undefined && raw.event_id !== null && raw.event_id !== ''
    ? (typeof raw.event_id === 'string' ? raw.event_id.trim().toLowerCase() : '')
    : crypto.randomUUID();
  if (!isValidUuid(eventId)) {
    errors.push('event_id must be a valid UUID.');
  }

  const serviceName = validateIdentifier(raw.service_name, 'service_name', MAX_STRING_LENGTHS.service_name, errors, true);
  if (isDemoMode && serviceName && !DEMO_ALLOWED_SERVICES.includes(serviceName)) {
    errors.push(`service_name '${serviceName}' is not allowed in public demo mode.`);
  }

  const workflowName = validateIdentifier(
    raw.workflow_name ?? 'document_processing',
    'workflow_name',
    MAX_STRING_LENGTHS.workflow_name,
    errors,
    true,
  );

  const scenarioTag = validateIdentifier(
    raw.scenario_tag,
    'scenario_tag',
    MAX_STRING_LENGTHS.scenario_tag,
    errors,
    false,
  );

  const stepName = validateIdentifier(raw.step_name, 'step_name', MAX_STRING_LENGTHS.step_name, errors, true);
  const eventType = validateIdentifier(raw.event_type, 'event_type', MAX_STRING_LENGTHS.event_type, errors, true);

  const level = typeof raw.level === 'string' ? raw.level.trim().toLowerCase() : '';
  if (!ALLOWED_LEVELS.includes(level)) {
    errors.push(`level must be one of: ${ALLOWED_LEVELS.join(', ')}.`);
  }

  const status = typeof raw.status === 'string' ? raw.status.trim().toLowerCase() : '';
  if (!ALLOWED_STATUSES.includes(status)) {
    errors.push(`status must be one of: ${ALLOWED_STATUSES.join(', ')}.`);
  }

  let message = '';
  if (typeof raw.message !== 'string' || raw.message.trim().length === 0) {
    errors.push('message is required and must be a non-empty string.');
  } else {
    message = raw.message.trim();
    if (message.length > MAX_STRING_LENGTHS.message) {
      errors.push(`message exceeds max length of ${MAX_STRING_LENGTHS.message}.`);
    }
  }

  let errorCode = null;
  if (raw.error_code !== undefined && raw.error_code !== null && raw.error_code !== '') {
    if (typeof raw.error_code !== 'string') {
      errors.push('error_code must be a string.');
    } else {
      const normalized = raw.error_code.trim().toUpperCase();
      if (normalized.length > MAX_STRING_LENGTHS.error_code || !ERROR_CODE_REGEX.test(normalized)) {
        errors.push('error_code must contain only uppercase letters, numbers, "_", ".", or "-".');
      } else {
        errorCode = normalized;
      }
    }
  }

  let metadataJson = null;
  if (raw.metadata !== undefined && raw.metadata !== null) {
    if (!isPlainObject(raw.metadata)) {
      errors.push('metadata must be a JSON object.');
    } else if (hasUnsafeDepthOrKeys(raw.metadata)) {
      errors.push('metadata contains disallowed keys or exceeds nesting/entry limits.');
    } else {
      const serialized = JSON.stringify(raw.metadata);
      if (new TextEncoder().encode(serialized).byteLength > MAX_METADATA_BYTES) {
        errors.push(`metadata exceeds max size of ${MAX_METADATA_BYTES} bytes.`);
      } else {
        metadataJson = serialized;
      }
    }
  }

  const occurredAt = normalizeIsoTimestamp(raw.occurred_at, 'occurred_at', errors, nowIso);

  let sequenceNo = 0;
  if (raw.sequence_no !== undefined && raw.sequence_no !== null) {
    if (!Number.isInteger(raw.sequence_no) || raw.sequence_no < 0 || raw.sequence_no > 100000) {
      errors.push('sequence_no must be an integer between 0 and 100000.');
    } else {
      sequenceNo = raw.sequence_no;
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors, event: null };
  }

  return {
    valid: true,
    errors: [],
    event: {
      event_id: eventId,
      transaction_id: transactionId,
      service_name: serviceName,
      workflow_name: workflowName,
      scenario_tag: scenarioTag,
      step_name: stepName,
      event_type: eventType,
      level,
      status,
      message,
      error_code: errorCode,
      metadata_json: metadataJson,
      occurred_at: occurredAt,
      received_at: nowIso,
      sequence_no: sequenceNo,
    },
  };
}

/**
 * Validates a batch ingestion payload `{ events: [...] }`.
 */
export function validateBatchPayload(raw, options = {}) {
  if (!isPlainObject(raw) || !Array.isArray(raw.events)) {
    return { valid: false, errors: ['Payload must contain an "events" array.'], events: [] };
  }
  if (raw.events.length === 0) {
    return { valid: false, errors: ['"events" array must not be empty.'], events: [] };
  }
  if (raw.events.length > MAX_BATCH_SIZE) {
    return { valid: false, errors: [`Batch exceeds max size of ${MAX_BATCH_SIZE} events.`], events: [] };
  }

  const events = [];
  const errors = [];
  for (let i = 0; i < raw.events.length; i += 1) {
    const result = validateEventPayload(raw.events[i], options);
    if (!result.valid) {
      errors.push(`events[${i}]: ${result.errors.join(' ')}`);
    } else {
      events.push(result.event);
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors, events: [] };
  }

  return { valid: true, errors: [], events };
}

/**
 * Safely reads and JSON-parses a request body while enforcing a hard byte limit.
 */
export async function parseJsonBodyWithLimit(request, maxBytes = MAX_REQUEST_BYTES) {
  const contentType = request.headers.get('Content-Type') || '';
  if (!contentType.toLowerCase().includes('application/json')) {
    return { ok: false, status: 415, code: 'UNSUPPORTED_MEDIA_TYPE', message: 'Content-Type must be application/json.' };
  }

  const contentLengthHeader = request.headers.get('Content-Length');
  if (contentLengthHeader) {
    const declaredLength = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      return { ok: false, status: 413, code: 'PAYLOAD_TOO_LARGE', message: `Request body exceeds ${maxBytes} bytes.` };
    }
  }

  const rawText = await request.text();
  const actualBytes = new TextEncoder().encode(rawText).byteLength;
  if (actualBytes > maxBytes) {
    return { ok: false, status: 413, code: 'PAYLOAD_TOO_LARGE', message: `Request body exceeds ${maxBytes} bytes.` };
  }

  if (rawText.trim().length === 0) {
    return { ok: false, status: 400, code: 'EMPTY_BODY', message: 'Request body cannot be empty.' };
  }

  try {
    const data = JSON.parse(rawText);
    return { ok: true, data };
  } catch {
    return { ok: false, status: 400, code: 'INVALID_JSON', message: 'Request body must be valid JSON.' };
  }
}

export function validateBatchSizeLimit(request) {
  return parseJsonBodyWithLimit(request, MAX_BATCH_REQUEST_BYTES);
}

/**
 * Validates GET /api/transactions query filters.
 */
export function parseTransactionFilters(searchParams) {
  const errors = [];
  const filters = {
    status: null,
    service: null,
    scenario: null,
    search: null,
    from: null,
    to: null,
    limit: 25,
    offset: 0,
  };

  const status = searchParams.get('status')?.trim().toLowerCase();
  if (status) {
    if (!ALLOWED_TRANSACTION_STATUSES.includes(status)) {
      errors.push(`status must be one of: ${ALLOWED_TRANSACTION_STATUSES.join(', ')}.`);
    } else {
      filters.status = status;
    }
  }

  const service = searchParams.get('service')?.trim();
  if (service) {
    if (service.length > MAX_STRING_LENGTHS.service_name || !IDENTIFIER_REGEX.test(service)) {
      errors.push('Invalid service filter.');
    } else {
      filters.service = service;
    }
  }

  const scenario = searchParams.get('scenario')?.trim();
  if (scenario) {
    if (scenario.length > MAX_STRING_LENGTHS.scenario_tag || !IDENTIFIER_REGEX.test(scenario)) {
      errors.push('Invalid scenario filter.');
    } else {
      filters.scenario = scenario;
    }
  }

  const search = searchParams.get('search')?.trim();
  if (search) {
    filters.search = search.slice(0, MAX_STRING_LENGTHS.search);
  }

  const from = searchParams.get('from')?.trim();
  if (from) {
    if (!ISO_DATE_REGEX.test(from) || !Number.isFinite(Date.parse(from))) {
      errors.push('from must be a valid ISO-8601 timestamp.');
    } else {
      filters.from = new Date(Date.parse(from)).toISOString();
    }
  }

  const to = searchParams.get('to')?.trim();
  if (to) {
    if (!ISO_DATE_REGEX.test(to) || !Number.isFinite(Date.parse(to))) {
      errors.push('to must be a valid ISO-8601 timestamp.');
    } else {
      filters.to = new Date(Date.parse(to)).toISOString();
    }
  }

  const limitParam = searchParams.get('limit');
  if (limitParam !== null && limitParam !== '') {
    const parsed = Number.parseInt(limitParam, 10);
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 100) {
      errors.push('limit must be an integer between 1 and 100.');
    } else {
      filters.limit = parsed;
    }
  }

  const offsetParam = searchParams.get('offset');
  if (offsetParam !== null && offsetParam !== '') {
    const parsed = Number.parseInt(offsetParam, 10);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 10000) {
      errors.push('offset must be an integer between 0 and 10000.');
    } else {
      filters.offset = parsed;
    }
  }

  return { valid: errors.length === 0, errors, filters };
}

/**
 * Validates GET /api/failures query filters.
 */
export function parseFailureFilters(searchParams) {
  const errors = [];
  const filters = {
    severity: null,
    category: null,
    rule_code: null,
    limit: 25,
    offset: 0,
  };

  const severity = searchParams.get('severity')?.trim().toLowerCase();
  if (severity) {
    if (!ALLOWED_SEVERITIES.includes(severity)) {
      errors.push(`severity must be one of: ${ALLOWED_SEVERITIES.join(', ')}.`);
    } else {
      filters.severity = severity;
    }
  }

  const category = searchParams.get('category')?.trim().toLowerCase();
  if (category) {
    if (!ALLOWED_FAILURE_CATEGORIES.includes(category)) {
      errors.push(`category must be one of: ${ALLOWED_FAILURE_CATEGORIES.join(', ')}.`);
    } else {
      filters.category = category;
    }
  }

  const ruleCode = searchParams.get('rule_code')?.trim().toUpperCase();
  if (ruleCode) {
    if (ruleCode.length > 64 || !ERROR_CODE_REGEX.test(ruleCode)) {
      errors.push('Invalid rule_code filter.');
    } else {
      filters.rule_code = ruleCode;
    }
  }

  const limitParam = searchParams.get('limit');
  if (limitParam !== null && limitParam !== '') {
    const parsed = Number.parseInt(limitParam, 10);
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 100) {
      errors.push('limit must be an integer between 1 and 100.');
    } else {
      filters.limit = parsed;
    }
  }

  const offsetParam = searchParams.get('offset');
  if (offsetParam !== null && offsetParam !== '') {
    const parsed = Number.parseInt(offsetParam, 10);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 10000) {
      errors.push('offset must be an integer between 0 and 10000.');
    } else {
      filters.offset = parsed;
    }
  }

  return { valid: errors.length === 0, errors, filters };
}
