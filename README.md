# CloudEcho

**A Cloud-Based Real-Time Application Event Monitoring and Failure Investigation System** built on **Cloudflare Pages**, **Cloudflare Workers**, and **Cloudflare D1** using zero-framework HTML, CSS, and JavaScript.

---

## 1. Project Overview

CloudEcho collects structured telemetry events from running application workflows over HTTPS, persists them in Cloudflare D1, correlates events under unique transaction UUIDs, detects explicit failures and unexpected interruptions using deterministic rules, and surfaces chronological timelines and probable causes through a responsive web dashboard.

It includes **DocuFlow**, an interactive sample document-processing application that emits real multi-step workflow events to demonstrate healthy executions, processing failures, and unexpected interruptions.

## 2. Problem Statement

When distributed or browser-to-cloud applications fail or stop midway through a workflow (due to parsing errors, storage faults, network disconnects, or crashes), developers often lack correlated logs linking every step of a single execution. Without transaction correlation and interruption detection, diagnosing *which* step failed and *why* requires slow manual inspection.

## 3. Objectives

- Capture structured application events over a validated REST API and store them persistently in a serverless cloud database (Cloudflare D1).
- Correlate related events using unique UUID `transaction_id` values and prevent duplicates with UUID `event_id` idempotency.
- Automatically detect explicit errors, missing required workflow steps, warning spikes, elevated inter-step latency, and unexpected interruptions.
- Reconstruct chronological event timelines with inter-step latency (`+Δms`) and display probable causes and remediation guidance in a live dashboard.
- Operate within Cloudflare's free tier with understandable, zero-framework code suitable for a university Cloud Computing project.

## 4. Key Features

- **Validated Event Ingestion:** Single-event (`POST /api/events`) and batch (`POST /api/events/batch`, up to 25 events) ingestion with strict byte limits, UUID/enum validation, and metadata depth checks.
- **Idempotent Correlation:** `UNIQUE(event_id)` prevents duplicate writes on retries while grouping related events under `transaction_id`.
- **Rule-Based Failure Detection:** Deterministic analysis engine (`worker/src/detector.js`) running 5 detection rules with zero hardcoded statistics and without reading `scenario_tag`.
- **Automatic Interruption Sweeping:** On-read timeout sweep marks stale `in_progress` transactions as `incomplete` after `INCOMPLETE_TIMEOUT_SECONDS` (default `30s`).
- **Live Investigation Dashboard:** KPI cards, inline SVG charts (status donut, event volume/error bars, category bars), searchable/filterable transactions table, failure alerts feed, pipeline coverage stepper, and deep-link investigation views (`?tx=<uuid>`).
- **DocuFlow Sample App:** Interactive portal supporting preset/local file metadata selection, three one-click demo scenarios, selectable error codes, a live 30s interruption countdown, and an optional step-by-step manual mode.
- **Security Controls:** Parameterized D1 SQL queries, strict CORS origin allowlisting, timing-safe `X-API-Key` support, D1-backed demo rate limiting (SHA-256 hashed IPs), and XSS-safe DOM rendering.

## 5. System Architecture

CloudEcho separates the static frontend (**Cloudflare Pages**), stateless API & rule engine (**Cloudflare Workers**), and relational SQLite storage (**Cloudflare D1**).

See [docs/architecture.md](docs/architecture.md) for full Mermaid system and sequence diagrams, and [docs/project-structure.md](docs/project-structure.md) for the complete file map.

## 6. Technology Stack

- **Frontend:** HTML5, CSS3 (Grid/Flexbox, CSS variables), Vanilla ES JavaScript, inline SVG charts (zero frameworks or chart libraries).
- **Backend:** Cloudflare Workers (native ES module `fetch` handler, zero runtime dependencies).
- **Cloud Database:** Cloudflare D1 (serverless SQLite).
- **Hosting:** Cloudflare Pages (frontend) + Cloudflare Workers (API) — free tier.
- **Local Development:** Node.js 24 (`node:http`, `node:sqlite`, `node:test`) running the unmodified Worker router and D1 SQL migration.
- **CLI / Tooling:** Wrangler (`4.x`, `devDependency` inside `worker/`), Git.

## 7. Cloudflare Deployment Architecture

| Component | Service | Name / Identifier |
| :--- | :--- | :--- |
| Static Frontend | Cloudflare Pages | `cloudecho` (`cloudecho-c3x.pages.dev`) |
| Backend API | Cloudflare Worker | `cloudecho-api` (`cloudecho-api.rvikram9486.workers.dev`) |
| Cloud Database | Cloudflare D1 | `cloudecho-db` (binding: `DB`) |
| Schema Migration | D1 SQLite Migration | `worker/migrations/0001_init.sql` |

## 8. Frontend Components

- **Launcher Portal (`frontend/index.html`):** Links to the dashboard and DocuFlow while calling `GET /api/health` to display live API/database status and timeout settings.
- **Investigation Dashboard (`frontend/dashboard/`):**
  - `index.html`, `css/styles.css`: Responsive dark-mode layout (desktop, tablet, mobile).
  - `js/api.js`: Centralized fetch wrapper reading `window.CLOUDECHO_CONFIG.apiBaseUrl`.
  - `js/app.js`: Manages Overview, Transactions, Failure Alerts, and Investigation views, pagination, filtering, tab-visibility-aware polling (`5s` / `10s` / `Off`), `?tx=<uuid>` deep linking, and rule re-evaluation.
  - `js/charts.js`: Pure SVG/CSS charts rendered exclusively from `/api/stats`.
  - `js/utils.js`: `escapeHtml()`, duration/timestamp formatters, and expected pipeline step constants.
- **DocuFlow Sample App (`frontend/sample-app/`):**
  - `index.html`, `css/styles.css`, `js/docuflow.js`: Sends live sequential `POST /api/events` calls using preset or local file metadata (file contents are never uploaded).
- **Public Config (`frontend/config.js`):** Auto-selects `window.location.origin` on `localhost`/`127.0.0.1` and `https://cloudecho-api.rvikram9486.workers.dev` in production. Contains zero secrets.

## 9. Backend API

The Worker (`worker/src/index.js`) handles routing, CORS preflight (`OPTIONS /api/*`), authentication, rate limiting, strict payload validation, D1 persistence, failure detection, and safe JSON error responses. Full endpoint reference: [docs/api.md](docs/api.md).

## 10. Database Design

Cloudflare D1 (`cloudecho-db`) uses four normalized tables defined in [worker/migrations/0001_init.sql](worker/migrations/0001_init.sql):
- **`transactions`** — correlated summary rows keyed by `transaction_id`.
- **`events`** — append-only chronological event log with `UNIQUE(event_id)` and cascading FK.
- **`failure_analyses`** — deterministic rule findings with `UNIQUE(transaction_id, rule_code)` and cascading FK.
- **`rate_limits`** — fixed-window demo ingestion counters keyed by SHA-256 client hashes (no raw IPs).

Full schema, constraints, ER diagram, and 9 indexes: [docs/database.md](docs/database.md).

## 11. Event Ingestion and Processing

1. Producer generates UUID `transaction_id` and UUID `event_id` and calls `POST /api/events` (or `/api/events/batch`).
2. `auth.js` verifies `X-API-Key` (if supplied) or applies demo mode origin checks + D1-backed per-client/global rate limits.
3. `validator.js` checks `Content-Type: application/json`, byte cap (`16 KB` single / `128 KB` batch), UUID format, enums, string lengths, and metadata limits (`<= 8 KB`, depth `<= 4`, no prototype-pollution keys).
4. `db.js` atomically upserts the parent `transactions` row and runs `INSERT OR IGNORE` on `events` via `env.DB.batch()`.
5. `evaluateAndPersistTransaction()` reads correlated events, executes `analyzeTransaction()`, updates the transaction summary, and upserts any triggered `failure_analyses` findings.

## 12. Transaction Monitoring

Every event sharing a `transaction_id` is ordered by `occurred_at ASC, sequence_no ASC, id ASC`. Summary metrics maintained per transaction include `status` (`in_progress`, `completed`, `failed`, `incomplete`), `started_at`, `last_event_at`, `ended_at`, `duration_ms`, `event_count`, `error_count`, `warning_count`, and `last_step`.

## 13. Failure Detection and Analysis

Implemented in `worker/src/detector.js` as pure, deterministic rules (never reading `scenario_tag`):
- **`RULE_EXPLICIT_ERROR`** (`high` / `critical`): Triggered by `level` in `error | fatal` or `status === 'failed'`; maps `error_code` via `ERROR_CAUSE_MAP` (or keyword inference) to probable cause and remediation.
- **`RULE_UNEXPECTED_INTERRUPTION`** (`high`): Triggered when a non-terminal transaction stays idle `>= INCOMPLETE_TIMEOUT_SECONDS` (`30s`); reports last succeeded step and expected next step.
- **`RULE_MISSING_REQUIRED_STEP`** (`medium`): Triggered if `document_processing` completes without `file_validated` or `storage_committed`.
- **`RULE_WARNING_SPIKE`** (`medium`): Triggered when `warning_count >= 2` in one transaction.
- **`RULE_HIGH_LATENCY_STEP`** (`low`): Triggered when consecutive events are separated by `> 10000 ms`.

Status precedence: `failed` > `incomplete` > `completed` > `in_progress`.

## 14. Dashboard Functionality

- **Overview:** 6 live KPI cards, Transaction Status Breakdown donut, Event Volume & Errors bar chart, Detected Failure Categories chart, Recent Alerts feed, and Recent Transactions table.
- **Transactions:** Paginated table with text search (`transaction_id`, `service_name`, `last_step`, `workflow_name`), status filter, and scenario filter.
- **Failure Alerts:** Feed filterable by severity (`low`–`critical`) and category (`processing_error`, `interruption`, `latency_anomaly`, etc.).
- **Investigation View (`?tx=<uuid>`):** 8-card summary grid, 7-step Pipeline Coverage strip (`DONE` / `FAILED` / `ABORTED` / `MISSING`), expandable rule evidence JSON, probable cause & recommendation cards, chronological timeline (`+Δms`, `offset_ms`, expandable metadata), copy-ID button, and manual **Re-evaluate Rules** action.

## 15. DocuFlow Demonstration Scenarios

Standard pipeline: `workflow_started` → `file_validated` → `file_uploaded` → `file_parsed` → `metadata_indexed` → `storage_committed` → `workflow_completed`.

1. **Normal Operation:** Runs all 7 steps cleanly and finishes with `completed` and `0` findings.
2. **File Processing Failure:** Passes validation and upload, then emits a failing step (`FILE_PARSE_ERROR`, `FILE_FORMAT_UNSUPPORTED`, `FILE_CORRUPTED`, `CHECKSUM_MISMATCH`, or `STORAGE_WRITE_FAILED`) and closes with `workflow_failed` → triggers `RULE_EXPLICIT_ERROR`.
3. **Unexpected Interruption:** Runs through `file_uploaded`, stops with no terminal event, and shows a live 30s countdown. After 30s, CloudEcho's stale sweep flags it `incomplete` → triggers `RULE_UNEXPECTED_INTERRUPTION`.

## 16. Production Deployment URLs

- **Portal:** https://cloudecho-c3x.pages.dev/
- **Dashboard:** https://cloudecho-c3x.pages.dev/dashboard/
- **DocuFlow:** https://cloudecho-c3x.pages.dev/sample-app/
- **API Health:** https://cloudecho-api.rvikram9486.workers.dev/api/health

*(Latest verified Worker version from December 22, 2026: see [docs/production-verification.md](docs/production-verification.md).)*

## 17. Local Development Setup

```powershell
# Start the local server (serves frontend + unmodified Worker router + persistent SQLite DB)
node scripts/local-dev-server.mjs
```

Local URLs:
- Portal: `http://localhost:8788/`
- Dashboard: `http://localhost:8788/dashboard/`
- DocuFlow: `http://localhost:8788/sample-app/`
- API Health: `http://localhost:8788/api/health`

*(Optional CLI simulator: `node scripts/simulate-events.mjs --scenario all`.)*

> On Windows machines where Application Control blocks `workerd.exe`, use `node scripts/local-dev-server.mjs` instead of `wrangler dev --local`. Do **not** disable Windows security policies.

## 18. Configuration and Environment Variables

Non-secret Worker configuration in [worker/wrangler.jsonc](worker/wrangler.jsonc):

| Variable | Configured Value | Purpose |
| :--- | :--- | :--- |
| `ENVIRONMENT` | `"production"` | Reported by `GET /api/health` |
| `ALLOWED_ORIGINS` | `https://cloudecho-c3x.pages.dev` + localhost dev origins | Comma-separated exact CORS origin allowlist |
| `INCOMPLETE_TIMEOUT_SECONDS` | `"30"` | Idle threshold before flagging `incomplete` |
| `ALLOW_DEMO_INGEST` | `"true"` | Enables scoped, rate-limited browser demo ingestion |
| `DEMO_RATE_LIMIT_PER_MIN` | `"60"` | Per-client hashed-IP limit per minute |
| `DEMO_GLOBAL_RATE_LIMIT_PER_MIN` | `"240"` | Global demo ingestion limit per minute |

Optional Worker secret (never committed or exposed in frontend files):
- `INGEST_API_KEY`: Enables `X-API-Key` authentication for trusted CLI/external callers (`npx wrangler secret put INGEST_API_KEY`, or mirrored locally in gitignored `worker/.dev.vars` based on `worker/.dev.vars.example`).

## 19. API Endpoint Documentation

| Method | Path | Purpose | Auth |
| :--- | :--- | :--- | :--- |
| `GET` | `/` | API status banner | Public |
| `OPTIONS` | `/api/*` | CORS preflight | Origin allowlist |
| `GET` | `/api/health` | Worker & D1 health check | Public |
| `POST` | `/api/events` | Ingest a single validated event | `X-API-Key` or demo mode |
| `POST` | `/api/events/batch` | Ingest 1–25 validated events | `X-API-Key` or demo mode |
| `GET` | `/api/stats` | Live dashboard aggregates & chart series | Public read-only |
| `GET` | `/api/transactions` | Filtered, paginated transaction list | Public read-only |
| `GET` | `/api/transactions/:id` | Timeline (`+Δms`) & findings for one transaction | Public read-only |
| `POST` | `/api/transactions/:id/evaluate` | Re-run rule-based detection on stored events | Origin allowlist |
| `GET` | `/api/failures` | Filtered failure/interruption alerts feed | Public read-only |

Full request/response schemas and error codes: [docs/api.md](docs/api.md).

## 20. Testing and Verification

### Automated Backend Suite (Unit + SQLite Integration)
```powershell
cd worker
npm test
```
Runs 21 tests across `auth.test.mjs`, `detector.test.mjs`, `validator.test.mjs`, and `integration.test.mjs` using Node's built-in `node:test` and `node:sqlite` (zero external test dependencies).

### Production Verification Record
See [docs/production-verification.md](docs/production-verification.md) for the December 22, 2026 Phase 3, Step 6 verification results (CORS checks, all three DocuFlow scenarios on Cloudflare Pages → Workers → D1, remote `sqlite_master`/row queries, and zero-error Chrome console/network audit).

## 21. Security Considerations

- **SQL Injection Prevention:** 100% parameterized D1 prepared statements (`?1, ?2, ...`).
- **XSS Prevention:** All dynamic database values rendered via `escapeHtml()` or `textContent`.
- **No Frontend Secrets:** `frontend/config.js` contains only the public Worker URL.
- **Timing-Safe API Key Verification:** `INGEST_API_KEY` compared via SHA-256 constant-time loop (`timingSafeSecretEqual`).
- **Privacy-Preserving Rate Limiting:** Client IPs are SHA-256 hashed before storage in `rate_limits`.
- **Strict Payload Validation:** Byte caps (`16 KB` / `128 KB` / `8 KB` metadata), UUID checks, enum whitelists, nesting depth cap (`4`), and prototype-pollution key rejection.
- **Security Headers & CORS:** `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, `Vary: Origin`, and exact-match `ALLOWED_ORIGINS` (note: CORS is **not** authentication by itself).

## 22. Project Limitations and Future Enhancements

### Current Limitations
- **Windows local runtime:** Application Control blocks `workerd.exe` on the development machine, so local testing uses `scripts/local-dev-server.mjs` instead of `wrangler dev --local`.
- **Read-triggered stale sweep:** Unexpected interruption detection runs on read (`GET /api/stats`, `/api/transactions`, `/api/failures`, `/api/transactions/:id`) rather than on a scheduled background job.
- **No dashboard authentication:** Read endpoints (`GET /api/stats`, `/api/transactions`, `/api/failures`) are public for demonstration purposes.
- **Timestamp regex:** `validator.js` accepts 1–6 fractional second digits in ISO-8601 timestamps (standard JS `toISOString()` uses 3; PowerShell's default `"o"` emits 7).
- **Optional `INGEST_API_KEY`:** Not configured remotely yet; demo ingestion relies on `ALLOW_DEMO_INGEST`, origin checks, strict validation, and D1 rate limits.

### Potential Future Enhancements
- Scheduled Cron Trigger for proactive interruption detection and retention cleanup.
- Authenticated dashboard access (e.g., Cloudflare Access or session auth) and multi-tenant API keys.
- Webhook/email alerting on `critical` / `high` findings.
- Support for additional workflow templates beyond `document_processing`.
- Automated CI test & deployment workflow via GitHub Actions.

## 23. Documentation Index

- [docs/architecture.md](docs/architecture.md) — System & sequence architecture diagrams
- [docs/database.md](docs/database.md) — D1 schema, ER diagram, and indexes
- [docs/api.md](docs/api.md) — Complete REST API specification
- [docs/production-verification.md](docs/production-verification.md) — December 22, 2026 verification evidence
- [docs/project-structure.md](docs/project-structure.md) — Repository directory & file reference
