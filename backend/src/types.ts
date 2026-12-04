export type MonitorType = 'HTTP' | 'HTTPS' | 'KEYWORD' | 'HEARTBEAT';
export type MonitorStatus = 'UP' | 'DOWN' | 'DEGRADED' | 'PAUSED' | 'PENDING';

export interface SslCertificateInfo {
  valid: boolean;
  remainingDays: number;
  validFrom?: string;
  validTo?: string;
  issuer?: string;
  subject?: string;
  fingerprint?: string;
}

export interface Monitor {
  id: string;
  userId?: string;
  name: string;
  type: MonitorType;
  url?: string;
  intervalSeconds: number;
  timeoutMs: number;
  expectedStatusCode?: number;
  keywordMatch?: string;
  heartbeatIntervalSeconds?: number;
  lastCheck?: Date;
  lastStatus: MonitorStatus;
  lastLatencyMs?: number;
  sslInfo?: SslCertificateInfo;
  sslRemainingDays?: number;
  consecutiveFailures: number;
  isPaused?: boolean;
}

export interface CheckResult {
  id: string;
  monitorId: string;
  timestamp: Date;
  status: MonitorStatus;
  latencyMs: number;
  statusCode?: number;
  sslValid?: boolean;
  sslDaysRemaining?: number;
  sslInfo?: SslCertificateInfo;
  errorMessage?: string;
}

export interface Incident {
  id: string;
  monitorId: string;
  monitorName: string;
  startedAt: Date;
  resolvedAt?: Date;
  cause: string;
  statusCode?: number;
  durationSeconds?: number;
}

export interface HeartbeatJob {
  id: string;
  name: string;
  token: string;
  intervalSec: number;
  graceSec: number;
  lastPing?: Date;
  status: 'UP' | 'DOWN' | 'PENDING';
  pingCount: number;
}

export interface AlertNotification {
  monitorId: string;
  monitorName: string;
  type: MonitorType;
  status: MonitorStatus;
  message: string;
  timestamp: Date;
  latencyMs?: number;
  statusCode?: number;
}
