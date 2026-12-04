import { AlertNotification, CheckResult, Incident, Monitor } from './types';

export class IncidentManager {
  private activeIncidents: Map<string, Incident> = new Map();
  private notificationListeners: ((notification: AlertNotification) => void)[] = [];

  public onAlert(listener: (notification: AlertNotification) => void) {
    this.notificationListeners.push(listener);
  }

  public processCheckResult(monitor: Monitor, result: CheckResult): Incident | null {
    const isDown = result.status === 'DOWN';
    const activeIncident = this.activeIncidents.get(monitor.id);

    if (isDown) {
      monitor.consecutiveFailures += 1;

      // Register incident on first confirmed failure
      if (!activeIncident && monitor.consecutiveFailures >= 1) {
        const newIncident: Incident = {
          id: `inc_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
          monitorId: monitor.id,
          monitorName: monitor.name,
          startedAt: new Date(),
          cause: result.errorMessage || `Service returned status ${result.statusCode || 'UNKNOWN'}`,
          statusCode: result.statusCode
        };

        this.activeIncidents.set(monitor.id, newIncident);
        monitor.lastStatus = 'DOWN';

        this.emitAlert({
          monitorId: monitor.id,
          monitorName: monitor.name,
          type: monitor.type,
          status: 'DOWN',
          message: `🚨 *INCIDENT TRIGGERED*: Service [${monitor.name}] is DOWN.\nCause: ${newIncident.cause}`,
          timestamp: newIncident.startedAt,
          statusCode: result.statusCode,
          latencyMs: result.latencyMs
        });

        return newIncident;
      }
    } else {
      // Service is UP
      monitor.consecutiveFailures = 0;
      monitor.lastStatus = 'UP';
      monitor.lastLatencyMs = result.latencyMs;
      if (result.sslDaysRemaining !== undefined) {
        monitor.sslRemainingDays = result.sslDaysRemaining;
      }

      if (activeIncident) {
        // Resolve incident
        activeIncident.resolvedAt = new Date();
        activeIncident.durationSeconds = Math.round(
          (activeIncident.resolvedAt.getTime() - activeIncident.startedAt.getTime()) / 1000
        );

        this.activeIncidents.delete(monitor.id);

        this.emitAlert({
          monitorId: monitor.id,
          monitorName: monitor.name,
          type: monitor.type,
          status: 'UP',
          message: `✅ *RECOVERY CONFIRMED*: Service [${monitor.name}] is back UP.\nDowntime duration: ${activeIncident.durationSeconds}s. Latency: ${result.latencyMs}ms.`,
          timestamp: activeIncident.resolvedAt,
          statusCode: result.statusCode,
          latencyMs: result.latencyMs
        });

        return activeIncident;
      }
    }

    return null;
  }

  public getActiveIncidents(): Incident[] {
    return Array.from(this.activeIncidents.values());
  }

  private emitAlert(notification: AlertNotification) {
    for (const listener of this.notificationListeners) {
      try {
        listener(notification);
      } catch (err) {
        console.error('Failed to notify alert listener:', err);
      }
    }
  }
}
