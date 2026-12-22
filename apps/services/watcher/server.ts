import { describeWatcherConfig, loadWatcherConfig } from "./config.js";
import { createHealthServer } from "./health.js";
import { createJsonLogger, formatError } from "./logger.js";
import { createWatcher } from "./start.js";

const SHUTDOWN_FORCE_EXIT_MS = 10_000;

async function main(): Promise<void> {
  const config = loadWatcherConfig(process.env);
  const logger = createJsonLogger([
    config.supabaseServiceRoleKey,
    config.finisherSecretKey ?? "",
  ]);
  const watcher = createWatcher(config, logger);
  const { metrics } = watcher;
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
      watcher.stop(),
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

  await watcher.start();
}

main().catch((err) => {
  const logger = createJsonLogger([process.env.SUPABASE_SERVICE_ROLE_KEY ?? ""]);
  logger.error({
    event: "watcher_startup_failed",
    error: formatError(err, [process.env.SUPABASE_SERVICE_ROLE_KEY ?? ""]),
  });
  process.exit(1);
});
