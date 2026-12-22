/**
 * CloudEcho Rule-Based Failure & Interruption Detection Engine.
 *
 * Pure deterministic analysis — easy to test and explain.
 * Importantly, this engine NEVER reads `scenario_tag`; it derives all findings
 * solely from observed events, error codes, statuses, sequence order, and timing.
 */

import {
  DEFAULT_INCOMPLETE_TIMEOUT_SECONDS,
  DOCUMENT_WORKFLOW_STEPS,
  ERROR_CAUSE_MAP,
  HIGH_LATENCY_THRESHOLD_MS,
  REQUIRED_COMPLETION_STEPS,
  WARNING_SPIKE_THRESHOLD,
} from './config.js';

function inferErrorCause(event) {
  if (event.error_code && ERROR_CAUSE_MAP[event.error_code]) {
    return ERROR_CAUSE_MAP[event.error_code];
  }

  const msg = `${event.message || ''} ${event.step_name || ''}`.toLowerCase();

  if (msg.includes('storage') || msg.includes('disk') || msg.includes('bucket') || msg.includes('commit')) {
    return {
      category: 'storage_error',
      severity: event.level === 'fatal' ? 'critical' : 'high',
      title: `Storage Failure at '${event.step_name}'`,
      probable_cause: `A failure occurred while persisting data during step '${event.step_name}'.`,
      recommendation: 'Verify cloud storage/database availability, quotas, and retry policies.',
    };
  }
  if (msg.includes('validat') || msg.includes('unsupported') || msg.includes('format') || msg.includes('mime')) {
    return {
      category: 'validation_error',
      severity: 'high',
      title: `Validation Failure at '${event.step_name}'`,
      probable_cause: `Input validation rejected the payload during step '${event.step_name}'.`,
      recommendation: 'Check input constraints and provide clearer pre-submission validation.',
    };
  }
  if (msg.includes('timeout') || msg.includes('timed out') || msg.includes('deadline')) {
    return {
      category: 'timeout',
      severity: 'high',
      title: `Timeout at '${event.step_name}'`,
      probable_cause: `Step '${event.step_name}' exceeded its execution time limit before returning a result.`,
      recommendation: 'Profile downstream latency and configure bounded retries with backoff.',
    };
  }
  if (msg.includes('auth') || msg.includes('permission') || msg.includes('unauthorized') || msg.includes('forbidden')) {
    return {
      category: 'auth_error',
      severity: 'high',
      title: `Authorization Failure at '${event.step_name}'`,
      probable_cause: `Access control blocked execution at step '${event.step_name}'.`,
      recommendation: 'Confirm credentials, roles, and token expiration handling.',
    };
  }
  if (msg.includes('parse') || msg.includes('corrupt') || msg.includes('decode') || msg.includes('checksum')) {
    return {
      category: 'processing_error',
      severity: event.level === 'fatal' ? 'critical' : 'high',
      title: `File Processing Failure at '${event.step_name}'`,
      probable_cause: `The application encountered a processing fault while executing '${event.step_name}'.`,
      recommendation: 'Inspect input integrity and parser error handling for malformed documents.',
    };
  }

  return {
    category: 'runtime_error',
    severity: event.level === 'fatal' ? 'critical' : 'high',
    title: `Operation Failed at '${event.step_name}'`,
    probable_cause: `Step '${event.step_name}' reported an explicit failure: ${event.message}`,
    recommendation: 'Review the triggering event metadata and neighboring timeline steps to isolate the root cause.',
  };
}

/**
 * Sorts events chronologically and attaches `delta_ms` (time elapsed since prior event).
 */
export function buildTimeline(events) {
  const sorted = [...events].sort((a, b) => {
    const tA = Date.parse(a.occurred_at) || 0;
    const tB = Date.parse(b.occurred_at) || 0;
    if (tA !== tB) return tA - tB;
    const sA = a.sequence_no ?? 0;
    const sB = b.sequence_no ?? 0;
    if (sA !== sB) return sA - sB;
    return (a.id ?? 0) - (b.id ?? 0);
  });

  let prevMs = null;
  let startMs = null;
  return sorted.map((evt, index) => {
    const currentMs = Date.parse(evt.occurred_at) || 0;
    if (index === 0) startMs = currentMs;
    const deltaMs = prevMs === null ? 0 : Math.max(0, currentMs - prevMs);
    const offsetMs = startMs === null ? 0 : Math.max(0, currentMs - startMs);
    prevMs = currentMs;

    let metadata = null;
    if (typeof evt.metadata_json === 'string' && evt.metadata_json.length > 0) {
      try {
        metadata = JSON.parse(evt.metadata_json);
      } catch {
        metadata = { raw: evt.metadata_json };
      }
    }

    return {
      ...evt,
      delta_ms: deltaMs,
      offset_ms: offsetMs,
      metadata,
    };
  });
}

function findNextExpectedStep(lastStep) {
  const idx = DOCUMENT_WORKFLOW_STEPS.indexOf(lastStep);
  if (idx >= 0 && idx < DOCUMENT_WORKFLOW_STEPS.length - 1) {
    return DOCUMENT_WORKFLOW_STEPS[idx + 1];
  }
  return 'workflow_completed';
}

/**
 * Evaluates a transaction's event list and computes:
 * - Derived transaction status (`failed` > `incomplete` > `completed` > `in_progress`)
 * - Summary counters (`duration_ms`, `event_count`, `error_count`, `warning_count`, `last_step`, `ended_at`)
 * - Deterministic rule-based `findings` array for `failure_analyses`
 */
export function analyzeTransaction(events, options = {}) {
  const {
    nowMs = Date.now(),
    incompleteTimeoutSeconds = DEFAULT_INCOMPLETE_TIMEOUT_SECONDS,
    detectedAtIso = new Date(nowMs).toISOString(),
  } = options;

  if (!Array.isArray(events) || events.length === 0) {
    return {
      status: 'in_progress',
      started_at: detectedAtIso,
      last_event_at: detectedAtIso,
      ended_at: null,
      duration_ms: 0,
      event_count: 0,
      error_count: 0,
      warning_count: 0,
      last_step: null,
      findings: [],
    };
  }

  const timeline = buildTimeline(events);
  const firstEvent = timeline[0];
  const lastEvent = timeline[timeline.length - 1];
  const startMs = Date.parse(firstEvent.occurred_at) || nowMs;
  const lastMs = Date.parse(lastEvent.occurred_at) || nowMs;
  const durationMs = Math.max(0, lastMs - startMs);

  const errorEvents = timeline.filter(
    (e) => e.level === 'error' || e.level === 'fatal' || e.status === 'failed',
  );
  const warningEvents = timeline.filter((e) => e.level === 'warn');

  const hasCompletedEvent = timeline.some(
    (e) => e.event_type === 'workflow_completed' && e.status === 'succeeded',
  );
  const hasFailedTerminal = timeline.some(
    (e) => e.event_type === 'workflow_failed' || e.event_type === 'workflow_cancelled',
  );

  const findings = [];

  // RULE 1: Explicit Error / Failure Event
  if (errorEvents.length > 0) {
    const primary = errorEvents.find((e) => e.step_name !== 'workflow_failed') || errorEvents[0];
    const cause = inferErrorCause(primary);
    findings.push({
      transaction_id: firstEvent.transaction_id,
      trigger_event_id: primary.event_id,
      rule_code: 'RULE_EXPLICIT_ERROR',
      failure_category: cause.category,
      severity: cause.severity,
      title: cause.title,
      probable_cause: cause.probable_cause,
      recommendation: cause.recommendation,
      evidence: {
        error_code: primary.error_code || null,
        step_name: primary.step_name,
        event_type: primary.event_type,
        level: primary.level,
        message: primary.message,
        error_event_count: errorEvents.length,
      },
      detected_at: detectedAtIso,
    });
  }

  // RULE 2: Missing Required Step before Completion
  const observedSteps = new Set(timeline.map((e) => e.step_name));
  const isDocWorkflow = firstEvent.workflow_name === 'document_processing';
  if (hasCompletedEvent && isDocWorkflow) {
    const missingSteps = REQUIRED_COMPLETION_STEPS.filter((step) => !observedSteps.has(step));
    if (missingSteps.length > 0) {
      findings.push({
        transaction_id: firstEvent.transaction_id,
        trigger_event_id: lastEvent.event_id,
        rule_code: 'RULE_MISSING_REQUIRED_STEP',
        failure_category: 'sequence_anomaly',
        severity: 'medium',
        title: 'Required Workflow Step Skipped',
        probable_cause: `Transaction reported completion without executing required step(s): ${missingSteps.join(', ')}.`,
        recommendation: 'Audit workflow orchestration gates to guarantee mandatory steps cannot be bypassed.',
        evidence: {
          missing_steps: missingSteps,
          observed_steps: Array.from(observedSteps),
        },
        detected_at: detectedAtIso,
      });
    }
  }

  // RULE 3: Unexpected Interruption (stale in_progress transaction without terminal event)
  const idleMs = Math.max(0, nowMs - lastMs);
  const timeoutMs = incompleteTimeoutSeconds * 1000;
  const isTerminal = hasCompletedEvent || hasFailedTerminal || errorEvents.length > 0;
  const isIncomplete = !isTerminal && idleMs >= timeoutMs;

  if (isIncomplete) {
    const expectedNextStep = findNextExpectedStep(lastEvent.step_name);
    const idleSeconds = Math.round(idleMs / 1000);
    findings.push({
      transaction_id: firstEvent.transaction_id,
      trigger_event_id: lastEvent.event_id,
      rule_code: 'RULE_UNEXPECTED_INTERRUPTION',
      failure_category: 'interruption',
      severity: 'high',
      title: 'Unexpected Workflow Interruption',
      probable_cause: `No completion or failure event arrived for ${idleSeconds}s after step '${lastEvent.step_name}'. Execution likely halted before '${expectedNextStep}' due to a client crash, browser tab close, process termination, or network disconnect.`,
      recommendation: `Inspect connectivity and lifecycle logs around '${lastEvent.step_name}' and consider adding heartbeat/timeout recovery handlers.`,
      evidence: {
        last_step: lastEvent.step_name,
        expected_next_step: expectedNextStep,
        last_event_at: lastEvent.occurred_at,
        idle_seconds: idleSeconds,
        timeout_seconds: incompleteTimeoutSeconds,
      },
      detected_at: detectedAtIso,
    });
  }

  // RULE 4: Repeated Warnings / Degraded Stability
  if (warningEvents.length >= WARNING_SPIKE_THRESHOLD) {
    findings.push({
      transaction_id: firstEvent.transaction_id,
      trigger_event_id: warningEvents[warningEvents.length - 1].event_id,
      rule_code: 'RULE_WARNING_SPIKE',
      failure_category: 'warning_spike',
      severity: 'medium',
      title: 'Repeated Warnings Detected',
      probable_cause: `${warningEvents.length} warning events were recorded within this transaction, indicating retries or degraded runtime conditions.`,
      recommendation: 'Inspect warning metadata to resolve underlying instability before it escalates to failures.',
      evidence: {
        warning_count: warningEvents.length,
        warning_steps: warningEvents.map((e) => e.step_name),
      },
      detected_at: detectedAtIso,
    });
  }

  // RULE 5: High Step-to-Step Latency
  let slowestEvent = null;
  let prevStep = null;
  for (let i = 1; i < timeline.length; i += 1) {
    const candidate = timeline[i];
    if (candidate.delta_ms > HIGH_LATENCY_THRESHOLD_MS) {
      if (!slowestEvent || candidate.delta_ms > slowestEvent.delta_ms) {
        slowestEvent = candidate;
        prevStep = timeline[i - 1].step_name;
      }
    }
  }
  if (slowestEvent) {
    findings.push({
      transaction_id: firstEvent.transaction_id,
      trigger_event_id: slowestEvent.event_id,
      rule_code: 'RULE_HIGH_LATENCY_STEP',
      failure_category: 'latency_anomaly',
      severity: 'low',
      title: 'Elevated Inter-Step Latency',
      probable_cause: `Transition from '${prevStep}' to '${slowestEvent.step_name}' took ${(slowestEvent.delta_ms / 1000).toFixed(1)}s, exceeding the ${HIGH_LATENCY_THRESHOLD_MS / 1000}s threshold.`,
      recommendation: 'Check for blocking I/O, slow network uploads, or resource contention between these stages.',
      evidence: {
        from_step: prevStep,
        to_step: slowestEvent.step_name,
        delta_ms: slowestEvent.delta_ms,
        threshold_ms: HIGH_LATENCY_THRESHOLD_MS,
      },
      detected_at: detectedAtIso,
    });
  }

  // Status Precedence: failed > incomplete > completed > in_progress
  let derivedStatus = 'in_progress';
  let endedAt = null;
  if (errorEvents.length > 0 || hasFailedTerminal) {
    derivedStatus = 'failed';
    endedAt = lastEvent.occurred_at;
  } else if (isIncomplete) {
    derivedStatus = 'incomplete';
  } else if (hasCompletedEvent) {
    derivedStatus = 'completed';
    endedAt = lastEvent.occurred_at;
  }

  return {
    status: derivedStatus,
    started_at: firstEvent.occurred_at,
    last_event_at: lastEvent.occurred_at,
    ended_at: endedAt,
    duration_ms: durationMs,
    event_count: timeline.length,
    error_count: errorEvents.length,
    warning_count: warningEvents.length,
    last_step: lastEvent.step_name,
    findings,
  };
}
