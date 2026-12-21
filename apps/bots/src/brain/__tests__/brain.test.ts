import {
  ARENA_CONTRACT,
  ER_SLOT_TIME_MS,
  RARITY_ID,
  ROUND_DURATION_MS,
  TAG_RANGE_PX,
  isInsideBase,
  msToSlots,
} from "shared";
import { describe, expect, it } from "vitest";
import {
  createBrain,
  createRng,
  type BotBrain,
  type BotDifficulty,
  type BotIntent,
  type Rejection,
  type WorldView,
} from "../index.js";
import { runHeadlessRound, type SimRoundSummary } from "../sim.js";

function summarizeScenario(label: string, summaries: readonly SimRoundSummary[]): string {
  const n = summaries.length;
  const avg = (fn: (s: SimRoundSummary) => number): string =>
    (summaries.reduce((acc, s) => acc + fn(s), 0) / n).toFixed(1);
  const maxConfinedSec = (
    Math.max(...summaries.flatMap((s) => s.longestConfinedTicksBySeat)) / 10
  ).toFixed(1);
  const maxIdleSec = (
    Math.max(...summaries.flatMap((s) => s.longestIdleStreakTicksBySeat)) / 10
  ).toFixed(1);
  const maxConsecRej = Math.max(...summaries.map((s) => s.maxConsecutiveSameRejection));

  const byKindTotals: Record<string, number> = {};
  for (const s of summaries) {
    for (const [k, v] of Object.entries(s.rejectionsByActionKind)) {
      byKindTotals[k] = (byKindTotals[k] ?? 0) + (v ?? 0);
    }
  }
  const byKindAvg = Object.entries(byKindTotals)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${(v / n).toFixed(1)}`)
    .join(", ");

  const byReasonTotals: Record<string, number> = {};
  for (const s of summaries) {
    for (const [k, v] of Object.entries(s.rejectionsByReason)) {
      byReasonTotals[k] = (byReasonTotals[k] ?? 0) + (v ?? 0);
    }
  }
  const byReasonAvg = Object.entries(byReasonTotals)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${(v / n).toFixed(1)}`)
    .join(", ");

  return `${label}: avg buys=${avg((s) => s.buys)} places=${avg((s) => s.places)} steals=${avg((s) => s.steals)} tags=${avg((s) => s.tags)} locks=${avg((s) => s.locks)} moveRej=${avg((s) => s.moveRejections)} nonMoveRej=${avg((s) => s.nonMoveRejections)} maxConfined=${maxConfinedSec}s maxIdle=${maxIdleSec}s maxConsecRej=${maxConsecRej} | rejByKind=[${byKindAvg || "none"}] | rejByReason=[${byReasonAvg || "none"}]`;
}

describe("Bot brain headless simulation and state machine", () => {
  it("runs 20 seeded 300s rounds of 6 Normal bots at program range 40 with bounded confinement and low rejections", () => {
    const rounds = 20;
    const summaries: SimRoundSummary[] = [];

    for (let i = 0; i < rounds; i += 1) {
      const seed = 9001 + i * 41;
      const summary = runHeadlessRound({
        seed,
        difficulties: ["normal", "normal", "normal", "normal", "normal", "normal"],
        durationSec: 300,
      });
      summaries.push(summary);

      // Legacy stuck check (<= 5s while not stunned/idle)
      for (const maxStuck of summary.maxStuckTicksBySeat) {
        expect(maxStuck).toBeLessThanOrEqual(50);
      }

      // Progress check that idling cannot hide: <= 20s (200 ticks) inside any 48x48 px box
      for (const confinedTicks of summary.longestConfinedTicksBySeat) {
        expect(confinedTicks).toBeLessThanOrEqual(200);
      }

      // Zero move rejections with zero view delay
      expect(summary.moveRejections).toBe(0);

      // Non-move rejections stay low per round and never loop
      expect(summary.nonMoveRejections).toBeLessThanOrEqual(10);
      expect(summary.maxConsecutiveSameRejection).toBeLessThanOrEqual(3);

      // Full gameplay coverage in every round
      expect(summary.buys).toBeGreaterThanOrEqual(1);
      expect(summary.places).toBeGreaterThanOrEqual(1);
      expect(summary.grabs).toBeGreaterThanOrEqual(1);
      expect(summary.deposits).toBeGreaterThanOrEqual(1);
      expect(summary.steals).toBeGreaterThanOrEqual(1);
      expect(summary.tags).toBeGreaterThanOrEqual(1);
      expect(summary.locks).toBeGreaterThanOrEqual(1);
    }

    console.info(summarizeScenario("default (range=40, delay=0)", summaries));
  }, 30_000);

  it("handles viewDelayTicks=2 across 20 rounds without loops and with full gameplay coverage", () => {
    const rounds = 20;
    const summaries: SimRoundSummary[] = [];

    for (let i = 0; i < rounds; i += 1) {
      const seed = 9001 + i * 41;
      const summary = runHeadlessRound({
        seed,
        difficulties: ["normal", "normal", "normal", "normal", "normal", "normal"],
        durationSec: 300,
        viewDelayTicks: 2,
      });
      summaries.push(summary);

      expect(summary.maxConsecutiveSameRejection).toBeLessThanOrEqual(3);
      expect(summary.moveRejections).toBeLessThanOrEqual(120);
      expect(summary.buys).toBeGreaterThanOrEqual(1);
      expect(summary.places).toBeGreaterThanOrEqual(1);
      expect(summary.steals).toBeGreaterThanOrEqual(1);
      expect(summary.tags).toBeGreaterThanOrEqual(1);
      expect(summary.locks).toBeGreaterThanOrEqual(1);
    }

    console.info(summarizeScenario("delay=2 (range=40)", summaries));
  }, 30_000);

  it("handles viewDelayTicks=4 across 20 rounds without loops and with full gameplay coverage", () => {
    const rounds = 20;
    const summaries: SimRoundSummary[] = [];

    for (let i = 0; i < rounds; i += 1) {
      const seed = 9001 + i * 41;
      const summary = runHeadlessRound({
        seed,
        difficulties: ["normal", "normal", "normal", "normal", "normal", "normal"],
        durationSec: 300,
        viewDelayTicks: 4,
      });
      summaries.push(summary);

      expect(summary.maxConsecutiveSameRejection).toBeLessThanOrEqual(3);
      expect(summary.moveRejections).toBeLessThanOrEqual(150);
      expect(summary.buys).toBeGreaterThanOrEqual(1);
      expect(summary.places).toBeGreaterThanOrEqual(1);
      expect(summary.steals).toBeGreaterThanOrEqual(1);
      expect(summary.tags).toBeGreaterThanOrEqual(1);
      expect(summary.locks).toBeGreaterThanOrEqual(1);
    }

    console.info(summarizeScenario("delay=4 (range=40)", summaries));
  }, 30_000);

  it("robustness with stricter world interactRangePx=32: no >3 repeated rejections and rounds still have steals", () => {
    const rounds = 20;
    const summaries: SimRoundSummary[] = [];

    for (let i = 0; i < rounds; i += 1) {
      const seed = 9001 + i * 41;
      const summary = runHeadlessRound({
        seed,
        difficulties: ["normal", "normal", "normal", "normal", "normal", "normal"],
        durationSec: 300,
        interactRangePx: 32,
      });
      summaries.push(summary);

      expect(summary.maxConsecutiveSameRejection).toBeLessThanOrEqual(3);
      expect(summary.steals).toBeGreaterThanOrEqual(1);
      expect(summary.buys).toBeGreaterThanOrEqual(1);
      expect(summary.places).toBeGreaterThanOrEqual(1);
    }

    console.info(summarizeScenario("strict range=32 (delay=0)", summaries));
  }, 30_000);

  it("Hard bots out-earn Easy bots on average over 20 seeded rounds", () => {
    const rounds = 20;
    let hardTotalNw = 0;
    let hardCount = 0;
    let easyTotalNw = 0;
    let easyCount = 0;

    for (let i = 0; i < rounds; i += 1) {
      const seed = 5001 + i * 53;
      const difficulties: BotDifficulty[] =
        i % 2 === 0
          ? ["hard", "easy", "hard", "easy", "hard", "easy"]
          : ["easy", "hard", "easy", "hard", "easy", "hard"];

      const summary = runHeadlessRound({
        seed,
        difficulties,
        durationSec: 300,
      });

      for (const seat of summary.perSeat) {
        expect(seat.maxStuckTicks).toBeLessThanOrEqual(50);
        if (seat.difficulty === "hard") {
          hardTotalNw += seat.netWorth;
          hardCount += 1;
        } else {
          easyTotalNw += seat.netWorth;
          easyCount += 1;
        }
      }
      expect(summary.moveRejections).toBe(0);
    }

    const hardMean = hardTotalNw / hardCount;
    const easyMean = easyTotalNw / easyCount;
    console.info(
      `Difficulty comparison (20 rounds): Hard avg net worth = ${hardMean.toFixed(1)}, Easy avg net worth = ${easyMean.toFixed(1)}`,
    );
    expect(hardMean).toBeGreaterThan(easyMean);
  }, 30_000);

  it("is strictly deterministic for a given seed", () => {
    const a = runHeadlessRound({ seed: 7777, durationSec: 60 });
    const b = runHeadlessRound({ seed: 7777, durationSec: 60 });
    expect(a).toEqual(b);
  });

  it("walks outside own base before dropping, and headless world rejects drop inside a base", () => {
    const base0 = ARENA_CONTRACT.bases[0]!;
    const roundStartSlot = 100;
    const roundEndSlot = roundStartSlot + msToSlots(ROUND_DURATION_MS, ER_SLOT_TIME_MS);

    // 1. Brain inside own full base with a weak carried creature must walk out before emitting drop
    const brain = createBrain({
      seat: 0,
      difficulty: "normal",
      rng: createRng(11),
    });

    const makeFullBaseView = (pos: { x: number; y: number }, slot: number): WorldView => ({
      slot,
      msPerSlot: ER_SLOT_TIME_MS,
      roundStartSlot,
      roundEndSlot,
      me: {
        seat: 0,
        position: pos,
        carrying: {
          creatureId: 99,
          kind: "bought",
          originalOwnerSeat: 0,
          bankValue: 14,
          incomePerSec: 0.6,
        },
        cash: 120,
        stunnedUntilSlot: 0,
      },
      players: [
        {
          seat: 0,
          position: pos,
          carrying: {
            creatureId: 99,
            kind: "bought",
            originalOwnerSeat: 0,
            bankValue: 14,
            incomePerSec: 0.6,
          },
          isBot: true,
          active: true,
        },
      ],
      bases: [
        {
          seat: 0,
          pedestals: Array.from({ length: 6 }, (_, i) => ({
            id: i + 1,
            rarity: RARITY_ID.EPIC,
            mutation: 0,
            incomePerSec: 12,
            bankValue: 250,
          })),
          lockUntilSlot: 0,
          lockReadySlot: 9999,
          insuredUntilSlot: [0, 0, 0, 0, 0, 0],
          reservedPedestals: 0,
          active: true,
        },
      ],
      belt: [],
    });

    // While inside base 0, brain must move outward (never emit drop inside a base)
    let curPos = base0.spawn;
    let dropped = false;
    for (let t = 0; t < 30; t += 1) {
      const intent = brain.tick(makeFullBaseView(curPos, 200 + t * 2));
      if (intent.kind === "drop") {
        expect(isInsideBase(curPos, base0)).toBe(false);
        dropped = true;
        break;
      }
      expect(intent.kind).toBe("move");
      if (intent.kind === "move") {
        curPos = intent.to;
      }
    }
    expect(dropped).toBe(true);

    // 2. Headless world enforces drop outside every base (NotInRange when inside own base)
    const dropInsideRejections: Rejection[] = [];
    let triedDropInside = false;
    const realSeat0 = createBrain({ seat: 0, difficulty: "normal", rng: createRng(17) });
    const dropTester: BotBrain = {
      tick(view) {
        if (
          !triedDropInside &&
          view.me.carrying !== null &&
          isInsideBase(view.me.position, base0)
        ) {
          triedDropInside = true;
          return { kind: "drop" };
        }
        return realSeat0.tick(view);
      },
      onRejected(intent, rejection, view) {
        if (intent.kind === "drop") {
          dropInsideRejections.push(rejection);
        }
        realSeat0.onRejected(intent, rejection, view);
      },
      getState: () => realSeat0.getState(),
    };

    runHeadlessRound({
      seed: 42,
      difficulties: ["normal", "normal"],
      durationSec: 40,
      customBrains: new Map([[0, dropTester]]),
    });
    expect(triedDropInside).toBe(true);
    expect(dropInsideRejections).toContain("NotInRange");
  });

  it("enforces reserved pedestals, place-only-for-bought, and deposit crossing in the headless world", () => {
    const base0 = ARENA_CONTRACT.bases[0]!;
    const base1 = ARENA_CONTRACT.bases[1]!;
    const base0Brain = createBrain({ seat: 0, difficulty: "normal", rng: createRng(10) });

    // Seat 1 steals from seat 0, tries illegal `place` (expects NotOwner), and tries `deposit`
    // before crossing own door inward (expects DepositCrossingRequired), while seat 0 observes reservedPedestals.
    const thiefRejections: { kind: BotIntent["kind"]; reason: Rejection }[] = [];
    let sawReservedBit = false;
    let sawReservedClearedAfterDrop = false;
    let triedBadPlace = false;
    let triedBadDeposit = false;
    let droppedStolen = false;
    const realThief = createBrain({ seat: 1, difficulty: "normal", rng: createRng(20) });

    const inspectingThief: BotBrain = {
      tick(view) {
        const b0 = view.bases.find((b) => b.seat === 0);
        if (b0 && (b0.reservedPedestals ?? 0) !== 0) {
          sawReservedBit = true;
        }
        if (droppedStolen && b0 && (b0.reservedPedestals ?? 0) === 0) {
          sawReservedClearedAfterDrop = true;
        }
        if (view.me.carrying?.kind === "stolen") {
          if (!triedBadDeposit && !isInsideBase(view.me.position, base1)) {
            triedBadDeposit = true;
            return { kind: "deposit" };
          }
          if (!triedBadPlace && isInsideBase(view.me.position, base1)) {
            triedBadPlace = true;
            return { kind: "place", pedestalIdx: 0 };
          }
          if (
            triedBadPlace &&
            !droppedStolen &&
            !isInsideBase(view.me.position, base0) &&
            !isInsideBase(view.me.position, base1)
          ) {
            droppedStolen = true;
            return { kind: "drop" };
          }
        }
        return realThief.tick(view);
      },
      onRejected(intent, rejection, view) {
        thiefRejections.push({ kind: intent.kind, reason: rejection });
        realThief.onRejected(intent, rejection, view);
      },
      getState: () => realThief.getState(),
    };

    runHeadlessRound({
      seed: 101,
      difficulties: ["normal", "normal"],
      durationSec: 180,
      customBrains: new Map([
        [0, base0Brain],
        [1, inspectingThief],
      ]),
    });

    expect(sawReservedBit).toBe(true);
    expect(thiefRejections).toContainEqual({
      kind: "deposit",
      reason: "DepositCrossingRequired",
    });
    expect(thiefRejections).toContainEqual({
      kind: "place",
      reason: "NotOwner",
    });
    if (droppedStolen) {
      expect(sawReservedClearedAfterDrop).toBe(true);
    }
  });

  it("skips reserved pedestals when placing bought creatures and respects reservedPedestals bitmask", () => {
    const base0 = ARENA_CONTRACT.bases[0]!;
    const roundStartSlot = 100;
    const roundEndSlot = roundStartSlot + msToSlots(ROUND_DURATION_MS, ER_SLOT_TIME_MS);

    const brain = createBrain({
      seat: 0,
      difficulty: "normal",
      rng: createRng(77),
    });

    // Pedestal 0 is empty BUT reserved (bit 0 = 1). Pedestal 1 is occupied. Pedestal 2 is free!
    const view: WorldView = {
      slot: 300,
      msPerSlot: ER_SLOT_TIME_MS,
      roundStartSlot,
      roundEndSlot,
      me: {
        seat: 0,
        position: base0.pedestals[2]!.px,
        carrying: {
          creatureId: 55,
          kind: "bought",
          originalOwnerSeat: 0,
          bankValue: 40,
          incomePerSec: 1.8,
        },
        cash: 100,
        stunnedUntilSlot: 0,
      },
      players: [
        {
          seat: 0,
          position: base0.pedestals[2]!.px,
          carrying: {
            creatureId: 55,
            kind: "bought",
            originalOwnerSeat: 0,
            bankValue: 40,
            incomePerSec: 1.8,
          },
          isBot: true,
          active: true,
        },
      ],
      bases: [
        {
          seat: 0,
          pedestals: [
            null,
            {
              id: 2,
              rarity: RARITY_ID.COMMON,
              mutation: 0,
              incomePerSec: 0.9,
              bankValue: 21,
            },
            null,
            null,
            null,
            null,
          ],
          reservedPedestals: 1 << 0,
          lockUntilSlot: 0,
          lockReadySlot: 9999,
          insuredUntilSlot: [0, 0, 0, 0, 0, 0],
          active: true,
        },
      ],
      belt: [],
    };

    const intent = brain.tick(view);
    expect(intent).toEqual({ kind: "place", pedestalIdx: 2 });
  });

  it("enforces rejection cooldown after 3 rejections of the same action+target and handles unknown errors safely", () => {
    const base0 = ARENA_CONTRACT.bases[0]!;
    const base1 = ARENA_CONTRACT.bases[1]!;
    const roundStartSlot = 100;
    const roundEndSlot = roundStartSlot + msToSlots(ROUND_DURATION_MS, ER_SLOT_TIME_MS);

    const brain = createBrain({
      seat: 0,
      difficulty: "normal",
      rng: createRng(99),
    });

    const view: WorldView = {
      slot: 200,
      msPerSlot: ER_SLOT_TIME_MS,
      roundStartSlot,
      roundEndSlot,
      me: {
        seat: 0,
        position: base1.pedestals[0]!.px,
        carrying: null,
        cash: 120,
        stunnedUntilSlot: 0,
      },
      players: [
        { seat: 0, position: base1.pedestals[0]!.px, carrying: null, isBot: true, active: true },
        { seat: 1, position: { x: 960, y: 900 }, carrying: null, isBot: true, active: true },
      ],
      bases: [
        {
          seat: 0,
          pedestals: [null, null, null, null, null, null],
          reservedPedestals: 0,
          lockUntilSlot: 0,
          lockReadySlot: 9999,
          insuredUntilSlot: [0, 0, 0, 0, 0, 0],
          active: true,
        },
        {
          seat: 1,
          pedestals: [
            {
              id: 50,
              rarity: RARITY_ID.EPIC,
              mutation: 0,
              incomePerSec: 12,
              bankValue: 200,
            },
            null,
            null,
            null,
            null,
            null,
          ],
          reservedPedestals: 0,
          lockUntilSlot: 0,
          lockReadySlot: 9999,
          insuredUntilSlot: [0, 0, 0, 0, 0, 0],
          active: true,
        },
      ],
      belt: [],
    };

    const grabIntent: BotIntent = { kind: "grab", seat: 1, pedestalIdx: 0 };
    expect(brain.tick(view)).toEqual(grabIntent);

    // 1st NotInRange -> forces moving closer rather than repeating immediately
    brain.onRejected(grabIntent, "NotInRange", view);
    const afterFirst = brain.tick({ ...view, slot: 202 });
    expect(afterFirst).not.toEqual(grabIntent);

    // 2nd and 3rd NotInRange -> abandons target for cooldown
    brain.onRejected(grabIntent, "NotInRange", { ...view, slot: 204 });
    brain.onRejected(grabIntent, "NotInRange", { ...view, slot: 206 });

    for (let t = 0; t < 10; t += 1) {
      const next = brain.tick({ ...view, slot: 208 + t * 2 });
      expect(next).not.toEqual(grabIntent);
    }

    // Unknown future rejection error string falls into safe default without crashing or looping
    const buyIntent: BotIntent = { kind: "buy", beltItemId: 777 };
    expect(() =>
      brain.onRejected(
        buyIntent,
        "UnknownFutureProgramError" as unknown as Rejection,
        { ...view, slot: 240 },
      ),
    ).not.toThrow();

    // DepositCrossingRequired causes brain to step outside own base first
    const depView: WorldView = {
      ...view,
      slot: 260,
      me: {
        seat: 0,
        position: base0.spawn,
        carrying: {
          creatureId: 88,
          kind: "stolen",
          originalOwnerSeat: 1,
          bankValue: 200,
          incomePerSec: 12,
        },
        cash: 120,
        stunnedUntilSlot: 0,
      },
    };
    brain.onRejected({ kind: "deposit" }, "DepositCrossingRequired", depView);
    const exitStep = brain.tick(depView);
    expect(exitStep.kind).toBe("move");
    if (exitStep.kind === "move") {
      // Moving south toward base 0 door exit (y increases)
      expect(exitStep.to.y).toBeGreaterThan(base0.spawn.y);
    }
  });

  it("enforces scripted guarantees: raid human before 90s and chase human thief immediately", () => {
    const base0 = ARENA_CONTRACT.bases[0]!;
    const base1 = ARENA_CONTRACT.bases[1]!;
    const roundStartSlot = 100;
    const roundEndSlot = roundStartSlot + msToSlots(ROUND_DURATION_MS, ER_SLOT_TIME_MS);

    const raider = createBrain({
      seat: 0,
      difficulty: "normal",
      rng: createRng(123),
      guarantees: { raidHumanBeforeMs: 90_000, chaseHumanThief: true },
    });

    const elapsed50sSlot = roundStartSlot + msToSlots(50_000, ER_SLOT_TIME_MS);
    const humanRaidView: WorldView = {
      slot: elapsed50sSlot,
      msPerSlot: ER_SLOT_TIME_MS,
      roundStartSlot,
      roundEndSlot,
      me: {
        seat: 0,
        position: { x: 640, y: 360 },
        carrying: null,
        cash: 120,
        stunnedUntilSlot: 0,
      },
      players: [
        { seat: 0, position: { x: 640, y: 360 }, carrying: null, isBot: true, active: true },
        { seat: 1, position: { x: 960, y: 240 }, carrying: null, isBot: false, active: true },
      ],
      bases: [
        {
          seat: 0,
          pedestals: [null, null, null, null, null, null],
          lockUntilSlot: 0,
          lockReadySlot: 0,
          insuredUntilSlot: [0, 0, 0, 0, 0, 0],
          active: true,
        },
        {
          seat: 1,
          pedestals: [
            {
              id: 7,
              rarity: RARITY_ID.COMMON,
              mutation: 0,
              incomePerSec: 1.2,
              bankValue: 32,
            },
            null,
            null,
            null,
            null,
            null,
          ],
          lockUntilSlot: 0,
          lockReadySlot: 9999,
          insuredUntilSlot: [0, 0, 0, 0, 0, 0],
          active: true,
        },
      ],
      belt: [],
    };

    const raidIntent = raider.tick(humanRaidView);
    expect(raider.getState()).toBe("Raid");
    expect(raidIntent.kind).toBe("move");
    if (raidIntent.kind === "move") {
      expect(raidIntent.to.x).toBeGreaterThan(humanRaidView.me.position.x);
    }

    const defender = createBrain({
      seat: 0,
      difficulty: "easy",
      rng: createRng(456),
      guarantees: { chaseHumanThief: true },
    });

    const chaseView: WorldView = {
      slot: roundStartSlot + 200,
      msPerSlot: ER_SLOT_TIME_MS,
      roundStartSlot,
      roundEndSlot,
      me: {
        seat: 0,
        position: { x: 400, y: 400 },
        carrying: null,
        cash: 100,
        stunnedUntilSlot: 0,
      },
      players: [
        { seat: 0, position: { x: 400, y: 400 }, carrying: null, isBot: true, active: true },
        {
          seat: 1,
          position: { x: 400 + TAG_RANGE_PX - 5, y: 400 },
          carrying: {
            creatureId: 42,
            kind: "stolen",
            originalOwnerSeat: 0,
            bankValue: 50,
          },
          isBot: false,
          active: true,
        },
      ],
      bases: [
        {
          seat: 0,
          pedestals: [null, null, null, null, null, null],
          lockUntilSlot: 0,
          lockReadySlot: 9999,
          insuredUntilSlot: [0, 0, 0, 0, 0, 0],
          active: true,
        },
        {
          seat: 1,
          pedestals: [null, null, null, null, null, null],
          lockUntilSlot: 0,
          lockReadySlot: 9999,
          insuredUntilSlot: [0, 0, 0, 0, 0, 0],
          active: true,
        },
      ],
      belt: [],
    };

    const tagIntent = defender.tick(chaseView);
    expect(tagIntent).toEqual({ kind: "tag", carrierSeat: 1 });
    expect(defender.getState()).toBe("Defend");

    const farChaseView: WorldView = {
      ...chaseView,
      slot: chaseView.slot + 2,
      players: [
        chaseView.players[0]!,
        {
          ...chaseView.players[1]!,
          position: { x: base1.spawn.x, y: 500 },
        },
      ],
    };
    const moveChase = defender.tick(farChaseView);
    expect(defender.getState()).toBe("Defend");
    expect(moveChase.kind).toBe("move");
    expect(base0.index).toBe(0);
  });
});
