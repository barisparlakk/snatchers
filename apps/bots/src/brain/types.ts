import type {
  BotDifficulty,
  MoveWindowEntry,
  MutationId,
  PointPx,
  RarityId,
  SpeciesId,
} from "shared";

export type { BotDifficulty, PointPx };

export interface CarriedCreature {
  readonly creatureId: number;
  readonly kind: "bought" | "stolen";
  readonly originalOwnerSeat: number;
  readonly fromPedestal?: number;
  readonly rarity?: RarityId;
  readonly mutation?: MutationId;
  readonly incomePerSec?: number;
  readonly bankValue?: number;
  readonly price?: number;
}

export interface CreatureView {
  readonly id: number;
  readonly rarity: RarityId;
  readonly mutation: MutationId;
  readonly incomePerSec: number;
  readonly bankValue: number;
  readonly species?: SpeciesId;
}

export interface BeltItemView {
  readonly id: number;
  readonly position: PointPx;
  readonly direction: "ltr" | "rtl";
  readonly price: number;
  readonly rarity: RarityId;
  readonly expiresAtSlot: number;
  readonly mutation?: MutationId;
  readonly incomePerSec?: number;
  readonly bankValue?: number;
  readonly species?: SpeciesId;
}

export interface MeView {
  readonly seat: number;
  readonly position: PointPx;
  readonly carrying: CarriedCreature | null;
  readonly cash: number;
  readonly stunnedUntilSlot: number;
  readonly recentMoves?: readonly MoveWindowEntry[];
  readonly depositCrossingCreatureId?: number | null;
}

export interface PlayerView {
  readonly seat: number;
  readonly position: PointPx;
  readonly carrying: CarriedCreature | null;
  readonly isBot: boolean;
  readonly active: boolean;
  readonly stunnedUntilSlot?: number;
}

export interface BaseView {
  readonly seat: number;
  readonly pedestals: readonly (CreatureView | null)[];
  readonly lockUntilSlot: number;
  readonly lockReadySlot: number;
  readonly insuredUntilSlot: readonly number[];
  /** Bitmask of pedestals reserved by an in-flight steal (`bit i = 1 << i`). */
  readonly reservedPedestals?: number;
  readonly active?: boolean;
}

export interface WorldView {
  readonly slot: number;
  readonly msPerSlot: number;
  readonly roundEndSlot: number;
  readonly roundStartSlot?: number;
  readonly me: MeView;
  readonly players: readonly PlayerView[];
  readonly bases: readonly BaseView[];
  readonly belt: readonly BeltItemView[];
}

export type BotIntent =
  | { readonly kind: "move"; readonly to: PointPx }
  | { readonly kind: "buy"; readonly beltItemId: number }
  | { readonly kind: "place"; readonly pedestalIdx: number }
  | { readonly kind: "grab"; readonly seat: number; readonly pedestalIdx: number }
  | { readonly kind: "deposit" }
  | { readonly kind: "tag"; readonly carrierSeat: number }
  | { readonly kind: "drop" }
  | { readonly kind: "lockDoor" }
  | { readonly kind: "buyInsurance"; readonly pedestalIdx: number }
  | { readonly kind: "sellToBank"; readonly pedestalIdx: number }
  | { readonly kind: "idle" };

export type Rejection =
  | "InWall"
  | "DoorLocked"
  | "TooFast"
  | "NotInRange"
  | "AlreadyCarrying"
  | "Stunned"
  | "InsufficientCash"
  | "NoFreePedestal"
  | "NotOwner"
  | "StaleMove"
  | "EmptyBeltSlot"
  | "EmptyPedestal"
  | "NotCarrying"
  | "InvalidPedestal"
  | "DepositCrossingRequired";

export type BrainState =
  | "Shop"
  | "Deliver"
  | "Scout"
  | "Raid"
  | "Escape"
  | "Defend"
  | "Lock"
  | "Idle";

/** Deterministic PRNG returning a float in [0, 1). */
export type Rng = () => number;

export interface ScriptedGuarantees {
  /** Ensure this bot prioritizes raiding an unlocked human seat before this round elapsed time (ms). */
  readonly raidHumanBeforeMs?: number;
  /** Always chase and tag a human player who stole from this bot. */
  readonly chaseHumanThief?: boolean;
  /** Strongly contest Legendary spawns on the conveyor belt. */
  readonly contestLegendary?: boolean;
}

export interface DifficultyWeights {
  readonly reactionDelayTicks: number;
  readonly rethinkIntervalTicks: number;
  readonly scoringNoise: number;
  readonly timesLocks: boolean;
  readonly aggression: number;
  readonly shopWeight: number;
  readonly defendWeight: number;
  readonly chaseMarginSec: number;
  readonly lockWeight: number;
  readonly lockThreatRadiusPx: number;
  readonly lockMinBankValue: number;
  readonly insureRatio: number;
  readonly insureCashBuffer: number;
  readonly scoutWeight: number;
  readonly patrolBeltBias: number;
  readonly valueHorizonSec: number;
  readonly beltLeadFactor: number;
  readonly raidRiskTolerance: number;
  readonly sellUpgradeMargin: number;
  readonly idleChance: number;
  readonly legendaryHype: number;
}

export interface BrainOptions {
  readonly seat: number;
  readonly difficulty: BotDifficulty;
  readonly rng: Rng;
  readonly guarantees?: ScriptedGuarantees;
}

export interface BotBrain {
  tick(view: WorldView): BotIntent;
  onRejected(intent: BotIntent, rejection: Rejection, view: WorldView): void;
  getState(): BrainState;
}

/** Deterministic mulberry32 PRNG for tests and reproducible bot runs. */
export function createRng(seed: number): Rng {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
