import { PublicKey } from "@solana/web3.js";
import { SNATCHERS_PROGRAM_ID } from "../constants.js";
import { findConfigPda } from "../pda.js";
import { LISTING_SEED, SNATCHERS_MARKET_PROGRAM_ID } from "./constants.js";

/** Derives a `Listing` escrow PDA (`["listing", asset]`). */
export function findListingPda(
  asset: PublicKey,
  programId: PublicKey = SNATCHERS_MARKET_PROGRAM_ID,
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([LISTING_SEED, asset.toBytes()], programId);
}

/**
 * Derives the Snatchers game `Config` PDA (`["config"]`, owned by `snatchers`)
 * verified by `snatchers-market`'s `list` instruction.
 */
export function findMarketConfigPda(
  snatchersProgramId: PublicKey = SNATCHERS_PROGRAM_ID,
): [PublicKey, number] {
  return findConfigPda(snatchersProgramId);
}
