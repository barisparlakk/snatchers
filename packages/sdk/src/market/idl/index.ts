import type { BorshCoder as BorshCoderType, Idl, Provider } from "@coral-xyz/anchor";
import type { Connection } from "@solana/web3.js";
import { BorshCoder, Program } from "../../anchor.js";
import rawIdl from "./snatchers_market.json" with { type: "json" };
import type { SnatchersMarket } from "./snatchers_market.js";

export type { SnatchersMarket } from "./snatchers_market.js";

/** Raw Anchor IDL JSON generated from the snatchers-market program. */
export const SNATCHERS_MARKET_IDL: Idl = rawIdl as unknown as Idl;

let cachedCamelIdl: SnatchersMarket | undefined;
let cachedCoder: BorshCoderType | undefined;

/**
 * Returns the camelCase IDL normalized by Anchor's `Program` constructor so
 * account and instruction names match `SnatchersMarket` TypeScript definitions.
 */
export function getMarketCamelCaseIdl(): SnatchersMarket {
  if (!cachedCamelIdl) {
    const program = new Program<SnatchersMarket>(
      SNATCHERS_MARKET_IDL as unknown as SnatchersMarket,
      { connection: null as unknown as Connection } as Provider,
    );
    cachedCamelIdl = program.idl;
  }
  return cachedCamelIdl;
}

/**
 * Returns a shared `BorshCoder` bound to the camelCase snatchers-market IDL.
 */
export function getMarketCoder(): BorshCoderType {
  if (!cachedCoder) {
    cachedCoder = new BorshCoder(getMarketCamelCaseIdl() as unknown as Idl);
  }
  return cachedCoder;
}

/**
 * Creates a fresh `BorshCoder` bound to the camelCase snatchers-market IDL (or a custom IDL).
 */
export function createMarketCoder(idl?: Idl): BorshCoderType {
  if (!idl) {
    return new BorshCoder(getMarketCamelCaseIdl() as unknown as Idl);
  }
  const program = new Program(idl, { connection: null as unknown as Connection } as Provider);
  return new BorshCoder(program.idl);
}
