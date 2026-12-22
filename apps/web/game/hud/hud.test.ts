import {
  DOOR_LOCK_DURATION_MS,
  DOOR_LOCK_RECHARGE_MS,
  ROUND_DURATION_MS,
  SPECIES,
  STARTING_CASH_MILLI,
} from "shared";
import { describe, expect, it } from "vitest";
import { MockPlayerSimulation } from "../render/mockSimulation";
import { BASE_PALETTE, DEPOT_COLORS, TAG_SPEC, contrastRatio } from "../render/palette";
import {
  deriveTagBarcode,
  deriveTagTiltDeg,
  formatCash,
  formatIncome,
  formatLockCountdown,
  formatRoundTimer,
  getRoundRemainingMs,
  hashTagId,
  isRoundTimerUrgent,
} from "./format";
import {
  createInitialMockHudSimulation,
  isHudMockEnabled,
  stepMockHudSimulation,
  triggerMockDoorLock,
} from "./mockHud";
import {
  SCOREBOARD_COMPACT_MEDIA_QUERY,
  resolveScoreboardOpenAfterMediaChange,
  shouldScoreboardStartOpen,
} from "./Scoreboard";

describe("HUD cash and income formatting", () => {
  it("formats milli-cash as whole currency units with thousands separators and no dollar sign", () => {
    expect(formatCash(0)).toBe("0");
    expect(formatCash(999)).toBe("0");
    expect(formatCash(1_000)).toBe("1");
    expect(formatCash(1_240_000)).toBe("1,240");
    expect(formatCash(14_820_999)).toBe("14,820");
    expect(formatCash(1_234_567_000)).toBe("1,234,567");
    expect(formatCash(-5_400)).toBe("-5");
    expect(formatCash(-400)).toBe("0");
    expect(formatCash(Number.NaN)).toBe("0");
    expect(formatCash(1_420_999n)).toBe("1,420");
  });

  it("formats income per second without a dollar sign, adding one decimal only when needed", () => {
    expect(formatIncome(0)).toBe("+0/s");
    expect(formatIncome(18_000)).toBe("+18/s");
    expect(formatIncome(142_500)).toBe("+142.5/s");
    expect(formatIncome(1_250_300)).toBe("+1,250.3/s");
    expect(formatIncome(1_250_960)).toBe("+1,251/s");
    expect(formatIncome(-3_200)).toBe("-3.2/s");
    expect(formatIncome(Number.POSITIVE_INFINITY)).toBe("+0/s");
  });
});

describe("HUD round timer and lock countdown formatting", () => {
  it("computes remaining ms and formats MM:SS", () => {
    expect(getRoundRemainingMs(null, 1000)).toBeNull();
    expect(getRoundRemainingMs(10_000, 12_000)).toBe(0);
    expect(getRoundRemainingMs(310_000, 10_000)).toBe(300_000);

    expect(formatRoundTimer(null)).toBe("--:--");
    expect(formatRoundTimer(ROUND_DURATION_MS)).toBe("05:00");
    expect(formatRoundTimer(29_001)).toBe("00:30");
    expect(formatRoundTimer(29_000)).toBe("00:29");
    expect(formatRoundTimer(500)).toBe("00:01");
    expect(formatRoundTimer(0)).toBe("00:00");
  });

  it("flags round timer as urgent strictly under 30 seconds", () => {
    expect(isRoundTimerUrgent(null)).toBe(false);
    expect(isRoundTimerUrgent(30_000)).toBe(false);
    expect(isRoundTimerUrgent(29_999)).toBe(true);
    expect(isRoundTimerUrgent(0)).toBe(true);
  });

  it("formats short lock countdowns", () => {
    expect(formatLockCountdown(0)).toBe("0s");
    expect(formatLockCountdown(650)).toBe("0.7s");
    expect(formatLockCountdown(14_200)).toBe("15s");
  });
});

describe("Shipping tag deterministic barcode and tilt", () => {
  it("produces stable hashes, barcodes, and bounded tilt angles for real IDs", () => {
    const idA = "demo-base-0";
    const idB = "mock-toast-4";

    expect(hashTagId(idA)).toBe(hashTagId(idA));
    expect(hashTagId(idA)).not.toBe(hashTagId(idB));

    const barcodeA1 = deriveTagBarcode(idA, 18);
    const barcodeA2 = deriveTagBarcode(idA, 18);
    const barcodeB = deriveTagBarcode(idB, 18);

    expect(barcodeA1).toEqual(barcodeA2);
    expect(barcodeA1.bars).toHaveLength(18);
    expect(barcodeA1.bars).not.toEqual(barcodeB.bars);
    expect(barcodeA1.viewBoxWidth).toBeGreaterThan(20);

    for (const sample of [idA, idB, "room-alpha", "tx-5k9z", "bay-5"]) {
      const tilt = deriveTagTiltDeg(sample);
      expect(Math.abs(tilt)).toBeLessThanOrEqual(TAG_SPEC.maxTiltDeg);
    }
  });
});

describe("mockHud gating, shared-config grounding, and ticking simulation", () => {
  it("enables mock HUD only when ?mock=1 is explicitly set", () => {
    expect(isHudMockEnabled("")).toBe(false);
    expect(isHudMockEnabled("?room=demo")).toBe(false);
    expect(isHudMockEnabled("?mock=0")).toBe(false);
    expect(isHudMockEnabled("?mock=true")).toBe(false);
    expect(isHudMockEnabled("?mock=1")).toBe(true);
    expect(isHudMockEnabled("?foo=bar&mock=1")).toBe(true);
  });

  it("uses shared species, starting cash, round duration, and mockSimulation player names", () => {
    const sim = createInitialMockHudSimulation(1_000_000);
    const vm = sim.viewModel;
    const validSpeciesNames = new Set<string>(SPECIES.map((s) => s.name));
    const arenaNames = new Set<string>(
      new MockPlayerSimulation().getSnapshot().map((p) => p.name),
    );

    expect(vm.cashMilli).toBe(STARTING_CASH_MILLI);
    expect(vm.roundEndsAtMs).toBe(1_000_000 + ROUND_DURATION_MS);
    expect(vm.incomeMilliPerSec).toBe(15_300); // Couchbear(Rare) + Snorklet(Rare) + Cactopus + Toastrat

    // All occupied pedestals reference real generated species from shared
    const occupied = vm.pedestals.filter((p) => p.occupied);
    expect(occupied.length).toBeGreaterThan(0);
    for (const slot of occupied) {
      expect(validSpeciesNames.has(slot.speciesName ?? "")).toBe(true);
    }

    // All scoreboard players match MockPlayerSimulation names and stay in realistic early-round bounds
    expect(vm.scoreboard).toHaveLength(6);
    for (const row of vm.scoreboard) {
      expect(arenaNames.has(row.name)).toBe(true);
      expect(row.netWorthMilli).toBeGreaterThanOrEqual(STARTING_CASH_MILLI);
      expect(row.netWorthMilli).toBeLessThan(2_000_000);
    }
  });

  it("advances cash, timer, toasts (~8s), and door lock cycle", () => {
    let sim = createInitialMockHudSimulation(1_000_000);
    const startCash = sim.viewModel.cashMilli;
    const startEndsAt = sim.viewModel.roundEndsAtMs!;

    expect(sim.viewModel.pedestals).toHaveLength(6);
    expect(sim.viewModel.scoreboard.filter((r) => r.isLocal)).toHaveLength(1);
    expect(sim.viewModel.toasts).toHaveLength(1);

    // Step 4 seconds: cash grows by derived income, no new toast yet
    sim = stepMockHudSimulation(sim, 4_000);
    expect(sim.viewModel.cashMilli).toBe(startCash + sim.viewModel.incomeMilliPerSec * 4);
    expect(sim.viewModel.nowMs).toBe(1_004_000);
    expect(sim.viewModel.roundEndsAtMs).toBe(startEndsAt);
    expect(sim.viewModel.toasts).toHaveLength(1);

    // Step another 4 seconds: 8s elapsed -> second toast arrives
    sim = stepMockHudSimulation(sim, 4_000);
    expect(sim.viewModel.toasts).toHaveLength(2);

    // Trigger door lock -> active (DOOR_LOCK_DURATION_MS) -> recharging (DOOR_LOCK_RECHARGE_MS) -> ready
    sim = triggerMockDoorLock(sim);
    expect(sim.viewModel.lock.state).toBe("active");
    expect(sim.viewModel.lock.remainingMs).toBe(DOOR_LOCK_DURATION_MS);

    // Ignore duplicate lock trigger while active
    const duringActive = triggerMockDoorLock(sim);
    expect(duringActive.viewModel.lock.state).toBe("active");

    // Advance past DOOR_LOCK_DURATION_MS
    const activeSteps = Math.ceil(DOOR_LOCK_DURATION_MS / 5_000);
    for (let i = 0; i < activeSteps; i += 1) {
      sim = stepMockHudSimulation(sim, 5_000);
    }
    expect(sim.viewModel.lock.state).toBe("recharging");
    expect(sim.viewModel.lock.remainingMs).toBe(DOOR_LOCK_RECHARGE_MS);

    // Advance past DOOR_LOCK_RECHARGE_MS
    const rechargeSteps = Math.ceil(DOOR_LOCK_RECHARGE_MS / 5_000);
    for (let i = 0; i < rechargeSteps; i += 1) {
      sim = stepMockHudSimulation(sim, 5_000);
    }
    expect(sim.viewModel.lock.state).toBe("ready");
    expect(sim.viewModel.lock.remainingMs).toBe(0);
  });
});

describe("HUD WCAG AA contrast compliance", () => {
  const AA_NORMAL_TEXT = 4.5;
  const AA_UI_NON_TEXT = 3.0;

  const hudTextPairs: ReadonlyArray<readonly [string, string, string]> = [
    ["tag ink on tag paper (cash readout & stolen toast text)", DEPOT_COLORS.tagInkHex, DEPOT_COLORS.tagPaperHex],
    ["tag stamp on tag paper (stolen stamp)", DEPOT_COLORS.tagStampHex, DEPOT_COLORS.tagPaperHex],
    ["chalk on panel (timer, scoreboard, toast slips)", DEPOT_COLORS.chalkHex, DEPOT_COLORS.panelHex],
    ["chalk on ink (scoreboard header, urgent timer)", DEPOT_COLORS.chalkHex, DEPOT_COLORS.inkHex],
    ["chalk on asphalt (local scoreboard row)", DEPOT_COLORS.chalkHex, DEPOT_COLORS.asphaltHex],
    ["chalk muted on panel (labels, recharging lock)", DEPOT_COLORS.chalkMutedHex, DEPOT_COLORS.panelHex],
    ["chalk muted on ink (key cap recharging)", DEPOT_COLORS.chalkMutedHex, DEPOT_COLORS.inkHex],
    ["ink on sodium (ready lock button & active key cap)", DEPOT_COLORS.inkHex, DEPOT_COLORS.sodiumHex],
    ["sodium on ink (ready lock key cap)", DEPOT_COLORS.sodiumHex, DEPOT_COLORS.inkHex],
    ["sodium on panel (active lock timer)", DEPOT_COLORS.sodiumHex, DEPOT_COLORS.panelHex],
    ["alarm on ink (urgent timer < 30s)", DEPOT_COLORS.alarmHex, DEPOT_COLORS.inkHex],
    ["alarm on panel (urgent fallback)", DEPOT_COLORS.alarmHex, DEPOT_COLORS.panelHex],
  ];

  it.each(hudTextPairs)("%s meets WCAG AA (>= 4.5:1)", (_label, fg, bg) => {
    expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(AA_NORMAL_TEXT);
  });

  it("keeps all crew rim colors visible (>= 3:1) against panel and asphalt surfaces", () => {
    for (const crew of BASE_PALETTE) {
      expect(contrastRatio(crew.rimHex, DEPOT_COLORS.panelHex)).toBeGreaterThanOrEqual(
        AA_UI_NON_TEXT,
      );
      expect(contrastRatio(crew.rimHex, DEPOT_COLORS.asphaltHex)).toBeGreaterThanOrEqual(
        AA_UI_NON_TEXT,
      );
    }
  });
});

describe("Scoreboard compact collapse and player toggle persistence", () => {
  it("targets both narrow portrait and short landscape viewports for initial collapse", () => {
    expect(SCOREBOARD_COMPACT_MEDIA_QUERY).toContain("max-width: 640px");
    expect(SCOREBOARD_COMPACT_MEDIA_QUERY).toContain("max-height: 500px");
    expect(shouldScoreboardStartOpen(true)).toBe(false);
    expect(shouldScoreboardStartOpen(false)).toBe(true);
  });

  it("tracks media changes before player interaction and preserves player choice once toggled", () => {
    expect(resolveScoreboardOpenAfterMediaChange(true, true, false)).toBe(false);
    expect(resolveScoreboardOpenAfterMediaChange(false, false, false)).toBe(true);
    // Player opened Standings on a short landscape phone: stays open during the round.
    expect(resolveScoreboardOpenAfterMediaChange(true, true, true)).toBe(true);
    expect(resolveScoreboardOpenAfterMediaChange(false, false, true)).toBe(false);
  });
});
