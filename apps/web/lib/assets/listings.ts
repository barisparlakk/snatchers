import type { PublicKey } from "@solana/web3.js";
import type { ListingRecord } from "sdk";
import type { RarityKey } from "shared";
import { isInCollection, type CoreAsset } from "./coreAsset";

export interface OwnedCreature extends CoreAsset {
  readonly address: PublicKey;
}

/** Why a listing can't be bought even though its account exists. */
export type ListingProblem = "asset-missing" | "wrong-collection" | "not-escrowed";

export interface MarketListing {
  readonly listing: ListingRecord;
  readonly asset: CoreAsset | null;
  readonly problem: ListingProblem | null;
}

/** Checks that the listed asset is in the collection and held by the listing account itself. */
export function checkListing(
  listing: ListingRecord,
  asset: CoreAsset | null,
  collection: PublicKey,
): MarketListing {
  let problem: ListingProblem | null = null;
  if (!asset) problem = "asset-missing";
  else if (!isInCollection(asset, collection)) problem = "wrong-collection";
  else if (!asset.owner.equals(listing.address)) problem = "not-escrowed";
  return { listing, asset, problem };
}

export type ListingAction = "buy" | "connect" | "cancel" | "none";

/**
 * What the current viewer can do with a listing. Sellers can always cancel, even when the
 * creature left escrow: the program closes the listing and returns its deposit.
 */
export function listingAction(item: MarketListing, viewer: PublicKey | null): ListingAction {
  if (viewer && item.listing.seller.equals(viewer)) return "cancel";
  if (item.problem) return "none";
  return viewer ? "buy" : "connect";
}

export type MarketSort = "newest" | "price-asc" | "price-desc";
export type RarityFilter = RarityKey | "all";

function compareBigInt(a: bigint, b: bigint): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function sortListings(items: readonly MarketListing[], sort: MarketSort): MarketListing[] {
  return [...items].sort((a, b) => {
    const byAge = compareBigInt(b.listing.createdAt, a.listing.createdAt);
    const byPrice = compareBigInt(a.listing.priceLamports, b.listing.priceLamports);
    const primary = sort === "newest" ? byAge : sort === "price-asc" ? byPrice : -byPrice;
    return (
      primary || byAge || (a.listing.address.toBase58() < b.listing.address.toBase58() ? -1 : 1)
    );
  });
}

export interface VisibleListings {
  readonly shown: readonly MarketListing[];
  /** Listings by other sellers that failed the checks and are left out. */
  readonly hiddenCount: number;
  /** Listings a rarity filter can't place because their label couldn't be read. */
  readonly unreadCount: number;
}

/** Applies the checks, the rarity filter and the sort for one viewer. */
export function selectListings(
  items: readonly MarketListing[],
  options: {
    readonly viewer: PublicKey | null;
    readonly rarity: RarityFilter;
    readonly sort: MarketSort;
    readonly rarityOf: (item: MarketListing) => RarityKey | null;
  },
): VisibleListings {
  const offered = items.filter((item) => listingAction(item, options.viewer) !== "none");
  const shown =
    options.rarity === "all"
      ? offered
      : offered.filter((item) => options.rarityOf(item) === options.rarity);
  return {
    shown: sortListings(shown, options.sort),
    hiddenCount: items.length - offered.length,
    unreadCount:
      options.rarity === "all"
        ? 0
        : offered.filter((item) => options.rarityOf(item) === null).length,
  };
}
