import { beltItemPosition } from "sdk";
import { testBeltItem, testCarried, testCreature, testSnapshot } from "sdk/testing";
import { ARENA_CONTRACT } from "shared";
import { describe, expect, it } from "vitest";
import { insuranceTarget, interactTarget, tagTarget } from "../targets";

const [home, rival] = ARENA_CONTRACT.bases;
const BN = testCreature(1).id.constructor as new (value: number) => ReturnType<
  typeof testCreature
>["id"];

describe("interactTarget", () => {
  it("buys the nearest creature on the belt", () => {
    const near = testBeltItem(testCreature(8), { position: 300 });
    const far = testBeltItem(testCreature(9), { position: 330 });
    const snapshot = testSnapshot({ room: { conveyor: [far, null, near, null, null] } });
    const at = beltItemPosition(near, 1_000, 10)!;
    expect(interactTarget(snapshot, 0, at, 1_000)).toEqual({
      kind: "buy",
      beltSlot: 2,
      creatureId: "8",
    });
    expect(interactTarget(snapshot, 0, { x: at.x, y: at.y + 60 }, 1_000).kind).toBe("none");
  });

  it("places a bought creature on the nearest free pedestal and skips reserved ones", () => {
    const carrying = testCarried(testCreature(3), "bought");
    const at = home!.pedestals[1]!.px;
    const free = testSnapshot({ players: { 0: { carrying } } });
    expect(interactTarget(free, 0, at, 0)).toEqual({ kind: "place", pedestalIdx: 1 });
    const reserved = testSnapshot({
      players: { 0: { carrying } },
      bases: { 0: { reservedPedestals: 0b10 } },
    });
    expect(interactTarget(reserved, 0, at, 0)).not.toEqual({ kind: "place", pedestalIdx: 1 });
    const full = testSnapshot({
      players: { 0: { carrying } },
      bases: { 0: { pedestals: [1, 2, 3, 4, 5, 6].map((id) => testCreature(id)) } },
    });
    expect(interactTarget(full, 0, at, 0)).toMatchObject({
      kind: "none",
      reason: expect.stringContaining("No free pedestal"),
    });
  });

  it("grabs a creature from a rival's pedestal only within reach", () => {
    const pedestals = [null, null, testCreature(4), null, null, null];
    const snapshot = testSnapshot({ bases: { 1: { pedestals } } });
    expect(interactTarget(snapshot, 0, rival!.pedestals[2]!.px, 0)).toEqual({
      kind: "grab",
      seat: 1,
      pedestalIdx: 2,
    });
    expect(interactTarget(snapshot, 0, rival!.spawn, 0).kind).toBe("none");
  });

  it("deposits stolen creatures at home and drops them outside", () => {
    const carrying = testCarried(testCreature(3), "stolen", 1);
    const snapshot = testSnapshot({ players: { 0: { carrying } } });
    expect(interactTarget(snapshot, 0, home!.spawn, 0).kind).toBe("deposit");
    expect(interactTarget(snapshot, 0, ARENA_CONTRACT.belt.spawnPx, 0).kind).toBe("drop");
  });

  it("sells the weakest creature at the kiosk", () => {
    const pedestals = [
      testCreature(1, { incomeMilli: 9_000 }),
      testCreature(2, { incomeMilli: 2_000 }),
      null,
      null,
      null,
      null,
    ];
    const snapshot = testSnapshot({ bases: { 0: { pedestals } } });
    expect(interactTarget(snapshot, 0, home!.kiosk, 0)).toEqual({ kind: "sell", pedestalIdx: 1 });
  });
});

describe("tagTarget", () => {
  it("finds a thief in range who carries this player's creature", () => {
    const thief = { carrying: testCarried(testCreature(3), "stolen", 0), x: 500, y: 500 };
    const snapshot = testSnapshot({ seats: 3, players: { 1: thief } });
    expect(tagTarget(snapshot, 0, { x: 530, y: 500 })).toBe(1);
    expect(tagTarget(snapshot, 0, { x: 560, y: 500 })).toBeNull();
    expect(tagTarget(snapshot, 2, { x: 530, y: 500 })).toBeNull();
  });
});

describe("insuranceTarget", () => {
  it("picks the nearest creature that isn't insured yet", () => {
    const zero = new BN(0);
    const snapshot = testSnapshot({
      bases: {
        0: {
          pedestals: [testCreature(1), testCreature(2), null, null, null, null],
          insuredUntilSlot: [new BN(9_000), zero, zero, zero, zero, zero],
        },
      },
    });
    const at = home!.pedestals[0]!.px;
    expect(insuranceTarget(snapshot, 0, at, 1_000)).toBe(1);
    expect(insuranceTarget(snapshot, 0, at, 9_000)).toBe(0);
    expect(insuranceTarget(snapshot, 0, rival!.spawn, 1_000)).toBeNull();
  });
});
