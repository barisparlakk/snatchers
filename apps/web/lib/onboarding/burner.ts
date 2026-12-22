import { Keypair } from "@solana/web3.js";

/** Where the guest's key lives. It never leaves the browser. */
export const BURNER_STORAGE_KEY = "snatchers:guest-burner";

export function browserStorage(): Storage | undefined {
  try {
    return (globalThis as { localStorage?: Storage }).localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * The guest's stored key, or null when there is none or it can't be read. Never writes, so pages
 * outside the game can look for a guest without making one.
 */
export function readBurner(
  storage: Pick<Storage, "getItem"> | undefined = browserStorage(),
): Keypair | null {
  try {
    const raw = storage?.getItem(BURNER_STORAGE_KEY);
    return raw ? Keypair.fromSecretKey(Uint8Array.from(JSON.parse(raw) as number[])) : null;
  } catch {
    return null;
  }
}
