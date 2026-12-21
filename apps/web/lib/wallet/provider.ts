import { PublicKey, type Transaction, type VersionedTransaction } from "@solana/web3.js";
import type { TransactionSigner } from "sdk";

/** The part of the Phantom-style injected provider this app uses. */
export interface InjectedProvider {
  readonly publicKey: { toString(): string } | null;
  connect(options?: { onlyIfTrusted?: boolean }): Promise<unknown>;
  disconnect(): Promise<void>;
  signTransaction<T extends Transaction | VersionedTransaction>(tx: T): Promise<T>;
  on(event: string, handler: (...args: never[]) => void): unknown;
}

interface WalletGlobals {
  readonly phantom?: { readonly solana?: unknown };
  readonly solana?: unknown;
}

function isProvider(value: unknown): value is InjectedProvider {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return ["connect", "disconnect", "signTransaction", "on"].every(
    (method) => typeof candidate[method] === "function",
  );
}

export function getInjectedProvider(scope: object = globalThis): InjectedProvider | null {
  const globals = scope as WalletGlobals;
  const provider = globals.phantom?.solana ?? globals.solana;
  return isProvider(provider) ? provider : null;
}

export type WalletErrorCode = "rejected" | "not-connected" | "account-changed" | "failed";

export class WalletError extends Error {
  constructor(
    readonly code: WalletErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "WalletError";
  }
}

/** EIP-1193 style code wallets use when the person declines a prompt. */
const USER_REJECTED_CODE = 4001;

export function toWalletError(err: unknown): WalletError {
  if (err instanceof WalletError) return err;
  const record = typeof err === "object" && err !== null ? (err as Record<string, unknown>) : {};
  const message = typeof record.message === "string" ? record.message : "";
  if (record.code === USER_REJECTED_CODE || /reject|denied|declined/i.test(message)) {
    return new WalletError("rejected", "Request declined in the wallet.", { cause: err });
  }
  return new WalletError("failed", message || "The wallet didn't respond.", { cause: err });
}

export type WalletSnapshot =
  | { readonly status: "detecting" }
  | { readonly status: "not-installed" }
  | { readonly status: "disconnected"; readonly notice: string | null }
  | { readonly status: "connecting" }
  | { readonly status: "connected"; readonly signer: TransactionSigner };

export interface WalletStore {
  getSnapshot(): WalletSnapshot;
  subscribe(listener: () => void): () => void;
  /** Finds the wallet and reconnects silently if this site was approved before. */
  start(): Promise<void>;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
}

export const DETECTING: WalletSnapshot = { status: "detecting" };

const DETECT_ATTEMPTS = 10;
const DETECT_INTERVAL_MS = 100;

function readPublicKey(provider: InjectedProvider): PublicKey | null {
  // Rebuilt from text because the wallet bundles its own PublicKey class.
  return provider.publicKey ? new PublicKey(provider.publicKey.toString()) : null;
}

function createSigner(provider: InjectedProvider, publicKey: PublicKey): TransactionSigner {
  return {
    publicKey,
    async signTransaction(tx) {
      const current = readPublicKey(provider);
      if (!current) throw new WalletError("not-connected", "The wallet is disconnected.");
      if (!current.equals(publicKey)) {
        throw new WalletError("account-changed", "The wallet switched to another account.");
      }
      try {
        return await provider.signTransaction(tx);
      } catch (err) {
        throw toWalletError(err);
      }
    },
  };
}

export function createWalletStore(
  options: {
    findProvider?: () => InjectedProvider | null;
    wait?: (ms: number) => Promise<void>;
  } = {},
): WalletStore {
  const findProvider = options.findProvider ?? (() => getInjectedProvider());
  const wait = options.wait ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  const listeners = new Set<() => void>();
  let snapshot: WalletSnapshot = DETECTING;
  let provider: InjectedProvider | null = null;
  let started: Promise<void> | null = null;

  function set(next: WalletSnapshot): void {
    snapshot = next;
    for (const listener of listeners) listener();
  }

  function setDisconnected(notice: string | null = null): void {
    set({ status: "disconnected", notice });
  }

  /** Publishes the provider's current account. Keeps the snapshot when nothing changed. */
  function syncAccount(source: InjectedProvider, noticeIfMissing: string | null): void {
    const publicKey = readPublicKey(source);
    if (!publicKey) {
      setDisconnected(noticeIfMissing);
    } else if (snapshot.status !== "connected" || !snapshot.signer.publicKey.equals(publicKey)) {
      set({ status: "connected", signer: createSigner(source, publicKey) });
    }
  }

  function attach(): InjectedProvider | null {
    if (provider) return provider;
    const found = findProvider();
    if (!found) return null;
    provider = found;
    found.on("disconnect", () => setDisconnected());
    found.on("accountChanged", () =>
      syncAccount(found, "Your wallet switched to an account that isn't connected here."),
    );
    return found;
  }

  async function detect(): Promise<void> {
    for (let attempt = 0; attempt < DETECT_ATTEMPTS && !attach(); attempt += 1) {
      await wait(DETECT_INTERVAL_MS);
    }
    if (snapshot.status !== "detecting") return;
    if (!provider) {
      set({ status: "not-installed" });
      return;
    }
    try {
      await provider.connect({ onlyIfTrusted: true });
      syncAccount(provider, null);
    } catch {
      // Not approved for this site yet. The person connects with the button.
      if (snapshot.status === "detecting") setDisconnected();
    }
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start() {
      started ??= detect();
      return started;
    },
    async connect() {
      if (snapshot.status === "connecting" || snapshot.status === "connected") return;
      const target = attach();
      if (!target) {
        set({ status: "not-installed" });
        return;
      }
      set({ status: "connecting" });
      try {
        await target.connect();
        syncAccount(target, "The wallet didn't share an account. Try again.");
      } catch (err) {
        const { code } = toWalletError(err);
        setDisconnected(
          code === "rejected"
            ? "You declined the connection in your wallet."
            : "The wallet couldn't connect. Unlock it and try again.",
        );
      }
    },
    async disconnect() {
      try {
        await provider?.disconnect();
      } catch {
        // The page forgets the account even if the wallet fails to.
      }
      setDisconnected();
    },
  };
}
