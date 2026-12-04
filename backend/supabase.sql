-- ====================================================================
-- UptimePulse Monitoring Platform — Complete Supabase Schema & Policies
-- Execute this SQL in Supabase Dashboard -> SQL Editor
-- ====================================================================

-- 1. Enable required extensions
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 2. Table: monitors (Target endpoints under synthetic observation)
CREATE TABLE IF NOT EXISTS public.monitors (
    id VARCHAR(64) PRIMARY KEY,
    user_id VARCHAR(64),
    name VARCHAR(128) NOT NULL,
    url VARCHAR(512) NOT NULL,
    type VARCHAR(16) NOT NULL DEFAULT 'HTTPS',
    interval_seconds INTEGER NOT NULL DEFAULT 30,
    timeout_ms INTEGER NOT NULL DEFAULT 4000,
    expected_status_code INTEGER DEFAULT 200,
    keyword_match VARCHAR(256),
    last_status VARCHAR(16) NOT NULL DEFAULT 'PENDING',
    last_latency_ms INTEGER,
    ssl_remaining_days INTEGER,
    ssl_info JSONB,
    is_paused BOOLEAN DEFAULT FALSE,
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Table: check_results (Timeseries metrics and latency history)
CREATE TABLE IF NOT EXISTS public.check_results (
    id VARCHAR(64) PRIMARY KEY,
    monitor_id VARCHAR(64) NOT NULL REFERENCES public.monitors(id) ON DELETE CASCADE,
    timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    status VARCHAR(16) NOT NULL,
    latency_ms INTEGER NOT NULL,
    status_code INTEGER,
    ssl_valid BOOLEAN,
    ssl_days_remaining INTEGER,
    error_message TEXT
);

CREATE INDEX IF NOT EXISTS idx_check_results_monitor_ts ON public.check_results(monitor_id, timestamp DESC);

-- 4. Table: incidents (Incident log and downtime tracking)
CREATE TABLE IF NOT EXISTS public.incidents (
    id VARCHAR(64) PRIMARY KEY,
    monitor_id VARCHAR(64) NOT NULL REFERENCES public.monitors(id) ON DELETE CASCADE,
    monitor_name VARCHAR(128) NOT NULL,
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    resolved_at TIMESTAMPTZ,
    cause TEXT NOT NULL,
    duration_seconds INTEGER
);

-- 5. Table: heartbeats (Cron / Background tasks monitoring)
CREATE TABLE IF NOT EXISTS public.heartbeats (
    id VARCHAR(64) PRIMARY KEY,
    name VARCHAR(128) NOT NULL,
    token VARCHAR(64) UNIQUE NOT NULL,
    interval_sec INTEGER NOT NULL DEFAULT 300,
    grace_sec INTEGER NOT NULL DEFAULT 60,
    last_ping TIMESTAMPTZ,
    status VARCHAR(16) NOT NULL DEFAULT 'UP',
    ping_count INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 6. Table: app_users (User profiles linked to Supabase Auth)
CREATE TABLE IF NOT EXISTS public.app_users (
    id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    email VARCHAR(255) NOT NULL UNIQUE,
    full_name VARCHAR(128),
    role VARCHAR(32) NOT NULL DEFAULT 'operator',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. Row Level Security (RLS) Configuration
ALTER TABLE public.monitors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.check_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.incidents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.heartbeats ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_users ENABLE ROW LEVEL SECURITY;

-- Allow public read access to status-relevant monitors & results (for status page)
CREATE POLICY "Allow public read monitors" ON public.monitors FOR SELECT USING (true);
CREATE POLICY "Allow public read check_results" ON public.check_results FOR SELECT USING (true);
CREATE POLICY "Allow public read incidents" ON public.incidents FOR SELECT USING (true);
CREATE POLICY "Allow public read heartbeats" ON public.heartbeats FOR SELECT USING (true);

-- Allow authenticated users and service role full CRUD access
CREATE POLICY "Allow authenticated manage monitors" ON public.monitors FOR ALL TO authenticated USING (true) WITH CHECK (true);
CREATE POLICY "Allow authenticated manage check_results" ON public.check_results FOR ALL TO authenticated USING (true) WITH CHECK (true);
CREATE POLICY "Allow authenticated manage incidents" ON public.incidents FOR ALL TO authenticated USING (true) WITH CHECK (true);
CREATE POLICY "Allow authenticated manage heartbeats" ON public.heartbeats FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- Allow service_role complete access (for backend worker engine)
CREATE POLICY "Allow service_role all monitors" ON public.monitors FOR ALL TO service_role USING (true) WITH CHECK (true);
CREATE POLICY "Allow service_role all check_results" ON public.check_results FOR ALL TO service_role USING (true) WITH CHECK (true);
CREATE POLICY "Allow service_role all incidents" ON public.incidents FOR ALL TO service_role USING (true) WITH CHECK (true);
CREATE POLICY "Allow service_role all heartbeats" ON public.heartbeats FOR ALL TO service_role USING (true) WITH CHECK (true);
