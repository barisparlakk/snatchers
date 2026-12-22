import { testBeltItem, testCarried, testCreature, testSnapshot } from "sdk/testing";
import { ARENA_CONTRACT } from "shared";
import { describe, expect, it } from "vitest";
import { INTERPOLATION_DELAY_MS, RemoteTrack } from "../remoteTrack";
import { creatureName, roundEvents } from "../roundEvents";

const BN = testCreature(1).id.constructor as new (
  value: number,
) => ReturnType<typeof testCreature>["id"];
const types = (...args: Parameters<typeof roundEvents>) =>
  roundEvents(...args).map((event) => event.type);

describe("creatureName", () => {
  it("puts the mutation in front, and leaves plain creatures alone", () => {
    expect(creatureName({ species: 3, mutation: 2 })).toBe("Diamond Snorklet");
    expect(creatureName({ species: 3, mutation: 0 })).toBe("Snorklet");
  });
});

describe("roundEvents", () => {
  const stolen = testCarried(testCreature(3), "stolen", 0, 4);

  it("announces a legendary once", () => {
    const item = testBeltItem(testCreature(8, { rarity: 3 }), { position: 200 });
    const before = testSnapshot();
    const after = testSnapshot({ room: { conveyor: [item, null, null, null, null] } });
    expect(roundEvents(before, after, 0, 1_000)).toEqual([
      expect.objectContaining({ type: "legendarySpawn", speciesName: "Pebblehog" }),
    ]);
    expect(roundEvents(after, after, 0, 1_001)).toEqual([]);
  });

  it("points at a thief who has the local player's creature", () => {
    const before = testSnapshot();
    const after = testSnapshot({ players: { 1: { carrying: stolen, x: 700, y: 400 } } });
    expect(roundEvents(before, after, 0, 0)).toEqual([
      expect.objectContaining({ type: "robbed", thiefSeat: 1, thiefPosPx: { x: 700, y: 400 } }),
    ]);
    expect(types(before, after, 1, 0)).toEqual([]);
  });

  it("tells a tag from a completed steal", () => {
    const before = testSnapshot({ players: { 1: { carrying: stolen } } });
    const tagged = testSnapshot({ players: { 1: { stunnedUntilSlot: new BN(2_000) } } });
    expect(roundEvents(before, tagged, 0, 0)).toEqual([
      { type: "robberyEnded" },
      expect.objectContaining({
        type: "tagged",
        role: "tagger",
        returnToPx: ARENA_CONTRACT.bases[0]!.pedestals[4]!.px,
      }),
    ]);
    expect(roundEvents(before, tagged, 1, 0)).toEqual([
      expect.objectContaining({ type: "tagged", role: "thief" }),
    ]);
    expect(types(before, testSnapshot(), 0, 0)).toEqual(["robberyEnded"]);
  });

  it("reports locks and income", () => {
    const locked = testSnapshot({ bases: { 1: { lockUntilSlot: new BN(5_000) } } });
    expect(roundEvents(testSnapshot(), locked, 0, 0)).toEqual([{ type: "lockStarted", seat: 1 }]);
    const pedestals = [testCreature(1, { incomeMilli: 3_000 }), null, null, null, null, null];
    const paid = testSnapshot({ bases: { 0: { pedestals } }, room: { tick: new BN(2) } });
    expect(roundEvents(testSnapshot(), paid, 0, 0)).toEqual([
      {
        type: "incomeTick",
        seat: 0,
        amount: 3,
        pedestalPositionsPx: [ARENA_CONTRACT.bases[0]!.pedestals[0]!.px],
      },
    ]);
  });
});

describe("RemoteTrack", () => {
  it("draws a rival between two confirmed positions, facing where they go", () => {
    const track = new RemoteTrack();
    expect(track.pose(0)).toBeNull();
    track.push(1_000, 100, 100);
    track.push(1_100, 120, 100);
    const pose = track.pose(1_050 + INTERPOLATION_DELAY_MS)!;
    expect(pose.x).toBeCloseTo(110);
    expect(pose).toMatchObject({ y: 100, facingX: 1, facingY: 0 });
    expect(track.pose(5_000)).toMatchObject({ x: 120, y: 100 });
  });

  it("expects a rival to keep going", () => {
    const track = new RemoteTrack();
    expect(track.ahead(200)).toBeNull();
    for (let step = 0; step < 4; step++) track.push(1_000 + step * 100, 100 + step * 15, 80);
    expect(track.ahead(200)).toEqual({ x: 175, y: 80 });
  });

  it("starts walking late after a pause instead of sliding across it", () => {
    const track = new RemoteTrack();
    track.push(1_000, 100, 100);
    track.push(4_000, 110, 100);
    expect(track.pose(3_800 + INTERPOLATION_DELAY_MS)!.x).toBe(100);
    expect(track.pose(4_000 + INTERPOLATION_DELAY_MS)!.x).toBe(110);
  });
});
