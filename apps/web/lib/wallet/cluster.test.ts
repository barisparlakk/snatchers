import { describe, expect, it } from "vitest";
import {
  explorerTxUrl,
  isExpectedCluster,
  resolveChainConfig,
  resolveExplorerTarget,
} from "./cluster";

const COLLECTION = "CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d";
const DEVNET = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const MAINNET = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";

describe("resolveChainConfig", () => {
  it("defaults to devnet once a collection is set", () => {
    expect(resolveChainConfig({ NEXT_PUBLIC_CORE_COLLECTION: COLLECTION })).toEqual({
      state: "ok",
      config: {
        cluster: "devnet",
        rpcUrl: "https://api.devnet.solana.com",
        collection: COLLECTION,
      },
    });
  });

  it("is unconfigured without a valid collection or RPC address", () => {
    expect(resolveChainConfig({}).state).toBe("unconfigured");
    expect(resolveChainConfig({ NEXT_PUBLIC_CORE_COLLECTION: "nope" }).state).toBe("unconfigured");
    for (const url of ["not a url", "ftp://example.com"]) {
      expect(
        resolveChainConfig({
          NEXT_PUBLIC_CORE_COLLECTION: COLLECTION,
          NEXT_PUBLIC_SOLANA_RPC_URL: url,
        }).state,
      ).toBe("unconfigured");
    }
  });

  it("refuses mainnet by name and by RPC address", () => {
    for (const env of [
      { NEXT_PUBLIC_SOLANA_CLUSTER: "mainnet-beta" },
      { NEXT_PUBLIC_SOLANA_RPC_URL: "https://api.mainnet-beta.solana.com" },
    ]) {
      expect(resolveChainConfig({ NEXT_PUBLIC_CORE_COLLECTION: COLLECTION, ...env }).state).toBe(
        "refused",
      );
      expect(resolveExplorerTarget(env)).toBeNull();
    }
  });
});

describe("isExpectedCluster", () => {
  const rpc = (hash: string) => ({ getGenesisHash: async () => hash });

  it("compares the genesis hash of the RPC", async () => {
    expect(await isExpectedCluster(rpc(DEVNET), "devnet")).toBe(true);
    expect(await isExpectedCluster(rpc(MAINNET), "devnet")).toBe(false);
    expect(await isExpectedCluster(rpc("local"), "localnet")).toBe(true);
    expect(await isExpectedCluster(rpc(MAINNET), "localnet")).toBe(false);
  });
});

describe("explorerTxUrl", () => {
  const devnet = { cluster: "devnet", rpcUrl: "https://api.devnet.solana.com" } as const;

  it("links only text that can be a signature", () => {
    const signature = "5".repeat(88);
    expect(explorerTxUrl(signature, devnet)).toBe(
      `https://explorer.solana.com/tx/${signature}?cluster=devnet`,
    );
    expect(explorerTxUrl("../address/x", devnet)).toBeNull();
    expect(explorerTxUrl(`${"5".repeat(87)}l`, devnet)).toBeNull();
  });
});
