import * as https from 'https';
import { AlertNotification } from './types';

export class TelegramAlertService {
  private botToken?: string;
  private defaultChatId?: string;
  private botUsername: string = 'alertmanagerbsuirbot';
  private pollingActive: boolean = false;
  private lastUpdateId: number = 0;

  constructor(botToken?: string, defaultChatId?: string) {
    this.botToken = botToken;
    this.defaultChatId = defaultChatId;
  }

  public getBotUsername(): string {
    return this.botUsername;
  }

  public getBotUrl(): string {
    return `https://t.me/${this.botUsername}`;
  }

  public async sendDirectMessage(chatId: string, text: string): Promise<{ success: boolean; error?: string }> {
    if (!this.botToken) {
      console.log(`[Telegram Mock] Direct message to [${chatId}]:\n${text}`);
      return { success: true };
    }

    return new Promise((resolve) => {
      const payload = JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: 'Markdown'
      });

      const req = https.request(
        `https://api.telegram.org/bot${this.botToken}/sendMessage`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(payload)
          }
        },
        (res) => {
          let body = '';
          res.on('data', chunk => body += chunk);
          res.on('end', () => {
            if (res.statusCode === 200) {
              resolve({ success: true });
            } else {
              try {
                const parsed = JSON.parse(body);
                resolve({ success: false, error: parsed.description || `HTTP ${res.statusCode}` });
              } catch {
                resolve({ success: false, error: `HTTP ${res.statusCode}` });
              }
            }
          });
        }
      );

      req.on('error', (err) => {
        resolve({ success: false, error: err.message });
      });

      req.write(payload);
      req.end();
    });
  }

  public async sendTestAlert(targetChatId: string, userName?: string): Promise<{ success: boolean; error?: string }> {
    const text =
      `🛰 *UptimePulse Telemetry Alert Test*\n\n` +
      `Hello${userName ? ', ' + userName : ''}!\n` +
      `Telegram alert delivery channel verified successfully.\n\n` +
      `✅ Your UptimePulse account is linked to Chat ID: \`${targetChatId}\`\n` +
      `You will receive real-time incident downtime and service recovery alerts here.`;

    return this.sendDirectMessage(targetChatId, text);
  }

  public async sendAlert(notification: AlertNotification, targetChatIds?: string[]): Promise<boolean> {
    const formattedText = 
      `${notification.status === 'DOWN' ? '🔴 *CRITICAL INCIDENT ALERT*' : '🟢 *SERVICE RECOVERED*'}\n\n` +
      `*Resource:* ${notification.monitorName}\n` +
      `*Type:* ${notification.type}\n` +
      `*Status:* \`${notification.status}\`\n` +
      (notification.statusCode ? `*HTTP Code:* \`${notification.statusCode}\`\n` : '') +
      (notification.latencyMs ? `*Latency:* \`${notification.latencyMs} ms\`\n` : '') +
      `*Details:* ${notification.message}\n` +
      `*Timestamp:* \`${notification.timestamp.toISOString()}\``;

    console.log(`[ALERT DISPATCH] [${notification.status}] -> ${notification.monitorName}`);

    const recipients = (targetChatIds && targetChatIds.length > 0)
      ? targetChatIds
      : (this.defaultChatId ? [this.defaultChatId] : []);

    if (!this.botToken || recipients.length === 0) {
      console.log(`[Telegram Mock] Broadcast alert to ${recipients.length} recipients:\n${formattedText}\n`);
      return true;
    }

    const results = await Promise.all(
      recipients.map(chatId => this.sendDirectMessage(chatId, formattedText))
    );

    return results.some(r => r.success);
  }

  public startPolling(onLinkUser?: (userId: string, chatId: string) => Promise<boolean>): void {
    if (!this.botToken || this.pollingActive) return;
    this.pollingActive = true;
    console.log(`[Telegram Bot] Starting background update poller for @${this.botUsername}...`);

    const poll = () => {
      if (!this.pollingActive) return;

      const url = `https://api.telegram.org/bot${this.botToken}/getUpdates?offset=${this.lastUpdateId + 1}&timeout=5`;
      const req = https.get(url, (res) => {
        let data = '';
        res.on('data', chunk => data += chunk);
        res.on('end', async () => {
          try {
            if (res.statusCode === 200) {
              const json = JSON.parse(data);
              if (json.ok && Array.isArray(json.result)) {
                for (const update of json.result) {
                  this.lastUpdateId = Math.max(this.lastUpdateId, update.update_id);
                  const msg = update.message;
                  if (msg && msg.text && msg.chat && msg.chat.id) {
                    const chatId = String(msg.chat.id);
                    const text = msg.text.trim();
                    const firstName = msg.from?.first_name || 'Engineer';

                    if (text.startsWith('/start link_')) {
                      const userId = text.replace('/start link_', '').trim();
                      let linked = false;
                      if (onLinkUser) {
                        try {
                          linked = await onLinkUser(userId, chatId);
                        } catch (e) {}
                      }
                      if (linked) {
                        await this.sendDirectMessage(
                          chatId,
                          `🎉 *UptimePulse Account Linked!*\n\n` +
                          `Your Telegram Chat ID (\`${chatId}\`) has been saved to your profile.\n` +
                          `Critical incident alerts and recovery notifications will now be delivered to this chat.`
                        );
                      } else {
                        await this.sendDirectMessage(
                          chatId,
                          `⚠️ Failed to link account (user not found or session expired).\n` +
                          `Your Chat ID is \`${chatId}\` — you can enter it manually in your UptimePulse profile.`
                        );
                      }
                    } else if (text.startsWith('/start') || text.startsWith('/myid') || text.startsWith('/id')) {
                      await this.sendDirectMessage(
                        chatId,
                        `👋 *Hello, ${firstName}!*\n\n` +
                        `Your Telegram Chat ID: \`${chatId}\`\n\n` +
                        `📋 *How to configure monitoring alerts:*\n` +
                        `1. Copy your Chat ID above.\n` +
                        `2. Open your profile / Telegram settings in UptimePulse.\n` +
                        `3. Enter your Chat ID and click "Test Connection" & "Save".\n\n` +
                        `_The bot will dispatch instant alerts when your services go DOWN or recover!_`
                      );
                    }
                  }
                }
              }
            }
          } catch (e) {
            // Non-critical JSON parse error
          }
          setTimeout(poll, 1500);
        });
      });

      req.on('error', () => {
        setTimeout(poll, 5000);
      });
    };

    poll();
  }

  public getStatus() {
    return {
      configured: Boolean(this.botToken),
      botUsername: this.botUsername,
      botUrl: this.getBotUrl(),
      defaultChatId: this.defaultChatId
    };
  }
}

