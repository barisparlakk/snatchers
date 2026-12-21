"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  DOOR_LOCK_DURATION_MS,
  DOOR_LOCK_RECHARGE_MS,
  MUTATION_ID,
  PEDESTALS_PER_BASE,
  RARITY_ID,
  ROUND_DURATION_MS,
  SPECIES_BY_ID,
  SPECIES_ID,
  STARTING_CASH_MILLI,
  calcCreatureBankValueMilli,
  calcCreatureIncomeMilliPerSec,
  type MutationId,
  type RarityId,
  type SpeciesId,
} from "shared";
import { MockPlayerSimulation } from "../render/mockSimulation";
import type { HudPedestalSlot, HudScoreboardRow, HudToast, HudViewModel } from "./types";

const MOCK_TOAST_INTERVAL_MS = 8_000;
const MOCK_MAX_TOASTS = 3;
const MOCK_TICK_MS = 250;

interface MockPedestalSpec {
  readonly speciesId: SpeciesId;
  readonly rarityId: RarityId;
  readonly mutationId: MutationId;
  readonly insured: boolean;
}

const LOCAL_PEDESTAL_LOADOUT: readonly MockPedestalSpec[] = [
  {
    speciesId: SPECIES_ID.COUCHBEAR,
    rarityId: RARITY_ID.RARE,
    mutationId: MUTATION_ID.NONE,
    insured: true,
  },
  {
    speciesId: SPECIES_ID.SNORKLET,
    rarityId: RARITY_ID.RARE,
    mutationId: MUTATION_ID.NONE,
    insured: true,
  },
  {
    speciesId: SPECIES_ID.CACTOPUS,
    rarityId: RARITY_ID.COMMON,
    mutationId: MUTATION_ID.NONE,
    insured: false,
  },
  {
    speciesId: SPECIES_ID.TOASTRAT,
    rarityId: RARITY_ID.COMMON,
    mutationId: MUTATION_ID.NONE,
    insured: false,
  },
];

interface RivalLoadoutSpec {
  readonly extraCashMilli: number;
  readonly creatures: readonly Omit<MockPedestalSpec, "insured">[];
}

const RIVAL_LOADOUTS: readonly RivalLoadoutSpec[] = [
  // Base 0 (local) uses LOCAL_PEDESTAL_LOADOUT directly
  { extraCashMilli: 0, creatures: [] },
  // Base 1
  {
    extraCashMilli: 95_000,
    creatures: [
      { speciesId: SPECIES_ID.FROGSWORTH, rarityId: RARITY_ID.COMMON, mutationId: MUTATION_ID.NONE },
      { speciesId: SPECIES_ID.GLIMP, rarityId: RARITY_ID.RARE, mutationId: MUTATION_ID.NONE },
      { speciesId: SPECIES_ID.MOPSY, rarityId: RARITY_ID.COMMON, mutationId: MUTATION_ID.NONE },
    ],
  },
  // Base 2
  {
    extraCashMilli: 65_000,
    creatures: [
      { speciesId: SPECIES_ID.BANANAUT, rarityId: RARITY_ID.COMMON, mutationId: MUTATION_ID.NONE },
      { speciesId: SPECIES_ID.WOBBLIN, rarityId: RARITY_ID.RARE, mutationId: MUTATION_ID.NONE },
    ],
  },
  // Base 3
  {
    extraCashMilli: 40_000,
    creatures: [
      { speciesId: SPECIES_ID.COUCHBEAR, rarityId: RARITY_ID.COMMON, mutationId: MUTATION_ID.NONE },
      { speciesId: SPECIES_ID.SNORKLET, rarityId: RARITY_ID.COMMON, mutationId: MUTATION_ID.NONE },
      { speciesId: SPECIES_ID.PEBBLEHOG, rarityId: RARITY_ID.RARE, mutationId: MUTATION_ID.NONE },
    ],
  },
  // Base 4
  {
    extraCashMilli: 25_000,
    creatures: [
      { speciesId: SPECIES_ID.WOBBLIN, rarityId: RARITY_ID.COMMON, mutationId: MUTATION_ID.NONE },
      { speciesId: SPECIES_ID.MOPSY, rarityId: RARITY_ID.RARE, mutationId: MUTATION_ID.NONE },
    ],
  },
  // Base 5
  {
    extraCashMilli: 15_000,
    creatures: [
      { speciesId: SPECIES_ID.TOASTRAT, rarityId: RARITY_ID.RARE, mutationId: MUTATION_ID.NONE },
      { speciesId: SPECIES_ID.PEBBLEHOG, rarityId: RARITY_ID.COMMON, mutationId: MUTATION_ID.NONE },
    ],
  },
];

function getMockCrewRoster(): ReadonlyArray<{
  readonly baseIndex: number;
  readonly name: string;
  readonly isLocal: boolean;
}> {
  const snapshot = new MockPlayerSimulation().getSnapshot();
  return snapshot.map((player) => ({
    baseIndex: player.baseIndex,
    name: player.name,
    isLocal: Boolean(player.isLocal),
  }));
}

function buildMockToastScript(
  roster: ReadonlyArray<{ readonly baseIndex: number; readonly name: string }>,
): ReadonlyArray<Omit<HudToast, "id">> {
  const crew1 = roster[1]?.name ?? "Crew 2";
  const crew4 = roster[4]?.name ?? "Crew 5";

  return [
    {
      kind: "stolen",
      text: `${crew1} lifted your ${SPECIES_BY_ID[SPECIES_ID.CACTOPUS].name} from bay 3`,
    },
    {
      kind: "steal",
      text: `You hauled a ${SPECIES_BY_ID[SPECIES_ID.SNORKLET].name} back to lockup`,
    },
    {
      kind: "info",
      text: `${SPECIES_BY_ID[SPECIES_ID.SPRINKLE_SHARK].name} rolling onto the belt`,
    },
    {
      kind: "stolen",
      text: `${crew4} slipped out with a ${SPECIES_BY_ID[SPECIES_ID.TOASTRAT].name}`,
    },
    {
      kind: "steal",
      text: `You snatched a ${SPECIES_BY_ID[SPECIES_ID.BANANAUT].name} from bay 4`,
    },
    {
      kind: "info",
      text: `${SPECIES_BY_ID[SPECIES_ID.QUACKAZOID].name} spotted on the unloading line`,
    },
  ];
}

function sumCreaturesIncomeMilliPerSec(
  creatures: readonly Omit<MockPedestalSpec, "insured">[],
): number {
  return creatures.reduce(
    (sum, item) =>
      sum + calcCreatureIncomeMilliPerSec(item.speciesId, item.rarityId, item.mutationId),
    0,
  );
}

function sumCreaturesBankValueMilli(
  creatures: readonly Omit<MockPedestalSpec, "insured">[],
): number {
  return creatures.reduce(
    (sum, item) =>
      sum + calcCreatureBankValueMilli(item.speciesId, item.rarityId, item.mutationId),
    0,
  );
}

/**
 * Returns true ONLY when the explicit ?mock=1 query parameter is present.
 * Without ?mock=1, the mock HUD never mounts and no placeholder numbers render.
 */
export function isHudMockEnabled(search?: string): boolean {
  const query =
    search !== undefined
      ? search
      : typeof window !== "undefined"
        ? window.location.search
        : "";
  if (!query) return false;
  const params = new URLSearchParams(query);
  return params.get("mock") === "1";
}

export interface MockHudSimulation {
  readonly viewModel: HudViewModel;
  readonly rivalIncomeByBase: Readonly<Record<number, number>>;
  readonly toastScript: ReadonlyArray<Omit<HudToast, "id">>;
  readonly elapsedSinceToastMs: number;
  readonly nextToastIndex: number;
  readonly toastSeq: number;
}

export function createInitialMockHudSimulation(nowMs = 1_700_000_000_000): MockHudSimulation {
  const roster = getMockCrewRoster();
  const toastScript = buildMockToastScript(roster);
  const initialToast: HudToast = {
    id: "mock-toast-1",
    kind: toastScript[0].kind,
    text: toastScript[0].text,
  };

  const localIncomeMilliPerSec = sumCreaturesIncomeMilliPerSec(LOCAL_PEDESTAL_LOADOUT);
  const localBankValueMilli = sumCreaturesBankValueMilli(LOCAL_PEDESTAL_LOADOUT);
  const localNetWorthMilli = STARTING_CASH_MILLI + localBankValueMilli;

  const pedestals: HudPedestalSlot[] = Array.from({ length: PEDESTALS_PER_BASE }, (_, idx) => {
    const spec = LOCAL_PEDESTAL_LOADOUT[idx];
    if (!spec) {
      return { occupied: false, insured: false };
    }
    return {
      occupied: true,
      insured: spec.insured,
      speciesName: SPECIES_BY_ID[spec.speciesId].name,
    };
  });

  const rivalIncomeByBase: Record<number, number> = {};
  const scoreboard: HudScoreboardRow[] = roster
    .map((member) => {
      if (member.isLocal) {
        rivalIncomeByBase[member.baseIndex] = localIncomeMilliPerSec;
        return {
          baseIndex: member.baseIndex,
          name: member.name,
          netWorthMilli: localNetWorthMilli,
          isLocal: true,
        };
      }
      const loadout = RIVAL_LOADOUTS[member.baseIndex] ?? RIVAL_LOADOUTS[RIVAL_LOADOUTS.length - 1];
      const income = sumCreaturesIncomeMilliPerSec(loadout.creatures);
      const bankValue = sumCreaturesBankValueMilli(loadout.creatures);
      rivalIncomeByBase[member.baseIndex] = income;
      return {
        baseIndex: member.baseIndex,
        name: member.name,
        netWorthMilli: STARTING_CASH_MILLI + loadout.extraCashMilli + bankValue,
        isLocal: false,
      };
    })
    .sort((a, b) => b.netWorthMilli - a.netWorthMilli);

  const localBaseIndex = roster.find((member) => member.isLocal)?.baseIndex ?? 0;

  return {
    viewModel: {
      cashMilli: STARTING_CASH_MILLI,
      incomeMilliPerSec: localIncomeMilliPerSec,
      netWorthMilli: localNetWorthMilli,
      roundEndsAtMs: nowMs + ROUND_DURATION_MS,
      nowMs,
      localBaseIndex,
      pedestals,
      lock: {
        state: "ready",
        remainingMs: 0,
        totalMs: DOOR_LOCK_DURATION_MS,
      },
      scoreboard,
      toasts: [initialToast],
    },
    rivalIncomeByBase,
    toastScript,
    elapsedSinceToastMs: 0,
    nextToastIndex: 1,
    toastSeq: 1,
  };
}

export function stepMockHudSimulation(
  sim: MockHudSimulation,
  deltaMs: number,
): MockHudSimulation {
  const clampedDelta = Math.max(0, Math.min(5_000, deltaMs));
  if (clampedDelta === 0) return sim;

  const prev = sim.viewModel;
  const nextNowMs = prev.nowMs + clampedDelta;
  const dtSec = clampedDelta / 1000;

  const earnedMilli = Math.round(prev.incomeMilliPerSec * dtSec);
  const nextCashMilli = prev.cashMilli + earnedMilli;
  const nextNetWorthMilli = prev.netWorthMilli + earnedMilli;

  // Advance door lock cycle: active -> recharging -> ready
  let nextLock = prev.lock;
  if (prev.lock.state === "active") {
    const remaining = prev.lock.remainingMs - clampedDelta;
    if (remaining <= 0) {
      nextLock = {
        state: "recharging",
        remainingMs: DOOR_LOCK_RECHARGE_MS,
        totalMs: DOOR_LOCK_RECHARGE_MS,
      };
    } else {
      nextLock = { ...prev.lock, remainingMs: remaining };
    }
  } else if (prev.lock.state === "recharging") {
    const remaining = prev.lock.remainingMs - clampedDelta;
    if (remaining <= 0) {
      nextLock = {
        state: "ready",
        remainingMs: 0,
        totalMs: DOOR_LOCK_DURATION_MS,
      };
    } else {
      nextLock = { ...prev.lock, remainingMs: remaining };
    }
  }

  // Advance rival net worths from their config-derived pedestal incomes
  const nextScoreboard = prev.scoreboard
    .map((row) => {
      if (row.isLocal) {
        return { ...row, netWorthMilli: nextNetWorthMilli };
      }
      const rivalRate = sim.rivalIncomeByBase[row.baseIndex] ?? 3_000;
      return {
        ...row,
        netWorthMilli: row.netWorthMilli + Math.round(rivalRate * dtSec),
      };
    })
    .sort((a, b) => b.netWorthMilli - a.netWorthMilli);

  // Emit a scripted toast every ~8 seconds
  let elapsedSinceToastMs = sim.elapsedSinceToastMs + clampedDelta;
  let nextToastIndex = sim.nextToastIndex;
  let toastSeq = sim.toastSeq;
  let toasts = prev.toasts;

  if (elapsedSinceToastMs >= MOCK_TOAST_INTERVAL_MS) {
    elapsedSinceToastMs -= MOCK_TOAST_INTERVAL_MS;
    const template = sim.toastScript[nextToastIndex % sim.toastScript.length];
    toastSeq += 1;
    nextToastIndex += 1;
    const created: HudToast = {
      id: `mock-toast-${toastSeq}`,
      kind: template.kind,
      text: template.text,
    };
    toasts = [created, ...prev.toasts].slice(0, MOCK_MAX_TOASTS);
  }

  // Loop the round clock cleanly in mock mode if it hits 0
  const roundEndsAtMs =
    prev.roundEndsAtMs !== null && nextNowMs >= prev.roundEndsAtMs
      ? nextNowMs + ROUND_DURATION_MS
      : prev.roundEndsAtMs;

  return {
    ...sim,
    viewModel: {
      ...prev,
      cashMilli: nextCashMilli,
      netWorthMilli: nextNetWorthMilli,
      nowMs: nextNowMs,
      roundEndsAtMs,
      lock: nextLock,
      scoreboard: nextScoreboard,
      toasts,
    },
    elapsedSinceToastMs,
    nextToastIndex,
    toastSeq,
  };
}

export function triggerMockDoorLock(sim: MockHudSimulation): MockHudSimulation {
  if (sim.viewModel.lock.state !== "ready") return sim;

  const toastSeq = sim.toastSeq + 1;
  const lockSeconds = Math.round(DOOR_LOCK_DURATION_MS / 1000);
  const lockToast: HudToast = {
    id: `mock-toast-${toastSeq}`,
    kind: "info",
    text: `Lockup door bolted for ${lockSeconds}s`,
  };

  return {
    ...sim,
    toastSeq,
    viewModel: {
      ...sim.viewModel,
      lock: {
        state: "active",
        remainingMs: DOOR_LOCK_DURATION_MS,
        totalMs: DOOR_LOCK_DURATION_MS,
      },
      toasts: [lockToast, ...sim.viewModel.toasts].slice(0, MOCK_MAX_TOASTS),
    },
  };
}

export interface UseMockHudResult {
  readonly model: HudViewModel | null;
  readonly onLock: () => void;
}

export function useMockHud(enabled: boolean): UseMockHudResult {
  const [sim, setSim] = useState<MockHudSimulation | null>(null);
  const lastTickRef = useRef<number>(0);

  const onLock = useCallback(() => {
    setSim((current) => (current ? triggerMockDoorLock(current) : current));
  }, []);

  useEffect(() => {
    if (!enabled) {
      setSim(null);
      return;
    }

    const startNow = Date.now();
    lastTickRef.current = startNow;
    setSim(createInitialMockHudSimulation(startNow));

    const timerId = window.setInterval(() => {
      const now = Date.now();
      const delta = now - lastTickRef.current;
      lastTickRef.current = now;
      setSim((current) => (current ? stepMockHudSimulation(current, delta) : current));
    }, MOCK_TICK_MS);

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (event.code === "KeyQ" || event.key.toLowerCase() === "q") {
        setSim((current) => (current ? triggerMockDoorLock(current) : current));
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.clearInterval(timerId);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [enabled]);

  return {
    model: enabled && sim ? sim.viewModel : null,
    onLock,
  };
}
