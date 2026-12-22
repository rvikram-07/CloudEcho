import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  isValidUuid,
  parseFailureFilters,
  parseTransactionFilters,
  validateBatchPayload,
  validateEventPayload,
} from '../src/validator.js';

const VALID_TX_ID = '550e8400-e29b-41d4-a716-446655440000';
const VALID_EVENT_ID = '6ba7b810-9dad-11d1-80b4-00c04fd430c8';

function makeValidEvent(overrides = {}) {
  return {
    transaction_id: VALID_TX_ID,
    event_id: VALID_EVENT_ID,
    service_name: 'docuflow-web',
    workflow_name: 'document_processing',
    step_name: 'file_validated',
    event_type: 'file_validated',
    level: 'info',
    status: 'succeeded',
    message: 'PDF document validated successfully.',
    occurred_at: new Date().toISOString(),
    metadata: { filename: 'report.pdf', size_kb: 420 },
    sequence_no: 2,
    ...overrides,
  };
}

describe('validator.js', () => {
  it('validates a well-formed UUID', () => {
    assert.equal(isValidUuid(VALID_TX_ID), true);
    assert.equal(isValidUuid('not-a-uuid'), false);
    assert.equal(isValidUuid(''), false);
  });

  it('accepts a valid event payload in demo mode', () => {
    const result = validateEventPayload(makeValidEvent(), { isDemoMode: true });
    assert.equal(result.valid, true);
    assert.equal(result.errors.length, 0);
    assert.equal(result.event.service_name, 'docuflow-web');
    assert.equal(result.event.level, 'info');
  });

  it('auto-generates event_id when omitted', () => {
    const payload = makeValidEvent();
    delete payload.event_id;
    const result = validateEventPayload(payload);
    assert.equal(result.valid, true);
    assert.equal(isValidUuid(result.event.event_id), true);
  });

  it('rejects disallowed service_name in demo mode but allows it for API-key mode', () => {
    const payload = makeValidEvent({ service_name: 'internal-billing-svc' });
    const demoResult = validateEventPayload(payload, { isDemoMode: true });
    assert.equal(demoResult.valid, false);
    assert.ok(demoResult.errors.some((e) => e.includes('not allowed in public demo mode')));

    const apiKeyResult = validateEventPayload(payload, { isDemoMode: false });
    assert.equal(apiKeyResult.valid, true);
  });

  it('rejects invalid enums, bad UUIDs, and empty message', () => {
    const payload = makeValidEvent({
      transaction_id: 'bad-id',
      level: 'critical', // not in allowed event levels
      status: 'done', // invalid enum
      message: '   ',
    });
    const result = validateEventPayload(payload);
    assert.equal(result.valid, false);
    assert.ok(result.errors.length >= 4);
  });

  it('rejects metadata with forbidden prototype-pollution keys or excessive depth', () => {
    const protoPayload = JSON.parse('{"__proto__":{"polluted":true}}');
    const result1 = validateEventPayload(makeValidEvent({ metadata: protoPayload }));
    assert.equal(result1.valid, false);

    const deepMeta = { a: { b: { c: { d: { e: { f: 1 } } } } } };
    const result2 = validateEventPayload(makeValidEvent({ metadata: deepMeta }));
    assert.equal(result2.valid, false);
  });

  it('rejects oversized metadata > 8 KB', () => {
    const huge = { blob: 'x'.repeat(9000) };
    const result = validateEventPayload(makeValidEvent({ metadata: huge }));
    assert.equal(result.valid, false);
    assert.ok(result.errors.some((e) => e.includes('exceeds max size')));
  });

  it('safely treats SQL-injection-like message strings as plain data (parameterized at DB layer)', () => {
    const payload = makeValidEvent({ message: "File 'report.pdf'; DROP TABLE events; --" });
    const result = validateEventPayload(payload);
    assert.equal(result.valid, true);
    assert.equal(result.event.message, "File 'report.pdf'; DROP TABLE events; --");
  });

  it('validates batch payloads and enforces size cap', () => {
    const good = validateBatchPayload({ events: [makeValidEvent()] });
    assert.equal(good.valid, true);
    assert.equal(good.events.length, 1);

    const empty = validateBatchPayload({ events: [] });
    assert.equal(empty.valid, false);

    const tooMany = Array.from({ length: 26 }, () => makeValidEvent());
    const overflow = validateBatchPayload({ events: tooMany });
    assert.equal(overflow.valid, false);
  });

  it('parses transaction and failure filters strictly', () => {
    const txOk = parseTransactionFilters(new URLSearchParams('status=failed&limit=10&offset=0'));
    assert.equal(txOk.valid, true);
    assert.equal(txOk.filters.status, 'failed');
    assert.equal(txOk.filters.limit, 10);

    const txBad = parseTransactionFilters(new URLSearchParams('status=bogus&limit=999'));
    assert.equal(txBad.valid, false);

    const failOk = parseFailureFilters(new URLSearchParams('severity=critical&category=storage_error'));
    assert.equal(failOk.valid, true);
    assert.equal(failOk.filters.severity, 'critical');

    const failBad = parseFailureFilters(new URLSearchParams('severity=extreme'));
    assert.equal(failBad.valid, false);
  });
});
