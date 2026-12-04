import * as http from 'http';
import { SyntheticProbeEngine } from '../src/probeEngine';
import { IncidentManager } from '../src/incidentManager';
import { TelegramAlertService } from '../src/alertService';
import { Monitor } from '../src/types';

async function runComprehensiveTests() {
  console.log('====================================================');
  console.log('   UPTIMEPULSE AUTOMATED SYSTEM TEST SUITE          ');
  console.log('====================================================\n');

  let passed = 0;
  let failed = 0;

  function assert(condition: boolean, testName: string) {
    if (condition) {
      console.log(`[PASS] ${testName}`);
      passed++;
    } else {
      console.error(`[FAIL] ${testName}`);
      failed++;
    }
  }

  // 1. Mock Local HTTP Server for predictable tests
  const mockServer = http.createServer((req, res) => {
    if (req.url === '/slow') {
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('Slow response ok');
      }, 500);
    } else if (req.url === '/error500') {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('Internal Server Error');
    } else {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'healthy', version: '1.0.0' }));
    }
  });

  await new Promise<void>((resolve) => mockServer.listen(9876, () => resolve()));
  console.log('[Test Setup] Mock HTTP Server running on http://127.0.0.1:9876\n');

  const probe = new SyntheticProbeEngine();
  const incidents = new IncidentManager();
  const alerts = new TelegramAlertService();

  let capturedAlerts: any[] = [];
  incidents.onAlert((alert) => {
    capturedAlerts.push(alert);
  });

  try {
    // Test 1: Standard 200 OK check & latency measurement
    console.log('--- Test Group 1: HTTP/HTTPS Synthetics ---');
    const monHealthy: Monitor = {
      id: 'm1',
      name: 'Local Mock Service',
      type: 'HTTP',
      url: 'http://127.0.0.1:9876/health',
      intervalSeconds: 15,
      timeoutMs: 2000,
      expectedStatusCode: 200,
      lastStatus: 'PENDING',
      consecutiveFailures: 0
    };

    const res1 = await probe.probeEndpoint(monHealthy);
    assert(res1.status === 'UP', 'Service status should be UP for 200 OK');
    assert(res1.latencyMs >= 0 && res1.latencyMs < 500, `Latency measured reasonably: ${res1.latencyMs} ms`);

    // Test 2: Error 500 status code detection
    const mon500: Monitor = {
      id: 'm2',
      name: 'Failing Backend Service',
      type: 'HTTP',
      url: 'http://127.0.0.1:9876/error500',
      intervalSeconds: 15,
      timeoutMs: 2000,
      expectedStatusCode: 200,
      lastStatus: 'UP',
      consecutiveFailures: 0
    };

    const res2 = await probe.probeEndpoint(mon500);
    assert(res2.status === 'DOWN', 'Service should be marked DOWN on HTTP 500');
    assert(res2.statusCode === 500, 'HTTP status code 500 captured correctly');

    // Test 3: Incident Manager state transitions
    console.log('\n--- Test Group 2: Incident Management & State Machine ---');
    incidents.processCheckResult(mon500, res2);
    assert(incidents.getActiveIncidents().length === 1, 'Active incident registered on DOWN transition');
    assert(capturedAlerts.length === 1 && capturedAlerts[0].status === 'DOWN', 'Alert dispatched on DOWN');

    // Test 4: Recovery from DOWN -> UP
    const res2Recovered = {
      id: 'chk_rec',
      monitorId: 'm2',
      timestamp: new Date(),
      status: 'UP' as const,
      latencyMs: 12,
      statusCode: 200
    };
    incidents.processCheckResult(mon500, res2Recovered);
    assert(incidents.getActiveIncidents().length === 0, 'Active incident cleared on recovery');
    assert(capturedAlerts.length === 2 && capturedAlerts[1].status === 'UP', 'Recovery alert dispatched');

    // Test 5: Real TLS peer certificate extraction
    console.log('\n--- Test Group 3: X.509 SSL/TLS Certificate Validation ---');
    const monGoogle: Monitor = {
      id: 'm3',
      name: 'Google HTTPS',
      type: 'HTTPS',
      url: 'https://www.google.com',
      intervalSeconds: 60,
      timeoutMs: 5000,
      lastStatus: 'PENDING',
      consecutiveFailures: 0
    };

    const res3 = await probe.probeEndpoint(monGoogle);
    assert(res3.sslValid === true, 'Public HTTPS certificate validated as authentic');
    assert((res3.sslDaysRemaining || 0) > 0, `Certificate remaining days calculated: ${res3.sslDaysRemaining} days`);

    // Test 6: Authentication & Password Hashing (PBKDF2 + JWT)
    console.log('\n--- Test Group 4: Authentication & Data Protection ---');
    const { AuthService } = await import('../src/authService');
    const { DatabaseService } = await import('../src/dbService');
    const auth = new AuthService(new DatabaseService());
    const regRes = await auth.register('student@bsuir.by', 'bsuirPassword2026', 'BSUIR Student');
    assert(regRes.success === true, 'New user successfully registered');
    assert(Boolean(regRes.token), 'JWT authentication token generated');

    const loginRes = await auth.login('student@bsuir.by', 'bsuirPassword2026');
    assert(loginRes.success === true && loginRes.user?.email === 'student@bsuir.by', 'User authentication with password hash verification');

    const wrongLogin = await auth.login('student@bsuir.by', 'wrongPassword');
    assert(wrongLogin.success === false, 'Invalid password rejected');

    const verifiedUser = auth.verifyToken(loginRes.token!);
    assert(verifiedUser?.email === 'student@bsuir.by', 'JWT token decoded and verified');

    // Test 7: Database Service & Supabase Compatibility
    console.log('\n--- Test Group 5: Database Service & Supabase Abstraction ---');
    const db = new DatabaseService();
    const status = db.getDbStatus();
    assert(Boolean(status.mode), `Database status retrieved: mode=${status.mode}`);

    await db.saveMonitor({
      id: 'test_db_mon',
      name: 'DB Test Resource',
      type: 'HTTPS',
      url: 'https://bsuir.by',
      intervalSeconds: 30,
      timeoutMs: 3000,
      lastStatus: 'UP',
      consecutiveFailures: 0
    });
    const monitors = await db.getMonitors();
    assert(monitors.some(m => m.id === 'test_db_mon'), 'Monitor saved and retrieved via DatabaseService');
    await db.deleteMonitor('test_db_mon');
    const afterDelete = await db.getMonitors();
    assert(!afterDelete.some(m => m.id === 'test_db_mon'), 'Monitor deleted via DatabaseService');

  } finally {
    mockServer.close();
  }

  console.log('\n====================================================');
  console.log(`TEST RESULTS: ${passed} PASSED, ${failed} FAILED`);
  console.log('====================================================');

  if (failed > 0) process.exit(1);
}

runComprehensiveTests().catch((e) => {
  console.error('Fatal test error:', e);
  process.exit(1);
});
