import { Keypair, Transaction } from "@solana/web3.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { key } from "../assets/testing";
import { BURNER_STORAGE_KEY, readBurner } from "../onboarding/burner";
import {
  ACCOUNT_STORAGE_KEY,
  chooseAccount,
  createGuestStore,
  type AccountKind,
  type GuestSnapshot,
} from "./account";
import type { WalletSnapshot } from "./provider";

/** Values that are in storage but are no usable key. */
const BROKEN = [
  "",
  "nope",
  "null",
  "{}",
  "[]",
  "[1,2,3]",
  JSON.stringify(Array(64).fill(7)),
  JSON.stringify("x".repeat(64)),
];

const signer = (seed: number) => ({ publicKey: key(seed), signTransaction: vi.fn() });
const stored = (burner: Keypair) => JSON.stringify(Array.from(burner.secretKey));

function setup(values: Record<string, string> = {}) {
  const entries = new Map(Object.entries(values));
  const storage = {
    getItem: vi.fn((name: string) => entries.get(name) ?? null),
    setItem: vi.fn((name: string, value: string) => void entries.set(name, value)),
  };
  const events = new EventTarget();
  /** What another tab does: change the storage, then the browser tells this one. */
  const fromOtherTab = (name: string | null, value: string | null) => {
    if (name === null) entries.clear();
    else if (value === null) entries.delete(name);
    else entries.set(name, value);
    events.dispatchEvent(Object.assign(new Event("storage"), { key: name }));
  };
  return { storage, events, entries, fromOtherTab, store: createGuestStore({ storage, events }) };
}

const guestKey = (snapshot: GuestSnapshot) => snapshot.signer?.publicKey.toBase58() ?? null;

afterEach(() => vi.unstubAllGlobals());

describe("readBurner", () => {
  it("reads the key a round was played with", () => {
    const burner = Keypair.generate();
    const { storage } = setup({ [BURNER_STORAGE_KEY]: stored(burner) });
    expect(readBurner(storage)?.publicKey.equals(burner.publicKey)).toBe(true);
  });

  it("answers null for a missing or broken key, and when storage is blocked", () => {
    expect(readBurner(setup().storage)).toBeNull();
    for (const value of BROKEN) {
      expect(readBurner(setup({ [BURNER_STORAGE_KEY]: value }).storage)).toBeNull();
    }
    const blocked = {
      getItem: () => {
        throw new Error("denied");
      },
    };
    expect(readBurner(blocked)).toBeNull();
    expect(readBurner(undefined)).toBeNull();
  });
});

describe("guest store", () => {
  it("never creates, replaces or removes a key", () => {
    for (const value of [undefined, ...BROKEN]) {
      const { store, storage, entries, fromOtherTab } = setup(
        value === undefined ? {} : { [BURNER_STORAGE_KEY]: value },
      );
      store.subscribe(() => undefined);
      fromOtherTab("unrelated", "1");
      store.prefer("guest");
      expect(store.getSnapshot().signer).toBeNull();
      expect(entries.get(BURNER_STORAGE_KEY)).toBe(value);
      expect(storage.setItem.mock.calls.map(([name]) => name)).toEqual([ACCOUNT_STORAGE_KEY]);
    }
  });

  it("follows a key that appears, changes and disappears in another tab", () => {
    const { store, fromOtherTab } = setup();
    const listener = vi.fn();
    store.subscribe(listener);
    const [first, second] = [Keypair.generate(), Keypair.generate()];

    fromOtherTab(BURNER_STORAGE_KEY, stored(first));
    expect(guestKey(store.getSnapshot())).toBe(first.publicKey.toBase58());
    fromOtherTab(BURNER_STORAGE_KEY, stored(second));
    expect(guestKey(store.getSnapshot())).toBe(second.publicKey.toBase58());
    fromOtherTab(BURNER_STORAGE_KEY, null);
    expect(guestKey(store.getSnapshot())).toBeNull();
    fromOtherTab(BURNER_STORAGE_KEY, stored(first));
    fromOtherTab(null, null);
    expect(guestKey(store.getSnapshot())).toBeNull();
    expect(listener).toHaveBeenCalledTimes(5);
  });

  it("keeps its snapshot when the key stays the same", () => {
    const value = stored(Keypair.generate());
    const { store, fromOtherTab } = setup({ [BURNER_STORAGE_KEY]: value });
    store.subscribe(() => undefined);
    const before = store.getSnapshot();
    fromOtherTab(BURNER_STORAGE_KEY, value);
    expect(store.getSnapshot()).toBe(before);
  });

  it("finds a key made in this tab when a page opens again, and stops listening in between", () => {
    const { store, entries, fromOtherTab } = setup();
    store.subscribe(() => undefined)();
    const burner = Keypair.generate();
    fromOtherTab(BURNER_STORAGE_KEY, stored(burner));
    expect(guestKey(store.getSnapshot())).toBeNull();
    expect(entries.has(BURNER_STORAGE_KEY)).toBe(true);
    store.subscribe(() => undefined);
    expect(guestKey(store.getSnapshot())).toBe(burner.publicKey.toBase58());
  });

  it("remembers the picked account, and ignores a value it doesn't know", () => {
    const { store, storage, events } = setup();
    store.subscribe(() => undefined);
    store.prefer("wallet");
    const next = createGuestStore({ storage, events });
    next.subscribe(() => undefined);
    expect(next.getSnapshot().preferred).toBe("wallet");

    const odd = setup({ [ACCOUNT_STORAGE_KEY]: "treasury" }).store;
    odd.subscribe(() => undefined);
    expect(odd.getSnapshot().preferred).toBeNull();
  });

  it("works for the page when the browser blocks storage", () => {
    vi.stubGlobal("localStorage", undefined);
    const store = createGuestStore({ events: new EventTarget() });
    store.subscribe(() => undefined);
    store.prefer("wallet");
    expect(store.getSnapshot()).toEqual({ signer: null, preferred: "wallet" });
  });

  it("signs with the stored key, and refuses once the browser lost or changed it", async () => {
    const burner = Keypair.generate();
    const { store, entries } = setup({ [BURNER_STORAGE_KEY]: stored(burner) });
    store.subscribe(() => undefined);
    const guest = store.getSnapshot().signer!;
    const transaction = () =>
      new Transaction({
        feePayer: burner.publicKey,
        blockhash: key(9).toBase58(),
        lastValidBlockHeight: 1,
      });

    const signed = await guest.signTransaction(transaction());
    expect(signed.verifySignatures()).toBe(true);
    for (const value of [null, stored(Keypair.generate())]) {
      if (value) entries.set(BURNER_STORAGE_KEY, value);
      else entries.delete(BURNER_STORAGE_KEY);
      const next = transaction();
      await expect(guest.signTransaction(next)).rejects.toMatchObject({ code: "account-changed" });
      expect(next.signature).toBeNull();
    }
  });

  it("doesn't carry the secret key in what it hands to the page", () => {
    const burner = Keypair.generate();
    const { store } = setup({ [BURNER_STORAGE_KEY]: stored(burner) });
    store.subscribe(() => undefined);
    const guest = store.getSnapshot().signer!;
    expect(Object.keys(guest).sort()).toEqual(["publicKey", "signTransaction"]);
  });
});

describe("chooseAccount", () => {
  const detecting: WalletSnapshot = { status: "detecting" };
  const missing: WalletSnapshot = { status: "not-installed" };
  const installed: WalletSnapshot = { status: "disconnected", notice: null };
  const connected: WalletSnapshot = { status: "connected", signer: signer(2) };
  const guest = (preferred: AccountKind | null = null): GuestSnapshot => ({
    signer: signer(1),
    preferred,
  });
  const visitor = (preferred: AccountKind | null = null): GuestSnapshot => ({
    signer: null,
    preferred,
  });

  it("uses the guest key without a click when there is no wallet", () => {
    for (const wallet of [detecting, missing]) {
      expect(chooseAccount(guest(), wallet)).toEqual({ account: "guest", canSwitch: false });
    }
  });

  it("uses the wallet as before when there is no guest key", () => {
    for (const wallet of [detecting, installed, connected]) {
      expect(chooseAccount(visitor("guest"), wallet)).toEqual({
        account: "wallet",
        canSwitch: false,
      });
    }
  });

  it("offers the switch when there are both, and keeps to the choice", () => {
    for (const wallet of [installed, connected, { status: "connecting" } as const]) {
      expect(chooseAccount(guest(), wallet)).toEqual({ account: "guest", canSwitch: true });
      expect(chooseAccount(guest("guest"), wallet)).toEqual({ account: "guest", canSwitch: true });
      expect(chooseAccount(guest("wallet"), wallet)).toEqual({
        account: "wallet",
        canSwitch: true,
      });
    }
  });

  it("waits for a remembered wallet, and goes back to the guest when it is gone", () => {
    expect(chooseAccount(guest("wallet"), detecting).account).toBe("wallet");
    expect(chooseAccount(guest("wallet"), missing).account).toBe("guest");
  });

  it("asks a visitor with neither for a wallet", () => {
    expect(chooseAccount(visitor(), missing)).toEqual({ account: "wallet", canSwitch: false });
  });
});
