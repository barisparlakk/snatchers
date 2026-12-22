import { Keypair } from "@solana/web3.js";
import { createKeypairSigner, type RoomSnapshot, type SnatchersClient } from "sdk";
import { testBeltItem, testCarried, testCreature, testSnapshot } from "sdk/testing";
import { ARENA_CONTRACT } from "shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFxBus, type GameFxEvent } from "../../fx/events";
import { LiveRound } from "../liveRound";

const home = ARENA_CONTRACT.bases[0]!;

async function openRound(initial: RoomSnapshot) {
  let publish: (next: RoomSnapshot) => void = () => undefined;
  const sent = vi.fn(async () => "signature");
  const getSignaturesForAddress = vi.fn(async () => [{ signature: "l1-commit" }]);
  const client = {
    fetchRoomSnapshot: async () => initial,
    subscribeRoom: (_room: unknown, cb: typeof publish) => {
      publish = cb;
      return Object.assign(async () => undefined, { resync: async () => undefined });
    },
    createMoveSender: () => ({ confirm() {}, stop() {}, push() {}, reset() {} }),
    sendAndConfirmEr: sent,
    connections: {
      reconnectEr: vi.fn(),
      withL1Fallback: (run: (connection: unknown) => unknown) => run({ getSignaturesForAddress }),
    },
  } as unknown as SnatchersClient;
  const bus = createFxBus();
  const events: GameFxEvent[] = [];
  bus.subscribe((event) => events.push(event));
  const onBell = vi.fn();
  const round = await LiveRound.open({
    client,
    room: initial.roomAddress,
    authority: initial.players.get(0)!.authority,
    signer: createKeypairSigner(Keypair.generate()),
    bus,
    explorerTxUrl: (signature) => `https://explorer.test/${signature}`,
    onBell,
  });
  return {
    round,
    sent,
    events,
    onBell,
    getSignaturesForAddress,
    publish: (next: RoomSnapshot) => publish(next),
    toasts: () => round.hud()!.toasts.map((toast) => toast.text),
  };
}

const atHome = { ...home.spawn };
const flush = () => vi.advanceTimersByTimeAsync(0);

describe("LiveRound", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("puts a bought creature on a pedestal as soon as the player is home", async () => {
    const carrying = testCarried(testCreature(3), "bought");
    const { sent, events, publish } = await openRound(testSnapshot());
    publish(testSnapshot({ players: { 0: { carrying, x: home.spawn.x, y: 400 } } }));
    await flush();
    expect(sent).not.toHaveBeenCalled();
    publish(testSnapshot({ players: { 0: { carrying, ...atHome } } }));
    await vi.advanceTimersByTimeAsync(500);
    expect(sent).toHaveBeenCalledTimes(1);
    expect(events).toContainEqual({ type: "place" });
  });

  it("says once that every pedestal is taken", async () => {
    const carrying = testCarried(testCreature(9), "bought");
    const full = () =>
      testSnapshot({
        players: { 0: { carrying, ...atHome } },
        bases: { 0: { pedestals: [1, 2, 3, 4, 5, 6].map((id) => testCreature(id)) } },
      });
    const { sent, events, publish } = await openRound(testSnapshot());
    publish(full());
    publish(full());
    await flush();
    expect(sent).not.toHaveBeenCalled();
    expect(events.filter((event) => event.type === "actionRejected")).toHaveLength(1);
  });

  it("completes a steal over the own line and links its Solana transaction", async () => {
    const creature = testCreature(4);
    const carrying = testCarried(creature, "stolen", 1, 2);
    const { events, publish, toasts, getSignaturesForAddress } = await openRound(testSnapshot());
    getSignaturesForAddress.mockResolvedValueOnce([{ signature: "older" }]);
    publish(
      testSnapshot({
        players: { 0: { carrying, ...atHome, depositCrossingCreatureId: creature.id } },
      }),
    );
    await vi.advanceTimersByTimeAsync(1_000);
    expect(toasts()[0]).toContain("Writing it to Solana");
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "stealSuccess",
        explorerUrl: "https://explorer.test/l1-commit",
      }),
    );
  });

  it("deposits a stolen creature without waiting for Solana", async () => {
    const creature = testCreature(4);
    const carrying = testCarried(creature, "stolen", 1, 2);
    const { sent, publish, getSignaturesForAddress } = await openRound(testSnapshot());
    getSignaturesForAddress.mockReturnValue(new Promise(() => undefined));
    publish(
      testSnapshot({
        players: { 0: { carrying, ...atHome, depositCrossingCreatureId: creature.id } },
      }),
    );
    await vi.advanceTimersByTimeAsync(500);
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it("doesn't promise an immediate Solana write after the sponsored commits are used up", async () => {
    const creature = testCreature(4);
    const carrying = testCarried(creature, "stolen", 1, 2);
    const { events, publish, toasts } = await openRound(testSnapshot());
    publish(
      testSnapshot({
        players: { 0: { carrying, ...atHome, depositCrossingCreatureId: creature.id } },
        bases: { 1: { commitCount: 10 } },
      }),
    );
    await vi.advanceTimersByTimeAsync(500);
    expect(toasts()[0]).toContain("at the bell");
    const success = events.find((event) => event.type === "stealSuccess");
    expect(success).toBeDefined();
    expect(success).not.toHaveProperty("explorerUrl");
  });

  it("refuses a purchase the player can't afford without sending it", async () => {
    const item = testBeltItem(testCreature(8, { price: 900 }), { position: 0 });
    const { startPx } = ARENA_CONTRACT.belt;
    const { round, sent, toasts } = await openRound(
      testSnapshot({
        players: { 0: { x: startPx.x, y: startPx.y } },
        room: { conveyor: [item, null, null, null, null] },
      }),
    );
    await round.interact();
    expect(sent).not.toHaveBeenCalled();
    expect(toasts()[0]).toBe("Pebblehog costs 900 cash");
  });

  it("ends the round itself when the crank never rings the bell", async () => {
    const { round, sent, onBell } = await openRound(
      testSnapshot({ slot: 1_000, room: { endSlot: testCreature(1_100).id } }),
    );
    const idle = { x: 0, y: 0 };
    round.frame(idle, 16);
    expect(sent).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_500);
    round.frame(idle, 16);
    await vi.advanceTimersByTimeAsync(2_000);
    round.frame(idle, 16);
    expect(sent).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_500);
    round.frame(idle, 16);
    round.frame(idle, 16);
    expect(sent).toHaveBeenCalledTimes(1);
    expect(onBell).not.toHaveBeenCalled();
  });

  it("knows that a page opened after the bell has missed the round", async () => {
    const { round } = await openRound(testSnapshot({ room: { state: { settling: {} } } }));
    expect(round.isOver).toBe(true);
    expect((await openRound(testSnapshot())).round.isOver).toBe(false);
  });

  it("rings the bell once when the room leaves its running state", async () => {
    const { publish, onBell, events } = await openRound(testSnapshot());
    const ended = () => testSnapshot({ room: { state: { ended: {} } } });
    publish(ended());
    publish(ended());
    expect(onBell).toHaveBeenCalledTimes(1);
    expect(events.filter((event) => event.type === "bell")).toHaveLength(1);
  });
});
