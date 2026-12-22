/**
 * Parameterized Cloudflare D1 data access layer for CloudEcho.
 * Every query uses bound parameters (?1, ?2, ...) to eliminate SQL injection risk.
 */

import { analyzeTransaction, buildTimeline } from './detector.js';

function buildFailureUpsertStatement(db, finding) {
  return db
    .prepare(
      `INSERT INTO failure_analyses (
         transaction_id, trigger_event_id, rule_code, failure_category,
         severity, title, probable_cause, recommendation, evidence_json, detected_at
       ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
       ON CONFLICT(transaction_id, rule_code) DO UPDATE SET
         trigger_event_id = excluded.trigger_event_id,
         failure_category = excluded.failure_category,
         severity = excluded.severity,
         title = excluded.title,
         probable_cause = excluded.probable_cause,
         recommendation = excluded.recommendation,
         evidence_json = excluded.evidence_json,
         detected_at = excluded.detected_at`,
    )
    .bind(
      finding.transaction_id,
      finding.trigger_event_id || null,
      finding.rule_code,
      finding.failure_category,
      finding.severity,
      finding.title,
      finding.probable_cause,
      finding.recommendation,
      finding.evidence ? JSON.stringify(finding.evidence) : null,
      finding.detected_at,
    );
}

function buildTransactionUpdateStatement(db, transactionId, analysis, nowIso) {
  return db
    .prepare(
      `UPDATE transactions SET
         status = ?1,
         started_at = ?2,
         last_event_at = ?3,
         ended_at = ?4,
         duration_ms = ?5,
         event_count = ?6,
         error_count = ?7,
         warning_count = ?8,
         last_step = ?9,
         updated_at = ?10
       WHERE transaction_id = ?11`,
    )
    .bind(
      analysis.status,
      analysis.started_at,
      analysis.last_event_at,
      analysis.ended_at,
      analysis.duration_ms,
      analysis.event_count,
      analysis.error_count,
      analysis.warning_count,
      analysis.last_step,
      nowIso,
      transactionId,
    );
}

export async function checkHealth(db) {
  const result = await db.prepare('SELECT 1 AS ok').first();
  return result?.ok === 1;
}

/**
 * Re-evaluates a single transaction from persisted events, updates summary status,
 * and upserts any triggered rule-based failure findings.
 */
export async function evaluateAndPersistTransaction(db, transactionId, timeoutSeconds) {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const { results: events } = await db
    .prepare(
      `SELECT id, event_id, transaction_id, service_name, step_name, event_type,
              level, status, message, error_code, metadata_json,
              occurred_at, received_at, sequence_no
       FROM events
       WHERE transaction_id = ?1
       ORDER BY occurred_at ASC, sequence_no ASC, id ASC`,
    )
    .bind(transactionId)
    .all();

  if (!events || events.length === 0) {
    return null;
  }

  const analysis = analyzeTransaction(events, {
    nowMs,
    incompleteTimeoutSeconds: timeoutSeconds,
    detectedAtIso: nowIso,
  });

  const statements = [buildTransactionUpdateStatement(db, transactionId, analysis, nowIso)];
  for (const finding of analysis.findings) {
    statements.push(buildFailureUpsertStatement(db, finding));
  }
  // If a previously stale transaction later receives a valid completion event, clear stale interruption finding
  if (analysis.status !== 'incomplete') {
    statements.push(
      db
        .prepare('DELETE FROM failure_analyses WHERE transaction_id = ?1 AND rule_code = ?2')
        .bind(transactionId, 'RULE_UNEXPECTED_INTERRUPTION'),
    );
  }

  await db.batch(statements);
  return analysis;
}

/**
 * Persists a single validated event atomically, ensuring idempotency on `event_id`,
 * then updates the parent transaction summary and runs failure detection.
 */
export async function ingestSingleEvent(db, event, timeoutSeconds) {
  const nowIso = new Date().toISOString();

  const results = await db.batch([
    db
      .prepare(
        `INSERT INTO transactions (
           transaction_id, service_name, workflow_name, scenario_tag, status,
           started_at, last_event_at, ended_at, duration_ms,
           event_count, error_count, warning_count, last_step, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, 'in_progress', ?5, ?5, NULL, 0, 0, 0, 0, ?6, ?7, ?7)
         ON CONFLICT(transaction_id) DO UPDATE SET
           scenario_tag = COALESCE(transactions.scenario_tag, excluded.scenario_tag),
           updated_at = excluded.updated_at`,
      )
      .bind(
        event.transaction_id,
        event.service_name,
        event.workflow_name,
        event.scenario_tag,
        event.occurred_at,
        event.step_name,
        nowIso,
      ),
    db
      .prepare(
        `INSERT OR IGNORE INTO events (
           event_id, transaction_id, service_name, step_name, event_type,
           level, status, message, error_code, metadata_json,
           occurred_at, received_at, sequence_no
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)`,
      )
      .bind(
        event.event_id,
        event.transaction_id,
        event.service_name,
        event.step_name,
        event.event_type,
        event.level,
        event.status,
        event.message,
        event.error_code,
        event.metadata_json,
        event.occurred_at,
        event.received_at,
        event.sequence_no,
      ),
  ]);

  const insertedChanges = results[1]?.meta?.changes ?? 0;
  const duplicate = insertedChanges === 0;

  const analysis = await evaluateAndPersistTransaction(db, event.transaction_id, timeoutSeconds);

  return {
    duplicate,
    transaction_id: event.transaction_id,
    event_id: event.event_id,
    status: analysis?.status ?? 'in_progress',
    event_count: analysis?.event_count ?? 0,
    detected_rules: (analysis?.findings ?? []).map((f) => f.rule_code),
  };
}

/**
 * On-read sweep: transitions stale `in_progress` transactions past `timeoutSeconds`
 * into `incomplete` and persists RULE_UNEXPECTED_INTERRUPTION findings.
 */
export async function sweepStaleTransactions(db, timeoutSeconds) {
  const cutoffIso = new Date(Date.now() - timeoutSeconds * 1000).toISOString();

  const { results: staleRows } = await db
    .prepare(
      `SELECT transaction_id
       FROM transactions
       WHERE status = 'in_progress' AND last_event_at <= ?1
       ORDER BY last_event_at ASC
       LIMIT 25`,
    )
    .bind(cutoffIso)
    .all();

  if (!staleRows || staleRows.length === 0) {
    return 0;
  }

  let updated = 0;
  for (const row of staleRows) {
    await evaluateAndPersistTransaction(db, row.transaction_id, timeoutSeconds);
    updated += 1;
  }
  return updated;
}

/**
 * Queries live aggregated statistics for the CloudEcho dashboard.
 */
export async function getDashboardStats(db, timeoutSeconds) {
  await sweepStaleTransactions(db, timeoutSeconds);

  const [txTotals, eventTotals, failureByCategory, levelCounts, recentActivity] = await Promise.all([
    db
      .prepare(
        `SELECT
           COUNT(*) AS total_transactions,
           SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed_count,
           SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed_count,
           SUM(CASE WHEN status = 'incomplete' THEN 1 ELSE 0 END) AS incomplete_count,
           SUM(CASE WHEN status = 'in_progress' THEN 1 ELSE 0 END) AS in_progress_count,
           ROUND(AVG(CASE WHEN duration_ms > 0 THEN duration_ms END), 0) AS avg_duration_ms
         FROM transactions`,
      )
      .first(),
    db.prepare('SELECT COUNT(*) AS total_events FROM events').first(),
    db
      .prepare(
        `SELECT failure_category, severity, COUNT(*) AS count
         FROM failure_analyses
         GROUP BY failure_category, severity
         ORDER BY count DESC`,
      )
      .all(),
    db
      .prepare(
        `SELECT level, COUNT(*) AS count
         FROM events
         GROUP BY level`,
      )
      .all(),
    db
      .prepare(
        `SELECT substr(occurred_at, 1, 16) AS bucket_minute,
                COUNT(*) AS event_count,
                SUM(CASE WHEN level IN ('error', 'fatal') OR status = 'failed' THEN 1 ELSE 0 END) AS error_events
         FROM events
         GROUP BY bucket_minute
         ORDER BY bucket_minute DESC
         LIMIT 12`,
      )
      .all(),
  ]);

  const totalTx = txTotals?.total_transactions ?? 0;
  const completedCount = txTotals?.completed_count ?? 0;
  const failedCount = txTotals?.failed_count ?? 0;
  const incompleteCount = txTotals?.incomplete_count ?? 0;
  const inProgressCount = txTotals?.in_progress_count ?? 0;
  const failureRate = totalTx > 0 ? Number((((failedCount + incompleteCount) / totalTx) * 100).toFixed(1)) : 0;

  return {
    total_transactions: totalTx,
    completed_count: completedCount,
    failed_count: failedCount,
    incomplete_count: incompleteCount,
    in_progress_count: inProgressCount,
    failure_rate_percent: failureRate,
    total_events: eventTotals?.total_events ?? 0,
    avg_duration_ms: txTotals?.avg_duration_ms ?? 0,
    incomplete_timeout_seconds: timeoutSeconds,
    failures_by_category: failureByCategory?.results ?? [],
    events_by_level: levelCounts?.results ?? [],
    recent_activity: (recentActivity?.results ?? []).reverse(),
    generated_at: new Date().toISOString(),
  };
}

export async function listTransactions(db, filters, timeoutSeconds) {
  await sweepStaleTransactions(db, timeoutSeconds);

  const clauses = [];
  const params = [];

  if (filters.status) {
    params.push(filters.status);
    clauses.push(`t.status = ?${params.length}`);
  }
  if (filters.service) {
    params.push(filters.service);
    clauses.push(`t.service_name = ?${params.length}`);
  }
  if (filters.scenario) {
    params.push(filters.scenario);
    clauses.push(`t.scenario_tag = ?${params.length}`);
  }
  if (filters.from) {
    params.push(filters.from);
    clauses.push(`t.started_at >= ?${params.length}`);
  }
  if (filters.to) {
    params.push(filters.to);
    clauses.push(`t.started_at <= ?${params.length}`);
  }
  if (filters.search) {
    params.push(`%${filters.search}%`);
    const idx = params.length;
    clauses.push(`(t.transaction_id LIKE ?${idx} OR t.service_name LIKE ?${idx} OR t.last_step LIKE ?${idx} OR t.workflow_name LIKE ?${idx})`);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';

  const countResult = await db
    .prepare(`SELECT COUNT(*) AS total FROM transactions t ${whereSql}`)
    .bind(...params)
    .first();

  const limitIdx = params.length + 1;
  const offsetIdx = params.length + 2;

  const { results: rows } = await db
    .prepare(
      `SELECT
         t.transaction_id,
         t.service_name,
         t.workflow_name,
         t.scenario_tag,
         t.status,
         t.started_at,
         t.last_event_at,
         t.ended_at,
         t.duration_ms,
         t.event_count,
         t.error_count,
         t.warning_count,
         t.last_step,
         (SELECT COUNT(*) FROM failure_analyses fa WHERE fa.transaction_id = t.transaction_id) AS finding_count,
         (SELECT fa.title FROM failure_analyses fa WHERE fa.transaction_id = t.transaction_id ORDER BY CASE fa.severity WHEN 'critical' THEN 1 WHEN 'high' THEN 2 WHEN 'medium' THEN 3 ELSE 4 END LIMIT 1) AS primary_finding_title
       FROM transactions t
       ${whereSql}
       ORDER BY t.started_at DESC
       LIMIT ?${limitIdx} OFFSET ?${offsetIdx}`,
    )
    .bind(...params, filters.limit, filters.offset)
    .all();

  return {
    total: countResult?.total ?? 0,
    limit: filters.limit,
    offset: filters.offset,
    transactions: rows ?? [],
  };
}

export async function getTransactionDetail(db, transactionId, timeoutSeconds) {
  let tx = await db
    .prepare('SELECT * FROM transactions WHERE transaction_id = ?1')
    .bind(transactionId)
    .first();

  if (!tx) {
    return null;
  }

  if (tx.status === 'in_progress') {
    await evaluateAndPersistTransaction(db, transactionId, timeoutSeconds);
    tx = await db
      .prepare('SELECT * FROM transactions WHERE transaction_id = ?1')
      .bind(transactionId)
      .first();
  }

  const [{ results: rawEvents }, { results: rawFindings }] = await Promise.all([
    db
      .prepare(
        `SELECT id, event_id, transaction_id, service_name, step_name, event_type,
                level, status, message, error_code, metadata_json,
                occurred_at, received_at, sequence_no
         FROM events
         WHERE transaction_id = ?1
         ORDER BY occurred_at ASC, sequence_no ASC, id ASC`,
      )
      .bind(transactionId)
      .all(),
    db
      .prepare(
        `SELECT id, transaction_id, trigger_event_id, rule_code, failure_category,
                severity, title, probable_cause, recommendation, evidence_json, detected_at
         FROM failure_analyses
         WHERE transaction_id = ?1
         ORDER BY CASE severity
           WHEN 'critical' THEN 1
           WHEN 'high' THEN 2
           WHEN 'medium' THEN 3
           ELSE 4
         END, detected_at DESC`,
      )
      .bind(transactionId)
      .all(),
  ]);

  const timeline = buildTimeline(rawEvents ?? []);
  const findings = (rawFindings ?? []).map((f) => {
    let evidence = null;
    if (f.evidence_json) {
      try {
        evidence = JSON.parse(f.evidence_json);
      } catch {
        evidence = { raw: f.evidence_json };
      }
    }
    return { ...f, evidence };
  });

  return {
    transaction: tx,
    timeline,
    findings,
  };
}

export async function listFailures(db, filters, timeoutSeconds) {
  await sweepStaleTransactions(db, timeoutSeconds);

  const clauses = [];
  const params = [];

  if (filters.severity) {
    params.push(filters.severity);
    clauses.push(`fa.severity = ?${params.length}`);
  }
  if (filters.category) {
    params.push(filters.category);
    clauses.push(`fa.failure_category = ?${params.length}`);
  }
  if (filters.rule_code) {
    params.push(filters.rule_code);
    clauses.push(`fa.rule_code = ?${params.length}`);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const countResult = await db
    .prepare(`SELECT COUNT(*) AS total FROM failure_analyses fa ${whereSql}`)
    .bind(...params)
    .first();

  const limitIdx = params.length + 1;
  const offsetIdx = params.length + 2;

  const { results: rows } = await db
    .prepare(
      `SELECT fa.id, fa.transaction_id, fa.trigger_event_id, fa.rule_code,
              fa.failure_category, fa.severity, fa.title, fa.probable_cause,
              fa.recommendation, fa.evidence_json, fa.detected_at,
              t.service_name, t.workflow_name, t.status AS transaction_status, t.last_step
       FROM failure_analyses fa
       INNER JOIN transactions t ON t.transaction_id = fa.transaction_id
       ${whereSql}
       ORDER BY fa.detected_at DESC
       LIMIT ?${limitIdx} OFFSET ?${offsetIdx}`,
    )
    .bind(...params, filters.limit, filters.offset)
    .all();

  const failures = (rows ?? []).map((row) => {
    let evidence = null;
    if (row.evidence_json) {
      try {
        evidence = JSON.parse(row.evidence_json);
      } catch {
        evidence = { raw: row.evidence_json };
      }
    }
    return { ...row, evidence };
  });

  return {
    total: countResult?.total ?? 0,
    limit: filters.limit,
    offset: filters.offset,
    failures,
  };
}
