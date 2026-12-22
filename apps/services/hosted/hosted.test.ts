import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Keypair } from "@solana/web3.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startFaucetServer } from "../faucet/start.js";
import { WatcherMetrics } from "../watcher/health.js";
import type { Watcher } from "../watcher/start.js";
import { startHosted, WATCHER_HEALTH_PATH, type HostedOptions, type HostedServices } from "./start.js";

const SERVICE_ROLE_KEY = "test-service-role-key";
const cleanups: (() => Promise<void>)[] = [];

async function baseUrl(server: Server): Promise<string> {
  if (!server.listening) await new Promise((resolve) => server.once("listening", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const close = (server: Server): Promise<void> =>
  new Promise((resolve) => server.close(() => resolve()));

/** Answers every JSON-RPC call like `getBalance` on a funded treasury. */
async function startRpcStub(): Promise<string> {
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      // The watcher also tries to open a WebSocket here.
      if (raw === "") return void res.writeHead(404).end();
      const { id } = JSON.parse(raw) as { id: unknown };
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({ jsonrpc: "2.0", id, result: { context: { slot: 1 }, value: 5_000_000_000 } }),
      );
    });
  }).listen(0, "127.0.0.1");
  cleanups.push(() => close(server));
  return baseUrl(server);
}

async function faucetEnv(): Promise<NodeJS.ProcessEnv> {
  return {
    NODE_ENV: "test",
    PORT: "0",
    FAUCET_HOST: "127.0.0.1",
    SOLANA_RPC_URL: await startRpcStub(),
    SUPABASE_URL: "http://127.0.0.1:9",
    SUPABASE_SERVICE_ROLE_KEY: SERVICE_ROLE_KEY,
    TREASURY_KEYPAIR: JSON.stringify(Array.from((await Keypair.generate()).secretKey)),
    FAUCET_IP_HASH_SALT: "test-salt",
  };
}

function makeLogger() {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function makeWatcher(overrides: Partial<Watcher> = {}) {
  const metrics = new WatcherMetrics();
  return {
    metrics,
    start: vi.fn(async () => metrics.recordChainRead()),
    stop: vi.fn(async () => metrics.markStopping()),
    ...overrides,
  };
}

async function start(options: HostedOptions): Promise<{ services: HostedServices; url: string }> {
  const services = await startHosted({ logger: makeLogger(), ...options });
  cleanups.push(() => services.stop());
  return { services, url: await baseUrl(services.server) };
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.restoreAllMocks();
});

describe("hosted faucet and watcher", () => {
  it("answers /health exactly like the faucet on its own", async () => {
    const env = await faucetEnv();
    const alone = await startFaucetServer(env, { port: 0 });
    cleanups.push(() => close(alone));
    const { url } = await start({ env, createWatcher: () => makeWatcher() });

    const expected = await fetch(`${await baseUrl(alone)}/health`);
    const actual = await fetch(`${url}/health`);

    expect(actual.status).toBe(200);
    expect(actual.status).toBe(expected.status);
    expect(await actual.text()).toBe(await expected.text());
    expect(actual.headers.get("content-type")).toBe(expected.headers.get("content-type"));
  });

  it("serves the watcher's own health on its path and leaves other paths to the faucet", async () => {
    const { url } = await start({ env: await faucetEnv(), createWatcher: () => makeWatcher() });

    const health = await fetch(`${url}${WATCHER_HEALTH_PATH}?from=cron`);
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ ok: true, status: "ok", counters: { chainReads: 1 } });

    expect((await fetch(`${url}${WATCHER_HEALTH_PATH}`, { method: "POST" })).status).toBe(405);
    expect((await fetch(`${url}/healthz`)).status).toBe(404);
  });

  it("keeps the faucet up while the watcher's config is missing", async () => {
    const logger = makeLogger();
    const env = { ...(await faucetEnv()), WATCHER_PORT: "not-a-port" };
    const { url } = await start({ env, logger });

    expect((await fetch(`${url}/health`)).status).toBe(200);
    const res = await fetch(`${url}${WATCHER_HEALTH_PATH}`);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      ok: false,
      status: "not_started",
      failedStarts: 1,
      nextRetryAt: expect.any(String),
    });
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "hosted_watcher_start_failed",
        error: expect.stringContaining("WATCHER_PORT"),
      }),
    );
  });

  describe("with the real watcher", () => {
    async function startWithFinisherKey(finisherKey: string | undefined) {
      const logger = makeLogger();
      const env = await faucetEnv();
      const { url } = await start({
        env: {
          ...env,
          ER_RPC_URL: env.SOLANA_RPC_URL,
          WATCHER_STORE_MAX_RETRIES: "0",
          WATCHER_FINISHER_SECRET_KEY: finisherKey,
        },
        logger,
      });
      await vi.waitFor(() =>
        expect(logger.info).toHaveBeenCalledWith({ event: "hosted_watcher_started" }),
      );
      const health = await (await fetch(`${url}${WATCHER_HEALTH_PATH}`)).json();
      expect((await fetch(`${url}/health`)).status).toBe(200);
      const entries = [logger.info, logger.warn, logger.error].flatMap(({ mock }) =>
        mock.calls.map(([entry]) => entry as Record<string, unknown>),
      );
      const finisherEvents = entries
        .map(({ event }) => String(event))
        .filter((event) => event.startsWith("watcher_finisher"));
      return { health, entries, finisherEvents };
    }

    it("does not mention the finisher without a key", async () => {
      const { health, finisherEvents } = await startWithFinisherKey(undefined);
      expect(health).toMatchObject({
        finisherEnabled: false,
        counters: { roundsFinished: 0, finishErrors: 0 },
      });
      expect(finisherEvents).toEqual([]);
    });

    it("turns the finisher on with a valid key and never logs it", async () => {
      const key = JSON.stringify(Array.from((await Keypair.generate()).secretKey));
      const { health, entries, finisherEvents } = await startWithFinisherKey(key);
      expect(health).toMatchObject({ finisherEnabled: true });
      expect(finisherEvents).toContain("watcher_finisher_enabled");
      expect(JSON.stringify(entries)).not.toContain(key.slice(1, 40));
    });

    it("keeps the faucet and the watcher up with a broken key", async () => {
      const { health, entries, finisherEvents } = await startWithFinisherKey("[12,34,broken-key");
      expect(health).toMatchObject({ finisherEnabled: false });
      expect(finisherEvents).toEqual(["watcher_finisher_disabled"]);
      expect(JSON.stringify(entries)).not.toContain("broken-key");
    });
  });

  it("stops a watcher that failed to start and retries with growing delays until one runs", async () => {
    const logger = makeLogger();
    const failing = [0, 1].map(() =>
      makeWatcher({
        start: vi.fn(async () => {
          throw new Error(`refused ${SERVICE_ROLE_KEY}`);
        }),
      }),
    );
    const working = makeWatcher();
    const queue = [...failing, working];
    const { url } = await start({
      env: await faucetEnv(),
      logger,
      createWatcher: () => queue.shift() ?? working,
      watcherRetryBaseMs: 5,
    });

    await vi.waitFor(async () => {
      expect((await fetch(`${url}${WATCHER_HEALTH_PATH}`)).status).toBe(200);
      expect(working.start).toHaveBeenCalledTimes(1);
    });
    for (const watcher of failing) expect(watcher.stop).toHaveBeenCalledTimes(1);
    const failures = logger.error.mock.calls.map(([entry]) => entry);
    expect(failures.map((entry) => entry.retryInMs)).toEqual([5, 10]);
    expect(JSON.stringify(failures)).not.toContain(SERVICE_ROLE_KEY);
  });

  it("stops both the faucet and the watcher", async () => {
    const watcher = makeWatcher();
    const { services, url } = await start({
      env: await faucetEnv(),
      createWatcher: () => watcher,
    });
    expect((await fetch(`${url}/health`)).status).toBe(200);

    await services.stop();

    expect(watcher.stop).toHaveBeenCalledTimes(1);
    expect(services.server.listening).toBe(false);
    await expect(fetch(`${url}/health`)).rejects.toThrow();
  });

  it("does not retry the watcher after a stop", async () => {
    const createWatcher = vi.fn((): Watcher => {
      throw new Error("no config");
    });
    const { services } = await start({
      env: await faucetEnv(),
      createWatcher,
      watcherRetryBaseMs: 20,
    });
    await services.stop();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(createWatcher).toHaveBeenCalledTimes(1);
  });

  it("does not start at all when the faucet's config is missing", async () => {
    const createWatcher = vi.fn(() => makeWatcher());
    const env = { ...(await faucetEnv()), TREASURY_KEYPAIR: undefined };
    await expect(startHosted({ env, createWatcher, logger: makeLogger() })).rejects.toThrow(
      "TREASURY_KEYPAIR",
    );
    expect(createWatcher).not.toHaveBeenCalled();
  });

  it("rejects a malformed PORT", async () => {
    const env = { ...(await faucetEnv()), PORT: "http" };
    await expect(startHosted({ env, logger: makeLogger() })).rejects.toThrow("Invalid PORT");
  });
});
