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

function formatDelayRow(label: string, summaries: readonly SimRoundSummary[]): string {
  const n = summaries.length;
  const avg = (fn: (s: SimRoundSummary) => number): string =>
    (summaries.reduce((acc, s) => acc + fn(s), 0) / n).toFixed(1);
  const maxCarryConfSec = (
    Math.max(...summaries.flatMap((s) => s.longestCarryingConfinedTicksBySeat)) / 10
  ).toFixed(1);
  const maxAllConfSec = (
    Math.max(...summaries.flatMap((s) => s.longestConfinedTicksBySeat)) / 10
  ).toFixed(1);
  const totalGrabs = summaries.reduce((acc, s) => acc + s.grabs, 0);
  const totalWalkOuts = summaries.reduce((acc, s) => acc + s.stolenWalkOuts, 0);
  const walkOutPct = totalGrabs > 0 ? ((totalWalkOuts / totalGrabs) * 100).toFixed(2) : "0.00";
  const maxTooFastPerBot = Math.max(...summaries.flatMap((s) => s.tooFastBySeat));
  const maxCarryRejPerBot = Math.max(
    ...summaries.flatMap((s) => s.alreadyOrNotCarryingBySeat),
  );
  const maxWinRej = Math.max(
    ...summaries.map((s) => s.maxWindowSameActionRejections),
  );

  return `${label.padEnd(14)} | buys=${avg((s) => s.buys)} steals=${avg((s) => s.steals)} tags=${avg((s) => s.tags)} dep=${avg((s) => s.deposits)} TooFast=${avg((s) => s.rejectionsByReason.TooFast ?? 0)} (max/bot=${maxTooFastPerBot}) NotInRange=${avg((s) => s.rejectionsByReason.NotInRange ?? 0)} depRej=${avg((s) => s.depositRejections)} walkOuts=${totalWalkOuts}/${totalGrabs} (${walkOutPct}%) carryConf=${maxCarryConfSec}s allConf=${maxAllConfSec}s carryRejMax/bot=${maxCarryRejPerBot} win10sMax=${maxWinRej}`;
}

describe("Bot brain headless simulation and state machine", () => {
  it("runs 20 seeded 300s rounds at default delay=2 with all activity, confinement, walk-out, and rejection bounds", () => {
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

      // Confinement while carrying: <= 10 s (100 ticks) within 96 px radius
      for (const carryConf of summary.longestCarryingConfinedTicksBySeat) {
        expect(carryConf).toBeLessThanOrEqual(100);
      }

      // Per-bot rejection bounds
      for (const tf of summary.tooFastBySeat) {
        expect(tf).toBeLessThanOrEqual(5);
      }
      for (const carryRej of summary.alreadyOrNotCarryingBySeat) {
        expect(carryRej).toBeLessThanOrEqual(2);
      }

      // Sliding 10 s window loop detector (never reset by accepted moves)
      expect(summary.maxWindowSameActionRejections).toBeLessThanOrEqual(6);

      // Minimum rates per round at delay 2
      expect(summary.buys).toBeGreaterThanOrEqual(25);
      expect(summary.places).toBeGreaterThanOrEqual(1);
      expect(summary.steals).toBeGreaterThanOrEqual(10);
      expect(summary.tags).toBeGreaterThanOrEqual(8);
      expect(summary.locks).toBeGreaterThanOrEqual(1);
    }

    const totalGrabs = summaries.reduce((acc, s) => acc + s.grabs, 0);
    const totalWalkOuts = summaries.reduce((acc, s) => acc + s.stolenWalkOuts, 0);
    expect(totalWalkOuts / Math.max(1, totalGrabs)).toBeLessThan(0.05);

    console.info(formatDelayRow("main delay=2", summaries));
  }, 30_000);

  it("sweeps view delays 0 to 8 (10 mixed-difficulty rounds each) within confinement, walk-out, and rejection limits", () => {
    const mixed: readonly BotDifficulty[] = [
      "easy",
      "normal",
      "hard",
      "easy",
      "normal",
      "hard",
    ];
    const tableLines: string[] = [];

    for (let delay = 0; delay <= 8; delay += 1) {
      const summaries: SimRoundSummary[] = [];
      for (let r = 0; r < 10; r += 1) {
        const seed = 2000 + delay * 100 + r * 17;
        const summary = runHeadlessRound({
          seed,
          difficulties: mixed,
          durationSec: 300,
          viewDelayTicks: delay,
        });
        summaries.push(summary);

        for (const carryConf of summary.longestCarryingConfinedTicksBySeat) {
          expect(carryConf, `delay=${delay} seed=${seed}`).toBeLessThanOrEqual(100);
        }
        for (const tf of summary.tooFastBySeat) {
          expect(tf, `delay=${delay} seed=${seed}`).toBeLessThanOrEqual(5);
        }
        for (const carryRej of summary.alreadyOrNotCarryingBySeat) {
          expect(carryRej, `delay=${delay} seed=${seed}`).toBeLessThanOrEqual(2);
        }
        expect(
          summary.maxWindowSameActionRejections,
          `delay=${delay} seed=${seed}`,
        ).toBeLessThanOrEqual(6);

        expect(summary.buys).toBeGreaterThanOrEqual(1);
        expect(summary.places).toBeGreaterThanOrEqual(1);
        expect(summary.steals).toBeGreaterThanOrEqual(1);
        expect(summary.locks).toBeGreaterThanOrEqual(1);
      }

      if (delay <= 6) {
        const totalGrabs = summaries.reduce((acc, s) => acc + s.grabs, 0);
        const totalWalkOuts = summaries.reduce((acc, s) => acc + s.stolenWalkOuts, 0);
        expect(
          totalWalkOuts / Math.max(1, totalGrabs),
          `walkOuts at delay=${delay}`,
        ).toBeLessThan(0.05);
      }

      tableLines.push(formatDelayRow(`delay=${delay}`, summaries));
    }

    console.info("Delay 0..8 sweep:\n" + tableLines.join("\n"));
  }, 60_000);

  it("handles delay 3 with 32 px range mismatch, 10% dropped intents, 10% stale views, and 3-tick delayed rejections", () => {
    const mixed: readonly BotDifficulty[] = [
      "easy",
      "normal",
      "hard",
      "easy",
      "normal",
      "hard",
    ];

    // 1. Delay 3 with 32 px world range (stricter than brain's assumed 40 px) and 32 px brain override
    for (const [label, opts] of [
      ["delay3+w32", { viewDelayTicks: 3, interactRangePx: 32 }],
      ["delay3+b32", { viewDelayTicks: 3, brainInteractRangePx: 32 }],
    ] as const) {
      const summaries: SimRoundSummary[] = [];
      for (let r = 0; r < 6; r += 1) {
        const summary = runHeadlessRound({
          seed: 3100 + r * 29,
          difficulties: mixed,
          durationSec: 300,
          ...opts,
        });
        summaries.push(summary);
        for (const carryConf of summary.longestCarryingConfinedTicksBySeat) {
          expect(carryConf, label).toBeLessThanOrEqual(100);
        }
        expect(summary.maxWindowSameActionRejections, label).toBeLessThanOrEqual(6);
        expect(summary.steals, label).toBeGreaterThanOrEqual(1);
      }
      console.info(formatDelayRow(label, summaries));
    }

    // 2. 10% dropped intents at delay 0 and delay 2
    for (const delay of [0, 2]) {
      const summaries: SimRoundSummary[] = [];
      for (let r = 0; r < 6; r += 1) {
        const summary = runHeadlessRound({
          seed: 4100 + delay * 100 + r * 31,
          difficulties: mixed,
          durationSec: 300,
          viewDelayTicks: delay,
          dropRate: 0.1,
        });
        summaries.push(summary);
        for (const carryConf of summary.longestCarryingConfinedTicksBySeat) {
          expect(carryConf, `drop10 d=${delay}`).toBeLessThanOrEqual(100);
        }
        for (const tf of summary.tooFastBySeat) {
          expect(tf, `drop10 d=${delay}`).toBeLessThanOrEqual(40);
        }
        expect(
          summary.maxWindowSameActionRejections,
          `drop10 d=${delay}`,
        ).toBeLessThanOrEqual(6);
        expect(summary.steals).toBeGreaterThanOrEqual(1);
      }
      console.info(formatDelayRow(`drop10 d=${delay}`, summaries));
    }

    // 3. 10% stale views at delay 2
    {
      const summaries: SimRoundSummary[] = [];
      for (let r = 0; r < 6; r += 1) {
        const summary = runHeadlessRound({
          seed: 4500 + r * 37,
          difficulties: mixed,
          durationSec: 300,
          viewDelayTicks: 2,
          staleViewRate: 0.1,
        });
        summaries.push(summary);
        for (const carryConf of summary.longestCarryingConfinedTicksBySeat) {
          expect(carryConf, "stale10 d=2").toBeLessThanOrEqual(100);
        }
        for (const tf of summary.tooFastBySeat) {
          expect(tf, "stale10 d=2").toBeLessThanOrEqual(5);
        }
        for (const carryRej of summary.alreadyOrNotCarryingBySeat) {
          expect(carryRej, "stale10 d=2").toBeLessThanOrEqual(2);
        }
        expect(summary.maxWindowSameActionRejections).toBeLessThanOrEqual(6);
        expect(summary.steals).toBeGreaterThanOrEqual(1);
      }
      console.info(formatDelayRow("stale10 d=2", summaries));
    }

    // 4. Rejections 3 ticks late at delay 2
    {
      const summaries: SimRoundSummary[] = [];
      for (let r = 0; r < 6; r += 1) {
        const summary = runHeadlessRound({
          seed: 4800 + r * 43,
          difficulties: mixed,
          durationSec: 300,
          viewDelayTicks: 2,
          rejectionDelayTicks: 3,
        });
        summaries.push(summary);
        for (const carryConf of summary.longestCarryingConfinedTicksBySeat) {
          expect(carryConf, "rejDelay3 d=2").toBeLessThanOrEqual(100);
        }
        expect(summary.maxWindowSameActionRejections).toBeLessThanOrEqual(6);
        expect(summary.steals).toBeGreaterThanOrEqual(1);
      }
      console.info(formatDelayRow("rejDelay3 d=2", summaries));
    }
  }, 45_000);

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
        viewDelayTicks: 2,
      });

      for (const seat of summary.perSeat) {
        if (seat.difficulty === "hard") {
          hardTotalNw += seat.netWorth;
          hardCount += 1;
        } else {
          easyTotalNw += seat.netWorth;
          easyCount += 1;
        }
      }
    }

    const hardMean = hardTotalNw / hardCount;
    const easyMean = easyTotalNw / easyCount;
    console.info(
      `Difficulty comparison (20 rounds, delay=2): Hard avg net worth = ${hardMean.toFixed(1)}, Easy avg net worth = ${easyMean.toFixed(1)}`,
    );
    expect(hardMean).toBeGreaterThan(easyMean);
  }, 30_000);

  it("leaves the belt alone for a while after a purchase", () => {
    const pauseTicks = 300;
    const brain = createBrain({
      seat: 0,
      difficulty: "hard",
      rng: createRng(5),
      shopPauseMs: pauseTicks * 100,
    });
    let tick = 0;
    let storedAt = -Infinity;
    let wasCarrying = false;
    const gaps: number[] = [];
    const watched: BotBrain = {
      ...brain,
      tick(view) {
        tick += 1;
        const carries = view.me.carrying?.kind === "bought";
        if (wasCarrying && !carries) storedAt = tick;
        wasCarrying = carries;
        const intent = brain.tick(view);
        if (intent.kind === "buy") gaps.push(tick - storedAt);
        return intent;
      },
    };
    runHeadlessRound({ seed: 5, customBrains: new Map([[0, watched]]) });
    expect(gaps.length).toBeGreaterThan(3);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(pauseTicks);
  });

  it("gives a human thief a head start", () => {
    const headStartTicks = 40;
    let tags = 0;
    for (let seed = 1; seed <= 6; seed += 1) {
      const brain = createBrain({
        seat: 1,
        difficulty: "hard",
        rng: createRng(seed),
        guarantees: { chaseHumanThief: true, humanHeadStartMs: headStartTicks * 100 },
      });
      let seenFor = 0;
      const watched: BotBrain = {
        ...brain,
        tick(view) {
          const { carrying } = view.players.find((player) => player.seat === 0)!;
          seenFor = carrying?.kind === "stolen" && carrying.fromSeat === 1 ? seenFor + 1 : 0;
          const intent = brain.tick(view);
          if (intent.kind === "tag" && intent.carrierSeat === 0) {
            tags += 1;
            expect(seenFor).toBeGreaterThan(headStartTicks);
          }
          return intent;
        },
      };
      runHeadlessRound({
        seed,
        difficulties: ["hard", "hard"],
        isBotBySeat: [false, true],
        customBrains: new Map([[1, watched]]),
      });
    }
    expect(tags).toBeGreaterThan(0);
  });

  it("is strictly deterministic for a given seed", () => {
    const a = runHeadlessRound({ seed: 7777, durationSec: 60, viewDelayTicks: 2, dropRate: 0.1 });
    const b = runHeadlessRound({ seed: 7777, durationSec: 60, viewDelayTicks: 2, dropRate: 0.1 });
    expect(a).toEqual(b);
  });

  it("Section B: decides own-door deposit from view (never walks out when view lags, re-crosses only when view lacks flag)", () => {
    const base0 = ARENA_CONTRACT.bases[0]!;
    const roundStartSlot = 100;
    const roundEndSlot = roundStartSlot + msToSlots(ROUND_DURATION_MS, ER_SLOT_TIME_MS);
    const brain = createBrain({ seat: 0, difficulty: "normal", rng: createRng(12) });

    const stolen = {
      creatureId: 88,
      kind: "stolen" as const,
      fromSeat: 1,
      bankValue: 120,
      incomePerSec: 6,
    };

    const makeView = (
      slot: number,
      pos: { x: number; y: number },
      crossingId: number | null | undefined,
    ): WorldView => ({
      slot,
      msPerSlot: ER_SLOT_TIME_MS,
      roundStartSlot,
      roundEndSlot,
      me: {
        seat: 0,
        position: pos,
        carrying: stolen,
        cash: 120,
        stunnedUntilSlot: 0,
        depositCrossingCreatureId: crossingId,
      },
      players: [
        { seat: 0, position: pos, carrying: stolen, isBot: true, active: true },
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
      ],
      belt: [],
    });

    // Step from outside door (y = 280) inward past y = 272 while view lags outside with null flag
    const outsideDoor = { x: 384, y: 280 };
    const step1 = brain.tick(makeView(200, outsideDoor, null));
    expect(step1.kind).toBe("move");
    if (step1.kind === "move") {
      expect(step1.to.y).toBeLessThan(outsideDoor.y); // Stepping inward (north)
      expect(isInsideBase(step1.to, base0)).toBe(true);
    }

    // View STILL shows outsideDoor with crossingId=null while predicted pos is now inside:
    // Must NOT deposit and must NOT walk back out (y must stay <= predicted or idle)
    const step2 = brain.tick(makeView(202, outsideDoor, null));
    expect(step2.kind).not.toBe("deposit");
    if (step2.kind === "move") {
      expect(step2.to.y).toBeLessThanOrEqual(272); // Still inward, never walking south/outward
    }

    // View catches up to step1's endpoint inside base0 WITH matching depositCrossingCreatureId=88 -> sends deposit!
    const insideDoor = step1.kind === "move" ? step1.to : { x: 384, y: 265 };
    const dep = brain.tick(makeView(204, insideDoor, 88));
    expect(dep).toEqual({ kind: "deposit" });

    // Separate brain: view ITSELF shows bot inside own base near door with crossingId=null -> must walk outward until view confirms outside
    const brain2 = createBrain({ seat: 0, difficulty: "normal", rng: createRng(13) });
    const nearInnerDoor = { x: 384, y: 240 };
    const out1 = brain2.tick(makeView(300, nearInnerDoor, null));
    expect(out1.kind).toBe("move");
    if (out1.kind === "move") {
      expect(out1.to.y).toBeGreaterThan(nearInnerDoor.y); // Walking south (outward)
    }
    // Keep stepping outward while view still reports nearInnerDoor; once predicted is outside, must idle (not walk back in prematurely)
    let lastPos = out1.kind === "move" ? out1.to : nearInnerDoor;
    let idledWaitingForOutsideView = false;
    for (let t = 1; t < 10; t += 1) {
      const intent = brain2.tick(makeView(300 + t * 2, nearInnerDoor, null));
      if (intent.kind === "move") {
        expect(intent.to.y).toBeGreaterThanOrEqual(lastPos.y);
        lastPos = intent.to;
      } else if (intent.kind === "idle" && !isInsideBase(lastPos, base0)) {
        idledWaitingForOutsideView = true;
        break;
      }
    }
    expect(idledWaitingForOutsideView).toBe(true);

    // Once the VIEW confirms bot is outside (matching lastPos), brain immediately walks inward again
    const backIn = brain2.tick(makeView(340, lastPos, null));
    expect(backIn.kind).toBe("move");
    if (backIn.kind === "move") {
      expect(backIn.to.y).toBeLessThan(lastPos.y);
    }
  });

  it("Section C4: finishes raiding a rival base that locks after entry and exits through the locked door", () => {
    const base1 = ARENA_CONTRACT.bases[1]!;
    const roundStartSlot = 100;
    const roundEndSlot = roundStartSlot + msToSlots(ROUND_DURATION_MS, ER_SLOT_TIME_MS);
    const brain = createBrain({ seat: 0, difficulty: "normal", rng: createRng(33) });

    // Bot is already inside rival base 1 when rival base 1 becomes locked (lockUntilSlot = 900)
    const insideRivalView: WorldView = {
      slot: 300,
      msPerSlot: ER_SLOT_TIME_MS,
      roundStartSlot,
      roundEndSlot,
      me: {
        seat: 0,
        position: base1.spawn,
        carrying: null,
        cash: 100,
        stunnedUntilSlot: 0,
      },
      players: [
        { seat: 0, position: base1.spawn, carrying: null, isBot: true, active: true },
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
              id: 40,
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
          lockUntilSlot: 900,
          lockReadySlot: 2300,
          insuredUntilSlot: [0, 0, 0, 0, 0, 0],
          active: true,
        },
      ],
      belt: [],
    };

    // Must still pursue & grab pedestal 0 inside locked base 1
    let pos = base1.spawn;
    let grabbed = false;
    for (let t = 0; t < 15; t += 1) {
      const intent = brain.tick({
        ...insideRivalView,
        slot: 300 + t * 2,
        me: { ...insideRivalView.me, position: pos },
      });
      if (intent.kind === "grab") {
        expect(intent).toEqual({ kind: "grab", seat: 1, pedestalIdx: 0 });
        grabbed = true;
        break;
      }
      expect(intent.kind).toBe("move");
      if (intent.kind === "move") {
        pos = intent.to;
      }
    }
    expect(grabbed).toBe(true);

    // After grabbing while base 1 is still locked, bot must successfully walk OUT through the locked door
    const carryingView: WorldView = {
      ...insideRivalView,
      slot: 340,
      me: {
        ...insideRivalView.me,
        position: pos,
        carrying: {
          creatureId: 40,
          kind: "stolen",
          fromSeat: 1,
          bankValue: 200,
          incomePerSec: 12,
        },
      },
    };
    let exitedLockedRival = false;
    for (let t = 0; t < 25; t += 1) {
      const intent = brain.tick({
        ...carryingView,
        slot: 340 + t * 2,
        me: { ...carryingView.me, position: pos },
      });
      if (intent.kind === "move") {
        pos = intent.to;
        if (!isInsideBase(pos, base1)) {
          exitedLockedRival = true;
          break;
        }
      }
    }
    expect(exitedLockedRival).toBe(true);
  });

  it("Section C6: treats unexpected carry disappearance as a tag and stops sending moves until stun ends", () => {
    const roundStartSlot = 100;
    const roundEndSlot = roundStartSlot + msToSlots(ROUND_DURATION_MS, ER_SLOT_TIME_MS);
    const brain = createBrain({ seat: 0, difficulty: "normal", rng: createRng(55) });

    const stolen = {
      creatureId: 77,
      kind: "stolen" as const,
      fromSeat: 1,
      bankValue: 90,
      incomePerSec: 4,
    };

    const makeView = (
      slot: number,
      carrying: typeof stolen | null,
      stunnedUntilSlot: number,
    ): WorldView => ({
      slot,
      msPerSlot: ER_SLOT_TIME_MS,
      roundStartSlot,
      roundEndSlot,
      me: {
        seat: 0,
        position: { x: 600, y: 500 },
        carrying,
        cash: 100,
        stunnedUntilSlot,
      },
      players: [
        { seat: 0, position: { x: 600, y: 500 }, carrying, isBot: true, active: true },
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
      ],
      belt: [],
    });

    // Tick 1: carrying stolen creature, moving home
    const m1 = brain.tick(makeView(200, stolen, 0));
    expect(m1.kind).toBe("move");

    // Tick 2: carried creature disappears unexpectedly with stun until slot 230
    expect(brain.tick(makeView(202, null, 230))).toEqual({ kind: "idle" });
    expect(brain.getState()).toBe("Idle");

    // Stays idle while slot < 230
    expect(brain.tick(makeView(210, null, 230))).toEqual({ kind: "idle" });
    expect(brain.tick(makeView(228, null, 230))).toEqual({ kind: "idle" });

    // Resumes moving once slot >= 230
    const resumed = brain.tick(makeView(230, null, 230));
    expect(resumed.kind).toBe("move");
  });

  it("walks outside own base before dropping, and headless world enforces drop, reserved pedestals, place/deposit, and stun rules", () => {
    const base0 = ARENA_CONTRACT.bases[0]!;
    const base1 = ARENA_CONTRACT.bases[1]!;

    // 1. World rejects drop inside own base with NotInRange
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

    // 2. World enforces reserved pedestals, place-only-for-bought (NotOwner), and DepositCrossingRequired
    // Give seat 0 an easy defender so seat 1 reliably reaches base 1 with a stolen creature to test place -> NotOwner
    const base0Brain = createBrain({ seat: 0, difficulty: "easy", rng: createRng(10) });
    const thiefRejections: { kind: BotIntent["kind"]; reason: Rejection }[] = [];
    let sawReservedBit = false;
    let triedBadPlace = false;
    let triedBadDeposit = false;
    const realThief = createBrain({ seat: 1, difficulty: "hard", rng: createRng(20) });

    const inspectingThief: BotBrain = {
      tick(view) {
        const b0 = view.bases.find((b) => b.seat === 0);
        if (b0 && (b0.reservedPedestals ?? 0) !== 0) {
          sawReservedBit = true;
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
      difficulties: ["easy", "hard"],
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
  });

  it("enforces rejection cooldown, unknown error safe default, reserved pedestal skip, and scripted guarantees", () => {
    const base0 = ARENA_CONTRACT.bases[0]!;
    const base1 = ARENA_CONTRACT.bases[1]!;
    const roundStartSlot = 100;
    const roundEndSlot = roundStartSlot + msToSlots(ROUND_DURATION_MS, ER_SLOT_TIME_MS);

    // Reserved pedestal skip
    const placer = createBrain({ seat: 0, difficulty: "normal", rng: createRng(77) });
    const placeView: WorldView = {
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
          fromSeat: 0,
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
            fromSeat: 0,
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
            { id: 2, rarity: RARITY_ID.COMMON, mutation: 0, incomePerSec: 0.9, bankValue: 21 },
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
    expect(placer.tick(placeView)).toEqual({ kind: "place", pedestalIdx: 2 });

    // Unknown error safe default + 3-rejection cooldown
    const brain = createBrain({ seat: 0, difficulty: "normal", rng: createRng(99) });
    const grabIntent: BotIntent = { kind: "grab", seat: 1, pedestalIdx: 0 };
    const grabView: WorldView = {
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
            { id: 50, rarity: RARITY_ID.EPIC, mutation: 0, incomePerSec: 12, bankValue: 200 },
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
    expect(brain.tick(grabView)).toEqual(grabIntent);
    brain.onRejected(grabIntent, "NotInRange", grabView);
    expect(brain.tick({ ...grabView, slot: 202 })).not.toEqual(grabIntent);
    brain.onRejected(grabIntent, "NotInRange", { ...grabView, slot: 204 });
    brain.onRejected(grabIntent, "NotInRange", { ...grabView, slot: 206 });
    for (let t = 0; t < 10; t += 1) {
      expect(brain.tick({ ...grabView, slot: 208 + t * 2 })).not.toEqual(grabIntent);
    }
    expect(() =>
      brain.onRejected(
        { kind: "buy", beltSlot: 0, expectedCreatureId: 777 },
        "UnknownFutureProgramError" as unknown as Rejection,
        { ...grabView, slot: 240 },
      ),
    ).not.toThrow();

    // Scripted guarantees: human raid before 90s and chase human thief
    const defender = createBrain({
      seat: 0,
      difficulty: "easy",
      rng: createRng(456),
      guarantees: { chaseHumanThief: true, raidHumanBeforeMs: 90_000 },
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
            fromSeat: 0,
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
          reservedPedestals: 0,
          lockUntilSlot: 0,
          lockReadySlot: 9999,
          insuredUntilSlot: [0, 0, 0, 0, 0, 0],
          active: true,
        },
        {
          seat: 1,
          pedestals: [null, null, null, null, null, null],
          reservedPedestals: 0,
          lockUntilSlot: 0,
          lockReadySlot: 9999,
          insuredUntilSlot: [0, 0, 0, 0, 0, 0],
          active: true,
        },
      ],
      belt: [],
    };
    expect(defender.tick(chaseView)).toEqual({ kind: "tag", carrierSeat: 1 });
    expect(defender.getState()).toBe("Defend");
  });
});
