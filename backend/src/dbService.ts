import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { Pool } from 'pg';
import { Monitor, CheckResult, Incident, HeartbeatJob } from './types';
import * as dotenv from 'dotenv';
dotenv.config();

export interface DbStatus {
  mode: 'SUPABASE' | 'POSTGRES' | 'MEMORY';
  connected: boolean;
  supabaseUrl?: string;
  details: string;
}

export class DatabaseService {
  private supabase: SupabaseClient | null = null;
  private pgPool: Pool | null = null;
  
  // Local high-speed fallback in-memory cache
  private memoryMonitors: Map<string, Monitor> = new Map();
  private memoryHistory: Map<string, CheckResult[]> = new Map();
  private memoryIncidents: Map<string, Incident> = new Map();
  private memoryHeartbeats: Map<string, HeartbeatJob> = new Map();
  private memoryUsers: Map<string, UserDbRow> = new Map();

  public readonly ready: Promise<void>;

  constructor() {
    this.initConnections();
    this.ready = this.initPgTables();
  }

  public initConnections(customUrl?: string, customKey?: string) {
    const supabaseUrl = customUrl || process.env.SUPABASE_URL;
    const supabaseKey = customKey || process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;

    if (supabaseUrl && supabaseKey) {
      try {
        console.log('[Database] Initializing Supabase Cloud client:', supabaseUrl);
        this.supabase = createClient(supabaseUrl, supabaseKey);
      } catch (e: any) {
        console.error('[Database] Failed to init Supabase client:', e.message);
        this.supabase = null;
      }
    } else if (process.env.DATABASE_URL) {
      const isRemote = process.env.DATABASE_URL.includes('supabase');
      console.log(`[Database] Connecting to ${isRemote ? 'Remote Supabase PostgreSQL' : 'Local PostgreSQL'}...`);
      this.pgPool = new Pool({
        connectionString: process.env.DATABASE_URL,
        ssl: isRemote ? { rejectUnauthorized: false } : false
      });
    } else {
      console.log('[Database] Running in In-Memory / Local Cache mode.');
    }
  }

  public getSupabaseClient(): SupabaseClient | null {
    return this.supabase;
  }

  public getDbStatus(): DbStatus {
    if (this.supabase) {
      return {
        mode: 'SUPABASE',
        connected: true,
        supabaseUrl: process.env.SUPABASE_URL || 'Configured via API',
        details: 'Connected to Supabase Cloud (PostgREST API and Auth)'
      };
    }
    if (this.pgPool) {
      const isRemote = (process.env.DATABASE_URL || '').includes('supabase');
      return {
        mode: isRemote ? 'SUPABASE' : 'POSTGRES',
        connected: true,
        supabaseUrl: isRemote ? process.env.SUPABASE_URL : undefined,
        details: isRemote 
          ? 'Connected to Supabase Cloud PostgreSQL'
          : 'Connected to local PostgreSQL'
      };
    }
    return {
      mode: 'MEMORY',
      connected: true,
      details: 'Using local in-memory storage'
    };
  }

  private async initPgTables() {
    if (!this.pgPool) return;
    try {
      await this.pgPool.query(`
        CREATE TABLE IF NOT EXISTS monitors (
          id VARCHAR(64) PRIMARY KEY,
          user_id VARCHAR(64),
          name VARCHAR(128) NOT NULL,
          url VARCHAR(512),
          type VARCHAR(16) NOT NULL,
          interval_seconds INTEGER NOT NULL,
          timeout_ms INTEGER NOT NULL,
          expected_status_code INTEGER,
          keyword_match VARCHAR(256),
          last_status VARCHAR(16),
          last_latency_ms INTEGER,
          ssl_remaining_days INTEGER,
          ssl_info JSONB,
          is_paused BOOLEAN DEFAULT FALSE,
          consecutive_failures INTEGER DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS check_results (
          id VARCHAR(64) PRIMARY KEY,
          monitor_id VARCHAR(64) NOT NULL,
          timestamp TIMESTAMPTZ NOT NULL,
          status VARCHAR(16) NOT NULL,
          latency_ms INTEGER NOT NULL,
          status_code INTEGER,
          ssl_valid BOOLEAN,
          ssl_days_remaining INTEGER,
          error_message TEXT
        );
        CREATE TABLE IF NOT EXISTS incidents (
          id VARCHAR(64) PRIMARY KEY,
          monitor_id VARCHAR(64) NOT NULL,
          monitor_name VARCHAR(128) NOT NULL,
          started_at TIMESTAMPTZ NOT NULL,
          resolved_at TIMESTAMPTZ,
          cause TEXT,
          duration_seconds INTEGER
        );
        CREATE TABLE IF NOT EXISTS heartbeats (
          id VARCHAR(64) PRIMARY KEY,
          name VARCHAR(128) NOT NULL,
          token VARCHAR(64) UNIQUE NOT NULL,
          interval_sec INTEGER NOT NULL,
          grace_sec INTEGER NOT NULL,
          last_ping TIMESTAMPTZ,
          status VARCHAR(16) DEFAULT 'UP',
          ping_count INTEGER DEFAULT 0
        );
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
        -- Idempotent schema migration for existing installations
        ALTER TABLE users ADD COLUMN IF NOT EXISTS telegram_chat_id VARCHAR(64);
        ALTER TABLE monitors ADD COLUMN IF NOT EXISTS user_id VARCHAR(64);
      `);
      console.log('[Database] PostgreSQL tables verified/initialized.');
    } catch (err: any) {
      throw new Error(`PostgreSQL initialization failed: ${err.message}`);
    }
  }

  // Helper mapper: Monitor object -> Supabase snake_case record
  private toSupabaseMonitor(m: Monitor): any {
    return {
      id: m.id,
      user_id: m.userId || null,
      name: m.name,
      url: m.url,
      type: m.type,
      interval_seconds: m.intervalSeconds,
      timeout_ms: m.timeoutMs,
      expected_status_code: m.expectedStatusCode,
      keyword_match: m.keywordMatch,
      last_status: m.lastStatus,
      last_latency_ms: m.lastLatencyMs,
      ssl_remaining_days: m.sslRemainingDays,
      ssl_info: m.sslInfo,
      is_paused: m.isPaused || false,
      consecutive_failures: m.consecutiveFailures || 0
    };
  }

  // Helper mapper: Supabase snake_case record -> Monitor object
  private fromSupabaseMonitor(r: any): Monitor {
    return {
      id: r.id,
      userId: r.user_id ?? r.userId,
      name: r.name,
      url: r.url,
      type: r.type,
      intervalSeconds: r.interval_seconds ?? r.intervalSeconds ?? 30,
      timeoutMs: r.timeout_ms ?? r.timeoutMs ?? 4000,
      expectedStatusCode: r.expected_status_code ?? r.expectedStatusCode ?? 200,
      keywordMatch: r.keyword_match ?? r.keywordMatch,
      lastStatus: r.last_status ?? r.lastStatus ?? 'PENDING',
      lastLatencyMs: r.last_latency_ms ?? r.lastLatencyMs,
      sslRemainingDays: r.ssl_remaining_days ?? r.sslRemainingDays,
      sslInfo: r.ssl_info ?? r.sslInfo,
      isPaused: r.is_paused ?? r.isPaused ?? false,
      consecutiveFailures: r.consecutive_failures ?? r.consecutiveFailures ?? 0
    };
  }

  // --- Monitors CRUD ---
  public async getMonitors(): Promise<Monitor[]> {
    if (this.supabase) {
      try {
        const { data, error } = await this.supabase.from('monitors').select('*');
        if (!error && data && data.length > 0) {
          const list = data.map(r => this.fromSupabaseMonitor(r));
          // Cache in memory
          for (const m of list) {
            this.memoryMonitors.set(m.id, m);
          }
          return list;
        }
      } catch (err: any) {
        console.warn('[Database] Supabase query warning:', err.message);
      }
    }
    if (this.pgPool) {
      try {
        const res = await this.pgPool.query('SELECT * FROM monitors ORDER BY name ASC');
        if (res.rows.length > 0) {
          return res.rows.map(r => ({
            id: r.id,
            userId: r.user_id,
            name: r.name,
            url: r.url,
            type: r.type,
            intervalSeconds: r.interval_seconds,
            timeoutMs: r.timeout_ms,
            expectedStatusCode: r.expected_status_code,
            keywordMatch: r.keyword_match,
            lastStatus: r.last_status,
            lastLatencyMs: r.last_latency_ms,
            sslRemainingDays: r.ssl_remaining_days,
            sslInfo: r.ssl_info,
            isPaused: r.is_paused,
            consecutiveFailures: r.consecutive_failures
          }));
        }
      } catch (e) {}
    }
    return Array.from(this.memoryMonitors.values());
  }

  public async saveMonitor(monitor: Monitor): Promise<void> {
    this.memoryMonitors.set(monitor.id, monitor);
    if (!this.memoryHistory.has(monitor.id)) {
      this.memoryHistory.set(monitor.id, []);
    }

    if (this.supabase) {
      try {
        const payload = this.toSupabaseMonitor(monitor);
        const { error } = await this.supabase.from('monitors').upsert(payload);
        if (error) console.warn('[Database] Supabase upsert error:', error.message);
      } catch (err: any) {
        console.warn('[Database] Supabase upsert exception:', err.message);
      }
    }
    if (this.pgPool) {
      try {
        await this.pgPool.query(`
          INSERT INTO monitors (id, user_id, name, url, type, interval_seconds, timeout_ms, expected_status_code, keyword_match, last_status, last_latency_ms, ssl_remaining_days, ssl_info, is_paused, consecutive_failures)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
          ON CONFLICT (id) DO UPDATE SET
            user_id = COALESCE(EXCLUDED.user_id, monitors.user_id),
            name = EXCLUDED.name,
            url = EXCLUDED.url,
            type = EXCLUDED.type,
            interval_seconds = EXCLUDED.interval_seconds,
            timeout_ms = EXCLUDED.timeout_ms,
            expected_status_code = EXCLUDED.expected_status_code,
            keyword_match = EXCLUDED.keyword_match,
            last_status = EXCLUDED.last_status,
            last_latency_ms = EXCLUDED.last_latency_ms,
            ssl_remaining_days = EXCLUDED.ssl_remaining_days,
            ssl_info = EXCLUDED.ssl_info,
            is_paused = EXCLUDED.is_paused,
            consecutive_failures = EXCLUDED.consecutive_failures
        `, [
          monitor.id, monitor.userId || null, monitor.name, monitor.url, monitor.type, monitor.intervalSeconds, monitor.timeoutMs,
          monitor.expectedStatusCode, monitor.keywordMatch, monitor.lastStatus, monitor.lastLatencyMs,
          monitor.sslRemainingDays, JSON.stringify(monitor.sslInfo || {}), monitor.isPaused || false, monitor.consecutiveFailures
        ]);
      } catch (e: any) {
        console.error('[Database] pgPool saveMonitor error:', e.message);
      }
    }
  }

  public async deleteMonitor(id: string): Promise<boolean> {
    this.memoryMonitors.delete(id);
    this.memoryHistory.delete(id);
    if (this.supabase) {
      try {
        await this.supabase.from('check_results').delete().eq('monitor_id', id);
        await this.supabase.from('incidents').delete().eq('monitor_id', id);
        const { error } = await this.supabase.from('monitors').delete().eq('id', id);
        if (error) console.error('[Database] Supabase deleteMonitor error:', error.message);
      } catch (e: any) {
        console.error('[Database] Supabase deleteMonitor exception:', e.message);
      }
    }
    if (this.pgPool) {
      try {
        await this.pgPool.query('DELETE FROM check_results WHERE monitor_id = $1', [id]);
        await this.pgPool.query('DELETE FROM incidents WHERE monitor_id = $1', [id]);
        await this.pgPool.query('DELETE FROM monitors WHERE id = $1', [id]);
      } catch (e: any) {
        console.error('[Database] pgPool deleteMonitor error:', e.message);
      }
    }
    return true;
  }

  // --- Check Results & Metrics ---
  public async addCheckResult(result: CheckResult): Promise<void> {
    const list = this.memoryHistory.get(result.monitorId) || [];
    list.push(result);
    if (list.length > 200) list.shift();
    this.memoryHistory.set(result.monitorId, list);

    if (this.supabase) {
      try {
        await this.supabase.from('check_results').insert({
          id: result.id,
          monitor_id: result.monitorId,
          timestamp: result.timestamp,
          status: result.status,
          latency_ms: result.latencyMs,
          status_code: result.statusCode,
          ssl_valid: result.sslValid,
          ssl_days_remaining: result.sslDaysRemaining,
          error_message: result.errorMessage
        });
      } catch (e) {}
    }
    if (this.pgPool) {
      try {
        await this.pgPool.query(`
          INSERT INTO check_results (id, monitor_id, timestamp, status, latency_ms, status_code, ssl_valid, ssl_days_remaining, error_message)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        `, [result.id, result.monitorId, result.timestamp, result.status, result.latencyMs, result.statusCode, result.sslValid, result.sslDaysRemaining, result.errorMessage]);
      } catch (e) {}
    }
  }

  public getHistory(monitorId: string): CheckResult[] {
    return this.memoryHistory.get(monitorId) || [];
  }

  public async getHistoryFromDb(monitorId: string, limit: number = 100): Promise<CheckResult[]> {
    if (this.pgPool) {
      try {
        const res = await this.pgPool.query(
          `SELECT id, monitor_id as "monitorId", timestamp, status, latency_ms as "latencyMs", status_code as "statusCode", ssl_valid as "sslValid", ssl_days_remaining as "sslDaysRemaining", error_message as "errorMessage"
           FROM check_results
           WHERE monitor_id = $1
           ORDER BY timestamp DESC
           LIMIT $2`,
          [monitorId, limit]
        );
        if (res.rows.length > 0) {
          return res.rows.reverse();
        }
      } catch (e) {}
    }
    return this.memoryHistory.get(monitorId) || [];
  }

  public setMemoryHistory(monitorId: string, history: CheckResult[]): void {
    this.memoryHistory.set(monitorId, history);
  }

  public async preloadHistory(limitPerMonitor: number = 50): Promise<void> {
    if (this.pgPool) {
      try {
        const monitors = await this.getMonitors();
        for (const mon of monitors) {
          const hist = await this.getHistoryFromDb(mon.id, limitPerMonitor);
          if (hist.length > 0) {
            this.memoryHistory.set(mon.id, hist);
          }
        }
        console.log(`[Database] Preloaded historical check telemetry for ${monitors.length} monitors from PostgreSQL.`);
      } catch (err: any) {
        console.warn('[Database] Preload history warning:', err.message);
      }
    }
  }

  // --- Incidents ---
  public async recordIncident(incident: Incident): Promise<void> {
    this.memoryIncidents.set(incident.id, incident);
    if (this.supabase) {
      try {
        await this.supabase.from('incidents').upsert({
          id: incident.id,
          monitor_id: incident.monitorId,
          monitor_name: incident.monitorName,
          started_at: incident.startedAt,
          resolved_at: incident.resolvedAt,
          cause: incident.cause,
          duration_seconds: incident.durationSeconds
        });
      } catch (e) {}
    }
    if (this.pgPool) {
      try {
        await this.pgPool.query(`
          INSERT INTO incidents (id, monitor_id, monitor_name, started_at, resolved_at, cause, duration_seconds)
          VALUES ($1, $2, $3, $4, $5, $6, $7)
          ON CONFLICT (id) DO UPDATE SET resolved_at = EXCLUDED.resolved_at, duration_seconds = EXCLUDED.duration_seconds
        `, [incident.id, incident.monitorId, incident.monitorName, incident.startedAt, incident.resolvedAt, incident.cause, incident.durationSeconds]);
      } catch (e) {}
    }
  }

  public getIncidents(): Incident[] {
    return Array.from(this.memoryIncidents.values());
  }

  // --- Heartbeats ---
  public async getHeartbeats(): Promise<HeartbeatJob[]> {
    if (this.pgPool) {
      const result = await this.pgPool.query('SELECT * FROM heartbeats ORDER BY name');
      return result.rows.map(row => ({
        id: row.id,
        name: row.name,
        token: row.token,
        intervalSec: row.interval_sec,
        graceSec: row.grace_sec,
        lastPing: row.last_ping || undefined,
        status: row.status,
        pingCount: row.ping_count
      }));
    }
    if (this.supabase) {
      try {
        const { data, error } = await this.supabase.from('heartbeats').select('*');
        if (!error && data && data.length > 0) {
          const list: HeartbeatJob[] = data.map(r => ({
            id: r.id,
            name: r.name,
            token: r.token,
            intervalSec: r.interval_sec ?? r.interval_seconds ?? 300,
            graceSec: r.grace_sec ?? r.grace_seconds ?? 60,
            lastPing: r.last_ping ? new Date(r.last_ping) : undefined,
            status: r.status || 'UP',
            pingCount: r.ping_count || 0
          }));
          for (const hb of list) {
            this.memoryHeartbeats.set(hb.id, hb);
          }
          return list;
        }
      } catch (e) {}
    }
    return Array.from(this.memoryHeartbeats.values());
  }

  public async saveHeartbeat(hb: HeartbeatJob): Promise<void> {
    if (this.pgPool) {
      await this.pgPool.query(`
        INSERT INTO heartbeats (id, name, token, interval_sec, grace_sec, last_ping, status, ping_count)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        ON CONFLICT (id) DO UPDATE SET
          name = EXCLUDED.name,
          interval_sec = EXCLUDED.interval_sec,
          grace_sec = EXCLUDED.grace_sec,
          last_ping = EXCLUDED.last_ping,
          status = EXCLUDED.status,
          ping_count = EXCLUDED.ping_count
      `, [hb.id, hb.name, hb.token, hb.intervalSec, hb.graceSec, hb.lastPing, hb.status, hb.pingCount]);
      return;
    }
    this.memoryHeartbeats.set(hb.id, hb);
    if (this.supabase) {
      try {
        await this.supabase.from('heartbeats').upsert({
          id: hb.id,
          name: hb.name,
          token: hb.token,
          interval_sec: hb.intervalSec,
          grace_sec: hb.graceSec,
          last_ping: hb.lastPing,
          status: hb.status,
          ping_count: hb.pingCount
        });
      } catch (e) {}
    }
  }

  public async findHeartbeatByToken(token: string): Promise<HeartbeatJob | undefined> {
    const heartbeats = this.pgPool ? await this.getHeartbeats() : this.memoryHeartbeats.values();
    return Array.from(heartbeats).find(hb => hb.token === token);
  }

  public async findHeartbeatById(id: string): Promise<HeartbeatJob | undefined> {
    const list = await this.getHeartbeats();
    return list.find(h => h.id === id);
  }

  public async deleteHeartbeat(id: string): Promise<boolean> {
    if (this.pgPool) {
      await this.pgPool.query('DELETE FROM heartbeats WHERE id = $1', [id]);
      return true;
    }
    this.memoryHeartbeats.delete(id);
    if (this.supabase) {
      try {
        await this.supabase.from('heartbeats').delete().eq('id', id);
      } catch (e) {}
    }
    return true;
  }

  // --- Users Operations (PostgreSQL / Supabase) ---
  public async findUserByEmail(email: string): Promise<UserDbRow | null> {
    const clean = email.toLowerCase().trim();
    if (this.pgPool) {
      try {
        const res = await this.pgPool.query('SELECT * FROM users WHERE email = $1 LIMIT 1', [clean]);
        if (res.rows.length > 0) return res.rows[0];
      } catch (err: any) {
        console.error('[Database] findUserByEmail error:', err.message);
      }
    }
    for (const u of this.memoryUsers.values()) {
      if (u.email === clean) return u;
    }
    return null;
  }

  public async findUserById(id: string): Promise<UserDbRow | null> {
    if (this.pgPool) {
      try {
        const res = await this.pgPool.query('SELECT * FROM users WHERE id = $1 LIMIT 1', [id]);
        if (res.rows.length > 0) return res.rows[0];
      } catch (err: any) {
        console.error('[Database] findUserById error:', err.message);
      }
    }
    return this.memoryUsers.get(id) || null;
  }

  public async updateUserTelegram(id: string, telegramChatId: string): Promise<boolean> {
    const memUser = this.memoryUsers.get(id);
    if (memUser) {
      memUser.telegram_chat_id = telegramChatId ? telegramChatId.trim() : undefined;
    }
    if (this.pgPool) {
      try {
        await this.pgPool.query('UPDATE users SET telegram_chat_id = $1 WHERE id = $2', [telegramChatId ? telegramChatId.trim() : null, id]);
        return true;
      } catch (err: any) {
        console.error('[Database] updateUserTelegram error:', err.message);
      }
    }
    return Boolean(memUser);
  }

  public async updateUserProfile(id: string, name?: string, telegramChatId?: string): Promise<boolean> {
    const memUser = this.memoryUsers.get(id);
    if (memUser) {
      if (name !== undefined) memUser.name = name.trim();
      if (telegramChatId !== undefined) memUser.telegram_chat_id = telegramChatId.trim();
    }
    if (this.pgPool) {
      try {
        if (name !== undefined && telegramChatId !== undefined) {
          await this.pgPool.query('UPDATE users SET name = $1, telegram_chat_id = $2 WHERE id = $3', [name.trim(), telegramChatId.trim(), id]);
        } else if (name !== undefined) {
          await this.pgPool.query('UPDATE users SET name = $1 WHERE id = $2', [name.trim(), id]);
        } else if (telegramChatId !== undefined) {
          await this.pgPool.query('UPDATE users SET telegram_chat_id = $1 WHERE id = $2', [telegramChatId.trim(), id]);
        }
        return true;
      } catch (err: any) {
        console.error('[Database] updateUserProfile error:', err.message);
      }
    }
    return Boolean(memUser);
  }

  public async getAlertRecipients(): Promise<string[]> {
    if (this.pgPool) {
      try {
        const res = await this.pgPool.query(
          "SELECT DISTINCT telegram_chat_id FROM users WHERE telegram_chat_id IS NOT NULL AND telegram_chat_id != ''"
        );
        const ids = res.rows.map(r => r.telegram_chat_id).filter(Boolean);
        if (ids.length > 0) return ids;
      } catch (err: any) {
        console.error('[Database] getAlertRecipients error:', err.message);
      }
    }
    const defaultChatId = process.env.TELEGRAM_CHAT_ID;
    return defaultChatId ? [defaultChatId] : [];
  }

  public async createUser(user: UserDbRow): Promise<void> {
    this.memoryUsers.set(user.id, { ...user });
    if (this.pgPool) {
      try {
        await this.pgPool.query(`
          INSERT INTO users (id, email, password_hash, salt, name, role, created_at, telegram_chat_id)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        `, [user.id, user.email, user.password_hash, user.salt, user.name, user.role, user.created_at, user.telegram_chat_id || null]);
      } catch (err: any) {
        console.error('[Database] createUser error:', err.message);
        throw err;
      }
    }
  }

  public async countUsers(): Promise<number> {
    if (this.pgPool) {
      try {
        const res = await this.pgPool.query('SELECT COUNT(*)::int as cnt FROM users');
        return res.rows[0]?.cnt || 0;
      } catch (err: any) {
        return this.memoryUsers.size;
      }
    }
    return this.memoryUsers.size;
  }
}

export interface UserDbRow {
  id: string;
  email: string;
  password_hash: string;
  salt: string;
  name: string;
  role: 'admin' | 'operator' | 'viewer';
  created_at: string;
  telegram_chat_id?: string;
}
