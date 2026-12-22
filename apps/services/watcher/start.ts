import { ConnectionManager } from "sdk";
import type { WatcherConfig } from "./config.js";
import { WatcherMetrics } from "./health.js";
import type { Logger } from "./logger.js";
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
  options: { store?: WatcherStore } = {},
): Watcher {
  const metrics = new WatcherMetrics({ maxLagMs: config.maxLagMs });

  const connections = new ConnectionManager({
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
    connections,
    store,
    metrics,
    logger,
    programId: config.programId,
    discoveryPollMs: config.discoveryPollMs,
    settlePollMs: config.settlePollMs,
    resyncIntervalMs: config.resyncIntervalMs,
    maxRoomsPerCycle: config.maxRoomsPerCycle,
  });

  return { metrics, start: () => tracker.start(), stop: () => tracker.stop() };
}
