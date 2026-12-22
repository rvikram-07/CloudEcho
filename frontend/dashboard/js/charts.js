/**
 * Lightweight pure SVG/CSS chart renderers for CloudEcho Dashboard.
 * Zero external charting libraries required.
 */
import { escapeHtml, labelize } from './utils.js';

export function renderStatusDonut(container, stats) {
  const segments = [
    { label: 'Completed', value: stats.completed_count || 0, color: '#34d399' },
    { label: 'Failed', value: stats.failed_count || 0, color: '#fb7185' },
    { label: 'Incomplete', value: stats.incomplete_count || 0, color: '#fbbf24' },
    { label: 'In Progress', value: stats.in_progress_count || 0, color: '#818cf8' },
  ];
  const total = segments.reduce((sum, s) => sum + s.value, 0);

  if (total === 0) {
    container.innerHTML = `<div class="empty-state">No transactions recorded yet.<br/>Run a scenario in DocuFlow to populate live charts.</div>`;
    return;
  }

  const radius = 58;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;
  const circles = segments
    .filter((s) => s.value > 0)
    .map((seg) => {
      const length = (seg.value / total) * circumference;
      const circle = `<circle cx="75" cy="75" r="${radius}" fill="none" stroke="${seg.color}" stroke-width="16" stroke-dasharray="${length.toFixed(2)} ${circumference.toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 75 75)" />`;
      offset += length;
      return circle;
    })
    .join('');

  const legend = segments
    .map(
      (s) => `
      <div class="legend-item">
        <span class="legend-swatch" style="background:${s.color}"></span>
        <span>${escapeHtml(s.label)}</span>
        <span class="legend-count">${s.value}</span>
      </div>`,
    )
    .join('');

  container.innerHTML = `
    <div class="donut-wrap">
      <svg width="150" height="150" viewBox="0 0 150 150" role="img" aria-label="Transaction status breakdown">
        <circle cx="75" cy="75" r="${radius}" fill="none" stroke="rgba(148,163,184,0.14)" stroke-width="16" />
        ${circles}
        <text x="75" y="72" text-anchor="middle" fill="#e2e8f0" font-size="24" font-weight="700" font-family="ui-monospace, monospace">${total}</text>
        <text x="75" y="90" text-anchor="middle" fill="#94a3b8" font-size="11">transactions</text>
      </svg>
      <div class="legend">${legend}</div>
    </div>`;
}

export function renderActivityBars(container, activity = []) {
  if (!activity.length) {
    container.innerHTML = `<div class="empty-state">No recent event activity buckets yet.</div>`;
    return;
  }

  const maxEvents = Math.max(1, ...activity.map((a) => a.event_count || 0));
  const width = 340;
  const height = 148;
  const padBottom = 26;
  const padTop = 12;
  const chartH = height - padBottom - padTop;
  const slotW = width / activity.length;
  const barW = Math.max(10, Math.min(28, slotW - 8));

  const bars = activity
    .map((bucket, idx) => {
      const total = bucket.event_count || 0;
      const errors = bucket.error_events || 0;
      const barH = Math.max(3, (total / maxEvents) * chartH);
      const errH = errors > 0 ? Math.max(3, (errors / maxEvents) * chartH) : 0;
      const x = idx * slotW + (slotW - barW) / 2;
      const y = padTop + (chartH - barH);
      const errY = padTop + (chartH - errH);
      const minuteLabel = (bucket.bucket_minute || '').slice(11, 16) || '';
      return `
        <g>
          <title>${escapeHtml(minuteLabel)} UTC — ${total} events (${errors} errors)</title>
          <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${barH.toFixed(1)}" rx="3" fill="#38bdf8" fill-opacity="0.78" />
          ${errH > 0 ? `<rect x="${x.toFixed(1)}" y="${errY.toFixed(1)}" width="${barW.toFixed(1)}" height="${errH.toFixed(1)}" rx="3" fill="#fb7185" />` : ''}
          <text x="${(x + barW / 2).toFixed(1)}" y="${height - 8}" text-anchor="middle" fill="#94a3b8" font-size="9" font-family="ui-monospace, monospace">${escapeHtml(minuteLabel)}</text>
        </g>`;
    })
    .join('');

  container.innerHTML = `
    <svg width="100%" viewBox="0 0 ${width} ${height}" role="img" aria-label="Event volume and error counts by minute">
      <line x1="0" y1="${height - padBottom}" x2="${width}" y2="${height - padBottom}" stroke="rgba(148,163,184,0.2)" />
      ${bars}
    </svg>
    <div style="display:flex;gap:14px;justify-content:center;font-size:0.76rem;color:#94a3b8;margin-top:4px;">
      <span><span style="display:inline-block;width:8px;height:8px;background:#38bdf8;border-radius:2px;margin-right:5px;"></span>Total events</span>
      <span><span style="display:inline-block;width:8px;height:8px;background:#fb7185;border-radius:2px;margin-right:5px;"></span>Error events</span>
    </div>`;
}

export function renderCategoryBars(container, categories = []) {
  if (!categories.length) {
    container.innerHTML = `<div class="empty-state">No failure rules triggered yet.<br/>Healthy system!</div>`;
    return;
  }

  // Merge counts across severities by category
  const merged = new Map();
  for (const row of categories) {
    const key = row.failure_category || 'runtime_error';
    merged.set(key, (merged.get(key) || 0) + (row.count || 0));
  }
  const rows = Array.from(merged.entries()).sort((a, b) => b[1] - a[1]);
  const max = Math.max(1, ...rows.map((r) => r[1]));

  const palette = {
    interruption: '#fbbf24',
    processing_error: '#fb7185',
    validation_error: '#f97316',
    storage_error: '#f43f5e',
    timeout: '#c084fc',
    auth_error: '#e879f9',
    sequence_anomaly: '#38bdf8',
    warning_spike: '#facc15',
    latency_anomaly: '#818cf8',
  };

  container.innerHTML = `<div class="bar-list">${rows
    .map(([category, count]) => {
      const pct = Math.max(6, Math.round((count / max) * 100));
      const color = palette[category] || '#38bdf8';
      return `
        <div class="bar-row">
          <div class="bar-row-head">
            <span>${escapeHtml(labelize(category))}</span>
            <strong style="font-family:var(--mono)">${count}</strong>
          </div>
          <div class="bar-track">
            <div class="bar-fill" style="width:${pct}%;background:${color}"></div>
          </div>
        </div>`;
    })
    .join('')}</div>`;
}
