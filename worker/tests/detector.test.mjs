import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { analyzeTransaction, buildTimeline } from '../src/detector.js';

const TX_ID = '550e8400-e29b-41d4-a716-446655440001';

function makeEvt(seq, step, eventType, overrides = {}) {
  const baseMs = Date.parse('2026-12-22T10:00:00.000Z');
  return {
    id: seq,
    event_id: `6ba7b810-9dad-11d1-80b4-00c04fd4000${seq}`,
    transaction_id: TX_ID,
    service_name: 'docuflow-web',
    workflow_name: 'document_processing',
    step_name: step,
    event_type: eventType,
    level: 'info',
    status: 'succeeded',
    message: `Executed ${step}`,
    error_code: null,
    metadata_json: null,
    occurred_at: new Date(baseMs + seq * 1000).toISOString(),
    received_at: new Date(baseMs + seq * 1000).toISOString(),
    sequence_no: seq,
    ...overrides,
  };
}

describe('detector.js', () => {
  it('reconstructs chronological timeline with delta_ms and offset_ms even when unsorted', () => {
    const events = [
      makeEvt(3, 'file_uploaded', 'file_uploaded'),
      makeEvt(1, 'workflow_started', 'workflow_started', { status: 'started' }),
      makeEvt(2, 'file_validated', 'file_validated'),
    ];
    const timeline = buildTimeline(events);
    assert.deepEqual(
      timeline.map((e) => e.step_name),
      ['workflow_started', 'file_validated', 'file_uploaded'],
    );
    assert.equal(timeline[0].delta_ms, 0);
    assert.equal(timeline[1].delta_ms, 1000);
    assert.equal(timeline[2].offset_ms, 2000);
  });

  it('classifies Normal Operation scenario as completed with zero findings', () => {
    const events = [
      makeEvt(1, 'workflow_started', 'workflow_started', { status: 'started' }),
      makeEvt(2, 'file_validated', 'file_validated'),
      makeEvt(3, 'file_uploaded', 'file_uploaded'),
      makeEvt(4, 'file_parsed', 'file_parsed'),
      makeEvt(5, 'metadata_indexed', 'metadata_indexed'),
      makeEvt(6, 'storage_committed', 'storage_committed'),
      makeEvt(7, 'workflow_completed', 'workflow_completed'),
    ];
    const result = analyzeTransaction(events, {
      nowMs: Date.parse('2026-12-22T10:05:00.000Z'),
      incompleteTimeoutSeconds: 30,
    });
    assert.equal(result.status, 'completed');
    assert.equal(result.findings.length, 0);
    assert.equal(result.error_count, 0);
    assert.equal(result.duration_ms, 6000);
  });

  it('detects File Processing Failure via RULE_EXPLICIT_ERROR', () => {
    const events = [
      makeEvt(1, 'workflow_started', 'workflow_started', { status: 'started' }),
      makeEvt(2, 'file_validated', 'file_validated'),
      makeEvt(3, 'file_uploaded', 'file_uploaded'),
      makeEvt(4, 'file_parsed', 'file_parse_failed', {
        level: 'error',
        status: 'failed',
        error_code: 'FILE_PARSE_ERROR',
        message: 'Malformed PDF header at byte 0',
      }),
      makeEvt(5, 'workflow_failed', 'workflow_failed', {
        level: 'error',
        status: 'failed',
        error_code: 'FILE_PARSE_ERROR',
        message: 'Workflow aborted after parsing failure',
      }),
    ];
    const result = analyzeTransaction(events, {
      nowMs: Date.parse('2026-12-22T10:00:10.000Z'),
      incompleteTimeoutSeconds: 30,
    });
    assert.equal(result.status, 'failed');
    const rule = result.findings.find((f) => f.rule_code === 'RULE_EXPLICIT_ERROR');
    assert.ok(rule);
    assert.equal(rule.failure_category, 'processing_error');
    assert.equal(rule.severity, 'high');
    assert.equal(rule.evidence.step_name, 'file_parsed');
  });

  it('keeps an active transaction in_progress before 30s timeout and flags incomplete after 30s', () => {
    const events = [
      makeEvt(1, 'workflow_started', 'workflow_started', { status: 'started' }),
      makeEvt(2, 'file_validated', 'file_validated'),
      makeEvt(3, 'file_uploaded', 'file_uploaded'),
    ];

    const early = analyzeTransaction(events, {
      nowMs: Date.parse('2026-12-22T10:00:15.000Z'),
      incompleteTimeoutSeconds: 30,
    });
    assert.equal(early.status, 'in_progress');
    assert.equal(early.findings.length, 0);

    const late = analyzeTransaction(events, {
      nowMs: Date.parse('2026-12-22T10:00:45.000Z'),
      incompleteTimeoutSeconds: 30,
    });
    assert.equal(late.status, 'incomplete');
    const interruption = late.findings.find((f) => f.rule_code === 'RULE_UNEXPECTED_INTERRUPTION');
    assert.ok(interruption);
    assert.equal(interruption.evidence.last_step, 'file_uploaded');
    assert.equal(interruption.evidence.expected_next_step, 'file_parsed');
  });

  it('detects skipped required steps, warning spikes, and high latency', () => {
    const baseMs = Date.parse('2026-12-22T10:00:00.000Z');
    const events = [
      makeEvt(1, 'workflow_started', 'workflow_started', {
        status: 'started',
        level: 'warn',
        occurred_at: new Date(baseMs).toISOString(),
      }),
      makeEvt(2, 'file_uploaded', 'file_uploaded', {
        level: 'warn',
        occurred_at: new Date(baseMs + 15000).toISOString(),
      }),
      makeEvt(3, 'workflow_completed', 'workflow_completed', {
        occurred_at: new Date(baseMs + 16000).toISOString(),
      }),
    ];
    const result = analyzeTransaction(events, { nowMs: baseMs + 20000, incompleteTimeoutSeconds: 30 });
    const ruleCodes = result.findings.map((f) => f.rule_code);
    assert.ok(ruleCodes.includes('RULE_MISSING_REQUIRED_STEP'));
    assert.ok(ruleCodes.includes('RULE_WARNING_SPIKE'));
    assert.ok(ruleCodes.includes('RULE_HIGH_LATENCY_STEP'));
    assert.equal(result.status, 'completed');
  });
});
