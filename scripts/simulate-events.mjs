/**
 * CloudEcho CLI Event Simulator
 * Sends real application events to a local or remote cloudecho-api endpoint.
 *
 * Usage:
 *   node scripts/simulate-events.mjs --scenario all
 *   node scripts/simulate-events.mjs --scenario normal --url http://localhost:8788
 *   $env:CLOUDECHO_API_KEY="your-secret"; node scripts/simulate-events.mjs --scenario failure
 */
import crypto from 'node:crypto';

function getArg(name, fallback) {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx >= 0 && process.argv[idx + 1]) return process.argv[idx + 1];
  return fallback;
}

const API_URL = getArg('url', 'http://localhost:8788').replace(/\/$/, '');
const SCENARIO = getArg('scenario', 'all');
const API_KEY = process.env.CLOUDECHO_API_KEY || '';

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function sendEvent(payload) {
  const headers = { 'Content-Type': 'application/json' };
  if (API_KEY) headers['X-API-Key'] = API_KEY;
  const res = await fetch(`${API_URL}/api/events`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  console.log(
    `  [${res.status}] ${payload.step_name} (${payload.status}) -> tx=${payload.transaction_id.slice(0, 8)} rules=${JSON.stringify(data.detected_rules ?? [])}`,
  );
  if (!res.ok) {
    throw new Error(`Event rejected (${res.status}): ${JSON.stringify(data)}`);
  }
}

async function runNormal() {
  const txId = crypto.randomUUID();
  console.log(`\nRunning NORMAL scenario (tx: ${txId})`);
  const steps = [
    ['workflow_started', 'workflow_started', 'started', 'Received invoice_q4.pdf for processing'],
    ['file_validated', 'file_validated', 'succeeded', 'MIME type application/pdf and size checks passed'],
    ['file_uploaded', 'file_uploaded', 'succeeded', 'Uploaded invoice_q4.pdf (1.4 MB) to staging buffer'],
    ['file_parsed', 'file_parsed', 'succeeded', 'Extracted 4 pages and 28 structured fields'],
    ['metadata_indexed', 'metadata_indexed', 'succeeded', 'Indexed searchable tags and document checksum'],
    ['storage_committed', 'storage_committed', 'succeeded', 'Persisted output record to cloud storage'],
    ['workflow_completed', 'workflow_completed', 'succeeded', 'Document processing workflow completed'],
  ];
  for (let i = 0; i < steps.length; i += 1) {
    const [step, type, status, message] = steps[i];
    await sendEvent({
      transaction_id: txId,
      event_id: crypto.randomUUID(),
      service_name: 'docuflow-web',
      workflow_name: 'document_processing',
      scenario_tag: 'normal',
      step_name: step,
      event_type: type,
      level: 'info',
      status,
      message,
      metadata: { filename: 'invoice_q4.pdf', source: 'cli-simulator' },
      occurred_at: new Date().toISOString(),
      sequence_no: i + 1,
    });
    await sleep(120);
  }
}

async function runFailure() {
  const txId = crypto.randomUUID();
  console.log(`\nRunning FILE PROCESSING FAILURE scenario (tx: ${txId})`);
  const steps = [
    ['workflow_started', 'workflow_started', 'started', 'info', null, 'Received corrupt_scan.pdf'],
    ['file_validated', 'file_validated', 'succeeded', 'info', null, 'Basic extension and size checks passed'],
    ['file_uploaded', 'file_uploaded', 'succeeded', 'info', null, 'Uploaded corrupt_scan.pdf (2.8 MB)'],
    ['file_parsed', 'file_parse_failed', 'failed', 'error', 'FILE_PARSE_ERROR', 'Failed to decode PDF cross-reference table at byte 1482'],
    ['workflow_failed', 'workflow_failed', 'failed', 'error', 'FILE_PARSE_ERROR', 'Workflow terminated after file_parsed failure'],
  ];
  for (let i = 0; i < steps.length; i += 1) {
    const [step, type, status, level, errorCode, message] = steps[i];
    await sendEvent({
      transaction_id: txId,
      event_id: crypto.randomUUID(),
      service_name: 'docuflow-web',
      workflow_name: 'document_processing',
      scenario_tag: 'file_processing_failure',
      step_name: step,
      event_type: type,
      level,
      status,
      error_code: errorCode,
      message,
      metadata: { filename: 'corrupt_scan.pdf', source: 'cli-simulator' },
      occurred_at: new Date().toISOString(),
      sequence_no: i + 1,
    });
    await sleep(120);
  }
}

async function runInterruption() {
  const txId = crypto.randomUUID();
  console.log(`\nRunning UNEXPECTED INTERRUPTION scenario (tx: ${txId})`);
  const steps = [
    ['workflow_started', 'workflow_started', 'started', 'Received contract_draft.docx'],
    ['file_validated', 'file_validated', 'succeeded', 'Validated DOCX MIME type and size'],
    ['file_uploaded', 'file_uploaded', 'succeeded', 'Uploaded contract_draft.docx — process terminating abruptly'],
  ];
  for (let i = 0; i < steps.length; i += 1) {
    const [step, type, status, message] = steps[i];
    await sendEvent({
      transaction_id: txId,
      event_id: crypto.randomUUID(),
      service_name: 'docuflow-web',
      workflow_name: 'document_processing',
      scenario_tag: 'unexpected_interruption',
      step_name: step,
      event_type: type,
      level: 'info',
      status,
      message,
      metadata: { filename: 'contract_draft.docx', source: 'cli-simulator' },
      occurred_at: new Date().toISOString(),
      sequence_no: i + 1,
    });
    await sleep(120);
  }
  console.log('  (Intentionally stopped without terminal event — flagged incomplete after 30s)');
}

async function main() {
  console.log(`CloudEcho CLI Simulator -> ${API_URL} (auth: ${API_KEY ? 'X-API-Key' : 'demo mode'})`);
  if (SCENARIO === 'normal' || SCENARIO === 'all') await runNormal();
  if (SCENARIO === 'failure' || SCENARIO === 'all') await runFailure();
  if (SCENARIO === 'interruption' || SCENARIO === 'all') await runInterruption();
  console.log('\nDone.');
}

main().catch((err) => {
  console.error('Simulator error:', err.message);
  process.exit(1);
});
