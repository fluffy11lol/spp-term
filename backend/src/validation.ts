import { Monitor } from './types';

export interface ValidationResult {
  valid: boolean;
  error?: string;
  fieldErrors?: Record<string, string>;
}

/** Validates monitor creation and update payloads. */
export function validateMonitorInput(body: any, isPartial = false): ValidationResult {
  const fieldErrors: Record<string, string> = {};

  if (!isPartial || body.name !== undefined) {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name || name.length < 2) {
      fieldErrors.name = 'Monitor name must be at least 2 characters long';
    } else if (name.length > 128) {
      fieldErrors.name = 'Monitor name must not exceed 128 characters';
    }
  }

  if (!isPartial || body.url !== undefined) {
    const urlStr = typeof body.url === 'string' ? body.url.trim() : '';
    if (!urlStr) {
      fieldErrors.url = 'Endpoint URL is required';
    } else {
      try {
        const parsed = new URL(urlStr);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          fieldErrors.url = 'URL must start with http:// or https://';
        }
      } catch {
        fieldErrors.url = 'Invalid URL format (example: https://example.com)';
      }
    }
  }

  if (body.intervalSeconds !== undefined) {
    const interval = Number(body.intervalSeconds);
    if (!Number.isFinite(interval) || interval < 5 || interval > 86400) {
      fieldErrors.intervalSeconds = 'Polling interval must be between 5 and 86400 seconds';
    }
  }

  if (body.timeoutMs !== undefined) {
    const timeout = Number(body.timeoutMs);
    if (!Number.isFinite(timeout) || timeout < 500 || timeout > 60000) {
      fieldErrors.timeoutMs = 'Timeout must be between 500 and 60000 ms';
    }
  }

  if (body.expectedStatusCode !== undefined && body.expectedStatusCode !== '') {
    const code = Number(body.expectedStatusCode);
    if (!Number.isInteger(code) || code < 100 || code > 599) {
      fieldErrors.expectedStatusCode = 'Expected HTTP code must be between 100 and 599';
    }
  }

  const keys = Object.keys(fieldErrors);
  if (keys.length > 0) {
    return { valid: false, error: fieldErrors[keys[0]], fieldErrors };
  }
  return { valid: true };
}

/** Validates heartbeat job creation and update payloads. */
export function validateHeartbeatInput(body: any, isPartial = false): ValidationResult {
  const fieldErrors: Record<string, string> = {};

  if (!isPartial || body.name !== undefined) {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name || name.length < 2) {
      fieldErrors.name = 'Job name must be at least 2 characters long';
    }
  }

  if (body.intervalSec !== undefined) {
    const interval = Number(body.intervalSec);
    if (!Number.isFinite(interval) || interval < 10 || interval > 604800) {
      fieldErrors.intervalSec = 'Expected interval must be between 10 and 604800 seconds';
    }
  }

  if (body.graceSec !== undefined) {
    const grace = Number(body.graceSec);
    if (!Number.isFinite(grace) || grace < 0 || grace > 86400) {
      fieldErrors.graceSec = 'Grace period must be between 0 and 86400 seconds';
    }
  }

  const keys = Object.keys(fieldErrors);
  if (keys.length > 0) {
    return { valid: false, error: fieldErrors[keys[0]], fieldErrors };
  }
  return { valid: true };
}

/** Validates user registration and login payloads. */
export function validateAuthInput(body: any, isRegister: boolean): ValidationResult {
  const fieldErrors: Record<string, string> = {};
  const email = typeof body.email === 'string' ? body.email.trim() : '';
  const password = typeof body.password === 'string' ? body.password : '';

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    fieldErrors.email = 'Please enter a valid email address';
  }

  if (!password) {
    fieldErrors.password = 'Password is required';
  } else if (isRegister && password.length < 6) {
    fieldErrors.password = 'Password must be at least 6 characters long';
  }

  if (isRegister && body.name !== undefined && String(body.name).trim().length > 128) {
    fieldErrors.name = 'Name must not exceed 128 characters';
  }

  const keys = Object.keys(fieldErrors);
  if (keys.length > 0) {
    return { valid: false, error: fieldErrors[keys[0]], fieldErrors };
  }
  return { valid: true };
}

/** Returns true when a monitor is active and its configured interval has elapsed. */
export function isMonitorDue(
  monitor: Pick<Monitor, 'isPaused' | 'intervalSeconds'>,
  lastCheckedMs: number | undefined,
  nowMs: number
): boolean {
  if (monitor.isPaused) return false;
  if (lastCheckedMs === undefined) return true;
  const intervalMs = Math.max(5, Number(monitor.intervalSeconds) || 30) * 1000;
  return nowMs - lastCheckedMs >= intervalMs;
}
