import { jsonLogger } from "./alerts.js";
import { startFaucetServer } from "./start.js";

async function main(): Promise<void> {
  const server = await startFaucetServer(process.env);

  const shutdown = (signal: string): void => {
    jsonLogger.info({ event: "faucet_server_stopping", signal });
    server.close(() => {
      process.exit(0);
    });
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((err) => {
  jsonLogger.error({
    event: "faucet_server_startup_failed",
    error: err instanceof Error ? err.message : String(err),
  });
  process.exit(1);
});
