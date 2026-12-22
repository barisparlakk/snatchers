import { ConnectionManager } from "sdk";
import { describeWatcherConfig, loadWatcherConfig } from "./config.js";
import { createHealthServer, WatcherMetrics } from "./health.js";
import { createJsonLogger, formatError } from "./logger.js";
import { RoomTracker } from "./roomTracker.js";
import { SupabaseWatcherStore } from "./store.js";

const SHUTDOWN_FORCE_EXIT_MS = 10_000;

async function main(): Promise<void> {
  const config = loadWatcherConfig(process.env);
  const logger = createJsonLogger([config.supabaseServiceRoleKey]);
  const metrics = new WatcherMetrics({ maxLagMs: config.maxLagMs });

  const connections = new ConnectionManager({
    l1RpcUrl: config.l1RpcUrl,
    l1WsUrl: config.l1WsUrl,
    erRpcUrl: config.erRpcUrl,
    erWsUrl: config.erWsUrl,
    commitment: "confirmed",
  });

  const store = new SupabaseWatcherStore(config.supabaseUrl, config.supabaseServiceRoleKey, {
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

  const server = createHealthServer({ metrics, logger });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, config.host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  logger.info({
    event: "watcher_server_started",
    ...describeWatcherConfig(config),
  });

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ event: "watcher_stopping", signal });
    metrics.markStopping();

    const forceTimer = setTimeout(() => {
      logger.error({ event: "watcher_shutdown_timeout", signal });
      process.exit(1);
    }, SHUTDOWN_FORCE_EXIT_MS);
    forceTimer.unref();

    void Promise.allSettled([
      tracker.stop(),
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
    ]).then(() => {
      clearTimeout(forceTimer);
      logger.info({ event: "watcher_stopped", signal });
      process.exit(0);
    });
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  await tracker.start();
}

main().catch((err) => {
  const logger = createJsonLogger([process.env.SUPABASE_SERVICE_ROLE_KEY ?? ""]);
  logger.error({
    event: "watcher_startup_failed",
    error: formatError(err, [process.env.SUPABASE_SERVICE_ROLE_KEY ?? ""]),
  });
  process.exit(1);
});
