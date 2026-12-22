import {
  ARENA_CONTRACT,
  BANK_VALUE_RATE_PCT,
  BASE_SPEED_PX_PER_SEC,
  CARRYING_SPEED_PX_PER_SEC,
  CONVEYOR_RIDE_DURATION_MS,
  INSURANCE_COST,
  RARITY_ID,
  TAG_RANGE_PX,
  isInsideBase,
  type BotDifficulty,
  type PointPx,
} from "shared";
import type { ArenaGrid } from "./grid.js";
import type { RejectionTracker } from "./rejections.js";
import type {
  BaseView,
  BeltItemView,
  BrainState,
  CreatureView,
  DifficultyWeights,
  PlayerView,
  Rng,
  ScriptedGuarantees,
  WorldView,
} from "./types.js";

/**
 * Single scoring-weight table per bot difficulty preset.
 * Controls reaction delay, scoring noise, lock timing, aggression, and economic foresight.
 */
export const DIFFICULTY_PRESETS: Readonly<Record<BotDifficulty, DifficultyWeights>> = {
  easy: {
    reactionDelayTicks: 10,
    rethinkIntervalTicks: 12,
    scoringNoise: 0.45,
    timesLocks: false,
    aggression: 0.65,
    shopWeight: 0.8,
    defendWeight: 0.75,
    chaseMarginSec: 0.2,
    lockWeight: 0.6,
    lockThreatRadiusPx: 220,
    lockMinBankValue: 140,
    insureRatio: 3.5,
    insureCashBuffer: 80,
    scoutWeight: 1.0,
    patrolBeltBias: 0.35,
    valueHorizonSec: 35,
    beltLeadFactor: 0.0,
    raidRiskTolerance: 0.42,
    sellUpgradeMargin: 1.8,
    idleChance: 0.14,
    legendaryHype: 1.3,
  },
  normal: {
    reactionDelayTicks: 4,
    rethinkIntervalTicks: 6,
    scoringNoise: 0.14,
    timesLocks: true,
    aggression: 1.3,
    shopWeight: 1.05,
    defendWeight: 1.25,
    chaseMarginSec: 1.3,
    lockWeight: 1.0,
    lockThreatRadiusPx: 340,
    lockMinBankValue: 65,
    insureRatio: 2.0,
    insureCashBuffer: 40,
    scoutWeight: 1.0,
    patrolBeltBias: 0.65,
    valueHorizonSec: 95,
    beltLeadFactor: 0.85,
    raidRiskTolerance: 0.26,
    sellUpgradeMargin: 1.25,
    idleChance: 0.0,
    legendaryHype: 2.0,
  },
  hard: {
    reactionDelayTicks: 1,
    rethinkIntervalTicks: 3,
    scoringNoise: 0.02,
    timesLocks: true,
    aggression: 1.55,
    shopWeight: 1.3,
    defendWeight: 1.55,
    chaseMarginSec: 1.8,
    lockWeight: 1.15,
    lockThreatRadiusPx: 410,
    lockMinBankValue: 55,
    insureRatio: 1.5,
    insureCashBuffer: 30,
    scoutWeight: 1.1,
    patrolBeltBias: 0.8,
    valueHorizonSec: 135,
    beltLeadFactor: 1.0,
    raidRiskTolerance: 0.28,
    sellUpgradeMargin: 1.1,
    idleChance: 0.0,
    legendaryHype: 2.4,
  },
};

export const BELT_SPEED_PX_PER_SEC =
  ARENA_CONTRACT.belt.lengthPx / (CONVEYOR_RIDE_DURATION_MS / 1000);

export type ActiveGoal =
  | { readonly kind: "none" }
  | {
      readonly kind: "shop_belt";
      readonly beltItemId: number;
      readonly beltSlot: number;
      readonly point: PointPx;
    }
  | { readonly kind: "shop_insure"; readonly pedestalIdx: number }
  | { readonly kind: "raid"; readonly targetSeat: number; readonly pedestalIdx: number }
  | { readonly kind: "defend"; readonly carrierSeat: number }
  | { readonly kind: "scout"; readonly point: PointPx; readonly watchingSeat: number };

export function distPx(a: PointPx, b: PointPx): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

export function distSqPx(a: PointPx, b: PointPx): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  return dx * dx + dy * dy;
}

export function getBaseView(view: WorldView, seat: number): BaseView | undefined {
  for (const b of view.bases) {
    if (b.seat === seat) return b;
  }
  return undefined;
}

export function getPlayerView(
  view: WorldView,
  seat: number,
): PlayerView | undefined {
  for (const p of view.players) {
    if (p.seat === seat) return p;
  }
  return undefined;
}

export function isPedestalFree(base: BaseView, idx: number): boolean {
  const reservedMask = base.reservedPedestals ?? 0;
  return base.pedestals[idx] === null && (reservedMask & (1 << idx)) === 0;
}

export function firstFreePedestal(base: BaseView): number | null {
  for (let i = 0; i < base.pedestals.length; i += 1) {
    if (isPedestalFree(base, i)) {
      return i;
    }
  }
  return null;
}

export function occupiedCount(base: BaseView): number {
  let count = 0;
  for (const c of base.pedestals) {
    if (c !== null) count += 1;
  }
  return count;
}

export function totalBankValue(base: BaseView): number {
  let total = 0;
  for (const c of base.pedestals) {
    if (c !== null) total += c.bankValue;
  }
  return total;
}

export function totalIncomePerSec(base: BaseView): number {
  let total = 0;
  for (const c of base.pedestals) {
    if (c !== null) total += c.incomePerSec;
  }
  return total;
}

export function creatureRoundValue(
  bankValue: number,
  incomePerSec: number,
  remainingSec: number,
  horizonSec: number,
): number {
  const effSec = Math.max(0, Math.min(remainingSec, horizonSec));
  return bankValue + incomePerSec * effSec;
}

export function estimateBeltItemStats(item: BeltItemView): {
  readonly bankValue: number;
  readonly incomePerSec: number;
} {
  const bankValue =
    item.bankValue ?? Math.round((item.price * BANK_VALUE_RATE_PCT) / 100);
  const incomePerSec =
    item.incomePerSec ??
    item.price * (item.rarity === RARITY_ID.LEGENDARY ? 0.025 : 0.029);
  return { bankValue, incomePerSec };
}

export function weakestPedestal(
  base: BaseView,
  remainingSec: number,
  horizonSec: number,
  isBlocked?: (idx: number) => boolean,
): { readonly index: number; readonly value: number } {
  let bestIdx = -1;
  let lowestVal = Number.POSITIVE_INFINITY;
  for (let i = 0; i < base.pedestals.length; i += 1) {
    if (isBlocked?.(i)) continue;
    const c = base.pedestals[i];
    if (c !== null && c !== undefined) {
      const val = creatureRoundValue(
        c.bankValue,
        c.incomePerSec,
        remainingSec,
        horizonSec,
      );
      if (val < lowestVal) {
        lowestVal = val;
        bestIdx = i;
      }
    }
  }
  return { index: bestIdx, value: bestIdx >= 0 ? lowestVal : 0 };
}

export function doorCenterPx(seat: number): PointPx {
  const base = ARENA_CONTRACT.bases[seat]!;
  return {
    x: Math.round((base.door.line.x1 + base.door.line.x2) / 2),
    y: Math.round((base.door.line.y1 + base.door.line.y2) / 2),
  };
}

export function approxRouteDistPx(
  from: PointPx,
  to: PointPx,
  fromSeat: number,
  toSeat: number,
): number {
  if (fromSeat === toSeat) {
    return distPx(from, to);
  }
  let cur = from;
  let total = 0;
  if (fromSeat >= 0) {
    const d = doorCenterPx(fromSeat);
    total += distPx(cur, d);
    cur = d;
  }
  if (toSeat >= 0) {
    const d = doorCenterPx(toSeat);
    total += distPx(cur, d) + distPx(d, to);
    return total;
  }
  return total + distPx(cur, to);
}

export function baseContainingPoint(pt: PointPx): number {
  for (const base of ARENA_CONTRACT.bases) {
    if (isInsideBase(pt, base)) {
      return base.index;
    }
  }
  return -1;
}

/**
 * Projects a belt item forward by the measured view delay so buy range checks and
 * intercept estimates match the item's live position on the belt (C5).
 */
export function projectBeltItem(
  item: BeltItemView,
  viewSlot: number,
  msPerSlot: number,
  measuredDelaySec: number,
): { readonly position: PointPx; readonly remainingSec: number } | null {
  const belt = ARENA_CONTRACT.belt;
  const rawRemainingSec = ((item.expiresAtSlot - viewSlot) * msPerSlot) / 1000;
  const remainingSec = rawRemainingSec - measuredDelaySec;
  if (remainingSec <= 0.05) {
    return null;
  }
  const dirSign = item.direction === "ltr" ? 1 : -1;
  const shiftedX = item.position.x + dirSign * BELT_SPEED_PX_PER_SEC * measuredDelaySec;
  if (shiftedX < belt.startPx.x || shiftedX > belt.endPx.x) {
    return null;
  }
  return {
    position: { x: Math.round(shiftedX), y: item.position.y },
    remainingSec,
  };
}

export function predictBeltIntercept(
  from: PointPx,
  fromBaseSeat: number,
  item: BeltItemView,
  viewSlot: number,
  msPerSlot: number,
  leadFactor: number,
  measuredDelaySec: number,
): { readonly reachable: boolean; readonly travelSec: number; readonly point: PointPx } {
  const projected = projectBeltItem(item, viewSlot, msPerSlot, measuredDelaySec);
  if (!projected || projected.remainingSec <= 0.35) {
    return { reachable: false, travelSec: 0, point: item.position };
  }

  const belt = ARENA_CONTRACT.belt;
  const dirSign = item.direction === "ltr" ? 1 : -1;
  let ix = projected.position.x;
  const iy = projected.position.y;
  let travelSec = 0;

  for (let iter = 0; iter < 2; iter += 1) {
    const d = approxRouteDistPx(from, { x: ix, y: iy }, fromBaseSeat, -1);
    const effDist = Math.max(0, d - TAG_RANGE_PX * 0.65);
    travelSec = effDist / BASE_SPEED_PX_PER_SEC;
    if (travelSec >= projected.remainingSec - 0.2) {
      return {
        reachable: false,
        travelSec,
        point: { x: Math.round(ix), y: iy },
      };
    }
    const leadPx = dirSign * BELT_SPEED_PX_PER_SEC * travelSec * leadFactor;
    ix = projected.position.x + leadPx;
    if (ix < belt.startPx.x || ix > belt.endPx.x) {
      return {
        reachable: false,
        travelSec,
        point: {
          x: Math.round(Math.max(belt.startPx.x, Math.min(belt.endPx.x, ix))),
          y: iy,
        },
      };
    }
  }

  return {
    reachable: true,
    travelSec,
    point: { x: Math.round(ix), y: iy },
  };
}

/**
 * Estimates per-player velocities from consecutive views (capped at legal move speed)
 * to lead moving targets by the measured view delay (C5).
 */
export interface PlayerVelocityTracker {
  update(view: WorldView): void;
  project(player: PlayerView, delaySec: number): PointPx;
}

export function createPlayerVelocityTracker(): PlayerVelocityTracker {
  const prevSlotBySeat = new Int32Array(ARENA_CONTRACT.bases.length).fill(-1);
  const prevPosBySeat: (PointPx | null)[] = new Array<PointPx | null>(
    ARENA_CONTRACT.bases.length,
  ).fill(null);
  const vxBySeat = new Float64Array(ARENA_CONTRACT.bases.length);
  const vyBySeat = new Float64Array(ARENA_CONTRACT.bases.length);

  const update = (view: WorldView): void => {
    for (const p of view.players) {
      if (p.seat < 0 || p.seat >= ARENA_CONTRACT.bases.length) continue;
      const prevSlot = prevSlotBySeat[p.seat]!;
      const prevPos = prevPosBySeat[p.seat];
      if (prevSlot >= 0 && prevPos !== null && prevPos !== undefined && view.slot > prevSlot) {
        const dtSec = ((view.slot - prevSlot) * view.msPerSlot) / 1000;
        if (dtSec > 0 && dtSec <= 1.0) {
          let vx = (p.position.x - prevPos.x) / dtSec;
          let vy = (p.position.y - prevPos.y) / dtSec;
          const maxSpeed =
            p.carrying !== null ? CARRYING_SPEED_PX_PER_SEC : BASE_SPEED_PX_PER_SEC;
          const speed = Math.hypot(vx, vy);
          if (speed > maxSpeed && speed > 1e-6) {
            const scale = maxSpeed / speed;
            vx *= scale;
            vy *= scale;
          }
          vxBySeat[p.seat] = vx;
          vyBySeat[p.seat] = vy;
        } else {
          vxBySeat[p.seat] = 0;
          vyBySeat[p.seat] = 0;
        }
      }
      prevSlotBySeat[p.seat] = view.slot;
      prevPosBySeat[p.seat] = p.position;
    }
  };

  const project = (player: PlayerView, delaySec: number): PointPx => {
    if (
      delaySec <= 0 ||
      player.seat < 0 ||
      player.seat >= ARENA_CONTRACT.bases.length
    ) {
      return player.position;
    }
    const vx = vxBySeat[player.seat]!;
    const vy = vyBySeat[player.seat]!;
    if (vx === 0 && vy === 0) {
      return player.position;
    }
    const maxSpeed =
      player.carrying !== null ? CARRYING_SPEED_PX_PER_SEC : BASE_SPEED_PX_PER_SEC;
    const dx = vx * delaySec;
    const dy = vy * delaySec;
    const maxLead = maxSpeed * delaySec;
    const leadLen = Math.hypot(dx, dy);
    const scale = leadLen > maxLead && leadLen > 1e-6 ? maxLead / leadLen : 1;
    const x = Math.max(
      0,
      Math.min(ARENA_CONTRACT.widthPx - 1, Math.round(player.position.x + dx * scale)),
    );
    const y = Math.max(
      0,
      Math.min(ARENA_CONTRACT.heightPx - 1, Math.round(player.position.y + dy * scale)),
    );
    return { x, y };
  };

  return { update, project };
}

/**
 * Remembers each base's last lock expiry even after crank resets `lockUntilSlot` to 0 (C7).
 */
export interface BaseLockTracker {
  update(view: WorldView): void;
  wasRecentlyUnlocked(seat: number, viewSlot: number, msPerSlot: number, windowMs?: number): boolean;
}

export function createBaseLockTracker(): BaseLockTracker {
  const activeLockUntil = new Int32Array(ARENA_CONTRACT.bases.length);
  const lastExpiredSlot = new Int32Array(ARENA_CONTRACT.bases.length);

  const update = (view: WorldView): void => {
    for (const b of view.bases) {
      if (b.seat < 0 || b.seat >= ARENA_CONTRACT.bases.length) continue;
      if (b.lockUntilSlot > view.slot) {
        activeLockUntil[b.seat] = b.lockUntilSlot;
      } else if (activeLockUntil[b.seat]! > 0) {
        lastExpiredSlot[b.seat] = Math.min(view.slot, activeLockUntil[b.seat]!);
        activeLockUntil[b.seat] = 0;
      }
    }
  };

  const wasRecentlyUnlocked = (
    seat: number,
    viewSlot: number,
    msPerSlot: number,
    windowMs = 5000,
  ): boolean => {
    const expired = lastExpiredSlot[seat] ?? 0;
    if (expired <= 0) return false;
    const elapsedSlots = viewSlot - expired;
    return elapsedSlots >= 0 && elapsedSlots * msPerSlot <= windowMs;
  };

  return { update, wasRecentlyUnlocked };
}

function estimateRaidSuccess(
  owner: PlayerView | undefined,
  pedPx: PointPx,
  myDoorPx: PointPx,
  approachSec: number,
  carrySec: number,
  nowSlot: number,
): number {
  if (!owner || !owner.active) {
    return 0.9;
  }
  if (owner.carrying !== null) {
    return 0.82;
  }
  if (owner.stunnedUntilSlot !== undefined && nowSlot < owner.stunnedUntilSlot) {
    return 0.88;
  }

  const ownerToPed = distPx(owner.position, pedPx);
  if (ownerToPed < 140 && approachSec < 2.2) {
    return 0.1;
  }

  const ownerToMyDoor = distPx(owner.position, myDoorPx);
  const ownerChaseToDoor =
    Math.max(0, ownerToMyDoor - TAG_RANGE_PX) / BASE_SPEED_PX_PER_SEC + 0.5;
  const ownerChaseToPed =
    Math.max(0, ownerToPed - TAG_RANGE_PX) / BASE_SPEED_PX_PER_SEC + 0.7;
  const effectiveOwnerSec = Math.min(ownerChaseToDoor, ownerChaseToPed);
  const margin = effectiveOwnerSec - carrySec;

  if (margin >= 1.2) return 0.85;
  if (margin >= 0.0) return 0.62;
  if (margin >= -1.2) return 0.4;
  if (margin >= -2.4) return 0.24;
  return 0.1;
}

export function evaluateLockIntent(
  view: WorldView,
  seat: number,
  myPos: PointPx,
  myBase: BaseView,
  myDoorCenter: PointPx,
  preset: DifficultyWeights,
  rejections: RejectionTracker,
  tickCount: number,
  remainingSec: number,
): number {
  const myArenaBase = ARENA_CONTRACT.bases[seat]!;
  if (
    view.slot < myBase.lockReadySlot ||
    rejections.isOnCooldown("lockDoor", tickCount) ||
    occupiedCount(myBase) === 0
  ) {
    return 0;
  }

  const myBv = totalBankValue(myBase);
  let minThreatDist = Number.POSITIVE_INFINITY;
  for (const p of view.players) {
    if (!p.active || p.seat === seat || p.carrying !== null) continue;
    if (isInsideBase(p.position, myArenaBase)) continue;
    const d = distPx(p.position, myDoorCenter);
    if (d < minThreatDist) {
      minThreatDist = d;
    }
  }

  if (minThreatDist <= preset.lockThreatRadiusPx && myBv >= 20) {
    return 1000 * preset.lockWeight;
  }

  const awayFromHome = !isInsideBase(myPos, myArenaBase);
  if (awayFromHome && myBv >= preset.lockMinBankValue && remainingSec > 20) {
    return 500 * preset.lockWeight;
  }

  return 0;
}

export function findActiveThiefOfMine(
  view: WorldView,
  seat: number,
): PlayerView | undefined {
  for (const p of view.players) {
    if (
      p.active &&
      p.seat !== seat &&
      p.carrying !== null &&
      p.carrying.kind === "stolen" &&
      p.carrying.fromSeat === seat
    ) {
      return p;
    }
  }
  return undefined;
}

export interface GoalScoringContext {
  readonly view: WorldView;
  readonly seat: number;
  readonly myPos: PointPx;
  readonly myBase: BaseView;
  readonly myDoorCenter: PointPx;
  readonly grid: ArenaGrid;
  readonly preset: DifficultyWeights;
  readonly rng: Rng;
  readonly guarantees?: ScriptedGuarantees;
  readonly rejections: RejectionTracker;
  readonly lockTracker: BaseLockTracker;
  readonly velocityTracker: PlayerVelocityTracker;
  readonly raidCooldownUntilTick: Int32Array;
  readonly localLockedUntilTick: Int32Array;
  readonly patrolPoints: readonly PointPx[];
  readonly patrolIdx: number;
  readonly tickCount: number;
  readonly theftReactTick: number;
  readonly hasRaidedHuman: boolean;
  readonly remainingSec: number;
  readonly elapsedMs: number;
  readonly measuredDelaySec: number;
  readonly confineTicks: number;
  readonly idleRunTicks: number;
  /** The belt is left alone until this tick. */
  readonly shopAgainAtTick: number;
}

export interface GoalDecision {
  readonly nextState: BrainState;
  readonly nextGoal: ActiveGoal;
  readonly nextPatrolIdx: number;
}

export function chooseNonCarryingGoal(ctx: GoalScoringContext): GoalDecision {
  const {
    view,
    seat,
    myPos,
    myBase,
    myDoorCenter,
    grid,
    preset,
    rng,
    guarantees,
    rejections,
    lockTracker,
    velocityTracker,
    raidCooldownUntilTick,
    localLockedUntilTick,
    patrolPoints,
    tickCount,
    theftReactTick,
    hasRaidedHuman,
    remainingSec,
    elapsedMs,
    measuredDelaySec,
    confineTicks,
    idleRunTicks,
  } = ctx;
  let nextPatrolIdx = ctx.patrolIdx;

  const noise = (): number => {
    if (preset.scoringNoise <= 0) return 1;
    return 1 + (rng() * 2 - 1) * preset.scoringNoise;
  };

  const me = view.me;
  const myArenaBase = ARENA_CONTRACT.bases[seat]!;
  const fromBase = baseContainingPoint(myPos);
  const hasFreeSlot = firstFreePedestal(myBase) !== null;
  const weakest = hasFreeSlot
    ? { index: -1, value: 0 }
    : weakestPedestal(myBase, remainingSec, preset.valueHorizonSec, (idx) =>
        rejections.isOnCooldown(`sellToBank:${idx}`, tickCount),
      );
  const myIncome = totalIncomePerSec(myBase);
  const myOcc = occupiedCount(myBase);

  let bestScore = 0;
  let bestState: BrainState = "Scout";
  let bestGoal: ActiveGoal = {
    kind: "scout",
    point: patrolPoints[nextPatrolIdx % patrolPoints.length]!,
    watchingSeat: -1,
  };

  // 1. Evaluate Defend
  const thief = findActiveThiefOfMine(view, seat);
  if (thief && !rejections.isOnCooldown(`tag:${thief.seat}`, tickCount)) {
    const isHumanThief = !thief.isBot;
    const mustChaseHuman = Boolean(guarantees?.chaseHumanThief && isHumanThief);
    if (tickCount >= theftReactTick) {
      const projectedThiefPos = velocityTracker.project(thief, measuredDelaySec);
      const dToThief = distPx(myPos, projectedThiefPos);
      const thiefDoor = doorCenterPx(thief.seat);
      const thiefToHomeSec =
        distPx(projectedThiefPos, thiefDoor) / CARRYING_SPEED_PX_PER_SEC;
      const catchSec =
        Math.max(0, dToThief - TAG_RANGE_PX) / BASE_SPEED_PX_PER_SEC;

      if (mustChaseHuman) {
        return {
          nextState: "Defend",
          nextGoal: { kind: "defend", carrierSeat: thief.seat },
          nextPatrolIdx,
        };
      }

      if (catchSec <= thiefToHomeSec + preset.chaseMarginSec) {
        const stolenBv = thief.carrying?.bankValue ?? 60;
        const defendScore =
          (220 + stolenBv * 2.5) * preset.defendWeight * noise();
        if (defendScore > bestScore) {
          bestScore = defendScore;
          bestState = "Defend";
          bestGoal = { kind: "defend", carrierSeat: thief.seat };
        }
      }
    }
  }

  // 2. Evaluate Shop (conveyor belt items, delay-compensated)
  const isShopping = tickCount >= ctx.shopAgainAtTick;
  for (const item of isShopping ? view.belt : []) {
    if (rejections.isOnCooldown(`buy:${item.id}`, tickCount)) {
      continue;
    }
    const intercept = predictBeltIntercept(
      myPos,
      fromBase,
      item,
      view.slot,
      view.msPerSlot,
      preset.beltLeadFactor,
      measuredDelaySec,
    );
    if (!intercept.reachable) {
      continue;
    }
    const projectedCash = me.cash + myIncome * intercept.travelSec;
    if (projectedCash < item.price) {
      continue;
    }
    if (intercept.travelSec < 0.3 && me.cash < item.price) {
      continue;
    }
    const carryDist = approxRouteDistPx(intercept.point, myDoorCenter, -1, seat);
    const carrySec = carryDist / CARRYING_SPEED_PX_PER_SEC;
    if (intercept.travelSec + carrySec + 1.0 >= remainingSec) {
      continue;
    }

    const stats = estimateBeltItemStats(item);
    const rawVal = creatureRoundValue(
      stats.bankValue,
      stats.incomePerSec,
      remainingSec - intercept.travelSec - carrySec,
      preset.valueHorizonSec,
    );

    let netVal = hasFreeSlot
      ? rawVal - item.price
      : rawVal - weakest.value * preset.sellUpgradeMargin - item.price;
    const extraSec = hasFreeSlot ? 0 : 2.0;

    if (netVal <= 0 && myOcc === 0 && hasFreeSlot) {
      netVal = Math.max(stats.bankValue * 0.6, 10);
    }
    if (netVal <= 0) {
      continue;
    }

    const isLegendary = item.rarity === RARITY_ID.LEGENDARY;
    const hype = isLegendary
      ? preset.legendaryHype * (guarantees?.contestLegendary ? 2.8 : 1.0)
      : (item.mutation ?? 0) > 0
        ? 1.25
        : 1.0;

    const score =
      ((netVal * hype * preset.shopWeight) /
        (intercept.travelSec + carrySec + extraSec + 2.0)) *
      noise();

    if (score > bestScore) {
      bestScore = score;
      bestState = "Shop";
      bestGoal = {
        kind: "shop_belt",
        beltItemId: item.id,
        beltSlot: item.beltSlot,
        point: intercept.point,
      };
    }
  }

  // 2b. Evaluate opportunistic Insurance purchase when near/inside own base
  if (
    remainingSec > 30 &&
    me.cash >= INSURANCE_COST + preset.insureCashBuffer &&
    myOcc > 0 &&
    (isInsideBase(myPos, myArenaBase) || distPx(myPos, myDoorCenter) < 180)
  ) {
    let bestInsIdx = -1;
    let bestInsBv = 0;
    const minBv = INSURANCE_COST * preset.insureRatio;
    for (let pi = 0; pi < myBase.pedestals.length; pi += 1) {
      if (rejections.isOnCooldown(`buyInsurance:${pi}`, tickCount)) continue;
      const c = myBase.pedestals[pi];
      const insuredUntil = myBase.insuredUntilSlot[pi] ?? 0;
      if (
        c !== null &&
        c !== undefined &&
        view.slot >= insuredUntil &&
        c.bankValue >= minBv
      ) {
        if (c.bankValue > bestInsBv) {
          bestInsBv = c.bankValue;
          bestInsIdx = pi;
        }
      }
    }
    if (bestInsIdx >= 0) {
      const insScore = (bestInsBv / 3.0) * preset.shopWeight * noise();
      if (insScore > bestScore) {
        bestScore = insScore;
        bestState = "Shop";
        bestGoal = { kind: "shop_insure", pedestalIdx: bestInsIdx };
      }
    }
  }

  // 3. Evaluate Raid targets (C4: allow finishing a raid when already inside a locked base)
  for (const rBase of view.bases) {
    if (rBase.seat === seat || rBase.active === false) {
      continue;
    }
    const rArenaBase = ARENA_CONTRACT.bases[rBase.seat];
    if (!rArenaBase) continue;

    const alreadyInsideRival =
      isInsideBase(myPos, rArenaBase) || isInsideBase(view.me.position, rArenaBase);
    if (!alreadyInsideRival) {
      if (
        tickCount < raidCooldownUntilTick[rBase.seat]! ||
        tickCount < localLockedUntilTick[rBase.seat]! ||
        view.slot < rBase.lockUntilSlot
      ) {
        continue;
      }
    }
    if (occupiedCount(rBase) === 0) {
      continue;
    }

    const rOwner = getPlayerView(view, rBase.seat);

    let topPedIdx = -1;
    let topVal = 0;
    for (let pi = 0; pi < rBase.pedestals.length; pi += 1) {
      if (rejections.isOnCooldown(`grab:${rBase.seat}:${pi}`, tickCount)) continue;
      const c: CreatureView | null | undefined = rBase.pedestals[pi];
      if (!c) continue;
      let val = creatureRoundValue(
        c.bankValue,
        c.incomePerSec,
        remainingSec,
        preset.valueHorizonSec,
      );
      if (c.rarity === RARITY_ID.LEGENDARY) {
        val *= preset.legendaryHype;
      } else if (c.mutation > 0) {
        val *= 1.25;
      }
      if (val > topVal) {
        topVal = val;
        topPedIdx = pi;
      }
    }
    if (topPedIdx < 0) continue;

    const pedPx = rArenaBase.pedestals[topPedIdx]!.px;
    const approachDist = approxRouteDistPx(myPos, pedPx, fromBase, rBase.seat);
    const approachSec = approachDist / BASE_SPEED_PX_PER_SEC;
    const carryDist = approxRouteDistPx(pedPx, myDoorCenter, rBase.seat, seat);
    const carrySec = carryDist / CARRYING_SPEED_PX_PER_SEC;

    if (approachSec + carrySec + 1.5 >= remainingSec) {
      continue;
    }

    let estSuccess = estimateRaidSuccess(
      rOwner,
      pedPx,
      myDoorCenter,
      approachSec,
      carrySec,
      view.slot,
    );
    if (!alreadyInsideRival && view.slot >= rBase.lockReadySlot) {
      estSuccess *= 0.82;
    }

    const isUrgentHumanRaid =
      guarantees?.raidHumanBeforeMs !== undefined &&
      !hasRaidedHuman &&
      rOwner !== undefined &&
      rOwner.active &&
      !rOwner.isBot &&
      elapsedMs >= guarantees.raidHumanBeforeMs * 0.3 &&
      elapsedMs <= guarantees.raidHumanBeforeMs;

    if (!isUrgentHumanRaid && estSuccess < preset.raidRiskTolerance) {
      continue;
    }

    const netGain = hasFreeSlot
      ? topVal
      : topVal - weakest.value * preset.sellUpgradeMargin;
    if (!isUrgentHumanRaid && netGain <= 8) {
      continue;
    }

    const failPenalty = (1 - estSuccess) * (approachSec + 1.5) * 1.5;
    // C7: Use lock tracker memory so recently unlocked bonus still works after crank resets lockUntilSlot to 0
    const recentlyUnlockedBonus =
      preset.timesLocks &&
      lockTracker.wasRecentlyUnlocked(rBase.seat, view.slot, view.msPerSlot, 5000)
        ? 1.3
        : 1.0;

    let raidScore =
      ((Math.max(estSuccess, 0.2) *
        Math.max(netGain, 20) *
        preset.aggression *
        recentlyUnlockedBonus) /
        (approachSec + carrySec + failPenalty + 2.2)) *
      noise();

    if (isUrgentHumanRaid) {
      raidScore += 350;
    }

    if (raidScore > bestScore) {
      bestScore = raidScore;
      bestState = "Raid";
      bestGoal = {
        kind: "raid",
        targetSeat: rBase.seat,
        pedestalIdx: topPedIdx,
      };
    }
  }

  // 4. Evaluate Lock-Timing Scout (staging outside a rival door whose lock drops soon)
  if (preset.timesLocks && confineTicks < 60) {
    for (const rBase of view.bases) {
      if (rBase.seat === seat || rBase.active === false) continue;
      if (view.slot >= rBase.lockUntilSlot || occupiedCount(rBase) === 0) continue;
      const lockRemSec = ((rBase.lockUntilSlot - view.slot) * view.msPerSlot) / 1000;
      if (lockRemSec > 0 && lockRemSec <= 6.0) {
        const rBv = totalBankValue(rBase);
        const stagePt = grid.baseOuterThresholdPx[rBase.seat]!;
        const travelSec =
          approxRouteDistPx(myPos, stagePt, fromBase, -1) / BASE_SPEED_PX_PER_SEC;
        if (rBv >= 35 && travelSec <= lockRemSec + 2.0) {
          const scoutScore =
            ((rBv * 0.45 * preset.scoutWeight) / (travelSec + lockRemSec + 3.0)) *
            noise();
          if (scoutScore > bestScore) {
            bestScore = scoutScore;
            bestState = "Scout";
            bestGoal = {
              kind: "scout",
              point: stagePt,
              watchingSeat: rBase.seat,
            };
          }
        }
      }
    }
  }

  // 5. Fallback: Scout patrol or brief Easy idle hesitation
  if (bestScore <= 0) {
    if (preset.idleChance > 0 && idleRunTicks < 15 && rng() < preset.idleChance) {
      return {
        nextState: "Idle",
        nextGoal: { kind: "none" },
        nextPatrolIdx,
      };
    }
    let pt = patrolPoints[nextPatrolIdx % patrolPoints.length]!;
    if (distPx(myPos, pt) < 72) {
      nextPatrolIdx = (nextPatrolIdx + 1) % patrolPoints.length;
      pt = patrolPoints[nextPatrolIdx % patrolPoints.length]!;
    }
    return {
      nextState: "Scout",
      nextGoal: { kind: "scout", point: pt, watchingSeat: -1 },
      nextPatrolIdx,
    };
  }

  return { nextState: bestState, nextGoal: bestGoal, nextPatrolIdx };
}
