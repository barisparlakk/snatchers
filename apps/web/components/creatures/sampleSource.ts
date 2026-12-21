import { PublicKey } from "@solana/web3.js";
import { findListingPda, type ListingRecord, type TransactionSigner } from "sdk";
import { MUTATION_BY_ID, RARITY_BY_ID, SPECIES_BY_ID } from "shared";
import type { CoreAsset } from "../../lib/assets/coreAsset";
import { checkListing, type MarketListing, type OwnedCreature } from "../../lib/assets/listings";
import type { CreatureMetadata } from "../../lib/assets/metadata";
import type { CreatureSource } from "../../lib/assets/source";

/** Fixtures for `?mock=1`. Import this module only behind that check. */

export interface SampleSession {
  readonly source: CreatureSource;
  readonly signer: TransactionSigner;
}

function sampleKey(seed: number): PublicKey {
  let state = seed * 2654435761;
  return new PublicKey(
    Uint8Array.from({ length: 32 }, () => {
      state = (Math.imul(state, 1103515245) + 12345) >>> 0;
      return (state >>> 16) & 0xff;
    }),
  );
}

type Traits = readonly [species: number, rarity: number, mutation: number];

const VIEWER = sampleKey(1);
const COLLECTION = sampleKey(2);
const URI_PREFIX = "sample:";

function sampleAsset(owner: PublicKey, number: number, traits: Traits | null): CoreAsset {
  return {
    owner,
    updateAuthority: { kind: "collection", address: COLLECTION },
    name: `Creature #${number}`,
    uri: traits ? `${URI_PREFIX}${number},${traits.join(",")}` : `${URI_PREFIX}unreadable`,
    seq: null,
  };
}

function sampleMetadata(uri: string): CreatureMetadata | null {
  const [number, species, rarity, mutation] = uri.slice(URI_PREFIX.length).split(",").map(Number);
  if (species === undefined || rarity === undefined || mutation === undefined) return null;
  const speciesDef = SPECIES_BY_ID[species as keyof typeof SPECIES_BY_ID];
  const mutationDef = MUTATION_BY_ID[mutation as keyof typeof MUTATION_BY_ID];
  return {
    name: `${mutation === 0 ? "" : `${mutationDef.name} `}${speciesDef.name} #${number}`,
    imageUrl: null,
    species: speciesDef,
    rarity: RARITY_BY_ID[rarity as keyof typeof RARITY_BY_ID],
    mutation: mutationDef,
  };
}

interface SampleListing {
  readonly number: number;
  readonly seller: PublicKey;
  readonly traits: Traits;
  readonly lamports: bigint;
  readonly escrowed?: boolean;
}

const LISTINGS: readonly SampleListing[] = [
  { number: 118, seller: sampleKey(11), traits: [11, 3, 1], lamports: 4_200_000_000n },
  { number: 104, seller: sampleKey(12), traits: [9, 1, 0], lamports: 350_000_000n },
  { number: 97, seller: VIEWER, traits: [6, 2, 2], lamports: 1_250_000_000n },
  { number: 91, seller: sampleKey(11), traits: [2, 0, 3], lamports: 900_000_000n },
  { number: 76, seller: sampleKey(13), traits: [10, 2, 0], lamports: 1_100_000_000n },
  { number: 62, seller: sampleKey(14), traits: [0, 0, 0], lamports: 25_000_000n },
  { number: 40, seller: sampleKey(12), traits: [4, 1, 1], lamports: 480_500_000n },
  { number: 33, seller: sampleKey(15), traits: [7, 0, 0], lamports: 60_000_000n, escrowed: false },
];

/** The price of this listing changes once, on the first attempt to buy it. */
const REPRICED_NUMBER = 104;

const OWNED: readonly (readonly [number, Traits | null])[] = [
  [131, [8, 2, 1]],
  [125, [1, 0, 0]],
  [112, [5, 1, 3]],
  [88, null],
];

export function createSampleSession(): SampleSession {
  let repriced = false;

  const listings = (): MarketListing[] =>
    LISTINGS.map((entry) => {
      const asset = sampleKey(1000 + entry.number);
      const [address, bump] = findListingPda(asset);
      const listing: ListingRecord = {
        address,
        asset,
        seller: entry.seller,
        priceLamports:
          repriced && entry.number === REPRICED_NUMBER ? entry.lamports * 2n : entry.lamports,
        createdAt: BigInt(entry.number),
        bump,
      };
      const owner = entry.escrowed === false ? entry.seller : address;
      return checkListing(listing, sampleAsset(owner, entry.number, entry.traits), COLLECTION);
    });

  const source: CreatureSource = {
    loadMarket: async () => listings(),
    loadListedBy: async (seller) => listings().filter((item) => item.listing.seller.equals(seller)),
    loadOwned: async (): Promise<OwnedCreature[]> =>
      OWNED.map(([number, traits]) => ({
        address: sampleKey(1000 + number),
        ...sampleAsset(VIEWER, number, traits),
      })),
    loadMetadata: async (uri) => sampleMetadata(uri),
    submit: async (_signer, action, onStage) => {
      onStage("checking");
      await new Promise((resolve) => setTimeout(resolve, 700));
      const target = sampleKey(1000 + REPRICED_NUMBER);
      if (action.kind === "buy" && !repriced && action.listing.asset.equals(target)) {
        repriced = true;
        return { ok: false, kind: "price-changed" };
      }
      return { ok: false, kind: "sample" };
    },
  };

  return {
    source,
    signer: {
      publicKey: VIEWER,
      signTransaction: () => Promise.reject(new Error("The sample wallet can't sign")),
    },
  };
}
