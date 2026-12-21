import {
  ARENA_CONTRACT,
  ER_SLOT_TIME_MS,
  RARITY_ID,
  ROUND_DURATION_MS,
  TAG_RANGE_PX,
  msToSlots,
} from "shared";
import { describe, expect, it } from "vitest";
import {
  createBrain,
  createRng,
  type BotDifficulty,
  type WorldView,
} from "../index.js";
import { runHeadlessRound } from "../sim.js";

describe("Bot brain headless simulation and state machine", () => {
  it("runs 20 seeded 300s rounds of 6 Normal bots with no stuck bots and full gameplay coverage", () => {
    const rounds = 20;
    const summaries = [];

    for (let i = 0; i < rounds; i += 1) {
      const seed = 1001 + i * 37;
      const summary = runHeadlessRound({
        seed,
        difficulties: ["normal", "normal", "normal", "normal", "normal", "normal"],
        durationSec: 300,
      });
      summaries.push(summary);

      // No bot stuck > 5.0 s (50 ticks at 10 Hz) while not stunned / idle by choice
      for (const maxStuck of summary.maxStuckTicksBySeat) {
        expect(maxStuck).toBeLessThanOrEqual(50);
      }

      // Every emitted move passes shared validateMove
      expect(summary.moveRejections).toBe(0);

      // Every round produces at least 1 buy, 1 place, 1 steal (grab + deposit), 1 tag, 1 lock
      expect(summary.buys).toBeGreaterThanOrEqual(1);
      expect(summary.places).toBeGreaterThanOrEqual(1);
      expect(summary.grabs).toBeGreaterThanOrEqual(1);
      expect(summary.deposits).toBeGreaterThanOrEqual(1);
      expect(summary.steals).toBeGreaterThanOrEqual(1);
      expect(summary.tags).toBeGreaterThanOrEqual(1);
      expect(summary.locks).toBeGreaterThanOrEqual(1);
    }

    // Print summary table for verification output
    const lines = summaries.map(
      (s, idx) =>
        `R${String(idx + 1).padStart(2, "0")} (seed=${s.seed}): buys=${s.buys} places=${s.places} grabs=${s.grabs} deposits=${s.deposits} steals=${s.steals} tags=${s.tags} locks=${s.locks} ins=${s.insurances} maxStuck=${Math.max(...s.maxStuckTicksBySeat)}t`,
    );
    console.info(lines.join("\n"));
  }, 30_000);

  it("Hard bots out-earn Easy bots on average over 20 seeded rounds", () => {
    const rounds = 20;
    let hardTotalNw = 0;
    let hardCount = 0;
    let easyTotalNw = 0;
    let easyCount = 0;

    for (let i = 0; i < rounds; i += 1) {
      const seed = 5001 + i * 53;
      // Alternate seat layouts across rounds to remove any top/bottom/corner bias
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

  it("handles all typed rejections cleanly without crashing or locking up", () => {
    const brain = createBrain({
      seat: 0,
      difficulty: "normal",
      rng: createRng(99),
    });

    const base0 = ARENA_CONTRACT.bases[0]!;
    const base1 = ARENA_CONTRACT.bases[1]!;
    const roundStartSlot = 100;
    const roundEndSlot = roundStartSlot + msToSlots(ROUND_DURATION_MS, ER_SLOT_TIME_MS);

    const makeView = (overrides?: Partial<WorldView>): WorldView => ({
      slot: 200,
      msPerSlot: ER_SLOT_TIME_MS,
      roundStartSlot,
      roundEndSlot,
      me: {
        seat: 0,
        position: base0.spawn,
        carrying: null,
        cash: 120,
        stunnedUntilSlot: 0,
      },
      players: [
        { seat: 0, position: base0.spawn, carrying: null, isBot: true, active: true },
        { seat: 1, position: { x: 960, y: 900 }, carrying: null, isBot: true, active: true },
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
          lockUntilSlot: 0,
          lockReadySlot: 9999,
          insuredUntilSlot: [0, 0, 0, 0, 0, 0],
          active: true,
        },
      ],
      belt: [
        {
          id: 10,
          position: { x: 600, y: 640 },
          direction: "ltr",
          price: 45,
          rarity: RARITY_ID.COMMON,
          expiresAtSlot: 450,
        },
      ],
      ...overrides,
    });

    const view = makeView();

    // 1. TooFast causes backoff -> next tick emits idle
    brain.onRejected({ kind: "move", to: { x: 384, y: 210 } }, "TooFast", view);
    expect(brain.tick(view)).toEqual({ kind: "idle" });

    // 2. DoorLocked aborts raid on seat 1 and switches target
    brain.onRejected({ kind: "grab", seat: 1, pedestalIdx: 0 }, "DoorLocked", view);
    const afterLock = brain.tick({ ...view, slot: 204 });
    expect(afterLock.kind).not.toBe("grab");

    // 3. NoFreePedestal while carrying triggers kiosk sell or drop
    const fullView = makeView({
      slot: 210,
      me: {
        seat: 0,
        position: base0.kiosk,
        carrying: {
          creatureId: 99,
          kind: "bought",
          originalOwnerSeat: 0,
          bankValue: 300,
          incomePerSec: 15,
        },
        cash: 120,
        stunnedUntilSlot: 0,
      },
      bases: [
        {
          seat: 0,
          pedestals: Array.from({ length: 6 }, (_, i) => ({
            id: i + 1,
            rarity: RARITY_ID.COMMON,
            mutation: 0,
            incomePerSec: 0.6,
            bankValue: 14,
          })),
          lockUntilSlot: 0,
          lockReadySlot: 9999,
          insuredUntilSlot: [0, 0, 0, 0, 0, 0],
          active: true,
        },
        view.bases[1]!,
      ],
    });
    brain.onRejected({ kind: "place", pedestalIdx: 0 }, "NoFreePedestal", fullView);
    const sellIntent = brain.tick(fullView);
    expect(sellIntent.kind).toBe("sellToBank");

    // 4. Stunned -> idle
    brain.onRejected({ kind: "move", to: base1.spawn }, "Stunned", view);
    expect(brain.getState()).toBe("Idle");

    // 5. InsufficientCash blacklists belt item and re-evaluates
    brain.onRejected({ kind: "buy", beltItemId: 10 }, "InsufficientCash", view);
    const afterCash = brain.tick({ ...view, slot: 220 });
    expect(afterCash.kind).not.toBe("buy");
  });

  it("enforces scripted guarantees: raid human before 90s and chase human thief immediately", () => {
    const base0 = ARENA_CONTRACT.bases[0]!;
    const base1 = ARENA_CONTRACT.bases[1]!;
    const roundStartSlot = 100;
    const roundEndSlot = roundStartSlot + msToSlots(ROUND_DURATION_MS, ER_SLOT_TIME_MS);

    // 1. Human raid guarantee: even with human defending nearby, bot prioritizes raiding human before 90s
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
      // Moving east toward human's base 1 (x = 960)
      expect(raidIntent.to.x).toBeGreaterThan(humanRaidView.me.position.x);
    }

    // 2. Chase human thief guarantee: even an Easy bot with reactionDelayTicks=10 reacts immediately to a human thief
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

    // Also verify far chase against human thief (outside tag range)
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
