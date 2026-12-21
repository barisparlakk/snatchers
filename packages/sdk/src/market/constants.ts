import { PublicKey } from "@solana/web3.js";
import { SNATCHERS_MARKET_IDL } from "./idl/index.js";

const encoder = new TextEncoder();

/** Onchain program ID for the `snatchers-market` L1 marketplace program. */
export const SNATCHERS_MARKET_PROGRAM_ID = new PublicKey(SNATCHERS_MARKET_IDL.address);

/** Metaplex Core program ID used by `snatchers-market` escrow CPI transfers. */
export const MPL_CORE_PROGRAM_ID = new PublicKey("CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d");

/** PDA seed prefix for `Listing` accounts (`["listing", asset]`). */
export const LISTING_SEED: Uint8Array = encoder.encode("listing");

/** Byte offset of `Listing.seller` inside the serialized account data (after the 8-byte discriminator). */
export const LISTING_SELLER_OFFSET = 8;

/** Byte offset of `Listing.asset` inside the serialized account data (`8 + 32`). */
export const LISTING_ASSET_OFFSET = 40;

/** Total serialized byte length of a `Listing` account (`8 + 32 + 32 + 8 + 8 + 1`). */
export const LISTING_ACCOUNT_SIZE = 89;
