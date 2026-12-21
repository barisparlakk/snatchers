import { Keypair, PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import {
  LISTING_SEED,
  SNATCHERS_MARKET_IDL,
  SNATCHERS_MARKET_PROGRAM_ID,
  SNATCHERS_PROGRAM_ID,
  findConfigPda,
  findListingPda,
  findMarketConfigPda,
} from "../../index.js";

describe("Market PDA helpers", () => {
  it("matches the deployed snatchers-market program ID", () => {
    expect(SNATCHERS_MARKET_PROGRAM_ID.toBase58()).toBe(
      "6zYuE4cn78CebrK7JYd3nuXL5oornweJQqzF8sfRD867",
    );
    expect(SNATCHERS_MARKET_IDL.address).toBe("6zYuE4cn78CebrK7JYd3nuXL5oornweJQqzF8sfRD867");
  });

  it("derives Listing PDA matching PublicKey.findProgramAddressSync and fixed fixtures", () => {
    const assetFixtures = [
      PublicKey.default,
      new PublicKey("So11111111111111111111111111111111111111112"),
      new PublicKey("CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d"),
      Keypair.generate().publicKey,
    ];

    for (const asset of assetFixtures) {
      const expected = PublicKey.findProgramAddressSync(
        [Buffer.from("listing"), asset.toBuffer()],
        SNATCHERS_MARKET_PROGRAM_ID,
      );
      const actual = findListingPda(asset);
      expect(actual[0].equals(expected[0])).toBe(true);
      expect(actual[1]).toBe(expected[1]);
    }

    // Explicit seed bytes match Rust LISTING_SEED = b"listing"
    expect(Buffer.from(LISTING_SEED).toString("utf8")).toBe("listing");

    // Deterministic fixture for PublicKey.default
    const [defaultListing, defaultBump] = findListingPda(PublicKey.default);
    const [expectedDefault, expectedDefaultBump] = PublicKey.findProgramAddressSync(
      [Uint8Array.from([108, 105, 115, 116, 105, 110, 103]), new Uint8Array(32)],
      new PublicKey("6zYuE4cn78CebrK7JYd3nuXL5oornweJQqzF8sfRD867"),
    );
    expect(defaultListing.toBase58()).toBe(expectedDefault.toBase58());
    expect(defaultBump).toBe(expectedDefaultBump);
  });

  it("supports a custom programId override on findListingPda", () => {
    const customProgramId = Keypair.generate().publicKey;
    const asset = Keypair.generate().publicKey;
    const expected = PublicKey.findProgramAddressSync(
      [Buffer.from("listing"), asset.toBuffer()],
      customProgramId,
    );
    const actual = findListingPda(asset, customProgramId);
    expect(actual[0].equals(expected[0])).toBe(true);
    expect(actual[1]).toBe(expected[1]);
  });

  it("derives the Snatchers Config PDA referenced by the list instruction", () => {
    const [config, bump] = findMarketConfigPda();
    const [expectedConfig, expectedBump] = findConfigPda();
    expect(config.equals(expectedConfig)).toBe(true);
    expect(bump).toBe(expectedBump);

    // Cross-check the program bytes embedded in the market IDL for `list.accounts[config]`.
    const listIx = SNATCHERS_MARKET_IDL.instructions.find((ix) => ix.name === "list");
    const configAccount = listIx?.accounts.find((acc) => acc.name === "config") as
      | { pda?: { program?: { value?: number[] } } }
      | undefined;
    expect(configAccount?.pda?.program?.value).toBeDefined();
    const idlConfigProgram = new PublicKey(Uint8Array.from(configAccount!.pda!.program!.value!));
    expect(idlConfigProgram.equals(SNATCHERS_PROGRAM_ID)).toBe(true);
  });
});
