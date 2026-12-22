# CloudEcho — Backend API Documentation (`cloudecho-api`)

Base URL (production): `https://cloudecho-api.rvikram9486.workers.dev`
Base URL (local dev): `http://localhost:8788`

All endpoints implemented in [`worker/src/index.js`](../worker/src/index.js) return JSON with:
- `Content-Type: application/json; charset=utf-8`
- `X-Content-Type-Options: nosniff`
- `Referrer-Policy: no-referrer`
- `Cache-Control: no-store`
- `Vary: Origin` (plus `Access-Control-Allow-*` headers when `Origin` is in `ALLOWED_ORIGINS`)

## Error Format
All error responses follow:
```json
{
  "ok": false,
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Event payload validation failed.",
    "details": ["...optional array of messages..."]
  }
}
```

## Authentication & Rate Limiting
Ingestion endpoints (`POST /api/events`, `POST /api/events/batch`) support two modes:
1. **`X-API-Key` Mode:** If the client supplies `X-API-Key`, it is verified against the Cloudflare Worker secret `INGEST_API_KEY` using SHA-256 constant-time comparison (`timingSafeSecretEqual`). Returns `401` if unset (`API_KEY_NOT_CONFIGURED`) or invalid (`INVALID_API_KEY`). Bypasses demo service restrictions and demo rate limits.
2. **Browser Demo Mode:** Active when no `X-API-Key` is provided and `ALLOW_DEMO_INGEST === "true"`.
   - Rejects disallowed `Origin` headers with `403 ORIGIN_FORBIDDEN`.
   - Restricts `service_name` to `docuflow-web`, `docuflow-processor`, or `cloudecho-demo`.
   - Enforces D1-backed per-client (`DEMO_RATE_LIMIT_PER_MIN`, default `60`) and global (`DEMO_GLOBAL_RATE_LIMIT_PER_MIN`, default `240`) rate limits with `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `Retry-After` headers.

---

## Endpoints

### `GET /`
- **Purpose:** Basic API banner confirming Worker availability.
- **Auth:** Public.
- **Response (`200 OK`):**
  ```json
  { "ok": true, "service": "cloudecho-api", "message": "CloudEcho monitoring API is running. Use /api/health for status." }
  ```

### `OPTIONS /api/*`
- **Purpose:** CORS preflight handler for API routes.
- **Required headers:** `Origin` (checked against `ALLOWED_ORIGINS`).
- **Response:** `204 No Content` with `Access-Control-Allow-Methods: GET, POST, OPTIONS`, `Access-Control-Allow-Headers: Content-Type, X-API-Key`, `Access-Control-Max-Age: 600`.
- **Errors:** `403 ORIGIN_FORBIDDEN` if `Origin` is not allowlisted.

### `GET /api/health`
- **Purpose:** Verifies Worker health and D1 connectivity (`SELECT 1 AS ok`).
- **Auth:** Public.
- **Response (`200 OK` when connected, `503 Service Unavailable` otherwise):**
  ```json
  {
    "ok": true,
    "service": "cloudecho-api",
    "environment": "production",
    "database": "connected",
    "incomplete_timeout_seconds": 30,
    "demo_ingest_enabled": true,
    "timestamp": "2026-12-22T09:54:37.835Z"
  }
  ```

### `POST /api/events`
- **Purpose:** Validates and persists one application event, updates the correlated parent transaction, and runs the rule-based failure detector.
- **Auth:** `X-API-Key` or demo mode.
- **Required headers:** `Content-Type: application/json` (optional `Origin` / `X-API-Key`).
- **Max body size:** `16 KB` (`16384` bytes).
- **Request body:**
  ```json
  {
    "transaction_id": "uuid (required)",
    "event_id": "uuid (optional — auto-generated if omitted; enables idempotency)",
    "service_name": "string <= 64 (required; allowlisted in demo mode)",
    "workflow_name": "string <= 64 (optional, default 'document_processing')",
    "scenario_tag": "string <= 64 (optional)",
    "step_name": "string <= 64 (required)",
    "event_type": "string <= 64 (required)",
    "level": "info | warn | error | fatal (required)",
    "status": "started | in_progress | succeeded | failed | skipped (required)",
    "message": "non-empty string <= 500 (required)",
    "error_code": "uppercase [A-Z0-9_.-] <= 64 (optional)",
    "metadata": "plain JSON object <= 8 KB, depth <= 4, max 50 entries (optional)",
    "occurred_at": "ISO-8601 UTC timestamp with 1-6 fractional digits (optional)",
    "sequence_no": "integer 0..100000 (optional, default 0)"
  }
  ```
- **Response (`201 Created`, or `200 OK` when `duplicate: true`):**
  ```json
  {
    "ok": true,
    "duplicate": false,
    "transaction_id": "...",
    "event_id": "...",
    "status": "in_progress",
    "event_count": 3,
    "detected_rules": [],
    "auth_mode": "demo"
  }
  ```
- **Errors:** `400 VALIDATION_ERROR | EMPTY_BODY | INVALID_JSON`, `401 AUTHENTICATION_REQUIRED | INVALID_API_KEY | API_KEY_NOT_CONFIGURED`, `403 ORIGIN_FORBIDDEN`, `413 PAYLOAD_TOO_LARGE`, `415 UNSUPPORTED_MEDIA_TYPE`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `POST /api/events/batch`
- **Purpose:** Validates and ingests between `1` and `25` events in a single request (each event uses the same single-event ingestion and detection logic).
- **Auth:** `X-API-Key` or demo mode (rate-limit cost equals batch size).
- **Required headers:** `Content-Type: application/json`.
- **Max body size:** `128 KB` (`131072` bytes).
- **Request body:** `{ "events": [ /* 1..25 event objects matching POST /api/events */ ] }`
- **Response (`201 Created`):**
  ```json
  { "ok": true, "processed": 2, "results": [ /* per-event results */ ], "auth_mode": "api_key" }
  ```
- **Errors:** Same status codes as `POST /api/events`.

### `GET /api/stats`
- **Purpose:** Runs the stale-transaction sweep (`> INCOMPLETE_TIMEOUT_SECONDS`) and returns live aggregate metrics from D1 for the dashboard overview and SVG charts.
- **Auth:** Public read-only.
- **Response (`200 OK`):**
  ```json
  {
    "ok": true,
    "total_transactions": 3,
    "completed_count": 1,
    "failed_count": 1,
    "incomplete_count": 1,
    "in_progress_count": 0,
    "failure_rate_percent": 66.7,
    "total_events": 15,
    "avg_duration_ms": 6836,
    "incomplete_timeout_seconds": 30,
    "failures_by_category": [{ "failure_category": "interruption", "severity": "high", "count": 1 }],
    "events_by_level": [{ "level": "error", "count": 2 }, { "level": "info", "count": 13 }],
    "recent_activity": [{ "bucket_minute": "2026-12-22T11:05", "event_count": 15, "error_events": 2 }],
    "generated_at": "2026-12-22T11:07:53.870Z"
  }
  ```

### `GET /api/transactions`
- **Purpose:** Runs stale sweep and lists correlated transactions with pagination and filtering.
- **Auth:** Public read-only.
- **Query parameters (all optional):**
  - `status`: `in_progress | completed | failed | incomplete`
  - `service`: identifier string (≤ 64 chars)
  - `scenario`: identifier string (≤ 64 chars)
  - `search`: substring search across `transaction_id`, `service_name`, `last_step`, `workflow_name` (≤ 120 chars)
  - `from`, `to`: ISO-8601 timestamp bounds on `started_at`
  - `limit`: integer `1..100` (default `25`)
  - `offset`: integer `0..10000` (default `0`)
- **Response (`200 OK`):** `{ "ok": true, "total": 3, "limit": 25, "offset": 0, "transactions": [ /* rows with finding_count & primary_finding_title */ ] }`
- **Errors:** `400 INVALID_QUERY`.

### `GET /api/transactions/:id`
- **Purpose:** Returns full investigation data for one transaction: summary row, chronologically ordered `timeline` (with `delta_ms`, `offset_ms`, parsed `metadata`), and `findings` (with parsed `evidence`). Evaluates stale `in_progress` transactions on read.
- **Auth:** Public read-only.
- **Response (`200 OK`):** `{ "ok": true, "transaction": { ... }, "timeline": [ ... ], "findings": [ ... ] }`
- **Errors:** `400 INVALID_ID` (non-UUID), `404 NOT_FOUND`.

### `POST /api/transactions/:id/evaluate`
- **Purpose:** Explicitly re-runs the deterministic rule-based failure detector on stored events for `:id` and persists updated status/findings.
- **Auth / Protection:** Rejects disallowed `Origin` headers with `403 ORIGIN_FORBIDDEN`; validates UUID.
- **Response (`200 OK`):** `{ "ok": true, "transaction_id": "...", "analysis": { /* status, counters, findings */ } }`
- **Errors:** `400 INVALID_ID`, `403 ORIGIN_FORBIDDEN`, `404 NOT_FOUND`.

### `GET /api/failures`
- **Purpose:** Runs stale sweep and lists detected failure, interruption, and anomaly findings joined with transaction metadata.
- **Auth:** Public read-only.
- **Query parameters (all optional):**
  - `severity`: `low | medium | high | critical`
  - `category`: `processing_error | validation_error | storage_error | auth_error | timeout | interruption | sequence_anomaly | warning_spike | latency_anomaly | runtime_error`
  - `rule_code`: uppercase `[A-Z0-9_.-]` ≤ 64
  - `limit`: integer `1..100` (default `25`)
  - `offset`: integer `0..10000` (default `0`)
- **Response (`200 OK`):** `{ "ok": true, "total": 3, "limit": 25, "offset": 0, "failures": [ ... ] }`
- **Errors:** `400 INVALID_QUERY`.

### Unmatched Routes
- Any other path/method returns `404 NOT_FOUND` (`"Endpoint not found."`).
