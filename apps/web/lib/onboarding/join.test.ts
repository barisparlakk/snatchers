import { Keypair, Transaction, type Connection, type PublicKey } from "@solana/web3.js";
import {
  ConnectionManager,
  SNATCHERS_PROGRAM_ID,
  SnatchersClient,
  encodeRoom,
  isSeatOccupied,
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
  const send = vi.fn<(raw: Uint8Array) => Promise<string>>(async () => "sig");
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
  return {
    connections: new ConnectionManager({ createConnection: () => conn }),
    send,
    seat,
    current,
  };
}

const someone = () => Keypair.generate().publicKey;

/** Applies a join to the lobby, like the program does. */
function applyJoin(room: ReturnType<typeof lobby>, raw: Uint8Array): string {
  const join = Transaction.from(raw).instructions.at(-1)!;
  if (!join.programId.equals(SNATCHERS_PROGRAM_ID)) return "session";
  const seat = join.data[8]!;
  if (isSeatOccupied(room.current.players[seat]!)) throw new Error("BaseOccupied");
  room.current.players[seat] = join.keys.find((key) => key.isSigner)!.pubkey;
  return "sig";
}

describe("joinGuestRoom", () => {
  it("takes a seat in a friend's lobby", async () => {
    const storage = new MemoryStorage();
    const friend = someone();
    const { connections, send, seat } = lobby(5, [friend]);
    const me = loadOrCreateBurner(storage).publicKey;
    // First the session, then the seat.
    send
      .mockImplementationOnce(async () => "session")
      .mockImplementationOnce(async () => {
        seat([friend, me]);
        return "join";
      });
    const result = await joinGuestRoom(7n, { connections, faucetUrl: undefined, storage });
    expect(result.roomId).toBe(7n);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("seats two friends who join at the same moment", async () => {
    const room = lobby(5, [someone()]);
    room.send.mockImplementation(async (raw) => applyJoin(room, raw));
    const storages = [new MemoryStorage(), new MemoryStorage()];
    const keys = storages.map((storage) => loadOrCreateBurner(storage).publicKey);
    await Promise.all(
      storages.map((storage) =>
        joinGuestRoom(7n, { connections: room.connections, faucetUrl: undefined, storage }),
      ),
    );
    const seats = keys.map((key) => room.current.players.findIndex((other) => other.equals(key)));
    // Two sessions, two joins and one more for the friend whose base was gone.
    expect(room.send).toHaveBeenCalledTimes(5);
    expect(seats.sort()).toEqual([2, 3]);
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
    room.send.mockImplementation(async (raw) => applyJoin(room, raw));
    const storage = new MemoryStorage();
    const crew = await seatCrew(room, storage);
    expect(crew.map((member) => member.seat)).toEqual([2, 3, 5]);
    expect(room.send).toHaveBeenCalledTimes(3);
    const saved = loadPageCrew(7n, storage);
    expect(saved.map(({ keypair }) => keypair.publicKey.toBase58())).toEqual(
      crew.map(({ keypair }) => keypair.publicKey.toBase58()),
    );
    // A reload keeps them and pays for nobody.
    await seatCrew(room, storage);
    expect(room.send).toHaveBeenCalledTimes(3);
  });

  it("takes another seat when somebody was faster, without paying for the first ones again", async () => {
    const room = lobby(6, [someone()]);
    const rival = someone();
    room.send.mockImplementation(async (raw) => {
      room.current.players[2] = rival;
      return applyJoin(room, raw);
    });
    const crew = await seatCrew(room, new MemoryStorage());
    expect(crew.map((member) => member.seat).sort()).toEqual([3, 5]);
    for (const { seat, keypair } of crew) {
      expect(room.current.players[seat]!.equals(keypair.publicKey)).toBe(true);
    }
  });

  it("keeps the seats free while the guest waits for friends", async () => {
    const room = lobby(5, [someone()]);
    room.send.mockImplementation(async (raw) => applyJoin(room, raw));
    let held = true;
    const crew = seatPageCrew({
      client: new SnatchersClient({ connections: room.connections }),
      burner: Keypair.generate(),
      roomId: 7n,
      storage: new MemoryStorage(),
      graceMs: 0,
      isHeld: () => held,
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(room.send).not.toHaveBeenCalled();
    room.current.players[2] = someone();
    held = false;
    expect((await crew).map((member) => member.seat)).toEqual([3, 5]);
  });

  it("repairs a crew that a reload interrupted", async () => {
    const room = lobby(5, [someone()]);
    const storage = new MemoryStorage();
    room.send.mockRejectedValue(new Error("offline"));
    await expect(seatCrew(room, storage)).rejects.toThrow("offline");
    const saved = loadPageCrew(7n, storage);
    expect(saved).toHaveLength(3);

    room.send.mockImplementation(async (raw) => applyJoin(room, raw));
    const crew = await seatCrew(room, storage);
    expect(crew.map(({ keypair }) => keypair.publicKey.toBase58())).toEqual(
      saved.map(({ keypair }) => keypair.publicKey.toBase58()),
    );
  });

  it("leaves a room alone that friends or hosted bots have filled", async () => {
    const room = lobby(5, [someone(), someone(), someone(), someone()]);
    await expect(seatCrew(room, new MemoryStorage())).resolves.toEqual([]);
    expect(room.send).not.toHaveBeenCalled();
  });
});
