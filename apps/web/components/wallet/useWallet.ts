"use client";

import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { TransactionSigner } from "sdk";
import {
  chooseAccount,
  createGuestStore,
  NO_GUEST,
  type AccountKind,
} from "../../lib/wallet/account";
import { createWalletStore, DETECTING, type WalletSnapshot } from "../../lib/wallet/provider";

/** One store per tab, so moving between pages keeps the connection. */
const walletStore = createWalletStore();
const guestStore = createGuestStore();

const NEVER_CHANGES = () => () => undefined;

export interface WalletHandle {
  /** State of the account in use. A guest account is always connected. */
  readonly snapshot: WalletSnapshot;
  readonly signer: TransactionSigner | null;
  readonly account: AccountKind;
  /** True when the browser holds a guest key and a wallet, so the person can pick. */
  readonly canSwitch: boolean;
  /** True for a visitor with neither a guest key nor a connected wallet. */
  readonly canStartAsGuest: boolean;
  switchTo(account: AccountKind): void;
  connect(): void;
  disconnect(): void;
}

/**
 * The account that acts on this page: the guest key of this browser or the injected wallet. On
 * sample pages pass `sample: true`: neither is touched and `sampleSigner` is shown as connected
 * once it is loaded.
 */
export function useWallet(sample: boolean, sampleSigner: TransactionSigner | null): WalletHandle {
  const live = useSyncExternalStore(
    walletStore.subscribe,
    walletStore.getSnapshot,
    () => DETECTING,
  );
  const guest = useSyncExternalStore(
    sample ? NEVER_CHANGES : guestStore.subscribe,
    guestStore.getSnapshot,
    () => NO_GUEST,
  );

  useEffect(() => {
    if (!sample) void walletStore.start();
  }, [sample]);

  return useMemo(() => {
    let snapshot = live;
    let choice = chooseAccount(guest, live);
    if (sample) {
      snapshot = sampleSigner ? { status: "connected", signer: sampleSigner } : DETECTING;
      choice = { account: "wallet", canSwitch: false };
    } else if (choice.account === "guest" && guest.signer) {
      snapshot = { status: "connected", signer: guest.signer };
    }
    return {
      ...choice,
      snapshot,
      signer: snapshot.status === "connected" ? snapshot.signer : null,
      canStartAsGuest:
        !guest.signer &&
        (snapshot.status === "not-installed" || snapshot.status === "disconnected"),
      switchTo: guestStore.prefer,
      connect: () => void (sample || walletStore.connect()),
      disconnect: () => void (sample || walletStore.disconnect()),
    };
  }, [live, guest, sample, sampleSigner]);
}
