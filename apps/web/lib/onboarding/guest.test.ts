import { Keypair, type Connection, type PublicKey } from "@solana/web3.js";
import { ConnectionManager, findConfigPda, findRoomPda, type SessionStorage } from "sdk";
import { describe, expect, it, vi } from "vitest";
import {
  BURNER_STORAGE_KEY,
  loadOrCreateBurner,
  requiredGuestLamports,
  startGuestSession,
  type GuestStep,
} from "./guest";

class MemoryStorage implements SessionStorage {
  readonly map = new Map<string, string>();
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
}

// Config account bytes: discriminator, admin, treasury, core_collection, next_room_id, next_creature_id.
function configData(nextRoomId: number): Buffer {
  const data = Buffer.alloc(8 + 32 * 3 + 16);
  Buffer.from([155, 12, 170, 224, 30, 250, 204, 130]).copy(data, 0);
  data.writeBigUInt64LE(BigInt(nextRoomId), 8 + 96);
  return data;
}

const DRIP = 50_000_000;

const l1Conn = (overrides: Record<string, unknown>) =>
  ({
    getAccountInfo: vi.fn(async () => ({ data: configData(7) })),
    getLatestBlockhash: vi.fn(async () => ({
      blockhash: Keypair.generate().publicKey.toBase58(),
      lastValidBlockHeight: 10,
    })),
    sendRawTransaction: vi.fn(async () => "sig"),
    confirmTransaction: vi.fn(async () => ({ value: { err: null } })),
    ...overrides,
  }) as unknown as Connection;

describe("guest onboarding", () => {
  it("covers a full first round with one faucet drip", () => {
    expect(requiredGuestLamports(6, false)).toBeLessThanOrEqual(DRIP);
  });

  it("skips the faucet when the balance covers the remaining steps", async () => {
    const fetchImpl = vi.fn();
    const conn = l1Conn({ getBalance: vi.fn(async () => requiredGuestLamports(4, false)) });
    await startGuestSession({
      connections: new ConnectionManager({ createConnection: () => conn }),
      faucetUrl: undefined,
      storage: new MemoryStorage(),
      fetchImpl: fetchImpl as unknown as typeof fetch,
      maxPlayers: 4,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("names a missing faucet URL", async () => {
    const conn = l1Conn({ getBalance: vi.fn(async () => 0) });
    await expect(
      startGuestSession({
        connections: new ConnectionManager({ createConnection: () => conn }),
        faucetUrl: undefined,
        storage: new MemoryStorage(),
      }),
    ).rejects.toMatchObject({
      step: "funding",
      message: expect.stringContaining("NEXT_PUBLIC_FAUCET_URL"),
    });
  });

  it("doesn't open a second room when creating one fails for another reason", async () => {
    const reads = vi.fn();
    const conn = l1Conn({
      getBalance: vi.fn(async () => DRIP),
      getAccountInfo: vi.fn(async (key: PublicKey) => {
        reads(key.toBase58());
        return key.equals(findConfigPda()[0]) ? { data: configData(7) } : null;
      }),
      sendRawTransaction: vi
        .fn()
        .mockResolvedValueOnce("session")
        .mockRejectedValue(new Error("custom program error: 0x1")),
    });
    await expect(
      startGuestSession({
        connections: new ConnectionManager({ createConnection: () => conn }),
        faucetUrl: undefined,
        storage: new MemoryStorage(),
        pollIntervalMs: 1,
      }),
    ).rejects.toMatchObject({ step: "room" });
    expect(conn.sendRawTransaction).toHaveBeenCalledTimes(2);
    expect(reads).toHaveBeenCalledWith(findRoomPda(7n)[0].toBase58());
  });

  it("reuses a stored burner and replaces a corrupt one", () => {
    const storage = new MemoryStorage();
    const first = loadOrCreateBurner(storage);
    expect(loadOrCreateBurner(storage).publicKey.equals(first.publicKey)).toBe(true);
    storage.setItem(BURNER_STORAGE_KEY, "nope");
    expect(loadOrCreateBurner(storage).publicKey.equals(first.publicKey)).toBe(false);
  });

  it("funds the burner, opens a session and a bot room without any wallet", async () => {
    const storage = new MemoryStorage();
    let balance = 0;
    const sent: string[] = [];
    const conn = {
      getBalance: vi.fn(async () => balance),
      getAccountInfo: vi.fn(async () => ({
        data: configData(7),
        owner: Keypair.generate().publicKey,
        lamports: 1,
        executable: false,
      })),
      getLatestBlockhash: vi.fn(async () => ({
        blockhash: Keypair.generate().publicKey.toBase58(),
        lastValidBlockHeight: 10,
      })),
      sendRawTransaction: vi.fn(async () => {
        sent.push("tx");
        return "sig";
      }),
      confirmTransaction: vi.fn(async () => ({ value: { err: null } })),
    } as unknown as Connection;
    const connections = new ConnectionManager({ createConnection: () => conn });
    const fetchImpl = vi.fn(async () => {
      balance = DRIP;
      return new Response(JSON.stringify({ signature: "s", amountLamports: DRIP }), {
        status: 200,
      });
    });
    const steps: GuestStep[] = [];

    const result = await startGuestSession({
      connections,
      faucetUrl: "https://faucet.test/",
      storage,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      onProgress: (p) => steps.push(p.step),
      pollIntervalMs: 1,
    });

    expect(fetchImpl).toHaveBeenCalledWith(
      "https://faucet.test/faucet",
      expect.objectContaining({ method: "POST" }),
    );
    expect(steps).toEqual(["burner", "funding", "session", "room", "done"]);
    expect(result.roomId).toBe(7n);
    expect(result.session.authority.equals(result.burner.publicKey)).toBe(true);
    // One session transaction and one create+join transaction.
    expect(sent).toHaveLength(2);
  });

  it("reports a faucet refusal at the funding step", async () => {
    const conn = { getBalance: vi.fn(async () => 0) } as unknown as Connection;
    const connections = new ConnectionManager({ createConnection: () => conn });
    await expect(
      startGuestSession({
        connections,
        faucetUrl: "https://faucet.test",
        storage: new MemoryStorage(),
        fetchImpl: (async () =>
          new Response(JSON.stringify({ error: "rate_limited", retryAfterSec: 1200 }), {
            status: 429,
          })) as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({
      step: "funding",
      message: expect.stringContaining("rate_limited"),
      retryAfterSec: 1200,
    });
  });
});
