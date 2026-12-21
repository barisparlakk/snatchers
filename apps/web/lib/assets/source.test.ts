import { PublicKey, type Connection, type GetProgramAccountsConfig } from "@solana/web3.js";
import {
  encodeListing,
  findListingPda,
  MPL_CORE_PROGRAM_ID,
  SNATCHERS_MARKET_PROGRAM_ID,
} from "sdk";
import { describe, expect, it, vi } from "vitest";
import { buildMarketInstruction, loadCheckedListings, loadOwnedCreatures } from "./source";
import { assetBytes, key } from "./testing";

const OWNER = key(1);
const COLLECTION = key(2);

describe("loadOwnedCreatures", () => {
  it("filters on the RPC and checks owner and collection again on the answer", async () => {
    const rows = [
      assetBytes({ owner: OWNER, collection: COLLECTION }),
      assetBytes({ owner: key(9), collection: COLLECTION }),
      assetBytes({ owner: OWNER, collection: key(9) }),
      Uint8Array.from([1, 2, 3]),
    ];
    const getProgramAccounts = vi.fn<(program: PublicKey, config: unknown) => Promise<unknown>>(
      async () => rows.map((data, index) => ({ pubkey: key(20 + index), account: { data } })),
    );
    const connection = { getProgramAccounts } as unknown as Connection;

    const owned = await loadOwnedCreatures(connection, OWNER, COLLECTION);
    expect(owned.map((asset) => asset.address.toBase58())).toEqual([key(20).toBase58()]);

    const [program, config] = getProgramAccounts.mock.calls[0]!;
    expect(program.equals(MPL_CORE_PROGRAM_ID)).toBe(true);
    expect((config as GetProgramAccountsConfig).filters).toEqual([
      { memcmp: { offset: 0, bytes: "2" } },
      { memcmp: { offset: 1, bytes: OWNER.toBase58() } },
      { memcmp: { offset: 33, bytes: "3" } },
      { memcmp: { offset: 34, bytes: COLLECTION.toBase58() } },
    ]);
  });
});

describe("loadCheckedListings", () => {
  it("reads assets in batches of 100 and rejects assets of another program", async () => {
    const count = 101;
    const assets = Array.from({ length: count }, (_, index) => key(index + 1));
    const listings = await Promise.all(
      assets.map(async (asset) => {
        const [pubkey, bump] = findListingPda(asset);
        const data = await encodeListing({
          seller: OWNER,
          asset,
          priceLamports: 5n,
          createdAt: 1n,
          bump,
        });
        return { pubkey, account: { data } };
      }),
    );
    const batches: number[] = [];
    const connection = {
      getProgramAccounts: async () => listings,
      getMultipleAccountsInfo: async (keys: PublicKey[]) => {
        batches.push(keys.length);
        return keys.map((asset) => ({
          owner: asset.equals(assets[0]!) ? SNATCHERS_MARKET_PROGRAM_ID : MPL_CORE_PROGRAM_ID,
          data: assetBytes({ owner: findListingPda(asset)[0], collection: COLLECTION }),
        }));
      },
    } as unknown as Connection;

    const checked = await loadCheckedListings(connection, COLLECTION);
    expect(batches).toEqual([100, 1]);
    expect(checked[0]!.problem).toBe("asset-missing");
    expect(checked.slice(1).every((item) => item.problem === null)).toBe(true);
  });
});

describe("buildMarketInstruction", () => {
  it("buys at exactly the shown price", () => {
    const asset = key(5);
    const [address, bump] = findListingPda(asset);
    const priceLamports = 9_007_199_254_740_993n;
    const listing = { address, asset, seller: key(6), priceLamports, createdAt: 1n, bump };
    const ix = buildMarketInstruction({ kind: "buy", listing }, OWNER, COLLECTION);
    expect(ix.programId.equals(SNATCHERS_MARKET_PROGRAM_ID)).toBe(true);
    expect(ix.data.readBigUInt64LE(8)).toBe(priceLamports);
    expect(ix.keys[0]!.pubkey.equals(OWNER) && ix.keys[0]!.isSigner).toBe(true);
  });
});
