import { Transaction } from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";
import { key } from "../assets/testing";
import {
  createWalletStore,
  getInjectedProvider,
  toWalletError,
  type InjectedProvider,
} from "./provider";

const rejected = { code: 4001, message: "User rejected the request." };

class FakeProvider implements InjectedProvider {
  publicKey: { toString(): string } | null = null;
  trusted = false;
  reject = false;
  account = key(1);
  prompts = 0;
  private readonly handlers = new Map<string, () => void>();

  async connect(options?: { onlyIfTrusted?: boolean }) {
    if (!options?.onlyIfTrusted) this.prompts += 1;
    if (options?.onlyIfTrusted ? !this.trusted : this.reject) throw rejected;
    this.publicKey = { toString: () => this.account.toBase58() };
  }
  async disconnect() {
    this.publicKey = null;
    this.handlers.get("disconnect")?.();
  }
  signed = 0;
  async signTransaction<T>(tx: T): Promise<T> {
    this.signed += 1;
    return tx;
  }
  on(event: string, handler: () => void) {
    this.handlers.set(event, handler);
  }
  switchTo(account: typeof this.account | null) {
    this.publicKey = account && { toString: () => account.toBase58() };
    this.handlers.get("accountChanged")?.();
  }
}

function setup(provider: FakeProvider | null) {
  return createWalletStore({ findProvider: () => provider, wait: async () => undefined });
}

function connectedKey(store: ReturnType<typeof setup>): string | null {
  const snapshot = store.getSnapshot();
  return snapshot.status === "connected" ? snapshot.signer.publicKey.toBase58() : null;
}

describe("getInjectedProvider", () => {
  it("prefers window.phantom.solana, then window.solana, and ignores anything else", () => {
    const phantom = new FakeProvider();
    const other = new FakeProvider();
    expect(getInjectedProvider({ phantom: { solana: phantom }, solana: other })).toBe(phantom);
    expect(getInjectedProvider({ solana: other })).toBe(other);
    expect(getInjectedProvider({ solana: { connect: true } })).toBeNull();
    expect(getInjectedProvider({})).toBeNull();
  });
});

describe("wallet store", () => {
  it("reports a missing wallet after waiting for injection", async () => {
    const store = setup(null);
    expect(store.getSnapshot().status).toBe("detecting");
    await store.start();
    expect(store.getSnapshot().status).toBe("not-installed");
  });

  it("finds a wallet that is injected late", async () => {
    const provider = new FakeProvider();
    let looks = 0;
    const store = createWalletStore({
      findProvider: () => ((looks += 1) > 3 ? provider : null),
      wait: async () => undefined,
    });
    await store.start();
    expect(store.getSnapshot().status).toBe("disconnected");
  });

  it("reconnects silently only when the site is already trusted", async () => {
    const provider = new FakeProvider();
    provider.trusted = true;
    const store = setup(provider);
    await store.start();
    expect(connectedKey(store)).toBe(key(1).toBase58());
    expect(provider.prompts).toBe(0);
  });

  it("explains a declined connection and connects on the next try", async () => {
    const provider = new FakeProvider();
    provider.reject = true;
    const store = setup(provider);
    await store.start();
    await store.connect();
    expect(store.getSnapshot()).toMatchObject({
      status: "disconnected",
      notice: expect.stringContaining("declined"),
    });
    provider.reject = false;
    await store.connect();
    expect(connectedKey(store)).toBe(key(1).toBase58());
  });

  it("prompts once when connect is pressed twice", async () => {
    const provider = new FakeProvider();
    const store = setup(provider);
    await store.start();
    await Promise.all([store.connect(), store.connect()]);
    expect(provider.prompts).toBe(1);
  });

  it("follows account changes and notifies subscribers", async () => {
    const provider = new FakeProvider();
    const store = setup(provider);
    await store.start();
    await store.connect();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    provider.switchTo(key(2));
    expect(connectedKey(store)).toBe(key(2).toBase58());
    provider.switchTo(null);
    expect(store.getSnapshot()).toMatchObject({ status: "disconnected" });
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    await store.disconnect();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("refuses to sign with another account than the one the signer was made for", async () => {
    const provider = new FakeProvider();
    const store = setup(provider);
    await store.start();
    await store.connect();
    const snapshot = store.getSnapshot();
    if (snapshot.status !== "connected") throw new Error("expected a connected wallet");
    const tx = new Transaction();
    await expect(snapshot.signer.signTransaction(tx)).resolves.toBe(tx);
    provider.switchTo(key(2));
    await expect(snapshot.signer.signTransaction(tx)).rejects.toMatchObject({
      code: "account-changed",
    });
    provider.switchTo(null);
    await expect(snapshot.signer.signTransaction(tx)).rejects.toMatchObject({
      code: "not-connected",
    });
    expect(provider.signed).toBe(1);
  });
});

describe("toWalletError", () => {
  it("recognises a declined prompt by code or message", () => {
    expect(toWalletError(rejected).code).toBe("rejected");
    expect(toWalletError(new Error("User rejected the request")).code).toBe("rejected");
    expect(toWalletError(new Error("Locked")).code).toBe("failed");
    expect(toWalletError(undefined).code).toBe("failed");
  });
});
