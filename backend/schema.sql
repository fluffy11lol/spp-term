-- Database Schema for UptimePulse Monitoring Platform
-- Compatible with PostgreSQL 15+ & Supabase

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- Table: users (Engineers and operators with RBAC credentials)
CREATE TABLE IF NOT EXISTS users (
    id VARCHAR(64) PRIMARY KEY,
    email VARCHAR(128) UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    salt TEXT NOT NULL,
    name VARCHAR(128) NOT NULL,
    role VARCHAR(32) NOT NULL DEFAULT 'operator',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    telegram_chat_id VARCHAR(64)
);

-- Table: monitors (Target web resources and endpoints)
CREATE TABLE IF NOT EXISTS monitors (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
    name VARCHAR(128) NOT NULL,
    url VARCHAR(512) NOT NULL,
    type VARCHAR(16) NOT NULL DEFAULT 'HTTPS',
    interval_seconds INTEGER NOT NULL DEFAULT 60,
    timeout_ms INTEGER NOT NULL DEFAULT 5000,
    expected_status_code INTEGER DEFAULT 200,
    keyword_match VARCHAR(256),
    last_status VARCHAR(16) NOT NULL DEFAULT 'PENDING',
    last_latency_ms INTEGER,
    ssl_remaining_days INTEGER,
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Table: check_results (Historical timeseries metrics)
CREATE TABLE IF NOT EXISTS check_results (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    monitor_id UUID NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
    timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    status VARCHAR(16) NOT NULL,
    latency_ms INTEGER NOT NULL,
    status_code INTEGER,
    ssl_valid BOOLEAN,
    ssl_days_remaining INTEGER,
    error_message TEXT
);

CREATE INDEX IF NOT EXISTS idx_check_results_monitor_ts ON check_results(monitor_id, timestamp DESC);

-- Table: incidents (Incident log and downtime tracking)
CREATE TABLE IF NOT EXISTS incidents (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    monitor_id UUID NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    resolved_at TIMESTAMPTZ,
    duration_seconds INTEGER,
    cause TEXT NOT NULL,
    status_code INTEGER
);

-- Table: heartbeats (Cron / Background tasks monitoring)
CREATE TABLE IF NOT EXISTS heartbeats (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    name VARCHAR(128) NOT NULL,
    token VARCHAR(64) UNIQUE NOT NULL,
    interval_seconds INTEGER NOT NULL DEFAULT 300,
    grace_seconds INTEGER NOT NULL DEFAULT 60,
    last_ping TIMESTAMPTZ,
    status VARCHAR(16) NOT NULL DEFAULT 'UP',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

