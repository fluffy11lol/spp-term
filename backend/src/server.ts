import express from 'express';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { WebSocketServer, WebSocket } from 'ws';
import { SyntheticProbeEngine } from './probeEngine';
import { IncidentManager } from './incidentManager';
import { TelegramAlertService } from './alertService';
import { DatabaseService } from './dbService';
import { AuthService } from './authService';
import { Monitor, CheckResult, HeartbeatJob } from './types';
import { validateMonitorInput, validateHeartbeatInput, validateAuthInput, isMonitorDue } from './validation';
import { formatPrometheusMetrics, buildStructuredLog } from './observability';
import dotenv from 'dotenv';

dotenv.config();

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server });

const publicDir = fs.existsSync(path.resolve(__dirname, '../public'))
  ? path.resolve(__dirname, '../public')
  : fs.existsSync(path.resolve(__dirname, '../../frontend/public'))
    ? path.resolve(__dirname, '../../frontend/public')
    : path.resolve(__dirname, '../frontend/public');
app.use(express.json());

let httpRequestsTotal = 0;
let isShuttingDown = false;

// Structured JSON request logging & request-id correlation
app.use((req, res, next) => {
  httpRequestsTotal += 1;
  const startNs = process.hrtime.bigint();
  const reqId = `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  res.setHeader('X-Request-Id', reqId);
  res.on('finish', () => {
    if (req.path === '/health' || req.path === '/metrics') return;
    const durationMs = Math.round(Number(process.hrtime.bigint() - startNs) / 1e6);
    console.log(buildStructuredLog(reqId, req.method, req.originalUrl, res.statusCode, durationMs));
  });
  next();
});

app.use(express.static(publicDir));

const db = new DatabaseService();
const authService = new AuthService(db);
const probeEngine = new SyntheticProbeEngine();
const incidentManager = new IncidentManager();

// Authentication middleware (RBAC Protection)
function requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ success: false, error: 'Authentication required. Please sign in to manage monitoring resources.' });
  }
  const token = authHeader.substring(7);
  const user = authService.verifyToken(token);
  if (!user) {
    return res.status(401).json({ success: false, error: 'Invalid or expired session. Please sign in again.' });
  }
  (req as any).user = user;
  next();
}

// Configure Telegram alert service with environment variables
const botToken = process.env.TELEGRAM_BOT_TOKEN || '';
const chatId = process.env.TELEGRAM_CHAT_ID || '';
const alertService = new TelegramAlertService(botToken, chatId);

// WebSocket event broadcasting
function broadcast(type: string, payload: any) {
  const message = JSON.stringify({ type, payload, timestamp: new Date() });
  wss.clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(message);
    }
  });
}

// Subscribe incident alerts to Telegram (to all configured users) and WebSockets
incidentManager.onAlert(async (notification) => {
  const recipients = await db.getAlertRecipients();
  await alertService.sendAlert(notification, recipients);
  broadcast('ALERT', notification);
});

// Start background Telegram Bot poller for /start, /myid and deep-linking
alertService.startPolling(async (userId, userChatId) => {
  return await db.updateUserTelegram(userId, userChatId);
});

// Seed default production monitoring resources
async function initSeedData() {
  const existing = await db.getMonitors();
  if (existing.length === 0) {
    const defaultMonitors: Monitor[] = [
      {
        id: 'mon_google',
        name: 'Google Global Search',
        type: 'HTTPS',
        url: 'https://www.google.com',
        intervalSeconds: 15,
        timeoutMs: 4000,
        expectedStatusCode: 200,
        lastStatus: 'PENDING',
        consecutiveFailures: 0
      },
      {
        id: 'mon_github',
        name: 'GitHub Cloud Services',
        type: 'HTTPS',
        url: 'https://github.com',
        intervalSeconds: 30,
        timeoutMs: 4000,
        expectedStatusCode: 200,
        lastStatus: 'PENDING',
        consecutiveFailures: 0
      },
      {
        id: 'mon_bsuir',
        name: 'BSUIR Official Portal',
        type: 'HTTPS',
        url: 'https://www.bsuir.by/',
        intervalSeconds: 30,
        timeoutMs: 5000,
        expectedStatusCode: 200,
        lastStatus: 'PENDING',
        consecutiveFailures: 0
      }
    ];

    for (const m of defaultMonitors) {
      await db.saveMonitor(m);
    }
  }

  const existingHb = await db.getHeartbeats();
  if (existingHb.length === 0) {
    const defaultHb: HeartbeatJob = {
      id: 'hb_nightly_backup',
      name: 'PostgreSQL Database Nightly Backup (Cron)',
      token: 'tok_backup_prod_2026',
      intervalSec: 60,
      graceSec: 30,
      lastPing: new Date(),
      status: 'UP',
      pingCount: 1
    };
    await db.saveHeartbeat(defaultHb);
  }

  await db.preloadHistory(50);
}


// --- REST API ENDPOINTS ---

// 0. Authentication & Authorization (Supabase Auth + Native Crypto PBKDF2)
app.post('/api/auth/register', async (req, res) => {
  const v = validateAuthInput(req.body, true);
  if (!v.valid) {
    return res.status(400).json({ success: false, error: v.error, fieldErrors: v.fieldErrors });
  }
  const { email, password, name } = req.body;
  const result = await authService.register(email.trim(), password, (name || email.split('@')[0]).trim());
  if (!result.success) {
    return res.status(400).json(result);
  }
  res.status(201).json(result);
});

app.post('/api/auth/login', async (req, res) => {
  const v = validateAuthInput(req.body, false);
  if (!v.valid) {
    return res.status(400).json({ success: false, error: v.error, fieldErrors: v.fieldErrors });
  }
  const { email, password } = req.body;
  const result = await authService.login(email.trim(), password);
  if (!result.success) {
    return res.status(401).json(result);
  }
  res.json(result);
});

app.get('/api/auth/me', async (req, res) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ success: false, error: 'Authentication required' });
  }
  const token = authHeader.substring(7);
  const user = authService.verifyToken(token);
  if (!user) {
    return res.status(401).json({ success: false, error: 'Invalid or expired token' });
  }
  const fresh = await authService.getProfile(user.id);
  res.json({ success: true, user: fresh || user });
});

app.put('/api/auth/profile', requireAuth, async (req, res) => {
  const user = (req as any).user;
  const { name, telegramChatId } = req.body;
  const result = await authService.updateProfile(user.id, name, telegramChatId);
  if (!result.success) {
    return res.status(400).json(result);
  }
  res.json(result);
});

// 1. Monitors CRUD with Search, Filter & Sort
app.get('/api/monitors', async (req, res) => {
  const monitors = await db.getMonitors();
  let result = await Promise.all(monitors.map(async (m) => {
    let hist = db.getHistory(m.id);
    if (!hist || hist.length < 20) {
      const fromDb = await db.getHistoryFromDb(m.id, 50);
      if (fromDb && fromDb.length > 0) {
        hist = fromDb;
        db.setMemoryHistory(m.id, fromDb);
      }
    }
    return {
      ...m,
      history: hist || []
    };
  }));

  // Filtering by search term
  const search = typeof req.query.search === 'string' ? req.query.search.toLowerCase().trim() : '';
  if (search) {
    result = result.filter(m => m.name.toLowerCase().includes(search) || (m.url && m.url.toLowerCase().includes(search)));
  }

  // Filtering by status
  const statusFilter = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : '';
  if (statusFilter && statusFilter !== 'ALL') {
    if (statusFilter === 'PAUSED') {
      result = result.filter(m => m.isPaused);
    } else {
      result = result.filter(m => !m.isPaused && m.lastStatus === statusFilter);
    }
  }

  // Sorting
  const sortBy = typeof req.query.sort === 'string' ? req.query.sort : 'name';
  if (sortBy === 'latency') {
    result.sort((a, b) => (a.lastLatencyMs || 9999) - (b.lastLatencyMs || 9999));
  } else if (sortBy === 'status') {
    result.sort((a, b) => (a.lastStatus || '').localeCompare(b.lastStatus || ''));
  } else {
    result.sort((a, b) => a.name.localeCompare(b.name));
  }

  res.json({ success: true, data: result });
});

app.post('/api/monitors', requireAuth, async (req, res) => {
  const v = validateMonitorInput(req.body, false);
  if (!v.valid) {
    return res.status(400).json({ success: false, error: v.error, fieldErrors: v.fieldErrors });
  }
  const { name, url, type, intervalSeconds, timeoutMs, expectedStatusCode, keywordMatch } = req.body;
  const authUser = (req as any).user;

  const id = `mon_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
  const newMon: Monitor = {
    id,
    userId: authUser?.id,
    name: name.trim(),
    type: type || 'HTTPS',
    url: url.trim(),
    intervalSeconds: Number(intervalSeconds) || 30,
    timeoutMs: Number(timeoutMs) || 4000,
    expectedStatusCode: Number(expectedStatusCode) || 200,
    keywordMatch: keywordMatch || undefined,
    lastStatus: 'PENDING',
    consecutiveFailures: 0,
    isPaused: false
  };

  await db.saveMonitor(newMon);
  lastProbeTimestamp.set(newMon.id, Date.now());
  broadcast('MONITOR_CREATED', newMon);

  // Trigger immediate initial probe
  probeEngine.probeEndpoint(newMon).then(async (result) => {
    await db.addCheckResult(result);
    newMon.lastStatus = result.status;
    newMon.lastLatencyMs = result.latencyMs;
    newMon.sslInfo = result.sslInfo;
    newMon.sslRemainingDays = result.sslDaysRemaining;
    await db.saveMonitor(newMon);
    broadcast('CHECK_RESULT', { monitor: newMon, result });
  });

  res.status(201).json({ success: true, data: newMon });
});

app.put('/api/monitors/:id', requireAuth, async (req, res) => {
  const id = req.params.id;
  const monitors = await db.getMonitors();
  const mon = monitors.find(m => m.id === id);
  if (!mon) return res.status(404).json({ success: false, error: 'Monitor not found' });

  const v = validateMonitorInput(req.body, true);
  if (!v.valid) {
    return res.status(400).json({ success: false, error: v.error, fieldErrors: v.fieldErrors });
  }

  const { name, url, intervalSeconds, timeoutMs, expectedStatusCode, keywordMatch } = req.body;
  if (name) mon.name = name.trim();
  if (url) mon.url = url.trim();
  if (intervalSeconds) mon.intervalSeconds = Number(intervalSeconds);
  if (timeoutMs) mon.timeoutMs = Number(timeoutMs);
  if (expectedStatusCode) mon.expectedStatusCode = Number(expectedStatusCode);
  if (keywordMatch !== undefined) mon.keywordMatch = keywordMatch;

  await db.saveMonitor(mon);
  broadcast('MONITOR_UPDATED', mon);
  res.json({ success: true, data: mon });
});

app.delete('/api/monitors/:id', requireAuth, async (req, res) => {
  const id = req.params.id;
  await db.deleteMonitor(id);
  broadcast('MONITOR_DELETED', { id });
  res.json({ success: true, message: 'Monitor deleted' });
});

app.post('/api/monitors/:id/pause', requireAuth, async (req, res) => {
  const id = req.params.id;
  const monitors = await db.getMonitors();
  const mon = monitors.find(m => m.id === id);
  if (!mon) return res.status(404).json({ success: false, error: 'Monitor not found' });

  mon.isPaused = !mon.isPaused;
  mon.lastStatus = mon.isPaused ? 'PAUSED' : 'PENDING';
  await db.saveMonitor(mon);
  broadcast('MONITOR_UPDATED', mon);
  res.json({ success: true, data: mon });
});

app.get('/api/monitors/:id/history', async (req, res) => {
  const { id } = req.params;
  const limit = Math.min(Number(req.query.limit) || 100, 500);
  const data = await db.getHistoryFromDb(id, limit);
  res.json({ success: true, data });
});

app.post('/api/monitors/:id/probe', requireAuth, async (req, res) => {
  const id = req.params.id;
  const monitors = await db.getMonitors();
  const mon = monitors.find(m => m.id === id);
  if (!mon) return res.status(404).json({ success: false, error: 'Monitor not found' });

  const result = await probeEngine.probeEndpoint(mon);
  await db.addCheckResult(result);
  mon.lastStatus = result.status;
  mon.lastLatencyMs = result.latencyMs;
  if (result.sslInfo) mon.sslInfo = result.sslInfo;
  if (result.sslDaysRemaining !== undefined && result.sslDaysRemaining !== null) {
    mon.sslRemainingDays = result.sslDaysRemaining;
  }
  await db.saveMonitor(mon);

  const incident = incidentManager.processCheckResult(mon, result);
  if (incident) await db.recordIncident(incident);

  broadcast('CHECK_RESULT', { monitor: mon, result });
  res.json({ success: true, data: { monitor: mon, result } });
});

// 2. Heartbeats API
app.get('/api/heartbeats', async (req, res) => {
  const hbs = await db.getHeartbeats();
  res.json({ success: true, data: hbs });
});

app.post('/api/heartbeats', requireAuth, async (req, res) => {
  const v = validateHeartbeatInput(req.body, false);
  if (!v.valid) {
    return res.status(400).json({ success: false, error: v.error, fieldErrors: v.fieldErrors });
  }
  const { name, intervalSec, graceSec } = req.body;

  const id = `hb_${Date.now()}`;
  const token = `tok_${Math.random().toString(36).substring(2, 10)}`;
  const newHb: HeartbeatJob = {
    id,
    name: name.trim(),
    token,
    intervalSec: Number(intervalSec) || 300,
    graceSec: Number(graceSec) || 60,
    status: 'PENDING',
    pingCount: 0
  };

  await db.saveHeartbeat(newHb);
  broadcast('HEARTBEAT_CREATED', newHb);
  res.status(201).json({ success: true, data: newHb });
});

app.put('/api/heartbeats/:id', requireAuth, async (req, res) => {
  const id = req.params.id;
  const hb = await db.findHeartbeatById(id);
  if (!hb) return res.status(404).json({ success: false, error: 'Heartbeat task not found' });

  const v = validateHeartbeatInput(req.body, true);
  if (!v.valid) {
    return res.status(400).json({ success: false, error: v.error, fieldErrors: v.fieldErrors });
  }

  const { name, intervalSec, graceSec } = req.body;
  if (name) hb.name = name.trim();
  if (intervalSec !== undefined) hb.intervalSec = Number(intervalSec);
  if (graceSec !== undefined) hb.graceSec = Number(graceSec);

  await db.saveHeartbeat(hb);
  broadcast('HEARTBEAT_UPDATED', hb);
  res.json({ success: true, data: hb });
});

app.all('/api/heartbeat/:token', async (req, res) => {
  const token = req.params.token;
  const hb = await db.findHeartbeatByToken(token);
  if (!hb) return res.status(404).json({ success: false, error: 'Invalid heartbeat token' });

  const prevStatus = hb.status;
  hb.lastPing = new Date();
  hb.status = 'UP';
  hb.pingCount += 1;

  await db.saveHeartbeat(hb);

  if (prevStatus === 'DOWN') {
    broadcast('ALERT', {
      monitorId: hb.id,
      monitorName: hb.name,
      type: 'HEARTBEAT',
      status: 'UP',
      message: `✅ Scheduled job [${hb.name}] resumed sending heartbeats.`,
      timestamp: new Date()
    });
  }

  broadcast('HEARTBEAT_RECEIVED', hb);
  res.json({ success: true, message: `Ping recorded for [${hb.name}]`, timestamp: hb.lastPing });
});

app.delete('/api/heartbeats/:id', requireAuth, async (req, res) => {
  const id = req.params.id;
  await db.deleteHeartbeat(id);
  broadcast('HEARTBEAT_DELETED', { id });
  res.json({ success: true, message: 'Heartbeat task deleted successfully' });
});

// 3. Incidents API
app.get('/api/incidents', (req, res) => {
  res.json({
    success: true,
    data: incidentManager.getActiveIncidents()
  });
});

// 4. Telegram test message trigger
app.post('/api/telegram/test', requireAuth, async (req, res) => {
  if (!botToken) {
    return res.status(503).json({ success: false, error: 'Telegram is not configured' });
  }

  const user = (req as any).user;
  const profile = await authService.getProfile(user.id);
  const targetChatId = req.body.telegramChatId || user.telegramChatId || profile?.telegramChatId || process.env.TELEGRAM_CHAT_ID;

  if (!targetChatId) {
    return res.status(400).json({
      success: false,
      error: 'Telegram Chat ID not specified in your profile. Open the configured Telegram bot and enter your Chat ID.'
    });
  }

  const result = await alertService.sendTestAlert(targetChatId, user.name || user.email);
  if (result.success) {
    res.json({
      success: true,
      message: `Test alert successfully delivered to Telegram (Chat ID: ${targetChatId})`
    });
  } else {
    res.status(400).json({
      success: false,
      error: `Telegram delivery error: ${result.error || 'Please make sure you clicked Start in the configured Telegram bot'}`
    });
  }
});

app.get('/api/telegram/info', (req, res) => {
  res.json({
    success: true,
    botUsername: alertService.getBotUsername(),
    botUrl: alertService.getBotUrl()
  });
});

// 5. System Health & Supabase Diagnostics / Config
app.get('/api/system/status', (req, res) => {
  res.json({
    success: true,
    db: db.getDbStatus(),
    telegram: alertService.getStatus(),
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: new Date()
  });
});

app.post('/api/system/config-supabase', (req, res) => {
  const { supabaseUrl, supabaseKey } = req.body;
  if (!supabaseUrl || !supabaseKey) {
    return res.status(400).json({ success: false, error: 'SUPABASE_URL and SUPABASE_KEY are required' });
  }

  try {
    db.initConnections(supabaseUrl, supabaseKey);

    // Update .env file persistently
    const envPath = path.resolve(__dirname, '../.env');
    let envContent = '';
    if (fs.existsSync(envPath)) {
      envContent = fs.readFileSync(envPath, 'utf8');
      if (envContent.includes('SUPABASE_URL=')) {
        envContent = envContent.replace(/SUPABASE_URL=.*/g, `SUPABASE_URL=${supabaseUrl}`);
      } else {
        envContent += `\nSUPABASE_URL=${supabaseUrl}`;
      }
      if (envContent.includes('SUPABASE_ANON_KEY=')) {
        envContent = envContent.replace(/SUPABASE_ANON_KEY=.*/g, `SUPABASE_ANON_KEY=${supabaseKey}`);
      } else {
        envContent += `\nSUPABASE_ANON_KEY=${supabaseKey}`;
      }
    } else {
      envContent = `SUPABASE_URL=${supabaseUrl}\nSUPABASE_ANON_KEY=${supabaseKey}\n`;
    }
    fs.writeFileSync(envPath, envContent.trim() + '\n', 'utf8');

    res.json({
      success: true,
      message: 'Supabase configuration saved and activated',
      db: db.getDbStatus()
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 6. Observability: Healthcheck, Prometheus Metrics & Public Status Page API
app.get('/health', (req, res) => {
  if (isShuttingDown) {
    return res.status(503).json({ status: 'shutting_down', timestamp: new Date().toISOString() });
  }
  res.json({
    status: 'ok',
    uptimeSeconds: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
    database: db.getDbStatus()
  });
});

app.get('/metrics', async (req, res) => {
  const monitors = await db.getMonitors();
  const activeIncidents = incidentManager.getActiveIncidents();
  const body = formatPrometheusMetrics({
    monitors,
    activeIncidents,
    httpRequestsTotal,
    uptimeSeconds: process.uptime(),
    memoryRssBytes: process.memoryUsage().rss
  });
  res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
  res.send(body);
});

app.get('/api/status-page', async (req, res) => {
  const monitors = await db.getMonitors();
  const incidents = incidentManager.getActiveIncidents();
  const overall = incidents.length === 0 ? 'ALL_SYSTEMS_OPERATIONAL' : 'PARTIAL_OUTAGE';

  res.json({
    systemName: 'UptimePulse Production Network',
    overallStatus: overall,
    timestamp: new Date(),
    monitors: monitors.filter(m => !m.isPaused).map(m => ({
      name: m.name,
      status: m.lastStatus,
      latencyMs: m.lastLatencyMs,
      sslRemainingDays: m.sslRemainingDays
    })),
    incidents
  });
});

// Per-monitor interval scheduler state
const lastProbeTimestamp = new Map<string, number>();
const inFlightProbes = new Set<string>();

// Background probe worker execution respecting each monitor's intervalSeconds
async function runProbeCycle(now = Date.now()) {
  const monitors = await db.getMonitors();
  for (const monitor of monitors) {
    if (inFlightProbes.has(monitor.id)) continue;
    const lastChecked = lastProbeTimestamp.get(monitor.id);
    if (!isMonitorDue(monitor, lastChecked, now)) continue;

    lastProbeTimestamp.set(monitor.id, now);
    inFlightProbes.add(monitor.id);

    probeEngine.probeEndpoint(monitor).then(async (result) => {
      await db.addCheckResult(result);

      monitor.lastStatus = result.status;
      monitor.lastLatencyMs = result.latencyMs;
      if (result.sslInfo) monitor.sslInfo = result.sslInfo;
      if (result.sslDaysRemaining !== undefined && result.sslDaysRemaining !== null) {
        monitor.sslRemainingDays = result.sslDaysRemaining;
      }
      await db.saveMonitor(monitor);

      const incident = incidentManager.processCheckResult(monitor, result);
      if (incident) {
        await db.recordIncident(incident);
      }

      broadcast('CHECK_RESULT', { monitor, result });
    }).catch((err: any) => {
      console.error(`[Worker] Error probing ${monitor.name}:`, err.message);
    }).finally(() => {
      inFlightProbes.delete(monitor.id);
    });
  }

  // Heartbeat timeout evaluator
  const hbs = await db.getHeartbeats();
  for (const hb of hbs) {
    if (hb.lastPing && hb.status !== 'DOWN') {
      const elapsed = (now - new Date(hb.lastPing).getTime()) / 1000;
      const limit = hb.intervalSec + hb.graceSec;
      if (elapsed > limit) {
        hb.status = 'DOWN';
        await db.saveHeartbeat(hb);
        broadcast('ALERT', {
          monitorId: hb.id,
          monitorName: hb.name,
          type: 'HEARTBEAT',
          status: 'DOWN',
          message: `🚨 Dead Man's Switch: No heartbeat signal received from [${hb.name}] for ${Math.round(elapsed)}s (threshold: ${limit}s)`,
          timestamp: new Date()
        });
      }
    }
  }
}

// Tick every 1 second so each monitor runs at its exact configured intervalSeconds
const PORT = process.env.PORT || 3001;
let probeIntervalHandle: NodeJS.Timeout | null = null;

async function startServer() {
  await db.ready;
  await authService.ready;
  await initSeedData();
  probeIntervalHandle = setInterval(() => runProbeCycle(), 1000);

  server.listen(PORT, () => {
    console.log(`[UptimePulse] Dashboard at http://localhost:${PORT}`);
  });
}

function gracefulShutdown(signal: string) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`[UptimePulse] Received ${signal}, shutting down gracefully...`);
  if (probeIntervalHandle) clearInterval(probeIntervalHandle);
  wss.clients.forEach(client => client.close());
  server.close(() => {
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

startServer().catch((error: unknown) => {
  console.error('[UptimePulse] Startup failed:', error);
  process.exit(1);
});
