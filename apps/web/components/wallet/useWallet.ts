"use client";

import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { TransactionSigner } from "sdk";
import { createWalletStore, DETECTING, type WalletSnapshot } from "../../lib/wallet/provider";

/** One store per tab, so moving between pages keeps the connection. */
const walletStore = createWalletStore();

export interface WalletHandle {
  readonly snapshot: WalletSnapshot;
  readonly signer: TransactionSigner | null;
  connect(): void;
  disconnect(): void;
}

/**
 * Subscribes to the injected wallet. On sample pages pass `sample: true`: the real wallet is
 * never touched and `sampleSigner` is shown as connected once it is loaded.
 */
export function useWallet(sample: boolean, sampleSigner: TransactionSigner | null): WalletHandle {
  const live = useSyncExternalStore(
    walletStore.subscribe,
    walletStore.getSnapshot,
    () => DETECTING,
  );

  useEffect(() => {
    if (!sample) void walletStore.start();
  }, [sample]);

  return useMemo(() => {
    let snapshot = live;
    if (sample) {
      snapshot = sampleSigner ? { status: "connected", signer: sampleSigner } : DETECTING;
    }
    return {
      snapshot,
      signer: snapshot.status === "connected" ? snapshot.signer : null,
      connect: () => void (sample || walletStore.connect()),
      disconnect: () => void (sample || walletStore.disconnect()),
    };
  }, [live, sample, sampleSigner]);
}
