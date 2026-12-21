import { LAMPORTS_PER_SOL } from "@solana/web3.js";

export interface Logger {
  info(entry: Record<string, unknown>): void;
  warn(entry: Record<string, unknown>): void;
  error(entry: Record<string, unknown>): void;
}

export const jsonLogger: Logger = {
  info(entry) {
    console.log(JSON.stringify({ level: "info", timestamp: new Date().toISOString(), ...entry }));
  },
  warn(entry) {
    console.warn(JSON.stringify({ level: "warn", timestamp: new Date().toISOString(), ...entry }));
  },
  error(entry) {
    console.error(JSON.stringify({ level: "error", timestamp: new Date().toISOString(), ...entry }));
  },
};

export interface LowBalanceAlertPayload {
  event: "treasury_low_balance";
  treasuryPubkey: string;
  balanceLamports: number;
  balanceSol: number;
  thresholdLamports: number;
  thresholdSol: number;
  timestamp: string;
}

export type WebhookSender = (url: string, payload: LowBalanceAlertPayload) => Promise<void>;

export const defaultWebhookSender: WebhookSender = async (url, payload) => {
  const text = `[snatchers-faucet] Low treasury balance: ${payload.balanceSol.toFixed(4)} SOL (threshold ${payload.thresholdSol.toFixed(4)} SOL) for ${payload.treasuryPubkey}`;
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      content: text,
      text,
      ...payload,
    }),
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) {
    throw new Error(`Alert webhook responded with HTTP ${response.status}`);
  }
};

export interface LowBalanceMonitorOptions {
  thresholdLamports: number;
  webhookUrl: string | null;
  cooldownSec: number;
  logger?: Logger;
  webhookSender?: WebhookSender;
  now?: () => number;
}

export class LowBalanceAlertMonitor {
  private readonly thresholdLamports: number;
  private readonly webhookUrl: string | null;
  private readonly cooldownMs: number;
  private readonly logger: Logger;
  private readonly webhookSender: WebhookSender;
  private readonly now: () => number;
  private lastWebhookSentAtMs: number | null = null;
  private webhookInFlight = false;

  constructor(options: LowBalanceMonitorOptions) {
    this.thresholdLamports = options.thresholdLamports;
    this.webhookUrl = options.webhookUrl;
    this.cooldownMs = Math.max(0, options.cooldownSec) * 1_000;
    this.logger = options.logger ?? jsonLogger;
    this.webhookSender = options.webhookSender ?? defaultWebhookSender;
    this.now = options.now ?? (() => Date.now());
  }

  /**
   * Emits a structured warning log synchronously if balance is below threshold
   * and triggers the optional webhook in the background without blocking the request path.
   * Cooldown is recorded only after a webhook POST succeeds.
   */
  check(treasuryPubkey: string, balanceLamports: number): boolean {
    if (balanceLamports >= this.thresholdLamports) {
      return false;
    }

    const nowMs = this.now();
    const payload: LowBalanceAlertPayload = {
      event: "treasury_low_balance",
      treasuryPubkey,
      balanceLamports,
      balanceSol: balanceLamports / LAMPORTS_PER_SOL,
      thresholdLamports: this.thresholdLamports,
      thresholdSol: this.thresholdLamports / LAMPORTS_PER_SOL,
      timestamp: new Date(nowMs).toISOString(),
    };

    this.logger.warn({ ...payload });

    if (this.webhookUrl !== null && !this.webhookInFlight) {
      const withinCooldown =
        this.lastWebhookSentAtMs !== null && nowMs - this.lastWebhookSentAtMs < this.cooldownMs;
      if (!withinCooldown) {
        const url = this.webhookUrl;
        this.webhookInFlight = true;
        void this.webhookSender(url, payload)
          .then(() => {
            this.lastWebhookSentAtMs = this.now();
          })
          .catch((err) => {
            this.logger.error({
              event: "treasury_alert_webhook_failed",
              error: err instanceof Error ? err.message : String(err),
            });
          })
          .finally(() => {
            this.webhookInFlight = false;
          });
      }
    }

    return true;
  }
}
