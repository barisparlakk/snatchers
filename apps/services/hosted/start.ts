import type { RequestListener, Server, ServerResponse } from "node:http";
import { startFaucetServer } from "../faucet/start.js";
import { loadWatcherConfig } from "../watcher/config.js";
import { createJsonLogger, formatError, type Logger } from "../watcher/logger.js";
import { createWatcher, type Watcher } from "../watcher/start.js";
import { WatcherSupervisor } from "./watcherSupervisor.js";

export const WATCHER_HEALTH_PATH = "/watcher/healthz";

export interface HostedOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly logger?: Logger;
  readonly createWatcher?: () => Watcher;
  readonly watcherRetryBaseMs?: number;
}

export interface HostedServices {
  readonly server: Server;
  readonly supervisor: WatcherSupervisor;
  stop(): Promise<void>;
}

/** `PORT` is what hosts like Render set. Without it the faucet's own `FAUCET_PORT` applies. */
function parsePort(env: NodeJS.ProcessEnv): number | undefined {
  const raw = env.PORT?.trim();
  if (!raw) return undefined;
  const port = Number(raw);
  if (!/^\d+$/.test(raw) || port > 65_535) {
    throw new Error("Invalid PORT: expected a port between 0 and 65535");
  }
  return port;
}

/** Counts the requests that the faucet is working on. */
class FaucetLoad {
  private active = 0;

  readonly isBusy = (): boolean => this.active > 0;

  track(res: ServerResponse): void {
    this.active++;
    res.once("close", () => this.active--);
  }
}

/** Answers the watcher's health path. Every other request reaches the faucet untouched. */
function mountWatcherHealth(server: Server, supervisor: WatcherSupervisor, load: FaucetLoad): void {
  const faucetListeners = server.listeners("request") as RequestListener[];
  server.removeAllListeners("request");
  server.on("request", (req, res) => {
    if (req.url?.split("?", 1)[0] !== WATCHER_HEALTH_PATH) {
      load.track(res);
      for (const listener of faucetListeners) listener.call(server, req, res);
      return;
    }
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      res.statusCode = 405;
      res.end(JSON.stringify({ error: "method_not_allowed" }));
      return;
    }
    const health = supervisor.getHealth();
    res.statusCode = health.ok ? 200 : 503;
    res.end(JSON.stringify(health));
  });
}

/**
 * Runs the faucet and the room watcher in one process on one port. The faucet decides whether the
 * process starts at all. The watcher may fail, and is then retried in the background.
 */
export async function startHosted(options: HostedOptions = {}): Promise<HostedServices> {
  const env = options.env ?? process.env;
  const secrets = [
    env.SUPABASE_SERVICE_ROLE_KEY ?? "",
    env.WATCHER_FINISHER_SECRET_KEY?.trim() ?? "",
  ];
  const logger = options.logger ?? createJsonLogger(secrets);

  const server = await startFaucetServer(env, { port: parsePort(env) });
  const load = new FaucetLoad();
  const supervisor = new WatcherSupervisor({
    createWatcher:
      options.createWatcher ??
      (() => createWatcher(loadWatcherConfig(env), logger, { isBusy: load.isBusy })),
    logger,
    describeError: (err) => formatError(err, secrets),
    retryBaseMs: options.watcherRetryBaseMs,
  });
  mountWatcherHealth(server, supervisor, load);
  void supervisor.start();

  return {
    server,
    supervisor,
    async stop() {
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      await Promise.allSettled([supervisor.stop(), closed]);
    },
  };
}
