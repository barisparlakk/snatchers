import { Connection, PublicKey } from "@solana/web3.js";
import {
  buildBuyListingIx,
  buildCancelListingIx,
  buildListIx,
  fetchListings,
  MPL_CORE_PROGRAM_ID,
  type ListingRecord,
  type TransactionSigner,
} from "sdk";
import type { ChainConfig } from "../wallet/cluster";
import { oneAtATime, sendInstruction, type TxOutcome, type TxStage } from "../wallet/send";
import {
  ASSET_AUTHORITY_ADDRESS_OFFSET,
  ASSET_AUTHORITY_KIND_OFFSET,
  ASSET_KEY_OFFSET,
  ASSET_OWNER_OFFSET,
  ASSET_V1_KEY_B58,
  COLLECTION_AUTHORITY_B58,
  decodeCoreAsset,
  isInCollection,
  type CoreAsset,
} from "./coreAsset";
import { checkListing, type MarketListing, type OwnedCreature } from "./listings";
import { fetchCreatureMetadata, type CreatureMetadata } from "./metadata";

const RPC_TIMEOUT_MS = 15_000;
/** `getMultipleAccounts` limit. */
const ACCOUNTS_PER_REQUEST = 100;

export type MarketAction =
  | { readonly kind: "list"; readonly asset: PublicKey; readonly priceLamports: bigint }
  | { readonly kind: "buy"; readonly listing: ListingRecord }
  | { readonly kind: "cancel"; readonly listing: ListingRecord };

/** Everything the creature and market pages read or do. The sample pages have their own. */
export interface CreatureSource {
  loadMarket(): Promise<MarketListing[]>;
  loadOwned(owner: PublicKey): Promise<OwnedCreature[]>;
  loadListedBy(seller: PublicKey): Promise<MarketListing[]>;
  loadMetadata(uri: string): Promise<CreatureMetadata | null>;
  submit(
    signer: TransactionSigner,
    action: MarketAction,
    onStage: (stage: TxStage) => void,
  ): Promise<TxOutcome>;
}

function tryDecode(data: Uint8Array): CoreAsset | null {
  try {
    return decodeCoreAsset(data);
  } catch {
    return null;
  }
}

export async function loadOwnedCreatures(
  connection: Pick<Connection, "getProgramAccounts">,
  owner: PublicKey,
  collection: PublicKey,
): Promise<OwnedCreature[]> {
  const accounts = await connection.getProgramAccounts(MPL_CORE_PROGRAM_ID, {
    filters: [
      { memcmp: { offset: ASSET_KEY_OFFSET, bytes: ASSET_V1_KEY_B58 } },
      { memcmp: { offset: ASSET_OWNER_OFFSET, bytes: owner.toBase58() } },
      { memcmp: { offset: ASSET_AUTHORITY_KIND_OFFSET, bytes: COLLECTION_AUTHORITY_B58 } },
      { memcmp: { offset: ASSET_AUTHORITY_ADDRESS_OFFSET, bytes: collection.toBase58() } },
    ],
  });

  const owned: OwnedCreature[] = [];
  for (const { pubkey, account } of accounts) {
    const asset = tryDecode(account.data);
    // The filters already select these. An RPC that ignores one must not add creatures.
    if (asset?.owner.equals(owner) && isInCollection(asset, collection)) {
      owned.push({ address: pubkey, ...asset });
    }
  }
  return owned.sort((a, b) => (a.address.toBase58() < b.address.toBase58() ? -1 : 1));
}

export async function loadCheckedListings(
  connection: Connection,
  collection: PublicKey,
  seller?: PublicKey,
): Promise<MarketListing[]> {
  const listings = await fetchListings(connection, { seller });
  const checked: MarketListing[] = [];
  for (let start = 0; start < listings.length; start += ACCOUNTS_PER_REQUEST) {
    const batch = listings.slice(start, start + ACCOUNTS_PER_REQUEST);
    const accounts = await connection.getMultipleAccountsInfo(batch.map((entry) => entry.asset));
    batch.forEach((listing, index) => {
      const account = accounts[index];
      const asset = account?.owner.equals(MPL_CORE_PROGRAM_ID) ? tryDecode(account.data) : null;
      checked.push(checkListing(listing, asset, collection));
    });
  }
  return checked;
}

export function buildMarketInstruction(
  action: MarketAction,
  signer: PublicKey,
  collection: PublicKey,
) {
  switch (action.kind) {
    case "list":
      return buildListIx({
        seller: signer,
        collection,
        asset: action.asset,
        priceLamports: action.priceLamports,
      });
    case "buy":
      return buildBuyListingIx({
        buyer: signer,
        seller: action.listing.seller,
        collection,
        asset: action.listing.asset,
        expectedPriceLamports: action.listing.priceLamports,
      });
    case "cancel":
      return buildCancelListingIx({ seller: signer, collection, asset: action.listing.asset });
  }
}

export function createChainSource(config: ChainConfig): CreatureSource {
  const collection = new PublicKey(config.collection);
  const connection = new Connection(config.rpcUrl, {
    commitment: "confirmed",
    disableRetryOnRateLimit: true,
    fetch: (input, init) =>
      fetch(input, { ...init, signal: AbortSignal.timeout(RPC_TIMEOUT_MS) }),
  });

  return {
    loadMarket: () => loadCheckedListings(connection, collection),
    loadOwned: (owner) => loadOwnedCreatures(connection, owner, collection),
    loadListedBy: (seller) => loadCheckedListings(connection, collection, seller),
    loadMetadata: (uri) => fetchCreatureMetadata(uri),
    submit: oneAtATime((signer, action, onStage) =>
      sendInstruction({
        connection,
        cluster: config.cluster,
        signer,
        instruction: buildMarketInstruction(action, signer.publicKey, collection),
        onStage,
      }),
    ),
  };
}
