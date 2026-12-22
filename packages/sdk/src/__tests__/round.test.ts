import { BN } from "@coral-xyz/anchor";
import { Keypair } from "@solana/web3.js";
import { ARENA_CONTRACT } from "shared";
import { describe, expect, it, vi } from "vitest";
import {
  RoundFeed,
  SeatClient,
  SlotClock,
  beltItemPosition,
  createKeypairSigner,
  type RoomSnapshot,
  type SnatchersClient,
} from "../index.js";
import { testBeltItem, testCarried, testCreature, testSnapshot } from "../testing.js";

describe("SlotClock", () => {
  it("runs on between observations and ignores late ones", () => {
    const clock = new SlotClock(10);
    expect(clock.now(5_000)).toBe(0);
    clock.observe(1_000, 5_000);
    expect(clock.now(5_100)).toBe(1_010);
    // Slot 1005 delivered 100 ms late.
    clock.observe(1_005, 5_150);
    expect(clock.now(5_200)).toBe(1_019);
    expect(clock.msUntil(1_100, 5_200)).toBeCloseTo(803, 0);
    expect(clock.msUntil(900, 5_200)).toBe(0);
  });

  it("recovers from an estimate that runs ahead", () => {
    const clock = new SlotClock(10);
    clock.observe(1_020, 0);
    for (let at = 100; at <= 20_000; at += 100) clock.observe(1_000 + at / 10, at);
    expect(clock.now(20_000)).toBe(3_000);
  });
});

describe("beltItemPosition", () => {
  const { startPx, lengthPx } = ARENA_CONTRACT.belt;

  it("moves an item along the belt until it falls off", () => {
    const item = testBeltItem(testCreature(1));
    expect(beltItemPosition(item, 1_000, 10)).toEqual({ x: startPx.x, y: startPx.y });
    const later = beltItemPosition(item, 1_200, 10)!;
    expect(later.x).toBeGreaterThan(startPx.x);
    expect(beltItemPosition(item, 100_000, 10)).toBeNull();
  });

  it("moves an item from the right the other way", () => {
    const item = testBeltItem(testCreature(1), { position: lengthPx / 2, fromRight: true });
    expect(beltItemPosition(item, 1_200, 10)!.x).toBeLessThan(startPx.x + lengthPx / 2);
  });
});

describe("RoundFeed and SeatClient", () => {
  async function openRound(initial: RoomSnapshot, onConnectionState?: (state: string) => void) {
    let publish: (next: RoomSnapshot) => void = () => undefined;
    const mover = { confirm: vi.fn(), stop: vi.fn(), push: vi.fn() };
    const client = {
      fetchRoomSnapshot: vi.fn(async () => initial),
      subscribeRoom: vi.fn((_room: unknown, cb: typeof publish) => {
        publish = cb;
        return Object.assign(async () => undefined, { resync: async () => undefined });
      }),
      createMoveSender: vi.fn(() => mover),
      sendAndConfirmEr: vi.fn(async () => "signature"),
      connections: { reconnectEr: vi.fn() },
    };
    const feed = await RoundFeed.open(client as unknown as SnatchersClient, initial.roomAddress, {
      onConnectionState,
    });
    return { feed, client, mover, publish: (next: RoomSnapshot) => publish(next) };
  }

  it("ignores a snapshot that is still loading its seats", async () => {
    const { feed, publish } = await openRound(testSnapshot({ seats: 3 }));
    const seen = vi.fn();
    feed.onUpdate(seen);
    publish({ ...testSnapshot({ seats: 3 }), players: new Map() });
    expect(feed.snapshot.players.size).toBe(3);
    expect(seen).not.toHaveBeenCalled();
    const next = testSnapshot({ seats: 3, slot: 1_001 });
    publish(next);
    expect(seen).toHaveBeenCalledWith(next, expect.objectContaining({ slot: 1_000 }));
  });

  it("opens a new connection when a running round goes quiet", async () => {
    vi.useFakeTimers();
    try {
      const states: string[] = [];
      const { feed, client, publish } = await openRound(testSnapshot(), (state) =>
        states.push(state),
      );
      const { reconnectEr } = client.connections;
      vi.advanceTimersByTime(3_000);
      publish(testSnapshot({ slot: 1_300 }));
      vi.advanceTimersByTime(3_000);
      expect(reconnectEr).not.toHaveBeenCalled();
      vi.advanceTimersByTime(2_000);
      expect(reconnectEr).toHaveBeenCalledTimes(1);
      expect(states).toEqual(["disconnected"]);
      vi.advanceTimersByTime(6_000);
      expect(reconnectEr).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(3_000);
      expect(reconnectEr).toHaveBeenCalledTimes(2);

      // After the bell the room stays quiet, and that is fine.
      publish(testSnapshot({ slot: 9_000, room: { state: { ended: {} } } }));
      vi.advanceTimersByTime(60_000);
      expect(reconnectEr).toHaveBeenCalledTimes(2);
      await feed.close();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses a room that isn't on the rollup", async () => {
    await expect(openRound({ ...testSnapshot(), room: null })).rejects.toThrow("not on the rollup");
  });

  it("feeds confirmed positions to the mover and names the victim when depositing", async () => {
    const stolen = testCarried(testCreature(5), "stolen", 1, 2);
    const { feed, client, mover, publish } = await openRound(testSnapshot());
    const signer = createKeypairSigner(Keypair.generate());
    const seat = new SeatClient({ feed, seat: 0, signer });

    const lockUntilSlot = new BN(4_000);
    publish(
      testSnapshot({
        players: { 0: { x: 321, y: 123, carrying: stolen } },
        bases: { 1: { lockUntilSlot } },
      }),
    );
    expect(mover.confirm).toHaveBeenLastCalledWith(321, 123);
    expect(seat.moveContext()).toMatchObject({ carrying: true });
    expect(seat.moveContext().bases[1]).toMatchObject({ active: true, lockUntilSlot: 4_000 });
    expect(seat.moveContext().bases[5]).toMatchObject({ active: false });

    await expect(seat.deposit()).resolves.toBe("signature");
    const instruction = client.sendAndConfirmEr.mock.calls[0]![1 as never] as {
      keys: { pubkey: { toBase58(): string } }[];
    };
    const { SNATCHERS_PROGRAM_ID, findBasePda } = await import("../index.js");
    const [victimBase] = findBasePda(feed.room, 1, SNATCHERS_PROGRAM_ID);
    expect(instruction.keys.map((entry) => entry.pubkey.toBase58())).toContain(
      victimBase.toBase58(),
    );

    seat.stop();
    publish(testSnapshot({ players: { 0: { x: 1, y: 2 } } }));
    expect(mover.confirm).toHaveBeenLastCalledWith(321, 123);
  });
});
