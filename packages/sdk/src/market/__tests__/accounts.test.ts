import type { Provider } from "@coral-xyz/anchor";
import {
  Keypair,
  type AccountInfo,
  type Connection,
  type PublicKey,
} from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";
import { BN, Program } from "../../anchor.js";
import {
  LISTING_ACCOUNT_SIZE,
  LISTING_DISCRIMINATOR,
  LISTING_DISCRIMINATOR_B58,
  LISTING_SELLER_OFFSET,
  SNATCHERS_MARKET_IDL,
  SNATCHERS_MARKET_PROGRAM_ID,
  decodeListing,
  encodeListing,
  fetchListing,
  fetchListingByAddress,
  fetchListings,
  findListingPda,
  type ListingAccount,
  type SnatchersMarket,
} from "../../index.js";

function makeAccountInfo(data: Buffer): AccountInfo<Buffer> {
  return {
    data,
    executable: false,
    lamports: 1_500_000,
    owner: SNATCHERS_MARKET_PROGRAM_ID,
    rentEpoch: 0,
  };
}

describe("Market account decoders and fetchers", () => {
  const program = new Program<SnatchersMarket>(
    SNATCHERS_MARKET_IDL as unknown as SnatchersMarket,
    { connection: null as unknown as Connection } as Provider,
  );

  it("round-trips Listing encoding/decoding with a price above 2^53", async () => {
    const seller = Keypair.generate().publicKey;
    const asset = Keypair.generate().publicKey;
    const [, bump] = findListingPda(asset);
    const priceAboveMaxSafeInt = (1n << 53n) + 123_456_789n;
    const original: ListingAccount = {
      seller,
      asset,
      priceLamports: priceAboveMaxSafeInt,
      createdAt: 1_760_000_123n,
      bump,
    };

    const anchorEncoded = await program.coder.accounts.encode("listing", {
      seller,
      asset,
      priceLamports: new BN(priceAboveMaxSafeInt.toString(10)),
      createdAt: new BN(original.createdAt.toString(10)),
      bump,
    });
    const sdkEncoded = await encodeListing(original);
    expect(sdkEncoded).toHaveLength(LISTING_ACCOUNT_SIZE);
    expect(sdkEncoded.equals(anchorEncoded)).toBe(true);
    expect(Array.from(sdkEncoded.subarray(0, 8))).toEqual(Array.from(LISTING_DISCRIMINATOR));

    const decoded = decodeListing(new Uint8Array(anchorEncoded));
    expect(decoded.seller.equals(seller)).toBe(true);
    expect(decoded.asset.equals(asset)).toBe(true);
    expect(typeof decoded.priceLamports).toBe("bigint");
    expect(decoded.priceLamports).toBe(priceAboveMaxSafeInt);
    expect(typeof decoded.createdAt).toBe("bigint");
    expect(decoded.createdAt).toBe(1_760_000_123n);
    expect(decoded.bump).toBe(bump);

    // Also test u64::MAX edge case
    const maxListing: ListingAccount = {
      seller,
      asset,
      priceLamports: 0xffff_ffff_ffff_ffffn,
      createdAt: 0n,
      bump: 255,
    };
    const decodedMax = decodeListing(await encodeListing(maxListing));
    expect(decodedMax.priceLamports).toBe(0xffff_ffff_ffff_ffffn);
    expect(decodedMax.createdAt).toBe(0n);
    expect(decodedMax.bump).toBe(255);
  });

  it("throws on invalid discriminator or truncated Listing bytes", () => {
    expect(() => decodeListing(Buffer.alloc(0))).toThrow();
    expect(() => decodeListing(Buffer.alloc(LISTING_ACCOUNT_SIZE, 0xff))).toThrow();
    expect(() => decodeListing(Buffer.from(LISTING_DISCRIMINATOR))).toThrow();
  });

  it("fetches a single Listing by asset PDA or address and returns null when missing or invalid", async () => {
    const seller = Keypair.generate().publicKey;
    const asset = Keypair.generate().publicKey;
    const [listingAddress, bump] = findListingPda(asset);
    const data = await encodeListing({
      seller,
      asset,
      priceLamports: 500_000_000n,
      createdAt: 1_750_000_000n,
      bump,
    });

    const getAccountInfo = vi.fn(
      async (pubkey: PublicKey): Promise<AccountInfo<Buffer> | null> => {
        if (pubkey.equals(listingAddress)) {
          return makeAccountInfo(data);
        }
        return null;
      },
    );
    const fakeConnection = { getAccountInfo } as unknown as Connection;

    const fetched = await fetchListing(fakeConnection, asset, { commitment: "confirmed" });
    expect(getAccountInfo).toHaveBeenCalledWith(listingAddress, "confirmed");
    expect(fetched).not.toBeNull();
    expect(fetched?.address.equals(listingAddress)).toBe(true);
    expect(fetched?.seller.equals(seller)).toBe(true);
    expect(fetched?.asset.equals(asset)).toBe(true);
    expect(fetched?.priceLamports).toBe(500_000_000n);
    expect(fetched?.createdAt).toBe(1_750_000_000n);
    expect(fetched?.bump).toBe(bump);

    const missing = await fetchListing(fakeConnection, Keypair.generate().publicKey);
    expect(missing).toBeNull();

    const corruptConnection = {
      getAccountInfo: vi.fn(async () => makeAccountInfo(Buffer.alloc(12, 1))),
    } as unknown as Connection;
    expect(await fetchListingByAddress(corruptConnection, listingAddress)).toBeNull();
  });

  it("fetches listings with memcmp filters on discriminator and optional seller, skipping undecodable accounts", async () => {
    const sellerA = Keypair.generate().publicKey;
    const sellerB = Keypair.generate().publicKey;
    const asset1 = Keypair.generate().publicKey;
    const asset2 = Keypair.generate().publicKey;
    const [listing1, bump1] = findListingPda(asset1);
    const [listing2, bump2] = findListingPda(asset2);
    const corruptPubkey = Keypair.generate().publicKey;
    const truncatedPubkey = Keypair.generate().publicKey;

    const valid1 = await encodeListing({
      seller: sellerA,
      asset: asset1,
      priceLamports: 1_000_000_000n,
      createdAt: 1_750_000_001n,
      bump: bump1,
    });
    const valid2 = await encodeListing({
      seller: sellerB,
      asset: asset2,
      priceLamports: (1n << 53n) + 42n,
      createdAt: 1_750_000_002n,
      bump: bump2,
    });

    const getProgramAccounts = vi.fn(async () => [
      { pubkey: listing1, account: makeAccountInfo(valid1) },
      { pubkey: corruptPubkey, account: makeAccountInfo(Buffer.alloc(LISTING_ACCOUNT_SIZE, 0)) },
      { pubkey: truncatedPubkey, account: makeAccountInfo(Buffer.from(LISTING_DISCRIMINATOR)) },
      { pubkey: listing2, account: makeAccountInfo(valid2) },
    ]);
    const fakeConnection = { getProgramAccounts } as unknown as Connection;

    // Without seller filter
    const allListings = await fetchListings(fakeConnection);
    expect(getProgramAccounts).toHaveBeenCalledTimes(1);
    expect(getProgramAccounts).toHaveBeenLastCalledWith(SNATCHERS_MARKET_PROGRAM_ID, {
      filters: [
        {
          memcmp: {
            offset: 0,
            bytes: LISTING_DISCRIMINATOR_B58,
          },
        },
      ],
    });
    expect(allListings).toHaveLength(2);
    expect(allListings[0]?.address.equals(listing1)).toBe(true);
    expect(allListings[0]?.priceLamports).toBe(1_000_000_000n);
    expect(allListings[1]?.address.equals(listing2)).toBe(true);
    expect(allListings[1]?.priceLamports).toBe((1n << 53n) + 42n);

    // With seller filter and commitment
    getProgramAccounts.mockResolvedValueOnce([
      { pubkey: listing1, account: makeAccountInfo(valid1) },
    ]);
    const sellerListings = await fetchListings(fakeConnection, {
      seller: sellerA,
      commitment: "finalized",
    });
    expect(getProgramAccounts).toHaveBeenLastCalledWith(SNATCHERS_MARKET_PROGRAM_ID, {
      commitment: "finalized",
      filters: [
        {
          memcmp: {
            offset: 0,
            bytes: LISTING_DISCRIMINATOR_B58,
          },
        },
        {
          memcmp: {
            offset: LISTING_SELLER_OFFSET,
            bytes: sellerA.toBase58(),
          },
        },
      ],
    });
    expect(sellerListings).toHaveLength(1);
    expect(sellerListings[0]?.seller.equals(sellerA)).toBe(true);
  });
});
