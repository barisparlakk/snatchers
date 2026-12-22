import type { Server } from "node:http";
import { jsonLogger } from "./alerts.js";
import { loadConfig, loadTreasuryKeypair } from "./config.js";
import { createFaucetServer } from "./http.js";
import { FaucetService } from "./service.js";
import { Web3SolanaTransferClient } from "./solana.js";
import { SupabaseFaucetStore } from "./store.js";

/** Loads the config, starts listening and logs it. `port` overrides `FAUCET_PORT`. */
export async function startFaucetServer(
  env: NodeJS.ProcessEnv = process.env,
  options: { port?: number } = {},
): Promise<Server> {
  const config = loadConfig(env);
  const port = options.port ?? config.port;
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

  server.listen(port, config.host, () => {
    jsonLogger.info({
      event: "faucet_server_started",
      host: config.host,
      port,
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

  return server;
}
