import { createKeypairSigner, type TransactionSigner } from "sdk";
import { BURNER_STORAGE_KEY, browserStorage, readBurner } from "../onboarding/burner";
import { WalletError, type WalletSnapshot } from "./provider";

/** Who acts on the creature pages: the key a guest plays with, or an installed wallet. */
export type AccountKind = "guest" | "wallet";

export const ACCOUNT_STORAGE_KEY = "snatchers:account";

export interface GuestSnapshot {
  readonly signer: TransactionSigner | null;
  /** What the person picked with the switch, null before they ever did. */
  readonly preferred: AccountKind | null;
}

export const NO_GUEST: GuestSnapshot = { signer: null, preferred: null };

export interface GuestStore {
  getSnapshot(): GuestSnapshot;
  subscribe(listener: () => void): () => void;
  prefer(kind: AccountKind): void;
}

type AccountStorage = Pick<Storage, "getItem" | "setItem">;
type StorageEvents = Pick<EventTarget, "addEventListener" | "removeEventListener">;

/** Signs only while the browser still holds the key: without it a listing can't be cancelled. */
function createGuestSigner(
  storage: AccountStorage | undefined,
  publicKey: TransactionSigner["publicKey"],
): TransactionSigner {
  return {
    publicKey,
    async signTransaction(tx) {
      const burner = readBurner(storage);
      if (!burner?.publicKey.equals(publicKey)) {
        throw new WalletError("account-changed", "The guest account is no longer in this browser.");
      }
      return createKeypairSigner(burner).signTransaction(tx);
    },
  };
}

function readPreference(storage: AccountStorage | undefined): AccountKind | null {
  try {
    const value = storage?.getItem(ACCOUNT_STORAGE_KEY);
    return value === "guest" || value === "wallet" ? value : null;
  } catch {
    return null;
  }
}

/** Follows the guest key in this browser. Reads it only; playing as a guest is what creates it. */
export function createGuestStore(
  options: { storage?: AccountStorage; events?: StorageEvents } = {},
): GuestStore {
  const storage = () => options.storage ?? browserStorage();
  const events = () => options.events ?? globalThis;
  const listeners = new Set<() => void>();
  let snapshot = NO_GUEST;

  function set(next: GuestSnapshot): void {
    snapshot = next;
    for (const listener of listeners) listener();
  }

  /** Keeps the snapshot when nothing changed, so an open page doesn't reload its creatures. */
  function syncKey(): void {
    const publicKey = readBurner(storage())?.publicKey ?? null;
    const current = snapshot.signer?.publicKey ?? null;
    if (publicKey ? current?.equals(publicKey) : !current) return;
    set({ ...snapshot, signer: publicKey && createGuestSigner(storage(), publicKey) });
  }

  // Fires for changes made by other tabs. A null key means the whole storage was cleared.
  function onStorage(event: Event): void {
    const { key } = event as StorageEvent;
    if (key === null || key === BURNER_STORAGE_KEY) syncKey();
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      if (listeners.size === 0) {
        events().addEventListener("storage", onStorage);
        // A round played in this tab since the last visit sends no event.
        syncKey();
        const preferred = snapshot.preferred ?? readPreference(storage());
        if (preferred !== snapshot.preferred) set({ ...snapshot, preferred });
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) events().removeEventListener("storage", onStorage);
      };
    },
    prefer(kind) {
      set({ ...snapshot, preferred: kind });
      try {
        storage()?.setItem(ACCOUNT_STORAGE_KEY, kind);
      } catch {
        // Storage is full or blocked: the choice lasts for this page only.
      }
    },
  };
}

export interface AccountChoice {
  readonly account: AccountKind;
  /** True when both a guest key and a wallet are there to choose from. */
  readonly canSwitch: boolean;
}

/**
 * A guest key works without a click, so it wins until the person picks the wallet. A remembered
 * wallet that is gone from this browser gives way to the guest.
 */
export function chooseAccount(guest: GuestSnapshot, wallet: WalletSnapshot): AccountChoice {
  if (!guest.signer) return { account: "wallet", canSwitch: false };
  if (wallet.status === "not-installed") return { account: "guest", canSwitch: false };
  return { account: guest.preferred ?? "guest", canSwitch: wallet.status !== "detecting" };
}
