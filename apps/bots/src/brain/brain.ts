import {
  ARENA_CONTRACT,
  BANK_VALUE_RATE_PCT,
  CLIENT_SEND_RATE_HZ,
  INSURANCE_COST,
  ROUND_DURATION_MS,
  TAG_RANGE_PX,
  TAG_STUN_DURATION_MS,
  isInsideBase,
  msToSlots,
  type PointPx,
} from "shared";
import { createAStarPlanner, type PathResult } from "./astar.js";
import { getArenaGrid, hasLineOfSight } from "./grid.js";
import { createMovePredictor } from "./prediction.js";
import { createRejectionTracker } from "./rejections.js";
import {
  DIFFICULTY_PRESETS,
  baseContainingPoint,
  chooseNonCarryingGoal,
  createBaseLockTracker,
  createPlayerVelocityTracker,
  creatureRoundValue,
  distPx,
  distSqPx,
  doorCenterPx,
  evaluateLockIntent,
  findActiveThiefOfMine,
  firstFreePedestal,
  getBaseView,
  getPlayerView,
  occupiedCount,
  predictBeltIntercept,
  projectBeltItem,
  totalIncomePerSec,
  weakestPedestal,
  type ActiveGoal,
} from "./scoring.js";
import { steerToward } from "./steering.js";
import {
  actionTargetKey,
  type BotBrain,
  type BotIntent,
  type BrainOptions,
  type BrainState,
  type CarriedCreature,
  type Rejection,
  type WorldView,
} from "./types.js";

export { DIFFICULTY_PRESETS };

const STUN_TICKS_APPROX = Math.ceil(
  TAG_STUN_DURATION_MS / (1000 / CLIENT_SEND_RATE_HZ),
);

/** Trips differ in length and thieves turn corners, so aim inside the range of the program. */
const SAFE_REACH_PX = TAG_RANGE_PX - 8;

export function createBrain(opts: BrainOptions): BotBrain {
  const { seat, difficulty, rng, guarantees } = opts;
  const assumedRangePx = opts.interactRangePx ?? TAG_RANGE_PX;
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

  // Sub-modules
  const predictor = createMovePredictor();
  const rejections = createRejectionTracker();
  const lockTracker = createBaseLockTracker();
  const velocityTracker = createPlayerVelocityTracker();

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

  // Optimistic carrying state & voluntary release tracking (C6 + delayed-view dedupe)
  let optimisticCarrying: boolean | null = null;
  let optimisticCarryingUntilTick = -1;
  let prevViewCarrying: CarriedCreature | null = null;
  let lastVoluntaryReleaseTick = -1000;
  let localStunUntilTick = -1;
  let tagStunActive = false;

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

  const shopPauseTicks = Math.round(((opts.shopPauseMs ?? 0) * CLIENT_SEND_RATE_HZ) / 1000);
  let shopAgainAtTick = 0;

  // Scripted guarantees tracking
  let hasRaidedHuman = false;

  // Anti-confinement watchdog
  let confineAnchor: PointPx | null = null;
  let confineTicks = 0;
  let idleRunTicks = 0;

  const clearPath = (): void => {
    cachedPath = null;
    cachedGoalPx = null;
    cachedBlockedMask = -1;
    waypointIdx = 0;
  };

  const dispatchAction = (intent: BotIntent): BotIntent => {
    const debounceTicks = predictor.getActionDebounceTicks();
    rejections.recordDispatch(intent, tickCount, debounceTicks);
    if (intent.kind === "buy" || intent.kind === "grab") {
      optimisticCarrying = true;
      optimisticCarryingUntilTick = tickCount + debounceTicks;
    } else if (
      intent.kind === "place" ||
      intent.kind === "deposit" ||
      intent.kind === "drop"
    ) {
      optimisticCarrying = false;
      optimisticCarryingUntilTick = tickCount + debounceTicks;
      lastVoluntaryReleaseTick = tickCount;
    }
    return intent;
  };

  const computeBlockedBasesMask = (
    view: WorldView,
    myPos: PointPx,
  ): number => {
    let mask = 0;
    for (const b of view.bases) {
      if (b.seat === seat) continue;
      const arenaBase = ARENA_CONTRACT.bases[b.seat];
      // C4: If already inside a locked base, keep it unblocked so we can finish the raid or exit.
      if (
        arenaBase &&
        (isInsideBase(myPos, arenaBase) || isInsideBase(view.me.position, arenaBase))
      ) {
        continue;
      }
      const inactive = b.active === false;
      const locked =
        view.slot < b.lockUntilSlot || tickCount < localLockedUntilTick[b.seat]!;
      if (inactive || locked) {
        mask |= 1 << b.seat;
      }
    }
    return mask;
  };

  const emitSteeredMove = (
    view: WorldView,
    from: PointPx,
    targetPx: PointPx,
    effectiveCarrying: boolean,
    queueFull: boolean,
  ): BotIntent => {
    if (queueFull || predictor.consumeBackoff()) {
      return { kind: "idle" };
    }

    const blockedMask = computeBlockedBasesMask(view, from);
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
      (distPx(from, cachedPath.waypoints[waypointIdx]!) <= 8 ||
        (distPx(from, cachedPath.waypoints[waypointIdx]!) <= 24 &&
          hasLineOfSight(
            grid,
            from,
            cachedPath.waypoints[waypointIdx + 1]!,
            blockedMask,
          )))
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

    const ctx = predictor.buildEffectiveMoveContext(
      view,
      tickCount,
      effectiveCarrying,
    );

    const commitMove = (to: PointPx): BotIntent => {
      predictor.recordMove(from, to, view, tickCount);
      rejections.onMoved();
      return { kind: "move", to };
    };

    const nominalStepPx = predictor.getNominalStepPx(effectiveCarrying, tickCount);
    const steer = steerToward(from, nextWaypoint, ctx, { nominalStepPx });
    if (steer.kind === "move") {
      if (steer.needsRepath) {
        clearPath();
      }
      return commitMove(steer.to);
    }

    if (steer.kind === "arrived") {
      if (waypointIdx < cachedPath.waypoints.length - 1) {
        waypointIdx += 1;
        const retry = steerToward(from, cachedPath.waypoints[waypointIdx]!, ctx, {
          nominalStepPx,
        });
        if (retry.kind === "move") {
          return commitMove(retry.to);
        }
      }
      rethinkAtTick = tickCount;
      return { kind: "idle" };
    }

    if (steer.reason === "TooFast") {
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

  const tick = (view: WorldView): BotIntent => {
    // A2: Ignore out-of-order views without mutating any state at all.
    const nextTick = tickCount + 1;
    const rec = predictor.reconcile(view, nextTick);
    if (rec.status === "stale") {
      return { kind: "idle" };
    }
    tickCount = nextTick;

    // Update perception trackers on valid monotonic views
    lockTracker.update(view);
    velocityTracker.update(view);

    const me = view.me;
    const myBase = getBaseView(view, seat);
    if (!myBase) {
      state = "Idle";
      prevViewCarrying = me.carrying;
      return { kind: "idle" };
    }

    // C6: Unexpected carry disappearance without voluntary deposit/place/drop -> treat as tag stun
    const wasVoluntaryRelease =
      tickCount - lastVoluntaryReleaseTick <= predictor.getActionDebounceTicks() + 3;
    if (prevViewCarrying !== null && me.carrying === null && !wasVoluntaryRelease) {
      predictor.resetPending();
      clearPath();
      optimisticCarrying = null;
      goal = { kind: "none" };
      state = "Idle";
      forceSellAtKiosk = false;
      forceDropCarried = false;
      needReCrossDoor = false;
      if (view.slot < me.stunnedUntilSlot) {
        tagStunActive = true;
      } else {
        // Fallback if view omitted stun slot when carry vanished unexpectedly
        localStunUntilTick = Math.max(localStunUntilTick, tickCount + STUN_TICKS_APPROX);
      }
      prevViewCarrying = null;
      return { kind: "idle" };
    }
    if (prevViewCarrying?.kind === "bought" && me.carrying === null) {
      shopAgainAtTick = tickCount + shopPauseTicks;
    }
    prevViewCarrying = me.carrying;

    // Clear local stun fallback once the view itself reports the stun (or once view stun ends)
    if (view.slot < me.stunnedUntilSlot) {
      localStunUntilTick = -1;
      tagStunActive = true;
    } else if (tagStunActive) {
      tagStunActive = false;
      localStunUntilTick = -1;
    }

    // Stunned in view or locally awaiting stun view -> Idle (do not send moves)
    if (view.slot < me.stunnedUntilSlot || tickCount < localStunUntilTick) {
      state = "Idle";
      clearPath();
      predictor.resetPending();
      confineAnchor = me.position;
      confineTicks = 0;
      idleRunTicks = 0;
      return { kind: "idle" };
    }

    // A2: After a real prediction divergence or settling after a lost-move TooFast, idle before stepping again
    if (rec.status === "diverged" || rec.status === "settling") {
      clearPath();
      return { kind: "idle" };
    }

    const myPos = rec.position;
    const queueFull = rec.status === "queue_full";
    const measuredDelaySec =
      view.reach?.delaySec ?? predictor.getMeasuredDelayTicks() / CLIENT_SEND_RATE_HZ;
    // The last steps can still be on their way, so both ends of them must be near the target.
    const canReach = (target: PointPx, rangePx: number): boolean => {
      if (!view.reach) return distPx(myPos, target) <= rangePx;
      const safePx = Math.min(rangePx, SAFE_REACH_PX);
      return distPx(myPos, target) <= safePx && distPx(view.reach.from, target) <= safePx;
    };

    // Clear optimistic carrying once view reflects it or debounce expires
    const viewCarrying = me.carrying !== null;
    if (
      optimisticCarrying !== null &&
      (optimisticCarrying === viewCarrying || tickCount >= optimisticCarryingUntilTick)
    ) {
      optimisticCarrying = null;
    }
    const effectiveCarrying = optimisticCarrying ?? viewCarrying;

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
      const victim = getPlayerView(view, me.carrying.fromSeat);
      if (victim && !victim.isBot) {
        hasRaidedHuman = true;
      }
    }

    // Track thefts of our creatures for reaction delay
    const activeThief = findActiveThiefOfMine(view, seat);
    if (activeThief && activeThief.carrying) {
      if (
        activeThief.seat !== trackedThiefSeat ||
        activeThief.carrying.creatureId !== trackedStolenCreatureId
      ) {
        trackedThiefSeat = activeThief.seat;
        trackedStolenCreatureId = activeThief.carrying.creatureId;
        const isSureChase = guarantees?.chaseHumanThief && !activeThief.isBot;
        const headStartMs = guarantees?.humanHeadStartMs ?? 0;
        theftReactTick =
          tickCount +
          (isSureChase
            ? Math.round((headStartMs * CLIENT_SEND_RATE_HZ) / 1000)
            : preset.reactionDelayTicks);
      }
    } else {
      trackedThiefSeat = -1;
      trackedStolenCreatureId = -1;
    }

    // Anti-confinement watchdog (counts idle ticks too)
    if (confineAnchor === null) {
      confineAnchor = myPos;
      confineTicks = 1;
    } else if (
      Math.abs(myPos.x - confineAnchor.x) <= 24 &&
      Math.abs(myPos.y - confineAnchor.y) <= 24
    ) {
      confineTicks += 1;
      if (confineTicks >= 20 && me.carrying !== null) {
        clearPath();
      }
      if (confineTicks >= 45 && me.carrying === null) {
        clearPath();
        if (goal.kind === "shop_belt") {
          rejections.setCooldown(`buy:${goal.beltItemId}`, tickCount, 30);
        } else if (goal.kind === "raid") {
          raidCooldownUntilTick[goal.targetSeat] = tickCount + 30;
        }
        patrolIdx = (patrolIdx + 1) % patrolPoints.length;
        const nextPt = patrolPoints[patrolIdx]!;
        state = "Scout";
        goal = { kind: "scout", point: nextPt, watchingSeat: -1 };
        rethinkAtTick = tickCount + 12;
        confineAnchor = myPos;
        confineTicks = 0;
        idleRunTicks = 0;
        return emitSteeredMove(view, myPos, nextPt, effectiveCarrying, queueFull);
      }
    } else {
      confineAnchor = myPos;
      confineTicks = 1;
    }

    // Instant opportunistic tag if delay-projected thief of our creature is within TAG_RANGE_PX
    if (activeThief) {
      const tagKey = `tag:${activeThief.seat}`;
      const tagRange = rejections.getRequiredRangePx(tagKey, tickCount, TAG_RANGE_PX);
      const projectedThief = velocityTracker.project(activeThief, measuredDelaySec);
      const thiefArenaBase = ARENA_CONTRACT.bases[activeThief.seat];
      const thiefAlreadyHome =
        thiefArenaBase !== undefined && isInsideBase(projectedThief, thiefArenaBase);
      if (
        !thiefAlreadyHome &&
        !rejections.isOnCooldown(tagKey, tickCount) &&
        !rejections.isInFlight(tagKey, tickCount) &&
        !rejections.mustMoveBeforeRetry(tagKey, tickCount) &&
        tickCount >= theftReactTick &&
        canReach(projectedThief, tagRange)
      ) {
        state = "Defend";
        idleRunTicks = 0;
        return dispatchAction({ kind: "tag", carrierSeat: activeThief.seat });
      }
    }

    // Remote door lock check (1-tick action; skip if right on own threshold about to deposit)
    const lockScore = evaluateLockIntent(
      view,
      seat,
      myPos,
      myBase,
      myDoorCenter,
      preset,
      rejections,
      tickCount,
      remainingSec,
    );
    const aboutToDeposit =
      me.carrying !== null && distPx(myPos, myDoorCenter) <= 96;
    if (
      lockScore > 0 &&
      !aboutToDeposit &&
      !rejections.isInFlight("lockDoor", tickCount)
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

      // Wait for confirmed release while place/deposit/drop is in flight
      if (optimisticCarrying === false) {
        return { kind: "idle" };
      }

      const viewInsideOwn = isInsideBase(me.position, myArenaBase);
      const predInsideOwn = isInsideBase(myPos, myArenaBase);

      // Helper to exit all bases before dropping (drop.rs requires outside every base)
      const tryDropOutsideBases = (): BotIntent => {
        const viewBaseIdx = baseContainingPoint(me.position);
        const predBaseIdx = baseContainingPoint(myPos);
        if (predBaseIdx >= 0) {
          const exitTarget =
            predBaseIdx === seat
              ? myPlazaDropPoint
              : grid.baseOuterThresholdPx[predBaseIdx]!;
          return emitSteeredMove(view, myPos, exitTarget, true, queueFull);
        }
        if (viewBaseIdx >= 0) {
          // Predicted outside, waiting for view to confirm we are outside every base
          return { kind: "idle" };
        }
        if (rejections.mustMoveBeforeRetry("drop", tickCount)) {
          return emitSteeredMove(
            view,
            myPos,
            { x: myOuterThreshold.x, y: ARENA_CONTRACT.belt.startPx.y },
            true,
            queueFull,
          );
        }
        if (rejections.isInFlight("drop", tickCount)) {
          return { kind: "idle" };
        }
        forceSellAtKiosk = false;
        forceDropCarried = false;
        return dispatchAction({ kind: "drop" });
      };

      if (forceDropCarried) {
        return tryDropOutsideBases();
      }

      // Section B: Stolen creature deposit state machine decided strictly from the VIEW.
      if (isStolen) {
        // Re-cross mode: walk outward until THE VIEW confirms we are outside own base.
        if (needReCrossDoor) {
          if (!viewInsideOwn) {
            needReCrossDoor = false;
          } else {
            if (!predInsideOwn) {
              // Predicted outside already; idle until the view catches up to outside.
              return { kind: "idle" };
            }
            return emitSteeredMove(view, myPos, myOuterThreshold, true, queueFull);
          }
        }

        const freeSlot = forceSellAtKiosk ? null : firstFreePedestal(myBase);
        if (freeSlot !== null) {
          const depKey = "deposit";
          const crossingMatches =
            me.depositCrossingCreatureId === undefined ||
            me.depositCrossingCreatureId === me.carrying.creatureId;

          if (!viewInsideOwn) {
            if (predInsideOwn) {
              // Predicted inside, view still outside: step to inner threshold or idle; never deposit or walk out.
              if (distPx(myPos, myInnerThreshold) > 12) {
                return emitSteeredMove(view, myPos, myInnerThreshold, true, queueFull);
              }
              return { kind: "idle" };
            }
            return emitSteeredMove(view, myPos, myInnerThreshold, true, queueFull);
          }

          // viewInsideOwn is true:
          if (crossingMatches) {
            if (
              !rejections.isOnCooldown(depKey, tickCount) &&
              !rejections.isInFlight(depKey, tickCount) &&
              !rejections.mustMoveBeforeRetry(depKey, tickCount)
            ) {
              return dispatchAction({ kind: "deposit" });
            }
            return { kind: "idle" };
          }

          // View itself shows us inside own base WITHOUT matching crossing flag -> start re-cross.
          needReCrossDoor = true;
          return emitSteeredMove(view, myPos, myOuterThreshold, true, queueFull);
        }

        // All pedestals full while carrying stolen creature: sell weakest if worthwhile (staying inside own base)
        const weakest = weakestPedestal(
          myBase,
          remainingSec,
          preset.valueHorizonSec,
          (idx) => rejections.isOnCooldown(`sellToBank:${idx}`, tickCount),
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

        if (weakest.index >= 0 && carriedVal >= weakest.value) {
          const sellKey = `sellToBank:${weakest.index}`;
          const kioskPx = myArenaBase.kiosk;
          const sellRange = rejections.getRequiredRangePx(
            sellKey,
            tickCount,
            assumedRangePx,
          );
          if (
            viewInsideOwn &&
            distSqPx(myPos, kioskPx) <= sellRange * sellRange &&
            !rejections.isOnCooldown(sellKey, tickCount) &&
            !rejections.isInFlight(sellKey, tickCount) &&
            !rejections.mustMoveBeforeRetry(sellKey, tickCount)
          ) {
            forceSellAtKiosk = false;
            return dispatchAction({ kind: "sellToBank", pedestalIdx: weakest.index });
          }
          if (predInsideOwn && !viewInsideOwn && distSqPx(myPos, kioskPx) <= sellRange * sellRange) {
            return { kind: "idle" };
          }
          return emitSteeredMove(view, myPos, kioskPx, true, queueFull);
        }

        // Not worth replacing any pedestal: drop outside (without walking into own base first)
        return tryDropOutsideBases();
      }

      // Bought creature (`Deliver`): place on first free non-reserved pedestal inside own base
      const freeSlot = forceSellAtKiosk ? null : firstFreePedestal(myBase);
      if (freeSlot !== null) {
        const placeKey = `place:${freeSlot}`;
        const pedPx = myArenaBase.pedestals[freeSlot]!.px;
        const placeRange = rejections.getRequiredRangePx(
          placeKey,
          tickCount,
          assumedRangePx,
        );
        if (
          viewInsideOwn &&
          distSqPx(myPos, pedPx) <= placeRange * placeRange &&
          !rejections.isOnCooldown(placeKey, tickCount) &&
          !rejections.isInFlight(placeKey, tickCount) &&
          !rejections.mustMoveBeforeRetry(placeKey, tickCount)
        ) {
          return dispatchAction({ kind: "place", pedestalIdx: freeSlot });
        }
        if (predInsideOwn && !viewInsideOwn && distSqPx(myPos, pedPx) <= placeRange * placeRange) {
          return { kind: "idle" };
        }
        return emitSteeredMove(view, myPos, pedPx, true, queueFull);
      }

      // Full base while carrying bought creature: sell weakest at kiosk if upgrade, else drop outside
      const weakest = weakestPedestal(
        myBase,
        remainingSec,
        preset.valueHorizonSec,
        (idx) => rejections.isOnCooldown(`sellToBank:${idx}`, tickCount),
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
        const sellRange = rejections.getRequiredRangePx(
          sellKey,
          tickCount,
          assumedRangePx,
        );
        if (
          viewInsideOwn &&
          distSqPx(myPos, kioskPx) <= sellRange * sellRange &&
          !rejections.isOnCooldown(sellKey, tickCount) &&
          !rejections.isInFlight(sellKey, tickCount) &&
          !rejections.mustMoveBeforeRetry(sellKey, tickCount)
        ) {
          forceSellAtKiosk = false;
          return dispatchAction({ kind: "sellToBank", pedestalIdx: weakest.index });
        }
        if (predInsideOwn && !viewInsideOwn && distSqPx(myPos, kioskPx) <= sellRange * sellRange) {
          return { kind: "idle" };
        }
        return emitSteeredMove(view, myPos, kioskPx, true, queueFull);
      }

      return tryDropOutsideBases();
    }

    // Not carrying: reset delivery-only flags
    forceSellAtKiosk = false;
    forceDropCarried = false;
    needReCrossDoor = false;

    // Wait for confirmed carry while buy/grab is in flight (prevents AlreadyCarrying under delay)
    if (optimisticCarrying === true) {
      return { kind: "idle" };
    }

    // Decide whether to keep current committed goal or run full utility evaluation
    let shouldRethink = tickCount >= rethinkAtTick || goal.kind === "none";

    // Interrupt immediately if a thief is ready to be chased and we aren't defending
    if (
      activeThief &&
      goal.kind !== "defend" &&
      !rejections.isOnCooldown(`tag:${activeThief.seat}`, tickCount) &&
      tickCount >= theftReactTick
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
          carrier.carrying.fromSeat !== seat ||
          rejections.isOnCooldown(`tag:${goal.carrierSeat}`, tickCount)
        ) {
          shouldRethink = true;
        }
      } else if (goal.kind === "shop_belt") {
        const targetId = goal.beltItemId;
        const item = view.belt.find((b) => b.id === targetId);
        if (
          !item ||
          rejections.isOnCooldown(`buy:${targetId}`, tickCount) ||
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
          rejections.isOnCooldown(`buyInsurance:${goal.pedestalIdx}`, tickCount)
        ) {
          shouldRethink = true;
        }
      } else if (goal.kind === "raid") {
        const rBase = getBaseView(view, goal.targetSeat);
        const rArenaBase = ARENA_CONTRACT.bases[goal.targetSeat];
        const alreadyInsideRival =
          rArenaBase !== undefined &&
          (isInsideBase(myPos, rArenaBase) || isInsideBase(me.position, rArenaBase));
        if (
          !rBase ||
          rBase.active === false ||
          (!alreadyInsideRival && view.slot < rBase.lockUntilSlot) ||
          rBase.pedestals[goal.pedestalIdx] === null ||
          rBase.pedestals[goal.pedestalIdx] === undefined ||
          rejections.isOnCooldown(`grab:${goal.targetSeat}:${goal.pedestalIdx}`, tickCount)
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
      const decision = chooseNonCarryingGoal({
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
        patrolIdx,
        tickCount,
        theftReactTick,
        hasRaidedHuman,
        remainingSec,
        elapsedMs,
        measuredDelaySec,
        confineTicks,
        idleRunTicks,
        shopAgainAtTick,
      });
      state = decision.nextState;
      goal = decision.nextGoal;
      patrolIdx = decision.nextPatrolIdx;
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
      const tagRange = rejections.getRequiredRangePx(tagKey, tickCount, TAG_RANGE_PX);
      const projectedThief = velocityTracker.project(carrier, measuredDelaySec);
      const thiefArenaBase = ARENA_CONTRACT.bases[carrier.seat];
      const thiefAlreadyHome =
        thiefArenaBase !== undefined && isInsideBase(projectedThief, thiefArenaBase);
      const dSq = distSqPx(myPos, projectedThief);
      if (
        !thiefAlreadyHome &&
        canReach(projectedThief, tagRange) &&
        !rejections.isOnCooldown(tagKey, tickCount) &&
        !rejections.isInFlight(tagKey, tickCount) &&
        !rejections.mustMoveBeforeRetry(tagKey, tickCount)
      ) {
        return dispatchAction({ kind: "tag", carrierSeat: carrier.seat });
      }
      const d = Math.sqrt(dSq);
      let targetPt = projectedThief;
      if (d > 90 && difficulty !== "easy") {
        const thiefDoor = doorCenterPx(carrier.seat);
        const leadFrac = difficulty === "hard" ? 0.35 : 0.25;
        targetPt = {
          x: Math.round(
            projectedThief.x + (thiefDoor.x - projectedThief.x) * leadFrac,
          ),
          y: Math.round(
            projectedThief.y + (thiefDoor.y - projectedThief.y) * leadFrac,
          ),
        };
      }
      return emitSteeredMove(view, myPos, targetPt, false, queueFull);
    }

    if (goal.kind === "shop_belt") {
      state = "Shop";
      const targetId = goal.beltItemId;
      const buyKey = `buy:${targetId}`;
      const item = view.belt.find((b) => b.id === targetId);
      if (!item || rejections.isOnCooldown(buyKey, tickCount)) {
        goal = { kind: "none" };
        rethinkAtTick = tickCount;
        return { kind: "idle" };
      }
      const projectedItem = projectBeltItem(
        item,
        view.slot,
        view.msPerSlot,
        measuredDelaySec,
      );
      if (!projectedItem) {
        goal = { kind: "none" };
        rethinkAtTick = tickCount;
        return { kind: "idle" };
      }
      const buyRange = rejections.getRequiredRangePx(
        buyKey,
        tickCount,
        assumedRangePx,
      );
      if (
        canReach(projectedItem.position, buyRange) &&
        me.cash >= item.price &&
        !rejections.isInFlight(buyKey, tickCount) &&
        !rejections.mustMoveBeforeRetry(buyKey, tickCount)
      ) {
        return dispatchAction({
          kind: "buy",
          beltSlot: item.beltSlot,
          expectedCreatureId: item.id,
        });
      }
      if (distPx(myPos, projectedItem.position) <= assumedRangePx + 24) {
        if (me.cash < item.price) {
          rejections.setCooldown(buyKey, tickCount, 15);
          goal = { kind: "none" };
          rethinkAtTick = tickCount;
          return { kind: "idle" };
        }
        return emitSteeredMove(view, myPos, projectedItem.position, false, queueFull);
      }
      const intercept = predictBeltIntercept(
        myPos,
        baseContainingPoint(myPos),
        item,
        view.slot,
        view.msPerSlot,
        preset.beltLeadFactor,
        measuredDelaySec,
      );
      if (!intercept.reachable) {
        goal = { kind: "none" };
        rethinkAtTick = tickCount;
        return { kind: "idle" };
      }
      return emitSteeredMove(view, myPos, intercept.point, false, queueFull);
    }

    if (goal.kind === "shop_insure") {
      state = "Shop";
      const targetPedestalIdx = goal.pedestalIdx;
      const insKey = `buyInsurance:${targetPedestalIdx}`;
      const kioskPx = myArenaBase.kiosk;
      const insRange = rejections.getRequiredRangePx(
        insKey,
        tickCount,
        assumedRangePx,
      );
      if (
        isInsideBase(myPos, myArenaBase) &&
        distSqPx(myPos, kioskPx) <= insRange * insRange &&
        !rejections.isOnCooldown(insKey, tickCount) &&
        !rejections.isInFlight(insKey, tickCount) &&
        !rejections.mustMoveBeforeRetry(insKey, tickCount)
      ) {
        goal = { kind: "none" };
        rethinkAtTick = tickCount;
        return dispatchAction({ kind: "buyInsurance", pedestalIdx: targetPedestalIdx });
      }
      return emitSteeredMove(view, myPos, kioskPx, false, queueFull);
    }

    if (goal.kind === "raid") {
      state = "Raid";
      const rArenaBase = ARENA_CONTRACT.bases[goal.targetSeat];
      const rBase = getBaseView(view, goal.targetSeat);
      const grabKey = `grab:${goal.targetSeat}:${goal.pedestalIdx}`;
      const alreadyInsideRival =
        rArenaBase !== undefined &&
        (isInsideBase(myPos, rArenaBase) || isInsideBase(me.position, rArenaBase));
      if (
        !rArenaBase ||
        !rBase ||
        (!alreadyInsideRival && view.slot < rBase.lockUntilSlot) ||
        !rBase.pedestals[goal.pedestalIdx] ||
        rejections.isOnCooldown(grabKey, tickCount)
      ) {
        goal = { kind: "none" };
        rethinkAtTick = tickCount;
        return { kind: "idle" };
      }
      const pedPx = rArenaBase.pedestals[goal.pedestalIdx]!.px;
      const grabRange = rejections.getRequiredRangePx(
        grabKey,
        tickCount,
        assumedRangePx,
      );
      if (
        isInsideBase(view.reach?.from ?? myPos, rArenaBase) &&
        canReach(pedPx, grabRange) &&
        !rejections.isInFlight(grabKey, tickCount) &&
        !rejections.mustMoveBeforeRetry(grabKey, tickCount)
      ) {
        return dispatchAction({
          kind: "grab",
          seat: goal.targetSeat,
          pedestalIdx: goal.pedestalIdx,
        });
      }
      return emitSteeredMove(view, myPos, pedPx, false, queueFull);
    }

    // Scout
    state = "Scout";
    if (distPx(myPos, goal.point) <= 24) {
      if (goal.watchingSeat >= 0) {
        const rBase = getBaseView(view, goal.watchingSeat);
        if (!rBase || view.slot >= rBase.lockUntilSlot || confineTicks >= 35) {
          patrolIdx = (patrolIdx + 1) % patrolPoints.length;
          const nextPt = patrolPoints[patrolIdx]!;
          goal = { kind: "scout", point: nextPt, watchingSeat: -1 };
          rethinkAtTick = tickCount + 6;
          return emitSteeredMove(view, myPos, nextPt, false, queueFull);
        }
        state = "Idle";
        idleRunTicks += 1;
        return { kind: "idle" };
      }
      patrolIdx = (patrolIdx + 1) % patrolPoints.length;
      const nextPt = patrolPoints[patrolIdx]!;
      goal = { kind: "scout", point: nextPt, watchingSeat: -1 };
      return emitSteeredMove(view, myPos, nextPt, false, queueFull);
    }
    return emitSteeredMove(view, myPos, goal.point, false, queueFull);
  };

  const applyAbandonEffects = (intent: BotIntent, cooldownTicks: number): void => {
    const key = actionTargetKey(intent);
    rejections.abandon(key, tickCount, cooldownTicks);

    switch (intent.kind) {
      case "buy":
        if (goal.kind === "shop_belt" && goal.beltItemId === intent.expectedCreatureId) {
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
        needReCrossDoor = false;
        forceDropCarried = true;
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
    if (intent.kind === "move") {
      predictor.onMoveRejected(intent.to, rejection, view, tickCount);
      switch (rejection) {
        case "InWall":
          clearPath();
          rethinkAtTick = tickCount;
          return;
        case "DoorLocked":
          clearPath();
          if (goal.kind === "raid") {
            const rArenaBase = ARENA_CONTRACT.bases[goal.targetSeat];
            const insideRival =
              rArenaBase !== undefined && isInsideBase(view.me.position, rArenaBase);
            if (!insideRival) {
              localLockedUntilTick[goal.targetSeat] = tickCount + 30;
              raidCooldownUntilTick[goal.targetSeat] = tickCount + 40;
              goal = { kind: "none" };
            }
          }
          rethinkAtTick = tickCount;
          return;
        case "TooFast":
          clearPath();
          return;
        case "StaleMove":
          clearPath();
          return;
        case "Stunned":
          clearPath();
          state = "Idle";
          goal = { kind: "none" };
          if (view.slot >= view.me.stunnedUntilSlot) {
            localStunUntilTick = Math.max(
              localStunUntilTick,
              tickCount + STUN_TICKS_APPROX,
            );
          }
          return;
        default:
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
    if (
      intent.kind === "buy" ||
      intent.kind === "grab" ||
      intent.kind === "place" ||
      intent.kind === "deposit" ||
      intent.kind === "drop"
    ) {
      optimisticCarrying = null;
      if (
        intent.kind === "place" ||
        intent.kind === "deposit" ||
        intent.kind === "drop"
      ) {
        lastVoluntaryReleaseTick = -1000;
      }
    }

    const debounceTicks = predictor.getActionDebounceTicks();
    const record = rejections.recordRejection(
      intent,
      rejection,
      tickCount,
      assumedRangePx,
      debounceTicks,
    );

    if (record.abandoned) {
      applyAbandonEffects(intent, Math.max(60, debounceTicks * 4));
      return;
    }

    switch (rejection) {
      case "NotInRange": {
        if (intent.kind === "drop") {
          clearPath();
        }
        return;
      }
      case "DepositCrossingRequired": {
        // Only trigger re-cross if the view doesn't already show a valid crossing flag
        if (
          view.me.carrying !== null &&
          view.me.depositCrossingCreatureId !== view.me.carrying.creatureId
        ) {
          needReCrossDoor = true;
          clearPath();
        }
        return;
      }
      case "NoFreePedestal": {
        if (intent.kind === "grab") {
          applyAbandonEffects(intent, 35);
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
        applyAbandonEffects(intent, 45);
        return;
      }
      case "InsufficientCash":
      case "EmptyBeltSlot":
      case "EmptyPedestal":
      case "InvalidPedestal": {
        applyAbandonEffects(intent, Math.max(55, debounceTicks * 3));
        return;
      }
      case "AlreadyCarrying": {
        applyAbandonEffects(intent, Math.max(12, debounceTicks + 2));
        return;
      }
      case "NotCarrying": {
        forceSellAtKiosk = false;
        forceDropCarried = false;
        needReCrossDoor = false;
        applyAbandonEffects(intent, Math.max(12, debounceTicks + 2));
        return;
      }
      case "NotOwner": {
        applyAbandonEffects(intent, 35);
        return;
      }
      case "Stunned": {
        predictor.resetPending();
        clearPath();
        state = "Idle";
        if (intent.kind === "grab") {
          raidCooldownUntilTick[intent.seat] = tickCount + 60;
        }
        if (view.slot >= view.me.stunnedUntilSlot) {
          localStunUntilTick = Math.max(
            localStunUntilTick,
            tickCount + STUN_TICKS_APPROX,
          );
        }
        goal = { kind: "none" };
        rethinkAtTick = tickCount;
        return;
      }
      case "TooFast": {
        return;
      }
      case "InWall":
      case "StaleMove": {
        clearPath();
        rethinkAtTick = tickCount;
        return;
      }
      default: {
        // Safe default for unknown error names
        applyAbandonEffects(intent, 60);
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
