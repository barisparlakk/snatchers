import { describe, expect, it } from "vitest";
import { testCarried, testCreature, testSnapshot } from "sdk/testing";

type SdkBN = ReturnType<typeof testCreature>["id"];
const BN = testCreature(0).id.constructor as new (value: number | string) => SdkBN;
import {
  compareErAndL1Snapshots,
  computeRoundResults,
  creatureBankValueMilli,
  type CashedOutCreatureRecord,
  type PlayerStealStats,
} from "./results.js";
import { creatureTraitsFromAttributes, decodeCoreAssetAttributes } from "./events.js";

/** Builds a minimal Metaplex Core AssetV1 + Attributes plugin buffer matching `cash_out.rs`. */
function buildCoreAssetBytes(attrs: Record<string, string>): Uint8Array {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const pushU8 = (v: number) => chunks.push(Uint8Array.of(v));
  const pushU32 = (v: number) => {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, v, true);
    chunks.push(b);
  };
  const pushU64 = (v: bigint) => {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigUint64(0, v, true);
    chunks.push(b);
  };
  const pushStr = (s: string) => {
    const bytes = encoder.encode(s);
    pushU32(bytes.length);
    chunks.push(bytes);
  };

  pushU8(1); // AssetV1
  chunks.push(new Uint8Array(32).fill(7)); // owner
  pushU8(2); // UpdateAuthority::Collection
  chunks.push(new Uint8Array(32).fill(8)); // collection
  pushStr("Gold Quackazoid #42");
  pushStr("https://snatchers.example/nft/creatures/42.json");
  pushU8(0); // seq: None

  // PluginHeader + Attributes plugin
  pushU8(3); // PluginHeaderV1
  pushU64(0n); // registry offset
  pushU8(6); // Plugin::Attributes
  const entries = Object.entries(attrs);
  pushU32(entries.length);
  for (const [k, v] of entries) {
    pushStr(k);
    pushStr(v);
  }

  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

describe("creatureBankValueMilli", () => {
  it("matches hand-computed integer milli-cash values from GAME_DESIGN §6", () => {
    // Pebblehog (0): base 20_000, Common (1x), None (1x), 70% = 14_000
    expect(creatureBankValueMilli(0, 0, 0)).toBe(14_000n);
    // Toastrat (1): base 30_000, Rare (2x), Gold (2x), 70% = 84_000
    expect(creatureBankValueMilli(1, 1, 1)).toBe(84_000n);
    // Quackazoid (11): base 600_000, Legendary (8x), Rainbow (5x), 70% = 16_800_000
    expect(creatureBankValueMilli(11, 3, 3)).toBe(16_800_000n);
    // Sprinkle Shark (10): base 450_000, Epic (4x), Diamond (3x), 70% = 3_780_000
    expect(creatureBankValueMilli(10, 2, 2)).toBe(3_780_000n);
  });

  it("throws on invalid species/rarity/mutation ids", () => {
    expect(() => creatureBankValueMilli(99, 0, 0)).toThrow(RangeError);
    expect(() => creatureBankValueMilli(0, 9, 0)).toThrow(RangeError);
    expect(() => creatureBankValueMilli(0, 0, 9)).toThrow(RangeError);
  });
});

describe("computeRoundResults", () => {
  it("computes hand-verified net worth, ranking, winner, MVP creature, and is_bot", () => {
    // Seat 0 (human): cash 250_000 + Toastrat Rare Gold (84_000) + Pebblehog Common None (14_000) = 348_000
    // Seat 1 (bot):   cash 100_000 + Couchbear Epic None (150_000*4*1*0.7 = 420_000) = 520_000
    // Seat 2 (bot):   cash 310_000 + no creatures = 310_000
    const c0a = testCreature(101, { species: 1, rarity: 1, mutation: 1 });
    const c0b = testCreature(102, { species: 0, rarity: 0, mutation: 0 });
    const c1a = testCreature(103, { species: 6, rarity: 2, mutation: 0 });

    const snap = testSnapshot({
      seats: 3,
      room: { id: new BN(42), state: { settling: {} } },
      players: {
        0: { cash: new BN(250_000), isBot: false },
        1: { cash: new BN(100_000), isBot: true },
        2: { cash: new BN(310_000), isBot: true },
      },
      bases: {
        0: { pedestals: [c0a, c0b, null, null, null, null] },
        1: { pedestals: [c1a, null, null, null, null, null] },
        2: { pedestals: [null, null, null, null, null, null] },
      },
    });

    const p0Key = snap.players.get(0)!.authority.toBase58();
    const p1Key = snap.players.get(1)!.authority.toBase58();
    const p2Key = snap.players.get(2)!.authority.toBase58();

    const stealStats = new Map<string, PlayerStealStats>([
      [p1Key, { steals: 2, stolenFrom: 0, biggestStealValueMilli: 420_000n }],
      [p0Key, { steals: 1, stolenFrom: 2, biggestStealValueMilli: 84_000n }],
    ]);
    const tags = new Map<string, number>([[p0Key, 1]]);

    const outcome = computeRoundResults({
      roomId: 42n,
      roomAddress: snap.roomAddress,
      room: snap.room!,
      players: snap.players,
      bases: snap.bases,
      stealStatsByPlayer: stealStats,
      tagsByPlayer: tags,
    });

    expect(outcome.humans).toBe(1);
    expect(outcome.bots).toBe(2);
    expect(outcome.winner).toBe(p1Key);
    expect(outcome.incompletePlayers).toHaveLength(0);

    expect(outcome.results.map((r) => [r.rank, r.baseIdx, r.netWorthMilli, r.isBot])).toEqual([
      [1, 1, 520_000n, true],
      [2, 0, 348_000n, false],
      [3, 2, 310_000n, true],
    ]);

    const seat0Row = outcome.results.find((r) => r.baseIdx === 0)!;
    expect(seat0Row.finalCashMilli).toBe(250_000n);
    expect(seat0Row.steals).toBe(1);
    expect(seat0Row.stolenFrom).toBe(2);
    expect(seat0Row.tags).toBe(1);
    expect(seat0Row.biggestStealValueMilli).toBe(84_000n);
    expect(seat0Row.mvpCreature).toEqual({
      species: 1,
      rarity: 1,
      mutation: 1,
      bank_value: 84_000,
    });

    const seat1Row = outcome.results.find((r) => r.baseIdx === 1)!;
    expect(seat1Row.mvpCreature).toEqual({
      species: 6,
      rarity: 2,
      mutation: 0,
      bank_value: 420_000,
    });

    const seat2Row = outcome.results.find((r) => r.baseIdx === 2)!;
    expect(seat2Row.mvpCreature).toBeNull();
    expect(seat2Row.playerPubkey).toBe(p2Key);
  });

  it("returns carried creatures at the bell (stolen back to victim, bought to free pedestal or cash)", () => {
    // Seat 0 owns stolen creature cStolen (Glimp Common None = 200_000 * 0.7 = 140_000),
    // which seat 1 is carrying at the bell (fromBase=0, fromPedestal=2).
    // Seat 0 is also carrying a bought creature cBoughtFull (Pebblehog Common None = 14_000),
    // and seat 0's other 5 pedestals are full (plus pedestal 2 was reserved for cStolen!),
    // so after cStolen returns to pedestal 2, seat 0 has 6 full pedestals -> cBoughtFull pays 14_000 cash!
    // Seat 2 is carrying a bought creature cBoughtFree (Mopsy Rare None = 45_000*2*0.7 = 63_000)
    // and has empty pedestals -> placed on pedestal 0 (counts as MVP too!).
    const filler = (id: number) => testCreature(id, { species: 0, rarity: 0, mutation: 0 }); // 14_000 each
    const cStolen = testCreature(200, { species: 7, rarity: 0, mutation: 0 }); // 140_000
    const cBoughtFull = testCreature(201, { species: 0, rarity: 0, mutation: 0 }); // 14_000 -> cash
    const cBoughtFree = testCreature(202, { species: 2, rarity: 1, mutation: 0 }); // 63_000 -> pedestal

    const snap = testSnapshot({
      seats: 3,
      players: {
        0: {
          cash: new BN(50_000),
          carrying: testCarried(cBoughtFull, "bought", 0, 0),
        },
        1: {
          cash: new BN(80_000),
          carrying: testCarried(cStolen, "stolen", 0, 2),
        },
        2: {
          cash: new BN(10_000),
          carrying: testCarried(cBoughtFree, "bought", 2, 0),
        },
      },
      bases: {
        0: {
          pedestals: [filler(1), filler(2), null, filler(4), filler(5), filler(6)],
          reservedPedestals: 1 << 2,
        },
        1: { pedestals: [null, null, null, null, null, null] },
        2: { pedestals: [null, null, null, null, null, null] },
      },
    });

    const outcome = computeRoundResults({
      roomId: 7n,
      roomAddress: snap.roomAddress,
      room: snap.room!,
      players: snap.players,
      bases: snap.bases,
    });

    const seat0 = outcome.results.find((r) => r.baseIdx === 0)!;
    // Seat 0: cash = 50_000 + 14_000 (overflow bought carry) = 64_000
    // Pedestals = 5 * 14_000 (70_000) + 140_000 (returned stolen) = 210_000
    // Total net worth = 274_000
    expect(seat0.finalCashMilli).toBe(64_000n);
    expect(seat0.netWorthMilli).toBe(274_000n);
    expect(seat0.mvpCreature).toEqual({
      species: 7,
      rarity: 0,
      mutation: 0,
      bank_value: 140_000,
    });

    const seat1 = outcome.results.find((r) => r.baseIdx === 1)!;
    // Seat 1 lost the stolen carry back to seat 0 -> net worth = 80_000
    expect(seat1.finalCashMilli).toBe(80_000n);
    expect(seat1.netWorthMilli).toBe(80_000n);
    expect(seat1.mvpCreature).toBeNull();

    const seat2 = outcome.results.find((r) => r.baseIdx === 2)!;
    // Seat 2 placed bought carry on pedestal -> cash 10_000, pedestal 63_000, net worth 73_000
    expect(seat2.finalCashMilli).toBe(10_000n);
    expect(seat2.netWorthMilli).toBe(73_000n);
    expect(seat2.mvpCreature).toEqual({
      species: 2,
      rarity: 1,
      mutation: 0,
      bank_value: 63_000,
    });
  });

  it("breaks net-worth ties deterministically (steals desc, final_cash desc, pubkey asc)", () => {
    // All 4 seats have exact net_worth = 200_000:
    // Seat 0: cash 200_000, steals 0
    // Seat 1: cash 186_000 + 14_000 creature, steals 2  -> rank 1 (most steals)
    // Seat 2: cash 200_000, steals 1                    -> rank 2 (1 steal, higher cash than seat 3)
    // Seat 3: cash 186_000 + 14_000 creature, steals 1  -> rank 3 (1 steal, lower cash)
    const cheap = (id: number) => testCreature(id, { species: 0, rarity: 0, mutation: 0 }); // 14_000
    const snap = testSnapshot({
      seats: 4,
      players: {
        0: { cash: new BN(200_000) },
        1: { cash: new BN(186_000) },
        2: { cash: new BN(200_000) },
        3: { cash: new BN(186_000) },
      },
      bases: {
        0: { pedestals: [null, null, null, null, null, null] },
        1: { pedestals: [cheap(1), null, null, null, null, null] },
        2: { pedestals: [null, null, null, null, null, null] },
        3: { pedestals: [cheap(2), null, null, null, null, null] },
      },
    });

    const p1 = snap.players.get(1)!.authority.toBase58();
    const p2 = snap.players.get(2)!.authority.toBase58();
    const p3 = snap.players.get(3)!.authority.toBase58();

    const outcome = computeRoundResults({
      roomId: 9n,
      roomAddress: snap.roomAddress,
      room: snap.room!,
      players: snap.players,
      bases: snap.bases,
      stealStatsByPlayer: new Map([
        [p1, { steals: 2, stolenFrom: 0, biggestStealValueMilli: 14_000n }],
        [p2, { steals: 1, stolenFrom: 0, biggestStealValueMilli: 14_000n }],
        [p3, { steals: 1, stolenFrom: 0, biggestStealValueMilli: 14_000n }],
      ]),
    });

    expect(outcome.results.map((r) => [r.rank, r.baseIdx])).toEqual([
      [1, 1],
      [2, 2],
      [3, 3],
      [4, 0],
    ]);
    expect(outcome.winner).toBe(p1);
  });

  it("recovers post-settlement cashed-out creatures from Core Asset attributes and flags unreadable ones", () => {
    const rawAsset = buildCoreAssetBytes({
      Species: "Quackazoid",
      Rarity: "Legendary",
      Mutation: "Gold",
      "Creature ID": "555",
      "Room ID": "12",
      "Times Stolen": "1",
    });
    const decodedAttrs = decodeCoreAssetAttributes(rawAsset);
    const traits = creatureTraitsFromAttributes(decodedAttrs);
    expect(traits).toEqual({ species: 11, rarity: 3, mutation: 1 });

    // L1 base has empty pedestals because seat 0 already cashed out #555 (recoverable)
    // and seat 1 already cashed out #556 (unreadable / missing metadata).
    const snap = testSnapshot({
      seats: 2,
      room: { id: new BN(12), state: { ended: {} } },
      players: {
        0: { cash: new BN(100_000) },
        1: { cash: new BN(200_000) },
      },
      bases: {
        0: { pedestals: [null, null, null, null, null, null] },
        1: { pedestals: [null, null, null, null, null, null] },
      },
    });

    const p0 = snap.players.get(0)!.authority.toBase58();
    const p1 = snap.players.get(1)!.authority.toBase58();

    const cashedOut: CashedOutCreatureRecord[] = [
      {
        creatureId: 555n,
        owner: p0,
        asset: "Asset555111111111111111111111111111111111111",
        traits,
      },
      {
        creatureId: 556n,
        owner: p1,
        asset: "Asset556111111111111111111111111111111111111",
        traits: null,
      },
    ];

    const outcome = computeRoundResults({
      roomId: 12n,
      roomAddress: snap.roomAddress,
      room: snap.room!,
      players: snap.players,
      bases: snap.bases,
      cashedOutCreatures: cashedOut,
    });

    // Quackazoid (600_000) * Legendary (8) * Gold (2) * 70% = 6_720_000 + 100_000 cash = 6_820_000
    const seat0 = outcome.results.find((r) => r.baseIdx === 0)!;
    expect(seat0.netWorthMilli).toBe(6_820_000n);
    expect(seat0.creaturesCashedOut).toBe(1);
    expect(seat0.cashedOutAssets).toEqual(["Asset555111111111111111111111111111111111111"]);
    expect(seat0.mvpCreature).toEqual({
      species: 11,
      rarity: 3,
      mutation: 1,
      bank_value: 6_720_000,
    });

    const seat1 = outcome.results.find((r) => r.baseIdx === 1)!;
    expect(seat1.netWorthMilli).toBe(200_000n);
    expect(seat1.creaturesCashedOut).toBe(1);
    expect(outcome.incompletePlayers).toEqual([
      {
        playerPubkey: p1,
        creatureId: 556n,
        asset: "Asset556111111111111111111111111111111111111",
      },
    ]);
  });

  it("handles huge u64 cash values without JS number precision loss", () => {
    const hugeCash = 9_007_199_254_740_999n; // > Number.MAX_SAFE_INTEGER (9_007_199_254_740_991)
    const snap = testSnapshot({
      seats: 2,
      players: {
        0: { cash: new BN(hugeCash.toString(10)) },
        1: { cash: new BN((hugeCash - 1n).toString(10)) },
      },
    });

    const outcome = computeRoundResults({
      roomId: 9_007_199_254_740_995n,
      roomAddress: snap.roomAddress,
      room: snap.room!,
      players: snap.players,
      bases: snap.bases,
    });

    expect(outcome.results[0]!.finalCashMilli).toBe(hugeCash);
    expect(outcome.results[0]!.netWorthMilli).toBe(hugeCash);
    expect(outcome.results[1]!.netWorthMilli).toBe(hugeCash - 1n);
    expect(outcome.results[0]!.baseIdx).toBe(0);
  });

  it("cross-checks ER Settling against L1 Ended and accepts expected post-settlement cash-outs", () => {
    const c1 = testCreature(301, { species: 4, rarity: 1, mutation: 0 });
    const c2 = testCreature(302, { species: 5, rarity: 0, mutation: 0 });

    const er = testSnapshot({
      seats: 2,
      room: { state: { settling: {} } },
      players: {
        0: { cash: new BN(120_000) },
        1: { cash: new BN(150_000) },
      },
      bases: {
        0: { pedestals: [c1, c2, null, null, null, null] },
        1: { pedestals: [null, null, null, null, null, null] },
      },
    });

    // On L1, creature 301 was cashed out; creature 302 remains.
    const l1 = testSnapshot({
      seats: 2,
      room: { state: { ended: {} } },
      players: {
        0: { cash: new BN(120_000) },
        1: { cash: new BN(150_000) },
      },
      bases: {
        0: { pedestals: [null, c2, null, null, null, null] },
        1: { pedestals: [null, null, null, null, null, null] },
      },
    });

    const erView = { room: er.room!, players: er.players, bases: er.bases };
    const l1View = { room: l1.room!, players: l1.players, bases: l1.bases };

    expect(compareErAndL1Snapshots(erView, l1View, new Set([301n]))).toEqual([]);
    const unexpected = compareErAndL1Snapshots(erView, l1View, new Set());
    expect(unexpected).toHaveLength(1);
    expect(unexpected[0]!.kind).toBe("missing_pedestal_without_cashout");
  });
});
