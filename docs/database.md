# CloudEcho — Database Schema (`cloudecho-db`)

This document reflects the exact implemented schema in [`worker/migrations/0001_init.sql`](../worker/migrations/0001_init.sql) for **Cloudflare D1** (`SQLite`).

- **Database name:** `cloudecho-db`
- **Database ID:** `5656b2f0-0cbb-4fbd-9e5c-a898020bf9f6`
- **Worker binding:** `DB`
- **Foreign keys:** `PRAGMA foreign_keys = ON;`

## Entity-Relationship Diagram

```mermaid
erDiagram
    transactions ||--o{ events : "contains (ON DELETE CASCADE)"
    transactions ||--o{ failure_analyses : "diagnosed by (ON DELETE CASCADE)"

    transactions {
        TEXT transaction_id PK
        TEXT service_name
        TEXT workflow_name
        TEXT scenario_tag
        TEXT status
        TEXT started_at
        TEXT last_event_at
        TEXT ended_at
        INTEGER duration_ms
        INTEGER event_count
        INTEGER error_count
        INTEGER warning_count
        TEXT last_step
        TEXT created_at
        TEXT updated_at
    }

    events {
        INTEGER id PK
        TEXT event_id UK
        TEXT transaction_id FK
        TEXT service_name
        TEXT step_name
        TEXT event_type
        TEXT level
        TEXT status
        TEXT message
        TEXT error_code
        TEXT metadata_json
        TEXT occurred_at
        TEXT received_at
        INTEGER sequence_no
    }

    failure_analyses {
        INTEGER id PK
        TEXT transaction_id FK
        TEXT trigger_event_id
        TEXT rule_code
        TEXT failure_category
        TEXT severity
        TEXT title
        TEXT probable_cause
        TEXT recommendation
        TEXT evidence_json
        TEXT detected_at
    }

    rate_limits {
        TEXT bucket_key PK
        INTEGER request_count
        INTEGER window_expires_at
    }
```

## Tables

### 1. `transactions`
**Purpose:** Stores one correlated summary record per workflow `transaction_id` for fast KPI aggregation, status filtering, and stale-timeout sweeps.

| Column | Type | Constraints | Default | Description |
| :--- | :--- | :--- | :--- | :--- |
| `transaction_id` | `TEXT` | `PRIMARY KEY` | — | Client-assigned UUID identifying the workflow. |
| `service_name` | `TEXT` | `NOT NULL` | — | Originating service (e.g., `docuflow-web`). |
| `workflow_name` | `TEXT` | `NOT NULL` | — | Workflow identifier (default `document_processing`). |
| `scenario_tag` | `TEXT` | nullable | `NULL` | Optional demo label (never read by failure detector). |
| `status` | `TEXT` | `NOT NULL`, `CHECK` in `('in_progress', 'completed', 'failed', 'incomplete')` | — | Derived workflow status. |
| `started_at` | `TEXT` | `NOT NULL` | — | ISO-8601 UTC timestamp of earliest event. |
| `last_event_at` | `TEXT` | `NOT NULL` | — | ISO-8601 UTC timestamp of most recent event. |
| `ended_at` | `TEXT` | nullable | `NULL` | Set when workflow finishes (`completed` or `failed`). |
| `duration_ms` | `INTEGER` | `NOT NULL` | `0` | Elapsed milliseconds between first and last event. |
| `event_count` | `INTEGER` | `NOT NULL` | `0` | Total unique correlated events stored. |
| `error_count` | `INTEGER` | `NOT NULL` | `0` | Count of events with `level` in `error \| fatal` or `status = 'failed'`. |
| `warning_count` | `INTEGER` | `NOT NULL` | `0` | Count of events with `level = 'warn'`. |
| `last_step` | `TEXT` | nullable | `NULL` | Most recent `step_name`. |
| `created_at` | `TEXT` | `NOT NULL` | — | ISO-8601 UTC record creation timestamp. |
| `updated_at` | `TEXT` | `NOT NULL` | — | ISO-8601 UTC last update timestamp. |

### 2. `events`
**Purpose:** Append-only chronological event log enabling exact timeline reconstruction and idempotent ingestion.

| Column | Type | Constraints | Default | Description |
| :--- | :--- | :--- | :--- | :--- |
| `id` | `INTEGER` | `PRIMARY KEY AUTOINCREMENT` | auto | Tie-breaking insertion sequence ID. |
| `event_id` | `TEXT` | `NOT NULL UNIQUE` | — | Client UUID (or Worker-generated UUID) preventing duplicate writes on retry. |
| `transaction_id` | `TEXT` | `NOT NULL`, `FOREIGN KEY → transactions(transaction_id) ON DELETE CASCADE` | — | Parent transaction UUID. |
| `service_name` | `TEXT` | `NOT NULL` | — | Originating service name. |
| `step_name` | `TEXT` | `NOT NULL` | — | Pipeline stage name (e.g., `file_parsed`). |
| `event_type` | `TEXT` | `NOT NULL` | — | Specific event type identifier. |
| `level` | `TEXT` | `NOT NULL`, `CHECK` in `('info', 'warn', 'error', 'fatal')` | — | Event severity level. |
| `status` | `TEXT` | `NOT NULL`, `CHECK` in `('started', 'in_progress', 'succeeded', 'failed', 'skipped')` | — | Step outcome status. |
| `message` | `TEXT` | `NOT NULL` | — | Human-readable event message (max 500 chars). |
| `error_code` | `TEXT` | nullable | `NULL` | Optional normalized uppercase error code (e.g., `FILE_PARSE_ERROR`). |
| `metadata_json` | `TEXT` | nullable | `NULL` | Optional JSON object string (max 8 KB, depth ≤ 4). |
| `occurred_at` | `TEXT` | `NOT NULL` | — | ISO-8601 UTC timestamp reported by producer. |
| `received_at` | `TEXT` | `NOT NULL` | — | ISO-8601 UTC timestamp recorded by Worker. |
| `sequence_no` | `INTEGER` | `NOT NULL` | `0` | Optional integer ordering tie-breaker (`0`–`100000`). |

### 3. `failure_analyses`
**Purpose:** Persists deterministic rule-based failure, interruption, and anomaly findings with probable causes and recommended actions.

| Column | Type | Constraints | Default | Description |
| :--- | :--- | :--- | :--- | :--- |
| `id` | `INTEGER` | `PRIMARY KEY AUTOINCREMENT` | auto | Internal row ID. |
| `transaction_id` | `TEXT` | `NOT NULL`, `FOREIGN KEY → transactions(transaction_id) ON DELETE CASCADE` | — | Parent transaction UUID. |
| `trigger_event_id` | `TEXT` | nullable | `NULL` | Event ID that triggered the rule (if applicable). |
| `rule_code` | `TEXT` | `NOT NULL` | — | Triggered rule identifier (e.g., `RULE_EXPLICIT_ERROR`). |
| `failure_category` | `TEXT` | `NOT NULL`, `CHECK` in `('processing_error', 'validation_error', 'storage_error', 'auth_error', 'timeout', 'interruption', 'sequence_anomaly', 'warning_spike', 'latency_anomaly', 'runtime_error')` | — | Standardized failure classification. |
| `severity` | `TEXT` | `NOT NULL`, `CHECK` in `('low', 'medium', 'high', 'critical')` | — | Alert severity level. |
| `title` | `TEXT` | `NOT NULL` | — | Short alert title. |
| `probable_cause` | `TEXT` | `NOT NULL` | — | Rule-derived explanation of likely cause. |
| `recommendation` | `TEXT` | `NOT NULL` | — | Actionable remediation guidance. |
| `evidence_json` | `TEXT` | nullable | `NULL` | Structured JSON evidence supporting the finding. |
| `detected_at` | `TEXT` | `NOT NULL` | — | ISO-8601 UTC detection timestamp. |

- **Unique composite constraint:** `UNIQUE(transaction_id, rule_code)` ensures re-evaluating a transaction updates findings cleanly without creating duplicates.

### 4. `rate_limits`
**Purpose:** Fixed-window (1-minute) rate-limit counters for public browser demo ingestion. Stores only SHA-256 hashed client IP prefixes (`ip:<24-hex-chars>:<windowId>`) and a global counter (`global:<windowId>`) — **raw IP addresses are never stored**.

| Column | Type | Constraints | Default | Description |
| :--- | :--- | :--- | :--- | :--- |
| `bucket_key` | `TEXT` | `PRIMARY KEY` | — | Hashed client or global minute-window key. |
| `request_count` | `INTEGER` | `NOT NULL` | `0` | Requests counted in the current window. |
| `window_expires_at` | `INTEGER` | `NOT NULL` | — | Unix epoch expiration timestamp (seconds). |

*(Expired buckets older than `nowSec - 120` are cleaned up opportunistically inside `enforceDemoRateLimit()`.)*

## Indexes

| Index Name | Table | Indexed Columns | Purpose |
| :--- | :--- | :--- | :--- |
| `idx_events_tx_time` | `events` | `(transaction_id, occurred_at ASC, sequence_no ASC, id ASC)` | Fast chronological timeline reconstruction |
| `idx_events_level` | `events` | `(level)` | Fast event level aggregations |
| `idx_events_received` | `events` | `(received_at DESC)` | Fast recent-event ordering |
| `idx_transactions_status_time` | `transactions` | `(status, last_event_at DESC)` | Fast filtered tables & stale-transaction sweep |
| `idx_transactions_started` | `transactions` | `(started_at DESC)` | Fast overview transaction listing |
| `idx_transactions_service` | `transactions` | `(service_name, started_at DESC)` | Service-scoped queries |
| `idx_failures_tx` | `failure_analyses` | `(transaction_id)` | Fast investigation findings lookup |
| `idx_failures_severity_time` | `failure_analyses` | `(severity, detected_at DESC)` | Fast severity-filtered alert feeds |
| `idx_rate_limits_expiry` | `rate_limits` | `(window_expires_at)` | Fast expired rate-limit bucket cleanup |
