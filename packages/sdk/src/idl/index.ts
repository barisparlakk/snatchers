import type { BorshCoder as BorshCoderType, Idl, Provider } from "@coral-xyz/anchor";
import type { Connection } from "@solana/web3.js";
import { BorshCoder, Program } from "../anchor.js";
import rawIdl from "./snatchers.json" with { type: "json" };
import type { Snatchers } from "./snatchers.js";

export type { Snatchers } from "./snatchers.js";

/** Raw Anchor IDL JSON generated from the snatchers program. */
export const SNATCHERS_IDL: Idl = rawIdl as unknown as Idl;

let cachedCamelIdl: Snatchers | undefined;
let cachedCoder: BorshCoderType | undefined;

/**
 * Returns the camelCase IDL normalized by Anchor's `Program` constructor so
 * account and instruction names match `Snatchers` TypeScript definitions.
 */
export function getCamelCaseIdl(): Snatchers {
  if (!cachedCamelIdl) {
    const program = new Program<Snatchers>(
      SNATCHERS_IDL as unknown as Snatchers,
      { connection: null as unknown as Connection } as Provider,
    );
    cachedCamelIdl = program.idl;
  }
  return cachedCamelIdl;
}

/**
 * Returns a shared `BorshCoder` bound to the camelCase Snatchers IDL.
 */
export function getSnatchersCoder(): BorshCoderType {
  if (!cachedCoder) {
    cachedCoder = new BorshCoder(getCamelCaseIdl() as unknown as Idl);
  }
  return cachedCoder;
}

/**
 * Creates a fresh `BorshCoder` bound to the camelCase Snatchers IDL (or a custom IDL).
 */
export function createSnatchersCoder(idl?: Idl): BorshCoderType {
  if (!idl) {
    return new BorshCoder(getCamelCaseIdl() as unknown as Idl);
  }
  const program = new Program(idl, { connection: null as unknown as Connection } as Provider);
  return new BorshCoder(program.idl);
}
