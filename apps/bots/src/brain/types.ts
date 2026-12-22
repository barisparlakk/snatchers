import type {
  BotDifficulty,
  MoveWindowEntry,
  MutationId,
  PointPx,
  RarityId,
  SpeciesId,
} from "shared";

export type { BotDifficulty, PointPx };

/**
 * Creature currently carried by a player.
 *
 * Monetary fields (`incomePerSec`, `bankValue`, `price`) are in **whole units**
 * (the on-chain program stores milli-units scaled by `CASH_SCALE = 1000`; the runner
 * adapter divides before constructing `WorldView`).
 * `creatureId` is the low 32 bits of the on-chain creature id (unique within a room).
 */
export interface CarriedCreature {
  /** Low 32-bit creature identifier (unique within a room). */
  readonly creatureId: number;
  readonly kind: "bought" | "stolen";
  /**
   * Mirrors the program's `Carried.from_base`: the seat this creature was last
   * stolen from (or the buyer's own seat for bought carries) — NOT `original_buyer`.
   */
  readonly fromSeat: number;
  readonly fromPedestal?: number;
  readonly rarity?: RarityId;
  readonly mutation?: MutationId;
  /** Whole cash units per second. */
  readonly incomePerSec?: number;
  /** Whole cash units. */
  readonly bankValue?: number;
  /** Whole cash units. */
  readonly price?: number;
}

/**
 * Creature parked on a base pedestal.
 * `id` is the low 32 bits (unique within a room); `incomePerSec` and `bankValue`
 * are whole cash units (adapter divides on-chain milli-units by `CASH_SCALE`).
 */
export interface CreatureView {
  /** Low 32-bit creature identifier (unique within a room). */
  readonly id: number;
  readonly rarity: RarityId;
  readonly mutation: MutationId;
  /** Whole cash units per second. */
  readonly incomePerSec: number;
  /** Whole cash units. */
  readonly bankValue: number;
  readonly species?: SpeciesId;
}

/**
 * Active creature riding the conveyor belt.
 *
 * `expiresAtSlot` must reflect the item's remaining belt distance when dropped
 * mid-belt (`spawnSlot + ceil(remainingPx / beltLengthPx * rideDurationSlots)`),
 * matching `crank_tick::belt_position`.
 * `price`, `incomePerSec`, and `bankValue` are whole cash units.
 */
export interface BeltItemView {
  /** Low 32-bit creature identifier (unique within a room). */
  readonly id: number;
  /** Conveyor slot index (`0..CONVEYOR_MAX_VISIBLE_ITEMS - 1`), required by the on-chain `buy` instruction. */
  readonly beltSlot: number;
  readonly position: PointPx;
  readonly direction: "ltr" | "rtl";
  /** Whole cash units. */
  readonly price: number;
  readonly rarity: RarityId;
  /** Slot at which the item falls off the belt, accounting for mid-belt drop offset. */
  readonly expiresAtSlot: number;
  readonly mutation?: MutationId;
  /** Whole cash units per second. */
  readonly incomePerSec?: number;
  /** Whole cash units. */
  readonly bankValue?: number;
  readonly species?: SpeciesId;
}

export interface MeView {
  readonly seat: number;
  readonly position: PointPx;
  readonly carrying: CarriedCreature | null;
  /** Whole cash units (adapter divides on-chain milli-cash by `CASH_SCALE`). */
  readonly cash: number;
  readonly stunnedUntilSlot: number;
  readonly recentMoves?: readonly MoveWindowEntry[];
  /** Low 32-bit creature id recorded on inward own-door crossing (`PlayerState.deposit_crossing_creature_id`). */
  readonly depositCrossingCreatureId?: number | null;
}

/** Where the program will see the bot when its next action counts, and how long after `slot`. */
export interface ActionReach {
  readonly from: PointPx;
  readonly delaySec: number;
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

/**
 * Pure snapshot of the arena passed to `BotBrain.tick`.
 * All positions are integer px, all timers are ER slots, all cash/price/income/bank
 * values are whole units (adapter divides on-chain milli-units by `CASH_SCALE`),
 * and creature ids are low 32-bit integers unique within a room.
 */
export interface WorldView {
  readonly slot: number;
  readonly msPerSlot: number;
  readonly roundEndSlot: number;
  readonly roundStartSlot?: number;
  /** Set by a runner that walks ahead of the chain. Without it the brain measures its own delay. */
  readonly reach?: ActionReach;
  readonly me: MeView;
  readonly players: readonly PlayerView[];
  readonly bases: readonly BaseView[];
  readonly belt: readonly BeltItemView[];
}

export type BotIntent =
  | { readonly kind: "move"; readonly to: PointPx }
  | {
      readonly kind: "buy";
      readonly beltSlot: number;
      readonly expectedCreatureId: number;
    }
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
  /** A human thief runs this long before the chase and the tags begin. Default 0. */
  readonly humanHeadStartMs?: number;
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
  /** Optional override for the brain's assumed interaction range (defaults to `TAG_RANGE_PX = 40`). */
  readonly interactRangePx?: number;
  /** How long the bot leaves the belt alone after it stored a purchase. Default: not at all. */
  readonly shopPauseMs?: number;
}

export interface BotBrain {
  tick(view: WorldView): BotIntent;
  onRejected(intent: BotIntent, rejection: Rejection, view: WorldView): void;
  getState(): BrainState;
}

/** Canonical stable key identifying an intent's action and target for rejection tracking. */
export function actionTargetKey(intent: BotIntent): string {
  switch (intent.kind) {
    case "buy":
      return `buy:${intent.expectedCreatureId}`;
    case "grab":
      return `grab:${intent.seat}:${intent.pedestalIdx}`;
    case "place":
      return `place:${intent.pedestalIdx}`;
    case "deposit":
      return "deposit";
    case "tag":
      return `tag:${intent.carrierSeat}`;
    case "drop":
      return "drop";
    case "lockDoor":
      return "lockDoor";
    case "buyInsurance":
      return `buyInsurance:${intent.pedestalIdx}`;
    case "sellToBank":
      return `sellToBank:${intent.pedestalIdx}`;
    case "move":
      return "move";
    case "idle":
      return "idle";
  }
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
