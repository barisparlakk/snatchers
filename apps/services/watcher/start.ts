import { ConnectionManager } from "sdk";
import type { WatcherConfig } from "./config.js";
import { RoundFinisher, loadFinisherSigner } from "./finisher.js";
import { WatcherMetrics } from "./health.js";
import { formatError, type Logger } from "./logger.js";
import { RoomTracker } from "./roomTracker.js";
import { SupabaseWatcherStore, type WatcherStore } from "./store.js";

export interface Watcher {
  readonly metrics: WatcherMetrics;
  /** Resolves after the first pass over all rooms. */
  start(): Promise<void>;
  stop(): Promise<void>;
}

/** Connects a room tracker to the chain and to the database. Nothing runs before `start()`. */
export function createWatcher(
  config: WatcherConfig,
  logger: Logger,
  options: {
    readonly store?: WatcherStore;
    /** True while the process has something more urgent to do, so work that can wait waits. */
    readonly isBusy?: () => boolean;
  } = {},
): Watcher {
  const metrics = new WatcherMetrics({ maxLagMs: config.maxLagMs });

  const connect = () =>
    new ConnectionManager({
      l1RpcUrl: config.l1RpcUrl,
      l1WsUrl: config.l1WsUrl,
      erRpcUrl: config.erRpcUrl,
      erWsUrl: config.erWsUrl,
      commitment: "confirmed",
    });

  const store =
    options.store ??
    new SupabaseWatcherStore(config.supabaseUrl, config.supabaseServiceRoleKey, {
      timeoutMs: config.storeTimeoutMs,
      maxRetries: config.storeMaxRetries,
      retryBaseMs: config.storeRetryBaseMs,
      logger,
    });

  const tracker = new RoomTracker({
    connections: connect(),
    store,
    metrics,
    logger,
    programId: config.programId,
    discoveryPollMs: config.discoveryPollMs,
    settlePollMs: config.settlePollMs,
    erPollMs: config.erPollMs,
    resyncIntervalMs: config.resyncIntervalMs,
    maxRoomsPerCycle: config.maxRoomsPerCycle,
    isBusy: options.isBusy,
  });

  let finisher: RoundFinisher | null = null;
  let stopped = false;

  /** Finishing rounds is an extra: without a usable key the watcher runs as if there was none. */
  const createFinisher = async (rawKey: string): Promise<RoundFinisher | null> => {
    try {
      const signer = await loadFinisherSigner(rawKey);
      metrics.setFinisherEnabled(true);
      logger.info({
        event: "watcher_finisher_enabled",
        payer: signer.publicKey.toBase58(),
        graceMs: config.finishGraceMs,
      });
      return new RoundFinisher({
        connections: connect(),
        signer,
        getUnfinishedRounds: () => tracker.getUnfinishedRounds(),
        programId: config.programId,
        graceMs: config.finishGraceMs,
        logger,
        metrics,
      });
    } catch (err) {
      logger.error({ event: "watcher_finisher_disabled", error: formatError(err) });
      return null;
    }
  };

  return {
    metrics,
    async start() {
      metrics.startEventLoopMonitor();
      if (config.finisherSecretKey !== null) finisher = await createFinisher(config.finisherSecretKey);
      if (stopped) return;
      // The first pass over all rooms can take minutes. The finisher sees each room as it is found.
      finisher?.start();
      await tracker.start();
    },
    async stop() {
      stopped = true;
      await Promise.all([finisher?.stop(), tracker.stop()]);
      metrics.stopEventLoopMonitor();
    },
  };
}
