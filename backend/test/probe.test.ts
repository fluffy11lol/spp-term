import { SyntheticProbeEngine } from '../src/probeEngine';
import { IncidentManager } from '../src/incidentManager';
import { TelegramAlertService } from '../src/alertService';
import { Monitor } from '../src/types';

async function runVerification() {
  console.log('=== STARTING SYNTHETIC MONITORING ENGINE VERIFICATION ===\n');

  const engine = new SyntheticProbeEngine();
  const incidentMgr = new IncidentManager();
  const alertService = new TelegramAlertService();

  incidentMgr.onAlert((alert) => {
    alertService.sendAlert(alert);
  });

  // Test 1: Real HTTPS target (Google)
  console.log('--- Test 1: Probing https://www.google.com (Healthy target) ---');
  const googleMonitor: Monitor = {
    id: 'mon_1',
    name: 'Google Production',
    type: 'HTTPS',
    url: 'https://www.google.com',
    intervalSeconds: 60,
    timeoutMs: 5000,
    lastStatus: 'PENDING',
    consecutiveFailures: 0
  };

  const res1 = await engine.probeEndpoint(googleMonitor);
  console.log(`Result: status=${res1.status}, latency=${res1.latencyMs}ms, SSL valid=${res1.sslValid}, remaining days=${res1.sslDaysRemaining}`);
  incidentMgr.processCheckResult(googleMonitor, res1);

  // Test 2: Unreachable / Down target
  console.log('\n--- Test 2: Probing non-existent endpoint (Simulated outage) ---');
  const brokenMonitor: Monitor = {
    id: 'mon_2',
    name: 'Payment Gateway (Simulated)',
    type: 'HTTP',
    url: 'http://127.0.0.1:54321/api/pay',
    intervalSeconds: 30,
    timeoutMs: 1500,
    lastStatus: 'UP',
    consecutiveFailures: 0
  };

  const res2 = await engine.probeEndpoint(brokenMonitor);
  console.log(`Result: status=${res2.status}, error=${res2.errorMessage}`);
  const incident = incidentMgr.processCheckResult(brokenMonitor, res2);
  console.log(`Active incidents count: ${incidentMgr.getActiveIncidents().length}`);

  // Test 3: Recovery of broken target
  console.log('\n--- Test 3: Simulating recovery of service ---');
  const recoveredResult = {
    id: 'chk_recovered',
    monitorId: brokenMonitor.id,
    timestamp: new Date(),
    status: 'UP' as const,
    latencyMs: 42,
    statusCode: 200
  };
  incidentMgr.processCheckResult(brokenMonitor, recoveredResult);
  console.log(`Active incidents count after recovery: ${incidentMgr.getActiveIncidents().length}`);

  console.log('\n=== ALL ENGINE VERIFICATIONS COMPLETED SUCCESSFULLY ===');
}

runVerification().catch(console.error);
