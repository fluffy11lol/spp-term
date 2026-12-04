import * as http from 'http';
import * as https from 'https';
import * as tls from 'tls';
import { URL } from 'url';
import { CheckResult, Monitor, SslCertificateInfo } from './types';

export class SyntheticProbeEngine {
  public async probeEndpoint(monitor: Monitor): Promise<CheckResult> {
    if (!monitor.url) {
      throw new Error(`Monitor ${monitor.id} has no target URL configured`);
    }

    const parsedUrl = new URL(monitor.url);
    const isHttps = parsedUrl.protocol === 'https:';
    const client = isHttps ? https : http;

    const startTime = process.hrtime.bigint();

    return new Promise<CheckResult>((resolve) => {
      let settled = false;

      const finish = (result: CheckResult) => {
        if (!settled) {
          settled = true;
          resolve(result);
        }
      };

      const req = client.request(
        monitor.url!,
        {
          method: 'GET',
          timeout: monitor.timeoutMs,
          headers: {
            'User-Agent': 'UptimePulse-SyntheticWorker/2.0',
            'Accept': '*/*'
          }
        },
        (res) => {
          let responseBody = '';
          res.setEncoding('utf8');

          let sslInfo: SslCertificateInfo | undefined;
          let sslValid: boolean | undefined;
          let sslDaysRemaining: number | undefined;

          if (isHttps) {
            try {
              const socket = res.socket as tls.TLSSocket;
              const cert = socket?.getPeerCertificate();
              if (cert && cert.valid_to) {
                const expiryDate = new Date(cert.valid_to);
                const now = new Date();
                const msPerDay = 1000 * 60 * 60 * 24;
                sslDaysRemaining = Math.floor((expiryDate.getTime() - now.getTime()) / msPerDay);
                sslValid = sslDaysRemaining > 0;

                sslInfo = {
                  valid: sslValid,
                  remainingDays: sslDaysRemaining,
                  validFrom: cert.valid_from,
                  validTo: cert.valid_to,
                  issuer: String(typeof cert.issuer === 'object' ? (cert.issuer.O || cert.issuer.CN) : cert.issuer),
                  subject: String(typeof cert.subject === 'object' ? (cert.subject.CN || cert.subject.O) : cert.subject),
                  fingerprint: cert.fingerprint256 || cert.fingerprint
                };
              }
            } catch (e: any) {
              sslValid = false;
              sslDaysRemaining = 0;
            }
          }

          res.on('data', (chunk) => {
            if (responseBody.length < 64 * 1024) {
              responseBody += chunk;
            }
          });

          const completeProcessing = async () => {
            if (isHttps && !sslInfo && parsedUrl.hostname) {
              const port = parsedUrl.port ? parseInt(parsedUrl.port, 10) : 443;
              try {
                const directCert = await this.resolveTlsCertificate(parsedUrl.hostname, port);
                if (directCert) {
                  sslInfo = directCert;
                  sslValid = directCert.valid;
                  sslDaysRemaining = directCert.remainingDays;
                }
              } catch (_) {}
            }

            const endTime = process.hrtime.bigint();
            const latencyMs = Number((endTime - startTime) / BigInt(1_000_000));

            const expectedCode = monitor.expectedStatusCode || 200;
            const isCodeOk = res.statusCode === expectedCode;
            const isKeywordOk = monitor.keywordMatch ? responseBody.includes(monitor.keywordMatch) : true;

            const status = (isCodeOk && isKeywordOk) ? 'UP' : 'DOWN';
            let errorMessage: string | undefined;

            if (!isCodeOk) {
              errorMessage = `HTTP code mismatch: expected ${expectedCode}, received ${res.statusCode}`;
            } else if (!isKeywordOk) {
              errorMessage = `Required keyword '${monitor.keywordMatch}' not found in response`;
            }

            finish({
              id: `chk_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
              monitorId: monitor.id,
              timestamp: new Date(),
              status,
              latencyMs,
              statusCode: res.statusCode,
              sslValid,
              sslDaysRemaining,
              sslInfo,
              errorMessage
            });
          };

          res.on('end', completeProcessing);
          res.on('close', completeProcessing);
        }
      );

      req.on('timeout', () => {
        req.destroy();
        const endTime = process.hrtime.bigint();
        const latencyMs = Number((endTime - startTime) / BigInt(1_000_000));

        finish({
          id: `chk_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          monitorId: monitor.id,
          timestamp: new Date(),
          status: 'DOWN',
          latencyMs,
          errorMessage: `Network connection timed out after ${monitor.timeoutMs} ms`
        });
      });

      req.on('error', (err) => {
        const endTime = process.hrtime.bigint();
        const latencyMs = Number((endTime - startTime) / BigInt(1_000_000));

        finish({
          id: `chk_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          monitorId: monitor.id,
          timestamp: new Date(),
          status: 'DOWN',
          latencyMs,
          errorMessage: `Network error: ${err.message}`
        });
      });

      req.end();
    });
  }

  public async resolveTlsCertificate(hostname: string, port: number = 443): Promise<SslCertificateInfo | undefined> {
    return new Promise((resolve) => {
      const socket = tls.connect(
        {
          host: hostname,
          port,
          servername: hostname,
          rejectUnauthorized: false,
          timeout: 4000
        },
        () => {
          try {
            const cert = socket.getPeerCertificate();
            socket.end();
            if (cert && cert.valid_to) {
              const expiryDate = new Date(cert.valid_to);
              const now = new Date();
              const msPerDay = 1000 * 60 * 60 * 24;
              const remainingDays = Math.floor((expiryDate.getTime() - now.getTime()) / msPerDay);
              resolve({
                valid: remainingDays > 0,
                remainingDays,
                validFrom: cert.valid_from,
                validTo: cert.valid_to,
                issuer: String(typeof cert.issuer === 'object' ? (cert.issuer.O || cert.issuer.CN) : cert.issuer),
                subject: String(typeof cert.subject === 'object' ? (cert.subject.CN || cert.subject.O) : cert.subject),
                fingerprint: cert.fingerprint256 || cert.fingerprint
              });
            } else {
              resolve(undefined);
            }
          } catch (e) {
            resolve(undefined);
          }
        }
      );
      socket.on('error', () => resolve(undefined));
      socket.on('timeout', () => {
        socket.destroy();
        resolve(undefined);
      });
    });
  }
}

