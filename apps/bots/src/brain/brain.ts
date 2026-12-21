import {
  ARENA_CONTRACT,
  BANK_VALUE_RATE_PCT,
  BASE_SPEED_PX_PER_SEC,
  CARRYING_SPEED_PX_PER_SEC,
  CONVEYOR_RIDE_DURATION_MS,
  INSURANCE_COST,
  RARITY_ID,
  ROUND_DURATION_MS,
  TAG_RANGE_PX,
  getMoveWindowSlots,
  isInsideBase,
  msToSlots,
  pruneMoveWindow,
  recordAcceptedMove,
  type BotDifficulty,
  type MoveWindowEntry,
  type PointPx,
} from "shared";
import { createAStarPlanner, type PathResult } from "./astar.js";
import { getArenaGrid } from "./grid.js";
import { buildMoveValidationContext, steerToward } from "./steering.js";
import type {
  BaseView,
  BeltItemView,
  BotBrain,
  BotIntent,
  BrainOptions,
  BrainState,
  CreatureView,
  DifficultyWeights,
  PlayerView,
  Rejection,
  WorldView,
} from "./types.js";

/** Interaction radius matching sim/engine.py (1.5 tiles = 48 px). */
export const INTERACT_RANGE_PX = 48;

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

const BELT_SPEED_PX_PER_SEC =
  ARENA_CONTRACT.belt.lengthPx / (CONVEYOR_RIDE_DURATION_MS / 1000);

function distPx(a: PointPx, b: PointPx): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function getBaseView(view: WorldView, seat: number): BaseView | undefined {
  for (const b of view.bases) {
    if (b.seat === seat) return b;
  }
  return undefined;
}

function getPlayerView(view: WorldView, seat: number): PlayerView | undefined {
  for (const p of view.players) {
    if (p.seat === seat) return p;
  }
  return undefined;
}

function firstFreePedestal(base: BaseView): number | null {
  for (let i = 0; i < base.pedestals.length; i += 1) {
    if (base.pedestals[i] === null) {
      return i;
    }
  }
  return null;
}

function occupiedCount(base: BaseView): number {
  let count = 0;
  for (const c of base.pedestals) {
    if (c !== null) count += 1;
  }
  return count;
}

function totalBankValue(base: BaseView): number {
  let total = 0;
  for (const c of base.pedestals) {
    if (c !== null) total += c.bankValue;
  }
  return total;
}

function totalIncomePerSec(base: BaseView): number {
  let total = 0;
  for (const c of base.pedestals) {
    if (c !== null) total += c.incomePerSec;
  }
  return total;
}

function creatureRoundValue(
  bankValue: number,
  incomePerSec: number,
  remainingSec: number,
  horizonSec: number,
): number {
  const effSec = Math.max(0, Math.min(remainingSec, horizonSec));
  return bankValue + incomePerSec * effSec;
}

function estimateBeltItemStats(item: BeltItemView): {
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

function weakestPedestal(
  base: BaseView,
  remainingSec: number,
  horizonSec: number,
): { readonly index: number; readonly value: number } {
  let bestIdx = -1;
  let lowestVal = Number.POSITIVE_INFINITY;
  for (let i = 0; i < base.pedestals.length; i += 1) {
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

function doorCenterPx(seat: number): PointPx {
  const base = ARENA_CONTRACT.bases[seat]!;
  return {
    x: Math.round((base.door.line.x1 + base.door.line.x2) / 2),
    y: Math.round((base.door.line.y1 + base.door.line.y2) / 2),
  };
}

function approxRouteDistPx(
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

function baseContainingPoint(pt: PointPx): number {
  for (const base of ARENA_CONTRACT.bases) {
    if (isInsideBase(pt, base)) {
      return base.index;
    }
  }
  return -1;
}

function predictBeltIntercept(
  from: PointPx,
  fromBaseSeat: number,
  item: BeltItemView,
  nowSlot: number,
  msPerSlot: number,
  leadFactor: number,
): { readonly reachable: boolean; readonly travelSec: number; readonly point: PointPx } {
  const timeLeftSec = ((item.expiresAtSlot - nowSlot) * msPerSlot) / 1000;
  if (timeLeftSec <= 0.35) {
    return { reachable: false, travelSec: 0, point: item.position };
  }

  const belt = ARENA_CONTRACT.belt;
  const dirSign = item.direction === "ltr" ? 1 : -1;
  let ix = item.position.x;
  const iy = item.position.y;
  let travelSec = 0;

  for (let iter = 0; iter < 2; iter += 1) {
    const d = approxRouteDistPx(from, { x: ix, y: iy }, fromBaseSeat, -1);
    const effDist = Math.max(0, d - INTERACT_RANGE_PX * 0.7);
    travelSec = effDist / BASE_SPEED_PX_PER_SEC;
    if (travelSec >= timeLeftSec - 0.2) {
      return {
        reachable: false,
        travelSec,
        point: { x: Math.round(ix), y: iy },
      };
    }
    const leadPx = dirSign * BELT_SPEED_PX_PER_SEC * travelSec * leadFactor;
    ix = item.position.x + leadPx;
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

type ActiveGoal =
  | { readonly kind: "none" }
  | { readonly kind: "shop_belt"; readonly beltItemId: number; readonly point: PointPx }
  | { readonly kind: "shop_insure"; readonly pedestalIdx: number }
  | { readonly kind: "raid"; readonly targetSeat: number; readonly pedestalIdx: number }
  | { readonly kind: "defend"; readonly carrierSeat: number }
  | { readonly kind: "scout"; readonly point: PointPx; readonly watchingSeat: number };

export function createBrain(opts: BrainOptions): BotBrain {
  const { seat, difficulty, rng, guarantees } = opts;
  const preset = DIFFICULTY_PRESETS[difficulty];
  const grid = getArenaGrid(ARENA_CONTRACT);
  const planner = createAStarPlanner(grid);
  const myArenaBase = ARENA_CONTRACT.bases[seat];
  if (!myArenaBase) {
    throw new Error(`Invalid bot seat ${seat}; expected 0..${ARENA_CONTRACT.bases.length - 1}`);
  }
  const myDoorCenter = doorCenterPx(seat);
  const myOuterThreshold = grid.baseOuterThresholdPx[seat]!;
  const myInnerThreshold = grid.baseInnerThresholdPx[seat]!;

  // Precompute deterministic patrol waypoints for Scout state.
  const beltYOffset = myArenaBase.side === "top" ? -64 : 64;
  const belt = ARENA_CONTRACT.belt;
  const patrolPoints: readonly PointPx[] = [
    { x: Math.round(belt.startPx.x + 120), y: belt.startPx.y + beltYOffset },
    {
      x: Math.round((belt.startPx.x + belt.endPx.x) / 2),
      y: belt.startPx.y + beltYOffset,
    },
    {
      x: Math.round(
        myOuterThreshold.x * (1 - preset.patrolBeltBias) +
          (belt.startPx.x + 280) * preset.patrolBeltBias,
      ),
      y: Math.round(
        myOuterThreshold.y * (1 - preset.patrolBeltBias) +
          (belt.startPx.y + beltYOffset) * preset.patrolBeltBias,
      ),
    },
    { x: Math.round(belt.endPx.x - 240), y: belt.startPx.y + beltYOffset },
  ];

  // Mutable internal state
  let tickCount = 0;
  let state: BrainState = "Idle";
  let goal: ActiveGoal = { kind: "none" };
  let rethinkAtTick = 0;
  let patrolIdx = Math.floor(rng() * patrolPoints.length);

  // Cached A* path
  let cachedPath: PathResult | null = null;
  let cachedGoalPx: PointPx | null = null;
  let cachedBlockedMask = -1;
  let waypointIdx = 0;

  // Rolling move history tracked internally when WorldView omits me.recentMoves
  let internalRecentMoves: MoveWindowEntry[] = [];
  let moveBackoffTicks = 0;
  let lastMoveFrom: PointPx | null = null;

  // Cooldowns & blacklists
  const raidCooldownUntilTick = new Int32Array(ARENA_CONTRACT.bases.length);
  const localLockedUntilTick = new Int32Array(ARENA_CONTRACT.bases.length);
  const beltBlacklistUntilTick = new Map<number, number>();
  let lockRejectCooldownUntil = 0;
  let notInRangeStreak = 0;
  let forceSellAtKiosk = false;
  let dropAfterFailedSell = false;

  // Theft reaction tracking
  let trackedThiefSeat = -1;
  let trackedStolenCreatureId = -1;
  let theftReactTick = 0;

  // Scripted guarantees tracking
  let hasRaidedHuman = false;

  // Stuck watchdog
  let progressAnchor: PointPx | null = null;
  let ticksWithoutProgress = 0;

  const noise = (): number => {
    if (preset.scoringNoise <= 0) return 1;
    return 1 + (rng() * 2 - 1) * preset.scoringNoise;
  };

  const clearPath = (): void => {
    cachedPath = null;
    cachedGoalPx = null;
    cachedBlockedMask = -1;
    waypointIdx = 0;
  };

  const computeBlockedBasesMask = (view: WorldView): number => {
    let mask = 0;
    for (const b of view.bases) {
      if (b.seat === seat) continue;
      const inactive = b.active === false;
      const locked =
        view.slot < b.lockUntilSlot || tickCount < localLockedUntilTick[b.seat]!;
      if (inactive || locked) {
        mask |= 1 << b.seat;
      }
    }
    return mask;
  };

  const getRecentMoves = (view: WorldView): readonly MoveWindowEntry[] => {
    if (view.me.recentMoves !== undefined) {
      return view.me.recentMoves;
    }
    const windowSlots = getMoveWindowSlots(view.msPerSlot);
    internalRecentMoves = pruneMoveWindow(
      internalRecentMoves,
      view.slot,
      windowSlots,
    );
    return internalRecentMoves;
  };

  const emitSteeredMove = (
    view: WorldView,
    targetPx: PointPx,
  ): BotIntent => {
    if (moveBackoffTicks > 0) {
      moveBackoffTicks -= 1;
      return { kind: "idle" };
    }

    const from = view.me.position;
    const blockedMask = computeBlockedBasesMask(view);
    const goalMoved =
      cachedGoalPx === null || distPx(cachedGoalPx, targetPx) > 40;

    if (
      cachedPath === null ||
      goalMoved ||
      cachedBlockedMask !== blockedMask ||
      waypointIdx >= cachedPath.waypoints.length
    ) {
      cachedPath = planner.findPath(from, targetPx, {
        blockedBasesMask: blockedMask,
        allowExitFromStartBase: true,
        smooth: true,
      });
      cachedGoalPx = targetPx;
      cachedBlockedMask = blockedMask;
      waypointIdx = 0;
      if (cachedPath && cachedPath.waypoints.length > 1) {
        // Skip waypoint 0 if we're already at/very near the start tile center
        if (distPx(from, cachedPath.waypoints[0]!) <= 20) {
          waypointIdx = 1;
        }
      }
    }

    if (!cachedPath) {
      // Unreachable via A* (e.g. target locked) — invalidate goal and wait 1 tick to re-evaluate
      goal = { kind: "none" };
      rethinkAtTick = tickCount;
      state = "Idle";
      return { kind: "idle" };
    }

    while (
      waypointIdx < cachedPath.waypoints.length - 1 &&
      distPx(from, cachedPath.waypoints[waypointIdx]!) <= 20
    ) {
      waypointIdx += 1;
    }
    let nextWaypoint: PointPx;
    if (waypointIdx < cachedPath.waypoints.length - 1) {
      nextWaypoint = cachedPath.waypoints[waypointIdx]!;
    } else {
      // At final tile: steer directly to exact target px if close enough, else tile center
      const finalCenter = cachedPath.waypoints[cachedPath.waypoints.length - 1]!;
      nextWaypoint =
        distPx(from, finalCenter) <= 28 || distPx(from, targetPx) <= 44
          ? targetPx
          : finalCenter;
    }

    const recentMoves = getRecentMoves(view);
    const ctx = buildMoveValidationContext(view, recentMoves);
    const steer = steerToward(from, nextWaypoint, ctx);

    if (steer.kind === "move") {
      if (steer.needsRepath) {
        clearPath();
      }
      if (view.me.recentMoves === undefined) {
        const windowSlots = getMoveWindowSlots(view.msPerSlot);
        internalRecentMoves = recordAcceptedMove(
          internalRecentMoves,
          view.slot,
          from,
          steer.to,
          windowSlots,
        );
      }
      lastMoveFrom = from;
      return { kind: "move", to: steer.to };
    }

    if (steer.kind === "arrived") {
      if (cachedPath && waypointIdx < cachedPath.waypoints.length - 1) {
        waypointIdx += 1;
        const retry = steerToward(from, cachedPath.waypoints[waypointIdx]!, ctx);
        if (retry.kind === "move") {
          if (view.me.recentMoves === undefined) {
            const windowSlots = getMoveWindowSlots(view.msPerSlot);
            internalRecentMoves = recordAcceptedMove(
              internalRecentMoves,
              view.slot,
              from,
              retry.to,
              windowSlots,
            );
          }
          lastMoveFrom = from;
          return { kind: "move", to: retry.to };
        }
      }
      // Arrived at target without needing movement
      rethinkAtTick = tickCount;
      return { kind: "idle" };
    }

    // Blocked
    if (steer.reason === "TooFast") {
      moveBackoffTicks = 1;
      return { kind: "idle" };
    }
    if (steer.reason === "Stunned") {
      state = "Idle";
      clearPath();
      return { kind: "idle" };
    }

    // InWall or DoorLocked with no valid fallback -> clear path and trigger immediate rethink
    clearPath();
    if (steer.reason === "DoorLocked" && goal.kind === "raid") {
      localLockedUntilTick[goal.targetSeat] = tickCount + 25;
      raidCooldownUntilTick[goal.targetSeat] = tickCount + 30;
      goal = { kind: "none" };
    }
    rethinkAtTick = tickCount;
    return { kind: "idle" };
  };

  const evaluateLockIntent = (
    view: WorldView,
    myBase: BaseView,
    remainingSec: number,
  ): number => {
    if (
      view.slot < myBase.lockReadySlot ||
      tickCount < lockRejectCooldownUntil ||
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

    const awayFromHome = !isInsideBase(view.me.position, myArenaBase);
    if (awayFromHome && myBv >= preset.lockMinBankValue && remainingSec > 20) {
      return 500 * preset.lockWeight;
    }

    return 0;
  };

  const findActiveThiefOfMine = (view: WorldView): PlayerView | undefined => {
    for (const p of view.players) {
      if (
        p.active &&
        p.seat !== seat &&
        p.carrying !== null &&
        p.carrying.kind === "stolen" &&
        p.carrying.originalOwnerSeat === seat
      ) {
        return p;
      }
    }
    return undefined;
  };

  const chooseNonCarryingGoal = (
    view: WorldView,
    myBase: BaseView,
    remainingSec: number,
    elapsedMs: number,
  ): { readonly nextState: BrainState; readonly nextGoal: ActiveGoal } => {
    const me = view.me;
    const fromBase = baseContainingPoint(me.position);
    const hasFreeSlot = firstFreePedestal(myBase) !== null;
    const weakest = hasFreeSlot
      ? { index: -1, value: 0 }
      : weakestPedestal(myBase, remainingSec, preset.valueHorizonSec);
    const myIncome = totalIncomePerSec(myBase);
    const myOcc = occupiedCount(myBase);

    let bestScore = 0;
    let bestState: BrainState = "Scout";
    let bestGoal: ActiveGoal = {
      kind: "scout",
      point: patrolPoints[patrolIdx % patrolPoints.length]!,
      watchingSeat: -1,
    };

    // 1. Evaluate Defend
    const thief = findActiveThiefOfMine(view);
    if (thief) {
      const isHumanThief = !thief.isBot;
      const mustChaseHuman = Boolean(guarantees?.chaseHumanThief && isHumanThief);
      if (mustChaseHuman || tickCount >= theftReactTick) {
        const dToThief = distPx(me.position, thief.position);
        const thiefDoor = doorCenterPx(thief.seat);
        const thiefToHomeSec =
          distPx(thief.position, thiefDoor) / CARRYING_SPEED_PX_PER_SEC;
        const catchSec =
          Math.max(0, dToThief - TAG_RANGE_PX) / BASE_SPEED_PX_PER_SEC;

        if (mustChaseHuman) {
          return {
            nextState: "Defend",
            nextGoal: { kind: "defend", carrierSeat: thief.seat },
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

    // 2. Evaluate Shop (conveyor belt items)
    for (const item of view.belt) {
      const blUntil = beltBlacklistUntilTick.get(item.id);
      if (blUntil !== undefined && tickCount < blUntil) {
        continue;
      }
      const intercept = predictBeltIntercept(
        me.position,
        fromBase,
        item,
        view.slot,
        view.msPerSlot,
        preset.beltLeadFactor,
      );
      if (!intercept.reachable) {
        continue;
      }
      if (me.cash + myIncome * intercept.travelSec < item.price) {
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

      // Early game: always allow buying a first creature to kickstart income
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
          point: intercept.point,
        };
      }
    }

    // 2b. Evaluate opportunistic Insurance purchase when near/inside own base
    if (
      remainingSec > 30 &&
      me.cash >= INSURANCE_COST + preset.insureCashBuffer &&
      myOcc > 0 &&
      (isInsideBase(me.position, myArenaBase) ||
        distPx(me.position, myDoorCenter) < 180)
    ) {
      let bestInsIdx = -1;
      let bestInsBv = 0;
      const minBv = INSURANCE_COST * preset.insureRatio;
      for (let pi = 0; pi < myBase.pedestals.length; pi += 1) {
        const c = myBase.pedestals[pi];
        const insuredUntil = myBase.insuredUntilSlot[pi] ?? 0;
        if (c !== null && c !== undefined && view.slot >= insuredUntil && c.bankValue >= minBv) {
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

    // 3. Evaluate Raid targets
    for (const rBase of view.bases) {
      if (rBase.seat === seat || rBase.active === false) {
        continue;
      }
      if (
        tickCount < raidCooldownUntilTick[rBase.seat]! ||
        tickCount < localLockedUntilTick[rBase.seat]!
      ) {
        continue;
      }
      if (view.slot < rBase.lockUntilSlot) {
        continue;
      }
      if (occupiedCount(rBase) === 0) {
        continue;
      }

      const rArenaBase = ARENA_CONTRACT.bases[rBase.seat];
      if (!rArenaBase) continue;
      const rOwner = getPlayerView(view, rBase.seat);

      let topPedIdx = -1;
      let topVal = 0;
      for (let pi = 0; pi < rBase.pedestals.length; pi += 1) {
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
      const approachDist = approxRouteDistPx(
        me.position,
        pedPx,
        fromBase,
        rBase.seat,
      );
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
      if (view.slot >= rBase.lockReadySlot) {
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
      // Lock timing bonus if a rival's lock recently expired
      const slotsSinceUnlock = view.slot - rBase.lockUntilSlot;
      const recentlyUnlockedBonus =
        preset.timesLocks &&
        rBase.lockUntilSlot > 0 &&
        slotsSinceUnlock >= 0 &&
        slotsSinceUnlock * view.msPerSlot <= 5000
          ? 1.3
          : 1.0;

      let raidScore =
        ((Math.max(estSuccess, 0.2) * Math.max(netGain, 20) * preset.aggression * recentlyUnlockedBonus) /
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

    // 4. Evaluate Lock-Timing Scout (staging outside a rival door whose lock is about to expire)
    if (preset.timesLocks) {
      for (const rBase of view.bases) {
        if (rBase.seat === seat || rBase.active === false) continue;
        if (view.slot >= rBase.lockUntilSlot || occupiedCount(rBase) === 0) continue;
        const lockRemSec = ((rBase.lockUntilSlot - view.slot) * view.msPerSlot) / 1000;
        if (lockRemSec > 0 && lockRemSec <= 8.0) {
          const rBv = totalBankValue(rBase);
          const stagePt = grid.baseOuterThresholdPx[rBase.seat]!;
          const travelSec =
            approxRouteDistPx(me.position, stagePt, fromBase, -1) /
            BASE_SPEED_PX_PER_SEC;
          if (rBv >= 35 && travelSec <= lockRemSec + 3.0) {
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

    // 5. Fallback: Scout patrol or Easy Idle hesitation
    if (bestScore <= 0) {
      if (preset.idleChance > 0 && rng() < preset.idleChance) {
        return { nextState: "Idle", nextGoal: { kind: "none" } };
      }
      const pt = patrolPoints[patrolIdx % patrolPoints.length]!;
      return {
        nextState: "Scout",
        nextGoal: { kind: "scout", point: pt, watchingSeat: -1 },
      };
    }

    return { nextState: bestState, nextGoal: bestGoal };
  };

  const tick = (view: WorldView): BotIntent => {
    tickCount += 1;
    const me = view.me;
    const myBase = getBaseView(view, seat);
    if (!myBase) {
      state = "Idle";
      return { kind: "idle" };
    }

    const roundStartSlot =
      view.roundStartSlot ??
      view.roundEndSlot - msToSlots(ROUND_DURATION_MS, view.msPerSlot);
    const remainingSec = Math.max(
      0,
      ((view.roundEndSlot - view.slot) * view.msPerSlot) / 1000,
    );
    const elapsedMs = Math.max(0, (view.slot - roundStartSlot) * view.msPerSlot);

    // Track human raid completion for guarantee hook
    if (
      !hasRaidedHuman &&
      me.carrying !== null &&
      me.carrying.kind === "stolen"
    ) {
      const victim = getPlayerView(view, me.carrying.originalOwnerSeat);
      if (victim && !victim.isBot) {
        hasRaidedHuman = true;
      }
    }

    // Track thefts of our creatures for reaction delay
    const activeThief = findActiveThiefOfMine(view);
    if (activeThief && activeThief.carrying) {
      if (
        activeThief.seat !== trackedThiefSeat ||
        activeThief.carrying.creatureId !== trackedStolenCreatureId
      ) {
        trackedThiefSeat = activeThief.seat;
        trackedStolenCreatureId = activeThief.carrying.creatureId;
        const instantHuman = Boolean(
          guarantees?.chaseHumanThief && !activeThief.isBot,
        );
        theftReactTick = tickCount + (instantHuman ? 0 : preset.reactionDelayTicks);
      }
    } else {
      trackedThiefSeat = -1;
      trackedStolenCreatureId = -1;
    }

    // Stunned -> Idle
    if (view.slot < me.stunnedUntilSlot) {
      state = "Idle";
      clearPath();
      progressAnchor = me.position;
      ticksWithoutProgress = 0;
      return { kind: "idle" };
    }

    // Stuck watchdog while actively moving
    if (progressAnchor === null || state === "Idle") {
      progressAnchor = me.position;
      ticksWithoutProgress = 0;
    } else if (
      Math.abs(me.position.x - progressAnchor.x) <= 2 &&
      Math.abs(me.position.y - progressAnchor.y) <= 2
    ) {
      ticksWithoutProgress += 1;
      if (ticksWithoutProgress >= 14) {
        // Unstick by invalidating path, blacklisting current target briefly, and switching patrol
        clearPath();
        if (goal.kind === "shop_belt") {
          beltBlacklistUntilTick.set(goal.beltItemId, tickCount + 25);
        } else if (goal.kind === "raid") {
          raidCooldownUntilTick[goal.targetSeat] = tickCount + 25;
        }
        goal = { kind: "none" };
        patrolIdx = (patrolIdx + 1) % patrolPoints.length;
        rethinkAtTick = tickCount;
        ticksWithoutProgress = 0;
        progressAnchor = me.position;
      }
    } else {
      progressAnchor = me.position;
      ticksWithoutProgress = 0;
    }

    // Instant opportunistic tag if thief of our creature is within TAG_RANGE_PX
    if (activeThief) {
      const instantHuman = Boolean(
        guarantees?.chaseHumanThief && !activeThief.isBot,
      );
      if (
        (instantHuman || tickCount >= theftReactTick) &&
        distPx(me.position, activeThief.position) <= TAG_RANGE_PX
      ) {
        state = "Defend";
        return { kind: "tag", carrierSeat: activeThief.seat };
      }
    }

    // Remote door lock check (1-tick action; skip if right on own threshold about to deposit)
    const lockScore = evaluateLockIntent(view, myBase, remainingSec);
    const aboutToDeposit =
      me.carrying !== null && distPx(me.position, myDoorCenter) <= 96;
    if (lockScore > 0 && !aboutToDeposit) {
      state = "Lock";
      return { kind: "lockDoor" };
    }

    // Carrying -> Deliver (bought) or Escape (stolen)
    if (me.carrying !== null) {
      const isStolen = me.carrying.kind === "stolen";
      state = isStolen ? "Escape" : "Deliver";
      goal = { kind: "none" };

      const freeSlot = forceSellAtKiosk ? null : firstFreePedestal(myBase);
      if (freeSlot !== null) {
        dropAfterFailedSell = false;
        if (isStolen) {
          if (isInsideBase(me.position, myArenaBase)) {
            return { kind: "deposit" };
          }
          return emitSteeredMove(view, myInnerThreshold);
        }
        const pedPx = myArenaBase.pedestals[freeSlot]!.px;
        if (
          isInsideBase(me.position, myArenaBase) &&
          distPx(me.position, pedPx) <= INTERACT_RANGE_PX
        ) {
          return { kind: "place", pedestalIdx: freeSlot };
        }
        return emitSteeredMove(view, pedPx);
      }

      // All pedestals full (or forced to sell after NoFreePedestal): sell weakest at kiosk if upgrade
      const weakest = weakestPedestal(myBase, remainingSec, preset.valueHorizonSec);
      const carriedBv =
        me.carrying.bankValue ??
        (me.carrying.price !== undefined
          ? Math.round((me.carrying.price * BANK_VALUE_RATE_PCT) / 100)
          : 50);
      const carriedInc = me.carrying.incomePerSec ?? carriedBv * 0.04;
      const carriedVal = creatureRoundValue(
        carriedBv,
        carriedInc,
        remainingSec,
        preset.valueHorizonSec,
      );

      if (
        !dropAfterFailedSell &&
        weakest.index >= 0 &&
        carriedVal > weakest.value * preset.sellUpgradeMargin
      ) {
        const kioskPx = myArenaBase.kiosk;
        if (
          isInsideBase(me.position, myArenaBase) &&
          distPx(me.position, kioskPx) <= INTERACT_RANGE_PX
        ) {
          forceSellAtKiosk = false;
          return { kind: "sellToBank", pedestalIdx: weakest.index };
        }
        return emitSteeredMove(view, kioskPx);
      }

      forceSellAtKiosk = false;
      dropAfterFailedSell = false;
      return { kind: "drop" };
    }

    // Not carrying: reset delivery-only flags
    forceSellAtKiosk = false;
    dropAfterFailedSell = false;

    // Decide whether to keep current committed goal or run full utility evaluation
    let shouldRethink = tickCount >= rethinkAtTick || goal.kind === "none";

    // Interrupt immediately if a thief is ready to be chased and we aren't defending
    if (
      activeThief &&
      goal.kind !== "defend" &&
      (tickCount >= theftReactTick ||
        Boolean(guarantees?.chaseHumanThief && !activeThief.isBot))
    ) {
      shouldRethink = true;
    }

    // Validate existing goal before keeping it
    if (!shouldRethink) {
      if (goal.kind === "defend") {
        const carrier = getPlayerView(view, goal.carrierSeat);
        if (
          !carrier ||
          !carrier.active ||
          !carrier.carrying ||
          carrier.carrying.kind !== "stolen" ||
          carrier.carrying.originalOwnerSeat !== seat
        ) {
          shouldRethink = true;
        }
      } else if (goal.kind === "shop_belt") {
        const targetId = goal.beltItemId;
        const item = view.belt.find((b) => b.id === targetId);
        if (!item || me.cash + totalIncomePerSec(myBase) * 2.5 < item.price) {
          shouldRethink = true;
        }
      } else if (goal.kind === "shop_insure") {
        const c = myBase.pedestals[goal.pedestalIdx];
        const insUntil = myBase.insuredUntilSlot[goal.pedestalIdx] ?? 0;
        if (!c || view.slot < insUntil || me.cash < INSURANCE_COST) {
          shouldRethink = true;
        }
      } else if (goal.kind === "raid") {
        const rBase = getBaseView(view, goal.targetSeat);
        if (
          !rBase ||
          rBase.active === false ||
          view.slot < rBase.lockUntilSlot ||
          rBase.pedestals[goal.pedestalIdx] === null ||
          rBase.pedestals[goal.pedestalIdx] === undefined
        ) {
          shouldRethink = true;
        }
      } else if (goal.kind === "scout") {
        if (goal.watchingSeat >= 0) {
          const rBase = getBaseView(view, goal.watchingSeat);
          if (!rBase || view.slot >= rBase.lockUntilSlot || occupiedCount(rBase) === 0) {
            shouldRethink = true;
          }
        } else if (distPx(me.position, goal.point) <= 36) {
          patrolIdx = (patrolIdx + 1) % patrolPoints.length;
          shouldRethink = true;
        }
      }
    }

    if (shouldRethink) {
      const decision = chooseNonCarryingGoal(view, myBase, remainingSec, elapsedMs);
      state = decision.nextState;
      goal = decision.nextGoal;
      rethinkAtTick = tickCount + preset.rethinkIntervalTicks;
      notInRangeStreak = 0;
    }

    // Execute chosen non-carrying goal
    if (state === "Idle" || goal.kind === "none") {
      state = "Idle";
      return { kind: "idle" };
    }

    if (goal.kind === "defend") {
      state = "Defend";
      const carrier = getPlayerView(view, goal.carrierSeat);
      if (!carrier) {
        goal = { kind: "none" };
        rethinkAtTick = tickCount;
        return { kind: "idle" };
      }
      const d = distPx(me.position, carrier.position);
      if (d <= TAG_RANGE_PX) {
        return { kind: "tag", carrierSeat: carrier.seat };
      }
      // Lead intercept point between thief and thief's home door when chasing from afar
      let targetPt = carrier.position;
      if (d > 90 && difficulty !== "easy") {
        const thiefDoor = doorCenterPx(carrier.seat);
        const leadFrac = difficulty === "hard" ? 0.35 : 0.25;
        targetPt = {
          x: Math.round(
            carrier.position.x + (thiefDoor.x - carrier.position.x) * leadFrac,
          ),
          y: Math.round(
            carrier.position.y + (thiefDoor.y - carrier.position.y) * leadFrac,
          ),
        };
      }
      return emitSteeredMove(view, targetPt);
    }

    if (goal.kind === "shop_belt") {
      state = "Shop";
      const targetId = goal.beltItemId;
      const item = view.belt.find((b) => b.id === targetId);
      if (!item) {
        goal = { kind: "none" };
        rethinkAtTick = tickCount;
        return { kind: "idle" };
      }
      if (
        distPx(me.position, item.position) <= INTERACT_RANGE_PX &&
        me.cash >= item.price
      ) {
        return { kind: "buy", beltItemId: item.id };
      }
      const intercept = predictBeltIntercept(
        me.position,
        baseContainingPoint(me.position),
        item,
        view.slot,
        view.msPerSlot,
        preset.beltLeadFactor,
      );
      if (!intercept.reachable) {
        goal = { kind: "none" };
        rethinkAtTick = tickCount;
        return { kind: "idle" };
      }
      return emitSteeredMove(view, intercept.point);
    }

    if (goal.kind === "shop_insure") {
      state = "Shop";
      const kioskPx = myArenaBase.kiosk;
      if (
        isInsideBase(me.position, myArenaBase) &&
        distPx(me.position, kioskPx) <= INTERACT_RANGE_PX
      ) {
        const targetPedestalIdx = goal.pedestalIdx;
        goal = { kind: "none" };
        rethinkAtTick = tickCount;
        return { kind: "buyInsurance", pedestalIdx: targetPedestalIdx };
      }
      return emitSteeredMove(view, kioskPx);
    }

    if (goal.kind === "raid") {
      state = "Raid";
      const rArenaBase = ARENA_CONTRACT.bases[goal.targetSeat];
      const rBase = getBaseView(view, goal.targetSeat);
      if (
        !rArenaBase ||
        !rBase ||
        view.slot < rBase.lockUntilSlot ||
        !rBase.pedestals[goal.pedestalIdx]
      ) {
        goal = { kind: "none" };
        rethinkAtTick = tickCount;
        return { kind: "idle" };
      }
      const pedPx = rArenaBase.pedestals[goal.pedestalIdx]!.px;
      if (
        isInsideBase(me.position, rArenaBase) &&
        distPx(me.position, pedPx) <= INTERACT_RANGE_PX
      ) {
        return {
          kind: "grab",
          seat: goal.targetSeat,
          pedestalIdx: goal.pedestalIdx,
        };
      }
      return emitSteeredMove(view, pedPx);
    }

    // Scout
    state = "Scout";
    if (distPx(me.position, goal.point) <= 24) {
      if (goal.watchingSeat >= 0) {
        // Staging outside a rival's soon-to-unlock door: wait intentionally as Idle
        state = "Idle";
        return { kind: "idle" };
      }
      patrolIdx = (patrolIdx + 1) % patrolPoints.length;
      const nextPt = patrolPoints[patrolIdx]!;
      goal = { kind: "scout", point: nextPt, watchingSeat: -1 };
      return emitSteeredMove(view, nextPt);
    }
    return emitSteeredMove(view, goal.point);
  };

  const onRejected = (
    intent: BotIntent,
    rejection: Rejection,
    view: WorldView,
  ): void => {
    // Pop optimistic internal move entry when a move failed for a non-rate-limit reason
    if (
      intent.kind === "move" &&
      rejection !== "TooFast" &&
      view.me.recentMoves === undefined &&
      lastMoveFrom !== null &&
      internalRecentMoves.length > 0
    ) {
      internalRecentMoves = internalRecentMoves.slice(0, -1);
    }

    switch (rejection) {
      case "InWall": {
        clearPath();
        rethinkAtTick = tickCount;
        break;
      }
      case "DoorLocked": {
        clearPath();
        if (goal.kind === "raid") {
          localLockedUntilTick[goal.targetSeat] = tickCount + 30;
          raidCooldownUntilTick[goal.targetSeat] = tickCount + 40;
          goal = { kind: "none" };
        } else if (intent.kind === "grab") {
          localLockedUntilTick[intent.seat] = tickCount + 30;
          raidCooldownUntilTick[intent.seat] = tickCount + 40;
          goal = { kind: "none" };
        }
        rethinkAtTick = tickCount;
        break;
      }
      case "TooFast": {
        moveBackoffTicks = Math.max(moveBackoffTicks, 2);
        break;
      }
      case "StaleMove": {
        clearPath();
        break;
      }
      case "NotInRange": {
        notInRangeStreak += 1;
        if (notInRangeStreak >= 3) {
          if (intent.kind === "buy") {
            beltBlacklistUntilTick.set(intent.beltItemId, tickCount + 20);
          } else if (intent.kind === "grab") {
            raidCooldownUntilTick[intent.seat] = tickCount + 20;
          }
          goal = { kind: "none" };
          clearPath();
          rethinkAtTick = tickCount;
          notInRangeStreak = 0;
        }
        break;
      }
      case "NoFreePedestal": {
        if (forceSellAtKiosk) {
          dropAfterFailedSell = true;
        } else {
          forceSellAtKiosk = true;
        }
        clearPath();
        rethinkAtTick = tickCount;
        break;
      }
      case "InsufficientCash": {
        if (intent.kind === "buy") {
          beltBlacklistUntilTick.set(intent.beltItemId, tickCount + 30);
        }
        goal = { kind: "none" };
        clearPath();
        rethinkAtTick = tickCount;
        break;
      }
      case "AlreadyCarrying": {
        goal = { kind: "none" };
        clearPath();
        rethinkAtTick = tickCount;
        break;
      }
      case "Stunned": {
        clearPath();
        state = "Idle";
        if (goal.kind === "raid") {
          raidCooldownUntilTick[goal.targetSeat] = tickCount + 80;
        }
        goal = { kind: "none" };
        rethinkAtTick = tickCount;
        break;
      }
      case "NotOwner": {
        if (intent.kind === "lockDoor") {
          lockRejectCooldownUntil = tickCount + 20;
        }
        goal = { kind: "none" };
        clearPath();
        rethinkAtTick = tickCount;
        break;
      }
    }
  };

  return {
    tick,
    onRejected,
    getState: () => state,
  };
}
