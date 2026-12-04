import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import {
  validateMonitorInput,
  validateHeartbeatInput,
  validateAuthInput,
  isMonitorDue
} from '../src/validation';
import { formatPrometheusMetrics, buildStructuredLog } from '../src/observability';

function runReviewFixTests() {
  console.log('=== Running Review Fixes Verification Tests ===');
  let passed = 0;

  function check(cond: boolean, name: string) {
    assert.strictEqual(cond, true, `Failed: ${name}`);
    console.log(`[PASS] ${name}`);
    passed++;
  }

  // 1. Input Validation: Monitor
  const badMon1 = validateMonitorInput({ name: '', url: 'not-a-url', intervalSeconds: 1, timeoutMs: 100, expectedStatusCode: 999 });
  check(!badMon1.valid, 'Rejects invalid monitor payload');
  check(Boolean(badMon1.fieldErrors?.name), 'Returns error message for empty monitor name');
  check(Boolean(badMon1.fieldErrors?.url), 'Returns error message for invalid monitor URL');
  check(Boolean(badMon1.fieldErrors?.intervalSeconds), 'Returns error message for out-of-range interval');
  check(Boolean(badMon1.fieldErrors?.timeoutMs), 'Returns error message for out-of-range timeout');
  check(Boolean(badMon1.fieldErrors?.expectedStatusCode), 'Returns error message for invalid HTTP status code');

  const goodMon = validateMonitorInput({
    name: 'Production API',
    url: 'https://example.com/health',
    intervalSeconds: 60,
    timeoutMs: 3000,
    expectedStatusCode: 200
  });
  check(goodMon.valid, 'Accepts valid monitor payload');

  // 2. Input Validation: Heartbeat
  const badHb = validateHeartbeatInput({ name: 'A', intervalSec: 2, graceSec: -5 });
  check(!badHb.valid, 'Rejects invalid heartbeat payload');
  check(Boolean(badHb.fieldErrors?.name), 'Returns error message for short heartbeat name');
  check(Boolean(badHb.fieldErrors?.intervalSec), 'Returns error message for too-short heartbeat interval');
  check(Boolean(badHb.fieldErrors?.graceSec), 'Returns error message for negative grace period');

  const goodHb = validateHeartbeatInput({ name: 'Nightly Backup', intervalSec: 300, graceSec: 60 });
  check(goodHb.valid, 'Accepts valid heartbeat payload');

  // 3. Input Validation: Auth
  const badAuth = validateAuthInput({ email: 'bad-email', password: '123' }, true);
  check(!badAuth.valid, 'Rejects invalid registration email and short password');
  check(Boolean(badAuth.fieldErrors?.email), 'Returns error message for invalid email');
  check(Boolean(badAuth.fieldErrors?.password), 'Returns error message for short password');

  // 4. Interval-based probe scheduling
  const t0 = 1_000_000;
  const mon15 = { isPaused: false, intervalSeconds: 15 };
  const mon60 = { isPaused: false, intervalSeconds: 60 };
  const monPaused = { isPaused: true, intervalSeconds: 15 };

  check(isMonitorDue(mon15, undefined, t0) === true, 'First probe runs immediately when never checked');
  check(isMonitorDue(monPaused, undefined, t0) === false, 'Paused monitor never runs');

  check(isMonitorDue(mon60, t0, t0 + 15_000) === false, '60s monitor does NOT run after 15s');
  check(isMonitorDue(mon60, t0, t0 + 30_000) === false, '60s monitor does NOT run after 30s');
  check(isMonitorDue(mon60, t0, t0 + 59_000) === false, '60s monitor does NOT run after 59s');
  check(isMonitorDue(mon60, t0, t0 + 60_000) === true, '60s monitor runs at exactly 60s');

  check(isMonitorDue(mon15, t0, t0 + 14_000) === false, '15s monitor does NOT run after 14s');
  check(isMonitorDue(mon15, t0, t0 + 15_000) === true, '15s monitor runs at 15s');

  // 5. SQL Schema user_id consistency
  const schemaSql = fs.readFileSync(path.resolve(__dirname, '../schema.sql'), 'utf-8');
  const supabaseSql = fs.readFileSync(path.resolve(__dirname, '../supabase.sql'), 'utf-8');
  check(schemaSql.includes('user_id VARCHAR(64) REFERENCES users(id)'), 'schema.sql defines monitors.user_id FK');
  check(supabaseSql.includes('user_id VARCHAR(64)'), 'supabase.sql defines monitors.user_id');

  // 6. Observability: Prometheus metrics & structured JSON logging
  const metricsText = formatPrometheusMetrics({
    monitors: [
      { id: 'm1', name: 'API "Main"', type: 'HTTPS', intervalSeconds: 30, timeoutMs: 4000, lastStatus: 'UP', lastLatencyMs: 42, consecutiveFailures: 0 },
      { id: 'm2', name: 'Worker', type: 'HTTP', intervalSeconds: 60, timeoutMs: 4000, lastStatus: 'DOWN', isPaused: false, consecutiveFailures: 2 },
      { id: 'm3', name: 'Paused', type: 'HTTP', intervalSeconds: 60, timeoutMs: 4000, lastStatus: 'PAUSED', isPaused: true, consecutiveFailures: 0 }
    ],
    activeIncidents: [{ id: 'inc1', monitorId: 'm2', monitorName: 'Worker', startedAt: new Date(), cause: '500' }],
    httpRequestsTotal: 17,
    uptimeSeconds: 120.4,
    memoryRssBytes: 64_000_000
  });
  check(metricsText.includes('uptimepulse_monitors_total 3'), 'Prometheus metrics report total monitors');
  check(metricsText.includes('uptimepulse_monitors_up 1'), 'Prometheus metrics report UP monitors');
  check(metricsText.includes('uptimepulse_monitors_down 1'), 'Prometheus metrics report DOWN monitors');
  check(metricsText.includes('uptimepulse_monitors_paused 1'), 'Prometheus metrics report paused monitors');
  check(metricsText.includes('uptimepulse_incidents_active 1'), 'Prometheus metrics report active incidents');
  check(metricsText.includes('uptimepulse_http_requests_total 17'), 'Prometheus metrics report HTTP request counter');
  check(metricsText.includes('uptimepulse_monitor_latency_ms{monitor_id="m1",name="API \\"Main\\""} 42'), 'Prometheus metrics escape labels and report latency');

  const logJson = JSON.parse(buildStructuredLog('req_123', 'GET', '/api/monitors', 200, 14));
  check(logJson.level === 'info' && logJson.requestId === 'req_123' && logJson.statusCode === 200, 'Structured JSON log includes level, requestId, statusCode');

  console.log(`\n=== All ${passed} review fix tests PASSED ===`);
}

runReviewFixTests();
