import { Buffer } from "buffer";
import type { IdlAccounts } from "@coral-xyz/anchor";
import type {
  Commitment,
  Connection,
  GetProgramAccountsConfig,
  GetProgramAccountsFilter,
  PublicKey,
} from "@solana/web3.js";
import { BN, utils } from "../anchor.js";
import {
  LISTING_SELLER_OFFSET,
  SNATCHERS_MARKET_PROGRAM_ID,
} from "./constants.js";
import { getMarketCoder, SNATCHERS_MARKET_IDL, type SnatchersMarket } from "./idl/index.js";
import { findListingPda } from "./pda.js";

const MAX_U64 = 0xffff_ffff_ffff_ffffn;
const MIN_I64 = -(1n << 63n);
const MAX_I64 = (1n << 63n) - 1n;

type RawListingAccount = IdlAccounts<SnatchersMarket>["listing"];

const listingIdlAccount = (SNATCHERS_MARKET_IDL.accounts ?? []).find(
  (account) => account.name.toLowerCase() === "listing",
);
if (!listingIdlAccount?.discriminator) {
  throw new Error("Listing discriminator missing from snatchers-market IDL");
}

/** 8-byte Anchor account discriminator for `Listing`. */
export const LISTING_DISCRIMINATOR: Uint8Array = Uint8Array.from(listingIdlAccount.discriminator);

/** Base58-encoded 8-byte Anchor discriminator for `Listing`, used in RPC `memcmp` filters. */
export const LISTING_DISCRIMINATOR_B58: string = utils.bytes.bs58.encode(LISTING_DISCRIMINATOR);

/** Decoded onchain `Listing` account with `bigint` lamports and timestamp. */
export interface ListingAccount {
  readonly seller: PublicKey;
  readonly asset: PublicKey;
  readonly priceLamports: bigint;
  readonly createdAt: bigint;
  readonly bump: number;
}

/** Decoded `Listing` account paired with its PDA address. */
export interface ListingRecord extends ListingAccount {
  readonly address: PublicKey;
}

export interface FetchListingOptions {
  commitment?: Commitment;
  programId?: PublicKey;
}

export interface FetchListingsOptions {
  seller?: PublicKey;
  commitment?: Commitment;
  programId?: PublicKey;
}

function toBuffer(data: Uint8Array | Buffer): Buffer {
  return Buffer.isBuffer(data) ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
}

function assertU64BigInt(value: bigint, label: string): bigint {
  if (typeof value !== "bigint") {
    throw new TypeError(`Expected bigint for ${label}, got ${typeof value}`);
  }
  if (value < 0n || value > MAX_U64) {
    throw new RangeError(`u64 out of range for ${label}: ${value.toString()}`);
  }
  return value;
}

function assertI64BigInt(value: bigint, label: string): bigint {
  if (typeof value !== "bigint") {
    throw new TypeError(`Expected bigint for ${label}, got ${typeof value}`);
  }
  if (value < MIN_I64 || value > MAX_I64) {
    throw new RangeError(`i64 out of range for ${label}: ${value.toString()}`);
  }
  return value;
}

function assertU8(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 0 || value > 255) {
    throw new RangeError(`Expected u8 integer for ${label}, got ${String(value)}`);
  }
  return value;
}

/** Decodes raw `Listing` account bytes into a typed object with `bigint` lamports. */
export function decodeListing(data: Uint8Array | Buffer): ListingAccount {
  const raw = getMarketCoder().accounts.decode<RawListingAccount>("listing", toBuffer(data));
  return {
    seller: raw.seller,
    asset: raw.asset,
    priceLamports: BigInt(raw.priceLamports.toString(10)),
    createdAt: BigInt(raw.createdAt.toString(10)),
    bump: raw.bump,
  };
}

/** Encodes a `ListingAccount` (including its 8-byte Anchor discriminator). */
export async function encodeListing(listing: ListingAccount): Promise<Buffer> {
  const priceLamports = assertU64BigInt(listing.priceLamports, "priceLamports");
  const createdAt = assertI64BigInt(listing.createdAt, "createdAt");
  const bump = assertU8(listing.bump, "bump");
  return getMarketCoder().accounts.encode("listing", {
    seller: listing.seller,
    asset: listing.asset,
    priceLamports: new BN(priceLamports.toString(10)),
    createdAt: new BN(createdAt.toString(10)),
    bump,
  });
}

/**
 * Fetches and decodes the active `Listing` PDA for a Metaplex Core `asset`,
 * or returns `null` if no listing exists or the account fails to decode.
 */
export async function fetchListing(
  connection: Connection,
  asset: PublicKey,
  options: FetchListingOptions = {},
): Promise<ListingRecord | null> {
  const programId = options.programId ?? SNATCHERS_MARKET_PROGRAM_ID;
  const [address] = findListingPda(asset, programId);
  return fetchListingByAddress(connection, address, { commitment: options.commitment });
}

/**
 * Fetches and decodes a `Listing` account directly by its PDA address,
 * or returns `null` if the account does not exist or fails to decode.
 */
export async function fetchListingByAddress(
  connection: Connection,
  listingAddress: PublicKey,
  options: Omit<FetchListingOptions, "programId"> = {},
): Promise<ListingRecord | null> {
  const info = await connection.getAccountInfo(listingAddress, options.commitment);
  if (!info) {
    return null;
  }
  try {
    return {
      address: listingAddress,
      ...decodeListing(info.data),
    };
  } catch {
    return null;
  }
}

/**
 * Fetches all active `Listing` accounts via `getProgramAccounts` using `memcmp`
 * filters on the `Listing` discriminator (and optionally `seller`). Accounts that
 * fail to decode are skipped.
 */
export async function fetchListings(
  connection: Connection,
  options: FetchListingsOptions = {},
): Promise<ListingRecord[]> {
  const programId = options.programId ?? SNATCHERS_MARKET_PROGRAM_ID;
  const filters: GetProgramAccountsFilter[] = [
    {
      memcmp: {
        offset: 0,
        bytes: LISTING_DISCRIMINATOR_B58,
      },
    },
  ];

  if (options.seller) {
    filters.push({
      memcmp: {
        offset: LISTING_SELLER_OFFSET,
        bytes: options.seller.toBase58(),
      },
    });
  }

  const config: GetProgramAccountsConfig = { filters };
  if (options.commitment !== undefined) {
    config.commitment = options.commitment;
  }

  const accounts = await connection.getProgramAccounts(programId, config);
  const listings: ListingRecord[] = [];
  for (const { pubkey, account } of accounts) {
    try {
      const decoded = decodeListing(account.data);
      listings.push({
        address: pubkey,
        ...decoded,
      });
    } catch {
      // Skip malformed or unparseable accounts returned by RPC.
    }
  }
  return listings;
}
