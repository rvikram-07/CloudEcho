/**
 * Full-stack integration test for CloudEcho Worker API + SQL schema.
 * Uses Node's built-in `node:sqlite` (zero external dependencies) wrapped in a minimal
 * Cloudflare D1-compatible adapter to execute the real `migrations/0001_init.sql`
 * and every route in `src/index.js`.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import worker from '../src/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATION_SQL = readFileSync(resolve(__dirname, '../migrations/0001_init.sql'), 'utf8');

function createD1Mock() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(MIGRATION_SQL);

  function makePrepared(sql, boundValues = []) {
    return {
      sql,
      boundValues,
      bind(...args) {
        return makePrepared(sql, args);
      },
      async first() {
        const stmt = sqlite.prepare(sql);
        const row = stmt.get(...boundValues);
        return row ?? null;
      },
      async all() {
        const stmt = sqlite.prepare(sql);
        const results = stmt.all(...boundValues);
        return { success: true, results };
      },
      async run() {
        const stmt = sqlite.prepare(sql);
        const info = stmt.run(...boundValues);
        return { success: true, meta: { changes: Number(info.changes ?? 0) } };
      },
      _execSync() {
        const stmt = sqlite.prepare(sql);
        if (/RETURNING/i.test(sql) || /^\s*SELECT/i.test(sql)) {
          const results = stmt.all(...boundValues);
          return { success: true, results, meta: { changes: results.length } };
        }
        const info = stmt.run(...boundValues);
        return { success: true, results: [], meta: { changes: Number(info.changes ?? 0) } };
      },
    };
  }

  return {
    prepare(sql) {
      return makePrepared(sql);
    },
    async batch(statements) {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const outputs = statements.map((s) => s._execSync());
        sqlite.exec('COMMIT');
        return outputs;
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      }
    },
    close() {
      sqlite.close();
    },
  };
}

function makeEnv(db, overrides = {}) {
  return {
    DB: db,
    ENVIRONMENT: 'test',
    ALLOWED_ORIGINS: 'http://localhost:8788',
    INCOMPLETE_TIMEOUT_SECONDS: '30',
    ALLOW_DEMO_INGEST: 'true',
    DEMO_RATE_LIMIT_PER_MIN: '60',
    DEMO_GLOBAL_RATE_LIMIT_PER_MIN: '240',
    INGEST_API_KEY: 'test-secret-key-123',
    ...overrides,
  };
}

async function postJson(path, body, env, headers = {}) {
  const req = new Request(`https://cloudecho-api.local${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'http://localhost:8788',
      ...headers,
    },
    body: JSON.stringify(body),
  });
  const res = await worker.fetch(req, env);
  return { status: res.status, headers: res.headers, json: await res.json() };
}

async function getJson(path, env, headers = {}) {
  const req = new Request(`https://cloudecho-api.local${path}`, {
    method: 'GET',
    headers: { Origin: 'http://localhost:8788', ...headers },
  });
  const res = await worker.fetch(req, env);
  return { status: res.status, headers: res.headers, json: await res.json() };
}

describe('CloudEcho API end-to-end integration (SQLite D1 adapter)', () => {
  it('verifies /api/health, CORS headers, and all 3 demo scenarios + idempotency', async () => {
    const db = createD1Mock();
    const env = makeEnv(db);

    try {
      // 1. Health check
      const health = await getJson('/api/health', env);
      assert.equal(health.status, 200);
      assert.equal(health.json.database, 'connected');
      assert.equal(health.headers.get('Access-Control-Allow-Origin'), 'http://localhost:8788');
      assert.equal(health.headers.get('X-Content-Type-Options'), 'nosniff');

      // 2. Scenario 1: Normal Operation
      const normalTx = '11111111-1111-4111-8111-111111111111';
      const baseMs = Date.now() - 5000;
      const normalSteps = [
        ['workflow_started', 'workflow_started', 'started'],
        ['file_validated', 'file_validated', 'succeeded'],
        ['file_uploaded', 'file_uploaded', 'succeeded'],
        ['file_parsed', 'file_parsed', 'succeeded'],
        ['metadata_indexed', 'metadata_indexed', 'succeeded'],
        ['storage_committed', 'storage_committed', 'succeeded'],
        ['workflow_completed', 'workflow_completed', 'succeeded'],
      ];
      for (let i = 0; i < normalSteps.length; i += 1) {
        const [step, type, status] = normalSteps[i];
        const res = await postJson(
          '/api/events',
          {
            transaction_id: normalTx,
            event_id: `10000000-0000-4000-8000-00000000000${i + 1}`,
            service_name: 'docuflow-web',
            workflow_name: 'document_processing',
            scenario_tag: 'normal',
            step_name: step,
            event_type: type,
            level: 'info',
            status,
            message: `Completed ${step}`,
            occurred_at: new Date(baseMs + i * 300).toISOString(),
            sequence_no: i + 1,
          },
          env,
        );
        assert.equal(res.status, 201);
        assert.equal(res.json.auth_mode, 'demo');
      }

      // Verify idempotency on duplicate event_id
      const dup = await postJson(
        '/api/events',
        {
          transaction_id: normalTx,
          event_id: '10000000-0000-4000-8000-000000000001',
          service_name: 'docuflow-web',
          step_name: 'workflow_started',
          event_type: 'workflow_started',
          level: 'info',
          status: 'started',
          message: 'Retry duplicate event',
          occurred_at: new Date(baseMs).toISOString(),
          sequence_no: 1,
        },
        env,
      );
      assert.equal(dup.status, 200);
      assert.equal(dup.json.duplicate, true);
      assert.equal(dup.json.event_count, 7);

      // 3. Scenario 2: File Processing Failure (via X-API-Key!)
      const failTx = '22222222-2222-4222-8222-222222222222';
      const batchRes = await postJson(
        '/api/events/batch',
        {
          events: [
            {
              transaction_id: failTx,
              service_name: 'external-doc-svc',
              workflow_name: 'document_processing',
              scenario_tag: 'file_processing_failure',
              step_name: 'workflow_started',
              event_type: 'workflow_started',
              level: 'info',
              status: 'started',
              message: 'Processing started',
              occurred_at: new Date(baseMs).toISOString(),
              sequence_no: 1,
            },
            {
              transaction_id: failTx,
              service_name: 'external-doc-svc',
              workflow_name: 'document_processing',
              step_name: 'file_parsed',
              event_type: 'file_parse_failed',
              level: 'error',
              status: 'failed',
              error_code: 'FILE_CORRUPTED',
              message: 'Corrupt stream header detected',
              metadata: { filename: 'broken.pdf' },
              occurred_at: new Date(baseMs + 400).toISOString(),
              sequence_no: 2,
            },
          ],
        },
        env,
        { 'X-API-Key': 'test-secret-key-123' },
      );
      assert.equal(batchRes.status, 201);
      assert.equal(batchRes.json.auth_mode, 'api_key');

      // 4. Scenario 3: Unexpected Interruption (last event 45s ago -> exceeds 30s timeout)
      const interruptTx = '33333333-3333-4333-8333-333333333333';
      const staleBase = Date.now() - 45000;
      await postJson(
        '/api/events',
        {
          transaction_id: interruptTx,
          service_name: 'docuflow-web',
          workflow_name: 'document_processing',
          scenario_tag: 'unexpected_interruption',
          step_name: 'file_uploaded',
          event_type: 'file_uploaded',
          level: 'info',
          status: 'succeeded',
          message: 'Uploaded file, awaiting parse',
          occurred_at: new Date(staleBase).toISOString(),
          sequence_no: 3,
        },
        env,
      );

      // Stats triggers stale sweep
      const stats = await getJson('/api/stats', env);
      assert.equal(stats.status, 200);
      assert.equal(stats.json.total_transactions, 3);
      assert.equal(stats.json.completed_count, 1);
      assert.equal(stats.json.failed_count, 1);
      assert.equal(stats.json.incomplete_count, 1);
      assert.equal(stats.json.failure_rate_percent, 66.7);

      // Inspect failure investigation details
      const failDetail = await getJson(`/api/transactions/${failTx}`, env);
      assert.equal(failDetail.status, 200);
      assert.equal(failDetail.json.transaction.status, 'failed');
      assert.equal(failDetail.json.timeline.length, 2);
      assert.equal(failDetail.json.findings[0].rule_code, 'RULE_EXPLICIT_ERROR');
      assert.equal(failDetail.json.findings[0].failure_category, 'processing_error');

      const intDetail = await getJson(`/api/transactions/${interruptTx}`, env);
      assert.equal(intDetail.json.transaction.status, 'incomplete');
      assert.equal(intDetail.json.findings[0].rule_code, 'RULE_UNEXPECTED_INTERRUPTION');
      assert.equal(intDetail.json.findings[0].evidence.expected_next_step, 'file_parsed');

      // List failures & filtered transactions
      const failures = await getJson('/api/failures?severity=high', env);
      assert.equal(failures.status, 200);
      assert.equal(failures.json.total, 2);

      const txList = await getJson('/api/transactions?status=completed', env);
      assert.equal(txList.status, 200);
      assert.equal(txList.json.total, 1);
      assert.equal(txList.json.transactions[0].transaction_id, normalTx);
    } finally {
      db.close();
    }
  });

  it('enforces demo rate limiting and returns 429 with Retry-After', async () => {
    const db = createD1Mock();
    const env = makeEnv(db, { DEMO_RATE_LIMIT_PER_MIN: '2' });

    try {
      const payload = {
        transaction_id: '44444444-4444-4444-8444-444444444444',
        service_name: 'docuflow-web',
        step_name: 'workflow_started',
        event_type: 'workflow_started',
        level: 'info',
        status: 'started',
        message: 'Rate limit test',
      };

      const r1 = await postJson('/api/events', payload, env);
      const r2 = await postJson('/api/events', payload, env);
      const r3 = await postJson('/api/events', payload, env);

      assert.equal(r1.status, 201);
      assert.equal(r2.status, 201);
      assert.equal(r3.status, 429);
      assert.equal(r3.json.error.code, 'RATE_LIMITED');
      assert.ok(r3.headers.get('Retry-After'));
    } finally {
      db.close();
    }
  });
});
