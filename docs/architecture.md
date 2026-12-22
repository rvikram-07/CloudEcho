# CloudEcho — System Architecture

This document describes the **actual implemented architecture** of CloudEcho across Cloudflare Pages, Cloudflare Workers, and Cloudflare D1, as well as the local Node.js development runtime.

## High-Level Production Architecture

```mermaid
flowchart TB
    subgraph Client["User Browser"]
        Portal["CloudEcho Portal (/)"]
        Dash["Investigation Dashboard (/dashboard/)"]
        App["DocuFlow Sample App (/sample-app/)"]
    end

    subgraph Pages["Cloudflare Pages (project: cloudecho)"]
        Static["Static HTML / CSS / ES Modules + config.js<br/>https://cloudecho-c3x.pages.dev"]
    end

    subgraph Edge["Cloudflare Worker (cloudecho-api)"]
        Router["Fetch Router (src/index.js)"]
        CORS["CORS & Security Headers (src/responses.js)"]
        Auth["Auth & Rate Limiter (src/auth.js)"]
        Val["Schema & Byte-Limit Validator (src/validator.js)"]
        Det["Rule-Based Failure Detector (src/detector.js)"]
        DAL["Parameterized D1 Layer (src/db.js)"]
    end

    subgraph Data["Cloudflare D1 (cloudecho-db)"]
        TX[("transactions")]
        EV[("events")]
        FA[("failure_analyses")]
        RL[("rate_limits")]
    end

    CLI["Optional CLI Simulator<br/>(scripts/simulate-events.mjs)"]

    Static -. "Serves static assets" .-> Client
    App -- "POST /api/events (JSON, Origin header)" --> Router
    Dash -- "GET /api/health, /stats, /transactions, /failures<br/>POST /api/transactions/:id/evaluate" --> Router
    Portal -- "GET /api/health" --> Router
    CLI -- "POST /api/events (X-API-Key or demo mode)" --> Router

    Router --> CORS
    Router --> Auth
    Auth --> RL
    Router --> Val
    Val --> DAL
    DAL --> TX
    DAL --> EV
    DAL --> Det
    Det --> FA
```

## Components

### 1. Cloudflare Pages (`cloudecho`)
- Hosts the static `frontend/` directory at `https://cloudecho-c3x.pages.dev` with no build step and no frontend framework.
- Contains **zero secrets, API keys, or database IDs**.
- [`frontend/config.js`](../frontend/config.js) selects:
  - `window.location.origin` when opened on `localhost` or `127.0.0.1`.
  - `https://cloudecho-api.rvikram9486.workers.dev` on all non-local hostnames.

### 2. Cloudflare Worker (`cloudecho-api`)
- Single zero-dependency ES module Worker (`worker/src/index.js`) bound to D1 as `env.DB`.
- Modular layout:
  - `src/index.js`: Request routing, HTTP method dispatch, CORS preflight handling, and safe error catching (never exposes SQL details or stack traces).
  - `src/responses.js`: Strict `ALLOWED_ORIGINS` CORS enforcement plus `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, and `Vary: Origin`.
  - `src/auth.js`: Supports timing-safe `X-API-Key` validation (SHA-256 constant-time compare against `env.INGEST_API_KEY`) and scoped browser demo mode (`ALLOW_DEMO_INGEST === "true"`) with D1-backed fixed-window rate limiting using SHA-256 hashed client IPs.
  - `src/validator.js`: Enforces `Content-Type: application/json`, payload size caps (`16 KB` single / `128 KB` batch / `8 KB` metadata), UUID format, enum whitelists, string length limits, nesting depth (`<= 4`), and forbidden keys (`__proto__`, `constructor`, `prototype`).
  - `src/detector.js`: Pure deterministic rule-based analysis engine and chronological timeline builder (`delta_ms` and `offset_ms`).
  - `src/db.js`: Parameterized D1 prepared statements, atomic `env.DB.batch()` writes, idempotent `INSERT OR IGNORE` on `event_id`, and on-read stale-transaction sweeps.
  - `src/config.js`: Centralized limits, allowed enums, expected workflow steps, and `ERROR_CAUSE_MAP`.

### 3. Cloudflare D1 (`cloudecho-db`)
- Serverless SQLite database bound via `env.DB` (`5656b2f0-0cbb-4fbd-9e5c-a898020bf9f6`).
- Managed through `worker/migrations/0001_init.sql` (see [database.md](./database.md)).
- Region: `APAC` (served via `SIN` during remote inspection).

## Request & Processing Workflow

```mermaid
sequenceDiagram
    participant App as DocuFlow / CLI
    participant Worker as cloudecho-api Worker
    participant D1 as cloudecho-db (D1)
    participant Dash as CloudEcho Dashboard

    App->>App: Generate transaction_id & event_id (UUID)
    App->>Worker: POST /api/events
    Worker->>Worker: Authorize (X-API-Key or demo origin check)
    opt Demo Mode
        Worker->>D1: Atomic increment client + global rate_limits buckets
    end
    Worker->>Worker: Validate JSON, size (<=16KB), UUIDs, enums, metadata
    Worker->>D1: db.batch(): upsert transaction + INSERT OR IGNORE event
    Worker->>D1: Read correlated events for transaction_id
    Worker->>Worker: Run analyzeTransaction() rules
    opt Rule(s) triggered
        Worker->>D1: Upsert failure_analyses rows
    end
    Worker-->>App: 201 Created (or 200 duplicate:true) + detected_rules

    Dash->>Worker: GET /api/stats (polls every 5s when tab visible)
    Worker->>D1: Sweep stale in_progress (>30s) -> incomplete
    Worker->>D1: Aggregate KPIs, levels, categories, activity buckets
    Worker-->>Dash: Live JSON metrics

    Dash->>Worker: GET /api/transactions/:id
    Worker->>D1: Read transaction, ordered events, failure_analyses
    Worker-->>Dash: Timeline (+delta_ms, +offset_ms) & probable causes
```

## Key Design Mechanisms

### Transaction Correlation
- Every workflow generates one UUID `transaction_id`.
- Each event carries its own UUID `event_id` (enforcing idempotent retries via `UNIQUE(event_id)`), `occurred_at`, and optional `sequence_no`.
- `db.js` groups events by `transaction_id` ordered by `occurred_at ASC, sequence_no ASC, id ASC` and updates summary counters (`event_count`, `error_count`, `warning_count`, `duration_ms`, `last_step`, `status`).

### Failure & Interruption Detection (`src/detector.js`)
The engine **never inspects `scenario_tag`**; it evaluates only observed events, levels, statuses, error codes, sequence order, and timestamps:

| Rule Code | Condition | Category | Severity |
| :--- | :--- | :--- | :--- |
| `RULE_EXPLICIT_ERROR` | Event has `level` in `error \| fatal` or `status === 'failed'` | Mapped via `ERROR_CAUSE_MAP` or keyword inference (`processing_error`, `validation_error`, `storage_error`, `auth_error`, `timeout`, `runtime_error`) | `high` (`critical` for storage/fatal) |
| `RULE_UNEXPECTED_INTERRUPTION` | Not terminal and `now - last_event_at >= INCOMPLETE_TIMEOUT_SECONDS` (default `30s`) | `interruption` | `high` |
| `RULE_MISSING_REQUIRED_STEP` | `document_processing` completed without `file_validated` or `storage_committed` | `sequence_anomaly` | `medium` |
| `RULE_WARNING_SPIKE` | `warning_count >= 2` in one transaction | `warning_spike` | `medium` |
| `RULE_HIGH_LATENCY_STEP` | Gap between consecutive events `> 10000 ms` | `latency_anomaly` | `low` |

Status precedence: `failed` > `incomplete` > `completed` > `in_progress`.

### Unexpected Interruption Detection (Free-Tier Friendly)
Instead of relying on background queues or cron triggers, CloudEcho performs an **on-read stale sweep** (`sweepStaleTransactions()` in `src/db.js`, capped at `25` rows per sweep) inside `GET /api/stats`, `GET /api/transactions`, and `GET /api/failures`, and per-transaction evaluation on `GET /api/transactions/:id` and `POST /api/transactions/:id/evaluate`. When an `in_progress` transaction exceeds `INCOMPLETE_TIMEOUT_SECONDS` (`30s`), its status transitions to `incomplete` and `RULE_UNEXPECTED_INTERRUPTION` is persisted.

If a previously `incomplete` transaction later receives a valid terminal completion event, the stale `RULE_UNEXPECTED_INTERRUPTION` finding is deleted automatically.

### Dashboard Data Retrieval
- Live polling defaults to `5s` (`10s` or `Off` selectable) and automatically pauses when `document.visibilityState === 'hidden'`.
- All rendered database values pass through `escapeHtml()` or `textContent` to prevent XSS.
- Charts are rendered using inline SVG and CSS bars with zero third-party charting libraries.

### CORS Configuration
- Controlled via `ALLOWED_ORIGINS` (comma-separated exact origin list — no wildcards).
- Production value in `worker/wrangler.jsonc`:
  `https://cloudecho-c3x.pages.dev,http://localhost:8788,http://127.0.0.1:8788,http://localhost:5500,http://127.0.0.1:5500`
- Disallowed origins receive `403 ORIGIN_FORBIDDEN` on `OPTIONS` preflight, demo `POST /api/events` (and batch), and `POST /api/transactions/:id/evaluate`, and receive no `Access-Control-Allow-Origin` header on `GET` requests.
- **Note:** CORS protects browser cross-origin access; it is not authentication by itself. Demo ingestion is additionally protected by service allowlists, strict schema/byte validation, and D1-backed rate limits.

## Local Development Architecture
Because Windows Application Control blocks `workerd.exe` on the development machine, `scripts/local-dev-server.mjs` runs the **unmodified** `worker/src/index.js` router against a persistent local SQLite file (`.local-data/cloudecho-local.sqlite`) initialized with `worker/migrations/0001_init.sql` via Node.js 24's built-in `node:http` and `node:sqlite`.
