import { describe, expect, it, vi } from "vitest";
import { DEFAULT_ER_RPC_URL } from "sdk";
import {
  DEFAULT_DISCOVERY_POLL_MS,
  DEFAULT_FINISH_GRACE_MS,
  DEFAULT_WATCHER_PORT,
  describeWatcherConfig,
  loadWatcherConfig,
} from "./config.js";
import { createJsonLogger, formatError, redactText } from "./logger.js";

describe("watcher config", () => {
  const SECRET = "sb_secret_super_sensitive_service_role_key_99999";

  it("parses env with SUPABASE_URL fallback to NEXT_PUBLIC_SUPABASE_URL and defaults", () => {
    const cfg = loadWatcherConfig({
      NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co/",
      SUPABASE_SERVICE_ROLE_KEY: SECRET,
      NEXT_PUBLIC_SOLANA_RPC_URL: "https://api.devnet.solana.com",
      NEXT_PUBLIC_ER_RPC_URL: "https://devnet-eu.magicblock.app",
    });

    expect(cfg.supabaseUrl).toBe("https://example.supabase.co");
    expect(cfg.supabaseServiceRoleKey).toBe(SECRET);
    expect(cfg.l1RpcUrl).toBe("https://api.devnet.solana.com");
    expect(cfg.l1WsUrl).toBe("wss://api.devnet.solana.com");
    expect(cfg.erRpcUrl).toBe(DEFAULT_ER_RPC_URL);
    expect(cfg.erWsUrl).toBe("wss://devnet-eu.magicblock.app");
    expect(cfg.port).toBe(DEFAULT_WATCHER_PORT);
    expect(cfg.discoveryPollMs).toBe(DEFAULT_DISCOVERY_POLL_MS);
    expect(cfg.finisherSecretKey).toBeNull();
    expect(cfg.finishGraceMs).toBe(DEFAULT_FINISH_GRACE_MS);
  });

  it("passes the finisher key on unchecked and never describes it", () => {
    const cfg = loadWatcherConfig({
      SUPABASE_URL: "https://example.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: SECRET,
      WATCHER_FINISHER_SECRET_KEY: " broken-finisher-key ",
      WATCHER_FINISH_GRACE_MS: "120000",
    });
    expect(cfg.finisherSecretKey).toBe("broken-finisher-key");
    expect(cfg.finishGraceMs).toBe(120_000);
    expect(JSON.stringify(describeWatcherConfig(cfg))).not.toContain("broken-finisher-key");
  });

  it("prefers server-side SUPABASE_URL and explicit RPC/WS overrides over NEXT_PUBLIC_", () => {
    const cfg = loadWatcherConfig({
      SUPABASE_URL: "http://127.0.0.1:54321",
      NEXT_PUBLIC_SUPABASE_URL: "https://ignored.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: SECRET,
      SOLANA_RPC_URL: "http://127.0.0.1:8899",
      SOLANA_WS_URL: "ws://127.0.0.1:8900",
      ER_RPC_URL: "http://127.0.0.1:7799",
      ER_WS_URL: "ws://127.0.0.1:7800",
      WATCHER_PORT: "4100",
      WATCHER_DISCOVERY_POLL_MS: "2500",
      WATCHER_MAX_ROOMS_PER_CYCLE: "10",
    });

    expect(cfg.supabaseUrl).toBe("http://127.0.0.1:54321");
    expect(cfg.l1RpcUrl).toBe("http://127.0.0.1:8899");
    expect(cfg.l1WsUrl).toBe("ws://127.0.0.1:8900");
    expect(cfg.erRpcUrl).toBe("http://127.0.0.1:7799");
    expect(cfg.erWsUrl).toBe("ws://127.0.0.1:7800");
    expect(cfg.port).toBe(4100);
    expect(cfg.discoveryPollMs).toBe(2500);
    expect(cfg.maxRoomsPerCycle).toBe(10);
  });

  it("rejects missing required vars or invalid ports/urls without leaking secrets", () => {
    expect(() => loadWatcherConfig({ SUPABASE_URL: "https://a.supabase.co" })).toThrow(
      /SUPABASE_SERVICE_ROLE_KEY/,
    );
    expect(() =>
      loadWatcherConfig({
        SUPABASE_URL: "ftp://bad.example.com",
        SUPABASE_SERVICE_ROLE_KEY: SECRET,
      }),
    ).toThrow(/Invalid SUPABASE_URL/);

    let thrownMessage = "";
    try {
      loadWatcherConfig({
        SUPABASE_URL: "https://a.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY: SECRET,
        WATCHER_PORT: "99999",
      });
    } catch (err) {
      thrownMessage = err instanceof Error ? err.message : String(err);
    }
    expect(thrownMessage).toContain("WATCHER_PORT");
    expect(thrownMessage).not.toContain(SECRET);
  });

  it("never exposes SUPABASE_SERVICE_ROLE_KEY in described config, errors, or JSON logs", () => {
    const cfg = loadWatcherConfig({
      SUPABASE_URL: "https://example.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: SECRET,
    });

    const described = JSON.stringify(describeWatcherConfig(cfg));
    expect(described).not.toContain(SECRET);

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const logger = createJsonLogger([SECRET]);
      logger.info({ event: "test_info", detail: `Bearer ${SECRET}`, supabaseServiceRoleKey: SECRET });
      logger.error({
        event: "test_err",
        error: new Error(`PostgREST rejected key ${SECRET}`),
      });

      const loggedInfo = String(logSpy.mock.calls[0]?.[0] ?? "");
      const loggedErr = String(errSpy.mock.calls[0]?.[0] ?? "");
      expect(loggedInfo).not.toContain(SECRET);
      expect(loggedInfo).toContain("[REDACTED]");
      expect(loggedErr).not.toContain(SECRET);
      expect(loggedErr).toContain("[REDACTED]");
    } finally {
      logSpy.mockRestore();
      errSpy.mockRestore();
    }

    expect(redactText(`apikey=${SECRET}`, [SECRET])).toBe("apikey=[REDACTED]");
    expect(formatError(new Error(`failed with ${SECRET}`), [SECRET])).toBe("failed with [REDACTED]");
  });
});
