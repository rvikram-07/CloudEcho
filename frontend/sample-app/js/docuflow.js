/**
 * DocuFlow Sample Application
 * Generates real correlated application events and sends them to POST /api/events.
 * Contains ZERO secrets or API keys — uses browser demo ingestion mode.
 */

const PIPELINE = [
  'workflow_started',
  'file_validated',
  'file_uploaded',
  'file_parsed',
  'metadata_indexed',
  'storage_committed',
  'workflow_completed',
];

const API_BASE = (window.CLOUDECHO_CONFIG?.apiBaseUrl || '').replace(/\/$/, '');

const els = {
  connPill: document.getElementById('conn-pill'),
  apiEndpoint: document.getElementById('api-endpoint'),
  presetSelect: document.getElementById('preset-select'),
  fileInput: document.getElementById('file-input'),
  selectedDoc: document.getElementById('selected-doc'),
  errorCodeSelect: document.getElementById('error-code-select'),
  btnNormal: document.getElementById('btn-normal'),
  btnFailure: document.getElementById('btn-failure'),
  btnInterrupt: document.getElementById('btn-interrupt'),
  btnManualStart: document.getElementById('btn-manual-start'),
  manualBtns: Array.from(document.querySelectorAll('[data-step]')),
  activeTxId: document.getElementById('active-tx-id'),
  txStatusArea: document.getElementById('tx-status-area'),
  investigateLink: document.getElementById('investigate-link'),
  countdownBanner: document.getElementById('countdown-banner'),
  countdownSec: document.getElementById('countdown-sec'),
  stepProgress: document.getElementById('step-progress'),
  eventLog: document.getElementById('event-log'),
  btnClearLog: document.getElementById('btn-clear-log'),
};

let running = false;
let manualTxId = null;
let manualSeq = 0;
let manualClosed = false;
let countdownTimer = null;
let stepStates = new Map();
let timeoutSeconds = 30;
let selectedFileMeta = null;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getDocumentMetadata() {
  if (selectedFileMeta) return selectedFileMeta;
  const [filename, mime_type, size_kb] = els.presetSelect.value.split('|');
  return { filename, mime_type, size_kb: Number(size_kb), source: 'preset' };
}

function renderSelectedDoc() {
  const doc = getDocumentMetadata();
  els.selectedDoc.innerHTML = '';
  const items = [
    ['File', doc.filename],
    ['MIME', doc.mime_type],
    ['Size', `${doc.size_kb} KB`],
    ['Source', doc.source],
  ];
  for (const [k, v] of items) {
    const span = document.createElement('span');
    const strong = document.createElement('strong');
    strong.textContent = `${k}: `;
    span.appendChild(strong);
    span.appendChild(document.createTextNode(String(v)));
    els.selectedDoc.appendChild(span);
  }
}

function renderStepProgress() {
  els.stepProgress.innerHTML = '';
  for (const step of PIPELINE) {
    const div = document.createElement('div');
    const state = stepStates.get(step) || '';
    div.className = `step-chip ${state}`.trim();
    div.textContent = step.replaceAll('_', ' ');
    els.stepProgress.appendChild(div);
  }
}

function appendLog(text, kind = 'info') {
  const empty = els.eventLog.querySelector('.console-empty');
  if (empty) empty.remove();
  const entry = document.createElement('div');
  entry.className = `log-entry ${kind}`;
  const time = new Date().toLocaleTimeString();
  entry.textContent = `[${time}] ${text}`;
  els.eventLog.appendChild(entry);
  els.eventLog.scrollTop = els.eventLog.scrollHeight;
}

function setStatusBadge(label, kind) {
  els.txStatusArea.innerHTML = '';
  const badge = document.createElement('span');
  badge.className = `badge ${kind}`;
  badge.textContent = label;
  els.txStatusArea.appendChild(badge);
}

function setActiveTransaction(txId) {
  els.activeTxId.textContent = txId;
  els.investigateLink.href = `../dashboard/?tx=${encodeURIComponent(txId)}`;
  els.investigateLink.classList.remove('hidden');
}

function stopCountdown() {
  if (countdownTimer) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }
  els.countdownBanner.classList.add('hidden');
}

function startCountdown(seconds) {
  stopCountdown();
  let remaining = seconds;
  els.countdownSec.textContent = String(remaining);
  els.countdownBanner.classList.remove('hidden');
  countdownTimer = setInterval(() => {
    remaining -= 1;
    if (remaining <= 0) {
      els.countdownSec.textContent = '0';
      stopCountdown();
      setStatusBadge('flagged incomplete', 'warn');
      appendLog('30s timeout elapsed — refresh CloudEcho Dashboard to inspect RULE_UNEXPECTED_INTERRUPTION.', 'warn');
      return;
    }
    els.countdownSec.textContent = String(remaining);
  }, 1000);
}

function setScenarioButtonsDisabled(disabled) {
  running = disabled;
  els.btnNormal.disabled = disabled;
  els.btnFailure.disabled = disabled;
  els.btnInterrupt.disabled = disabled;
  els.btnManualStart.disabled = disabled;
}

function setManualControlsEnabled(enabled) {
  for (const btn of els.manualBtns) {
    btn.disabled = !enabled;
  }
}

async function emitEvent(payload) {
  const res = await fetch(`${API_BASE}/api/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!res.ok) {
    appendLog(`HTTP ${res.status} REJECTED on ${payload.step_name}: ${data?.error?.message || 'Error'}`, 'fail');
    throw new Error(data?.error?.message || `HTTP ${res.status}`);
  }
  const rulesText = (data.detected_rules && data.detected_rules.length > 0)
    ? ` | rules: ${data.detected_rules.join(', ')}`
    : '';
  const logKind = payload.level === 'error' ? 'fail' : payload.level === 'warn' ? 'warn' : 'ok';
  appendLog(
    `POST /api/events -> ${res.status} | step=${payload.step_name} | status=${data.status}${rulesText}`,
    logKind,
  );
  return data;
}

async function runNormalScenario() {
  if (running) return;
  stopCountdown();
  setManualControlsEnabled(false);
  setScenarioButtonsDisabled(true);

  const txId = crypto.randomUUID();
  const doc = getDocumentMetadata();
  stepStates = new Map();
  renderStepProgress();
  setActiveTransaction(txId);
  setStatusBadge('running', 'warn');
  appendLog(`--- Starting NORMAL scenario for ${doc.filename} (tx: ${txId}) ---`, 'info');

  const steps = [
    ['workflow_started', 'workflow_started', 'started', `Started processing '${doc.filename}'`],
    ['file_validated', 'file_validated', 'succeeded', `Validated MIME type (${doc.mime_type}) and size (${doc.size_kb} KB)`],
    ['file_uploaded', 'file_uploaded', 'succeeded', `Uploaded '${doc.filename}' to processing staging area`],
    ['file_parsed', 'file_parsed', 'succeeded', `Successfully decoded and extracted document structure`],
    ['metadata_indexed', 'metadata_indexed', 'succeeded', `Indexed searchable metadata tags and checksum`],
    ['storage_committed', 'storage_committed', 'succeeded', `Committed processed output to persistent storage`],
    ['workflow_completed', 'workflow_completed', 'succeeded', `Workflow completed cleanly with no errors`],
  ];

  try {
    for (let i = 0; i < steps.length; i += 1) {
      const [step_name, event_type, status, message] = steps[i];
      await emitEvent({
        transaction_id: txId,
        event_id: crypto.randomUUID(),
        service_name: 'docuflow-web',
        workflow_name: 'document_processing',
        scenario_tag: 'normal',
        step_name,
        event_type,
        level: 'info',
        status,
        message,
        metadata: { ...doc, stage_index: i + 1 },
        occurred_at: new Date().toISOString(),
        sequence_no: i + 1,
      });
      stepStates.set(step_name, 'done');
      renderStepProgress();
      if (i < steps.length - 1) await sleep(350);
    }
    setStatusBadge('completed', 'ok');
  } catch {
    setStatusBadge('request error', 'fail');
  } finally {
    setScenarioButtonsDisabled(false);
  }
}

async function runFailureScenario() {
  if (running) return;
  stopCountdown();
  setManualControlsEnabled(false);
  setScenarioButtonsDisabled(true);

  const txId = crypto.randomUUID();
  const doc = getDocumentMetadata();
  const errorCode = els.errorCodeSelect.value;
  stepStates = new Map();
  renderStepProgress();
  setActiveTransaction(txId);
  setStatusBadge('running', 'warn');
  appendLog(`--- Starting FILE PROCESSING FAILURE (${errorCode}) for ${doc.filename} ---`, 'fail');

  const failingStep = errorCode === 'STORAGE_WRITE_FAILED' ? 'storage_committed' : 'file_parsed';
  const errorMessages = {
    FILE_PARSE_ERROR: `Unable to parse '${doc.filename}': unexpected EOF in content stream.`,
    FILE_FORMAT_UNSUPPORTED: `Rejected '${doc.filename}': codec/MIME '${doc.mime_type}' is unsupported by parser v1.`,
    FILE_CORRUPTED: `CRC integrity check failed while decoding '${doc.filename}'.`,
    CHECKSUM_MISMATCH: `Post-upload SHA-256 hash differed from client digest for '${doc.filename}'.`,
    STORAGE_WRITE_FAILED: `Persistent storage commit returned write error while saving '${doc.filename}'.`,
  };

  const events = [
    { step: 'workflow_started', type: 'workflow_started', level: 'info', status: 'started', msg: `Started processing '${doc.filename}'` },
    { step: 'file_validated', type: 'file_validated', level: 'info', status: 'succeeded', msg: `Initial validation passed for '${doc.filename}'` },
    { step: 'file_uploaded', type: 'file_uploaded', level: 'info', status: 'succeeded', msg: `Uploaded '${doc.filename}' (${doc.size_kb} KB)` },
  ];

  if (failingStep === 'storage_committed') {
    events.push({ step: 'file_parsed', type: 'file_parsed', level: 'info', status: 'succeeded', msg: 'Document parsed cleanly' });
    events.push({ step: 'metadata_indexed', type: 'metadata_indexed', level: 'info', status: 'succeeded', msg: 'Metadata indexed cleanly' });
  }

  events.push({
    step: failingStep,
    type: `${failingStep}_failed`,
    level: errorCode === 'STORAGE_WRITE_FAILED' ? 'fatal' : 'error',
    status: 'failed',
    error_code: errorCode,
    msg: errorMessages[errorCode] || 'Processing step failed.',
  });
  events.push({
    step: 'workflow_failed',
    type: 'workflow_failed',
    level: 'error',
    status: 'failed',
    error_code: errorCode,
    msg: `Workflow aborted after failure at step '${failingStep}'.`,
  });

  try {
    for (let i = 0; i < events.length; i += 1) {
      const e = events[i];
      await emitEvent({
        transaction_id: txId,
        event_id: crypto.randomUUID(),
        service_name: 'docuflow-web',
        workflow_name: 'document_processing',
        scenario_tag: 'file_processing_failure',
        step_name: e.step,
        event_type: e.type,
        level: e.level,
        status: e.status,
        error_code: e.error_code || null,
        message: e.msg,
        metadata: { ...doc, failed_at: e.error_code ? failingStep : undefined },
        occurred_at: new Date().toISOString(),
        sequence_no: i + 1,
      });
      if (e.step !== 'workflow_failed') {
        stepStates.set(e.step, e.status === 'failed' ? 'fail' : 'done');
        renderStepProgress();
      }
      if (i < events.length - 1) await sleep(350);
    }
    setStatusBadge('failed', 'fail');
  } catch {
    setStatusBadge('request error', 'fail');
  } finally {
    setScenarioButtonsDisabled(false);
  }
}

async function runInterruptionScenario() {
  if (running) return;
  stopCountdown();
  setManualControlsEnabled(false);
  setScenarioButtonsDisabled(true);

  const txId = crypto.randomUUID();
  const doc = getDocumentMetadata();
  stepStates = new Map();
  renderStepProgress();
  setActiveTransaction(txId);
  setStatusBadge('in_progress', 'warn');
  appendLog(`--- Starting UNEXPECTED INTERRUPTION for ${doc.filename} (tx: ${txId}) ---`, 'warn');

  const steps = [
    ['workflow_started', 'workflow_started', 'started', `Started processing '${doc.filename}'`],
    ['file_validated', 'file_validated', 'succeeded', `Validated '${doc.filename}'`],
    ['file_uploaded', 'file_uploaded', 'succeeded', `Uploaded '${doc.filename}' — simulating abrupt client crash/disconnect!`],
  ];

  try {
    for (let i = 0; i < steps.length; i += 1) {
      const [step_name, event_type, status, message] = steps[i];
      await emitEvent({
        transaction_id: txId,
        event_id: crypto.randomUUID(),
        service_name: 'docuflow-web',
        workflow_name: 'document_processing',
        scenario_tag: 'unexpected_interruption',
        step_name,
        event_type,
        level: 'info',
        status,
        message,
        metadata: { ...doc, simulated_interrupt_after: 'file_uploaded' },
        occurred_at: new Date().toISOString(),
        sequence_no: i + 1,
      });
      stepStates.set(step_name, 'done');
      renderStepProgress();
      if (i < steps.length - 1) await sleep(350);
    }
    stepStates.set('file_parsed', 'warn');
    renderStepProgress();
    appendLog(`Stream halted intentionally after 'file_uploaded'. No terminal event will be sent.`, 'warn');
    startCountdown(timeoutSeconds);
  } catch {
    setStatusBadge('request error', 'fail');
  } finally {
    setScenarioButtonsDisabled(false);
  }
}

// Optional interactive manual step-by-step workflow
async function startManualTransaction() {
  stopCountdown();
  manualTxId = crypto.randomUUID();
  manualSeq = 1;
  manualClosed = false;
  stepStates = new Map();
  renderStepProgress();
  setActiveTransaction(manualTxId);
  setStatusBadge('manual active', 'warn');
  const doc = getDocumentMetadata();
  await emitEvent({
    transaction_id: manualTxId,
    event_id: crypto.randomUUID(),
    service_name: 'docuflow-web',
    workflow_name: 'document_processing',
    step_name: 'workflow_started',
    event_type: 'workflow_started',
    level: 'info',
    status: 'started',
    message: `Manual interactive workflow started for '${doc.filename}'`,
    metadata: doc,
    occurred_at: new Date().toISOString(),
    sequence_no: manualSeq,
  });
  stepStates.set('workflow_started', 'done');
  renderStepProgress();
  setManualControlsEnabled(true);
}

async function handleManualStep(action) {
  if (!manualTxId || manualClosed) return;
  manualSeq += 1;
  const doc = getDocumentMetadata();

  let payload;
  if (action === 'warn_retry') {
    payload = {
      step_name: 'file_uploaded',
      event_type: 'upload_retry_warning',
      level: 'warn',
      status: 'in_progress',
      message: 'Transient network stall detected; retrying upload chunk.',
    };
  } else if (action === 'manual_fail') {
    const errorCode = els.errorCodeSelect.value;
    payload = {
      step_name: 'file_parsed',
      event_type: 'file_parse_failed',
      level: 'error',
      status: 'failed',
      error_code: errorCode,
      message: `Manual injected failure (${errorCode}) during interactive demo.`,
    };
  } else if (action === 'workflow_completed') {
    payload = {
      step_name: 'workflow_completed',
      event_type: 'workflow_completed',
      level: 'info',
      status: 'succeeded',
      message: 'Manual workflow marked completed.',
    };
  } else {
    payload = {
      step_name: action,
      event_type: action,
      level: 'info',
      status: 'succeeded',
      message: `Manual step '${action}' executed successfully.`,
    };
  }

  await emitEvent({
    transaction_id: manualTxId,
    event_id: crypto.randomUUID(),
    service_name: 'docuflow-web',
    workflow_name: 'document_processing',
    ...payload,
    metadata: doc,
    occurred_at: new Date().toISOString(),
    sequence_no: manualSeq,
  });

  if (action === 'manual_fail') {
    stepStates.set('file_parsed', 'fail');
    setStatusBadge('failed', 'fail');
    manualClosed = true;
    setManualControlsEnabled(false);
  } else if (action === 'workflow_completed') {
    stepStates.set('workflow_completed', 'done');
    setStatusBadge('completed', 'ok');
    manualClosed = true;
    setManualControlsEnabled(false);
  } else if (action === 'warn_retry') {
    stepStates.set('file_uploaded', 'warn');
  } else {
    stepStates.set(action, 'done');
  }
  renderStepProgress();
}

// Event listeners
els.presetSelect.addEventListener('change', () => {
  selectedFileMeta = null;
  els.fileInput.value = '';
  renderSelectedDoc();
});

els.fileInput.addEventListener('change', () => {
  const file = els.fileInput.files?.[0];
  if (!file) {
    selectedFileMeta = null;
  } else {
    selectedFileMeta = {
      filename: file.name,
      mime_type: file.type || 'application/octet-stream',
      size_kb: Math.max(1, Math.round(file.size / 1024)),
      source: 'local-file-metadata',
    };
  }
  renderSelectedDoc();
});

els.btnNormal.addEventListener('click', runNormalScenario);
els.btnFailure.addEventListener('click', runFailureScenario);
els.btnInterrupt.addEventListener('click', runInterruptionScenario);
els.btnManualStart.addEventListener('click', () => startManualTransaction().catch(() => {}));
els.manualBtns.forEach((btn) => {
  btn.addEventListener('click', () => handleManualStep(btn.dataset.step).catch(() => {}));
});
els.btnClearLog.addEventListener('click', () => {
  els.eventLog.innerHTML = `<div class="console-empty">Events sent to <code>POST /api/events</code> will appear here in real time.</div>`;
});

// Boot
els.apiEndpoint.textContent = `${API_BASE}/api/events`;
renderSelectedDoc();
renderStepProgress();

fetch(`${API_BASE}/api/health`)
  .then((r) => r.json())
  .then((health) => {
    if (health.ok && health.database === 'connected') {
      els.connPill.textContent = 'API & DB Connected';
      els.connPill.classList.add('ok');
      timeoutSeconds = health.incomplete_timeout_seconds || 30;
    } else {
      els.connPill.textContent = 'DB Unreachable';
      els.connPill.classList.add('bad');
    }
  })
  .catch(() => {
    els.connPill.textContent = 'API Offline';
    els.connPill.classList.add('bad');
  });
