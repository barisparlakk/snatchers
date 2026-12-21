import {
  ARENA_CONTRACT,
  BANK_VALUE_RATE_PCT,
  BASE_SPEED_PX_PER_SEC,
  CARRYING_SPEED_PX_PER_SEC,
  CLIENT_SEND_RATE_HZ,
  CONVEYOR_RIDE_DURATION_MS,
  INSURANCE_COST,
  RARITY_ID,
  ROUND_DURATION_MS,
  TAG_RANGE_PX,
  getMoveWindowSlots,
  isInsideBase,
  isqrt,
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
const MAX_REJECTIONS_BEFORE_ABANDON = 3;
const ACTION_ABANDON_COOLDOWN_TICKS = 45;
const MAX_PENDING_MOVES = 6;
const ACTION_INFLIGHT_DEBOUNCE_TICKS = 5;

function distPx(a: PointPx, b: PointPx): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function distSqPx(a: PointPx, b: PointPx): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  return dx * dx + dy * dy;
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

function isPedestalFree(base: BaseView, idx: number): boolean {
  const reservedMask = base.reservedPedestals ?? 0;
  return base.pedestals[idx] === null && (reservedMask & (1 << idx)) === 0;
}

function firstFreePedestal(base: BaseView): number | null {
  for (let i = 0; i < base.pedestals.length; i += 1) {
    if (isPedestalFree(base, i)) {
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
    const effDist = Math.max(0, d - TAG_RANGE_PX * 0.65);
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

function actionTargetKey(intent: BotIntent): string {
  switch (intent.kind) {
    case "buy":
      return `buy:${intent.beltItemId}`;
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

interface PendingMove {
  readonly from: PointPx;
  readonly to: PointPx;
  readonly distPx: number;
  readonly sentTick: number;
  readonly slotOffset: number;
}

interface ActionRejectionRecord {
  count: number;
  lastTick: number;
  /** Number of move ticks required before retrying this action after NotInRange. */
  moveTicksRequired: number;
  /** Tighter approach distance required before retrying after NotInRange. */
  requiredRangePx: number;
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
    throw new Error(
      `Invalid bot seat ${seat}; expected 0..${ARENA_CONTRACT.bases.length - 1}`,
    );
  }
  const myDoorCenter = doorCenterPx(seat);
  const myOuterThreshold = grid.baseOuterThresholdPx[seat]!;
  const myInnerThreshold = grid.baseInnerThresholdPx[seat]!;
  const myPlazaDropPoint: PointPx = {
    x: myOuterThreshold.x,
    y: myOuterThreshold.y - myArenaBase.door.inwardNormal.y * 32,
  };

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

  // Client-side move prediction (handles delayed views cleanly without move-rejection loops)
  let pendingMoves: PendingMove[] = [];
  let internalRecentMoves: MoveWindowEntry[] = [];
  let moveBackoffTicks = 0;
  let lastViewSlot = -1;

  // Optimistic in-flight debounce for discrete non-move actions (prevents stale-view duplicates)
  let lastDispatchedActionKey: string | null = null;
  let lastDispatchedActionTick = -1000;
  let optimisticCarrying: boolean | null = null;
  let optimisticCarryingUntilTick = -1;

  // General per-(action, target) rejection tracking & cooldowns
  const actionRejections = new Map<string, ActionRejectionRecord>();
  const actionCooldownUntilTick = new Map<string, number>();

  // Domain cooldowns & delivery recovery flags
  const raidCooldownUntilTick = new Int32Array(ARENA_CONTRACT.bases.length);
  const localLockedUntilTick = new Int32Array(ARENA_CONTRACT.bases.length);
  let forceSellAtKiosk = false;
  let forceDropCarried = false;
  let needReCrossDoor = false;

  // Theft reaction tracking
  let trackedThiefSeat = -1;
  let trackedStolenCreatureId = -1;
  let theftReactTick = 0;

  // Scripted guarantees tracking
  let hasRaidedHuman = false;

  // Anti-confinement watchdog (prevents lingering in a small 48x48 box)
  let confineAnchor: PointPx | null = null;
  let confineTicks = 0;
  let idleRunTicks = 0;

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

  const isActionOnCooldown = (key: string): boolean => {
    const until = actionCooldownUntilTick.get(key);
    return until !== undefined && tickCount < until;
  };

  const getRequiredRangePx = (key: string, defaultRangePx = TAG_RANGE_PX): number => {
    const rec = actionRejections.get(key);
    if (!rec || tickCount - rec.lastTick > 45) {
      return defaultRangePx;
    }
    return Math.min(defaultRangePx, rec.requiredRangePx);
  };

  const mustMoveBeforeAction = (key: string): boolean => {
    const rec = actionRejections.get(key);
    if (!rec || tickCount - rec.lastTick > 45) {
      return false;
    }
    return rec.moveTicksRequired > 0;
  };

  const decrementMoveRequirementForActions = (): void => {
    for (const rec of actionRejections.values()) {
      if (rec.moveTicksRequired > 0) {
        rec.moveTicksRequired -= 1;
      }
    }
  };

  const isActionInFlightDebounced = (key: string): boolean => {
    return (
      lastDispatchedActionKey === key &&
      tickCount - lastDispatchedActionTick < ACTION_INFLIGHT_DEBOUNCE_TICKS
    );
  };

  const dispatchAction = (intent: BotIntent): BotIntent => {
    const key = actionTargetKey(intent);
    lastDispatchedActionKey = key;
    lastDispatchedActionTick = tickCount;
    if (intent.kind === "buy" || intent.kind === "grab") {
      optimisticCarrying = true;
      optimisticCarryingUntilTick = tickCount + ACTION_INFLIGHT_DEBOUNCE_TICKS;
    } else if (
      intent.kind === "place" ||
      intent.kind === "deposit" ||
      intent.kind === "drop"
    ) {
      optimisticCarrying = false;
      optimisticCarryingUntilTick = tickCount + ACTION_INFLIGHT_DEBOUNCE_TICKS;
    } else if (intent.kind === "lockDoor") {
      // Door lock lasts 30s; prevent stale-view duplicate lockDoor calls
      actionCooldownUntilTick.set(key, tickCount + 12);
    }
    return intent;
  };

  const reconcilePrediction = (view: WorldView): PointPx => {
    const authPos = view.me.position;
    if (pendingMoves.length === 0) {
      return authPos;
    }

    // Drop stale pending moves if too old or if view caught up to any pending move's endpoint
    for (let i = pendingMoves.length - 1; i >= 0; i -= 1) {
      const m = pendingMoves[i]!;
      if (m.to.x === authPos.x && m.to.y === authPos.y) {
        pendingMoves = pendingMoves.slice(i + 1);
        return pendingMoves.length > 0
          ? pendingMoves[pendingMoves.length - 1]!.to
          : authPos;
      }
    }

    // If authPos still matches the start of pendingMoves[0] and queue is short, keep prediction
    const oldest = pendingMoves[0]!;
    if (
      oldest.from.x === authPos.x &&
      oldest.from.y === authPos.y &&
      pendingMoves.length <= MAX_PENDING_MOVES &&
      tickCount - oldest.sentTick <= MAX_PENDING_MOVES + 2
    ) {
      return pendingMoves[pendingMoves.length - 1]!.to;
    }

    // Diverged (teleport / missed echo / external snap) -> snap back to authoritative position
    pendingMoves = [];
    return authPos;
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

  const getEffectiveRecentMoves = (
    view: WorldView,
    effectiveSlot: number,
  ): readonly MoveWindowEntry[] => {
    const windowSlots = getMoveWindowSlots(view.msPerSlot);
    if (view.me.recentMoves !== undefined) {
      const base = pruneMoveWindow(view.me.recentMoves, effectiveSlot, windowSlots);
      if (pendingMoves.length === 0) {
        return base;
      }
      const combined = base.slice();
      for (const pm of pendingMoves) {
        combined.push({
          slot: view.slot + pm.slotOffset,
          distPx: pm.distPx,
        });
      }
      return pruneMoveWindow(combined, effectiveSlot, windowSlots);
    }
    internalRecentMoves = pruneMoveWindow(
      internalRecentMoves,
      effectiveSlot,
      windowSlots,
    );
    return internalRecentMoves;
  };

  const emitSteeredMove = (
    view: WorldView,
    from: PointPx,
    targetPx: PointPx,
    effectiveCarrying: boolean,
  ): BotIntent => {
    if (moveBackoffTicks > 0) {
      moveBackoffTicks -= 1;
      return { kind: "idle" };
    }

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
        if (distPx(from, cachedPath.waypoints[0]!) <= 20) {
          waypointIdx = 1;
        }
      }
    }

    if (!cachedPath) {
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
      const finalCenter = cachedPath.waypoints[cachedPath.waypoints.length - 1]!;
      nextWaypoint =
        distPx(from, finalCenter) <= 28 || distPx(from, targetPx) <= 44
          ? targetPx
          : finalCenter;
    }

    const slotsPerTick = Math.max(
      1,
      Math.round(1000 / CLIENT_SEND_RATE_HZ / view.msPerSlot),
    );
    const effectiveSlot = view.slot + pendingMoves.length * slotsPerTick;
    const recentMoves = getEffectiveRecentMoves(view, effectiveSlot);
    const baseCtx = buildMoveValidationContext(view, recentMoves);
    const ctx = {
      ...baseCtx,
      carrying: effectiveCarrying,
      nowSlot: effectiveSlot,
      rateLimit: baseCtx.rateLimit
        ? { ...baseCtx.rateLimit, nowSlot: effectiveSlot }
        : undefined,
    };

    const recordMoveIntent = (to: PointPx): BotIntent => {
      const dx = to.x - from.x;
      const dy = to.y - from.y;
      const stepDist = isqrt(dx * dx + dy * dy);
      pendingMoves.push({
        from,
        to,
        distPx: stepDist,
        sentTick: tickCount,
        slotOffset: (pendingMoves.length + 1) * slotsPerTick,
      });
      if (view.me.recentMoves === undefined) {
        const windowSlots = getMoveWindowSlots(view.msPerSlot);
        internalRecentMoves = recordAcceptedMove(
          internalRecentMoves,
          effectiveSlot,
          from,
          to,
          windowSlots,
        );
      }
      decrementMoveRequirementForActions();
      return { kind: "move", to };
    };

    const steer = steerToward(from, nextWaypoint, ctx);
    if (steer.kind === "move") {
      if (steer.needsRepath) {
        clearPath();
      }
      return recordMoveIntent(steer.to);
    }

    if (steer.kind === "arrived") {
      if (waypointIdx < cachedPath.waypoints.length - 1) {
        waypointIdx += 1;
        const retry = steerToward(from, cachedPath.waypoints[waypointIdx]!, ctx);
        if (retry.kind === "move") {
          return recordMoveIntent(retry.to);
        }
      }
      rethinkAtTick = tickCount;
      return { kind: "idle" };
    }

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
    myPos: PointPx,
    myBase: BaseView,
    remainingSec: number,
  ): number => {
    if (
      view.slot < myBase.lockReadySlot ||
      isActionOnCooldown("lockDoor") ||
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
    myPos: PointPx,
    myBase: BaseView,
    remainingSec: number,
    elapsedMs: number,
  ): { readonly nextState: BrainState; readonly nextGoal: ActiveGoal } => {
    const me = view.me;
    const fromBase = baseContainingPoint(myPos);
    const hasFreeSlot = firstFreePedestal(myBase) !== null;
    const weakest = hasFreeSlot
      ? { index: -1, value: 0 }
      : weakestPedestal(myBase, remainingSec, preset.valueHorizonSec, (idx) =>
          isActionOnCooldown(`sellToBank:${idx}`),
        );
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
    if (thief && !isActionOnCooldown(`tag:${thief.seat}`)) {
      const isHumanThief = !thief.isBot;
      const mustChaseHuman = Boolean(guarantees?.chaseHumanThief && isHumanThief);
      if (mustChaseHuman || tickCount >= theftReactTick) {
        const dToThief = distPx(myPos, thief.position);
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
      if (isActionOnCooldown(`buy:${item.id}`)) {
        continue;
      }
      const intercept = predictBeltIntercept(
        myPos,
        fromBase,
        item,
        view.slot,
        view.msPerSlot,
        preset.beltLeadFactor,
      );
      if (!intercept.reachable) {
        continue;
      }
      // Require cash to be sufficient on arrival (avoid camping near belt waiting for income)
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
        if (isActionOnCooldown(`buyInsurance:${pi}`)) continue;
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
        if (isActionOnCooldown(`grab:${rBase.seat}:${pi}`)) continue;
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
        myPos,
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
      const slotsSinceUnlock = view.slot - rBase.lockUntilSlot;
      const recentlyUnlockedBonus =
        preset.timesLocks &&
        rBase.lockUntilSlot > 0 &&
        slotsSinceUnlock >= 0 &&
        slotsSinceUnlock * view.msPerSlot <= 5000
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
            approxRouteDistPx(myPos, stagePt, fromBase, -1) /
            BASE_SPEED_PX_PER_SEC;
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

    // 5. Fallback: Scout patrol or brief Easy idle hesitation (capped so bots never linger)
    if (bestScore <= 0) {
      if (preset.idleChance > 0 && idleRunTicks < 15 && rng() < preset.idleChance) {
        return { nextState: "Idle", nextGoal: { kind: "none" } };
      }
      // Ensure patrol target is far enough away from current position so we actually relocate
      let pt = patrolPoints[patrolIdx % patrolPoints.length]!;
      if (distPx(myPos, pt) < 72) {
        patrolIdx = (patrolIdx + 1) % patrolPoints.length;
        pt = patrolPoints[patrolIdx % patrolPoints.length]!;
      }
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

    const myPos = reconcilePrediction(view);

    // Clear optimistic carrying once view reflects it or debounce window expires
    const viewCarrying = me.carrying !== null;
    if (
      optimisticCarrying !== null &&
      (optimisticCarrying === viewCarrying || tickCount >= optimisticCarryingUntilTick)
    ) {
      optimisticCarrying = null;
    }
    const effectiveCarrying = optimisticCarrying ?? viewCarrying;

    // Reset lastDispatchedActionKey when view slot advances past debounce or carry state flips
    if (view.slot !== lastViewSlot) {
      lastViewSlot = view.slot;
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
      pendingMoves = [];
      confineAnchor = myPos;
      confineTicks = 0;
      idleRunTicks = 0;
      return { kind: "idle" };
    }

    // Anti-confinement watchdog (counts idle ticks too, matching the 48x48 box progress check)
    if (confineAnchor === null) {
      confineAnchor = myPos;
      confineTicks = 1;
    } else if (
      Math.abs(myPos.x - confineAnchor.x) <= 24 &&
      Math.abs(myPos.y - confineAnchor.y) <= 24
    ) {
      confineTicks += 1;
      if (confineTicks >= 45) {
        // Confined inside ~48x48 box for 4.5s -> force a patrol relocation / target switch
        clearPath();
        if (goal.kind === "shop_belt") {
          actionCooldownUntilTick.set(`buy:${goal.beltItemId}`, tickCount + 30);
        } else if (goal.kind === "raid") {
          raidCooldownUntilTick[goal.targetSeat] = tickCount + 30;
        }
        patrolIdx = (patrolIdx + 1) % patrolPoints.length;
        if (me.carrying === null) {
          const nextPt = patrolPoints[patrolIdx]!;
          state = "Scout";
          goal = { kind: "scout", point: nextPt, watchingSeat: -1 };
          rethinkAtTick = tickCount + 12;
          confineAnchor = myPos;
          confineTicks = 0;
          idleRunTicks = 0;
          return emitSteeredMove(view, myPos, nextPt, effectiveCarrying);
        }
        confineAnchor = myPos;
        confineTicks = 0;
      }
    } else {
      confineAnchor = myPos;
      confineTicks = 1;
    }

    // Instant opportunistic tag if thief of our creature is within tag range
    if (activeThief) {
      const tagKey = `tag:${activeThief.seat}`;
      const instantHuman = Boolean(
        guarantees?.chaseHumanThief && !activeThief.isBot,
      );
      const tagRange = getRequiredRangePx(tagKey, TAG_RANGE_PX);
      if (
        !isActionOnCooldown(tagKey) &&
        !isActionInFlightDebounced(tagKey) &&
        !mustMoveBeforeAction(tagKey) &&
        (instantHuman || tickCount >= theftReactTick) &&
        distSqPx(myPos, activeThief.position) <= tagRange * tagRange
      ) {
        state = "Defend";
        idleRunTicks = 0;
        return dispatchAction({ kind: "tag", carrierSeat: activeThief.seat });
      }
    }

    // Remote door lock check (1-tick action; skip if right on own threshold about to deposit)
    const lockScore = evaluateLockIntent(view, myPos, myBase, remainingSec);
    const aboutToDeposit =
      me.carrying !== null && distPx(myPos, myDoorCenter) <= 96;
    if (
      lockScore > 0 &&
      !aboutToDeposit &&
      !isActionInFlightDebounced("lockDoor")
    ) {
      state = "Lock";
      idleRunTicks = 0;
      return dispatchAction({ kind: "lockDoor" });
    }

    // Carrying -> Deliver (bought) or Escape (stolen)
    if (me.carrying !== null) {
      const isStolen = me.carrying.kind === "stolen";
      state = isStolen ? "Escape" : "Deliver";
      goal = { kind: "none" };
      idleRunTicks = 0;

      // If we just emitted place/deposit/drop and are waiting for delayed view echo, avoid duplicate tx
      if (optimisticCarrying === false) {
        return { kind: "idle" };
      }

      // If we got DepositCrossingRequired, step outside own base first to re-cross door inward
      if (needReCrossDoor) {
        if (!isInsideBase(myPos, myArenaBase)) {
          needReCrossDoor = false;
        } else {
          return emitSteeredMove(view, myPos, myOuterThreshold, true);
        }
      }

      // If we decided (or were forced) to drop, we MUST be outside every base first (drop.rs)
      const tryDropOutsideBases = (): BotIntent => {
        const insideBaseIdx = baseContainingPoint(myPos);
        if (insideBaseIdx >= 0) {
          const exitTarget =
            insideBaseIdx === seat
              ? myPlazaDropPoint
              : grid.baseOuterThresholdPx[insideBaseIdx]!;
          return emitSteeredMove(view, myPos, exitTarget, true);
        }
        if (mustMoveBeforeAction("drop")) {
          // Move further toward plaza center before retrying drop
          return emitSteeredMove(
            view,
            myPos,
            { x: myOuterThreshold.x, y: ARENA_CONTRACT.belt.startPx.y },
            true,
          );
        }
        forceSellAtKiosk = false;
        forceDropCarried = false;
        return dispatchAction({ kind: "drop" });
      };

      if (forceDropCarried) {
        return tryDropOutsideBases();
      }

      const freeSlot = forceSellAtKiosk ? null : firstFreePedestal(myBase);
      if (freeSlot !== null) {
        if (isStolen) {
          const depKey = "deposit";
          if (
            isInsideBase(myPos, myArenaBase) &&
            !isActionOnCooldown(depKey) &&
            !mustMoveBeforeAction(depKey)
          ) {
            if (
              me.depositCrossingCreatureId !== undefined &&
              me.depositCrossingCreatureId !== me.carrying.creatureId
            ) {
              needReCrossDoor = true;
              return emitSteeredMove(view, myPos, myOuterThreshold, true);
            }
            return dispatchAction({ kind: "deposit" });
          }
          return emitSteeredMove(view, myPos, myInnerThreshold, true);
        }

        // Bought creature -> place on free non-reserved pedestal inside own base
        const placeKey = `place:${freeSlot}`;
        const pedPx = myArenaBase.pedestals[freeSlot]!.px;
        const placeRange = getRequiredRangePx(placeKey, TAG_RANGE_PX);
        if (
          isInsideBase(myPos, myArenaBase) &&
          distSqPx(myPos, pedPx) <= placeRange * placeRange &&
          !isActionOnCooldown(placeKey) &&
          !mustMoveBeforeAction(placeKey)
        ) {
          return dispatchAction({ kind: "place", pedestalIdx: freeSlot });
        }
        return emitSteeredMove(view, myPos, pedPx, true);
      }

      // All non-reserved pedestals full (or forced to sell): sell weakest at kiosk if upgrade
      const weakest = weakestPedestal(
        myBase,
        remainingSec,
        preset.valueHorizonSec,
        (idx) => isActionOnCooldown(`sellToBank:${idx}`),
      );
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
        weakest.index >= 0 &&
        carriedVal > weakest.value * preset.sellUpgradeMargin
      ) {
        const sellKey = `sellToBank:${weakest.index}`;
        const kioskPx = myArenaBase.kiosk;
        const sellRange = getRequiredRangePx(sellKey, TAG_RANGE_PX);
        if (
          isInsideBase(myPos, myArenaBase) &&
          distSqPx(myPos, kioskPx) <= sellRange * sellRange &&
          !isActionOnCooldown(sellKey) &&
          !isActionInFlightDebounced(sellKey) &&
          !mustMoveBeforeAction(sellKey)
        ) {
          forceSellAtKiosk = false;
          return dispatchAction({ kind: "sellToBank", pedestalIdx: weakest.index });
        }
        return emitSteeredMove(view, myPos, kioskPx, true);
      }

      return tryDropOutsideBases();
    }

    // Not carrying: reset delivery-only flags
    forceSellAtKiosk = false;
    forceDropCarried = false;
    needReCrossDoor = false;

    // If we just emitted buy/grab and are waiting for delayed view echo, avoid duplicate tx
    if (optimisticCarrying === true) {
      return { kind: "idle" };
    }

    // Decide whether to keep current committed goal or run full utility evaluation
    let shouldRethink = tickCount >= rethinkAtTick || goal.kind === "none";

    // Interrupt immediately if a thief is ready to be chased and we aren't defending
    if (
      activeThief &&
      goal.kind !== "defend" &&
      !isActionOnCooldown(`tag:${activeThief.seat}`) &&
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
          carrier.carrying.originalOwnerSeat !== seat ||
          isActionOnCooldown(`tag:${goal.carrierSeat}`)
        ) {
          shouldRethink = true;
        }
      } else if (goal.kind === "shop_belt") {
        const targetId = goal.beltItemId;
        const item = view.belt.find((b) => b.id === targetId);
        if (
          !item ||
          isActionOnCooldown(`buy:${targetId}`) ||
          me.cash + totalIncomePerSec(myBase) * 2.5 < item.price
        ) {
          shouldRethink = true;
        }
      } else if (goal.kind === "shop_insure") {
        const c = myBase.pedestals[goal.pedestalIdx];
        const insUntil = myBase.insuredUntilSlot[goal.pedestalIdx] ?? 0;
        if (
          !c ||
          view.slot < insUntil ||
          me.cash < INSURANCE_COST ||
          isActionOnCooldown(`buyInsurance:${goal.pedestalIdx}`)
        ) {
          shouldRethink = true;
        }
      } else if (goal.kind === "raid") {
        const rBase = getBaseView(view, goal.targetSeat);
        if (
          !rBase ||
          rBase.active === false ||
          view.slot < rBase.lockUntilSlot ||
          rBase.pedestals[goal.pedestalIdx] === null ||
          rBase.pedestals[goal.pedestalIdx] === undefined ||
          isActionOnCooldown(`grab:${goal.targetSeat}:${goal.pedestalIdx}`)
        ) {
          shouldRethink = true;
        }
      } else if (goal.kind === "scout") {
        if (goal.watchingSeat >= 0) {
          const rBase = getBaseView(view, goal.watchingSeat);
          if (
            !rBase ||
            view.slot >= rBase.lockUntilSlot ||
            occupiedCount(rBase) === 0 ||
            confineTicks >= 40
          ) {
            shouldRethink = true;
          }
        } else if (distPx(myPos, goal.point) <= 36) {
          patrolIdx = (patrolIdx + 1) % patrolPoints.length;
          shouldRethink = true;
        }
      }
    }

    if (shouldRethink) {
      const decision = chooseNonCarryingGoal(
        view,
        myPos,
        myBase,
        remainingSec,
        elapsedMs,
      );
      state = decision.nextState;
      goal = decision.nextGoal;
      rethinkAtTick = tickCount + preset.rethinkIntervalTicks;
    }

    // Execute chosen non-carrying goal
    if (state === "Idle" || goal.kind === "none") {
      state = "Idle";
      idleRunTicks += 1;
      return { kind: "idle" };
    }
    idleRunTicks = 0;

    if (goal.kind === "defend") {
      state = "Defend";
      const carrier = getPlayerView(view, goal.carrierSeat);
      if (!carrier) {
        goal = { kind: "none" };
        rethinkAtTick = tickCount;
        return { kind: "idle" };
      }
      const tagKey = `tag:${carrier.seat}`;
      const tagRange = getRequiredRangePx(tagKey, TAG_RANGE_PX);
      const dSq = distSqPx(myPos, carrier.position);
      if (
        dSq <= tagRange * tagRange &&
        !isActionOnCooldown(tagKey) &&
        !isActionInFlightDebounced(tagKey) &&
        !mustMoveBeforeAction(tagKey)
      ) {
        return dispatchAction({ kind: "tag", carrierSeat: carrier.seat });
      }
      const d = Math.sqrt(dSq);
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
      return emitSteeredMove(view, myPos, targetPt, false);
    }

    if (goal.kind === "shop_belt") {
      state = "Shop";
      const targetId = goal.beltItemId;
      const buyKey = `buy:${targetId}`;
      const item = view.belt.find((b) => b.id === targetId);
      if (!item || isActionOnCooldown(buyKey)) {
        goal = { kind: "none" };
        rethinkAtTick = tickCount;
        return { kind: "idle" };
      }
      const buyRange = getRequiredRangePx(buyKey, TAG_RANGE_PX);
      if (
        distSqPx(myPos, item.position) <= buyRange * buyRange &&
        me.cash >= item.price &&
        !isActionInFlightDebounced(buyKey) &&
        !mustMoveBeforeAction(buyKey)
      ) {
        return dispatchAction({ kind: "buy", beltItemId: item.id });
      }
      // If already close to item, steer directly toward live item position to close the final px
      if (distPx(myPos, item.position) <= TAG_RANGE_PX + 24) {
        if (me.cash < item.price) {
          actionCooldownUntilTick.set(buyKey, tickCount + 15);
          goal = { kind: "none" };
          rethinkAtTick = tickCount;
          return { kind: "idle" };
        }
        return emitSteeredMove(view, myPos, item.position, false);
      }
      const intercept = predictBeltIntercept(
        myPos,
        baseContainingPoint(myPos),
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
      return emitSteeredMove(view, myPos, intercept.point, false);
    }

    if (goal.kind === "shop_insure") {
      state = "Shop";
      const targetPedestalIdx = goal.pedestalIdx;
      const insKey = `buyInsurance:${targetPedestalIdx}`;
      const kioskPx = myArenaBase.kiosk;
      const insRange = getRequiredRangePx(insKey, TAG_RANGE_PX);
      if (
        isInsideBase(myPos, myArenaBase) &&
        distSqPx(myPos, kioskPx) <= insRange * insRange &&
        !isActionOnCooldown(insKey) &&
        !isActionInFlightDebounced(insKey) &&
        !mustMoveBeforeAction(insKey)
      ) {
        goal = { kind: "none" };
        rethinkAtTick = tickCount;
        return dispatchAction({ kind: "buyInsurance", pedestalIdx: targetPedestalIdx });
      }
      return emitSteeredMove(view, myPos, kioskPx, false);
    }

    if (goal.kind === "raid") {
      state = "Raid";
      const rArenaBase = ARENA_CONTRACT.bases[goal.targetSeat];
      const rBase = getBaseView(view, goal.targetSeat);
      const grabKey = `grab:${goal.targetSeat}:${goal.pedestalIdx}`;
      if (
        !rArenaBase ||
        !rBase ||
        view.slot < rBase.lockUntilSlot ||
        !rBase.pedestals[goal.pedestalIdx] ||
        isActionOnCooldown(grabKey)
      ) {
        goal = { kind: "none" };
        rethinkAtTick = tickCount;
        return { kind: "idle" };
      }
      const pedPx = rArenaBase.pedestals[goal.pedestalIdx]!.px;
      const grabRange = getRequiredRangePx(grabKey, TAG_RANGE_PX);
      if (
        isInsideBase(myPos, rArenaBase) &&
        distSqPx(myPos, pedPx) <= grabRange * grabRange &&
        !isActionInFlightDebounced(grabKey) &&
        !mustMoveBeforeAction(grabKey)
      ) {
        return dispatchAction({
          kind: "grab",
          seat: goal.targetSeat,
          pedestalIdx: goal.pedestalIdx,
        });
      }
      return emitSteeredMove(view, myPos, pedPx, false);
    }

    // Scout
    state = "Scout";
    if (distPx(myPos, goal.point) <= 24) {
      if (goal.watchingSeat >= 0) {
        // Stay mobile along the outside of the door instead of freezing in a 48x48 box
        const rBase = getBaseView(view, goal.watchingSeat);
        if (!rBase || view.slot >= rBase.lockUntilSlot || confineTicks >= 35) {
          patrolIdx = (patrolIdx + 1) % patrolPoints.length;
          const nextPt = patrolPoints[patrolIdx]!;
          goal = { kind: "scout", point: nextPt, watchingSeat: -1 };
          rethinkAtTick = tickCount + 6;
          return emitSteeredMove(view, myPos, nextPt, false);
        }
        state = "Idle";
        idleRunTicks += 1;
        return { kind: "idle" };
      }
      patrolIdx = (patrolIdx + 1) % patrolPoints.length;
      const nextPt = patrolPoints[patrolIdx]!;
      goal = { kind: "scout", point: nextPt, watchingSeat: -1 };
      return emitSteeredMove(view, myPos, nextPt, false);
    }
    return emitSteeredMove(view, myPos, goal.point, false);
  };

  const abandonActionTarget = (intent: BotIntent, cooldownTicks: number): void => {
    const key = actionTargetKey(intent);
    actionCooldownUntilTick.set(key, tickCount + cooldownTicks);
    actionRejections.delete(key);

    switch (intent.kind) {
      case "buy":
        if (goal.kind === "shop_belt" && goal.beltItemId === intent.beltItemId) {
          goal = { kind: "none" };
        }
        break;
      case "grab":
        raidCooldownUntilTick[intent.seat] = Math.max(
          raidCooldownUntilTick[intent.seat]!,
          tickCount + cooldownTicks,
        );
        if (goal.kind === "raid" && goal.targetSeat === intent.seat) {
          goal = { kind: "none" };
        }
        break;
      case "place":
        forceSellAtKiosk = true;
        break;
      case "deposit":
        if (needReCrossDoor) {
          forceDropCarried = true;
          needReCrossDoor = false;
        } else {
          forceDropCarried = true;
        }
        break;
      case "tag":
        if (goal.kind === "defend" && goal.carrierSeat === intent.carrierSeat) {
          goal = { kind: "none" };
        }
        break;
      case "drop":
        forceDropCarried = false;
        break;
      case "lockDoor":
        break;
      case "buyInsurance":
        if (goal.kind === "shop_insure") {
          goal = { kind: "none" };
        }
        break;
      case "sellToBank":
        forceSellAtKiosk = false;
        forceDropCarried = true;
        break;
      default:
        goal = { kind: "none" };
        break;
    }

    clearPath();
    rethinkAtTick = tickCount;
  };

  const onRejected = (
    intent: BotIntent,
    rejection: Rejection,
    view: WorldView,
  ): void => {
    // Handle move rejections first
    if (intent.kind === "move") {
      // Pop only the rejected move from our prediction queue (previous accepted moves remain valid)
      if (pendingMoves.length > 0) {
        const last = pendingMoves[pendingMoves.length - 1]!;
        if (last.to.x === intent.to.x && last.to.y === intent.to.y) {
          pendingMoves = pendingMoves.slice(0, -1);
        } else {
          pendingMoves = [];
        }
      }
      if (
        rejection !== "TooFast" &&
        view.me.recentMoves === undefined &&
        internalRecentMoves.length > 0
      ) {
        internalRecentMoves = internalRecentMoves.slice(0, -1);
      }

      switch (rejection) {
        case "InWall":
          clearPath();
          rethinkAtTick = tickCount;
          return;
        case "DoorLocked":
          clearPath();
          if (goal.kind === "raid") {
            localLockedUntilTick[goal.targetSeat] = tickCount + 30;
            raidCooldownUntilTick[goal.targetSeat] = tickCount + 40;
            goal = { kind: "none" };
          }
          rethinkAtTick = tickCount;
          return;
        case "TooFast":
          moveBackoffTicks = Math.max(moveBackoffTicks, 2);
          return;
        case "StaleMove":
          pendingMoves = [];
          clearPath();
          return;
        case "Stunned":
          pendingMoves = [];
          clearPath();
          state = "Idle";
          goal = { kind: "none" };
          return;
        default:
          pendingMoves = [];
          clearPath();
          goal = { kind: "none" };
          rethinkAtTick = tickCount;
          return;
      }
    }

    if (intent.kind === "idle") {
      return;
    }

    // Clear optimistic state for failed discrete actions
    const key = actionTargetKey(intent);
    if (lastDispatchedActionKey === key) {
      lastDispatchedActionKey = null;
      lastDispatchedActionTick = -1000;
    }
    if (
      intent.kind === "buy" ||
      intent.kind === "grab" ||
      intent.kind === "place" ||
      intent.kind === "deposit" ||
      intent.kind === "drop"
    ) {
      optimisticCarrying = null;
    }

    // Track repeated rejections of the same (action, target)
    const prev = actionRejections.get(key);
    const nextCount =
      prev && tickCount - prev.lastTick <= 45 ? prev.count + 1 : 1;
    const rec: ActionRejectionRecord = {
      count: nextCount,
      lastTick: tickCount,
      moveTicksRequired: 0,
      requiredRangePx:
        nextCount === 1
          ? Math.max(8, TAG_RANGE_PX - 14)
          : Math.max(6, TAG_RANGE_PX - 28),
    };
    actionRejections.set(key, rec);

    // Hard cap: after 3 rejections of the same action + target, always abandon for a cooldown
    if (nextCount >= MAX_REJECTIONS_BEFORE_ABANDON) {
      abandonActionTarget(intent, ACTION_ABANDON_COOLDOWN_TICKS);
      return;
    }

    switch (rejection) {
      case "NotInRange": {
        // Must move closer (or exit base for drop) before retrying this action
        rec.moveTicksRequired = 1;
        if (intent.kind === "drop") {
          clearPath();
        }
        return;
      }
      case "DepositCrossingRequired": {
        needReCrossDoor = true;
        clearPath();
        return;
      }
      case "NoFreePedestal": {
        if (intent.kind === "grab") {
          abandonActionTarget(intent, 30);
        } else if (forceSellAtKiosk) {
          forceSellAtKiosk = false;
          forceDropCarried = true;
          clearPath();
        } else {
          forceSellAtKiosk = true;
          clearPath();
        }
        rethinkAtTick = tickCount;
        return;
      }
      case "DoorLocked": {
        if (intent.kind === "grab") {
          localLockedUntilTick[intent.seat] = tickCount + 30;
        }
        abandonActionTarget(intent, 40);
        return;
      }
      case "InsufficientCash":
      case "EmptyBeltSlot":
      case "EmptyPedestal":
      case "InvalidPedestal": {
        abandonActionTarget(intent, ACTION_ABANDON_COOLDOWN_TICKS);
        return;
      }
      case "AlreadyCarrying": {
        // Short cooldown in case delayed view still shows carrying === null
        abandonActionTarget(intent, 10);
        return;
      }
      case "NotCarrying": {
        forceSellAtKiosk = false;
        forceDropCarried = false;
        needReCrossDoor = false;
        abandonActionTarget(intent, 10);
        return;
      }
      case "NotOwner": {
        if (intent.kind === "place") {
          // Place is only for bought creatures; stolen ones must deposit
          abandonActionTarget(intent, 20);
        } else {
          abandonActionTarget(intent, 35);
        }
        return;
      }
      case "Stunned": {
        pendingMoves = [];
        clearPath();
        state = "Idle";
        if (intent.kind === "grab") {
          raidCooldownUntilTick[intent.seat] = tickCount + 60;
        }
        goal = { kind: "none" };
        rethinkAtTick = tickCount;
        return;
      }
      case "TooFast": {
        moveBackoffTicks = Math.max(moveBackoffTicks, 2);
        return;
      }
      case "InWall":
      case "StaleMove": {
        clearPath();
        rethinkAtTick = tickCount;
        return;
      }
      default: {
        // Safe default for any unknown future program error name: abandon target and re-evaluate
        abandonActionTarget(intent, ACTION_ABANDON_COOLDOWN_TICKS);
        return;
      }
    }
  };

  return {
    tick,
    onRejected,
    getState: () => state,
  };
}
