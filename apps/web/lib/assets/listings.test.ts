import type { PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import type { RarityKey } from "shared";
import { decodeCoreAsset, type CoreAsset } from "./coreAsset";
import { checkListing, listingAction, selectListings, type MarketListing } from "./listings";
import { assetBytes, key } from "./testing";

const COLLECTION = key(2);
const SELLER = key(3);
const VIEWER = key(4);

function asset(owner: PublicKey, collection = COLLECTION): CoreAsset {
  return decodeCoreAsset(assetBytes({ owner, collection }));
}

function listing(seed: number, priceLamports = 5n, seller = SELLER) {
  return {
    address: key(100 + seed),
    asset: key(50 + seed),
    seller,
    priceLamports,
    createdAt: BigInt(seed),
    bump: 255,
  };
}

function escrowed(seed: number, priceLamports?: bigint, seller?: PublicKey): MarketListing {
  const record = listing(seed, priceLamports, seller);
  return checkListing(record, asset(record.address), COLLECTION);
}

describe("checkListing", () => {
  it("accepts only an asset of the collection held by the listing account", () => {
    const record = listing(1);
    expect(checkListing(record, asset(record.address), COLLECTION).problem).toBeNull();
    expect(checkListing(record, null, COLLECTION).problem).toBe("asset-missing");
    expect(checkListing(record, asset(record.address, key(9)), COLLECTION).problem).toBe(
      "wrong-collection",
    );
    expect(checkListing(record, asset(SELLER), COLLECTION).problem).toBe("not-escrowed");
  });
});

describe("listingAction", () => {
  const good = escrowed(1);
  const broken = checkListing(listing(2), null, COLLECTION);

  it("offers buy to others, cancel to the seller and connect without a wallet", () => {
    expect(listingAction(good, VIEWER)).toBe("buy");
    expect(listingAction(good, SELLER)).toBe("cancel");
    expect(listingAction(good, null)).toBe("connect");
  });

  it("never offers a broken listing for sale but lets its seller close it", () => {
    expect(listingAction(broken, VIEWER)).toBe("none");
    expect(listingAction(broken, null)).toBe("none");
    expect(listingAction(broken, SELLER)).toBe("cancel");
  });
});

describe("selectListings", () => {
  const huge = 9_007_199_254_740_993n;
  const items = [
    escrowed(1, huge),
    escrowed(2, huge - 1n),
    escrowed(3, 7n),
    checkListing(listing(4), null, COLLECTION),
  ];
  const rarities: Record<string, RarityKey> = { "1": "rare", "2": "epic" };
  const rarityOf = (item: MarketListing) => rarities[item.listing.createdAt.toString()] ?? null;
  const ids = (list: readonly MarketListing[]) =>
    list.map((item) => Number(item.listing.createdAt));
  const base = { viewer: VIEWER, rarity: "all", rarityOf } as const;

  it("sorts by age and by price without losing bigint precision", () => {
    expect(ids(selectListings(items, { ...base, sort: "newest" }).shown)).toEqual([3, 2, 1]);
    expect(ids(selectListings(items, { ...base, sort: "price-asc" }).shown)).toEqual([3, 2, 1]);
    expect(ids(selectListings(items, { ...base, sort: "price-desc" }).shown)).toEqual([1, 2, 3]);
  });

  it("filters by rarity and reports what it left out", () => {
    const result = selectListings(items, { ...base, rarity: "rare", sort: "newest" });
    expect(ids(result.shown)).toEqual([1]);
    expect(result.hiddenCount).toBe(1);
    expect(result.unreadCount).toBe(1);
  });
});
