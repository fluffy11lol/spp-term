import { Monitor, Incident } from './types';

export interface MetricsSnapshot {
  monitors: Monitor[];
  activeIncidents: Incident[];
  httpRequestsTotal: number;
  uptimeSeconds: number;
  memoryRssBytes: number;
}

/** Escapes label values for Prometheus text exposition format. */
function escapePromLabel(val: string): string {
  return String(val).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

/** Formats platform telemetry and process stats in Prometheus / OpenMetrics text format. */
export function formatPrometheusMetrics(snapshot: MetricsSnapshot): string {
  const { monitors, activeIncidents, httpRequestsTotal, uptimeSeconds, memoryRssBytes } = snapshot;
  const active = monitors.filter(m => !m.isPaused);
  const upCount = active.filter(m => m.lastStatus === 'UP').length;
  const downCount = active.filter(m => m.lastStatus === 'DOWN').length;
  const pausedCount = monitors.filter(m => m.isPaused).length;

  const lines: string[] = [
    '# HELP uptimepulse_monitors_total Total number of configured monitors',
    '# TYPE uptimepulse_monitors_total gauge',
    `uptimepulse_monitors_total ${monitors.length}`,
    '# HELP uptimepulse_monitors_up Number of monitors currently UP',
    '# TYPE uptimepulse_monitors_up gauge',
    `uptimepulse_monitors_up ${upCount}`,
    '# HELP uptimepulse_monitors_down Number of monitors currently DOWN',
    '# TYPE uptimepulse_monitors_down gauge',
    `uptimepulse_monitors_down ${downCount}`,
    '# HELP uptimepulse_monitors_paused Number of paused monitors',
    '# TYPE uptimepulse_monitors_paused gauge',
    `uptimepulse_monitors_paused ${pausedCount}`,
    '# HELP uptimepulse_incidents_active Number of currently active incidents',
    '# TYPE uptimepulse_incidents_active gauge',
    `uptimepulse_incidents_active ${activeIncidents.length}`,
    '# HELP uptimepulse_http_requests_total Total HTTP requests handled by the API server',
    '# TYPE uptimepulse_http_requests_total counter',
    `uptimepulse_http_requests_total ${httpRequestsTotal}`,
    '# HELP process_uptime_seconds Process uptime in seconds',
    '# TYPE process_uptime_seconds gauge',
    `process_uptime_seconds ${Math.round(uptimeSeconds)}`,
    '# HELP process_resident_memory_bytes Resident memory size in bytes',
    '# TYPE process_resident_memory_bytes gauge',
    `process_resident_memory_bytes ${memoryRssBytes}`,
    '# HELP uptimepulse_monitor_latency_ms Last measured RTT latency in milliseconds',
    '# TYPE uptimepulse_monitor_latency_ms gauge'
  ];

  for (const m of monitors) {
    if (typeof m.lastLatencyMs === 'number') {
      lines.push(
        `uptimepulse_monitor_latency_ms{monitor_id="${escapePromLabel(m.id)}",name="${escapePromLabel(m.name)}"} ${m.lastLatencyMs}`
      );
    }
  }

  return lines.join('\n') + '\n';
}

/** Builds a structured JSON access log entry. */
export function buildStructuredLog(
  requestId: string,
  method: string,
  path: string,
  statusCode: number,
  durationMs: number
): string {
  return JSON.stringify({
    timestamp: new Date().toISOString(),
    level: statusCode >= 500 ? 'error' : statusCode >= 400 ? 'warn' : 'info',
    requestId,
    method,
    path,
    statusCode,
    durationMs
  });
}
