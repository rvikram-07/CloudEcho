/**
 * CloudEcho Investigation Dashboard — Main Application Controller
 * Fetches exclusively from live API endpoints (zero hardcoded stats).
 */
import {
  fetchFailures,
  fetchHealth,
  fetchStats,
  fetchTransactionDetail,
  fetchTransactions,
  reevaluateTransaction,
} from './api.js';
import { renderActivityBars, renderCategoryBars, renderStatusDonut } from './charts.js';
import {
  EXPECTED_PIPELINE_STEPS,
  escapeHtml,
  formatDuration,
  formatRelativeTime,
  formatTimestamp,
  labelize,
  shortId,
  statusBadgeHtml,
} from './utils.js';

const state = {
  view: 'overview',
  previousView: 'overview',
  activeTxId: null,
  txOffset: 0,
  txLimit: 15,
  txTotal: 0,
  timeoutSeconds: 30,
  refreshTimer: null,
};

const els = {
  pageTitle: document.getElementById('page-title'),
  pageSubtitle: document.getElementById('page-subtitle'),
  healthPill: document.getElementById('health-pill'),
  healthLabel: document.getElementById('health-label'),
  sidebarTimeout: document.getElementById('sidebar-timeout'),
  sidebarEnv: document.getElementById('sidebar-env'),
  navFailureBadge: document.getElementById('nav-failure-badge'),
  errorBanner: document.getElementById('error-banner'),
  autoRefreshSelect: document.getElementById('auto-refresh-select'),
  refreshBtn: document.getElementById('refresh-btn'),
  lastUpdated: document.getElementById('last-updated'),

  // Overview
  kpiTotal: document.getElementById('kpi-total'),
  kpiEvents: document.getElementById('kpi-events'),
  kpiCompleted: document.getElementById('kpi-completed'),
  kpiFailed: document.getElementById('kpi-failed'),
  kpiIncomplete: document.getElementById('kpi-incomplete'),
  kpiRate: document.getElementById('kpi-rate'),
  kpiDuration: document.getElementById('kpi-duration'),
  kpiInProgress: document.getElementById('kpi-in-progress'),
  chartStatus: document.getElementById('chart-status'),
  chartActivity: document.getElementById('chart-activity'),
  chartCategories: document.getElementById('chart-categories'),
  overviewAlerts: document.getElementById('overview-alerts'),
  overviewTxBody: document.getElementById('overview-tx-body'),

  // Transactions
  txSearch: document.getElementById('tx-search'),
  txStatusFilter: document.getElementById('tx-status-filter'),
  txScenarioFilter: document.getElementById('tx-scenario-filter'),
  txApplyBtn: document.getElementById('tx-apply-btn'),
  txResetBtn: document.getElementById('tx-reset-btn'),
  txTableBody: document.getElementById('tx-table-body'),
  txPaginationInfo: document.getElementById('tx-pagination-info'),
  txPrevBtn: document.getElementById('tx-prev-btn'),
  txNextBtn: document.getElementById('tx-next-btn'),

  // Failures
  failSeverityFilter: document.getElementById('fail-severity-filter'),
  failCategoryFilter: document.getElementById('fail-category-filter'),
  failApplyBtn: document.getElementById('fail-apply-btn'),
  failResetBtn: document.getElementById('fail-reset-btn'),
  failuresList: document.getElementById('failures-list'),

  // Investigation
  invBackBtn: document.getElementById('inv-back-btn'),
  invTxId: document.getElementById('inv-tx-id'),
  invCopyBtn: document.getElementById('inv-copy-btn'),
  invReevaluateBtn: document.getElementById('inv-reevaluate-btn'),
  invSummary: document.getElementById('inv-summary'),
  invPipeline: document.getElementById('inv-pipeline'),
  invFindings: document.getElementById('inv-findings'),
  invTimelineCount: document.getElementById('inv-timeline-count'),
  invTimeline: document.getElementById('inv-timeline'),
};

function showError(message) {
  els.errorBanner.textContent = message;
  els.errorBanner.classList.remove('hidden');
}

function clearError() {
  els.errorBanner.classList.add('hidden');
  els.errorBanner.textContent = '';
}

function setActiveView(view) {
  if (view !== 'investigation' && state.view !== view) {
    state.previousView = state.view === 'investigation' ? 'overview' : state.view;
  }
  state.view = view;

  document.querySelectorAll('.view').forEach((el) => el.classList.remove('active'));
  const targetView = document.getElementById(`view-${view}`);
  if (targetView) targetView.classList.add('active');

  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === view);
  });

  const meta = {
    overview: ['Overview', 'Live telemetry and failure diagnostics from persistent database storage'],
    transactions: ['Transactions', 'Search, filter, and correlate application workflow executions'],
    failures: ['Failure Alerts', 'Rule-based error detections, unexpected interruptions, and probable causes'],
    investigation: ['Transaction Investigation', 'Chronological event timeline and root-cause diagnostics'],
  }[view] || ['CloudEcho', ''];

  els.pageTitle.textContent = meta[0];
  els.pageSubtitle.textContent = meta[1];
}

function bindTransactionRowClicks(container) {
  container.querySelectorAll('[data-open-tx]').forEach((node) => {
    node.addEventListener('click', (event) => {
      event.preventDefault();
      const txId = node.dataset.openTx;
      if (txId) openInvestigation(txId);
    });
  });
}

function renderAlertCards(container, failures = []) {
  if (!failures.length) {
    container.innerHTML = `<div class="empty-state">No failure or interruption alerts match the current view.</div>`;
    return;
  }

  container.innerHTML = failures
    .map(
      (f) => `
      <article class="alert-item sev-${escapeHtml(f.severity)}" data-open-tx="${escapeHtml(f.transaction_id)}" role="button" tabindex="0">
        <div class="alert-top">
          <span class="badge badge-${escapeHtml(f.severity)}">${escapeHtml(f.severity)}</span>
          <span class="badge badge-scenario">${escapeHtml(labelize(f.failure_category))}</span>
          <span class="alert-title">${escapeHtml(f.title)}</span>
        </div>
        <p class="alert-cause">${escapeHtml(f.probable_cause)}</p>
        <p class="alert-rec"><strong>Action:</strong> ${escapeHtml(f.recommendation)}</p>
        <div class="alert-meta">
          <span>rule: ${escapeHtml(f.rule_code)}</span>
          <span>tx: ${escapeHtml(shortId(f.transaction_id))}</span>
          <span>step: ${escapeHtml(f.last_step || '—')}</span>
          <span>${escapeHtml(formatRelativeTime(f.detected_at))}</span>
        </div>
      </article>`,
    )
    .join('');

  bindTransactionRowClicks(container);
}

async function refreshHealth() {
  try {
    const health = await fetchHealth();
    const ok = health.ok && health.database === 'connected';
    els.healthPill.className = `health-pill ${ok ? 'ok' : 'bad'}`;
    els.healthLabel.textContent = ok ? 'API & DB Connected' : 'DB Unreachable';
    state.timeoutSeconds = health.incomplete_timeout_seconds || 30;
    els.sidebarTimeout.textContent = `${state.timeoutSeconds}s`;
    els.sidebarEnv.textContent = health.environment || 'unknown';
    return ok;
  } catch {
    els.healthPill.className = 'health-pill bad';
    els.healthLabel.textContent = 'API Offline';
    return false;
  }
}

async function loadOverview() {
  const [stats, recentTx, recentFailures] = await Promise.all([
    fetchStats(),
    fetchTransactions({ limit: 8, offset: 0 }),
    fetchFailures({ limit: 5, offset: 0 }),
  ]);

  els.kpiTotal.textContent = String(stats.total_transactions ?? 0);
  els.kpiEvents.textContent = String(stats.total_events ?? 0);
  els.kpiCompleted.textContent = String(stats.completed_count ?? 0);
  els.kpiFailed.textContent = String(stats.failed_count ?? 0);
  els.kpiIncomplete.textContent = String(stats.incomplete_count ?? 0);
  els.kpiRate.textContent = `${stats.failure_rate_percent ?? 0}%`;
  els.kpiDuration.textContent = formatDuration(stats.avg_duration_ms ?? 0);
  els.kpiInProgress.textContent = String(stats.in_progress_count ?? 0);

  const alertCount = recentFailures.total ?? 0;
  els.navFailureBadge.textContent = String(alertCount);
  els.navFailureBadge.classList.toggle('hidden', alertCount === 0);

  renderStatusDonut(els.chartStatus, stats);
  renderActivityBars(els.chartActivity, stats.recent_activity || []);
  renderCategoryBars(els.chartCategories, stats.failures_by_category || []);
  renderAlertCards(els.overviewAlerts, recentFailures.failures || []);

  const rows = recentTx.transactions || [];
  if (!rows.length) {
    els.overviewTxBody.innerHTML = `<tr><td colspan="5" class="empty-state">No transactions found yet. Open DocuFlow to generate real events.</td></tr>`;
  } else {
    els.overviewTxBody.innerHTML = rows
      .map(
        (tx) => `
        <tr class="clickable" data-open-tx="${escapeHtml(tx.transaction_id)}">
          <td><code class="tx-short">${escapeHtml(shortId(tx.transaction_id))}</code></td>
          <td>${statusBadgeHtml(tx.status)}</td>
          <td>${Number(tx.event_count ?? 0)}</td>
          <td><code>${escapeHtml(tx.last_step || '—')}</code></td>
          <td>${escapeHtml(formatRelativeTime(tx.started_at))}</td>
        </tr>`,
      )
      .join('');
    bindTransactionRowClicks(els.overviewTxBody);
  }

  els.lastUpdated.textContent = `Last synced from database: ${formatTimestamp(stats.generated_at)}`;
}

async function loadTransactions() {
  const data = await fetchTransactions({
    search: els.txSearch.value.trim(),
    status: els.txStatusFilter.value,
    scenario: els.txScenarioFilter.value,
    limit: state.txLimit,
    offset: state.txOffset,
  });

  state.txTotal = data.total ?? 0;
  const rows = data.transactions || [];

  if (!rows.length) {
    els.txTableBody.innerHTML = `<tr><td colspan="10" class="empty-state">No transactions match these filters.</td></tr>`;
  } else {
    els.txTableBody.innerHTML = rows
      .map(
        (tx) => `
        <tr class="clickable" data-open-tx="${escapeHtml(tx.transaction_id)}">
          <td><code class="tx-short">${escapeHtml(shortId(tx.transaction_id))}</code></td>
          <td>${statusBadgeHtml(tx.status)}</td>
          <td class="nowrap">${escapeHtml(tx.service_name)}</td>
          <td><span class="badge badge-scenario">${escapeHtml(labelize(tx.scenario_tag || 'unlabeled'))}</span></td>
          <td>${Number(tx.event_count ?? 0)}</td>
          <td class="nowrap">${escapeHtml(formatDuration(tx.duration_ms))}</td>
          <td><code>${escapeHtml(tx.last_step || '—')}</code></td>
          <td>${tx.primary_finding_title ? escapeHtml(tx.primary_finding_title) : '<span class="panel-meta">None</span>'}</td>
          <td class="nowrap">${escapeHtml(formatTimestamp(tx.started_at))}</td>
          <td><button class="btn btn-secondary btn-sm" type="button" data-open-tx="${escapeHtml(tx.transaction_id)}">Open →</button></td>
        </tr>`,
      )
      .join('');
    bindTransactionRowClicks(els.txTableBody);
  }

  const start = state.txTotal === 0 ? 0 : state.txOffset + 1;
  const end = Math.min(state.txTotal, state.txOffset + rows.length);
  els.txPaginationInfo.textContent = `Showing ${start}–${end} of ${state.txTotal}`;
  els.txPrevBtn.disabled = state.txOffset <= 0;
  els.txNextBtn.disabled = state.txOffset + state.txLimit >= state.txTotal;
}

async function loadFailures() {
  const data = await fetchFailures({
    severity: els.failSeverityFilter.value,
    category: els.failCategoryFilter.value,
    limit: 50,
    offset: 0,
  });

  const count = data.total ?? 0;
  els.navFailureBadge.textContent = String(count);
  els.navFailureBadge.classList.toggle('hidden', count === 0);

  renderAlertCards(els.failuresList, data.failures || []);
}

function renderPipeline(tx, timeline) {
  const stepMap = new Map();
  for (const evt of timeline) {
    stepMap.set(evt.step_name, evt);
  }

  els.invPipeline.innerHTML = EXPECTED_PIPELINE_STEPS.map((step) => {
    const evt = stepMap.get(step);
    let cls = '';
    let stateLabel = 'Pending';
    if (evt) {
      if (evt.status === 'failed' || evt.level === 'error' || evt.level === 'fatal') {
        cls = 'fail';
        stateLabel = '✕ Failed';
      } else {
        cls = 'done';
        stateLabel = '✓ Done';
      }
    } else if (tx.status === 'incomplete' || tx.status === 'failed' || tx.status === 'completed') {
      cls = 'missing';
      stateLabel = tx.status === 'failed' ? '— Aborted' : '? Missing';
    }

    return `
      <div class="pipe-step ${cls}">
        <span class="pipe-step-state">${escapeHtml(stateLabel)}</span>
        <code>${escapeHtml(step)}</code>
      </div>`;
  }).join('');
}

async function loadInvestigation(txId) {
  const data = await fetchTransactionDetail(txId);
  const tx = data.transaction;
  const timeline = data.timeline || [];
  const findings = data.findings || [];

  els.invTxId.textContent = tx.transaction_id;

  els.invSummary.innerHTML = `
    <div class="summary-item"><span class="kpi-label">Status</span><strong>${statusBadgeHtml(tx.status)}</strong></div>
    <div class="summary-item"><span class="kpi-label">Service</span><strong>${escapeHtml(tx.service_name)}</strong></div>
    <div class="summary-item"><span class="kpi-label">Workflow</span><strong>${escapeHtml(tx.workflow_name)}</strong></div>
    <div class="summary-item"><span class="kpi-label">Scenario Tag</span><strong>${escapeHtml(labelize(tx.scenario_tag || '—'))}</strong></div>
    <div class="summary-item"><span class="kpi-label">Events</span><strong>${Number(tx.event_count ?? 0)} (${Number(tx.error_count ?? 0)} err, ${Number(tx.warning_count ?? 0)} warn)</strong></div>
    <div class="summary-item"><span class="kpi-label">Duration</span><strong>${escapeHtml(formatDuration(tx.duration_ms))}</strong></div>
    <div class="summary-item"><span class="kpi-label">Started</span><strong>${escapeHtml(formatTimestamp(tx.started_at))}</strong></div>
    <div class="summary-item"><span class="kpi-label">Last Seen</span><strong>${escapeHtml(formatRelativeTime(tx.last_event_at))}</strong></div>
  `;

  renderPipeline(tx, timeline);

  if (findings.length > 0) {
    els.invFindings.innerHTML = findings
      .map((f) => {
        const evidenceHtml = f.evidence
          ? `<details class="json-box"><summary>View rule evidence JSON</summary><pre class="json-pre">${escapeHtml(JSON.stringify(f.evidence, null, 2))}</pre></details>`
          : '';
        return `
          <article class="finding-card sev-${escapeHtml(f.severity)}">
            <div class="alert-top">
              <span class="badge badge-${escapeHtml(f.severity)}">${escapeHtml(f.severity)}</span>
              <span class="badge badge-scenario">${escapeHtml(f.rule_code)}</span>
              <span class="badge badge-scenario">${escapeHtml(labelize(f.failure_category))}</span>
            </div>
            <h3>${escapeHtml(f.title)}</h3>
            <p><strong>Probable Cause:</strong> ${escapeHtml(f.probable_cause)}</p>
            <p><strong>Recommended Action:</strong> ${escapeHtml(f.recommendation)}</p>
            <div class="alert-meta">
              <span>detected: ${escapeHtml(formatTimestamp(f.detected_at))}</span>
              ${f.trigger_event_id ? `<span>trigger event: ${escapeHtml(shortId(f.trigger_event_id))}</span>` : ''}
            </div>
            ${evidenceHtml}
          </article>`;
      })
      .join('');
  } else if (tx.status === 'in_progress') {
    const idleSec = Math.max(0, Math.round((Date.now() - Date.parse(tx.last_event_at)) / 1000));
    const remaining = Math.max(0, state.timeoutSeconds - idleSec);
    els.invFindings.innerHTML = `
      <div class="finding-card monitoring">
        <h3>Transaction Still In Progress</h3>
        <p>No terminal event has been received yet (idle ${idleSec}s). If no completion event arrives within <strong>${remaining}s</strong>, CloudEcho will automatically flag this transaction as <strong>incomplete</strong> (unexpected interruption).</p>
      </div>`;
  } else {
    els.invFindings.innerHTML = `
      <div class="finding-card healthy">
        <h3>Healthy Workflow — No Failure Rules Triggered</h3>
        <p>All observed workflow steps completed without explicit errors, missing mandatory steps, or unexpected interruptions.</p>
      </div>`;
  }

  els.invTimelineCount.textContent = `${timeline.length} chronological event${timeline.length === 1 ? '' : 's'}`;
  if (!timeline.length) {
    els.invTimeline.innerHTML = `<div class="empty-state">No events recorded for this transaction.</div>`;
    return;
  }

  els.invTimeline.innerHTML = timeline
    .map((evt, idx) => {
      const isFail = evt.level === 'error' || evt.level === 'fatal' || evt.status === 'failed';
      const isWarn = evt.level === 'warn';
      const dotCls = isFail ? 'fail' : isWarn ? 'warn' : evt.status === 'succeeded' ? 'ok' : '';
      const isSlow = evt.delta_ms > 10000;
      const metaHtml = evt.metadata
        ? `<details class="json-box"><summary>Event metadata</summary><pre class="json-pre">${escapeHtml(JSON.stringify(evt.metadata, null, 2))}</pre></details>`
        : '';

      return `
        <div class="tl-item">
          <span class="tl-dot ${dotCls}"></span>
          <div class="tl-card ${isFail ? 'fail' : ''}">
            <div class="tl-head">
              <span class="badge badge-scenario">#${idx + 1}</span>
              <span class="tl-step">${escapeHtml(evt.step_name)}</span>
              <span class="badge badge-${escapeHtml(evt.level)}">${escapeHtml(evt.level)}</span>
              <span class="badge badge-${escapeHtml(evt.status)}">${escapeHtml(evt.status)}</span>
              ${evt.error_code ? `<span class="badge badge-critical">${escapeHtml(evt.error_code)}</span>` : ''}
              <span class="tl-delta ${isSlow ? 'slow' : ''}">+${escapeHtml(formatDuration(evt.delta_ms))}</span>
            </div>
            <p class="tl-msg">${escapeHtml(evt.message)}</p>
            <div class="tl-meta-row">
              <span>type: ${escapeHtml(evt.event_type)}</span>
              <span>offset: ${escapeHtml(formatDuration(evt.offset_ms))}</span>
              <span>at: ${escapeHtml(formatTimestamp(evt.occurred_at))}</span>
              <span>event: ${escapeHtml(shortId(evt.event_id))}</span>
            </div>
            ${metaHtml}
          </div>
        </div>`;
    })
    .join('');
}

async function openInvestigation(txId) {
  state.activeTxId = txId;
  setActiveView('investigation');
  const nextUrl = new URL(window.location.href);
  nextUrl.searchParams.set('tx', txId);
  window.history.replaceState({}, '', nextUrl.toString());
  await refreshCurrentView();
}

async function refreshCurrentView() {
  try {
    clearError();
    await refreshHealth();
    if (state.view === 'overview') {
      await loadOverview();
    } else if (state.view === 'transactions') {
      await loadTransactions();
    } else if (state.view === 'failures') {
      await loadFailures();
    } else if (state.view === 'investigation' && state.activeTxId) {
      await loadInvestigation(state.activeTxId);
    }
  } catch (err) {
    showError(`Unable to load live data: ${err.message}`);
  }
}

function scheduleAutoRefresh() {
  if (state.refreshTimer) {
    clearInterval(state.refreshTimer);
    state.refreshTimer = null;
  }
  const intervalMs = Number.parseInt(els.autoRefreshSelect.value, 10);
  if (intervalMs > 0) {
    state.refreshTimer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        refreshCurrentView();
      }
    }, intervalMs);
  }
}

// Event bindings
document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const view = btn.dataset.view;
    state.activeTxId = null;
    const nextUrl = new URL(window.location.href);
    nextUrl.searchParams.delete('tx');
    window.history.replaceState({}, '', nextUrl.toString());
    setActiveView(view);
    refreshCurrentView();
  });
});

document.querySelectorAll('[data-goto]').forEach((btn) => {
  btn.addEventListener('click', () => {
    setActiveView(btn.dataset.goto);
    refreshCurrentView();
  });
});

els.refreshBtn.addEventListener('click', refreshCurrentView);
els.autoRefreshSelect.addEventListener('change', scheduleAutoRefresh);

els.txApplyBtn.addEventListener('click', () => {
  state.txOffset = 0;
  refreshCurrentView();
});
els.txSearch.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    state.txOffset = 0;
    refreshCurrentView();
  }
});
els.txResetBtn.addEventListener('click', () => {
  els.txSearch.value = '';
  els.txStatusFilter.value = '';
  els.txScenarioFilter.value = '';
  state.txOffset = 0;
  refreshCurrentView();
});
els.txPrevBtn.addEventListener('click', () => {
  state.txOffset = Math.max(0, state.txOffset - state.txLimit);
  refreshCurrentView();
});
els.txNextBtn.addEventListener('click', () => {
  state.txOffset += state.txLimit;
  refreshCurrentView();
});

els.failApplyBtn.addEventListener('click', refreshCurrentView);
els.failResetBtn.addEventListener('click', () => {
  els.failSeverityFilter.value = '';
  els.failCategoryFilter.value = '';
  refreshCurrentView();
});

els.invBackBtn.addEventListener('click', () => {
  state.activeTxId = null;
  const nextUrl = new URL(window.location.href);
  nextUrl.searchParams.delete('tx');
  window.history.replaceState({}, '', nextUrl.toString());
  setActiveView(state.previousView || 'overview');
  refreshCurrentView();
});

els.invCopyBtn.addEventListener('click', async () => {
  if (!state.activeTxId) return;
  try {
    await navigator.clipboard.writeText(state.activeTxId);
    els.invCopyBtn.textContent = 'Copied!';
    setTimeout(() => { els.invCopyBtn.textContent = 'Copy'; }, 1200);
  } catch {
    els.invCopyBtn.textContent = 'Select manually';
  }
});

els.invReevaluateBtn.addEventListener('click', async () => {
  if (!state.activeTxId) return;
  els.invReevaluateBtn.disabled = true;
  try {
    await reevaluateTransaction(state.activeTxId);
    await loadInvestigation(state.activeTxId);
  } catch (err) {
    showError(`Re-evaluation failed: ${err.message}`);
  } finally {
    els.invReevaluateBtn.disabled = false;
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    refreshCurrentView();
  }
});

// Boot — support deep link ?tx=<uuid> from DocuFlow Sample App
const initialTx = new URLSearchParams(window.location.search).get('tx');
if (initialTx) {
  state.activeTxId = initialTx;
  setActiveView('investigation');
} else {
  setActiveView('overview');
}
refreshCurrentView();
scheduleAutoRefresh();
