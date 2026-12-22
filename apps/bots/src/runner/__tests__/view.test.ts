import { testBeltItem, testCarried, testCreature, testSnapshot } from "sdk/testing";
import { describe, expect, it } from "vitest";
import { shortCreatureId, toWorldView } from "../view.js";

const BN = testCreature(1).id.constructor as new (
  value: string | number,
) => ReturnType<typeof testCreature>["id"];
/** Real ids carry the room in their high half. */
const roomCreature = (id: number) => ({
  ...testCreature(0),
  id: new BN(String((7n << 32n) + BigInt(id))),
});

describe("toWorldView", () => {
  it("keeps the low half of a creature id", () => {
    expect(shortCreatureId(roomCreature(42).id)).toBe(42);
  });

  it("shows a bot the room in whole cash, with its own predicted position", () => {
    const item = testBeltItem(roomCreature(5), { position: 100 });
    const snapshot = testSnapshot({
      seats: 3,
      room: { conveyor: [null, item, null, null, null] },
      players: {
        1: {
          carrying: testCarried(roomCreature(6), "stolen", 2, 3),
          depositCrossingCreatureId: roomCreature(6).id,
        },
      },
      bases: { 2: { reservedPedestals: 0b1000 } },
    });
    const view = toWorldView(snapshot, 1, 1_100, { x: 400, y: 300 });
    expect(view.me).toMatchObject({
      seat: 1,
      position: { x: 400, y: 300 },
      cash: 120,
      depositCrossingCreatureId: 6,
      carrying: { creatureId: 6, kind: "stolen", fromSeat: 2, fromPedestal: 3 },
    });
    expect(view.players).toHaveLength(3);
    expect(view.bases.map((base) => base.active)).toEqual([true, true, true, false, false, false]);
    expect(view.bases[2]!.reservedPedestals).toBe(0b1000);
    expect(view.belt).toEqual([
      expect.objectContaining({ id: 5, beltSlot: 1, direction: "ltr", price: 40 }),
    ]);
    expect(view.belt[0]!.expiresAtSlot).toBeGreaterThan(1_100);
  });

  it("tells bots that joined like players apart from humans", () => {
    const snapshot = testSnapshot({ seats: 4, players: { 3: { isBot: true } } });
    const view = toWorldView(snapshot, 1, 0, { x: 0, y: 0 }, new Set([1, 2]));
    expect(view.players.map((player) => player.isBot)).toEqual([false, true, true, true]);
  });

  it("refuses a seat that isn't in the round", () => {
    expect(() => toWorldView(testSnapshot(), 4, 0, { x: 0, y: 0 })).toThrow("Seat 4");
  });
});
