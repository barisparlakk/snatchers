import { createJsonLogger, formatError } from "../watcher/logger.js";
import { startHosted } from "./start.js";

const SHUTDOWN_FORCE_EXIT_MS = 10_000;

const secrets = [
  process.env.SUPABASE_SERVICE_ROLE_KEY ?? "",
  process.env.WATCHER_FINISHER_SECRET_KEY?.trim() ?? "",
];
const logger = createJsonLogger(secrets);

async function main(): Promise<void> {
  // A forgotten promise in the watcher must not take the faucet down.
  process.on("unhandledRejection", (reason) => {
    logger.error({ event: "hosted_unhandled_rejection", error: formatError(reason, secrets) });
  });

  const services = await startHosted({ logger });

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ event: "hosted_stopping", signal });
    setTimeout(() => {
      logger.error({ event: "hosted_shutdown_timeout", signal });
      process.exit(1);
    }, SHUTDOWN_FORCE_EXIT_MS).unref();
    void services.stop().then(() => {
      logger.info({ event: "hosted_stopped", signal });
      process.exit(0);
    });
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((err) => {
  logger.error({ event: "hosted_startup_failed", error: formatError(err, secrets) });
  process.exit(1);
});
