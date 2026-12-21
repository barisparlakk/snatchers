import { Keypair, type Connection, type PublicKey } from "@solana/web3.js";
import {
  ConnectionManager,
  SnatchersClient,
  encodeRoom,
  type RoomAccount,
  type SessionStorage,
} from "sdk";
import { testSnapshot } from "sdk/testing";
import { describe, expect, it, vi } from "vitest";
import { loadPageCrew, seatPageCrew } from "./crew";
import { joinGuestRoom, loadOrCreateBurner } from "./guest";

class MemoryStorage implements SessionStorage {
  readonly map = new Map<string, string>();
  getItem = (key: string) => this.map.get(key) ?? null;
  setItem = (key: string, value: string) => void this.map.set(key, value);
  removeItem = (key: string) => void this.map.delete(key);
}

/** An L1 connection that serves one lobby, whose seats a test can change. */
function lobby(maxPlayers: number, seated: PublicKey[]) {
  const base = testSnapshot({ seats: 0 }).room!;
  const current = { ...base, state: { lobby: {} }, maxPlayers } as RoomAccount;
  const seat = (keys: PublicKey[]) => {
    current.players = base.players.map((empty, index) => keys[index] ?? empty);
  };
  seat(seated);
  const send = vi.fn(async () => "sig");
  const conn = {
    getBalance: vi.fn(async () => 50_000_000),
    getAccountInfo: vi.fn(async () => ({ data: await encodeRoom(current) })),
    getLatestBlockhash: vi.fn(async () => ({
      blockhash: Keypair.generate().publicKey.toBase58(),
      lastValidBlockHeight: 10,
    })),
    sendRawTransaction: send,
    confirmTransaction: vi.fn(async () => ({ value: { err: null } })),
  } as unknown as Connection;
  return { connections: new ConnectionManager({ createConnection: () => conn }), send, seat, current };
}

const someone = () => Keypair.generate().publicKey;

describe("joinGuestRoom", () => {
  it("takes a seat in a friend's lobby", async () => {
    const storage = new MemoryStorage();
    const friend = someone();
    const { connections, send, seat } = lobby(5, [friend]);
    const me = loadOrCreateBurner(storage).publicKey;
    // First the session, then the seat.
    send.mockImplementationOnce(async () => "session").mockImplementationOnce(async () => {
      seat([friend, me]);
      return "join";
    });
    const result = await joinGuestRoom(7n, { connections, faucetUrl: undefined, storage });
    expect(result.roomId).toBe(7n);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("gives a reloaded page its seat back, even in a running round", async () => {
    const storage = new MemoryStorage();
    const me = loadOrCreateBurner(storage).publicKey;
    const { connections, send, current } = lobby(5, [me, someone()]);
    current.state = { running: {} };
    await joinGuestRoom(7n, { connections, faucetUrl: undefined, storage });
    // Only the session: nothing joins twice.
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("turns a stranger away once the round has started or is full", async () => {
    const full = lobby(2, [someone(), someone()]);
    const options = { faucetUrl: undefined, storage: new MemoryStorage() };
    await expect(
      joinGuestRoom(7n, { ...options, connections: full.connections }),
    ).rejects.toMatchObject({ step: "room", message: expect.stringContaining("full") });
    const started = lobby(5, [someone()]);
    started.current.delegatedPlayers = 1;
    await expect(
      joinGuestRoom(7n, { ...options, connections: started.connections }),
    ).rejects.toMatchObject({ step: "room" });
    expect(full.send).not.toHaveBeenCalled();
  });
});

describe("seatPageCrew", () => {
  const seatCrew = (room: ReturnType<typeof lobby>, storage: MemoryStorage) =>
    seatPageCrew({
      client: new SnatchersClient({ connections: room.connections }),
      burner: Keypair.generate(),
      roomId: 7n,
      storage,
      graceMs: 0,
    });

  it("fills a room up to the minimum and remembers the keys", async () => {
    const room = lobby(5, [someone()]);
    const storage = new MemoryStorage();
    const crew = await seatCrew(room, storage);
    expect(crew.map((member) => member.seat)).toEqual([1, 2, 3]);
    expect(room.send).toHaveBeenCalledTimes(3);
    const saved = loadPageCrew(7n, storage);
    expect(saved.map(({ keypair }) => keypair.publicKey.toBase58())).toEqual(
      crew.map(({ keypair }) => keypair.publicKey.toBase58()),
    );
    // A reload keeps them and pays for nobody.
    await seatCrew(room, storage);
    expect(room.send).toHaveBeenCalledTimes(3);
  });

  it("leaves a room alone that friends or hosted bots have filled", async () => {
    const room = lobby(5, [someone(), someone(), someone(), someone()]);
    await expect(seatCrew(room, new MemoryStorage())).resolves.toEqual([]);
    expect(room.send).not.toHaveBeenCalled();
  });
});
