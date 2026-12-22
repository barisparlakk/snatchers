import type { Watcher } from "../watcher/start.js";
import type { WatcherHealthSnapshot } from "../watcher/health.js";
import type { Logger } from "../watcher/logger.js";

export const DEFAULT_WATCHER_RETRY_BASE_MS = 5_000;
export const DEFAULT_WATCHER_RETRY_MAX_MS = 5 * 60_000;

/** Health of a watcher that is not running. The reason is only in the log, never in public. */
export interface WatcherDownHealth {
  readonly ok: false;
  readonly status: "not_started" | "stopping";
  readonly failedStarts: number;
  readonly nextRetryAt: string | null;
}

export interface WatcherSupervisorOptions {
  /** Builds the watcher. It throws when the config is missing or wrong. */
  readonly createWatcher: () => Watcher;
  readonly logger: Logger;
  /** Turns an error into text without secrets. */
  readonly describeError: (err: unknown) => string;
  readonly retryBaseMs?: number;
  readonly retryMaxMs?: number;
}

/** Keeps the watcher running beside the faucet. Whatever goes wrong here stays here. */
export class WatcherSupervisor {
  private readonly options: WatcherSupervisorOptions;
  private readonly retryBaseMs: number;
  private readonly retryMaxMs: number;
  private watcher: Watcher | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private nextRetryAt: string | null = null;
  private failedStarts = 0;
  private stopping = false;

  constructor(options: WatcherSupervisorOptions) {
    this.options = options;
    this.retryBaseMs = options.retryBaseMs ?? DEFAULT_WATCHER_RETRY_BASE_MS;
    this.retryMaxMs = options.retryMaxMs ?? DEFAULT_WATCHER_RETRY_MAX_MS;
  }

  /** Never throws. A failed start is logged and tried again with backoff. */
  async start(): Promise<void> {
    if (this.stopping) return;
    this.nextRetryAt = null;
    try {
      this.watcher = this.options.createWatcher();
      await this.watcher.start();
      if (this.stopping) return;
      this.failedStarts = 0;
      this.options.logger.info({ event: "hosted_watcher_started" });
    } catch (err) {
      const failed = this.watcher;
      this.watcher = null;
      await failed?.stop().catch(() => undefined);
      if (this.stopping) return;

      this.failedStarts += 1;
      const delayMs = Math.min(this.retryMaxMs, this.retryBaseMs * 2 ** (this.failedStarts - 1));
      this.nextRetryAt = new Date(Date.now() + delayMs).toISOString();
      this.options.logger.error({
        event: "hosted_watcher_start_failed",
        failedStarts: this.failedStarts,
        retryInMs: delayMs,
        error: this.options.describeError(err),
      });
      this.retryTimer = setTimeout(() => void this.start(), delayMs);
    }
  }

  getHealth(): WatcherHealthSnapshot | WatcherDownHealth {
    if (this.watcher) return this.watcher.metrics.getSnapshot();
    return {
      ok: false,
      status: this.stopping ? "stopping" : "not_started",
      failedStarts: this.failedStarts,
      nextRetryAt: this.nextRetryAt,
    };
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.nextRetryAt = null;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    await this.watcher?.stop();
  }
}
