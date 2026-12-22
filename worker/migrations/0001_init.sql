-- CloudEcho D1 Schema (SQLite)
-- Target database: cloudecho-db
-- Migration: 0001_init.sql

PRAGMA foreign_keys = ON;

-- 1. Correlated workflow/transaction summary table
CREATE TABLE IF NOT EXISTS transactions (
    transaction_id TEXT PRIMARY KEY,
    service_name TEXT NOT NULL,
    workflow_name TEXT NOT NULL,
    scenario_tag TEXT,
    status TEXT NOT NULL CHECK (status IN ('in_progress', 'completed', 'failed', 'incomplete')),
    started_at TEXT NOT NULL,
    last_event_at TEXT NOT NULL,
    ended_at TEXT,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    event_count INTEGER NOT NULL DEFAULT 0,
    error_count INTEGER NOT NULL DEFAULT 0,
    warning_count INTEGER NOT NULL DEFAULT 0,
    last_step TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

-- 2. Append-only chronological event log
CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id TEXT NOT NULL UNIQUE,
    transaction_id TEXT NOT NULL,
    service_name TEXT NOT NULL,
    step_name TEXT NOT NULL,
    event_type TEXT NOT NULL,
    level TEXT NOT NULL CHECK (level IN ('info', 'warn', 'error', 'fatal')),
    status TEXT NOT NULL CHECK (status IN ('started', 'in_progress', 'succeeded', 'failed', 'skipped')),
    message TEXT NOT NULL,
    error_code TEXT,
    metadata_json TEXT,
    occurred_at TEXT NOT NULL,
    received_at TEXT NOT NULL,
    sequence_no INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (transaction_id) REFERENCES transactions(transaction_id) ON DELETE CASCADE
);

-- 3. Rule-based failure & interruption findings
CREATE TABLE IF NOT EXISTS failure_analyses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    transaction_id TEXT NOT NULL,
    trigger_event_id TEXT,
    rule_code TEXT NOT NULL,
    failure_category TEXT NOT NULL CHECK (
        failure_category IN (
            'processing_error',
            'validation_error',
            'storage_error',
            'auth_error',
            'timeout',
            'interruption',
            'sequence_anomaly',
            'warning_spike',
            'latency_anomaly',
            'runtime_error'
        )
    ),
    severity TEXT NOT NULL CHECK (severity IN ('low', 'medium', 'high', 'critical')),
    title TEXT NOT NULL,
    probable_cause TEXT NOT NULL,
    recommendation TEXT NOT NULL,
    evidence_json TEXT,
    detected_at TEXT NOT NULL,
    UNIQUE(transaction_id, rule_code),
    FOREIGN KEY (transaction_id) REFERENCES transactions(transaction_id) ON DELETE CASCADE
);

-- 4. Lightweight fixed-window rate limiting buckets (stores SHA-256 client hashes, never raw IPs)
CREATE TABLE IF NOT EXISTS rate_limits (
    bucket_key TEXT PRIMARY KEY,
    request_count INTEGER NOT NULL DEFAULT 0,
    window_expires_at INTEGER NOT NULL
);

-- Indexes for fast timeline reconstruction, filtering, and analytics
CREATE INDEX IF NOT EXISTS idx_events_tx_time
    ON events(transaction_id, occurred_at ASC, sequence_no ASC, id ASC);

CREATE INDEX IF NOT EXISTS idx_events_level
    ON events(level);

CREATE INDEX IF NOT EXISTS idx_events_received
    ON events(received_at DESC);

CREATE INDEX IF NOT EXISTS idx_transactions_status_time
    ON transactions(status, last_event_at DESC);

CREATE INDEX IF NOT EXISTS idx_transactions_started
    ON transactions(started_at DESC);

CREATE INDEX IF NOT EXISTS idx_transactions_service
    ON transactions(service_name, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_failures_tx
    ON failure_analyses(transaction_id);

CREATE INDEX IF NOT EXISTS idx_failures_severity_time
    ON failure_analyses(severity, detected_at DESC);

CREATE INDEX IF NOT EXISTS idx_rate_limits_expiry
    ON rate_limits(window_expires_at);
