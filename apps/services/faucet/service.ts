import { LAMPORTS_PER_SOL } from "@solana/web3.js";
import { LowBalanceAlertMonitor, jsonLogger, type Logger } from "./alerts.js";
import { DEFAULT_HEALTH_ERROR_CACHE_TTL_MS, type FaucetPolicyConfig } from "./config.js";
import { hashIp, parseCanonicalPubkey } from "./crypto.js";
import type { PreparedTransfer, SolanaTransferClient } from "./solana.js";
import type { FaucetStore } from "./store.js";

const MAX_CACHE_ENTRIES = 10_000;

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

export class LockQueueFullError extends Error {
  constructor(key: string) {
    super(`Lock queue capacity exceeded for ${key}`);
  }
}

export interface KeyedLockAcquireOptions {
  enforcePerKeyCap?: boolean;
  countTowardTotal?: boolean;
}

export class KeyedLock {
  private readonly tails = new Map<string, Promise<void>>();
  private readonly keyCounts = new Map<string, number>();
  private totalCount = 0;
  private readonly maxQueuePerKey: number;
  private readonly maxTotalQueue: number;

  constructor(options: { maxQueuePerKey: number; maxTotalQueue: number }) {
    this.maxQueuePerKey = options.maxQueuePerKey;
    this.maxTotalQueue = options.maxTotalQueue;
  }

  async acquire(key: string, options: KeyedLockAcquireOptions = {}): Promise<() => void> {
    const enforcePerKeyCap = options.enforcePerKeyCap ?? true;
    const countTowardTotal = options.countTowardTotal ?? true;
    const currentKeyCount = this.keyCounts.get(key) ?? 0;

    if (
      (enforcePerKeyCap && currentKeyCount >= this.maxQueuePerKey) ||
      (countTowardTotal && this.totalCount >= this.maxTotalQueue) ||
      (!enforcePerKeyCap && currentKeyCount >= this.maxTotalQueue)
    ) {
      throw new LockQueueFullError(key);
    }

    this.keyCounts.set(key, currentKeyCount + 1);
    if (countTowardTotal) {
      this.totalCount += 1;
    }

    const previous = this.tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const nextTail = previous.then(() => current);
    this.tails.set(key, nextTail);

    await previous;

    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      release();
      if (countTowardTotal) {
        this.totalCount = Math.max(0, this.totalCount - 1);
      }
      const nextCount = (this.keyCounts.get(key) ?? 1) - 1;
      if (nextCount <= 0) {
        this.keyCounts.delete(key);
      } else {
        this.keyCounts.set(key, nextCount);
      }
      if (this.tails.get(key) === nextTail) {
        this.tails.delete(key);
      }
    };
  }
}

interface TokenBucketState {
  tokens: number;
  lastRefillMs: number;
}

class InMemoryIpTokenBucket {
  private readonly buckets = new Map<string, TokenBucketState>();
  private readonly capacity: number;
  private readonly refillPerMs: number;

  constructor(capacity: number, refillPerSec: number) {
    this.capacity = Math.max(1, capacity);
    this.refillPerMs = Math.max(refillPerSec, 1 / 86_400) / 1_000;
  }

  consume(ipHash: string, nowMs: number): { allowed: true } | { allowed: false; retryAfterSec: number } {
    let state = this.buckets.get(ipHash);
    if (!state) {
      if (this.buckets.size >= MAX_CACHE_ENTRIES) {
        const oldestKey = this.buckets.keys().next().value;
        if (oldestKey !== undefined) {
          this.buckets.delete(oldestKey);
        }
      }
      state = { tokens: this.capacity, lastRefillMs: nowMs };
      this.buckets.set(ipHash, state);
    } else {
      const elapsedMs = Math.max(0, nowMs - state.lastRefillMs);
      state.tokens = Math.min(this.capacity, state.tokens + elapsedMs * this.refillPerMs);
      state.lastRefillMs = nowMs;
      // Refresh LRU insertion order
      this.buckets.delete(ipHash);
      this.buckets.set(ipHash, state);
    }

    if (state.tokens >= 1) {
      state.tokens -= 1;
      return { allowed: true };
    }

    const deficit = 1 - state.tokens;
    const retryAfterSec = Math.max(1, Math.ceil(deficit / (this.refillPerMs * 1_000)));
    return { allowed: false, retryAfterSec };
  }
}

function setBoundedMapEntry(map: Map<string, number>, key: string, value: number): void {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) {
      map.delete(oldestKey);
    }
  }
  map.set(key, value);
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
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
  private readonly lock: KeyedLock;
  private readonly ipTokenBucket: InMemoryIpTokenBucket;
  private readonly rateLimitCache = new Map<string, number>();
  private readonly rejectedLogWindow = new Map<string, number>();
  private cachedHealth:
    | { ok: true; balanceLamports: number; fetchedAtMs: number }
    | { ok: false; fetchedAtMs: number }
    | null = null;
  private healthFetchInFlight: Promise<
    { ok: true; balanceLamports: number } | { ok: false }
  > | null = null;

  constructor(deps: FaucetServiceDeps) {
    this.config = deps.config;
    this.store = deps.store;
    this.solana = deps.solana;
    this.logger = deps.logger ?? jsonLogger;
    this.now = deps.now ?? (() => Date.now());
    this.lock = new KeyedLock({
      maxQueuePerKey: deps.config.lockMaxQueuePerKey,
      maxTotalQueue: deps.config.lockMaxTotalQueue,
    });
    const bucketCapacity =
      deps.config.ipTokenBucketCapacity ?? Math.max(deps.config.ipLimit * 2, 10);
    const refillPerSec = Math.max(deps.config.ipLimit, 1) / deps.config.rateLimitWindowSec;
    this.ipTokenBucket = new InMemoryIpTokenBucket(bucketCapacity, refillPerSec);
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

  private getMinRequiredTreasuryLamports(): number {
    return (
      this.config.amountLamports +
      this.config.feeBufferLamports +
      this.config.rentExemptMinLamports
    );
  }

  private checkCachedRateLimit(ipHash: string, burnerPubkey: string, nowMs: number): number {
    const keys = [`ip:${ipHash}`, `pk:${burnerPubkey}`, "global"];
    let maxRetrySec = 0;
    for (const key of keys) {
      const blockedUntilMs = this.rateLimitCache.get(key);
      if (blockedUntilMs === undefined) {
        continue;
      }
      if (blockedUntilMs <= nowMs) {
        this.rateLimitCache.delete(key);
        continue;
      }
      const retrySec = Math.max(1, Math.ceil((blockedUntilMs - nowMs) / 1_000));
      if (retrySec > maxRetrySec) {
        maxRetrySec = retrySec;
      }
    }
    return maxRetrySec;
  }

  private shouldWriteRejectedRow(logKey: string, nowMs: number, windowMs: number): boolean {
    const loggedUntilMs = this.rejectedLogWindow.get(logKey);
    if (loggedUntilMs !== undefined && loggedUntilMs > nowMs) {
      return false;
    }
    setBoundedMapEntry(this.rejectedLogWindow, logKey, nowMs + windowMs);
    return true;
  }

  async requestFaucet(input: { pubkey: unknown; clientIp: string }): Promise<FaucetRequestResult> {
    const parsedPubkey = parseCanonicalPubkey(input.pubkey);
    if (!parsedPubkey) {
      return { status: 400, body: { error: "invalid_pubkey" } };
    }

    const burnerPubkey = parsedPubkey.toBase58();
    const ipHash = hashIp(input.clientIp, this.config.ipHashSalt);
    const windowMs = this.config.rateLimitWindowSec * 1_000;
    const preCheckNowMs = this.now();

    // Fast in-memory shields before touching locks or Supabase.
    const cachedRetrySec = this.checkCachedRateLimit(ipHash, burnerPubkey, preCheckNowMs);
    if (cachedRetrySec > 0) {
      return {
        status: 429,
        retryAfterSec: cachedRetrySec,
        body: { error: "rate_limited", retryAfterSec: cachedRetrySec },
      };
    }

    const bucketResult = this.ipTokenBucket.consume(ipHash, preCheckNowMs);
    if (!bucketResult.allowed) {
      return {
        status: 429,
        retryAfterSec: bucketResult.retryAfterSec,
        body: { error: "rate_limited", retryAfterSec: bucketResult.retryAfterSec },
      };
    }

    let pendingId: number;
    let rateLimited: { retryAfterSec: number; reason: string } | null = null;

    // Acquire locks in a fixed global order (ip -> pk -> global) to avoid deadlocks
    // while shedding single-IP floods at the per-IP queue cap. The shared "global" lock
    // is exempt from lockMaxQueuePerKey and bounded only by lockMaxTotalQueue.
    let releaseIpLock: (() => void) | undefined;
    let releasePkLock: (() => void) | undefined;
    let releaseGlobalLock: (() => void) | undefined;
    try {
      releaseIpLock = await this.lock.acquire(`ip:${ipHash}`, {
        enforcePerKeyCap: true,
        countTowardTotal: true,
      });
      releasePkLock = await this.lock.acquire(`pk:${burnerPubkey}`, {
        enforcePerKeyCap: true,
        countTowardTotal: false,
      });
      releaseGlobalLock = await this.lock.acquire("global", {
        enforcePerKeyCap: false,
        countTowardTotal: false,
      });
    } catch (err) {
      releaseGlobalLock?.();
      releasePkLock?.();
      releaseIpLock?.();
      if (err instanceof LockQueueFullError) {
        this.logger.warn({
          event: "faucet_lock_queue_full",
          burnerPubkey,
        });
        return { status: 503, body: { error: "unavailable" } };
      }
      throw err;
    }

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
          ipLimit: this.config.ipLimit,
          pubkeyLimit: this.config.pubkeyLimit,
          globalLimit: this.config.globalLimit,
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
      const globalRetrySec = computeRetryAfterSec(
        claims.globalClaimTimestampsMs,
        this.config.globalLimit,
        windowMs,
        nowMs,
      );

      if (ipRetrySec > 0) {
        setBoundedMapEntry(this.rateLimitCache, `ip:${ipHash}`, nowMs + ipRetrySec * 1_000);
      }
      if (pkRetrySec > 0) {
        setBoundedMapEntry(this.rateLimitCache, `pk:${burnerPubkey}`, nowMs + pkRetrySec * 1_000);
      }
      if (globalRetrySec > 0) {
        setBoundedMapEntry(this.rateLimitCache, "global", nowMs + globalRetrySec * 1_000);
      }

      if (ipRetrySec > 0 || pkRetrySec > 0 || globalRetrySec > 0) {
        const retryAfterSec = Math.max(ipRetrySec, pkRetrySec, globalRetrySec);
        let reason: string;
        let logKey: string;
        if (globalRetrySec >= ipRetrySec && globalRetrySec >= pkRetrySec && globalRetrySec > 0) {
          reason = "rate_limited_global";
          logKey = "global";
        } else if (ipRetrySec > 0 && pkRetrySec > 0) {
          reason = "rate_limited_ip_and_pubkey";
          logKey = `ip:${ipHash}`;
        } else if (ipRetrySec > 0) {
          reason = "rate_limited_ip";
          logKey = `ip:${ipHash}`;
        } else {
          reason = "rate_limited_pubkey";
          logKey = `pk:${burnerPubkey}`;
        }

        rateLimited = { retryAfterSec, reason };

        if (this.shouldWriteRejectedRow(logKey, nowMs, windowMs)) {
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
      releaseGlobalLock();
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
      preBalanceLamports = await withTimeout(
        this.solana.getTreasuryBalanceLamports(),
        this.config.rpcTimeoutMs,
        "getTreasuryBalanceLamports",
      );
      this.cachedHealth = { ok: true, balanceLamports: preBalanceLamports, fetchedAtMs: this.now() };
    } catch (err) {
      this.logger.error({
        event: "faucet_rpc_balance_failed",
        burnerPubkey,
        error: err instanceof Error ? err.message : String(err),
      });
      await this.safeMarkFailed(pendingId, "rpc_balance_error", null);
      return { status: 503, body: { error: "unavailable" } };
    }

    const minRequiredLamports = this.getMinRequiredTreasuryLamports();
    if (preBalanceLamports < minRequiredLamports) {
      this.alertMonitor.check(this.solana.treasuryPubkey, preBalanceLamports);
      await this.safeMarkFailed(pendingId, "insufficient_treasury_balance", preBalanceLamports);
      this.logger.warn({
        event: "faucet_treasury_empty",
        treasuryPubkey: this.solana.treasuryPubkey,
        balanceLamports: preBalanceLamports,
        requiredLamports: minRequiredLamports,
      });
      return { status: 503, body: { error: "unavailable" } };
    }

    let prepared: PreparedTransfer;
    try {
      prepared = await withTimeout(
        this.solana.prepareTransfer(burnerPubkey, this.config.amountLamports),
        this.config.rpcTimeoutMs,
        "prepareTransfer",
      );
    } catch (err) {
      this.logger.error({
        event: "faucet_prepare_transfer_failed",
        burnerPubkey,
        error: err instanceof Error ? err.message : String(err),
      });
      // Nothing was broadcast; free quota so transient devnet blockhash/RPC blips do not lock out guests.
      await this.safeMarkFailed(pendingId, "rpc_prepare_error", preBalanceLamports);
      return { status: 503, body: { error: "unavailable" } };
    }

    try {
      await this.store.attachPendingSignature({
        id: pendingId,
        txSignature: prepared.signature,
      });
    } catch (err) {
      this.logger.error({
        event: "faucet_attach_signature_failed",
        burnerPubkey,
        error: err instanceof Error ? err.message : String(err),
      });
      // Aborted before broadcast; free quota.
      await this.safeMarkFailed(pendingId, "rpc_prepare_error", preBalanceLamports);
      return { status: 503, body: { error: "unavailable" } };
    }

    let signature: string;
    try {
      // sendSignedTransfer performs both sendRawTransaction and confirmTransaction,
      // so give the outer guard 2x rpcTimeoutMs.
      signature = await withTimeout(
        this.solana.sendSignedTransfer(prepared),
        this.config.rpcTimeoutMs * 2,
        "sendSignedTransfer",
      );
    } catch (err) {
      this.logger.error({
        event: "faucet_transfer_failed",
        burnerPubkey,
        signature: prepared.signature,
        error: err instanceof Error ? err.message : String(err),
      });

      let onchainState: "confirmed" | "failed" | "unknown" = "unknown";
      try {
        onchainState = await withTimeout(
          this.solana.getSignatureStatus(prepared.signature),
          this.config.rpcTimeoutMs,
          "getSignatureStatus",
        );
      } catch (statusErr) {
        this.logger.warn({
          event: "faucet_signature_status_check_failed",
          signature: prepared.signature,
          error: statusErr instanceof Error ? statusErr.message : String(statusErr),
        });
      }

      if (onchainState === "confirmed") {
        signature = prepared.signature;
      } else if (onchainState === "failed") {
        // Confirmed onchain with an error (no lamports moved) -> safe to free quota.
        await this.safeMarkFailed(pendingId, "rpc_tx_failed", preBalanceLamports);
        return { status: 503, body: { error: "unavailable" } };
      } else {
        // Status is unknown (transaction may still land) -> keep counting toward quota.
        await this.safeMarkFailed(pendingId, "rpc_transfer_error", preBalanceLamports);
        return { status: 503, body: { error: "unavailable" } };
      }
    }

    let postBalanceLamports = Math.max(0, preBalanceLamports - this.config.amountLamports);
    try {
      postBalanceLamports = await withTimeout(
        this.solana.getTreasuryBalanceLamports(),
        this.config.rpcTimeoutMs,
        "getTreasuryBalanceLamports",
      );
    } catch (err) {
      this.logger.warn({
        event: "faucet_post_balance_fetch_failed",
        error: err instanceof Error ? err.message : String(err),
      });
    }
    this.cachedHealth = { ok: true, balanceLamports: postBalanceLamports, fetchedAtMs: this.now() };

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

    // Non-blocking: logs immediately and dispatches optional webhook off the request path.
    this.alertMonitor.check(this.solana.treasuryPubkey, postBalanceLamports);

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

  private buildHealthResult(balanceLamports: number | null): HealthResult {
    if (balanceLamports === null) {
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

    const minRequiredLamports = this.getMinRequiredTreasuryLamports();
    const ok = balanceLamports >= minRequiredLamports;
    const lowBalance = balanceLamports < this.config.lowBalanceThresholdLamports;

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
  }

  async getHealth(): Promise<HealthResult> {
    const nowMs = this.now();
    const errorCacheTtlMs =
      this.config.healthErrorCacheTtlMs ?? DEFAULT_HEALTH_ERROR_CACHE_TTL_MS;

    if (this.cachedHealth !== null) {
      const ttlMs = this.cachedHealth.ok ? this.config.healthCacheTtlMs : errorCacheTtlMs;
      if (ttlMs > 0 && nowMs - this.cachedHealth.fetchedAtMs < ttlMs) {
        return this.buildHealthResult(
          this.cachedHealth.ok ? this.cachedHealth.balanceLamports : null,
        );
      }
    }

    // Deduplicate concurrent /health requests onto a single in-flight RPC fetch.
    if (this.healthFetchInFlight === null) {
      this.healthFetchInFlight = withTimeout(
        this.solana.getTreasuryBalanceLamports(),
        this.config.rpcTimeoutMs,
        "getTreasuryBalanceLamports",
      )
        .then((balanceLamports) => {
          this.cachedHealth = { ok: true, balanceLamports, fetchedAtMs: this.now() };
          if (balanceLamports < this.config.lowBalanceThresholdLamports) {
            this.alertMonitor.check(this.solana.treasuryPubkey, balanceLamports);
          }
          return { ok: true as const, balanceLamports };
        })
        .catch((err) => {
          this.logger.error({
            event: "faucet_health_rpc_failed",
            error: err instanceof Error ? err.message : String(err),
          });
          this.cachedHealth = { ok: false, fetchedAtMs: this.now() };
          return { ok: false as const };
        })
        .finally(() => {
          this.healthFetchInFlight = null;
        });
    }

    const result = await this.healthFetchInFlight;
    return this.buildHealthResult(result.ok ? result.balanceLamports : null);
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
