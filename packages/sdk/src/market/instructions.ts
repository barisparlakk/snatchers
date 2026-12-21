import type { Buffer } from "buffer";
import type { BN as BNType } from "@coral-xyz/anchor";
import {
  SystemProgram,
  TransactionInstruction,
  type AccountMeta,
  type PublicKey,
} from "@solana/web3.js";
import { BN } from "../anchor.js";
import { MPL_CORE_PROGRAM_ID, SNATCHERS_MARKET_PROGRAM_ID } from "./constants.js";
import { getMarketCoder } from "./idl/index.js";
import { findListingPda, findMarketConfigPda } from "./pda.js";

const MAX_U64 = 0xffff_ffff_ffff_ffffn;

function assertU64BigInt(value: bigint, label: string): bigint {
  if (typeof value !== "bigint") {
    throw new TypeError(`Expected bigint for ${label}, got ${typeof value}`);
  }
  if (value < 0n || value > MAX_U64) {
    throw new RangeError(`u64 out of range for ${label}: ${value.toString()}`);
  }
  return value;
}

function lamportsToBN(value: bigint, label: string): BNType {
  return new BN(assertU64BigInt(value, label).toString(10));
}

function encodeMarketInstructionData(name: string, args: Record<string, unknown>): Buffer {
  return getMarketCoder().instruction.encode(name, args);
}

export interface ListParams {
  seller: PublicKey;
  collection: PublicKey;
  asset: PublicKey;
  /** Listing price in lamports (`u64` bigint, never `number`). */
  priceLamports: bigint;
  /** Game `Config` PDA. Derived from `snatchersProgramId` if omitted. */
  config?: PublicKey;
  /** Listing PDA. Derived from `asset` and `programId` if omitted. */
  listing?: PublicKey;
  snatchersProgramId?: PublicKey;
  mplCoreProgram?: PublicKey;
  systemProgram?: PublicKey;
  programId?: PublicKey;
}

/** Builds the `list` instruction to escrow a Snatchers Core asset for sale at `priceLamports`. */
export function buildListIx(params: ListParams): TransactionInstruction {
  const programId = params.programId ?? SNATCHERS_MARKET_PROGRAM_ID;
  const config = params.config ?? findMarketConfigPda(params.snatchersProgramId)[0];
  const listing = params.listing ?? findListingPda(params.asset, programId)[0];
  const mplCoreProgram = params.mplCoreProgram ?? MPL_CORE_PROGRAM_ID;
  const systemProgram = params.systemProgram ?? SystemProgram.programId;

  const keys: AccountMeta[] = [
    { pubkey: params.seller, isSigner: true, isWritable: true },
    { pubkey: config, isSigner: false, isWritable: false },
    { pubkey: params.collection, isSigner: false, isWritable: false },
    { pubkey: params.asset, isSigner: false, isWritable: true },
    { pubkey: listing, isSigner: false, isWritable: true },
    { pubkey: mplCoreProgram, isSigner: false, isWritable: false },
    { pubkey: systemProgram, isSigner: false, isWritable: false },
  ];

  const data = encodeMarketInstructionData("list", {
    priceLamports: lamportsToBN(params.priceLamports, "priceLamports"),
  });

  return new TransactionInstruction({ programId, keys, data });
}

export interface BuyListingParams {
  buyer: PublicKey;
  seller: PublicKey;
  collection: PublicKey;
  asset: PublicKey;
  /**
   * Required exact listing price in lamports (`u64` bigint, never `number`).
   * Verified onchain against `Listing.price_lamports` to protect the buyer from a relist
   * at a higher price.
   */
  expectedPriceLamports: bigint;
  /** Listing PDA. Derived from `asset` and `programId` if omitted. */
  listing?: PublicKey;
  mplCoreProgram?: PublicKey;
  systemProgram?: PublicKey;
  programId?: PublicKey;
}

/** Builds the `buy_listing` instruction to purchase an escrowed asset at `expectedPriceLamports`. */
export function buildBuyListingIx(params: BuyListingParams): TransactionInstruction {
  const programId = params.programId ?? SNATCHERS_MARKET_PROGRAM_ID;
  const listing = params.listing ?? findListingPda(params.asset, programId)[0];
  const mplCoreProgram = params.mplCoreProgram ?? MPL_CORE_PROGRAM_ID;
  const systemProgram = params.systemProgram ?? SystemProgram.programId;

  const keys: AccountMeta[] = [
    { pubkey: params.buyer, isSigner: true, isWritable: true },
    { pubkey: params.seller, isSigner: false, isWritable: true },
    { pubkey: params.collection, isSigner: false, isWritable: false },
    { pubkey: params.asset, isSigner: false, isWritable: true },
    { pubkey: listing, isSigner: false, isWritable: true },
    { pubkey: mplCoreProgram, isSigner: false, isWritable: false },
    { pubkey: systemProgram, isSigner: false, isWritable: false },
  ];

  const data = encodeMarketInstructionData("buyListing", {
    expectedPriceLamports: lamportsToBN(params.expectedPriceLamports, "expectedPriceLamports"),
  });

  return new TransactionInstruction({ programId, keys, data });
}

export interface CancelListingParams {
  seller: PublicKey;
  collection: PublicKey;
  asset: PublicKey;
  /** Listing PDA. Derived from `asset` and `programId` if omitted. */
  listing?: PublicKey;
  mplCoreProgram?: PublicKey;
  systemProgram?: PublicKey;
  programId?: PublicKey;
}

/** Builds the `cancel_listing` instruction to return an escrowed asset and reclaim listing rent. */
export function buildCancelListingIx(params: CancelListingParams): TransactionInstruction {
  const programId = params.programId ?? SNATCHERS_MARKET_PROGRAM_ID;
  const listing = params.listing ?? findListingPda(params.asset, programId)[0];
  const mplCoreProgram = params.mplCoreProgram ?? MPL_CORE_PROGRAM_ID;
  const systemProgram = params.systemProgram ?? SystemProgram.programId;

  const keys: AccountMeta[] = [
    { pubkey: params.seller, isSigner: true, isWritable: true },
    { pubkey: params.collection, isSigner: false, isWritable: false },
    { pubkey: params.asset, isSigner: false, isWritable: true },
    { pubkey: listing, isSigner: false, isWritable: true },
    { pubkey: mplCoreProgram, isSigner: false, isWritable: false },
    { pubkey: systemProgram, isSigner: false, isWritable: false },
  ];

  const data = encodeMarketInstructionData("cancelListing", {});

  return new TransactionInstruction({ programId, keys, data });
}
