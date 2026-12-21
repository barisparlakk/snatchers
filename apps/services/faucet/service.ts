import { LAMPORTS_PER_SOL } from "@solana/web3.js";
import { LowBalanceAlertMonitor, jsonLogger, type Logger } from "./alerts.js";
import type { FaucetPolicyConfig } from "./config.js";
import { hashIp, parseCanonicalPubkey } from "./crypto.js";
import type { SolanaTransferClient } from "./solana.js";
import type { FaucetStore } from "./store.js";

export type FaucetRequestResult =
  | {
      status: 200;
      body: { signature: string; amountLamports: number };
    }
  | {
      status: 400;
      body: { error: "invalid_pubkey" };
    }
  | {
      status: 429;
      retryAfterSec: number;
      body: { error: "rate_limited"; retryAfterSec: number };
    }
  | {
      status: 503;
      body: { error: "unavailable" };
    };

export interface HealthResult {
  status: 200 | 503;
  body: {
    ok: boolean;
    treasuryPubkey: string;
    treasuryBalanceLamports: number | null;
    treasuryBalanceSol: number | null;
    lowBalance: boolean;
    lowBalanceThresholdLamports: number;
    amountLamports: number;
  };
}

export interface FaucetServiceDeps {
  config: FaucetPolicyConfig;
  store: FaucetStore;
  solana: SolanaTransferClient;
  alertMonitor?: LowBalanceAlertMonitor;
  logger?: Logger;
  now?: () => number;
}

class KeyedLock {
  private readonly tails = new Map<string, Promise<void>>();

  async acquire(key: string): Promise<() => void> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const nextTail = previous.then(() => current);
    this.tails.set(key, nextTail);

    await previous;

    return () => {
      release();
      if (this.tails.get(key) === nextTail) {
        this.tails.delete(key);
      }
    };
  }
}

function computeRetryAfterSec(
  timestampsMs: readonly number[],
  limit: number,
  windowMs: number,
  nowMs: number,
): number {
  if (timestampsMs.length < limit) {
    return 0;
  }
  const sorted = [...timestampsMs].sort((a, b) => a - b);
  const expiringIndex = sorted.length - limit;
  const expiringAtMs = (sorted[expiringIndex] ?? nowMs) + windowMs;
  return Math.max(1, Math.ceil((expiringAtMs - nowMs) / 1_000));
}

export class FaucetService {
  private readonly config: FaucetPolicyConfig;
  private readonly store: FaucetStore;
  private readonly solana: SolanaTransferClient;
  private readonly alertMonitor: LowBalanceAlertMonitor;
  private readonly logger: Logger;
  private readonly now: () => number;
  private readonly lock = new KeyedLock();

  constructor(deps: FaucetServiceDeps) {
    this.config = deps.config;
    this.store = deps.store;
    this.solana = deps.solana;
    this.logger = deps.logger ?? jsonLogger;
    this.now = deps.now ?? (() => Date.now());
    this.alertMonitor =
      deps.alertMonitor ??
      new LowBalanceAlertMonitor({
        thresholdLamports: deps.config.lowBalanceThresholdLamports,
        webhookUrl: deps.config.alertWebhookUrl,
        cooldownSec: deps.config.alertCooldownSec,
        logger: this.logger,
        now: this.now,
      });
  }

  async requestFaucet(input: { pubkey: unknown; clientIp: string }): Promise<FaucetRequestResult> {
    const parsedPubkey = parseCanonicalPubkey(input.pubkey);
    if (!parsedPubkey) {
      return { status: 400, body: { error: "invalid_pubkey" } };
    }

    const burnerPubkey = parsedPubkey.toBase58();
    const ipHash = hashIp(input.clientIp, this.config.ipHashSalt);
    const windowMs = this.config.rateLimitWindowSec * 1_000;

    let pendingId: number;
    let rateLimited: { retryAfterSec: number; reason: string } | null = null;

    // Acquire locks in a fixed order (ip first, then pubkey) to prevent deadlocks
    // while serializing concurrent bursts against the same IP or pubkey.
    const releaseIpLock = await this.lock.acquire(`ip:${ipHash}`);
    const releasePkLock = await this.lock.acquire(`pk:${burnerPubkey}`);

    try {
      const nowMs = this.now();
      const nowIso = new Date(nowMs).toISOString();
      const sinceIso = new Date(nowMs - windowMs).toISOString();

      let claims;
      try {
        claims = await this.store.getRecentActiveClaims({
          ipHash,
          burnerPubkey,
          sinceIso,
        });
      } catch (err) {
        this.logger.error({
          event: "faucet_store_query_failed",
          error: err instanceof Error ? err.message : String(err),
        });
        return { status: 503, body: { error: "unavailable" } };
      }

      const ipRetrySec = computeRetryAfterSec(
        claims.ipClaimTimestampsMs,
        this.config.ipLimit,
        windowMs,
        nowMs,
      );
      const pkRetrySec = computeRetryAfterSec(
        claims.pubkeyClaimTimestampsMs,
        this.config.pubkeyLimit,
        windowMs,
        nowMs,
      );

      if (ipRetrySec > 0 || pkRetrySec > 0) {
        const retryAfterSec = Math.max(ipRetrySec, pkRetrySec);
        const reason =
          ipRetrySec > 0 && pkRetrySec > 0
            ? "rate_limited_ip_and_pubkey"
            : ipRetrySec > 0
              ? "rate_limited_ip"
              : "rate_limited_pubkey";
        rateLimited = { retryAfterSec, reason };

        try {
          await this.store.insertRejected({
            burnerPubkey,
            amountLamports: this.config.amountLamports,
            ipHash,
            rejectReason: reason,
            createdAtIso: nowIso,
          });
        } catch (err) {
          this.logger.error({
            event: "faucet_store_reject_log_failed",
            error: err instanceof Error ? err.message : String(err),
          });
        }

        pendingId = -1;
      } else {
        try {
          pendingId = await this.store.insertPending({
            burnerPubkey,
            amountLamports: this.config.amountLamports,
            ipHash,
            createdAtIso: nowIso,
          });
        } catch (err) {
          this.logger.error({
            event: "faucet_store_reserve_failed",
            error: err instanceof Error ? err.message : String(err),
          });
          return { status: 503, body: { error: "unavailable" } };
        }
      }
    } finally {
      releasePkLock();
      releaseIpLock();
    }

    if (rateLimited !== null) {
      this.logger.info({
        event: "faucet_rate_limited",
        burnerPubkey,
        reason: rateLimited.reason,
        retryAfterSec: rateLimited.retryAfterSec,
      });
      return {
        status: 429,
        retryAfterSec: rateLimited.retryAfterSec,
        body: { error: "rate_limited", retryAfterSec: rateLimited.retryAfterSec },
      };
    }

    let preBalanceLamports: number;
    try {
      preBalanceLamports = await this.solana.getTreasuryBalanceLamports();
    } catch (err) {
      this.logger.error({
        event: "faucet_rpc_balance_failed",
        burnerPubkey,
        error: err instanceof Error ? err.message : String(err),
      });
      await this.safeMarkFailed(pendingId, "rpc_balance_error", null);
      return { status: 503, body: { error: "unavailable" } };
    }

    const minRequiredLamports = this.config.amountLamports + this.config.feeBufferLamports;
    if (preBalanceLamports < minRequiredLamports) {
      await this.alertMonitor.check(this.solana.treasuryPubkey, preBalanceLamports);
      await this.safeMarkFailed(pendingId, "insufficient_treasury_balance", preBalanceLamports);
      this.logger.warn({
        event: "faucet_treasury_empty",
        treasuryPubkey: this.solana.treasuryPubkey,
        balanceLamports: preBalanceLamports,
        requiredLamports: minRequiredLamports,
      });
      return { status: 503, body: { error: "unavailable" } };
    }

    let signature: string;
    try {
      signature = await this.solana.transferLamports(burnerPubkey, this.config.amountLamports);
    } catch (err) {
      this.logger.error({
        event: "faucet_transfer_failed",
        burnerPubkey,
        error: err instanceof Error ? err.message : String(err),
      });
      await this.safeMarkFailed(pendingId, "rpc_transfer_error", preBalanceLamports);
      return { status: 503, body: { error: "unavailable" } };
    }

    let postBalanceLamports = Math.max(0, preBalanceLamports - this.config.amountLamports);
    try {
      postBalanceLamports = await this.solana.getTreasuryBalanceLamports();
    } catch (err) {
      this.logger.warn({
        event: "faucet_post_balance_fetch_failed",
        error: err instanceof Error ? err.message : String(err),
      });
    }

    try {
      await this.store.markConfirmed({
        id: pendingId,
        txSignature: signature,
        treasuryBalanceLamports: postBalanceLamports,
      });
    } catch (err) {
      this.logger.error({
        event: "faucet_store_confirm_failed",
        burnerPubkey,
        signature,
        error: err instanceof Error ? err.message : String(err),
      });
    }

    await this.alertMonitor.check(this.solana.treasuryPubkey, postBalanceLamports);

    this.logger.info({
      event: "faucet_funded",
      burnerPubkey,
      amountLamports: this.config.amountLamports,
      signature,
      treasuryBalanceLamports: postBalanceLamports,
    });

    return {
      status: 200,
      body: {
        signature,
        amountLamports: this.config.amountLamports,
      },
    };
  }

  async getHealth(): Promise<HealthResult> {
    try {
      const balanceLamports = await this.solana.getTreasuryBalanceLamports();
      const minRequiredLamports = this.config.amountLamports + this.config.feeBufferLamports;
      const ok = balanceLamports >= minRequiredLamports;
      const lowBalance = balanceLamports < this.config.lowBalanceThresholdLamports;

      if (lowBalance) {
        await this.alertMonitor.check(this.solana.treasuryPubkey, balanceLamports);
      }

      return {
        status: ok ? 200 : 503,
        body: {
          ok,
          treasuryPubkey: this.solana.treasuryPubkey,
          treasuryBalanceLamports: balanceLamports,
          treasuryBalanceSol: balanceLamports / LAMPORTS_PER_SOL,
          lowBalance,
          lowBalanceThresholdLamports: this.config.lowBalanceThresholdLamports,
          amountLamports: this.config.amountLamports,
        },
      };
    } catch (err) {
      this.logger.error({
        event: "faucet_health_rpc_failed",
        error: err instanceof Error ? err.message : String(err),
      });
      return {
        status: 503,
        body: {
          ok: false,
          treasuryPubkey: this.solana.treasuryPubkey,
          treasuryBalanceLamports: null,
          treasuryBalanceSol: null,
          lowBalance: true,
          lowBalanceThresholdLamports: this.config.lowBalanceThresholdLamports,
          amountLamports: this.config.amountLamports,
        },
      };
    }
  }

  private async safeMarkFailed(
    id: number,
    rejectReason: string,
    treasuryBalanceLamports: number | null,
  ): Promise<void> {
    try {
      await this.store.markFailed({
        id,
        rejectReason,
        treasuryBalanceLamports,
      });
    } catch (err) {
      this.logger.error({
        event: "faucet_store_fail_update_failed",
        id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
