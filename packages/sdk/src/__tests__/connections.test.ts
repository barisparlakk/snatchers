import type { Connection } from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";
import {
  ConnectionManager,
  DEFAULT_ER_RPC_URL,
  DEFAULT_ER_WS_URL,
  DEFAULT_L1_RPC_URL,
  SnatchersErrorCode,
  createSnatchersErrorByCode,
  deriveWsUrl,
} from "../index.js";

describe("ConnectionManager", () => {
  it("uses devnet L1 and EU MagicBlock ER defaults", () => {
    const created: Array<{ endpoint: string; wsEndpoint?: string }> = [];
    const manager = new ConnectionManager({
      createConnection: (endpoint, config) => {
        created.push({ endpoint, wsEndpoint: config.wsEndpoint });
        return { endpoint } as unknown as Connection;
      },
    });

    expect(manager.getActiveL1Endpoint()).toBe(DEFAULT_L1_RPC_URL);
    expect(manager.getActiveErEndpoint()).toEqual({
      rpcUrl: DEFAULT_ER_RPC_URL,
      wsUrl: DEFAULT_ER_WS_URL,
    });
    expect(created).toEqual([
      { endpoint: "https://api.devnet.solana.com", wsEndpoint: undefined },
      {
        endpoint: "https://devnet-eu.magicblock.app",
        wsEndpoint: "wss://devnet-eu.magicblock.app",
      },
    ]);
    expect(deriveWsUrl("https://example.com/rpc")).toBe("wss://example.com/rpc");
    expect(deriveWsUrl("http://127.0.0.1:7799")).toBe("ws://127.0.0.1:7799");
  });

  it("replaces a dead ER connection and tells subscribers", () => {
    const closed: number[] = [];
    const manager = new ConnectionManager({
      createConnection: (endpoint) =>
        ({
          endpoint,
          _rpcWebSocket: { socket: { close: (code: number) => closed.push(code) } },
        }) as unknown as Connection,
    });
    const dead = manager.er;
    const moved = vi.fn();
    manager.onErChange(moved);

    const fresh = manager.reconnectEr();
    expect(fresh).not.toBe(dead);
    expect(manager.er).toBe(fresh);
    expect(manager.getActiveErEndpoint().rpcUrl).toBe(DEFAULT_ER_RPC_URL);
    expect(moved).toHaveBeenCalledWith(fresh);
    expect(closed).toEqual([4000]);
  });

  it("falls back through ordered RPC list on transport errors and promotes the healthy endpoint", async () => {
    const manager = new ConnectionManager({
      l1Endpoints: ["https://l1-primary.test", "https://l1-backup.test"],
      erEndpoints: [
        { rpcUrl: "https://er-primary.test" },
        { rpcUrl: "https://er-backup.test", wsUrl: "wss://er-backup-ws.test" },
      ],
      createConnection: (endpoint) => ({ endpoint }) as unknown as Connection,
    });

    const tried: string[] = [];
    const result = await manager.withL1Fallback(async (_conn, endpoint) => {
      tried.push(endpoint);
      if (endpoint === "https://l1-primary.test") {
        throw new Error("429 Too Many Requests");
      }
      return "ok";
    });

    expect(result).toBe("ok");
    expect(tried).toEqual(["https://l1-primary.test", "https://l1-backup.test"]);
    expect(manager.getActiveL1Endpoint()).toBe("https://l1-backup.test");
  });

  it("does not failover to backup RPC on Snatchers program errors", async () => {
    const manager = new ConnectionManager({
      erEndpoints: [{ rpcUrl: "https://er-1.test" }, { rpcUrl: "https://er-2.test" }],
      createConnection: (endpoint) => ({ endpoint }) as unknown as Connection,
    });

    const fn = vi.fn(async () => {
      throw createSnatchersErrorByCode(SnatchersErrorCode.TooFast);
    });

    await expect(manager.withErFallback(fn)).rejects.toMatchObject({ errorName: "TooFast" });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(manager.getActiveErEndpoint().rpcUrl).toBe("https://er-1.test");
  });
});
