import type { Provider } from "@coral-xyz/anchor";
import {
  Keypair,
  SystemProgram,
  type Connection,
  type TransactionInstruction,
} from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { BN, Program } from "../../anchor.js";
import {
  MPL_CORE_PROGRAM_ID,
  SNATCHERS_MARKET_IDL,
  SNATCHERS_MARKET_PROGRAM_ID,
  buildBuyListingIx,
  buildCancelListingIx,
  buildListIx,
  findListingPda,
  findMarketConfigPda,
  type SnatchersMarket,
} from "../../index.js";

function expectSameIx(actual: TransactionInstruction, expected: TransactionInstruction): void {
  expect(actual.programId.equals(expected.programId)).toBe(true);
  expect(actual.data.equals(expected.data)).toBe(true);
  expect(actual.keys).toHaveLength(expected.keys.length);
  for (let i = 0; i < expected.keys.length; i++) {
    expect(actual.keys[i]?.pubkey.toBase58()).toBe(expected.keys[i]?.pubkey.toBase58());
    expect(actual.keys[i]?.isSigner).toBe(expected.keys[i]?.isSigner);
    expect(actual.keys[i]?.isWritable).toBe(expected.keys[i]?.isWritable);
  }
}

function expectMatchesIdlMetadata(ix: TransactionInstruction, idlName: string): void {
  const idlIx = SNATCHERS_MARKET_IDL.instructions.find((entry) => entry.name === idlName);
  expect(idlIx).toBeDefined();
  expect(ix.programId.equals(SNATCHERS_MARKET_PROGRAM_ID)).toBe(true);
  expect(Array.from(ix.data.subarray(0, 8))).toEqual(idlIx!.discriminator);
  expect(ix.keys).toHaveLength(idlIx!.accounts.length);
  for (let i = 0; i < idlIx!.accounts.length; i++) {
    const idlAcc = idlIx!.accounts[i] as {
      name: string;
      signer?: boolean;
      writable?: boolean;
    };
    expect(ix.keys[i]?.isSigner).toBe(Boolean(idlAcc.signer));
    expect(ix.keys[i]?.isWritable).toBe(Boolean(idlAcc.writable));
  }
}

describe("Market instruction builders", () => {
  const program = new Program<SnatchersMarket>(
    SNATCHERS_MARKET_IDL as unknown as SnatchersMarket,
    { connection: null as unknown as Connection } as Provider,
  );
  const seller = Keypair.generate().publicKey;
  const buyer = Keypair.generate().publicKey;
  const collection = Keypair.generate().publicKey;
  const asset = Keypair.generate().publicKey;
  const [config] = findMarketConfigPda();
  const [listing] = findListingPda(asset);

  it("provides a builder for every instruction in the snatchers-market IDL", () => {
    const buildersByIdlName: Record<string, () => TransactionInstruction> = {
      list: () => buildListIx({ seller, collection, asset, priceLamports: 1_000_000n }),
      buy_listing: () =>
        buildBuyListingIx({
          buyer,
          seller,
          collection,
          asset,
          expectedPriceLamports: 1_000_000n,
        }),
      cancel_listing: () => buildCancelListingIx({ seller, collection, asset }),
    };

    const idlNames = SNATCHERS_MARKET_IDL.instructions.map((entry) => entry.name).sort();
    expect(Object.keys(buildersByIdlName).sort()).toEqual(idlNames);
    for (const [name, build] of Object.entries(buildersByIdlName)) {
      expectMatchesIdlMetadata(build(), name);
    }
  });

  it("builds list matching Anchor Program.methods and the IDL", async () => {
    const priceLamports = 1_250_000_000n;
    const expected = await program.methods
      .list(new BN(priceLamports.toString(10)))
      .accountsStrict({
        seller,
        config,
        collection,
        asset,
        listing,
        mplCoreProgram: MPL_CORE_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .instruction();

    const actual = buildListIx({ seller, collection, asset, priceLamports });
    expectSameIx(actual, expected);
    expectMatchesIdlMetadata(actual, "list");
  });

  it("builds buy_listing with required expectedPriceLamports matching Anchor Program.methods and the IDL", async () => {
    const expectedPriceLamports = (1n << 53n) + 7_777n;
    const expected = await program.methods
      .buyListing(new BN(expectedPriceLamports.toString(10)))
      .accountsStrict({
        buyer,
        seller,
        collection,
        asset,
        listing,
        mplCoreProgram: MPL_CORE_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .instruction();

    const actual = buildBuyListingIx({
      buyer,
      seller,
      collection,
      asset,
      expectedPriceLamports,
    });
    expectSameIx(actual, expected);
    expectMatchesIdlMetadata(actual, "buy_listing");
    // Verify raw u64 LE payload after the 8-byte discriminator preserves precision above 2^53.
    expect(actual.data.readBigUInt64LE(8)).toBe(expectedPriceLamports);
  });

  it("builds cancel_listing matching Anchor Program.methods and the IDL", async () => {
    const expected = await program.methods
      .cancelListing()
      .accountsStrict({
        seller,
        collection,
        asset,
        listing,
        mplCoreProgram: MPL_CORE_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .instruction();

    const actual = buildCancelListingIx({ seller, collection, asset });
    expectSameIx(actual, expected);
    expectMatchesIdlMetadata(actual, "cancel_listing");
    expect(actual.data).toHaveLength(8);
  });

  it("enforces bigint u64 lamports on buildListIx and buildBuyListingIx", () => {
    const maxU64 = 0xffff_ffff_ffff_ffffn;
    expect(buildListIx({ seller, collection, asset, priceLamports: maxU64 }).data.readBigUInt64LE(8)).toBe(
      maxU64,
    );
    expect(
      buildBuyListingIx({
        buyer,
        seller,
        collection,
        asset,
        expectedPriceLamports: maxU64,
      }).data.readBigUInt64LE(8),
    ).toBe(maxU64);

    // Reject negative and > u64::MAX values
    expect(() => buildListIx({ seller, collection, asset, priceLamports: -1n })).toThrow(RangeError);
    expect(() => buildListIx({ seller, collection, asset, priceLamports: 1n << 64n })).toThrow(
      RangeError,
    );
    expect(() =>
      buildBuyListingIx({ buyer, seller, collection, asset, expectedPriceLamports: -1n }),
    ).toThrow(RangeError);
    expect(() =>
      buildBuyListingIx({ buyer, seller, collection, asset, expectedPriceLamports: 1n << 64n }),
    ).toThrow(RangeError);

    // Reject non-bigint / omitted lamports at runtime (e.g. untyped JS callers)
    expect(() =>
      buildListIx({
        seller,
        collection,
        asset,
        priceLamports: 100 as unknown as bigint,
      }),
    ).toThrow(TypeError);
    expect(() =>
      buildBuyListingIx({
        buyer,
        seller,
        collection,
        asset,
        expectedPriceLamports: undefined as unknown as bigint,
      }),
    ).toThrow(TypeError);
    expect(() =>
      buildBuyListingIx({
        buyer,
        seller,
        collection,
        asset,
        expectedPriceLamports: 100 as unknown as bigint,
      }),
    ).toThrow(TypeError);
  });
});
