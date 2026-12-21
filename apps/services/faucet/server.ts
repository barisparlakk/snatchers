import { jsonLogger } from "./alerts.js";
import { loadConfig, loadTreasuryKeypair } from "./config.js";
import { createFaucetServer } from "./http.js";
import { FaucetService } from "./service.js";
import { Web3SolanaTransferClient } from "./solana.js";
import { SupabaseFaucetStore } from "./store.js";

async function main(): Promise<void> {
  const config = loadConfig(process.env);
  const treasury = await loadTreasuryKeypair(config.treasuryKeypairRaw);

  const store = new SupabaseFaucetStore(config.supabaseUrl, config.supabaseServiceRoleKey, {
    timeoutMs: config.storeTimeoutMs,
  });
  const solana = new Web3SolanaTransferClient(config.solanaRpcUrl, treasury, {
    rpcTimeoutMs: config.rpcTimeoutMs,
  });
  const service = new FaucetService({
    config,
    store,
    solana,
    logger: jsonLogger,
  });

  const server = createFaucetServer({
    service,
    corsOrigins: config.corsOrigins,
    clientIpSource: config.clientIpSource,
    logger: jsonLogger,
  });

  server.listen(config.port, config.host, () => {
    jsonLogger.info({
      event: "faucet_server_started",
      host: config.host,
      port: config.port,
      treasuryPubkey: solana.treasuryPubkey,
      amountLamports: config.amountLamports,
      rateLimitWindowSec: config.rateLimitWindowSec,
      ipLimit: config.ipLimit,
      pubkeyLimit: config.pubkeyLimit,
      globalLimit: config.globalLimit,
      lowBalanceThresholdLamports: config.lowBalanceThresholdLamports,
      corsOrigins: config.corsOrigins,
      clientIpSource: config.clientIpSource,
      webhookConfigured: config.alertWebhookUrl !== null,
    });
  });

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
